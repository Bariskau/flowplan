import React, { useMemo, useCallback, useRef, useEffect, useState } from "react";
import { Sheet } from "./ui/Sheet";
import {
  ReactFlow,
  useStoreApi,
  useNodesState,
  useEdgesState,
  ReactFlowProvider,
  useReactFlow,
  useOnViewportChange,
  getNodesBounds,
  type Node,
  type Edge,
  type Connection,
  type OnSelectionChangeParams,
} from "@xyflow/react";
import {
  Plus,
  Minus,
  ArrowsOutCardinal,
  PencilSimple,
  Trash,
  Copy,
  X,
} from "@phosphor-icons/react";
import { toPng } from "html-to-image";
import type { Card, FileChange } from "../types";
import { formatCardRef } from "../lib/refs";
import CardNode, { type CardNodeData } from "./CardNode";


/* ---- Dot grid ----
   Measured from Google Stitch's canvas: a 16-unit grid that scales with the
   zoom, dots about 15% of the spacing, and when the spacing would drop under
   5.5px the grid turns four times coarser (and four times finer past 22px),
   so it never crowds or vanishes. The viewport is read from the store and
   written to CSS variables (no React render while panning). A second,
   brighter copy of the grid lights up under the pointer. */
const GRID_UNIT = 16;
const GRID_MIN = 5.5;
const GRID_MAX = 22;
const DOT_RATIO = 0.075; // radius / spacing

function DotGrid({ containerRef }: { containerRef: React.RefObject<HTMLDivElement | null> }) {
  const store = useStoreApi();
  const gridRef = useRef<HTMLDivElement>(null);

  // Follow the viewport.
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    let last = "";
    const apply = (transform: [number, number, number]) => {
      const [x, y, zoom] = transform;
      let gap = GRID_UNIT * zoom;
      while (gap < GRID_MIN) gap *= 4;
      while (gap >= GRID_MAX) gap /= 4;
      const key = `${x}|${y}|${gap}`;
      if (key === last) return;
      last = key;
      grid.style.setProperty("--fp-grid-gap", `${gap}px`);
      grid.style.setProperty("--fp-dot-r", `${Math.max(0.5, gap * DOT_RATIO)}px`);
      grid.style.setProperty("--fp-grid-x", `${x - gap / 2}px`);
      grid.style.setProperty("--fp-grid-y", `${y - gap / 2}px`);
    };
    apply(store.getState().transform);
    return store.subscribe((state) => apply(state.transform));
  }, [store]);

  // The glow under the pointer; scrolling, zooming or dragging lets it fade slowly.
  useEffect(() => {
    const container = containerRef.current;
    const layer = gridRef.current?.querySelector<HTMLElement>(".fp-bright-dots");
    if (!container || !layer) return;
    let idleTimer = 0;
    let frame = 0;
    let x = 0;
    let y = 0;
    const fade = (slow: boolean) => {
      window.clearTimeout(idleTimer);
      layer.classList.toggle("fp-bright-dots--slow", slow);
      layer.classList.remove("fp-bright-dots--on");
    };
    const onMove = (event: MouseEvent) => {
      if (event.buttons !== 0) {
        fade(true);
        return;
      }
      const rect = container.getBoundingClientRect();
      x = event.clientX - rect.left;
      y = event.clientY - rect.top;
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          layer.style.setProperty("--fp-mx", `${x}px`);
          layer.style.setProperty("--fp-my", `${y}px`);
          layer.classList.remove("fp-bright-dots--slow");
          layer.classList.add("fp-bright-dots--on");
        });
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => fade(true), 1500);
    };
    const onWheel = () => fade(true);
    const onLeave = () => fade(false);
    container.addEventListener("mousemove", onMove, { passive: true });
    container.addEventListener("wheel", onWheel, { passive: true });
    container.addEventListener("mouseleave", onLeave);
    return () => {
      container.removeEventListener("mousemove", onMove);
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("mouseleave", onLeave);
      window.clearTimeout(idleTimer);
      cancelAnimationFrame(frame);
    };
  }, [containerRef]);

  return (
    <div ref={gridRef} className="react-flow__background fp-dot-grid" aria-hidden>
      <div className="fp-dots" />
      <div className="fp-dots fp-bright-dots" />
    </div>
  );
}

const CW = 240;
const CH = 140;
const GX = 60;
const GY = 32;
type FlowNode = Node<CardNodeData, "card">;
type FlowViewport = { x: number; y: number; zoom: number };

interface FlowCanvasProps {
  cards: Card[];
  onSelectCard: (id: string | null) => void;
  feedbackCounts: Record<string, number>;
  feedbackTypes: Record<string, string[]>;
  planTitle: string;
  planId: string;
  onFileClick: (path: string, change: FileChange) => void;
  highlightMap: Record<string, "added" | "modified">;
  savedPositions: Record<string, { x: number; y: number }>;
  onPositionsChange: (positions: Record<string, { x: number; y: number }>) => void;
  onAddCard: () => void;
  onEditCard?: (cardId: string) => void;
  onDeleteCard?: (cardId: string) => void;
  onConnectCards?: (sourceId: string, targetId: string) => void;
  onDisconnectCards?: (sourceId: string, targetId: string) => void;
  onExportSvgReady?: (exporter: (() => Promise<Blob | null>) | null) => void;
  onFrameChange?: (frame: { left: number; top: number; width: number; height: number } | null) => void;
  onViewportChange?: (viewport: FlowViewport | null) => void;
  readOnly?: boolean;
  readOnlyLabel?: string;
  /** Project id → display name, for cards that name their own project. */
  projectNames?: Record<string, string>;
  /** Present only where cards can run (the desktop app, plans you own). */
  onRunCard?: (cardId: string) => void;
  /** Pastes a card into the plan's open agent chat; set only while one is open. */
  onSendToChat?: (cardId: string) => void;
}

function areStringArraysEqual(prev: string[] = [], next: string[] = []) {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  return prev.every((value, index) => value === next[index]);
}

function areCardListsEqual(prev: Card[], next: Card[]) {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  return prev.every((card, index) => card === next[index]);
}

function areCardScopedCountsEqual(
  prev: Record<string, number>,
  next: Record<string, number>,
  cards: Card[],
) {
  return cards.every((card) => (prev[card.id] || 0) === (next[card.id] || 0));
}

function areCardScopedTypesEqual(
  prev: Record<string, string[]>,
  next: Record<string, string[]>,
  cards: Card[],
) {
  return cards.every((card) => areStringArraysEqual(prev[card.id] || [], next[card.id] || []));
}

function areCardScopedHighlightsEqual(
  prev: Record<string, "added" | "modified">,
  next: Record<string, "added" | "modified">,
  cards: Card[],
) {
  return cards.every((card) => (prev[card.id] || null) === (next[card.id] || null));
}

function areCardScopedPositionsEqual(
  prev: Record<string, { x: number; y: number }>,
  next: Record<string, { x: number; y: number }>,
  cards: Card[],
) {
  return cards.every((card) => {
    const prevPos = prev[card.id];
    const nextPos = next[card.id];
    if (!prevPos && !nextPos) return true;
    if (!prevPos || !nextPos) return false;
    return prevPos.x === nextPos.x && prevPos.y === nextPos.y;
  });
}

function areFlowCanvasPropsEqual(prev: FlowCanvasProps, next: FlowCanvasProps) {
  if (!areCardListsEqual(prev.cards, next.cards)) return false;
  if (prev.planTitle !== next.planTitle || prev.planId !== next.planId) return false;
  if (!areCardScopedCountsEqual(prev.feedbackCounts, next.feedbackCounts, next.cards)) return false;
  if (!areCardScopedTypesEqual(prev.feedbackTypes, next.feedbackTypes, next.cards)) return false;
  if (!areCardScopedHighlightsEqual(prev.highlightMap, next.highlightMap, next.cards)) return false;
  if (!areCardScopedPositionsEqual(prev.savedPositions, next.savedPositions, next.cards)) return false;
  if (prev.onSelectCard !== next.onSelectCard) return false;
  if (prev.onFileClick !== next.onFileClick) return false;
  if (prev.onPositionsChange !== next.onPositionsChange) return false;
  if (prev.onEditCard !== next.onEditCard) return false;
  if (prev.onDeleteCard !== next.onDeleteCard) return false;
  if (prev.onConnectCards !== next.onConnectCards) return false;
  if (prev.onDisconnectCards !== next.onDisconnectCards) return false;
  if (prev.onExportSvgReady !== next.onExportSvgReady) return false;
  if (prev.onFrameChange !== next.onFrameChange) return false;
  if (prev.onViewportChange !== next.onViewportChange) return false;
  if (prev.readOnly !== next.readOnly || prev.readOnlyLabel !== next.readOnlyLabel) return false;
  if (prev.onRunCard !== next.onRunCard) return false;
  if (prev.onSendToChat !== next.onSendToChat) return false;
  if (!next.cards.every((card) => projectNameOf(prev, card) === projectNameOf(next, card))) return false;
  return true;
}

function projectNameOf(props: Pick<FlowCanvasProps, "projectNames">, card: Card) {
  return card.projectId ? props.projectNames?.[card.projectId] ?? "Unknown project" : undefined;
}

function isNodeDataEqual(prev: CardNodeData, next: CardNodeData) {
  return (
    prev.card === next.card &&
    prev.feedbackCount === next.feedbackCount &&
    prev.feedbackTypes === next.feedbackTypes &&
    prev.planTitle === next.planTitle &&
    prev.planId === next.planId &&
    prev.onFileClick === next.onFileClick &&
    prev.onEdit === next.onEdit &&
    prev.onDelete === next.onDelete &&
    prev.highlight === next.highlight &&
    prev.projectName === next.projectName &&
    prev.ready === next.ready &&
    prev.onRun === next.onRun &&
    prev.onSendToChat === next.onSendToChat
  );
}

function isNodePositionEqual(
  prev: { x: number; y: number },
  next: { x: number; y: number },
) {
  return prev.x === next.x && prev.y === next.y;
}

function computeLayout(cards: Card[]): Record<string, { x: number; y: number }> {
  const cols: Record<string, number> = {};
  const vis = new Set<string>();

  function depth(s: Card): number {
    if (vis.has(s.id)) return cols[s.id] || 0;
    vis.add(s.id);
    if (!s.dependencies.length) {
      cols[s.id] = 0;
      return 0;
    }
    cols[s.id] =
      1 +
      Math.max(
        ...s.dependencies.map((x) => {
          const f = cards.find((z) => z.id === x);
          return f ? depth(f) : 0;
        }),
      );
    return cols[s.id];
  }

  cards.forEach(depth);

  const groups: Record<number, string[]> = {};
  cards.forEach((s) => {
    const c = cols[s.id] || 0;
    (groups[c] = groups[c] || []).push(s.id);
  });

  const orderMap = new Map(cards.map((s) => [s.id, s.order ?? 0]));
  Object.values(groups).forEach((ids) => ids.sort((a, b) => (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0)));

  const positions: Record<string, { x: number; y: number }> = {};
  Object.keys(groups)
    .sort((a, b) => +a - +b)
    .forEach((c) => {
      const ids = groups[+c];
      const totalHeight = ids.length * CH + (ids.length - 1) * GY;
      const startY = -totalHeight / 2;
      ids.forEach((id, i) => {
        positions[id] = { x: +c * (CW + GX), y: startY + i * (CH + GY) };
      });
    });

  return positions;
}

function cardsToEdges(cards: Card[]): Edge[] {
  const edges: Edge[] = [];
  for (const card of cards) {
    for (const dep of card.dependencies) {
      edges.push({
        id: `e-${dep}-${card.id}`,
        source: dep,
        target: card.id,
        animated: false,
        style: {
          stroke: "#3f3f46",
          strokeDasharray: "4 3",
          strokeWidth: 1.5,
          cursor: "pointer",
        },
        className: "hover:!stroke-fp-danger transition-colors",
      });
    }
  }
  return edges;
}

const nodeTypes = { card: CardNode };

function FlowCanvasInner({
  cards,
  onSelectCard,
  feedbackCounts,
  feedbackTypes,
  planTitle,
  planId,
  onFileClick,
  highlightMap,
  savedPositions,
  onPositionsChange,
  onEditCard,
  onDeleteCard,
  onConnectCards,
  onDisconnectCards,
  onExportSvgReady,
  onFrameChange,
  onViewportChange,
  readOnly = false,
  readOnlyLabel,
  projectNames,
  onRunCard,
  onSendToChat,
}: FlowCanvasProps) {
  const { fitView: rawFitView, zoomIn, zoomOut, getNodes, getViewport } = useReactFlow();
  // The toolbar floats over the top of the canvas: keep cards clear of it.
  const fitView = useCallback(
    (options?: { duration?: number }) =>
      rawFitView({ duration: options?.duration, padding: { top: "84px", bottom: "64px", left: "48px", right: "48px" } }),
    [rawFitView],
  );
  const hasFitView = useRef(false);
  const flowRef = useRef<HTMLDivElement>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    id: string;
    top?: number;
    left?: number;
    right?: number;
    bottom?: number;
  } | null>(null);

  const autoLayout = useMemo(() => computeLayout(cards), [cards]);

  const initialNodes = useMemo<FlowNode[]>(() => {
    const finished = new Set(
      cards.filter((card) => card.run?.status === "done" || card.run?.status === "skipped").map((card) => card.id),
    );
    return cards.map((card) => {
      const pos = savedPositions[card.id] || autoLayout[card.id] || { x: 0, y: 0 };
      return {
        id: card.id,
        type: "card" as const,
        position: { x: pos.x, y: pos.y },
        data: {
          card,
          feedbackCount: feedbackCounts[card.id] || 0,
          feedbackTypes: feedbackTypes[card.id] || [],
          planTitle,
          planId,
          onFileClick,
          onEdit: readOnly ? undefined : onEditCard,
          onDelete: readOnly ? undefined : onDeleteCard,
          highlight: highlightMap[card.id] || null,
          projectName: projectNameOf({ projectNames }, card),
          ready: card.dependencies.length > 0 && card.dependencies.every((id) => finished.has(id)),
          onRun: readOnly ? undefined : onRunCard,
          onSendToChat: readOnly ? undefined : onSendToChat,
        },
      };
    });
  }, [
    onRunCard,
    onSendToChat,
    projectNames,
    cards,
    savedPositions,
    autoLayout,
    feedbackCounts,
    feedbackTypes,
    planTitle,
    planId,
    onFileClick,
    onEditCard,
    onDeleteCard,
    highlightMap,
    readOnly,
  ]);

  const initialEdges = useMemo(() => cardsToEdges(cards), [cards]);

  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
  const prevCardIdsRef = useRef<string>("");

  // Sync nodes when inputs change - preserve dragged positions
  useEffect(() => {
    const newCardIds = cards
      .map((c) => c.id)
      .sort()
      .join(",");
    const cardsChanged = newCardIds !== prevCardIdsRef.current;
    prevCardIdsRef.current = newCardIds;

    if (cardsChanged) {
      // Cards added/removed - full reset with positions
      setNodes(initialNodes);
    } else {
      // Keep local node instances, but still apply remote position updates.
      const nodeMap = new Map(initialNodes.map((n) => [n.id, n]));
      setNodes((prev) => {
        let changed = false;
        const nextNodes = prev.map((n) => {
          const updated = nodeMap.get(n.id);
          if (!updated) return n;
          let nextNode = n;
          if (!isNodeDataEqual(n.data, updated.data)) {
            nextNode = { ...nextNode, data: updated.data };
            changed = true;
          }
          if (!isNodePositionEqual(n.position, updated.position)) {
            nextNode = { ...nextNode, position: updated.position };
            changed = true;
          }
          return nextNode;
        });
        return changed ? nextNodes : prev;
      });
    }
  }, [initialNodes, setNodes, cards]);

  useEffect(() => {
    setEdges(initialEdges);
  }, [initialEdges, setEdges]);

  // fitView on first render
  useEffect(() => {
    if (!hasFitView.current && cards.length > 0) {
      hasFitView.current = true;
      const t = setTimeout(() => fitView({ duration: 300 }), 50);
      return () => clearTimeout(t);
    }
  }, [planId, cards.length, fitView]);

  const handleNodeDragStop = useCallback(
    () => {
      const positions: Record<string, { x: number; y: number }> = {};
      for (const n of getNodes()) {
        positions[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
      }
      onPositionsChange(positions);
    },
    [getNodes, onPositionsChange],
  );

  /* ---- Multi-select via ReactFlow native selection ---- */
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    hasFitView.current = false;
    setSelectedNodeIds([]);
    setCtxMenu(null);
  }, [planId]);

  useEffect(() => {
    if (!readOnly) return;
    setSelectedNodeIds([]);
    setCtxMenu(null);
  }, [readOnly]);

  const handleSelectionChange = useCallback(({ nodes: sel }: OnSelectionChangeParams) => {
    if (readOnly) {
      setSelectedNodeIds([]);
      return;
    }
    setSelectedNodeIds(sel.map((n) => n.id));
  }, [readOnly]);

  const handleNodeClick = useCallback(
    (event: React.MouseEvent, node: Node) => {
      if (event.ctrlKey || event.metaKey) return;
      onSelectCard(node.id);
    },
    [onSelectCard],
  );

  const handlePaneClick = useCallback(() => {
    setCtxMenu(null);
    onSelectCard(null);
  }, [onSelectCard]);

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (readOnly) return;
      if (connection.source && connection.target && connection.source !== connection.target) {
        onConnectCards?.(connection.source, connection.target);
      }
    },
    [onConnectCards, readOnly],
  );

  const handleEdgeClick = useCallback(
    (_event: React.MouseEvent, edge: Edge) => {
      if (readOnly) return;
      onDisconnectCards?.(edge.source, edge.target);
    },
    [onDisconnectCards, readOnly],
  );

  const handleCopyRefs = useCallback(() => {
    const sel = cards.filter((c) => selectedNodeIds.includes(c.id));
    const refs = sel.map((card) => formatCardRef(planTitle, card));
    navigator.clipboard.writeText(refs.join("\n")).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }, [cards, planTitle, selectedNodeIds]);

  const createSvgBlob = useCallback(async () => {
    const viewportEl = flowRef.current?.querySelector<HTMLElement>(".react-flow__viewport");
    const flowNodes = getNodes();
    if (!viewportEl || flowNodes.length === 0) return null;

    const bounds = getNodesBounds(flowNodes);
    const padding = 32;
    const width = Math.max(1, Math.ceil(bounds.width + padding * 2));
    const height = Math.max(1, Math.ceil(bounds.height + padding * 2));

    const pngDataUrl = await toPng(viewportEl, {
      backgroundColor: "#202124",
      cacheBust: true,
      pixelRatio: 2,
      width,
      height,
      style: {
        width: `${width}px`,
        height: `${height}px`,
        transform: `translate(${-bounds.x + padding}px, ${-bounds.y + padding}px) scale(1)`,
        transformOrigin: "0 0",
      },
      filter: (node) => {
        const el = node as HTMLElement;
        if (el.classList?.contains("react-flow__background")) return false;
        if (el.classList?.contains("react-flow__selection")) return false;
        if (el.classList?.contains("react-flow__nodesselection")) return false;
        if (el.classList?.contains("react-flow__nodesselection-rect")) return false;
        if (el.classList?.contains("react-flow__panel")) return false;
        return true;
      },
    });

    const svgMarkup = `
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#202124" />
  <image width="${width}" height="${height}" preserveAspectRatio="none" href="${pngDataUrl}" xlink:href="${pngDataUrl}" />
</svg>`;

    return new Blob([svgMarkup], { type: "image/svg+xml;charset=utf-8" });
  }, [getNodes]);

  useEffect(() => {
    onExportSvgReady?.(createSvgBlob);
    return () => onExportSvgReady?.(null);
  }, [createSvgBlob, onExportSvgReady]);

  useOnViewportChange({
    onChange: useCallback((viewport: FlowViewport) => {
      onViewportChange?.(viewport);
    }, [onViewportChange]),
  });

  useEffect(() => {
    const updateFrame = () => {
      const rect = flowRef.current?.getBoundingClientRect();
      onFrameChange?.(
        rect
          ? {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
            }
          : null,
      );
      onViewportChange?.(getViewport());
    };

    updateFrame();
    const resizeObserver = typeof ResizeObserver !== "undefined" && flowRef.current
      ? new ResizeObserver(updateFrame)
      : null;
    if (flowRef.current && resizeObserver) {
      resizeObserver.observe(flowRef.current);
    }
    window.addEventListener("resize", updateFrame);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updateFrame);
      onFrameChange?.(null);
      onViewportChange?.(null);
    };
  }, [getViewport, onFrameChange, onViewportChange, planId, readOnlyLabel]);

  const handleNodeContextMenu = useCallback((event: React.MouseEvent, node: Node) => {
    if (readOnly) return;
    event.preventDefault();
    if (!flowRef.current) return;
    const pane = flowRef.current.getBoundingClientRect();
    setCtxMenu({
      id: node.id,
      top: event.clientY < pane.height - 200 ? event.clientY - pane.top : undefined,
      left: event.clientX < pane.width - 200 ? event.clientX - pane.left : undefined,
      right: event.clientX >= pane.width - 200 ? pane.right - event.clientX : undefined,
      bottom: event.clientY >= pane.height - 200 ? pane.bottom - event.clientY : undefined,
    });
  }, [readOnly]);

  const closeCtxMenu = useCallback(() => setCtxMenu(null), []);

  // Close context menu on any click
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [ctxMenu]);

  return (
    <div ref={flowRef} className="fp-canvas w-full h-full relative">
      <ReactFlow<FlowNode, Edge>
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={nodeTypes}
        onNodeDragStop={handleNodeDragStop}
        onNodeClick={handleNodeClick}
        onPaneClick={handlePaneClick}
        onConnect={handleConnect}
        onEdgeClick={handleEdgeClick}
        onSelectionChange={handleSelectionChange}
        onNodeContextMenu={handleNodeContextMenu}
        colorMode="dark"
        minZoom={0.12}
        connectionLineStyle={{
          stroke: "rgba(229, 231, 235, 0.92)",
          strokeWidth: 2.25,
          strokeDasharray: "6 5",
        }}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        elementsSelectable={!readOnly}
        proOptions={{ hideAttribution: true }}
        style={{ background: "transparent" }}
      >
        <DotGrid containerRef={flowRef} />
      </ReactFlow>

      {/* Context menu */}
      {ctxMenu && !readOnly && (
        <Sheet
          className=" absolute z-[50] min-w-[148px] rounded-[14px] animate-ctx-menu p-1.5"
          style={{ top: ctxMenu.top, left: ctxMenu.left, right: ctxMenu.right, bottom: ctxMenu.bottom }}
        >
          <button
            onClick={(e) => {
              e.stopPropagation();
              onEditCard?.(ctxMenu.id);
              closeCtxMenu();
            }}
            className="w-full bg-transparent border border-transparent cursor-pointer py-2 px-3 rounded-xl flex items-center gap-2.5 text-[13px] font-medium font-sans whitespace-nowrap transition-all duration-150 ease-out text-fp-text hover:bg-white/6 active:bg-white/8"
          >
            <PencilSimple size={14} className="text-white/50" />
            <span>Edit</span>
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDeleteCard?.(ctxMenu.id);
              closeCtxMenu();
            }}
            className="w-full bg-transparent border border-transparent cursor-pointer py-2 px-3 rounded-xl flex items-center gap-2.5 text-[13px] font-medium font-sans whitespace-nowrap transition-all duration-150 ease-out text-fp-danger hover:bg-fp-danger-dim active:bg-fp-danger/20"
          >
            <Trash size={14} />
            <span>Delete</span>
          </button>
        </Sheet>
      )}

      {/* Custom zoom controls */}
      {readOnlyLabel && (
        // Below the toolbar, which floats over the top of the canvas.
        <div className="pointer-events-none absolute left-1/2 top-[64px] z-[5] -translate-x-1/2 animate-zoom-in">
          <Sheet className="inline-flex h-7 max-w-[calc(100vw-48px)] items-center gap-2 whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium text-white/75">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#b69cff]" aria-hidden />
            <span className="truncate">{readOnlyLabel}</span>
            <span className="shrink-0 text-white/35">· read only</span>
          </Sheet>
        </div>
      )}

      <div className="absolute bottom-3.5 left-3.5 z-[5] animate-zoom-in">
        <div className="fp-tool-group" role="toolbar" aria-label="Zoom">
          <button type="button" className="fp-tool-btn" aria-label="Zoom out" title="Zoom out" onClick={() => zoomOut({ duration: 200 })}>
            <Minus size={14} />
          </button>
          <button type="button" className="fp-tool-btn" aria-label="Fit view" title="Fit view" onClick={() => fitView({ duration: 300 })}>
            <ArrowsOutCardinal size={14} />
          </button>
          <button type="button" className="fp-tool-btn" aria-label="Zoom in" title="Zoom in" onClick={() => zoomIn({ duration: 200 })}>
            <Plus size={14} />
          </button>
        </div>
      </div>

      {/* Multi-select action bar */}
      {!readOnly && selectedNodeIds.length > 0 && (
        <Sheet
          className="fp-selection-bar absolute z-[6] flex items-center gap-2 py-1.5 pl-3 pr-1.5 rounded-full animate-slide-up"
          style={{ bottom: 14, right: 14 }}
        >
          <span className="text-[12px] text-white/60 font-medium">
            {selectedNodeIds.length} card{selectedNodeIds.length > 1 ? "s" : ""} selected
          </span>
          <button
            onClick={handleCopyRefs}
            className="flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-white/8 border-none text-[12px] font-medium text-white/80 cursor-pointer transition-all duration-150 hover:bg-white/12 hover:text-white active:scale-95"
          >
            <Copy size={13} weight="bold" />
            {copied ? "Copied!" : "Copy refs"}
          </button>
          <button
            onClick={() => setSelectedNodeIds([])}
            title="Clear selection"
            className="w-7 h-7 flex items-center justify-center rounded-full bg-transparent border-none text-white/40 cursor-pointer transition-all duration-150 hover:bg-white/8 hover:text-white/80"
          >
            <X size={13} weight="bold" />
          </button>
        </Sheet>
      )}
    </div>
  );
}

export default React.memo(function FlowCanvas(props: FlowCanvasProps) {
  return (
    <ReactFlowProvider>
      <FlowCanvasInner {...props} />
    </ReactFlowProvider>
  );
}, areFlowCanvasPropsEqual);
