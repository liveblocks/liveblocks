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

import type { SerializedChild } from "@liveblocks/core";
import { CrdtType } from "@liveblocks/core";

import type { IReadableSnapshot } from "~/interfaces";

type LeafNode = Exclude<
  SerializedChild,
  { type: CrdtType.OBJECT | CrdtType.LIST | CrdtType.MAP }
>;

/** Chunks are yielded once they reach this many characters. */
const CHUNK_SIZE = 64 * 1024;

/**
 * How a serialization format writes each kind of node. Containers are written
 * as `open`, then their children (separated by commas, prefixed by
 * `"key":` for objects and maps), then `close`.
 */
export type SnapshotStyle = {
  /** Opening text of a LiveObject, up to its first field. */
  objectOpen: string;
  objectClose: string;
  listOpen: string;
  listClose: string;
  mapOpen: string;
  mapClose: string;
  /** A register, LiveText or LiveFile node. */
  leaf(node: LeafNode): string;
};

type Frame = {
  children: Iterator<[key: string, childId: string]>;
  /** The next child to write, already pulled from `children` */
  next: IteratorResult<[key: string, childId: string]>;
  keyed: boolean;
  comma: boolean;
  close: string;
};

/**
 * Serializes a storage snapshot depth-first, yielding text chunks of about
 * CHUNK_SIZE characters that concatenate to the full JSON document. Walks
 * the tree with an explicit stack instead of nested generators, which keeps
 * the per-node overhead low enough to be as fast as building the whole
 * document in memory and calling JSON.stringify().
 *
 * Destroys the snapshot when done (or when the consumer stops early).
 */
export function* streamSnapshot(
  snapshot: IReadableSnapshot,
  style: SnapshotStyle
): Generator<string, void, never> {
  try {
    let buf = "";
    const stack: Frame[] = [];

    // Peeks at the first child, so that childless containers don't need a stack
    // frame. Childless objects are the most common node in large documents, so
    // this is measurably faster than pushing a frame for every container.
    function writeContainer(
      id: string,
      open: string,
      fields: string,
      close: string,
      keyed: boolean
    ): void {
      const children = snapshot.iter_children(id)[Symbol.iterator]();
      const next = children.next();
      buf += open + fields;
      if (next.done) {
        buf += close;
      } else {
        stack.push({ children, next, keyed, comma: fields.length > 0, close });
      }
    }

    function writeObject(id: string, data: object): void {
      const fields = JSON.stringify(data).slice(1, -1);
      writeContainer(id, style.objectOpen, fields, style.objectClose, true);
    }

    function writeNode(id: string): void {
      const node = snapshot.get_node(id);
      if (node.type === CrdtType.OBJECT) {
        writeObject(id, node.data);
      } else if (node.type === CrdtType.LIST) {
        writeContainer(id, style.listOpen, "", style.listClose, false);
      } else if (node.type === CrdtType.MAP) {
        writeContainer(id, style.mapOpen, "", style.mapClose, true);
      } else {
        buf += style.leaf(node);
      }
    }

    writeObject("root", snapshot.get_root().data);
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const { next } = top;
      if (next.done) {
        buf += top.close;
        stack.pop();
      } else {
        const [key, childId] = next.value;
        top.next = top.children.next();
        if (top.comma) buf += ",";
        else top.comma = true;
        if (top.keyed) buf += `${JSON.stringify(key)}:`;
        writeNode(childId);
      }

      if (buf.length >= CHUNK_SIZE) {
        yield buf;
        buf = "";
      }
    }
    if (buf.length > 0) yield buf;
  } finally {
    snapshot.destroy();
  }
}
