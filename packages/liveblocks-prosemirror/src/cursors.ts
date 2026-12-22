import type { JsonObject } from "@liveblocks/client";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, PluginKey, Selection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { Decoration, DecorationSet } from "prosemirror-view";

import { LIVEBLOCKS_COLLABORATION_PLUGIN_KEY } from "./plugin";
import type { LiveblocksProsemirrorRoom } from "./types";

export const LIVEBLOCKS_CARET_PRESENCE_KEY = "liveblocksTiptap";

const DEFAULT_CURSOR_COLOR = "#0f83ff";

export type CursorUser = {
  name?: string;
  color?: string;
};

type CursorPresence = {
  field: string;
  anchor: number;
  head: number;
  user?: CursorUser;
};

export type CollaborationCaretStorage = {
  users: { clientId: number; [key: string]: unknown }[];
};

export type RemoteCursor = {
  anchor: number;
  connectionId: number;
  head: number;
  rawAnchor: number;
  rawHead: number;
  user?: CursorUser;
};

export type CollaborationCaretPluginState = {
  cursors: RemoteCursor[];
  decorations: DecorationSet;
};

export type CollaborationCaretOptions = {
  room?: LiveblocksProsemirrorRoom;
  field: string;
  user: CursorUser;
};

export const LIVEBLOCKS_CARET_PLUGIN_KEY =
  new PluginKey<CollaborationCaretPluginState>(
    "liveblocks-collaboration-caret"
  );

function isCursorPresence(value: unknown): value is CursorPresence {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { field?: unknown }).field === "string" &&
    typeof (value as { anchor?: unknown }).anchor === "number" &&
    typeof (value as { head?: unknown }).head === "number"
  );
}

export function getCursorUser(value: unknown): CursorUser | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }

  const name =
    "name" in value && typeof value.name === "string" ? value.name : undefined;
  const color =
    "color" in value && typeof value.color === "string"
      ? value.color
      : undefined;

  return name !== undefined || color !== undefined
    ? { name, color }
    : undefined;
}

export function presencePatch(presence: CursorPresence): JsonObject {
  const user = getCursorUser(presence.user);

  return {
    [LIVEBLOCKS_CARET_PRESENCE_KEY]: {
      field: presence.field,
      anchor: presence.anchor,
      head: presence.head,
      ...(user !== undefined ? { user } : {}),
    },
  };
}

function createCursorElement(name: string, color: string): HTMLElement {
  const cursor = document.createElement("span");
  cursor.classList.add("collaboration-carets__caret");

  const label = document.createElement("div");
  label.classList.add("collaboration-carets__label");
  label.style.backgroundColor = color;
  label.style.backgroundColor ||= DEFAULT_CURSOR_COLOR;
  label.textContent = name;

  cursor.style.borderColor = label.style.backgroundColor;
  cursor.append(label);

  return cursor;
}

function getSelectionStyle(color: string): string {
  const mix = (value: string) =>
    `color-mix(in srgb, ${value} 20%, transparent)`;
  // ProseMirror joins decoration styles, so let CSSOM serialize this property.
  const style = globalThis.document?.createElement("span").style;
  if (style) {
    style.backgroundColor = mix(color);
  }
  return style?.cssText || `background-color: ${mix(DEFAULT_CURSOR_COLOR)};`;
}

function clampPosition(position: number, doc: ProseMirrorNode): number {
  return Math.max(0, Math.min(position, doc.content.size));
}

function normalizeCaretPosition(
  position: number,
  doc: ProseMirrorNode
): number {
  const clampedPosition = clampPosition(position, doc);
  const $position = doc.resolve(clampedPosition);

  if ($position.parent.isTextblock) {
    return clampedPosition;
  }

  return Selection.near($position, -1).anchor;
}

function getRemoteCursors(
  room: LiveblocksProsemirrorRoom,
  field: string,
  previousCursors: readonly RemoteCursor[] = []
): RemoteCursor[] {
  const cursors: RemoteCursor[] = [];

  for (const other of room.getOthers()) {
    const rawPresence: unknown = other.presence[LIVEBLOCKS_CARET_PRESENCE_KEY];
    if (!isCursorPresence(rawPresence) || rawPresence.field !== field) {
      continue;
    }

    const user = getCursorUser(rawPresence.user) ?? getCursorUser(other.info);
    const previousCursor = previousCursors.find(
      (cursor) => cursor.connectionId === other.connectionId
    );
    const hasPresencePositionChanged =
      previousCursor === undefined ||
      previousCursor.rawAnchor !== rawPresence.anchor ||
      previousCursor.rawHead !== rawPresence.head;

    cursors.push({
      anchor: hasPresencePositionChanged
        ? rawPresence.anchor
        : previousCursor.anchor,
      connectionId: other.connectionId,
      head: hasPresencePositionChanged ? rawPresence.head : previousCursor.head,
      rawAnchor: rawPresence.anchor,
      rawHead: rawPresence.head,
      user,
    });
  }

  return cursors;
}

function buildDecorationsFromCursors(
  cursors: readonly RemoteCursor[],
  doc: ProseMirrorNode
): DecorationSet {
  const decorations: Decoration[] = [];

  for (const cursor of cursors) {
    const anchor = clampPosition(cursor.anchor, doc);
    const head = clampPosition(cursor.head, doc);
    const from = Math.min(anchor, head);
    const to = Math.max(anchor, head);
    const user = getCursorUser(cursor.user);
    const color = user?.color?.trim() ?? DEFAULT_CURSOR_COLOR;

    if (from !== to) {
      decorations.push(
        Decoration.inline(from, to, {
          class: "collaboration-carets__selection",
          style: getSelectionStyle(color),
        })
      );
    }

    decorations.push(
      Decoration.widget(
        normalizeCaretPosition(head, doc),
        () => createCursorElement(user?.name ?? "Anonymous", color),
        {
          key: `liveblocks-caret-${cursor.connectionId}`,
          side: -1,
        }
      )
    );
  }

  return DecorationSet.create(doc, decorations);
}

export function createLiveblocksCollaborationCaretPlugin(
  options: CollaborationCaretOptions,
  storage: CollaborationCaretStorage
): Plugin {
  const room = options.room;
  if (room === undefined) {
    throw new Error(
      "[Liveblocks] The Liveblocks caret plugin requires a room."
    );
  }

  let view: EditorView | undefined;
  let unsubscribe: (() => void) | undefined;

  const updatePresence = (nextView: EditorView) => {
    const { anchor, head } = nextView.state.selection;
    room.updatePresence(
      presencePatch({
        field: options.field,
        anchor,
        head,
        user: options.user,
      })
    );
  };

  const updateDecorations = () => {
    if (view === undefined) {
      return;
    }

    storage.users = room.getOthers().map((other) => {
      const rawPresence: unknown =
        other.presence[LIVEBLOCKS_CARET_PRESENCE_KEY];
      const cursorPresence = isCursorPresence(rawPresence)
        ? rawPresence
        : undefined;

      return {
        clientId: other.connectionId,
        ...(getCursorUser(cursorPresence?.user) ?? getCursorUser(other.info)),
      };
    });

    const previousCursors =
      LIVEBLOCKS_CARET_PLUGIN_KEY.getState(view.state)?.cursors ?? [];
    const cursors = getRemoteCursors(room, options.field, previousCursors);

    view.dispatch(
      view.state.tr.setMeta(LIVEBLOCKS_CARET_PLUGIN_KEY, {
        cursors,
      })
    );
  };

  return new Plugin({
    key: LIVEBLOCKS_CARET_PLUGIN_KEY,
    state: {
      init(_, state): CollaborationCaretPluginState {
        return {
          cursors: [],
          decorations: DecorationSet.create(state.doc, []),
        };
      },
      apply(tr, state): CollaborationCaretPluginState {
        const meta = tr.getMeta(LIVEBLOCKS_CARET_PLUGIN_KEY) as
          | { cursors: RemoteCursor[] }
          | undefined;

        if (meta !== undefined) {
          return {
            cursors: meta.cursors,
            decorations: buildDecorationsFromCursors(meta.cursors, tr.doc),
          };
        }

        if (!tr.docChanged) {
          return state;
        }

        if (!tr.getMeta(LIVEBLOCKS_COLLABORATION_PLUGIN_KEY)) {
          const cursors = state.cursors.map((cursor) => ({
            ...cursor,
            anchor: tr.mapping.map(cursor.anchor, -1),
            head: tr.mapping.map(cursor.head, -1),
          }));

          return {
            cursors,
            decorations: buildDecorationsFromCursors(cursors, tr.doc),
          };
        }

        // Remote presence can arrive before the matching remote document
        // update. Keep the stored cursor positions and rebuild them against
        // the new document so pre-arrived presence is no longer clamped to the
        // old document size.
        return {
          cursors: state.cursors,
          decorations: buildDecorationsFromCursors(state.cursors, tr.doc),
        };
      },
    },
    props: {
      decorations(state) {
        return (
          LIVEBLOCKS_CARET_PLUGIN_KEY.getState(state)?.decorations ??
          DecorationSet.empty
        );
      },
    },
    view(editorView) {
      view = editorView;
      updatePresence(editorView);
      updateDecorations();
      unsubscribe = room.events.others.subscribe(updateDecorations);

      return {
        update(nextView, prevState) {
          view = nextView;

          if (!nextView.state.selection.eq(prevState.selection)) {
            updatePresence(nextView);
          }
        },
        destroy() {
          unsubscribe?.();
          unsubscribe = undefined;
          view = undefined;
          room.updatePresence({ [LIVEBLOCKS_CARET_PRESENCE_KEY]: null });
        },
      };
    },
  });
}
