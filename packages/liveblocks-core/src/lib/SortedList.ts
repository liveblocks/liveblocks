/**
 * Returns the insertion index for the given item.
 */
function bisectRight<T>(arr: readonly T[], x: T, lt: (a: T, b: T) => boolean) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >> 1); // equiv of Math.floor((lo + hi) / 2)
    if (lt(x, arr[mid])) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
}

/**
 * A datastructure to keep elements in ascending order, as defined by the "less
 * than" function you provide. The elements will be ordered according to
 * whatever you define as the "less than" for this element type, so that every
 * element is less than its successor in the list.
 *
 * const sorted = SortedList.from(
 *   [{ id: 4 }, { id: 1 }, { id: 9 }, { id: 4 }],
 *   (a, b) => a.id < b.id)
 * )
 * sorted.add({ id: 5 })
 * sorted.remove({ id: 4 })  // Assuming it's the same obj ref!
 *
 * Array.from(sorted)
 * [{ id: 1 }, { id: 4 }, { id: 5 }, { id: 9 }])
 */
export class SortedList<T> {
  #data: T[];
  #lt: (a: T, b: T) => boolean;

  private constructor(alreadySortedList: T[], lt: (a: T, b: T) => boolean) {
    this.#lt = lt;
    this.#data = alreadySortedList;
  }

  /**
   * Creates an empty SortedList with the given "less than" function.
   */
  public static with<T>(lt: (a: T, b: T) => boolean): SortedList<T> {
    return SortedList.fromAlreadySorted([], lt);
  }

  public static from<T>(
    arr: readonly T[],
    lt: (a: T, b: T) => boolean
  ): SortedList<T> {
    const sorted = new SortedList([], lt);
    for (const item of arr) {
      sorted.add(item);
    }
    return sorted;
  }

  public static fromAlreadySorted<T>(
    alreadySorted: T[],
    lt: (a: T, b: T) => boolean
  ): SortedList<T> {
    return new SortedList(alreadySorted, lt);
  }

  /**
   * Clones the sorted list to a new instance.
   */
  public clone(): SortedList<T> {
    return new SortedList(this.#data.slice(), this.#lt);
  }

  /**
   * Adds a new item to the sorted list, such that it remains sorted.
   * Returns the index where the item was inserted.
   */
  add(value: T): number {
    const idx = bisectRight(this.#data, value, this.#lt);
    this.#data.splice(idx, 0, value);
    return idx;
  }

  /**
   * Removes all values from the sorted list, making it empty again.
   * Returns whether the list was mutated or not.
   */
  clear(): boolean {
    const hadData = this.#data.length > 0;
    this.#data.length = 0;
    return hadData;
  }

  /**
   * Removes the first value matching the predicate.
   * Returns whether the list was mutated or not.
   */
  removeBy(
    predicate: (item: T) => boolean,
    limit: number = Number.POSITIVE_INFINITY
  ): boolean {
    let deleted = 0;
    for (let i = 0; i < this.#data.length; i++) {
      if (predicate(this.#data[i])) {
        this.#data.splice(i, 1);
        deleted++;
        if (deleted >= limit) {
          break;
        } else {
          i--;
        }
      }
    }
    return deleted > 0;
  }

  /**
   * Removes the given value from the sorted list, if it exists. The given
   * value must be `===` to one of the list items. Only the first entry will be
   * removed if the element exists in the sorted list multiple times.
   *
   * Returns whether the list was mutated or not.
   */
  remove(value: T): boolean {
    const idx = this.#data.indexOf(value);
    if (idx >= 0) {
      this.#data.splice(idx, 1);
      return true;
    }
    return false;
  }

  /**
   * Removes the item at the given index.
   * Returns the removed item, or undefined if index is out of bounds.
   */
  removeAt(index: number): T | undefined {
    if (index < 0 || index >= this.#data.length) {
      return undefined;
    }
    const [removed] = this.#data.splice(index, 1);
    return removed;
  }

  /**
   * Inserts an item at the given index. The caller must ensure that this keeps
   * the list sorted. Use this over add() to control the order of items that
   * have the same sort key.
   */
  insertAt(index: number, value: T): void {
    this.#data.splice(index, 0, value);
  }

  /**
   * Repositions an item to maintain sorted order after its sort key has
   * been mutated in-place. For example:
   *
   *   const item = sorted.at(3);
   *   item.updatedAt = new Date();  // mutate the item's sort key in-place
   *   sorted.reposition(item);      // restore sorted order
   *
   * Returns the new index of the item. Throws if the item is not in the list.
   *
   * Semantically equivalent to remove(value) + add(value), but optimized
   * to avoid array shifting when the item only moves a short distance.
   */
  reposition(value: T): number {
    const oldIdx = this.#data.indexOf(value);
    if (oldIdx < 0) {
      throw new Error("Cannot reposition item that is not in the list");
    }

    // Quick check: if already in valid position, no need to move.
    // Valid means: prev < value < next (matching bisectRight insertion point)
    const prev = this.#data[oldIdx - 1];
    const next = this.#data[oldIdx + 1];
    const validLeft = prev === undefined || this.#lt(prev, value);
    const validRight = next === undefined || this.#lt(value, next);
    if (validLeft && validRight) {
      return oldIdx;
    }

    let newIdx = oldIdx;

    // Try moving left (value < prev means we're out of order on the left)
    while (newIdx > 0 && this.#lt(value, this.#data[newIdx - 1])) {
      this.#data[newIdx] = this.#data[newIdx - 1];
      newIdx--;
    }

    if (newIdx < oldIdx) {
      this.#data[newIdx] = value;
      return newIdx;
    }

    // Try moving right (next <= value means we need to move past it)
    while (
      newIdx < this.#data.length - 1 &&
      !this.#lt(value, this.#data[newIdx + 1])
    ) {
      this.#data[newIdx] = this.#data[newIdx + 1];
      newIdx++;
    }

    if (newIdx !== oldIdx) {
      this.#data[newIdx] = value;
    }

    return newIdx;
  }

  at(index: number): T | undefined {
    return this.#data[index];
  }

  get length(): number {
    return this.#data.length;
  }

  /**
   * Returns the index of the first item for which `isBefore` returns false, or
   * the length of the list if there is none. O(log n).
   *
   * Use this to look up items by their sort key. `isBefore` must be consistent
   * with the sort order: true for all items before the returned index, and
   * false for all items from there.
   */
  bisectLeft(isBefore: (item: T) => boolean): number {
    let lo = 0;
    let hi = this.#data.length;
    while (lo < hi) {
      const mid = lo + ((hi - lo) >> 1);
      if (isBefore(this.#data[mid])) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  /**
   * Returns the index of the given value, by identity, or -1 if not present.
   * O(log n) plus the length of any run of items that share its sort key
   * (normally 1). Bisects on the value's own key, so it only finds values
   * sitting at their sorted position, which is true for any item currently in
   * the list.
   */
  indexOf(value: T): number {
    for (
      let i = this.bisectLeft((item) => this.#lt(item, value));
      i < this.#data.length && !this.#lt(value, this.#data[i]);
      i++
    ) {
      if (this.#data[i] === value) {
        return i;
      }
    }
    return -1;
  }

  /** Whether the given value is present, by identity. See indexOf(). */
  includes(value: T): boolean {
    return this.indexOf(value) !== -1;
  }

  *filter(predicate: (value: T) => boolean): IterableIterator<T> {
    for (const item of this.#data) {
      if (predicate(item)) {
        yield item;
      }
    }
  }

  // XXXX If we keep this, add unit tests. Or remove it.
  *findAllRight(
    predicate: (value: T, index: number) => unknown
  ): IterableIterator<T> {
    for (let i = this.#data.length - 1; i >= 0; i--) {
      const item = this.#data[i];
      if (predicate(item, i)) {
        yield item;
      }
    }
  }

  [Symbol.iterator](): IterableIterator<T> {
    return this.#data[Symbol.iterator]();
  }

  *iterReversed(): IterableIterator<T> {
    for (let i = this.#data.length - 1; i >= 0; i--) {
      yield this.#data[i];
    }
  }

  /** Finds the leftmost item that matches the predicate. */
  find(
    predicate: (value: T, index: number) => unknown,
    start?: number
  ): T | undefined {
    const idx = this.#findIndex(predicate, start);
    return idx > -1 ? this.#data.at(idx)! : undefined; // eslint-disable-line no-restricted-syntax
  }

  /**
   * Finds the leftmost index that matches the predicate. Scans from left to
   * right, so works for any predicate. To look up items by their sort key, use
   * bisectLeft(), which is faster.
   */
  #findIndex(
    predicate: (value: T, index: number) => unknown,
    start = 0
  ): number {
    for (let i = Math.max(0, start); i < this.#data.length; i++) {
      if (predicate(this.#data[i], i)) {
        return i;
      }
    }
    return -1;
  }

  /** Finds the rightmost item that matches the predicate. */
  findRight(
    predicate: (value: T, index: number) => unknown,
    start?: number
  ): T | undefined {
    const idx = this.findIndexRight(predicate, start);
    return idx > -1 ? this.#data.at(idx)! : undefined; // eslint-disable-line no-restricted-syntax
  }

  /** Finds the rightmost index that matches the predicate. */
  findIndexRight(
    predicate: (value: T, index: number) => unknown,
    start = this.#data.length - 1
  ): number {
    for (let i = Math.min(start, this.#data.length - 1); i >= 0; i--) {
      if (predicate(this.#data[i], i)) {
        return i;
      }
    }
    return -1;
  }

  get rawArray(): readonly T[] {
    return this.#data;
  }
}
