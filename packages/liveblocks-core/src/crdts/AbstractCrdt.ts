import { kInternal } from "../internal";
import { assertNever } from "../lib/assert";
import * as console from "../lib/fancy-console";
import type { ReadonlyJson } from "../lib/Json";
import type { Pos } from "../lib/position";
import { asPos } from "../lib/position";
import type {
  ClientWireCreateOp,
  ClientWireOp,
  CreateOp,
  Op,
} from "../protocol/Op";
import { OpCode } from "../protocol/Op";
import type { SerializedCrdt } from "../protocol/StorageNode";
import type * as DevTools from "../types/DevToolsTreeNode";
import type { LiveNode, Lson } from "./Lson";
import type { OpSource, StorageUpdate, UpdateSource } from "./StorageUpdates";
import { toUpdateSource } from "./StorageUpdates";
import type { ReadonlyUnacknowledgedOps } from "./UnacknowledgedOps";
import { UnacknowledgedOps } from "./UnacknowledgedOps";

const warnedOrphanedNodes = new WeakSet<LiveNode>();

const ORPHANED_NODE_WARNING =
  "Cannot sync changes made to this Live structure because it is no longer part of Storage. Retrieve the current value from its parent before mutating it.";

export type ApplyResult =
  | { reverse: Op[]; modified: StorageUpdate }
  | { modified: false; needsStorageResync?: true };

export type DispatchOptions = {
  /**
   * Whether this dispatch should clear the redo stack. Defaults to true when
   * any forward ops are included (a fresh local mutation), false otherwise.
   * LiveText uses this to dispatch queued ops after an acknowledgement
   * (which should not clear redo), and to register fresh local edits that
   * don't carry wire ops yet (which should).
   */
  clearRedoStack?: boolean;
};

/**
 * Private methods on any Liveblocks CRDT node. As a user of Liveblocks, NEVER
 * USE ANY OF THESE DIRECTLY, because bad things will probably happen if you do.
 */
export type PrivateLiveNodeApi = {
  /**
   * Returns the CRDT node id once attached to the room pool. Detached nodes
   * that have not entered storage yet return `undefined`.
   */
  getId(): string | undefined;
};

/**
 * The managed pool is a namespace registry (i.e. a context) that "owns" all
 * the individual live nodes, ensuring each one has a unique ID, and holding on
 * to live nodes before and after they are inter-connected.
 */
export interface ManagedPool {
  readonly nodes: ReadonlyMap<string, LiveNode>;
  readonly generateId: () => string;
  readonly generateOpId: () => string;

  readonly getNode: (id: string) => LiveNode | undefined;
  readonly addNode: (id: string, node: LiveNode) => void;
  readonly deleteNode: (id: string) => void;

  /**
   * Dispatching has three responsibilities:
   * - Sends serialized ops to the WebSocket servers
   * - Add reverse operations to the undo/redo stack
   * - Notify room subscribers with updates (in-client, no networking)
   */
  dispatch: (
    ops: ClientWireOp[],
    reverseOps: Op[],
    storageUpdates: Map<string, StorageUpdate>,
    options?: DispatchOptions
  ) => void;

  /**
   * Ensures storage can be written to else throws an error.
   * This is used to prevent writing to storage when the user does not have
   * permission to do so.
   * @throws {Error} if storage is not writable
   * @returns {void}
   */
  assertStorageIsWritable: () => void;

  /**
   * Read-only view of the client's still-unacknowledged ops (sent or
   * pending-send, not yet confirmed by the server).
   */
  readonly unacknowledgedOps: ReadonlyUnacknowledgedOps;
}

export type CreateManagedPoolOptions = {
  /**
   * Returns the current connection ID. This is used to generate unique
   * prefixes for nodes created by this client. This number is allowed to
   * change over time (for example, when the client reconnects).
   */
  getCurrentConnectionId(): number;

  /**
   * Will get invoked when any Live structure calls .dispatch() on the pool.
   */
  onDispatch?: (
    ops: ClientWireOp[],
    reverse: Op[],
    storageUpdates: Map<string, StorageUpdate>,
    options?: DispatchOptions
  ) => void;

  /**
   * Will get invoked when any Live structure calls .assertStorageIsWritable()
   * on the pool. Defaults to true when not provided. Return false if you want
   * to prevent writes to the pool locally early, because you know they won't
   * have an effect upstream.
   */
  isStorageWritable?: () => boolean;

  /**
   * Read-only view of the client's still-unacknowledged ops. Used by CRDTs
   * (e.g. LiveList) to know which of their optimistic mutations the server
   * hasn't confirmed yet. Defaults to an empty view (e.g. server-side pools
   * that dispatch-and-flush have no optimistic state to track).
   */
  unacknowledgedOps?: ReadonlyUnacknowledgedOps;
};

/**
 * @private Private API, never use this API directly.
 */
export function createManagedPool(
  options: CreateManagedPoolOptions
): ManagedPool {
  const {
    getCurrentConnectionId,
    onDispatch,
    isStorageWritable = () => true,
    unacknowledgedOps = new UnacknowledgedOps(),
  } = options;

  let clock = 0;
  let opClock = 0;
  const nodes = new Map<string, LiveNode>();

  return {
    nodes,

    getNode: (id: string) => nodes.get(id),
    addNode: (id: string, node: LiveNode) => void nodes.set(id, node),
    deleteNode: (id: string) => void nodes.delete(id),

    generateId: () => `${getCurrentConnectionId()}:${clock++}`,
    generateOpId: () => `${getCurrentConnectionId()}:${opClock++}`,

    dispatch(
      ops: ClientWireOp[],
      reverse: Op[],
      storageUpdates: Map<string, StorageUpdate>,
      options?: DispatchOptions
    ) {
      onDispatch?.(ops, reverse, storageUpdates, options);
    },

    assertStorageIsWritable: () => {
      if (!isStorageWritable()) {
        throw new Error(
          "Cannot write to storage with a read only user, please ensure the user has write permissions"
        );
      }
    },

    unacknowledgedOps,
  };
}

// TODO Temporary helper to help convert from AbstractCrdt -> LiveNode, only
// needed for within this module. The reason is that AbstractCrdt is an
// _abstract_ type, and in our LiveNode union we exhaustively include all
// concrete types.
// TODO Remove me later, if we inline the abstract base methods in the concrete
// classes.
function crdtAsLiveNode(
  value: AbstractCrdt // eslint-disable-line no-restricted-syntax
): LiveNode {
  return value as LiveNode;
}

type HasParent = {
  readonly type: "HasParent";
  readonly node: LiveNode;
  readonly key: string;

  // Typically the same as `key`, but checked to be a valid Pos value (needed
  // when used as item in a LiveList)
  readonly pos: Pos;
};

type NoParent = {
  readonly type: "NoParent";
};

type Orphaned = {
  readonly type: "Orphaned";
  readonly oldKey: string;

  // Typically the same as `key`, but checked to be a valid Pos value (needed
  // when used as item in a LiveList)
  readonly oldPos: Pos;
};

function HasParent(
  node: LiveNode,
  key: string,
  pos: Pos = asPos(key)
): HasParent {
  return Object.freeze({ type: "HasParent", node, key, pos });
}

const NoParent: NoParent = Object.freeze({ type: "NoParent" });

function Orphaned(oldKey: string, oldPos: Pos = asPos(oldKey)): Orphaned {
  return Object.freeze({ type: "Orphaned", oldKey, oldPos });
}

/**
 * Represents the possible states of the parent field pointers.
 */
type ParentInfo =
  // Both the parent node and the parent key are set. This is a normal child.
  | HasParent

  // Neither are set. This is either the root node (if attached to a document),
  // or it's a dangling node that hasn't been attached yet.
  | NoParent

  // -------------------------------------------------------------------------
  // TODO Refactor this state away!
  // -------------------------------------------------------------------------
  // Tricky case! This state is used after the node is detached from its
  // parent, but we still need to retain the parent key that it was originally
  // attached under. For example we rely on this to derive the reverse Op to
  // add. We should be able to get rid of this case by structuring the code
  // differently!
  | Orphaned;

export abstract class AbstractCrdt {
  //                  ^^^^^^^^^^^^ TODO: Make this an interface
  declare readonly [kInternal]: PrivateLiveNodeApi;

  #pool?: ManagedPool;
  #id?: string;

  #parent: ParentInfo = NoParent;

  constructor() {
    Object.defineProperty(this, kInternal, {
      value: {
        getId: (): string | undefined => this.#id,
      },
      enumerable: false,
    });
  }

  /** @internal */
  _getParentKeyOrThrow(): string {
    switch (this.parent.type) {
      case "HasParent":
        return this.parent.key;

      case "NoParent":
        throw new Error("Parent key is missing");

      case "Orphaned":
        return this.parent.oldKey;

      default:
        return assertNever(this.parent, "Unknown state");
    }
  }

  /** @internal */
  get _parentPos(): Pos {
    switch (this.parent.type) {
      case "HasParent":
        return this.parent.pos;

      case "NoParent":
        throw new Error("Parent key is missing");

      case "Orphaned":
        return this.parent.oldPos;

      default:
        return assertNever(this.parent, "Unknown state");
    }
  }

  /** @internal */
  protected get _pool(): ManagedPool | undefined {
    return this.#pool;
  }

  /** @internal */
  get _id(): string | undefined {
    return this.#id;
  }

  /** @internal */
  get parent(): ParentInfo {
    return this.#parent;
  }

  /** @internal */
  protected _warnIfOrphaned(): void {
    const node = crdtAsLiveNode(this);
    if (this.parent.type === "Orphaned" && !warnedOrphanedNodes.has(node)) {
      warnedOrphanedNodes.add(node);
      console.warn(ORPHANED_NODE_WARNING, {
        type: node.constructor.name,
        formerParentKey: this.parent.oldKey,
      });
    }
  }

  /** @internal */
  get _parentKey(): string | null {
    switch (this.parent.type) {
      case "HasParent":
        return this.parent.key;

      case "NoParent":
        return null;

      case "Orphaned":
        return this.parent.oldKey;

      default:
        return assertNever(this.parent, "Unknown state");
    }
  }

  /** @internal */
  _apply(op: Op, source: OpSource): ApplyResult {
    switch (op.type) {
      case OpCode.DELETE_CRDT: {
        if (this.parent.type === "HasParent") {
          if (
            source.origin === "local" &&
            !source.optimistic &&
            this.#isRecreationPending(this.parent.node)
          ) {
            // The server confirms a delete this client made earlier, but the
            // client has since put this very node back (undo followed by
            // redo) with a Create op that is still pending. That Create op
            // is newer than the delete, so the node has to stay: its own ack
            // is a no-op for a node that already exists.
            return { modified: false };
          }

          return this.parent.node._detachChild(
            crdtAsLiveNode(this),
            toUpdateSource(source)
          );
        }

        return { modified: false };
      }
    }

    return { modified: false };
  }

  /**
   * Whether this client has a still-unacknowledged Create op that (re)creates
   * this node under the given parent. Only history replays do that: they
   * restore a deleted node under its original ID.
   */
  #isRecreationPending(parentNode: LiveNode): boolean {
    const parentId = parentNode._id;
    if (
      this.#pool === undefined ||
      this.#id === undefined ||
      parentId === undefined
    ) {
      return false;
    }

    for (const op of this.#pool.unacknowledgedOps.getByParentId(parentId)) {
      if (op.id === this.#id) {
        return true;
      }
    }
    return false;
  }

  /** @internal */
  _setParentLink(newParentNode: LiveNode, newParentKey: string): void {
    switch (this.parent.type) {
      case "HasParent":
        if (this.parent.node !== newParentNode) {
          throw new Error("Cannot set parent: node already has a parent");
        } else {
          // Ignore
          this.#parent = HasParent(newParentNode, newParentKey);
          return;
        }

      case "Orphaned":
      case "NoParent": {
        this.#parent = HasParent(newParentNode, newParentKey);
        return;
      }

      default:
        return assertNever(this.parent, "Unknown state");
    }
  }

  /** @internal */
  _attach(id: string, pool: ManagedPool): void {
    if (this.#id || this.#pool) {
      throw new Error("Cannot attach node: already attached");
    }

    pool.addNode(id, crdtAsLiveNode(this));

    this.#id = id;
    this.#pool = pool;
  }

  /** @internal */
  abstract _attachChild(op: CreateOp, source: OpSource): ApplyResult;

  /** @internal */
  _detach(): void {
    if (this.#pool && this.#id) {
      this.#pool.deleteNode(this.#id);
    }

    switch (this.parent.type) {
      case "HasParent": {
        this.#parent = Orphaned(this.parent.key, this.parent.pos);
        break;
      }

      case "NoParent": {
        this.#parent = NoParent;
        break;
      }

      case "Orphaned": {
        // No change needed
        break;
      }

      default:
        assertNever(this.parent, "Unknown state");
    }

    this.#pool = undefined;
  }

  /** @internal */
  abstract _detachChild(crdt: LiveNode, source: UpdateSource): ApplyResult;

  /**
   * Serializes this CRDT and all its children into a list of creation ops
   * without opIds. Used for creating reverse/undo operations, which get their
   * opIds assigned later when the undo is actually applied.
   *
   * @internal
   */
  abstract _toOps(parentId: string, parentKey: string): CreateOp[];

  /**
   * Serializes this CRDT and all its children into a list of creation ops
   * with opIds. Used for forward operations that will be sent over the wire
   * immediately. Each op gets a unique opId for server acknowledgement.
   *
   * @internal
   */
  _toOpsWithOpId(
    parentId: string,
    parentKey: string,
    pool: ManagedPool
  ): ClientWireCreateOp[] {
    return this._toOps(parentId, parentKey).map((op) => ({
      opId: pool.generateOpId(),
      ...op,
    }));
  }

  /** @internal */
  abstract _serialize(): SerializedCrdt;

  /** This caches the result of the last .toJSON() call for this Live node. */
  #cachedJson?: ReadonlyJson;

  #cachedTreeNodeKey?: string | number;
  /** This caches the result of the last .toTreeNode() call for this Live node. */
  #cachedTreeNode?: DevTools.LsonTreeNode;

  /**
   * @internal
   *
   * Clear the cached snapshots, so that the next call to `.toJSON()` will
   * recompute. Call this after every mutation to the Live node.
   */
  invalidate(): void {
    if (this.#cachedJson !== undefined || this.#cachedTreeNode !== undefined) {
      this.#cachedJson = undefined;
      this.#cachedTreeNode = undefined;

      if (this.parent.type === "HasParent") {
        this.parent.node.invalidate();
      }
    }
  }

  /** @internal */
  abstract _toTreeNode(key: string): DevTools.LsonTreeNode;

  /**
   * @internal
   * Return an snapshot of this Live tree for use in DevTools.
   */
  toTreeNode(key: string): DevTools.LsonTreeNode {
    if (this.#cachedTreeNode === undefined || this.#cachedTreeNodeKey !== key) {
      this.#cachedTreeNodeKey = key;
      this.#cachedTreeNode = this._toTreeNode(key);
    }

    // Return cached version
    return this.#cachedTreeNode;
  }

  /** @internal */
  abstract _toJSON(): ReadonlyJson;

  /**
   * @private
   * Returns true if the cached JSON snapshot exists and is reference-equal
   * to the given value. Does not trigger a recompute.
   */
  hasCache(value: unknown): boolean {
    return this.#cachedJson !== undefined && this.#cachedJson === value;
  }

  /**
   * Return a JSON-compatible snapshot of this Live node and its children.
   * LiveObject values become plain objects, LiveList values become arrays,
   * and LiveMap values also become plain objects (not Map instances).
   * The result is cached and only recomputed when the contents change.
   */
  toJSON(): ReadonlyJson {
    if (this.#cachedJson === undefined) {
      this.#cachedJson = this._toJSON();
    }

    // Return cached version
    return this.#cachedJson;
  }

  /**
   * Returns a deep clone of the current LiveStructure, suitable for insertion
   * in the tree elsewhere.
   */
  abstract clone(): Lson;
}
