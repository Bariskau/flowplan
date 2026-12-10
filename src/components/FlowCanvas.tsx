import React, { useMemo, useCallback, useRef, useEffect, useState } from "react";
import { Sheet } from "./ui/Sheet";
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  useStore,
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
  type NodeChange,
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
import type { Card, DependencyKind, FileChange } from "../types";
import { DEPENDENCY_KIND_LABEL, blockingDependencies, criticalPathEdges, dependencyKind } from "../lib/dependencies";
import { formatCardRef } from "../lib/refs";
import CardNode, { CH as CARD_MIN_HEIGHT, type CardNodeData } from "./CardNode";


/** Width of the sidebar lying over the canvas, from the shell's variable. */
function sidebarInset(): number {
  const shell = document.querySelector<HTMLElement>(".fp-shell");
  return shell ? parseFloat(getComputedStyle(shell).getPropertyValue("--fp-sidebar-w")) || 0 : 0;
}

/** Width of the agent panel lying over the canvas's right edge. */
function agentInset(): number {
  const main = document.querySelector<HTMLElement>(".fp-main");
  return main ? parseFloat(getComputedStyle(main).getPropertyValue("--fp-agent-over")) || 0 : 0;
}

/* ---- Dot grid ----
   The same grid as Google Stitch's canvas (read from its bundle): React
   Flow's dot Background with a 16px gap and 2px dots, scaled by a level that
   jumps 4x as you zoom out (with 10% hysteresis so it doesn't flicker at a
   boundary), #666 dots, and a second white copy of the grid shown only
   through a radial mask that follows the pointer, fades in over 500ms and
   out over 800ms once the pointer rests. */
const GRID_LEVELS = [
  { maxZoom: 0.023, gapMultiplier: 64 },
  { maxZoom: 0.094, gapMultiplier: 16 },
  { maxZoom: 0.375, gapMultiplier: 4 },
  { maxZoom: Infinity, gapMultiplier: 1 },
];
const levelFor = (zoom: number) => {
  const index = GRID_LEVELS.findIndex((level) => zoom <= level.maxZoom);
  return index < 0 ? GRID_LEVELS.length - 1 : index;
};
const keepLevel = (zoom: number, current: number) => {
  const level = GRID_LEVELS[current];
  const previous = GRID_LEVELS[current - 1];
  return (level && zoom > level.maxZoom * 1.1) || (previous && zoom < previous.maxZoom * 0.9) ? levelFor(zoom) : current;
};
const GLOW_RADIUS = 100;
const GLOW_FADE_IN = 500;
const GLOW_FADE_OUT = 800;
const NO_MASK = "linear-gradient(transparent, transparent)";

function DotGrid() {
  const zoom = useStore((state) => state.transform[2]);
  const [level, setLevel] = useState(() => levelFor(zoom));
  const next = keepLevel(zoom, level);
  if (next !== level) setLevel(next);
  const { gapMultiplier } = GRID_LEVELS[next];
  const gap = 16 * gapMultiplier;
  const size = 2 * gapMultiplier;
  return (
    <>
      <Background variant={BackgroundVariant.Dots} gap={gap} size={size} color="#666" bgColor="#202124" />
      <Background id="dot-glow-bg" className="dot-glow-bg" variant={BackgroundVariant.Dots} gap={gap} size={size} color="#fff" />
      <DotGlow />
    </>
  );
}

/** Lights the white grid under the pointer through a radial mask. */
function DotGlow() {
  const store = useStoreApi();
  useEffect(() => {
    let layer: HTMLElement | null = null;
    let rect: DOMRect | null = null;
    let frame: number | null = null;
    let glow: { x: number; y: number; alpha: number; lastMove: number; start: number } | null = null;

    const find = () => {
      if (layer?.isConnected) return layer;
      rect = null;
      layer = store.getState().domNode?.querySelector<HTMLElement>(".dot-glow-bg") ?? null;
      if (layer) {
        layer.style.maskImage = NO_MASK;
        layer.style.webkitMaskImage = NO_MASK;
        layer.style.opacity = "0";
      }
      return layer;
    };
    const paint = () => {
      const element = find();
      if (!element) return;
      if (!glow || glow.alpha <= 0.01) {
        element.style.maskImage = NO_MASK;
        element.style.webkitMaskImage = NO_MASK;
        element.style.opacity = "0";
        return;
      }
      const zoom = Math.max(store.getState().transform[2] || 1, 0.05);
      const boost = Math.min(Math.max(Math.min(1 / zoom, 6), 1), 4);
      const a = Math.min(glow.alpha * boost, 1);
      const mask = `radial-gradient(circle ${GLOW_RADIUS}px at ${glow.x}px ${glow.y}px, rgba(0,0,0,${a}) 0%, rgba(0,0,0,${a * 0.8}) 25%, rgba(0,0,0,${a * 0.4}) 55%, transparent 100%)`;
      element.style.opacity = "1";
      element.style.maskImage = mask;
      element.style.webkitMaskImage = mask;
    };
    const tick = () => {
      if (!glow) {
        frame = null;
        return;
      }
      const now = performance.now();
      const sinceMove = now - glow.lastMove;
      const sinceStart = now - glow.start;
      if (sinceStart < GLOW_FADE_IN) {
        const t = sinceStart / GLOW_FADE_IN;
        glow.alpha = 1 - (1 - t) * (1 - t);
      } else if (sinceMove > 0) {
        const t = Math.min(sinceMove / GLOW_FADE_OUT, 1);
        glow.alpha = 1 - t * t;
      }
      paint();
      if (glow.alpha > 0.01 || sinceStart < GLOW_FADE_IN) frame = requestAnimationFrame(tick);
      else {
        glow = null;
        frame = null;
        paint();
      }
    };
    const onMove = (event: MouseEvent) => {
      const element = find();
      if (!element) return;
      rect ??= element.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const now = performance.now();
      if (glow) Object.assign(glow, { x, y, lastMove: now });
      else glow = { x, y, alpha: 0, lastMove: now, start: now };
      frame ??= requestAnimationFrame(tick);
    };
    const forgetRect = () => {
      rect = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("resize", forgetRect, { passive: true });
    window.addEventListener("scroll", forgetRect, { passive: true, capture: true });
    const observer = new ResizeObserver(forgetRect);
    const startup = [0, 100, 300, 800].map((delay) =>
      window.setTimeout(() => {
        const element = find();
        if (element) observer.observe(element);
      }, delay),
    );
    return () => {
      startup.forEach(clearTimeout);
      observer.disconnect();
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("resize", forgetRect);
      window.removeEventListener("scroll", forgetRect, { capture: true });
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [store]);
  return null;
}

const CW = 272;
const GX = 60;
/** The space between two cards stacked in a column. */
const GY = 28;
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

/**
 * Columns by dependency depth, each stacked and centred. Cards grow with
 * their title, description and files, so a column is stacked by each card's
 * measured height; one not drawn yet counts as the shortest card.
 */
function computeLayout(cards: Card[], heights: Record<string, number>): Record<string, { x: number; y: number }> {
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
      const heightOf = (id: string) => heights[id] ?? CARD_MIN_HEIGHT;
      const totalHeight = ids.reduce((sum, id) => sum + heightOf(id), 0) + (ids.length - 1) * GY;
      let y = -totalHeight / 2;
      ids.forEach((id) => {
        positions[id] = { x: +c * (CW + GX), y: Math.round(y) };
        y += heightOf(id) + GY;
      });
    });

  return positions;
}

/* Line style by kind: solid waits, dotted only informs, dashed shares a file. */
const EDGE_DASH: Record<DependencyKind, string> = { blocks: "none", informs: "1.5 4", same_file: "6 4" };

function cardsToEdges(cards: Card[], hovered: string | null): Edge[] {
  const edges: Edge[] = [];
  const critical = criticalPathEdges(cards);
  const titles = new Map(cards.map((card) => [card.id, card.title]));
  for (const card of cards) {
    for (const dep of card.dependencies) {
      const id = `e-${dep}-${card.id}`;
      const kind = dependencyKind(card, dep);
      const reason = card.dependencyNotes?.[dep]?.reason?.trim();
      const onPath = critical.has(id);
      edges.push({
        id,
        source: dep,
        target: card.id,
        animated: false,
        ariaLabel: `${titles.get(card.id) ?? card.id}: ${DEPENDENCY_KIND_LABEL[kind].toLowerCase()} ${titles.get(dep) ?? dep}${reason ? `, ${reason}` : ""}`,
        style: {
          stroke: onPath ? "#80868b" : "#4a4d51",
          strokeDasharray: EDGE_DASH[kind],
          strokeLinecap: "round",
          strokeWidth: onPath ? 1.9 : 1.5,
          cursor: "pointer",
        },
        className: "fp-edge hover:!stroke-fp-danger transition-colors",
        ...(hovered === id
          ? {
              label: `${DEPENDENCY_KIND_LABEL[kind]}${reason ? ` · ${reason}` : ""} · click to unlink`,
              labelStyle: { fill: "#e8eaed", fontSize: 11.5, fontWeight: 500 },
              labelBgStyle: { fill: "rgba(32, 33, 36, 0.94)", stroke: "rgba(218, 220, 224, 0.14)" },
              labelBgPadding: [8, 5] as [number, number],
              labelBgBorderRadius: 8,
              zIndex: 10,
            }
          : {}),
      });
    }
  }
  return edges;
}

const nodeTypes = { card: CardNode };
/* Past this many cards, only those in view are drawn. */
const VISIBLE_ONLY_ABOVE = 40;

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
      rawFitView({
        duration: options?.duration,
        // The glass sidebar lies over the canvas's left edge.
        padding: { top: "84px", bottom: "64px", left: `${sidebarInset() + 48}px`, right: `${agentInset() + 48}px` },
      }),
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

  // Each card's drawn height, from React Flow's measurements.
  const [cardHeights, setCardHeights] = useState<Record<string, number>>({});
  const autoLayout = useMemo(() => computeLayout(cards, cardHeights), [cards, cardHeights]);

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
          ready: card.dependencies.length > 0 && blockingDependencies(card).every((id) => finished.has(id)),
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

  const [hoveredEdge, setHoveredEdge] = useState<string | null>(null);
  const initialEdges = useMemo(() => cardsToEdges(cards, hoveredEdge), [cards, hoveredEdge]);

  const [nodes, setNodes, applyNodeChanges] = useNodesState<FlowNode>(initialNodes);
  const onNodesChange = useCallback(
    (changes: NodeChange<FlowNode>[]) => {
      applyNodeChanges(changes);
      const measured: Record<string, number> = {};
      for (const change of changes) {
        if (change.type === "dimensions" && change.dimensions) measured[change.id] = Math.ceil(change.dimensions.height);
      }
      if (Object.keys(measured).length === 0) return;
      setCardHeights((prev) =>
        Object.entries(measured).some(([id, height]) => Math.abs((prev[id] ?? 0) - height) > 1) ? { ...prev, ...measured } : prev,
      );
    },
    [applyNodeChanges],
  );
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

  // Big plans draw only the cards in view; an export needs all of them.
  const [renderAll, setRenderAll] = useState(false);
  const renderAllRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    renderAllRef.current?.();
    renderAllRef.current = null;
  }, [renderAll]);

  const createSvgBlob = useCallback(async () => {
    if (!renderAll) {
      await new Promise<void>((resolve) => {
        renderAllRef.current = resolve;
        setRenderAll(true);
      });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    try {
      return await exportImage();
    } finally {
      setRenderAll(false);
    }
  }, [renderAll]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportImage = useCallback(async () => {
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
        onEdgeMouseEnter={(_event, edge) => setHoveredEdge(edge.id)}
        onEdgeMouseLeave={() => setHoveredEdge(null)}
        onSelectionChange={handleSelectionChange}
        onNodeContextMenu={handleNodeContextMenu}
        colorMode="dark"
        minZoom={0.12}
        onlyRenderVisibleElements={cards.length > VISIBLE_ONLY_ABOVE && !renderAll}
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
        <DotGrid />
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

      <div className="absolute bottom-3.5 z-[5] animate-zoom-in" style={{ left: "calc(var(--fp-sidebar-w, 0px) + 14px)" }}>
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
