"use client";

import type { Viewport } from "@ui-sdk/core";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { visualCenter } from "@/lib/geometry";
import type { Room } from "@/lib/plan";
import { Input } from "../ui/input";
import { ROOM_NAME_OFFSET } from "./room-shape";

/**
 * Renames a room where its name is written on the plan. The field sits
 * right over the label, in the same lettering, so the name doesn't move
 * when the edit starts or ends: both are centered on the same point.
 *
 * Enter, or leaving the field, writes the name; Escape keeps the old one.
 */
export function RoomNameEditor({
  room,
  view,
  onCommit,
  onClose,
}: {
  room: Room;
  view: Viewport;
  onCommit: (name: string) => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const [draft, setDraft] = useState(room.name);

  // Start with the whole name selected, ready to be typed over.
  useLayoutEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const handleBlur = () => {
    const next = draft.trim();
    if (!cancelled.current && next !== room.name) {
      onCommit(next);
    }
    onClose();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      cancelled.current = true;
      event.currentTarget.blur();
    }
  };

  const center = visualCenter(room.points);

  return (
    // As wide as its text: an invisible copy of the text sizes the cell it
    // shares with the field.
    <span
      className="absolute inline-grid max-w-64 -translate-x-1/2 -translate-y-1/2 text-[11px] leading-5 font-semibold tracking-[0.06em] text-ink uppercase"
      style={{
        left: center.x * view.zoom + view.x,
        top: center.y * view.zoom + view.y + ROOM_NAME_OFFSET,
      }}
    >
      <span
        aria-hidden
        className="invisible col-start-1 row-start-1 min-w-10 overflow-hidden px-1.5 whitespace-pre"
      >
        {draft}
      </span>
      <Input
        ref={inputRef}
        type="text"
        aria-label="Room name"
        autoComplete="off"
        spellCheck={false}
        maxLength={40}
        className="col-start-1 row-start-1 h-5 w-full min-w-0 rounded bg-surface px-1.5 text-center uppercase ring-1 ring-brand outline-none"
        value={draft}
        onValueChange={(value) => setDraft(value)}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
      />
    </span>
  );
}
