import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { fetchNoticeSenders, fetchNotifyExe, type NoticeSender } from "@/shared/ipc/commands";
import { fmtDate } from "@/shared/i18n/format";
import { isTauri } from "@/shared/lib/env";
import { digits, useT } from "@/app/manager/i18n";

const ARGS = 'notify "Build finished" --state done';
/** Pasted into PowerShell as is: the call operator runs a quoted path. */
const example = (exe: string | null) => (exe ? `& "${exe}" ${ARGS}` : `widgeto ${ARGS}`);
const PIPE = String.raw`\\.\pipe\widgeto`;
/** The list only matters while it is on screen; a slow poll is plenty. */
const POLL_MS = 4000;

/**
 * How to send the island a notice, and who has: so a pop-out from a script
 * the user forgot about can be traced back to it.
 */
export function NoticeSenders() {
  const t = useT();
  const [senders, setSenders] = useState<NoticeSender[]>([]);
  const [copied, setCopied] = useState(false);
  const [exe, setExe] = useState<string | null>(null);
  useEffect(() => {
    if (isTauri()) void fetchNotifyExe().then(setExe).catch(() => {});
  }, []);
  const command = example(exe);

  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    const read = () =>
      void fetchNoticeSenders()
        .then((s) => live && setSenders(s))
        .catch(() => {});
    read();
    const timer = setInterval(read, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = () =>
    void navigator.clipboard
      .writeText(command)
      .then(() => setCopied(true))
      .catch(() => {});

  return (
    <div className="px-4 py-3">
      <div className="text-[11px] leading-[1.45] text-ink-500">
        {t("Try it in PowerShell. Scripts can also write JSON lines to the pipe {pipe}.", { pipe: PIPE })}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <code dir="ltr" title={command} className="well min-w-0 flex-1 truncate px-3 py-2 font-mono text-[11px] text-ink-300">
          {command}
        </code>
        <button type="button" className="btn btn-ghost size-7 px-0" onClick={copy} title={t("Copy")} aria-label={t("Copy")}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      <div className="mt-3 text-[11.5px] text-ink-300">{t("Heard from since Widgeto started")}</div>
      {senders.length === 0 ? (
        <div className="mt-1 text-[11px] text-ink-500">{t("Nothing yet.")}</div>
      ) : (
        <ul className="mt-1 space-y-0.5">
          {senders.map((s) => (
            <li key={s.name} className="flex items-baseline justify-between gap-3 text-[11px]">
              <span dir="auto" className="truncate text-ink-200">{s.name || t("Unnamed script")}</span>
              <span className="shrink-0 tabular-nums text-ink-500">
                {t("{n} notices · last at {time}", {
                  n: digits(s.count),
                  time: fmtDate(new Date(s.last), { hour: "numeric", minute: "2-digit" }),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
