/**
 * T-30 06 §二 Phase 1 验收 6：SVG 导出与画布结构一致，且可选择包含哪些边类型。
 */
import { describe, expect, it } from 'vitest';
import {
  computeTreeLayout,
  pathForNodes,
  resolveVisualGraph,
  visualEdgeAnchors,
} from '@workspacetree/layout';
import { exportSvg } from '@workspacetree/export';
import { createDemoDomain } from '../fixtures/phase1-demo';

const domain = createDemoDomain();
const positions = computeTreeLayout(
  domain.nodes,
  domain.edges,
  {},
  domain.project.rootNodeId,
).positions;

describe('T-30 SVG 导出', () => {
  it('默认只导出 hierarchy 边，节点数与画布一致', () => {
    const result = exportSvg({
      nodes: domain.nodes,
      edges: domain.edges,
      positions,
      tasks: domain.tasks,
    });
    expect(result.svg.startsWith('<svg')).toBe(true);
    expect(result.svg.trimEnd().endsWith('</svg>')).toBe(true);
    expect(result.meta.nodeCount).toBe(domain.nodes.length);
    expect(result.meta.edgeTypes).toEqual(['hierarchy']);
    expect(result.meta.edgeCount).toBe(
      domain.edges.filter((edge) => edge.type === 'hierarchy').length,
    );
    expect(result.svg).not.toContain('data-edge-type="dependency"');
  });

  it('显式选择边类型后全部出现在导出中', () => {
    const result = exportSvg({
      nodes: domain.nodes,
      edges: domain.edges,
      positions,
      tasks: domain.tasks,
      visibleEdgeTypes: ['hierarchy', 'dependency', 'reference', 'custom'],
    });
    expect(result.meta.edgeCount).toBe(domain.edges.length);
    expect(result.meta.edgeTypes).toEqual(['custom', 'dependency', 'hierarchy', 'reference']);
    expect(result.svg).toContain('data-edge-type="dependency"');
  });

  it('导出路径与画布几何函数完全一致（端点不漂移）', () => {
    const edge = domain.edges.find((item) => item.type === 'hierarchy')!;
    const expected = pathForNodes(positions[edge.fromNodeId], positions[edge.toNodeId]).path;
    const result = exportSvg({ nodes: domain.nodes, edges: [edge], positions });
    expect(result.svg).toContain(`d="${expected}"`);
  });

  it('复用统一几何导出缩放、折叠摘要和汇聚连线', () => {
    const graph = resolveVisualGraph(domain, {
      nodePositions: {},
      verticalNodePositions: {},
      branchScales: { n_design: 0.5 },
      nodeScales: {},
      collapsedByDefault: ['n_writing_init'],
      layoutDirection: 'horizontal',
    });
    const result = exportSvg({
      nodes: domain.nodes,
      edges: domain.edges,
      positions: graph.positions,
      graph,
      tasks: domain.tasks,
      visibleEdgeTypes: ['hierarchy', 'dependency', 'reference', 'custom'],
    });
    expect(result.meta.nodeCount).toBe(domain.nodes.length - 13);
    expect(result.svg).toContain('13 nodes');
    expect(result.svg).toContain(`width="${graph.sizes.n_writing_init.width}"`);
    expect(result.svg).not.toContain('data-node-id="n_writing_template"');
    expect(result.svg).toContain('visual:dependency:n_analysis_prelim:n_writing_init');
  });

  it('标题做 XML 转义，高亮节点有明显描边', () => {
    const result = exportSvg({
      nodes: domain.nodes,
      edges: domain.edges,
      positions,
      title: 'A & B <demo>',
      highlightNodeIds: [domain.project.rootNodeId],
    });
    expect(result.svg).toContain('A &amp; B &lt;demo&gt;');
    expect(result.svg).toContain('stroke="#ea580c"');
  });

  it('renders a direct edge note as escaped text', () => {
    const edge = {
      ...domain.edges.find((item) => item.type === 'hierarchy')!,
      note: '条件 <复核> & 结果',
    };
    const result = exportSvg({ nodes: domain.nodes, edges: [edge], positions });
    expect(result.svg).toContain(`data-edge-note="${edge.id}"`);
    expect(result.svg).toContain('条件 &lt;复核&gt; &amp; 结果');
  });

  it('层级边在包含 visual graph 时消费有效分支颜色', () => {
    const graph = resolveVisualGraph(domain, {
      nodePositions: {},
      verticalNodePositions: {},
      branchScales: {},
      nodeScales: {},
      collapsedByDefault: [],
      layoutDirection: 'vertical',
    });
    const coloredBranchEdge = graph.edges.find((e) => e.color && e.color !== '#64748b');
    expect(coloredBranchEdge).toBeDefined();
    const result = exportSvg({
      nodes: domain.nodes,
      edges: domain.edges,
      positions: graph.positions,
      graph,
      tasks: domain.tasks,
    });
    expect(result.svg).toContain(`stroke="${coloredBranchEdge!.color}"`);
  });

  it('SVG 导出支持内嵌图片资产（转换为 data URL）与自定义相对宽度', () => {
    const testNodeId = domain.project.rootNodeId;
    const testAssetId = 'sha256_svg_demo';
    const sampleRecord = {
      mime: 'image/png',
      byteLength: 64,
      width: 100,
      height: 100,
      base64:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    };

    const blockId = 'blk_svg_test';
    const nodes = domain.nodes.map((n) =>
      n.id === testNodeId ? { ...n, blockIds: [blockId] } : n,
    );
    const blocks = [
      {
        id: blockId,
        kind: 'text' as const,
        payload: {
          markdown: `测试笔记带图: ![示例图](asset:${testAssetId}){width=50%}\n![远程外链](https://example.com/ext.png)`,
        },
      },
    ];

    const result = exportSvg({
      nodes,
      edges: domain.edges,
      positions,
      blocks,
      assets: { [testAssetId]: sampleRecord },
    });

    expect(result.svg).toContain(`data:${sampleRecord.mime};base64,${sampleRecord.base64}`);
    expect(result.svg).toContain('https://example.com/ext.png');
    expect(result.svg).toContain('<image ');
  });

  it('exports edge width, dotted dashes and both arrow heads from resolved styles', () => {
    const edge = domain.edges.find((item) => item.type === 'hierarchy')!;
    const graph = resolveVisualGraph(domain, {
      nodePositions: {},
      verticalNodePositions: {},
      branchScales: {},
      nodeScales: {},
      collapsedByDefault: [],
      layoutDirection: 'horizontal',
      edgeStyles: {
        [edge.id]: {
          color: '#0a7c42',
          width: 3.5,
          lineStyle: 'dotted',
          arrow: 'both',
        },
      },
    });
    const result = exportSvg({
      nodes: domain.nodes,
      edges: domain.edges,
      positions: graph.positions,
      graph,
      tasks: domain.tasks,
    });
    expect(result.svg).toContain('stroke="#0a7c42"');
    expect(result.svg).toContain('stroke-width="3.5"');
    expect(result.svg).toContain('stroke-dasharray="1 5"');
    expect(result.svg).toContain('marker-start="url(#wst-arrow-0)"');
    expect(result.svg).toContain('marker-end="url(#wst-arrow-0)"');
  });

  it('exports manual edge anchors consistently with the canvas geometry', () => {
    const edge = domain.edges.find((item) => item.type === 'hierarchy')!;
    const graph = resolveVisualGraph(domain, {
      nodePositions: {},
      verticalNodePositions: {},
      branchScales: {},
      nodeScales: {},
      collapsedByDefault: [],
      layoutDirection: 'vertical',
      edgeStyles: {
        [edge.id]: {
          sourceAnchor: { side: 'right', offset: 0.25 },
          targetAnchor: { side: 'left' },
        },
      },
    });
    const visual = graph.edges.find((item) => item.originalEdgeIds.includes(edge.id))!;
    const anchors = visualEdgeAnchors(
      graph.nodeById[visual.sourceId],
      graph.nodeById[visual.targetId],
      graph.direction,
      visual.anchors,
    );
    const round = (value: number) => Math.round(value * 100) / 100;
    const result = exportSvg({
      nodes: domain.nodes,
      edges: domain.edges,
      positions: graph.positions,
      graph,
      tasks: domain.tasks,
    });
    expect(result.svg).toContain(`d="M ${round(anchors.source.x)},${round(anchors.source.y)}`);
    expect(result.svg).toContain(` ${round(anchors.target.x)},${round(anchors.target.y)}"`);
  });
});
