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
  JsonObject,
  ObjectStorageNode,
  PlainLson,
  PlainLsonFields,
  PlainLsonFile,
  PlainLsonList,
  PlainLsonMap,
  PlainLsonObject,
  PlainLsonText,
  RootStorageNode,
  SerializedList,
  StorageNode,
} from "@liveblocks/core";
import {
  assertNever,
  CrdtType,
  isJsonObject,
  makePosition,
} from "@liveblocks/core";

import type { SnapshotStyle } from "~/formats/streamSnapshot";
import { streamSnapshot } from "~/formats/streamSnapshot";
import type { IReadableSnapshot } from "~/interfaces";

const SERVER_INIT_OP_PREFIX = "si";

function generateId(state: { clock: number }) {
  return `${SERVER_INIT_OP_PREFIX}:${state.clock++}`;
}

function isSpecialPlainLsonValue(
  value: PlainLson
): value is
  | PlainLsonObject
  | PlainLsonMap
  | PlainLsonList
  | PlainLsonText
  | PlainLsonFile {
  return isJsonObject(value) && value.liveblocksType !== undefined;
}

/**
 * Generator that yields NodeTuples for a JSON value.
 * Always yields parent nodes before their children.
 */
function* iterJson(
  key: string,
  data: PlainLson,
  parent: StorageNode,
  state: { clock: number }
): Generator<StorageNode, void, undefined> {
  if (isSpecialPlainLsonValue(data)) {
    switch (data.liveblocksType) {
      case "LiveObject":
        yield* iterObjectInner(key, data.data, parent, state);
        return;

      case "LiveList":
        yield* iterList(key, data.data, parent, state);
        return;

      case "LiveMap":
        yield* iterMap(key, data.data, parent, state);
        return;

      case "LiveText":
        yield [
          generateId(state),
          {
            type: CrdtType.TEXT,
            data: data.data,
            version: data.version ?? 0,
            parentId: parent[0],
            parentKey: key,
          },
        ];
        return;

      case "LiveFile":
        yield [
          generateId(state),
          {
            type: CrdtType.FILE,
            data: data.data,
            parentId: parent[0],
            parentKey: key,
          },
        ];
        return;

      // istanbul ignore next
      default:
        assertNever(data, "Unknown `liveblocksType` field");
    }
  } else {
    yield [
      generateId(state),
      {
        type: CrdtType.REGISTER,
        data,
        parentId: parent[0],
        parentKey: key,
      },
    ];
  }
}

/**
 * Generator that yields NodeTuples for a LiveMap.
 * Yields the map node first, then its children.
 */
function* iterMap(
  key: string,
  map: PlainLsonFields,
  parent: StorageNode,
  state: { clock: number }
): Generator<StorageNode, void, undefined> {
  const mapTuple: StorageNode = [
    generateId(state),
    { type: CrdtType.MAP, parentId: parent[0], parentKey: key },
  ];

  // Yield the map node first (parent before children)
  yield mapTuple;

  // Then yield all children
  for (const [subKey, subValue] of Object.entries(map)) {
    yield* iterJson(subKey, subValue, mapTuple, state);
  }
}

/**
 * Generator that yields NodeTuples for a LiveList.
 * Yields the list node first, then its children.
 */
function* iterList(
  key: string,
  list: PlainLson[],
  parent: StorageNode,
  state: { clock: number }
): Generator<StorageNode, void, undefined> {
  const id = generateId(state);
  const crdt: SerializedList = {
    type: CrdtType.LIST,
    parentId: parent[0],
    parentKey: key,
  };
  const listTuple: StorageNode = [id, crdt];

  // Yield the list node first (parent before children)
  yield listTuple;

  // Then yield all children
  let position = makePosition();
  for (const subValue of list) {
    yield* iterJson(position, subValue, listTuple, state);
    position = makePosition(position);
  }
}

/**
 * Generator that yields NodeTuples for a LiveObject.
 * Yields the object node first, then its children.
 *
 * Note: The object's data field is populated with non-special values
 * (primitives, arrays, plain objects), while special values (LiveObject,
 * LiveList, LiveMap) are yielded as separate nodes.
 */
function* iterObjectInner(
  key: string,
  value: PlainLsonFields,
  parent: StorageNode | null,
  state: { clock: number }
): Generator<StorageNode, void, undefined> {
  // First pass: collect non-special data and identify special children
  const data: JsonObject = {};
  const specialChildren: Array<[string, PlainLson]> = [];

  for (const [subKey, subValue] of Object.entries(value)) {
    if (isSpecialPlainLsonValue(subValue)) {
      specialChildren.push([subKey, subValue]);
    } else {
      data[subKey] = subValue;
    }
  }

  // Create the object tuple with collected data
  const objectTuple: RootStorageNode | ObjectStorageNode =
    parent !== null
      ? [
          generateId(state),
          {
            type: CrdtType.OBJECT,
            data,
            parentId: parent[0],
            parentKey: key,
          },
        ]
      : ["root", { type: CrdtType.OBJECT, data }];

  // Yield the object node first (parent before children)
  yield objectTuple;

  // Then yield all special children
  for (const [subKey, subValue] of specialChildren) {
    yield* iterJson(subKey, subValue, objectTuple, state);
  }
}

/**
 * Transform a "Plain LSON" document to a lazy NodeStream. Used to initialize
 * the storage with a predefined state.
 * Always emits parent nodes before their children.
 */
export function* plainLsonToNodeStream(
  root: PlainLsonObject
): Generator<StorageNode, void, undefined> {
  const state = { clock: 1 };
  yield* iterObjectInner("root", root.data, null, state);
}

// ---------------------------------------------------------------------------
// Serialization: yields string chunks that concatenate to JSON.
// ---------------------------------------------------------------------------

const plainLsonStyle: SnapshotStyle = {
  objectOpen: '{"liveblocksType":"LiveObject","data":{',
  objectClose: "}}",
  listOpen: '{"liveblocksType":"LiveList","data":[',
  listClose: "]}",
  mapOpen: '{"liveblocksType":"LiveMap","data":{',
  mapClose: "}}",
  leaf(node) {
    switch (node.type) {
      case CrdtType.REGISTER:
        return JSON.stringify(node.data);
      case CrdtType.TEXT:
        return JSON.stringify({ liveblocksType: "LiveText", data: node.data });
      case CrdtType.FILE:
        return `{"liveblocksType":"LiveFile","data":${JSON.stringify(node.data)}}`;
      default:
        return assertNever(node, "Unknown node type");
    }
  },
};

/**
 * Serialize a storage snapshot to "Plain LSON" format. Yields string chunks
 * that, when concatenated, form a valid JSON string representing the storage
 * document.
 */
export function snapshotToPlainLson(
  snapshot: IReadableSnapshot
): Generator<string, void, never> {
  return streamSnapshot(snapshot, plainLsonStyle);
}
