import { Editor, type JSONContent } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { expect, test, vi } from "vitest";
import * as Y from "yjs";

import { Collaboration } from "../collaboration/collaboration";

test("typing does not rebuild the entire document on each keystroke", () => {
  const doc = new Y.Doc();
  const editor = new Editor({
    enableContentCheck: true,
    extensions: [
      Document,
      Paragraph,
      Text,
      Collaboration.configure({ document: doc }),
    ],
  });
  editor.view.dispatch(editor.state.tr.insertText("a"));
  const read = vi.spyOn(editor.schema, "nodeFromJSON");

  for (const letter of "bcdef") {
    editor.view.dispatch(editor.state.tr.insertText(letter));
  }

  expect(editor.getText()).toBe("abcdef");
  const rebuilds = read.mock.calls.filter(
    ([node]: [JSONContent]) => node.type === "doc"
  );
  expect(rebuilds).toHaveLength(0);
  editor.destroy();
});
