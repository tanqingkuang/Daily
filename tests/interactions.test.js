const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { _electron } = require("playwright");
const { TEMP_TASK } = require("../migrate");
const { todayString, shiftDate } = require("../core/time");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daily-interactions-"));
const file = path.join(dir, "fixture.json");
const today = todayString();
const data = {
  schemaVersion: 3, plans: { [today]: [] },
  nodes: [TEMP_TASK, ...[
    ["direction", "d", null], ["project", "p", "d"], ["task", "alpha", "p"], ["task", "beta", null],
  ].map(([kind, id, parentId]) => ({ kind, id, parentId, name: id, order: 1, createdAt: new Date().toISOString() }))],
  records: [{ id: "r", date: today, start: "09:00", end: "10:00", taskId: "beta", content: "会议", note: "" }],
};
// 工作树行首有勾选框，按单元格文本匹配，不用含勾选框名称的可访问名。
const exactCell = (scope, name) => scope.locator("td").filter({ hasText: new RegExp("^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$") });
let app, page, block, project;
before(async () => {
  fs.writeFileSync(file, JSON.stringify(data));
  app = await _electron.launch({
    args: ["--user-data-dir=" + path.join(dir, "profile"), "."],
    env: { ...process.env, DATA_FILE: file, PORTABLE_EXECUTABLE_DIR: dir, WINDOW_STATE_FILE: path.join(dir, "window.json") },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  await page.waitForSelector(".app-shell:not([inert]) #entry-form");
  block = page.locator('[data-record-id="r"] .calendar-edit');
  project = page.locator('summary[data-project-id="p"]');
});
after(async () => { await app?.close(); });
beforeEach(async () => {
  await page.evaluate(data => window.dailyWorkStorage.saveState(data), data);
  await page.reload();
  await page.waitForSelector(".app-shell:not([inert])");
  await page.click('.nav-item[data-view="timeline"]');
  await block.waitFor();
});

async function moveEditedRecord(note) {
  await project.click();
  await block.click();
  if (note) await page.fill('#entry-form [name="note"]', note);
  await block.dragTo(page.locator('#timeline-tree-rows [data-task-id="alpha"]'));
  await page.waitForFunction(() => document.querySelector("#entry-form").elements.taskId.value === "alpha");
  assert.equal(JSON.parse(fs.readFileSync(file)).records[0].taskId, "alpha");
}

test("节奏切换短片阈值、查看当天和导出，切到跟进后不残留明细", async () => {
  const records = [...data.records, { ...data.records[0], id: "short", taskId: "alpha",
    start: "10:00", end: "10:20", content: "校验计划", note: "附注内容" }];
  await page.evaluate(input => window.dailyWorkStorage.saveState(input), { ...data, records });
  await page.reload();
  await page.click('[data-view="review"]');
  await page.click("#review-rhythm");
  const results = page.locator("#review-results");
  assert.match(await results.innerText(), /每日趋势 · 每小时切换次数/);
  const rates = () => page.locator("#review-chart").evaluate(canvas =>
    Chart.getChart(canvas).data.datasets.map(series => series.data.find(n => n !== null)));
  assert.deepEqual(await rates(), [0.75, 0.75]);
  await page.selectOption("#review-short", "30");
  await results.getByRole("cell", { name: "≤ 30 分钟" }).dblclick();
  assert.match(await results.innerText(), /时间片投入 · ≤ 30 分钟/);
  assert.equal(await page.locator("#review-records tbody tr").count(), 1);
  await page.check("#review-notes");
  await page.click("#review-export");
  const md = await page.inputValue("#export-markdown");
  assert.match(md, /校验计划.*附注内容/);
  assert.doesNotMatch(md, /会议/);
  await page.click("#close-export-modal");
  await page.keyboard.press("Escape");
  await exactCell(results, today).dblclick();
  assert.deepEqual(await rates(), [0.75, 0.75]);
  assert.equal(await page.locator("#review-records tbody tr").count(), 2);
  await page.click("#review-follow");
  assert.equal(await page.locator("#review-records").count(), 0);
  assert.equal(await results.locator("#review-chart").count(), 0);
  await exactCell(results, "d / p / alpha").dblclick();
  assert.ok(await page.isVisible("#review-chart"));
  assert.match(await page.innerText("#review-records"), /校验计划/);
  await page.click("#review-clear");
  await page.click("#review-export");
  assert.equal(await results.locator("#review-chart").count(), 0);
  assert.doesNotMatch(await page.inputValue("#export-markdown"), /每日趋势|规划项数|当前仍完成/);
  await page.click("#close-export-modal");
});

async function openDesk() {
  await page.reload();
  await page.click('[data-view="review"]');
  await page.click("#review-project");
  return page.locator("#project-desk");
}

async function saveDesk(desk) {
  await desk.getByRole("button", { name: "保存", exact: true }).click();
  await desk.getByText("已保存", { exact: true }).waitFor();
}

test("复盘回归：无片工作项新增首片后，仍可追溯并单独撤销原关联", async () => {
  const desk = await openDesk();
  await desk.locator("summary input").check();
  await desk.getByText("新建成长节点").click();
  await desk.getByLabel("标题").fill("调研结论");
  await desk.getByText("确定").click();
  await saveDesk(desk);
  const records = [...data.records, { ...data.records[0], id: "added", taskId: "alpha", content: "新增材料" }];
  await page.evaluate(records => window.dailyWorkStorage.saveState({ records }), records);
  await openDesk();
  assert.match(await desk.locator(".list").innerText(), /新增材料/);
  assert.match(await desk.locator("article").innerText(), /关联记录 1/);
  await desk.getByText("关联记录 1").click();
  assert.match(await desk.locator("dialog").innerText(), /alpha/);
  await desk.getByText("取消").click();
  await desk.getByLabel("处理状态").selectOption({ label: "全部记录" });
  await desk.getByText("撤销").click();
  assert.equal(await desk.locator(".record").count(), 1);
  assert.match(await desk.locator(".stats").innerText(), /0\/1/);
  await saveDesk(desk);
  await openDesk();
  assert.match(await desk.locator("article").innerText(), /项目整体/);
});

async function focusTomorrow() {
  await page.evaluate(() => {
    const Original = Date;
    const tomorrow = new Original();
    tomorrow.setDate(tomorrow.getDate() + 1);
    window.Date = class extends Original {
      constructor(...args) { super(...(args.length ? args : [tomorrow.getTime()])); }
    };
    try { window.dispatchEvent(new Event("focus")); } finally { window.Date = Original; }
  });
}

test("复盘回归：跨日完成确认仍然生效", async () => {
  const desk = await openDesk();
  await desk.getByText("完成复盘").click();
  await page.waitForSelector("#message-dialog[open]");
  await focusTomorrow();
  await page.click("#message-dialog [value=ok]");
  await desk.getByText("暂无待复盘项目").waitFor({ timeout: 1500 });
  await openDesk();
  assert.match(await desk.innerText(), /暂无待复盘项目/);
});

test("复盘回归：删除唯一已忽略的时间片后，空白保存清除失效标记", async () => {
  const records = [{ ...data.records[0], taskId: "alpha" }];
  await page.evaluate(records => window.dailyWorkStorage.saveState({ records }), records);
  const desk = await openDesk();
  await desk.locator("summary input").check();
  await desk.getByText("忽略", { exact: true }).click();
  await saveDesk(desk);
  await page.evaluate(() => window.dailyWorkStorage.saveState({ records: [] }));
  await openDesk();
  await saveDesk(desk);
  assert.equal(JSON.parse(fs.readFileSync(file)).nodes.find(n => n.id === "p").review, undefined);
});

test("复盘回归：跨日刷新保留节点编辑及勾选", async () => {
  const desk = await openDesk();
  await desk.locator("summary input").check();
  await desk.getByText("新建成长节点").click();
  await desk.getByLabel("标题").fill("跨日草稿");
  await desk.getByLabel("描述").fill("保留输入");
  await focusTomorrow();
  assert.ok(await desk.getByLabel("标题").isVisible());
  await desk.getByText("确定").click();
  assert.match(await desk.locator("article").innerText(), /跨日草稿[\s\S]*保留输入[\s\S]*关联记录 1/);
  await saveDesk(desk);
});

test("复盘回归：旧数据中相同 ID 的时间片独立忽略，重排后不串联", async () => {
  let records = ["甲", "乙"].map(content => ({ ...data.records[0], taskId: "alpha", content }));
  fs.writeFileSync(file, JSON.stringify({ ...data, records }));
  const desk = await openDesk();
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).records, records);
  await desk.locator(".record input").first().check();
  await desk.getByText("忽略", { exact: true }).click();
  assert.match(await desk.locator(".list").innerText(), /乙/);
  await saveDesk(desk);
  const saved = JSON.parse(fs.readFileSync(file)).records;
  assert.deepEqual(saved.map(r => ({ ...r, id: "r" })), records);
  records = saved;
  records[0].note = "补充备注";
  await page.evaluate(records => window.dailyWorkStorage.saveState({ records }), records.reverse());
  await openDesk();
  assert.equal(await desk.locator(".record").count(), 1);
  assert.match(await desk.locator(".record").innerText(), /乙/);
  records.push({ ...records[0], content: "丙" });
  await page.evaluate(records => window.dailyWorkStorage.saveState({ records }), records);
  await openDesk();
  assert.deepEqual(await desk.locator(".record .grow").allTextContents(), ["乙", "丙"]);
  await page.evaluate(records => window.dailyWorkStorage.saveState({ records }), [records[1]]);
  await openDesk();
  assert.equal(await desk.locator(".record").count(), 0);
});

test("复盘回归：切换长项目不继承前一项目的滚动位置", async () => {
  const nodes = [...data.nodes, { ...data.nodes[2], id: "q", name: "另一个项目" }];
  for (const parentId of ["p", "q"]) {
    for (let i = 0; i < 50; i++) nodes.push({ ...data.nodes[3], id: parentId+i, parentId });
  }
  await page.evaluate(nodes => window.dailyWorkStorage.saveState({ nodes }), nodes);
  const desk = await openDesk();
  const list = desk.locator(".list");
  assert.ok(await list.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; }));
  await desk.locator(".project").click();
  await desk.locator("dialog").getByText(/另一个项目/).click();
  assert.equal(await list.evaluate(el => el.scrollTop), 0);
});

test("复盘回归：空白保存不创建复盘，清空最后一段文字可回到未复盘", async () => {
  const desk = await openDesk();
  const projectData = () => JSON.parse(fs.readFileSync(file)).nodes.find(n => n.id === "p");
  await desk.getByLabel("初衷").fill("  ");
  await saveDesk(desk);
  assert.equal(projectData().review, undefined);
  await desk.getByLabel("得失").fill("收获");
  await saveDesk(desk);
  assert.equal(projectData().review.gain, "收获");
  await desk.getByLabel("得失").fill("");
  await saveDesk(desk);
  assert.equal(projectData().review, undefined);
  assert.match(await desk.innerText(), /未复盘/);
});

test("项目复盘：清空多选、拖拽批量关联、保存后仅新增时间片回到未处理", async () => {
  const records = ["一","二","三"].map(id => ({ ...data.records[0], id, taskId:"alpha", content:"记录"+id }));
  await page.evaluate(records => window.dailyWorkStorage.saveState({ records }), records);
  const desk = await openDesk();
  const click = name => desk.getByRole("button", { name, exact:true }).click();
  await desk.getByLabel("初衷").fill("验证假设");
  await click("新建成长节点");
  await desk.getByLabel("标题").fill("结论 <1>");
  await click("确定");
  await desk.locator("summary input").check();
  await click("取消全部勾选");
  assert.equal(await desk.locator("input:checked").count(),0);
  const rows = desk.locator(".record");
  await rows.nth(0).locator("input").check();
  await rows.nth(1).locator("input").check();
  await rows.first().dragTo(desk.locator("article"));
  assert.equal(await rows.count(),1);
  await click("关联记录 2");
  assert.match(await desk.locator("dialog").innerText(),/记录一[\s\S]*记录二/);
  await click("取消");
  await desk.locator("summary input").check();
  await click("忽略");
  await click("保存");
  await desk.getByText("已保存",{exact:true}).waitFor();
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).records,records);
  await page.evaluate(records => window.dailyWorkStorage.saveState({ records }),
    [...records,{ ...records[0],id:"four",content:"新增" }]);
  await openDesk();
  assert.equal(await desk.getByLabel("初衷").inputValue(),"验证假设");
  assert.match(await desk.innerText(),/结论 <1>/);
  assert.match(await desk.locator(".stats").innerText(),/3\/4/);
  assert.equal(await rows.count(),1);
  assert.match(await rows.innerText(),/新增/);
  await desk.locator("summary").dragTo(desk.locator("article"));
  await click("关联记录 3");
  await click("取消");
  await desk.getByLabel("处理状态").selectOption({label:"全部记录"});
  assert.equal(await rows.count(),4);
  await rows.first().getByText("撤销").click();
  assert.match(await desk.locator(".stats").innerText(),/3\/4/);
});

test("项目复盘：无时间片也能记录问题、确认忽略、完成及重开，时间复盘独立", async () => {
  const desk = await openDesk();
  await desk.getByLabel("得失").fill("待验证");
  await page.click("#review-time-tab");
  await page.selectOption("#review-period","month");
  await page.click("#review-project");
  assert.equal(await desk.getByLabel("得失").inputValue(),"待验证");
  await desk.getByText("新建成长节点").click();
  await desk.getByLabel("类型").selectOption({ label:"问题" });
  await desk.getByLabel("标题").fill("为何失败");
  await desk.getByText("确定").click();
  await desk.getByText("完成复盘").click();
  await page.click("#message-dialog [value=cancel]");
  assert.equal(await desk.locator("summary").count(),1);
  await desk.getByText("完成复盘").click();
  await page.click("#message-dialog [value=ok]");
  await desk.getByText("暂无待复盘项目").waitFor();
  await page.click("#review-time-tab");
  assert.equal(await page.inputValue("#review-period"),"month");
  await openDesk();
  await desk.getByText("查看已复盘").click();
  await desk.getByText("重新打开").click();
  await desk.getByText("为何失败").waitFor();
  assert.match(await desk.innerText(),/暂无未处理记录/);
  assert.equal(await desk.getByLabel("得失").inputValue(),"待验证");
});

test("无时间片跟进仍可查积压并导出，其他视图保留空状态", async () => {
  await page.evaluate(input => window.dailyWorkStorage.saveState(input), { ...data, records: [], plans: { [today]: ["alpha"] } });
  await page.reload();
  await page.click('[data-view="review"]');
  await page.click("#review-follow");
  assert.match(await page.innerText("#review-results"), /规划及逾期日程[\s\S]*alpha[\s\S]*TODO 池[\s\S]*beta/);
  await page.getByRole("cell", { name: "未整理 / beta" }).dblclick();
  assert.ok(await page.isVisible("#review-chart"));
  assert.ok(await page.isEnabled("#review-export"));
  await page.click("#review-rhythm");
  assert.ok(await page.isDisabled("#review-export"));
  assert.match(await page.innerText("#review-results"), /没有时间片/);
});

test("复盘区分无记录、零投入和不足半分钟，并保留周报导出", async () => {
  const records = ["beta","alpha","task-temp"].map(taskId =>
    ({ ...data.records[0], id: taskId, taskId, end: "09:01" }));
  records.push({ ...data.records[0], date: shiftDate(today, -1), taskId: "alpha" });
  await page.evaluate(input => window.dailyWorkStorage.saveState(input), { ...data, records });
  await page.reload();
  await page.click('[data-view="review"]');
  await page.selectOption("#review-level", "task");
  await page.fill("#review-start", shiftDate(today, -2));
  await page.fill("#review-end", today);
  await exactCell(page, "beta").dblclick();
  const [shares, label] = await page.locator("#review-chart").evaluate(canvas => {
    const chart = Chart.getChart(canvas);
    return [chart.data.datasets[1].data, chart.options.plugins.tooltip.callbacks.label({ datasetIndex: 0, dataIndex: 2 })];
  });
  assert.deepEqual(shares.slice(0,2), [null, 0]);
  assert.equal(shares[2].toFixed(1), "33.3");
  assert.match(label, /<1min/);
  assert.match(await page.innerText("#review-records"), /<1min/);
  await page.click("#review-export");
  assert.match(await page.inputValue("#export-markdown"), /# 工作统计汇报[\s\S]*会议/);
  await page.click("#close-export-modal");
  await page.fill("#review-start", "2000-01-01");
  assert.match(await page.innerText("#review-results"), /3660/);
  assert.ok(await page.isDisabled("#review-export"));
});

test("项目层级三种退出方式均恢复原状，复盘不调用保存", async () => {
  await page.evaluate(() => {
    const save = storage.save;
    window.saveCalls = 0;
    storage.save = (...args) => { window.saveCalls++; return save(...args); };
  });
  await page.click('[data-view="review"]');
  await page.selectOption("#review-level", "project");
  const initial = await page.innerText("#review-results");
  const toggle = () => exactCell(page, "未整理").dblclick();
  for (const close of [toggle, () => page.keyboard.press("Escape"), () => page.click("#review-clear")]) {
    await toggle();
    assert.ok(await page.isVisible("#review-chart"));
    await close();
    assert.equal(await page.innerText("#review-results"), initial);
  }
  await page.click("#review-misc");
  await page.click("#review-export");
  await page.click("#close-export-modal");
  assert.equal(await page.evaluate(() => window.saveCalls), 0);
});

test("每日趋势按峰值分档，左右轴从零开始且刻度对齐", async () => {
  for (const [minutes, ceiling] of [[4, 5], [5, 5], [6, 10], [11, 20], [21, 40], [41, 60], [61, 80], [81, 100], [100, 100]]) {
    const split = new Date(Date.UTC(2026, 0, 1, 9, minutes)).toISOString().slice(11, 16);
    const records = [{ ...data.records[0], end: split }];
    if (minutes < 100) records.push({ ...data.records[0], id: "other", taskId: "alpha", start: split, end: "10:40" });
    await page.evaluate(input => window.dailyWorkStorage.saveState(input), { ...data, records });
    await page.reload();
    await page.click('[data-view="review"]');
    await page.selectOption("#review-level", "task");
    await exactCell(page, "beta").dblclick();
    const axes = await page.locator("#review-chart").evaluate(canvas => {
      const { y, percent } = Chart.getChart(canvas).scales;
      const positions = axis => axis.ticks.map((_, i) => Math.round(axis.getPixelForTick(i)));
      return [y.min, percent.min, percent.max, positions(y), positions(percent)];
    });
    assert.deepEqual(axes.slice(0, 3), [0, 0, ceiling]);
    assert.deepEqual(axes[3], axes[4]);
  }
});

test("统计复盘切换粒度、导出及无数据范围，不改变时间片", async () => {
  const original = fs.readFileSync(file, "utf8");
  await page.click('.nav-item[data-view="review"]');
  await page.selectOption("#review-level", "task");
  await page.selectOption("#review-period", "year");
  assert.equal(await page.inputValue("#review-start"), today.slice(0, 4) + "-01-01");
  assert.doesNotMatch(await page.innerText("#review-results"), /会议/);
  await exactCell(page, "beta").dblclick();
  await page.uncheck("#review-parent");
  await page.check("#review-notes");
  await page.click("#review-export");
  assert.doesNotMatch(await page.inputValue("#export-markdown"), /占上级工时/);
  assert.match(await page.innerText("#review-records"), /备注[\s\S]*会议/);
  assert.match(await page.inputValue("#export-markdown"), /# 工作统计汇报[\s\S]*会议/);
  await page.click("#close-export-modal");
  await page.click("#review-misc");
  assert.doesNotMatch(await page.innerText("#review-results"), /会议/);
  await page.fill("#review-end", "2000-01-01");
  assert.ok(await page.isDisabled("#review-export"));
  await page.fill("#review-start", "2000-01-01");
  assert.match(await page.innerText("#review-results"), /没有时间片/);
  assert.equal(fs.readFileSync(file, "utf8"), original);
});

test("零碎工作可单看项目、未整理或全部，时间片与导出同步筛选", async () => {
  const misc = { ...data.nodes.at(-1), id: "misc", parentId: "p", taskType: "standing", systemRole: "misc", name: "零碎工作" };
  const records = [...data.records, { ...data.records[0], id: "m", taskId: "misc", content: "项目答疑" },
    { ...data.records[0], id: "u", taskId: "task-temp", content: "临时协调" }];
  await page.evaluate(input => window.dailyWorkStorage.saveState(input), { ...data, nodes: [...data.nodes, misc], records });
  await page.reload();
  await page.click('[data-view="review"]');
  await page.click("#review-misc");
  assert.ok(await page.isHidden("#review-level"));
  assert.equal(await page.locator("#review-view select:visible").count(), 1);
  const text = () => page.innerText("#review-results");
  assert.doesNotMatch(await text(), /独立工作项/);
  await exactCell(page, "d / p").dblclick();
  assert.match(await text(), /项目答疑/);
  assert.doesNotMatch(await text(), /临时协调|会议/);
  await page.click("#review-export");
  assert.doesNotMatch(await page.inputValue("#export-markdown"), /临时协调|会议/);
  await page.click("#close-export-modal");
  const loose = page.getByRole("cell", { name: "未整理下的零碎工作" });
  await loose.dblclick();
  assert.match(await text(), /临时协调/);
  assert.doesNotMatch(await text(), /项目答疑/);
  await loose.dblclick();
  assert.doesNotMatch(await text(), /项目答疑|临时协调|会议/);
  await page.getByRole("cell", { name: "零碎工作合计" }).dblclick();
  assert.equal(await page.locator("#review-records tbody tr").count(), 2);
  assert.doesNotMatch(await text(), /会议/);
  await exactCell(page, "项目内零碎工作").dblclick();
  assert.match(await text(), /项目答疑/);
  assert.doesNotMatch(await text(), /临时协调/);
});

test("直接双击工作项和经项目进入结果相同，保留同级项目行并允许切换", async () => {
  const nodes = [...data.nodes, { ...data.nodes[2], id: "q", name: "教材编写" },
    { ...data.nodes[3], id: "align", name: "工作对齐", parentId: "q" }];
  const records = [...data.records, ...["alpha", "align"].map(id =>
    ({ ...data.records[0], id, taskId: id, content: id + "明细" }))];
  await page.evaluate(input => window.dailyWorkStorage.saveState(input), { ...data, nodes, records });
  await page.reload();
  await page.click('[data-view="review"]');
  await page.selectOption("#review-level", "task");
  const results = page.locator("#review-results");
  const select = name => exactCell(results, name).dblclick();
  const initial = await results.innerText();
  await select("alpha");
  const direct = await results.innerText();
  assert.match(direct, /教材编写/);
  assert.match(direct, /alpha明细/);
  assert.doesNotMatch(direct, /工作对齐|beta/);
  await select("alpha");
  assert.equal(await results.innerText(), initial);
  await select("p");
  await select("alpha");
  assert.equal(await results.innerText(), direct);
  await select("教材编写");
  assert.match(await results.innerText(), /工作对齐/);
  assert.doesNotMatch(await results.innerText(), /alpha/);
  await page.keyboard.press("Escape");
  assert.equal(await results.innerText(), initial);
});

test("双击项目零碎行只筛选直属明细，切换和取消不改变范围、粒度及汇总", async () => {
  const child = { ...data.nodes[2], id: "q", name: "子项目", parentId: "p" };
  const tasks = ["p", "q"].map(parentId => ({ ...data.nodes.at(-1), id: "misc-" + parentId,
    parentId, taskType: "standing", systemRole: "misc", name: "零碎工作" }));
  const records = [...data.records, ...tasks.map(t => ({ ...data.records[0], id: t.id, taskId: t.id, content: "内容" + t.id }))];
  await page.evaluate(input => window.dailyWorkStorage.saveState(input), { ...data, nodes: [...data.nodes, child, ...tasks], records });
  await page.reload();
  await page.click('[data-view="review"]');
  const results = page.locator("#review-results");
  const detail = results.locator("#review-records tbody");
  const cell = name => exactCell(results, name).first();
  assert.equal(await results.getByRole("heading", { name: "项目内零碎工作" }).count(), 0);
  assert.equal(await page.locator("#review-level option").count(), 3);
  await page.selectOption("#review-level", "direction");
  assert.equal(await cell("p").count(), 0);
  await cell("d").dblclick();
  assert.equal(await detail.count(), 0);
  assert.ok(await page.isVisible("#review-chart"));
  assert.equal(await results.locator(".review-metrics + #review-trend + section .review-table").count(), 1);
  assert.equal(await results.getByRole("heading", { name: "时间分配" }).count(), 0);
  assert.equal(await cell("beta").count(), 0);
  await cell("p").dblclick();
  assert.equal(await detail.count(), 0);
  await cell("子项目").dblclick();
  await results.locator('[data-review-key="node:misc-q"]').dblclick();
  assert.equal(await results.locator('[data-review-key="node:misc-q"] + tr #review-records').count(), 1);
  assert.equal(await results.locator("#review-trend #review-chart").count(), 1);
  await page.click(".review-metrics");
  assert.match(await detail.innerText(), /内容misc-q/);
  await page.keyboard.press("Escape");
  assert.equal(await detail.count(), 0);
  await cell("未整理").dblclick();
  assert.equal(await cell("p").count(), 0);
  assert.equal(await detail.count(), 0);
  await cell("beta").dblclick();
  assert.match(await detail.innerText(), /会议/);
  await page.click("#review-clear");
  assert.equal(await detail.count(), 0);
  await page.selectOption("#review-level", "task");
  assert.match(await page.innerText("#review-trend"), /每日趋势 · 总投入/);
  await cell("beta").dblclick();
  assert.match(await detail.innerText(), /会议/);
  await page.click("#review-misc");
  assert.equal(await detail.count(), 0);
  assert.equal(await results.getByRole("heading", { name: "时间分配" }).count(), 0);
  const parent = exactCell(page, "d / p");
  const sub = exactCell(page, "d / p / 子项目");
  const summary = page.locator("#review-results table").first();
  const before = await summary.innerText();
  await parent.dblclick();
  assert.match(await page.innerText("#review-results"), /内容misc-p/);
  assert.doesNotMatch(await page.innerText("#review-results"), /内容misc-q|会议/);
  await sub.dblclick();
  assert.match(await page.innerText("#review-results"), /内容misc-q/);
  assert.doesNotMatch(await page.innerText("#review-results"), /内容misc-p/);
  assert.equal(await summary.innerText(), before);
  assert.equal(await page.inputValue("#review-level"), "task");
  await sub.dblclick();
  assert.doesNotMatch(await page.innerText("#review-results"), /内容misc/);
  await parent.dblclick();
  await page.click("#review-export");
  assert.doesNotMatch(await page.inputValue("#export-markdown"), /内容misc-q|会议/);
  await page.click("#close-export-modal");
  await parent.dblclick();
  assert.doesNotMatch(await page.innerText("#review-results"), /会议/);
  await page.click("#review-time");
  assert.doesNotMatch(await page.innerText("#review-results"), /会议/);
});

test("编辑中的记录拖动保存后直接换日不提示", async () => {
  await moveEditedRecord();
  await page.click('#date-nav [data-step="1"]');
  assert.equal(await page.isVisible("#message-dialog"), false);
  assert.notEqual(await page.inputValue("#timeline-date"), today);
});

test("拖动保存后再选回原工作项，换日仍需确认", async () => {
  await moveEditedRecord();
  await page.click('#timeline-tree-rows [data-task-id="beta"]');
  await page.click('#date-nav [data-step="1"]');
  assert.ok(await page.isVisible("#message-dialog"));
});

test("拖动只保存归属，不能吞掉未保存的备注", async () => {
  await moveEditedRecord("尚未保存");
  await page.click('#date-nav [data-step="1"]');
  await page.click('#message-dialog [value="cancel"]');
  assert.equal(await page.inputValue('#entry-form [name="note"]'), "尚未保存");
  assert.equal(JSON.parse(fs.readFileSync(file)).records[0].note, "");
});

test("编辑中手选第三个归属，拖动保存不覆盖该选择", async () => {
  await project.click();
  await block.click();
  await page.click('#timeline-tree-rows [data-task-id="task-temp"]');
  await block.dragTo(page.locator('#timeline-tree-rows [data-task-id="alpha"]'));
  await page.waitForFunction(() => state.records[0].taskId === "alpha");
  assert.equal(await page.inputValue('#entry-form [name="taskId"]'), "task-temp");
  await page.click('#date-nav [data-step="1"]');
  assert.ok(await page.isVisible("#message-dialog"));
});

async function hoverProject() {
  const task = page.locator('#timeline-tree-rows [data-task-id="alpha"]');
  await task.waitFor({ state: "hidden" });
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await block.dispatchEvent("dragstart", { dataTransfer: transfer });
  await project.dispatchEvent("dragover", { dataTransfer: transfer });
  await task.waitFor();
  await block.dispatchEvent("dragend", { dataTransfer: transfer });
  await transfer.dispose();
}

test("搜索时悬停展开项目，清空搜索后仍按原状态折叠", async () => {
  const search = page.locator("#timeline-tree-search");
  await search.fill("alpha");
  await project.click();
  await hoverProject();
  await search.fill("");
  assert.equal(await project.evaluate(el => el.parentElement.open), false);
  await hoverProject();
  await search.fill("alpha");
  await search.fill("");
  assert.equal(await project.evaluate(el => el.parentElement.open), true);
});

test("从池中完成进入今日完成，取消完成回到今日待办并持久化", async () => {
  await page.click('.nav-item[data-view="plan"]');
  await page.check('#plan-pool [data-node="beta"] input');
  await page.getByText("今日完成（1）").click();
  await page.uncheck('#plan-list [data-node="beta"] input');
  await page.waitForSelector("#plan-list .tree-completed", { state: "detached" });
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).plans[today], ["beta"]);
  assert.equal(await page.locator('#plan-list [data-node="beta"]').count(), 1);
});

test("项目归档保留今日完成和工时，取消归档不改变完成状态", async () => {
  await moveEditedRecord();
  await page.click('.nav-item[data-view="plan"]');
  await page.click('#plan-pool [data-node="alpha"] input');
  await page.locator('#plan-list .tree-completed [data-node="alpha"] input:checked').waitFor({ state: "attached" });
  const saved = JSON.parse(fs.readFileSync(file));
  const row = page.locator('#work-map [data-node="p"]');
  for (const action of ["归档", "取消归档"]) {
    await page.click('.nav-item[data-view="work-items"]');
    if (action === "取消归档") await page.locator("#work-map .tree-archive summary").click();
    await row.click({ button: "right" });
    await page.locator("#tree-menu").getByRole("button", { name: action, exact: true }).click();
    await page.locator('#work-map .tree-archive [data-node="p"]').waitFor({
      state: action === "归档" ? "attached" : "detached",
    });
    await page.click('.nav-item[data-view="plan"]');
    await page.getByText("今日完成（1）").click();
    const checkbox = page.getByRole("checkbox", { name: "取消完成：alpha" });
    assert.ok(await checkbox.isChecked());
    assert.equal(await checkbox.isDisabled(), action === "归档");
    if (action === "归档") assert.match(await checkbox.getAttribute("title"), /「p」取消归档/);
    const current = JSON.parse(fs.readFileSync(file));
    assert.deepEqual(current.records, saved.records);
    assert.deepEqual(current.plans, saved.plans);
    assert.deepEqual(current.nodes.find(n => n.id === "alpha"), saved.nodes.find(n => n.id === "alpha"));
  }
});

test("只剩系统零碎工作的项目：有记录时禁止删除，无记录时可连同系统项一起删除", async () => {
  for (const used of [true, false]) {
    const nodes = data.nodes.map(n => n.id !== "alpha" ? n :
      { ...n, name: "零碎工作", taskType: "standing", systemRole: "misc" });
    const records = used ? [{ ...data.records[0], taskId: "alpha" }] : [];
    await page.evaluate(input => window.dailyWorkStorage.saveState(input), { ...data, nodes, records });
    await page.reload();
    await page.click('.nav-item[data-view="work-items"]');
    await page.click('#work-map [data-node="p"]', { button: "right" });
    await page.locator("#tree-menu").getByText("删除").click();
    const dialog = page.locator("#message-dialog");
    await dialog.waitFor();
    assert.match(await dialog.innerText(), used ? /无法删除/ : /确认删除/);
    await dialog.locator('[value="ok"]').click();
    if (!used) await page.waitForSelector('#work-map [data-node="p"]', { state: "detached" });
    const saved = JSON.parse(fs.readFileSync(file));
    assert.deepEqual(saved.records, records);
    assert.deepEqual(saved.nodes.map(n => n.id), nodes.filter(n => used || !["p", "alpha"].includes(n.id)).map(n => n.id));
  }
});

test("首次录入引导与统计空白提示随数据切换，搜索无结果有反馈", async () => {
  await page.fill("#timeline-tree-search", "无匹配结果");
  await page.getByText(/没有匹配的工作项/).waitFor();
  await page.click('#date-nav [data-step="1"]');
  await page.getByText(/在下方直接记一笔/).waitFor();
  await page.click('.nav-item[data-view="review"]');
  await page.selectOption("#review-period", "day");
  const tomorrow = shiftDate(today, 1);
  assert.equal(await page.inputValue("#review-start"), tomorrow);
  assert.equal(await page.inputValue("#review-end"), tomorrow);
  await page.getByText("这段时间没有时间片").waitFor();
  await page.click('.nav-item[data-view="timeline"]');
  await page.click('#date-nav [data-step="0"]');
  await page.click('.nav-item[data-view="review"]');
  assert.equal(await page.inputValue("#review-start"), today);
  assert.equal(await page.inputValue("#review-end"), today);
  assert.ok(await page.isVisible(".review-table"));
  assert.match(await page.locator("[data-review-filter]").first().getAttribute("title"), /重新计算/);
});

test("多项目只在时间线内横向滚动，不遮挡工作树和保存按钮", async () => {
  const busy = structuredClone(data);
  for (let i = 0; i < 12; i++) {
    const id = "task-" + i;
    busy.nodes.push({ ...data.nodes[2], id: "p" + i, name: "项目" + i },
      { ...data.nodes[3], id, name: "准备评审材料" + i, parentId: "p" + i });
    busy.plans[today].push(id);
    busy.records.push({ ...data.records[0], id: "r" + i, taskId: id });
  }
  await page.evaluate(d => window.dailyWorkStorage.saveState(d), busy);
  await page.reload();
  await block.waitFor();
  const bounds = await page.evaluate(() => {
    const calendar = document.querySelector(".calendar-scroll");
    const save = document.querySelector("#entry-form [type=submit]");
    const tree = document.querySelector("#timeline-side-tree");
    calendar.scrollLeft = 200;
    return {
      left: calendar.scrollLeft, right: calendar.getBoundingClientRect().right,
      tree: tree.getBoundingClientRect().left, save: save.getBoundingClientRect().right,
    };
  });
  assert.ok(bounds.right <= bounds.tree, JSON.stringify(bounds));
  assert.ok(bounds.save <= bounds.tree);
  assert.ok(bounds.left > 0);
});

async function requestMerge() {
  await page.click('.nav-item[data-view="work-items"]');
  await page.locator('#work-map [data-node="beta"]').click({ button: "right" });
  await page.locator("#tree-menu").getByRole("button", { name: "合并到…" }).click();
  await page.selectOption("#merge-dialog select", "alpha");
  await page.click('#merge-dialog [value="ok"]');
  await page.locator("#message-dialog").waitFor();
}

test("合并只确认一次：取消保留编辑，确认后退出编辑并保留合并来源", async () => {
  await block.click();
  const note = page.locator('#entry-form [name="note"]');
  await note.fill("未保存的修改");
  await requestMerge();
  assert.match(await page.innerText("#message-dialog"), /放弃.*未保存/);
  await page.click('#message-dialog [value="cancel"]');
  await page.click('.nav-item[data-view="timeline"]');
  assert.equal(await note.inputValue(), "未保存的修改");
  assert.equal(JSON.parse(fs.readFileSync(file)).records[0].taskId, "beta");
  await requestMerge();
  await page.click('#message-dialog [value="ok"]');
  await page.locator('#work-map [data-node="beta"]').waitFor({ state: "detached" });
  await page.click('.nav-item[data-view="timeline"]');
  assert.equal(await page.innerText("#entry-title"), "新增时间片");
  assert.equal(await note.inputValue(), "");
  await block.click();
  assert.equal(await note.inputValue(), "beta");
});

test("调整今日计划保留新增草稿，完成无关工作项需确认，取消不改变完成状态", async () => {
  await page.click('#date-nav [data-step="-1"]');
  const date = await page.inputValue("#timeline-date");
  const content = page.locator('#entry-form [name="content"]');
  await content.fill("草稿");
  await page.click('.nav-item[data-view="plan"]');
  await page.click('#plan-pool [data-node="alpha"] [data-action="plan-add"]');
  const check = page.locator('#plan-list [data-node="alpha"] input');
  await check.click();
  await page.click('#message-dialog [value="cancel"]');
  await page.waitForSelector('#plan-list [data-node="alpha"] input:not(:checked)');
  assert.equal(await check.isChecked(), false);
  assert.equal(await content.inputValue(), "草稿");
  await check.click();
  await page.click('#message-dialog [value="ok"]');
  await page.getByText("今日完成（1）").waitFor();
  await page.click('.nav-item[data-view="timeline"]');
  assert.equal(await content.inputValue(), "");
  assert.equal(await page.inputValue("#timeline-date"), date);
});

test("仅修改已有时间片日期也需确认，取消后保留日期和编辑状态", async () => {
  await block.click();
  const date = page.locator('#entry-form [name="date"]');
  await date.fill("2020-01-03");
  await requestMerge();
  assert.match(await page.innerText("#message-dialog"), /放弃.*未保存/);
  await page.click('#message-dialog [value="cancel"]');
  await page.click('.nav-item[data-view="timeline"]');
  assert.equal(await date.inputValue(), "2020-01-03");
  assert.equal(await page.inputValue('#entry-form [name="recordId"]'), "r");
});

test("工作树右键合并未整理工作项并保存时间片归属", async () => {
  await requestMerge();
  await page.click('#message-dialog [value="ok"]');
  await page.locator('#work-map [data-node="beta"]').waitFor({ state: "detached" });
  const saved = JSON.parse(fs.readFileSync(file));
  const record = saved.records.find(r => r.id === "r");
  assert.equal(record.taskId, "alpha");
  assert.match(record.note, /beta/);
  assert.ok(!saved.nodes.some(node => node.id === "beta"));
});

test("项目行悬停显示新建按钮，直接新建的工作项归属该项目", async () => {
  await page.click('.nav-item[data-view="work-items"]');
  const row = page.locator('#work-map [data-node="p"]');
  await row.hover();
  const subproject = row.getByRole("button", { name: "新建子项目" });
  const task = row.getByRole("button", { name: "新建工作项" });
  assert.equal(await subproject.textContent(), "+子项目");
  assert.equal(await task.textContent(), "+工作项");
  assert.ok(await subproject.isVisible());
  assert.ok(await task.isVisible());
  await task.click();
  const dialog = page.locator("#task-dialog");
  await dialog.getByRole("textbox", { name: "名称" }).fill("新建的工作项");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await page.waitForFunction(() => state.nodes.some(node =>
    node.name === "新建的工作项" && node.kind === "task" && node.parentId === "p"));
});

test("项目右键可添加系统零碎工作，已有时隐藏入口", async () => {
  await page.click('.nav-item[data-view="work-items"]');
  const row = page.locator('#work-map [data-node="p"]');
  const addMisc = page.locator("#tree-menu").getByRole("button", { name: "添加零碎工作" });
  await row.click({ button: "right" });
  await addMisc.click();
  await page.waitForFunction(() => state.nodes.some(node =>
    node.kind === "task" && node.parentId === "p" && node.systemRole === "misc"));
  await row.click({ button: "right" });
  assert.equal(await addMisc.count(), 0);
});

test("工作项右键移回未整理后保留时间片归属", async () => {
  await page.click('.nav-item[data-view="work-items"]');
  const task = page.locator('#work-map [data-node="beta"]');
  const row = page.locator('#work-map [data-node="p"]');
  await task.dragTo(row);
  await page.waitForFunction(() => state.nodes.find(node => node.id === "beta").parentId === "p");
  const toggle = row.locator(".tree-toggle");
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await task.click({ button: "right" });
  await page.locator("#tree-menu").getByRole("button", { name: "移回未整理" }).click();
  await page.waitForFunction(() => state.nodes.find(node => node.id === "beta").parentId === null);
  const saved = JSON.parse(fs.readFileSync(file));
  assert.equal(saved.nodes.find(node => node.id === "beta").parentId, null);
  assert.equal(saved.records.find(record => record.id === "r").taskId, "beta");
});

test("项目拖入另一个项目后可搜索录入，统计聚合子项目工时", async () => {
  const nodes = [...data.nodes, { ...data.nodes[2], id: "child", name: "子项目" }];
  await page.evaluate(nodes => window.dailyWorkStorage.saveState({ nodes }), nodes);
  await page.reload();
  await page.waitForSelector(".app-shell:not([inert])");
  await page.click('.nav-item[data-view="work-items"]');
  const child = page.locator('#work-map [data-node="child"]');
  await child.dragTo(page.locator('#work-map [data-node="p"]'));
  await page.waitForFunction(() => state.nodes.find(node => node.id === "child").parentId === "p");
  await page.click('.nav-item[data-view="timeline"]');
  const picker = page.locator("#entry-picker").getByRole("combobox", { name: "搜索项目或工作项" });
  await picker.fill("子项目");
  assert.equal(await page.locator('#entry-picker [role="option"] mark').textContent(), "子项目");
  await picker.press("ArrowDown");
  await picker.press("Enter");
  await page.fill('#entry-form [name="start"]', "10:00");
  await page.fill('#entry-form [name="end"]', "11:00");
  await page.fill('#entry-form [name="content"]', "子项目工时");
  await page.click('#entry-form [type="submit"]');
  await page.locator('.calendar-project[data-project="p"]').getByText(/子项目工时/).waitFor();
  await page.click('.nav-item[data-view="review"]');
  const parent = page.locator(".review-table tbody tr").filter({
    has: page.getByRole("checkbox", { name: "p", exact: true }),
  });
  assert.equal(await parent.locator("td").nth(1).textContent(), "1h");
  const nested = page.getByRole("checkbox", { name: "子项目", exact: true });
  await nested.uncheck();
  assert.equal(await parent.locator("td").nth(1).textContent(), "0min");
  assert.ok(await nested.locator("xpath=ancestor::tr").evaluate(row => row.classList.contains("review-excluded")));
  await page.click("#review-rhythm");
  assert.ok(await page.isEnabled("#review-export"));
  await page.click("#review-time");
  assert.equal(await nested.isChecked(), false);
  await nested.check();
  assert.equal(await parent.locator("td").nth(1).textContent(), "1h");
});

test("项目下的工作项拖到未整理列空白处即移回未整理", async () => {
  await page.click('.nav-item[data-view="work-items"]');
  const task = page.locator('#work-map [data-node="beta"]');
  await task.dragTo(page.locator('#work-map [data-node="p"]'));
  await page.waitForFunction(() => state.nodes.find(node => node.id === "beta").parentId === "p");
  const toggle = page.locator('#work-map [data-node="p"] .tree-toggle');
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  const column = page.locator("#work-map .tree-floating-column");
  const box = await column.boundingBox();
  await task.dragTo(column, { targetPosition: { x: box.width / 2, y: box.height - 10 } });
  await page.waitForFunction(() => state.nodes.find(node => node.id === "beta").parentId === null);
});

test("新增今天的时间片点进表单时结束时间改为现在，手改、补记和编辑不覆盖", async () => {
  const fields = page.locator("#entry-form");
  const end = '#entry-form [name="end"]';
  const now = () => page.evaluate(() => [0, 60000].map(offset => DailyTime.clockTime(new Date(Date.now() + offset))));
  await page.evaluate(() => { document.querySelector('#entry-form [name="start"]').value = "00:00"; });
  const before = await now();
  await fields.locator('[name="content"]').click();
  assert.ok([...before, ...(await now())].includes(await page.inputValue(end)));
  const auto = await page.inputValue(end);
  await page.fill(end, "23:59");
  await page.fill(end, auto);
  await page.evaluate(() => { entryBaseline.end = "00:01"; document.querySelector('#entry-form [name="end"]').value = "00:01"; });
  await fields.locator('[name="note"]').click();
  assert.equal(await page.inputValue(end), "00:01");
  await page.evaluate(() => { resetEntryForm("00:00"); });
  await page.click("#entry-next-day");
  assert.equal(await page.inputValue(end), "10:45");
  assert.equal(await page.getAttribute("#entry-next-day", "aria-pressed"), "true");
  await page.evaluate(() => { resetEntryForm("00:00"); document.querySelector("#entry-form").elements.date.value = "2020-01-01"; });
  await fields.locator('[name="content"]').click();
  assert.equal(await page.inputValue(end), "10:45");
  await block.click();
  await fields.locator('[name="content"]').click();
  assert.equal(await page.inputValue(end), "10:00");
  // 键盘进入结束时间时自动填入的时间保持全选，直接输入即替换。
  await page.evaluate(() => { resetEntryForm("00:00"); });
  await page.focus(end);
  await page.keyboard.type("23:58");
  assert.equal(await page.inputValue(end), "23:58");
});
