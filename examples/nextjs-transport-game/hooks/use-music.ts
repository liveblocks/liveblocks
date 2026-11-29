"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { usePreference } from "./use-preference";

const MUSIC_URL = "/iron-rails-arcade.mp3";
const DEFAULT_VOLUME = 0.4;

// The game's music, which plays over and over. How loud it is and whether
// it is muted are this player's own, and are remembered by the browser.
export function useMusic() {
  const [storedVolume, setStoredVolume] = usePreference(
    "transport-game:music-volume"
  );
  const [storedMuted, setStoredMuted] = usePreference(
    "transport-game:music-muted"
  );
  // The previews on liveblocks.io stay quiet until someone asks for music
  const preview = useSearchParams()?.get("examplePreview") != null;

  const stored = storedVolume === null ? Number.NaN : Number(storedVolume);
  const volume = Number.isFinite(stored)
    ? Math.min(1, Math.max(0, stored))
    : DEFAULT_VOLUME;
  const muted = storedMuted === null ? preview : storedMuted === "1";
  const playing = !muted && volume > 0;

  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (audio.current) {
      // Squared, so that the slider sounds even from one end to the other
      audio.current.volume = volume * volume;
    }
  }, [volume]);

  useEffect(() => {
    if (!playing) {
      return;
    }
    // Only made once there is something to play, so that a player who
    // keeps the music off never downloads it
    if (!audio.current) {
      audio.current = new Audio(MUSIC_URL);
      audio.current.loop = true;
    }
    const music = audio.current;
    music.volume = volume * volume;

    const play = () => {
      if (!document.hidden) {
        // A browser refuses this until the player has clicked or pressed
        // something on the page, so it is tried again on every click and key
        music.play().catch(() => {});
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        music.pause();
      } else {
        play();
      }
    };
    play();
    window.addEventListener("pointerdown", play);
    window.addEventListener("keydown", play);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pointerdown", play);
      window.removeEventListener("keydown", play);
      document.removeEventListener("visibilitychange", onVisibility);
      music.pause();
    };
    // Not the volume, which has its own effect: changing it must not stop
    // the music
  }, [playing]);

  const setVolume = useCallback(
    (next: number) => {
      setStoredVolume(String(Math.min(1, Math.max(0, next))));
      setStoredMuted(next > 0 ? "0" : "1");
    },
    [setStoredVolume, setStoredMuted]
  );

  const toggleMuted = useCallback(() => {
    if (playing) {
      setStoredMuted("1");
    } else {
      if (volume === 0) {
        setStoredVolume(String(DEFAULT_VOLUME));
      }
      setStoredMuted("0");
    }
  }, [playing, volume, setStoredVolume, setStoredMuted]);

  return { volume: playing ? volume : 0, playing, setVolume, toggleMuted };
}
