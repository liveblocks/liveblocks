"use client";

import { LiveMap } from "@liveblocks/client";
import { ClientSideSuspense, RoomProvider } from "@liveblocks/react/suspense";
import { Loader2 } from "lucide-react";
import { SPEEDS } from "@/game/clock";
import { DEFAULT_MAP_SIZE } from "@/game/constants";
import { hashString } from "@/game/rng";
import { useExampleRoomId } from "@/hooks/use-example-room-id";
import { Game } from "./game";

export default function Page() {
  const roomId = useExampleRoomId();

  return (
    <RoomProvider
      id={roomId}
      initialPresence={{
        cursor: null,
        tool: "select",
        company: null,
        away: false,
      }}
      initialStorage={{
        // Derived from the room id rather than random, so players joining an
        // empty room at the same time all start on the same map
        seed: hashString(roomId),
        size: DEFAULT_MAP_SIZE,
        startedAt: Date.now(),
        clock: { at: 0, time: 0, speed: SPEEDS.play },
        towns: new LiveMap(),
        industries: new LiveMap(),
        stats: new LiveMap(),
        roads: new LiveMap(),
        rails: new LiveMap(),
        canals: new LiveMap(),
        railPieces: new LiveMap(),
        signals: new LiveMap(),
        depots: new LiveMap(),
        bridges: new LiveMap(),
        stations: new LiveMap(),
        vehicles: new LiveMap(),
        companies: new LiveMap(),
        demolished: new LiveMap(),
      }}
    >
      <ClientSideSuspense
        fallback={
          <div className="flex h-dvh items-center justify-center bg-[#4b90d2] text-white">
            <Loader2 className="size-5 animate-spin" />
          </div>
        }
      >
        <Game />
      </ClientSideSuspense>
    </RoomProvider>
  );
}
