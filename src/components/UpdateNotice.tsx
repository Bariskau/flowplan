import { useEffect, useState } from "react";
import { ArrowCircleUp, X } from "@phosphor-icons/react";
import * as api from "../lib/api";
import Button from "./ui/Button";
import { Sheet } from "./ui/Sheet";

/** Wait a moment after launch so the check never competes with the first paint. */
const LAUNCH_CHECK_DELAY_MS = 4000;

/**
 * Offers a newer FlowPlan: checked quietly at launch, or found by
 * "Check for Updates…". Nothing is downloaded until the person chooses
 * Install; "Later" asks again at the next launch.
 */
export default function UpdateNotice() {
  const [update, setUpdate] = useState<api.UpdateInfo | null>(null);
  const [running, setRunning] = useState(0);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api.checkForUpdate().then((found) => {
        if (!cancelled && found) setUpdate(found);
      });
    }, LAUNCH_CHECK_DELAY_MS);
    const onFound = (event: Event) => {
      const detail = (event as CustomEvent<api.UpdateInfo>).detail;
      if (!detail?.version) return;
      setError(null);
      setUpdate(detail);
    };
    window.addEventListener("fp-update-available", onFound);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener("fp-update-available", onFound);
    };
  }, []);

  // Say what a restart would stop, and keep it current while the card is up.
  useEffect(() => {
    if (!update) return;
    const refresh = () => void api.liveSessionCount().then(setRunning).catch(() => setRunning(0));
    refresh();
    const timer = window.setInterval(refresh, 3000);
    return () => window.clearInterval(timer);
  }, [update]);

  if (!update) return null;

  const install = async () => {
    setInstalling(true);
    setError(null);
    try {
      await api.installUpdate();
    } catch (err) {
      setError(typeof err === "string" ? err : err instanceof Error ? err.message : "The update couldn't be installed.");
      setInstalling(false);
    }
  };

  return (
    <Sheet
      role="status"
      aria-live="polite"
      className="animate-toast pointer-events-auto w-[320px] rounded-[16px] p-3.5"
    >
      <div className="flex items-start gap-2.5">
        <ArrowCircleUp size={20} weight="fill" className="mt-px shrink-0 text-fp-accent" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold leading-snug text-white/92">FlowPlan {update.version} is available</div>
          <div className="mt-0.5 text-[11.5px] leading-snug text-white/50">
            You have {update.currentVersion}.{" "}
            {installing
              ? "Downloading and installing; FlowPlan restarts when it's done."
              : running > 0
                ? `Installing restarts FlowPlan and stops ${running} running agent${running === 1 ? "" : "s"}.`
                : "Installing restarts FlowPlan."}
          </div>
          {error && <div className="mt-1.5 text-[11.5px] leading-snug text-[#ff8a80]">{error}</div>}
        </div>
        {!installing && (
          <button
            type="button"
            onClick={() => setUpdate(null)}
            aria-label="Dismiss"
            className="-mr-0.5 -mt-0.5 grid h-5 w-5 shrink-0 cursor-pointer place-items-center rounded-full border-none bg-transparent p-0 text-white/35 transition-colors hover:bg-white/[0.08] hover:text-white/80"
          >
            <X size={11} weight="bold" />
          </button>
        )}
      </div>
      <div className="mt-3 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => setUpdate(null)} disabled={installing}>
          Later
        </Button>
        <Button variant="accent" size="sm" onClick={() => void install()} disabled={installing}>
          {installing ? "Installing…" : error ? "Try again" : "Install and restart"}
        </Button>
      </div>
    </Sheet>
  );
}
