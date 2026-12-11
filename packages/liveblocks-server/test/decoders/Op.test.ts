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

import { OpCode } from "@liveblocks/core";
import { describe, expect, test } from "vitest";

import { op } from "~/decoders/Op";

describe("LiveText op decoder", () => {
  test.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects unsafe CREATE_TEXT version %s",
    (version) => {
      expect(
        op.decode({
          type: OpCode.CREATE_TEXT,
          opId: "1:1",
          id: "1:1",
          parentId: "root",
          parentKey: "text",
          data: [["Hello"]],
          version,
        }).ok
      ).toBe(false);
    }
  );

  test.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects unsafe UPDATE_TEXT base version %s",
    (baseVersion) => {
      expect(
        op.decode({
          type: OpCode.UPDATE_TEXT,
          opId: "1:2",
          id: "1:1",
          baseVersion,
          ops: [{ type: "insert", index: 0, text: "Hello" }],
        }).ok
      ).toBe(false);
    }
  );

  test("rejects an unsafe authoritative UPDATE_TEXT version", () => {
    expect(
      op.decode({
        type: OpCode.UPDATE_TEXT,
        opId: "1:2",
        id: "1:1",
        baseVersion: 0,
        version: 0.5,
        ops: [{ type: "insert", index: 0, text: "Hello" }],
      }).ok
    ).toBe(false);
  });

  test("accepts non-negative safe LiveText versions", () => {
    expect(
      op.decode({
        type: OpCode.UPDATE_TEXT,
        opId: "1:2",
        id: "1:1",
        baseVersion: 0,
        version: Number.MAX_SAFE_INTEGER,
        ops: [{ type: "insert", index: 0, text: "Hello" }],
      }).ok
    ).toBe(true);
  });

  test("strips client-supplied recovery history and op-level history requests", () => {
    const request = {
      type: OpCode.UPDATE_TEXT,
      opId: "1:2",
      id: "1:1",
      baseVersion: 0,
      ops: [{ type: "insert", index: 0, text: "Hello" }],
    };
    expect(
      op.verify({
        ...request,
        includeTextHistory: true,
        history: [
          { version: 1, ops: [{ type: "delete", index: 0, length: 5 }] },
        ],
      })
    ).toEqual(request);
  });
});

describe("max key length", () => {
  const createOp = { opId: "1:1", id: "1:1", parentId: "root" };
  const file = {
    id: "fl_123456789012345678901",
    name: "a.txt",
    size: 1,
    mimeType: "text/plain",
  };

  test.each([
    ["CREATE_OBJECT", { ...createOp, type: OpCode.CREATE_OBJECT, data: {} }],
    ["CREATE_LIST", { ...createOp, type: OpCode.CREATE_LIST }],
    ["CREATE_MAP", { ...createOp, type: OpCode.CREATE_MAP }],
    ["CREATE_REGISTER", { ...createOp, type: OpCode.CREATE_REGISTER, data: 1 }],
    [
      "CREATE_TEXT",
      { ...createOp, type: OpCode.CREATE_TEXT, data: [["Hi"]], version: 0 },
    ],
    ["CREATE_FILE", { ...createOp, type: OpCode.CREATE_FILE, data: file }],
    ["SET_PARENT_KEY", { opId: "1:1", id: "1:1", type: OpCode.SET_PARENT_KEY }],
  ])("accepts up to 8192 characters in %s", (_, partialOp) => {
    expect(op.decode({ ...partialOp, parentKey: "x".repeat(8192) }).ok).toBe(
      true
    );
    expect(op.decode({ ...partialOp, parentKey: "x".repeat(8193) }).ok).toBe(
      false
    );
  });

  test.each([
    [
      "CREATE_OBJECT",
      { ...createOp, type: OpCode.CREATE_OBJECT, parentKey: "a" },
    ],
    ["UPDATE_OBJECT", { opId: "1:1", id: "1:1", type: OpCode.UPDATE_OBJECT }],
  ])("accepts up to 8192 characters in the data keys of %s", (_, partialOp) => {
    const longest = "x".repeat(8192);
    const tooLong = "x".repeat(8193);
    expect(op.decode({ ...partialOp, data: { a: 1, [longest]: 1 } }).ok).toBe(
      true
    );
    expect(op.decode({ ...partialOp, data: { a: 1, [tooLong]: 1 } }).ok).toBe(
      false
    );

    // Keys nested inside JSON values aren't Storage keys
    expect(op.decode({ ...partialOp, data: { a: { [tooLong]: 1 } } }).ok).toBe(
      true
    );
  });

  test("still allows deleting longer keys from existing documents", () => {
    expect(
      op.decode({
        type: OpCode.DELETE_OBJECT_KEY,
        opId: "1:1",
        id: "root",
        key: "x".repeat(8193),
      }).ok
    ).toBe(true);
  });
});
