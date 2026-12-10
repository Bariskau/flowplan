import { useEffect } from "react";

const CURSOR_SEND_INTERVAL_MS = 120;

export type CanvasFrame = { left: number; top: number; width: number; height: number };
export type CanvasViewport = { x: number; y: number; zoom: number };
type CursorMessage = { x: number; y: number; active: boolean };

/**
 * Sends this window's pointer, in canvas coordinates, to the room the plan on
 * screen is shared in: throttled, skipped for small moves, and marked inactive
 * when the pointer leaves the canvas or the window.
 */
export function useCursorBroadcast({
  roomId,
  selfSessionId,
  canvasFrame,
  canvasViewport,
  broadcastCursor,
}: {
  roomId: string | null | undefined;
  selfSessionId: string | null | undefined;
  canvasFrame: CanvasFrame | null;
  canvasViewport: CanvasViewport | null;
  broadcastCursor: (roomId: string, cursor: CursorMessage, selfSessionId: string) => void;
}) {
  useEffect(() => {
    if (!roomId || selfSessionId == null || !canvasViewport) return;

    let lastSentAt = 0;
    let lastX = 0;
    let lastY = 0;
    let active = false;
    let pendingCursor: CursorMessage | null = null;
    let pendingTimer: number | null = null;

    const sendCursor = (x: number, y: number, nextActive: boolean) => {
      lastX = x;
      lastY = y;
      active = nextActive;
      lastSentAt = performance.now();
      broadcastCursor(roomId, { x, y, active: nextActive }, selfSessionId);
    };

    const clearPending = () => {
      if (pendingTimer) {
        window.clearTimeout(pendingTimer);
        pendingTimer = null;
      }
    };

    const flushPending = () => {
      clearPending();
      if (!pendingCursor) return;
      const next = pendingCursor;
      pendingCursor = null;
      sendCursor(next.x, next.y, next.active);
    };

    const scheduleCursor = (x: number, y: number, nextActive: boolean) => {
      pendingCursor = { x, y, active: nextActive };
      const now = performance.now();
      const wait = Math.max(0, CURSOR_SEND_INTERVAL_MS - (now - lastSentAt));
      if (wait === 0) {
        flushPending();
        return;
      }
      if (pendingTimer) return;
      pendingTimer = window.setTimeout(() => {
        flushPending();
      }, wait);
    };

    const handlePointerMove = (event: PointerEvent) => {
      const rect = canvasFrame;
      const viewport = canvasViewport;
      if (!rect || !viewport || rect.width <= 0 || rect.height <= 0 || viewport.zoom <= 0) return;
      if (
        event.clientX < rect.left ||
        event.clientX > rect.left + rect.width ||
        event.clientY < rect.top ||
        event.clientY > rect.top + rect.height
      ) {
        handleInactive();
        return;
      }
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;
      const x = (localX - viewport.x) / viewport.zoom;
      const y = (localY - viewport.y) / viewport.zoom;
      const flowThreshold = 12 / viewport.zoom;
      const reference = pendingCursor ?? { x: lastX, y: lastY, active };
      if (
        reference.active &&
        Math.abs(x - reference.x) < flowThreshold &&
        Math.abs(y - reference.y) < flowThreshold
      ) {
        return;
      }
      scheduleCursor(x, y, true);
    };

    const handleInactive = () => {
      const reference = pendingCursor ?? { x: lastX, y: lastY, active };
      if (!reference.active) return;
      scheduleCursor(reference.x, reference.y, false);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        handleInactive();
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("blur", handleInactive);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    document.documentElement.addEventListener("mouseleave", handleInactive);

    return () => {
      handleInactive();
      flushPending();
      clearPending();
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("blur", handleInactive);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      document.documentElement.removeEventListener("mouseleave", handleInactive);
    };
  }, [broadcastCursor, canvasFrame, canvasViewport, roomId, selfSessionId]);
}
