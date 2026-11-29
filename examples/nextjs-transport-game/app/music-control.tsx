"use client";

import { Volume1, Volume2, VolumeX } from "lucide-react";
import { useEffect } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useMusic } from "@/hooks/use-music";

// A button that turns the music off and on again, and a slider for how
// loud it is
export function MusicControl() {
  const { volume, playing, setVolume, toggleMuted } = useMusic();
  const Icon = !playing ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "m" ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        (event.target instanceof HTMLElement &&
          (event.target.isContentEditable ||
            event.target.tagName === "TEXTAREA" ||
            (event.target instanceof HTMLInputElement &&
              event.target.type !== "range")))
      ) {
        return;
      }
      toggleMuted();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleMuted]);

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="win-button px-1.5"
            aria-label={playing ? "Mute the music" : "Turn the music on"}
            onClick={toggleMuted}
          >
            <Icon className="size-[14px]" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {playing ? "Mute the music (M)" : "Turn the music on (M)"}
        </TooltipContent>
      </Tooltip>
      <input
        type="range"
        className="win-slider w-16 max-md:hidden"
        aria-label="How loud the music is"
        min={0}
        max={100}
        value={Math.round(volume * 100)}
        onChange={(event) => setVolume(Number(event.target.value) / 100)}
      />
    </div>
  );
}
