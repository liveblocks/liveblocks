/**
 * MIT License
 *
 * Copyright (c) 2025, Tiptap GmbH
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

// There are some lint errors in this file as it's a direct copy of the original code from Tiptap. In order to not diverge from the original code, we're disabling the lint errors.
/* eslint-disable */
import { Extension } from "@tiptap/core";
import type { DecorationAttrs } from "@tiptap/pm/view";
import { yCursorPlugin } from "y-prosemirror";

type CollaborationCaretStorage = {
  users: { clientId: number; [key: string]: any }[];
};

export interface CollaborationCaretOptions {
  /**
   * The Hocuspocus provider instance. This can also be a TiptapCloudProvider instance.
   * @type {HocuspocusProvider | TiptapCloudProvider}
   * @example new HocuspocusProvider()
   */
  provider: any;

  /**
   * The user details object – feel free to add properties to this object as needed
   * @example { name: 'John Doe', color: '#305500' }
   */
  user: Record<string, any>;

  /**
   * A function that returns a DOM element for the cursor.
   * @param user The user details object
   * @example
   * render: user => {
   *  const cursor = document.createElement('span')
   *  cursor.classList.add('collaboration-carets__caret')
   *  cursor.style.borderColor = user.color
   *
   *  const label = document.createElement('div')
   *  label.classList.add('collaboration-carets__label')
   *  label.style.backgroundColor = user.color
   *  label.textContent = user.name
   *
   *  cursor.append(label)
   *  return cursor
   * }
   */
  render(user: Record<string, any>): HTMLElement;

  /**
   * A function that returns a ProseMirror DecorationAttrs object for the selection.
   * @param user The user details object
   * @example
   * selectionRender: user => {
   * return {
   *  nodeName: 'span',
   *  class: 'collaboration-carets__selection',
   *  'data-user': user.name,
   * }
   */
  selectionRender(user: Record<string, any>): DecorationAttrs;

  /**
   * @deprecated The "onUpdate" option is deprecated. Please use `editor.storage.collaborationCaret.users` instead. Read more: https://tiptap.dev/api/extensions/collaboration-caret
   */
  onUpdate: (users: { clientId: number; [key: string]: any }[]) => null;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    collaborationCaret: {
      /**
       * Update details of the current user
       * @example editor.commands.updateUser({ name: 'John Doe', color: '#305500' })
       */
      updateUser: (attributes: Record<string, any>) => ReturnType;
      /**
       * Update details of the current user
       *
       * @deprecated The "user" command is deprecated. Please use "updateUser" instead. Read more: https://tiptap.dev/api/extensions/collaboration-caret
       */
      user: (attributes: Record<string, any>) => ReturnType;
    };
  }

  interface Storage {
    collaborationCaret: CollaborationCaretStorage;
  }
}

const awarenessStatesToArray = (states: Map<number, Record<string, any>>) => {
  return Array.from(states.entries()).map(([key, value]) => {
    return {
      clientId: key,
      ...value.user,
    };
  });
};

const defaultOnUpdate = () => null;

// Match y-prosemirror's default when the awareness state has no color.
const DEFAULT_CURSOR_COLOR = "#ffa500";

function getCursorColor(color: unknown): string {
  return typeof color === "string" ? color.trim() : DEFAULT_CURSOR_COLOR;
}

function getSelectionStyle(color: string): string {
  const mix = (value: string) =>
    `color-mix(in srgb, ${value} 44%, transparent)`;
  // ProseMirror joins decoration styles, so let CSSOM serialize this property.
  const style = globalThis.document?.createElement("span").style;
  if (style) {
    style.backgroundColor = mix(color);
  }
  return style?.cssText || `background-color: ${mix(DEFAULT_CURSOR_COLOR)};`;
}

/**
 * This extension allows you to add collaboration carets to your editor.
 * @see https://tiptap.dev/api/extensions/collaboration-caret
 */
export const CollaborationCaret = Extension.create<
  CollaborationCaretOptions,
  CollaborationCaretStorage
>({
  name: "collaborationCaret",

  priority: 999,

  addOptions() {
    return {
      provider: null,
      user: {
        name: null,
        color: null,
      },
      render: (user) => {
        const cursor = document.createElement("span");
        cursor.classList.add("collaboration-carets__caret");

        const label = document.createElement("div");
        label.classList.add("collaboration-carets__label");
        label.style.backgroundColor = getCursorColor(user.color);
        label.style.backgroundColor ||= DEFAULT_CURSOR_COLOR;
        label.textContent = user.name;

        cursor.style.borderColor = label.style.backgroundColor;
        cursor.append(label);

        return cursor;
      },
      selectionRender: (user) => ({
        class: "ProseMirror-yjs-selection",
        style: getSelectionStyle(getCursorColor(user.color)),
      }),
      onUpdate: defaultOnUpdate,
    };
  },

  onCreate() {
    if (this.options.onUpdate !== defaultOnUpdate) {
      console.warn(
        '[tiptap warn]: DEPRECATED: The "onUpdate" option is deprecated. Please use `editor.storage.collaborationCaret.users` instead. Read more: https://tiptap.dev/api/extensions/collaboration-caret'
      );
    }
    if (!this.options.provider) {
      throw new Error(
        'The "provider" option is required for the CollaborationCaret extension'
      );
    }
  },

  addStorage() {
    return {
      users: [],
    };
  },

  addCommands() {
    return {
      updateUser: (attributes) => () => {
        this.options.provider.awareness.setLocalStateField("user", attributes);
        return true;
      },
      user:
        (attributes) =>
        ({ editor }) => {
          console.warn(
            '[tiptap warn]: DEPRECATED: The "user" command is deprecated. Please use "updateUser" instead. Read more: https://tiptap.dev/api/extensions/collaboration-caret'
          );

          return editor.commands.updateUser(attributes);
        },
    };
  },

  addProseMirrorPlugins() {
    return [
      yCursorPlugin(
        (() => {
          this.options.provider.awareness.setLocalStateField(
            "user",
            this.options.user
          );

          this.storage.users = awarenessStatesToArray(
            this.options.provider.awareness.states
          );

          this.options.provider.awareness.on("update", () => {
            this.storage.users = awarenessStatesToArray(
              this.options.provider.awareness.states
            );
          });

          return this.options.provider.awareness;
        })(),
        {
          cursorBuilder: this.options.render,
          selectionBuilder: this.options.selectionRender,
        }
      ),
    ];
  },
});
