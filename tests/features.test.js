const { test } = require("node:test");
const assert = require("node:assert/strict");
const { scenario } = require("./scenario");
const { create, shortPath } = require("../core/work");

const day = "2024-12-31";
const next = "2025-01-01";

function reviewFixture(nodes, records, range, options) {
  const tree = create({ nodes: [require("../migrate").TEMP_TASK, ...nodes] });
  const report = require("../core/reports").summarize(records, tree.nodePath, range,
    { excludedTypes: new Set(), excludedWorkItems: new Set() });
  return require("../core/review").build(report, { mode: "time", level: "task", ...options });
}

function activityReport(mode, nodes, records, plans = {}, options = {}) {
  const state = { nodes: [require("../migrate").TEMP_TASK, ...nodes], records, plans };
  return reviewFixture(nodes, records, { start: day, end: next },
    { state, work: create(state), mode, today: next, ...options });
}

const activityNodes = [
  { kind: "direction", id: "d", name: "研发" },
  { kind: "project", id: "p", name: "项目", parentId: "d" },
  { kind: "task", id: "a", name: "评审", parentId: "p" },
  { kind: "task", id: "b", name: "答疑", parentId: "p" },
];

test("时间分配保留排除行，趋势、明细和内容使用筛选后重新分摊的工时", () => {
  const nodes = [...activityNodes,
    { kind: "project", id: "nested", name: "子项目", parentId: "p" },
    { kind: "task", id: "c", name: "子项", parentId: "nested" },
  ];
  const records = [
    { date: day, taskId: "a", start: "09:00", end: "10:00", content: "保留一" },
    { date: day, taskId: "c", start: "09:00", end: "10:30", content: "排除" },
    { date: day, taskId: "a", start: "10:00", end: "10:15", content: "保留二" },
  ];
  const filters = { excludedTypes: new Set(), excludedWorkItems: new Set(["nested"]) };
  const { nodePath } = create({ nodes });
  const summary = require("../core/reports").summarize(records, nodePath, { start: day, end: day }, filters, true);
  const report = require("../core/review").build(summary, {
    mode: "time", level: "task", detailId: "node:d", filters, content: true,
  });
  const rows = report.sections[0].rows;
  assert.deepEqual(report.metrics[0], ["总工时", "1h15min"]);
  assert.deepEqual(report.metrics.slice(3, 6), [["方向", 1], ["项目", 1], ["工作项", 1]]);
  assert.deepEqual(report.trend.points.map(point => [point.minutes, point.total, point.percent]), [[75, 75, 100]]);
  assert.equal(rows.find(row => row.detailKey === "node:a").cells.at(-1), "保留一；保留二");
  for (const key of ["node:d", "node:p"]) {
    const row = rows.find(item => item.detailKey === key);
    assert.equal(row.cells.at(-1), "评审：保留一；保留二");
  }
  const excluded = rows.find(row => row.detailKey === "node:nested");
  assert.deepEqual([excluded.excluded, excluded.filter.disabled, excluded.cells[2]], [true, false, "0.0%"]);
  assert.equal(rows.find(row => row.detailKey === "node:c").cells.at(-1), "");
  const focused = require("../core/review").build(summary, {
    mode: "time", level: "task", detailId: "node:c", filters,
  });
  assert.equal(focused.sections.length, 1);
  assert.deepEqual(focused.trend.points.map(point => [point.minutes, point.total, point.percent]), [[0, 75, 0]]);
});

test("时间分配分组汇总工作内容，截断时保留完整提示", () => {
  const records = [
    { ...entry("09:00", "10:00"), taskId: "a", content: "字".repeat(90) },
    { ...entry("10:00", "10:15"), taskId: "a", content: "复核" },
    { ...entry("10:15", "10:30"), taskId: "b", content: "答疑记录" },
  ];
  const report = reviewFixture(activityNodes, records, { start: day, end: day }, { content: true });
  const project = report.sections[0].rows.find(row => row.detailKey === "node:p");
  assert.equal(project.cells.at(-1), "评审：" + "字".repeat(76) + "…");
  assert.equal(project.hints.at(-1), "评审：" + "字".repeat(90) + "；复核｜答疑：答疑记录");
  const task = report.sections[0].rows.find(row => row.detailKey === "node:a");
  assert.equal(task.cells.at(-1), "字".repeat(90) + "；复核");
});

test("项目复盘含子项目，跨项目工时分摊，父子复盘进度相互独立", () => {
  const desk = require("../core/project-desk");
  const state = {
    nodes: [...activityNodes, { kind: "project", id: "q", name: "子项目", parentId: "p" },
      { kind: "task", id: "c", parentId: "q", name: "调研" }],
    records: ["c", "outside"].map(taskId => ({ id: taskId, taskId, start: "09:00", end: "10:00", date: day })),
  };
  state.nodes[1] = { ...state.nodes[1], review: { marks: [["record:c",[]],["task:a",["node"]]] } };
  const [parent,child] = desk.collect(state,create(state));
  assert.equal(parent.minutes,30);
  assert.deepEqual(desk.progress(parent),[[2,3],[1,1]]);
  assert.deepEqual(desk.progress(child),[[0,1],[0,1]]);
});

test("忽略、关联和无时间片工作项新增记录后只需处理新记录", () => {
  const desk = require("../core/project-desk");
  const state = { nodes: [...activityNodes], records: [] };
  state.nodes[1] = { ...state.nodes[1], review: { marks: [["record:r",[]],["record:s",["node","other"]],["task:b",[]]] } };
  const record = { start:"09:00", end:"10:00", date:day, taskId:"a" };
  state.records.push({ ...record,id:"r" },{ ...record,id:"s" });
  const progress = () => desk.progress(desk.collect(state,create(state))[0]);
  assert.deepEqual(progress(),[[2,2],[2,2]]);
  state.records.push({ ...record,id:"new" },{ ...record,id:"other",taskId:"b" });
  assert.deepEqual(progress(),[[0,2],[2,4]]);
});

test("节奏分开计算同项目、跨项目、相接同项以及跨日，空白日不补零次切换", () => {
  const records = [
    { ...entry("10:00", "10:20"), taskId: "b" },
    { ...entry("09:00", "09:15"), taskId: "a" },
    { ...entry("09:15", "10:00"), taskId: "a" },
    entry("10:20", "11:20"),
  ];
  const report = activityReport("rhythm", activityNodes, records);
  assert.deepEqual(report.trend.points.map(p => p.values), [[0.86,0.43], [null,null]]);
  assert.deepEqual(report.sections[0].rows.map(r => r.cells[1]), [1,2,1]);
  assert.deepEqual(report.sections[1].rows[0].cells, [day, "2h20min", 4, 1, 2, 1, "1h"]);
  const longer = activityReport("rhythm", activityNodes, [...records, entry("08:00", "09:00", next)], {},
    { short: 30, detailId: "band:0" });
  assert.equal(longer.sections.at(-1).rows.length, 2);
  assert.equal(longer.trend.points[0].minutes, 35);
  assert.equal(longer.trend.points[1].percent, 0);
});

test("并行工作项同时结束时不推断切换，结果与录入顺序无关", () => {
  const a = { ...entry("09:00", "10:00"), taskId: "a" };
  const b = { ...a, taskId: "b" };
  const tail = { ...entry("10:00", "10:30"), taskId: "a" };
  const head = { ...entry("08:30", "09:00"), taskId: "a" };
  for (const records of [[head,a,b,tail], [head,b,a,tail]]) {
    const report = activityReport("rhythm", activityNodes, records);
    assert.deepEqual(report.trend.points[0].values, [0,0]);
    assert.equal(report.sections[1].rows[0].cells.at(-1), "1h");
  }
});

test("节奏按原始片长分组，重叠不计切换，分摊投入不重复", () => {
  const report = activityReport("rhythm", activityNodes, [
    { ...entry("09:00", "10:00"), taskId: "a" }, entry("09:20", "09:30")]);
  assert.deepEqual(report.trend.points[0].values, [0,0]);
  assert.deepEqual(report.sections[0].rows.map(r => r.cells[3]), ["5min","0min","55min"]);
});

test("跟进区分规划空白日、当前池与期内完成，去重逾期，项目含下级，忽略归档积压", () => {
  const nodes = [...activityNodes.slice(0,2),
    { ...activityNodes[2], deadline: day, createdAt: "2024-12-29T12:00:00" },
    { ...activityNodes[3], done: true, completedAt: next + "T09:00:00" },
    { kind: "project", id: "q", name: "空项目", parentId: "p" },
    { kind: "project", id: "z", name: "归档", parentId: "d", archived: true },
    { kind: "task", id: "x", parentId: "z", name: "已归档" },
    { kind: "task", id: "s", name: "会议", taskType: "schedule", booking: { date: day, start: "10:00" } },
    { kind: "task", id: "t", name: "常驻", taskType: "standing" }];
  const plans = { [day]: ["a","s"], [next]: ["b"] };
  const report = activityReport("follow", nodes, [{ ...entry("08:00","08:10", next), taskId: "a" }], plans);
  assert.equal(report.trend, undefined);
  assert.equal(report.sections.at(-1).name, "期内完成");
  assert.deepEqual(report.metrics.map(pair => pair[1]), [2,2,1,2,1,2,1]);
  const rows = report.sections.flatMap(s => s.rows);
  assert.equal(rows.find(r => r.detailKey === "pool:a").cells[2], 3);
  assert.equal(rows.find(r => r.detailKey === "project:p").cells[1], "10min");
  assert.equal(rows.find(r => r.detailKey === "plan:a").cells[2], 1);
  assert.doesNotMatch(require("../core/review").markdown(report), /常驻|已归档/);
});

test("无时间片也能查看待办，迁移占位日期不虚构积压时长，未来规划不算空白", () => {
  const report = activityReport("follow", [{ kind: "task", name: "待办", id: "a", createdAt: "1970-01-01T00:00:00Z" }],
    [], { [next]: ["a"] }, { today: day, detailId: "pool:a" });
  assert.equal(report.sections[0].rows[0].cells[2], 0);
  assert.equal(report.sections[1].rows[0].cells[2], "—");
  assert.equal(report.trend.points[0].percent, null);
});

test("复盘最多 3660 个自然日，超限明确拒绝而不是省略无记录日", () => {
  const build = offset => reviewFixture([], [entry("10:00", "10:10")],
    { start: day, end: require("../core/time").shiftDate(day, offset) }, { detailId: "node:task-temp" });
  assert.equal(build(3659).trend.points.length, 3660);
  for (const offset of [3660, 3661]) assert.throws(() => build(offset), /3660/);
});

test("复盘跨年按起始日归属，范围外记录参与分摊但不列入明细", () => {
  const records = [entry("23:00", "01:00", day, true), entry("00:00", "01:00", next)];
  for (const [date, minutes] of [[day, 90], [next, 30]]) {
    const report = reviewFixture([], records, { start: date, end: date }, { detailId: "node:task-temp" });
    assert.deepEqual(report.trend.points, [{ date, minutes, total: minutes, percent: 100 }]);
    assert.deepEqual(report.sections.at(-1).rows.map(r => r.cells[0]), [date]);
  }
});

test("多级项目聚焦保留祖先旁支入口和同级工作项", () => {
  const nodes = [["d", null], ["p", "d"], ["q", "d"], ["r", "p"], ["s", "p"],
    ["a","r"], ["b","r"], ["c","s"], ["e","q"]].map(([id, parentId], i) =>
      ({ id, parentId, name: id, kind: !i ? "direction" : i < 5 ? "project" : "task" }));
  const records = nodes.slice(5).map(n => ({ ...entry("09:00","10:00"), taskId: n.id }));
  const report = reviewFixture(nodes, records, { start: day, end: day }, { detailId: "node:a" });
  assert.deepEqual(report.sections[0].rows.map(r => r.cells[0]).sort(), ["a","b","d","p","q","r","s"]);
});

test("复盘按直属项目区分两类零碎工作，分摊并行时长，不重复累计父项目", () => {
  const review = require("../core/review");
  const work = require("../core/work");
  const records = [
    { ...entry("09:00", "10:00"), taskId: "a", content: "独立项" },
    { ...entry("09:30", "10:30"), taskId: "m", content: "答疑", note: "甲|乙" },
    { ...entry("10:30", "11:00"), content: "临时讨论" },
  ];
  const tree = work.create({ nodes: [
    require("../migrate").TEMP_TASK,
    { id: "d", kind: "direction", name: "研发" },
    { id: "p", kind: "project", name: "工具", parentId: "d" },
    { id: "q", kind: "project", name: "编辑器", parentId: "p" },
    { id: "a", kind: "task", name: "零碎工作", parentId: "q" },
    { id: "m", kind: "task", name: "零碎工作", parentId: "q", systemRole: "misc" },
  ] });
  const report = require("../core/reports").summarize(records, tree.nodePath, { start: day, end: day },
    { excludedTypes: new Set(), excludedWorkItems: new Set() });
  const options = { mode: "time", level: "task", detailId: "node:m", notes: true };
  const md = review.markdown(review.build(report, options));
  const focused = review.build({ ...report, range: { start: day, end: next } }, options);
  assert.deepEqual(focused.trend.points, [
    { date: day, total: 120, minutes: 45, percent: 37.5 },
    { date: next, total: 0, minutes: 0, percent: null },
  ]);
  assert.ok(md.includes("总工时：2h"));
  const misc = review.markdown(review.build(report, { ...options, mode: "misc" }));
  assert.doesNotMatch(md, /零碎工作合计/);
  assert.ok(misc.includes("零碎工作合计 | 1h15min | 62.5% | 2 | 38min"));
  assert.ok(misc.includes("研发 / 工具 / 编辑器 | 1h30min | 45min | 50.0%"));
  assert.ok(md.includes("编辑器 / 零碎工作 | 45min | 37.5% | 50.0%"));
  assert.ok(md.includes("甲&#124;乙"));
  const onlyMisc = review.markdown(review.build(report, { ...options, mode: "misc", notes: false }));
  assert.doesNotMatch(onlyMisc, /独立项|独立工作项|甲|时间分配/);
  const scoped = review.markdown(review.build(report, { ...options, detailId: "node:m" }));
  assert.match(scoped, /答疑/);
  assert.doesNotMatch(scoped, /临时讨论/);
  const loose = review.markdown(review.build(report, { ...options, mode: "misc", detailId: "node:task-temp" }));
  assert.match(loose, /临时讨论/);
  assert.doesNotMatch(loose, /答疑/);
});

test("合并工作项转移时间片、清除预约标记，并更新各日计划", () => {
  const source = { kind: "task", id: "source", name: "原工作项", done: true };
  const target = { kind: "task", id: "target" };
  const state = {
    nodes: [source, target],
    records: [
      { taskId: source.id, taskType: "schedule", bookingId: "old", note: "" },
      { taskId: source.id, note: "原备注" },
      { taskId: target.id, note: "保留" },
    ],
    plans: { [day]: ["source", "target", "source"], [next]: ["source"] },
  };
  const work = create(state);
  const { changes } = work.mergeTask(source, target);
  assert.deepEqual(changes.records, [
    { taskId: "target", taskType: "todo", note: "原工作项" },
    { taskId: "target", taskType: "todo", note: "原工作项；原备注" },
    state.records[2],
  ]);
  assert.deepEqual(changes.plans, { [day]: ["target"], [next]: ["target"] });
  assert.deepEqual(changes.nodes, [target]);
  assert.equal(state.records[0].bookingId, "old");
  assert.deepEqual(state.plans[next], ["source"]);
  const schedule = { ...target, taskType: "schedule", bookingId: "new" };
  const result = create({ ...state, nodes: [source, schedule] }).mergeTask(source, schedule).changes;
  assert.equal("bookingId" in result.records[0], false);
  assert.equal("bookingId" in result.records[1], false);
  assert.equal(result.records[0].taskType, "schedule");
  assert.deepEqual(result.plans, { [day]: ["target"], [next]: [] });
});

test("合并到日程后，完成日程仍会补记预约时间片", () => {
  const source = { kind: "task", id: "source", name: "原工作项" };
  const booking = { date: day, start: "09:00", end: "10:00" };
  const target = { kind: "task", id: "target", name: "目标日程", taskType: "schedule", booking, bookingId: "new" };
  const state = { nodes: [source, target], records: [{ taskId: source.id, bookingId: "old" }], plans: {} };
  const { changes } = create(state).mergeTask(source, target);
  const completed = create(changes).completion(target, true);
  assert.equal(completed.records.length, 2);
  const { id, ...record } = completed.records.at(-1);
  assert.ok(id);
  assert.deepEqual(record, { ...booking, taskId: target.id, taskType: "schedule",
    bookingId: target.bookingId, content: target.name, note: "" });
});

test("合并拒绝系统源和自身，允许已完成、归档和系统目标", () => {
  const source = { kind: "task", id: "source" };
  const fixed = { kind: "task", id: "fixed", fixed: true };
  const misc = { kind: "task", id: "misc", systemRole: "misc" };
  const done = { kind: "task", id: "done", done: true };
  const archived = { kind: "task", id: "archived", archived: true };
  const work = create({ nodes: [source, fixed, misc, done, archived], records: [], plans: {} });
  for (const system of [fixed, misc]) {
    assert.ok(work.mergeTask(system, source).error);
    assert.ok(work.mergeTask(source, system).changes);
  }
  assert.ok(work.mergeTask(source, source).error);
  for (const target of [done, archived]) assert.ok(work.mergeTask(source, target).changes);
});

function entry(start, end, date = day, endNextDay = false) {
  return { taskId: "task-temp", start, end, date, endNextDay };
}

const night = entry("23:00", "01:00", day, true);
const morning = entry("00:30", "01:30", next);

for (const [description, records, start, end, total, shares] of [
  ["无时间片", [], day, day, 0, []],
  ["首尾相接不重复计时，午休不计入", [
    entry("09:00", "10:00"), entry("10:00", "12:00"), entry("13:00", "14:00"),
  ], day, day, 240, [60, 120, 60]],
  ["倒序补录两项，各一小时且重叠半小时", [
    entry("09:30", "10:30"), entry("09:00", "10:00"),
  ], day, day, 90, [45, 45]],
  ["三项同时进行半小时，其余时间归长任务", [
    entry("09:00", "10:00"), entry("09:15", "09:45"), entry("09:15", "09:45"),
  ], day, day, 60, [40, 10, 10]],
  ["同一分钟两项并行，不提前取整", [
    entry("09:00", "09:01"), entry("09:00", "09:01"),
  ], day, day, 1, [0.5, 0.5]],
  ["跨年夜班计入开始日，扣除次日分走的 15 分钟", [night, morning], day, day, 105, [105]],
  ["元旦单日统计仍考虑前夜占用", [night, morning], next, next, 45, [45]],
  ["跨年合计不重复，分项与单日一致", [night, morning], day, next, 150, [105, 45]],
  ["午夜交接无重叠", [
    entry("23:30", "00:00", day, true), entry("00:00", "00:30", next),
  ], day, next, 60, [30, 30]],
]) {
  test("工时：" + description, () => {
    assert.deepEqual(scenario({ records }).hours(start, end), { total, shares });
  });
}

for (const [date, expected] of [
  ["2024-12-22", "2周前"], ["2024-12-29", "上周"], ["2024-12-30", "本周"],
  ["2025-01-05", "本周"], ["2025-01-06", "下周"],
]) {
  test("以元旦为今天，查看 " + date + " 显示" + expected, () => {
    assert.equal(scenario().week(date, next), expected);
  });
}

for (const [deadline, done, expected] of [
  ["2024-02-28", false, "已过期 2 天"], ["2024-03-01", false, "今天到期"],
  ["2024-03-02", false, "明天到期"], ["2024-02-28", true, "02-28"],
]) {
  test("闰年 3 月 1 日查看截止日：" + expected, () => {
    const reminder = scenario().reminder(deadline, done, new Date(2024, 2, 1, 23, 59));
    assert.ok(reminder.endsWith(expected));
    if (done) assert.equal(reminder, expected);
  });
}

const nodes = [
  { id: "draft", name: "写方案" },
  { id: "call", name: "电话", taskType: "schedule", booking: { date: day, start: "15:00" } },
  { id: "review", name: "评审", taskType: "schedule", booking: { date: day, start: "09:00" } },
  { id: "support", name: "答疑", taskType: "standing" },
  { id: "done", name: "交稿", done: true },
  { id: "work", kind: "direction", name: "工作" },
  { id: "old", kind: "project", name: "旧项目", parentId: "work", archived: true },
  { id: "hidden", name: "旧项目任务", parentId: "old" },
].map(node => ({ kind: "task", parentId: null, ...node }));

test("待办池只收未完成的待办，排除日程、常驻和已归档项目下的任务", () => {
  assert.deepEqual(scenario({ nodes }).candidates(), ["写方案"]);
});

test("待办池按页面切换排序，项目页按截止日期、优先级和组内顺序排列", () => {
  const task = (id, parentId, order, priority, deadline = next) =>
    ({ id, name: id, kind: "task", parentId, order, priority, deadline });
  const daily = scenario({ nodes: [
    { id: "d2", kind: "direction", parentId: null, order: 2 },
    { id: "d1", kind: "direction", parentId: null, order: 1 },
    { id: "p3", kind: "project", parentId: "d2", order: 0 },
    { id: "p2", kind: "project", parentId: "d1", order: 2 },
    { id: "p1b", kind: "project", parentId: "d1", order: 1 },
    { id: "p1a", kind: "project", parentId: "d1", order: 1 },
    task("later-direction", "p3", 0, "low"),
    task("later-project", "p2", 1),
    task("project-tie", "p1b", 2, "low"),
    task("task-b", "p1a", 3, "low"),
    task("task-a", "p1a", 3),
    task("first-task", "p1a", 2, "low"),
    task("floating", null, 9, "low"),
    task("medium", "p1a", 10, "medium"),
    task("overdue", "p1a", 11, "low", day),
    task("no-deadline", "p1a", 0, "low", ""),
  ] });

  assert.deepEqual(daily.agenda(next, "deadline").pool, [
    "overdue", "medium", "floating", "project-tie", "first-task", "task-a", "task-b",
    "later-project", "later-direction", "no-deadline",
  ]);
  assert.deepEqual(daily.agenda(next).pool, [
    "medium", "overdue", "floating", "project-tie", "first-task", "task-a", "task-b",
    "later-project", "later-direction", "no-deadline",
  ]);
  assert.deepEqual(daily.agenda(next, "project").pool, [
    "floating", "project-tie", "overdue", "medium", "first-task",
    "task-a", "task-b", "no-deadline", "later-project", "later-direction",
  ]);
});

test("未整理日程仅在预约当天自动出现，按时间排序，手动计划不带到次日", () => {
  const daily = scenario({ nodes, plans: { [day]: ["draft", "hidden"] } });
  assert.deepEqual(daily.plan(day), ["评审", "电话", "写方案"]);
  assert.deepEqual(daily.plan(next), []);
});

for (const [range, date, expected] of [
  ["week", "2025-01-05", "2024-12-30 至 2025-01-05"],
  ["month", "2024-02-15", "2024-02-01 至 2024-02-29"],
  ["quarter", day, "2024-10-01 至 2024-12-31"],
]) {
  test("导出范围：" + expected, () => {
    assert.ok(scenario({ date, range }).report().includes("统计范围：" + expected));
  });
}

test("导出只列所选日，汇总按分摊计，未整理夜班明细保留原时长", () => {
  const report = scenario({ records: [
    { ...night, content: "巡检" }, { ...morning, content: "早会" },
  ] }).report();
  assert.match(report, /总计：1\.8h/);
  assert.match(report, /## 未整理——1\.8h：100\.0%/);
  assert.match(report, /^### 零碎工作——1\.8h$/m);
  assert.doesNotMatch(report, /浮动工作项|临时工作/);
  assert.match(report, /巡检.*翌日01:00.*2\.0h/);
  assert.doesNotMatch(report, /早会/);
});

test("小球从跨夜记录结束时开始计时，不从零点开始", () => {
  assert.equal(scenario({ records: [night] }).elapsed(new Date(2025, 0, 1, 1, 12)), "0:12");
});

test("小球没有当天结束记录时不沿用昨天的空闲时间", () => {
  assert.equal(scenario({ records: [entry("17:00", "18:00")] }).elapsed(new Date(2025, 0, 1, 9)), "--");
});

for (const [input, expected] of [
  [" 9：5 ", "09:05"], ["9", "09:00"], ["905", "09:05"], ["0000", "00:00"],
  ["2359", "23:59"], ["24:00", null], ["09:60", null], ["9:5:0", null], ["", null],
]) {
  test("时间输入：" + JSON.stringify(input) + " → " + (expected ?? "拒绝"), () => {
    assert.equal(scenario().time(input), expected);
  });
}

test("仅预约未执行的会议不产生工时或报表明细", () => {
  const daily = scenario({ nodes });
  assert.equal(daily.hours(day, day).total, 0);
  assert.doesNotMatch(daily.report(), /电话|评审/);
});

test("新增不列已完成或归档项；编辑旧记录时可以改投其他已结束项", () => {
  const daily = scenario({ nodes });
  assert.ok(daily.choices().includes("写方案"));
  assert.ok(!daily.choices().includes("交稿"));
  assert.ok(!daily.choices().includes("旧项目任务"));
  assert.ok(daily.choices("hidden").includes("旧项目任务"));
  assert.ok(daily.choices("hidden").includes("交稿"));
  assert.ok(daily.choices("done").includes("交稿"));
});

test("跨夜工作比次日零点半结束的任务更近，不按录入顺序排序", () => {
  const records = [
    { ...night, taskId: "support" },
    { ...entry("00:00", "00:30", next), taskId: "draft" },
  ];
  assert.deepEqual(scenario({ nodes, records }).choices().slice(0, 2), ["答疑", "写方案"]);
});

test("补录较早的时间片不重置小球计时", () => {
  const records = [entry("10:00", "11:00"), entry("08:00", "09:00")];
  assert.equal(scenario({ records }).elapsed(new Date(2024, 11, 31, 12, 5)), "1:05");
});

test("自定义导出包含首尾两天，不包含范围外记录", () => {
  const records = ["2024-12-30", day, next, "2025-01-02"].map((date, i) => ({
    ...entry("09:00", "09:30", date), content: ["之前", "首日", "末日", "之后"][i],
  }));
  const report = scenario({ records, range: "custom", start: day, end: next }).report();
  assert.match(report, /总计：1\.0h/);
  assert.match(report, /首日[\s\S]*末日/);
  assert.doesNotMatch(report, /之前|之后/);
});

const parallel = {
  nodes: [
    { id: "a", kind: "direction", name: "开发" },
    { id: "b", kind: "direction", name: "管理" },
    { id: "p", kind: "project", parentId: "a", name: "内部" },
    { id: "q", kind: "project", parentId: "b", name: "内部" },
    { id: "t", kind: "task", parentId: "p", name: "工具" },
    { id: "u", kind: "task", parentId: "q", name: "例会" },
  ],
  records: [
    { ...entry("09:00", "10:00"), taskId: "t", content: "写代码" },
    { ...entry("09:30", "10:30"), taskId: "u", content: "听汇报" },
  ],
};

test("两个方向下的同名项目独立汇总，明细保留原始时长", () => {
  const report = scenario(parallel).report();
  assert.match(report, /总计：1\.5h/);
  assert.match(report, /汇总.*分摊.*明细.*原始时长/);
  assert.equal(report.match(/### 内部——45m/g)?.length, 2);
  assert.match(report, /开发——45m：50\.0%/);
  assert.match(report, /管理——45m：50\.0%/);
  assert.match(report, /写代码 —— 1\.0h/);
  assert.match(report, /听汇报 —— 1\.0h/);
});

test("取消一个项目，另一个同名项目恢复完整工时与占比", () => {
  const report = scenario({ ...parallel, excludedProjects: ["q"] }).report();
  assert.match(report, /总计：1\.0h/);
  assert.match(report, /开发——1\.0h：100\.0%/);
  assert.doesNotMatch(report, /管理|例会|听汇报/);
});

test("所有方向取消勾选后汇总为零，不导出任何明细", () => {
  const report = scenario({ ...parallel, excludedDirections: ["a", "b"] }).report();
  assert.match(report, /总计：0m/);
  assert.doesNotMatch(report, /##|写代码|听汇报|NaN/);
});

const draft = { taskId: "p", date: day, start: "9", end: "1030", content: " 写文档 " };
for (const taskType of ["todo", "schedule", "standing"]) {
  test("项目记时不能占用用户同名项：" + taskType, async () => {
    const named = { kind: "task", taskType, id: "custom", name: "零碎工作", parentId: "p", order: 1 };
    const result = await scenario({ nodes: [...parallel.nodes, named] }).save(draft);
    assert.notEqual(result.record.taskId, named.id);
    assert.deepEqual(result.changes.nodes.find(n => n.id === named.id), named);
    const daily = scenario(result.changes);
    assert.ok(daily.edit(result.record.taskId, { name: "不能改", type: "todo" }, day).error);
    assert.ok(!daily.edit(named.id, { name: "可以改", type: "todo" }, day).error);
  });
}
test("首次记到项目，零碎工作与时间片一次保存，再记一条复用原工作项", async () => {
  const first = await scenario(parallel).save(draft);
  const misc = first.changes.nodes.filter(n => n.parentId === "p" && n.name === "零碎工作");
  assert.equal(misc.length, 1);
  assert.equal(misc[0].taskType, "standing");
  assert.equal(first.record.taskId, misc[0].id);
  assert.equal(first.record.content, "写文档");
  assert.equal(first.record.start, "09:00");
  assert.equal(first.record.end, "10:30");
  const second = await scenario(first.changes).save({ ...draft, start: "11", end: "12" });
  assert.equal(second.record.taskId, first.record.taskId);
  assert.equal(second.changes.nodes, undefined);
  assert.equal(second.changes.records.length, 4);
});

test("写入失败后重试不应多出工作项或时间片", async () => {
  const daily = scenario(parallel);
  const failed = await daily.save(draft, false);
  assert.equal(failed.record, null);
  assert.equal(failed.changes, undefined);
  const retry = await daily.save(draft);
  assert.equal(retry.changes.nodes.filter(node => node.parentId === "p" && node.name === "零碎工作").length, 1);
  assert.equal(retry.changes.records.length, 3);
});

for (const [reason, patch] of [
  ["内容全空", { content: " " }], ["缺日期", { date: "" }], ["无效工作项", { taskId: "missing" }],
  ["零时长", { end: "9" }], ["未选翌日", { end: "8" }], ["超过一天", { endNextDay: true }],
]) {
  test("保存前拒绝：" + reason, async () => {
    const result = await scenario(parallel).save({ ...draft, ...patch });
    assert.ok(result.error);
    assert.equal(result.changes, undefined);
    assert.equal(result.record, null);
  });
}

test("回退保护：编辑的时间片已不存在时不能报告保存成功", async () => {
  const result = await scenario(parallel).save({ ...draft, recordId: "gone" });
  assert.ok(result.error);
  assert.equal(result.changes, undefined);
});

test("同一时刻选翌日可记满一天", async () => {
  const { record } = await scenario(parallel).save({ ...draft, end: "9", endNextDay: true });
  assert.equal(record.endNextDay, true);
  assert.equal(scenario({ records: [record] }).hours(day, day).total, 1440);
});

test("日程已转为待办，修改旧记录保留当时的类型与预约关联，改挂才清除", async () => {
  const old = { ...night, id: "r", taskId: "draft", taskType: "schedule", bookingId: "original" };
  const daily = scenario({ nodes, records: [old] });
  const edit = { ...draft, recordId: "r", taskId: "draft" };
  const { record, changes } = await daily.save(edit);
  assert.equal(changes.records.length, 1);
  assert.equal(record.bookingId, "original");
  assert.equal(record.taskType, "schedule");
  assert.equal(record.endNextDay, undefined);
  const moved = await daily.save({ ...edit, taskId: "support" });
  assert.equal(moved.record.bookingId, undefined);
  assert.equal(moved.record.taskType, "standing");
});

test("历史完成按日期倒序，全部范围保留早期及无完成日期的旧工作项", () => {
  const finished = [0, 8, 30, 7, 1, 31].map(days => ({
    kind: "task", id: String(days), name: String(days), done: true,
    completedAt: new Date(2024, 11, 31 - days, 12).toISOString(),
  }));
  const daily = scenario({ nodes: [...finished, { kind: "task", id: "legacy", name: "旧项", done: true }] });
  assert.deepEqual(daily.agenda(day).completed, ["0"]);
  assert.deepEqual(daily.agenda(day).history, ["1", "7"]);
  assert.deepEqual(daily.agenda(day, "priority", 30).history, ["1", "7", "8", "30"]);
  assert.deepEqual(daily.agenda(day, "priority", 0).history, ["1", "7", "8", "30", "31", "旧项"]);
});

test("归档方向、项目或工作项保留今日及历史完成，不再提示过期日程", () => {
  for (const archived of ["d", "p", "task"]) {
    const daily = scenario({ nodes: [
      { kind: "direction", id: "d", archived: archived === "d" },
      { kind: "project", id: "p", parentId: "d", archived: archived === "p" },
      ...[0, 1].map(days => ({ kind: "task", id: String(days), name: String(days), parentId: "p",
        done: true, archived: archived === "task", completedAt: new Date(2024, 11, 31 - days, 12).toISOString() })),
      { ...meeting, parentId: "p", archived: archived === "task", booking: { ...meeting.booking, date: "2024-12-30" } },
    ] });
    assert.deepEqual(daily.agenda(day).completed, ["0"]);
    assert.deepEqual(daily.agenda(day).history, ["1"]);
    assert.deepEqual(daily.agenda(day).overdue, []);
  }
});

test("切换排序只改变待办顺序，已规划项不回池，过期会议待确认", () => {
  const daily = scenario({ nodes: [...nodes,
    { id: "a", kind: "task", name: "紧急", priority: "high", deadline: "2025-01-03" },
    { id: "b", kind: "task", name: "先到期", deadline: next },
  ], plans: { [next]: ["draft"] } });
  assert.deepEqual(daily.agenda(next).pool, ["紧急", "先到期"]);
  assert.deepEqual(daily.agenda(next, "deadline").pool, ["先到期", "紧急"]);
  assert.deepEqual(daily.agenda(next).overdue.sort(), ["电话", "评审"].sort());
});

const meeting = { kind: "task", id: "m", name: "评审", taskType: "schedule", bookingId: "b",
  booking: { date: day, start: "10:00", end: "11:00" } };
const noon = new Date(2024, 11, 31, 12);
test("直接完成后重新打开自动加入今日待办，反复操作不重复", () => {
  const done = scenario({ nodes: nodes.filter(n => n.id === "draft") }).complete("draft", true, noon);
  assert.deepEqual(scenario(done).agenda(day).completed, ["写方案"]);
  const reopened = scenario(done).complete("draft", false, noon);
  assert.deepEqual(scenario(reopened).plan(day), ["写方案"]);
  assert.deepEqual(scenario(reopened).agenda(day).pool, []);
  const again = scenario(reopened).complete("draft", true, noon);
  assert.deepEqual(scenario(scenario(again).complete("draft", false, noon)).plan(day), ["写方案"]);
});

test("跨日恢复日程进入今天，不重复待确认，不改原预约与实际工时", () => {
  const done = scenario({ nodes: [meeting] }).complete("m", true, noon);
  const restored = scenario(done).complete("m", false, new Date(2025, 0, 1, 9));
  assert.deepEqual(scenario(restored).plan(next), ["评审"]);
  assert.deepEqual(scenario(restored).agenda(next).overdue, []);
  assert.deepEqual(restored.nodes.find(n => n.id === "m").booking, meeting.booking);
  assert.deepEqual(restored.records, done.records);
});

test("恢复后改期到明天，只保留明天的预约", () => {
  const done = scenario({ nodes: [meeting] }).complete("m", true, noon);
  const restored = scenario(done).complete("m", false, new Date(2025, 0, 1, 9));
  const booking = { ...meeting.booking, date: "2025-01-02" };
  const moved = scenario(restored).edit("m", { type: "schedule", booking }, next);
  assert.deepEqual(scenario(moved).plan(next), []);
  assert.deepEqual(scenario(moved).plan(booking.date), ["评审"]);
});

test("同日预约重新打开只有一项，不重复添加实际时间片", () => {
  const done = scenario({ nodes: [meeting] }).complete("m", true, noon);
  const restored = scenario(done).complete("m", false, noon);
  assert.deepEqual(scenario(restored).plan(day), ["评审"]);
  assert.deepEqual(restored.records, done.records);
});

for (const [end, minutes, label] of [["10:03", 63, "1.1h"], ["10:00", 60, "1.0h"]]) {
  test("三项并行不因录入顺序改变总计和报表：" + label, () => {
    const long = entry("09:00", end);
    const short = entry("09:00", minutes === 63 ? "09:02" : "09:05");
    for (const records of [[long, short, { ...short }], [short, { ...short }, long]]) {
      const daily = scenario({ records });
      assert.equal(daily.hours(day, day).total, minutes);
      const report = daily.report();
      assert.ok(report.includes("总计：" + label));
      assert.ok(report.includes("### 零碎工作——" + label));
    }
  });
}
test("完成日程生成实际记录，重新打开保留记录，再次完成不重复", () => {
  const done = scenario({ nodes: [meeting] }).complete("m", true, noon);
  assert.equal(done.records.length, 1);
  assert.equal(done.records[0].bookingId, "b");
  assert.equal(scenario(done).hours(day, day).total, 60);
  const reopened = scenario(done).complete("m", false, noon);
  assert.deepEqual(reopened.records, done.records);
  assert.deepEqual(scenario(reopened).agenda(day).completed, []);
  assert.deepEqual(scenario(reopened).complete("m", true, noon).records, done.records);
});

test("已有实际工时的预约按实记，不按预约补齐", () => {
  const records = [{ ...entry("10:10", "10:45"), taskId: "m", bookingId: "b" }];
  const done = scenario({ nodes: [meeting], records }).complete("m", true, noon);
  assert.deepEqual(done.records, records);
});

test("重新打开待办可加入今天，常驻项不产生完成状态", () => {
  const reopened = scenario({ nodes }).complete("done", false, noon);
  assert.deepEqual(reopened.plans[day], ["done"]);
  const unchanged = scenario(reopened).complete("support", true, noon);
  assert.deepEqual(unchanged.nodes, reopened.nodes);
});

test("继承最近未完成待办，已决定今天留空时不再询问", () => {
  const plans = { [day]: ["draft", "done", "hidden", "support", "call"] };
  assert.deepEqual(scenario({ nodes, plans }).carryOver(next), { previous: day, ids: ["draft"] });
  plans[next] = [];
  assert.equal(scenario({ nodes, plans }).carryOver(next), null);
});

test("已完成的待办改成常驻项，清除完成与期限，移出今日计划但不改历史", () => {
  const task = { id: "a", name: "答疑", kind: "task", priority: "high", deadline: day,
    done: true, completedAt: noon.toISOString() };
  const records = [{ ...night, taskId: "a", taskType: "todo" }];
  const daily = scenario({ nodes: [task], plans: { [day]: ["a"] }, records });
  const result = daily.edit("a", { type: "standing" }, day);
  assert.deepEqual(result.nodes.find(n => n.id === "a"), { id: "a", kind: "task", name: "答疑", taskType: "standing" });
  assert.deepEqual(result.plans[day], []);
  assert.deepEqual(result.records, records);
});

test("预约改期保留首次预约与关联编号，拒绝结束早于开始", () => {
  const daily = scenario({ nodes: [{ kind: "task", id: "m", name: "评审" }] });
  const initial = daily.edit("m", { type: "schedule", booking: meeting.booking }, day);
  const booking = { ...meeting.booking, date: next };
  const moved = scenario(initial).edit("m", { type: "schedule", booking }, day);
  const item = moved.nodes.find(n => n.id === "m");
  assert.ok(item.bookingId);
  assert.equal(item.bookingId, initial.nodes.find(n => n.id === "m").bookingId);
  assert.deepEqual(item.originalBooking, meeting.booking);
  assert.deepEqual(item.booking, booking);
  assert.ok(daily.edit("m", { type: "schedule", booking: { ...booking, end: "09:00" } }, day).error);
});

test("多级项目路径、录入分组、待办排序和统计", () => {
  const { summarize, markdown } = require("../core/reports");
  const nodes = [
    ["direction", "方向", null, 0], ["project", "另一项目", "方向", 9],
    ["project", "一级", "方向", 1], ["project", "二级", "一级", 3],
    ["project", "三级", "二级", 2], ["project", "四级", "三级", 1],
    ["task", "深层任务", "四级", 0], ["task", "一级任务", "一级", 0],
    ["task", "另一任务", "另一项目", -1], ["task", "未整理任务", null, 0],
  ].map(([kind, id, parentId, order]) => ({ kind, id, name: id, parentId, order }));
  const records = [{ taskId: "深层任务", date: day, start: "09:00", end: "10:00", content: "明细" },
    { taskId: "一级任务", date: day, start: "10:00", end: "10:30", content: "其他" }];
  const work = create({ nodes, records, plans: {} });
  const path = work.nodePath("深层任务");
  assert.deepEqual(path.map(node => node.id), ["方向", "一级", "二级", "三级", "四级", "深层任务"]);
  assert.equal(shortPath(path), "方向 / … / 四级 / 深层任务");
  assert.equal(shortPath(work.nodePath("一级任务")), "方向 / 一级 / 一级任务");
  assert.equal(work.firstProject("深层任务").id, "一级");
  assert.equal(work.firstProject("未整理任务"), undefined);
  assert.equal(work.depth("四级"), 5);
  assert.deepEqual(work.taskPickerGroups().map(group => group.label),
    ["未整理", "方向 / 一级", "方向 / 一级 / 二级", "方向 / 一级 / 二级 / 三级",
      "方向 / 一级 / 二级 / 三级 / 四级", "方向 / 另一项目"]);
  assert.deepEqual(work.dailyPlan(day, "project", 0).pool.map(node => node.id),
    ["未整理任务", "一级任务", "深层任务", "另一任务"]);
  const filters = { excludedTypes: new Set(), excludedWorkItems: new Set() };
  const range = { start: day, end: day };
  const report = summarize(records, work.nodePath, range, filters);
  const top = report.groups[0].children.get("一级");
  assert.equal(top.minutes, 90);
  assert.equal(top.children.get("二级").children.get("三级").children.get("四级").minutes, 60);
  assert.match(markdown(report), /###### 四级——1\.0h\n\n- 深层任务——1\.0h\n   a\. 明细/);
  filters.excludedWorkItems.add("二级");
  assert.equal(summarize(records, work.nodePath, range, filters).total, 30);
  nodes.find(node => node.id === "二级").archived = true;
  assert.equal(work.archivedAncestor(nodes.find(node => node.id === "深层任务")).id, "二级");
});

test("成长节点按文字、标签和解决状态查找，保存时只替换改过的节点", () => {
  const growth = require("../core/growth");
  const nodes = [
    { id: "a", type: "结果", title: "Kalman 调参", body: "", tags: ["滤波"], projectId: "p", formed: "2025Q3" },
    { id: "b", type: "问题", title: "低温漂移", body: "", tags: ["标定", "滤波"], projectId: null, formed: "", solved: false },
    { id: "c", type: "问题", title: "安装误差", body: "已定位", tags: [], projectId: "p", formed: "", solved: true },
  ];
  const projectName = id => id ? "导航 / 融合" : "";
  const ids = options => growth.filter(nodes, { query: "", tag: "", status: "", projectName, ...options }).map(n => n.id).join("");
  assert.equal(ids({}), "abc");
  assert.equal(ids({ query: " kalman  导航 " }), "a");
  assert.equal(ids({ query: "2025q3" }), "a");
  assert.equal(ids({ tag: "滤波" }), "ab");
  assert.deepEqual(["result", "question", "open", "solved"].map(status => ids({ status })), ["a", "bc", "b", "c"]);
  assert.deepEqual(growth.parseTags(" 甲、乙，甲, ,丙"), ["甲", "乙", "丙"]);
  const changed = { ...nodes[1], solved: true };
  const added = { ...nodes[0], id: "d" };
  assert.deepEqual(growth.merge(nodes, [added, changed]), [nodes[0], changed, nodes[2], added]);
  assert.equal(nodes[1].solved, false);
});

const growthNode = (id, fields = {}) => ({ id, type: "结果", title: id, body: "", tags: [], projectId: null, formed: "", ...fields });
const relation = (type, from, to, why = "") => ({ type, from, to, why });

test("成长关系：重复只更新说明，自连、绕圈和问题作整体都整批拒绝，不改原数据", () => {
  const growth = require("../core/growth");
  const base = { nodes: ["a", "b", "c"].map(id => growthNode(id)).concat(growthNode("q", { type: "问题", solved: false })),
    edges: [relation("演进", "a", "b"), relation("组成", "b", "c"), relation("对照", "a", "c", "旧")] };
  const before = structuredClone(base);
  const edges = list => growth.link(base, list).growth?.edges;
  assert.deepEqual(edges([relation("对照", "c", "a", "新")]).map(e => [e.type, e.from, e.to, e.why]).at(-1).at(-1), "新");
  assert.equal(edges([relation("对照", "c", "a", "新")]).length, 3);
  assert.equal(edges([relation("演进", "b", "q"), relation("组成", "q", "c")]).length, 5);
  for (const bad of [relation("演进", "a", "a"), relation("演进", "b", "a"), relation("组成", "c", "b"),
    relation("组成", "a", "q"), relation("演进", "a", "没有")]) {
    const result = growth.link(base, [relation("相关", "a", "q"), bad]);
    assert.ok(result.error, JSON.stringify(bad));
    assert.equal(result.growth, undefined);
  }
  assert.ok(edges([relation("组成", "b", "a")]));
  assert.deepEqual(base, before);
  assert.deepEqual([...growth.ancestors(base, "c")].sort(), ["a", "b"]);
});

test("一个结果可属于多处：主要归属默认最早，断开后由剩下的接替", () => {
  const growth = require("../core/growth");
  const base = { nodes: [growthNode("a"), growthNode("x"), growthNode("y")],
    edges: [relation("组成", "a", "x"), relation("组成", "a", "y")] };
  assert.deepEqual(growth.owners(base, "a"), ["x", "y"]);
  assert.equal(growth.mainOwner(base, "a"), "x");
  const chosen = { ...base, nodes: [growthNode("a", { mainId: "y" }), ...base.nodes.slice(1)] };
  assert.equal(growth.mainOwner(chosen, "a"), "y");
  const after = growth.unlink(chosen, chosen.edges[1]).growth;
  assert.equal(growth.mainOwner(after, "a"), "x");
  assert.ok(!("mainId" in after.nodes[0]));
});

function growthState() {
  const project = (id, marks) => ({ id, kind: "project", review: { aim: "", gain: "", done: true, marks } });
  return { nodes: [project("p", [["record:1", ["a"]], ["record:2", ["a", "b"]], ["record:3", []]]),
    project("q", [["record:1", ["a"]], ["record:4", ["b"]]]), project("other", [["record:9", ["c"]]])],
  growth: { nodes: [growthNode("a", { tags: ["甲", "乙"], body: "甲的描述", formed: "2025", projectId: "p" }),
    growthNode("b", { tags: ["乙", "丙"], body: "原描述" }), growthNode("c", { mainId: "a" }), growthNode("d")],
  edges: [relation("组成", "c", "a", "依据"), relation("组成", "c", "b"), relation("演进", "a", "b"), relation("对照", "d", "a"), relation("组成", "c", "d")] } };
}

test("删除节点：断开关系和依据，只剩它的记录回到未处理，已忽略的不变", () => {
  const growth = require("../core/growth");
  const state = growthState();
  const before = structuredClone(state);
  const { changes, impact } = growth.remove(state, "a");
  assert.deepEqual(state, before);
  assert.deepEqual(changes.growth.nodes.map(n => n.id), ["b", "c", "d"]);
  assert.ok(!("mainId" in changes.growth.nodes[1]));
  assert.deepEqual(changes.growth.edges, [relation("组成", "c", "b"), relation("组成", "c", "d")]);
  assert.deepEqual(changes.nodes.map(n => n.review.marks), [[["record:2", ["b"]], ["record:3", []]], [["record:4", ["b"]]], [["record:9", ["c"]]]]);
  assert.equal(changes.nodes[2], state.nodes[2]);
  assert.deepEqual([impact.edges.length, impact.records, impact.reopened], [3, 2, 1]);
});

test("合并节点：关系、归属、依据、标签和描述都转过去，重复的只留一条", () => {
  const growth = require("../core/growth");
  const state = growthState();
  const before = structuredClone(state);
  const { changes } = growth.combine(state, "a", "b");
  assert.deepEqual(state, before);
  const [b, c] = changes.growth.nodes;
  assert.deepEqual([b.id, b.tags, b.formed, b.projectId], ["b", ["乙", "丙", "甲"], "2025", "p"]);
  assert.equal(b.body, "原描述\n\n合并自「a」\n甲的描述");
  assert.equal(c.mainId, "b");
  assert.deepEqual(changes.growth.edges, [relation("组成", "c", "b", "依据"), relation("对照", "d", "b"), relation("组成", "c", "d")]);
  assert.deepEqual(changes.nodes.map(n => n.review.marks), [[["record:1", ["b"]], ["record:2", ["b"]], ["record:3", []]],
    [["record:1", ["b"]], ["record:4", ["b"]]], [["record:9", ["c"]]]]);
});

test("合并拒绝：不同类型、同一个节点、合并后会绕圈", () => {
  const growth = require("../core/growth");
  const state = growthState();
  state.growth.nodes.push(growthNode("问", { type: "问题", solved: false }));
  assert.match(growth.combine(state, "问", "a").error, /不能合并/);
  assert.ok(growth.combine(state, "a", "a").error);
  state.growth.edges = [relation("演进", "a", "c"), relation("演进", "c", "b")];
  assert.match(growth.combine(state, "a", "b").error, /绕成圈/);
});

const graphIds = edges => edges.map(e => [e.type, e.from, e.to].join(" ")).sort();
const sharedGraph = { nodes: ["a", "b", "s", "x", "y"].map(id => growthNode(id)).concat(growthNode("q", { type: "问题", solved: false })),
  edges: [relation("演进", "a", "b"), relation("演进", "b", "q"), relation("组成", "b", "x"), relation("组成", "s", "x"),
    relation("组成", "s", "y"), relation("对照", "a", "s")] };

test("图谱：只有组成决定层级，共用成员按主要归属汇总外部关系，不产生组成线", () => {
  const { scene } = require("../core/growth-graph");
  const ids = view => view.visible.map(n => n.id).sort().join("");
  const all = scene(sharedGraph, { view: "all", trail: [] });
  assert.equal(ids(all), "abqsxy");
  assert.deepEqual(graphIds(all.shown), ["对照 a s", "演进 a b", "演进 b q"]);
  const chosen = { ...sharedGraph, nodes: sharedGraph.nodes.map(n => n.id === "s" ? { ...n, mainId: "y" } : n) };
  assert.deepEqual(graphIds(scene(chosen, { view: "top" }).shown), ["对照 a y","演进 a x","演进 x q"]);
  const top = scene(sharedGraph, { view: "top", trail: [] });
  assert.equal(ids(top), "aqxy");
  assert.deepEqual(graphIds(top.shown), ["对照 a x","演进 a x","演进 x q"]);
  assert.deepEqual([...top.contents.get("x")].sort(), ["b", "s"]);
  const inside = scene(sharedGraph, { view: "top", trail: ["y"] });
  assert.equal(ids(inside), "s");
  const near = scene(sharedGraph, { view: "near", trail: [], near: { id: "q", depth: 1 } });
  assert.equal(ids(near), "bq");
});

test("图谱：跨层关系合并保留全部来源，进入两级子图仅显示本层节点及内部关系", () => {
  const { scene } = require("../core/growth-graph");
  const data = {nodes: ["a","b","c","d","e","f"].map(id => growthNode(id)), edges: [
    relation("组成","a","c"), relation("组成","b","c"), relation("组成","c","f"), relation("组成","e","f"),
    relation("演进","a","b"), relation("演进","a","d"), relation("演进","b","d"), relation("相关","b","e")]};
  const top = scene(data, {view:"top"});
  assert.deepEqual(graphIds(top.shown), ["演进 f d"]);
  assert.deepEqual(graphIds(top.shown[0].sources), ["演进 a d","演进 b d"]);
  const sub = scene(data, {view:"top", trail:["f"]});
  assert.deepEqual(sub.visible.map(n=>n.id), ["c","e"]);
  assert.deepEqual(graphIds(sub.shown), ["相关 c e"]);
  assert.deepEqual(graphIds(scene(data,{view:"top",trail:["f","c"]}).shown), ["演进 a b"]);
});

test("图谱布局：任意层数、环、特殊编号和两百个节点都不重叠，时间从左到右，结果可重复", () => {
  const { scene, layout } = require("../core/growth-graph");
  const arrange = (growth, options = { view: "all", trail: [] }) => {
    const { visible, shown } = scene(growth, options);
    const result = layout(visible, shown, 900, 600);
    assert.equal(result.stats.overlaps, 0);
    assert.equal(result.positions.size, visible.length);
    for (const [x, y] of result.positions.values()) assert.ok(x >= 70 && x <= result.width - 70 && y > 0 && y < result.height);
    return result;
  };
  const timed = arrange({ nodes: ["", "2024", "2024Q4", "2026Q1"].map((formed, i) => growthNode("n" + i, { formed })), edges: [] });
  const xs = [...timed.positions].sort(([a], [b]) => a.localeCompare(b)).map(([, [x]]) => x);
  assert.deepEqual(xs, [...xs].sort((a, b) => a - b));
  arrange({ nodes: [growthNode("__proto__"), growthNode("constructor")],
    edges: [relation("演进", "__proto__", "constructor"), relation("演进", "constructor", "__proto__")] });
  arrange({ nodes: [], edges: [] });
  let seed = 7;
  const random = n => { seed = seed * 16807 % 2147483647; return seed % n; };
  const nodes = Array.from({ length: 200 }, (_, i) => growthNode("n" + i, { formed: (2018 + Math.floor(i / 25)) + "Q" + (1 + random(4)) }));
  const edges = nodes.slice(1).map((n, i) => relation(random(4) ? "演进" : "组成", "n" + random(i + 1), n.id));
  const first = arrange({ nodes, edges });
  assert.deepEqual([...arrange({ nodes, edges }).positions], [...first.positions]);
  arrange({ nodes, edges }, { view: "top", trail: [] });
});

test("普通和快速录入均不能向已完成或上级归档的工作项新增记录", async () => {
  const work = create({ nodes, records: [], plans: {} });
  for (const taskId of ["done", "hidden"]) {
    assert.ok(work.getNode(taskId));
    for (const quick of [true, false]) {
      const input = { taskId, date: day, start: "09:00", end: "10:00", content: "新记录", note: "" };
      const result = await work.saveRecord(input, quick, () => assert.fail("不应写入"));
      assert.match(result.error, /可用的工作项/);
    }
  }
});
