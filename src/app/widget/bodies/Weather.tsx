import { Cloud, CloudFog, CloudMoon, CloudOff, CloudRain, CloudSun, Moon, Snowflake, Sun, Zap } from "lucide-react";
import { Muted, Pad, Say } from "../ui";
import { useWidgetConfig, useWidgetPrefs } from "../prefs";
import { useWeather } from "../data/useRemote";
import { bySize } from "../lib/scale";
import { useNow } from "../lib/hooks";
import { isNight, skyAt } from "@/shared/weather/sky";
import type { WidgetBodyProps } from "./props";
import { conditionShort } from "@/shared/i18n/weather";
import { digits, useT } from "../i18n";

const ICONS = {
  sun: Sun,
  part: CloudSun,
  cloud: Cloud,
  fog: CloudFog,
  rain: CloudRain,
  snow: Snowflake,
  storm: Zap,
};
/** After dark the sun gives way to the moon. */
const NIGHT_ICONS: Partial<typeof ICONS> = { sun: Moon, part: CloudMoon };

export default function WeatherWidget({ size }: WidgetBodyProps) {
  const { temperatureUnit: unit } = useWidgetPrefs();
  const cfg = useWidgetConfig("weather");
  const { data: wx, live, source, failed } = useWeather(cfg.place, cfg.lat, cfg.lon, cfg.refreshSec);
  const now = useNow(60_000);

  const tr = useT();
  const t = (c: number) => digits(unit === "C" ? c : Math.round((c * 9) / 5 + 32));
  const night = isNight(skyAt(wx, now.getTime()));
  const key = wx.icon as keyof typeof ICONS;
  const Icon = (night && NIGHT_ICONS[key]) || ICONS[key] || CloudSun;
  const today = wx.forecast[0];

  const big = bySize(size, 20, 25, 31);
  const small = bySize(size, 14, 17, 21);

  // never the sample city dressed up as yours: say the weather could not be had
  if (failed && !live) {
    return (
      <Pad size={size} className="justify-center gap-1.5">
        <CloudOff size={bySize(size, 18, 22)} strokeWidth={2} className="shrink-0 opacity-70" />
        <Say style={{ fontSize: small }}>{tr("No weather for")}</Say>
        <Say style={{ fontSize: big }}>{cfg.place || "—"}</Say>
        <div className="dimmer text-[9.5px] font-semibold">{tr("check the city or your connection")}</div>
      </Pad>
    );
  }

  return (
    <Pad size={size} className="justify-center gap-1">
      <Say>
        <span style={{ fontSize: big }}>
          {t(wx.tempC)}&deg;{unit}
        </span>{" "}
        <span style={{ fontSize: small }}>
          <Muted>{tr("now")}</Muted>
        </span>
      </Say>
      <Say>
        <span style={{ fontSize: small }}>
          <Muted>{tr("in")}</Muted>
        </span>{" "}
        <span style={{ fontSize: big }}>{wx.place}</span>
      </Say>
      <Say>
        <span style={{ fontSize: small }}>
          <Muted>{tr("feels")}</Muted>
        </span>{" "}
        <span style={{ fontSize: big }}>{t(wx.feelsC)}&deg;</span>
      </Say>

      <div className="mt-1.5 flex items-center gap-1.5">
        <Icon size={bySize(size, 16, 20)} strokeWidth={2} className="shrink-0" />
        <Say style={{ fontSize: big }}>{conditionShort(wx.condition)}</Say>
      </div>

      {size === "lg" && today && (
        <Say style={{ fontSize: small }}>
          <Muted>{tr("high")}</Muted> {t(today.hiC)}&deg; <Muted>{tr("low")}</Muted> {t(today.loC)}&deg;
        </Say>
      )}

      {!live ? (
        <div className="dimmer mt-1 text-[9.5px] font-semibold">{tr("sample data")}</div>
      ) : source === "stale" ? (
        <div className="dimmer mt-1 text-[9.5px] font-semibold">{tr("last known")}</div>
      ) : null}
    </Pad>
  );
}
