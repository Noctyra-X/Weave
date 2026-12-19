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
  entryPoints: [path.join(root, 'src', 'core.ts')],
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

console.log('packages/obsidian-plugin 单元测试');

await test('classifyNote：只在 Inbox 和 Workbench 生效，Home/Notes/Assets 均返回 null', () => {
  assert.equal(core.classifyNote('Home.md', { type: 'home' }), null);
  assert.equal(core.classifyNote('Notes/AI/Agent.md', { status: 'filed' }), null);
  assert.equal(core.classifyNote('Assets/System/Taxonomy.md', {}), null);
  assert.equal(core.classifyNote('Assets/Inbox/image.png', {}), null);

  const inboxCtx = core.classifyNote('Assets/Inbox/测试资料.md', {
    type: 'source',
    status: 'inbox',
    summary: '一句话摘要',
    ai_recommend: 'learn',
    ai_reason: '值得学',
  });
  assert.equal(inboxCtx.zone, 'inbox');
  assert.equal(inboxCtx.needsTriage, false);
  assert.deepEqual(inboxCtx.actions, ['start-learning', 'mark-ready']);

  const untriaged = core.classifyNote('Assets/Inbox/刚剪藏.md', { type: 'source', status: 'inbox', summary: '' });
  assert.equal(untriaged.needsTriage, true);

  const wbCtx = core.classifyNote('Workbench/草稿.md', { type: 'note', status: 'draft' });
  assert.equal(wbCtx.zone, 'workbench');
  assert.deepEqual(wbCtx.actions, ['mark-ready']);
});

await test('computeTransition：覆盖开始学习（含自动移入开关）、直接入库与撤回全部流转', () => {
  const now = new Date(2026, 11, 8, 11, 30);
  const inboxCtx = core.classifyNote('Assets/Inbox/资料.md', { type: 'source', status: 'inbox' });

  // 默认自动移入 Workbench
  const t1 = core.computeTransition(inboxCtx, 'start-learning', core.DEFAULT_SETTINGS, now);
  assert.equal(t1.nextStatus, 'learning');
  assert.equal(t1.updated, '2026-12-08');
  assert.equal(t1.moveToFolder, 'Workbench');
  assert.equal(t1.jumpToHeading, '## 我的笔记');

  // 关闭自动移入时只改状态不移动
  const t1NoMove = core.computeTransition(
    inboxCtx,
    'start-learning',
    { ...core.DEFAULT_SETTINGS, autoMoveToWorkbench: false },
    now,
  );
  assert.equal(t1NoMove.nextStatus, 'learning');
  assert.equal(t1NoMove.moveToFolder, null);

  // 直接入库
  const t2 = core.computeTransition(inboxCtx, 'mark-ready', core.DEFAULT_SETTINGS, now);
  assert.equal(t2.nextStatus, 'ready');
  assert.equal(t2.moveToFolder, null);

  // Inbox ready 撤回 → inbox
  const inboxReady = core.classifyNote('Assets/Inbox/资料.md', { type: 'source', status: 'ready' });
  assert.equal(core.computeTransition(inboxReady, 'revert', core.DEFAULT_SETTINGS, now).nextStatus, 'inbox');

  // Workbench ready 撤回：source → learning，note → draft
  const wbSourceReady = core.classifyNote('Workbench/资料.md', { type: 'source', status: 'ready' });
  assert.equal(core.computeTransition(wbSourceReady, 'revert', core.DEFAULT_SETTINGS, now).nextStatus, 'learning');

  const wbHumanReady = core.classifyNote('Workbench/手写.md', { type: 'note', origin: 'human', status: 'ready' });
  assert.equal(core.computeTransition(wbHumanReady, 'revert', core.DEFAULT_SETTINGS, now).nextStatus, 'draft');
});

await test('resolveTargetPath：移入 Workbench 或新建笔记时自动避让同名文件', () => {
  const existing = new Set(['Workbench/笔记.md', 'Workbench/笔记 (2).md']);
  const p = core.resolveTargetPath('Workbench/', '笔记.md', (cand) => existing.has(cand));
  assert.equal(p, 'Workbench/笔记 (3).md');
});

await test('countVaultStatus：精确区分待 triage、待决定、学习中/草稿与 ready 计数', () => {
  const counts = core.countVaultStatus([
    { path: 'Home.md', fm: { type: 'home' } },
    { path: 'Notes/AI/已入库.md', fm: { status: 'filed' } },
    { path: 'Assets/Inbox/缺摘要.md', fm: { status: 'inbox', summary: '' } },
    { path: 'Assets/Inbox/待决定1.md', fm: { status: 'inbox', summary: '摘要', ai_recommend: 'learn' } },
    { path: 'Assets/Inbox/待决定2.md', fm: { status: 'inbox', summary: '摘要', ai_recommend: 'skip' } },
    { path: 'Assets/Inbox/待移入.md', fm: { status: 'learning' } },
    { path: 'Assets/Inbox/直接入库.md', fm: { status: 'ready' } },
    { path: 'Workbench/在学.md', fm: { type: 'source', status: 'learning' } },
    { path: 'Workbench/草稿.md', fm: { type: 'note', status: 'draft' } },
    { path: 'Workbench/写好了.md', fm: { type: 'note', status: 'ready' } },
  ]);

  assert.deepEqual(counts, {
    inboxTotal: 3,
    inboxTriage: 1,
    inboxDecided: 2,
    inboxLearningPendingMove: 1,
    workbenchActive: 2,
    readyTotal: 2,
  });
});

await test('sanitizeTitle & renderNoteTemplate：清理非法字符并正确替换模板日期与标题', () => {
  assert.equal(core.sanitizeTitle('  Agent: 设计 / 方案? *2026*  '), 'Agent 设计 方案 2026');

  const tpl = '---\nstatus: draft\ncreated: {{date:YYYY-MM-DD}}\nupdated: {{date:YYYY-MM-DD}}\n---\n\n# {{title}}\n';
  const rendered = core.renderNoteTemplate(tpl, '光圈与景深', '2026-12-08');
  assert.match(rendered, /created: 2026-12-08\nupdated: 2026-12-08/);
  assert.match(rendered, /# 光圈与景深\n$/);

  const fallback = core.renderNoteTemplate(null, '兜底测试', '2026-12-08');
  assert.match(fallback, /origin: human\nstatus: draft/);
  assert.doesNotMatch(fallback, /^# /m);

  // 关联学习笔记模板与双向 related 追加去重
  const studyMd = core.renderStudyNoteTemplate('曝光双三角', ['topic/photography/composition'], '2026-12-11');
  assert.match(studyMd, /origin: human\nstatus: draft/);
  assert.match(studyMd, /- topic\/photography\/composition/);
  assert.match(studyMd, /- "\[\[曝光双三角\]\]"/);
  assert.match(studyMd, /> \[\[曝光双三角\]\]/);
  assert.doesNotMatch(studyMd, /^# /m);
  assert.doesNotMatch(studyMd, /\*\*/);
  assert.deepEqual(core.appendRelatedLink(['[[已有]]'], '曝光双三角 - 学习笔记'), ['[[已有]]', '[[曝光双三角 - 学习笔记]]']);
  assert.deepEqual(core.appendRelatedLink(['[[曝光双三角 - 学习笔记]]'], '曝光双三角 - 学习笔记'), ['[[曝光双三角 - 学习笔记]]']);
});

await test('mergeConfigFromFrontmatter：从 Config.md 覆盖共享配置，缺失或非法值自动兜底', () => {
  const merged = core.mergeConfigFromFrontmatter(core.DEFAULT_SETTINGS, {
    inbox_folder: '00 Inbox/',
    workbench_folder: '01 Workbench',
    templates_folder: 'Assets/Templates',
    auto_move_to_workbench: false,
    home_path: '',
  });
  assert.equal(merged.inboxFolder, '00 Inbox');
  assert.equal(merged.workbenchFolder, '01 Workbench');
  assert.equal(merged.noteTemplatePath, 'Assets/Templates/Note.md');
  assert.equal(merged.autoMoveToWorkbench, false);
  assert.equal(merged.homePath, 'Home/Home.md');
  assert.equal(merged.showBanner, true);

  const untouched = core.mergeConfigFromFrontmatter(core.DEFAULT_SETTINGS, null);
  assert.deepEqual(untouched, core.DEFAULT_SETTINGS);
});

await test('parseCategoryRulesFromMarkdown & replaceCategoryRulesInMarkdown：解析、写回与转义竖线', () => {
  const sampleMd = `---
type: system
notes_categories:
  - AI
  - Life
---

# Config

### 知识分类与归档指导
说明文字保留。

| 分类 | 归档指导 |
| :-- | :-- |
| \`AI\` | 大模型与 Agent（偏工程放 Dev） |
| \`Life\` | 生活与阅读（兜底） |

### 工作流开关
末尾文字保留。
`;

  const parsed = core.parseCategoryRulesFromMarkdown(sampleMd);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], { category: 'AI', guidance: '大模型与 Agent（偏工程放 Dev）' });

  const updated = core.replaceCategoryRulesInMarkdown(sampleMd, [
    { category: 'Game', guidance: '二游 | 攻略（只放游戏）' },
    { category: 'AI', guidance: '大模型' },
  ]);
  assert.match(updated, /说明文字保留。/);
  assert.match(updated, /末尾文字保留。/);
  assert.match(updated, /\| `Game` \| 二游 ｜ 攻略（只放游戏） \|/);

  const reparsed = core.parseCategoryRulesFromMarkdown(updated);
  assert.equal(reparsed.length, 2);
  assert.equal(reparsed[0].category, 'Game');
  assert.equal(reparsed[0].guidance, '二游 ｜ 攻略（只放游戏）');

  const fullCfg = core.parseSharedConfig({ rss_days: 10, attachment_bucket: 'flat', note_style: 'qa', notes_categories: ['Game', 'AI', 'Life'] }, updated);
  assert.equal(fullCfg.rss_days, 10);
  assert.equal(fullCfg.attachment_bucket, 'flat');
  assert.equal(fullCfg.note_style, 'qa');
  assert.equal(fullCfg.category_rules.length, 3);
  assert.equal(fullCfg.category_rules[2].category, 'Life');
});

await test('buildHomeModel & filterFiledItems：正确分桶、提取 Notes 分类与关键词筛选', () => {
  const model = core.buildHomeModel([
    { path: 'Home.md', fm: { type: 'home' } },
    { path: 'Assets/System/Config.md', fm: { type: 'system' } },
    { path: 'Assets/Inbox/待摘要.md', created: '2026-12-08', fm: { status: 'inbox', summary: '' } },
    { path: 'Assets/Inbox/推荐学.md', fm: { status: 'inbox', created: '2026-12-09', summary: '摘要', ai_recommend: 'learn', ai_reason: '好文', tags: ['topic/ai/agent'] } },
    { path: 'Assets/Inbox/已就绪.md', fm: { status: 'ready', summary: '直接入库' } },
    { path: 'Workbench/学习中.md', fm: { type: 'source', status: 'learning', summary: '正在看' } },
    { path: 'Workbench/写完了.md', fm: { type: 'note', origin: 'human', status: 'ready', summary: '手写完' } },
    { path: 'Notes/AI/智能组织.md', fm: { status: 'filed', origin: 'clip', filed: '2026-12-09', summary: '百度世界演讲', tags: ['topic/ai/agent'] } },
    { path: 'Notes/Photography/双补偿用光.md', fm: { status: 'filed', origin: 'human', filed: '2026-12-08', summary: '户外闪光灯', tags: ['topic/photography/composition'] } },
  ]);

  assert.equal(model.inbox.length, 2);
  assert.equal(model.triageCount, 1);
  assert.equal(model.workbench.length, 1);
  assert.equal(model.ready.length, 2);
  assert.equal(model.filed.length, 2);
  assert.equal(model.filed[0].category, 'AI');
  assert.equal(model.filed[1].category, 'Photography');

  assert.equal(core.filterFiledItems(model.filed, 'ALL', '').length, 2);
  assert.equal(core.filterFiledItems(model.filed, 'HUMAN', '').length, 1);
  assert.equal(core.filterFiledItems(model.filed, 'AI', '').length, 1);
  assert.equal(core.filterFiledItems(model.filed, 'ALL', '闪光灯').length, 1);
  assert.equal(core.filterFiledItems(model.filed, 'AI', '闪光灯').length, 0);
});

await test('pickFirstImageEmbed / getTimeGreeting / searchHomeItems / getRecentItems：封面提取、问候语与全库检索', () => {
  assert.equal(
    core.pickFirstImageEmbed([
      { link: 'Assets/Clips/raw.html' },
      { link: 'Assets/Attachments/2026-12/shot.jpg|600' },
      { link: 'Assets/Attachments/2026-12/second.png' },
    ]),
    'Assets/Attachments/2026-12/shot.jpg',
  );
  assert.equal(core.pickFirstImageEmbed([{ link: '某笔记#章节' }]), '');

  const morning = core.getTimeGreeting(new Date(2026, 11, 9, 9, 15));
  assert.equal(morning.greeting, '早上好');
  assert.equal(morning.dateLabel, '12月9日 · 星期三');
  assert.equal(core.getTimeGreeting(new Date(2026, 11, 9, 20, 0)).greeting, '晚上好');

  const model = core.buildHomeModel([
    { path: 'Assets/Inbox/双补偿用光.md', mtime: 100, cover: 'app://img1.jpg', fm: { status: 'inbox', summary: '闪光灯技巧' } },
    { path: 'Workbench/智能组织.md', mtime: 300, fm: { status: 'learning', summary: '百度演讲' } },
    { path: 'Notes/AI/Agent.md', mtime: 200, fm: { status: 'filed', summary: 'Agent 架构', tags: ['topic/ai/agent'] } },
  ]);

  assert.equal(model.inbox[0].cover, 'app://img1.jpg');
  const hits = core.searchHomeItems(model, '闪光灯');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].basename, '双补偿用光');

  const recent = core.getRecentItems(model, 2);
  assert.deepEqual(recent.map((x) => x.basename), ['智能组织', 'Agent']);
});

await test('buildActivityCounts / buildHeatmapWeeks / buildCalendarMonth：热力图与月历统计准确', () => {
  const counts = core.buildActivityCounts([
    { path: 'Home.md', fm: { created: '2026-12-09' } },
    { path: 'Assets/System/Config.md', fm: { updated: '2026-12-09' } },
    { path: 'Assets/Inbox/A.md', fm: { created: '2026-12-08', updated: '2026-12-09' } },
    { path: 'Workbench/B.md', fm: { created: '2026-12-09', updated: '2026-12-09' } },
    { path: 'Notes/AI/C.md', fm: { filed: '2026-12-09' } },
  ]);
  assert.equal(counts['2026-12-08'], 1);
  assert.equal(counts['2026-12-09'], 3);

  const today = new Date(2026, 11, 9); // 2026-12-09 周三
  const hm = core.buildHeatmapWeeks(counts, 16, today);
  assert.equal(hm.weeks.length, 16);
  assert.equal(hm.weeks[0].length, 7);
  assert.equal(hm.activeDays, 2);
  assert.equal(hm.totalCount, 4);
  const lastWeek = hm.weeks[15];
  assert.equal(lastWeek[2].date, '2026-12-09');
  assert.equal(lastWeek[2].isToday, true);
  assert.equal(lastWeek[2].level, 3);
  assert.equal(lastWeek[3].isFuture, true);

  const cal = core.buildCalendarMonth(2026, 11, counts, today);
  assert.ok(cal.length === 35 || cal.length === 42);
  const dec9 = cal.find((c) => c.date === '2026-12-09');
  assert.equal(dec9.inMonth, true);
  assert.equal(dec9.isToday, true);
  assert.equal(dec9.count, 3);
});

await test('Tasks & Plans：纯 Markdown 待办增改勾移与长期规划进度统计', () => {
  let md = core.buildEmptyTasksMarkdown('2026-12-10');
  md = core.addTaskToMarkdown(md, '练习双补偿闪光灯', 'today', '2026-12-12', '2026-12-10');
  assert.ok(md.includes('练习双补偿闪光灯 📅 2026-12-12\n\n## 近期清单'), '空分区插首条任务后应与下个标题间留空行');
  md = core.addTaskToMarkdown(md, '整理剪藏图标', 'next', '', '2026-12-10');

  let parsed = core.parseTasksMarkdown(md);
  assert.equal(parsed.today.length, 1);
  assert.equal(parsed.today[0].text, '练习双补偿闪光灯');
  assert.equal(parsed.today[0].dueDate, '2026-12-12');
  assert.equal(parsed.next.length, 1);

  // 星标置顶到今日聚焦
  md = core.moveTaskSectionInMarkdown(md, parsed.next[0].lineIndex, 'today', '2026-12-10');
  parsed = core.parseTasksMarkdown(md);
  assert.equal(parsed.today.length, 2);
  assert.equal(parsed.next.length, 0);

  // 勾选完成自动移进「已完成」并带日期
  md = core.toggleTaskInMarkdown(md, parsed.today[0].lineIndex, '2026-12-10');
  parsed = core.parseTasksMarkdown(md);
  assert.equal(parsed.today.length, 1);
  assert.equal(parsed.done.length, 1);
  assert.equal(parsed.done[0].completedDate, '2026-12-10');

  // 取消勾选回到「近期清单」
  md = core.toggleTaskInMarkdown(md, parsed.done[0].lineIndex, '2026-12-10');
  parsed = core.parseTasksMarkdown(md);
  assert.equal(parsed.done.length, 0);
  assert.equal(parsed.next.length, 1);

  // 长期规划模板与里程碑原地增删改、自动算进度
  let planMd = core.renderPlanTemplate(null, 'quarter', '2027-03-31', '2026-12-10', '打牢户外人像用光基础', ['掌握双补偿']);
  assert.match(planMd, /horizon: quarter/);
  assert.match(planMd, /target_date: "2027-03-31"/);
  assert.match(planMd, /打牢户外人像用光基础/);
  assert.doesNotMatch(planMd, /^# /m);

  planMd = core.addMilestoneToMarkdown(planMd, '完成 5 组实拍', '2026-12-10');
  let p1 = core.parsePlanNote('Assets/Plans/摄影进阶.md', '摄影进阶', { status: 'active', horizon: 'quarter', target_date: '2027-03-31' }, planMd, 100);
  assert.equal(p1.goal, '打牢户外人像用光基础');
  assert.equal(p1.totalCount, 2);
  assert.equal(p1.doneCount, 0);

  planMd = core.toggleMilestoneInMarkdown(planMd, p1.milestones[0].lineIndex);
  p1 = core.parsePlanNote('Assets/Plans/摄影进阶.md', '摄影进阶', { status: 'active', horizon: 'quarter' }, planMd, 100);
  assert.equal(p1.doneCount, 1);
  assert.equal(p1.percent, 50);

  // 删除里程碑与待办
  planMd = core.removeTaskLineFromMarkdown(planMd, p1.milestones[1].lineIndex, '2026-12-10');
  const p2 = core.parsePlanNote('Assets/Plans/摄影进阶.md', '摄影进阶', { status: 'active', horizon: 'quarter' }, planMd, 100);
  assert.equal(p2.totalCount, 1);
  assert.equal(p2.percent, 100);

  // 空白占位 `- [ ] ` 添加第一条里程碑时应原地替换不留空行
  const emptyPlan = core.renderPlanTemplate(null, 'year', '', '2026-12-10');
  let filledPlan = core.addMilestoneToMarkdown(emptyPlan, '第一里程碑', '2026-12-10');
  assert.doesNotMatch(filledPlan, /^- \[ \] $/m);
  assert.match(filledPlan, /^- \[ \] 第一里程碑$/m);

  // 规划子任务星标加入/移出今日聚焦，完成后自动清除 ⭐
  let fp = core.parsePlanNote('Assets/Plans/测试.md', '测试', { status: 'active', horizon: 'year' }, filledPlan, 100);
  assert.equal(fp.milestones[0].focused, false);
  filledPlan = core.toggleMilestoneFocusInMarkdown(filledPlan, fp.milestones[0].lineIndex, '2026-12-10');
  fp = core.parsePlanNote('Assets/Plans/测试.md', '测试', { status: 'active', horizon: 'year' }, filledPlan, 100);
  assert.equal(fp.milestones[0].focused, true);
  assert.equal(fp.milestones[0].text, '第一里程碑');
  filledPlan = core.toggleMilestoneInMarkdown(filledPlan, fp.milestones[0].lineIndex);
  fp = core.parsePlanNote('Assets/Plans/测试.md', '测试', { status: 'active', horizon: 'year' }, filledPlan, 100);
  assert.equal(fp.milestones[0].done, true);
  assert.equal(fp.milestones[0].focused, false);
  assert.doesNotMatch(filledPlan, /⭐/);

  // 默认新增日常待办应进入「近期清单」
  const backlogMd = core.addTaskToMarkdown(core.buildEmptyTasksMarkdown('2026-12-10'), '默认进清单');
  const backlogParsed = core.parseTasksMarkdown(backlogMd);
  assert.equal(backlogParsed.today.length, 0);
  assert.equal(backlogParsed.next.length, 1);

  // 嵌套子任务：增删、层级解析、按叶子算进度、父子自动联动与级联删除
  let treeMd = core.renderPlanTemplate(null, 'quarter', '', '2026-12-10', '', ['后端开发', '前端开发']);
  let tree = core.parsePlanNote('Assets/Plans/嵌套.md', '嵌套', { status: 'active', horizon: 'quarter' }, treeMd, 100);
  const backendLine = tree.milestones[0].lineIndex;
  treeMd = core.addSubtaskToMarkdown(treeMd, backendLine, '初始化数据库', '2026-12-10');
  treeMd = core.addSubtaskToMarkdown(treeMd, backendLine, '写鉴权接口', '2026-12-10');
  tree = core.parsePlanNote('Assets/Plans/嵌套.md', '嵌套', { status: 'active', horizon: 'quarter' }, treeMd, 100);

  assert.equal(tree.milestones.length, 4);
  assert.equal(tree.milestones[0].hasChildren, true);
  assert.equal(tree.milestones[0].childTotalCount, 2);
  assert.equal(tree.milestones[1].depth, 1);
  assert.equal(tree.milestones[1].parentLineIndex, backendLine);
  // 叶子任务共 3 条：初始化数据库、写鉴权接口、前端开发
  assert.equal(tree.totalCount, 3);
  assert.equal(tree.doneCount, 0);

  // 勾选两条子任务 → 父任务「后端开发」自动勾选
  treeMd = core.toggleMilestoneInMarkdown(treeMd, tree.milestones[1].lineIndex);
  treeMd = core.toggleMilestoneInMarkdown(treeMd, tree.milestones[2].lineIndex);
  tree = core.parsePlanNote('Assets/Plans/嵌套.md', '嵌套', { status: 'active', horizon: 'quarter' }, treeMd, 100);
  assert.equal(tree.milestones[0].done, true);
  assert.equal(tree.milestones[0].childDoneCount, 2);
  assert.equal(tree.doneCount, 2);
  assert.equal(tree.percent, 67);

  // 取消一条子任务 → 父任务自动恢复未完成
  treeMd = core.toggleMilestoneInMarkdown(treeMd, tree.milestones[2].lineIndex);
  tree = core.parsePlanNote('Assets/Plans/嵌套.md', '嵌套', { status: 'active', horizon: 'quarter' }, treeMd, 100);
  assert.equal(tree.milestones[0].done, false);

  // 删除父任务 → 整个子树一并清理，仅剩「前端开发」
  treeMd = core.removeTaskLineFromMarkdown(treeMd, tree.milestones[0].lineIndex, '2026-12-10');
  tree = core.parsePlanNote('Assets/Plans/嵌套.md', '嵌套', { status: 'active', horizon: 'quarter' }, treeMd, 100);
  assert.equal(tree.milestones.length, 1);
  assert.equal(tree.milestones[0].text, '前端开发');

  // 原地改名保留截止日期与 ⭐ 标记
  let renameMd = core.addTaskToMarkdown(core.buildEmptyTasksMarkdown('2026-12-10'), '旧任务名', 'next', '2026-12-20', '2026-12-10');
  const rParsed = core.parseTasksMarkdown(renameMd);
  renameMd = core.renameTaskLineInMarkdown(renameMd, rParsed.next[0].lineIndex, '新任务名', '2026-12-10');
  const rAfter = core.parseTasksMarkdown(renameMd);
  assert.equal(rAfter.next[0].text, '新任务名');
  assert.equal(rAfter.next[0].dueDate, '2026-12-20');

  // 拖动排序：日常待办同区重排 + 规划里程碑整棵子树拖动 & 子任务排序
  let sortTasksMd = core.buildEmptyTasksMarkdown('2026-12-11');
  sortTasksMd = core.addTaskToMarkdown(sortTasksMd, '任务B', 'next', '', '2026-12-11');
  sortTasksMd = core.addTaskToMarkdown(sortTasksMd, '任务A', 'next', '', '2026-12-11');
  let st = core.parseTasksMarkdown(sortTasksMd);
  assert.deepEqual(st.next.map((t) => t.text), ['任务A', '任务B']);
  sortTasksMd = core.moveTaskLineInMarkdown(sortTasksMd, st.next[1].lineIndex, st.next[0].lineIndex, 'before', '2026-12-11');
  st = core.parseTasksMarkdown(sortTasksMd);
  assert.deepEqual(st.next.map((t) => t.text), ['任务B', '任务A']);

  let sortPlanMd = core.renderPlanTemplate(null, 'quarter', '', '2026-12-11', '', ['平台功能介绍', 'Agent控制增强']);
  let sp = core.parsePlanNote('Assets/Plans/排序.md', '排序', { status: 'active', horizon: 'quarter' }, sortPlanMd, 100);
  sortPlanMd = core.addSubtaskToMarkdown(sortPlanMd, sp.milestones[1].lineIndex, '画布控制', '2026-12-11');
  sortPlanMd = core.addSubtaskToMarkdown(sortPlanMd, sp.milestones[1].lineIndex, '全面优化', '2026-12-11');
  sp = core.parsePlanNote('Assets/Plans/排序.md', '排序', { status: 'active', horizon: 'quarter' }, sortPlanMd, 100);

  // 把带 2 个子任务的「Agent控制增强」拖到「平台功能介绍」上方 → 整棵子树一起上移
  sortPlanMd = core.moveMilestoneBlockInMarkdown(sortPlanMd, sp.milestones[1].lineIndex, sp.milestones[0].lineIndex, 'before', '2026-12-11');
  sp = core.parsePlanNote('Assets/Plans/排序.md', '排序', { status: 'active', horizon: 'quarter' }, sortPlanMd, 100);
  assert.deepEqual(sp.milestones.map((m) => m.text), ['Agent控制增强', '画布控制', '全面优化', '平台功能介绍']);
  assert.equal(sp.milestones[1].depth, 1);
  assert.equal(sp.milestones[3].depth, 0);

  // 子任务内部排序：把「全面优化」拖到「画布控制」前面
  sortPlanMd = core.moveMilestoneBlockInMarkdown(sortPlanMd, sp.milestones[2].lineIndex, sp.milestones[1].lineIndex, 'before', '2026-12-11');
  sp = core.parsePlanNote('Assets/Plans/排序.md', '排序', { status: 'active', horizon: 'quarter' }, sortPlanMd, 100);
  assert.deepEqual(sp.milestones.map((m) => m.text), ['Agent控制增强', '全面优化', '画布控制', '平台功能介绍']);

  // 把「平台功能介绍」拖到「Agent控制增强」后方（有子任务）→ 应落到整棵子树末尾而非插进子任务里
  sortPlanMd = core.moveMilestoneBlockInMarkdown(sortPlanMd, sp.milestones[3].lineIndex, sp.milestones[0].lineIndex, 'after', '2026-12-11');
  sp = core.parsePlanNote('Assets/Plans/排序.md', '排序', { status: 'active', horizon: 'quarter' }, sortPlanMd, 100);
  assert.deepEqual(sp.milestones.map((m) => m.text), ['Agent控制增强', '全面优化', '画布控制', '平台功能介绍']);
  assert.equal(sp.milestones[3].depth, 0);

  // 规划卡片排序：按 frontmatter order 排序；未设 order 时按创建时间稳定排列（mtime 变化不会乱跳）
  const planA = core.parsePlanNote('Assets/Plans/A.md', 'A', { status: 'active', order: 2 }, '---\norder: 2\n---\n', 300, 100);
  const planB = core.parsePlanNote('Assets/Plans/B.md', 'B', { status: 'active', order: 1 }, '---\norder: 1\n---\n', 100, 200);
  const planC = core.parsePlanNote('Assets/Plans/C.md', 'C', { status: 'active' }, '---\nstatus: active\n---\n', 500, 300);
  const planD = core.parsePlanNote('Assets/Plans/D.md', 'D', { status: 'active' }, '---\nstatus: active\n---\n', 9999, 400);
  const sortedPlans = core.sortPlanItems([planD, planA, planB, planC]);
  assert.deepEqual(sortedPlans.map((p) => p.basename), ['B', 'A', 'C', 'D']);
  assert.deepEqual(
    core.computeReorderedPlanPaths(['B', 'A', 'C'], 'C', 'B', 'before'),
    ['C', 'B', 'A'],
  );
  assert.deepEqual(
    core.computeReorderedPlanPaths(['B', 'A', 'C'], 'B', 'A', 'after'),
    ['A', 'B', 'C'],
  );

  // 随手便签序列化与解析往返（含旧版单便签无损兼容与多便签往返）
  const memoMd = core.serializeMemoMarkdown('灵感 1\n灵感 2', '2026-12-11');
  assert.match(memoMd, /type: memo/);
  assert.match(memoMd, /updated: 2026-12-11/);
  assert.equal(core.parseMemoMarkdown(memoMd), '灵感 1\n灵感 2');
  assert.equal(core.parseMemoMarkdown(core.serializeMemoMarkdown('', '2026-12-11')), '');

  const legacyItems = core.parseMemoItems(memoMd, '2026-12-13');
  assert.equal(legacyItems.length, 1);
  assert.equal(legacyItems[0].title, '');
  assert.equal(legacyItems[0].body, '灵感 1\n灵感 2');
  assert.equal(legacyItems[0].updated, '2026-12-11');

  const multiMd = core.serializeMemoItems(
    [
      { id: 'a', title: '构图灵感', body: '三分法与引导线', color: 'blue', updated: '2026-12-13' },
      { id: 'b', title: '', body: '无标题随手记', color: 'green', updated: '2026-12-12' },
      { id: 'c', title: '  ', body: '  ', color: 'rose', updated: '2026-12-13' },
    ],
    '2026-12-13',
  );
  const parsedMulti = core.parseMemoItems(multiMd, '2026-12-13');
  assert.equal(parsedMulti.length, 2);
  assert.equal(parsedMulti[0].title, '构图灵感');
  assert.equal(parsedMulti[0].color, 'blue');
  assert.equal(parsedMulti[1].title, '');
  assert.equal(parsedMulti[1].body, '无标题随手记');
  assert.equal(parsedMulti[1].color, 'green');
});

await test('网址收藏（Bookmarks.md）：解析、新增、更新去重与删除', () => {
  assert.equal(core.normalizeBookmarkUrl('https://Linear.app/docs/'), 'https://linear.app/docs');
  assert.equal(core.extractBookmarkHost('https://www.raycast.com/store'), 'raycast.com');

  const first = core.upsertBookmarkInMarkdown(
    '',
    {
      url: 'https://linear.app/',
      title: '[Linear] 设计参考',
      category: '设计',
      note: '极简交互',
      cover: 'Assets/Attachments/2026-12/bm-linear.jpg',
      icon: 'https://linear.app/favicon.ico',
    },
    '2026-12-15',
  );
  assert.equal(first.updated, false);
  assert.match(first.markdown, /type: bookmarks/);
  assert.match(
    first.markdown,
    /## 设计\n- \[【Linear】 设计参考\]\(https:\/\/linear\.app\/\) — 极简交互 `2026-12-15` <!-- bm:cover=Assets\/Attachments\/2026-12\/bm-linear\.jpg icon=https:\/\/linear\.app\/favicon\.ico -->/,
  );

  const second = core.upsertBookmarkInMarkdown(
    first.markdown,
    { url: 'https://raycast.com', title: 'Raycast', category: '' },
    '2026-12-15',
  );
  let items = core.parseBookmarksMarkdown(second.markdown);
  assert.equal(items.length, 2);
  assert.deepEqual(
    items.map((x) => [x.category, x.title]),
    [
      ['待分类', 'Raycast'],
      ['设计', '【Linear】 设计参考'],
    ],
  );

  // 编辑时修改 URL 与分类，不留重复项
  const edited = core.upsertBookmarkInMarkdown(
    second.markdown,
    {
      url: 'https://linear.app/changelog',
      previousUrl: 'https://linear.app/',
      title: 'Linear Changelog',
      category: '灵感',
      note: '更新日志',
    },
    '2026-12-16',
  );
  assert.equal(edited.updated, true);
  items = core.parseBookmarksMarkdown(edited.markdown);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Linear Changelog');
  assert.equal(items[0].category, '灵感');

  // 删除
  const afterDel = core.removeBookmarkFromMarkdown(edited.markdown, 'https://raycast.com/', '2026-12-16');
  items = core.parseBookmarksMarkdown(afterDel);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Linear Changelog');
});

await test('到期倒计时（Countdowns.md）：解析、状态分级、月末续期、增改删与手写兼容', () => {
  // 日期校验 & 月末安全续期
  assert.equal(core.isValidCountdownDate('2026-12-25'), true);
  assert.equal(core.isValidCountdownDate('2026-02-30'), false);
  assert.equal(core.advanceCountdownDate('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(core.advanceCountdownDate('2028-01-31', 'monthly'), '2028-02-29');
  assert.equal(core.advanceCountdownDate('2028-02-29', 'yearly'), '2029-02-28');
  assert.equal(core.advanceCountdownDate('2026-11-30', 'quarterly'), '2027-02-28');

  // 紧急度与文案分级
  assert.deepEqual(core.computeCountdownStatus({ date: '2026-12-17', warnDays: 7 }, '2026-12-19'), {
    daysLeft: -2,
    urgency: 'expired',
    badgeText: '已过期 2 天',
    isAlert: true,
  });
  assert.deepEqual(core.computeCountdownStatus({ date: '2026-12-19', warnDays: 7 }, '2026-12-19'), {
    daysLeft: 0,
    urgency: 'today',
    badgeText: '今天到期',
    isAlert: true,
  });
  assert.deepEqual(core.computeCountdownStatus({ date: '2026-12-24', warnDays: 7 }, '2026-12-19'), {
    daysLeft: 5,
    urgency: 'urgent',
    badgeText: '剩 5 天',
    isAlert: true,
  });
  assert.deepEqual(core.computeCountdownStatus({ date: '2027-01-10', warnDays: 7 }, '2026-12-19'), {
    daysLeft: 22,
    urgency: 'soon',
    badgeText: '剩 22 天',
    isAlert: false,
  });
  assert.deepEqual(core.computeCountdownStatus({ date: '2027-06-01', warnDays: 7 }, '2026-12-19'), {
    daysLeft: 164,
    urgency: 'normal',
    badgeText: '剩 164 天',
    isAlert: false,
  });

  // 新增、排序、更新、续期、删除
  const a = core.upsertCountdownInMarkdown(
    '',
    {
      id: 'cd-bili',
      title: 'B站大会员',
      date: '2027-03-01',
      category: '会员',
      cycle: 'yearly',
      warnDays: 15,
      note: '148元/年',
    },
    '2026-12-19',
  );
  assert.equal(a.updated, false);
  assert.match(a.markdown, /type: countdowns/);

  const b = core.upsertCountdownInMarkdown(
    a.markdown,
    {
      id: 'cd-gpt',
      title: 'ChatGPT Plus',
      date: '2026-12-22',
      category: '会员',
      cycle: 'monthly',
      warnDays: 7,
      note: '$20/月',
    },
    '2026-12-19',
  );
  let items = core.parseCountdownsMarkdown(b.markdown);
  assert.equal(items.length, 2);
  // 临期优先排前面
  assert.equal(items[0].id, 'cd-gpt');
  assert.equal(items[1].id, 'cd-bili');
  assert.equal(items[1].warnDays, 15);

  // 一键续期
  const renewed = core.renewCountdownInMarkdown(b.markdown, 'cd-gpt', undefined, '2026-12-19');
  assert.equal(renewed.item?.date, '2027-01-22');
  items = core.parseCountdownsMarkdown(renewed.markdown);
  assert.equal(items.find((x) => x.id === 'cd-gpt')?.date, '2027-01-22');

  // 删除
  const afterDel = core.removeCountdownFromMarkdown(renewed.markdown, 'cd-bili', '2026-12-19');
  items = core.parseCountdownsMarkdown(afterDel);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 'cd-gpt');

  // 手写极简 Markdown 兼容解析
  const handMd = `---\ntype: countdowns\n---\n\n## 账单\n- 2026-12-28 房租缴费 — 记得提前转账\n- 2027-01-05 腾讯视频VIP [会员]\n`;
  const handItems = core.parseCountdownsMarkdown(handMd);
  assert.equal(handItems.length, 2);
  assert.equal(handItems[0].title, '房租缴费');
  assert.equal(handItems[0].category, '账单');
  assert.equal(handItems[0].note, '记得提前转账');
  assert.equal(handItems[1].title, '腾讯视频VIP');
  assert.equal(handItems[1].category, '会员');
});

console.log(`\n${passed} 通过，${failed} 失败`);
if (failed > 0) process.exit(1);
