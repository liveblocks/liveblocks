import { describe, expect, onTestFinished, test, vi } from "vitest";

import { CollaborationCaret } from "../collaboration-caret/collaboration-caret";

describe("Yjs collaboration caret", () => {
  test.each([
    [" #123456 ", "#123456"],
    ["blue", "blue"],
    ["", "#ffa500"],
    ["not-a-color", "#ffa500"],
    ["red; display: none", "#ffa500"],
    [["red"], "#ffa500"],
  ])("renders the caret and label for %j", (color, expected) => {
    const caret = CollaborationCaret.options.render({ name: "Ada", color });
    const label = caret.querySelector<HTMLElement>(
      ".collaboration-carets__label"
    );
    expect(caret.style.borderColor).toBe(expected);
    expect(label?.style.backgroundColor).toBe(expected);
    expect(label?.textContent).toBe("Ada");
  });

  test("uses the serialized selection color", () => {
    const setBackground = vi
      .spyOn(CSSStyleDeclaration.prototype, "backgroundColor", "set")
      .mockImplementation(function (this: CSSStyleDeclaration, value) {
        expect(value).toBe("color-mix(in srgb, #123456 44%, transparent)");
        this.setProperty("background-color", "rgba(18, 52, 86, 0.44)");
      });
    onTestFinished(() => setBackground.mockRestore());
    expect(
      CollaborationCaret.options.selectionRender({ color: "#123456" })
    ).toEqual({
      class: "ProseMirror-yjs-selection",
      style: "background-color: rgba(18, 52, 86, 0.44);",
    });
  });

  test.each(["red/*", "rgb(255 0 0", "red; display: none"])(
    "keeps %s from affecting adjacent decorations",
    (color) => {
      const selection = CollaborationCaret.options.selectionRender({ color });
      expect(selection.style).toBe(
        "background-color: color-mix(in srgb, #ffa500 44%, transparent);"
      );
      const { style } = document.createElement("span");
      style.cssText = `${selection.style}; padding-top: 9px`;
      expect(style.paddingTop).toBe("9px");
      expect(style.display).toBe("");
    }
  );
});
