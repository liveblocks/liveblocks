import * as fc from "fast-check";
import { describe, expect, test } from "vitest";

import { SortedList } from "../SortedList";

const asc = <T>(a: T, b: T) => a < b;
const desc = <T>(a: T, b: T) => b < a;

describe("SortedList", () => {
  test("empty list", () => {
    const s1 = SortedList.from([], asc);
    const s2 = SortedList.fromAlreadySorted([], asc);

    expect(s1.length).toBe(0);
    expect(s2.length).toBe(0);
    expect(Array.from(s1)).toEqual([]);
    expect(Array.from(s2)).toEqual([]);
  });

  test("adding items automatically sorts them (asc)", () => {
    const s = SortedList.from<number>([], asc);
    expect(Array.from(s)).toEqual([]);
    s.add(13);
    expect(Array.from(s)).toEqual([13]);
    s.add(13);
    s.add(42);
    expect(Array.from(s)).toEqual([13, 13, 42]);
    s.add(0);
    s.add(1);
    s.add(-555);
    s.add(88);
    expect(Array.from(s)).toEqual([-555, 0, 1, 13, 13, 42, 88]);
  });

  test("adding items automatically sorts them (desc)", () => {
    const s = SortedList.from<number>([], desc);
    expect(Array.from(s)).toEqual([]);
    s.add(13);
    expect(Array.from(s)).toEqual([13]);
    s.add(13);
    s.add(42);
    expect(Array.from(s)).toEqual([42, 13, 13]);
    s.add(0);
    s.add(1);
    s.add(-555);
    s.add(88);
    expect(Array.from(s)).toEqual([88, 42, 13, 13, 1, 0, -555]);
  });

  test("adding items automatically sorts them (with very custom order)", () => {
    // This orders all odd numbers to the left, and all even numbers to the right
    const cmp = (a: number, b: number) => {
      const oddA = a % 2 !== 0;
      const oddB = b % 2 !== 0;
      return oddA && !oddB ? true : oddB && !oddA ? false : a < b;
    };

    const s = SortedList.from<number>([], cmp);
    expect(Array.from(s)).toEqual([]);
    s.add(13);
    expect(Array.from(s)).toEqual([13]);
    s.add(13);
    s.add(42);
    expect(Array.from(s)).toEqual([13, 13, 42]);
    s.add(0);
    s.add(1);
    s.add(-555);
    s.add(88);
    expect(Array.from(s)).toEqual([-555, 1, 13, 13, 0, 42, 88]);
  });

  test("removing items keeps things sorted (asc)", () => {
    const s = SortedList.from(
      [1, -555, 88, Math.PI, 88, 0, 13, 42, 88, 13],
      asc
    );
    s.remove(88);
    s.remove(13);
    s.remove(Math.PI);
    s.remove(42);

    expect(Array.from(s)).toEqual([-555, 0, 1, 13, 88, 88]);

    expect(s.remove(12)).toEqual(false); // 12 did not exist and was not removed
    expect(s.remove(0)).toEqual(true); // 0 was removed
    expect(s.remove(1)).toEqual(true); // 1 was removed
    expect(s.remove(1)).toEqual(false); // 1 did (no longer) exist

    expect(Array.from(s)).toEqual([-555, 13, 88, 88]);
  });

  test("removing all items (clear)", () => {
    const s = SortedList.from(
      [1, -555, 88, Math.PI, 88, 0, 13, 42, 88, 13],
      asc
    );
    expect(s.clear()).toEqual(true); // was mutated
    expect(Array.from(s)).toEqual([]);
    expect(s.clear()).toEqual(false); // was not mutated
    expect(Array.from(s)).toEqual([]);
  });

  test("removing items by index (removeAt)", () => {
    const s = SortedList.from(
      [1, -555, 88, Math.PI, 88, 0, 13, 42, 88, 13],
      asc
    );
    // [-555, 0, 1, Math.PI, 13, 13, 42, 88, 88, 88]

    expect(s.removeAt(0)).toEqual(-555);
    expect(Array.from(s)).toEqual([0, 1, Math.PI, 13, 13, 42, 88, 88, 88]);

    expect(s.removeAt(3)).toEqual(13);
    expect(Array.from(s)).toEqual([0, 1, Math.PI, 13, 42, 88, 88, 88]);

    expect(s.removeAt(s.length - 1)).toEqual(88);
    expect(Array.from(s)).toEqual([0, 1, Math.PI, 13, 42, 88, 88]);

    // Out of bounds
    expect(s.removeAt(-1)).toEqual(undefined);
    expect(s.removeAt(999)).toEqual(undefined);
    expect(Array.from(s)).toEqual([0, 1, Math.PI, 13, 42, 88, 88]);
  });

  test("removing items by predicate (without limit)", () => {
    const s = SortedList.from(
      [1, -555, 88, Math.PI, 88, 0, 13, 42, 88, 13],
      asc
    );
    s.removeBy((n) => n % 2 !== 0);
    expect(Array.from(s)).toEqual([0, 42, 88, 88, 88]);
  });

  test("removing items by predicate (with limit=2)", () => {
    const s = SortedList.from(
      [1, -555, 88, Math.PI, 88, 0, 13, 42, 88, 13],
      asc
    );
    s.removeBy((n) => n % 2 !== 0, /* limit */ 2);
    expect(Array.from(s)).toEqual([0, Math.PI, 13, 13, 42, 88, 88, 88]);
  });

  test("removing items by predicate (with limit=3)", () => {
    const s = SortedList.from(
      [1, -555, 88, Math.PI, 88, 0, 13, 42, 88, 13],
      asc
    );
    s.removeBy((n) => n % 2 !== 0, /* limit */ 3);
    expect(Array.from(s)).toEqual([0, 13, 13, 42, 88, 88, 88]);
  });

  test("removing items keeps things sorted (desc)", () => {
    const s = SortedList.from(
      [1, -555, 88, Math.PI, 88, 0, 13, 42, 88, 13],
      desc
    );
    s.remove(88);
    s.remove(13);
    s.remove(Math.PI);
    s.remove(42);

    expect(Array.from(s)).toEqual([88, 88, 13, 1, 0, -555]);

    expect(s.remove(12)).toEqual(false); // 12 did not exist and was not removed
    expect(s.remove(0)).toEqual(true); // 0 was removed
    expect(s.remove(1)).toEqual(true); // 1 was removed
    expect(s.remove(1)).toEqual(false); // 1 did (no longer) exist

    expect(Array.from(s)).toEqual([88, 88, 13, -555]);
  });

  test("filtering items out (asc)", () => {
    const s = SortedList.from([-555, 0, 1, 13, 88, 88], asc);
    expect(Array.from(s.filter((n) => n % 2 === 0))).toEqual([0, 88, 88]);
    expect(Array.from(s.filter((n) => n >= 0))).toEqual([0, 1, 13, 88, 88]);
    expect(Array.from(s.filter((n) => n < 0))).toEqual([-555]);

    expect(Array.from(s.filter(() => true))).toEqual([-555, 0, 1, 13, 88, 88]);
    expect(Array.from(s.filter(() => false))).toEqual([]);
  });

  test("filtering items out (desc)", () => {
    const s = SortedList.from([-555, 0, 1, 13, 88, 88], desc);
    expect(Array.from(s.filter((n) => n % 2 === 0))).toEqual([88, 88, 0]);
    expect(Array.from(s.filter((n) => n >= 0))).toEqual([88, 88, 13, 1, 0]);
    expect(Array.from(s.filter((n) => n < 0))).toEqual([-555]);

    expect(Array.from(s.filter(() => true))).toEqual([88, 88, 13, 1, 0, -555]);
    expect(Array.from(s.filter(() => false))).toEqual([]);
  });

  test("find", () => {
    const s1 = SortedList.from([-555, 0, 1, 13, 88, 88], asc);
    expect(s1.find((n) => n > 1)).toEqual(13);
    expect(s1.find((n) => n === 17)).toEqual(undefined);
    const s2 = SortedList.from([-555, 0, 1, 13, 88, 88], desc);
    expect(s2.find((n) => n > 1)).toEqual(88);
    expect(s2.find((n) => n === 17)).toEqual(undefined);
  });

  test("find with start index", () => {
    const s1 = SortedList.from([-555, 0, 1, 13, 88, 88], asc);
    expect(s1.find((n) => n > 1, -99)).toEqual(13);
    expect(s1.find((n) => n > 1, 0)).toEqual(13);
    expect(s1.find((n) => n > 1, 1)).toEqual(13);
    expect(s1.find((n) => n > 1, 2)).toEqual(13);
    expect(s1.find((n) => n > 1, 3)).toEqual(13);
    expect(s1.find((n) => n === 17, 3)).toEqual(undefined);
    const s2 = SortedList.from([-555, 0, 1, 13, 88, 88], desc);
    expect(s2.find((n) => n > 1, -99)).toEqual(88);
    expect(s2.find((n) => n > 1, 0)).toEqual(88);
    expect(s2.find((n) => n > 1, 1)).toEqual(88);
    expect(s2.find((n) => n > 1, 2)).toEqual(13);
    expect(s2.find((n) => n > 1, 3)).toEqual(undefined);
    expect(s2.find((n) => n === 17, 3)).toEqual(undefined);
  });

  test("at", () => {
    const s1 = SortedList.from([0, 88, 1, -555, 13, 88], asc);
    expect(s1.at(-1)).toEqual(undefined);
    expect(s1.at(0)).toEqual(-555);
    expect(s1.at(1)).toEqual(0);
    expect(s1.at(2)).toEqual(1);
    expect(s1.at(3)).toEqual(13);
    expect(s1.at(4)).toEqual(88);
    expect(s1.at(5)).toEqual(88);
    expect(s1.at(6)).toEqual(undefined);

    const s2 = SortedList.from([0, 88, 1, -555, 13, 88], desc);
    expect(s2.at(-1)).toEqual(undefined);
    expect(s2.at(0)).toEqual(88);
    expect(s2.at(1)).toEqual(88);
    expect(s2.at(2)).toEqual(13);
    expect(s2.at(3)).toEqual(1);
    expect(s2.at(4)).toEqual(0);
    expect(s2.at(5)).toEqual(-555);
    expect(s2.at(6)).toEqual(undefined);
  });

  test("findRightmost", () => {
    const s1 = SortedList.from([-555, 0, 1, 13, 88, 88], asc);
    expect(s1.findRight((n) => n <= 0)).toEqual(0);
    expect(s1.findRight((n) => n > 1)).toEqual(88);
    expect(s1.findRight((n) => n === 17)).toEqual(undefined);
    const s2 = SortedList.from([-555, 0, 1, 13, 88, 88], desc);
    expect(s2.findRight((n) => n <= 0)).toEqual(-555);
    expect(s2.findRight((n) => n > 1)).toEqual(13);
    expect(s2.findRight((n) => n === 17)).toEqual(undefined);
  });

  test("findRightmost with start index", () => {
    const s1 = SortedList.from([-555, 0, 1, 13, 88, 88], asc);
    expect(s1.findRight((n) => n <= 0, 999)).toEqual(0);
    expect(s1.findRight((n) => n <= 0, 7)).toEqual(0);
    expect(s1.findRight((n) => n <= 0, 6)).toEqual(0);
    expect(s1.findRight((n) => n <= 0, 5)).toEqual(0);
    expect(s1.findRight((n) => n <= 0, 4)).toEqual(0);
    const s2 = SortedList.from([-555, 0, 1, 13, 88, 88], desc);
    expect(s2.findRight((n) => n <= 0, 999)).toEqual(-555);
    expect(s2.findRight((n) => n <= 0, 7)).toEqual(-555);
    expect(s2.findRight((n) => n <= 0, 6)).toEqual(-555);
    expect(s2.findRight((n) => n <= 0, 5)).toEqual(-555);
    expect(s2.findRight((n) => n <= 0, 4)).toEqual(0);
    expect(s2.findRight((n) => n <= 0, 3)).toEqual(undefined);
  });

  test("accessing the raw internal array", () => {
    const s1 = SortedList.from([3, 6, 7, 1, 0, 1, 0, 99, -13, -1], asc);
    expect(s1.rawArray).toEqual([-13, -1, 0, 0, 1, 1, 3, 6, 7, 99]);

    const s2 = SortedList.from([3, 6, 7, 1, 0, 1, 0, 99, -13, -1], desc);
    expect(s2.rawArray).toEqual([99, 7, 6, 3, 1, 1, 0, 0, -1, -13]);
  });

  test("cloning sorted lists", () => {
    const s1 = SortedList.from([3, 6, 7, 1, 0, 1, 0, 99, -13, -1], asc);
    s1.add(42);

    const s2 = s1.clone();
    s2.remove(0);
    s2.remove(0);
    s2.remove(1);
    s2.remove(1);
    s2.add(777777);

    expect(Array.from(s1)).toEqual([-13, -1, 0, 0, 1, 1, 3, 6, 7, 42, 99]);
    expect(Array.from(s2)).toEqual([-13, -1, 3, 6, 7, 42, 99, 777777]);
  });

  test("SortedList.from() will sort the input and keep it sorted automatically (asc)", () => {
    expect(Array.from(SortedList.from([3, 1, 2], asc))).toEqual([1, 2, 3]);
    expect(Array.from(SortedList.from(["world", "hello"], asc))).toEqual([
      "hello",
      "world",
    ]);
    expect(
      Array.from(
        SortedList.from(
          [{ id: 1 }, { id: 2 }, { id: -99 }],
          (a, b) => a.id < b.id
        )
      )
    ).toEqual([{ id: -99 }, { id: 1 }, { id: 2 }]);

    fc.assert(
      fc.property(
        fc.array(fc.nat()),

        (arr) => {
          const sortedArr = [...arr].sort((a, b) => a - b);
          expect(Array.from(SortedList.from(arr, asc))).toEqual(sortedArr);
        }
      )
    );
  });

  test("SortedList.from() will sort the input and keep it sorted automatically (desc)", () => {
    expect(Array.from(SortedList.from([3, 1, 2], desc))).toEqual([3, 2, 1]);
    expect(Array.from(SortedList.from(["world", "hello"], desc))).toEqual([
      "world",
      "hello",
    ]);
    expect(
      Array.from(
        SortedList.from(
          [{ id: 1 }, { id: 2 }, { id: -99 }],
          (a, b) => b.id < a.id
        )
      )
    ).toEqual([{ id: 2 }, { id: 1 }, { id: -99 }]);

    fc.assert(
      fc.property(
        fc.array(fc.nat()),

        (arr) => {
          const descSortedArr = [...arr].sort((a, b) => b - a);
          expect(Array.from(SortedList.from(arr, desc))).toEqual(descSortedArr);
        }
      )
    );
  });

  test("Static method .fromAlreadySorted won't sort (garbage in, garbage out)", () => {
    expect(Array.from(SortedList.fromAlreadySorted([3, 1, 2], asc))).toEqual([
      3, 1, 2,
    ]);
    expect(
      Array.from(SortedList.fromAlreadySorted(["world", "hello"], asc))
    ).toEqual(["world", "hello"]);

    fc.assert(
      fc.property(
        fc.array(fc.nat()),

        (arr) => {
          expect(Array.from(SortedList.fromAlreadySorted(arr, asc))).toEqual(
            arr
          );
        }
      )
    );
  });

  test("Static convenience method .with() produces empty lists", () => {
    expect(Array.from(SortedList.with(asc))).toEqual([]);
    expect(Array.from(SortedList.with(desc))).toEqual([]);
  });

  describe("reposition", () => {
    test("mutating sort key in-place and repositioning keeps list sorted", () => {
      const items = [
        { id: "a", priority: 4 },
        { id: "b", priority: 3 },
        { id: "c", priority: 2 },
        { id: "d", priority: 1 },
      ];
      const s = SortedList.from(items, (a, b) => a.priority > b.priority);
      expect(Array.from(s).map((x) => x.id)).toEqual(["a", "b", "c", "d"]);

      // Mutate "b" to have highest priority
      const b = s.at(1)!;
      b.priority = 10;
      const newIdx = s.reposition(b);

      expect(newIdx).toBe(0);
      expect(Array.from(s).map((x) => x.id)).toEqual(["b", "a", "c", "d"]);
    });

    test("repositioning to the back", () => {
      const items = [
        { id: "a", priority: 3 },
        { id: "b", priority: 2 },
        { id: "c", priority: 1 },
      ];
      const s = SortedList.from(items, (a, b) => a.priority > b.priority);
      expect(Array.from(s).map((x) => x.id)).toEqual(["a", "b", "c"]);

      // Mutate "a" to have lowest priority
      const a = s.at(0)!;
      a.priority = 0;
      const newIdx = s.reposition(a);

      expect(newIdx).toBe(2);
      expect(Array.from(s).map((x) => x.id)).toEqual(["b", "c", "a"]);
    });

    test("repositioning to the front", () => {
      const items = [
        { id: "a", priority: 3 },
        { id: "b", priority: 2 },
        { id: "c", priority: 1 },
      ];
      const s = SortedList.from(items, (a, b) => a.priority > b.priority);
      expect(Array.from(s).map((x) => x.id)).toEqual(["a", "b", "c"]);

      // Mutate "b" to have highest priority
      const b = s.at(1)!;
      b.priority = 9999;
      const newIdx = s.reposition(b);

      expect(newIdx).toBe(0);
      expect(Array.from(s).map((x) => x.id)).toEqual(["b", "a", "c"]);
    });

    test("throws for item not in list", () => {
      const s = SortedList.from([1, 2, 3], asc);
      expect(() => s.reposition(99)).toThrow(
        "Cannot reposition item that is not in the list"
      );
      expect(Array.from(s)).toEqual([1, 2, 3]); // unchanged
    });

    // Regression: reposition() must be equivalent to remove() + add()
    test("reposition equals remove + add (counterexample from property test)", () => {
      const lt = (
        a: { id: number; key: number },
        b: { id: number; key: number }
      ) => a.key < b.key;

      const items = [
        { id: 0, key: 0 },
        { id: 1, key: 0 },
        { id: 2, key: 19 },
      ];

      // Approach 1: mutate + reposition
      const s1 = SortedList.from(structuredClone(items), lt);
      const item1 = s1.at(0)!;
      item1.key = 19;
      s1.reposition(item1);

      // Approach 2: remove + mutate + add
      const s2 = SortedList.from(structuredClone(items), lt);
      const item2 = s2.at(0)!;
      s2.remove(item2);
      item2.key = 19;
      s2.add(item2);

      // Both must give same result
      expect(Array.from(s1)).toEqual(Array.from(s2));
    });

    test("mutate + reposition always equals remove + mutate + add", () => {
      fc.assert(
        fc.property(
          fc.array(fc.record({ id: fc.nat(), key: fc.nat() }), {
            minLength: 1,
          }),
          fc.nat(),
          fc.nat(),

          (items, indexSeed, newKey) => {
            const lt = (a: { key: number }, b: { key: number }) =>
              a.key < b.key;
            const cmp = (a: { key: number }, b: { key: number }) =>
              a.key - b.key;

            // Clone items for both approaches
            const items1 = structuredClone(items);
            const items2 = structuredClone(items);

            // Approach 1: SortedList with mutate-in-place + reposition
            const sortedList = SortedList.from(items1, lt);
            const index = indexSeed % sortedList.length;
            const item1 = sortedList.at(index)!;
            item1.key = newKey;
            sortedList.reposition(item1);

            // Approach 2: plain array with remove + mutate + push + sort
            const arr = items2.slice().sort(cmp);
            const item2 = arr[index];
            arr.splice(index, 1);
            item2.key = newKey;
            arr.push(item2);
            arr.sort(cmp);

            // Both should produce same result
            expect(Array.from(sortedList)).toEqual(arr);
          }
        )
      );
    });
  });

  test("will keep a sorted list sorted, no matter what elements are added (asc)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.nat()),
        fc.array(fc.nat()),

        (input, valuesToAdd) => {
          const sortedList = SortedList.from(input, asc); // Our thing
          const jsSortedArr = [...input].sort((a, b) => a - b); // For comparison

          expect(Array.from(sortedList)).toEqual(jsSortedArr);
          for (const value of valuesToAdd) {
            jsSortedArr.push(value);
            jsSortedArr.sort((a, b) => a - b);

            sortedList.add(value);
            expect(Array.from(sortedList)).toEqual(jsSortedArr);
          }
        }
      )
    );
  });

  test("will keep a sorted list sorted, no matter what elements are added (desc)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.nat()),
        fc.array(fc.nat()),

        (input, valuesToAdd) => {
          const sortedList = SortedList.from(input, desc); // Our thing
          const jsDescSortedArr = [...input].sort((a, b) => b - a); // For comparison

          expect(Array.from(sortedList)).toEqual(jsDescSortedArr);
          for (const value of valuesToAdd) {
            jsDescSortedArr.push(value);
            jsDescSortedArr.sort((a, b) => b - a);

            sortedList.add(value);
            expect(Array.from(sortedList)).toEqual(jsDescSortedArr);
          }
        }
      )
    );
  });

  test("test with more complex data structures (asc)", () => {
    const thread = fc.record({
      id: fc.nat(),
      updatedAt: fc.date({ noInvalidDate: true }),
    });

    fc.assert(
      fc.property(
        fc.array(thread, { maxLength: 10_000 }),
        fc.array(thread, { maxLength: 10_000 }),

        (threads, threadsToAdd) => {
          const sortedList = SortedList.from(
            threads,
            (t1, t2) => t1.updatedAt < t2.updatedAt
          ); // Our thing
          const jsSortedArr = [...threads].sort(
            (t1, t2) => t1.updatedAt.getTime() - t2.updatedAt.getTime()
          ); // For comparison

          expect(Array.from(sortedList)).toEqual(jsSortedArr);
          for (const newThread of threadsToAdd) {
            jsSortedArr.push(newThread);
            jsSortedArr.sort(
              (t1, t2) => t1.updatedAt.getTime() - t2.updatedAt.getTime()
            ); // For comparison

            sortedList.add(newThread);
            expect(Array.from(sortedList)).toEqual(jsSortedArr);
          }
        }
      )
    );
  });

  test("test with more complex data structures (desc)", () => {
    const thread = fc.record({
      id: fc.nat(),
      updatedAt: fc.date({ noInvalidDate: true }),
    });

    fc.assert(
      fc.property(
        fc.array(thread, { maxLength: 10_000 }),
        fc.array(thread, { maxLength: 10_000 }),

        (threads, threadsToAdd) => {
          const sortedList = SortedList.from(
            threads,
            (t1, t2) => t2.updatedAt < t1.updatedAt
          ); // Our thing
          const jsDescSortedArr = [...threads].sort(
            (t1, t2) => t2.updatedAt.getTime() - t1.updatedAt.getTime()
          ); // For comparison

          expect(Array.from(sortedList)).toEqual(jsDescSortedArr);
          for (const newThread of threadsToAdd) {
            jsDescSortedArr.push(newThread);
            jsDescSortedArr.sort(
              (t1, t2) => t2.updatedAt.getTime() - t1.updatedAt.getTime()
            ); // For comparison

            sortedList.add(newThread);
            expect(Array.from(sortedList)).toEqual(jsDescSortedArr);
          }
        }
      )
    );
  });

  describe("bisectLeft", () => {
    test("empty list", () => {
      const s = SortedList.from<number>([], asc);
      expect(s.bisectLeft((n) => n < 5)).toBe(0);
    });

    test("finds the index of the first item that isn't before the target", () => {
      const s = SortedList.from([10, 20, 30], asc);
      expect(s.bisectLeft((n) => n < 5)).toBe(0);
      expect(s.bisectLeft((n) => n < 10)).toBe(0);
      expect(s.bisectLeft((n) => n < 11)).toBe(1);
      expect(s.bisectLeft((n) => n < 20)).toBe(1);
      expect(s.bisectLeft((n) => n < 30)).toBe(2);
      expect(s.bisectLeft((n) => n < 31)).toBe(3);
    });

    test("finds the index right after the target when using <=", () => {
      const s = SortedList.from([10, 20, 30], asc);
      expect(s.bisectLeft((n) => n <= 5)).toBe(0);
      expect(s.bisectLeft((n) => n <= 10)).toBe(1);
      expect(s.bisectLeft((n) => n <= 11)).toBe(1);
      expect(s.bisectLeft((n) => n <= 20)).toBe(2);
      expect(s.bisectLeft((n) => n <= 30)).toBe(3);
      expect(s.bisectLeft((n) => n <= 31)).toBe(3);
    });

    test("finds the leftmost item in a run of equal items", () => {
      const s = SortedList.from([1, 5, 5, 5, 9], asc);
      expect(s.bisectLeft((n) => n < 5)).toBe(1);
      expect(s.bisectLeft((n) => n <= 5)).toBe(4); // right after the run
    });

    test("only looks at a logarithmic number of items", () => {
      const s = SortedList.from(
        Array.from({ length: 1000 }, (_, i) => i),
        asc
      );
      let calls = 0;
      const index = s.bisectLeft((n) => {
        calls++;
        return n < 777;
      });
      expect(index).toBe(777);
      expect(calls).toBeLessThanOrEqual(10);
    });
  });

  describe("indexOf", () => {
    test("present / absent by value (primitives)", () => {
      const s = SortedList.from([10, 20, 30], asc);
      expect(s.indexOf(10)).toBe(0);
      expect(s.indexOf(20)).toBe(1);
      expect(s.indexOf(30)).toBe(2);
      expect(s.indexOf(5)).toBe(-1);
      expect(s.indexOf(25)).toBe(-1);
      expect(s.indexOf(35)).toBe(-1);
      expect(SortedList.from<number>([], asc).indexOf(1)).toBe(-1);
    });

    test("returns the leftmost index in a run of equal values", () => {
      const s = SortedList.from([1, 5, 5, 5, 9], asc);
      expect(s.indexOf(5)).toBe(1);
    });

    test("matches by identity within a run of equal keys", () => {
      const lt = (a: { k: number }, b: { k: number }) => a.k < b.k;
      const [x, y, z] = [{ k: 5 }, { k: 5 }, { k: 5 }];
      const s = SortedList.from([{ k: 1 }, x, y, z, { k: 9 }], lt);
      expect(s.indexOf(x)).toBe(1);
      expect(s.indexOf(y)).toBe(2);
      expect(s.indexOf(z)).toBe(3);
      expect(s.indexOf({ k: 5 })).toBe(-1);
    });

    test("only looks at a logarithmic number of items", () => {
      let calls = 0;
      const s = SortedList.fromAlreadySorted(
        Array.from({ length: 1000 }, (_, i) => i),
        (a, b) => {
          calls++;
          return a < b;
        }
      );
      expect(s.indexOf(777)).toBe(777);
      expect(calls).toBeLessThanOrEqual(12);
    });
  });

  describe("includes", () => {
    test("empty list", () => {
      expect(SortedList.from<number>([], asc).includes(13)).toBe(false);
    });

    test("present / absent by value (primitives)", () => {
      const s = SortedList.from([1, 3, 5, 7], asc);
      expect(s.includes(1)).toBe(true); // first
      expect(s.includes(7)).toBe(true); // last
      expect(s.includes(5)).toBe(true); // middle
      expect(s.includes(4)).toBe(false); // gap
      expect(s.includes(0)).toBe(false); // below min
      expect(s.includes(9)).toBe(false); // above max
    });

    test("matches by identity, not by sort key", () => {
      const lt = (a: { k: number }, b: { k: number }) => a.k < b.k;
      const a = { k: 1 };
      const b = { k: 2 };
      const s = SortedList.from([a, b], lt);

      expect(s.includes(a)).toBe(true);
      expect(s.includes(b)).toBe(true);
      // Same sort key, different object: not present.
      expect(s.includes({ k: 1 })).toBe(false);
      // The crux of the bump fix: a node removed from the list (but whose stale
      // key still collides with a live one) must report absent.
      const removed = { k: 2 };
      expect(s.includes(removed)).toBe(false);
    });

    test("finds the exact object within a run of equal keys", () => {
      const lt = (a: { k: number }, b: { k: number }) => a.k < b.k;
      const dupes = [{ k: 5 }, { k: 5 }, { k: 5 }];
      const s = SortedList.from([{ k: 1 }, ...dupes, { k: 9 }], lt);

      for (const d of dupes) {
        expect(s.includes(d)).toBe(true);
      }
      expect(s.includes({ k: 5 })).toBe(false); // impostor with the same key
    });

    test("reflects add / remove", () => {
      const s = SortedList.from<number>([], asc);
      expect(s.includes(42)).toBe(false);
      s.add(42);
      expect(s.includes(42)).toBe(true);
      s.remove(42);
      expect(s.includes(42)).toBe(false);
    });
  });
});
