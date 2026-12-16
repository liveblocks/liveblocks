"use client";

import { Minus, Plus, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Window } from "@/components/window";
import type { Order } from "@/game/actions";
import { type Clock, gameTime } from "@/game/clock";
import {
  CARS_PER_PLATFORM_TILE,
  DEFAULT_CARS,
  DEFAULT_MODEL,
  MODELS,
  TRANSPORT,
} from "@/game/constants";
import { formatMoney } from "@/game/economy";
import {
  capacityOf,
  headDistance,
  isInside,
  modelOf,
  priceOf,
  runningCostOf,
} from "@/game/motion";
import type { Stations } from "@/game/stations";
import type { CompanyData, DepotData, Vehicle } from "@/game/types";
import { vehicleState } from "./vehicle-window";

// The vehicles that were bought here and haven't come out yet, with what
// keeps each of them: a new train waits inside until the track in front of
// the doors is free, and a vehicle that can't find a way to its first
// station stays in until there is one. Clicking one opens its window.
function InsideSection({
  tile,
  vehicles,
  stations,
  time,
  onShowVehicle,
}: {
  tile: number;
  vehicles: ReadonlyMap<string, Vehicle>;
  stations: Stations;
  time: number;
  onShowVehicle: (vehicleId: string) => void;
}) {
  const inside = useMemo(
    () =>
      [...vehicles.entries()].filter(
        ([, vehicle]) =>
          vehicle.leg < 0 &&
          vehicle.path[0] === tile &&
          isInside(vehicle, headDistance(vehicle, time))
      ),
    [vehicles, tile, time]
  );

  return (
    <div>
      <h3 className="mb-0.5 font-bold">Inside</h3>
      {inside.length === 0 ? (
        <p className="text-ui-muted">Nothing inside</p>
      ) : (
        <ul className="win-inset flex flex-col">
          {inside.map(([vehicleId, vehicle]) => {
            const { name } = modelOf(vehicle);
            const title =
              vehicle.kind === "rail"
                ? `${name} · ${vehicle.cars} ${
                    vehicle.cars === 1 ? "carriage" : "carriages"
                  }`
                : name;
            const [from, to] = vehicle.stops.map(
              (stop) => stations.at(stop)?.name ?? "?"
            );
            const state = vehicleState(vehicle, time, from);
            return (
              <li key={vehicleId}>
                <button
                  type="button"
                  className="group flex w-full flex-col px-1.5 py-1 text-left hover:bg-ui-accent hover:text-ui-accent-text"
                  onClick={() => onShowVehicle(vehicleId)}
                >
                  <span className="font-bold">{title}</span>
                  <span className="truncate opacity-75">
                    {from} → {to}
                  </span>
                  {state.bad ? (
                    <span className="flex items-center gap-1 font-bold text-ui-bad group-hover:text-ui-accent-text">
                      <TriangleAlert className="size-3.5 shrink-0" />
                      {state.text}
                    </span>
                  ) : (
                    <span className="opacity-75">{state.text}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// Opens when a depot is clicked: this is where vehicles are bought. The
// player picks one here, and then clicks the two stations it should run
// between on the map.
export function DepotWindow({
  tile,
  depot,
  owner,
  mine,
  balance,
  order,
  routeFrom,
  clock,
  vehicles,
  stations,
  onOrder,
  onShowVehicle,
  onClose,
  pinned,
  onPin,
}: {
  tile: number;
  depot: DepotData;
  owner: CompanyData | undefined;
  mine: boolean;
  balance: number;
  // What is being bought here right now, while its stations are picked
  order: Order | null;
  // The name of the first station that was picked for it
  routeFrom: string | null;
  clock: Clock;
  vehicles: ReadonlyMap<string, Vehicle>;
  stations: Stations;
  onOrder: (order: Order | null) => void;
  onShowVehicle: (vehicleId: string) => void;
  onClose: () => void;
  pinned?: boolean;
  onPin?: (pinned: boolean) => void;
}) {
  const { kind } = depot;
  const models = MODELS.filter((model) => model.kind === kind);
  const [modelId, setModelId] = useState(DEFAULT_MODEL[kind]);
  const [wanted, setWanted] = useState(DEFAULT_CARS);
  const model = models.find((each) => each.id === modelId) ?? models[0];
  const maxCars = model.maxCars ?? 0;
  const cars = kind === "rail" ? Math.max(1, Math.min(maxCars, wanted)) : 0;
  const price = priceOf(model, cars);
  const { depotLabel, stationLabel, vehicleLabel } = TRANSPORT[kind];
  const picking = order !== null;

  const [wallTime, setWallTime] = useState(() => Date.now());
  useEffect(() => {
    const interval = window.setInterval(() => setWallTime(Date.now()), 500);
    return () => window.clearInterval(interval);
  }, []);
  const time = gameTime(clock, wallTime);

  return (
    <Window
      title={depotLabel}
      className="w-72"
      onClose={onClose}
      pinned={pinned}
      onPin={onPin}
    >
      <div className="flex flex-col gap-1.5 px-1 pt-1.5 pb-1">
        <p className="flex items-center gap-1.5">
          <span
            className="size-3 shrink-0 border border-ui-edge"
            style={{ background: owner?.color ?? "#a3a3a3" }}
          />
          <span className="truncate">{owner?.name ?? "Unknown"}</span>
        </p>

        <InsideSection
          tile={tile}
          vehicles={vehicles}
          stations={stations}
          time={time}
          onShowVehicle={onShowVehicle}
        />

        {mine ? (
          <>
            <ul className="win-inset flex flex-col" role="radiogroup">
              {models.map((each) => (
                <li key={each.id}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={each.id === model.id}
                    disabled={picking}
                    className={`flex w-full flex-col px-1.5 py-1 text-left ${
                      each.id === model.id
                        ? "bg-ui-accent text-ui-accent-text"
                        : ""
                    }`}
                    onClick={() => setModelId(each.id)}
                  >
                    <span className="flex justify-between gap-2">
                      <span className="font-bold">{each.name}</span>
                      <span className="tabular-nums">
                        {formatMoney(each.cost)}
                      </span>
                    </span>
                    <span className="opacity-75">{each.detail}</span>
                    <span className="opacity-75">
                      {kind === "rail"
                        ? `Pulls up to ${each.maxCars} carriages`
                        : `Carries ${each.capacity}`}{" "}
                      · {each.speed} tiles a second
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            {kind === "rail" ? (
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="mr-auto font-bold">Carriages</span>
                  <button
                    type="button"
                    className="win-button size-[23px] p-0"
                    aria-label="One carriage fewer"
                    disabled={picking || cars <= 1}
                    onClick={() => setWanted(cars - 1)}
                  >
                    <Minus className="size-3" />
                  </button>
                  <span className="w-5 text-center font-bold tabular-nums">
                    {cars}
                  </span>
                  <button
                    type="button"
                    className="win-button size-[23px] p-0"
                    aria-label="One carriage more"
                    disabled={picking || cars >= maxCars}
                    onClick={() => setWanted(cars + 1)}
                  >
                    <Plus className="size-3" />
                  </button>
                </div>
                <p className="text-ui-muted">
                  Only the carriages at the platform load and unload: this train
                  needs {Math.ceil(cars / CARS_PER_PLATFORM_TILE)} tiles of it.
                </p>
              </div>
            ) : null}

            <dl className="win-inset grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 px-1.5 py-1">
              <dt>Carries</dt>
              <dd className="text-right tabular-nums">
                {capacityOf(model, cars)}
              </dd>
              <dt>Running cost</dt>
              <dd className="text-right tabular-nums">
                {formatMoney(runningCostOf(model, cars))} a tile
              </dd>
              <dt>Price</dt>
              <dd
                className={`text-right font-bold tabular-nums ${
                  price > balance ? "text-ui-bad" : ""
                }`}
              >
                {formatMoney(price)}
              </dd>
            </dl>

            {picking ? (
              <div className="flex items-center gap-2">
                <p className="flex-1 font-bold">
                  {routeFrom === null
                    ? `Click the ${stationLabel.toLowerCase()} it starts from`
                    : `From ${routeFrom}. Now click the ${stationLabel.toLowerCase()} it goes to`}
                </p>
                <button
                  type="button"
                  className="win-button"
                  onClick={() => onOrder(null)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="win-button self-end"
                disabled={price > balance}
                onClick={() => onOrder({ depot: tile, model: model.id, cars })}
              >
                Buy, then pick its route
              </button>
            )}
          </>
        ) : (
          <p className="text-ui-muted">
            {vehicleLabel}s are bought here. This one belongs to another
            company.
          </p>
        )}
      </div>
    </Window>
  );
}
