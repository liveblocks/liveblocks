/**
 * Scenarios in which messages about the past reach a client that already made
 * newer changes to the same items. Both clients must end up with the same list.
 */
import { test } from "vitest";

import { LiveList } from "../src/crdts/LiveList";
import { LiveObject } from "../src/crdts/LiveObject";
import { wait } from "../src/lib/utils";
import { prepareTestsConflicts } from "./utils";

test(
  "both clients delete the same item, and both undo",
  prepareTestsConflicts(
    { list: new LiveList<string>([]) },
    async ({ root1, root2, room1, room2, control, assert }) => {
      root2.get("list").push("x");
      await control.flushB();

      root1.get("list").delete(0);
      root2.get("list").delete(0);
      await control.flushA();
      await control.flushB();
      assert({ list: [] });

      room1.history.undo();
      room2.history.undo();
      assert({ list: ["x"] });

      await control.flushA();
      await control.flushB();
      assert({ list: ["x"] });
    }
  )
);

test(
  "undo of a set gets ignored, because the item was already restored remotely",
  prepareTestsConflicts(
    { list: new LiveList<string>([]) },
    async ({ root1, root2, room1, room2, control, assert }) => {
      root2.get("list").push("x");
      await control.flushB();

      root2.get("list").delete(0);
      room2.history.undo();
      root1.get("list").set(0, "y");
      await control.flushA();

      // Client A sets "x" back, but client B restores it first
      room1.history.undo();
      await control.flushB();
      await control.flushA();
      await control.flushB();
      assert({ list: ["y", "x"] });
    }
  )
);

test(
  "ack of an older set doesn't delete an item that was restored since",
  prepareTestsConflicts(
    { list: new LiveList<string>([]) },
    async ({ root1, root2, room2, control, assert }) => {
      root2.get("list").push("x");
      root2.get("list").set(0, "y");
      room2.history.undo();
      root2.get("list").move(0, 0);
      root1.get("list").push("z");
      await control.flushA();

      root2.get("list").set(0, "w");
      await control.flushB();
      await control.flushA();
      assert({ list: ["w"] }); // "z" was at the position that "y" was set at
    }
  )
);

test(
  "remote edit of an item that was deleted and restored locally",
  prepareTestsConflicts(
    { list: new LiveList<LiveObject<{ v: string }>>([]) },
    async ({ root1, root2, room2, control, assert }) => {
      root1.get("list").push(new LiveObject({ v: "a" }));
      await control.flushA();

      root2.get("list").delete(0);
      room2.history.undo();

      // This edits the item that the server is about to delete
      root1.get("list").get(0)!.set("v", "b");
      await control.flushA();
      assert({ list: [{ v: "b" }] }, { list: [{ v: "a" }] });

      await control.flushB();
      assert({ list: [{ v: "a" }] });
    }
  )
);

test(
  "own edit of an item, before replacing and restoring that item",
  prepareTestsConflicts(
    { list: new LiveList<LiveObject<{ sub: LiveList<string> }>>([]) },
    async ({ root1, root2, room1, room2, control, assert }) => {
      root1.get("list").push(new LiveObject({ sub: new LiveList(["a"]) }));
      await control.flushA();

      root1.get("list").delete(0);
      root2.get("list").get(0)!.get("sub").push("b");
      room1.history.undo();
      await control.flushA();

      root2.get("list").set(0, new LiveObject({ sub: new LiveList(["c"]) }));
      room2.history.undo();
      await control.flushB();
      assert({ list: [{ sub: ["a"] }] });
    }
  )
);

test(
  "restored items keep their nested contents until the server confirms them",
  prepareTestsConflicts(
    { list: new LiveList<LiveObject<{ sub: LiveList<string> }>>([]) },
    async ({ root1, room1, control, assert }) => {
      root1.get("list").push(new LiveObject({ sub: new LiveList(["a"]) }));
      root1.get("list").set(0, new LiveObject({ sub: new LiveList(["b"]) }));
      control.pauseIncomingA();
      control.flushSyncA();
      await wait(100);
      room1.history.undo();
      root1.get("list").get(0)!.get("sub").push("c");

      // Confirms the push and set, but not the undo or anything after that
      control.resumeIncomingA();
      assert({ list: [{ sub: ["a", "c"] }] }, { list: [{ sub: ["b"] }] });

      await control.flushA();
      assert({ list: [{ sub: ["a", "c"] }] });
    }
  )
);
