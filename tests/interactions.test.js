const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { _electron } = require("playwright");
const entryPoint = require("./electron-entry");
const { TEMP_TASK } = require("../migrate");
const { todayString, shiftDate } = require("../core/time");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daily-interactions-"));
const file = path.join(dir, "fixture.json");
const today = todayString();
const data = {
  schemaVersion: 4, growth: { nodes: [], edges: [] }, plans: { [today]: [] },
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
    args: ["--user-data-dir=" + path.join(dir, "profile"), ...entryPoint],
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

test("首尾相接的短记录上下排列，时间重叠才并排", async () => {
  const record = (id, start, end, taskId = "alpha") => ({ ...data.records[0], id, start, end, taskId, content: id });
  const records = [data.records[0],
    record("a", "16:46", "17:11"), record("b", "17:11", "17:22"), record("c", "17:22", "17:28"), record("d", "17:28", "18:08"),
    record("other", "17:28", "17:50", "beta"),
    record("e", "18:08", "18:10"), record("f", "18:09", "18:40"), record("g", "18:10", "18:12"), record("h", "18:12", "18:40")];
  await page.evaluate(input => window.dailyWorkStorage.saveState(input), { ...data, records });
  await page.reload();
  await page.click('.nav-item[data-view="timeline"]');
  await block.waitFor();
  const boxes = await page.locator("#timeline-list [data-record-id]").evaluateAll(items => Object.fromEntries(items.map(item => {
    const { left, right, top, bottom } = item.getBoundingClientRect();
    return [item.dataset.recordId, { left, right, top, bottom, width: parseFloat(item.style.width) }];
  })));
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.1, `${a} ≈ ${b}`);
  for (const id of ["a", "b", "c", "d"]) assert.equal(boxes[id].width, 100);
  for (const [upper, lower] of ["ab", "bc", "cd", "de", "eg", "gh"]) {
    assert.ok(boxes[upper].bottom <= boxes[lower].top + 0.1, `${upper} 应在 ${lower} 上方`);
  }
  // 各项目共用时间轴，同一时刻在不同列对齐。
  near(boxes.other.top, boxes.d.top);
  near(boxes.f.bottom, boxes.h.bottom);
  for (const id of ["e", "f", "g", "h"]) assert.equal(boxes[id].width, 50);
  near(boxes.e.right, boxes.f.left);
  near(boxes.g.left, boxes.e.left);
});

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

async function seedSlices(taskIds, nodes = data.nodes) {
  const records = taskIds.map((taskId, i) => ({ ...data.records[0], id: "slice" + i, taskId }));
  await page.evaluate(changes => window.dailyWorkStorage.saveState(changes), { nodes, records });
}

async function saveDesk(desk) {
  await desk.getByRole("button", { name: "保存", exact: true }).click();
  await desk.getByText("已保存", { exact: true }).waitFor();
}

test("复盘回归：无片工作项新增首片后，仍可追溯并单独撤销原关联", async () => {
  await seedSlices(["other"], [...data.nodes, { ...data.nodes[3], id: "other", name: "其他任务" }]);
  const desk = await openDesk();
  await desk.locator("summary").filter({hasText:"alpha"}).locator("input").check();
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
  assert.equal(await desk.locator("details").filter({hasText:"alpha"}).locator(".record").count(), 1);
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
  await seedSlices(["alpha"]);
  const desk = await openDesk();
  await desk.getByText("完成复盘").click();
  await page.waitForSelector("#message-dialog[open]");
  await focusTomorrow();
  await page.click("#message-dialog [value=ok]");
  await desk.getByText("暂无待复盘项目").waitFor({ timeout: 1500 });
  await openDesk();
  assert.match(await desk.innerText(), /暂无待复盘项目/);
});

test("复盘回归：删除唯一时间片后隐藏，补记后可清除失效标记", async () => {
  const records = [{ ...data.records[0], taskId: "alpha" }];
  await page.evaluate(records => window.dailyWorkStorage.saveState({ records }), records);
  const desk = await openDesk();
  await desk.locator("summary input").check();
  await desk.getByText("忽略", { exact: true }).click();
  await saveDesk(desk);
  await page.evaluate(() => window.dailyWorkStorage.saveState({ records: [] }));
  await openDesk();
  assert.match(await desk.innerText(), /暂无待复盘项目/);
  await seedSlices(["alpha"], readFile().nodes);
  await openDesk();
  await saveDesk(desk);
  assert.equal(JSON.parse(fs.readFileSync(file)).nodes.find(n => n.id === "p").review, undefined);
});

test("复盘回归：跨日刷新保留节点编辑及勾选", async () => {
  await seedSlices(["alpha"]);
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

test("选择项目：长列表首尾都能关闭，切换已复盘后仍可关闭，保留草稿", async () => {
  const nodes = [...data.nodes];
  for (let i = 0; i < 40; i++) {
    nodes.push({ ...data.nodes[2], id: "p" + i, name: "项目" + i },
      { ...data.nodes[3], id: "t" + i, parentId: "p" + i });
  }
  await seedSlices(nodes.filter(n => n.kind === "task" && n.parentId).map(n => n.id), nodes);
  const desk = await openDesk();
  const trigger = desk.locator(".project");
  const projectName = await trigger.innerText();
  await desk.getByLabel("初衷").fill("保留草稿");
  const dialog = desk.locator("dialog");
  const close = dialog.getByRole("button", { name: "关闭", exact: true });
  const cancel = dialog.getByRole("button", { name: "取消", exact: true });
  await trigger.click();
  assert.equal(await cancel.count(), 0);
  assert.ok(await close.isVisible());
  const top = (await close.boundingBox()).y;
  const active = dialog.locator('[aria-current="true"]');
  assert.equal(await active.count(), 1);
  const other = dialog.locator(".choose:not([aria-current=true])").first();
  const background = row => row.evaluate(el => getComputedStyle(el).backgroundColor);
  await close.hover();
  const normal = await background(other);
  await other.hover();
  assert.equal(new Set([normal, await background(active), await background(other)]).size, 3);
  assert.match(await active.innerText(), /当前/);
  await dialog.locator(".choose").last().scrollIntoViewIfNeeded();
  assert.equal((await close.boundingBox()).y, top);
  await close.click();
  await trigger.click();
  await dialog.getByText("查看已复盘").click();
  assert.equal(await cancel.count(), 0);
  await close.click();
  await trigger.click();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await trigger.innerText(), projectName);
  assert.equal(await desk.getByLabel("初衷").inputValue(), "保留草稿");
});

test("选择项目：待复盘和已复盘按工作树排序，子项目紧随父项目", async () => {
  const done = { review: { aim: "", gain: "", done: true, marks: [] } };
  const project = (id, parentId, order, extra) => ({ ...data.nodes[2], id, name: id, parentId, order, ...extra });
  const nodes = [...data.nodes, project("last", "d", 4, done), project("next", "d", 3),
    project("sub", "p", 1), project("past", "d", 2, done),
    { ...data.nodes[1], name: "first", id: "first", order: 0 }, project("start", "first", 1),
    ...["next","sub","start","past","last"].map(parentId => ({ ...data.nodes[3], id: "task-" + parentId, parentId }))];
  await seedSlices(["next","sub","start","past","last"].map(id => "task-" + id), nodes);
  const desk = await openDesk();
  const trigger = desk.locator(".project");
  const names = desk.locator("dialog .choose b.grow");
  await trigger.click();
  assert.deepEqual(await names.allTextContents(), ["first / start", "d / p", "d / p / sub", "d / next"]);
  await names.nth(2).click();
  assert.match(await trigger.innerText(), /d \/ p \/ sub/);
  await trigger.click();
  await desk.getByText("查看已复盘").click();
  assert.deepEqual(await names.allTextContents(), ["d / past", "d / last"]);
  await page.keyboard.press("Escape");
});

test("选择项目：无时间片的项目不显示，有旧内容也不删除", async () => {
  const empty = { ...data.nodes[2], id: "empty", name: "空项目", order: 0 };
  const saved = { ...empty, id: "saved", name: "已写初衷", order: 2,
    review: { aim: "已记录", gain: "", marks: [], done: false } };
  await page.evaluate(nodes => {
    localStorage.setItem("daily-project-review", "empty");
    return window.dailyWorkStorage.saveState({ nodes });
  }, [...data.nodes, empty, saved]);
  const desk = await openDesk();
  assert.match(await desk.innerText(), /暂无待复盘项目/);
  assert.equal(readFile().nodes.find(n => n.id === "saved").review.aim, "已记录");
  await seedSlices(["alpha"], readFile().nodes);
  await openDesk();
  await desk.locator(".project").click();
  assert.deepEqual(await desk.locator("dialog .choose b.grow").allTextContents(), ["d / p"]);
  await page.keyboard.press("Escape");
  await seedSlices([], [data.nodes[0], data.nodes[1], empty, data.nodes[4]]);
  await openDesk();
  await desk.getByText("暂无待复盘项目").waitFor();
});

test("检视回归 P2-03：隐藏草稿不锁死空项目，取消后仍可选择删除", async () => {
  await seedSlices(["alpha"]);
  const desk = await openDesk();
  await desk.getByLabel("初衷").fill("草稿");
  await page.evaluate(() => saveChanges({records:[],nodes:state.nodes.filter(n=>n.id!=="alpha")}));
  const remove = () => page.evaluate(() => { window.removal = deleteTreeNode(work.getNode("p")); });
  const dialog = page.locator("#message-dialog");
  await remove();
  assert.match(await dialog.innerText(),/草稿/);
  await dialog.locator("[value=cancel]").click();
  await page.evaluate(()=>window.removal);
  await remove();
  assert.match(await dialog.innerText(),/草稿/);
  await dialog.locator("[value=ok]").click();
  await page.evaluate(()=>window.removal);
  await page.waitForFunction(()=>!state.nodes.some(n=>n.id==="p"));
});

async function isolatedDesktop(t,auto=false,fixture=data) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"daily-audit-"));
  fs.mkdirSync(path.join(root,"Data"));
  if (auto) fs.writeFileSync(path.join(root,"Data","config.json"),JSON.stringify({startup:"full"}));
  else fs.writeFileSync(path.join(root,"daily-data.json"),JSON.stringify(fixture));
  const instance=await _electron.launch({args:["--user-data-dir="+path.join(root,"profile"),...entryPoint,...(auto?["--autostart"]:[])],
    env:{...process.env,DATA_FILE:"",PORTABLE_EXECUTABLE_DIR:root,WINDOW_STATE_FILE:path.join(root,"device.json")}});
  t.after(async()=>{await instance.close();fs.rmSync(root,{recursive:true,force:true});});
  const win=await instance.firstWindow();
  win.setDefaultTimeout(4000);
  if (!auto) await win.waitForSelector("#message-dialog[open]");
  return {instance,root,win};
}

test("升级检视：共享 full 偏好优先于开机小球",async t=>{
  const {win}=await isolatedDesktop(t,true);
  assert.ok(!win.url().includes("mode=mini"));
  await win.waitForSelector(".app-shell:not([inert])");
});

test("升级检视：配置创建失败不能把已提交的迁移报为失败",async t=>{
  const {win,instance,root}=await isolatedDesktop(t);
  await instance.evaluate(()=>{
    const fs=process.getBuiltinModule("fs/promises"),write=fs.writeFile;
    fs.writeFile=async(file,...args)=>{
      if (String(file).endsWith("config.json")) throw Object.assign(Error("denied"),{code:"EACCES"});
      return write(file,...args);
    };
  });
  await win.click("#message-dialog [value=ok]");
  await win.waitForSelector(".app-shell:not([inert]), #retry-load:visible");
  assert.ok(fs.existsSync(path.join(root,"Data","manifest.json")));
  assert.ok(await win.locator(".app-shell:not([inert])").isVisible());
});

test("升级检视：撤销补录或跨日重做不能删除历史记录",async t=>{
  const {win,instance}=await isolatedDesktop(t);
  await win.click("#message-dialog [value=ok]");
  await win.waitForSelector(".app-shell:not([inert])");
  const save=records=>win.evaluate(records=>dailyWorkStorage.saveState({records}),records);
  const move=d=>win.evaluate(d=>dailyWorkStorage.move(d),d);
  await save([...data.records,{...data.records[0],id:"past",date:shiftDate(today,-1)}]);
  await assert.rejects(move("undo"),/历史时间片/);
  await save([{...data.records[0],id:"past",date:shiftDate(today,-1)}]);
  await move("undo");
  await instance.evaluate(()=>{
    const Original=Date;
    global.Date=class extends Original { constructor(...args){super(...args);if(!args.length)this.setDate(this.getDate()+1);} };
  });
  await assert.rejects(move("redo"),/历史时间片/);
});

test("桌面分片：确认后备份旧文件、分离复盘和配置、重启及跨季撤销",async t=>{
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"daily-portable-"));
  const legacy = path.join(root,"daily-data.json");
  const fixture = structuredClone(data);
  fixture.nodes.find(n=>n.id==="p").review={aim:"保留初衷",gain:"",done:false,marks:[]};
  fixture.records[0].date="2025-03-31";
  const source = JSON.stringify(fixture);
  fs.writeFileSync(legacy,source);
  const launch = () => _electron.launch({args:["--user-data-dir="+path.join(root,"profile"),...entryPoint],
    env:{...process.env,DATA_FILE:"",PORTABLE_EXECUTABLE_DIR:root,WINDOW_STATE_FILE:path.join(root,"local","device-config.json")}});
  const json = name=>JSON.parse(fs.readFileSync(path.join(root,"Data",name)));
  let instance = await launch();
  t.after(async()=>{await instance.close();fs.rmSync(root,{recursive:true,force:true});});
  let win = await instance.firstWindow();
  win.setDefaultTimeout(3000);
  await win.locator("#message-dialog").getByText(/Data/).waitFor();
  assert.equal(fs.readFileSync(legacy,"utf8"),source);
  assert.ok(!fs.existsSync(path.join(root,"Data","manifest.json")));
  await win.click("#message-dialog [value=ok]");
  await win.waitForSelector(".app-shell:not([inert])");
  const backups = path.join(root,"Data","Backups","migration");
  assert.equal(fs.readFileSync(path.join(backups,fs.readdirSync(backups)[0]),"utf8"),source);
  assert.ok(json("work-tree.json").nodes.every(n=>!n.review));
  assert.equal(json("review.json").projects[0][1].aim,"保留初衷");
  assert.equal(json("Records/2025-Q1.json").records[0].id,"r");
  assert.equal(json("config.json").planSort,"priority");
  await win.click('[data-view="timeline"]');
  await win.click("#timeline-tree-toggle");
  await win.click('[data-view="plan"]');
  await win.click('[data-plan-sort="deadline"]');
  await win.evaluate(()=>window.dailyWorkStorage.loadState());
  assert.deepEqual(json("config.json"),{planSort:"deadline",startup:"last"});
  const device = JSON.parse(fs.readFileSync(path.join(root,"local","device-config.json")));
  assert.equal(JSON.parse(device.layout["daily-timeline-sidetree"]).open,false);
  await win.evaluate(records=>window.dailyWorkStorage.saveState({records}),[{...fixture.records[0],date:"2025-04-01"}]);
  assert.equal(json("Records/2025-Q2.json").records[0].id,"r");
  await win.evaluate(()=>window.dailyWorkStorage.move("undo"));
  assert.equal(json("Records/2025-Q1.json").records[0].id,"r");
  await win.evaluate(()=>window.dailyWorkStorage.move("redo"));
  assert.equal(json("Records/2025-Q2.json").records[0].id,"r");
  await win.evaluate(()=>window.dailyWorkStorage.move("undo"));
  await assert.rejects(win.evaluate(()=>window.dailyWorkStorage.saveState({records:[]})));
  await instance.close();
  instance = await launch();
  win = await instance.firstWindow();
  await win.waitForSelector(".app-shell:not([inert])",{timeout:4000});
  assert.equal(await win.evaluate(()=>state.records[0].date),"2025-03-31");
  assert.equal(await win.evaluate(()=>state.nodes.find(n=>n.id==="p").review.aim),"保留初衷");
  assert.equal(fs.readFileSync(legacy,"utf8"),source);
  await instance.close();
  fs.renameSync(path.join(root,"Data"),path.join(root,"waiting"));
  instance = await launch();
  win = await instance.firstWindow();
  await win.waitForSelector("#retry-load",{timeout:3000});
  assert.equal(fs.existsSync(path.join(root,"Data")),false);
  assert.equal(await win.locator("#message-dialog").isVisible(),false);
});

test("编辑时间片跨过午夜后保留草稿并禁用删除",async()=>{
  await page.locator('[data-action="edit-record"]').first().click();
  const content=page.locator('#entry-form [name=content]');
  await content.fill("未保存的说明");
  assert.ok(await page.locator("#entry-delete").isEnabled());
  await focusTomorrow();
  assert.equal(await content.inputValue(),"未保存的说明");
  assert.ok(await page.locator("#entry-delete").isDisabled());
});

test("历史时间片允许编辑但不允许删除", async () => {
  const date = shiftDate(today,-1);
  await page.evaluate(records=>window.dailyWorkStorage.saveState({records}),[{...data.records[0],date}]);
  await page.reload();
  await page.click('[data-view="timeline"]');
  await page.click('[data-step="-1"]');
  await page.locator('[data-action="edit-record"]').first().click();
  assert.ok(await page.locator("#entry-delete").isDisabled());
  assert.ok(await page.locator('#entry-form [name=content]').isEditable());
});

test("项目复盘：最后一条时间片移走后隐藏项目，撤销可找回草稿", async () => {
  await seedSlices(["alpha"]);
  const desk = await openDesk();
  await desk.getByLabel("初衷").fill("研究思路");
  await page.evaluate(() => saveChanges({ records: [] }));
  await page.click("#review-growth");
  await page.click("#review-project");
  await desk.getByText("暂无待复盘项目").waitFor();
  await page.keyboard.press(modifier + "+z");
  await desk.getByLabel("初衷").waitFor({timeout:1500});
  assert.equal(await desk.getByLabel("初衷").inputValue(), "研究思路");
});

test("复盘回归：切换长项目不继承前一项目的滚动位置", async () => {
  const nodes = [...data.nodes, { ...data.nodes[2], id: "q", name: "另一个项目" }];
  for (const parentId of ["p", "q"]) {
    for (let i = 0; i < 50; i++) nodes.push({ ...data.nodes[3], id: parentId+i, parentId });
  }
  await seedSlices(["alpha", "q0"], nodes);
  const desk = await openDesk();
  const list = desk.locator(".list");
  assert.ok(await list.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; }));
  await desk.locator(".project").click();
  await desk.locator("dialog").getByText(/另一个项目/).click();
  assert.equal(await list.evaluate(el => el.scrollTop), 0);
});

test("复盘回归：空白保存不创建复盘，清空最后一段文字可回到未复盘", async () => {
  await seedSlices(["alpha"]);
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
  assert.match(await desk.innerText(), /待总结/);
  await click("保存");
  await desk.getByText("已保存",{exact:true}).waitFor();
  assert.match(await desk.innerText(), /待总结/);
  await desk.locator(".project").click();
  assert.match(await desk.locator("dialog .choose").innerText(), /待总结/);
  await page.keyboard.press("Escape");
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).records,records);
  await page.evaluate(records => window.dailyWorkStorage.saveState({ records }),
    [...records,{ ...records[0],id:"four",content:"新增" }]);
  await openDesk();
  assert.equal(await desk.getByLabel("初衷").inputValue(),"验证假设");
  assert.match(await desk.innerText(),/结论 <1>/);
  assert.match(await desk.locator(".stats").innerText(),/3\/4/);
  assert.match(await desk.innerText(), /复盘中/);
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

const readFile = () => JSON.parse(fs.readFileSync(file));
async function openGrowth() {
  await page.reload();
  await page.click('[data-view="review"]');
  await page.click("#review-growth");
  return page.locator("#growth-desk");
}

test("一条记录可关联多个节点，处理过的靠搜索或全部记录找回，忽略不清掉已有关联", async () => {
  const records = ["一", "二"].map(id => ({ ...data.records[0], id, taskId: "alpha", content: "记录" + id }));
  await page.evaluate(records => window.dailyWorkStorage.saveState({ records }), records);
  const desk = await openDesk();
  const add = async title => {
    await desk.getByText("新建成长节点").click();
    await desk.getByLabel("标题").fill(title);
    await desk.getByText("确定").click();
  };
  const rows = desk.locator(".record");
  await rows.first().locator("input").check();
  await add("甲结论");
  await add("乙结论");
  assert.equal(await rows.count(), 1);
  const search = desk.getByLabel("搜索工作记录");
  await search.pressSequentially("记录一");
  assert.equal(await search.evaluate(el => el === document.activeElement), true);
  assert.equal(await rows.count(), 1);
  await rows.first().dragTo(desk.locator("article").nth(1));
  await search.fill("没有这条");
  await desk.getByText("没有符合条件的记录").waitFor();
  await search.fill("");
  assert.equal(await rows.count(), 1);
  assert.match(await rows.innerText(), /记录二/);
  await desk.getByLabel("处理状态").selectOption({ label: "全部记录" });
  assert.match(await rows.first().innerText(), /已关联 2/);
  await rows.first().locator("input").check();
  await rows.nth(1).locator("input").check();
  await desk.getByText("忽略", { exact: true }).click();
  await saveDesk(desk);
  const { nodes, growth } = readFile();
  assert.deepEqual(nodes.find(n => n.id === "p").review.marks,
    [["record:一", growth.nodes.map(n => n.id)], ["record:二", []]]);
  assert.deepEqual(growth.nodes.map(n => [n.title, n.projectId]), [["甲结论", "p"], ["乙结论", "p"]]);
});

test("复盘标签：跨项目多选、直接输入、草稿复用，保存后两边可编辑", async () => {
  await seedSlices(["alpha"]);
  await seedGrowth([["a", "独立结果", { tags: ["标定", "验证"] }], ["b", "另一结果", { tags: ["验证"] }]]);
  const desk = await openDesk();
  const dialog = page.locator("dialog[open]");
  const tags = dialog.getByLabel("标签", { exact: true });
  const pick = name => dialog.getByRole("button", { name, exact: true });
  await button(desk, "新建成长节点").click();
  await dialog.getByLabel("标题").fill("阶段结论");
  await tags.fill("预研");
  assert.equal(await pick("验证").count(), 1);
  await pick("标定").click();
  await pick("验证").click();
  assert.equal(await pick("验证").getAttribute("aria-pressed"), "true");
  await pick("标定").click();
  await pick("确定").click();
  await button(desk, "新建成长节点").click();
  await pick("预研").click();
  await pick("取消").click();
  assert.equal(readFile().growth.nodes.length, 2);
  await saveDesk(desk);
  assert.deepEqual(readFile().growth.nodes.at(-1).tags, ["预研", "验证"]);
  await page.click("#review-growth");
  const growth = page.locator("#growth-desk");
  await button(growth, "新建成长节点").click();
  await dialog.getByLabel("标题").fill("新认识");
  await pick("预研").click();
  await tags.fill((await tags.inputValue()) + "，新方向、预研");
  await pick("确定").click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(readFile().growth.nodes.at(-1).tags, ["预研", "新方向"]);
  await page.click("#review-project");
  await desk.getByTitle("编辑节点").click();
  assert.equal(await pick("验证").getAttribute("aria-pressed"), "true");
  await pick("新方向").click();
  await pick("确定").click();
  await saveDesk(desk);
  assert.deepEqual(readFile().growth.nodes.find(n => n.title === "阶段结论").tags, ["预研", "验证", "新方向"]);
});

test("成长复盘：新建、查找、标记解决，项目复盘的旧草稿不覆盖这里的修改", async () => {
  await seedSlices(["alpha"]);
  const node = { id: "g", type: "问题", title: "为何漂移", body: "", tags: ["标定"], projectId: "p", formed: "", solved: false };
  await page.evaluate(nodes => window.dailyWorkStorage.saveState({ growth: { nodes, edges: [] } }),
    [node, { ...node, id: "h", title: "别处改过", tags: [] }]);
  const desk = await openDesk();
  await desk.locator("article").first().getByTitle("编辑节点").click();
  await desk.getByLabel("描述").fill("项目里补充");
  await desk.getByText("确定").click();
  await page.click("#review-growth");
  const growth = page.locator("#growth-desk");
  await button(growth, "列表").click();
  const cards = growth.locator("article");
  await growth.getByRole("button", { name: "新建成长节点" }).click();
  await growth.getByLabel("标题").fill("方法 <b>边界</b>");
  await growth.locator("dialog").getByRole("textbox", { name: "标签", exact: true }).fill("验证、方法，验证");
  await growth.getByLabel("形成时间").fill("2026q4");
  await growth.getByText("确定").click();
  await growth.locator("dialog").waitFor({ state: "hidden" });
  assert.deepEqual((({ id, ...rest }) => rest)(readFile().growth.nodes[2]), { type: "结果", title: "方法 <b>边界</b>", body: "",
    tags: ["验证", "方法"], projectId: null, formed: "2026Q4" });
  await cards.filter({ hasText: "别处改过" }).getByText("标记已解决").click();
  await cards.filter({ hasText: "别处改过" }).getByText("重新打开").waitFor();
  assert.equal(readFile().growth.nodes[1].solved, true);
  const range = growth.getByLabel("节点范围");
  await range.selectOption({ label: "未解决" });
  assert.deepEqual(await cards.count(), 1);
  assert.match(await cards.innerText(), /为何漂移/);
  await range.selectOption({ label: "全部" });
  await growth.getByLabel("搜索成长节点").pressSequentially("边界 2026");
  assert.equal(await cards.count(), 1);
  assert.match(await cards.innerText(), /不属于任何项目/);
  await page.click("#review-project");
  await saveDesk(desk);
  const nodes = readFile().growth.nodes;
  assert.equal(nodes[0].body, "项目里补充");
  assert.equal(nodes[1].solved, true);
  assert.equal(nodes.length, 3);
  await openGrowth();
  await button(growth, "列表").click();
  assert.equal(await cards.count(), 3);
});

test("成长复盘：两处改了同一个节点时先确认，来源项目不能直接删除，依据可回看", async () => {
  const node = { id: "g", type: "结果", title: "结论", body: "", tags: [], projectId: "p", formed: "" };
  await page.evaluate(({ node, nodes, records }) => window.dailyWorkStorage.saveState({ nodes, records, growth: { nodes: [node], edges: [] } }),
    { node, records: [{ ...data.records[0], taskId: "alpha" }], nodes: data.nodes.map(n => n.id === "p" ?
      { ...n, review: { aim: "", gain: "", done: false, marks: [["record:r", ["g"]]] } } : n) });
  const growth = await openGrowth();
  await button(growth, "列表").click();
  assert.match(await growth.locator("article").innerText(), /依据 1/);
  await growth.locator("article button").first().click();
  assert.match(await growth.locator("aside").innerText(), /会议/);
  await page.click("#review-project");
  const desk = page.locator("#project-desk");
  await desk.getByTitle("编辑节点").click();
  await desk.getByLabel("标题").fill("草稿标题");
  await desk.getByText("确定").click();
  await page.click("#review-growth");
  await growth.getByRole("button", { name: "编辑", exact: true }).click();
  await growth.getByLabel("标题").fill("新标题");
  await growth.getByText("确定").click();
  await growth.locator("dialog").waitFor({ state: "hidden" });
  await page.click("#review-project");
  await desk.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText(/已在其他位置更新/).waitFor();
  await page.click("#message-dialog [value=cancel]");
  assert.equal(readFile().growth.nodes[0].title, "新标题");
  await page.evaluate(() => { void deleteTreeNode({ ...state.nodes.find(n => n.id === "p"), review: undefined }); });
  await page.getByText(/成长节点，请归档保留/).waitFor();
  await page.click("#message-dialog [value=ok]");
});

const seedGrowth = async (nodes, edges = [], extra = {}) => {
  await page.evaluate(changes => window.dailyWorkStorage.saveState(changes), { ...extra, growth: { edges, nodes:
    nodes.map(([id, title, fields]) => ({ id, type: "结果", title, body: "", tags: [], projectId: null, formed: "", ...fields })) } });
  const growth = await openGrowth();
  const list = growth.getByRole("button", { name: "列表", exact: true });
  if (await list.count()) await list.click();
  return growth;
};
const button = (scope, name) => scope.getByRole("button", { name, exact: true });

test("快捷关联：悬停或键盘聚焦显示对应提示，移开后隐藏", async () => {
  const desk = await seedGrowth([["a","甲"]]);
  const tools = desk.getByRole("group", { name: "关联工具" });
  const tip = tools.getByRole("tooltip");
  for (const [name, text] of Object.entries({组合:/新建/, 移出:/上一层/, 解散:/保留/, 演进:/先点.*再点/, 对照:/比较/, 相关:/联系/})) {
    await button(tools, name).hover();
    assert.equal(await tip.count(), 1);
    assert.match(await tip.innerText(), text);
  }
  await desk.locator("article").hover();
  assert.equal(await tip.count(), 0);
  assert.equal(await button(tools, "选择").count(),0);
  await button(tools, "演进").focus();
  await page.keyboard.press("Tab");
  assert.match(await tip.innerText(), /比较/);
});

test("层级操作：组合、移出、解散保留父节点，嵌套时只提升一级且整批可撤销", async () => {
  const edge = (from,to) => ({type:"组成",from,to,why:""});
  const other = {type:"相关",from:"a",to:"b",why:"保留"};
  const desk = await seedGrowth([["a","甲"],["b","乙"],["p","上层"]],[edge("a","p"),edge("b","p"),other]);
  const dialog = desk.locator("dialog");
  const card = id => desk.locator('.growth-node[data-node="'+id+'"]');
  await button(desk,"图谱").click();
  await card("p").dblclick();
  await card("a").click();
  await card("b").click({modifiers:[modifier]});
  await button(desk,"组合").click({timeout:1500});
  await dialog.locator("[name=title]").fill("组合结果");
  await button(dialog,"确定").click();
  await dialog.waitFor({state:"hidden"});
  const id = readFile().growth.nodes.find(n => n.title === "组合结果").id;
  const edges = () => readFile().growth.edges;
  assert.deepEqual(edges(),[other,edge("a",id),edge("b",id),edge(id,"p")]);
  await card(id).dblclick();
  await card("a").click();
  await button(desk,"移出").click();
  await page.waitForFunction(() => state.growth.edges.some(e => e.from==="a" && e.to==="p"));
  assert.deepEqual(edges(),[other,edge("b",id),edge(id,"p"),edge("a","p")]);
  await button(desk,"列表").click();
  await desk.locator("article").filter({hasText:"组合结果"}).click();
  await button(desk,"解散").click();
  await button(dialog,"取消").click();
  assert.equal(edges().length,4);
  await button(desk,"解散").click();
  await button(dialog,"确认解散").click();
  await dialog.waitFor({state:"hidden"});
  assert.deepEqual(edges(),[other,edge(id,"p"),edge("a","p"),edge("b","p")]);
  assert.equal(readFile().growth.nodes.length,4);
  await page.keyboard.press(modifier+"+z");
  await page.waitForFunction(id => state.growth.edges.some(e => e.to===id),id);
  assert.equal(edges().length,4);
});

test("层级操作：解散只释放直属节点，保留共享归属和子图，整批撤销", async () => {
  const edges = [["a","p"],["b","p"],["a","q"],["c","b"]].map(([from,to]) => ({from,to,type:"组成",why:"说明"}));
  const desk = await seedGrowth([["a","甲",{mainId:"p"}],["b","乙"],["c","丙"],["p","父"],["q","共享"]],edges);
  await button(desk,"图谱").click();
  await desk.locator('[data-node="p"]').click();
  await button(desk,"解散").click();
  await button(desk.locator("dialog"),"确认解散").click();
  await desk.locator('[data-node="b"]').waitFor();
  const growth = readFile().growth;
  assert.deepEqual(growth.edges,edges.slice(2));
  assert.equal(growth.nodes.find(n => n.id==="a").mainId,undefined);
  assert.equal(growth.nodes.length,5);
  await page.keyboard.press(modifier+"+z");
  await page.waitForFunction(() => state.growth.edges.length===4);
  assert.deepEqual(readFile().growth.edges,edges);
});

const part = (from,to) => ({from,to,type:"组成",why:""});
async function reviewGraph(edges = []) {
  const desk = await seedGrowth([["a","甲"],["b","乙"],["p","父"],["q","其他"]],edges);
  await button(desk,"图谱").click();
  const node = id => desk.locator('.growth-node[data-node="'+id+'"]');
  return {desk,node,dialog:desk.locator("dialog")};
}

test("检视回归 P1-01：窗口尺寸变化后多选高亮仍与拖动对象一致", async () => {
  const {desk,node} = await reviewGraph();
  await node("a").click();
  await node("b").click({modifiers:[modifier]});
  const old = await node("a").elementHandle();
  await desk.locator(".growth-scroll").evaluate(el => el.style.width="80%");
  await page.waitForFunction(el=>!el.isConnected,old);
  assert.equal(await desk.locator(".growth-node.link-source").count(),2);
  await node("a").dragTo(node("p"));
  await page.waitForFunction(()=>state.growth.edges.length===2);
  assert.deepEqual(readFile().growth.edges,[part("a","p"),part("b","p")]);
});

test("检视回归 P1-02：详情新增归属后不可继续选中隐藏节点", async () => {
  const {desk,node,dialog} = await reviewGraph();
  await node("a").click();
  await button(desk.locator("aside"),"添加关系").click();
  await dialog.locator("select").selectOption({label:"归属：这里是所选节点的一部分"});
  await dialog.getByRole("checkbox",{name:/乙/}).check();
  await button(dialog,"确定").click();
  await node("a").waitFor({state:"detached"});
  await button(desk,"组合").click();
  assert.equal(await dialog.isVisible(),false);
  await page.locator("#message-dialog [value=ok]").click();
  assert.deepEqual(readFile().growth.edges,[part("a","b")]);
});

test("检视回归：列表过滤掉所选节点后不能操作隐藏对象", async () => {
  const {desk,dialog} = await reviewGraph();
  await button(desk,"列表").click();
  await desk.locator('article[data-id="a"]').click();
  await desk.getByLabel("搜索成长节点").fill("乙");
  await button(desk,"组合").click();
  assert.equal(await dialog.isVisible(),false);
  await page.locator("#message-dialog [value=ok]").click();
});

test("检视回归 P1-03：子图拖入替换当前归属，保留其他归属", async () => {
  const {node} = await reviewGraph([part("a","p"),part("a","q"),part("b","p")]);
  await node("p").dblclick();
  await node("a").dragTo(node("b"));
  await page.waitForFunction(()=>state.growth.edges.some(e=>e.to==="b"));
  assert.deepEqual(readFile().growth.edges,[part("a","q"),part("b","p"),part("a","b")]);
  assert.equal(readFile().growth.nodes.find(n=>n.id==="a").mainId,"b");
});

test("检视回归 P2-01：铺开进入共享父节点显示完整路径，移出只升一级", async () => {
  const {desk,node} = await reviewGraph([part("a","b"),part("b","p"),part("b","q")]);
  await button(desk,"全部铺开").click();
  await node("b").dblclick();
  assert.deepEqual(await desk.locator("nav button").allTextContents(),["高层","父","乙"]);
  await node("a").click();
  await button(desk,"移出").click();
  await page.waitForFunction(()=>state.growth.edges.some(e=>e.from==="a" && e.to==="p"));
  assert.deepEqual(readFile().growth.edges,[part("b","p"),part("b","q"),part("a","p")]);
});

test("检视回归：列表移动父节点后切回图谱，移出以新路径为准", async () => {
  const desk = await seedGrowth([["x","子"],["y","旁支"],["b","父"],["p","旧"],["q","新"]],
    [part("b","p"),part("y","p"),part("x","b")]);
  const node = id => desk.locator('.growth-node[data-node="'+id+'"]');
  await button(desk,"图谱").click();
  await node("p").dblclick();
  await node("b").dblclick();
  await node("x").waitFor();
  await button(desk,"列表").click();
  await desk.locator('article[data-id="b"]').click();
  await button(desk,"移入").click();
  const dialog = desk.locator("dialog");
  await dialog.getByRole("radio",{name:/新/}).check();
  await button(dialog,"确认移入").click();
  await dialog.waitFor({state:"hidden"});
  await desk.locator('article[data-id="x"]').click();
  await button(desk,"图谱").click();
  await node("x").waitFor();
  const path = await desk.locator("nav button").allTextContents();
  await button(desk,"移出").click();
  await page.waitForFunction(()=>!state.growth.edges.some(e=>e.to==="b"));
  assert.deepEqual(readFile().growth.edges,[part("y","p"),part("b","q"),part("x","q")]);
  assert.deepEqual(path,["高层","新","父"]);
});

test("检视回归 P2-02：列表中解散共享父节点必须先明确归属", async () => {
  const {desk,dialog} = await reviewGraph([part("a","b"),part("b","p"),part("b","q")]);
  await button(desk,"列表").click();
  await desk.locator('article[data-id="b"]').click();
  await button(desk,"解散").click();
  assert.equal(await dialog.isVisible(),false);
  assert.match(await page.locator("#message-dialog").innerText(),/子图/);
  await page.locator("#message-dialog [value=ok]").click();
});

test("跨图移入：搜索隐藏目标，排除自身、后代和问题，保留其他归属，整批撤销", async () => {
  const edges = [["a","p"],["b","p"],["a","s"],["d","a"],["t","s"]].map(([from,to]) => ({from,to,type:"组成",why:""}));
  const desk = await seedGrowth([["a","甲"],["b","乙"],["p","当前"],["s","其他"],["d","后代"],["t","远端"],["q","疑问",{type:"问题",solved:false}]],edges);
  await button(desk,"图谱").click();
  const node = id => desk.locator('[data-node="'+id+'"]');
  await node("p").dblclick();
  await node("a").click();
  await node("b").click({modifiers:[modifier]});
  await button(desk,"移入").click({timeout:1200});
  const dialog = desk.locator("dialog");
  assert.equal(await dialog.getByText(/后代|疑问/).count(),0);
  await dialog.getByLabel("查找节点").fill("远端");
  await dialog.getByRole("radio",{name:/远端/}).check();
  await button(dialog,"确认移入").click();
  await dialog.waitFor({state:"hidden"});
  assert.deepEqual(readFile().growth.edges,edges.slice(2).concat(edges.slice(0,2).map(e => ({...e,to:"t"}))));
  await page.keyboard.press(modifier+"+z");
  await page.waitForFunction(() => state.growth.edges.some(e => e.to==="p"));
  assert.deepEqual(readFile().growth.edges,edges);
});

test("图谱缩放：鼠标锚点、上下限、恢复和横滚", async () => {
  const desk = await seedGrowth(Array.from({length:30},(_,i) => [String(i),"节点"+i,{formed:String(1990+i)}]));
  await button(desk,"图谱").click();
  const scroll = desk.locator(".growth-scroll"), node = desk.locator(".growth-node").first();
  const before = await node.boundingBox();
  const wheel = opts => scroll.evaluate((el,opts) => {
    const r = el.querySelector(".growth-node").getBoundingClientRect();
    el.dispatchEvent(new WheelEvent("wheel",{clientX:r.x+10,clientY:r.y+10,bubbles:true,cancelable:true,...opts}));
  },opts);
  await wheel({deltaY:-10000});
  const after = await node.boundingBox();
  assert.equal(after.width,before.width*2);
  assert.ok(Math.abs(after.x+10-before.x)<2 && Math.abs(after.y+10-before.y)<2);
  await wheel({metaKey:true,deltaY:10000});
  assert.equal((await node.boundingBox()).width,before.width/4);
  await page.keyboard.press(modifier+"+0");
  assert.equal((await node.boundingBox()).width,before.width);
  await scroll.evaluate(el => el.scrollLeft=0);
  await wheel({shiftKey:true,deltaY:120});
  assert.ok(await scroll.evaluate(el => el.scrollLeft>0));
  const {x,y} = await scroll.boundingBox();
  await page.mouse.move(x+5,y+90);
  await page.keyboard.down("Space");
  await page.mouse.down();
  await page.mouse.move(x+85,y+90);
  await page.mouse.up();
  await page.keyboard.up("Space");
  assert.equal(await scroll.evaluate(el => el.scrollLeft),40);
});

test("边缘滚动：框选和拖动节点停在底边持续滚动，松手停止", async () => {
  const desk = await seedGrowth(Array.from({length:140},(_,i) => [String(i),"节点"+i]));
  await button(desk,"图谱").click();
  const scroll = desk.locator(".growth-scroll");
  for (const drag of [false,true]) {
    await scroll.evaluate(el => el.scrollTop=0);
    if (drag) await desk.locator(".growth-node").first().hover();
    const {x,y,height} = await scroll.boundingBox();
    const bottom = Math.min(y+height,await page.evaluate(()=>innerHeight));
    if (!drag) await page.mouse.move(x+6,y+90);
    await page.mouse.down();
    await page.mouse.move(x+120,bottom-30,{steps:8});
    await page.mouse.move(x+120,bottom-29);
    try {
      await page.waitForFunction(() => document.querySelector(".growth-scroll").scrollTop>90,null,{timeout:1800});
    } finally { await page.mouse.up(); }
    const top = await scroll.evaluate(el => el.scrollTop);
    await scroll.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await scroll.evaluate(el => el.scrollTop),top);
  }
});

test("图谱：框选相交实时预览、追加、清空、批量关联及拖入", async () => {
  const desk = await seedGrowth([["a","甲"],["b","乙"],["c","丙"]]);
  await button(desk,"图谱").click();
  const node = id => desk.locator('.growth-node[data-node="' + id + '"]');
  const selected = () => desk.locator(".growth-node.link-source").allTextContents();
  const mouse = page.mouse;
  const corner = async id => {
    const {x,y} = await node(id).boundingBox();
    await mouse.move(x-8,y-8);
    await mouse.down();
    await mouse.move(x+4,y+4);
  };
  await corner("a");
  assert.deepEqual(await selected(), ["甲"]);
  await mouse.up();
  await page.keyboard.down(modifier);
  await corner("b");
  await mouse.up();
  await page.keyboard.up(modifier);
  assert.deepEqual((await selected()).sort(), ["乙","甲"].sort());
  const a = await node("a").boundingBox(), b = await node("b").boundingBox();
  await mouse.click(a.x-8,a.y-8);
  assert.deepEqual(await selected(), []);
  await node("c").click();
  await page.keyboard.down("Control");
  await corner("b");
  await mouse.up();
  await page.keyboard.up("Control");
  assert.deepEqual((await selected()).sort(), ["丙","乙"].sort());
  for (const type of ["相关","组成"]) {
    await mouse.move(Math.max(a.x,b.x)+a.width+6,Math.max(a.y,b.y)+a.height+6);
    await mouse.down();
    await mouse.move(Math.min(a.x,b.x)+5,Math.min(a.y,b.y)+5);
    await mouse.up();
    assert.equal((await selected()).length,2);
    if (type === "组成") await node("a").dragTo(node("c"));
    else {
      await button(desk,"相关").click();
      await node("c").click();
    }
    await page.waitForFunction(() => state.growth.edges.length === 2);
    assert.deepEqual(readFile().growth.edges.map(e => [e.type,e.from,e.to]).sort(),[[type,"a","c"],[type,"b","c"]]);
    await page.keyboard.press(modifier + "+z");
    await page.waitForFunction(() => !state.growth.edges.length);
  }
});

test("图谱：中键平移画布不改变框选", async () => {
  const desk = await seedGrowth(Array.from({length:60},(_,i) => [String(i),"节点"+i]));
  await button(desk,"图谱").click();
  const scroll = desk.locator(".growth-scroll");
  const {x,y} = await scroll.boundingBox();
  await page.mouse.move(x+150,y+200);
  await page.mouse.down({button:"middle"});
  await page.mouse.move(x+60,y+100);
  await page.mouse.up({button:"middle"});
  assert.ok(await scroll.evaluate(el => el.scrollTop > 0 || el.scrollLeft > 0));
  assert.equal(await desk.locator(".link-source").count(),0);
});

for (const view of ["列表", "图谱"]) {
  test("快捷关联：" + view + " 先选节点后选关系，三种关系均多对一", async () => {
    const desk = await seedGrowth([["a","甲"],["b","乙"],["c","丙"]]);
    await button(desk, view).click();
    const card = id => desk.locator(view === "列表" ? 'article[data-id="' + id + '"]' : '.growth-node[data-node="' + id + '"]');
    const tools = desk.getByRole("group", { name: "关联工具" });
    for (const type of ["演进","对照","相关"]) {
      await card("a").click();
      await card("b").click({modifiers:["Control"]});
      await button(tools,type).click();
      assert.equal(await desk.locator(".link-source").count(), 2);
      assert.deepEqual(readFile().growth.edges, []);
      await card("c").click();
      await page.waitForFunction(() => state.growth.edges.length === 2);
      assert.deepEqual(readFile().growth.edges, ["a","b"].map(from => ({type,from,to:"c",why:""})));
      assert.equal(await tools.locator('[aria-pressed=true]').count(),0);
      await page.keyboard.press(modifier + "+z");
      await page.waitForFunction(() => !state.growth.edges.length);
    }
    await card("a").click();
    await button(tools,"演进").click();
    await card("c").click();
    await page.waitForFunction(() => state.growth.edges.length === 1);
    assert.equal(readFile().growth.edges[0].from, "a");
  });

  test("快捷关联：" + view + " 先选关系再点两端，自动退出，多选组成一次撤销", async () => {
    const desk = await seedGrowth([["a","甲"],["b","乙"],["c","丙"]]);
    await button(desk, view).click();
    const card = id => desk.locator(view === "列表" ? 'article[data-id="' + id + '"]' : '.growth-node[data-node="' + id + '"]');
    const tools = desk.getByRole("group", { name: "关联工具" });
    await button(tools, "演进").click({timeout:1500});
    await card("a").click();
    await page.keyboard.press("Escape");
    assert.equal(await tools.locator('[aria-pressed=true]').count(),0);
    await button(tools,"演进").click();
    await card("a").click();
    await card("b").click();
    await page.waitForFunction(() => state.growth.edges.length === 1);
    assert.equal(await tools.locator('[aria-pressed=true]').count(),0);
    assert.deepEqual(readFile().growth.edges, [{from:"a", to:"b", type:"演进", why:""}]);
    assert.equal(await button(desk, "多选").count(), 0);
    const toggle = id => card(id).click({ modifiers: ["Control"] });
    await toggle("a");
    await toggle("c");
    await toggle("c");
    assert.equal(await desk.locator(".link-source").count(), 1);
    await card("a").click();
    assert.equal(await desk.locator(".link-source").count(), 0);
    await toggle("b");
    assert.equal(await desk.locator(".link-source").count(), 2);
    await toggle("b");
    assert.equal(await desk.locator(".link-source").count(), 1);
    await toggle("b");
    assert.equal(await tools.locator('[aria-pressed=true]').count(),0);
    assert.equal(await desk.locator(".link-source").count(), 2);
    await card("b").dragTo(card("c"));
    await page.waitForFunction(() => state.growth.edges.length === 3);
    assert.deepEqual(readFile().growth.edges.slice(1).map(e => [e.type,e.from,e.to]), [["组成","a","c"],["组成","b","c"]]);
    await page.keyboard.press(modifier + "+z");
    await page.waitForFunction(() => state.growth.edges.length === 1);
    assert.equal(readFile().growth.edges[0].type,"演进");
  });
}

test("快捷关联：多选遇到循环整批拒绝，单个拖拽保留原关系说明", async () => {
  const edge = { type:"组成", from:"c", to:"b", why:"已有说明" };
  const desk = await seedGrowth([["a","甲"],["b","乙"],["c","丙"]], [edge]);
  const card = id => desk.locator('article[data-id="' + id + '"]');
  for (const id of ["a","b"]) await card(id).click({modifiers:[modifier]});
  await card("a").dragTo(card("c"));
  await page.locator("#message-dialog").getByText(/绕成圈/).waitFor({timeout:1500});
  await page.click("#message-dialog [value=ok]");
  assert.deepEqual(readFile().growth.edges, [edge]);
  await page.keyboard.press("Escape");
  await card("a").dragTo(card("b"));
  await page.waitForFunction(() => state.growth.edges.length === 2);
  assert.deepEqual(readFile().growth.edges, [edge, {type:"组成",from:"a",to:"b",why:""}]);
  await card("c").dragTo(card("b"));
  await page.locator("#message-dialog").getByText(/无需重复/).waitFor();
  await page.click("#message-dialog [value=ok]");
  assert.deepEqual(readFile().growth.edges[0], edge);
});

test("快捷关联：对照、相关按点击顺序保存，每次成功退出，问题不能接收组成", async () => {
  const desk = await seedGrowth([["a","甲"],["b","乙"],["q","疑问",{type:"问题",solved:false}]]);
  const tools = desk.getByRole("group", { name:"关联工具" });
  const card = id => desk.locator('article[data-id="' + id + '"]');
  await card("a").dragTo(card("q"));
  await page.locator("#message-dialog").getByText(/只有结果/).waitFor();
  await page.click("#message-dialog [value=ok]");
  assert.equal(readFile().growth.edges.length, 0);
  for (const type of ["对照","相关"]) {
    await button(tools, type).click();
    await card("a").click();
    await card("b").click();
    await page.waitForFunction(type => state.growth.edges.at(-1)?.type === type, type);
    assert.equal(await tools.locator('[aria-pressed=true]').count(),0);
    assert.deepEqual(readFile().growth.edges.at(-1), {type, from:"a", to:"b", why:""});
  }
});

test("成长关系：一次连多个组成、改说明、换主要归属、断开，重开后仍在，绕圈时留在弹窗提示", async () => {
  const growth = await seedGrowth([["a", "甲"], ["b", "乙"], ["x", "总结 <1>"], ["y", "另一个总结"]]);
  const card = title => growth.locator("article").filter({ hasText: title });
  const aside = growth.locator("aside"), dialog = growth.locator("dialog");
  await card("总结 <1>").click();
  await button(aside, "添加关系").click();
  await dialog.getByLabel("关系", { exact: true }).selectOption({ label: "组成：所选节点是这里的一部分" });
  await dialog.getByLabel("查找节点").fill("甲");
  await dialog.getByRole("checkbox", { name: /甲/ }).check();
  await dialog.getByLabel("查找节点").fill("乙");
  await dialog.getByRole("checkbox", { name: /乙/ }).check();
  await dialog.getByLabel("为什么").fill("共同支撑");
  await button(dialog, "确定").click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(readFile().growth.edges, [{ type: "组成", from: "a", to: "x", why: "共同支撑" }, { type: "组成", from: "b", to: "x", why: "共同支撑" }]);
  await aside.getByRole("button", { name: "甲", exact: true }).first().click();
  await button(aside, "添加关系").click();
  await dialog.getByLabel("关系", { exact: true }).selectOption({ label: "归属：这里是所选节点的一部分" });
  await dialog.getByRole("checkbox", { name: /另一个总结/ }).check();
  await button(dialog, "确定").click();
  await dialog.waitFor({ state: "hidden" });
  await button(aside, "设为主要归属").click();
  await page.waitForFunction(() => state.growth.nodes[0].mainId === "y");
  await button(aside, "添加关系").click();
  await dialog.getByLabel("关系", { exact: true }).selectOption({ label: "组成：所选节点是这里的一部分" });
  await dialog.getByRole("checkbox", { name: /总结 <1>/ }).check();
  await button(dialog, "确定").click();
  await dialog.getByRole("alert").getByText(/绕成圈/).waitFor();
  await button(dialog, "取消").click();
  assert.equal(readFile().growth.edges.length, 3);
  await aside.getByRole("button", { name: /断开.*另一个总结/ }).click();
  await page.waitForFunction(() => state.growth.edges.length === 2);
  assert.equal(readFile().growth.nodes[0].mainId, undefined);
  await openGrowth();
});

test("删除和合并成长节点：先看影响再确认，取消不改动，依据跟着转移或回到未处理", async () => {
  const undoLabel = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items
    .find(item => item.label === "编辑").submenu.items[0].label);
  const marks = [["record:r", ["a"]]];
  const extra = { records: [{ ...data.records[0], taskId: "alpha" }],
    nodes: data.nodes.map(n => n.id === "p" ? { ...n, review: { aim: "", gain: "", done: false, marks } } : n) };
  const growth = await seedGrowth([["a", "甲"], ["b", "乙"], ["c", "丙"]], [{ type: "演进", from: "a", to: "c", why: "" }], extra);
  const dialog = growth.locator("dialog"), aside = growth.locator("aside");
  const review = () => readFile().nodes.find(n => n.id === "p").review;
  await growth.locator("article").filter({ hasText: "甲" }).click();
  await button(aside, "合并").click();
  await dialog.getByRole("radio", { name: "乙" }).check();
  await dialog.getByRole("radio", { name: /保留.*乙/ }).check();
  await button(dialog, "取消").click();
  assert.equal(readFile().growth.nodes.length, 3);
  await button(aside, "合并").click();
  await dialog.getByRole("radio", { name: "乙" }).first().check();
  await dialog.getByRole("radio", { name: /保留.*乙/ }).check();
  await button(dialog, "确定").click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(review().marks, [["record:r", ["b"]]]);
  assert.equal(await undoLabel(), "撤销：合并成长节点");
  assert.deepEqual(readFile().growth.edges, [{ type: "演进", from: "b", to: "c", why: "" }]);
  assert.match(await aside.innerText(), /乙[\s\S]*合并自「甲」/);
  await button(aside, "删除").click();
  assert.match(await dialog.innerText(), /丙[\s\S]*可撤销/);
  await button(dialog, "取消").click();
  assert.equal(readFile().growth.nodes.length, 2);
  await button(aside, "删除").click();
  await button(dialog, "删除").click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(readFile().growth, { nodes: [readFile().growth.nodes[0]], edges: [] });
  assert.equal(await undoLabel(), "撤销：删除成长节点");
  assert.deepEqual(review().marks, []);
});

test("项目复盘草稿：不能把已有组成的结果存成问题，可放弃修改，有草稿的项目先提示再删除", async () => {
  await seedSlices(["alpha"]);
  const growth = await seedGrowth([["a", "甲", { projectId: "p" }], ["b", "乙"]]);
  const desk = page.locator("#project-desk"), message = page.locator("#message-dialog");
  await page.click("#review-project");
  await desk.getByTitle("编辑节点").click();
  await desk.getByLabel("类型").selectOption("问题");
  await button(desk, "确定").click();
  await page.evaluate(() => saveChanges({ growth: { ...state.growth, edges: [{ type: "组成", from: "b", to: "a", why: "" }] } }));
  await page.click("#review-growth");
  await page.click("#review-project");
  await button(desk, "保存").click();
  await desk.getByText(/综合结果不能/).waitFor();
  assert.equal(readFile().growth.nodes[0].type, "结果");
  await button(desk, "放弃修改").click();
  await message.locator("[value=cancel]").click();
  assert.equal(await button(desk, "放弃修改").isVisible(), true);
  await button(desk, "放弃修改").click();
  await message.locator("[value=ok]").click();
  await button(desk, "放弃修改").waitFor({ state: "hidden" });
  assert.match(await desk.locator("article .kind").innerText(), /结果/);

  await page.evaluate(() => saveChanges({ growth: { nodes: state.growth.nodes.map(n => ({ ...n, projectId: null })), edges: [] },
    records: [], nodes: state.nodes.filter(n => n.id !== "alpha") }));
  await desk.getByLabel("初衷").fill("没保存");
  await page.evaluate(() => { void deleteTreeNode(state.nodes.find(n => n.id === "p")); });
  await message.getByText(/未保存的复盘草稿/).waitFor();
  await message.locator("[value=cancel]").click();
  assert.equal(readFile().nodes.some(n => n.id === "p"), true);
  // 项目在别处被删掉后，它的草稿不再挡住合并和删除。
  await page.evaluate(() => saveChanges({ nodes: state.nodes.filter(n => n.id !== "p") }));
  await page.click("#review-growth");
  await growth.locator("article").first().click();
  await button(growth.locator("aside"), "删除").click();
  await growth.locator("dialog").getByText(/删除后可撤销/).waitFor();
});

test("项目复盘草稿：关联的节点在别处删除后仍可保存，记录回到未处理", async () => {
  await seedGrowth([["a", "甲", { projectId: "p" }]], [], { records: [{ ...data.records[0], taskId: "alpha" }] });
  const desk = page.locator("#project-desk");
  await page.click("#review-project");
  await desk.locator(".record").first().dragTo(desk.locator("article"));
  await desk.getByText("关联记录 1").waitFor();
  await page.evaluate(() => saveChanges({ growth: { nodes: [], edges: [] } }));
  await page.click("#review-growth");
  await page.click("#review-project");
  assert.equal(await desk.locator(".record").count(), 1);
  await desk.getByLabel("初衷").fill("继续");
  await saveDesk(desk);
  assert.deepEqual(readFile().nodes.find(n => n.id === "p").review.marks, []);
});

test("成长复盘：改关系不覆盖另一条，弹窗期间数据更新后可重做，项目改名同步到图谱，键盘焦点不丢", async () => {
  const growth = await seedGrowth([["a", "甲", { projectId: "p" }], ["b", "乙"], ["q", "疑问", { type: "问题", solved: false }]],
    [{ type: "演进", from: "a", to: "b", why: "理由一" }, { type: "相关", from: "a", to: "b", why: "理由二" }]);
  const aside = growth.locator("aside"), dialog = growth.locator("dialog");
  const card = title => growth.locator("article").filter({ hasText: title });
  const focused = () => page.evaluate(() => document.activeElement.closest("aside, article")?.tagName);
  await card("甲").click();
  await aside.getByRole("button", { name: /修改与 乙/ }).first().click();
  await dialog.getByLabel("关系", { exact: true }).selectOption({ label: "相关：有联系，还说不清" });
  await button(dialog, "确定").click();
  await dialog.getByRole("alert").getByText(/已有这种关系/).waitFor();
  await button(dialog, "取消").click();
  assert.deepEqual(readFile().growth.edges.map(e => e.why), ["理由一", "理由二"]);

  await button(aside, "删除").click();
  await page.evaluate(async () => {
    const task = { ...state.nodes.find(n => n.id === "alpha"), id: "late", name: "小球新建" };
    await window.dailyWorkStorage.saveState({ nodes: [...state.nodes, task],
      records: [...state.records, { ...state.records[0], id: "late-record", taskId: "late" }] });
    void refreshFromStorage();
  });
  await button(dialog, "删除").click();
  await page.locator("#message-dialog").getByText(/刚有更新/).waitFor();
  await page.click("#message-dialog [value=ok]");
  await page.waitForFunction(() => state.nodes.some(n => n.id === "late"));
  assert.equal(readFile().growth.nodes.length, 3);

  await card("疑问").locator(".growth-toggle").focus();
  await page.keyboard.press("Enter");
  await card("疑问").getByText("重新打开").waitFor();
  assert.equal(await focused(), "ARTICLE");
  await aside.getByRole("button", { name: "乙", exact: true }).first().focus();
  await page.keyboard.press("Enter");
  await aside.locator("h3").getByText("乙").waitFor();
  assert.equal(await focused(), "ASIDE");

  await button(growth, "图谱").click();
  const node = growth.locator('[data-node="a"]');
  assert.match(await node.getAttribute("title"), /d \/ p/);
  await page.evaluate(() => saveChanges({ nodes: state.nodes.map(n => n.id === "p" ? { ...n, name: "改名后" } : n) }));
  await page.click("#review-project");
  await page.click("#review-growth");
  await growth.locator('[data-node="a"][title*="改名后"]').waitFor();
});

test("成长复盘：连按回车或双击只断开一条关系，标记解决保留筛选，数据待刷新时重新打开复盘有正确提示", async () => {
  await seedSlices(["alpha"]);
  const review = { aim: "初衷", gain: "", done: true, marks: [] };
  const growth = await seedGrowth([["a", "甲"], ["b", "乙"], ["c", "丙"], ["d", "丁"], ["e", "戊"], ["q", "疑问", { type: "问题", solved: false }]],
    ["b", "c", "d", "e"].map(to => ({ type: "演进", from: "a", to, why: to })),
    { nodes: data.nodes.map(n => n.id === "p" ? { ...n, review } : n) });
  const aside = growth.locator("aside");
  await growth.locator("article").filter({ hasText: "甲" }).click();
  const first = aside.locator("[data-unlink]").first();
  await first.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => state.growth.edges.length === 3);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  assert.equal(readFile().growth.edges.length, 3);
  await first.dblclick();
  await page.waitForTimeout(300);
  assert.equal(readFile().growth.edges.length, 2);

  await growth.getByLabel("节点范围").selectOption("open");
  await growth.locator("article .growth-toggle").click();
  await growth.getByText("没有符合条件的节点").waitFor();
  assert.equal(await growth.getByLabel("节点范围").inputValue(), "open");

  const desk = page.locator("#project-desk");
  await page.click("#review-project");
  await button(desk, "查看已复盘").click();
  await page.evaluate(async () => {
    const task = { ...state.nodes.find(n => n.id === "alpha"), id: "late", name: "小球新建" };
    await window.dailyWorkStorage.saveState({ nodes: [...state.nodes, task],
      records: [...state.records, { ...state.records[0], id: "late-record", taskId: "late" }] });
    void refreshFromStorage();
  });
  await desk.locator("dialog [data-do=pick]").click();
  await page.locator("#message-dialog").getByText(/刚有更新/).waitFor();
  await page.click("#message-dialog [value=ok]");
});

test("图谱：有关系时默认显示，单击看来路，双击进入组成，保存后留在原处，与列表共用选中", async () => {
  const nodes = [["a", "甲", { formed: "2024Q1" }], ["b", "乙", { formed: "2025Q1", tags: ["标签一"] }], ["x", "总结", { formed: "2025Q4" }],
    ["y", "另一个总结", { formed: "2026Q1" }], ["q", "悬而未决", { type: "问题", solved: false, formed: "2026Q2" }], ["z", "无关", { formed: "2025" }]];
  const edges = [["演进", "a", "b"], ["组成", "b", "x"], ["组成", "b", "y"], ["演进", "x", "q"]].map(([type, from, to]) => ({ type, from, to, why: "" }));
  await seedGrowth(nodes, edges);
  const growth = await openGrowth();
  const node = title => growth.locator(".growth-graph").getByRole("button", { name: new RegExp("· " + title + "( ·|$)") });
  const aside = growth.locator("aside");
  // 画布在下一帧才重绘，读取前先等这一帧。
  const painted = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await button(growth, "图谱").getAttribute("aria-pressed"), "true");
  await node("甲").waitFor();
  assert.equal(await growth.locator(".growth-graph [data-node]").count(), 5);
  assert.equal(await node("乙").count(), 0);
  assert.match(await growth.locator(".growth-edge.lifted title").textContent(), /甲.*乙/);
  await button(growth, "全部铺开").click();
  await painted();
  await node("乙").click();
  await painted();
  assert.match(await aside.innerText(), /乙[\s\S]*归属[\s\S]*来路[\s\S]*甲/);
  assert.match(await node("无关").getAttribute("class"), /dim/);
  assert.doesNotMatch(await node("甲").getAttribute("class"), /dim/);
  await button(growth, "先看高层").click();
  await painted();
  assert.deepEqual((await growth.locator(".growth-graph [data-node]").evaluateAll(all => all.map(el => el.dataset.node))).sort(), ["a", "q", "x", "y", "z"]);
  await node("总结").dblclick();
  await node("乙").waitFor();
  await painted();
  assert.equal(await growth.locator(".growth-graph [data-node]").count(), 1);
  assert.equal(await node("无关").count(), 0);
  await node("乙").click();
  await button(aside, "编辑").click();
  await growth.getByLabel("描述").fill("改过");
  await button(growth.locator("dialog"), "确定").click();
  await growth.locator("dialog").waitFor({ state: "hidden" });
  await painted();
  assert.equal(await node("无关").count(), 0);
  assert.equal(await node("乙").getAttribute("aria-pressed"), "true");
  await button(growth, "列表").click();
  assert.equal(await growth.locator("article.selected").innerText().then(text => /乙/.test(text)), true);
  await button(growth, "图谱").click();
  await button(growth, "全部铺开").click();
  await page.keyboard.press("Escape");
  await growth.getByLabel("搜索成长节点").fill("标签一");
  await painted();
  assert.match(await node("甲").getAttribute("class"), /dim/);
  assert.doesNotMatch(await node("乙").getAttribute("class"), /dim/);
});

test("图谱：铺开后拖入整体自动收起，进入后只有成员，路径可返回", async () => {
  const growth = await seedGrowth([["a","甲"],["b","乙"],["c","丙"]], [{type:"演进",from:"a",to:"b",why:"来路"}]);
  await button(growth,"图谱").click();
  await button(growth,"全部铺开").click();
  const card = id => growth.locator('.growth-node[data-node="' + id + '"]');
  await card("a").dragTo(card("c"));
  await card("a").waitFor({state:"detached",timeout:1500});
  const hit = growth.locator("g.lifted path[stroke=transparent]");
  assert.equal(await hit.evaluate(el => {
    const pt = el.getPointAtLength(el.getTotalLength()/2).matrixTransform(el.getScreenCTM());
    return document.elementFromPoint(pt.x,pt.y) === el;
  }), true);
  await card("c").dblclick();
  await card("a").waitFor();
  assert.equal(await growth.locator(".growth-node").count(),1);
  await button(growth,"高层").click();
  await card("c").waitFor();
  await button(growth,"列表").click();
  await growth.locator('article[data-id=a]').click();
  await button(growth,"图谱").click();
  await card("a").waitFor();
  assert.equal(await growth.locator(".growth-node").count(),1);
});

test("图谱：超过 30 张先看高层，从详情跳到收起的节点时显示它的周围", async () => {
  const nodes = [["x", "总结"], ["q", "悬而未决", { type: "问题", solved: false }], ...Array.from({ length: 32 }, (_, i) => ["n" + i, "部分" + i])];
  const edges = Array.from({ length: 32 }, (_, i) => ({ type: "组成", from: "n" + i, to: "x", why: "" }));
  await seedGrowth(nodes, [...edges, { type: "演进", from: "n5", to: "q", why: "" }]);
  const growth = await openGrowth();
  const cards = growth.locator(".growth-graph [data-node]");
  await cards.first().waitFor();
  assert.equal(await cards.count(), 2);
  await button(growth.locator("aside"), "悬而未决").click();
  await growth.locator("aside").getByRole("button", { name: "部分5", exact: true }).click();
  await growth.getByText(/以『部分5』为中心/).waitFor();
  assert.equal(await growth.locator('.growth-graph [data-node="n5"]').getAttribute("aria-pressed"), "true");
  await button(growth, "退出").click();
  await page.waitForFunction(() => document.querySelectorAll(".growth-graph [data-node]").length === 2);
  await button(growth,"列表").click();
  await growth.locator('article[data-id="n5"]').click();
  await button(growth,"图谱").click();
  await button(growth.locator("nav"),"总结").waitFor({timeout:1500});
  await growth.locator('.growth-node[data-node="n5"]').waitFor();
  assert.equal(await cards.count(),32);
});

test("项目复盘有未保存草稿时，不能删除或合并成长节点", async () => {
  await seedSlices(["alpha"]);
  const growth = await seedGrowth([["a", "甲"]]);
  await page.click("#review-project");
  await page.locator("#project-desk").getByLabel("得失").fill("草稿");
  await page.click("#review-growth");
  await growth.locator("article").first().click();
  await button(growth.locator("aside"), "删除").click();
  await page.getByText(/未保存的修改，请先保存/).waitFor();
  await page.click("#message-dialog [value=ok]");
  assert.equal(await growth.locator("dialog").isVisible(), false);
});

test("项目复盘：记录问题、确认忽略、完成及重开，时间复盘独立", async () => {
  await seedSlices(["alpha"]);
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

const modifier = process.platform === "darwin" ? "Meta" : "Control";
test("历史快捷键：Windows 支持两种重做，输入法选词与文本编辑不触发", async () => {
  assert.deepEqual(await page.evaluate(() => {
    const key = { key: "z", ctrlKey: true, target: document.body };
    return [{}, { key: "y" }, { shiftKey: true }, { isComposing: true }, { keyCode: 229 },
      { target: document.querySelector("#entry-form input[name=content], #entry-form textarea") }]
      .map(change => historyDirection({ ...key, ...change }, false));
  }), ["undo", "redo", "redo", null, null, null]);
});
test("回退保护：外部追加时间片后旧窗口普通保存不可覆盖", async () => {
  const outside = readFile();
  outside.records.push({ ...outside.records[0], id: "outside" });
  fs.writeFileSync(file, JSON.stringify(outside));
  const rejected = await page.evaluate(async () => {
    try { await window.dailyWorkStorage.saveState({ records: [] }); return false; }
    catch { return true; }
  });
  assert.deepEqual(readFile(), outside);
  assert.ok(rejected);
  await page.evaluate(() => refreshFromStorage());
});

test("回退保护：替换重试时外部改写不被覆盖", async () => {
  await moveEditedRecord();
  await app.evaluate(() => {
    const files = process.getBuiltinModule("fs/promises");
    const rename = files.rename;
    files.rename = async (_, file) => {
      files.rename = rename;
      const data = JSON.parse(await files.readFile(file));
      data.records[0].note = "同步更新";
      await files.writeFile(file, JSON.stringify(data));
      throw Object.assign(Error("busy"), { code: "EBUSY" });
    };
  });
  const result = await page.evaluate(() => window.dailyWorkStorage.move("undo"));
  assert.equal(readFile().records[0].note, "同步更新");
  assert.ok(result.external);
});

test("回退保护：编辑中的时间片被小球撤销修改，返回时不沿用旧值", async () => {
  await moveEditedRecord();
  const miniPage = app.waitForEvent("window");
  await page.evaluate(() => dailyWindow.mode("ball"));
  const mini = await miniPage;
  try {
    await mini.waitForFunction(() => !loading);
    await mini.evaluate(() => window.dailyWorkStorage.move("undo"));
  } finally {
    await mini.evaluate(() => dailyWindow.mode("full"));
  }
  await page.waitForFunction(() => !loading && state.records[0].taskId === "beta");
  assert.equal(await page.inputValue('#entry-form [name="recordId"]'), "");
});

test("回退保护：成长编辑弹窗等待刷新时不把已撤销节点写回", async () => {
  const growth = await seedGrowth([["a","甲"]]);
  await page.evaluate(() => saveChanges({ growth: { ...state.growth, nodes: [...state.growth.nodes,
    { ...state.growth.nodes[0], id: "b", title: "乙" }] } }));
  await openGrowth();
  await button(growth, "列表").click();
  await growth.locator("article").filter({hasText:"甲"}).click();
  await button(growth.locator("aside"), "编辑").click();
  await growth.getByLabel("标题").fill("新甲");
  await page.evaluate(async () => {
    await window.dailyWorkStorage.move("undo");
    void refreshFromStorage();
  });
  await button(growth.locator("dialog"), "确定").click();
  await growth.locator("dialog[open]").waitFor({state:"detached"});
  const saved = readFile();
  if (await page.isVisible("#message-dialog")) await page.click("#message-dialog [value=ok]");
  assert.deepEqual(saved.growth.nodes.map(n => n.title), ["甲"]);
});

test("回退保护：用户手册聚焦时业务撤销禁用", async () => {
  await moveEditedRecord();
  const created = app.waitForEvent("window");
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find(i => i.label === "帮助")
    .submenu.items.find(i => i.label === "用户手册").click());
  const manual = await created;
  try {
    await manual.locator("h1").waitFor();
    if (entryPoint.length === 1) {
      await manual.bringToFront();
      await manual.waitForFunction(() => document.hasFocus(), null, {timeout:3000});
    } else {
      await (await app.browserWindow(manual)).evaluate(win => win.emit("focus"));
    }
    assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items
      .find(i => i.label === "编辑").submenu.items[0].enabled), false);
  } finally { await manual.close(); }
});

test("全局历史：文本撤销不影响业务，编辑时间片的名称与菜单执行一致", async () => {
  await block.click();
  const note = page.locator('#entry-form [name="note"]');
  await note.pressSequentially("abc");
  await note.press(modifier + "+z");
  assert.equal(await note.inputValue(), "");
  assert.equal(readFile().records.length, 1);
  await note.fill("编辑备注");
  await page.click('#entry-form [type="submit"]');
  await page.waitForFunction(() => state.records[0].note === "编辑备注");
  const name = await app.evaluate(({ Menu }) => {
    const undo = Menu.getApplicationMenu().items.find(i => i.label === "编辑").submenu.items[0];
    undo.click();
    return undo.label;
  });
  assert.equal(name, "撤销：修改时间片");
  await page.waitForFunction(() => state.records[0].note === "");
  assert.equal(readFile().records[0].note, "");
});

test("全局历史：新增成长节点后撤销、重做，列表与文件同步", async () => {
  const desk = await openGrowth();
  assert.equal(await button(desk,"图谱").getAttribute("aria-pressed"),"true");
  await button(desk,"列表").click();
  await desk.getByRole("button", { name: "新建成长节点" }).click();
  await desk.getByLabel("标题").fill("可回退");
  await desk.getByText("确定").click();
  await desk.locator("article").waitFor();
  await page.click(".topbar");
  await page.keyboard.press(modifier + "+z");
  await desk.locator("article").waitFor({ state: "detached" });
  assert.equal(readFile().growth.nodes.length, 0);
  await page.keyboard.press(modifier + "+Shift+z");
  await desk.locator("article").waitFor();
  assert.equal(readFile().growth.nodes[0].title, "可回退");
});

test("全局历史：合并后跨页面撤销和重做，界面与文件同步，编辑菜单显示名称", async () => {
  const before = readFile();
  await requestMerge();
  await page.click('#message-dialog [value="ok"]');
  await page.locator('#work-map [data-node="beta"]').waitFor({ state: "detached" });
  const merged = readFile();
  const labels = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items
    .find(item => item.label === "编辑")?.submenu.items.map(item => item.label));
  assert.ok((await labels()).includes("撤销：合并工作项"));
  await page.click('.nav-item[data-view="timeline"]');
  await page.keyboard.press(modifier + "+z");
  await page.waitForFunction(() => state.records[0].taskId === "beta");
  assert.deepEqual(readFile(), before);
  assert.ok((await labels()).includes("重做：合并工作项"));
  await page.keyboard.press(modifier + "+Shift+z");
  await page.waitForFunction(() => state.records[0].taskId === "alpha");
  assert.deepEqual(readFile(), merged);
});

test("全局历史：拖动后文件暂时不可用，恢复后仍可撤销、重做", async () => {
  const before = readFile();
  await moveEditedRecord();
  const moved = readFile();
  await page.click(".topbar");
  fs.renameSync(file, file + ".offline");
  try {
    await page.keyboard.press(modifier + "+z");
    await page.waitForSelector("#message-dialog[open]");
    assert.equal(fs.existsSync(file), false);
    assert.match(await page.innerText("#message-dialog"), /无法撤销/);
    await page.click('#message-dialog [value="ok"]');
    await page.waitForSelector(".app-shell:not([inert])");
  } finally {
    fs.renameSync(file + ".offline", file);
  }
  await page.keyboard.press(modifier + "+z");
  await page.waitForFunction(() => state.records[0].taskId === "beta");
  assert.deepEqual(readFile(), before);
  await page.keyboard.press(modifier + "+Shift+z");
  await page.waitForFunction(() => state.records[0].taskId === "alpha");
  assert.deepEqual(readFile(), moved);
});

test("全局历史：文件被外部改写时拒绝撤销，不能写回旧快照", async () => {
  await moveEditedRecord();
  const outside = readFile();
  outside.records[0].note = "来自另一台电脑";
  fs.writeFileSync(file, JSON.stringify(outside));
  await page.click(".topbar");
  await page.keyboard.press(modifier + "+z");
  await page.waitForSelector("#message-dialog[open]", { timeout: 1500 });
  assert.match(await page.innerText("#message-dialog"), /外部/);
  await page.click('#message-dialog [value="ok"]');
  assert.deepEqual(readFile(), outside);
  await page.waitForFunction(() => state.records[0].note === "来自另一台电脑");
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

test("AI 复盘：设置开启、标准客户端读写、刷新、撤销、恢复与停用",async t=>{
  const {win,instance,root} = await isolatedDesktop(t,true);
  await win.waitForSelector(".app-shell:not([inert])");
  const open = ()=>instance.evaluate(({Menu})=>Menu.getApplicationMenu().items.find(i=>i.label==="设置")
    .submenu.items.find(i=>i.label==="AI 辅助复盘").click());
  await open();
  await win.waitForSelector("#assistant:not([inert]) small:text('已关闭')");
  await win.check("#assistant [name=enabled]");
  await win.fill("#assistant textarea","一次一个问题");
  await win.click("#assistant [data-action=save]");
  await win.waitForSelector("#assistant small:text('127.0.0.1')");
  const cfg = JSON.parse(fs.readFileSync(path.join(root,"review-assistant.json"),"utf8"));
  const {Client} = require("@modelcontextprotocol/sdk/client/index.js");
  const {StreamableHTTPClientTransport} = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({name:"test",version:"1"});
  await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:"+cfg.port+"/mcp"),
    {requestInit:{headers:{Authorization:"Bearer "+cfg.token}}}));
  t.after(()=>client.close());
  const overview = JSON.parse((await client.callTool({name:"daily_read",arguments:{view:"overview"}})).content[0].text);
  assert.equal(overview.preferences,"一次一个问题");
  const batch = {revision:overview.revision,summary:"新收获",actions:[{op:"create",id:"proof",type:"结果",title:"可复用"},{op:"update",id:"proof",body:"批量写入"}]};
  const write = args=>client.callTool({name:"daily_review",arguments:args});
  assert.ok((await write(batch)).isError);
  await win.click("#assistant [data-action=close]");
  const result = await write({...batch,confirmed:true});
  assert.ok(!result.isError,result.content[0].text);
  await win.waitForFunction(()=>state.growth.nodes.length===1 && !loading);
  assert.ok((await write({...batch,confirmed:true})).isError);
  await win.evaluate(()=>dailyWorkStorage.move("undo"));
  const read = ()=>JSON.parse(fs.readFileSync(path.join(root,"Data","review.json"))).growth.nodes;
  assert.equal(read().length,0);
  await win.evaluate(()=>dailyWorkStorage.move("redo"));
  assert.equal(read().length,1);
  assert.equal(read()[0].body,'批量写入');
  await open();
  await win.waitForSelector("#assistant [data-action=restore]:enabled");
  await instance.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
  await win.click("#assistant [data-action=restore]");
  await win.waitForFunction(()=>state.growth.nodes.length===0 && !loading);
  assert.equal(read().length,0);
  await win.uncheck("#assistant [name=enabled]");
  await win.click("#assistant [data-action=save]");
  await win.waitForSelector("#assistant small:text('已关闭')");
  await assert.rejects(client.listTools());
});

test("AI 工作整理：单开关、拒绝未确认及越权、合并、撤销与备份恢复",async t=>{
  const fixture = structuredClone(data);
  fixture.nodes.push({ ...data.nodes[2], id: "empty", name: "已清空" },
    { ...data.nodes[3], id: "misc", parentId: "empty", name: "零碎工作", systemRole: "misc", taskType: "standing" });
  const {win,instance,root}=await isolatedDesktop(t,false,fixture);
  await win.click("#message-dialog [value=ok]");
  await win.waitForSelector(".app-shell:not([inert])");
  const open=()=>instance.evaluate(({Menu})=>Menu.getApplicationMenu().items.find(i=>i.label==="设置")
    .submenu.items.find(i=>i.label==="AI 辅助复盘").click());
  await open();
  await win.waitForSelector("#assistant:not([inert]) small:text('已关闭')");
  assert.equal(await win.locator("#assistant input").count(),1);
  await win.check("#assistant input");
  await win.click("#assistant [data-action=save]");
  await win.waitForSelector("#assistant small:text('127.0.0.1')");
  await win.click("#assistant [data-action=close]");
  const cfg=JSON.parse(fs.readFileSync(path.join(root,"review-assistant.json"),"utf8"));
  const {Client}=require("@modelcontextprotocol/sdk/client/index.js");
  const {StreamableHTTPClientTransport}=require("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client=new Client({name:"test",version:"1"});
  await client.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:"+cfg.port+"/mcp"),
    {requestInit:{headers:{Authorization:"Bearer "+cfg.token}}}));
  t.after(()=>client.close());
  const read=async view=>JSON.parse((await client.callTool({name:"daily_read",arguments:{view}})).content[0].text);
  const {revision}=await read("overview");
  const batch={revision,summary:"合并重复项",actions:[{op:"merge",from:"beta",to:"alpha"}]};
  const send=args=>client.callTool({name:"daily_organize",arguments:args});
  assert.ok((await send(batch)).isError);
  assert.ok((await send({...batch,confirmed:true,actions:[{...batch.actions[0],note:"修改"}]})).isError);
  const write=()=>send({...batch,confirmed:true});
  const result=await write();
  assert.ok(!result.isError,result.content[0].text);
  await win.waitForFunction(()=>!loading && state.records[0].taskId==="alpha");
  const record=(await read("records")).rows[0];
  assert.equal(record.note,"");
  assert.equal(record.content,"会议");
  assert.ok((await write()).isError);
  await win.evaluate(()=>dailyWorkStorage.move("undo"));
  assert.equal((await read("records")).rows[0].taskId,"beta");
  await win.evaluate(()=>dailyWorkStorage.move("redo"));
  await open();
  await win.waitForSelector("#assistant [data-action=restoreWork]:enabled");
  await instance.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
  await win.click("#assistant [data-action=restoreWork]");
  await win.waitForSelector("#assistant:not([inert])");
  assert.equal(await win.locator("#assistant output").textContent(),"");
  await win.waitForFunction(()=>!loading && state.records[0].taskId==="beta");
  assert.ok((await read("tasks")).rows.some(n=>n.id==="beta"));
  await win.click("#assistant [data-action=close]");
  const assignTo = taskId => ({ op: "assign", taskId, recordIds: ["r"] });
  const moved = await send({ revision: (await read("overview")).revision, confirmed: true,
    summary: "迁回项目的零碎工作", actions: [assignTo("misc")] });
  assert.ok(!moved.isError, moved.content[0].text);
  await win.waitForFunction(() => !loading && state.records[0].taskId === "misc");
  const deletion = await send({ revision: (await read("overview")).revision, confirmed: true,
    summary: "迁出并删除空项目", actions: [assignTo("beta"), { op: "delete", id: "empty" }] });
  assert.ok(!deletion.isError, deletion.content[0].text);
  await win.waitForFunction(() => !loading && !state.nodes.some(n => ["empty", "misc"].includes(n.id)));
  await win.keyboard.press(modifier + "+z");
  await win.waitForFunction(() => state.nodes.some(n => n.id === "empty") &&
    state.nodes.some(n => n.id === "misc" && n.parentId === "empty"));
  assert.equal((await read("records")).rows[0].taskId, "misc");
});

test("一键配置 Codex：取消不写入，确认一次完成开启、注册、安装，重置后可修复",async t=>{
  const {win,instance,root}=await isolatedDesktop(t,true);
  await win.waitForSelector(".app-shell:not([inert])");
  const config=path.join(root,".codex","config.toml");
  const skill=path.join(root,".agents","skills","daily-review","SKILL.md");
  await instance.evaluate(({Menu,dialog})=>{
    dialog.showMessageBox=async()=>({response:0});
    Menu.getApplicationMenu().items.find(i=>i.label==="设置").submenu.items.find(i=>i.label==="AI 辅助复盘").click();
  });
  const click=async key=>{
    await win.click("#assistant:not([inert]) [data-action="+key+"]");
    await win.waitForSelector("#assistant:not([inert])");
  };
  await click("install");
  assert.ok(!fs.existsSync(config) && !fs.existsSync(skill));
  await instance.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
  await click("install");
  assert.match(await win.locator("#assistant output").textContent(),/已配置连接/);
  assert.ok(await win.locator("#assistant input").isChecked());
  const before=fs.readFileSync(config,"utf8");
  assert.equal(fs.readFileSync(skill,"utf8"),fs.readFileSync("daily-review/SKILL.md","utf8"));
  await click("reset");
  assert.match(await win.locator("#assistant [data-codex]").textContent(),/待配置/);
  await click("install");
  const after=fs.readFileSync(config,"utf8");
  assert.ok(before!==after);
  assert.equal(after.split("[mcp_servers.daily]").length,2);
  assert.match(await win.locator("#assistant [data-codex]").textContent(),/连接已配置/);
});

test("时间片编辑可迁入已完成工作，新增仍隐藏；工作树允许合并到该目标", async()=>{
  const fixture=structuredClone(data);
  const completedAt="2026-12-28T10:00:00Z";
  Object.assign(fixture.nodes.find(n=>n.id==="alpha"),{done:true,completedAt});
  await page.evaluate(input=>dailyWorkStorage.saveState(input),fixture);
  await page.reload();
  await page.click('.nav-item[data-view="timeline"]');
  const target=page.locator('#timeline-tree-rows [data-task-id="alpha"]');
  await block.waitFor();
  assert.equal(await target.count(),0);
  await block.click();
  await project.click();
  assert.equal(await target.count(),1);
  await target.click();
  await page.click('#entry-form [type=submit]');
  await page.waitForFunction(()=>state.records[0].taskId==="alpha");
  assert.equal(await target.count(),0);
  await requestMerge();
  await page.click('#message-dialog [value="ok"]');
  await page.waitForFunction(()=>!state.nodes.some(n=>n.id==="beta"));
  const saved=JSON.parse(fs.readFileSync(file));
  assert.equal(saved.nodes.find(n=>n.id==="alpha").completedAt,completedAt);
  assert.deepEqual(saved.plans,fixture.plans);
});

test("拖拽已有时间片可迁入归档项目，结束拖拽后恢复新增范围", async () => {
  const fixture = structuredClone(data);
  fixture.nodes.find(n => n.id === "p").archived = true;
  await page.evaluate(input => dailyWorkStorage.saveState(input), fixture);
  await page.reload();
  await page.click('.nav-item[data-view="timeline"]');
  await block.waitFor();
  assert.equal(await project.count(), 0);
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await block.dispatchEvent("dragstart", { dataTransfer });
  await project.dispatchEvent("dragover", { dataTransfer });
  const target = page.locator('#timeline-tree-rows [data-task-id="alpha"]');
  await target.waitFor();
  await target.dispatchEvent("drop", { dataTransfer });
  await block.dispatchEvent("dragend", { dataTransfer });
  await dataTransfer.dispose();
  await page.waitForFunction(() => state.records[0].taskId === "alpha");
  assert.equal(await project.count(), 0);
  assert.equal(await page.evaluate(() => state.nodes.find(n => n.id === "p").archived), true);
});
