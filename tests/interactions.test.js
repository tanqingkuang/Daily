const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { _electron } = require("playwright");
const { TEMP_TASK } = require("../migrate");
const { todayString } = require("../core/time");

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
  await page.click('.nav-item[data-view="stats"]');
  await page.locator("#stats-empty").waitFor();
  assert.equal(await page.isVisible(".stats-grid"), false);
  await page.click('.nav-item[data-view="timeline"]');
  await page.click('#date-nav [data-step="0"]');
  await page.click('.nav-item[data-view="stats"]');
  assert.ok(await page.isVisible(".stats-grid"));
  assert.equal(await page.isVisible("#stats-empty"), false);
  assert.match(await page.locator("[data-stats-filter]").first().getAttribute("title"), /重新计算/);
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
  await page.click('.nav-item[data-view="stats"]');
  const parent = page.locator("#stats-work-table tr").filter({
    has: page.getByRole("checkbox", { name: "p", exact: true }),
  });
  assert.equal(await parent.locator("td").nth(1).textContent(), "1.0h");
  const nested = page.getByRole("checkbox", { name: "子项目", exact: true });
  await nested.uncheck();
  assert.equal(await parent.locator("td").nth(1).textContent(), "0m");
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
