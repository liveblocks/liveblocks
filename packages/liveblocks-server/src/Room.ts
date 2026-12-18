/**
 * Copyright (c) Liveblocks Inc.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import type {
  BaseUserMeta,
  Brand,
  CompactNode,
  IUserInfo,
  Json,
  JsonObject,
  PermissionMatrix,
} from "@liveblocks/core";
import {
  assertNever,
  ClientMsgCode,
  hasPermissionAccess,
  OpCode,
  Permission,
  permissionMatrixFromScopes,
  raise,
  ServerMsgCode as CoreServerMsgCode,
  tryParseJson,
  WebsocketCloseCodes as CloseCode,
} from "@liveblocks/core";
import { Mutex, tryAcquire } from "async-mutex";
import { array, formatInline } from "decoders";
import { chunkedByCost, imap } from "itertools";
import { nanoid } from "nanoid";

import type { Guid } from "~/decoders";
import { clientMsgDecoder } from "~/decoders";
import type {
  IServerWebSocket,
  IStorageDriver,
  ListFeedMessagesOptions,
  ListFeedMessagesResult,
  ListFeedsOptions,
  ListFeedsResult,
} from "~/interfaces";
import { Logger } from "~/lib/Logger";
import { makeNewInMemoryDriver } from "~/plugins/InMemoryDriver";
import type {
  AddFeedClientMsg,
  AddFeedMessageClientMsg,
  ClientMsg as GenericClientMsg,
  DeleteFeedClientMsg,
  DeleteFeedMessageClientMsg,
  FeedMessagesServerMsg,
  FeedsServerMsg,
  FetchFeedMessagesClientMsg,
  FetchFeedsClientMsg,
  IgnoredOp,
  Op,
  ServerMsg as GenericServerMsg,
  ServerWireOp,
  UpdateFeedClientMsg,
  UpdateFeedMessageClientMsg,
} from "~/protocol";
import { Storage } from "~/Storage";
import { YjsStorage } from "~/YjsStorage";

import { tryCatch } from "./lib/tryCatch";
import { UniqueMap } from "./lib/UniqueMap";
import { feedFailureServerMsg, feedRequestFailed } from "./protocol/feedErrors";
import { FeedMsgCode, FeedRequestErrorCode } from "./protocol/feedMessages";
import { ProtocolVersion } from "./protocol/ProtocolVersion";
import type { Feed, FeedMessage, jstring, LeasedSession } from "./types";
import { isLeasedSessionExpired, makeRoomStateMsg } from "./utils";

const MB = 1024 * 1024;

const messagesDecoder = array(clientMsgDecoder);

// Temporary patch
const ServerMsgCode = { ...CoreServerMsgCode, ...FeedMsgCode };
const HIGHEST_PROTOCOL_VERSION = Math.max(
  ...Object.values(ProtocolVersion).filter(
    (v): v is number => typeof v === "number"
  )
) as ProtocolVersion;

// Reverse lookup for ServerMsgCodes
const SERVER_MSG_CODE_NAMES = Object.fromEntries(
  Object.entries(ServerMsgCode).map(([k, v]) => [v, k])
) as Record<(typeof ServerMsgCode)[keyof typeof ServerMsgCode], string>;

const BLACK_HOLE = new Logger([
  /* No targets, i.e. black hole logger */
]);

const ALL_PERMISSIONS = Object.values(Permission);

export type Verdict =
  | { allowed: true }
  | {
      allowed: false;
      reason: string;
    };

function getPermissions(scopes: readonly string[]): PermissionMatrix {
  const known = ALL_PERMISSIONS.filter((p) => scopes.includes(p));
  return permissionMatrixFromScopes(known);
}

/** Checks if a session with these permissions may send the given message. */
function checkPermissions(
  msg: ClientMsg,
  permissions: PermissionMatrix
): Verdict {
  switch (msg.type) {
    case ClientMsgCode.UPDATE_PRESENCE:
    case ClientMsgCode.BROADCAST_EVENT:
      return { allowed: true };

    case ClientMsgCode.UPDATE_STORAGE:
    case ClientMsgCode.UPDATE_YDOC:
      return hasPermissionAccess(permissions, "storage", "write")
        ? { allowed: true }
        : { allowed: false, reason: "Missing write permission" };

    case ClientMsgCode.FETCH_STORAGE:
    case ClientMsgCode.FETCH_YDOC:
      return hasPermissionAccess(permissions, "storage", "read")
        ? { allowed: true }
        : { allowed: false, reason: "Missing storage read permission" };

    case FeedMsgCode.FETCH_FEEDS:
    case FeedMsgCode.FETCH_FEED_MESSAGES:
      return hasPermissionAccess(permissions, "feeds", "read")
        ? { allowed: true }
        : { allowed: false, reason: "Missing feeds read permission" };

    case FeedMsgCode.ADD_FEED:
    case FeedMsgCode.UPDATE_FEED:
    case FeedMsgCode.DELETE_FEED:
    case FeedMsgCode.ADD_FEED_MESSAGE:
    case FeedMsgCode.UPDATE_FEED_MESSAGE:
    case FeedMsgCode.DELETE_FEED_MESSAGE:
      return hasPermissionAccess(permissions, "feeds", "write")
        ? { allowed: true }
        : { allowed: false, reason: "Missing feeds write permission" };

    default:
      return assertNever(msg, "Unrecognized client msg");
  }
}

/** Broadcasted message types a session with these permissions should not receive. */
function getDeniedMsgTypes(permissions: PermissionMatrix): ReadonlySet<number> {
  const denied = new Set<number>();
  if (!hasPermissionAccess(permissions, "storage", "read")) {
    denied.add(ServerMsgCode.UPDATE_STORAGE);
    denied.add(ServerMsgCode.UPDATE_YDOC);
  }
  if (!hasPermissionAccess(permissions, "comments", "read")) {
    denied.add(ServerMsgCode.THREAD_CREATED);
    denied.add(ServerMsgCode.THREAD_DELETED);
    denied.add(ServerMsgCode.THREAD_METADATA_UPDATED);
    denied.add(ServerMsgCode.THREAD_UPDATED);
    denied.add(ServerMsgCode.COMMENT_CREATED);
    denied.add(ServerMsgCode.COMMENT_EDITED);
    denied.add(ServerMsgCode.COMMENT_DELETED);
    denied.add(ServerMsgCode.COMMENT_REACTION_ADDED);
    denied.add(ServerMsgCode.COMMENT_REACTION_REMOVED);
    denied.add(ServerMsgCode.COMMENT_METADATA_UPDATED);
  }
  if (!hasPermissionAccess(permissions, "feeds", "read")) {
    denied.add(FeedMsgCode.FEEDS_ADDED);
    denied.add(FeedMsgCode.FEEDS_UPDATED);
    denied.add(FeedMsgCode.FEED_DELETED);
    denied.add(FeedMsgCode.FEED_MESSAGES_ADDED);
    denied.add(FeedMsgCode.FEED_MESSAGES_UPDATED);
    denied.add(FeedMsgCode.FEED_MESSAGES_DELETED);
  }
  return denied;
}

// Stream pre-built CompactNode tuple strings into raw STORAGE_CHUNK frames
// (no parse/re-stringify of jdata). Each node is its own atomic unit for
// chunkedByCost, so a single oversized row (≤ 2 MB CF limit) is the worst
// case any output frame can exceed MAX_SIZE by.
function groupNodesForWebSocketMessages(
  input: Iterable<jstring<CompactNode>>
): Iterable<jstring<CompactNode>[]> {
  // Cap each outgoing WebSocket message at 1 MB (measured before escaping).
  // Each frame gets built as one big string, so smaller frames keep the heap
  // needed to build them down. The outgoing queue still ends up holding all
  // frames, though, since they're sent in one synchronous loop.
  const MAX_SIZE = 1 * MB;

  return imap(
    // +1 for the comma that joins each node to the next one in the frame
    chunkedByCost(input, (tup) => tup.length + 1, MAX_SIZE),
    toOneByteChunk
  );
}

const ABOVE_LATIN1 = /[\u0100-\uffff]/;
const ABOVE_LATIN1_G = /[\u0100-\uffff]/g;
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

/**
 * V8 stores a string in two bytes per character as soon as it contains a
 * single character above U+00FF (emoji, typographic quotes, CJK, ...), and
 * joining it with other strings makes the joined result two-byte too. One
 * such node would double the memory of the entire STORAGE_CHUNK frame it ends
 * up in.
 *
 * Escaping those characters as \uXXXX keeps the frame one-byte. The escapes
 * are plain JSON, so clients parse them back into the exact same values.
 *
 * An escape takes 6 bytes, though, so a frame that's mostly made of such
 * characters (CJK text, for example) is sent as-is: escaping would make it
 * bigger, not smaller. This has to be decided for the frame as a whole,
 * because a single unescaped node makes the entire frame two-byte again.
 */
function toOneByteChunk(nodes: jstring<CompactNode>[]): jstring<CompactNode>[] {
  let length = 0;
  let escapeCount = 0;
  for (const node of nodes) {
    length += node.length;
    if (ABOVE_LATIN1.test(node)) {
      escapeCount += node.match(ABOVE_LATIN1_G)?.length ?? 0;
    }
  }

  // As a two-byte string, the frame takes 2 bytes per character. Escaped, it
  // takes 1 byte per character, plus 5 more for each escaped one. That's only
  // smaller while fewer than 1 in 5 characters need escaping.
  if (escapeCount === 0 || escapeCount * 5 >= length) {
    return nodes;
  }

  return nodes.map(toOneByteJson);
}

function toOneByteJson(json: jstring<CompactNode>): jstring<CompactNode> {
  if (!ABOVE_LATIN1.test(json)) {
    return json;
  }

  // Such characters can only occur inside JSON string literals, where a
  // \uXXXX escape per UTF-16 code unit is always valid (surrogate pairs
  // included)
  const escaped = json.replace(
    ABOVE_LATIN1_G,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`
  );

  // The result of .replace() on a two-byte string is two-byte as well, even
  // though all of its characters now fit in one byte. Decoding it from UTF-8
  // makes V8 allocate a fresh one-byte string.
  return utf8Decoder.decode(
    utf8Encoder.encode(escaped)
  ) as jstring<CompactNode>;
}

export type ActorID = Brand<number, "ActorID">;
/** Number of milliseconds since Unix epoch. */
export type Millis = Brand<number, "Millis">;

/**
 * Session keys are also known as the "nonce" in the protocol. It's a random,
 * unique, but PRIVATE, identifier for the session, and it's important that
 * this ID is never shared to anyone except the connected client, which
 * receives it as part of its ROOM_STATE message.
 */
export type SessionKey = Brand<string, "SessionKey">;

type ClientMsg =
  | GenericClientMsg<JsonObject, Json>
  | FetchFeedsClientMsg
  | FetchFeedMessagesClientMsg
  | AddFeedClientMsg
  | UpdateFeedClientMsg
  | DeleteFeedClientMsg
  | AddFeedMessageClientMsg
  | UpdateFeedMessageClientMsg
  | DeleteFeedMessageClientMsg;
type ServerMsg =
  | GenericServerMsg<JsonObject, BaseUserMeta, Json>
  | FeedMessagesServerMsg
  | FeedsServerMsg; // Temp patched server msgs

/**
 * Creates a collector for deferred promises (side effects that should run
 * outside a mutex). Call `defer` to collect promises, then `waitAll` to
 * await them all.
 */
function collectSideEffects() {
  const deferred: Promise<void>[] = [];
  return {
    defer: (p: Promise<void>) => void deferred.push(p),
    waitAll: () => Promise.allSettled(deferred),
  };
}

function serialize(msgs: ServerMsg | readonly ServerMsg[]): jstring<ServerMsg> {
  return JSON.stringify(msgs) as jstring<ServerMsg>;
}

export function ackIgnoredOp(opId: string): IgnoredOp {
  return { type: OpCode.DELETE_CRDT, id: "ACK", opId }; // (H)Ack Op
}

/** Remove sender-only acknowledgement metadata before broadcasting to peers. */
function toBroadcastOp(op: Op): ServerWireOp {
  if (op.type === OpCode.UPDATE_TEXT) {
    // Replay recovery belongs only to the sender's acknowledgement.
    const { opId: _, history: _history, ...rest } = op;
    return rest;
  }
  // TODO: Optimize later! Instead of duplicating every op and
  // stripping the opId explicitly, it would be generally more
  // efficient if we treated the opIds as "envelopes" around Ops (or
  // send them in a separate array altogether at the protocol level
  // in V8 soon--even better, as it would not even require any stripping!)
  const { opId: _, ...rest } = op;
  return rest;
}

/**
 * A known or anonymous user.
 *
 * BY DEFINITION:
 * A User with an assigned `id` property is a non-anonymous user.
 * A User with an assigned `anonymousId` property is an anonymous user.
 * A User with neither of those properties is also an anonymous user.
 *
 * WHAT'S THE DIFFERENCE?
 * When creating a non-anonymous user, other users in the room will be able to
 * observe the assigned `id` property in Presence (e.g. via the `other.user.id`
 * in the Liveblocks client).
 *
 * When creating an anonymous user, you can _optionally_ provide an anonymous
 * ID to (re)use. While not authorized, this still allows you to correlate
 * unique users.
 */
export type IUserData = AuthorizedUser | AnonymousUser; // YYY Remove this export before launch. It's a private API, but only needed temporarily, while refactoring our CF server

type AuthorizedUser = {
  readonly id: string;
  readonly anonymousId?: never;
  readonly info?: IUserInfo;
};

// Anonymous users, by definition, have no ID, or have an explicitly-assigned
// anonymous ID (in case you need to control anonymous ID generation, e.g. by
// tracking a cookie). The anonymous ID will not show up in other clients. To
// those clients, it will appear as a user without an ID.
type AnonymousUser = {
  readonly anonymousId: string;
  readonly id?: never;
  readonly info?: IUserInfo;
};

/*

Session Types: 
|                                   | Browser Session | Backend Session | Leased Session |
|-----------------------------------|-----------------|-----------------|-----------------|
| Sends enter/leave/presence events |        ✓        |                 |        ✓        |
| Visible to other users in room    |        ✓        |                 |        ✓        |
| Has WebSocket connection          |        ✓        |                 |                 |
| Updated from                      |     Browser     |    REST API     |  REST API       |

*/

/**
 * Each BrowserSession is an abstraction around a socket instance, and maintains
 * metadata about the connection.
 */
export class BrowserSession<SM, CM extends JsonObject> {
  //                        ^^ User-defined Session Metadata
  //                            ^^ User-defined Client Metadata (sent to client in ROOM_STATE)

  public readonly version: ProtocolVersion; // Liveblocks protocol version this client will speak
  public readonly actor: ActorID; // Must be unique within the room
  public readonly createdAt: Millis;

  // Externally provided (public!) user metadata. This information will get shared with other clients
  public readonly user: IUserData;
  public readonly scopes: string[]; // Permissions for this session, sent to connected clients (so consider public info)
  public readonly meta: SM; // Arbitrary *private* meta data to attach to this session (will NOT be shared)
  public readonly publicMeta?: CM; // Metadata sent to client in ROOM_STATE message's "meta" field

  readonly #_socket: IServerWebSocket;
  readonly #_debug: boolean;
  /** Updated on every incoming message (including pings) via handleData(). Used for idle timeout detection. */
  #_lastActiveAt: Millis;

  /** @internal What this session can access, derived from its scopes. */
  readonly permissions: PermissionMatrix;
  /** @internal Message types not to broadcast to this session. */
  readonly deniedMsgTypes: ReadonlySet<number>;

  // We keep a status in-memory in the session of whether we already sent a rejected ops message to the client.
  #_hasNotifiedClientStorageUpdateError: boolean;

  /** @internal - Never create a BrowserSession instance manually. Use the room.startBrowserSession() API instead. */
  constructor(
    ticket: Ticket<SM, CM>,
    socket: IServerWebSocket,
    debug: boolean,
    /** When restoring from hibernation, pass the original socket creation time so session duration is correct. */
    createdAt?: Date
  ) {
    this.version = ticket.version;
    this.actor = ticket.actor;
    this.user = ticket.user;
    this.scopes = ticket.scopes;
    this.permissions = getPermissions(ticket.scopes);
    this.deniedMsgTypes = getDeniedMsgTypes(this.permissions);
    this.meta = ticket.meta ?? (undefined as unknown as SM);
    this.publicMeta = ticket.publicMeta;
    this.#_socket = socket;
    this.#_debug = debug;

    const now = (createdAt?.getTime() ?? Date.now()) as Millis;
    this.createdAt = now;
    this.#_lastActiveAt = now;
    this.#_hasNotifiedClientStorageUpdateError = false;
  }

  get lastActiveAt(): Millis {
    const lastPing = this.#_socket.getLastPongTimestamp?.();
    if (lastPing && lastPing.getTime() > this.#_lastActiveAt) {
      return lastPing.getTime() as Millis;
    } else {
      return this.#_lastActiveAt;
    }
  }

  get hasNotifiedClientStorageUpdateError(): boolean {
    return this.#_hasNotifiedClientStorageUpdateError;
  }

  /** @internal - This should have to be called only from Room, never externally */
  markActive(now?: Date): void {
    this.#_lastActiveAt = (now ? now.getTime() : Date.now()) as Millis;
  }

  setHasNotifiedClientStorageUpdateError(): void {
    this.#_hasNotifiedClientStorageUpdateError = true;
  }

  sendPong(): number {
    this.markActive();

    const sent = this.#_socket.send("pong");
    if (this.#_debug) {
      if (sent < 0) {
        console.error(
          `failed to send "pong" to actor=${this.actor} (back pressure)`
        );
      } else if (sent === 0) {
        console.error(
          `failed to send "pong" to actor=${this.actor} (connection issue)`
        );
      } else {
        // Success
        console.log(`sent to actor=${this.actor}: "pong"`);
      }
    }
    return sent;
  }

  send(serverMsg: ServerMsg | ServerMsg[] | jstring<ServerMsg>): number {
    const data =
      typeof serverMsg === "string" ? serverMsg : serialize(serverMsg);
    const sent = this.#_socket.send(data);
    if (this.#_debug) {
      if (sent < 0) {
        console.error(
          `failed to send message to actor=${this.actor} (back pressure)`
        );
      } else if (sent === 0) {
        console.error(
          `failed to send message to actor=${this.actor} (connection issue)`
        );
      }

      const msgs = JSON.parse(data) as ServerMsg | ServerMsg[];
      for (const msg of Array.isArray(msgs) ? msgs : [msgs]) {
        console.log(
          `sent to actor=${this.actor}: [${
            SERVER_MSG_CODE_NAMES[msg.type] ?? msg.type
          }] ${JSON.stringify(msg)}`
        );
      }
    }
    return sent;
  }

  /**
   * @internal
   * Closes the socket associated to this BrowserSession.
   *
   * NOTE: Never call this API directly! Call .endBrowserSession() instead.
   */
  closeSocket(code: number, reason?: string): void {
    this.#_socket.close(code, reason);
  }
}

export class BackendSession extends BrowserSession<never, never> {
  /** @internal Never call this constructor directly */
  constructor(
    ticket: Ticket<never, never>,
    socket: IServerWebSocket,
    debug: boolean
  ) {
    super(ticket, socket, debug);
  }
}

export type Ticket<SM, CM extends JsonObject> = {
  readonly sessionKey: SessionKey; // Should stay private
  readonly version: ProtocolVersion;
  readonly actor: ActorID;
  readonly meta?: SM; // Private Session metadata
  readonly publicMeta?: CM; // Client metadata is *public* metadata sent to client in ROOM_STATE message
  readonly user: IUserData; // User-provided, public, metadata
  readonly scopes: string[];
};

export type CreateTicketOptions<SM, CM extends JsonObject> = {
  /** The Liveblocks protocol version this client will speak */
  version?: ProtocolVersion;
  meta?: SM;
  publicMeta?: CM;
  /** A user-provided ID to externally recognize the user by */
  id?: string;
  /**
   * A user-provided anonymous ID to use. When `id` is provided, this field is
   * ignored. When both fields are missing, a new anonymous ID will be
   * generated.
   */
  anonymousId?: string;
  /** Static user metadata to assign this session, will get broadcasted to other clients */
  info?: IUserInfo;
  /** Permissions to assign this session, enforced by the room. Defaults to full write access. */
  scopes?: string[];

  /** An explicit actor ID to use. Supported for legacy use cases only. It's best to not set this and let it get assigned dynamically, as it's important for this identifier to be unique. */
  actor?: ActorID;
};

type RoomOptions<SM, CM extends JsonObject, C> = {
  /**
   * Bring your own persistence backend
   */
  storage?: IStorageDriver;
  logger?: Logger;

  // YYY Restructure these hooks to all take a single `event` param
  hooks?: {
    /**
     * Put extra restrictions on which incoming messages from a client are
     * allowed. Only called for messages that the session's scopes allow, so
     * this cannot be used to allow more than that.
     */
    isClientMsgAllowed?: (
      msg: ClientMsg,
      session: BrowserSession<SM, CM>
    ) => Verdict;

    /** Called whenever the server acknowledged a ping with a pong */
    onDidPong?: (ctx?: C) => void | Promise<void>;

    /** Called right before the room is attempted to be unloaded. Synchronous. May throw to abort the unloading. */
    onRoomWillUnload?: (ctx?: C) => void;

    /** Called when a new user entered the room. */
    onSessionDidStart?: (
      session: BrowserSession<SM, CM>,
      ctx?: C
    ) => void | Promise<void>;
    /** Called when a user left the room. */
    onSessionDidEnd?: (
      session: BrowserSession<SM, CM>,
      ctx?: C
    ) => void | Promise<void>;

    /**
     * Called when Liveblocks Storage for the room was updated.
     *
     * IMPORTANT! If you implement these as async functions, it's important to
     * note that these run outside of the storage mutex that guarantees
     * a consistent view of storage.
     * Therefore, only ever use this hook to implement a side effect (like
     * trigger a notification), don't read storage in this hook directly.
     */
    postClientMsgStorageDidUpdate?: (
      ctx?: C,
      sess?: BrowserSession<SM, CM>
    ) => void | Promise<void>;
    /**
     * Called when Yjs Storage for the room was updated.
     *
     * IMPORTANT! If you implement these as async functions, it's important to
     * note that these run outside of the storage mutex that guarantees
     * a consistent view of storage.
     * Therefore, only ever use this hook to implement a side effect (like
     * trigger a notification), don't read storage in this hook directly.
     */
    postClientMsgYdocDidUpdate?: (
      ctx?: C,
      sess?: BrowserSession<SM, CM>
    ) => void | Promise<void>;
  };

  /** Enable debug logging */
  enableDebugLogging?: boolean;
};

/**
 * A Liveblocks Room server.
 */
export class Room<RM, SM, CM extends JsonObject, C = undefined> {
  //              ^^^^^^^^^^ User-defined Room Metadata, Session Metadata, and Client Metadata

  public meta: RM;
  public readonly driver: IStorageDriver;
  #logger: Logger;

  /**
   * While a room is in "maintenance mode", all WebSocket connections to the
   * room should be rejected until it's pulled out of maintenance mode again.
   * Maintenance mode should only last a couple of milliseconds, typically.
   *
   * This mutex ensures that concurrent destructive operations (like
   * init-storage, storage-reset, etc.) cannot interfere with one another.
   */
  private readonly _maintenanceMode = new Mutex();

  private _storage: Storage;
  private _yjsStorage: YjsStorage;
  public readonly mutex: Mutex = new Mutex();

  public get storage(): Storage { return this._storage; } // prettier-ignore
  public get yjsStorage(): YjsStorage { return this._yjsStorage; } // prettier-ignore

  private _qsize = 0;

  private readonly sessions = new UniqueMap<
    SessionKey,
    BrowserSession<SM, CM>,
    ActorID
  >((s) => s.actor);

  private readonly hooks: {
    isClientMsgAllowed: (
      msg: ClientMsg,
      session: BrowserSession<SM, CM>
    ) => Verdict;

    onDidPong?: (ctx?: C) => void | Promise<void>;

    onRoomWillUnload?: (ctx?: C) => void;

    onSessionDidStart?: (
      session: BrowserSession<SM, CM>,
      ctx: C | undefined
    ) => void | Promise<void>;
    onSessionDidEnd?: (
      session: BrowserSession<SM, CM>,
      ctx: C | undefined
    ) => void | Promise<void>;

    // Don't like these callback names yet. Think about how to better abstract it later.
    postClientMsgStorageDidUpdate?: (
      ctx?: C,
      sess?: BrowserSession<SM, CM>
    ) => void | Promise<void>;
    postClientMsgYdocDidUpdate?: (
      ctx?: C,
      sess?: BrowserSession<SM, CM>
    ) => void | Promise<void>;
  };

  readonly #_debug: boolean;

  constructor(meta: RM, options?: RoomOptions<SM, CM, C>) {
    const driver = options?.storage ?? makeNewInMemoryDriver();
    this.meta = meta;
    this.driver = driver;
    this._storage = new Storage(this.driver);
    this._yjsStorage = new YjsStorage(this.driver);

    this.#logger = options?.logger ?? BLACK_HOLE;
    this.hooks = {
      isClientMsgAllowed:
        options?.hooks?.isClientMsgAllowed ??
        (() => {
          return {
            allowed: true,
          };
        }),

      onRoomWillUnload: options?.hooks?.onRoomWillUnload,

      onSessionDidStart: options?.hooks?.onSessionDidStart,
      onSessionDidEnd: options?.hooks?.onSessionDidEnd,

      postClientMsgStorageDidUpdate:
        options?.hooks?.postClientMsgStorageDidUpdate,
      postClientMsgYdocDidUpdate: options?.hooks?.postClientMsgYdocDidUpdate,
    };
    this.#_debug = options?.enableDebugLogging ?? false;
  }

  public get logger(): Logger {
    return this.#logger;
  }

  public addLoggerContext(attrs: JsonObject): void {
    this.#logger = this.#logger.withContext(attrs);
  }

  public  get numSessions(): number     { return this.sessions.size; } // prettier-ignore

  // ------------------------------------------------------------------------------------
  // Maintenance mode
  // ------------------------------------------------------------------------------------

  /**
   * Returns true if the room is currently in maintenance mode.
   * When in maintenance mode, callers should refuse new WebSocket connections.
   */
  public get isInMaintenance(): boolean {
    return this._maintenanceMode.isLocked();
  }

  /**
   * Tries to enter maintenance mode and run the given callback exclusively.
   * If the room is already in maintenance mode, throws E_ALREADY_LOCKED
   * immediately instead of queuing the request.
   */
  public async runInMaintenanceMode<T>(
    callback: () => T | Promise<T>
  ): Promise<T> {
    return tryAcquire(this._maintenanceMode).runExclusive(callback);
  }

  // ------------------------------------------------------------------------------------
  // Public API
  // ------------------------------------------------------------------------------------

  /**
   * Releases the currently-loaded storage tree and Yjs documents from worker
   * memory, freeing them up to be garbage collected. The next time the room
   * is used, fresh instances will lazily be created.
   */
  public unload(ctx?: C): void {
    this.hooks.onRoomWillUnload?.(ctx); // May throw to cancel unloading

    // NOTE: this.mutex is deliberately left untouched here. It guards
    // in-flight message processing for the lifetime of this Room instance,
    // and force-releasing a held lock would allow concurrent writers.
    this.driver.reinitialize();
    this._storage = new Storage(this.driver);
    this._yjsStorage = new YjsStorage(this.driver);
  }

  /**
   * Issues a Ticket with a new/unique actor ID
   *
   * IMPORTANT! As the caller of this function, you are responsible for
   * ensuring you trust the values passed in here. Never pass unauthorized
   * values in here.
   *
   * The returned Ticket can be turned into a active Session once the socket
   * connection is established. If the socket is never established, this
   * unused Ticket will simply get garbage collected.
   */
  public createTicket(options?: CreateTicketOptions<SM, CM>): Ticket<SM, CM> {
    const actor = options?.actor ?? this.getNextActor();
    const sessionKey = nanoid() as SessionKey;
    const info = options?.info;
    const ticket: Ticket<SM, CM> = {
      version: options?.version ?? HIGHEST_PROTOCOL_VERSION,
      actor,
      sessionKey,
      meta: options?.meta,
      publicMeta: options?.publicMeta,
      user: options?.id
        ? { id: options.id, info }
        : { anonymousId: options?.anonymousId ?? nanoid(), info },
      scopes: options?.scopes ?? ["room:write"],
    };
    if (this.#_debug) {
      console.log(`new ticket created: ${JSON.stringify(ticket)}`);
    }
    return ticket;
  }

  public createBackendSession_experimental(): [
    session: BackendSession,
    outgoingMessages: jstring<ServerMsg>[],
  ] {
    const ticket = this.createTicket() as Ticket<never, never>;
    const capturedServerMsgs: jstring<ServerMsg>[] = [];
    const stub = {
      send: (data) => {
        if (typeof data === "string") {
          capturedServerMsgs.push(data as jstring<ServerMsg>);
        }
        return 0;
      },
      close: () => {}, // noop
    } satisfies IServerWebSocket;
    const session = new BackendSession(ticket, stub, false);
    return [session, capturedServerMsgs];
  }

  /**
   * Restores the given sessions as the Room server's session list. Can only be
   * called as long as there are no existing sessions.
   *
   * The key difference with the .startBrowserSession() API is that restoreSessions is
   * used in cases where a session was hibernated and needs to be restored,
   * without _conceptually_ starting a new session.
   *
   * Because there are no side effects to restoreSession, it's synchronous.
   */
  public restoreSessions(
    sessions: {
      ticket: Ticket<SM, CM>;
      socket: IServerWebSocket;
      lastActivity: Date;
      /** Original session creation time (e.g. from persisted attachment). Required for correct session duration after hibernation. */
      createdAt?: Date;
    }[]
  ): void {
    if (this.sessions.size > 0) {
      throw new Error("This API can only be called before any sessions exist");
    }

    for (const { ticket, socket, lastActivity, createdAt } of sessions) {
      const newSession = new BrowserSession(
        ticket,
        socket,
        this.#_debug,
        createdAt
      );
      this.sessions.set(ticket.sessionKey, newSession);
      newSession.markActive(lastActivity);
    }
  }

  private sendSessionStartMessages(
    newSession: BrowserSession<SM, CM>,
    ticket: Ticket<SM, CM>,
    ctx?: C,
    defer: (promise: Promise<void>) => void = () => {
      throw new Error(
        "One of your hook handlers returned a promise, but no side effect collector was provided. " +
          "Pass a `defer` callback to sendSessionStartMessages() to collect async side effects."
      );
    }
  ): void {
    const users: Record<ActorID, BaseUserMeta & { scopes: string[] }> = {};
    // Add regular sessions
    for (const session of this.otherSessions(ticket.sessionKey)) {
      users[session.actor] = {
        id: session.user.id,
        info: session.user.info,
        scopes: session.scopes,
      };
    }

    // List all active server sessions
    const leasedSessions: LeasedSession[] = this.listLeasedSessions(ctx, defer);
    // Add server sessions
    for (const leasedSession of leasedSessions) {
      users[leasedSession.actorId as ActorID] = {
        id: leasedSession.sessionId,
        info: leasedSession.info,
        scopes: [],
      };
    }

    // this must happen before presence messages are sent
    newSession.send(
      makeRoomStateMsg(
        newSession.actor,
        ticket.sessionKey, // called "nonce" in the protocol
        newSession.scopes,
        users,
        ticket.publicMeta
      )
    );

    // Send each server session's full presence to the new user
    // NOTE: this doesn't exist for other browser sessions because those other sessions send from their frontend clients in response to room state messages.
    for (const leasedSession of leasedSessions) {
      newSession.send({
        type: ServerMsgCode.UPDATE_PRESENCE,
        actor: leasedSession.actorId as ActorID,
        targetActor: newSession.actor, // full presence to new user
        data: leasedSession.presence as JsonObject,
      });
    }
  }

  /**
   * Registers a new BrowserSession into the Room server's session list, along with
   * the socket connection to use for that BrowserSession, now that it is known.
   *
   * This kicks off a few side effects:
   * - Sends a ROOM_STATE message to the socket.
   * - Broadcasts a USER_JOINED message to all other sessions in the room.
   *
   * If the ticket's scopes don't give at least read access to the room, no
   * session is started and the socket is closed instead.
   */
  public startBrowserSession(
    ticket: Ticket<SM, CM>,
    socket: IServerWebSocket,
    ctx?: C,
    defer: (promise: Promise<void>) => void = () => {
      throw new Error(
        "One of your hook handlers returned a promise, but no side effect collector was provided. " +
          "Pass a `defer` callback to startBrowserSession() to collect async side effects."
      );
    }
  ): void {
    const newSession = new BrowserSession(ticket, socket, this.#_debug);
    if (!hasPermissionAccess(newSession.permissions, "room", "read")) {
      socket.close(CloseCode.NOT_ALLOWED, "You have no access to this room");
      return;
    }

    let existing: SessionKey | undefined;
    while (
      (existing = this.sessions.lookupPrimaryKey(ticket.actor)) !== undefined
    ) {
      // If this happens, it means a new connection attempt is happening for an
      // existing actor ID. It's most likely from a reconnection attempt using
      // a legacy token (which has the actor ID hardcoded in it), where the old
      // session hasn't been closed explicitly. We'll actively kill it now.

      // Terminate old session
      this.endBrowserSession(
        existing,
        CloseCode.KICKED,
        "Closed stale connection",
        ctx,
        defer
      );

      this.#logger.warn(
        `Previous session for actor ${ticket.actor} killed in favor of new session`
      );
    }

    this.sessions.set(ticket.sessionKey, newSession);

    // send sessions start messages
    this.sendSessionStartMessages(newSession, ticket, ctx, defer);

    this.sendToOthers(
      ticket.sessionKey,
      {
        type: ServerMsgCode.USER_JOINED,
        actor: newSession.actor,
        id: newSession.user.id,
        info: newSession.user.info,
        scopes: newSession.scopes,
      },
      ctx,
      defer
    );

    // Call the hook, but don't await the results here
    const p$ = this.hooks.onSessionDidStart?.(newSession, ctx);
    if (p$) defer(p$);
  }

  /**
   * Unregisters the BrowserSession for the given actor. Call this when the socket has
   * been closed from the client's end.
   *
   * This kicks off a few side effects:
   * - Broadcasts a USER_LEFT message to all other sessions in the room.
   */
  public endBrowserSession(
    key: SessionKey,
    code: number,
    reason: string,
    ctx?: C,
    defer: (promise: Promise<void>) => void = () => {
      throw new Error(
        "Your onSessionDidEnd handler returned a promise, but no side effect collector was provided. " +
          "Pass a `defer` callback to endBrowserSession() to collect async side effects."
      );
    }
  ): void {
    const sessions = this.sessions;

    const session = sessions.get(key);
    if (session === undefined) return;

    session.closeSocket(code, reason);

    const deleted = sessions.delete(key);
    if (deleted) {
      for (const other of this.otherSessions(key)) {
        other.send({ type: ServerMsgCode.USER_LEFT, actor: session.actor });
      }

      // Call the hook
      const p$ = this.hooks.onSessionDidEnd?.(session, ctx);
      if (p$) defer(p$);
    }
  }

  /**
   * Force-closes all sessions matching the given predicate.
   */
  public endSessionBy(
    predicate: (session: BrowserSession<SM, CM>) => boolean,
    code: number,
    reason: string,
    ctx?: C,
    defer: (promise: Promise<void>) => void = () => {
      throw new Error(
        "Your onSessionDidEnd handler returned a promise, but no side effect collector was provided. " +
          "Pass a `defer` callback to endSessionBy() to collect async side effects."
      );
    }
  ): number {
    let count = 0;
    for (const [key, session] of this.sessions) {
      if (predicate(session)) {
        count++;
        this.endBrowserSession(key, code, reason, ctx, defer);
      }
    }
    return count;
  }

  /**
   * Handles a raw incoming socket message, which can be a ping, or an
   * JSON-encoded message batch.
   */
  public async handleData(
    key: SessionKey,
    data: unknown,
    ctx?: C,
    defer: (promise: Promise<void>) => void = () => {
      throw new Error(
        "One of your hook handlers returned a promise, but no side effect collector was provided. " +
          "Pass a `defer` callback to handleData() to collect async side effects."
      );
    }
  ): Promise<void> {
    const text =
      typeof data === "string" ? data : raise("Unsupported message format");

    this.sessions.get(key)?.markActive();
    if (text === "ping") {
      await this.handlePing(key, ctx);
    } else {
      const json = tryParseJson(text);
      const messages = messagesDecoder.decode(json);

      if (!messages.ok) {
        const reason =
          process.env.NODE_ENV !== "production"
            ? formatInline(messages.error)
            : "Invalid message format";

        this.endBrowserSession(
          key,
          CloseCode.INVALID_MESSAGE_FORMAT,
          reason,
          ctx,
          defer
        );
        return;
      }

      // TODO: Decide on these limits later.
      // If qsize is > 0, then it means there is a traffic jam. This shouldn't
      // be a problem for a while, but it grows beyond a certain (soft or hard)
      // limit, we may want to take measures.
      if (this._qsize > 10_000) {
        // Over hard limit
        // TODO: Maybe disconnect this sockets with a 42xx close code? This
        // will make the client back off more aggressively. See
        // https://github.com/liveblocks/liveblocks/blob/223f7ce0d77380fecd3b08ed9454ca8c330bbe16/packages/liveblocks-core/src/types/IWebSocket.ts#L53
      } else if (this._qsize > 5_000) {
        // Over soft limit
        // TODO: Maybe instruct clients to increase their throttle values?
      }

      this._qsize++;

      // Run this.handleMsgs(), but guarded by a mutex lock, ensuring that no
      // two messages will get processed simultaneously. This provides similar
      // concurrency protection as Cloudflare's I/O gates
      try {
        await this.processClientMsg(key, messages.value, ctx);
      } finally {
        this._qsize--;
      }
    }
  }

  /**
   * Processes an incoming batch of 1 or more ClientMsgs on behalf of
   * a (regular user/browser) session.
   *
   * IMPORTANT: Only use this API on "trusted" data!
   * To handle untrusted input data, use `.handleData()` instead.
   *
   * Before calling this API, make sure:
   * 1. The call site is entitled to call this message on behalf of this session; and
   * 2. The ClientMsg payload has been validated to be correct.
   */
  public async processClientMsg(
    key: SessionKey,
    messages: ClientMsg[],
    ctx?: C
  ): Promise<void> {
    const { defer, waitAll } = collectSideEffects();
    await this.mutex.runExclusive(() =>
      this._processClientMsg_withExclusiveAccess(key, messages, ctx, defer)
    );

    // Run all deferred work (like queueing messages, sending notifications,
    // etc) outside of the mutex
    await waitAll();
  }

  /**
   * Processes an incoming batch of 1 or more ClientMsgs on behalf of
   * a BACKEND session.
   *
   * Difference 1: HTTP RESPONSE instead of WEB SOCKET RESPONSE
   * ----------------------------------------------------------
   * For "normal" sessions that have a socket attached, any "responses" (i.e.
   * server messages like acks or fixops) will be sent back through that
   * existing socket connection.
   *
   * The key difference when using this method is that there is no such socket,
   * so any "response" ServerMsgs will get sent back as an HTTP response.
   *
   * Difference 2: No auth check
   * ---------------------------
   * Another key difference is that when processing a backend session, no scope
   * or "isClientMsgAllowed()" checks are performed, because those checks assume
   * a session.
   */
  public async processClientMsgFromBackendSession(
    session: BackendSession,
    messages: ClientMsg[],
    ctx?: C
  ): Promise<void> {
    const { defer, waitAll } = collectSideEffects();
    await this.mutex.runExclusive(() =>
      this._processClientMsgFromBackendSession_withExclusiveAccess(
        session,
        messages,
        ctx,
        defer
      )
    );

    // Run all deferred work (like queueing messages, sending notifications,
    // etc) outside of the mutex
    await waitAll();
  }

  public getSession(
    sessionKey: SessionKey
  ): BrowserSession<SM, CM> | undefined {
    return this.sessions.get(sessionKey);
  }

  public listSessions(): BrowserSession<SM, CM>[] {
    return Array.from(this.sessions.values());
  }

  /**
   * Upsert a leased session. Creates a new session if it doesn't exist (or is expired),
   * or updates an existing session with merged presence.
   */
  public upsertLeasedSession(
    sessionId: string,
    presence: JsonObject,
    ttl: number,
    info: IUserInfo,
    ctx?: C,
    defer: (promise: Promise<void>) => void = () => {
      throw new Error(
        "One of your hook handlers returned a promise, but no side effect collector was provided. " +
          "Pass a `defer` callback to upsertLeasedSession() to collect async side effects."
      );
    }
  ): void {
    const existingSession = this.driver.get_leased_session(sessionId);
    const isExpired =
      existingSession !== undefined && isLeasedSessionExpired(existingSession);

    if (isExpired) {
      this.deleteLeasedSession(existingSession, ctx, defer);
    }

    if (existingSession === undefined || isExpired) {
      // Creating new session (or was expired)
      const actorId = this.getNextActor();
      const now = Date.now();
      const session: LeasedSession = {
        sessionId,
        presence,
        updatedAt: now,
        info,
        ttl,
        actorId,
      };

      this.driver.put_leased_session(session);

      // Broadcast USER_JOINED to all existing sessions
      this.sendToAll(
        {
          type: ServerMsgCode.USER_JOINED,
          actor: actorId,
          id: sessionId,
          info,
          scopes: [],
        },
        ctx,
        defer
      );
      // now send the presence to all sessions
      this.sendToAll(
        {
          type: ServerMsgCode.UPDATE_PRESENCE,
          actor: actorId,
          data: presence,
          targetActor: 1,
        },
        ctx,
        defer
      );
    } else {
      // Updating existing session (and not expired)
      // Merge/patch the presence
      const mergedPresence = {
        ...(existingSession.presence as JsonObject),
        ...presence,
      };
      const updatedSession: LeasedSession = {
        ...existingSession,
        //info, UserInfo is immutable after creation
        presence: mergedPresence,
        updatedAt: Date.now(),
        ttl,
      };

      this.driver.put_leased_session(updatedSession);

      // Broadcast UPDATE_PRESENCE WITHOUT targetActor to all sessions (patch)
      this.sendToAll(
        {
          type: ServerMsgCode.UPDATE_PRESENCE,
          actor: existingSession.actorId,
          data: presence, // Send only the patch, not the full merged presence
          // NO targetActor - this makes it a partial presence patch
        },
        ctx,
        defer
      );
    }
  }

  /**
   * List all server sessions. As a side effect, it will delete expired sessions.
   */
  public listLeasedSessions(
    ctx?: C,
    defer: (promise: Promise<void>) => void = () => {
      throw new Error(
        "One of your hook handlers returned a promise, but no side effect collector was provided. " +
          "Pass a `defer` callback to listLeasedSessions() to collect async side effects."
      );
    }
  ): LeasedSession[] {
    const sessions = this.driver.list_leased_sessions();
    const validSessions: LeasedSession[] = [];
    const toDelete: LeasedSession[] = [];
    for (const [_, session] of sessions) {
      if (isLeasedSessionExpired(session)) {
        toDelete.push(session);
      } else {
        validSessions.push(session);
      }
    }

    for (const session of toDelete) {
      this.deleteLeasedSession(session, ctx, defer);
    }

    return validSessions;
  }

  /**
   * Delete a server session and broadcast USER_LEFT to all sessions.
   */
  public deleteLeasedSession(
    session: LeasedSession,
    ctx?: C,
    defer: (promise: Promise<void>) => void = () => {
      throw new Error(
        "One of your hook handlers returned a promise, but no side effect collector was provided. " +
          "Pass a `defer` callback to deleteLeasedSession() to collect async side effects."
      );
    }
  ): void {
    // Broadcast USER_LEFT to all sessions
    this.sendToAll(
      {
        type: ServerMsgCode.USER_LEFT,
        actor: session.actorId,
      },
      ctx,
      defer
    );
    this.driver.delete_leased_session(session.sessionId);
  }

  /**
   * Delete all server sessions and broadcast USER_LEFT to all sessions.
   */
  public deleteAllLeasedSessions(
    ctx?: C,
    defer: (promise: Promise<void>) => void = () => {
      throw new Error(
        "One of your hook handlers returned a promise, but no side effect collector was provided. " +
          "Pass a `defer` callback to deleteAllLeasedSessions() to collect async side effects."
      );
    }
  ): void {
    const sessions = this.driver.list_leased_sessions();
    for (const [_, session] of sessions) {
      this.deleteLeasedSession(session, ctx, defer);
    }
  }

  // ---------------------------------------------------------------------------
  // Feed APIs
  // ---------------------------------------------------------------------------

  /**
   * List feeds with pagination and filtering.
   */
  public listFeeds(options?: ListFeedsOptions): ListFeedsResult {
    return this.driver.list_feeds(options);
  }

  /**
   * Get a specific feed by feed ID.
   */
  public getFeed(feedId: string): Feed | undefined {
    return this.driver.get_feed(feedId);
  }

  /**
   * Create a new feed.
   * If timestamp is not provided, current server time is used.
   */
  public createFeed(
    feed: Omit<Feed, "createdAt" | "updatedAt"> & { timestamp?: number }
  ): Feed {
    const now = feed.timestamp ?? Date.now();
    const fullFeed: Feed = {
      ...feed,
      createdAt: now,
      updatedAt: now,
    };
    this.driver.create_feed(fullFeed);
    return fullFeed;
  }

  /**
   * Update a feed's metadata.
   */
  public updateFeedMetadata(feedId: string, metadata: Json): void {
    this.driver.update_feed_metadata(feedId, metadata);
  }

  /**
   * Delete a feed.
   */
  public deleteFeed(feedId: string): void {
    this.driver.delete_feed(feedId);
  }

  /**
   * List feed messages for a feed with pagination.
   */
  public listFeedMessages(
    feedId: string,
    options?: ListFeedMessagesOptions
  ): ListFeedMessagesResult {
    return this.driver.list_feed_messages(feedId, options);
  }

  /**
   * Add a message to a feed.
   * If message id is not provided, a unique ID is automatically generated.
   * If timestamp is not provided, current server time is used.
   */
  public addFeedMessage(
    feedId: string,
    message: Omit<FeedMessage, "id" | "createdAt" | "updatedAt"> &
      Partial<Pick<FeedMessage, "id">> & { timestamp?: number }
  ): FeedMessage {
    const now = message.timestamp ?? Date.now();
    const fullMessage: FeedMessage = {
      id: message.id ?? nanoid(),
      createdAt: now,
      updatedAt: now,
      data: message.data,
    };
    this.driver.add_feed_message(feedId, fullMessage);
    return fullMessage;
  }

  /**
   * Update a feed message's data.
   * Returns the updated message.
   */
  public updateFeedMessage(
    feedId: string,
    messageId: string,
    data: Json,
    timestamp?: number
  ): FeedMessage {
    return this.driver.update_feed_message(
      feedId,
      messageId,
      data,
      timestamp ?? Date.now()
    );
  }

  /**
   * Delete a feed message.
   */
  public deleteFeedMessage(feedId: string, messageId: string): void {
    this.driver.delete_feed_message(feedId, messageId);
  }

  /**
   * Sends only those messages that aren't denied for the session. Returns the
   * result of the send, or -1 if there was nothing to send.
   */
  private sendAllowed(
    session: BrowserSession<SM, CM>,
    serverMsg: ServerMsg | readonly ServerMsg[],
    serialized: jstring<ServerMsg>
  ): number {
    const denied = session.deniedMsgTypes;
    if (denied.size === 0) {
      return session.send(serialized);
    }

    const allowed = [serverMsg].flat().filter((msg) => !denied.has(msg.type));
    return allowed.length > 0 ? session.send(allowed) : -1;
  }

  /**
   * Will send the given ServerMsg through all Session, except the Session
   * where the message originates from.
   */
  public sendToOthers(
    sender: SessionKey,
    serverMsg: ServerMsg | readonly ServerMsg[],
    ctx?: C,
    defer: (promise: Promise<void>) => void = () => {
      throw new Error(
        "One of your hook handlers returned a promise, but no side effect collector was provided. " +
          "Pass a `defer` callback to sendToOthers() to collect async side effects."
      );
    }
  ): void {
    const msg = serialize(serverMsg);
    for (const [key, session] of this.otherSessionEntries(sender)) {
      const success = this.sendAllowed(session, serverMsg, msg);
      if (success === 0) {
        // If there is a connection issue, terminate the session at once.
        // Note that in the case of -1 (= back pressure), we don't terminate
        // the connection.
        this.endBrowserSession(
          key,
          CloseCode.KICKED,
          "Closed broken connection",
          ctx,
          defer
        );
      }
    }
  }

  /**
   * Will broadcast the given ServerMsg to all Sessions in the Room.
   */
  public sendToAll(
    serverMsg: ServerMsg | readonly ServerMsg[],
    ctx?: C,
    defer: (promise: Promise<void>) => void = () => {
      throw new Error(
        "One of your hook handlers returned a promise, but no side effect collector was provided. " +
          "Pass a `defer` callback to sendToAll() to collect async side effects."
      );
    }
  ): void {
    const msg = serialize(serverMsg);
    for (const [key, session] of this.sessions) {
      const success = this.sendAllowed(session, serverMsg, msg);
      if (success === 0) {
        // If there is a connection issue, terminate the session at once.
        // Note that in the case of -1 (= back pressure), we don't terminate
        // the connection.
        this.endBrowserSession(
          key,
          CloseCode.KICKED,
          "Closed broken connection",
          ctx,
          defer
        );
      }
    }
  }

  /**
   * Returns a new, unique, actor ID.
   */
  public getNextActor(): ActorID {
    return this.driver.next_actor() as ActorID;
  }

  // ------------------------------------------------------------------------------------
  // Private APIs
  // ------------------------------------------------------------------------------------

  /**
   * Iterates over all *other* Sessions and their session keys.
   */
  private *otherSessionEntries(
    currentKey: SessionKey
  ): Generator<[SessionKey, BrowserSession<SM, CM>]> {
    for (const [key, session] of this.sessions) {
      if (key !== currentKey) {
        yield [key, session];
      }
    }
  }

  /**
   * Iterates over all *other* Sessions.
   */
  private *otherSessions(
    currentKey: SessionKey
  ): Generator<BrowserSession<SM, CM>> {
    for (const [key, session] of this.sessions) {
      if (key !== currentKey) {
        yield session;
      }
    }
  }

  /**
   * @internal
   * Handles an incoming ping, by sending a pong back.
   */
  private async handlePing(sessionKey: SessionKey, ctx?: C): Promise<void> {
    const session = this.sessions.get(sessionKey);
    if (session === undefined) {
      this.#logger
        .withContext({ sessionKey })
        .warn("In handlePing, no such session exists");
      return;
    }

    const sent = session.sendPong();

    // 0 means there was a connection issue
    // -1 means there was back pressure, which is no issue (we'll just count the ping)
    if (sent !== 0) {
      await this.hooks.onDidPong?.(ctx);
    }
  }

  private _processClientMsg_withExclusiveAccess(
    sessionKey: SessionKey,
    messages: ClientMsg[],
    ctx: C | undefined,
    defer: (p: Promise<void>) => void
  ): void {
    const session = this.sessions.get(sessionKey);
    if (!session) {
      this.#logger
        .withContext({ sessionKey })
        .warn("In handleClientMsgs, no such session exists");
      return;
    }

    // Keep two ServerMsg buffers to send at the end:
    // - Messages to fan-out to all *others* (current session not included)
    // - Messages to reply back to the current sender (i.e. acks and rejections)
    const toFanOut: ServerMsg[] = [];
    const toReply: ServerMsg[] = [];
    const replyImmediately = (
      msg: ServerMsg | ServerMsg[] | jstring<ServerMsg>
    ) => void session.send(msg);
    const scheduleFanOut = (msg: ServerMsg) => void toFanOut.push(msg);
    const scheduleReply = (msg: ServerMsg) => void toReply.push(msg);

    for (const msg of messages) {
      let isMsgAllowed = checkPermissions(msg, session.permissions);
      if (isMsgAllowed.allowed) {
        isMsgAllowed = this.hooks.isClientMsgAllowed(msg, session);
      }

      if (isMsgAllowed.allowed) {
        this.handleOne(
          session,
          msg,
          replyImmediately,
          scheduleFanOut,
          scheduleReply,
          ctx,
          defer
        );
      } else {
        if (!session.hasNotifiedClientStorageUpdateError) {
          toReply.push({
            type: ServerMsgCode.REJECT_STORAGE_OP,
            opIds:
              msg.type === ClientMsgCode.UPDATE_STORAGE
                ? msg.ops.map((op) => op.opId)
                : [],
            reason: isMsgAllowed.reason,
          });
          session.setHasNotifiedClientStorageUpdateError();
        }
      }
    }

    if (toFanOut.length > 0) {
      this.sendToOthers(sessionKey, toFanOut, ctx, defer);
    }

    if (toReply.length > 0) {
      session.send(toReply);
    }
  }

  // TODO It's a bit bothering how much duplication there is between this method
  // and the _processClientMsg_withExclusiveAccess version. A better
  // abstraction is needed.
  private _processClientMsgFromBackendSession_withExclusiveAccess(
    session: BackendSession,
    messages: ClientMsg[],
    ctx: C | undefined,
    defer: (p: Promise<void>) => void
  ): void {
    // Keep two ServerMsg buffers to send at the end:
    // - Messages to fan-out to all *others* (current session not included)
    // - Messages to reply back to the current sender (i.e. acks and rejections)
    const toFanOut: ServerMsg[] = [];
    const toReplyImmediately: ServerMsg[] = [];
    const toReplyAfter: ServerMsg[] = [];

    const replyImmediately = (
      msg: ServerMsg | ServerMsg[] | jstring<ServerMsg>
    ) => {
      if (typeof msg === "string") {
        // Pre-serialized payload: flush any pending typed messages first so
        // wire order matches call order, then send the raw string directly.
        if (toReplyImmediately.length > 0) {
          session.send(toReplyImmediately);
          toReplyImmediately.length = 0;
        }
        session.send(msg);
      } else if (Array.isArray(msg)) {
        for (const m of msg) {
          toReplyImmediately.push(m);
        }
      } else {
        toReplyImmediately.push(msg);
      }
    };
    const scheduleFanOut = (msg: ServerMsg) => void toFanOut.push(msg);
    const scheduleReply = (msg: ServerMsg) => void toReplyAfter.push(msg);

    for (const msg of messages) {
      this.handleOne(
        session,
        msg,
        replyImmediately,
        scheduleFanOut,
        scheduleReply,
        ctx,
        defer
      );
    }

    if (toReplyImmediately.length > 0) {
      session.send(toReplyImmediately);
      toReplyImmediately.length = 0;
    }

    if (toFanOut.length > 0) {
      this.sendToOthers("(transient)" as SessionKey, toFanOut, ctx, defer);
      toFanOut.length = 0;
    }

    if (toReplyAfter.length > 0) {
      session.send(toReplyAfter);
      toReplyAfter.length = 0;
    }
  }

  private handleOne(
    session: BrowserSession<SM, CM>,
    msg: ClientMsg,
    replyImmediately: (
      msg: ServerMsg | ServerMsg[] | jstring<ServerMsg>
    ) => void,
    scheduleFanOut: (msg: ServerMsg) => void,
    scheduleReply: (msg: ServerMsg) => void,
    ctx: C | undefined,
    defer: (p: Promise<void>) => void
  ): void {
    if (!this.mutex.isLocked()) {
      throw new Error("Handling messages requires exclusive access");
    }

    switch (msg.type) {
      case ClientMsgCode.UPDATE_PRESENCE: {
        // YYY Maybe consider calling session.sendToOthers() directly here instead of queueing for fan-out?
        scheduleFanOut({
          type: ServerMsgCode.UPDATE_PRESENCE,
          actor: session.actor,
          data: msg.data,
          targetActor: msg.targetActor,
        });
        break;
      }

      case ClientMsgCode.BROADCAST_EVENT: {
        // YYY Maybe consider calling session.sendToOthers() directly here instead of queueing for fan-out?
        scheduleFanOut({
          type: ServerMsgCode.BROADCASTED_EVENT,
          actor: session.actor,
          event: msg.event,
        });
        break;
      }

      case ClientMsgCode.FETCH_STORAGE: {
        if (session.version >= ProtocolVersion.V8) {
          //
          // Turn storage nodes into WebSocket messages. They get chunked so
          // that each individual WebSocket message won't be too big, but the
          // total number of WebSocket messages needed is kept in check.
          //
          // NOTE: We use iter_nodes_optimized() here to avoid the JS overhead
          // of parsing, mutating, serializing, and measuring each individual
          // node, which can add up in large documents.
          //
          const rawStream = this.storage.driver.iter_nodes_optimized();
          for (const chunk of groupNodesForWebSocketMessages(rawStream)) {
            const frame =
              `{"type":${ServerMsgCode.STORAGE_CHUNK},"nodes":[${chunk.join(",")}]}` as jstring<ServerMsg>;
            replyImmediately(frame);
          }
          replyImmediately({ type: ServerMsgCode.STORAGE_STREAM_END });
        } else {
          replyImmediately({
            type: ServerMsgCode.STORAGE_STATE_V7,
            items: Array.from(this.storage.driver.iter_nodes()),
          });
        }
        break;
      }

      case ClientMsgCode.UPDATE_STORAGE: {
        // Bump storage version to indicate data will get mutated
        // A driver can use this information to implement copy-on-write
        // semantics to provide snapshot isolation.
        this.driver.bump_storage_version?.();

        const result = this.storage.applyOps(msg.ops, {
          includeTextHistory: msg.includeTextHistory,
        });

        const opsToForward: ServerWireOp[] = result.flatMap((r) =>
          r.action === "accepted" ? [r.op] : []
        );

        const opsToSendBack: ServerWireOp[] = result.flatMap(
          (r): ServerWireOp[] => {
            switch (r.action) {
              case "ignored":
                // HACK! We send a cleverly composed message, that will act
                // as an acknowledgement to all old clients out there in
                // the wild.
                return r.ignoredOpId !== undefined
                  ? [ackIgnoredOp(r.ignoredOpId)]
                  : [];

              case "rectified":
                // The op was already applied earlier; re-acknowledge it with
                // its stored, authoritative fields and optional correction.
                return r.fix !== undefined ? [r.ackOp, r.fix] : [r.ackOp];

              case "accepted":
                return r.fix !== undefined ? [r.fix] : [];

              case "rejected":
                return [];

              // istanbul ignore next
              default:
                return assertNever(r, "Unhandled case");
            }
          }
        );

        if (opsToForward.length > 0) {
          scheduleFanOut({
            type: ServerMsgCode.UPDATE_STORAGE,
            ops: opsToForward.map(toBroadcastOp),
          });
          scheduleReply({
            type: ServerMsgCode.UPDATE_STORAGE,
            ops: opsToForward,
          });
        }

        if (opsToSendBack.length > 0) {
          replyImmediately({
            type: ServerMsgCode.UPDATE_STORAGE,
            ops: opsToSendBack,
          });
        }

        for (const rejected of result.filter((r) => r.action === "rejected")) {
          replyImmediately({
            type: ServerMsgCode.REJECT_STORAGE_OP,
            opIds: rejected.opIds,
            reason: rejected.reason,
          });
        }

        if (opsToForward.length > 0) {
          // NOTE! These are being called after *every* handleOne() call
          // currently. Should we not just call these once at the end of
          // handleClientMsgs()?
          const p$ = this.hooks.postClientMsgStorageDidUpdate?.(ctx, session);
          if (p$) defer(p$);
        }
        break;
      }

      case ClientMsgCode.FETCH_YDOC: {
        const vector = msg.vector;
        const guid = msg.guid as Guid | undefined;
        const isV2 = msg.v2;
        const update = this.yjsStorage.getYDocUpdate(
          this.#logger,
          vector,
          guid,
          isV2
        );
        const stateVector = this.yjsStorage.getYStateVector(this.#logger, guid);
        const snapshotHash = this.yjsStorage.getSnapshotHash(this.#logger, {
          guid,
          isV2,
        });

        if (update !== null && snapshotHash !== null) {
          replyImmediately({
            type: ServerMsgCode.UPDATE_YDOC,
            update,
            isSync: true, // this is no longer used by the client, instead we use the presence of stateVector
            stateVector,
            guid,
            v2: isV2,
            remoteSnapshotHash: snapshotHash,
          });
        }
        break;
      }

      case ClientMsgCode.UPDATE_YDOC: {
        const update = msg.update;
        const guid = msg.guid as Guid | undefined;
        const isV2 = msg.v2;
        const [result, error] = tryCatch(() =>
          this.yjsStorage.addYDocUpdate(this.#logger, update, guid, isV2)
        );

        if (error)
          // Ignore any errors
          break;

        this.sendToAll(
          {
            type: ServerMsgCode.UPDATE_YDOC,
            update,
            guid,
            isSync: false,
            stateVector: null,
            v2: isV2,
            remoteSnapshotHash: result.snapshotHash,
          },
          ctx,
          defer
        );
        if (result.isUpdated) {
          const p$ = this.hooks.postClientMsgYdocDidUpdate?.(ctx, session);
          if (p$) defer(p$);
        }

        break;
      }

      // Feed messages
      case FeedMsgCode.FETCH_FEEDS: {
        const fetchMsg = msg;
        const [result, err] = tryCatch(() =>
          this.listFeeds({
            cursor: fetchMsg.cursor,
            since: fetchMsg.since,
            limit: fetchMsg.limit,
            metadata: fetchMsg.metadata,
          })
        );
        if (err) {
          replyImmediately(feedFailureServerMsg(fetchMsg.requestId, err));
          break;
        }
        replyImmediately({
          type: FeedMsgCode.FEEDS_LIST,
          requestId: fetchMsg.requestId,
          feeds: result.feeds,
          nextCursor: result.nextCursor,
        });
        break;
      }

      case FeedMsgCode.FETCH_FEED_MESSAGES: {
        const fetchMsg = msg;
        const [result, err] = tryCatch(() =>
          this.listFeedMessages(fetchMsg.feedId, {
            cursor: fetchMsg.cursor,
            since: fetchMsg.since,
            limit: fetchMsg.limit,
          })
        );
        if (err) {
          replyImmediately(feedFailureServerMsg(fetchMsg.requestId, err));
          break;
        }
        replyImmediately({
          type: FeedMsgCode.FEED_MESSAGES_LIST,
          requestId: fetchMsg.requestId,
          feedId: fetchMsg.feedId,
          messages: result.messages,
          nextCursor: result.nextCursor,
        });
        break;
      }

      case FeedMsgCode.ADD_FEED: {
        const addMsg = msg;
        const [feed, err] = tryCatch(() =>
          this.createFeed({
            feedId: addMsg.feedId,
            metadata: (addMsg.metadata as Json) ?? {},
          })
        );
        if (err) {
          replyImmediately(feedFailureServerMsg(addMsg.requestId, err));
          break;
        }
        const feedsMsg = {
          type: FeedMsgCode.FEEDS_ADDED,
          feeds: [feed],
        };
        replyImmediately(feedsMsg);
        scheduleFanOut(feedsMsg);
        break;
      }

      case FeedMsgCode.UPDATE_FEED: {
        const updateMsg = msg;
        const [, metaErr] = tryCatch(() =>
          this.updateFeedMetadata(updateMsg.feedId, updateMsg.metadata as Json)
        );
        if (metaErr) {
          replyImmediately(feedFailureServerMsg(updateMsg.requestId, metaErr));
          break;
        }
        const feed = this.getFeed(updateMsg.feedId);
        if (!feed) {
          replyImmediately(
            feedRequestFailed(
              updateMsg.requestId,
              FeedRequestErrorCode.FEED_NOT_FOUND
            )
          );
          break;
        }
        const feedsMsg = {
          type: FeedMsgCode.FEEDS_UPDATED,
          feeds: [feed],
        };
        replyImmediately(feedsMsg);
        scheduleFanOut(feedsMsg);
        break;
      }

      case FeedMsgCode.DELETE_FEED: {
        const deleteMsg = msg;
        const [, err] = tryCatch(() => this.deleteFeed(deleteMsg.feedId));
        if (err) {
          replyImmediately(feedFailureServerMsg(deleteMsg.requestId, err));
          break;
        }
        const feedDeletedMsg = {
          type: FeedMsgCode.FEED_DELETED,
          feedId: deleteMsg.feedId,
        };
        replyImmediately(feedDeletedMsg);
        scheduleFanOut(feedDeletedMsg);
        break;
      }

      case FeedMsgCode.ADD_FEED_MESSAGE: {
        const addMsg = msg;
        const [message, err] = tryCatch(() =>
          this.addFeedMessage(addMsg.feedId, {
            data: addMsg.data as Json,
            id: addMsg.id,
          })
        );
        if (err) {
          replyImmediately(feedFailureServerMsg(addMsg.requestId, err));
          break;
        }
        const feedMessagesMsg = {
          type: FeedMsgCode.FEED_MESSAGES_ADDED,
          feedId: addMsg.feedId,
          messages: [message],
        };
        replyImmediately(feedMessagesMsg);
        scheduleFanOut(feedMessagesMsg);
        break;
      }

      case FeedMsgCode.UPDATE_FEED_MESSAGE: {
        const updateMsg = msg;
        const [message, err] = tryCatch(() =>
          this.updateFeedMessage(
            updateMsg.feedId,
            updateMsg.messageId,
            updateMsg.data as Json
          )
        );
        if (err) {
          replyImmediately(feedFailureServerMsg(updateMsg.requestId, err));
          break;
        }
        const feedMessagesMsg = {
          type: FeedMsgCode.FEED_MESSAGES_UPDATED,
          feedId: updateMsg.feedId,
          messages: [message],
        };
        replyImmediately(feedMessagesMsg);
        scheduleFanOut(feedMessagesMsg);
        break;
      }

      case FeedMsgCode.DELETE_FEED_MESSAGE: {
        const deleteMsg = msg;
        const [, err] = tryCatch(() =>
          this.deleteFeedMessage(deleteMsg.feedId, deleteMsg.messageId)
        );
        if (err) {
          replyImmediately(feedFailureServerMsg(deleteMsg.requestId, err));
          break;
        }
        const feedMessagesMsg = {
          type: FeedMsgCode.FEED_MESSAGES_DELETED,
          feedId: deleteMsg.feedId,
          messageIds: [deleteMsg.messageId],
        };
        replyImmediately(feedMessagesMsg);
        scheduleFanOut(feedMessagesMsg);
        break;
      }

      default: {
        try {
          return assertNever(msg, "Unrecognized client msg");
        } catch {
          // Ignore
        }
      }
    }
  }
}

export { serialize as serializeServerMsg };
