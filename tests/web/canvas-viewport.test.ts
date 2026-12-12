import { describe, expect, it } from 'vitest';
import { resolveWheelPan, sanitizeViewport } from '../../apps/web/src/canvas-viewport.js';

const base = { deltaX: 0, deltaY: 0, deltaMode: 0, shiftKey: false, altKey: false };

describe('resolveWheelPan', () => {
  it('没有修饰键时交还给 React Flow 缩放', () => {
    expect(resolveWheelPan({ ...base, deltaY: 120 })).toBeNull();
  });

  it('Shift + 滚轮向下时横向右移，不产生纵向位移', () => {
    expect(resolveWheelPan({ ...base, deltaY: 120, shiftKey: true })).toEqual({
      dx: -120,
      dy: 0,
    });
  });

  it('兼容 Chrome 把 Shift 滚轮折算成 deltaX 的行为', () => {
    expect(resolveWheelPan({ ...base, deltaX: -80, shiftKey: true })).toEqual({
      dx: 80,
      dy: 0,
    });
  });

  it('Alt + 滚轮向下时纵向下移，不产生横向位移', () => {
    expect(resolveWheelPan({ ...base, deltaY: 60, altKey: true })).toEqual({
      dx: 0,
      dy: -60,
    });
  });

  it('Shift 与 Alt 同时按下时双向平移', () => {
    expect(resolveWheelPan({ ...base, deltaY: 40, shiftKey: true, altKey: true })).toEqual({
      dx: -40,
      dy: -40,
    });
  });

  it('按行滚动时换算成像素', () => {
    expect(resolveWheelPan({ ...base, deltaY: 3, deltaMode: 1, altKey: true })).toEqual({
      dx: 0,
      dy: -48,
    });
  });

  it('按页滚动时按视口高度换算', () => {
    expect(
      resolveWheelPan({
        ...base,
        deltaY: 1,
        deltaMode: 2,
        viewportHeight: 720,
        shiftKey: true,
      }),
    ).toEqual({ dx: -720, dy: 0 });
  });

  it('零位移不产生平移', () => {
    expect(resolveWheelPan({ ...base, deltaY: 0, shiftKey: true })).toBeNull();
  });
});

describe('sanitizeViewport', () => {
  it('保留合法视口', () => {
    expect(sanitizeViewport({ x: -120, y: 64, zoom: 1.4 })).toEqual({
      x: -120,
      y: 64,
      zoom: 1.4,
    });
  });

  it('丢弃缺字段、NaN 与非正缩放', () => {
    expect(sanitizeViewport(null)).toBeNull();
    expect(sanitizeViewport({ x: 0, y: 0 })).toBeNull();
    expect(sanitizeViewport({ x: Number.NaN, y: 0, zoom: 1 })).toBeNull();
    expect(sanitizeViewport({ x: 0, y: 0, zoom: 0 })).toBeNull();
  });

  it('夹取过小与过大的缩放', () => {
    expect(sanitizeViewport({ x: 0, y: 0, zoom: 0.0001 })?.zoom).toBe(0.01);
    expect(sanitizeViewport({ x: 0, y: 0, zoom: 12 })?.zoom).toBe(4);
  });
});
