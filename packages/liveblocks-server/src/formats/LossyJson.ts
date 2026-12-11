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

import type { SnapshotStyle } from "~/formats/streamSnapshot";
import { streamSnapshot } from "~/formats/streamSnapshot";
import type { IReadableSnapshot } from "~/interfaces";

const lossyJsonStyle: SnapshotStyle = {
  objectOpen: "{",
  objectClose: "}",
  listOpen: "[",
  listClose: "]",
  mapOpen: "{",
  mapClose: "}",
  leaf: (node) => JSON.stringify(node.data),
};

/**
 * Serialize a storage snapshot to a simple JSON representation. This format is
 * easy to consume but lossy — the original storage structure cannot be
 * reconstructed from it, so it's an output-only format.
 *
 * This generator yields text chunks that together, when concatenated, form the
 * output JSON document.
 */
export function snapshotToLossyJson(
  snapshot: IReadableSnapshot
): Generator<string, void, never> {
  return streamSnapshot(snapshot, lossyJsonStyle);
}
