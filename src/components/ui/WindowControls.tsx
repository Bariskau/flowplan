import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * Minimise, maximise and close, drawn by the app where the window has no
 * native frame (Linux, Windows), so the toolbar can be the title bar, the way
 * IntelliJ does it. Fixed at the top right; the rightmost header leaves room
 * for it (see .fp-custom-chrome in index.css).
 */
export default function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    let unlisten: (() => void) | undefined;
    void win.isMaximized().then(setMaximized).catch(() => {});
    void win
      .onResized(() => {
        void win.isMaximized().then(setMaximized).catch(() => {});
      })
      .then((stop) => (unlisten = stop));
    return () => unlisten?.();
  }, []);

  const win = getCurrentWindow();
  const button = "fp-wc-btn";
  return (
    <div className="fp-window-controls" role="group" aria-label="Window">
      <button type="button" className={button} aria-label="Minimize" title="Minimize" onClick={() => void win.minimize()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M1 5.5h8" stroke="currentColor" strokeWidth="1.1" /></svg>
      </button>
      <button
        type="button"
        className={button}
        aria-label={maximized ? "Restore" : "Maximize"}
        title={maximized ? "Restore" : "Maximize"}
        onClick={() => void win.toggleMaximize()}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.1">
            <rect x="1" y="3" width="6" height="6" rx="0.8" />
            <path d="M3 3V1.8c0-.44.36-.8.8-.8h4.4c.44 0 .8.36.8.8v4.4c0 .44-.36.8-.8.8H7" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.1">
            <rect x="1" y="1" width="8" height="8" rx="1" />
          </svg>
        )}
      </button>
      <button type="button" className={`${button} fp-wc-close`} aria-label="Close" title="Close" onClick={() => void win.close()}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden stroke="currentColor" strokeWidth="1.1">
          <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
        </svg>
      </button>
    </div>
  );
}
