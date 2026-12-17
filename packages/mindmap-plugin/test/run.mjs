import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.join(__dirname, 'output');
fs.mkdirSync(outDir, { recursive: true });

const bundlePath = path.join(outDir, 'core.bundle.mjs');
await esbuild.build({
  entryPoints: [path.join(root, 'src', 'core', 'index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundlePath,
});

const core = await import(pathToFileURL(bundlePath).href);

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✘ ${name}\n    ${err?.stack || err}`);
  }
}

console.log('packages/mindmap-plugin 单元测试');

await test('MindMapModel：默认文档创建、序列化往返与受损 JSON 兜底修复', () => {
  const doc = core.createDefaultDocument('摄影用光', 'both', true);
  assert.equal(doc.roots.length, 1);
  const root = doc.nodes[doc.roots[0]];
  assert.equal(root.text, '摄影用光');
  assert.equal(root.children.length, 3);

  const raw = core.serializeDocument(doc);
  const reparsed = core.parseDocument(raw);
  assert.equal(reparsed.roots.length, 1);
  assert.equal(Object.keys(reparsed.nodes).length, 4);

  // 受损 JSON：丢失 roots、含无效 child 引用
  const broken = JSON.stringify({
    version: 1,
    layout: 'right',
    roots: ['not_exist'],
    nodes: {
      a: { id: 'a', text: '根', parentId: null, children: ['b', 'ghost', 'a'] },
      b: { id: 'b', text: '子', parentId: 'missing', children: [] },
    },
  });
  const fixed = core.parseDocument(broken);
  assert.deepEqual(fixed.roots, ['a']);
  assert.deepEqual(fixed.nodes.a.children, ['b']);
  assert.equal(fixed.nodes.b.parentId, 'a');
});

await test('MindMapModel：增删改、断开晋升自由分支、防环重挂载与撤销重做', () => {
  const model = new core.MindMapModel(core.createDefaultDocument('中心', 'both', false));
  const rootId = model.getDocument().roots[0];

  const c1 = model.addChild(rootId, '分支 A');
  const c2 = model.addSibling(c1.id, '分支 B');
  const gc1 = model.addChild(c1.id, '孙节点 A1');
  assert.equal(model.getNode(rootId).children.length, 2);
  assert.equal(model.isDescendant(c1.id, gc1.id), true);

  // 防环：不能把祖先挂到子孙下
  assert.equal(model.reparentNode(c1.id, gc1.id), false);
  assert.equal(model.reparentNode(c1.id, c1.id), false);

  // 断开连线（右键切断 / 抖动脱落）：c1 携孙节点晋升为自由树根
  assert.equal(model.detachNode(c1.id, 320, 180), true);
  assert.equal(model.getNode(c1.id).parentId, null);
  assert.equal(model.getNode(c1.id).rootX, 320);
  assert.equal(model.getDocument().roots.includes(c1.id), true);
  assert.deepEqual(model.getNode(c1.id).children, [gc1.id]);

  // 重新挂载到分支 B 下
  assert.equal(model.reparentNode(c1.id, c2.id), true);
  assert.equal(model.getNode(c1.id).parentId, c2.id);
  assert.equal(model.getDocument().roots.includes(c1.id), false);

  // Undo 应回退到自由根状态，Redo 恢复挂载
  assert.equal(model.undo(), true);
  assert.equal(model.getNode(c1.id).parentId, null);
  assert.equal(model.redo(), true);
  assert.equal(model.getNode(c1.id).parentId, c2.id);

  // 删除分支 B 应级联清理 c1 和 gc1
  const del = model.deleteNode(c2.id);
  assert.equal(del.deletedIds.length, 3);
  assert.equal(del.nextFocusId, rootId);
  assert.equal(model.getNode(gc1.id), undefined);
});

await test('Markdown 大纲双向导入导出（保留 [[笔记双链]]）', () => {
  const md = [
    '# AI Agent 架构',
    '- 记忆系统 [[Agent Memory]]',
    '  - 短期上下文',
    '  - 长期检索',
    '- 工具调用',
  ].join('\n');

  const doc = core.importMarkdownOutline(md, 'both');
  assert.equal(doc.roots.length, 1);
  const root = doc.nodes[doc.roots[0]];
  assert.equal(root.text, 'AI Agent 架构');
  assert.equal(root.children.length, 2);

  const memNode = doc.nodes[root.children[0]];
  assert.equal(memNode.text, '记忆系统');
  assert.equal(memNode.noteLink, 'Agent Memory');
  assert.equal(memNode.children.length, 2);

  const exported = core.exportMarkdownOutline(doc);
  assert.match(exported, /^# AI Agent 架构/m);
  assert.match(exported, /^- 记忆系统 \[\[Agent Memory\]\]/m);
  assert.match(exported, /^  - 短期上下文/m);
});

await test('Layout 引擎：全部 12 种布局方向均正常排版且折叠隐藏子树并统计计数', () => {
  const doc = core.createDefaultDocument('根节点', 'both', true);
  const rootId = doc.roots[0];
  const firstBranch = doc.nodes[rootId].children[0];

  const model = new core.MindMapModel(doc);
  model.addChild(firstBranch, '子 1');
  model.addChild(firstBranch, '子 2');

  const allLayouts = [
    'both',
    'right',
    'left',
    'down',
    'catalog',
    'timeline-down',
    'timeline',
    'timeline-v-right',
    'timeline-v',
    'fishbone',
    'fishbone-left',
    'tree-table',
  ];

  for (const layout of allLayouts) {
    model.setLayout(layout);
    const boxes = core.computeMindMapLayout(model.getDocument());
    assert.equal(boxes.size, 6);
    for (const box of boxes.values()) {
      assert.equal(box.visible, true);
      assert.ok(Number.isFinite(box.targetX) && Number.isFinite(box.targetY));
      assert.ok(box.width >= 60 && box.height >= 32);
    }

    const rootBox = boxes.get(rootId);
    const b0 = boxes.get(firstBranch);
    if (
      layout === 'right' ||
      layout === 'timeline' ||
      layout === 'timeline-down' ||
      layout === 'fishbone' ||
      layout === 'tree-table'
    ) {
      assert.ok(b0.targetX > rootBox.targetX + rootBox.width);
    }
    if (layout === 'left' || layout === 'fishbone-left') {
      assert.ok(b0.targetX + b0.width < rootBox.targetX);
    }
    if (layout === 'down' || layout === 'catalog' || layout === 'timeline-v' || layout === 'timeline-v-right') {
      assert.ok(b0.targetY > rootBox.targetY + rootBox.height);
    }
  }

  // 折叠 firstBranch：其 2 个子节点应隐藏，且 hiddenDescendantCount = 2
  model.toggleCollapse(firstBranch);
  const collapsedBoxes = core.computeMindMapLayout(model.getDocument());
  assert.equal(collapsedBoxes.get(firstBranch).hiddenDescendantCount, 2);
  for (const cid of model.getNode(firstBranch).children) {
    assert.equal(collapsedBoxes.get(cid).visible, false);
  }
});

await test('数学切割几何：曲线相交与矩形穿切/内停点检测准确', () => {
  const curve = core.sampleCubicBezier(
    new core.Vec2(0, 0),
    new core.Vec2(50, 0),
    new core.Vec2(50, 100),
    new core.Vec2(100, 100),
    16,
  );
  const hit = core.segmentPolylineHit(new core.Vec2(50, -20), new core.Vec2(50, 120), curve);
  assert.ok(hit !== null);
  assert.ok(Math.abs(hit.x - 50) < 1);

  const miss = core.segmentPolylineHit(new core.Vec2(0, 200), new core.Vec2(100, 200), curve);
  assert.equal(miss, null);

  const rect = new core.Rect(0, 0, 100, 60);
  // 穿过矩形：应返回 2 个边界交点
  const through = core.segmentRectCutPoints(rect, new core.Vec2(-20, 30), new core.Vec2(120, 30));
  assert.equal(through.length, 2);
  // 刀尖停在矩形内部：应返回 [入点, 内部点]
  const inside = core.segmentRectCutPoints(rect, new core.Vec2(-20, 30), new core.Vec2(40, 30));
  assert.equal(inside.length, 2);
  assert.equal(inside[1].x, 40);
});

await test('ShakeDetector：快速左右往复抖动触发脱落，缓慢平移不误触', () => {
  const detector = new core.ShakeDetector();
  // 缓慢单向平移不应触发
  let triggered = false;
  for (let i = 0; i < 8; i++) {
    if (detector.recordPosition(new core.Vec2(i * 20, 100), 1000 + i * 60)) {
      triggered = true;
    }
  }
  assert.equal(triggered, false);

  // 快速左右来回抖动应精准触发一次
  detector.reset();
  const shakeXs = [100, 210, 95, 220, 90, 215, 100];
  let shakeCount = 0;
  shakeXs.forEach((x, idx) => {
    if (detector.recordPosition(new core.Vec2(x, 100 + (idx % 2) * 3), 2000 + idx * 55)) {
      shakeCount += 1;
    }
  });
  assert.equal(shakeCount, 1);
});

await test('Camera：坐标往返转换与 fitToRects 视角适配', () => {
  const cam = new core.Camera();
  cam.setViewport(1000, 600);
  const w = new core.Vec2(120, -45);
  const back = cam.screenToWorld(cam.worldToScreen(w));
  assert.ok(back.dist(w) < 1e-6);

  cam.fitToRects([new core.Rect(-400, -200, 200, 80), new core.Rect(300, 150, 180, 70)], 60, true);
  assert.ok(cam.currentScale > 0.2 && cam.currentScale <= 1.15);
  assert.ok(Math.abs(cam.location.x - 40) < 1);
});

await test('图片节点布局尺寸与 Markdown ![[图片]] 双向往返', () => {
  const md = [
    '# 构图笔记',
    '- 三分法示例 ![[Assets/Attachments/2026-12/rule.png]] [[构图基础]]',
  ].join('\n');
  const doc = core.importMarkdownOutline(md, 'both');
  const root = doc.nodes[doc.roots[0]];
  const child = doc.nodes[root.children[0]];
  assert.equal(child.text, '三分法示例');
  assert.equal(child.image?.path, 'Assets/Attachments/2026-12/rule.png');
  assert.equal(child.noteLink, '构图基础');

  const boxes = core.computeMindMapLayout(doc);
  const childBox = boxes.get(child.id);
  // 带图片节点必须比纯文本节点更高、更宽
  assert.ok(childBox.width >= 180);
  assert.ok(childBox.height >= 140);

  const backMd = core.exportMarkdownOutline(doc);
  assert.match(backMd, /!\[\[Assets\/Attachments\/2026-12\/rule\.png\]\]/);
  assert.match(backMd, /\[\[构图基础\]\]/);
});

await test('多格式导入导出：OPML 往返、FreeMind (.mm) 与 XMind content.json', () => {
  // OPML
  const opml = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <body>
    <outline text="产品规划">
      <outline text="Q1 里程碑">
        <outline text="画布引擎" />
      </outline>
      <outline text="Q2 里程碑" />
    </outline>
  </body>
</opml>`;
  const opmlDoc = core.importOpml(opml, 'right');
  assert.equal(opmlDoc.roots.length, 1);
  assert.equal(Object.keys(opmlDoc.nodes).length, 4);
  const reOpml = core.exportOpml(opmlDoc, '产品规划');
  assert.match(reOpml, /<outline text="画布引擎" \/>/);

  // FreeMind
  const mm = `<map version="1.0.1"><node TEXT="核心主题"><node TEXT="子项 1"/><node TEXT="子项 2"/></node></map>`;
  const mmDoc = core.importFreeMind(mm, 'both');
  assert.equal(mmDoc.roots.length, 1);
  assert.equal(mmDoc.nodes[mmDoc.roots[0]].children.length, 2);

  // XMind content.json（含自由分支 detached）
  const xmindJson = JSON.stringify([
    {
      rootTopic: {
        title: 'XMind 中心',
        children: {
          attached: [{ title: '主分支 A', children: { attached: [{ title: '子项 A1' }] } }],
          detached: [{ title: '自由主题 B' }],
        },
      },
    },
  ]);
  const xDoc = core.parseXMindContentJson(xmindJson, 'both');
  assert.equal(xDoc.roots.length, 2);
  assert.equal(Object.keys(xDoc.nodes).length, 4);
});

await test('笔记嵌入代码块解析：文件引用与内联大纲双模式及元选项', () => {
  // 1. 双链引用 .mindmap
  const r1 = core.parseMindMapEmbedSource('[[系统架构.mindmap]]');
  assert.equal(r1.mode, 'file');
  assert.equal(r1.fileRef, '系统架构.mindmap');
  assert.equal(r1.height, 400);

  // 2. 带 width/height/layout 元选项与省略后缀的双链
  const r2 = core.parseMindMapEmbedSource('width: 750\nheight: 450\nlayout: right\n[[产品路线图]]');
  assert.equal(r2.mode, 'file');
  assert.equal(r2.fileRef, '产品路线图');
  assert.equal(r2.widthOverride, 750);
  assert.equal(r2.height, 450);
  assert.equal(r2.heightOverride, 450);
  assert.equal(r2.layoutOverride, 'right');

  // 3. 显式 file: 字段与别名裁剪
  const r3 = core.parseMindMapEmbedSource('file: [[Workbench/想法.mindmap|我的想法]]\nheight: 9999');
  assert.equal(r3.mode, 'file');
  assert.equal(r3.fileRef, 'Workbench/想法.mindmap');
  assert.equal(r3.height, 1000);

  // 4. 内联 Markdown 大纲模式
  const r4 = core.parseMindMapEmbedSource('layout: fishbone\nheight: 300\n# 根因分析\n- 人员\n  - 经验不足\n- 流程');
  assert.equal(r4.mode, 'inline');
  assert.equal(r4.layoutOverride, 'fishbone');
  assert.equal(r4.height, 300);
  assert.match(r4.inlineMarkdown, /^# 根因分析/m);
});

await test('Flowchart（.flow）：模型解析往返、正交圆角路由、磁吸对齐、自动排版与 Mermaid 导出', () => {
  const doc = core.createDefaultFlowDocument('鉴权流程');
  assert.equal(doc.nodes.length, 5);
  assert.equal(doc.edges.length, 5);

  const raw = core.serializeFlowDocument(doc);
  const parsed = core.parseFlowDocument(raw);
  assert.equal(parsed.nodes.length, 5);
  assert.equal(parsed.edges.length, 5);
  assert.equal(parsed.edges[2].animate, true);
  assert.equal(parsed.edges[2].label, '通过');

  // 正交路由几何、手动 bendOffset 与真实轮廓命中检测
  const g = core.buildEdgeGeometry(parsed.nodes[0], parsed.nodes[1], parsed.edges[0], 'ortho');
  assert.match(g.d, /^M\s/);
  assert.ok(g.points.length >= 2);
  assert.ok(Number.isFinite(g.labelPos.x) && Number.isFinite(g.labelPos.y));

  const gBent = core.buildEdgeGeometry(parsed.nodes[4], parsed.nodes[1], { ...parsed.edges[4], bendOffset: 30 }, 'ortho');
  assert.ok(gBent.bendHandle);

  const diamond = parsed.nodes[2];
  assert.equal(core.hitTestNode(diamond, diamond.x + diamond.w / 2, diamond.y + diamond.h / 2), true);
  assert.equal(core.hitTestNode(diamond, diamond.x + 2, diamond.y + 2), false);

  // Figma 磁吸对齐计算
  const snap = core.computeSnapGuides({ x: 243, y: 200, w: 140, h: 46 }, [parsed.nodes[0]], 7);
  assert.equal(snap.dx, -3);
  assert.ok(snap.guides.some((gd) => gd.axis === 'x'));

  // 一键自动分层排版
  const laidOut = core.autoLayoutFlow(parsed);
  assert.equal(laidOut.nodes.length, 5);
  assert.ok(laidOut.nodes[1].y > laidOut.nodes[0].y);

  // Mermaid 导出与全部 23 种图形解析往返
  const allShapes = core.FLOW_SHAPE_CATEGORIES.flatMap((c) => c.shapes);
  assert.equal(allShapes.length, 23);
  for (const sh of allShapes) {
    parsed.nodes.push(core.createFlowNode(sh, 600, 100, `测试_${sh}`));
  }
  const reparsed = core.parseFlowDocument(core.serializeFlowDocument(parsed));
  assert.equal(reparsed.nodes.length, parsed.nodes.length);
  const mmd = core.flowToMermaid(reparsed);
  assert.match(mmd, /```mermaid\nflowchart TD/);
  assert.match(mmd, /\|"通过"\|/);
  assert.match(mmd, /@\{ animate: true \}/);
  assert.match(mmd, /\[\/"测试_parallelogram"\/\]/);
  assert.match(mmd, /\[\("测试_cylinder"\)\]/);
  assert.match(mmd, /\[\["测试_subprocess"\]\]/);
  assert.match(mmd, /\{\{"测试_hexagon"\}\}/);
});

console.log(`\n${passed} 通过，${failed} 失败`);
if (failed > 0) process.exit(1);
