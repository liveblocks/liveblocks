import { nn } from "../lib/assert";
import { freeze } from "../lib/freeze";
import { nanoid } from "../lib/nanoid";
import type { Pos } from "../lib/position";
import { asPos, makePosition } from "../lib/position";
import { SortedList } from "../lib/SortedList";
import type {
  ClientWireOp,
  CreateListOp,
  CreateOp,
  DeleteCrdtOp,
  Op,
  SetParentKeyOp,
} from "../protocol/Op";
import { isCreateOp, OpCode } from "../protocol/Op";
import type { ListStorageNode, SerializedList } from "../protocol/StorageNode";
import { CrdtType } from "../protocol/StorageNode";
import type * as DevTools from "../types/DevToolsTreeNode";
import type { ParentToChildNodeMap } from "../types/NodeMap";
import type { ApplyResult, ManagedPool } from "./AbstractCrdt";
import { AbstractCrdt } from "./AbstractCrdt";
import {
  creationOpToLiveNode,
  deserialize,
  isJsonEq,
  liveNodeToLson,
  lsonToLiveNode,
} from "./liveblocks-helpers";
import { LiveRegister } from "./LiveRegister";
import type { LiveNode, Lson, ToJson } from "./Lson";
import type { OpSource, UpdateSource } from "./StorageUpdates";
import { LOCAL_EDIT, toUpdateSource } from "./StorageUpdates";

export type LiveListUpdateDelta =
  | { type: "insert"; index: number; item: Lson }
  | { type: "delete"; index: number; deletedItem: Lson }
  | { type: "move"; index: number; previousIndex: number; item: Lson }
  | { type: "set"; index: number; item: Lson };

/**
 * A LiveList notification that is sent in-client to any subscribers whenever
 * one or more of the items inside the LiveList instance have changed.
 */
export type LiveListUpdates<TItem extends Lson> = {
  type: "LiveList";
  node: LiveList<TItem>;
  updates: LiveListUpdateDelta[];
  source: UpdateSource;
};

function childNodeLt(a: LiveNode, b: LiveNode): boolean {
  return a._parentPos < b._parentPos;
}

/** The ops that can change which items a list has, or their positions. */
type ListOp = CreateOp | SetParentKeyOp | DeleteCrdtOp;

function isListOp(op: Op): op is ListOp {
  return (
    isCreateOp(op) ||
    op.type === OpCode.SET_PARENT_KEY ||
    op.type === OpCode.DELETE_CRDT
  );
}

type Slot = { readonly id: string; readonly pos: Pos };

/** Returns a position right after the given one, before any later items. */
function findPositionAfter<T>(
  sorted: SortedList<T>,
  pos: Pos,
  posOf: (item: T) => Pos
): Pos {
  const next = sorted.at(sorted.bisectLeft((item) => posOf(item) <= pos));
  return makePosition(pos, next !== undefined ? posOf(next) : undefined);
}

/**
 * Returns the given position if it's free, or else a free position right after
 * it. This is the same choice that the server makes.
 */
function findFreePosition<T>(
  sorted: SortedList<T>,
  pos: Pos,
  posOf: (item: T) => Pos
): Pos {
  const existing = sorted.at(sorted.bisectLeft((item) => posOf(item) < pos));
  return existing !== undefined && posOf(existing) === pos
    ? findPositionAfter(sorted, pos, posOf)
    : pos;
}

/**
 * Returns the given position if it's at the end of the list, or else a position
 * at the end. This is the same choice that the server makes.
 */
function findEndPosition<T>(
  sorted: SortedList<T>,
  pos: Pos,
  posOf: (item: T) => Pos
): Pos {
  const last = sorted.at(sorted.length - 1);
  return last === undefined || pos > posOf(last)
    ? pos
    : makePosition(posOf(last));
}

const slotPos = (slot: Slot) => slot.pos;
const nodePos = (node: LiveNode) => node._parentPos;

/**
 * Which items a list has, and at which positions, following the rules of the
 * server.
 */
class ListPositions {
  #byId: Map<string, Slot | undefined>;
  #sorted: SortedList<Slot>;
  // Where to look up the slots that aren't in #byId. Avoids having to copy that
  // map for every fork.
  #base: ListPositions | undefined;

  private constructor(
    byId: Map<string, Slot | undefined>,
    sorted: SortedList<Slot>,
    base?: ListPositions
  ) {
    this.#byId = byId;
    this.#sorted = sorted;
    this.#base = base;
  }

  static fromAlreadySorted(slots: Slot[]): ListPositions {
    return new ListPositions(
      new Map(slots.map((slot) => [slot.id, slot])),
      SortedList.fromAlreadySorted(slots, (a, b) => a.pos < b.pos)
    );
  }

  /**
   * Returns a copy to make changes to. Only use it for as long as the original
   * doesn't change.
   */
  fork(): ListPositions {
    return new ListPositions(new Map(), this.#sorted.clone(), this);
  }

  #get(id: string): Slot | undefined {
    return this.#base === undefined || this.#byId.has(id)
      ? this.#byId.get(id)
      : this.#base.#get(id);
  }

  has(id: string): boolean {
    return this.#get(id) !== undefined;
  }

  /**
   * Iterates over all items in order, each with a distinct position. Two items
   * can temporarily have the same position when the server sends a fix ahead of
   * ops that it processed before.
   */
  *iterDistinct(): IterableIterator<Slot> {
    let last: Pos | undefined;
    for (const slot of this.#sorted) {
      const pos =
        last !== undefined && slot.pos <= last
          ? findPositionAfter(this.#sorted, last, slotPos)
          : slot.pos;
      yield pos === slot.pos ? slot : { id: slot.id, pos };
      last = pos;
    }
  }

  #delete(id: string | undefined): void {
    const slot = id !== undefined ? this.#get(id) : undefined;
    if (slot !== undefined) {
      if (this.#base === undefined) {
        this.#byId.delete(slot.id);
      } else {
        this.#byId.set(slot.id, undefined);
      }
      this.#sorted.removeAt(this.#sorted.indexOf(slot));
    }
  }

  #put(id: string, pos: Pos): void {
    this.#delete(id);
    const slot = { id, pos };
    this.#byId.set(id, slot);
    this.#sorted.insertAt(
      this.#sorted.bisectLeft((other) => other.pos < pos),
      slot
    );
  }

  #idAt(pos: Pos): string | undefined {
    const slot = this.#sorted.at(
      this.#sorted.bisectLeft((other) => other.pos < pos)
    );
    return slot?.pos === pos ? slot.id : undefined;
  }

  /**
   * Processes an op that the server already processed. The op states the
   * resulting position, so there are no conflicts to resolve. Returns the IDs
   * of the items that got deleted.
   */
  confirm(op: ListOp): string[] {
    if (op.type === OpCode.DELETE_CRDT) {
      this.#delete(op.id);
      return [op.id];
    }

    const pos = asPos(op.parentKey);
    const deletedIds: string[] = [];
    if (isCreateOp(op) && op.intent === "set") {
      for (const id of [op.deletedId, this.#idAt(pos)]) {
        if (id !== undefined && id !== op.id) {
          this.#delete(id);
          deletedIds.push(id);
        }
      }
    }
    this.#put(op.id, pos);
    return deletedIds;
  }

  // The methods below process ops that the server still has to process. They
  // resolve conflicts in the same way as the server will, given the position
  // that we'd like the item to have.

  predictDelete(id: string): void {
    this.#delete(id);
  }

  predictMove(id: string, pos: Pos): void {
    const slot = this.#get(id);
    if (slot !== undefined && slot.pos !== pos) {
      this.#put(id, findFreePosition(this.#sorted, pos, slotPos));
    }
  }

  /**
   * There is one exception to resolving conflicts like the server: when another
   * item showed up at the position of a "set" since. The server will delete
   * that item, but until it does, show both.
   *
   * @param options.replacedId The item that a "set" visibly replaced when it
   * was made, if that's not the item that it was meant to replace.
   * @param options.keepPushesLast Whether a pushed item must be the last item.
   */
  predictCreate(
    op: CreateOp,
    pos: Pos,
    options: { replacedId: string | undefined; keepPushesLast: boolean }
  ): void {
    if (this.has(op.id)) {
      return; // The server ignores these
    }

    if (op.intent === "set") {
      this.#delete(op.deletedId);
      if (this.#idAt(pos) === options.replacedId) {
        this.#delete(options.replacedId);
      }
    }

    const find =
      op.intent === "push" && options.keepPushesLast
        ? findEndPosition
        : findFreePosition;
    this.#put(op.id, find(this.#sorted, pos, slotPos));
  }
}

/**
 * The LiveList class represents an ordered collection of items that is synchronized across clients.
 */
export class LiveList<TItem extends Lson> extends AbstractCrdt {
  // The items as users see them: what the server confirmed, plus the effects of
  // this client's own ops that the server still has to process.
  #items: SortedList<LiveNode>;

  // What the server confirmed. Only tracked while this client has ops that the
  // server still has to process. Otherwise, it's the same as #items.
  #confirmed: ListPositions | undefined;

  // Items that aren't in #items, but may still (re)appear there, depending on
  // what the server does. They stay in the pool to keep receiving updates.
  #hiddenItems: Set<LiveNode> = new Set();

  // Items that this client created, and that the server didn't create yet.
  #localItems: Set<LiveNode> = new Set();

  // Items that this client deleted while the server still has to process that.
  #deletedItems: Map<string, LiveNode> = new Map();

  // For items that this client created with a "set": the item that was at that
  // position, if that's not the item that the "set" was meant to replace.
  #replacedIds: Map<string, string> = new Map();

  // Items with pending ops whose position got taken by another client's "set".
  // Hidden until the server processed our op.
  #displacedIds: Set<string> = new Set();

  // The opIds of our own pending deletes of items that another client recreated
  // since. Such an item is shown until the server processed our delete.
  #overtakenDeletes: Set<string> = new Set();

  #isAwaitingResync = false;

  constructor(items: TItem[]) {
    super();

    const nodes: LiveNode[] = [];
    let lastPos: Pos | undefined;
    for (const item of items) {
      const pos = makePosition(lastPos);
      const node = lsonToLiveNode(item);
      node._setParentLink(this, pos);
      nodes.push(node);
      lastPos = pos;
    }
    this.#items = SortedList.fromAlreadySorted(nodes, childNodeLt);
  }

  /** @internal */
  static _deserialize(
    [id, _]: ListStorageNode,
    parentToChildren: ParentToChildNodeMap,
    pool: ManagedPool
  ): LiveList<Lson> {
    const list = new LiveList([]);
    list._attach(id, pool);

    const children = parentToChildren.get(id);
    if (children === undefined) {
      return list;
    }

    for (const node of children) {
      const crdt = node[1];
      const child = deserialize(node, parentToChildren, pool);

      child._setParentLink(list, crdt.parentKey);
      list.#insert(child);
    }

    return list;
  }

  /**
   * @internal
   * Serializes this list (and its children) into Create ops. Each child's
   * create is tagged with the "set" intent (in the loop below) so that a list
   * created and immediately mutated doesn't transiently re-show its initial
   * items (flicker, https://github.com/liveblocks/liveblocks/pull/1177).
   *
   * This is quite unintuitive and should disappear as soon as we introduce an
   * explicit LiveList.Set operation.
   */
  _toOps(parentId: string, parentKey: string): CreateOp[] {
    if (this._id === undefined) {
      throw new Error("Cannot serialize item is not attached");
    }

    const ops: CreateOp[] = [];
    const op: CreateListOp = {
      id: this._id,
      type: OpCode.CREATE_LIST,
      parentId,
      parentKey,
    };

    ops.push(op);

    for (const item of this.#items) {
      const parentKey = item._getParentKeyOrThrow();
      // Tag each child's create with "set" (no deletedId, since nothing
      // specific is being replaced). This routes the ack through the set path
      // so a list created and immediately mutated doesn't transiently re-show
      // its initial items (to avoid flicker, see PR 1177).
      const childOps = addIntentToRootOp(
        item._toOps(this._id, parentKey),
        "set"
      );
      for (const childOp of childOps) {
        ops.push(childOp);
      }
    }

    return ops;
  }

  /**
   * Inserts a new child into the list in the correct location (binary search
   * finds correct position efficiently). Returns the insertion index.
   */
  #insert(childNode: LiveNode): number {
    const index = this.#items.add(childNode);
    this.invalidate();
    return index;
  }

  /**
   * Updates an item's position and repositions it in the sorted list.
   * Encapsulates the remove -> mutate -> add cycle needed when changing sort keys.
   *
   * IMPORTANT: Item must exist in this list. List count remains unchanged.
   * Returns the new index of the item.
   */
  #updateItemPosition(item: LiveNode, newKey: string): number {
    item._setParentLink(this, newKey);
    const newIndex = this.#items.reposition(item);
    this.invalidate();
    return newIndex;
  }

  #indexOfPosition(position: string): number {
    const pos = asPos(position);
    const index = this.#items.bisectLeft((item) => item._parentPos < pos);
    return this.#items.at(index)?._parentPos === pos ? index : -1;
  }

  /**
   * Starts tracking what the server confirmed separately from #items. Must be
   * called before making any local change.
   */
  #startPredicting(): void {
    if (
      this.#confirmed !== undefined ||
      this._pool?.predictingLists === undefined
    ) {
      return;
    }

    this.#confirmed = ListPositions.fromAlreadySorted(
      Array.from(this.#items, (item) => ({
        id: nn(item._id),
        pos: item._parentPos,
      }))
    );
    this._pool.predictingLists.add(this);
  }

  /**
   * Must be called once the server has processed all of this client's ops, or
   * when everything it confirmed is about to be replaced by a snapshot.
   *
   * @internal
   */
  _stopPredicting(): void {
    this._pool?.predictingLists?.delete(this);
    this.#confirmed = undefined;
    for (const item of this.#hiddenItems) {
      item._detach();
    }
    this.#hiddenItems.clear();
    this.#localItems.clear();
    this.#deletedItems.clear();
    this.#replacedIds.clear();
    this.#displacedIds.clear();
    this.#overtakenDeletes.clear();
    this.#isAwaitingResync = false;
  }

  /**
   * Whether the server has this item, even if it's deleted locally.
   * @internal
   */
  _isConfirmed(id: string): boolean {
    return this.#confirmed?.has(id) ?? false;
  }

  /**
   * Whether this client created the item, and the server didn't yet.
   * @internal
   */
  _isLocalItem(item: LiveNode): boolean {
    return this.#localItems.has(item);
  }

  /** Detaches an item that this client deletes. */
  #detachItem(item: LiveNode): void {
    if (this.#confirmed !== undefined && item._id !== undefined) {
      this.#deletedItems.set(item._id, item);
    }
    item._detach();
  }

  /** @internal */
  _attach(id: string, pool: ManagedPool): void {
    super._attach(id, pool);

    if (this.#items.length > 0 && pool.predictingLists !== undefined) {
      // A new local list. The server doesn't know about any of its items yet.
      this.#confirmed = ListPositions.fromAlreadySorted([]);
      pool.predictingLists.add(this);
    }

    for (const item of this.#items) {
      item._attach(pool.generateId(), pool);
      if (this.#confirmed !== undefined) {
        this.#localItems.add(item);
      }
    }
  }

  /** @internal */
  _detach(): void {
    this._stopPredicting();
    super._detach();

    for (const item of this.#items) {
      item._detach();
    }
  }

  /**
   * Applies an op that the server processed: from another client, a fix, or the
   * acknowledgement of our own op.
   *
   * @internal
   */
  _confirm(op: ListOp, source: UpdateSource): ApplyResult {
    if (this._pool === undefined) {
      throw new Error("Can't attach child if managed pool is not present");
    }

    const node = isCreateOp(op)
      ? this.#receiveItem(op, source)
      : this._pool.getNode(op.id);

    if (this.#confirmed === undefined) {
      return this.#applyDirectly(op, node, source);
    }

    if (source.origin === "local") {
      this.#displacedIds.delete(op.id);
    } else if (isCreateOp(op) && op.intent === "set") {
      const displaced = this.#items.at(this.#indexOfPosition(op.parentKey));
      if (displaced?._id !== undefined && displaced._id !== op.id) {
        this.#displacedIds.add(displaced._id);
      }
    }

    if (source.origin === "remote" && isCreateOp(op)) {
      for (const pending of this._pool.unacknowledgedOps.values()) {
        if (pending.type === OpCode.DELETE_CRDT && pending.id === op.id) {
          this.#overtakenDeletes.add(pending.opId);
        }
      }
    }

    const deletedIds = this.#confirmed.confirm(op);
    if (source.origin === "local" && this.#isShown(op, deletedIds)) {
      return { modified: false };
    }

    for (const id of deletedIds) {
      this.#restartItem(id);
    }

    // New items from other clients go before our own pushed items, because the
    // server still has to add ours to the end
    const isNewItem =
      source.origin === "remote" && isCreateOp(op) && op.intent !== "set";
    return this._rebase(source, node, isNewItem);
  }

  /**
   * Whether #items already shows the effects of an op, so there is no need for
   * a rebase. This is the normal case when the server acknowledges our own ops.
   */
  #isShown(op: ListOp, deletedIds: string[]): boolean {
    const pool = nn(this._pool);
    if (deletedIds.some((id) => pool.getNode(id) !== undefined)) {
      return false;
    }
    if (op.type === OpCode.DELETE_CRDT) {
      return true;
    }
    const item = pool.getNode(op.id);
    return (
      item !== undefined &&
      !this.#hiddenItems.has(item) &&
      item._parentKey === op.parentKey
    );
  }

  /**
   * If we recreated an item before the server deleted it, we may have kept
   * using the version that is deleted now, including any changes that others
   * made to it. The server will create it as described by our op.
   */
  #restartItem(id: string): void {
    const pool = nn(this._pool);
    const item = pool.getNode(id);
    if (item === undefined || this.#localItems.has(item)) {
      return;
    }

    // Replay everything that happened to the item since we last recreated it
    let ops: Op[] = [];
    for (const op of pool.unacknowledgedOps.values()) {
      if (op.id === id && isCreateOp(op)) {
        ops = [];
      }
      ops.push(op);
    }

    const [createOp, ...laterOps] = ops;
    if (createOp?.id !== id || !isCreateOp(createOp)) {
      return;
    }

    const wasHidden = this.#hiddenItems.delete(item);
    const pos = item._parentPos;
    item._detach();

    const newItem = creationOpToLiveNode(createOp);
    newItem._attach(id, pool);
    newItem._setParentLink(this, pos);
    this.#localItems.add(newItem);
    if (wasHidden) {
      this.#hiddenItems.add(newItem);
    }

    const source: OpSource = { ...LOCAL_EDIT, optimistic: true };
    const contentIds = new Set([id]);
    for (const op of laterOps) {
      if (isCreateOp(op)) {
        if (contentIds.has(op.parentId)) {
          contentIds.add(op.id);
          pool.getNode(op.parentId)?._attachChild(op, source);
        }
      } else if (op.id !== id && op.type === OpCode.SET_PARENT_KEY) {
        const node = contentIds.has(op.id) ? pool.getNode(op.id) : undefined;
        if (node?.parent.type === "HasParent") {
          const parent = node.parent.node;
          if (parent instanceof LiveList) {
            parent._setChildKey(asPos(op.parentKey), node, source);
          }
        }
      } else if (contentIds.has(op.id) && (op.id !== id || !isListOp(op))) {
        pool.getNode(op.id)?._apply(op, source);
      }
    }
  }

  /**
   * Returns the item that the server created. This is the one that we already
   * have if we created it ourselves.
   */
  #receiveItem(op: CreateOp, source: UpdateSource): LiveNode {
    const pool = nn(this._pool);

    const existing = pool.getNode(op.id);
    if (existing !== undefined) {
      const isSame =
        source.origin === "local" ||
        this.#confirmed === undefined ||
        (existing instanceof LiveRegister &&
          op.type === OpCode.CREATE_REGISTER &&
          isJsonEq(existing.data, op.data));
      if (isSame) {
        this.#localItems.delete(existing);
        return existing;
      }

      // We restored this item, but so did another client, and theirs was first.
      // The server will ignore ours, so continue with their version of it.
      this.#hiddenItems.delete(existing);
      this.#localItems.delete(existing);
      existing._detach();
    }

    const node = creationOpToLiveNode(op);
    node._attach(op.id, pool);
    node._setParentLink(this, op.parentKey);
    if (this.#confirmed !== undefined) {
      this.#hiddenItems.add(node);
    }
    return node;
  }

  /**
   * Applies an op that the server processed directly to #items. Only possible
   * if the server has no ops from this client left to process.
   */
  #applyDirectly(
    op: ListOp,
    node: LiveNode | undefined,
    source: UpdateSource
  ): ApplyResult {
    if (node === undefined) {
      return { modified: false };
    }

    const deltas: LiveListUpdateDelta[] = [];
    if (op.type === OpCode.DELETE_CRDT) {
      deltas.push(...this.#removeDirectly(node));
    } else {
      const pos = asPos(op.parentKey);
      const previousIndex = this.#items.indexOf(node);
      if (previousIndex !== -1) {
        this.#items.removeAt(previousIndex);
      }

      if (isCreateOp(op) && op.intent === "set") {
        const replaced =
          op.deletedId !== undefined && op.deletedId !== op.id
            ? this._pool?.getNode(op.deletedId)
            : undefined;
        if (replaced !== undefined && replaced._parentPos !== pos) {
          deltas.push(...this.#removeDirectly(replaced));
        }
      }

      // While applying a snapshot, there can temporarily be another item at
      // this position, which will then get moved or deleted next
      node._setParentLink(this, pos);
      const index = this.#items.bisectLeft((item) => item._parentPos < pos);
      const existing = this.#items.at(index);
      const isReplacing =
        isCreateOp(op) && op.intent === "set" && existing?._parentPos === pos;
      if (isReplacing) {
        this.#items.removeAt(index);
        nn(existing)._detach();
      }
      this.#items.insertAt(index, node);

      if (previousIndex === -1) {
        deltas.push(isReplacing ? setDelta(index, node) : insertDelta(index, node)); // prettier-ignore
      } else if (previousIndex !== index) {
        deltas.push(moveDelta(previousIndex, index, node));
      }
    }

    return this.#toResult(deltas, source);
  }

  #removeDirectly(node: LiveNode): LiveListUpdateDelta[] {
    const index = this.#items.indexOf(node);
    if (index === -1) {
      return [];
    }
    this.#items.removeAt(index);
    node._detach();
    return [deleteDelta(index, node)];
  }

  #toResult(deltas: LiveListUpdateDelta[], source: UpdateSource): ApplyResult {
    if (deltas.length === 0) {
      return { modified: false };
    }
    this.invalidate();
    return { modified: makeUpdate(this, deltas, source), reverse: [] };
  }

  /**
   * Recomputes #items: takes what the server confirmed, and replays this
   * client's own ops that the server still has to process on top of that.
   *
   * @param preferredMove The item to report as moved, in case there are
   * multiple ways to describe the change.
   * @param keepPushesLast Whether to move our own pushed items to the end.
   *
   * @internal
   */
  _rebase(
    source: UpdateSource,
    preferredMove?: LiveNode,
    keepPushesLast = false
  ): ApplyResult {
    if (this.#confirmed === undefined || this._pool === undefined) {
      return { modified: false };
    }

    const pendingIds = new Set<string>();
    const pendingCreates = new Set<string>();
    const positions = this.#confirmed.fork();
    for (const op of this._pool.unacknowledgedOps.values()) {
      if (!isListOp(op) || (isCreateOp(op) && op.parentId !== this._id)) {
        continue;
      }

      pendingIds.add(op.id);
      if (isCreateOp(op)) {
        pendingCreates.add(op.id);
      }

      if (op.type === OpCode.DELETE_CRDT) {
        if (!this.#overtakenDeletes.has(op.opId)) {
          positions.predictDelete(op.id);
        }
      } else {
        // Keep items where they are now, if possible
        const item = this._pool.getNode(op.id);
        const pos =
          item !== undefined && !this.#hiddenItems.has(item)
            ? item._parentPos
            : asPos(op.parentKey);
        if (op.type === OpCode.SET_PARENT_KEY) {
          positions.predictMove(op.id, pos);
        } else {
          positions.predictCreate(op, pos, {
            replacedId: this.#replacedIds.get(op.id),
            keepPushesLast,
          });
        }
      }
    }

    for (const id of this.#displacedIds) {
      if (pendingIds.has(id)) {
        positions.predictDelete(id);
      } else {
        this.#displacedIds.delete(id);
      }
    }

    const previous = this.#items.rawArray;
    const next: LiveNode[] = [];
    let isMissingItems = false;
    for (const { id, pos } of positions.iterDistinct()) {
      const current = previous[next.length];
      const item =
        current?._id === id && this._pool.getNode(id) === current
          ? current
          : (this._pool.getNode(id) ?? this.#recreateDeletedItem(id, pos));
      if (item === undefined) {
        isMissingItems = true;
        continue;
      }

      if (
        this.#localItems.has(item) &&
        !pendingCreates.has(id) &&
        !(item instanceof LiveRegister)
      ) {
        // The server ignored our op to create this item, because it never
        // deleted the original, which may have changed since
        isMissingItems = true;
      }
      if (item._parentPos !== pos || item.parent.type !== "HasParent") {
        item._setParentLink(this, pos);
      }
      next.push(item);
      this.#hiddenItems.delete(item);
    }
    this.#items = SortedList.fromAlreadySorted(next, childNodeLt);

    const { deltas, removed } = diffItems(previous, next, preferredMove);

    // Only keep other items around if they may still (re)appear
    for (const item of removed) {
      if (!positions.has(nn(item._id))) {
        this.#hiddenItems.add(item);
      }
    }
    for (const item of this.#hiddenItems) {
      const id = nn(item._id);
      if (!this.#confirmed.has(id) && !pendingCreates.has(id)) {
        this.#hiddenItems.delete(item);
        item._detach();
      }
    }

    const result = this.#toResult(deltas, source);
    if (isMissingItems && !this.#isAwaitingResync) {
      this.#isAwaitingResync = true;
      return { ...result, needsStorageResync: true };
    }
    return result;
  }

  /**
   * Recreates an item that this client deleted, because it turns out that it
   * still exists. This isn't possible for Live structures, because those may
   * have changed on the server since.
   */
  #recreateDeletedItem(id: string, pos: Pos): LiveNode | undefined {
    const deleted = this.#deletedItems.get(id);
    if (!(deleted instanceof LiveRegister)) {
      return undefined;
    }
    const item = new LiveRegister(deleted.data);
    item._attach(id, nn(this._pool));
    item._setParentLink(this, pos);
    return item;
  }

  /**
   * Returns the item to add for a local Create op, or undefined if the list
   * already has it.
   */
  #createLocalItem(op: CreateOp, pos: Pos): LiveNode | undefined {
    const pool = nn(this._pool);

    let item = pool.getNode(op.id);
    if (item === undefined) {
      item = creationOpToLiveNode(op);
      item._attach(op.id, pool);
      this.#localItems.add(item);
    } else if (!this.#hiddenItems.delete(item)) {
      return undefined;
    }
    this.#displacedIds.delete(op.id);
    item._setParentLink(this, pos);
    return item;
  }

  #applyLocalInsert(op: CreateOp, source: UpdateSource): ApplyResult {
    const pos =
      op.intent === "push"
        ? findEndPosition(this.#items, asPos(op.parentKey), nodePos)
        : findFreePosition(this.#items, asPos(op.parentKey), nodePos);
    const item = this.#createLocalItem(op, pos);
    if (item === undefined) {
      return { modified: false };
    }

    const index = this.#insert(item);
    return {
      modified: makeUpdate(this, [insertDelta(index, item)], source),
      reverse: [{ type: OpCode.DELETE_CRDT, id: op.id }],
    };
  }

  #applyLocalSet(op: CreateOp, source: UpdateSource): ApplyResult {
    const { id, parentKey: key, deletedId } = op;
    const item = this.#createLocalItem(op, asPos(key));
    if (item === undefined) {
      return { modified: false };
    }

    let reverse: Op[] = [{ type: OpCode.DELETE_CRDT, id }];
    const deltas: LiveListUpdateDelta[] = [];

    const index = this.#indexOfPosition(key);
    const existingItem = this.#items.at(index);
    if (index !== -1 && existingItem !== undefined) {
      const existingItemOps = existingItem._toOps(nn(this._id), key);
      this.#items.removeAt(index);
      if (existingItem._id === deletedId) {
        reverse = addIntentToRootOp(existingItemOps, "set", id);
        this.#detachItem(existingItem);
      } else {
        // Don't reverse this with a single "set" op, because this item may still
        // exist on the server. The server ignores Create ops for items that
        // still exist, and would then not delete the newly set item either.
        reverse.push(...existingItemOps);
        this.#hiddenItems.add(existingItem);
        this.#replacedIds.set(id, nn(existingItem._id));
      }
      this.#insert(item);
      deltas.push(setDelta(index, item));
    }

    const replacedItem =
      deletedId !== undefined ? this._pool?.getNode(deletedId) : undefined;
    if (replacedItem !== undefined && replacedItem !== item) {
      const result = this._detachChild(replacedItem, source);
      if (result.modified !== false) {
        deltas.push(...result.modified.updates);
      }
    }

    if (index === -1) {
      deltas.push(insertDelta(this.#insert(item), item));
    }

    return { modified: makeUpdate(this, deltas, source), reverse };
  }

  /** @internal */
  _attachChild(op: CreateOp, opSource: OpSource): ApplyResult {
    const source = toUpdateSource(opSource);
    if (this._pool === undefined) {
      throw new Error("Can't attach child if managed pool is not present");
    }

    if (!isOptimistic(opSource)) {
      return this._confirm(op, source);
    }

    this.#startPredicting();
    return op.intent === "set"
      ? this.#applyLocalSet(op, source)
      : this.#applyLocalInsert(op, source);
  }

  /**
   * Deletes an item locally.
   *
   * @internal
   */
  _detachChild(
    child: LiveNode,
    source: UpdateSource
  ): { reverse: Op[]; modified: LiveListUpdates<TItem> } | { modified: false } {
    this.#startPredicting();

    const index = this.#items.indexOf(child);
    if (index === -1) {
      if (this.#hiddenItems.delete(child)) {
        this.#detachItem(child);
      }
      return { modified: false };
    }

    const reverse = child._toOps(nn(this._id), nn(child._parentKey));
    this.#items.removeAt(index);
    this.invalidate();
    this.#detachItem(child);

    return {
      modified: makeUpdate(this, [deleteDelta(index, child)], source),
      reverse,
    };
  }

  /** @internal */
  _setChildKey(newKey: Pos, child: LiveNode, opSource: OpSource): ApplyResult {
    const source = toUpdateSource(opSource);
    const id = nn(child._id);
    if (!isOptimistic(opSource)) {
      return this._confirm(
        { type: OpCode.SET_PARENT_KEY, id, parentKey: newKey },
        source
      );
    }

    this.#startPredicting();

    const previousKey = nn(child._parentKey);
    const previousIndex = this.#items.indexOf(child);
    if (previousIndex === -1 || previousKey === newKey) {
      // Nothing to move locally. If the item isn't in the list, but does still
      // exist on the server, the server will tell us where it ended up.
      return { modified: false };
    }

    const newIndex = this.#updateItemPosition(
      child,
      findFreePosition(this.#items, newKey, nodePos)
    );
    if (previousIndex === newIndex) {
      return { modified: false };
    }

    return {
      modified: makeUpdate(
        this,
        [moveDelta(previousIndex, newIndex, child)],
        source
      ),
      reverse: [{ type: OpCode.SET_PARENT_KEY, id, parentKey: previousKey }],
    };
  }

  /** @internal */
  _apply(op: Op, source: OpSource): ApplyResult {
    return super._apply(op, source);
  }

  /** @internal */
  _serialize(): SerializedList {
    if (this.parent.type !== "HasParent") {
      throw new Error("Cannot serialize LiveList if parent is missing");
    }

    return {
      type: CrdtType.LIST,
      parentId: nn(this.parent.node._id, "Parent node expected to have ID"),
      parentKey: this.parent.key,
    };
  }

  /**
   * Returns the number of elements.
   */
  get length(): number {
    return this.#items.length;
  }

  /**
   * Adds one element to the end of the LiveList.
   * @param element The element to add to the end of the LiveList.
   */
  push(element: TItem): void {
    return this.#injectAt(element, this.length, "push");
  }

  /**
   * Inserts one element at a specified index.
   * @param element The element to insert.
   * @param index The index at which you want to insert the element.
   */
  insert(element: TItem, index: number): void {
    return this.#injectAt(element, index, "insert");
  }

  /**
   * Shared implementation of `insert` and `push`. A `"push"` intent leaves the
   * client-computed position untouched (so optimistic rendering is unchanged),
   * but tags the Op so the server appends it to the true end of the list
   * instead of resolving its position against the client's stale view.
   */
  #injectAt(element: TItem, index: number, intent: "insert" | "push"): void {
    this._warnIfOrphaned();
    this._pool?.assertStorageIsWritable();
    if (index < 0 || index > this.#items.length) {
      throw new Error(
        `Cannot insert list item at index "${index}". index should be between 0 and ${this.#items.length}`
      );
    }

    this.#startPredicting();

    const before = this.#items.at(index - 1)?._parentPos;
    const after = this.#items.at(index)?._parentPos;

    const position = makePosition(before, after);

    const value = lsonToLiveNode(element);
    value._setParentLink(this, position);

    this.#insert(value);

    if (this._pool && this._id) {
      const id = this._pool.generateId();
      value._attach(id, this._pool);
      if (this.#confirmed !== undefined) {
        this.#localItems.add(value);
      }

      const ops = value._toOpsWithOpId(this._id, position, this._pool);
      this._pool.dispatch(
        intent === "push" ? addIntentToRootOp(ops, "push") : ops,
        [{ type: OpCode.DELETE_CRDT, id }],
        new Map<string, LiveListUpdates<TItem>>([
          [this._id, makeUpdate(this, [insertDelta(index, value)], LOCAL_EDIT)],
        ])
      );
    }
  }

  /**
   * Move one element from one index to another.
   * @param index The index of the element to move
   * @param targetIndex The index where the element should be after moving.
   */
  move(index: number, targetIndex: number): void {
    this._warnIfOrphaned();
    this._pool?.assertStorageIsWritable();
    if (targetIndex < 0) {
      throw new Error("targetIndex cannot be less than 0");
    }

    if (targetIndex >= this.#items.length) {
      throw new Error(
        "targetIndex cannot be greater or equal than the list length"
      );
    }

    if (index < 0) {
      throw new Error("index cannot be less than 0");
    }

    if (index >= this.#items.length) {
      throw new Error("index cannot be greater or equal than the list length");
    }

    this.#startPredicting();

    let beforePosition = null;
    let afterPosition = null;

    if (index < targetIndex) {
      afterPosition =
        targetIndex === this.#items.length - 1
          ? undefined
          : this.#items.at(targetIndex + 1)?._parentPos;
      beforePosition = this.#items.at(targetIndex)!._parentPos; // eslint-disable-line no-restricted-syntax
    } else {
      afterPosition = this.#items.at(targetIndex)!._parentPos; // eslint-disable-line no-restricted-syntax
      beforePosition =
        targetIndex === 0
          ? undefined
          : this.#items.at(targetIndex - 1)?._parentPos;
    }

    const position = makePosition(beforePosition, afterPosition);

    const item = this.#items.at(index)!; // eslint-disable-line no-restricted-syntax
    const previousPosition = item._getParentKeyOrThrow();
    this.#updateItemPosition(item, position);

    if (this._pool && this._id) {
      const storageUpdates = new Map<string, LiveListUpdates<TItem>>([
        [
          this._id,
          makeUpdate(this, [moveDelta(index, targetIndex, item)], LOCAL_EDIT),
        ],
      ]);

      this._pool.dispatch(
        [
          {
            type: OpCode.SET_PARENT_KEY,
            id: nn(item._id),
            opId: this._pool.generateOpId(),
            parentKey: position,
          },
        ],
        [
          {
            type: OpCode.SET_PARENT_KEY,
            id: nn(item._id),
            parentKey: previousPosition,
          },
        ],
        storageUpdates
      );
    }
  }

  /**
   * Deletes an element at the specified index
   * @param index The index of the element to delete
   */
  delete(index: number): void {
    this._warnIfOrphaned();
    this._pool?.assertStorageIsWritable();
    if (index < 0 || index >= this.#items.length) {
      throw new Error(
        `Cannot delete list item at index "${index}". index should be between 0 and ${
          this.#items.length - 1
        }`
      );
    }

    this.#startPredicting();

    const item = this.#items.at(index)!; // eslint-disable-line no-restricted-syntax
    this.#detachItem(item);
    this.#items.removeAt(index);
    this.invalidate();

    if (this._pool) {
      const childRecordId = item._id;
      if (childRecordId) {
        const storageUpdates = new Map<string, LiveListUpdates<TItem>>();
        storageUpdates.set(
          nn(this._id),
          makeUpdate(this, [deleteDelta(index, item)], LOCAL_EDIT)
        );

        this._pool.dispatch(
          [
            {
              id: childRecordId,
              opId: this._pool.generateOpId(),
              type: OpCode.DELETE_CRDT,
            },
          ],
          item._toOps(nn(this._id), item._getParentKeyOrThrow()),
          storageUpdates
        );
      }
    }
  }

  clear(): void {
    this._warnIfOrphaned();
    this._pool?.assertStorageIsWritable();
    if (this._pool) {
      this.#startPredicting();

      const ops: ClientWireOp[] = [];
      const reverseOps: Op[] = [];

      const updateDelta: LiveListUpdateDelta[] = [];

      for (const item of this.#items) {
        this.#detachItem(item);
        const childId = item._id;
        if (childId) {
          ops.push({
            type: OpCode.DELETE_CRDT,
            id: childId,
            opId: this._pool.generateOpId(),
          });
          reverseOps.push(
            ...item._toOps(nn(this._id), item._getParentKeyOrThrow())
          );

          // Index is always 0 because updates are applied one after another
          // when applied on an immutable state
          updateDelta.push(deleteDelta(0, item));
        }
      }

      this.#items.clear();
      this.invalidate();

      const storageUpdates = new Map<string, LiveListUpdates<TItem>>();
      storageUpdates.set(
        nn(this._id),
        makeUpdate(this, updateDelta, LOCAL_EDIT)
      );

      this._pool.dispatch(ops, reverseOps, storageUpdates);
    } else {
      for (const item of this.#items) {
        item._detach();
      }
      this.#items.clear();
      this.invalidate();
    }
  }

  set(index: number, item: TItem): void {
    this._warnIfOrphaned();
    this._pool?.assertStorageIsWritable();
    if (index < 0 || index >= this.#items.length) {
      throw new Error(
        `Cannot set list item at index "${index}". index should be between 0 and ${
          this.#items.length - 1
        }`
      );
    }

    this.#startPredicting();

    const existingItem = this.#items.at(index)!; // eslint-disable-line no-restricted-syntax
    const position = existingItem._getParentKeyOrThrow();

    const existingId = existingItem._id;
    this.#detachItem(existingItem);

    const value = lsonToLiveNode(item);
    value._setParentLink(this, position);
    this.#items.removeAt(index);
    this.#items.add(value);
    this.invalidate();

    if (this._pool && this._id) {
      const id = this._pool.generateId();
      value._attach(id, this._pool);
      if (this.#confirmed !== undefined) {
        this.#localItems.add(value);
      }

      const storageUpdates = new Map<string, LiveListUpdates<TItem>>();
      storageUpdates.set(
        this._id,
        makeUpdate(this, [setDelta(index, value)], LOCAL_EDIT)
      );

      const ops = addIntentToRootOp(
        value._toOpsWithOpId(this._id, position, this._pool),
        "set",
        existingId
      );
      const reverseOps = addIntentToRootOp(
        existingItem._toOps(this._id, position),
        "set",
        id
      );

      this._pool.dispatch(ops, reverseOps, storageUpdates);
    }
  }

  #unwrap(node: LiveNode): TItem {
    return liveNodeToLson(node) as TItem;
  }

  /**
   * Tests whether all elements pass the test implemented by the provided function.
   * @param predicate Function to test for each element, taking two arguments (the element and its index).
   * @returns true if the predicate function returns a truthy value for every element. Otherwise, false.
   */
  every(predicate: (value: TItem, index: number) => unknown): boolean {
    return this.#items.rawArray.every((node, i) =>
      predicate(this.#unwrap(node), i)
    );
  }

  /**
   * Creates an array with all elements that pass the test implemented by the provided function.
   * @param predicate Function to test each element of the LiveList. Return a value that coerces to true to keep the element, or to false otherwise.
   * @returns An array with the elements that pass the test.
   */
  filter(predicate: (value: TItem, index: number) => unknown): TItem[] {
    const result: TItem[] = [];
    this.#items.rawArray.forEach((node, i) => {
      const item = this.#unwrap(node);
      if (predicate(item, i)) result.push(item);
    });
    return result;
  }

  /**
   * Returns the first element that satisfies the provided testing function.
   * @param predicate Function to execute on each value.
   * @returns The value of the first element in the LiveList that satisfies the provided testing function. Otherwise, undefined is returned.
   */
  find(predicate: (value: TItem, index: number) => unknown): TItem | undefined {
    for (const [i, node] of this.#items.rawArray.entries()) {
      const item = this.#unwrap(node);
      if (predicate(item, i)) return item;
    }
    return undefined;
  }

  /**
   * Returns the index of the first element in the LiveList that satisfies the provided testing function.
   * @param predicate Function to execute on each value until the function returns true, indicating that the satisfying element was found.
   * @returns The index of the first element in the LiveList that passes the test. Otherwise, -1.
   */
  findIndex(predicate: (value: TItem, index: number) => unknown): number {
    return this.#items.rawArray.findIndex((node, i) =>
      predicate(this.#unwrap(node), i)
    );
  }

  /**
   * Executes a provided function once for each element.
   * @param callbackfn Function to execute on each element.
   */
  forEach(callbackfn: (value: TItem, index: number) => void): void {
    this.#items.rawArray.forEach((node, i) =>
      callbackfn(this.#unwrap(node), i)
    );
  }

  /**
   * Get the element at the specified index.
   * @param index The index on the element to get.
   * @returns The element at the specified index or undefined.
   */
  get(index: number): TItem | undefined {
    const item = this.#items.at(index);
    return item !== undefined ? this.#unwrap(item) : undefined;
  }

  /**
   * Returns the first index at which a given element can be found in the LiveList, or -1 if it is not present.
   * @param searchElement Element to locate.
   * @param fromIndex The index to start the search at.
   * @returns The first index of the element in the LiveList; -1 if not found.
   */
  indexOf(searchElement: TItem, fromIndex?: number): number {
    return this.#items.rawArray.findIndex(
      (node, i) => i >= (fromIndex ?? 0) && this.#unwrap(node) === searchElement
    );
  }

  /**
   * Returns the last index at which a given element can be found in the LiveList, or -1 if it is not present. The LiveList is searched backwards, starting at fromIndex.
   * @param searchElement Element to locate.
   * @param fromIndex The index at which to start searching backwards.
   * @returns The last index of the element in the LiveList; -1 if not found.
   */
  lastIndexOf(searchElement: TItem, fromIndex?: number): number {
    const arr = this.#items.rawArray;
    for (let i = fromIndex ?? arr.length - 1; i >= 0; i--) {
      if (this.#unwrap(arr[i]) === searchElement) return i;
    }
    return -1;
  }

  /**
   * Creates an array populated with the results of calling a provided function on every element.
   * @param callback Function that is called for every element.
   * @returns An array with each element being the result of the callback function.
   */
  map<U>(callback: (value: TItem, index: number) => U): U[] {
    return this.#items.rawArray.map((node, i) =>
      callback(this.#unwrap(node), i)
    );
  }

  /**
   * Tests whether at least one element in the LiveList passes the test implemented by the provided function.
   * @param predicate Function to test for each element.
   * @returns true if the callback function returns a truthy value for at least one element. Otherwise, false.
   */
  some(predicate: (value: TItem, index: number) => unknown): boolean {
    return this.#items.rawArray.some((node, i) =>
      predicate(this.#unwrap(node), i)
    );
  }

  *[Symbol.iterator](): IterableIterator<TItem> {
    for (const node of this.#items) {
      yield this.#unwrap(node);
    }
  }

  /** @internal */
  _toTreeNode(key: string): DevTools.LsonTreeNode {
    const payload: DevTools.LsonTreeNode[] = [];
    let index = 0;
    for (const item of this.#items) {
      payload.push(item.toTreeNode(index.toString()));
      index++;
    }
    return {
      type: "LiveList",
      id: this._id ?? nanoid(),
      key,
      payload,
    };
  }

  toJSON(): readonly ToJson<TItem>[] {
    // Don't implement actual toJSON logic in here. Implement it in
    // ._toJSON() instead. This helper merely exists to help TypeScript
    // infer better return types.
    return super.toJSON() as readonly ToJson<TItem>[];
  }

  /** @internal */
  _toJSON(): readonly ToJson<TItem>[] {
    const result = Array.from(this.#items, (node) => node.toJSON());
    return freeze(result) as ToJson<TItem>[];
  }

  clone(): LiveList<TItem> {
    return new LiveList(
      Array.from(this.#items, (item) => item.clone() as TItem)
    );
  }
}

function isOptimistic(source: OpSource): boolean {
  return source.origin === "local" && source.optimistic;
}

/**
 * Describes how to get from the previous to the next items, as a sequence of
 * changes that apply one after another. Also returns the items that are gone.
 */
function diffItems(
  previous: readonly LiveNode[],
  next: readonly LiveNode[],
  preferredMove: LiveNode | undefined
): { deltas: LiveListUpdateDelta[]; removed: LiveNode[] } {
  // Skip the parts at both ends that didn't change
  let start = 0;
  while (start < next.length && previous[start] === next[start]) {
    start++;
  }
  let end = 0;
  while (
    end < Math.min(previous.length, next.length) - start &&
    previous[previous.length - 1 - end] === next[next.length - 1 - end]
  ) {
    end++;
  }

  const items = previous.slice(start, previous.length - end);
  const target = next.slice(start, next.length - end);
  const oldItems = new Set(items);
  const newItems = new Set(target);
  const removed = items.filter((item) => !newItems.has(item));
  const deltas: LiveListUpdateDelta[] = [];

  let i = 0;
  while (i < items.length || i < target.length) {
    const item = items[i];
    const wanted = target[i];
    if (item === wanted) {
      i++;
      continue;
    }

    const isNew = wanted !== undefined && !oldItems.has(wanted);
    if (item !== undefined && !newItems.has(item)) {
      if (isNew) {
        items[i] = wanted;
        deltas.push(setDelta(start + i, wanted));
      } else {
        items.splice(i, 1);
        deltas.push(deleteDelta(start + i, item));
      }
    } else if (isNew) {
      items.splice(i, 0, wanted);
      deltas.push(insertDelta(start + i, wanted));
    } else {
      // Both items remain, but in a different order. Prefer moving this item
      // further down if that alone is enough to bring the ones after it in
      // place.
      const targetIndex = target.indexOf(item, i);
      let isEnough = wanted !== preferredMove;
      for (let k = i; isEnough && k < targetIndex; k++) {
        isEnough = items[k + 1] === target[k];
      }
      const from = isEnough ? i : items.indexOf(wanted, i);
      const to = isEnough ? targetIndex : i;
      const [moved] = items.splice(from, 1);
      items.splice(to, 0, moved);
      deltas.push(moveDelta(start + from, start + to, moved));
    }
  }
  return { deltas, removed };
}

function makeUpdate<TItem extends Lson>(
  liveList: LiveList<TItem>,
  deltaUpdates: LiveListUpdateDelta[],
  source: UpdateSource
): LiveListUpdates<TItem> {
  return {
    node: liveList,
    type: "LiveList",
    updates: deltaUpdates,
    source,
  };
}

function setDelta(index: number, item: LiveNode): LiveListUpdateDelta {
  return {
    index,
    type: "set",
    item: item instanceof LiveRegister ? item.data : item,
  };
}

function deleteDelta(
  index: number,
  deletedNode: LiveNode
): LiveListUpdateDelta {
  return {
    type: "delete",
    index,
    deletedItem:
      deletedNode instanceof LiveRegister ? deletedNode.data : deletedNode,
  };
}

function insertDelta(index: number, item: LiveNode): LiveListUpdateDelta {
  return {
    index,
    type: "insert",
    item: item instanceof LiveRegister ? item.data : item,
  };
}

function moveDelta(
  previousIndex: number,
  index: number,
  item: LiveNode
): LiveListUpdateDelta {
  return {
    type: "move",
    index,
    item: item instanceof LiveRegister ? item.data : item,
    previousIndex,
  };
}

/**
 * Tags the root op of a serialized CreateOp sequence with an `intent` ("set" or
 * "push") and an optional `deletedId`, telling the server how to resolve the
 * new node's position in its parent list: replace an existing item ("set") or
 * append to the true end ("push"). Only the root is tagged; see the note in the
 * body for why.
 *
 * By default, no explicit intent means a regular insert.
 */
function addIntentToRootOp<T extends CreateOp>(ops: T[], intent: "push"): T[];
function addIntentToRootOp<T extends CreateOp>(
  ops: T[],
  intent: "set",
  deletedId?: string
): T[];
function addIntentToRootOp<T extends CreateOp>(
  ops: T[],
  intent: "set" | "push",
  deletedId?: string
): T[] {
  return ops.map((op, index) => {
    if (index === 0) {
      // NOTE: Only the *first* Op is patched. `_toOps`/`_toOpsWithOpId` emit
      // `ops[0]` for the value itself (whose parent is the list), followed by
      // ops for that value's descendants (whose parent is the new node, not
      // the list).
      const firstOp = op;
      return { ...firstOp, intent, deletedId };
    } else {
      return op;
    }
  });
}
