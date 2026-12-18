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

import type { Json, JsonObject, SerializedCrdt } from "@liveblocks/core";
import {
  ClientMsgCode,
  CrdtType,
  OpCode,
  Promise_withResolvers,
  ServerMsgCode,
} from "@liveblocks/core";
import { E_ALREADY_LOCKED } from "async-mutex";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";

import { makeNewInMemoryDriver } from "~/plugins/InMemoryDriver";
import { FeedMsgCode } from "~/protocol";
import type { ActorID } from "~/Room";
import { Room } from "~/Room";

class MockServerWebSocket {
  send(_data: string): number {
    // Mock implementation
    return _data.length;
  }
  close() {
    // Mock implementation
  }
}

function setupStorage(initial?: { actorId: number }) {
  return makeNewInMemoryDriver({ initialActor: initial?.actorId });
}

/**
 * This helper exists because
 *
 *     await expect(promise).rejects.toThrow()
 *
 * is not yet implemented in Bun test yet. It's on the roadmap, though, so
 * maybe later we can remove this and replace it.
 */
async function expectToThrow(
  fn: () => Promise<unknown>,
  msg?: RegExp | string
) {
  let error: unknown = "Did not error";
  try {
    await fn();
  } catch (e: unknown) {
    error = e;
  }
  expect(error).toBeInstanceOf(Error);
  if (msg) {
    expect((error as Error).message).toMatch(msg);
  }
}

describe("room", () => {
  test("basic", () => {
    const room = new Room("my-room");
    expect(room.meta).toEqual("my-room");
  });

  test("arbitrary metadata can be attached", () => {
    {
      const room = new Room({ roomId: "my-room" });
      expect(room.meta.roomId).toEqual("my-room");
    }

    {
      const room = new Room(null);
      expect(room.meta).toBeNull();
    }

    {
      const ctx = { x: 42 };
      const room = new Room(ctx);
      expect(room.meta).toBe(ctx);
    }
  });

  // YYY Ideally, this test would be possible to re-enable
  test.skip('room will throw "no such session" errors when used before the session is started', async () => {
    const room = new Room("my-room");
    const ticket = room.createTicket();
    const key = ticket.sessionKey;

    // Errors will happen if used before .startBrowserSession() is used
    await expectToThrow(() => room.handleData(key, "ping"), "No such session");
    await expectToThrow(() => room.handleData(key, "[]"), "No such session");
  });

  test("starting multiple sessions", () => {
    const room = new Room("my-room");
    const ticket1 = room.createTicket();
    const ticket2 = room.createTicket();
    const ticket3 = room.createTicket();
    const ticket4 = room.createTicket();
    const ticket5 = room.createTicket();
    room.startBrowserSession(ticket1, new MockServerWebSocket());
    room.startBrowserSession(ticket2, new MockServerWebSocket());
    room.startBrowserSession(ticket3, new MockServerWebSocket());
    room.startBrowserSession(ticket4, new MockServerWebSocket());
    room.startBrowserSession(ticket5, new MockServerWebSocket());
    expect(room.numSessions).toEqual(5);
  });

  test("starting a second session for an actor kicks the first one", () => {
    const room = new Room("my-room");
    const ticket1 = room.createTicket({ actor: 13 as ActorID });
    const ticket2 = room.createTicket();
    const ticket3 = room.createTicket({ actor: 13 as ActorID });
    expect(room.numSessions).toEqual(0);
    room.startBrowserSession(ticket1, new MockServerWebSocket());
    expect(room.numSessions).toEqual(1);
    room.startBrowserSession(ticket2, new MockServerWebSocket());
    expect(room.numSessions).toEqual(2);
    room.startBrowserSession(ticket3, new MockServerWebSocket());
    expect(room.numSessions).toEqual(2); // Session 1 will have been kicked!
  });

  test("enter + leave", () => {
    const room = new Room("my-room");
    const ticket = room.createTicket();
    room.startBrowserSession(ticket, new MockServerWebSocket());
    room.endBrowserSession(ticket.sessionKey, 1001, "bleh");
  });

  test.each([undefined, true] as const)(
    "LiveText history is delivered only when requested and only to its sender (includeTextHistory: %s)",
    async (includeTextHistory) => {
      const storage = makeNewInMemoryDriver({
        initialNodes: [
          ["root", { type: CrdtType.OBJECT, data: {} }],
          [
            "0:1",
            {
              type: CrdtType.TEXT,
              parentId: "root",
              parentKey: "text",
              data: [["Hello"]],
              version: 0,
            },
          ],
        ],
      });
      const room = new Room("replay", { storage });
      const sender = room.createTicket();
      const remote = room.createTicket();
      const senderSocket = new MockServerWebSocket();
      const remoteSocket = new MockServerWebSocket();
      const senderMessages = vi.spyOn(senderSocket, "send");
      const remoteMessages = vi.spyOn(remoteSocket, "send");
      room.startBrowserSession(sender, senderSocket);
      room.startBrowserSession(remote, remoteSocket);

      await room.handleData(
        remote.sessionKey,
        JSON.stringify([
          {
            type: ClientMsgCode.UPDATE_STORAGE,
            ops: [
              {
                type: OpCode.UPDATE_TEXT,
                id: "0:1",
                opId: "remote",
                baseVersion: 0,
                ops: [{ type: "insert", index: 0, text: "A" }],
              },
            ],
          },
        ])
      );
      senderMessages.mockClear();
      remoteMessages.mockClear();

      const replay = {
        type: ClientMsgCode.UPDATE_STORAGE,
        includeTextHistory,
        ops: [
          {
            type: OpCode.UPDATE_TEXT,
            id: "0:1",
            opId: "original",
            baseVersion: 0,
            ops: [{ type: "delete", index: 0, length: 2 }],
          },
        ],
      };
      await room.handleData(sender.sessionKey, JSON.stringify([replay]));

      const accepted = {
        type: OpCode.UPDATE_TEXT,
        id: "0:1",
        baseVersion: 1,
        version: 2,
        ops: [{ type: "delete", index: 1, length: 2 }],
      };
      expect(
        remoteMessages.mock.calls.flatMap(([data]) => {
          const messages: unknown = JSON.parse(data);
          return messages;
        })
      ).toEqual([{ type: ServerMsgCode.UPDATE_STORAGE, ops: [accepted] }]);
      expect(
        senderMessages.mock.calls.flatMap(([data]) => {
          const messages: unknown = JSON.parse(data);
          return messages;
        })
      ).toEqual([
        {
          type: ServerMsgCode.UPDATE_STORAGE,
          ops: [
            {
              ...accepted,
              opId: "original",
              ...(includeTextHistory
                ? {
                    history: [
                      {
                        version: 1,
                        ops: [{ type: "insert", index: 0, text: "A" }],
                      },
                    ],
                  }
                : {}),
            },
          ],
        },
      ]);

      senderMessages.mockClear();
      remoteMessages.mockClear();
      await room.handleData(sender.sessionKey, JSON.stringify([replay]));
      expect(remoteMessages.mock.calls).toEqual([]);
      expect(
        senderMessages.mock.calls.flatMap(([data]) => {
          const messages: unknown = JSON.parse(data);
          return messages;
        })
      ).toEqual([
        {
          type: ServerMsgCode.UPDATE_STORAGE,
          ops: [
            {
              ...accepted,
              opId: "original",
              ...(includeTextHistory
                ? {
                    history: [
                      {
                        version: 1,
                        ops: [{ type: "insert", index: 0, text: "A" }],
                      },
                      { version: 2, ops: accepted.ops },
                    ],
                  }
                : {}),
            },
          ],
        },
      ]);
      expect(storage.get_node("0:1")).toMatchObject({
        data: [["Allo"]],
        version: 2,
      });
    }
  );

  test("reconciles each text node from its own base version in a mixed storage batch", async () => {
    const storage = makeNewInMemoryDriver({
      initialNodes: [
        ["root", { type: CrdtType.OBJECT, data: {} }],
        [
          "0:1",
          {
            type: CrdtType.TEXT,
            parentId: "root",
            parentKey: "title",
            data: [["Hello"]],
            version: 0,
          },
        ],
        [
          "0:2",
          {
            type: CrdtType.TEXT,
            parentId: "root",
            parentKey: "body",
            data: [["World"]],
            version: 4,
          },
        ],
      ],
    });
    const room = new Room("reconcile-mixed-batch", { storage });
    const sender = room.createTicket();
    const socket = new MockServerWebSocket();
    const messages = vi.spyOn(socket, "send");
    room.startBrowserSession(sender, socket);

    await room.handleData(
      sender.sessionKey,
      JSON.stringify([
        {
          type: ClientMsgCode.UPDATE_STORAGE,
          ops: [
            {
              type: OpCode.UPDATE_TEXT,
              id: "0:1",
              opId: "title:remote",
              baseVersion: 0,
              ops: [{ type: "insert", index: 0, text: "A" }],
            },
            {
              type: OpCode.UPDATE_TEXT,
              id: "0:2",
              opId: "body:remote",
              baseVersion: 4,
              ops: [{ type: "insert", index: 5, text: "!" }],
            },
          ],
        },
      ])
    );
    messages.mockClear();

    const objectOp = {
      type: OpCode.UPDATE_OBJECT,
      id: "root",
      opId: "object:local",
      data: { status: "edited" },
    };
    await room.handleData(
      sender.sessionKey,
      JSON.stringify([
        {
          type: ClientMsgCode.UPDATE_STORAGE,
          includeTextHistory: true,
          ops: [
            objectOp,
            {
              type: OpCode.UPDATE_TEXT,
              id: "0:1",
              opId: "title:local",
              baseVersion: 0,
              ops: [{ type: "insert", index: 5, text: "?" }],
            },
            {
              type: OpCode.UPDATE_TEXT,
              id: "0:2",
              opId: "body:local",
              baseVersion: 4,
              ops: [{ type: "insert", index: 0, text: "B" }],
            },
          ],
        },
      ])
    );

    expect(
      messages.mock.calls.flatMap(([data]) => {
        const messages: unknown = JSON.parse(data);
        return messages;
      })
    ).toEqual([
      {
        type: ServerMsgCode.UPDATE_STORAGE,
        ops: [
          objectOp,
          {
            type: OpCode.UPDATE_TEXT,
            id: "0:1",
            opId: "title:local",
            baseVersion: 1,
            version: 2,
            ops: [{ type: "insert", index: 6, text: "?" }],
            history: [
              { version: 1, ops: [{ type: "insert", index: 0, text: "A" }] },
            ],
          },
          {
            type: OpCode.UPDATE_TEXT,
            id: "0:2",
            opId: "body:local",
            baseVersion: 5,
            version: 6,
            ops: [{ type: "insert", index: 0, text: "B" }],
            history: [
              { version: 5, ops: [{ type: "insert", index: 5, text: "!" }] },
            ],
          },
        ],
      },
    ]);
  });
});

describe("fetching storage", () => {
  test("escapes characters above U+00FF so storage frames stay one-byte", async () => {
    const storage = makeNewInMemoryDriver({
      initialNodes: [
        ["root", { type: CrdtType.OBJECT, data: { title: "Café ’quote’ 🎉" } }],
        [
          "0:1",
          {
            type: CrdtType.OBJECT,
            parentId: "root",
            parentKey: "日本",
            data: { plain: "ascii only" },
          },
        ],
      ],
    });
    const room = new Room("fetch-storage-escaping", { storage });
    const ticket = room.createTicket();
    const socket = new MockServerWebSocket();
    const send = vi.spyOn(socket, "send");
    room.startBrowserSession(ticket, socket);
    send.mockClear();

    await room.handleData(
      ticket.sessionKey,
      JSON.stringify([{ type: ClientMsgCode.FETCH_STORAGE }])
    );

    const frames = send.mock.calls.map(([data]) => data);
    expect(frames.length).toBe(2);
    const [chunk, end] = frames;

    // Characters above U+00FF get escaped, Latin-1 ones (é) are left as-is
    expect(chunk).toBe(
      String.raw`{"type":210,"nodes":[["root",{"title":"Café \u2019quote\u2019 \ud83c\udf89"}],["0:1",0,"root","\u65e5\u672c",{"plain":"ascii only"}]]}`
    );

    // Clients still parse the exact same values
    expect(JSON.parse(chunk!)).toEqual({
      type: ServerMsgCode.STORAGE_CHUNK,
      nodes: [
        ["root", { title: "Café ’quote’ 🎉" }],
        ["0:1", CrdtType.OBJECT, "root", "日本", { plain: "ascii only" }],
      ],
    });
    expect(JSON.parse(end!)).toEqual({
      type: ServerMsgCode.STORAGE_STREAM_END,
    });
  });

  async function fetchStorageFrames(
    initialNodes: [string, SerializedCrdt][]
  ): Promise<string[]> {
    const storage = makeNewInMemoryDriver({ initialNodes });
    const room = new Room("fetch-storage-frames", { storage });
    const ticket = room.createTicket();
    const socket = new MockServerWebSocket();
    const send = vi.spyOn(socket, "send");
    room.startBrowserSession(ticket, socket);
    send.mockClear();

    await room.handleData(
      ticket.sessionKey,
      JSON.stringify([{ type: ClientMsgCode.FETCH_STORAGE }])
    );
    return send.mock.calls.map(([data]) => data);
  }

  test("sends a frame that's mostly above U+00FF as-is, since escaping would make it bigger", async () => {
    const [chunk] = await fetchStorageFrames([
      ["root", { type: CrdtType.OBJECT, data: {} }],
      [
        "0:1",
        {
          type: CrdtType.OBJECT,
          parentId: "root",
          parentKey: "note",
          data: {
            text: "これは会議のメモです。明日の予定を確認してください。",
          },
        },
      ],
      [
        "0:2",
        {
          type: CrdtType.OBJECT,
          parentId: "root",
          parentKey: "other",
          data: { text: "It’s short" },
        },
      ],
    ]);

    // Not even the ’ in the other node gets escaped: the frame is two-byte
    // anyway
    expect(chunk).toBe(
      String.raw`{"type":210,"nodes":[["root",{}],["0:1",0,"root","note",{"text":"これは会議のメモです。明日の予定を確認してください。"}],["0:2",0,"root","other",{"text":"It’s short"}]]}`
    );
  });

  test("escapes all nodes in a frame that's mostly below U+0100, even ones that are mostly above it", async () => {
    const [chunk] = await fetchStorageFrames([
      [
        "root",
        {
          type: CrdtType.OBJECT,
          data: {
            text: "This frame is mostly made of plain English text, so escaping the few characters above U+00FF in it makes the frame smaller.",
          },
        },
      ],
      [
        "0:1",
        {
          type: CrdtType.OBJECT,
          parentId: "root",
          parentKey: "note",
          data: { text: "日本語" },
        },
      ],
    ]);

    expect(chunk).toBe(
      String.raw`{"type":210,"nodes":[["root",{"text":"This frame is mostly made of plain English text, so escaping the few characters above U+00FF in it makes the frame smaller."}],["0:1",0,"root","note",{"text":"\u65e5\u672c\u8a9e"}]]}`
    );
  });

  test("sends large storage in frames of at most 1 MB", async () => {
    // 6,000 nodes of ~1 KB each, so ~6 MB of storage in total
    const filler = "x".repeat(1000);
    const children: [string, SerializedCrdt][] = Array.from(
      { length: 6000 },
      (_, i) => [
        `0:${i + 1}`,
        {
          type: CrdtType.OBJECT,
          parentId: "root",
          parentKey: `key${i}`,
          data: { filler },
        },
      ]
    );
    const frames = await fetchStorageFrames([
      ["root", { type: CrdtType.OBJECT, data: {} }],
      ...children,
    ]);

    const chunks = frames.slice(0, -1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(1024 * 1024 + 100);
    }

    // Every node still arrives exactly once
    const nodeIds = chunks.flatMap((chunk) =>
      (JSON.parse(chunk) as { nodes: [string, ...unknown[]][] }).nodes.map(
        ([id]) => id
      )
    );
    expect(nodeIds.length).toBe(6001);
    expect(new Set(nodeIds).size).toBe(6001);
    expect(JSON.parse(frames[frames.length - 1]!)).toEqual({
      type: ServerMsgCode.STORAGE_STREAM_END,
    });
  });
});

describe("maintenance mode", () => {
  test("isInMaintenance is false by default", () => {
    const room = new Room("test-room");
    expect(room.isInMaintenance).toBe(false);
  });

  test("isInMaintenance is true while callback is running", async () => {
    const room = new Room("test-room");

    await room.runInMaintenanceMode(() => {
      expect(room.isInMaintenance).toBe(true);
      return Promise.resolve();
    });

    expect(room.isInMaintenance).toBe(false);
  });

  test("isInMaintenance is true while callback is running (even if it throws)", async () => {
    const room = new Room("test-room");

    try {
      // eslint-disable-next-line @typescript-eslint/require-await
      await room.runInMaintenanceMode(async () => {
        expect(room.isInMaintenance).toBe(true);
        throw new Error("boom");
      });
    } catch {
      // Swallow
    }

    expect(room.isInMaintenance).toBe(false);
  });

  test("runInMaintenanceMode propagates callback errors", async () => {
    const room = new Room("test-room");

    await expect(
      // eslint-disable-next-line @typescript-eslint/require-await
      room.runInMaintenanceMode(async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
  });

  test("runInMaintenanceMode returns the callback result", async () => {
    const room = new Room("test-room");
    const result = await room.runInMaintenanceMode(() => Promise.resolve(42));
    expect(result).toBe(42);
  });

  test("concurrent runInMaintenanceMode throws E_ALREADY_LOCKED", async () => {
    const room = new Room("test-room");

    const ready = Promise_withResolvers<void>();
    const first = Promise_withResolvers<void>();

    const second = room.runInMaintenanceMode(async () => {
      ready.resolve(); // Signal that we're inside maintenance mode
      await first.promise; // Wait until the test says we can finish
      return "done";
    });

    expect(room.isInMaintenance).toBe(true);
    await ready.promise;
    expect(room.isInMaintenance).toBe(true);

    // Second attempt should throw immediately
    await expect(
      room.runInMaintenanceMode(() => Promise.resolve("nope"))
    ).rejects.toBe(E_ALREADY_LOCKED);

    first.resolve();
    expect(await second).toBe("done");
    expect(room.isInMaintenance).toBe(false);
  });

  test("runInMaintenanceMode releases mutex on callback error", async () => {
    const room = new Room("test-room");
    const err = new Error("boom");

    await expect(
      // eslint-disable-next-line @typescript-eslint/require-await
      room.runInMaintenanceMode(async () => {
        throw err;
      })
    ).rejects.toBe(err);

    // Mutex should be released even after an error
    expect(room.isInMaintenance).toBe(false);
  });
});

describe("room (w/ last actor ID)", () => {
  test("many simultaneous calls will all get a unique actor (with specific start)", () => {
    const storage = setupStorage({ actorId: 7 });
    const room = new Room("my-room", { storage });

    // Create 1000 tickets
    const actors = new Set(
      Array.from({ length: 1000 })
        .map(() => room.createTicket())
        .map((t) => t.actor)
    );

    // The set contains 1000 unique elements
    expect(actors.size).toEqual(1000);

    // And all 1000 values are between 8 <= actor <= 1007
    for (const actor of actors) {
      expect(actor).toBeGreaterThanOrEqual(8);
      expect(1007).toBeGreaterThanOrEqual(actor);
      //
      // NOTE: I would write this check as follows...
      //
      //    expect(actor).toBeLessThanOrEqual(1007);
      //
      // ...but https://github.com/oven-sh/bun/issues/6754 😬
      //
    }
  });
});

describe("session scopes", () => {
  function setupRoom(
    isClientMsgAllowed?: () =>
      | { allowed: true }
      | { allowed: false; reason: string }
  ) {
    const storage = makeNewInMemoryDriver({
      initialNodes: [
        ["root", { type: CrdtType.OBJECT, data: { a: "original" } }],
      ],
    });
    return new Room("my-room", { storage, hooks: { isClientMsgAllowed } });
  }

  function connect(room: Room<string, unknown, JsonObject>, scopes: string[]) {
    const ticket = room.createTicket({ scopes });
    const socket = new MockServerWebSocket();
    const spy = vi.spyOn(socket, "send");
    room.startBrowserSession(ticket, socket);
    return {
      send: (...msgs: Json[]) =>
        room.handleData(ticket.sessionKey, JSON.stringify(msgs)),
      /** Returns all messages received since the last call */
      receive: () => {
        const msgs = spy.mock.calls.flatMap(
          ([data]) => JSON.parse(data) as { type: number } | { type: number }[]
        );
        spy.mockClear();
        return msgs;
      },
    };
  }

  function updateStorage(value: string) {
    return {
      type: ClientMsgCode.UPDATE_STORAGE,
      ops: [
        {
          type: OpCode.UPDATE_OBJECT,
          id: "root",
          opId: "op1",
          data: { a: value },
        },
      ],
    };
  }

  function updateYdoc(text: string) {
    const doc = new Y.Doc();
    doc.getText("text").insert(0, text);
    const update = Y.encodeStateAsUpdate(doc);
    return {
      type: ClientMsgCode.UPDATE_YDOC,
      update: Buffer.from(update).toString("base64"),
    };
  }

  test.each([
    { scopes: ["*:write"] },
    { scopes: ["room:write"] },
    { scopes: ["*:read", "storage:write"] },
  ])("can write Storage and Yjs with $scopes", async ({ scopes }) => {
    const room = setupRoom();
    const other = connect(room, ["*:write"]);
    const client = connect(room, scopes);
    other.receive();

    await client.send(updateStorage("changed"));
    await client.send(updateYdoc("hi"));

    expect(room.driver.get_node("root")).toEqual({
      type: CrdtType.OBJECT,
      data: { a: "changed" },
    });
    expect(other.receive().map((msg) => msg.type)).toEqual([
      ServerMsgCode.UPDATE_STORAGE,
      ServerMsgCode.UPDATE_YDOC,
    ]);
  });

  test.each([
    { scopes: ["*:read"] },
    { scopes: ["room:read"] },
    { scopes: ["*:read", "storage:none"] },
    { scopes: ["*:read", "feeds:write"] },
    { scopes: ["*:write", "storage:read"] },
    { scopes: ["*:write", "storage:none"] },
  ])("cannot write Storage or Yjs with $scopes", async ({ scopes }) => {
    const room = setupRoom();
    const other = connect(room, ["*:write"]);
    const client = connect(room, scopes);
    other.receive();
    client.receive();

    await client.send(updateStorage("changed"));
    await client.send(updateYdoc("hi"));

    expect(room.driver.get_node("root")).toEqual({
      type: CrdtType.OBJECT,
      data: { a: "original" },
    });
    expect(other.receive()).toEqual([]);
    expect(client.receive()).toEqual([
      {
        type: ServerMsgCode.REJECT_STORAGE_OP,
        opIds: ["op1"],
        reason: "Missing write permission",
      },
    ]);
  });

  test.each([
    { scopes: ["*:read"] },
    { scopes: ["room:read"] },
    { scopes: ["*:write", "storage:read"] },
    { scopes: ["*:read", "feeds:none"] },
  ])("can fetch Storage and Yjs with $scopes", async ({ scopes }) => {
    const room = setupRoom();
    await connect(room, ["*:write"]).send(updateYdoc("hi"));
    const client = connect(room, scopes);
    client.receive();

    await client.send({ type: ClientMsgCode.FETCH_STORAGE });
    await client.send({ type: ClientMsgCode.FETCH_YDOC, vector: "" });

    expect(client.receive().map((msg) => msg.type)).toEqual([
      ServerMsgCode.STORAGE_CHUNK,
      ServerMsgCode.STORAGE_STREAM_END,
      ServerMsgCode.UPDATE_YDOC,
    ]);
  });

  test.each([
    { scopes: ["*:read", "storage:none"] },
    { scopes: ["*:write", "storage:none"] },
  ])("cannot fetch Storage or Yjs with $scopes", async ({ scopes }) => {
    const room = setupRoom();
    await connect(room, ["*:write"]).send(updateYdoc("hi"));
    const client = connect(room, scopes);
    client.receive();

    await client.send({ type: ClientMsgCode.FETCH_STORAGE });
    await client.send({ type: ClientMsgCode.FETCH_YDOC, vector: "" });

    expect(client.receive()).toEqual([
      {
        type: ServerMsgCode.REJECT_STORAGE_OP,
        opIds: [],
        reason: "Missing storage read permission",
      },
    ]);
  });

  function setupRoomWithFeed() {
    const room = setupRoom();
    room.createFeed({ feedId: "feed1", metadata: { name: "original" } });
    room.addFeedMessage("feed1", { id: "msg1", data: { text: "original" } });
    return room;
  }

  const feedWrites = [
    { type: FeedMsgCode.ADD_FEED, feedId: "feed2" },
    {
      type: FeedMsgCode.UPDATE_FEED,
      feedId: "feed1",
      metadata: { name: "changed" },
    },
    {
      type: FeedMsgCode.ADD_FEED_MESSAGE,
      feedId: "feed1",
      id: "msg2",
      data: { text: "added" },
    },
    {
      type: FeedMsgCode.UPDATE_FEED_MESSAGE,
      feedId: "feed1",
      messageId: "msg1",
      data: { text: "changed" },
    },
    {
      type: FeedMsgCode.DELETE_FEED_MESSAGE,
      feedId: "feed1",
      messageId: "msg1",
    },
    { type: FeedMsgCode.DELETE_FEED, feedId: "feed1" },
  ];

  test.each([
    { scopes: ["*:write"] },
    { scopes: ["room:write"] },
    { scopes: ["*:read", "feeds:write"] },
  ])("can write feeds with $scopes", async ({ scopes }) => {
    const room = setupRoomWithFeed();
    const other = connect(room, ["*:write"]);
    const client = connect(room, scopes);
    other.receive();

    for (const msg of feedWrites) {
      await client.send(msg);
    }

    expect(other.receive().map((msg) => msg.type)).toEqual([
      FeedMsgCode.FEEDS_ADDED,
      FeedMsgCode.FEEDS_UPDATED,
      FeedMsgCode.FEED_MESSAGES_ADDED,
      FeedMsgCode.FEED_MESSAGES_UPDATED,
      FeedMsgCode.FEED_MESSAGES_DELETED,
      FeedMsgCode.FEED_DELETED,
    ]);
    expect(room.listFeeds().feeds.map((feed) => feed.feedId)).toEqual([
      "feed2",
    ]);
  });

  test.each([
    { scopes: ["*:read"] },
    { scopes: ["room:read"] },
    { scopes: ["*:read", "storage:write"] },
    { scopes: ["*:write", "feeds:read"] },
    { scopes: ["*:write", "feeds:none"] },
  ])("cannot write feeds with $scopes", async ({ scopes }) => {
    // A session gets notified of its first rejection only, so try every
    // message on a fresh session
    for (const msg of feedWrites) {
      const room = setupRoomWithFeed();
      const other = connect(room, ["*:write"]);
      const client = connect(room, scopes);
      other.receive();
      client.receive();

      await client.send(msg);

      expect(client.receive()).toEqual([
        {
          type: ServerMsgCode.REJECT_STORAGE_OP,
          opIds: [],
          reason: "Missing feeds write permission",
        },
      ]);
      expect(other.receive()).toEqual([]);
      expect(room.listFeeds().feeds).toMatchObject([
        { feedId: "feed1", metadata: { name: "original" } },
      ]);
      expect(room.listFeedMessages("feed1").messages).toMatchObject([
        { id: "msg1", data: { text: "original" } },
      ]);
    }
  });

  const feedReads = [
    { type: FeedMsgCode.FETCH_FEEDS, requestId: "req1" },
    {
      type: FeedMsgCode.FETCH_FEED_MESSAGES,
      requestId: "req2",
      feedId: "feed1",
    },
  ];

  test.each([
    { scopes: ["*:read"] },
    { scopes: ["*:write", "feeds:read"] },
    { scopes: ["*:read", "storage:none"] },
  ])("can fetch feeds with $scopes", async ({ scopes }) => {
    const client = connect(setupRoomWithFeed(), scopes);
    client.receive();

    for (const msg of feedReads) {
      await client.send(msg);
    }

    expect(client.receive().map((msg) => msg.type)).toEqual([
      FeedMsgCode.FEEDS_LIST,
      FeedMsgCode.FEED_MESSAGES_LIST,
    ]);
  });

  test.each([
    { scopes: ["*:read", "feeds:none"] },
    { scopes: ["*:write", "feeds:none"] },
  ])("cannot fetch feeds with $scopes", async ({ scopes }) => {
    for (const msg of feedReads) {
      const client = connect(setupRoomWithFeed(), scopes);
      client.receive();

      await client.send(msg);

      expect(client.receive()).toEqual([
        {
          type: ServerMsgCode.REJECT_STORAGE_OP,
          opIds: [],
          reason: "Missing feeds read permission",
        },
      ]);
    }
  });

  test("isClientMsgAllowed hook does not apply to backend sessions", async () => {
    const room = setupRoom(() => ({ allowed: false, reason: "Nope" }));
    const [session] = room.createBackendSession_experimental();

    await room.processClientMsgFromBackendSession(session, [
      {
        type: ClientMsgCode.UPDATE_STORAGE,
        ops: [
          {
            type: OpCode.UPDATE_OBJECT,
            id: "root",
            opId: "op1",
            data: { a: "changed" },
          },
        ],
      },
    ]);

    expect(room.driver.get_node("root")).toMatchObject({
      data: { a: "changed" },
    });
  });

  test.each([
    { scopes: [] },
    { scopes: ["storage:write", "feeds:write"] },
    { scopes: ["unknown:write"] },
  ])("cannot join the room with $scopes", async ({ scopes }) => {
    const room = setupRoom();
    const other = connect(room, ["*:write"]);
    other.receive();

    const ticket = room.createTicket({ scopes });
    const socket = new MockServerWebSocket();
    const send = vi.spyOn(socket, "send");
    const close = vi.spyOn(socket, "close");
    room.startBrowserSession(ticket, socket);
    await room.handleData(
      ticket.sessionKey,
      JSON.stringify([{ type: ClientMsgCode.BROADCAST_EVENT, event: "hi" }])
    );

    expect(close.mock.calls).toEqual([
      [4001, "You have no access to this room"],
    ]);
    expect(send).not.toHaveBeenCalled();
    expect(other.receive()).toEqual([]);
    expect(room.numSessions).toEqual(1);
  });

  test("refused session does not replace an existing session of the same actor", () => {
    const room = setupRoom();
    const actor = 13 as ActorID;
    const ticket1 = room.createTicket({ actor, scopes: ["*:read"] });
    const ticket2 = room.createTicket({ actor, scopes: [] });

    room.startBrowserSession(ticket1, new MockServerWebSocket());
    room.startBrowserSession(ticket2, new MockServerWebSocket());

    expect(room.listSessions().map((s) => s.scopes)).toEqual([["*:read"]]);
  });

  test("can send presence and broadcast events with read-only scopes", async () => {
    const room = setupRoom();
    const other = connect(room, ["*:write"]);
    const client = connect(room, ["*:read", "storage:none", "feeds:none"]);
    other.receive();

    await client.send(
      { type: ClientMsgCode.UPDATE_PRESENCE, data: { x: 1 } },
      { type: ClientMsgCode.BROADCAST_EVENT, event: "hi" }
    );

    expect(other.receive().map((msg) => msg.type)).toEqual([
      ServerMsgCode.UPDATE_PRESENCE,
      ServerMsgCode.BROADCASTED_EVENT,
    ]);
  });

  test("isClientMsgAllowed hook cannot allow what the scopes deny", async () => {
    const room = setupRoom(() => ({ allowed: true }));
    const client = connect(room, ["*:read"]);

    await client.send(updateStorage("changed"));

    expect(room.driver.get_node("root")).toMatchObject({
      data: { a: "original" },
    });
  });

  test("isClientMsgAllowed hook can deny what the scopes allow", async () => {
    const room = setupRoom(() => ({ allowed: false, reason: "Nope" }));
    const client = connect(room, ["*:write"]);
    client.receive();

    await client.send(updateStorage("changed"));

    expect(room.driver.get_node("root")).toMatchObject({
      data: { a: "original" },
    });
    expect(client.receive()).toEqual([
      {
        type: ServerMsgCode.REJECT_STORAGE_OP,
        opIds: ["op1"],
        reason: "Nope",
      },
    ]);
  });

  test.each([
    {
      scopes: ["*:read"],
      expected: [
        ServerMsgCode.BROADCASTED_EVENT,
        ServerMsgCode.UPDATE_STORAGE,
        FeedMsgCode.FEEDS_ADDED,
        ServerMsgCode.THREAD_CREATED,
      ],
    },
    {
      scopes: ["*:read", "storage:none"],
      expected: [
        ServerMsgCode.BROADCASTED_EVENT,
        FeedMsgCode.FEEDS_ADDED,
        ServerMsgCode.THREAD_CREATED,
      ],
    },
    {
      scopes: ["*:read", "feeds:none"],
      expected: [
        ServerMsgCode.BROADCASTED_EVENT,
        ServerMsgCode.UPDATE_STORAGE,
        ServerMsgCode.THREAD_CREATED,
      ],
    },
    {
      scopes: ["*:read", "comments:none"],
      expected: [
        ServerMsgCode.BROADCASTED_EVENT,
        ServerMsgCode.UPDATE_STORAGE,
        FeedMsgCode.FEEDS_ADDED,
      ],
    },
    {
      scopes: ["*:read", "comments:none", "comments:public:read"],
      expected: [
        ServerMsgCode.BROADCASTED_EVENT,
        ServerMsgCode.UPDATE_STORAGE,
        FeedMsgCode.FEEDS_ADDED,
        ServerMsgCode.THREAD_CREATED,
      ],
    },
  ])(
    "only receives the updates it can read with $scopes",
    async ({ scopes, expected }) => {
      const room = setupRoom();
      const writer = connect(room, ["*:write"]);
      const client = connect(room, scopes);
      client.receive();

      await writer.send(
        { type: ClientMsgCode.BROADCAST_EVENT, event: "hi" },
        updateStorage("changed"),
        { type: FeedMsgCode.ADD_FEED, feedId: "feed1" }
      );
      room.sendToAll({ type: ServerMsgCode.THREAD_CREATED, threadId: "th_1" });

      expect(client.receive().map((msg) => msg.type)).toEqual(expected);
    }
  );

  test("does not receive Yjs updates with storage:none", async () => {
    const room = setupRoom();
    const writer = connect(room, ["*:write"]);
    const client = connect(room, ["*:read", "storage:none"]);
    client.receive();

    await writer.send(updateYdoc("hi"));

    expect(client.receive()).toEqual([]);
  });
});
