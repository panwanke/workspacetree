/**
 * 布局层中性类型与常量。
 * 纯 TS：不依赖 React 组件、DOM、Node / Electron API 或产品名（06 §一.2 / §二 Phase 1 验收 8）。
 * 开发 / 原型阶段，不得承载正式项目数据（C16 / ADR-022）。
 */
import type { EdgeType } from '@workspacetree/schema';
import type { EdgeStyleField, ResolvedEdgeStyle } from './edge-style.js';

export type LayoutDirection = 'horizontal' | 'vertical';
export type LayoutStrategy = 'timeline' | 'structure' | 'date-constrained' | 'date-priority';

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface LayoutOptions {
  strategy?: LayoutStrategy;
  nodeWidth?: number;
  nodeHeight?: number;
  horizontalGap?: number;
  verticalGap?: number;
  timelineColumns?: number;
  timelineCrossSize?: number;
}

export const DEFAULT_LAYOUT_OPTIONS = {
  nodeWidth: 220,
  nodeHeight: 76,
  horizontalGap: 90,
  verticalGap: 28,
  timelineColumns: 3,
};

export interface LayoutResult {
  /** nodeId -> 左上角坐标。 */
  positions: Record<string, Point>;
  /** 被 SavedPresentation 手动锁定、自动布局不覆盖的节点。 */
  locked: string[];
  /** 自动布局的确定性顺序。 */
  order: string[];
}

export type VisualLod = 'full' | 'summary';

export const LOD_SCALE_THRESHOLD = 0.35;
export const LOD_MIN_WIDTH = 140;
export const LOD_MIN_HEIGHT = 44;

import type { DerivedNodeScale } from './effective-scale.js';
export type { DerivedNodeScale };

export interface VisualNode {
  id: string;
  position: Point;
  size: Size;
  /** 内部排版基准尺寸 (DOM 内部尺寸，由 effectiveLayoutScale 决定) */
  layoutSize?: Size;
  /** 物理外接边界尺寸 (考虑 effectiveVisualScale 后的实际占位边界) */
  visualSize?: Size;
  /** 卡片最终显示比例，包含祖先分支比例和单节点比例（向后兼容）。 */
  scale: number;
  /** 分支几何比例，不含单节点比例（向后兼容）。 */
  branchScale: number;
  /** 有效排版缩放 (字号与折行) */
  effectiveLayoutScale: number;
  /** 有效几何缩放 (CSS Transform 整体变换) */
  effectiveVisualScale: number;
  /** 节点自身排版缩放 */
  layoutScale: number;
  /** 节点自身几何缩放 */
  visualScale: number;
  /** 分支继承有效排版缩放 */
  branchLayoutScale: number;
  /** 分支继承有效几何缩放 */
  branchVisualScale: number;
  /** 层级拓扑生长合成指标 */
  scaleMetrics?: DerivedNodeScale;
  depth: number;
  startAt: string | null;
  collapsed: boolean;
  collapsedCount: number;
  taskDone: number;
  taskTotal: number;
  externalConnectionCount: number;
  lod: VisualLod;
  branchColor?: string;
}

export interface VisualEdge {
  id: string;
  type: EdgeType;
  sourceId: string;
  targetId: string;
  originalEdgeIds: string[];
  aggregatedCount: number;
  color?: string;
  /** 2D / SVG 使用的完整样式；3D 继续只消费上面的 color。 */
  style2d: ResolvedEdgeStyle;
  /** 原始连线的手工锚点覆盖（仅 direct 边生效），省略时自动选边。 */
  anchors?: EdgeAnchorOverride;
  direct: boolean;
  mixedStyleFields: readonly EdgeStyleField[];
}

export type AnchorSide = 'left' | 'right' | 'top' | 'bottom';

/** 手工指定的连线锚点：边所在侧 + 沿该边的归一化位置（0..1，缺省 0.5）。 */
export interface EdgeAnchorPoint {
  side: AnchorSide;
  offset?: number;
}

export interface EdgeAnchorOverride {
  source?: EdgeAnchorPoint | null;
  target?: EdgeAnchorPoint | null;
}

export interface EdgeAnchors {
  source: Point;
  target: Point;
  sourceSide: AnchorSide;
  targetSide: AnchorSide;
  sourceOffset: number;
  targetOffset: number;
}

export interface DateAnchor {
  date: string;
  position: number;
  nodeIds: string[];
}

/** 2D、3D 与导出共同消费的唯一几何结果。 */
export interface VisualGraph {
  direction: LayoutDirection;
  nodes: VisualNode[];
  nodeById: Record<string, VisualNode>;
  edges: VisualEdge[];
  positions: Record<string, Point>;
  sizes: Record<string, Size>;
  scales: Record<string, number>;
  effectiveLayoutScales?: Record<string, number>;
  effectiveVisualScales?: Record<string, number>;
  derivedScaleMetrics?: Record<string, DerivedNodeScale>;
  locked: string[];
  order: string[];
  dateAnchors: DateAnchor[];
  hiddenNodeIds: string[];
  bounds: Bounds;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type VisibleEdgeTypes = readonly EdgeType[];

/** 06 §二 Phase 1 验收 2：默认只渲染 hierarchy 边。 */
export const DEFAULT_VISIBLE_EDGE_TYPES: VisibleEdgeTypes = ['hierarchy'];
