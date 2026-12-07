import { Bluetooth, Coffee, Moon, Sun, Wifi, WifiOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { isTauri } from "@/shared/lib/env";
import type { BtDevice } from "@/shared/island/protocol";
import { fmtDate } from "@/shared/i18n/format";
import { invoke } from "../data/bridge";
import { useCoalesced } from "../data/useCoalesced";
import { digits, useT } from "../i18n";
import { Slider } from "./parts";

/** What the native side reports; a `null` is something this PC doesn't have. */
interface Awake {
  on: boolean;
  /** ms since the epoch; null while on means until turned off */
  until: number | null;
}
interface Toggles {
  awake: Awake;
  wifi: boolean | null;
  bluetooth: boolean | null;
  dark: boolean | null;
  brightness: number | null;
}

const SAMPLE: Toggles = {
  awake: { on: false, until: null },
  wifi: true,
  bluetooth: false,
  dark: true,
  brightness: 65,
};
const SAMPLE_DEVICES: BtDevice[] = [{ id: "dev", name: "Liberty 4 NC", kind: "headphones", battery: 62 }];

/** Read again now and then while the tab is open: a timer ends, something else flips a radio. */
const LOOK_MS = 5000;
/** Keep awake steps through these on each click: an hour, until turned off, off. */
const AWAKE_HOUR = 60;

const live = isTauri();

/**
 * The last reading, kept past the tab closing: the panel is mounted afresh
 * each time the tab opens, and showing what was true a moment ago beats an
 * empty island while the native side looks again.
 */
let lastToggles: Toggles | null = live ? null : SAMPLE;
let lastDevices: BtDevice[] = live ? [] : SAMPLE_DEVICES;

/**
 * Runs `look` unless the one before it is still out, so a slow answer
 * doesn't pile more of the same up behind it every few seconds.
 */
function oneAtATime<T>(look: () => Promise<T>): () => Promise<T | undefined> {
  let busy = false;
  return async () => {
    if (busy) return undefined;
    busy = true;
    try {
      return await look();
    } finally {
      busy = false;
    }
  };
}
const readToggles = oneAtATime(() => invoke<Toggles>("toggles_read"));
const readDevices = oneAtATime(() => invoke<BtDevice[]>("bt_devices"));

function useToggles() {
  const [state, setState] = useState<Toggles | null>(lastToggles);
  // what is connected over Bluetooth, for the Bluetooth tile
  const [devices, setDevices] = useState<BtDevice[]>(lastDevices);
  // a change on its way out: readings that come back meanwhile would undo it on screen
  const quietUntil = useRef(0);

  useEffect(() => {
    lastToggles = state;
  }, [state]);

  const read = useCallback(async () => {
    if (!live) return;
    // apart, so the tiles never wait on the Bluetooth device list, which
    // can take far longer than the toggles themselves
    void readDevices()
      .then((connected) => {
        if (!connected) return;
        lastDevices = connected;
        setDevices(connected);
      })
      .catch(() => {
        /* leave what is showing */
      });
    try {
      const next = await readToggles();
      if (next && Date.now() >= quietUntil.current) setState(next);
    } catch {
      /* leave what is showing */
    }
  }, []);

  useEffect(() => {
    void read();
    const timer = setInterval(() => void read(), LOOK_MS);
    return () => clearInterval(timer);
  }, [read]);

  /** Show the change now, then make it; put it back if it didn't take. */
  const change = useCallback(
    async <K extends keyof Toggles>(key: K, shown: Toggles[K], run: () => Promise<Toggles[K]>) => {
      quietUntil.current = Date.now() + 1500;
      setState((s) => s && { ...s, [key]: shown });
      if (!live) return;
      try {
        const got = await run();
        setState((s) => s && { ...s, [key]: got });
      } catch {
        quietUntil.current = 0;
        void read();
      }
    },
    [read],
  );

  const setBrightness = useCoalesced((percent: number) =>
    live ? invoke<number>("toggles_brightness", { percent }) : Promise.resolve(percent),
  );

  return { state, devices, change, setBrightness, quiet: () => (quietUntil.current = Date.now() + 1500) };
}

export function TogglesPanel({ h24 }: { h24: boolean }) {
  const t = useT();
  const { state, devices, change, setBrightness, quiet } = useToggles();
  // the slider's own value while it is being dragged
  const [level, setLevel] = useState<number | null>(null);

  if (!state) return null;
  const s = state;

  const awakeNext = (): { on: boolean; minutes: number | null } =>
    !s.awake.on ? { on: true, minutes: AWAKE_HOUR } : s.awake.until ? { on: true, minutes: null } : { on: false, minutes: null };
  const awakeLabel = !s.awake.on
    ? t("Off")
    : s.awake.until
      ? t("Until {time}", { time: fmtDate(new Date(s.awake.until), { hour: "numeric", minute: "2-digit", hour12: !h24 }) })
      : t("No time limit");

  const tiles: ReactNode[] = [
    <Tile
      key="awake"
      on={s.awake.on}
      icon={<Coffee size={15} />}
      label={t("Keep awake")}
      state={awakeLabel}
      title={t("Keeps the PC and screen from going to sleep. Click again for longer, then off.")}
      onClick={() => {
        const next = awakeNext();
        const shown: Awake = next.on
          ? { on: true, until: next.minutes ? Date.now() + next.minutes * 60_000 : null }
          : { on: false, until: null };
        void change("awake", shown, () => (live ? invoke<Awake>("toggles_awake", next) : Promise.resolve(shown)));
      }}
    />,
  ];
  if (s.wifi !== null) {
    const on = s.wifi;
    tiles.push(
      <Tile
        key="wifi"
        on={on}
        icon={on ? <Wifi size={15} /> : <WifiOff size={15} />}
        label={t("Wi-Fi")}
        state={on ? t("On") : t("Off")}
        onClick={() => void change("wifi", !on, () => invoke<boolean>("toggles_radio", { kind: "wifi", on: !on }))}
      />,
    );
  }
  if (s.bluetooth !== null) {
    const on = s.bluetooth;
    tiles.push(
      <Tile
        key="bluetooth"
        on={on}
        icon={<Bluetooth size={15} />}
        label={t("Bluetooth")}
        state={!on ? t("Off") : btState(devices, t("On"), (n) => t("{n} connected", { n: digits(n) }))}
        title={on && devices.length ? devices.map((d) => (d.battery != null ? `${d.name} · ${digits(`${d.battery}%`)}` : d.name)).join("\n") : undefined}
        onClick={() => void change("bluetooth", !on, () => invoke<boolean>("toggles_radio", { kind: "bluetooth", on: !on }))}
      />,
    );
  }
  if (s.dark !== null) {
    const on = s.dark;
    tiles.push(
      <Tile
        key="dark"
        on={on}
        icon={<Moon size={15} />}
        label={t("Dark mode")}
        state={on ? t("On") : t("Off")}
        title={t("Windows and your apps")}
        onClick={() => void change("dark", !on, () => invoke<boolean>("toggles_dark", { on: !on }))}
      />,
    );
  }

  const brightness = level ?? s.brightness;
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${tiles.length}, minmax(0, 1fr))` }}>
        {tiles}
      </div>
      {brightness !== null && (
        <div className="island-card flex items-center gap-3 !py-2.5" title={t("Brightness")}>
          <Sun size={15} className="shrink-0 text-white/60" />
          <div className="flex-1">
            <Slider
              label={t("Brightness")}
              value={brightness / 100}
              onChange={(f) => {
                const p = Math.round(f * 100);
                quiet();
                setLevel(p);
                setBrightness(p);
              }}
              // the last value already went out with onChange; this only
              // hands the number back from the slider to the panel's state
              onCommit={(f) => {
                const p = Math.round(f * 100);
                setLevel(null);
                void change("brightness", p, async () => p);
              }}
            />
          </div>
          <span className="w-9 text-end text-[11.5px] font-bold tabular-nums text-white/70">{digits(`${brightness}%`)}</span>
        </div>
      )}
    </div>
  );
}

/** "62% · Liberty 4 NC" with one device on, "2 connected" with more, "On" with none. */
function btState(devices: BtDevice[], on: string, many: (n: number) => string): string {
  if (devices.length > 1) return many(devices.length);
  const d = devices[0];
  if (!d) return on;
  // the battery first: a long name would push it out of the tile
  return d.battery != null ? `${digits(`${d.battery}%`)} · ${d.name}` : d.name;
}

function Tile({ on, icon, label, state, title, onClick }: {
  on: boolean;
  icon: ReactNode;
  label: string;
  state: string;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title ?? label}
      onClick={onClick}
      className={`island-toggle-tile ${on ? "is-on" : ""}`}
    >
      <span className="island-toggle-icon">{icon}</span>
      <span className="mt-auto truncate text-start text-[12px] font-bold text-white">{label}</span>
      <span className="truncate text-start text-[10px] font-semibold text-white/50">{state}</span>
    </button>
  );
}
