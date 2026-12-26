import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { BaseEdge, EdgeLabelRenderer, useReactFlow, type EdgeProps } from '@xyflow/react';
import {
  anchorPointOnBox,
  directionalBezierPath,
  nearestAnchorOnNode,
  type AnchorSide,
  type EdgeAnchorPoint,
  type Point,
  type Size,
} from '@workspacetree/layout';

export type AnchorEndpoint = 'source' | 'target';
export type SetEdgeAnchor = (
  edgeId: string,
  endpoint: AnchorEndpoint,
  anchor: EdgeAnchorPoint | null,
) => void;

interface NodeBox {
  position: Point;
  size: Size;
}

function asBox(value: unknown): NodeBox | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const box = value as Partial<NodeBox>;
  if (!box.position || !box.size) return undefined;
  return { position: box.position, size: box.size };
}

interface AnchorDrag {
  endpoint: AnchorEndpoint;
  anchor: EdgeAnchorPoint;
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

/** 与 SVG 导出共用 layout 的贝塞尔几何，避免两种渲染器端点漂移。 */
export default function RelationEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerStart,
  markerEnd,
  data,
  selected,
  interactionWidth,
}: EdgeProps) {
  const { screenToFlowPosition } = useReactFlow();
  const [drag, setDrag] = useState<AnchorDrag | null>(null);
  const latestDrag = useRef<AnchorDrag | null>(null);
  const kind = typeof data?.kind === 'string' ? data.kind : 'hierarchy';
  const highlighted = data?.highlighted === true;
  const dimmed = data?.dimmed === true;
  const baseColor =
    typeof data?.color === 'string' ? data.color : kind === 'hierarchy' ? '#94a3b8' : '#dc2626';
  const baseWidth = typeof data?.width === 'number' ? data.width : kind === 'hierarchy' ? 1.8 : 2;
  const dashArray = typeof data?.dashArray === 'string' ? data.dashArray : undefined;
  const onSetAnchor = data?.onSetAnchor as SetEdgeAnchor | undefined;
  const sourceBox = asBox(data?.sourceBox);
  const targetBox = asBox(data?.targetBox);
  const draggable = selected && !data?.readOnly && Boolean(onSetAnchor && sourceBox && targetBox);

  const beginAnchorDrag = (
    endpoint: AnchorEndpoint,
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void => {
    event.stopPropagation();
    event.preventDefault();
    const box = endpoint === 'source' ? sourceBox : targetBox;
    if (!box || !onSetAnchor) return;
    latestDrag.current = null;
    const handleMove = (moveEvent: PointerEvent) => {
      const point = screenToFlowPosition({ x: moveEvent.clientX, y: moveEvent.clientY });
      const next: AnchorDrag = { endpoint, anchor: nearestAnchorOnNode(box, point) };
      latestDrag.current = next;
      setDrag(next);
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      const result = latestDrag.current;
      latestDrag.current = null;
      setDrag(null);
      if (result) onSetAnchor(id, result.endpoint, result.anchor);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const sourceSide: AnchorSide =
    drag?.endpoint === 'source' ? drag.anchor.side : (sourcePosition as AnchorSide);
  const targetSide: AnchorSide =
    drag?.endpoint === 'target' ? drag.anchor.side : (targetPosition as AnchorSide);
  const start =
    drag?.endpoint === 'source' && sourceBox
      ? anchorPointOnBox(sourceBox, drag.anchor.side, drag.anchor.offset ?? 0.5)
      : { x: sourceX, y: sourceY };
  const end =
    drag?.endpoint === 'target' && targetBox
      ? anchorPointOnBox(targetBox, drag.anchor.side, drag.anchor.offset ?? 0.5)
      : { x: targetX, y: targetY };
  const path = directionalBezierPath(start, end, sourceSide, targetSide);
  // 与端点保持 34px 距离，避开 React Flow 半径 24px 的端点重连热区。
  const srcNormal = sideNormal(sourceSide);
  const tgtNormal = sideNormal(targetSide);
  const sourceControl = { x: start.x + srcNormal.x * 34, y: start.y + srcNormal.y * 34 };
  const targetControl = { x: end.x + tgtNormal.x * 34, y: end.y + tgtNormal.y * 34 };

  return (
    <>
      <BaseEdge
        path={path}
        markerStart={markerStart}
        markerEnd={markerEnd}
        interactionWidth={interactionWidth}
        label={typeof data?.note === 'string' ? data.note : undefined}
        labelX={(start.x + end.x) / 2}
        labelY={(start.y + end.y) / 2}
        labelStyle={{ fill: '#1e293b', fontSize: 12 }}
        labelBgStyle={{ fill: '#fff' }}
        style={{
          stroke: selected ? '#2563eb' : highlighted ? '#ea580c' : baseColor,
          strokeWidth: selected || highlighted ? Math.max(3, baseWidth) : baseWidth,
          strokeDasharray: dashArray,
          strokeLinecap: dashArray === '1 5' ? 'round' : undefined,
          opacity: dimmed && !selected ? 0.18 : 1,
          transition: 'stroke 160ms ease, stroke-width 160ms ease, opacity 160ms ease',
        }}
      />
      {draggable && (
        <EdgeLabelRenderer>
          <button
            type="button"
            className="wst-edge-anchor-handle nodrag nopan"
            style={{
              transform: `translate(-50%, -50%) translate(${sourceControl.x}px, ${sourceControl.y}px)`,
            }}
            onPointerDown={(event) => beginAnchorDrag('source', event)}
            title="拖动调整起点连接位置"
            aria-label="拖动调整起点连接位置"
          />
          <button
            type="button"
            className="wst-edge-anchor-handle nodrag nopan"
            style={{
              transform: `translate(-50%, -50%) translate(${targetControl.x}px, ${targetControl.y}px)`,
            }}
            onPointerDown={(event) => beginAnchorDrag('target', event)}
            title="拖动调整终点连接位置"
            aria-label="拖动调整终点连接位置"
          />
        </EdgeLabelRenderer>
      )}
    </>
  );
}
