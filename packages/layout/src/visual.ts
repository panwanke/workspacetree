/**
 * 统一视觉几何：时间排序、横纵布局、手动锁点、节点/分支缩放与折叠。
 * 2D、3D 和 SVG 必须消费本模块的结果，不分别推导显示坐标。
 */
import type { DomainState, Edge, EdgeStyle, Node, SavedPresentation } from '@workspacetree/schema';
import { indexWorkspaceTasks, selectNodeNote, workspaceTaskCounts } from '@workspacetree/markdown';
import { resolveGraphBranchColors } from './roles.js';
import { placeStructure } from './structure.js';
import { buildHierarchy } from './tree.js';
import { deriveEffectiveScales } from './effective-scale.js';
import { isDirectVisualEdge, resolveAggregatedEdgeStyle, resolveEdgeStyle } from './edge-style.js';
import {
  DEFAULT_LAYOUT_OPTIONS,
  LOD_MIN_HEIGHT,
  LOD_MIN_WIDTH,
  LOD_SCALE_THRESHOLD,
  type AnchorSide,
  type DateAnchor,
  type EdgeAnchorOverride,
  type EdgeAnchorPoint,
  type EdgeAnchors,
  type LayoutDirection,
  type LayoutOptions,
  type Point,
  type Size,
  type VisualEdge,
  type VisualGraph,
  type VisualNode,
  type VisibleEdgeTypes,
} from './types.js';

type Presentation = Pick<
  SavedPresentation,
  | 'nodePositions'
  | 'branchScales'
  | 'branchVisualScales'
  | 'branchScaleCompensation'
  | 'collapsedByDefault'
  | 'layoutDirection'
  | 'verticalNodePositions'
  | 'nodeScales'
  | 'nodeVisualScales'
  | 'scaleSettings'
  | 'edgeStyles'
> & {
  nodeSizes?: SavedPresentation['nodeSizes'];
};

function compareByDate(a: Node, b: Node): number {
  const aDate = a.startAt ?? null;
  const bDate = b.startAt ?? null;
  if (aDate !== bDate) {
    if (aDate === null) return 1;
    if (bDate === null) return -1;
    return aDate.localeCompare(bDate);
  }
  return a.id.localeCompare(b.id);
}

interface HierarchyLike {
  children: ReadonlyMap<string, string[]>;
  parents: ReadonlyMap<string, string | null>;
  roots: string[];
}

interface SubtreeStats {
  memberCount: Map<string, number>;
  taskDone: Map<string, number>;
  taskTotal: Map<string, number>;
  externalConnections: Map<string, number>;
}

/** 一次后序聚合所有子树统计，避免每个折叠节点重复扫描整份任务与边。 */
function computeSubtreeStats(
  domain: Pick<DomainState, 'nodes' | 'edges'>,
  hierarchy: HierarchyLike,
  ownTasks: ReadonlyMap<string, { total: number; done: number }>,
): SubtreeStats {
  const ids = domain.nodes.map((node) => node.id);
  const memberCount = new Map(ids.map((id) => [id, 1]));
  const taskDone = new Map(ids.map((id) => [id, ownTasks.get(id)?.done ?? 0]));
  const taskTotal = new Map(ids.map((id) => [id, ownTasks.get(id)?.total ?? 0]));
  const degreeSum = new Map(ids.map((id) => [id, 0]));
  const crossInternal = new Map(ids.map((id) => [id, 0]));
  const depths = new Map<string, number>();
  const postorder: string[] = [];
  const visiting = new Set<string>();
  const visit = (id: string, depth: number): void => {
    if (visiting.has(id)) return;
    visiting.add(id);
    depths.set(id, depth);
    for (const child of hierarchy.children.get(id) ?? []) visit(child, depth + 1);
    postorder.push(id);
  };
  for (const root of hierarchy.roots) visit(root, 0);
  for (const id of ids) if (!depths.has(id)) visit(id, 0);

  const parentOf = (id: string): string | null => hierarchy.parents.get(id) ?? null;
  const lca = (a: string, b: string): string | null => {
    let left: string | null = a;
    let right: string | null = b;
    const seen = new Set<string>();
    while (left && right && !seen.has(`${left}:${right}`)) {
      seen.add(`${left}:${right}`);
      const leftDepth = depths.get(left) ?? 0;
      const rightDepth = depths.get(right) ?? 0;
      if (leftDepth > rightDepth) left = parentOf(left);
      else if (rightDepth > leftDepth) right = parentOf(right);
      else if (left !== right) {
        left = parentOf(left);
        right = parentOf(right);
      } else return left;
    }
    return left === right ? left : null;
  };
  for (const edge of domain.edges) {
    degreeSum.set(edge.fromNodeId, (degreeSum.get(edge.fromNodeId) ?? 0) + 1);
    degreeSum.set(edge.toNodeId, (degreeSum.get(edge.toNodeId) ?? 0) + 1);
    if (edge.type === 'hierarchy') continue;
    const ancestor = lca(edge.fromNodeId, edge.toNodeId);
    if (ancestor) crossInternal.set(ancestor, (crossInternal.get(ancestor) ?? 0) + 1);
  }
  for (const id of postorder) {
    const parent = parentOf(id);
    if (!parent || !memberCount.has(parent)) continue;
    memberCount.set(parent, (memberCount.get(parent) ?? 0) + (memberCount.get(id) ?? 0));
    taskTotal.set(parent, (taskTotal.get(parent) ?? 0) + (taskTotal.get(id) ?? 0));
    taskDone.set(parent, (taskDone.get(parent) ?? 0) + (taskDone.get(id) ?? 0));
    degreeSum.set(parent, (degreeSum.get(parent) ?? 0) + (degreeSum.get(id) ?? 0));
    crossInternal.set(parent, (crossInternal.get(parent) ?? 0) + (crossInternal.get(id) ?? 0));
  }
  const externalConnections = new Map<string, number>();
  for (const id of ids) {
    const internal = (memberCount.get(id) ?? 1) - 1 + (crossInternal.get(id) ?? 0);
    externalConnections.set(id, Math.max(0, (degreeSum.get(id) ?? 0) - 2 * internal));
  }
  return { memberCount, taskDone, taskTotal, externalConnections };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function computeBounds(nodes: readonly VisualNode[], padding = 48) {
  if (nodes.length === 0) return { minX: 0, minY: 0, maxX: 320, maxY: 180 };
  const minX = Math.min(...nodes.map((node) => node.position.x)) - padding;
  const minY = Math.min(...nodes.map((node) => node.position.y)) - padding;
  const maxX = Math.max(...nodes.map((node) => node.position.x + node.size.width)) + padding;
  const maxY = Math.max(...nodes.map((node) => node.position.y + node.size.height)) + padding;
  return { minX, minY, maxX, maxY };
}

export function resolveLayoutDirection(
  presentation: Pick<SavedPresentation, 'layoutDirection' | 'nodePositions'>,
): LayoutDirection {
  return (
    presentation.layoutDirection ??
    (Object.keys(presentation.nodePositions).length > 0 ? 'horizontal' : 'vertical')
  );
}

export function markdownPreviewMinHeight(scale: number): number {
  return Math.round(Math.max(110, 124 * Math.min(scale, 2)));
}

export function resolveVisualGraph(
  domain: Pick<DomainState, 'nodes' | 'edges' | 'project' | 'tasks'> &
    Partial<Pick<DomainState, 'spines' | 'blocks'>>,
  presentation: Presentation,
  options: LayoutOptions = {},
): VisualGraph {
  const cfg = { ...DEFAULT_LAYOUT_OPTIONS, ...options };
  const direction = resolveLayoutDirection(presentation);
  const hierarchy = buildHierarchy(domain.nodes, domain.edges);
  const nodeMap = new Map(domain.nodes.map((node) => [node.id, node]));
  const collapsed = new Set(presentation.collapsedByDefault.filter((id) => nodeMap.has(id)));
  const hidden = new Set<string>();
  const hideDescendants = (id: string): void => {
    for (const child of hierarchy.children.get(id) ?? []) {
      if (hidden.has(child)) continue;
      hidden.add(child);
      hideDescendants(child);
    }
  };
  for (const id of collapsed) hideDescendants(id);
  const visibleNodes = domain.nodes.filter((node) => !hidden.has(node.id));
  const visibleIds = new Set(visibleNodes.map((node) => node.id));
  const rawBranchLayoutScales = new Map<string, number>();
  const branchLayoutScales = new Map<string, number>();
  const rawBranchVisualScales = new Map<string, number>();
  const branchVisualScales = new Map<string, number>();
  const depths = new Map<string, number>();
  const visiting = new Set<string>();

  const resolveBranchScales = (id: string): { layout: number; visual: number } => {
    const cachedL = rawBranchLayoutScales.get(id);
    const cachedV = rawBranchVisualScales.get(id);
    if (cachedL !== undefined && cachedV !== undefined) return { layout: cachedL, visual: cachedV };
    if (visiting.has(id)) return { layout: 1, visual: 1 };
    visiting.add(id);

    const parent = hierarchy.parents.get(id) ?? null;
    const parentRaw =
      parent && visibleIds.has(parent) ? resolveBranchScales(parent) : { layout: 1, visual: 1 };

    // 1. 排版分支缩放 (Layout Scale)
    const inheritedL = parentRaw.layout * (presentation.branchScaleCompensation?.[id] ?? 1);
    const rawL = inheritedL * (presentation.branchScales[id] ?? 1);
    rawBranchLayoutScales.set(id, rawL);
    branchLayoutScales.set(id, Math.max(0.1, rawL));

    // 2. 几何分支缩放 (Visual Scale)
    const rawV = parentRaw.visual * (presentation.branchVisualScales?.[id] ?? 1);
    rawBranchVisualScales.set(id, rawV);
    branchVisualScales.set(id, Math.max(0.1, rawV));

    depths.set(id, parent && visibleIds.has(parent) ? (depths.get(parent) ?? 0) + 1 : 0);
    visiting.delete(id);
    return { layout: rawL, visual: rawV };
  };
  for (const node of visibleNodes) resolveBranchScales(node.id);

  const layoutSizes: Record<string, Size> = {};
  const visualSizes: Record<string, Size> = {};
  const sizes: Record<string, Size> = {};
  const effectiveLayoutScales: Record<string, number> = {};
  const effectiveVisualScales: Record<string, number> = {};
  const lodById = new Map<string, 'full' | 'summary'>();
  const taskIndex = indexWorkspaceTasks(domain);
  const derivedScaleMetrics = deriveEffectiveScales(
    domain.nodes,
    hierarchy,
    presentation as SavedPresentation,
  );

  for (const node of visibleNodes) {
    const branchLayout = branchLayoutScales.get(node.id) ?? 1;
    const branchVisual = branchVisualScales.get(node.id) ?? 1;

    const nodeLayout = (presentation.nodeScales ?? {})[node.id] ?? 1;
    const nodeVisual = (presentation.nodeVisualScales ?? {})[node.id] ?? 1;

    const metrics = derivedScaleMetrics[node.id];
    const effLayout = metrics
      ? metrics.effectiveLayoutRatio
      : Math.max(0.1, branchLayout * nodeLayout);
    const effVisual = metrics
      ? metrics.effectiveVisualRatio
      : Math.max(0.1, branchVisual * nodeVisual);

    effectiveLayoutScales[node.id] = effLayout;
    effectiveVisualScales[node.id] = effVisual;

    const lod = effLayout < LOD_SCALE_THRESHOLD ? 'summary' : 'full';
    lodById.set(node.id, lod);

    const customSize = (presentation.nodeSizes ?? {})[node.id];
    let baseWidth: number;
    let baseHeight: number;

    if (customSize) {
      baseWidth = Math.max(LOD_MIN_WIDTH * 0.5, customSize.width * branchLayout);
      baseHeight = Math.max(LOD_MIN_HEIGHT * 0.7, customSize.height * branchLayout);
    } else {
      baseWidth =
        lod === 'summary'
          ? Math.max(LOD_MIN_WIDTH, cfg.nodeWidth * effLayout)
          : cfg.nodeWidth * effLayout;
      baseHeight =
        lod === 'summary'
          ? Math.max(LOD_MIN_HEIGHT, cfg.nodeHeight * effLayout)
          : cfg.nodeHeight * effLayout;
    }
    if (lod === 'full' && selectNodeNote(node, taskIndex.markdownByBlock)?.markdown.trim()) {
      baseHeight = Math.max(baseHeight, markdownPreviewMinHeight(effLayout));
    }

    layoutSizes[node.id] = { width: round(baseWidth), height: round(baseHeight) };
    visualSizes[node.id] = {
      width: round(baseWidth * effVisual),
      height: round(baseHeight * effVisual),
    };

    // 树布局器采用实际几何占位边界 (visualSizes)，使绝对缩放后的实际物理边界参与外部空间与碰撞分配
    sizes[node.id] = visualSizes[node.id];
  }

  const { positions, order, dateAnchors } =
    options.strategy && options.strategy !== 'timeline'
      ? placeStructure(
          visibleNodes,
          hierarchy,
          domain.project.rootNodeId,
          sizes,
          direction,
          cfg,
          domain.spines ?? [],
          options.strategy,
          domain.nodes,
          domain.edges,
        )
      : placeTimeline(visibleNodes, hierarchy, domain.project.rootNodeId, sizes, direction, cfg);

  const manual =
    direction === 'horizontal'
      ? presentation.nodePositions
      : (presentation.verticalNodePositions ?? {});
  const locked: string[] = [];
  for (const [id, point] of Object.entries(manual)) {
    if (!positions[id]) continue;
    positions[id] = { x: point.x, y: point.y };
    locked.push(id);
  }

  const { edgeColors, nodeBranchColors } = resolveGraphBranchColors(
    domain.nodes,
    domain.edges,
    domain.project.rootNodeId,
    domain.spines ?? [],
  );

  const ownTasks = new Map(
    [...taskIndex.byNode].map(([id, items]) => [id, workspaceTaskCounts(items)]),
  );
  const subtreeStats = computeSubtreeStats(domain, hierarchy, ownTasks);
  const visualNodes: VisualNode[] = visibleNodes.map((node) => {
    const isCollapsed = collapsed.has(node.id);
    const effL = effectiveLayoutScales[node.id];
    const effV = effectiveVisualScales[node.id];
    const bL = branchLayoutScales.get(node.id) ?? 1;
    const bV = branchVisualScales.get(node.id) ?? 1;
    const nL = (presentation.nodeScales ?? {})[node.id] ?? 1;
    const nV = (presentation.nodeVisualScales ?? {})[node.id] ?? 1;

    return {
      id: node.id,
      position: positions[node.id],
      size: sizes[node.id],
      layoutSize: layoutSizes[node.id],
      visualSize: visualSizes[node.id],
      scale: effL,
      branchScale: bL,
      effectiveLayoutScale: effL,
      effectiveVisualScale: effV,
      layoutScale: nL,
      visualScale: nV,
      branchLayoutScale: bL,
      branchVisualScale: bV,
      scaleMetrics: derivedScaleMetrics[node.id],
      depth: depths.get(node.id) ?? 0,
      startAt: node.startAt ?? null,
      collapsed: isCollapsed,
      collapsedCount: isCollapsed ? (subtreeStats.memberCount.get(node.id) ?? 1) - 1 : 0,
      taskDone: isCollapsed
        ? (subtreeStats.taskDone.get(node.id) ?? 0)
        : (ownTasks.get(node.id)?.done ?? 0),
      taskTotal: isCollapsed
        ? (subtreeStats.taskTotal.get(node.id) ?? 0)
        : (ownTasks.get(node.id)?.total ?? 0),
      externalConnectionCount: subtreeStats.externalConnections.get(node.id) ?? 0,
      lod: lodById.get(node.id) ?? 'full',
      branchColor: nodeBranchColors.get(node.id) ?? '#64748b',
    };
  });
  const nodeById = Object.fromEntries(visualNodes.map((node) => [node.id, node]));
  const edges = resolveVisualEdges(
    domain.edges,
    domain.nodes,
    nodeById,
    hierarchy.parents,
    undefined,
    edgeColors,
    presentation.edgeStyles,
  );
  return {
    direction,
    nodes: visualNodes,
    nodeById,
    edges,
    positions,
    sizes,
    scales: effectiveLayoutScales,
    effectiveLayoutScales,
    effectiveVisualScales,
    derivedScaleMetrics,
    locked: locked.sort(),
    order,
    dateAnchors,
    hiddenNodeIds: [...hidden].sort(),
    bounds: computeBounds(visualNodes),
  };
}

function placeTimeline(
  nodes: readonly Node[],
  hierarchy: HierarchyLike,
  rootId: string,
  sizes: Readonly<Record<string, Size>>,
  direction: LayoutDirection,
  cfg: typeof DEFAULT_LAYOUT_OPTIONS & LayoutOptions,
): { positions: Record<string, Point>; order: string[]; dateAnchors: DateAnchor[] } {
  const horizontal = direction === 'horizontal';
  const crossGap = horizontal ? cfg.verticalGap : Math.min(cfg.horizontalGap, 44);
  const mainGap = Math.max(1, horizontal ? cfg.horizontalGap : cfg.verticalGap);
  const columns = Math.max(1, Math.floor(cfg.timelineColumns));
  const cardCrossSize = horizontal ? cfg.nodeHeight : cfg.nodeWidth;
  const crossBudget = cfg.timelineCrossSize ?? columns * cardCrossSize + (columns - 1) * crossGap;
  const branchOrder = new Map<string, number>();
  const lanes = new Map<string, number>();
  const stack = [...hierarchy.roots]
    .sort()
    .map((id, index) => ({ id, lane: index % columns }))
    .reverse();
  while (stack.length) {
    const { id, lane } = stack.pop()!;
    if (!sizes[id]) continue;
    branchOrder.set(id, branchOrder.size);
    lanes.set(id, lane);
    const children = (hierarchy.children.get(id) ?? []).slice().sort();
    for (let index = children.length - 1; index >= 0; index--) {
      stack.push({ id: children[index], lane: (lane + index) % columns });
    }
  }
  const rank = (node: Node) => branchOrder.get(node.id) ?? Number.MAX_SAFE_INTEGER;
  const orderedNodes = [...nodes].sort((a, b) => {
    if (a.id === rootId && !a.startAt) return -1;
    if (b.id === rootId && !b.startAt) return 1;
    if (a.startAt === b.startAt || (!a.startAt && !b.startAt)) {
      return rank(a) - rank(b) || a.id.localeCompare(b.id);
    }
    return compareByDate(a, b);
  });

  const positions: Record<string, Point> = {};
  const dateAnchors: DateAnchor[] = [];
  let main = 0;
  let rowCross = 0;
  let rowMainSize = 0;
  let rowCount = 0;
  let currentDate: string | null | undefined;
  let anchor: DateAnchor | undefined;
  const finishRow = () => {
    if (!rowCount) return;
    main += rowMainSize + mainGap;
    rowCross = 0;
    rowMainSize = 0;
    rowCount = 0;
  };

  for (const node of orderedNodes) {
    const date = node.startAt ?? null;
    const undatedRoot = !date && node.id === rootId;
    if (date !== currentDate || undatedRoot) {
      finishRow();
      currentDate = date;
      anchor = date ? { date, position: main, nodeIds: [] } : undefined;
      if (anchor) dateAnchors.push(anchor);
    }
    const { width, height } = sizes[node.id];
    const crossSize = horizontal ? height : width;
    const mainSize = horizontal ? width : height;
    if (rowCount >= columns || (rowCount > 0 && rowCross + crossSize > crossBudget)) {
      finishRow();
    }
    const preferredCross = (lanes.get(node.id) ?? 0) * (cardCrossSize + crossGap);
    const preferredFits = preferredCross >= rowCross && preferredCross + crossSize <= crossBudget;
    const cross = preferredFits ? preferredCross : rowCross;
    positions[node.id] = horizontal ? { x: main, y: cross } : { x: cross, y: main };
    if (anchor) {
      if (anchor.nodeIds.length === 0) anchor.position = main + mainSize / 2;
      anchor.nodeIds.push(node.id);
    }
    rowCount++;
    rowCross = cross + crossSize + crossGap;
    rowMainSize = Math.max(rowMainSize, mainSize);
    if (undatedRoot) finishRow();
  }

  return { positions, order: orderedNodes.map((node) => node.id), dateAnchors };
}

function nearestVisible(
  id: string,
  visible: Readonly<Record<string, VisualNode>>,
  parents: ReadonlyMap<string, string | null>,
): string | null {
  let cursor: string | null = id;
  const seen = new Set<string>();
  while (cursor !== null && !seen.has(cursor)) {
    if (visible[cursor]) return cursor;
    seen.add(cursor);
    cursor = parents.get(cursor) ?? null;
  }
  return null;
}

function manualAnchorOverrides(style: EdgeStyle | undefined): EdgeAnchorOverride | undefined {
  if (!style?.sourceAnchor && !style?.targetAnchor) return undefined;
  return {
    ...(style.sourceAnchor ? { source: style.sourceAnchor } : {}),
    ...(style.targetAnchor ? { target: style.targetAnchor } : {}),
  };
}

export function resolveVisualEdges(
  edges: readonly Edge[],
  _nodes: readonly Node[],
  visible: Readonly<Record<string, VisualNode>>,
  parents: ReadonlyMap<string, string | null>,
  visibleTypes: VisibleEdgeTypes = ['hierarchy', 'dependency', 'reference', 'custom'],
  edgeColors?: ReadonlyMap<string, string>,
  edgeStyles?: Readonly<Record<string, EdgeStyle>>,
): VisualEdge[] {
  const allowed = new Set(visibleTypes);
  const groups = new Map<string, VisualEdge>();
  for (const edge of edges) {
    if (!allowed.has(edge.type)) continue;
    const sourceId = nearestVisible(edge.fromNodeId, visible, parents);
    const targetId = nearestVisible(edge.toNodeId, visible, parents);
    if (!sourceId || !targetId || sourceId === targetId) continue;
    const key = `${edge.type}:${sourceId}:${targetId}`;
    const existing = groups.get(key);
    if (existing) {
      existing.originalEdgeIds.push(edge.id);
      existing.aggregatedCount += 1;
      continue;
    }
    const color =
      edgeColors?.get(edge.id) ??
      (edge.type === 'hierarchy' ? '#64748b' : edge.type === 'dependency' ? '#dc2626' : '#c026d3');
    groups.set(key, {
      id: `visual:${key}`,
      type: edge.type,
      sourceId,
      targetId,
      originalEdgeIds: [edge.id],
      aggregatedCount: 1,
      color,
      style2d: resolveEdgeStyle(edge.type, edgeStyles?.[edge.id], edgeColors?.get(edge.id)),
      anchors: manualAnchorOverrides(edgeStyles?.[edge.id]),
      direct: isDirectVisualEdge(edge, sourceId, targetId),
      mixedStyleFields: [],
    });
  }
  const edgeById = new Map(edges.map((edge) => [edge.id, edge]));
  for (const group of groups.values()) {
    const originals = group.originalEdgeIds.flatMap((id) => {
      const edge = edgeById.get(id);
      return edge ? [edge] : [];
    });
    group.direct =
      originals.length === 1 && isDirectVisualEdge(originals[0]!, group.sourceId, group.targetId);
    const aggregated = resolveAggregatedEdgeStyle(group.type, originals, edgeStyles, edgeColors);
    group.mixedStyleFields = group.direct ? [] : aggregated.mixedStyleFields;
    group.style2d = group.direct
      ? resolveEdgeStyle(
          group.type,
          edgeStyles?.[originals[0]!.id],
          edgeColors?.get(originals[0]!.id),
        )
      : aggregated.style;
    group.anchors = group.direct
      ? manualAnchorOverrides(edgeStyles?.[originals[0]!.id])
      : undefined;
  }
  return [...groups.values()];
}

/** 供 3D 渲染器使用：同一布局结果投影到 x/z 平面，y 只表达层级高度。 */
export function projectVisualNode(node: VisualNode): { x: number; y: number; z: number } {
  return {
    x: node.position.x + node.size.width / 2,
    y: -node.depth * 18,
    z: node.position.y + node.size.height / 2,
  };
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function anchorPointOnBox(
  node: Pick<VisualNode, 'position' | 'size'>,
  side: AnchorSide,
  offset: number,
): Point {
  const t = clamp01(offset);
  switch (side) {
    case 'left':
      return { x: node.position.x, y: node.position.y + node.size.height * t };
    case 'right':
      return { x: node.position.x + node.size.width, y: node.position.y + node.size.height * t };
    case 'top':
      return { x: node.position.x + node.size.width * t, y: node.position.y };
    case 'bottom':
      return {
        x: node.position.x + node.size.width * t,
        y: node.position.y + node.size.height,
      };
  }
}

function pointOnSide(node: VisualNode, side: AnchorSide, offset: number): Point {
  return anchorPointOnBox(node, side, offset);
}

/** 候选锚点对的“顺滑代价”：轴向距离 + 跨轴绕行惩罚 + 逆向回折惩罚 + 布局主轴轻微偏好。 */
function anchorPairCost(
  source: Point,
  target: Point,
  axis: 'horizontal' | 'vertical',
  direction: LayoutDirection,
): number {
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const along = axis === 'horizontal' ? dx : dy;
  const cross = axis === 'horizontal' ? dy : dx;
  const backtrack = along < 0 ? -along * 3 : 0;
  const mainAxisBias = (direction === 'horizontal' ? 'horizontal' : 'vertical') === axis ? -24 : 0;
  return Math.hypot(dx, dy) + Math.abs(cross) * 1.6 + backtrack + mainAxisBias;
}

/**
 * 统一锚点解析：优先采用手工覆盖，否则按几何代价自动选择最顺的一对相对边。
 * 竖向布局中同列父子仍走上/下；斜向错开的节点会自动改用更短的左右连接。
 */
export function visualEdgeAnchors(
  source: VisualNode,
  target: VisualNode,
  direction: LayoutDirection,
  overrides?: EdgeAnchorOverride | null,
): EdgeAnchors {
  const sourceCenter = {
    x: source.position.x + source.size.width / 2,
    y: source.position.y + source.size.height / 2,
  };
  const targetCenter = {
    x: target.position.x + target.size.width / 2,
    y: target.position.y + target.size.height / 2,
  };
  const dx = targetCenter.x - sourceCenter.x;
  const dy = targetCenter.y - sourceCenter.y;
  const horizontalSides = {
    sourceSide: (dx >= 0 ? 'right' : 'left') as AnchorSide,
    targetSide: (dx >= 0 ? 'left' : 'right') as AnchorSide,
  };
  const verticalSides = {
    sourceSide: (dy >= 0 ? 'bottom' : 'top') as AnchorSide,
    targetSide: (dy >= 0 ? 'top' : 'bottom') as AnchorSide,
  };
  const horizontalSource = pointOnSide(source, horizontalSides.sourceSide, 0.5);
  const horizontalTarget = pointOnSide(target, horizontalSides.targetSide, 0.5);
  const verticalSource = pointOnSide(source, verticalSides.sourceSide, 0.5);
  const verticalTarget = pointOnSide(target, verticalSides.targetSide, 0.5);
  const useHorizontal =
    anchorPairCost(horizontalSource, horizontalTarget, 'horizontal', direction) <=
    anchorPairCost(verticalSource, verticalTarget, 'vertical', direction);
  const auto = useHorizontal
    ? {
        source: horizontalSource,
        target: horizontalTarget,
        ...horizontalSides,
      }
    : {
        source: verticalSource,
        target: verticalTarget,
        ...verticalSides,
      };
  const sourceSide = overrides?.source?.side ?? auto.sourceSide;
  const targetSide = overrides?.target?.side ?? auto.targetSide;
  const sourceOffset = overrides?.source ? clamp01(overrides.source.offset ?? 0.5) : 0.5;
  const targetOffset = overrides?.target ? clamp01(overrides.target.offset ?? 0.5) : 0.5;
  return {
    source: pointOnSide(source, sourceSide, sourceOffset),
    target: pointOnSide(target, targetSide, targetOffset),
    sourceSide,
    targetSide,
    sourceOffset,
    targetOffset,
  };
}

/** 将画布上的点吸附到节点边框最近的一边，返回边名与沿边归一化位置。 */
export function nearestAnchorOnNode(
  node: Pick<VisualNode, 'position' | 'size'>,
  point: Point,
): EdgeAnchorPoint {
  const left = node.position.x;
  const right = left + node.size.width;
  const top = node.position.y;
  const bottom = top + node.size.height;
  const width = Math.max(1, node.size.width);
  const height = Math.max(1, node.size.height);
  const candidates: { side: AnchorSide; offset: number; distance: number }[] = [
    (() => {
      const y = Math.min(bottom, Math.max(top, point.y));
      return {
        side: 'left',
        offset: (y - top) / height,
        distance: Math.hypot(point.x - left, point.y - y),
      };
    })(),
    (() => {
      const y = Math.min(bottom, Math.max(top, point.y));
      return {
        side: 'right',
        offset: (y - top) / height,
        distance: Math.hypot(point.x - right, point.y - y),
      };
    })(),
    (() => {
      const x = Math.min(right, Math.max(left, point.x));
      return {
        side: 'top',
        offset: (x - left) / width,
        distance: Math.hypot(point.x - x, point.y - top),
      };
    })(),
    (() => {
      const x = Math.min(right, Math.max(left, point.x));
      return {
        side: 'bottom',
        offset: (x - left) / width,
        distance: Math.hypot(point.x - x, point.y - bottom),
      };
    })(),
  ];
  const best = candidates.reduce((a, b) => (b.distance < a.distance ? b : a));
  return { side: best.side, offset: Math.round(clamp01(best.offset) * 1000) / 1000 };
}

export function visualEdgePath(
  source: VisualNode,
  target: VisualNode,
  direction: LayoutDirection,
  overrides?: EdgeAnchorOverride | null,
): string {
  const anchors = visualEdgeAnchors(source, target, direction, overrides);
  return directionalBezierPath(
    anchors.source,
    anchors.target,
    anchors.sourceSide,
    anchors.targetSide,
  );
}

function sideNormal(side: AnchorSide): Point {
  switch (side) {
    case 'left':
      return { x: -1, y: 0 };
    case 'right':
      return { x: 1, y: 0 };
    case 'top':
      return { x: 0, y: -1 };
    case 'bottom':
      return { x: 0, y: 1 };
  }
}

/**
 * 生成贝塞尔路径。传入 targetDirection 时，两端控制点分别沿各自侧边的法线外推，
 * 保证混合朝向（如右→上）也能平滑出入；省略 targetDirection 时保持旧版单轴行为。
 */
export function directionalBezierPath(
  source: Point,
  target: Point,
  direction: LayoutDirection | AnchorSide,
  targetDirection?: AnchorSide,
): string {
  let c1: Point;
  let c2: Point;
  if (targetDirection) {
    const src = sideNormal(direction as AnchorSide);
    const tgt = sideNormal(targetDirection);
    const span = Math.max(Math.abs(target.x - source.x), Math.abs(target.y - source.y));
    const spread = Math.min(240, Math.max(30, span * 0.42));
    c1 = { x: source.x + src.x * spread, y: source.y + src.y * spread };
    c2 = { x: target.x + tgt.x * spread, y: target.y + tgt.y * spread };
  } else {
    const horizontal = direction === 'horizontal' || direction === 'left' || direction === 'right';
    const offset = horizontal ? target.x - source.x : target.y - source.y;
    const sign =
      direction === 'right' || direction === 'bottom'
        ? 1
        : direction === 'left' || direction === 'top'
          ? -1
          : Math.sign(offset);
    const spread = sign * Math.abs(offset) * 0.45;
    c1 = horizontal ? { x: source.x + spread, y: source.y } : { x: source.x, y: source.y + spread };
    c2 = horizontal ? { x: target.x - spread, y: target.y } : { x: target.x, y: target.y - spread };
  }
  return `M ${round(source.x)},${round(source.y)} C ${round(c1.x)},${round(c1.y)} ${round(c2.x)},${round(c2.y)} ${round(target.x)},${round(target.y)}`;
}
