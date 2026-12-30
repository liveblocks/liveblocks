import { Editor, type JSONContent, Node } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { expect, onTestFinished, test, vi } from "vitest";
import * as Y from "yjs";

import { Collaboration } from "../collaboration/collaboration";

function createEditor(doc: Y.Doc, extraNodes: Node[] = []) {
  const onContentError = vi.fn();
  const editor = new Editor({
    enableContentCheck: true,
    onContentError,
    extensions: [
      Document,
      Paragraph,
      Text,
      ...extraNodes,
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
  const paragraph = peer.getXmlFragment("default").get(0);
  const text = paragraph instanceof Y.XmlElement && paragraph.get(0);
  if (!(text instanceof Y.XmlText)) {
    throw new Error("Missing paragraph text");
  }
  text.insert(0, "peer");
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

  const second = createEditor(doc);
  expect(second.onContentError).not.toHaveBeenCalled();
  const contents: string[] = [];
  editor.on("contentError", () => contents.push(fragment.toString()));
  fragment.insert(0, [new Y.XmlElement("unknown")]);
  expect(contents[0]).toContain("<unknown>");
  expect(second.onContentError).toHaveBeenCalled();
});

test("unmounting stops checks and remounting restores them once", () => {
  const doc = new Y.Doc();
  const { editor, rebuilds } = createEditor(doc);
  editor.view.dispatch(editor.state.tr.insertText("a"));
  editor.unmount();

  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, [new Y.XmlElement("paragraph")]);
  expect(rebuilds()).toHaveLength(0);

  editor.mount(document.createElement("div"));
  const reopened = rebuilds().length;
  fragment.insert(0, [new Y.XmlElement("paragraph")]);
  editor.view.dispatch(editor.state.tr.insertText("b"));
  expect(rebuilds()).toHaveLength(reopened + 1);

  editor.destroy();
  fragment.insert(0, [new Y.XmlElement("paragraph")]);
  expect(rebuilds()).toHaveLength(reopened + 1);
});

test("reports an unknown node received while unmounted", () => {
  const doc = new Y.Doc();
  const { editor, onContentError } = createEditor(doc);
  editor.view.dispatch(editor.state.tr.insertText("a"));
  editor.unmount();
  doc.getXmlFragment("default").insert(0, [new Y.XmlElement("unknown")]);
  editor.mount(document.createElement("div"));
  expect(onContentError).toHaveBeenCalled();
});

const callout = Node.create({
  name: "callout",
  group: "block",
  renderHTML: () => ["aside"],
});

function createPeerWithCallout(doc: Y.Doc) {
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("peer")]);
  peer.getXmlFragment("default").push([paragraph, new Y.XmlElement("callout")]);
  return peer;
}

test("making the editor read-only on a content error preserves valid peer edits", () => {
  const doc = new Y.Doc();
  const { editor } = createEditor(doc);
  editor.commands.insertContent("original");
  editor.on("contentError", () => editor.setEditable(false, false));

  const peer = createPeerWithCallout(doc);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));

  expect(editor.isEditable).toBe(false);
  expect(editor.getText()).toContain("peer");
  expect(doc.getXmlFragment("default").toString()).toContain("peer");
});

test("disabling collaboration leaves the peer's document intact on reconnect", () => {
  const doc = new Y.Doc();
  const { editor } = createEditor(doc);
  editor.commands.insertContent("original");
  editor.on("contentError", ({ disableCollaboration }) => {
    disableCollaboration();
    editor.setEditable(false, false);
  });

  const peer = createPeerWithCallout(doc);
  const fragment = peer.getXmlFragment("default");
  const before = fragment.toString();
  const vector = Y.encodeStateVector(peer);
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));

  // On reconnect the provider sends the difference even after the error.
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc, vector));
  expect(editor.isEditable).toBe(false);
  expect(fragment.toString()).toBe(before);
});

test("disabling one editor leaves other editors on the same document connected", () => {
  const doc = new Y.Doc();
  const { editor, onContentError } = createEditor(doc);
  editor.commands.insertContent("original");
  editor.on("contentError", ({ disableCollaboration }) =>
    disableCollaboration()
  );
  const second = createEditor(doc, [callout]);
  const onUpdate = vi.fn();
  doc.on("update", onUpdate);

  second.editor.commands.insertContent({ type: "callout" });
  expect(editor.commands.undo()).toBe(false);
  editor.unmount();
  editor.mount(document.createElement("div"));
  editor.commands.insertContent("local");
  expect(onContentError).toHaveBeenCalledTimes(1);
  expect(onUpdate).toHaveBeenCalledTimes(1);

  second.editor.commands.insertContent("shared");
  expect(onUpdate).toHaveBeenCalledTimes(2);
  const content = doc.getXmlFragment("default").toString();
  expect(content).toContain("shared");
  expect(content).not.toContain("local");
});

test("checks edits from a second editor with a different schema", () => {
  const doc = new Y.Doc();
  const { onContentError } = createEditor(doc);
  const second = createEditor(doc, [callout]);
  expect(onContentError).not.toHaveBeenCalled();
  second.editor.commands.insertContent({ type: "callout" });
  expect(onContentError).toHaveBeenCalled();
});

test("checks a second editor's write during a local update", () => {
  const doc = new Y.Doc();
  const { editor, onContentError } = createEditor(doc);
  editor.commands.insertContent("start");
  const second = createEditor(doc, [callout]);
  doc.once("update", () => {
    second.editor.commands.insertContent({ type: "callout" });
  });

  expect(onContentError).not.toHaveBeenCalled();
  editor.commands.insertContent("x");
  expect(onContentError).toHaveBeenCalled();
});
