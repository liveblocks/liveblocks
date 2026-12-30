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
import type { PluginView } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  redo,
  undo,
  ySyncPlugin,
  ySyncPluginKey,
  yUndoPlugin,
  yUndoPluginKey,
  yXmlFragmentToProsemirrorJSON,
} from "y-prosemirror";
import type { Doc, Transaction, UndoManager, XmlFragment } from "yjs";

import type { YSyncPluginState } from "../types";
import {
  createMappablePosition,
  getUpdatedPosition,
} from "./helpers/CollaborationMappablePosition";

type YSyncOpts = Parameters<typeof ySyncPlugin>[1];
type YUndoOpts = Parameters<typeof yUndoPlugin>[0];

function touchesFragment(transaction: Transaction, fragment: XmlFragment) {
  for (const changed of transaction.changed.keys()) {
    let current: typeof changed.parent = changed;
    while (current) {
      if (current === fragment) {
        return true;
      }
      current = current.parent;
    }
  }
  return false;
}

export interface CollaborationStorage {
  /**
   * Whether collaboration is currently disabled.
   * Disabling collaboration will prevent any changes from being synced with other users.
   */
  isDisabled: boolean;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    collaboration: {
      /**
       * Undo recent changes
       * @example editor.commands.undo()
       */
      undo: () => ReturnType;
      /**
       * Reapply reverted changes
       * @example editor.commands.redo()
       */
      redo: () => ReturnType;
    };
  }

  interface Storage {
    collaboration: CollaborationStorage;
  }
}

export interface CollaborationOptions {
  /**
   * An initialized Y.js document.
   * @example new Y.Doc()
   */
  document?: Doc | null;

  /**
   * Name of a Y.js fragment, can be changed to sync multiple fields with one Y.js document.
   * @default 'default'
   * @example 'my-custom-field'
   */
  field?: string;

  /**
   * A raw Y.js fragment, can be used instead of `document` and `field`.
   * @example new Y.Doc().getXmlFragment('body')
   */
  fragment?: XmlFragment | null;

  /**
   * The collaboration provider.
   * @default null
   */
  provider?: any | null;

  /**
   * Fired when the content from Yjs is initially rendered to Tiptap.
   */
  onFirstRender?: () => void;

  /**
   * Options for the Yjs sync plugin.
   */
  ySyncOptions?: YSyncOpts;

  /**
   * Options for the Yjs undo plugin.
   */
  yUndoOptions?: YUndoOpts;
}

/**
 * This extension allows you to collaborate with others in real-time.
 * @see https://tiptap.dev/api/extensions/collaboration
 */
export const Collaboration = Extension.create<
  CollaborationOptions,
  CollaborationStorage
>({
  name: "collaboration",

  priority: 1000,

  addOptions() {
    return {
      document: null,
      field: "default",
      fragment: null,
      provider: null,
    };
  },

  addStorage() {
    return {
      isDisabled: false,
    };
  },

  onCreate() {
    if (
      this.editor.extensionManager.extensions.find(
        (extension) => extension.name === "undoRedo"
      )
    ) {
      console.warn(
        '[tiptap warn]: "@tiptap/extension-collaboration" comes with its own history support and is not compatible with "@tiptap/extension-undo-redo".'
      );
    }
  },

  onBeforeCreate() {
    this.editor.utils.getUpdatedPosition = (position, transaction) =>
      getUpdatedPosition(position, transaction, this.editor.state);
    this.editor.utils.createMappablePosition = (position) =>
      createMappablePosition(position, this.editor.state);
  },

  addCommands() {
    return {
      undo:
        () =>
        ({ tr, state, dispatch }) => {
          tr.setMeta("preventDispatch", true);

          const undoManager: UndoManager =
            yUndoPluginKey.getState(state)!.undoManager;

          if (this.storage.isDisabled || undoManager.undoStack.length === 0) {
            return false;
          }

          if (!dispatch) {
            return true;
          }

          return undo(state);
        },
      redo:
        () =>
        ({ tr, state, dispatch }) => {
          tr.setMeta("preventDispatch", true);

          const undoManager: UndoManager =
            yUndoPluginKey.getState(state)!.undoManager;

          if (this.storage.isDisabled || undoManager.redoStack.length === 0) {
            return false;
          }

          if (!dispatch) {
            return true;
          }

          return redo(state);
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-z": () => this.editor.commands.undo(),
      "Mod-y": () => this.editor.commands.redo(),
      "Shift-Mod-z": () => this.editor.commands.redo(),
    };
  },

  addProseMirrorPlugins() {
    const fragment = this.options.fragment
      ? this.options.fragment
      : (this.options.document as Doc).getXmlFragment(this.options.field);

    // Quick fix until there is an official implementation (thanks to @hamflx).
    // See https://github.com/yjs/y-prosemirror/issues/114 and https://github.com/yjs/y-prosemirror/issues/102
    const yUndoPluginInstance = yUndoPlugin(this.options.yUndoOptions);
    const originalUndoPluginView = yUndoPluginInstance.spec.view;

    yUndoPluginInstance.spec.view = (view: EditorView) => {
      const { undoManager } = yUndoPluginKey.getState(view.state)!;

      if (
        "restore" in undoManager &&
        typeof undoManager.restore === "function"
      ) {
        undoManager.restore();
        undoManager.restore = () => {
          // noop
        };
      }

      const viewRet = originalUndoPluginView
        ? originalUndoPluginView(view)
        : undefined;

      return {
        destroy: () => {
          const hasUndoManSelf = undoManager.trackedOrigins.has(undoManager);
          const observers = undoManager._observers;

          // Always install the reattach `restore()`, regardless of whether
          // one already exists on the UndoManager. The previous guarded
          // version was a no-op for standard `Y.UndoManager` (which has no
          // `restore` method), causing the UndoManager to be permanently
          // orphaned after the first plugin reconfigure (e.g. BubbleMenu /
          // DragHandle / SlashCommand mount). Matches upstream
          // `@tiptap/extension-collaboration`.
          undoManager.restore = () => {
            if (hasUndoManSelf) {
              undoManager.trackedOrigins.add(undoManager);
            }

            undoManager.doc.on(
              "afterTransaction",
              undoManager.afterTransactionHandler
            );
            undoManager._observers = observers;
          };

          if (viewRet?.destroy) {
            viewRet.destroy();
          }
        },
      };
    };

    const ySyncPluginOptions: YSyncOpts = {
      ...this.options.ySyncOptions,
      onFirstRender: this.options.onFirstRender,
    };

    const ySyncPluginInstance = ySyncPlugin(fragment, ySyncPluginOptions);

    if (this.editor.options.enableContentCheck && fragment.doc) {
      const doc = fragment.doc;
      const { editor, storage } = this;
      const createView = ySyncPluginInstance.spec.view;
      ySyncPluginInstance.spec.view = (view: EditorView): PluginView => {
        const { binding }: YSyncPluginState = ySyncPluginKey.getState(
          view.state
        );
        const disableCollaboration = () => {
          storage.isDisabled = true;
          doc.off("beforeObserverCalls", onChange);
          // Detach before y-prosemirror removes unsupported nodes. Other
          // editors and the provider can keep using the shared document.
          binding.destroy();
        };

        const checkContent = () => {
          if (storage.isDisabled) {
            return;
          }

          try {
            const jsonContent = yXmlFragmentToProsemirrorJSON(fragment);
            if (jsonContent.content.length > 0) {
              editor.schema.nodeFromJSON(jsonContent).check();
            }
          } catch (error) {
            const reportError = () =>
              editor.emit("contentError", {
                error:
                  error instanceof Error ? error : new Error(String(error)),
                editor,
                disableCollaboration,
              });

            // The editor still has the previous document. Keep callbacks like
            // setEditable() from writing it back. Nested writes can arrive
            // while the binding already holds the lock, so report in both cases.
            binding.mux(reportError, reportError);
          }
        };

        let expectingLocalSync = false;
        const onChange = (transaction: Transaction) => {
          if (expectingLocalSync && transaction.origin === ySyncPluginKey) {
            expectingLocalSync = false;
            return;
          }

          if (touchesFragment(transaction, fragment)) {
            checkContent();
          }
        };

        checkContent();
        if (storage.isDisabled) {
          return {};
        }
        doc.on("beforeObserverCalls", onChange);
        let sync: PluginView;
        try {
          sync = createView(view);
        } catch (error) {
          doc.off("beforeObserverCalls", onChange);
          throw error;
        }
        return {
          update(view, prevState) {
            if (storage.isDisabled) {
              return;
            }
            expectingLocalSync = true;
            try {
              sync.update?.(view, prevState);
            } finally {
              expectingLocalSync = false;
            }
          },
          destroy() {
            doc.off("beforeObserverCalls", onChange);
            sync.destroy?.();
          },
        };
      };
    }

    return [ySyncPluginInstance, yUndoPluginInstance];
  },
});
