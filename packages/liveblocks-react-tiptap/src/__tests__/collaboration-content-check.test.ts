import { Editor, type JSONContent } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";

import { Collaboration } from "../collaboration/collaboration";

function createEditor(doc: Y.Doc) {
  const onContentError = vi.fn();
  const editor = new Editor({
    enableContentCheck: true,
    onContentError,
    extensions: [
      Document,
      Paragraph,
      Text,
      Collaboration.configure({ document: doc }),
    ],
  });
  onTestFinished(() => editor.destroy());
  const read = vi.spyOn(editor.schema, "nodeFromJSON");
  const rebuilds = () =>
    read.mock.calls.filter(([node]: [JSONContent]) => node.type === "doc");
  return { editor, onContentError, rebuilds };
}

test("typing and duplicate updates skip full document checks", () => {
  const doc = new Y.Doc();
  const { editor, rebuilds } = createEditor(doc);
  editor.view.dispatch(editor.state.tr.insertText("a"));

  for (const letter of "bcdef") {
    editor.view.dispatch(editor.state.tr.insertText(letter));
  }
  expect(rebuilds()).toHaveLength(0);

  Y.applyUpdate(doc, Y.encodeStateAsUpdate(doc));
  editor.view.dispatch(editor.state.tr.insertText("g"));

  expect(editor.getText()).toBe("abcdefg");
  expect(rebuilds()).toHaveLength(0);
});

test("an outside change or undo triggers one check of the affected fragment", () => {
  const doc = new Y.Doc();
  const { editor, rebuilds } = createEditor(doc);
  editor.view.dispatch(editor.state.tr.insertText("a"));
  doc.getXmlFragment("other").insert(0, [new Y.XmlElement("paragraph")]);
  editor.view.dispatch(editor.state.tr.insertText("b"));
  expect(rebuilds()).toHaveLength(0);

  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  peer.getXmlFragment("default").insert(0, [new Y.XmlElement("paragraph")]);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
  editor.view.dispatch(editor.state.tr.insertText("c"));
  editor.view.dispatch(editor.state.tr.insertText("d"));
  expect(rebuilds()).toHaveLength(1);

  expect(editor.commands.undo()).toBe(true);
  editor.view.dispatch(editor.state.tr.insertText("e"));
  expect(rebuilds()).toHaveLength(2);
});

test("reports unknown nodes on initial load", () => {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, [new Y.XmlElement("unknown")]);
  const { onContentError } = createEditor(doc);
  expect(onContentError).toHaveBeenCalled();
});

test("reports an unknown node before y-prosemirror removes it", () => {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const { editor, onContentError } = createEditor(doc);
  editor.view.dispatch(editor.state.tr.insertText("a"));
  expect(onContentError).not.toHaveBeenCalled();

  const contents: string[] = [];
  editor.on("contentError", () => contents.push(fragment.toString()));
  fragment.insert(0, [new Y.XmlElement("unknown")]);
  expect(contents[0]).toContain("<unknown>");
});

test("unmounting stops checks and remounting restores them once", () => {
  const doc = new Y.Doc();
  const { editor, rebuilds } = createEditor(doc);
  editor.view.dispatch(editor.state.tr.insertText("a"));
  editor.unmount();

  const fragment = doc.getXmlFragment("default");
  const read = vi.spyOn(fragment, "toArray");
  fragment.insert(0, [new Y.XmlElement("paragraph")]);
  doc.getMap("other").set("key", true);
  expect(read).not.toHaveBeenCalled();

  editor.mount(document.createElement("div"));
  editor.view.dispatch(editor.state.tr.insertText("b"));
  expect(rebuilds()).toHaveLength(1);

  editor.destroy();
  read.mockClear();
  fragment.insert(0, [new Y.XmlElement("paragraph")]);
  doc.getMap("other").set("key", false);
  expect(read).not.toHaveBeenCalled();
});
