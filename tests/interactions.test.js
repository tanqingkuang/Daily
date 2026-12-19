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
  schemaVersion: 2, plans: { [today]: [] },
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
