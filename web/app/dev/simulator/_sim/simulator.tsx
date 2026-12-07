"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { DeviceSim } from "./device";
import { DeviceFace } from "./device-face";
import { ClockPanel, CommandsPanel, LogPanel, NetworkPanel, PeoplePanel } from "./panels";

const noop = () => () => {};

/** The device lives only in the browser (its queue is in localStorage), so it starts after hydration. */
export function Simulator({ deviceId, devTools }: { deviceId: string; devTools: boolean }) {
  const inBrowser = useSyncExternalStore(noop, () => true, () => false);
  if (!inBrowser) {
    return (
      <div className="grid gap-6 xl:grid-cols-[25rem_minmax(0,1fr)]">
        <Skeleton className="h-[30rem] w-full max-w-[25rem] rounded-xl" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }
  return <Running deviceId={deviceId} devTools={devTools} />;
}

function Running({ deviceId, devTools }: { deviceId: string; devTools: boolean }) {
  const [sim] = useState(() => new DeviceSim(deviceId, devTools));
  useEffect(() => {
    sim.start();
    return () => sim.stop();
  }, [sim]);
  const state = useSyncExternalStore(sim.subscribe, sim.getState, sim.getState);
  const [sound, setSound] = useState(false);

  return (
    <div className="grid gap-6 xl:grid-cols-[25rem_minmax(0,1fr)]">
      <div className="space-y-6 xl:sticky xl:top-20 xl:self-start">
        <DeviceFace sim={sim} state={state} lines={sim.lcdLines()} sound={sound} />
        <ClockPanel sim={sim} state={state} devTools={devTools} />
      </div>
      <div className="min-w-0 space-y-6">
        <PeoplePanel sim={sim} state={state} />
        <NetworkPanel sim={sim} state={state} devTools={devTools} sound={sound} setSound={setSound} />
        <CommandsPanel sim={sim} state={state} />
        <LogPanel sim={sim} state={state} />
      </div>
    </div>
  );
}
