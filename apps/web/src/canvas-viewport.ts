export interface CanvasViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface WheelPanInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  shiftKey: boolean;
  altKey: boolean;
  viewportHeight?: number;
}

const LINE_HEIGHT = 16;
const DEFAULT_PAGE_HEIGHT = 800;
export const MIN_RESTORABLE_ZOOM = 0.01;
export const MAX_RESTORABLE_ZOOM = 4;

/**
 * 把「Shift + 滚轮 / Alt + 滚轮」折算成画布平移量。
 *
 * - Shift：横向平移；Alt：纵向平移；两者同时按下则双向平移。
 * - 返回 null 表示这次滚轮不归平移管（保持 React Flow 默认的缩放行为）。
 * - 视口变换是 `translate(x, y) scale(zoom)`，屏幕位移等于 x / y 的增量，
 *   因此这里直接返回屏幕像素，调用方不需要再除以 zoom。
 */
export function resolveWheelPan(input: WheelPanInput): { dx: number; dy: number } | null {
  if (!input.shiftKey && !input.altKey) return null;
  const unit =
    input.deltaMode === 1
      ? LINE_HEIGHT
      : input.deltaMode === 2
        ? (input.viewportHeight ?? DEFAULT_PAGE_HEIGHT)
        : 1;
  // Chrome 在按住 Shift 时会把纵向滚轮折算到 deltaX，需要兼容两种来源。
  const raw =
    input.shiftKey && input.deltaX !== 0 && input.deltaY === 0
      ? input.deltaX
      : input.deltaY || input.deltaX;
  const delta = raw * unit;
  if (!Number.isFinite(delta) || delta === 0) return null;
  // 滚轮向下（delta > 0）表示内容左移/上移，即视口向右/向下移动。
  return {
    dx: input.shiftKey ? -delta : 0,
    dy: input.altKey ? -delta : 0,
  };
}

/** 校验并夹取缓存的视口，避免脏数据（NaN / 0 缩放）把画布变成空白。 */
export function sanitizeViewport(
  viewport: Partial<CanvasViewport> | null | undefined,
): CanvasViewport | null {
  if (!viewport) return null;
  const { x, y, zoom } = viewport;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof zoom !== 'number') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zoom) || zoom <= 0)
    return null;
  return {
    x,
    y,
    zoom: Math.min(MAX_RESTORABLE_ZOOM, Math.max(MIN_RESTORABLE_ZOOM, zoom)),
  };
}
