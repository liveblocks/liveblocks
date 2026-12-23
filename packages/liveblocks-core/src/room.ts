import type { FileUrlData, RoomHttpApi } from "./api-client";
import { getBearerTokenFromAuthValue } from "./api-client";
import type { AuthManager, AuthValue } from "./auth-manager";
import { injectBrandBadge } from "./brand";
import type { InternalSyncStatus } from "./client";
import type { Delegates, LostConnectionEvent, Status } from "./connection";
import { ManagedSocket, StopRetrying } from "./connection";
import type {
  ApplyResult,
  DispatchOptions,
  ManagedPool,
} from "./crdts/AbstractCrdt";
import { createManagedPool } from "./crdts/AbstractCrdt";
import {
  cloneLson,
  diffNodeMap,
  dumpPool,
  isLiveList,
  isLiveNode,
  isLiveText,
  isSameNodeOrChildOf,
  liveObjectFromNodeStream,
  mergeStorageUpdates,
} from "./crdts/liveblocks-helpers";
import type { LiveFile, LiveFileReference } from "./crdts/LiveFile";
import { getLiveFileId } from "./crdts/LiveFile";
import type { LiveList } from "./crdts/LiveList";
import { LiveObject } from "./crdts/LiveObject";
import type { LiveNode, LiveStructure, Lson, LsonObject } from "./crdts/Lson";
import type {
  OpSource,
  StorageCallback,
  StorageUpdate,
  UpdateSource,
  Via,
} from "./crdts/StorageUpdates";
import {
  LOCAL_EDIT,
  LOCAL_REDO,
  LOCAL_UNDO,
  REMOTE,
  toUpdateSource,
} from "./crdts/StorageUpdates";
import { UnacknowledgedOps } from "./crdts/UnacknowledgedOps";
import type {
  DCM,
  DE,
  DFM,
  DFMD,
  DP,
  DS,
  DTM,
  DU,
} from "./globals/augmentation";
import { kInternal } from "./internal";
import { assertNever, nn } from "./lib/assert";
import type { BatchStore } from "./lib/batch";
import { Promise_withResolvers } from "./lib/controlledPromise";
import { createCommentAttachmentId } from "./lib/createIds";
import { Deque } from "./lib/Deque";
import type { Callback, EventSource, Observable } from "./lib/EventSource";
import { makeEventSource } from "./lib/EventSource";
import * as console from "./lib/fancy-console";
import type { Json, JsonObject } from "./lib/Json";
import { isJsonArray, isJsonObject } from "./lib/Json";
import { nanoid } from "./lib/nanoid";
import { asPos } from "./lib/position";
import { DerivedSignal, PatchableSignal, Signal } from "./lib/signals";
import { makeStopWatch } from "./lib/stopwatch";
import { stringifyOrLog as stringify } from "./lib/stringify";
import {
  compact,
  deepClone,
  memoizeOnSuccess,
  partition,
  tryParseJson,
} from "./lib/utils";
import type { PermissionMatrix, RoomPermissions } from "./permissions";
import {
  hasPermissionAccess,
  normalizeRoomPermissions,
  permissionMatrixFromScopes,
} from "./permissions";
import type {
  ContextualPromptContext,
  ContextualPromptResponse,
} from "./protocol/Ai";
import type { BaseUserMeta, IUserInfo } from "./protocol/BaseUserMeta";
import type {
  AddFeedClientMsg,
  AddFeedMessageClientMsg,
  ClientMsg,
  DeleteFeedClientMsg,
  DeleteFeedMessageClientMsg,
  FeedCreateMetadata,
  FeedFetchMetadataFilter,
  FeedUpdateMetadata,
  FetchFeedMessagesClientMsg,
  FetchFeedsClientMsg,
  UpdateFeedClientMsg,
  UpdateFeedMessageClientMsg,
  UpdateYDocClientMsg,
} from "./protocol/ClientMsg";
import { ClientMsgCode } from "./protocol/ClientMsg";
import type {
  BaseMetadata,
  CommentAttachment,
  CommentBody,
  CommentData,
  CommentLocalAttachment,
  CommentUserReaction,
  QueryMetadata,
  ThreadData,
  ThreadDeleteInfo,
  ThreadVisibility,
} from "./protocol/Comments";
import type { Feed, FeedMessage } from "./protocol/Feeds";
import type {
  InboxNotificationData,
  InboxNotificationDeleteInfo,
} from "./protocol/InboxNotifications";
import type { MentionData } from "./protocol/MentionData";
import type { ClientWireOp, Op, ServerWireOp } from "./protocol/Op";
import { isCreateOp, isIgnoredOp, OpCode } from "./protocol/Op";
import type { RoomSubscriptionSettings } from "./protocol/RoomSubscriptionSettings";
import type {
  CommentsEventServerMsg,
  FeedMessagesAddedServerMsg,
  FeedMessagesListServerMsg,
  FeedMessagesUpdatedServerMsg,
  FeedRequestFailedServerMsg,
  FeedsAddedServerMsg,
  FeedsEventServerMsg,
  FeedsListServerMsg,
  FeedsUpdatedServerMsg,
  RoomStateServerMsg,
  ServerMsg,
  UpdatePresenceServerMsg,
  UserJoinServerMsg,
  UserLeftServerMsg,
  YDocUpdateServerMsg,
} from "./protocol/ServerMsg";
import { ServerMsgCode } from "./protocol/ServerMsg";
import type {
  NodeMap,
  NodeStream,
  SerializedCrdt,
  SerializedRootObject,
} from "./protocol/StorageNode";
import { compactNodesToNodeStream, CrdtType } from "./protocol/StorageNode";
import type {
  SubscriptionData,
  SubscriptionDeleteInfo,
} from "./protocol/Subscriptions";
import type { HistoryVersion } from "./protocol/VersionHistory";
import { ManagedOthers } from "./refs/ManagedOthers";
import type * as DevTools from "./types/DevToolsTreeNode";
import type {
  IWebSocket,
  IWebSocketCloseEvent,
  IWebSocketInstance,
  IWebSocketMessageEvent,
} from "./types/IWebSocket";
import { LiveblocksError } from "./types/LiveblocksError";
import type {
  BadgeLocation,
  InternalOthersEvent,
  OthersEvent,
  TextEditorType,
} from "./types/Others";
import type { Patchable } from "./types/Patchable";
import type { User } from "./types/User";
import { PKG_VERSION } from "./version";

export type TimeoutID = ReturnType<typeof setTimeout>;

const FEEDS_TIMEOUT = 5_000; // 5 seconds

//
// NOTE:
// This type looks an awful lot like InternalOthersEvent, but don't change this
// type definition or DRY this up!
// The type LegacyOthersEvent is used in the signature of some public APIs, and
// as such should remain backward compatible.
//
type LegacyOthersEvent<P extends JsonObject, U extends BaseUserMeta> =
  | { type: "leave"; user: User<P, U> }
  | { type: "enter"; user: User<P, U> }
  | {
      type: "update";
      user: User<P, U>;
      updates: Partial<P>;
    }
  | { type: "reset" };

type LegacyOthersEventCallback<P extends JsonObject, U extends BaseUserMeta> = (
  others: readonly User<P, U>[],
  event: LegacyOthersEvent<P, U>
) => void;

export type RoomEventMessage<
  P extends JsonObject,
  U extends BaseUserMeta,
  E extends Json,
> = {
  /**
   * The connection ID of the client that sent the event.
   * If this message was broadcast from the server (via the REST API), then
   * this value will be -1.
   */
  connectionId: number;
  /**
   * The User (from the others list) that sent the event.
   * If this message was broadcast from the server (via the REST API), then
   * this value will be null.
   */
  user: User<P, U> | null;
  event: E;
};

export type SyncStatus =
  /* Liveblocks is in the process of writing changes */
  | "synchronizing"
  /* Liveblocks has persisted all pending changes */
  | "synchronized";

export type StorageStatus =
  /* The storage is not loaded and has not been requested. */
  | "not-loaded"
  /* The storage is loading from Liveblocks servers */
  | "loading"
  /* Some storage modifications has not been acknowledged yet by the server */
  | "synchronizing"
  /* The storage is sync with Liveblocks servers */
  | "synchronized";

type RoomEventCallbackMap<
  P extends JsonObject,
  U extends BaseUserMeta,
  E extends Json,
> = {
  status: Callback<Status>; // New/recommended API
  "lost-connection": Callback<LostConnectionEvent>;
  event: Callback<RoomEventMessage<P, U, E>>;
  "my-presence": Callback<P>;
  //
  // NOTE: LegacyOthersEventCallback is the only one not taking a Callback<T>
  // shape, since this API historically has taken _two_ callback arguments
  // instead of just one.
  others: LegacyOthersEventCallback<P, U>;
  error: Callback<Error>;
  history: Callback<HistoryEvent>;
  "storage-status": Callback<StorageStatus>;
  comments: Callback<CommentsEventServerMsg>;
};

export interface History {
  /**
   * Undoes the last operation executed by the current client.
   * It does not impact operations made by other clients.
   *
   * @example
   * room.updatePresence({ selectedId: "xx" }, { addToHistory: true });
   * room.updatePresence({ selectedId: "yy" }, { addToHistory: true });
   * room.history.undo();
   * // room.getPresence() equals { selectedId: "xx" }
   */
  undo: () => void;

  /**
   * Redoes the last operation executed by the current client.
   * It does not impact operations made by other clients.
   *
   * @example
   * room.updatePresence({ selectedId: "xx" }, { addToHistory: true });
   * room.updatePresence({ selectedId: "yy" }, { addToHistory: true });
   * room.history.undo();
   * // room.getPresence() equals { selectedId: "xx" }
   * room.history.redo();
   * // room.getPresence() equals { selectedId: "yy" }
   */
  redo: () => void;

  /**
   * Returns whether there are any operations to undo.
   *
   * @example
   * room.updatePresence({ selectedId: "xx" }, { addToHistory: true });
   * // room.history.canUndo() is true
   * room.history.undo();
   * // room.history.canUndo() is false
   */
  canUndo: () => boolean;

  /**
   * Returns whether there are any operations to redo.
   *
   * @example
   * room.updatePresence({ selectedId: "xx" }, { addToHistory: true });
   * room.history.undo();
   * // room.history.canRedo() is true
   * room.history.redo();
   * // room.history.canRedo() is false
   */
  canRedo: () => boolean;

  /**
   * Clears the undo and redo stacks. This operation cannot be undone ;)
   */
  clear: () => void;

  /**
   * All future modifications made on the Room will be merged together to create a single history item until resume is called.
   *
   * @example
   * room.updatePresence({ cursor: { x: 0, y: 0 } }, { addToHistory: true });
   * room.history.pause();
   * room.updatePresence({ cursor: { x: 1, y: 1 } }, { addToHistory: true });
   * room.updatePresence({ cursor: { x: 2, y: 2 } }, { addToHistory: true });
   * room.history.resume();
   * room.history.undo();
   * // room.getPresence() equals { cursor: { x: 0, y: 0 } }
   */
  pause: () => void;

  /**
   * Resumes history. Modifications made on the Room are not merged into a single history item anymore.
   *
   * @example
   * room.updatePresence({ cursor: { x: 0, y: 0 } }, { addToHistory: true });
   * room.history.pause();
   * room.updatePresence({ cursor: { x: 1, y: 1 } }, { addToHistory: true });
   * room.updatePresence({ cursor: { x: 2, y: 2 } }, { addToHistory: true });
   * room.history.resume();
   * room.history.undo();
   * // room.getPresence() equals { cursor: { x: 0, y: 0 } }
   */
  resume: () => void;

  /**
   * Executes a callback with history tracking temporarily disabled. Any
   * storage mutations made inside the callback will be applied normally
   * but will not appear on the undo/redo stacks.
   *
   * This is useful for background or async writes that should not be
   * undoable, such as writing back results from an AI generation task
   * or reconciling state from an external source.
   *
   * Returns the callback's return value. If the callback throws, the
   * undo/redo stacks are left unchanged (as if the callback never ran).
   *
   * @example
   * room.history.disable(() => {
   *   root.set("generatedText", result);
   * });
   *
   */
  disable: <T>(fn: () => T) => T;
}

export type HistoryEvent = {
  canUndo: boolean;
  canRedo: boolean;
};

/** @internal */
export type PrivateHistoryEvent =
  | { action: "push"; id: number }
  | { action: "undo"; id: number }
  | { action: "redo"; id: number }
  | { action: "clear" }
  | { action: "discard"; ids: number[] };

export type RoomEventName = Extract<
  keyof RoomEventCallbackMap<never, never, never>,
  string
>;

export type RoomEventCallbackFor<
  K extends RoomEventName,
  P extends JsonObject,
  U extends BaseUserMeta,
  E extends Json,
> = RoomEventCallbackMap<P, U, E>[K];

export type RoomEventCallback = RoomEventCallbackFor<
  RoomEventName,
  JsonObject,
  BaseUserMeta,
  Json
>;

export type BroadcastOptions = {
  /**
   * Whether or not event is queued if the connection is currently closed.
   *
   * ❗ We are not sure if we want to support this option in the future so it might be deprecated to be replaced by something else
   */
  shouldQueueEventIfNotReady: boolean;
};

type SubscribeFn<
  P extends JsonObject,
  _TStorage extends LsonObject,
  U extends BaseUserMeta,
  E extends Json,
> = {
  /**
   * Subscribes to changes made on any Live structure. Returns an unsubscribe function.
   *
   * @internal This legacy API works, but was never documented publicly.
   */
  (callback: StorageCallback): () => void;

  /**
   * Subscribe to the current user presence updates.
   *
   * @param listener the callback that is called every time the current user presence is updated with {@link Room.updatePresence}.
   *
   * @returns Unsubscribe function.
   *
   * @example
   * room.subscribe("my-presence", (presence) => {
   *   // Do something
   * });
   */
  (type: "my-presence", listener: Callback<P>): () => void;

  /**
   * Subscribe to the other users updates.
   *
   * @param listener the callback that is called when a user enters or leaves the room or when a user update its presence.
   *
   * @returns Unsubscribe function.
   *
   * @example
   * room.subscribe("others", (others) => {
   *   // Do something
   * });
   *
   */
  (type: "others", listener: LegacyOthersEventCallback<P, U>): () => void;

  /**
   * Subscribe to events broadcasted by {@link Room.broadcastEvent}
   *
   * @param listener the callback that is called when a user calls {@link Room.broadcastEvent}
   *
   * @returns Unsubscribe function.
   *
   * @example
   * room.subscribe("event", ({ event, connectionId }) => {
   *   // Do something
   * });
   *
   */
  (type: "event", listener: Callback<RoomEventMessage<P, U, E>>): () => void;

  /**
   * Subscribe to errors thrown in the room.
   *
   * @returns Unsubscribe function.
   *
   */
  (type: "error", listener: Callback<LiveblocksError>): () => void;

  /**
   * Subscribe to connection status updates. The callback will be called any
   * time the status changes.
   *
   * @returns Unsubscribe function.
   *
   */
  (type: "status", listener: Callback<Status>): () => void;

  /**
   * Subscribe to the exceptional event where reconnecting to the Liveblocks
   * servers is taking longer than usual. This typically is a sign of a client
   * that has lost internet connectivity.
   *
   * This isn't problematic (because the Liveblocks client is still trying to
   * reconnect), but it's typically a good idea to inform users about it if
   * the connection takes too long to recover.
   */
  (
    type: "lost-connection",
    listener: Callback<LostConnectionEvent>
  ): () => void;

  /**
   * Subscribes to changes made on a Live structure. Returns an unsubscribe function.
   *
   * @param callback The callback this called when the Live structure changes.
   *
   * @returns Unsubscribe function.
   *
   * @example
   * const liveMap = new LiveMap();  // Could also be LiveList or LiveObject
   * const unsubscribe = room.subscribe(liveMap, (liveMap) => { });
   * unsubscribe();
   */
  <L extends LiveStructure>(
    liveStructure: L,
    callback: (node: L) => void
  ): () => void;

  /**
   * Subscribes to changes made on a Live structure and all the nested data
   * structures. Returns an unsubscribe function. In a future version, we
   * will also expose what exactly changed in the Live structure.
   *
   * @param callback The callback this called when the Live structure, or any
   * of its nested values, changes.
   *
   * @returns Unsubscribe function.
   *
   * @example
   * const liveMap = new LiveMap();  // Could also be LiveList or LiveObject
   * const unsubscribe = room.subscribe(liveMap, (updates) => { }, { isDeep: true });
   * unsubscribe();
   */
  <L extends LiveStructure>(
    liveStructure: L,
    callback: StorageCallback,
    options: { isDeep: true }
  ): () => void;

  /**
   * Subscribe to the current user's history changes.
   *
   * @returns Unsubscribe function.
   *
   * @example
   * room.subscribe("history", ({ canUndo, canRedo }) => {
   *   // Do something
   * });
   */
  (type: "history", listener: Callback<HistoryEvent>): () => void;

  /**
   * Subscribe to storage status changes.
   *
   * @returns Unsubscribe function.
   *
   * @example
   * room.subscribe("storage-status", (status) => {
   *   switch(status) {
   *      case "not-loaded":
   *        break;
   *      case "loading":
   *        break;
   *      case "synchronizing":
   *        break;
   *      case "synchronized":
   *        break;
   *      default:
   *        break;
   *   }
   * });
   */
  (type: "storage-status", listener: Callback<StorageStatus>): () => void;

  (type: "comments", listener: Callback<CommentsEventServerMsg>): () => void;
};

export type GetThreadsOptions<TM extends BaseMetadata> = {
  cursor?: string;
  query?: {
    resolved?: boolean;
    visibility?: ThreadVisibility;
    subscribed?: boolean;
    metadata?: Partial<QueryMetadata<TM>>;
  };
};

export type GetThreadsSinceOptions = {
  since: Date;
  signal?: AbortSignal;
};

export type UploadAttachmentOptions = {
  signal?: AbortSignal;
};

export type UploadFileOptions = {
  signal?: AbortSignal;
};

type ListTextVersionsSinceOptions = {
  since: Date;
  signal?: AbortSignal;
};

type GetSubscriptionSettingsOptions = {
  signal?: AbortSignal;
};

/**
 * @private Widest-possible Room type, matching _any_ Room instance. Note that
 * this type is different from `Room`-without-type-arguments. That represents
 * a Room instance using globally augmented types only, which is narrower.
 */
export type OpaqueRoom = Room<
  JsonObject,
  LsonObject,
  BaseUserMeta,
  Json,
  BaseMetadata,
  BaseMetadata,
  Json,
  Json
>;

export type Room<
  P extends JsonObject = DP,
  S extends LsonObject = DS,
  U extends BaseUserMeta = DU,
  E extends Json = DE,
  TM extends BaseMetadata = DTM,
  CM extends BaseMetadata = DCM,
  FM extends Json = DFM,
  FMD extends Json = DFMD,
> = {
  /**
   * @private
   *
   * Private methods and variables used in the core internals, but as a user
   * of Liveblocks, NEVER USE ANY OF THESE DIRECTLY, because bad things
   * will probably happen if you do.
   */
  readonly [kInternal]: PrivateRoomApi;

  /**
   * The id of the room.
   */
  readonly id: string;

  /**
   * Return the current connection status for this room. Can be used to display
   * a status badge for your Liveblocks connection.
   */
  getStatus(): Status;
  readonly subscribe: SubscribeFn<P, S, U, E>;

  /**
   * Room's history contains functions that let you undo and redo operation made on by the current client on the presence and storage.
   */
  readonly history: History;

  /**
   * Gets the current user.
   * Returns null if not it is not yet connected to the room.
   *
   * @example
   * const user = room.getSelf();
   */
  getSelf(): User<P, U> | null;

  /**
   * Gets the presence of the current user.
   *
   * @example
   * const presence = room.getPresence();
   */
  getPresence(): P;

  /**
   * Gets all the other users in the room.
   *
   * @example
   * const others = room.getOthers();
   */
  getOthers(): readonly User<P, U>[];

  /**
   * Updates the presence of the current user. Only pass the properties you want to update. No need to send the full presence.
   * @param patch A partial object that contains the properties you want to update.
   * @param options Optional object to configure the behavior of updatePresence.
   *
   * @example
   * room.updatePresence({ x: 0 });
   * room.updatePresence({ y: 0 });
   *
   * const presence = room.getPresence();
   * // presence is equivalent to { x: 0, y: 0 }
   */
  updatePresence(
    patch: Partial<P>,
    options?: {
      /**
       * Whether or not the presence should have an impact on the undo/redo history.
       */
      addToHistory: boolean;
    }
  ): void;

  /**
   * Sends Yjs document updates to Liveblocks server.
   *
   * @param {string} data the doc update to send to the server, base64 encoded uint8array
   */
  updateYDoc(data: string, guid?: string, isV2?: boolean): void;

  /**
   * Sends a request for the current document from liveblocks server
   */
  fetchYDoc(stateVector: string, guid?: string, isV2?: boolean): void;

  /**
   * Fetches feeds for the room.
   */
  fetchFeeds(options?: {
    cursor?: string;
    since?: number;
    limit?: number;
    metadata?: FeedFetchMetadataFilter;
  }): Promise<{
    feeds: Feed<FM>[];
    nextCursor?: string;
  }>;

  /**
   * Fetches messages for a specific feed.
   */
  fetchFeedMessages(
    feedId: string,
    options?: {
      cursor?: string;
      since?: number;
      limit?: number;
    }
  ): Promise<{
    messages: FeedMessage<FMD>[];
    nextCursor?: string;
  }>;

  /**
   * Adds a new feed to the room via WebSocket.
   * Resolves when the server broadcasts the new feed, or rejects on
   * FEED_REQUEST_FAILED (508) or timeout.
   */
  addFeed(
    feedId: string,
    options?: {
      metadata?: FeedCreateMetadata;
      createdAt?: number;
    }
  ): Promise<void>;

  /**
   * Updates metadata for an existing feed via WebSocket.
   */
  updateFeed(feedId: string, metadata: FeedUpdateMetadata): Promise<void>;

  /**
   * Deletes a feed via WebSocket.
   */
  deleteFeed(feedId: string): Promise<void>;

  /**
   * Adds a new message to a feed via WebSocket.
   */
  addFeedMessage(
    feedId: string,
    data: JsonObject,
    options?: {
      id?: string;
      createdAt?: number;
    }
  ): Promise<void>;

  /**
   * Updates an existing feed message via WebSocket.
   */
  updateFeedMessage(
    feedId: string,
    messageId: string,
    data: JsonObject,
    options?: { updatedAt?: number }
  ): Promise<void>;

  /**
   * Deletes a feed message via WebSocket.
   */
  deleteFeedMessage(feedId: string, messageId: string): Promise<void>;

  /**
   * Broadcasts an event to other users in the room. Event broadcasted to the room can be listened with {@link Room.subscribe}("event").
   * @param {any} event the event to broadcast. Should be serializable to JSON
   *
   * @example
   * // On client A
   * room.broadcastEvent({ type: "EMOJI", emoji: "🔥" });
   *
   * // On client B
   * room.subscribe("event", ({ event }) => {
   *   if(event.type === "EMOJI") {
   *     // Do something
   *   }
   * });
   */
  broadcastEvent(event: E, options?: BroadcastOptions): void;

  /**
   * Get the room's storage asynchronously.
   * The storage's root is a {@link LiveObject}.
   *
   * @example
   * const { root } = await room.getStorage();
   */
  getStorage(): Promise<{
    root: LiveObject<S>;
  }>;

  /**
   * Get the room's storage synchronously.
   * The storage's root is a LiveObject.
   *
   * @example
   * const root = room.getStorageOrNull();
   */
  getStorageOrNull(): LiveObject<S> | null;

  /**
   * @deprecated Renamed to `Room.getStorageOrNull`. This alias will be
   * removed in the future.
   */
  getStorageSnapshot(): LiveObject<S> | null;

  /**
   * All possible room events, subscribable from a single place.
   *
   * @private These event sources are private for now, but will become public
   * once they're stable.
   */
  readonly events: {
    readonly status: Observable<Status>;
    readonly lostConnection: Observable<LostConnectionEvent>;

    readonly customEvent: Observable<RoomEventMessage<P, U, E>>; // prettier-ignore
    readonly self: Observable<User<P, U>>;
    readonly myPresence: Observable<P>;
    readonly others: Observable<OthersEvent<P, U>>;
    readonly storageBatch: Observable<StorageUpdate[]>;
    readonly history: Observable<HistoryEvent>;

    /**
     * Subscribe to the storage loaded event. Will fire any time a full Storage
     * copy is downloaded. (This happens after the initial connect, and on
     * every reconnect.)
     */
    readonly storageDidLoad: Observable<void>;

    readonly storageStatus: Observable<StorageStatus>;
    readonly ydoc: Observable<YDocUpdateServerMsg | UpdateYDocClientMsg>;
    readonly comments: Observable<CommentsEventServerMsg>;
    readonly feeds: Observable<FeedsEventServerMsg<FM, FMD>>;

    /**
     * Called right before the room is destroyed. The event cannot be used to
     * prevent the room from being destroyed, only to be informed that this is
     * imminent.
     */
    readonly roomWillDestroy: Observable<void>;
  };

  /**
   * Batches modifications made during the given function.
   * All the modifications are sent to other clients in a single message.
   * All the subscribers are called only after the batch is over.
   * All the modifications are merged in a single history item (undo/redo).
   *
   * @example
   * const { root } = await room.getStorage();
   * room.batch(() => {
   *   root.set("x", 0);
   *   room.updatePresence({ cursor: { x: 100, y: 100 }});
   * });
   */
  batch<T>(fn: () => T): T;

  /**
   * Get the storage status.
   *
   * - `not-loaded`: Initial state when entering the room.
   * - `loading`: Once the storage has been requested via room.getStorage().
   * - `synchronizing`: When some local updates have not been acknowledged by Liveblocks servers.
   * - `synchronized`: Storage is in sync with Liveblocks servers.
   */
  getStorageStatus(): StorageStatus;

  isPresenceReady(): boolean;
  isStorageReady(): boolean;

  /**
   * Returns a Promise that resolves as soon as Presence is available, which
   * happens shortly after the WebSocket connection has been established. Once
   * this happens, `self` and `others` are known and available to use. After
   * awaiting this promise, `.isPresenceReady()` will be guaranteed to be true.
   * Even when calling this function multiple times, it's guaranteed to return
   * the same Promise instance.
   */
  waitUntilPresenceReady(): Promise<void>;

  /**
   * Returns a Promise that resolves as soon as Storage has been loaded and
   * available. After awaiting this promise, `.isStorageReady()` will be
   * guaranteed to be true. Even when calling this function multiple times,
   * it's guaranteed to return the same Promise instance.
   */
  waitUntilStorageReady(): Promise<void>;

  /**
   * Start an attempt to connect the room (aka "enter" it). Calling
   * `.connect()` only has an effect if the room is still in its idle initial
   * state, or the room was explicitly disconnected, or reconnection attempts
   * were stopped (for example, because the user isn't authorized to enter the
   * room). Will be a no-op otherwise.
   */
  connect(): void;

  /**
   * Disconnect the room's connection to the Liveblocks server, if any. Puts
   * the room back into an idle state. It will not do anything until either
   * `.connect()` or `.reconnect()` is called.
   *
   * Only use this API if you wish to connect the room again at a later time.
   * If you want to disconnect the room because you no longer need it, call
   * `.destroy()` instead.
   */
  disconnect(): void;

  /**
   * @internal (for now)
   *
   * Disconnect the room's connection to the Liveblocks server, if any. Runs
   * cleanup functions. The room instance can no longer be used to (re)connect.
   */
  destroy(): void;

  /**
   * Reconnect the room to the Liveblocks server by re-establishing a fresh
   * connection. If the room is not connected yet, initiate it.
   */
  reconnect(): void;

  /**
   * @internal
   * Returns a human-readable dump of every node in this room's storage pool
   * (id, parent, parent key, value). For debugging convergence issues only.
   */
  _dump(): string;

  /**
   * Returns the threads within the current room and their associated inbox notifications.
   * It also returns the request date that can be used for subsequent polling.
   *
   * @example
   * const {
   *   threads,
   *   inboxNotifications,
   *   subscriptions,
   *   requestedAt
   * } = await room.getThreads({ query: { resolved: false }});
   */
  getThreads(options?: GetThreadsOptions<TM>): Promise<{
    threads: ThreadData<TM, CM>[];
    inboxNotifications: InboxNotificationData[];
    subscriptions: SubscriptionData[];
    requestedAt: Date;
    nextCursor: string | null;
    permissionHints: Record<string, RoomPermissions>;
  }>;

  /**
   * Returns the updated and deleted threads and their associated inbox notifications and subscriptions since the requested date.
   *
   * @example
   * const result = await room.getThreads();
   * // ... //
   * await room.getThreadsSince({ since: result.requestedAt });
   */
  getThreadsSince(options: GetThreadsSinceOptions): Promise<{
    threads: {
      updated: ThreadData<TM, CM>[];
      deleted: ThreadDeleteInfo[];
    };
    inboxNotifications: {
      updated: InboxNotificationData[];
      deleted: InboxNotificationDeleteInfo[];
    };
    subscriptions: {
      updated: SubscriptionData[];
      deleted: SubscriptionDeleteInfo[];
    };
    requestedAt: Date;
    permissionHints: Record<string, RoomPermissions>;
  }>;

  /**
   * Returns a thread and the associated inbox notification and subscription if it exists.
   *
   * @example
   * const { thread, inboxNotification, subscription } = await room.getThread("th_xxx");
   */
  getThread(threadId: string): Promise<{
    thread?: ThreadData<TM, CM>;
    inboxNotification?: InboxNotificationData;
    subscription?: SubscriptionData;
  }>;

  /**
   * Creates a thread.
   *
   * @example
   * const thread = await room.createThread({
   *   body: {
   *     version: 1,
   *     content: [{ type: "paragraph", children: [{ text: "Hello" }] }],
   *   },
   * })
   */
  createThread(options: {
    threadId?: string;
    commentId?: string;
    visibility?: ThreadVisibility;
    metadata: TM | undefined;
    body: CommentBody;
    commentMetadata?: CM;
    attachmentIds?: string[];
  }): Promise<ThreadData<TM, CM>>;

  /**
   * Deletes a thread.
   *
   * @example
   * await room.deleteThread("th_xxx");
   */
  deleteThread(threadId: string): Promise<void>;

  /**
   * Edits a thread's metadata.
   * To delete an existing metadata property, set its value to `null`.
   *
   * @example
   * await room.editThreadMetadata({ threadId: "th_xxx", metadata: { x: 100, y: 100 } })
   */
  editThreadMetadata(options: {
    metadata: Patchable<TM>;
    threadId: string;
  }): Promise<TM>;

  /**
   * Edits a comment's metadata.
   * To delete an existing metadata property, set its value to `null`.
   *
   * @example
   * await room.editCommentMetadata({ threadId: "th_xxx", commentId: "cm_xxx", metadata: { tag: "important", externalId: 1234 } })
   */
  editCommentMetadata(options: {
    threadId: string;
    commentId: string;
    metadata: Patchable<CM>;
  }): Promise<CM>;

  /**
   * Marks a thread as resolved.
   *
   * @example
   * await room.markThreadAsResolved("th_xxx");
   */
  markThreadAsResolved(threadId: string): Promise<void>;

  /**
   * Marks a thread as unresolved.
   *
   * @example
   * await room.markThreadAsUnresolved("th_xxx");
   */
  markThreadAsUnresolved(threadId: string): Promise<void>;

  /**
   * Subscribes the user to a thread.
   *
   * @example
   * await room.subscribeToThread("th_xxx");
   */
  subscribeToThread(threadId: string): Promise<SubscriptionData>;

  /**
   * Unsubscribes the user from a thread.
   *
   * @example
   * await room.unsubscribeFromThread("th_xxx");
   */
  unsubscribeFromThread(threadId: string): Promise<void>;

  /**
   * Creates a comment.
   *
   * @example
   * await room.createComment({
   *   threadId: "th_xxx",
   *   body: {
   *     version: 1,
   *     content: [{ type: "paragraph", children: [{ text: "Hello" }] }],
   *   },
   * });
   */
  createComment(options: {
    threadId: string;
    commentId?: string;
    body: CommentBody;
    metadata?: CM;
    attachmentIds?: string[];
  }): Promise<CommentData<CM>>;

  /**
   * Edits a comment.
   *
   * @example
   * await room.editComment({
   *   threadId: "th_xxx",
   *   commentId: "cm_xxx"
   *   body: {
   *     version: 1,
   *     content: [{ type: "paragraph", children: [{ text: "Hello" }] }],
   *   },
   * });
   */
  editComment(options: {
    threadId: string;
    commentId: string;
    body: CommentBody;
    metadata?: Patchable<CM>;
    attachmentIds?: string[];
  }): Promise<CommentData<CM>>;

  /**
   * Deletes a comment.
   * If it is the last non-deleted comment, the thread also gets deleted.
   *
   * @example
   * await room.deleteComment({
   *   threadId: "th_xxx",
   *   commentId: "cm_xxx"
   * });
   */
  deleteComment(options: {
    threadId: string;
    commentId: string;
  }): Promise<void>;

  /**
   * Adds a reaction from a comment for the current user.
   *
   * @example
   * await room.addReaction({ threadId: "th_xxx", commentId: "cm_xxx", emoji: "👍" })
   */
  addReaction(options: {
    threadId: string;
    commentId: string;
    emoji: string;
  }): Promise<CommentUserReaction>;

  /**
   * Removes a reaction from a comment.
   *
   * @example
   * await room.removeReaction({ threadId: "th_xxx", commentId: "cm_xxx", emoji: "👍" })
   */
  removeReaction(options: {
    threadId: string;
    commentId: string;
    emoji: string;
  }): Promise<void>;

  /**
   * Creates a local attachment from a file.
   *
   * @example
   * room.prepareAttachment(file);
   */
  prepareAttachment(file: File): CommentLocalAttachment;

  /**
   * Uploads a local attachment.
   *
   * @example
   * const attachment = room.prepareAttachment(file);
   * await room.uploadAttachment(attachment);
   */
  uploadAttachment(
    attachment: CommentLocalAttachment,
    options?: UploadAttachmentOptions
  ): Promise<CommentAttachment>;

  /**
   * Returns a presigned URL for an attachment by its ID.
   *
   * @example
   * await room.getAttachmentUrl("at_xxx");
   */
  getAttachmentUrl(attachmentId: string): Promise<string>;

  /**
   * Uploads a file for a `LiveFile`.
   *
   * @example
   * const liveFile = await room.uploadFile(file);
   */
  uploadFile(file: File, options?: UploadFileOptions): Promise<LiveFile>;

  /**
   * Returns a presigned URL for a `LiveFile`.
   *
   * @example
   * await getFileUrl("fl_xxx");
   *
   * @example
   * await getFileUrl(liveFile);
   */
  getFileUrl(file: LiveFileReference): Promise<string>;

  /**
   * Gets the user's subscription settings for the current room.
   *
   * @example
   * const settings = await room.getSubscriptionSettings();
   */
  getSubscriptionSettings(
    options?: GetSubscriptionSettingsOptions
  ): Promise<RoomSubscriptionSettings>;

  /**
   * Updates the user's subscription settings for the current room.
   *
   * @example
   * await room.updateSubscriptionSettings({ threads: "replies_and_mentions" });
   */
  updateSubscriptionSettings(
    settings: Partial<RoomSubscriptionSettings>
  ): Promise<RoomSubscriptionSettings>;

  /**
   * @private
   *
   * Internal use only. Signature might change in the future.
   */
  markInboxNotificationAsRead(notificationId: string): Promise<void>;
};

export type YjsSyncStatus = "loading" | "synchronizing" | "synchronized";

/**
 * Interface that @liveblocks/yjs must respect.
 * This interface type is declare in @liveblocks/core, so we don't have to
 * depend on `yjs`. It's only used to determine the API contract between
 * @liveblocks/core and @liveblocks/yjs.
 */
export interface IYjsProvider {
  synced: boolean;
  getStatus: () => YjsSyncStatus;
  on(event: "sync", listener: (synced: boolean) => void): void;
  on(event: "status", listener: (status: YjsSyncStatus) => void): void;
  off(event: "sync", listener: (synced: boolean) => void): void;
  off(event: "status", listener: (status: YjsSyncStatus) => void): void;
}

/**
 * A "Sync Source" can be a Storage document, a Yjs document, Comments,
 * Notifications, etc.
 * The Client keeps a registry of all active sync sources, and will use it to
 * determine the global "sync status" for Liveblocks.
 */
export interface SyncSource {
  setSyncStatus(status: InternalSyncStatus): void;
  getStatus(): InternalSyncStatus;
  destroy(): void;
}

/**
 * @private
 *
 * Private methods to directly control the underlying state machine for this
 * room. Used in the core internals and for unit testing, but as a user of
 * Liveblocks, NEVER USE ANY OF THESE METHODS DIRECTLY, because bad things
 * will probably happen if you do.
 */
export type PrivateRoomApi = {
  // For introspection in unit tests only
  presenceBuffer: Json | undefined;
  undoStack: readonly {
    readonly id: number;
    readonly frames: readonly Readonly<Stackframe<JsonObject>>[];
  }[];
  redoStack: readonly {
    readonly id: number;
    readonly frames: readonly Readonly<Stackframe<JsonObject>>[];
  }[];
  nodeCount: number;

  // Get/set the associated Yjs provider on this room
  getYjsProvider(): IYjsProvider | undefined;
  setYjsProvider(provider: IYjsProvider | undefined): void;
  yjsProviderDidChange: Observable<void>;

  // For DevTools support (Liveblocks browser extension)
  getSelf_forDevTools(): DevTools.UserTreeNode | null;
  getOthers_forDevTools(): readonly DevTools.UserTreeNode[];

  // For reporting editor metadata
  reportTextEditor(editor: TextEditorType, rootKey: string): Promise<void>;

  getPermissionMatrix(): PermissionMatrix | undefined;

  createTextMention(mentionId: string, mention: MentionData): Promise<void>;
  deleteTextMention(mentionId: string): Promise<void>;

  // Version History APIs
  listHistoryVersions(): Promise<{
    versions: HistoryVersion[];
    requestedAt: Date;
  }>;
  listHistoryVersionsSince(options: ListTextVersionsSinceOptions): Promise<{
    versions: HistoryVersion[];
    requestedAt: Date;
  }>;

  fetchStorageHistoryVersion(versionId: string): Promise<Response>;
  fetchYjsHistoryVersion(versionId: string): Promise<Response>;
  // Reconstructs a detached, read-only LiveObject tree from a storage version's
  // node stream (typed as LsonObject -- a historic snapshot may not match the
  // room's current Storage schema).
  liveObjectFromNodeStream(nodes: NodeStream): LiveObject<LsonObject>;
  reconcileStorageWithNodes(nodes: NodeStream): void;
  createVersionHistorySnapshot(): Promise<void>;
  deleteHistoryVersion(versionId: string): Promise<void>;

  executeContextualPrompt(options: {
    prompt: string;
    context: ContextualPromptContext;
    previous?: {
      prompt: string;
      response: ContextualPromptResponse;
    };
    signal: AbortSignal;
  }): Promise<string>;

  // NOTE: These are only used for some edge case unit tests or our e2e test app!
  simulate: {
    explicitClose(event: IWebSocketCloseEvent): void;
    rawSend(data: string): void;
    incomingMessage(data: string): void;
  };

  attachmentUrlsStore: BatchStore<string, string>;
  fileUrlsStore: BatchStore<FileUrlData, string>;
  readonly history: Observable<
    | { action: "push"; id: number }
    | { action: "undo"; id: number }
    | { action: "redo"; id: number }
    | { action: "clear" }
    | { action: "discard"; ids: number[] }
  >;
};

function connectionAccessFromScopes(scopes: string[]): {
  canWrite: boolean;
  canComment: boolean;
} {
  const roomPermissions = normalizeRoomPermissions(scopes);
  const matrix = permissionMatrixFromScopes(roomPermissions);
  return {
    canWrite: hasPermissionAccess(matrix, "storage", "write"),
    canComment: hasPermissionAccess(matrix, "comments", "write"),
  };
}

function makeIdFactory(connectionId: number): IdFactory {
  let count = 0;
  return () => `${connectionId}:${count++}`;
}

type Stackframe<P extends JsonObject> = Op | PresenceStackframe<P>;

type PresenceStackframe<P extends JsonObject> = {
  readonly type: "presence";
  readonly data: P;
};

type HistoryStackItem<P extends JsonObject> = {
  id: number;
  frames: Stackframe<P>[];
};

type IdFactory = () => string;

export type StaticSessionInfo = {
  readonly userId?: string;
  readonly userInfo?: IUserInfo;
};

export type DynamicSessionInfo = {
  readonly actor: number;
  readonly nonce: string;
  readonly permissionMatrix: PermissionMatrix;
  readonly meta: JsonObject;
};

type RoomState<
  P extends JsonObject,
  S extends LsonObject,
  U extends BaseUserMeta,
  E extends Json,
> = {
  /**
   * All pending changes that yet need to be synced.
   */
  buffer: {
    flushTimerID: TimeoutID | undefined;

    // When the last flush happened. Together with config.throttleDelay, this
    // will control whether the next flush will be sent out immediately, or if
    // a flush will get scheduled for a few milliseconds into the future.
    readonly lastFlushedAt: number;

    // Queued-up "my presence" updates to be flushed at the earliest convenience
    presenceUpdates:
      | { type: "partial"; data: Partial<P> }
      | { type: "full"; data: P }
      | null;
    messages: ClientMsg<P, E>[];
    storageOperations: ClientWireOp[];
  };

  //
  // The "self" User takes assembly of three sources-of-truth:
  // - The JWT token provides the userId and userInfo metadata (static)
  // - The server, in its initial ROOM_STATE message, will provide the actor ID
  //   and the scopes (dynamic)
  // - The presence is provided by the client's initialPresence configuration (presence)
  //
  readonly staticSessionInfoSig: Signal<StaticSessionInfo | null>;
  readonly dynamicSessionInfoSig: Signal<DynamicSessionInfo | null>;
  readonly myPresence: PatchableSignal<P>;
  readonly others: ManagedOthers<P, U>;

  idFactory: IdFactory | null;
  initialStorage: S;

  yjsProvider: IYjsProvider | undefined;
  readonly yjsProviderDidChange: EventSource<void>;

  pool: ManagedPool;
  root: LiveObject<S> | undefined;

  undoStack: HistoryStackItem<P>[];
  redoStack: HistoryStackItem<P>[];

  /**
   * When history is paused, all operations will get queued up here. When
   * history is resumed, these operations get "committed" to the undo stack.
   */
  pausedHistory: null | Deque<Stackframe<P>>;

  /**
   * Place to collect all mutations during a batch. Ops will be sent over the
   * wire after the batch is ended.
   */
  activeBatch: {
    ops: ClientWireOp[];
    reverseOps: Deque<Stackframe<P>>;
    updates: {
      others: [];
      presence: boolean;
      storageUpdates: Map<string, StorageUpdate>;
    };

    // When `history.resume()` runs inside `room.batch()`, flushing paused
    // history must wait until after the batch’s `reverseOps` are merged
    // otherwise those ops become a second undo step.
    scheduleHistoryResume: boolean;

    // LiveText can dispatch with empty `ops` while UPDATE_TEXT is in-flight
    // (queued edits) but still request redo clearing via DispatchOptions.
    clearRedoStack?: boolean;
  } | null;

  // A registry of yet-unacknowledged Ops. These Ops have already been
  // submitted to the server, but have not yet been acknowledged. Indexed both
  // by opId and by (parentId, parentKey) position. See UnacknowledgedOps.
  readonly unacknowledgedOps: UnacknowledgedOps;
};

export type Polyfills = {
  atob?: (data: string) => string;
  fetch?: typeof fetch;
  WebSocket?: IWebSocket;
};

/**
 * Makes all tuple positions optional.
 * Example, turns:
 *   [foo: string; bar: number]
 * into:
 *   [foo?: string; bar?: number]
 */
type OptionalTuple<T extends any[]> = { [K in keyof T]?: T[K] };

/**
 * Returns Partial<T> if all fields on C are optional, T otherwise.
 */
export type PartialUnless<C, T> =
  Record<string, never> extends C
    ? Partial<T>
    : // Extra test. We'll want to treat "never" as if the empty object is
      // assignable to it, because otherwise it will not
      [C] extends [never]
      ? Partial<T>
      : T;

/**
 * Returns OptionalTupleUnless<T> if all fields on C are optional, T otherwise.
 */
export type OptionalTupleUnless<C, T extends any[]> =
  Record<string, never> extends C
    ? OptionalTuple<T>
    : // Extra test. We'll want to treat "never" as if the empty object is
      // assignable to it, because otherwise it will not
      [C] extends [never]
      ? OptionalTuple<T>
      : T;

export type RoomDelegates = Omit<Delegates<AuthValue>, "canZombie">;

/** @internal */
export type RoomConfig<TM extends BaseMetadata, CM extends BaseMetadata> = {
  delegates: RoomDelegates;

  roomId: string;
  throttleDelay: number;
  lostConnectionTimeout: number;
  backgroundKeepAliveTimeout?: number;

  polyfills?: Polyfills;

  roomHttpClient: RoomHttpApi<TM, CM>;

  baseUrl: string;
  enableDebugLogging?: boolean;

  badgeLocation?: BadgeLocation;

  // We would not have to pass this complicated factory/callback functions to
  // the createRoom() function if we would simply pass the Client instance to
  // the Room instance, so it can directly call this back on the Client.
  createSyncSource: () => SyncSource;
  errorEventSource: EventSource<LiveblocksError>;
};

function userToTreeNode(
  key: string,
  user: User<JsonObject, BaseUserMeta>
): DevTools.UserTreeNode {
  return {
    type: "User",
    id: `${user.connectionId}`,
    key,
    payload: {
      connectionId: user.connectionId,
      id: user.id,
      info: user.info,
      presence: user.presence,
      isReadOnly: !user.canWrite,
    },
  };
}

/**
 * Returns a ref to access if, and if so, how long the current tab is in the
 * background and an unsubscribe function.
 *
 * The `inBackgroundSince` value will either be a JS timestamp indicating the
 * moment the tab was put into the background, or `null` in case the tab isn't
 * currently in the background. In non-DOM environments, this will always
 * return `null`.
 */
function installBackgroundTabSpy(): [
  inBackgroundSince: { readonly current: number | null },
  unsub: () => void,
] {
  const doc = typeof document !== "undefined" ? document : undefined;
  const inBackgroundSince: { current: number | null } = { current: null };

  function onVisibilityChange() {
    if (doc?.visibilityState === "hidden") {
      inBackgroundSince.current = inBackgroundSince.current ?? Date.now();
    } else {
      inBackgroundSince.current = null;
    }
  }

  doc?.addEventListener("visibilitychange", onVisibilityChange);
  const unsub = () => {
    doc?.removeEventListener("visibilitychange", onVisibilityChange);
  };

  return [inBackgroundSince, unsub];
}

function makeNodeMapBuffer() {
  let map: NodeMap = new Map();
  return {
    /** Append a "page" of nodes to the current NodeMap buffer. */
    append(chunk: NodeStream) {
      for (const [id, node] of chunk) {
        map.set(id, node);
      }
    },
    /** Return the contents of the current NodeMap buffer, and create a fresh new one. */
    take(): NodeMap {
      const result = map;
      map = new Map();
      return result;
    },
  };
}

function topLevelKeysOf(nodes: NodeMap): Set<string> {
  const keys = new Set<string>();

  // The root's primitive (non-Live) keys are stored inline in its `data`.
  const root = nodes.get("root") as SerializedRootObject | undefined;
  for (const key in root?.data) {
    keys.add(key);
  }

  // Live children of the root are separate nodes pointing back at it.
  for (const node of nodes.values()) {
    if (node.parentId === "root") {
      keys.add(node.parentKey);
    }
  }

  return keys;
}

/**
 * @internal
 * Initializes a new Room, and returns its public API.
 */
export function createRoom<
  P extends JsonObject,
  S extends LsonObject,
  U extends BaseUserMeta,
  E extends Json,
  TM extends BaseMetadata,
  CM extends BaseMetadata,
  FM extends Json = DFM,
  FMD extends Json = DFMD,
>(
  options: { initialPresence: P; initialStorage: S },
  config: RoomConfig<TM, CM>
): Room<P, S, U, E, TM, CM, FM, FMD> {
  const roomId = config.roomId;
  const initialPresence = options.initialPresence; // ?? {};
  const initialStorage = options.initialStorage; // ?? {};

  const httpClient = config.roomHttpClient;

  const [inBackgroundSince, uninstallBgTabSpy] = installBackgroundTabSpy();

  // Create a delegate pair for (a specific) Live Room socket connection(s)
  const delegates = {
    ...config.delegates,

    // A connection is allowed to go into "zombie state" only if all of the
    // following conditions apply:
    //
    // - The `backgroundKeepAliveTimeout` client option is configured
    // - The browser window has been in the background for at least
    //   `backgroundKeepAliveTimeout` milliseconds
    // - There are no pending changes scoped to this room (Storage, Yjs)
    //
    canZombie() {
      return (
        config.backgroundKeepAliveTimeout !== undefined &&
        inBackgroundSince.current !== null &&
        Date.now() >
          inBackgroundSince.current + config.backgroundKeepAliveTimeout &&
        syncSourceForStorage.getStatus() !== "synchronizing" &&
        syncSourceForYjs.getStatus() !== "synchronizing"
      );
    },
  };

  const managedSocket: ManagedSocket<AuthValue> = new ManagedSocket(
    delegates,
    config.enableDebugLogging
  );

  // The single source of truth for still-unacknowledged ops. Created up front
  // so the pool can hold a (read-only) reference to the same instance the room
  // mutates.
  const unacknowledgedOps = new UnacknowledgedOps();

  // The room's internal stateful context
  const context: RoomState<P, S, U, E> = {
    buffer: {
      flushTimerID: undefined,
      lastFlushedAt: 0,
      presenceUpdates:
        // Queue up the initial presence message as a Full Presence™ update
        {
          type: "full",
          data: initialPresence,
        },
      messages: [],
      storageOperations: [],
    },

    staticSessionInfoSig: new Signal<StaticSessionInfo | null>(null),
    dynamicSessionInfoSig: new Signal<DynamicSessionInfo | null>(null),
    myPresence: new PatchableSignal(initialPresence),
    others: new ManagedOthers<P, U>(),

    initialStorage,
    idFactory: null,

    // The Yjs provider associated to this room
    yjsProvider: undefined,
    yjsProviderDidChange: makeEventSource(),

    // Storage
    pool: createManagedPool({
      getCurrentConnectionId,
      onDispatch,
      isStorageWritable,
      unacknowledgedOps,
    }),
    root: undefined,

    undoStack: [],
    redoStack: [],
    pausedHistory: null,

    activeBatch: null,
    unacknowledgedOps,
  };

  let nextHistoryItemId = 0;
  // Depth counter for nested history.disable() calls, 0 means history is not disabled
  let historyDisabled = 0;

  // Accumulates nodes as initial storage arrives in chunks via
  // STORAGE_CHUNK messages. Once the final chunk arrives (with
  // done: true), the complete map is passed to processInitialStorage().
  const nodeMapBuffer = makeNodeMapBuffer();

  // Tracks timing of storage fetch for debug logging
  const stopwatch = config.enableDebugLogging ? makeStopWatch() : undefined;

  let lastTokenKey: string | undefined;
  function onStatusDidChange(newStatus: Status) {
    const authValue = managedSocket.authValue;
    if (authValue !== null) {
      const tokenKey = getBearerTokenFromAuthValue(authValue);

      if (tokenKey !== lastTokenKey) {
        lastTokenKey = tokenKey;

        if (authValue.type === "secret") {
          const token = authValue.token.parsed;
          context.staticSessionInfoSig.set({
            userId: token.uid,
            userInfo: token.ui,
          });
        } else {
          context.staticSessionInfoSig.set({
            userId: undefined,
            userInfo: undefined,
          });
        }
      }
    }

    // Forward to the outside world
    eventHub.status.notify(newStatus);
    notifySelfChanged();
  }

  let _connectionLossTimerId: TimeoutID | undefined;
  let _hasLostConnection = false;

  function handleConnectionLossEvent(newStatus: Status) {
    if (newStatus === "reconnecting") {
      _connectionLossTimerId = setTimeout(() => {
        eventHub.lostConnection.notify("lost");
        _hasLostConnection = true;

        // Clear the others
        context.others.clearOthers();
        notify({ others: [{ type: "reset" }] });
      }, config.lostConnectionTimeout);
    } else {
      clearTimeout(_connectionLossTimerId);

      if (_hasLostConnection) {
        if (newStatus === "disconnected") {
          eventHub.lostConnection.notify("failed");
        } else {
          // Typically the case when going back to "connected", but really take
          // *any* other state change as a recovery sign
          eventHub.lostConnection.notify("restored");
        }

        _hasLostConnection = false;
      }
    }
  }

  function onDidConnect() {
    // Re-broadcast the full user presence as soon as we (re)connect
    context.buffer.presenceUpdates = {
      type: "full",
      data:
        // Because context.me.current is a readonly object, we'll have to
        // make a copy here. Otherwise, type errors happen later when
        // "patching" my presence.
        { ...context.myPresence.get() },
    };

    // NOTE: There was a flush here before, but I don't think it's really
    // needed anymore. We're now combining this flush with the one below, to
    // combine them in a single batch.
    // tryFlushing();

    // If a storage fetch has ever been initiated, we assume the client is
    // interested in storage, so we will refresh it after a reconnection.
    if (_getStorage$ !== null) {
      refreshStorage();
    }
    flushNowOrSoon();
  }

  function onDidDisconnect() {
    clearTimeout(context.buffer.flushTimerID);

    // Every op still pending at this point was in flight on the connection
    // that just died: the server may have processed it (with its ack lost in
    // the disconnect), or never received it. Mark them, so that optimistic
    // position predictions (like the LiveList tail-bump) stop applying to
    // them: such predictions are only sound for ops the server has provably
    // not processed yet.
    context.unacknowledgedOps.markAllAsPossiblyStored();
  }

  // Register events handlers for events coming from the socket
  // We never have to unsubscribe, because the Room and the Connection Manager
  // will have the same life-time.
  managedSocket.events.onMessage.subscribe(handleServerMessage);
  managedSocket.events.statusDidChange.subscribe(onStatusDidChange);
  managedSocket.events.statusDidChange.subscribe(handleConnectionLossEvent);
  managedSocket.events.didConnect.subscribe(onDidConnect);
  managedSocket.events.didDisconnect.subscribe(onDidDisconnect);
  managedSocket.events.onConnectionError.subscribe(({ message, code }) => {
    const type = "ROOM_CONNECTION_ERROR";
    const err = new LiveblocksError(message, { type, code, roomId });
    const didNotify = config.errorEventSource.notify(err);
    if (!didNotify) {
      if (process.env.NODE_ENV !== "production") {
        console.error(
          `Connection to websocket server closed. Reason: ${message} (code: ${code}).`
        );
      }
    }
  });

  function onDispatch(
    ops: ClientWireOp[],
    reverse: Op[],
    storageUpdates: Map<string, StorageUpdate>,
    options?: DispatchOptions
  ): void {
    if (context.activeBatch) {
      for (const op of ops) {
        context.activeBatch.ops.push(op);
      }
      for (const [key, value] of storageUpdates) {
        context.activeBatch.updates.storageUpdates.set(
          key,
          mergeStorageUpdates(
            context.activeBatch.updates.storageUpdates.get(key),
            value
          )
        );
      }
      context.activeBatch.reverseOps.pushLeft(reverse);
      // LiveText may dispatch with empty `ops` while an UPDATE_TEXT is
      // in-flight (queued edits), but still pass `clearRedoStack: true`.
      // Honor that here — the batch finally-block only sees ops.length.
      if (options?.clearRedoStack) {
        context.activeBatch.clearRedoStack = true;
      }
    } else {
      if (reverse.length > 0) {
        addToUndoStack(reverse);
      }
      if (options?.clearRedoStack ?? ops.length > 0) {
        clearRedoStack();
      }
      if (ops.length > 0) {
        dispatchOps(ops);
      }
      notify({ storageUpdates });
    }
  }

  function isStorageWritable(): boolean {
    const permissionMatrix =
      context.dynamicSessionInfoSig.get()?.permissionMatrix;
    // If we aren't connected yet, assume we can write
    return permissionMatrix !== undefined
      ? hasPermissionAccess(permissionMatrix, "storage", "write")
      : true;
  }

  const eventHub = {
    status: makeEventSource<Status>(), // New/recommended API
    lostConnection: makeEventSource<LostConnectionEvent>(),

    customEvent: makeEventSource<RoomEventMessage<P, U, E>>(),
    self: makeEventSource<User<P, U>>(),
    myPresence: makeEventSource<P>(),
    others: makeEventSource<OthersEvent<P, U>>(),
    storageBatch: makeEventSource<StorageUpdate[]>(),
    history: makeEventSource<HistoryEvent>(),
    privateHistory: makeEventSource<PrivateHistoryEvent>(),
    storageDidLoad: makeEventSource<void>(),
    storageStatus: makeEventSource<StorageStatus>(),
    ydoc: makeEventSource<YDocUpdateServerMsg | UpdateYDocClientMsg>(),

    comments: makeEventSource<CommentsEventServerMsg>(),
    feeds: makeEventSource<FeedsEventServerMsg<FM, FMD>>(),
    roomWillDestroy: makeEventSource<void>(),
  };

  async function createTextMention(mentionId: string, mention: MentionData) {
    return httpClient.createTextMention({ roomId, mentionId, mention });
  }

  async function deleteTextMention(mentionId: string) {
    return httpClient.deleteTextMention({ roomId, mentionId });
  }

  async function reportTextEditor(type: TextEditorType, rootKey: string) {
    await httpClient.reportTextEditor({ roomId, type, rootKey });
  }

  async function listHistoryVersions() {
    return httpClient.listHistoryVersions({ roomId });
  }

  async function listHistoryVersionsSince(
    options: ListTextVersionsSinceOptions
  ) {
    return httpClient.listHistoryVersionsSince({
      roomId,
      since: options.since,
      signal: options.signal,
    });
  }

  async function fetchStorageHistoryVersion(versionId: string) {
    return httpClient.fetchStorageHistoryVersion({ roomId, versionId });
  }

  async function fetchYjsHistoryVersion(versionId: string) {
    return httpClient.fetchYjsHistoryVersion({ roomId, versionId });
  }

  async function createVersionHistorySnapshot() {
    return httpClient.createVersionHistorySnapshot({ roomId });
  }

  async function deleteHistoryVersion(versionId: string) {
    return httpClient.deleteHistoryVersion({ roomId, versionId });
  }

  async function executeContextualPrompt(options: {
    prompt: string;
    context: ContextualPromptContext;
    previous?: {
      prompt: string;
      response: ContextualPromptResponse;
    };
    signal: AbortSignal;
  }) {
    return httpClient.executeContextualPrompt({
      roomId,
      ...options,
    });
  }

  function sendMessages(messages: ClientMsg<P, E>[]) {
    managedSocket.send(stringify(messages));
  }

  const self = DerivedSignal.from(
    context.staticSessionInfoSig,
    context.dynamicSessionInfoSig,
    context.myPresence,
    (staticSession, dynamicSession, myPresence): User<P, U> | null => {
      if (staticSession === null || dynamicSession === null) {
        return null;
      } else {
        const canWrite = hasPermissionAccess(
          dynamicSession.permissionMatrix,
          "storage",
          "write"
        );
        return {
          connectionId: dynamicSession.actor,
          id: staticSession.userId,
          info: staticSession.userInfo,
          presence: myPresence,
          canWrite,
          canComment: hasPermissionAccess(
            dynamicSession.permissionMatrix,
            "comments",
            "write"
          ),
        };
      }
    }
  );

  let _lastSelf: Readonly<User<P, U>> | undefined;
  function notifySelfChanged() {
    const currSelf = self.get();
    if (currSelf !== null && currSelf !== _lastSelf) {
      eventHub.self.notify(currSelf);
      _lastSelf = currSelf;
    }
  }

  // For use in DevTools
  const selfAsTreeNode = DerivedSignal.from(self, (me) =>
    me !== null ? userToTreeNode("Me", me) : null
  );

  // Serializes the current live Storage into a NodeMap and diffs it against
  // `target`, returning the ops that make the live tree match `target`. Shared
  // by storage load (applied remotely) and restore (applied locally).
  function diffCurrentStorageAgainst(
    target: NodeMap,
    options?: { includeLiveTextUpdates?: boolean }
  ): Op[] {
    const current: NodeMap = new Map();
    for (const [id, crdt] of context.pool.nodes) {
      current.set(id, crdt._serialize());
    }
    return diffNodeMap(current, target, options);
  }

  function createOrUpdateRootFromMessage(nodes: NodeMap) {
    if (nodes.size === 0) {
      throw new Error("Internal error: cannot load storage without items");
    }

    if (context.root !== undefined) {
      // The snapshot replaces everything that the server confirmed before
      stopPredicting();

      const result = applyRemoteOps(diffCurrentStorageAgainst(nodes));

      // LiveText nodes are not covered by the op diff above (their op path
      // carries pending-op transformation semantics that don't apply to
      // authoritative snapshots). Reconcile them directly; nodes with pending
      // text ops retain their pre-snapshot state until the offline replay
      // returns the missing authoritative history.
      for (const [id, crdt] of nodes) {
        if (crdt.type === CrdtType.TEXT) {
          const node = context.pool.nodes.get(id);
          if (node !== undefined && isLiveText(node)) {
            // An authoritative snapshot from the server, so whatever it
            // changes locally is a remote change as far as subscribers go.
            const update = node._resyncText(crdt.data, crdt.version, REMOTE);
            if (update !== undefined) {
              result.updates.storageUpdates.set(
                id,
                mergeStorageUpdates(
                  result.updates.storageUpdates.get(id),
                  update
                )
              );
            }
          }
        }
      }

      notify(result.updates);
    } else {
      context.root = LiveObject._fromItems<S>(
        nodes as NodeStream,
        context.pool
      );
    }

    const canWrite = self.get()?.canWrite ?? true;

    // Populate only top-level keys that storage doesn't have yet, using `initialStorage`
    const serverTopLevelKeys = topLevelKeysOf(nodes);
    const root = context.root;
    disableHistory(() => {
      for (const key in context.initialStorage) {
        if (!serverTopLevelKeys.has(key)) {
          if (canWrite) {
            root.set(key, cloneLson(context.initialStorage[key]));
          } else {
            console.warn(
              `Attempted to populate missing storage key '${key}', but current user has no write access`
            );
          }
        }
      }
    });
  }

  function notifyPrivateHistory(event: PrivateHistoryEvent) {
    if (historyDisabled > 0) return;
    eventHub.privateHistory.notify(event);
  }

  function clearRedoStack() {
    if (context.redoStack.length === 0) return;
    const ids = context.redoStack.map((item) => item.id);
    context.redoStack.length = 0;
    notifyPrivateHistory({ action: "discard", ids });
  }

  /**
   * Reconciles the live Storage so it matches the given target nodes (e.g. a
   * historic version snapshot): diffs them against the current state and applies
   * the minimal set of ops.
   *
   * Unlike loading storage (`createOrUpdateRootFromMessage`, which applies
   * *remotely* -- silent server state), this is a deliberate local action, so
   * the diff is committed as a single undoable batch that is broadcast to other
   * clients and sent to the server. Mirrors the commit sequence of undo()/redo().
   */
  function reconcileStorageWithNodes(nodes: NodeStream): void {
    if (context.root === undefined) {
      throw new Error("Cannot reconcile storage before it is loaded");
    }

    const ops = diffCurrentStorageAgainst(
      new Map<string, SerializedCrdt>(nodes),
      { includeLiveTextUpdates: true }
    );
    if (ops.length === 0) {
      return; // Already identical -- nothing to do.
    }

    // A restore is a fresh local edit: its reverse goes on the undo stack and
    // the redo stack is cleared.
    const result = applyLocalOps(ops);
    if (result.reverse.length > 0) {
      addToUndoStack(result.reverse);
    }
    context.redoStack.length = 0;
    for (const op of result.opsToEmit) {
      context.buffer.storageOperations.push(op);
    }
    notify(result.updates);
    onHistoryChange();
    flushNowOrSoon();
  }

  function _addToRealUndoStack(frames: Stackframe<P>[]) {
    // If undo stack is too large, we remove the older item
    if (context.undoStack.length >= 50) {
      const evicted = context.undoStack.shift();
      if (evicted !== undefined) {
        notifyPrivateHistory({ action: "discard", ids: [evicted.id] });
      }
    }

    const id = nextHistoryItemId++;
    context.undoStack.push({ id, frames });
    notifyPrivateHistory({ action: "push", id });
    onHistoryChange();
  }

  function addToUndoStack(frames: Stackframe<P>[]) {
    if (context.pausedHistory !== null) {
      context.pausedHistory.pushLeft(frames);
    } else {
      _addToRealUndoStack(frames);
    }
  }

  type NotifyUpdates = {
    storageUpdates?: Map<string, StorageUpdate>;
    presence?: boolean;
    others?: InternalOthersEvent<P, U>[];
  };

  function notify(updates: NotifyUpdates) {
    const storageUpdates = updates.storageUpdates;
    const othersUpdates = updates.others;

    if (othersUpdates !== undefined && othersUpdates.length > 0) {
      const others = context.others.get();
      for (const event of othersUpdates) {
        eventHub.others.notify({ ...event, others });
      }
    }

    if (updates.presence ?? false) {
      notifySelfChanged();
      eventHub.myPresence.notify(context.myPresence.get());
    }

    if (storageUpdates !== undefined && storageUpdates.size > 0) {
      // This is the only place Storage updates reach subscribers, so it's
      // where the internal `optimistic` flag gets dropped. See OpSource.
      const updates = Array.from(storageUpdates.values(), (update) => ({
        ...update,
        source: toUpdateSource(update.source),
      }));
      eventHub.storageBatch.notify(updates);
    }
    notifyStorageStatus();
  }

  function getCurrentConnectionId() {
    const info = context.dynamicSessionInfoSig.get();
    if (info) {
      return info.actor;
    }

    throw new Error(
      "Internal. Tried to get connection id but connection was never open"
    );
  }

  /**
   * How each still-unacknowledged op was made, for the ops where that isn't a
   * plain edit. Lets an ack be reported with the same `via` as the change it
   * confirms, instead of every ack looking like a fresh edit.
   */
  const viaByOpId = new Map<string, Via>();

  function viaOfAckedOp(opId: string): Via {
    const via = viaByOpId.get(opId);
    if (via === undefined) {
      return "edit";
    }
    viaByOpId.delete(opId);
    return via;
  }

  function applyLocalOps(
    frames: readonly Stackframe<P>[],
    localSource: Extract<UpdateSource, { origin: "local" }> = LOCAL_EDIT
  ): {
    opsToEmit: ClientWireOp[]; // Ops to send over the wire afterwards
    reverse: Stackframe<P>[]; // Reverse ops to add to the undo stack aftwards
    // Updates to notify about afterwards
    updates: {
      storageUpdates: Map<string, StorageUpdate>;
      presence: boolean;
    };
  } {
    const [pframes, ops] = partition(
      frames,
      (f): f is PresenceStackframe<P> => f.type === "presence"
    );

    // Restoring a detached LiveText starts a new server-side text timeline.
    // Reusing the old ID could let operations from the deleted timeline apply
    // to this new lifetime without being rebased. Ops replayed after reconnect
    // already have opIds and must keep their original IDs.
    const restoredTextIds = new Map<string, string>();
    for (const op of ops) {
      if (
        op.type === OpCode.CREATE_TEXT &&
        op.opId === undefined &&
        context.pool.nodes.get(op.id) === undefined &&
        !restoredTextIds.has(op.id)
      ) {
        restoredTextIds.set(op.id, context.pool.generateId());
      }
    }

    const remappedOps =
      restoredTextIds.size === 0
        ? ops
        : ops.map((op): Op => {
            if (op.opId !== undefined) {
              return op;
            }

            const id = restoredTextIds.get(op.id);

            if (isCreateOp(op)) {
              const parentId = restoredTextIds.get(op.parentId);
              const deletedId =
                op.deletedId === undefined
                  ? undefined
                  : restoredTextIds.get(op.deletedId);

              if (
                id === undefined &&
                parentId === undefined &&
                deletedId === undefined
              ) {
                return op;
              }

              if (op.type === OpCode.CREATE_TEXT && id !== undefined) {
                return {
                  ...op,
                  id,
                  version: 0,
                  ...(parentId === undefined ? {} : { parentId }),
                  ...(deletedId === undefined ? {} : { deletedId }),
                };
              }

              return {
                ...op,
                ...(id === undefined ? {} : { id }),
                ...(parentId === undefined ? {} : { parentId }),
                ...(deletedId === undefined ? {} : { deletedId }),
              };
            }

            return id === undefined ? op : { ...op, id };
          });

    // Ensure all local ops have opIds assigned before applying them
    const opsWithOpIds = remappedOps.map((op: Op) =>
      op.opId === undefined
        ? { ...op, opId: context.pool.generateOpId() }
        : (op as ClientWireOp)
    );

    // Remember how these ops came about, so that when the server acks them we
    // can report the ack the same way. Only history replays are recorded; a
    // plain edit is what an unrecorded opId means (see viaOfAckedOp).
    if (localSource.via !== "edit") {
      for (const op of opsWithOpIds) {
        viaByOpId.set(op.opId, localSource.via);
      }
    }

    const { reverse, updates } = applyOps(
      pframes,
      opsWithOpIds,
      /* isLocal */ true,
      localSource
    );
    return { opsToEmit: opsWithOpIds, reverse, updates };
  }

  function applyRemoteOps(ops: readonly ServerWireOp[]): {
    // Updates to notify about afterwards
    updates: {
      storageUpdates: Map<string, StorageUpdate>;
      presence: boolean;
    };
  } {
    return applyOps([], ops, /* isLocal */ false);
  }

  function applyOps(
    pframes: readonly PresenceStackframe<P>[],
    ops: readonly Op[],
    isLocal: boolean,
    localSource: Extract<UpdateSource, { origin: "local" }> = LOCAL_EDIT
  ): {
    reverse: Stackframe<P>[];
    updates: {
      storageUpdates: Map<string, StorageUpdate>;
      presence: boolean;
    };
  } {
    const output = {
      reverse: new Deque<Stackframe<P>>(),
      storageUpdates: new Map<string, StorageUpdate>(),
      presence: false,
    };

    for (const pf of pframes) {
      const reverse = {
        type: "presence" as const,
        data: {} as P,
      };

      for (const key in pf.data) {
        reverse.data[key] = context.myPresence.get()[key];
      }

      context.myPresence.patch(pf.data);

      if (context.buffer.presenceUpdates === null) {
        context.buffer.presenceUpdates = { type: "partial", data: pf.data };
      } else {
        // Merge the new fields with whatever is already queued up (doesn't
        // matter whether its a partial or full update)
        for (const key in pf.data) {
          context.buffer.presenceUpdates.data[key] = pf.data[key];
        }
      }

      output.reverse.pushLeft(reverse);
      output.presence = true;
    }

    const createdNodeIds = new Set<string>();
    for (const op of ops) {
      if (!isLocal && op.type === OpCode.UPDATE_TEXT && op.opId !== undefined) {
        const node = context.pool.nodes.get(op.id);
        if (
          node !== undefined &&
          isLiveText(node) &&
          node._deferAckWithoutHistory(op)
        ) {
          continue;
        }
      }

      let source: OpSource;

      if (isLocal) {
        source = { ...localSource, optimistic: true };
      } else if (op.opId !== undefined) {
        context.unacknowledgedOps.delete(op.opId);
        // The server echoing back our own op. It describes a change this
        // client made, now confirmed, so it keeps the `via` it was made with.
        source = {
          origin: "local",
          via: viaOfAckedOp(op.opId),
          optimistic: false,
        };
      } else {
        // Remotely generated Ops (and fix Ops as a special case of that)
        // don't have opId anymore.
        source = REMOTE;
      }

      if (!isLocal && isIgnoredOp(op)) {
        mergeUpdates(
          output.storageUpdates,
          rebaseLists(toUpdateSource(source))
        );
      }

      const applyOpResult = applyOp(op, source);
      if ("needsStorageResync" in applyOpResult) {
        refreshStorage();
        flushNowOrSoon();
      }
      if (applyOpResult.modified) {
        const nodeId = applyOpResult.modified.node._id;

        // If the modified node was created in the same batch, we don't want
        // to notify storage updates for it (children of newly created nodes
        // shouldn't trigger separate updates).
        if (!(nodeId && createdNodeIds.has(nodeId))) {
          output.storageUpdates.set(
            nn(applyOpResult.modified.node._id),
            mergeStorageUpdates(
              output.storageUpdates.get(nn(applyOpResult.modified.node._id)),
              applyOpResult.modified
            )
          );
          output.reverse.pushLeft(applyOpResult.reverse);
        }

        if (
          op.type === OpCode.CREATE_LIST ||
          op.type === OpCode.CREATE_MAP ||
          op.type === OpCode.CREATE_OBJECT ||
          op.type === OpCode.CREATE_TEXT ||
          op.type === OpCode.CREATE_FILE
        ) {
          createdNodeIds.add(op.id);
        }
      }
    }

    if (!isLocal && context.unacknowledgedOps.size === 0) {
      mergeUpdates(output.storageUpdates, rebaseLists(REMOTE));
      stopPredicting();
    }

    return {
      reverse: Array.from(output.reverse),
      updates: {
        storageUpdates: output.storageUpdates,
        presence: output.presence,
      },
    };
  }

  function mergeUpdates(
    target: Map<string, StorageUpdate>,
    updates: Map<string, StorageUpdate>
  ) {
    for (const [id, update] of updates) {
      target.set(id, mergeStorageUpdates(target.get(id), update));
    }
  }

  /**
   * Call this once lists show exactly what the server confirmed, or when that
   * is about to get replaced.
   */
  function stopPredicting() {
    for (const list of nn(context.pool.predictingLists)) {
      list._stopPredicting();
    }
  }

  /**
   * Call this after the server dropped some of our ops. Lists may be showing
   * the effects of those.
   */
  function rebaseLists(source: UpdateSource): Map<string, StorageUpdate> {
    const updates = new Map<string, StorageUpdate>();
    for (const list of nn(context.pool.predictingLists)) {
      const result = list._rebase(source);
      if (result.needsStorageResync) {
        refreshStorage();
        flushNowOrSoon();
      }
      if (result.modified) {
        updates.set(nn(list._id), result.modified);
      }
    }
    return updates;
  }

  /**
   * Finds the list that has the given item according to the server. The item
   * may not be in the pool, if it's deleted locally.
   */
  function findListWithItem(id: string): LiveList<Lson> | undefined {
    const node = context.pool.nodes.get(id);
    if (node !== undefined) {
      const parent = node.parent;
      return parent.type === "HasParent" && isLiveList(parent.node)
        ? parent.node
        : undefined;
    }
    for (const list of nn(context.pool.predictingLists)) {
      if (list._isConfirmed(id)) {
        return list;
      }
    }
    return undefined;
  }

  /**
   * Whether the given node is (part of) a list item that this client created,
   * and that the server didn't create yet.
   */
  function isInLocalItem(node: LiveNode | undefined): boolean {
    while (node?.parent.type === "HasParent") {
      const parent: LiveNode = node.parent.node;
      if (isLiveList(parent) && parent._isLocalItem(node)) {
        return true;
      }
      node = parent;
    }
    return false;
  }

  /**
   * Whether an op that the server processed is about contents that no longer
   * exist here. This happens after deleting and then restoring a list item.
   * Until the server has processed that, all ops are about the original item.
   */
  function isForReplacedItem(op: Op): boolean {
    const { nodes } = context.pool;
    if (isCreateOp(op)) {
      return isInLocalItem(nodes.get(op.parentId));
    }
    const node = nodes.get(op.id);
    if (op.type === OpCode.DELETE_CRDT || op.type === OpCode.SET_PARENT_KEY) {
      // About the item as a whole, so that's up to the list that it's in
      return node?.parent.type === "HasParent"
        ? isInLocalItem(node.parent.node)
        : false;
    }
    return isInLocalItem(node);
  }

  function applyOp(op: Op, source: OpSource): ApplyResult {
    // Explicit case to handle ignored Ops
    if (isIgnoredOp(op)) {
      return { modified: false };
    }

    const isConfirmed = source.origin === "remote" || !source.optimistic;
    if (isConfirmed && isForReplacedItem(op)) {
      return { modified: false };
    }

    if (
      isConfirmed &&
      (op.type === OpCode.DELETE_CRDT || op.type === OpCode.SET_PARENT_KEY)
    ) {
      const list = findListWithItem(op.id);
      if (list !== undefined) {
        return list._confirm(op, toUpdateSource(source));
      }
    }

    switch (op.type) {
      case OpCode.DELETE_OBJECT_KEY:
      case OpCode.UPDATE_OBJECT:
      case OpCode.UPDATE_TEXT:
      case OpCode.DELETE_CRDT: {
        const node = context.pool.nodes.get(op.id);
        if (node === undefined) {
          return { modified: false };
        }

        return node._apply(op, source);
      }

      case OpCode.SET_PARENT_KEY: {
        const node = context.pool.nodes.get(op.id);
        if (node === undefined) {
          return { modified: false };
        }

        if (node.parent.type === "HasParent" && isLiveList(node.parent.node)) {
          return node.parent.node._setChildKey(
            asPos(op.parentKey),
            node,
            source
          );
        }
        return { modified: false };
      }
      case OpCode.CREATE_OBJECT:
      case OpCode.CREATE_LIST:
      case OpCode.CREATE_MAP:
      case OpCode.CREATE_TEXT:
      case OpCode.CREATE_FILE:
      case OpCode.CREATE_REGISTER: {
        if (op.parentId === undefined) {
          return { modified: false };
        }

        const parentNode = context.pool.nodes.get(op.parentId);
        if (parentNode === undefined) {
          return { modified: false };
        }

        return parentNode._attachChild(op, source);
      }

      // Unknown op codes can be received when older and newer clients are
      // both present in a same room. Older clients simply ignore them.
      default:
        return { modified: false };
    }
  }

  function updatePresence(
    patch: Partial<P>,
    options?: { addToHistory: boolean }
  ) {
    const oldValues = {} as P;

    if (context.buffer.presenceUpdates === null) {
      // try {
      context.buffer.presenceUpdates = {
        type: "partial",
        data: {},
      };
      // } catch (err) {
      //   window.console.log({ context, patch, err });
      //   throw err;
      // }
    }

    for (const key in patch) {
      type K = typeof key;
      const overrideValue: P[K] | undefined = patch[key];
      if (overrideValue === undefined) {
        continue;
      }
      context.buffer.presenceUpdates.data[key] = overrideValue;
      oldValues[key] = context.myPresence.get()[key];
    }

    context.myPresence.patch(patch);

    if (context.activeBatch) {
      if (options?.addToHistory) {
        context.activeBatch.reverseOps.pushLeft({
          type: "presence",
          data: oldValues,
        });
      }
      context.activeBatch.updates.presence = true;
    } else {
      flushNowOrSoon();
      if (options?.addToHistory) {
        addToUndoStack([{ type: "presence", data: oldValues }]);
      }
      notify({ presence: true });
    }
  }

  function onUpdatePresenceMessage(
    message: UpdatePresenceServerMsg<P>
  ): InternalOthersEvent<P, U> | undefined {
    if (message.targetActor !== undefined) {
      // The incoming message is a full presence update. We are obliged to
      // handle it if `targetActor` matches our own connection ID, but we can
      // use the opportunity to effectively reset the known presence as
      // a "keyframe" update, while we have free access to it.
      const oldUser = context.others.getUser(message.actor);
      context.others.setOther(message.actor, message.data);

      const newUser = context.others.getUser(message.actor);
      if (oldUser === undefined && newUser !== undefined) {
        // The user just became "visible" due to this update, so fire the
        // "enter" event
        return { type: "enter", user: newUser };
      }
    } else {
      // The incoming message is a partial presence update
      (context.others.patchOther(message.actor, message.data), message);
    }

    const user = context.others.getUser(message.actor);
    if (user) {
      return {
        type: "update",
        updates: message.data,
        user,
      };
    } else {
      return undefined;
    }
  }

  function onUserLeftMessage(
    message: UserLeftServerMsg
  ): InternalOthersEvent<P, U> | null {
    const user = context.others.getUser(message.actor);
    if (user) {
      context.others.removeConnection(message.actor);
      return { type: "leave", user };
    }
    return null;
  }

  function onRoomStateMessage(
    message: RoomStateServerMsg<U>
  ): InternalOthersEvent<P, U> {
    // The server will inform the client about its assigned actor ID and scopes
    context.dynamicSessionInfoSig.set({
      actor: message.actor,
      nonce: message.nonce,
      permissionMatrix: permissionMatrixFromScopes(
        normalizeRoomPermissions(message.scopes)
      ),
      meta: message.meta,
    });
    context.idFactory = makeIdFactory(message.actor);
    notifySelfChanged();

    // Inject brand badge if meta.showBrand is true
    if (message.meta.showBrand === true) {
      injectBrandBadge(config.badgeLocation ?? "bottom-right");
    }

    for (const connectionId of context.others.connectionIds()) {
      const user = message.users[connectionId];
      if (user === undefined) {
        context.others.removeConnection(connectionId);
      }
    }

    for (const key in message.users) {
      const user = message.users[key];
      const connectionId = Number(key);
      context.others.setConnection(
        connectionId,
        user.id,
        user.info,
        connectionAccessFromScopes(user.scopes)
      );
    }

    // NOTE: We could be notifying the "others" event here, but the reality is
    // that ROOM_STATE is often the first message to be received from the
    // server, and it won't contain all the information needed to update the
    // other views yet. Instead, we'll let the others' presences trickle in,
    // and notify each time that happens.
    return { type: "reset" };
  }

  function canUndo() { return context.undoStack.length > 0; } // prettier-ignore
  function canRedo() { return context.redoStack.length > 0; } // prettier-ignore

  function onHistoryChange() {
    if (historyDisabled > 0) return;
    eventHub.history.notify({ canUndo: canUndo(), canRedo: canRedo() });
  }

  function onUserJoinedMessage(
    message: UserJoinServerMsg<U>
  ): InternalOthersEvent<P, U> | undefined {
    context.others.setConnection(
      message.actor,
      message.id,
      message.info,
      connectionAccessFromScopes(message.scopes)
    );
    // Send current presence to new user
    // TODO: Consider storing it on the backend
    context.buffer.messages.push({
      type: ClientMsgCode.UPDATE_PRESENCE,
      data: context.myPresence.get(),
      targetActor: message.actor,
    });
    flushNowOrSoon();

    // We recorded the connection, but we won't make the new user visible
    // unless we also know their initial presence data at this point.
    const user = context.others.getUser(message.actor);
    return user ? { type: "enter", user } : undefined;
  }

  function parseServerMessage(data: Json): ServerMsg<P, U, E> | null {
    if (!isJsonObject(data)) {
      return null;
    }
    return data as ServerMsg<P, U, E>;
  }

  function parseServerMessages(text: string): ServerMsg<P, U, E>[] | null {
    const data: Json | undefined = tryParseJson(text);
    if (data === undefined) {
      return null;
    } else if (isJsonArray(data)) {
      return compact(data.map((item) => parseServerMessage(item)));
    } else {
      return compact([parseServerMessage(data)]);
    }
  }

  /** With just one op, there is no order to ask for. */
  function orderedFixesFor(ops: ClientWireOp[]): { orderedFixes?: true } {
    return ops.length > 1 ? { orderedFixes: true } : {};
  }

  function applyAndSendOfflineOps(unackedOps: ClientWireOp[]) {
    if (unackedOps.length === 0) {
      return;
    }

    const messages: ClientMsg<P, E>[] = [];
    const result = applyLocalOps(unackedOps);
    messages.push({
      type: ClientMsgCode.UPDATE_STORAGE,
      ops: result.opsToEmit,
      includeTextHistory: true,
      ...orderedFixesFor(result.opsToEmit),
    });

    notify(result.updates);
    sendMessages(messages);
  }

  function isFeedRequestFailedMsg(
    msg: ServerMsg<P, U, E>
  ): msg is FeedRequestFailedServerMsg {
    return msg.type === ServerMsgCode.FEED_REQUEST_FAILED;
  }

  /**
   * Handles a message received on the WebSocket. Will never be a "pong". The
   * "pong" is handled at the connection manager level.
   */
  function handleServerMessage(event: IWebSocketMessageEvent) {
    if (typeof event.data !== "string") {
      // istanbul ignore next: Unknown incoming message
      return;
    }

    const messages = parseServerMessages(event.data);
    if (messages === null || messages.length === 0) {
      // istanbul ignore next: Unknown incoming message
      return;
    }

    const updates = {
      storageUpdates: new Map<string, StorageUpdate>(),
      others: [] as InternalOthersEvent<P, U>[],
    };

    for (const message of messages) {
      switch (message.type) {
        case ServerMsgCode.USER_JOINED: {
          const userJoinedUpdate = onUserJoinedMessage(message);
          if (userJoinedUpdate) {
            updates.others.push(userJoinedUpdate);
          }
          break;
        }

        case ServerMsgCode.UPDATE_PRESENCE: {
          const othersPresenceUpdate = onUpdatePresenceMessage(message);
          if (othersPresenceUpdate) {
            updates.others.push(othersPresenceUpdate);
          }
          break;
        }

        case ServerMsgCode.BROADCASTED_EVENT: {
          const others = context.others.get();
          eventHub.customEvent.notify({
            connectionId: message.actor,
            user:
              message.actor < 0
                ? null
                : (others.find((u) => u.connectionId === message.actor) ??
                  null),
            event: message.event,
          });
          break;
        }

        case ServerMsgCode.USER_LEFT: {
          const event = onUserLeftMessage(message);
          if (event) {
            updates.others.push(event);
          }
          break;
        }

        case ServerMsgCode.UPDATE_YDOC: {
          eventHub.ydoc.notify(message);
          break;
        }

        case ServerMsgCode.ROOM_STATE: {
          updates.others.push(onRoomStateMessage(message));
          break;
        }

        case ServerMsgCode.STORAGE_CHUNK:
          stopwatch?.lap();
          nodeMapBuffer.append(compactNodesToNodeStream(message.nodes));
          break;

        case ServerMsgCode.STORAGE_STREAM_END: {
          const timing = stopwatch?.stop();
          if (timing) {
            const ms = (v: number) => `${v.toFixed(1)}ms`;
            const rest = timing.laps.slice(1);
            console.warn(
              `Storage chunk arrival: ${[
                `total=${ms(timing.total)}`,
                `first=${ms(timing.laps[0])}`,
                `rest.n=${rest.length}`,
                `rest.avg=${ms(rest.reduce((a, b) => a + b, 0) / rest.length)}`,
                `rest.max=${ms(rest.reduce((a, b) => Math.max(a, b), 0))}`,
              ].join(", ")}`
            );
          }
          processInitialStorage(nodeMapBuffer.take());
          break;
        }

        case ServerMsgCode.UPDATE_STORAGE: {
          const applyResult = applyRemoteOps(message.ops);
          for (const [key, value] of applyResult.updates.storageUpdates) {
            updates.storageUpdates.set(
              key,
              mergeStorageUpdates(updates.storageUpdates.get(key), value)
            );
          }
          break;
        }

        // Receiving a RejectedOps message means the server refused some of
        // our ops, so our optimistic local state is out of sync with the
        // server. For LiveText ops this is a normal (if rare) situation —
        // e.g. a client that was offline long enough to fall outside the
        // server's retained history window — and we can recover: drop the
        // rejected pending state and re-fetch the authoritative storage
        // snapshot. For other ops (e.g. permission rejections), rolling back
        // particular Ops is hard/impossible, so we keep the old behavior of
        // accepting the out-of-sync reality and surfacing an error.
        case ServerMsgCode.REJECT_STORAGE_OP: {
          console.errorWithTitle(
            "Storage mutation rejection error",
            message.reason
          );

          let needsStorageResync = false;
          for (const opId of message.opIds) {
            const rejectedOp = context.unacknowledgedOps.get(opId);
            context.unacknowledgedOps.delete(opId);
            context.buffer.storageOperations =
              context.buffer.storageOperations.filter((op) => op.opId !== opId);
            viaByOpId.delete(opId);

            if (
              rejectedOp !== undefined &&
              rejectedOp.type === OpCode.UPDATE_TEXT
            ) {
              const node = context.pool.nodes.get(rejectedOp.id);
              if (node !== undefined && isLiveText(node)) {
                node._rejectPendingOp(opId);
                needsStorageResync = true;
              }
            }
          }

          mergeUpdates(updates.storageUpdates, rebaseLists(LOCAL_EDIT));

          if (needsStorageResync) {
            refreshStorage();
            flushNowOrSoon();
          } else if (process.env.NODE_ENV !== "production") {
            throw new Error(
              `Storage mutations rejected by server: ${message.reason}`
            );
          }

          break;
        }

        case ServerMsgCode.THREAD_CREATED:
        case ServerMsgCode.THREAD_DELETED:
        case ServerMsgCode.THREAD_METADATA_UPDATED:
        case ServerMsgCode.THREAD_UPDATED:
        case ServerMsgCode.COMMENT_REACTION_ADDED:
        case ServerMsgCode.COMMENT_REACTION_REMOVED:
        case ServerMsgCode.COMMENT_CREATED:
        case ServerMsgCode.COMMENT_EDITED:
        case ServerMsgCode.COMMENT_DELETED:
        case ServerMsgCode.COMMENT_METADATA_UPDATED: {
          eventHub.comments.notify(message);
          break;
        }

        case ServerMsgCode.FEEDS_LIST: {
          const feedsListMsg = message as FeedsListServerMsg<FM>;
          const pending = pendingFeedsRequests.get(feedsListMsg.requestId);
          if (pending) {
            pending.resolve({
              feeds: feedsListMsg.feeds,
              nextCursor: feedsListMsg.nextCursor,
            });
            pendingFeedsRequests.delete(feedsListMsg.requestId);
          }
          eventHub.feeds.notify(feedsListMsg);
          break;
        }

        case ServerMsgCode.FEEDS_ADDED: {
          const feedsAddedMsg = message as FeedsAddedServerMsg<FM>;
          eventHub.feeds.notify(feedsAddedMsg);
          tryResolvePendingFeedMutationsFromFeedsEvent(feedsAddedMsg);
          break;
        }

        case ServerMsgCode.FEEDS_UPDATED: {
          const feedsUpdatedMsg = message as FeedsUpdatedServerMsg<FM>;
          eventHub.feeds.notify(feedsUpdatedMsg);
          tryResolvePendingFeedMutationsFromFeedsEvent(feedsUpdatedMsg);
          break;
        }

        case ServerMsgCode.FEED_DELETED: {
          eventHub.feeds.notify(message);
          tryResolvePendingFeedMutationsFromFeedsEvent(message);
          break;
        }

        case ServerMsgCode.FEED_MESSAGES_LIST: {
          const feedMsgsListMsg = message as FeedMessagesListServerMsg<FMD>;
          const pending = pendingFeedMessagesRequests.get(
            feedMsgsListMsg.requestId
          );
          if (pending) {
            pending.resolve({
              messages: feedMsgsListMsg.messages,
              nextCursor: feedMsgsListMsg.nextCursor,
            });
            pendingFeedMessagesRequests.delete(feedMsgsListMsg.requestId);
          }
          eventHub.feeds.notify(feedMsgsListMsg);
          break;
        }

        case ServerMsgCode.FEED_MESSAGES_ADDED: {
          const feedMsgsAddedMsg = message as FeedMessagesAddedServerMsg<FMD>;
          eventHub.feeds.notify(feedMsgsAddedMsg);
          tryResolvePendingFeedMutationsFromFeedsEvent(feedMsgsAddedMsg);
          break;
        }

        case ServerMsgCode.FEED_MESSAGES_UPDATED: {
          const feedMsgsUpdatedMsg =
            message as FeedMessagesUpdatedServerMsg<FMD>;
          eventHub.feeds.notify(feedMsgsUpdatedMsg);
          tryResolvePendingFeedMutationsFromFeedsEvent(feedMsgsUpdatedMsg);
          break;
        }

        case ServerMsgCode.FEED_MESSAGES_DELETED: {
          eventHub.feeds.notify(message);
          tryResolvePendingFeedMutationsFromFeedsEvent(message);
          break;
        }

        case ServerMsgCode.FEED_REQUEST_FAILED: {
          if (!isFeedRequestFailedMsg(message)) {
            break;
          }
          const { requestId, code, reason } = message;
          const err = new LiveblocksError(reason ?? "Feed request failed", {
            type: "FEED_REQUEST_ERROR",
            roomId,
            requestId,
            code,
            reason,
          });
          if (pendingFeedMutations.has(requestId)) {
            settleFeedMutation(requestId, "error", err);
          } else if (pendingFeedsRequests.has(requestId)) {
            const pending = pendingFeedsRequests.get(requestId);
            pendingFeedsRequests.delete(requestId);
            pending?.reject(err);
          } else if (pendingFeedMessagesRequests.has(requestId)) {
            const pending = pendingFeedMessagesRequests.get(requestId);
            pendingFeedMessagesRequests.delete(requestId);
            pending?.reject(err);
          }
          eventHub.feeds.notify(message);
          break;
        }

        case ServerMsgCode.STORAGE_STATE_V7: // No longer used in V8
        default:
          // Ignore unknown server messages
          break;
      }
    }

    notify(updates);
  }

  function flushNowOrSoon() {
    const storageOps = context.buffer.storageOperations;
    if (storageOps.length > 0) {
      for (const op of storageOps) {
        context.unacknowledgedOps.add(op);
      }
      notifyStorageStatus();
    }

    if (managedSocket.getStatus() !== "connected") {
      context.buffer.storageOperations = [];
      return;
    }

    const now = Date.now();
    const elapsedMillis = now - context.buffer.lastFlushedAt;

    if (elapsedMillis >= config.throttleDelay) {
      // Flush the buffer right now
      const messagesToFlush = serializeBuffer();
      if (messagesToFlush.length === 0) {
        return;
      }

      sendMessages(messagesToFlush);
      context.buffer = {
        flushTimerID: undefined,
        lastFlushedAt: now,
        messages: [],
        storageOperations: [],
        presenceUpdates: null,
      };
    } else {
      // Or schedule the flush a few millis into the future
      clearTimeout(context.buffer.flushTimerID);
      context.buffer.flushTimerID = setTimeout(
        flushNowOrSoon,
        config.throttleDelay - elapsedMillis
      );
    }
  }

  /**
   * Returns a list of ClientMsgs to flush to the network, computed from all
   * pending changes in the buffer. Has no side effects.
   */
  function serializeBuffer() {
    const messages: ClientMsg<P, E>[] = [];
    if (context.buffer.presenceUpdates) {
      messages.push(
        context.buffer.presenceUpdates.type === "full"
          ? {
              type: ClientMsgCode.UPDATE_PRESENCE,
              // Populating the `targetActor` field turns this message into
              // a Full Presence™ update message (not a patch), which will get
              // interpreted by other clients as such.
              targetActor: -1,
              data: context.buffer.presenceUpdates.data,
            }
          : {
              type: ClientMsgCode.UPDATE_PRESENCE,
              data: context.buffer.presenceUpdates.data,
            }
      );
    }
    for (const event of context.buffer.messages) {
      messages.push(event);
    }
    if (context.buffer.storageOperations.length > 0) {
      messages.push({
        type: ClientMsgCode.UPDATE_STORAGE,
        ops: context.buffer.storageOperations,
        ...orderedFixesFor(context.buffer.storageOperations),
      });
    }
    return messages;
  }

  function updateYDoc(update: string, guid?: string, isV2?: boolean) {
    const clientMsg: UpdateYDocClientMsg = {
      type: ClientMsgCode.UPDATE_YDOC,
      update,
      guid,
      v2: isV2,
    };
    context.buffer.messages.push(clientMsg);
    eventHub.ydoc.notify(clientMsg);
    flushNowOrSoon();
  }

  function broadcastEvent(
    event: E,
    options: BroadcastOptions = {
      shouldQueueEventIfNotReady: false,
    }
  ) {
    if (
      managedSocket.getStatus() !== "connected" &&
      !options.shouldQueueEventIfNotReady
    ) {
      return;
    }

    context.buffer.messages.push({
      type: ClientMsgCode.BROADCAST_EVENT,
      event,
    });
    flushNowOrSoon();
  }

  /**
   * Schedule Ops to be sent to the server (now or soon). All ops should be
   * "wire-ready" (have an opId), once dispatched there is no going back.
   */
  function dispatchOps(ops: ClientWireOp[]) {
    const { storageOperations } = context.buffer;
    for (const op of ops) {
      storageOperations.push(op);
    }
    flushNowOrSoon();
  }

  let _getStorage$: Promise<void> | null = null;
  let _resolveStoragePromise: (() => void) | null = null;

  // Pending feeds fetch requests (keyed by requestId)
  const pendingFeedsRequests = new Map<
    string,
    {
      resolve: (value: { feeds: Feed<FM>[]; nextCursor?: string }) => void;
      reject: (error: Error) => void;
    }
  >();

  // Pending feed messages fetch requests (keyed by requestId)
  const pendingFeedMessagesRequests = new Map<
    string,
    {
      resolve: (value: {
        messages: FeedMessage<FMD>[];
        nextCursor?: string;
      }) => void;
      reject: (error: Error) => void;
    }
  >();

  type PendingFeedMutationKind =
    | "add-feed"
    | "update-feed"
    | "delete-feed"
    | "add-message"
    | "update-message"
    | "delete-message";

  type PendingFeedMutation = {
    resolve: () => void;
    reject: (error: Error) => void;
    timeoutId: TimeoutID;
    kind: PendingFeedMutationKind;
    feedId: string;
    messageId?: string;
    expectedClientMessageId?: string;
  };

  const pendingFeedMutations = new Map<string, PendingFeedMutation>();
  const pendingAddMessageFifoByFeed = new Map<string, string[]>();

  function settleFeedMutation(
    requestId: string,
    outcome: "ok" | "error",
    error?: Error
  ): void {
    const pending = pendingFeedMutations.get(requestId);
    if (pending === undefined) {
      return;
    }
    clearTimeout(pending.timeoutId);
    pendingFeedMutations.delete(requestId);
    if (pending.kind === "add-message" && !pending.expectedClientMessageId) {
      const q = pendingAddMessageFifoByFeed.get(pending.feedId);
      if (q !== undefined) {
        const idx = q.indexOf(requestId);
        if (idx >= 0) {
          q.splice(idx, 1);
        }
        if (q.length === 0) {
          pendingAddMessageFifoByFeed.delete(pending.feedId);
        }
      }
    }
    if (outcome === "ok") {
      pending.resolve();
    } else {
      pending.reject(error ?? new Error("Feed mutation failed"));
    }
  }

  function registerFeedMutation(
    requestId: string,
    kind: PendingFeedMutationKind,
    feedId: string,
    options?: { messageId?: string; expectedClientMessageId?: string }
  ): Promise<void> {
    const { promise, resolve, reject } = Promise_withResolvers<void>();
    const timeoutId: TimeoutID = setTimeout(() => {
      if (pendingFeedMutations.has(requestId)) {
        settleFeedMutation(
          requestId,
          "error",
          new Error("Feed mutation timeout")
        );
      }
    }, FEEDS_TIMEOUT);

    pendingFeedMutations.set(requestId, {
      resolve,
      reject,
      timeoutId,
      kind,
      feedId,
      messageId: options?.messageId,
      expectedClientMessageId: options?.expectedClientMessageId,
    });

    if (
      kind === "add-message" &&
      options?.expectedClientMessageId === undefined
    ) {
      const q = pendingAddMessageFifoByFeed.get(feedId) ?? [];
      q.push(requestId);
      pendingAddMessageFifoByFeed.set(feedId, q);
    }

    return promise;
  }

  function tryResolvePendingFeedMutationsFromFeedsEvent(
    message: FeedsEventServerMsg<FM, FMD>
  ): void {
    switch (message.type) {
      case ServerMsgCode.FEEDS_ADDED: {
        for (const feed of message.feeds) {
          for (const [requestId, pending] of [...pendingFeedMutations]) {
            if (pending.kind === "add-feed" && pending.feedId === feed.feedId) {
              settleFeedMutation(requestId, "ok");
              break;
            }
          }
        }
        break;
      }
      case ServerMsgCode.FEEDS_UPDATED: {
        for (const feed of message.feeds) {
          for (const [requestId, pending] of [...pendingFeedMutations]) {
            if (
              pending.kind === "update-feed" &&
              pending.feedId === feed.feedId
            ) {
              settleFeedMutation(requestId, "ok");
            }
          }
        }
        break;
      }
      case ServerMsgCode.FEED_DELETED: {
        for (const [requestId, pending] of [...pendingFeedMutations]) {
          if (
            pending.kind === "delete-feed" &&
            pending.feedId === message.feedId
          ) {
            settleFeedMutation(requestId, "ok");
            break;
          }
        }
        break;
      }
      case ServerMsgCode.FEED_MESSAGES_ADDED: {
        for (const m of message.messages) {
          let matched = false;
          for (const [requestId, pending] of [...pendingFeedMutations]) {
            if (
              pending.kind === "add-message" &&
              pending.feedId === message.feedId &&
              pending.expectedClientMessageId === m.id
            ) {
              settleFeedMutation(requestId, "ok");
              matched = true;
              break;
            }
          }
          if (!matched) {
            const q = pendingAddMessageFifoByFeed.get(message.feedId);
            const headId = q?.[0];
            if (headId !== undefined) {
              const pending = pendingFeedMutations.get(headId);
              if (
                pending?.kind === "add-message" &&
                pending.expectedClientMessageId === undefined
              ) {
                settleFeedMutation(headId, "ok");
              }
            }
          }
        }
        break;
      }
      case ServerMsgCode.FEED_MESSAGES_UPDATED: {
        for (const m of message.messages) {
          for (const [requestId, pending] of [...pendingFeedMutations]) {
            if (
              pending.kind === "update-message" &&
              pending.feedId === message.feedId &&
              pending.messageId === m.id
            ) {
              settleFeedMutation(requestId, "ok");
            }
          }
        }
        break;
      }
      case ServerMsgCode.FEED_MESSAGES_DELETED: {
        for (const mid of message.messageIds) {
          for (const [requestId, pending] of [...pendingFeedMutations]) {
            if (
              pending.kind === "delete-message" &&
              pending.feedId === message.feedId &&
              pending.messageId === mid
            ) {
              settleFeedMutation(requestId, "ok");
            }
          }
        }
        break;
      }
      default:
        break;
    }
  }

  function processInitialStorage(nodes: NodeMap) {
    const unacknowledgedOps = [...context.unacknowledgedOps.values()];
    createOrUpdateRootFromMessage(nodes);
    applyAndSendOfflineOps(unacknowledgedOps);
    _resolveStoragePromise?.();
    notifyStorageStatus();
    eventHub.storageDidLoad.notify();
  }

  function refreshStorage() {
    const messages = context.buffer.messages;
    if (!messages.some((msg) => msg.type === ClientMsgCode.FETCH_STORAGE)) {
      // Only add the fetch message to the outgoing message queue if it isn't
      // already there
      messages.push({ type: ClientMsgCode.FETCH_STORAGE });
      nodeMapBuffer.take(); // Reset any partial state from previous fetch
      stopwatch?.start();
    }
  }

  function startLoadingStorage(): Promise<void> {
    if (_getStorage$ === null) {
      refreshStorage();
      flushNowOrSoon();
      _getStorage$ = new Promise((resolve) => {
        _resolveStoragePromise = resolve;
      });
      notifyStorageStatus();
    }
    return _getStorage$;
  }

  /**
   * Closely related to .getStorage(), but synchronously. Will be `null`
   * initially. When requested for the first time, will kick off the loading of
   * Storage if it hasn't happened yet.
   *
   * Once Storage is loaded, will return a stable reference to the storage
   * root.
   */
  function getStorageOrNull(): LiveObject<S> | null {
    const root = context.root;
    if (root !== undefined) {
      // Done loading
      return root;
    } else {
      // Not done loading, kick off the loading (will not do anything if already kicked off)
      void startLoadingStorage();
      return null;
    }
  }

  async function getStorage(): Promise<{
    root: LiveObject<S>;
  }> {
    if (context.root !== undefined) {
      // Store has already loaded, so we can resolve it directly
      return Promise.resolve({
        root: context.root,
      });
    }

    await startLoadingStorage();
    return {
      root: nn(context.root) as LiveObject<S>,
    };
  }

  function fetchYDoc(vector: string, guid?: string, isV2?: boolean): void {
    // don't allow multiple fetches in the same buffer with the same vector
    // dev tools may also call with a different vector (if its opened later), and that's okay
    // because the updates will be ignored by the provider
    if (
      !context.buffer.messages.find((m) => {
        return (
          m.type === ClientMsgCode.FETCH_YDOC &&
          m.vector === vector &&
          m.guid === guid &&
          m.v2 === isV2
        );
      })
    ) {
      context.buffer.messages.push({
        type: ClientMsgCode.FETCH_YDOC,
        vector,
        guid,
        v2: isV2,
      });
    }

    flushNowOrSoon();
  }

  async function fetchFeeds(options?: {
    cursor?: string;
    since?: number;
    limit?: number;
    metadata?: FeedFetchMetadataFilter;
  }): Promise<{ feeds: Feed<FM>[]; nextCursor?: string }> {
    const requestId = nanoid();

    const { promise, resolve, reject } = Promise_withResolvers<{
      feeds: Feed<FM>[];
      nextCursor?: string;
    }>();

    pendingFeedsRequests.set(requestId, { resolve, reject });

    const message: FetchFeedsClientMsg = {
      type: ClientMsgCode.FETCH_FEEDS,
      requestId,
      cursor: options?.cursor,
      since: options?.since,
      limit: options?.limit,
      metadata: options?.metadata,
    };

    context.buffer.messages.push(message);
    flushNowOrSoon();

    setTimeout(() => {
      if (pendingFeedsRequests.has(requestId)) {
        pendingFeedsRequests.delete(requestId);
        reject(new Error("Feeds fetch timeout"));
      }
    }, FEEDS_TIMEOUT);

    return promise;
  }

  async function fetchFeedMessages(
    feedId: string,
    options?: {
      cursor?: string;
      since?: number;
      limit?: number;
    }
  ): Promise<{ messages: FeedMessage<FMD>[]; nextCursor?: string }> {
    const requestId = nanoid();

    const { promise, resolve, reject } = Promise_withResolvers<{
      messages: FeedMessage<FMD>[];
      nextCursor?: string;
    }>();

    pendingFeedMessagesRequests.set(requestId, { resolve, reject });

    const message: FetchFeedMessagesClientMsg = {
      type: ClientMsgCode.FETCH_FEED_MESSAGES,
      requestId,
      feedId,
      cursor: options?.cursor,
      since: options?.since,
      limit: options?.limit,
    };

    context.buffer.messages.push(message);
    flushNowOrSoon();

    setTimeout(() => {
      if (pendingFeedMessagesRequests.has(requestId)) {
        pendingFeedMessagesRequests.delete(requestId);
        reject(new Error("Feed messages fetch timeout"));
      }
    }, FEEDS_TIMEOUT);

    return promise;
  }

  function addFeed(
    feedId: string,
    options?: { metadata?: FeedCreateMetadata; createdAt?: number }
  ): Promise<void> {
    const requestId = nanoid();
    const promise = registerFeedMutation(requestId, "add-feed", feedId);
    const message: AddFeedClientMsg = {
      type: ClientMsgCode.ADD_FEED,
      requestId,
      feedId,
      metadata: options?.metadata,
      createdAt: options?.createdAt,
    };
    context.buffer.messages.push(message);
    flushNowOrSoon();
    return promise;
  }

  function updateFeed(
    feedId: string,
    metadata: FeedUpdateMetadata
  ): Promise<void> {
    const requestId = nanoid();
    const promise = registerFeedMutation(requestId, "update-feed", feedId);
    const message: UpdateFeedClientMsg = {
      type: ClientMsgCode.UPDATE_FEED,
      requestId,
      feedId,
      metadata,
    };
    context.buffer.messages.push(message);
    flushNowOrSoon();
    return promise;
  }

  function deleteFeed(feedId: string): Promise<void> {
    const requestId = nanoid();
    const promise = registerFeedMutation(requestId, "delete-feed", feedId);
    const message: DeleteFeedClientMsg = {
      type: ClientMsgCode.DELETE_FEED,
      requestId,
      feedId,
    };
    context.buffer.messages.push(message);
    flushNowOrSoon();
    return promise;
  }

  function addFeedMessage(
    feedId: string,
    data: JsonObject,
    options?: { id?: string; createdAt?: number }
  ): Promise<void> {
    const requestId = nanoid();
    const promise = registerFeedMutation(requestId, "add-message", feedId, {
      expectedClientMessageId: options?.id,
    });
    const message: AddFeedMessageClientMsg = {
      type: ClientMsgCode.ADD_FEED_MESSAGE,
      requestId,
      feedId,
      data,
      id: options?.id,
      createdAt: options?.createdAt,
    };
    context.buffer.messages.push(message);
    flushNowOrSoon();
    return promise;
  }

  function updateFeedMessage(
    feedId: string,
    messageId: string,
    data: JsonObject,
    options?: { updatedAt?: number }
  ): Promise<void> {
    const requestId = nanoid();
    const promise = registerFeedMutation(requestId, "update-message", feedId, {
      messageId,
    });
    const message: UpdateFeedMessageClientMsg = {
      type: ClientMsgCode.UPDATE_FEED_MESSAGE,
      requestId,
      feedId,
      messageId,
      data,
      updatedAt: options?.updatedAt,
    };
    context.buffer.messages.push(message);
    flushNowOrSoon();
    return promise;
  }

  function deleteFeedMessage(feedId: string, messageId: string): Promise<void> {
    const requestId = nanoid();
    const promise = registerFeedMutation(requestId, "delete-message", feedId, {
      messageId,
    });
    const message: DeleteFeedMessageClientMsg = {
      type: ClientMsgCode.DELETE_FEED_MESSAGE,
      requestId,
      feedId,
      messageId,
    };
    context.buffer.messages.push(message);
    flushNowOrSoon();
    return promise;
  }

  function undo() {
    if (context.activeBatch) {
      throw new Error("undo is not allowed during a batch");
    }
    const item = context.undoStack.pop();
    if (item === undefined) {
      return;
    }

    context.pausedHistory = null;
    const result = applyLocalOps(item.frames, LOCAL_UNDO);

    context.redoStack.push({ id: item.id, frames: result.reverse });
    notifyPrivateHistory({ action: "undo", id: item.id });
    notify(result.updates);
    onHistoryChange();

    for (const op of result.opsToEmit) {
      context.buffer.storageOperations.push(op);
    }
    flushNowOrSoon();
  }

  function redo() {
    if (context.activeBatch) {
      throw new Error("redo is not allowed during a batch");
    }

    const item = context.redoStack.pop();
    if (item === undefined) {
      return;
    }

    context.pausedHistory = null;
    const result = applyLocalOps(item.frames, LOCAL_REDO);

    context.undoStack.push({ id: item.id, frames: result.reverse });
    notifyPrivateHistory({ action: "redo", id: item.id });
    notify(result.updates);
    onHistoryChange();

    for (const op of result.opsToEmit) {
      context.buffer.storageOperations.push(op);
    }
    flushNowOrSoon();
  }

  function clear() {
    context.undoStack.length = 0;
    context.redoStack.length = 0;
    notifyPrivateHistory({ action: "clear" });
    onHistoryChange();
  }

  function batch<T>(callback: () => T): T {
    if (context.activeBatch) {
      // If there already is an active batch, we don't have to handle this in
      // any special way. That outer active batch will handle the batch. This
      // nested call can be a no-op.
      return callback();
    }

    let returnValue: T = undefined as unknown as T;

    context.activeBatch = {
      ops: [],
      updates: {
        storageUpdates: new Map(),
        presence: false,
        others: [],
      },
      reverseOps: new Deque(),
      scheduleHistoryResume: false,
    };
    try {
      returnValue = callback();
    } finally {
      // "Pop" the current batch of the state, closing the active batch, but
      // handling it separately here
      const currentBatch = context.activeBatch;
      context.activeBatch = null;

      if (currentBatch.reverseOps.length > 0) {
        addToUndoStack(Array.from(currentBatch.reverseOps));
      }

      if (currentBatch.scheduleHistoryResume) {
        commitPausedHistoryToUndoStack();
      }

      if (currentBatch.ops.length > 0 || currentBatch.clearRedoStack) {
        // Clear redo when the batch mutated storage, or when a nested
        // dispatch explicitly requested it (e.g. LiveText queued edits
        // with empty `ops` but `clearRedoStack: true`).
        clearRedoStack();
      }

      if (currentBatch.ops.length > 0) {
        dispatchOps(currentBatch.ops);
      }

      notify(currentBatch.updates);
      flushNowOrSoon();
    }

    return returnValue;
  }

  function pauseHistory() {
    if (context.pausedHistory === null) {
      context.pausedHistory = new Deque();
    }
  }

  function commitPausedHistoryToUndoStack() {
    const frames = context.pausedHistory;
    context.pausedHistory = null;
    if (frames !== null && frames.length > 0) {
      _addToRealUndoStack(Array.from(frames));
    }
  }

  function resumeHistory() {
    if (context.activeBatch !== null) {
      context.activeBatch.scheduleHistoryResume = true;
      return;
    }
    commitPausedHistoryToUndoStack();
  }

  function disableHistory<T>(fn: () => T): T {
    const origUndo = context.undoStack;
    const origRedo = context.redoStack;
    const tempUndo: HistoryStackItem<P>[] = [];
    const tempRedo: HistoryStackItem<P>[] = [];
    context.undoStack = tempUndo;
    context.redoStack = tempRedo;
    historyDisabled++;
    try {
      return fn();
    } finally {
      historyDisabled--;
      if (context.undoStack !== tempUndo || context.redoStack !== tempRedo) {
        throw new Error("unexpected stack swap during history.disable()"); // eslint-disable-line no-unsafe-finally
      }
      context.undoStack = origUndo;
      context.redoStack = origRedo;
    }
  }

  // Register a global source of pending changes for Storage™, so that the
  // useSyncStatus() hook will be able to report this to end users
  const syncSourceForStorage = config.createSyncSource();

  function getStorageStatus(): StorageStatus {
    if (context.root === undefined) {
      return _getStorage$ === null ? "not-loaded" : "loading";
    } else {
      return context.unacknowledgedOps.size === 0
        ? "synchronized"
        : "synchronizing";
    }
  }

  /**
   * Storage status is a computed value based other internal states so we need to keep a reference to the previous computed value to avoid triggering events when it does not change
   * This is far from ideal because we need to call this function whenever we update our internal states.
   *
   * TODO: Encapsulate our internal state differently to make sure this event is triggered whenever necessary.
   * Currently okay because we only have 4 callers and shielded by tests.
   */
  let _lastStorageStatus = getStorageStatus();
  function notifyStorageStatus() {
    const storageStatus = getStorageStatus();
    if (_lastStorageStatus !== storageStatus) {
      _lastStorageStatus = storageStatus;
      eventHub.storageStatus.notify(storageStatus);
    }
    syncSourceForStorage.setSyncStatus(
      storageStatus === "synchronizing" ? "synchronizing" : "synchronized"
    );
  }

  function isPresenceReady() {
    return self.get() !== null;
  }

  async function waitUntilPresenceReady(): Promise<void> {
    while (!isPresenceReady()) {
      const { promise, resolve } = Promise_withResolvers();

      const unsub1 = events.self.subscribeOnce(resolve);
      const unsub2 = events.status.subscribeOnce(resolve);
      // Return whenever one of these returns, whichever is first
      await promise;
      unsub1();
      unsub2();
    }
  }

  function isStorageReady() {
    return getStorageOrNull() !== null;
  }

  async function waitUntilStorageReady(): Promise<void> {
    while (!isStorageReady()) {
      // Trigger a load of Storage and wait until it finished
      await getStorage();
    }
  }

  // Derived cached state for use in DevTools
  const others_forDevTools = DerivedSignal.from(
    context.others.signal,
    (others) =>
      others.map((other, index) => userToTreeNode(`Other ${index}`, other))
  );

  const events = {
    status: eventHub.status.observable,
    lostConnection: eventHub.lostConnection.observable,

    customEvent: eventHub.customEvent.observable,
    others: eventHub.others.observable,
    self: eventHub.self.observable,
    myPresence: eventHub.myPresence.observable,
    storageBatch: eventHub.storageBatch.observable,
    history: eventHub.history.observable,
    storageDidLoad: eventHub.storageDidLoad.observable,
    storageStatus: eventHub.storageStatus.observable,
    ydoc: eventHub.ydoc.observable,

    comments: eventHub.comments.observable,
    feeds: eventHub.feeds.observable,
    roomWillDestroy: eventHub.roomWillDestroy.observable,
  };

  async function getThreadsSince(options: GetThreadsSinceOptions) {
    return httpClient.getThreadsSince({
      roomId,
      since: options.since,
      signal: options.signal,
    });
  }

  async function getThreads(options?: GetThreadsOptions<TM>) {
    return httpClient.getThreads({
      roomId,
      query: options?.query,
      cursor: options?.cursor,
    });
  }

  async function getThread(threadId: string) {
    return httpClient.getThread({ roomId, threadId });
  }

  // TODO 4.0: Update API to be similar to `@liveblocks/node`'s `createThread` method.
  // Instead of a flat list of options (`commentId`, `metadata`, `body`, `commentMetadata`, etc.),
  // we could move to using a nested `comment` object to differentiate between thread and comment properties.
  //
  // {
  //   roomId: string;
  //   threadId?: string;
  //   metadata: TM | undefined;
  //   comment: {
  //     id?: string;
  //     metadata: CM | undefined;
  //     body: CommentBody;
  //     attachmentIds?: string[];
  //   };
  // }
  async function createThread(options: {
    roomId: string;
    threadId?: string;
    commentId?: string;
    visibility?: ThreadVisibility;
    metadata: TM | undefined;
    commentMetadata: CM | undefined;
    body: CommentBody;
    attachmentIds?: string[];
  }) {
    return httpClient.createThread({
      roomId,
      threadId: options.threadId,
      commentId: options.commentId,
      visibility: options.visibility,
      metadata: options.metadata,
      body: options.body,
      commentMetadata: options.commentMetadata,
      attachmentIds: options.attachmentIds,
    });
  }

  async function deleteThread(threadId: string) {
    return httpClient.deleteThread({ roomId, threadId });
  }

  async function editThreadMetadata({
    metadata,
    threadId,
  }: {
    roomId: string;
    metadata: Patchable<TM>;
    threadId: string;
  }) {
    return httpClient.editThreadMetadata({ roomId, threadId, metadata });
  }

  async function editCommentMetadata({
    threadId,
    commentId,
    metadata,
  }: {
    roomId: string;
    threadId: string;
    commentId: string;
    metadata: Patchable<CM>;
  }) {
    return httpClient.editCommentMetadata({
      roomId,
      threadId,
      commentId,
      metadata,
    });
  }

  async function markThreadAsResolved(threadId: string) {
    return httpClient.markThreadAsResolved({ roomId, threadId });
  }

  async function markThreadAsUnresolved(threadId: string) {
    return httpClient.markThreadAsUnresolved({
      roomId,
      threadId,
    });
  }

  async function subscribeToThread(threadId: string) {
    return httpClient.subscribeToThread({ roomId, threadId });
  }

  async function unsubscribeFromThread(threadId: string) {
    return httpClient.unsubscribeFromThread({ roomId, threadId });
  }

  async function createComment(options: {
    threadId: string;
    commentId?: string;
    body: CommentBody;
    metadata?: CM;
    attachmentIds?: string[];
  }) {
    return httpClient.createComment({
      roomId,
      threadId: options.threadId,
      commentId: options.commentId,
      body: options.body,
      metadata: options.metadata,
      attachmentIds: options.attachmentIds,
    });
  }

  async function editComment(options: {
    threadId: string;
    commentId: string;
    body: CommentBody;
    metadata?: Patchable<CM>;
    attachmentIds?: string[];
  }) {
    return httpClient.editComment({
      roomId,
      threadId: options.threadId,
      commentId: options.commentId,
      body: options.body,
      metadata: options.metadata,
      attachmentIds: options.attachmentIds,
    });
  }

  async function deleteComment({
    threadId,
    commentId,
  }: {
    roomId: string;
    threadId: string;
    commentId: string;
  }) {
    return httpClient.deleteComment({ roomId, threadId, commentId });
  }

  async function addReaction({
    threadId,
    commentId,
    emoji,
  }: {
    threadId: string;
    commentId: string;
    emoji: string;
  }) {
    return httpClient.addReaction({ roomId, threadId, commentId, emoji });
  }

  async function removeReaction({
    threadId,
    commentId,
    emoji,
  }: {
    threadId: string;
    commentId: string;
    emoji: string;
  }) {
    return await httpClient.removeReaction({
      roomId,
      threadId,
      commentId,
      emoji,
    });
  }

  function prepareAttachment(file: File): CommentLocalAttachment {
    return {
      type: "localAttachment",
      status: "idle",
      id: createCommentAttachmentId(),
      name: file.name,
      size: file.size,
      mimeType: file.type,
      file,
    };
  }

  async function uploadAttachment(
    attachment: CommentLocalAttachment,
    options: UploadAttachmentOptions = {}
  ): Promise<CommentAttachment> {
    return httpClient.uploadAttachment({
      roomId,
      attachment,
      signal: options.signal,
    });
  }

  function getAttachmentUrl(attachmentId: string) {
    return httpClient.getAttachmentUrl({ roomId, attachmentId });
  }

  function uploadFile(
    file: File,
    options: UploadFileOptions = {}
  ): Promise<LiveFile> {
    return httpClient.uploadFile({
      roomId,
      file,
      signal: options.signal,
    });
  }

  function getFileUrl(file: LiveFileReference) {
    return httpClient.getFileUrl({ roomId, fileId: getLiveFileId(file) });
  }

  function getSubscriptionSettings(
    options?: GetSubscriptionSettingsOptions
  ): Promise<RoomSubscriptionSettings> {
    return httpClient.getSubscriptionSettings({
      roomId,
      signal: options?.signal,
    });
  }

  function updateSubscriptionSettings(
    settings: Partial<RoomSubscriptionSettings>
  ): Promise<RoomSubscriptionSettings> {
    return httpClient.updateSubscriptionSettings({ roomId, settings });
  }

  async function markInboxNotificationAsRead(inboxNotificationId: string) {
    await httpClient.markRoomInboxNotificationAsRead({
      roomId,
      inboxNotificationId,
    });
  }

  // Register a global source of pending changes for Storage™, so that the
  // useSyncStatus() hook will be able to report this to end users
  const syncSourceForYjs = config.createSyncSource();

  function yjsStatusDidChange(status: YjsSyncStatus) {
    return syncSourceForYjs.setSyncStatus(
      status === "synchronizing" || status === "loading"
        ? "synchronizing"
        : "synchronized"
    );
  }

  return Object.defineProperty(
    {
      [kInternal]: {
        get presenceBuffer() { return deepClone(context.buffer.presenceUpdates?.data ?? null) }, // prettier-ignore
        get undoStack() {
          return structuredClone(
            context.undoStack.map((item) => ({
              id: item.id,
              frames: item.frames,
            }))
          );
        }, // prettier-ignore
        get redoStack() {
          return structuredClone(
            context.redoStack.map((item) => ({
              id: item.id,
              frames: item.frames,
            }))
          );
        }, // prettier-ignore
        get nodeCount() { return context.pool.nodes.size }, // prettier-ignore

        history: eventHub.privateHistory.observable,

        getYjsProvider() {
          return context.yjsProvider;
        },

        setYjsProvider(newProvider: IYjsProvider | undefined) {
          // Deregister status change listener for the old Yjs provider
          // Register status change listener for the new Yjs provider
          context.yjsProvider?.off("status", yjsStatusDidChange);
          context.yjsProvider = newProvider;
          newProvider?.on("status", yjsStatusDidChange);
          context.yjsProviderDidChange.notify();
        },

        yjsProviderDidChange: context.yjsProviderDidChange.observable,

        // send metadata when using a text editor
        reportTextEditor,
        getPermissionMatrix: () =>
          context.dynamicSessionInfoSig.get()?.permissionMatrix,
        // create a text mention when using a text editor
        createTextMention,
        // delete a text mention when using a text editor
        deleteTextMention,
        // list versions of the document
        listHistoryVersions,
        // List versions of the document since the specified date
        listHistoryVersionsSince,
        // get a specific version
        fetchStorageHistoryVersion,
        fetchYjsHistoryVersion,
        // reconstruct a storage version's nodes into a read-only LiveObject tree
        liveObjectFromNodeStream,
        // restore live storage to match a version's nodes
        reconcileStorageWithNodes,
        // create a version
        createVersionHistorySnapshot,
        // delete a version
        deleteHistoryVersion,
        // execute a contextual prompt
        executeContextualPrompt,

        // Support for the Liveblocks browser extension
        getSelf_forDevTools: () => selfAsTreeNode.get(),
        getOthers_forDevTools: (): readonly DevTools.UserTreeNode[] =>
          others_forDevTools.get(),

        // prettier-ignore
        simulate: {
          // These exist only for our E2E testing app and unit tests
          explicitClose: (event) => managedSocket._privateSendMachineEvent({ type: "EXPLICIT_SOCKET_CLOSE", event }),
          rawSend: (data) => managedSocket.send(data),
          incomingMessage: (data) => handleServerMessage(new MessageEvent("message", { data })),
        },

        attachmentUrlsStore: httpClient.getOrCreateAttachmentUrlsStore(roomId),
        fileUrlsStore: httpClient.getOrCreateFileUrlsStore(roomId),
      },

      id: roomId,
      subscribe: makeClassicSubscribeFn(
        roomId,
        eventHub,
        config.errorEventSource
      ),

      connect: () => managedSocket.connect(),
      reconnect: () => managedSocket.reconnect(),
      disconnect: () => managedSocket.disconnect(),

      _dump: () => {
        const n = context.pool.nodes.size;
        return `Room "${roomId}" (${n} node${n === 1 ? "" : "s"}):\n${dumpPool(
          context.pool
        )}`;
      },
      destroy: () => {
        pendingFeedsRequests.forEach((request) =>
          request.reject(new Error("Room destroyed"))
        );
        pendingFeedMessagesRequests.forEach((request) =>
          request.reject(new Error("Room destroyed"))
        );
        // remove the roomWillDestroy event from the event hub
        const { roomWillDestroy, ...eventsExceptDestroy } = eventHub;
        // Unregister all registered callbacks
        for (const source of Object.values(eventsExceptDestroy)) {
          source.dispose();
        }
        eventHub.roomWillDestroy.notify();
        context.yjsProvider?.off("status", yjsStatusDidChange);
        syncSourceForStorage.destroy();
        syncSourceForYjs.destroy();
        uninstallBgTabSpy();
        managedSocket.destroy();

        // cleanup will destroy listener
        roomWillDestroy.dispose();
      },

      // Presence
      updatePresence,
      updateYDoc,
      broadcastEvent,

      // Storage
      batch,
      history: {
        undo,
        redo,
        canUndo,
        canRedo,
        clear,
        pause: pauseHistory,
        resume: resumeHistory,
        disable: disableHistory,
      },

      fetchYDoc,
      fetchFeeds,
      fetchFeedMessages,
      addFeed,
      updateFeed,
      deleteFeed,
      addFeedMessage,
      updateFeedMessage,
      deleteFeedMessage,
      getStorage,
      getStorageOrNull,
      getStorageSnapshot: getStorageOrNull, // Deprecated alias, will be removed in the future
      getStorageStatus,

      isPresenceReady,
      isStorageReady,
      waitUntilPresenceReady: memoizeOnSuccess(waitUntilPresenceReady),
      waitUntilStorageReady: memoizeOnSuccess(waitUntilStorageReady),

      events,

      // Core
      getStatus: () => managedSocket.getStatus(),
      getSelf: () => self.get(),

      // Presence
      getPresence: () => context.myPresence.get(),
      getOthers: () => context.others.get(),

      // Comments
      getThreads,
      getThreadsSince,
      getThread,
      createThread,
      deleteThread,
      editThreadMetadata,
      markThreadAsResolved,
      markThreadAsUnresolved,
      subscribeToThread,
      unsubscribeFromThread,
      createComment,
      editComment,
      editCommentMetadata,
      deleteComment,
      addReaction,
      removeReaction,
      prepareAttachment,
      uploadAttachment,
      getAttachmentUrl,
      uploadFile,
      getFileUrl,

      // Notifications
      getNotificationSettings: getSubscriptionSettings,
      getSubscriptionSettings,
      updateNotificationSettings: updateSubscriptionSettings,
      updateSubscriptionSettings,
      markInboxNotificationAsRead,
    },

    // Explicitly make the internal field non-enumerable, to avoid aggressive
    // freezing when used with Immer
    kInternal,
    { enumerable: false }
  );
}

/**
 * @internal
 * This recreates the classic single `.subscribe()` method for the Room API, as
 * documented here https://liveblocks.io/docs/api-reference/liveblocks-client#Room.subscribe(storageItem)
 */
function makeClassicSubscribeFn<
  P extends JsonObject,
  S extends LsonObject,
  U extends BaseUserMeta,
  E extends Json,
  TM extends BaseMetadata,
  CM extends BaseMetadata,
>(
  roomId: string,
  events: Room<P, S, U, E, TM, CM>["events"],
  errorEvents: EventSource<LiveblocksError>
): SubscribeFn<P, S, U, E> {
  // Set up the "subscribe" wrapper API
  function subscribeToLiveStructureDeeply<L extends LiveStructure>(
    node: L,
    callback: (updates: StorageUpdate[]) => void
  ): () => void {
    return events.storageBatch.subscribe((updates) => {
      const relatedUpdates = updates.filter((update) =>
        isSameNodeOrChildOf(update.node, node)
      );
      if (relatedUpdates.length > 0) {
        callback(relatedUpdates);
      }
    });
  }

  function subscribeToLiveStructureShallowly<L extends LiveStructure>(
    node: L,
    callback: (node: L) => void
  ): () => void {
    return events.storageBatch.subscribe((updates) => {
      for (const update of updates) {
        if (update.node._id === node._id) {
          callback(update.node as L);
        }
      }
    });
  }

  // Generic storage callbacks
  function subscribe(callback: StorageCallback): () => void; // prettier-ignore
  // Storage callbacks filtered by Live structure
  function subscribe<L extends LiveStructure>(liveStructure: L, callback: (node: L) => void): () => void; // prettier-ignore
  function subscribe(node: LiveStructure, callback: StorageCallback, options: { isDeep: true }): () => void; // prettier-ignore
  // Room event callbacks
  function subscribe<K extends RoomEventName>(type: K, listener: RoomEventCallbackFor<K, P, U, E>): () => void; // prettier-ignore

  function subscribe<L extends LiveStructure, K extends RoomEventName>(
    first: StorageCallback | L | K,
    second?: ((node: L) => void) | StorageCallback | RoomEventCallback,
    options?: { isDeep: boolean }
  ): () => void {
    if (typeof first === "string" && isRoomEventName(first)) {
      if (typeof second !== "function") {
        throw new Error("Second argument must be a callback function");
      }
      const callback = second;
      switch (first) {
        case "event":
          return events.customEvent.subscribe(
            callback as Callback<RoomEventMessage<P, U, E>>
          );

        case "my-presence":
          return events.myPresence.subscribe(callback as Callback<P>);

        case "others": {
          // NOTE: Others have a different callback structure, where the API
          // exposed on the outside takes _two_ callback arguments!
          const cb = callback as LegacyOthersEventCallback<P, U>;
          return events.others.subscribe((event) => {
            const { others, ...internalEvent } = event;
            return cb(others, internalEvent);
          });
        }

        case "error": {
          return errorEvents.subscribe((err) => {
            if (err.roomId === roomId) {
              return (callback as Callback<Error>)(err);
            }
          });
        }

        case "status":
          return events.status.subscribe(callback as Callback<Status>);

        case "lost-connection":
          return events.lostConnection.subscribe(
            callback as Callback<LostConnectionEvent>
          );

        case "history":
          return events.history.subscribe(callback as Callback<HistoryEvent>);

        case "storage-status":
          return events.storageStatus.subscribe(
            callback as Callback<StorageStatus>
          );

        case "comments":
          return events.comments.subscribe(
            callback as Callback<CommentsEventServerMsg>
          );

        // istanbul ignore next
        default:
          return assertNever(
            first,
            `"${String(first)}" is not a valid event name`
          );
      }
    }

    if (second === undefined || typeof first === "function") {
      if (typeof first === "function") {
        const storageCallback = first;
        return events.storageBatch.subscribe(storageCallback);
      } else {
        // istanbul ignore next
        throw new Error("Please specify a listener callback");
      }
    }

    if (isLiveNode(first)) {
      const node = first;
      if (options?.isDeep) {
        const storageCallback = second as StorageCallback;
        return subscribeToLiveStructureDeeply(node, storageCallback);
      } else {
        const nodeCallback = second as (node: L) => void;
        return subscribeToLiveStructureShallowly(node, nodeCallback);
      }
    }

    throw new Error(
      `${String(first)} is not a value that can be subscribed to.`
    );
  }

  return subscribe;
}

function isRoomEventName(value: string) {
  return (
    value === "my-presence" ||
    value === "others" ||
    value === "event" ||
    value === "error" ||
    value === "history" ||
    value === "status" ||
    value === "storage-status" ||
    value === "lost-connection" ||
    value === "connection" ||
    value === "comments"
  );
}

export function makeAuthDelegateForRoom(
  roomId: string,
  authManager: AuthManager
): () => Promise<AuthValue> {
  return async () => {
    // Websocket connect needs base room access. Presence itself is not configurable.
    return authManager.getAuthValue({
      roomId,
      resource: "room",
      access: "read",
    });
  };
}

export function makeCreateSocketDelegateForRoom(
  roomId: string,
  baseUrl: string,
  WebSocketPolyfill?: IWebSocket
) {
  return (authValue: AuthValue): IWebSocketInstance => {
    const ws: IWebSocket | undefined =
      WebSocketPolyfill ??
      (typeof WebSocket === "undefined" ? undefined : WebSocket);

    if (ws === undefined) {
      throw new StopRetrying(
        "To use Liveblocks client in a non-DOM environment, you need to provide a WebSocket polyfill."
      );
    }

    const url = new URL(baseUrl);
    url.protocol = url.protocol === "http:" ? "ws" : "wss";
    url.pathname = "/v8";
    url.searchParams.set("roomId", roomId);
    if (authValue.type === "secret") {
      url.searchParams.set("tok", authValue.token.raw);
    } else if (authValue.type === "public") {
      url.searchParams.set("pubkey", authValue.publicApiKey);
    } else {
      return assertNever(authValue, "Unhandled case");
    }
    url.searchParams.set("version", PKG_VERSION || "dev");
    return new ws(url.toString());
  };
}
