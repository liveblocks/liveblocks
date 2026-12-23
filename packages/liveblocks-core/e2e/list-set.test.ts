import { expect, onTestFinished, test } from "vitest";

import { LiveList } from "../src/crdts/LiveList";
import { LiveObject } from "../src/crdts/LiveObject";
import { prepareTestsConflicts } from "./utils";

test(
  "remote set conflicts with a set",
  prepareTestsConflicts(
    {
      list: new LiveList(["a"]),
    },
    async ({ root1, root2, control, assert }) => {
      root1.get("list").set(0, "b");
      root2.get("list").set(0, "c");
      assert(
        { list: ["b"] }, //
        { list: ["c"] }
      );

      await control.flushA(); // Client A gets processed first
      assert(
        { list: ["b"] }, //
        { list: ["b"] }
      );

      await control.flushB();
      assert({ list: ["c"] });
    }
  )
);

test(
  "remote set conflicts with a set (received in different order)",
  prepareTestsConflicts(
    {
      list: new LiveList(["a"]),
    },
    async ({ root1, root2, control, assert }) => {
      root1.get("list").set(0, "b");
      root2.get("list").set(0, "c");
      assert(
        { list: ["b"] }, //
        { list: ["c"] }
      );

      await control.flushB(); // Client B gets processed first
      assert(
        { list: ["c"] }, //
        { list: ["c"] }
      );

      await control.flushA();
      assert({ list: ["b"] });
    }
  )
);

test(
  "remote set conflicts with a set via undo",
  prepareTestsConflicts(
    {
      list: new LiveList(["a"]),
    },
    async ({ root1, root2, room2, control, assert }) => {
      root1.get("list").set(0, "b");
      root2.get("list").set(0, "c");
      root2.get("list").set(0, "d");
      room2.history.undo();
      assert(
        { list: ["b"] }, //
        { list: ["c"] }
      );

      await control.flushA();
      assert(
        { list: ["b"] }, //
        { list: ["b"] }
      );

      await control.flushB();
      assert({ list: ["c"] });
    }
  )
);

test(
  "remote set conflicts with an insert",
  prepareTestsConflicts(
    {
      list: new LiveList(["a"]),
    },
    async ({ root1, root2, control, assert }) => {
      root1.get("list").set(0, "b");
      root2.get("list").delete(0);
      root2.get("list").push("c");
      assert(
        { list: ["b"] }, //
        { list: ["c"] }
      );

      await control.flushA();
      assert(
        { list: ["b"] }, //
        { list: ["b"] }
      );

      await control.flushB();
      assert({ list: ["b", "c"] });
    }
  )
);

test(
  "remote set conflicts with an insert via undo",
  prepareTestsConflicts(
    {
      list: new LiveList(["a"]),
    },
    async ({ root1, root2, room2, control, assert }) => {
      root1.get("list").set(0, "b");
      root2.get("list").delete(0);
      room2.history.undo();
      assert(
        { list: ["b"] }, //
        { list: ["a"] }
      );

      await control.flushA();
      assert(
        { list: ["b"] }, //
        { list: ["b"] }
      );

      await control.flushB();
      assert({ list: ["b", "a"] });
    }
  )
);

test(
  "remote set conflicts with move",
  prepareTestsConflicts(
    {
      list: new LiveList(["a", "b", "c"]),
    },
    async ({ root1, root2, control, assert }) => {
      // Client A replaces "a" with "🟢"
      root1.get("list").set(0, "🟢");

      // Client B simultaneously deletes "a", and moves "c" to the front
      root2.get("list").delete(0);
      root2.get("list").move(1, 0);
      assert(
        { list: ["🟢", "b", "c"] }, //
        { list: ["c", "b"] }
      );

      await control.flushA();
      assert(
        { list: ["🟢", "b", "c"] }, //
        { list: ["🟢", "b"] }
      );

      await control.flushB();
      assert({ list: ["🟢", "c", "b"] });

      // Final state after conflict resolution:
      // - a was replaced by 🟢 (client A's change)
      // - c was moved to the front (client B's change)
    }
  )
);

test(
  "remote set conflicts with move via undo",
  prepareTestsConflicts(
    {
      list: new LiveList(["a", "b", "c"]),
    },
    async ({ root1, root2, room2, control, assert }) => {
      // Client A replaces "a" with "🟢"
      root1.get("list").set(0, "🟢");

      // Client B simultaneously deletes "a", and moves "c" to the front,
      // then to position 1, then undoes
      root2.get("list").delete(0);
      root2.get("list").move(1, 0);
      root2.get("list").move(0, 1);
      room2.history.undo();
      assert(
        { list: ["🟢", "b", "c"] }, //
        { list: ["c", "b"] }
      );

      await control.flushA();
      assert(
        { list: ["🟢", "b", "c"] }, //
        { list: ["🟢", "b"] }
      );

      await control.flushB();
      assert({ list: ["🟢", "c", "b"] });

      // Final state after conflict resolution:
      // - a was replaced by 🟢 (client A's change)
      // - c was moved to the front (client B's change)
    }
  )
);

test(
  "remote set conflicts with delete",
  prepareTestsConflicts(
    {
      list: new LiveList(["a"]),
    },
    async ({ root1, root2, control, assert }) => {
      // Client A replaces "a" with "🟢"
      root1.get("list").set(0, "🟢");

      // Client B simultaneously deletes "a"
      root2.get("list").delete(0);
      assert(
        { list: ["🟢"] }, //
        { list: [] }
      );

      await control.flushA();
      assert(
        { list: ["🟢"] }, //
        { list: ["🟢"] }
      );

      await control.flushB();
      assert({ list: ["🟢"] });
    }
  )
);

test(
  "remote set + move conflicts with set",
  prepareTestsConflicts(
    {
      list: new LiveList(["a", "b"]),
    },
    async ({ root1, root2, control, assert }) => {
      // Client A changes "a" to "🟢" and moves it after "b"
      root1.get("list").set(0, "🟢");
      root1.get("list").move(0, 1);
      assert(
        { list: ["b", "🟢"] }, //
        { list: ["a", "b"] }
      );

      // Client B simultaneously changes "a" to "🌕"
      root2.get("list").set(0, "🌕");
      assert(
        { list: ["b", "🟢"] }, //
        { list: ["🌕", "b"] }
      );

      await control.flushA();
      assert(
        { list: ["b", "🟢"] }, //
        { list: ["b", "🟢"] }
      );

      await control.flushB();
      assert({ list: ["🌕", "b", "🟢"] });
    }
  )
);

test(
  "remote set conflicts with set + move",
  prepareTestsConflicts(
    {
      list: new LiveList(["a", "b"]),
    },
    async ({ root1, root2, control, assert }) => {
      root1.get("list").set(0, "c");
      root2.get("list").set(0, "d");
      root2.get("list").move(0, 1);
      assert(
        { list: ["c", "b"] }, //
        { list: ["b", "d"] }
      );

      await control.flushA();
      assert(
        { list: ["c", "b"] }, //
        { list: ["c", "b", "d"] }
      );

      await control.flushB();
      assert(
        { list: ["b", "d"] }, //
        { list: ["b", "d"] }
      );
    }
  )
);

test(
  "remote set displaces an item that was moved away locally",
  prepareTestsConflicts(
    {
      list: new LiveList<string>([]),
    },
    async ({ root1, root2, control, assert }) => {
      root1.get("list").push("a");
      root1.get("list").set(0, "b");

      // "c" lands at the same position "b" was set at
      root2.get("list").push("c");
      await control.flushB();
      assert(
        { list: ["c", "b"] }, //
        { list: ["c"] }
      );

      // Same index, but this does change the position of "c"
      root2.get("list").move(0, 0);

      // The set displaces "c" on the server
      await control.flushA();
      await control.flushB();
      assert({ list: ["b"] });
    }
  )
);

test(
  "redo a move of an item that was displaced by a remote set",
  prepareTestsConflicts(
    {
      list: new LiveList<string>([]),
    },
    async ({ root1, root2, room2, control, assert }) => {
      root1.get("list").push("a");
      root1.get("list").set(0, "b");

      // "c" lands at the same position "b" was set at
      root2.get("list").push("c");
      root2.get("list").push("d");
      root2.get("list").move(0, 1);
      room2.history.undo();
      await control.flushB();
      assert(
        { list: ["c", "d", "b"] }, //
        { list: ["c", "d"] }
      );

      // The set displaces "c"
      await control.flushA();
      assert({ list: ["b", "d"] });

      // Nothing to move anymore
      room2.history.redo();
      assert({ list: ["b", "d"] });

      await control.flushB();
      assert({ list: ["b", "d"] });
    }
  )
);

test(
  "undo of a set displaces an item that was moved away remotely",
  prepareTestsConflicts(
    {
      list: new LiveList<string>([]),
    },
    async ({ root1, root2, room1, control, assert }) => {
      root1.get("list").push("a");
      root1.get("list").set(0, "b");

      // "c" lands at the same position "b" was set at
      root2.get("list").push("c");
      await control.flushB();
      assert(
        { list: ["c", "b"] }, //
        { list: ["c"] }
      );

      // Setting back "a" locally displaces "c"
      room1.history.undo();
      assert(
        { list: ["a"] }, //
        { list: ["c"] }
      );

      // ...but on the server, "c" is moved out of the way first
      root2.get("list").move(0, 0);
      await control.flushB();
      assert(
        { list: ["c", "a"] }, //
        { list: ["c"] }
      );

      await control.flushA();
      assert({ list: ["c", "a"] });
    }
  )
);

test(
  "redo after an undo of a set that displaced a remote item",
  prepareTestsConflicts(
    {
      list: new LiveList<string>([]),
    },
    async ({ root1, root2, room1, control, assert }) => {
      root1.get("list").push("a");
      root1.get("list").set(0, "b");
      root2.get("list").push("c");
      await control.flushB();

      room1.history.undo();
      assert(
        { list: ["a"] }, //
        { list: ["c"] }
      );

      // Puts "c" back immediately
      room1.history.redo();
      assert({ list: ["c"] });

      await control.flushA();
      await control.flushB();
      assert({ list: ["c"] });
    }
  )
);

test(
  "redo after the server confirmed that a remote item was displaced",
  prepareTestsConflicts(
    {
      list: new LiveList<string>([]),
    },
    async ({ root1, root2, room1, control, assert }) => {
      root1.get("list").push("a");
      root1.get("list").set(0, "b");
      root2.get("list").push("c");
      await control.flushB();

      room1.history.undo();
      await control.flushA();
      await control.flushB();
      assert({ list: ["a"] });

      // Puts "c" back immediately
      room1.history.redo();
      assert(
        { list: ["c"] }, //
        { list: ["a"] }
      );

      await control.flushA();
      assert({ list: ["c"] });
    }
  )
);

test(
  "undo + redo of a set that displaces an item that was moved away remotely",
  prepareTestsConflicts(
    {
      list: new LiveList<string>([]),
    },
    async ({ root1, root2, room1, control, assert }) => {
      root1.get("list").push("a");
      root1.get("list").set(0, "b");
      root2.get("list").push("c");
      await control.flushB();

      room1.history.undo(); // Displaces "c"
      room1.history.redo(); // Puts "c" back
      assert({ list: ["c"] });

      // Same index, but this does change the position of "c"
      root2.get("list").move(0, 0);
      await control.flushB();
      await control.flushA();
      assert({ list: ["c"] });
    }
  )
);

test(
  "undo + redo of a set that displaces an item that was edited remotely",
  prepareTestsConflicts(
    {
      list: new LiveList<LiveObject<{ v: string }>>([]),
    },
    async ({ root1, root2, room1, control, assert }) => {
      root1.get("list").push(new LiveObject({ v: "a" }));
      root1.get("list").set(0, new LiveObject({ v: "b" }));
      root2.get("list").push(new LiveObject({ v: "c" }));
      await control.flushB();

      room1.history.undo(); // Displaces "c"
      assert(
        { list: [{ v: "a" }] }, //
        { list: [{ v: "c" }] }
      );

      // Same index, but this does change the position of "c"
      root2.get("list").move(0, 0);
      root2.get("list").get(0)!.set("v", "d");
      await control.flushB();
      room1.history.redo();

      await control.flushA();
      assert({ list: [{ v: "d" }] });
    }
  )
);

test(
  "undo + redo of a set while a displaced item is edited remotely",
  prepareTestsConflicts(
    {
      list: new LiveList<LiveObject<{ v: string }>>([]),
    },
    async ({ root1, root2, room1, control, assert }) => {
      root1.get("list").push(new LiveObject({ v: "a" }));
      root1.get("list").set(0, new LiveObject({ v: "b" }));
      root2.get("list").push(new LiveObject({ v: "c" }));
      await control.flushB();

      room1.history.undo(); // Displaces "c"
      root2.get("list").get(0)!.set("v", "d");
      await control.flushB();
      room1.history.redo(); // Puts "c" back

      // The server displaces "c", then recreates it as it was when displaced
      await control.flushA();
      assert({ list: [{ v: "c" }] });
    }
  )
);

test(
  "displaced item is moved remotely to a position that is taken locally",
  prepareTestsConflicts(
    {
      list: new LiveList<string>([]),
    },
    async ({ root1, root2, room1, control, assert }) => {
      root1.get("list").push("a");
      root1.get("list").set(0, "b");
      root2.get("list").push("c");
      await control.flushB();

      room1.history.undo(); // Displaces "c"

      // Both "d" and "c" now take the position before the first item
      root1.get("list").insert("d", 0);
      root2.get("list").move(0, 0);
      await control.flushB();
      assert(
        { list: ["c", "d", "a"] }, //
        { list: ["c"] }
      );

      root1.get("list").insert("e", 1);
      assert(
        { list: ["c", "e", "d", "a"] }, //
        { list: ["c"] }
      );

      await control.flushA();
      await control.flushB();
      assert({ list: ["c", "e", "d", "a"] });
    }
  )
);

test(
  "acked push of a displaced item to a position that is taken locally",
  prepareTestsConflicts(
    {
      list: new LiveList<string>(["z"]),
    },
    async ({ root1, root2, control, assert }) => {
      // "a" lands at the same position "b" will be set at
      root1.get("list").delete(0);
      root1.get("list").push("a");
      root2.get("list").set(0, "b");
      root2.get("list").delete(0);

      // Displaces "a", and then frees up its position again
      await control.flushB();
      assert({ list: [] });

      // "c" takes the position that "a" was pushed at
      control.flushSyncA();
      root1.get("list").push("c");
      await control.flushB();
      assert(
        { list: ["a", "c"] }, //
        { list: ["a"] }
      );

      // Every item must have its own position to be able to insert in between
      root1.get("list").insert("d", 1);
      assert(
        { list: ["a", "d", "c"] }, //
        { list: ["a"] }
      );

      await control.flushA();
      await control.flushB();
      assert({ list: ["a", "d", "c"] });
    }
  )
);

test(
  "acked set of a displaced item to a position that is taken locally",
  prepareTestsConflicts(
    {
      list: new LiveList<string>(["z"]),
    },
    async ({ root1, root2, control, assert }) => {
      root1.get("list").set(0, "a");
      root2.get("list").set(0, "b");

      // Displaces "a"
      await control.flushB();
      assert({ list: ["b"] });

      // "c" takes the position that "a" was set at
      control.flushSyncA();
      root1.get("list").delete(0);
      root1.get("list").push("c");
      assert(
        { list: ["c"] }, //
        { list: ["b"] }
      );
      await control.flushB();
      assert(
        { list: ["a", "c"] }, //
        { list: ["a"] }
      );

      // Every item must have its own position to be able to insert in between
      root1.get("list").insert("d", 1);
      assert(
        { list: ["a", "d", "c"] }, //
        { list: ["a"] }
      );

      await control.flushA();
      await control.flushB();
      assert({ list: ["a", "d", "c"] });
    }
  )
);

test(
  "undo of a set reports the deletion of an item that was moved away remotely",
  prepareTestsConflicts(
    {
      list: new LiveList<string>(["a", "z"]),
    },
    async ({ root1, root2, room1, control, assert }) => {
      root1.get("list").set(0, "b");
      await control.flushA();

      root2.get("list").move(0, 1);
      await control.flushB();
      assert({ list: ["z", "b"] });

      const updates: unknown[] = [];
      onTestFinished(
        room1.subscribe(
          root1.get("list"),
          (batch) => {
            for (const update of batch) {
              if (update.type === "LiveList") {
                updates.push(...update.updates);
              }
            }
          },
          { isDeep: true }
        )
      );

      room1.history.undo();
      assert(
        { list: ["a", "z"] }, //
        { list: ["z", "b"] }
      );
      expect(updates).toEqual([
        { type: "delete", index: 1, deletedItem: "b" },
        { type: "insert", index: 0, item: "a" },
      ]);

      await control.flushA();
      assert({ list: ["a", "z"] });
    }
  )
);
