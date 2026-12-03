/**
 * LiveMap tests that use a MockWebSocket server for precise control over
 * wire-level operations. Covers internal methods that need deterministic
 * node IDs.
 *
 * For normal storage/presence/history tests, see LiveMap.devserver.test.ts.
 */
import { describe, expect, test } from "vitest";

import {
  createSerializedMap,
  createSerializedObject,
  createSerializedRoot,
  prepareIsolatedStorageTest,
} from "../../__tests__/_MockWebSocketServer.setup";
import { kInternal } from "../../internal";
import type { ServerWireOp } from "../../protocol/Op";
import { OpCode } from "../../protocol/Op";
import { ServerMsgCode } from "../../protocol/ServerMsg";
import type { LiveMap } from "../LiveMap";
import { LiveObject } from "../LiveObject";

/**
 * Injects server operations directly into the room's message handler,
 * bypassing the MockWebSocket transport layer.
 */
function injectRemoteOps(
  room: { [kInternal]: { simulate: { incomingMessage(data: string): void } } },
  ops: ServerWireOp[]
) {
  room[kInternal].simulate.incomingMessage(
    JSON.stringify({ type: ServerMsgCode.UPDATE_STORAGE, ops })
  );
}

describe("LiveMap edge cases", () => {
  describe("internal methods", () => {
    test("_detachChild", async () => {
      const { root } = await prepareIsolatedStorageTest<{
        map: LiveMap<string, LiveObject<{ a: number }>>;
      }>(
        [
          createSerializedRoot(),
          createSerializedMap("0:1", "root", "map"),
          createSerializedObject("0:2", { a: 1 }, "0:1", "el1"),
          createSerializedObject("0:3", { a: 2 }, "0:1", "el2"),
        ],
        1
      );

      const map = root.get("map");
      const secondItem = map.get("el2");

      const applyResult = map._detachChild(secondItem!, { origin: "remote" });

      expect(applyResult).toEqual({
        modified: {
          node: map,
          type: "LiveMap",
          updates: { el2: { type: "delete", deletedItem: secondItem } },
          source: { origin: "remote" },
        },
        reverse: [
          {
            data: { a: 2 },
            id: "0:3",
            parentId: "0:1",
            parentKey: "el2",
            type: OpCode.CREATE_OBJECT,
          },
        ],
      });
    });
  });
  describe("acknowledge mechanism", () => {
    // What client 1 sends for `map.set("k", new LiveObject({ n: 1 }))`
    // directly followed by an undo and a redo, as the server echoes it back
    const setAck: ServerWireOp = {
      type: OpCode.CREATE_OBJECT,
      id: "1:0",
      opId: "1:0",
      parentId: "0:1",
      parentKey: "k",
      data: { n: 1 },
    };
    const undoAck: ServerWireOp = {
      type: OpCode.DELETE_CRDT,
      id: "1:0",
      opId: "1:1",
    };
    const redoAck: ServerWireOp = { ...setAck, opId: "1:2" };

    async function prepare() {
      return prepareIsolatedStorageTest<{
        map: LiveMap<string, LiveObject<{ n: number }>>;
      }>(
        [createSerializedRoot(), createSerializedMap("0:1", "root", "map")],
        1
      );
    }

    test("the ack of an undone set does not remove what a redo put back", async () => {
      const { room, root, expectStorage } = await prepare();

      root.get("map").set("k", new LiveObject({ n: 1 }));
      room.history.undo();
      room.history.redo();
      expectStorage({ map: { k: { n: 1 } } });

      injectRemoteOps(room, [setAck]);
      expectStorage({ map: { k: { n: 1 } } });

      injectRemoteOps(room, [undoAck]);
      expectStorage({ map: { k: { n: 1 } } });

      injectRemoteOps(room, [redoAck]);
      expectStorage({ map: { k: { n: 1 } } });
      expect(room.getStorageStatus()).toBe("synchronized");
    });

    test("the ack of a delete still removes a node that another client restored", async () => {
      const { room, root, expectStorage } = await prepare();

      root.get("map").set("k", new LiveObject({ n: 1 }));
      injectRemoteOps(room, [setAck]);

      root.get("map").delete("k");
      expectStorage({ map: {} });

      // Another client undoes its own, earlier delete of the same node. The
      // server got that before it got our delete.
      injectRemoteOps(room, [{ ...setAck, opId: undefined }]);
      expectStorage({ map: { k: { n: 1 } } });

      injectRemoteOps(room, [undoAck]);
      expectStorage({ map: {} });
    });

    test("the ack of a redo restores a node that another client deleted in between", async () => {
      const { room, root, expectStorage } = await prepare();

      root.get("map").set("k", new LiveObject({ n: 1 }));
      injectRemoteOps(room, [setAck]);

      room.history.undo();
      room.history.redo();
      expectStorage({ map: { k: { n: 1 } } });

      // Another client deleted the node, and the server got that before it
      // got our undo and redo
      injectRemoteOps(room, [{ type: OpCode.DELETE_CRDT, id: "1:0" }]);
      expectStorage({ map: {} });

      injectRemoteOps(room, [undoAck]);
      expectStorage({ map: {} });

      // The server put the node back when it got our redo
      injectRemoteOps(room, [redoAck]);
      expectStorage({ map: { k: { n: 1 } } });
    });
  });
});
