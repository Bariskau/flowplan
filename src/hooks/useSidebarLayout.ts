import { useCallback, useState } from "react";

const SIDEBAR_MIN = 210;
const SIDEBAR_MAX = 380;
const SIDEBAR_DEFAULT = 260;
const AGENT_MIN = 380;
const AGENT_DEFAULT = 560;

/** The sidebar's width and collapsed state and the agent panel's width, kept across launches. */
export function useSidebarLayout() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem("flowplan.sidebar.collapsed") === "1");
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(localStorage.getItem("flowplan.sidebar.width"));
    return Number.isFinite(saved) && saved >= SIDEBAR_MIN && saved <= SIDEBAR_MAX ? saved : SIDEBAR_DEFAULT;
  });
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const [agentWidth, setAgentWidthState] = useState(() => {
    const saved = Number(localStorage.getItem("flowplan.agent.width"));
    return Number.isFinite(saved) && saved >= AGENT_MIN ? saved : AGENT_DEFAULT;
  });

  const setAgentWidth = useCallback((width: number) => {
    setAgentWidthState(width);
    localStorage.setItem("flowplan.agent.width", String(width));
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((collapsed) => {
      localStorage.setItem("flowplan.sidebar.collapsed", collapsed ? "0" : "1");
      return !collapsed;
    });
  }, []);

  const startSidebarResize = useCallback(
    (event: React.PointerEvent) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = sidebarWidth;
      setSidebarResizing(true);
      const onMove = (move: PointerEvent) => {
        setSidebarWidth(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, startWidth + move.clientX - startX)));
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setSidebarResizing(false);
        setSidebarWidth((width) => {
          localStorage.setItem("flowplan.sidebar.width", String(width));
          return width;
        });
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [sidebarWidth],
  );

  const resetSidebarWidth = useCallback(() => {
    setSidebarWidth(SIDEBAR_DEFAULT);
    localStorage.setItem("flowplan.sidebar.width", String(SIDEBAR_DEFAULT));
  }, []);

  return {
    sidebarCollapsed,
    sidebarWidth,
    sidebarResizing,
    agentWidth,
    setAgentWidth,
    toggleSidebar,
    startSidebarResize,
    resetSidebarWidth,
  };
}
