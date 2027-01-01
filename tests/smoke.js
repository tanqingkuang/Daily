const { _electron: electron } = require("playwright");
const entryPoint = require("./electron-entry");
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { TEMP_TASK } = require("../migrate");

const root = path.resolve(__dirname, "..");
const portableDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "daily-smoke-"));
const windowStateFile = path.join(portableDataDir, "window-state.json");
const testDataFile = path.join(portableDataDir, "test-data.json");

async function switchView(page, viewName) {
  await page.locator(`.nav-item[data-view="${viewName}"]`).click();
}

const entry = (page, name) => page.locator(`#entry-form [name="${name}"]`);
const treeTask = (page, id) => page.locator(`#timeline-tree-rows [data-task-id="${id}"]`);
const calendarRecords = (page) => page.locator("#timeline-list [data-record-id]");

async function selectTreeTask(page, id) {
  const row = treeTask(page, id).last();
  await row.evaluate((element) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (parent.matches("details")) parent.open = true;
    }
  });
  await row.click();
  assert.strictEqual(await row.getAttribute("aria-pressed"), "true");
}

async function checkOnlyWindow(instance, page) {
  const quiet = entryPoint.length > 1;
  const target = await instance.browserWindow(page);
  for (let retry = 0; retry < 100; retry++) {
    const ready = await target.evaluate((win, quiet) =>
      quiet ? win.requestedVisible : win.isVisible(), quiet);
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const windows = await instance.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map(w => ({
      id: w.id, visible: w.isVisible(), requested: w.requestedVisible, focused: w.isFocused(),
    })));
  if (quiet) assert(windows.every(w => !w.visible && !w.focused));
  assert.deepStrictEqual(windows.filter(w => quiet ? w.requested : w.visible).map(w => w.id),
    [await target.evaluate(win => win.id)]);
}

async function main() {
  const launchOptions = {
    args: ["--disable-gpu", "--disable-software-rasterizer", `--user-data-dir=${path.join(portableDataDir, "profile")}`, ...entryPoint],
    cwd: root,
    env: {
      ...process.env,
      WINDOW_STATE_FILE: windowStateFile,
      DATA_FILE: "test-data.json",
      PORTABLE_EXECUTABLE_DIR: portableDataDir,
    },
  };
  const electronApp = await electron.launch(launchOptions);
  const page = await electronApp.firstWindow();
  await checkOnlyWindow(electronApp, page);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  try {
    const menu = await electronApp.evaluate(({ Menu }) => {
      const items = Menu.getApplicationMenu().items;
      const containsDevTools = (entries) => entries.some((item) =>
        item.role === "toggledevtools" || /开发者工具|developer tools/i.test(item.label) ||
        (item.submenu && containsDevTools(item.submenu.items)));
      return {
        labels: items.map((item) => item.label),
        hasDevTools: containsDevTools(items),
        loginEnabled: items.find((item) => item.label === "设置")?.submenu.items[0].enabled,
      };
    });
    const expectedLabels = process.platform === "darwin"
      ? ["每日工作记录", "编辑", "设置", "帮助"]
      : ["编辑", "设置", "帮助"];
    assert.deepStrictEqual(menu.labels, expectedLabels);
    assert.strictEqual(menu.hasDevTools, false);
    assert.strictEqual(menu.loginEnabled, false);

    await page.waitForSelector(".app-shell:not([inert]) #entry-form", { timeout: 10000 });
    const appVersion = await electronApp.evaluate(({ app }) => app.getVersion());
    await page.locator(".version-badge").waitFor();
    assert.strictEqual(await page.textContent(".version-badge"), "V" + appVersion);

    const openManual = () => electronApp.evaluate(({ Menu }) => {
      const help = Menu.getApplicationMenu().items.find(item => item.label === "帮助");
      help.submenu.items.find(item => item.label === "用户手册").click();
    });
    await entry(page, "content").fill("未保存的记录");
    const [manual] = await Promise.all([electronApp.waitForEvent("window"), openManual()]);
    await manual.locator("h1").waitFor();
    assert.deepEqual(await manual.locator("h2").allTextContents(), ["一、设计理念", "二、场景指南", "三、基本概念与关系"]);
    assert.equal(await manual.locator("table tbody tr").count(), 3);
    await manual.getByRole("link", { name: "场景指南" }).click();
    await manual.waitForFunction(() => window.scrollY > 0);
    await openManual();
    assert.equal(electronApp.windows().length, 2);
    await manual.close();
    assert.equal(await entry(page, "content").inputValue(), "未保存的记录");
    await entry(page, "content").fill("");

    const lastSaved = await page.evaluate(async () => {
      const storage = window.dailyWorkStorage;
      const data = await storage.loadState();
      await Promise.all(Array.from({ length: 20 }, (_, i) => storage.saveState({
        ...data, nodes: [{ ...data.nodes[0], order: i }],
      })));
      return storage.loadState();
    });
    assert.strictEqual(lastSaved.nodes[0].order, 19);

    const today = await page.evaluate(() => todayString());
    assert.deepStrictEqual(await page.evaluate(() =>
      ["2027-01-03", "2026-12-27", "2026-12-20", "2026-11-29", "2027-01-04"]
        .map((day) => weekLabel(day, "2026-12-28").label)
    ), ["本周", "上周", "2周前", "5周前", "下周"]);
    const navDate = page.locator("#timeline-date");
    const sidebarToday = await page.locator(".sidebar .eyebrow").textContent();
    await navDate.fill("2027-01-01");
    await page.click('[data-step="-1"]');
    assert.equal(await navDate.inputValue(), "2026-12-31");
    assert.equal(await page.textContent("#weekday"), "周四");
    assert.equal(await page.locator(".sidebar .eyebrow").textContent(), sidebarToday);
    await page.click('[data-step="1"]');
    assert.equal(await navDate.inputValue(), "2027-01-01");
    await entry(page, "content").fill("保留草稿");
    await page.click('[data-step="-1"]');
    await page.click('#message-dialog [value="cancel"]');
    assert.equal(await navDate.inputValue(), "2027-01-01");
    assert.equal(await entry(page, "content").inputValue(), "保留草稿");
    await page.click('[data-step="-1"]');
    await page.click('#message-dialog [value="ok"]');
    await page.click('[data-step="0"]');
    assert.equal(await navDate.inputValue(), today);
    assert(await page.locator('[data-step="0"]').isDisabled());
    const allocations = await page.evaluate(() => {
      const allocate = (times) => {
        const records = times.map(([start, end]) => ({ start, end }));
        const { total, byRecord } = allocateMinutes(records);
        return [total, ...records.map((record) => byRecord.get(record))];
      };
      return [
        allocate([["09:00", "09:30"], ["09:30", "10:45"], ["10:00", "11:00"], ["11:00", "12:00"]]),
        allocate([["09:00", "09:30"], ["10:00", "11:00"]]),
        allocate(Array.from({ length: 3 }, () => ["09:00", "09:30"])),
      ];
    });
    assert.deepStrictEqual(allocations, [[180, 30, 52.5, 37.5, 60], [90, 30, 60], [30, 10, 10, 10]]);
    const createdAt = TEMP_TASK.createdAt;
    const fixture = {
      schemaVersion: 4, growth: { nodes: [], edges: [] }, plans: { [today]: [] },
      nodes: [
        TEMP_TASK,
        { id: "dev", kind: "direction", name: "开发实现", parentId: null, order: 2, createdAt },
        { id: "review", kind: "direction", name: "需求沟通", parentId: null, order: 1, createdAt },
        { id: "tool", kind: "project", name: "每日工作记录工具 <script>bad()</script>", parentId: "dev", archived: true, order: 0, createdAt },
        { id: "meeting", kind: "project", name: "产品", parentId: "review", order: 0, createdAt },
        { id: "work-smoke-001", kind: "task", name: "零碎工作", systemRole: "misc", taskType: "standing", parentId: "tool", order: 0, createdAt },
        { id: "work-smoke-002", kind: "task", name: "需求评审", parentId: "meeting", order: 0, createdAt },
        { id: "done", kind: "task", name: "已验收事项", parentId: "meeting", done: true, order: 1, createdAt },
      ],
      records: [{
        id: "record-smoke-001", date: today, taskId: "work-smoke-001",
        content: "<b>Playwright 自验证流程开发。</b>",
        note: '<img src=x onerror="window.__xss = true">',
        start: "08:30", end: "09:15",
      }],
    };
    await page.evaluate((data) => window.dailyWorkStorage.saveState(data), fixture);
    await page.reload();
    await page.waitForSelector(".app-shell:not([inert]) #entry-form", { timeout: 10000 });
    assert.strictEqual(await page.locator('script[src^="https://unpkg.com"]').count(), 0);
    assert(!(await page.locator(".nav-list").textContent()).includes("JSON 数据"));

    // 时间输入归一化：兼容 9:00 / 9：00 / 9:0 / 裸数字等写法
    const timeCases = await page.evaluate(() => {
      const inputs = ["09:00", "9:00", "9：00", "9:0", "9", "930", "0930", " 9:00 ", "12:5", "25:00", "9:99", "abc", ""];
      return inputs.map((value) => [value, window.normalizeTime(value)]);
    });
    const expectedTimes = {
      "09:00": "09:00",
      "9:00": "09:00",
      "9：00": "09:00",
      "9:0": "09:00",
      "9": "09:00",
      "930": "09:30",
      "0930": "09:30",
      " 9:00 ": "09:00",
      "12:5": "12:05",
      "25:00": null,
      "9:99": null,
      abc: null,
      "": null,
    };
    for (const [input, output] of timeCases) {
      assert.strictEqual(output, expectedTimes[input], `normalizeTime(${JSON.stringify(input)}) => ${JSON.stringify(output)}`);
    }

    assert.deepStrictEqual(await page.locator(".nav-item").evaluateAll((items) => items.map((item) => item.dataset.view)),
      ["work-items", "plan", "timeline", "review"]);
    assert.strictEqual(await page.locator(".nav-item.active").getAttribute("data-view"), "timeline");
    assert(await page.locator("#timeline-view").isVisible());
    assert(await page.locator("#entry-delete").isDisabled());
    const search = page.locator("#timeline-tree-search");
    await search.fill("不存在");
    assert.strictEqual(await page.locator("#timeline-tree-rows [data-task-id]").count(), 0);
    await search.fill("需求");
    assert.strictEqual(await treeTask(page, "work-smoke-002").count(), 1);
    await search.fill("产品");
    assert.strictEqual(await treeTask(page, "done").count(), 0);
    await search.fill("");
    assert.strictEqual(await treeTask(page, "work-smoke-001").count(), 0);
    await selectTreeTask(page, "task-temp");
    assert.strictEqual(await page.textContent("#entry-task-path"), "未整理 / 零碎工作");
    assert.strictEqual(await entry(page, "taskId").inputValue(), "task-temp");

    await switchView(page, "work-items");
    assert.strictEqual(await page.locator(".tree-archive[open]").count(), 0);
    assert((await page.locator("#work-map").textContent()).includes("未整理"));
    await switchView(page, "timeline");
    await page.waitForSelector("#timeline-list");
    assert((await page.locator("#timeline-list").textContent()).includes("Playwright 自验证流程开发。"));
    assert((await page.locator("#timeline-list").textContent()).includes("<b>Playwright 自验证流程开发。</b>"));
    const initialRecord = page.locator('[data-record-id="record-smoke-001"] [data-action="edit-record"]');
    assert((await initialRecord.getAttribute("title")).includes("开发实现 / 每日工作记录工具 <script>bad()</script> / 零碎工作"));
    assert.strictEqual(await page.locator("#timeline-list img").count(), 0);
    assert.strictEqual(await page.locator("#timeline-list script").count(), 0);
    await page.locator('[data-action="edit-record"][data-id="record-smoke-001"]').click();
    assert.strictEqual(await page.textContent("#entry-title"), "编辑时间片");
    assert.strictEqual(await page.inputValue('#entry-form [name="taskId"]'), "work-smoke-001");
    assert.strictEqual(await page.textContent("#entry-task-path"),
      "开发实现 / 每日工作记录工具 <script>bad()</script> / 零碎工作（已归档）");
    assert.strictEqual(await page.locator("#timeline-list .calendar-editing").getAttribute("data-record-id"), "record-smoke-001");
    assert(await page.locator("#entry-delete").isEnabled());
    const originalContent = await entry(page, "content").inputValue();
    assert(originalContent.includes("Playwright 自验证流程开发。"));
    assert.strictEqual(await entry(page, "note").inputValue(), fixture.records[0].note);
    assert.strictEqual(await entry(page, "start").inputValue(), "08:30");
    assert.strictEqual(await entry(page, "end").inputValue(), "09:15");
    await page.keyboard.press("Escape");
    assert(await page.locator("#entry-delete").isDisabled());
    assert.strictEqual(await page.locator("#timeline-list .calendar-editing").count(), 0);
    await initialRecord.click();
    await entry(page, "content").fill(originalContent + "\n已编辑");
    await page.locator('#entry-form button[type="submit"]').click();
    await page.waitForFunction(() => document.querySelector("#entry-delete").disabled &&
      !document.querySelector("#timeline-list .calendar-editing"));
    const edited = JSON.parse(fs.readFileSync(testDataFile, "utf8")).records[0];
    assert.strictEqual(edited.taskId, "work-smoke-001");
    assert.strictEqual(edited.content, originalContent + "\n已编辑");
    await entry(page, "date").fill("2020-01-02");
    assert.strictEqual(await page.inputValue("#timeline-date"), "2020-01-02");
    assert.strictEqual(await calendarRecords(page).count(), 0);
    await page.locator("#timeline-date").fill(today);
    assert.strictEqual(await entry(page, "date").inputValue(), today);
    await initialRecord.waitFor();

    await switchView(page, "review");
    await page.selectOption("#review-period", "day");
    await page.selectOption("#review-level", "task");
    assert.equal(await page.inputValue("#review-start"), today);
    assert.equal(await page.getByRole("columnheader", { name: "工作内容" }).count(), 0);
    await page.check("#review-content");
    assert.deepStrictEqual(await page.locator(".review-table tbody tr td:first-child").allTextContents(), ["开发实现", "每日工作记录工具 <script>bad()</script>", "零碎工作"]);
    assert((await page.locator(".review-table tbody").textContent()).includes("Playwright 自验证流程开发。"));
    assert((await page.locator(".review-table tbody").textContent()).includes("<b>Playwright 自验证流程开发。</b>"));
    assert.strictEqual(await page.locator(".review-table tbody b").count(), 0);
    assert.strictEqual(await page.locator(".review-table tbody img").count(), 0);

    await page.getByRole("button", { name: "导出" }).click();
    await page.waitForSelector("#export-markdown");
    const markdown = await page.locator("#export-markdown").inputValue();
    assert(markdown.includes("# 工作统计汇报"));
    assert(markdown.includes("## 开发实现"));
    assert(markdown.includes("### 每日工作记录工具"));
    assert(markdown.includes("#### 零碎工作"));
    assert(markdown.includes("Playwright 自验证流程开发。"));

    // 新增记录端到端：宽松时间写法应被归一化，结束时间应同步到下次开始时间
    await page.locator("#close-export-modal").click();
    await switchView(page, "timeline");
    await selectTreeTask(page, "work-smoke-002");
    await page.locator('#entry-form textarea[name="content"]').fill("验证宽松时间输入与时间同步。");
    await page.locator('#entry-form input[name="start"]').fill("9:5");
    await page.locator('#entry-form input[name="end"]').fill("10:5");
    const submit = page.locator('#entry-form button[type="submit"]');
    const dialog = page.locator("#message-dialog");
    // 临时文件不可写时，保留输入，重试时只写入一条。
    await electronApp.evaluate(() => {
      const files = process.getBuiltinModule("fs/promises");
      const original = files.writeFile;
      files.writeFile = async () => {
        files.writeFile = original;
        throw new Error("模拟写入失败");
      };
    });
    await submit.click();
    await dialog.waitFor({ state: "visible" });
    assert((await dialog.textContent()).includes("保存失败"));
    assert.strictEqual(JSON.parse(fs.readFileSync(testDataFile, "utf8")).records.length, 1);
    await dialog.locator('[value="ok"]').click();
    await page.waitForFunction(() => !document.querySelector('#entry-form button[type="submit"]').disabled);
    assert.strictEqual(await page.locator('#entry-form textarea[name="content"]').inputValue(), "验证宽松时间输入与时间同步。");
    await electronApp.evaluate(() => {
      const files = process.getBuiltinModule("fs/promises");
      const original = files.writeFile;
      files.writeFile = async (...args) => {
        files.writeFile = original;
        await new Promise((resolve) => setTimeout(resolve, 2000));
        return original(...args);
      };
    });
    await page.evaluate(() => {
      const form = document.querySelector("#entry-form");
      form.requestSubmit();
      form.requestSubmit();
    });
    await page.locator("#storage-notice").waitFor({ state: "visible", timeout: 4000 });
    assert((await page.textContent("#storage-notice")).includes("正在写入记录"));
    await page.locator('[data-view="review"]').click();
    await page.waitForSelector("#review-view.active");
    await page.locator('[data-view="timeline"]').click();
    // 保存后在时间管理页接续下一条记录
    await page.waitForFunction(
      () => document.querySelector("#timeline-list").textContent.includes("需求评审"),
      null, { timeout: 10000 }
    );
    assert(await page.locator("#timeline-view.active").count(), "新增后应停留在时间管理页");

    // 提交成功后，开始时间应同步为刚才的结束时间（10:05）
    assert.strictEqual(await page.locator('#entry-form input[name="start"]').inputValue(), "10:05");
    // 结束时间不晚于开始时间时拒绝保存。
    await page.fill('#entry-form [name="content"]', "反向时间");
    await page.fill('#entry-form [name="end"]', "09:00");
    await page.locator('#entry-form [type="submit"]').click();
    await page.locator("#message-dialog").getByText("结束时间需晚于开始时间。").waitFor();
    await page.locator('#message-dialog [value="ok"]').click();
    assert(!(await page.locator("#timeline-list").textContent()).includes("反向时间"));
    await page.fill('#entry-form [name="content"]', "");
    await page.fill('#entry-form [name="end"]', "");

    assert.strictEqual(await calendarRecords(page).count(), 2);
    assert((await page.textContent("#timeline-list")).includes("09:05–10:05"));
    assert((await page.textContent("#timeline-summary")).includes("实际记录 1.6h"));
    assert.strictEqual(await page.locator("#timeline-list .calendar-delete").count(), 0);

    await switchView(page, "timeline");
    const projectBlocks = (id) => page.locator(`[data-project="${id}"] [data-record-id]`);
    const widths = (locator) => locator.evaluateAll((blocks) =>
      blocks.map(({ style }) => [style.width, style.left]));
    assert.deepStrictEqual(await widths(projectBlocks("tool")), [["100%", "0%"]]);
    assert.deepStrictEqual(await widths(projectBlocks("meeting")), [["100%", "0%"]]);
    assert((await page.locator('[data-project="tool"]').textContent()).includes("开发实现 · 40min"));
    assert((await page.locator('[data-project="meeting"]').textContent()).includes("需求沟通 · 55min"));

    await page.evaluate(() => {
      const original = state.records.find((record) => record.id === "record-smoke-001");
      state.nodes.push({ id: "grid-floating", kind: "task", parentId: null, name: "浮动工作项", order: 0 });
      state.records.push(
        { ...original, id: "grid-overlap", end: "09:00" },
        { ...original, id: "grid-temp", taskId: "task-temp", start: "10:30", end: "11:00" },
        { ...original, id: "grid-floating-record", taskId: "grid-floating", start: "11:00", end: "11:30" },
      );
      refreshUi({ recordsOnly: true });
    });
    assert.deepStrictEqual(await widths(projectBlocks("tool")), [["50%", "0%"], ["50%", "50%"]]);
    assert.deepStrictEqual(await widths(projectBlocks("meeting")), [["100%", "0%"]]);
    assert.deepStrictEqual(await page.locator("[data-project]").evaluateAll((columns) =>
      columns.map((column) => column.dataset.project)), ["meeting", "tool", ""]);
    assert.deepStrictEqual(await projectBlocks("").evaluateAll((blocks) =>
      blocks.map((block) => block.dataset.recordId)), ["grid-temp", "grid-floating-record"]);
    assert((await page.locator('[data-project=""]').textContent()).includes("未整理"));
    const gap = page.locator('[data-action="fill-gap"][data-start="10:05"]');
    assert.strictEqual(await gap.textContent(), "10:05–10:30 未记录");
    assert(await gap.evaluate((block) => {
      const columns = [...document.querySelectorAll("[data-project]")];
      const { left, right } = block.getBoundingClientRect();
      return Math.abs(left - columns[0].getBoundingClientRect().left) < 1 &&
        Math.abs(right - columns.at(-1).getBoundingClientRect().right) < 1;
    }));
    await gap.click();
    assert.strictEqual(await page.textContent("#entry-title"), "新增时间片");
    assert.strictEqual(await page.inputValue('#entry-form [name="date"]'), today);
    assert.strictEqual(await page.inputValue('#entry-form [name="start"]'), "10:05");
    assert.strictEqual(await page.inputValue('#entry-form [name="end"]'), "10:30");
    assert(await page.locator('#entry-form [name="content"]').evaluate((input) => input === document.activeElement));
    await page.evaluate(() => {
      state.records = state.records.filter((record) => !record.id.startsWith("grid-"));
      state.nodes = state.nodes.filter((node) => node.id !== "grid-floating");
      resetEntryForm("10:05");
      refreshUi({ recordsOnly: true });
    });

    // 统计筛选：关闭类型后，该类型和关联工作保留展示但置为未选，并从统计与导出中排除
    await switchView(page, "review");
    assert.equal(await page.textContent(".review-metrics dd"), "1h35min");
    await page.getByRole("checkbox", { name: "需求沟通", exact: true }).uncheck();
    await page.waitForFunction(() => document.querySelector(".review-metrics dd").textContent === "45min");
    await page.getByRole("button", { name: "导出" }).click();
    await page.waitForSelector("#export-markdown");
    let filteredMarkdown = await page.locator("#export-markdown").inputValue();
    assert.equal(filteredMarkdown, await page.evaluate(() => DailyReports.markdown(
      DailyReports.summarize(state.records, work.nodePath, {
        start: reviewControl("start").value, end: reviewControl("end").value,
      }, { excludedTypes: new Set(["review"]), excludedWorkItems: new Set() }))));
    assert(filteredMarkdown.includes("每日工作记录工具"));
    assert(!filteredMarkdown.includes("需求评审"));
    assert(!filteredMarkdown.includes("验证宽松时间输入与时间同步。"));
    await page.locator("#close-export-modal").click();

    // 统计筛选：关闭关联工作后，总时长、类型占比和导出内容都应基于剩余记录重新计算
    await page.getByRole("checkbox", { name: "需求沟通", exact: true }).check();
    await page.getByRole("checkbox", { name: "每日工作记录工具 <script>bad()</script>", exact: true }).uncheck();
    await page.waitForFunction(() => document.querySelector(".review-metrics dd").textContent === "1h");
    await page.getByRole("button", { name: "导出" }).click();
    await page.waitForSelector("#export-markdown");
    filteredMarkdown = await page.locator("#export-markdown").inputValue();
    assert(!filteredMarkdown.includes("每日工作记录工具"));
    assert(!filteredMarkdown.includes("Playwright 自验证流程开发。"));
    assert(filteredMarkdown.includes("需求评审"));
    assert(filteredMarkdown.includes("验证宽松时间输入与时间同步。"));
    await page.locator("#close-export-modal").click();

    await page.getByRole("checkbox", { name: "每日工作记录工具 <script>bad()</script>", exact: true }).check();
    await switchView(page, "work-items");
    async function treeAction(row, name) {
      await row.click({ button: "right" });
      await page.locator("#tree-menu").getByRole("button", { name, exact: true }).click();
    }
    const meeting = page.locator('[data-node="meeting"]');
    assert.strictEqual(await page.locator('[data-node="review"].tree-direction').count(), 1);
    assert.strictEqual(await meeting.locator('.tree-project-icon[aria-hidden="true"]').textContent(), "📁");
    assert.strictEqual(await page.locator('[data-node="review"] .tree-toggle').getAttribute("aria-expanded"), "true");
    assert.strictEqual(await meeting.locator(".tree-toggle").getAttribute("aria-expanded"), "false");
    assert.strictEqual(await page.locator('[data-node="work-smoke-002"]').count(), 0);
    assert.strictEqual(await page.locator('[data-floating] .tree-toggle').getAttribute("aria-expanded"), "true");
    assert.strictEqual(await page.locator('.tree-row button:not(.tree-toggle):not(.tree-add), .tree-row a').count(), 0);
    for (const add of await page.locator('.tree-row[data-node="meeting"] .tree-add').all()) assert.strictEqual(await add.isVisible(), false);
    await page.locator(".tree-archive summary").click();
    const toolRow = page.locator('[data-node="tool"]');
    await treeAction(toolRow, "取消归档");
    await page.locator('.tree-archive [data-node="tool"]').waitFor({ state: "detached" });
    await switchView(page, "timeline");
    await selectTreeTask(page, "work-smoke-001");
    await switchView(page, "work-items");
    await treeAction(toolRow, "归档");
    await dialog.getByText(/放弃.*未保存/).waitFor();
    await dialog.locator('[value="ok"]').click();
    await page.locator(".tree-archive summary").waitFor();
    assert.strictEqual(JSON.parse(fs.readFileSync(testDataFile, "utf8")).nodes.find((node) => node.id === "tool").archived, true);

    await meeting.locator(".tree-toggle").click();
    const completed = page.locator('.tree-completed[data-completed="node:meeting"]');
    await completed.getByText("已完成（1）", { exact: true }).waitFor();
    assert.strictEqual(await completed.evaluate((group) => group.open), false);
    const reviewTask = page.locator('#work-map [data-node="work-smoke-002"]');
    const doneName = reviewTask.locator(".tree-name.tree-done");
    assert.strictEqual(await reviewTask.getByRole("checkbox").count(), 0);
    async function toggleTodo(id, done) {
      await switchView(page, "plan");
      const parent = page.locator(done ? "#plan-pool" : "#plan-list");
      if (!done) await parent.locator("summary").click();
      await parent.locator(`[data-node="${id}"] input`).click();
      await page.waitForFunction(({ id, done }) => Boolean(state.nodes.find(n => n.id === id).done) === done, { id, done });
      await switchView(page, "work-items");
    }
    const persistedReview = () => JSON.parse(fs.readFileSync(testDataFile, "utf8")).nodes
      .find((node) => node.id === "work-smoke-002");
    await toggleTodo("work-smoke-002", true);
    await completed.getByText("已完成（2）", { exact: true }).click();
    await completed.locator('[data-node="work-smoke-002"]').waitFor();
    await doneName.waitFor();
    assert.strictEqual(persistedReview().done, true);
    await switchView(page, "timeline");
    assert.strictEqual(await treeTask(page, "work-smoke-002").count(), 0);
    await page.locator('[data-project="meeting"] [data-action="edit-record"]').click();
    assert.strictEqual(await page.inputValue('#entry-form [name="taskId"]'), "work-smoke-002");
    assert.strictEqual(await page.textContent("#entry-task-path"), "需求沟通 / 产品 / 需求评审（已完成）");
    await page.keyboard.press("Escape");
    await switchView(page, "work-items");
    await toggleTodo("work-smoke-002", false);
    await doneName.waitFor({ state: "detached" });
    await completed.getByText("已完成（1）", { exact: true }).waitFor();
    await completed.locator('[data-node="work-smoke-002"]').waitFor({ state: "detached" });
    assert(!Object.hasOwn(persistedReview(), "done"));

    const saved = JSON.parse(fs.readFileSync(testDataFile, "utf8"));
    assert.strictEqual(saved.records.length, 2);
    const addedRecord = saved.records.find((record) => record.id !== "record-smoke-001");
    assert(addedRecord, "应写入新增记录");
    assert.strictEqual(addedRecord.taskId, "work-smoke-002");
    assert.strictEqual(addedRecord.start, "09:05");
    assert.strictEqual(addedRecord.end, "10:05");
    await switchView(page, "timeline");
    const deleteButton = page.locator("#entry-delete");
    await calendarRecords(page).first().locator("[data-action=edit-record]").click();
    await deleteButton.click();
    await dialog.waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.strictEqual(await calendarRecords(page).count(), 2);
    await deleteButton.click();
    await dialog.locator('[value="ok"]').click();
    await page.waitForFunction(() => document.querySelectorAll("#timeline-list [data-record-id]").length === 1);
    assert(await deleteButton.isDisabled());
    assert.strictEqual(await page.textContent("#entry-title"), "新增时间片");
    assert.strictEqual(JSON.parse(fs.readFileSync(testDataFile, "utf8")).records.length, 1);
    const validData = fs.readFileSync(testDataFile, "utf8");
    fs.writeFileSync(testDataFile, "{");
    await page.reload();
    await page.waitForSelector("#retry-load");
    assert(await page.locator(".app-shell").evaluate((shell) => shell.inert));
    assert.strictEqual(fs.readFileSync(testDataFile, "utf8"), "{");
    const malformed = JSON.parse(validData);
    delete malformed.records[0].start;
    fs.writeFileSync(testDataFile, JSON.stringify(malformed));
    await page.click("#retry-load");
    await page.waitForSelector("#retry-load", { timeout: 3000 });
    assert.strictEqual(fs.readFileSync(testDataFile, "utf8"), JSON.stringify(malformed));
    fs.writeFileSync(testDataFile, validData);
    await page.locator("#retry-load").click();
    await page.waitForSelector(".app-shell:not([inert])");
    await switchView(page, "timeline");
    assert.strictEqual(await calendarRecords(page).count(), 1);
    // 从新建类型、关联工作到连续录入，最后检查各页延迟刷新的数据。
    await switchView(page, "work-items");
    async function createNode(target, name, action) {
      if (action) await treeAction(target, action);
      else await target.click();
      await page.locator("dialog[open] [name=name]").fill(name);
      await page.locator("dialog[open] [type=submit]").click();
      const row = page.locator("#work-map .tree-row").filter({ hasText: name });
      await row.waitFor();
      return row;
    }
    const directionRow = await createNode(page.locator("#add-direction"), "连续录入");
    const projectRow = await createNode(directionRow, "录入项目", "新建项目");
    const projectId = await projectRow.getAttribute("data-node");
    await projectRow.dragTo(page.locator('[data-node="dev"]'));
    await page.waitForFunction((id) => state.nodes.find((node) => node.id === id).parentId === "dev", projectId);
    const directionId = await directionRow.getAttribute("data-node");
    await projectRow.dragTo(directionRow);
    await page.waitForFunction(({ id, parent }) => state.nodes.find((node) => node.id === id).parentId === parent,
      { id: projectId, parent: directionId });
    assert.strictEqual(await projectRow.locator(".tree-toggle").getAttribute("aria-expanded"), "false");
    await projectRow.locator(".tree-toggle").click();
    const taskRow = await createNode(projectRow, "录入测试", "新建工作项");
    const taskId = await taskRow.getAttribute("data-node");
    const renamed = page.locator(`#work-map [data-node="${taskId}"]`);
    const persistedTask = () => JSON.parse(fs.readFileSync(testDataFile, "utf8")).nodes.find((node) => node.id === taskId);
    const taskDialog = page.locator("#task-dialog");
    const taskName = taskDialog.getByRole("textbox", { name: "名称" });
    const taskPriority = taskDialog.getByRole("button", { name: "中", exact: true });
    const tomorrowPill = taskDialog.getByRole("button", { name: "明天", exact: true });
    const customDatePill = taskDialog.locator('[data-date="custom"]');
    const taskDeadline = taskDialog.locator('[name="deadline"]');
    const taskDescription = taskDialog.locator('[name="description"]');
    const saveTask = taskDialog.getByRole("button", { name: "保存", exact: true });
    const { deadlineDay, customDay, customLabel } = await page.evaluate(() => {
      const date = new Date();
      const year = date.getFullYear();
      date.setDate(date.getDate() + 1);
      const deadlineDay = formatDate(date);
      date.setDate(date.getDate() + 9);
      const customDay = formatDate(date);
      return { deadlineDay, customDay, customLabel: date.getFullYear() === year ? customDay.slice(5) : customDay };
    });

    await renamed.locator(".tree-name").dblclick();
    await taskName.fill("   ");
    await saveTask.click();
    assert(await taskDialog.isVisible());
    assert.strictEqual(persistedTask().name, "录入测试");
    await taskName.fill("放弃改名");
    await taskDialog.getByRole("button", { name: "取消", exact: true }).click();
    assert.strictEqual(persistedTask().name, "录入测试");

    const fixedTask = page.locator('#work-map [data-node="task-temp"]');
    assert.strictEqual(await fixedTask.getByRole("checkbox").count(), 0);
    await fixedTask.locator(".tree-name").dblclick();
    assert(!(await taskDialog.isVisible()));
    assert.strictEqual(await page.locator(".tree-name-input").count(), 0);

    await renamed.locator(".tree-duration").dblclick();
    await taskPriority.click();
    assert.strictEqual(await taskPriority.getAttribute("aria-pressed"), "true");
    await taskName.fill("连续录入测试项");
    await taskDescription.fill("工作项设置测试");
    await tomorrowPill.click();
    await taskName.press("Enter");
    await renamed.getByText("连续录入测试项", { exact: true }).waitFor();
    await renamed.and(page.locator(".tree-priority-medium")).waitFor();
    await renamed.getByText("明天到期", { exact: true }).waitFor();
    assert.strictEqual(await renamed.evaluate((row) => getComputedStyle(row).borderInlineStartColor), "rgb(245, 158, 11)");
    assert.match(await renamed.locator(".tree-name").getAttribute("title"), /^工作项设置测试\n双击打开设置，右键/);
    const { name, priority, deadline, description } = persistedTask();
    assert.deepStrictEqual({ name, priority, deadline, description }, {
      name: "连续录入测试项", priority: "medium", deadline: deadlineDay, description: "工作项设置测试",
    });

    await treeAction(renamed, "设置…");
    assert.strictEqual(await taskPriority.getAttribute("aria-pressed"), "true");
    assert.strictEqual(await tomorrowPill.getAttribute("aria-pressed"), "true");
    await customDatePill.click();
    await taskDeadline.fill(customDay);
    await taskDeadline.dispatchEvent("change");
    assert.strictEqual(await customDatePill.textContent(), customLabel + " ˅");
    assert.strictEqual(await customDatePill.getAttribute("aria-pressed"), "true");
    await taskDialog.getByRole("button", { name: "没有日期", exact: true }).click();
    await taskPriority.click();
    assert.strictEqual(await taskPriority.getAttribute("aria-pressed"), "false");
    await saveTask.click();
    await renamed.and(page.locator(":not(.tree-priority-medium)")).waitFor();
    await renamed.locator(".tree-deadline").waitFor({ state: "detached" });
    assert(!Object.hasOwn(persistedTask(), "priority"));
    assert(!Object.hasOwn(persistedTask(), "deadline"));

    const taskCompleted = page.locator(`.tree-completed[data-completed="node:${projectId}"]`);
    await toggleTodo(taskId, true);
    await taskCompleted.getByText("已完成（1）", { exact: true }).click();
    await taskCompleted.locator(`[data-node="${taskId}"]`).waitFor();
    await toggleTodo(taskId, false);
    await taskCompleted.waitFor({ state: "detached" });

    assert.deepStrictEqual(await page.evaluate(() => {
      const today = new Date(2026, 11, 17);
      return [
        ["2026-12-14", false], ["2026-12-17", false], ["2026-12-18", false],
        ["2026-12-20", false], ["2027-01-02", false], ["2026-12-14", true],
      ].map(([date, done]) => deadlineStatus(date, done, today).text);
    }), ["⚠ 已过期 3 天", "⏰ 今天到期", "明天到期", "12-20 到期", "2027-01-02 到期", "12-14"]);
    for (const row of [directionId, projectId].map((id) => page.locator(`[data-node="${id}"]`))) {
      await row.click({ button: "right" });
      const menu = page.locator("#tree-menu");
      await menu.waitFor();
      assert.strictEqual(await menu.getByRole("button", { name: "重命名", exact: true }).count(), 0);
      await page.keyboard.press("Escape");
      await row.locator(".tree-name").dblclick();
      const inlineName = row.getByRole("textbox", { name: "名称" });
      await inlineName.fill("放弃改名");
      await inlineName.press("Escape");
      await row.locator(".tree-name").waitFor();
    }
    await projectRow.hover();
    await projectRow.getByRole("button", { name: "新建工作项" }).click();
    await taskName.fill("加号新建项");
    await saveTask.click();
    await page.waitForFunction((parent) => state.nodes.some((node) =>
      node.parentId === parent && node.kind === "task" && node.name === "加号新建项"), projectId);
    assert.strictEqual(await page.evaluate((parent) => nodeChildren("task", parent)[0].name, projectId), "加号新建项");
    await renamed.dragTo(page.locator("[data-floating]"));
    await page.waitForFunction((id) => state.nodes.find((node) => node.id === id).parentId === null, taskId);
    // 「未整理」置顶，并以角标提示待整理数量。
    assert(await page.locator("#work-map > :first-child > .tree-row").first().evaluate((row) => row.hasAttribute("data-floating")));
    const unsortedCount = await page.evaluate(() => nodeChildren("task", null).filter((node) => !node.fixed && !node.archived && !node.done).length);
    assert.strictEqual(await page.locator("[data-floating] .tree-badge").textContent(), `${unsortedCount} 待整理`);
    await renamed.dragTo(projectRow);
    await page.waitForFunction(({ id, parent }) => state.nodes.find((node) => node.id === id).parentId === parent,
      { id: taskId, parent: projectId });
    const disposable = await createNode(page.locator("[data-floating]"), "待删除工作项", "新建工作项");
    await treeAction(disposable, "删除");
    await dialog.locator('[value="cancel"]').click();
    await disposable.click({ trial: true, timeout: 3000 });
    assert.equal(await dialog.isVisible(), false);
    await treeAction(disposable, "删除");
    await dialog.locator('[value="ok"]').click();
    await disposable.waitFor({ state: "detached" });
    assert.equal(await dialog.isVisible(), false);
    await switchView(page, "timeline");
    await calendarRecords(page).first().locator("[data-action=edit-record]").click();
    await page.keyboard.press("Escape");
    assert.strictEqual(await page.inputValue('#entry-form [name="start"]'), "09:30");
    await page.fill('#entry-form [name="date"]', "");
    await submit.click();
    await dialog.waitFor({ state: "visible" });
    assert((await dialog.textContent()).includes("日期"));
    await page.keyboard.press("Escape");
    await page.fill('#entry-form [name="date"]', today);
    // 第一次点击保存时模拟目标文件短暂被占用，重试期间原文件应保持不变。
    await electronApp.evaluate(() => {
      const files = process.getBuiltinModule("fs/promises");
      const original = files.rename;
      let busy = 4;
      files.rename = async (...args) => {
        if (busy-- > 0) throw Object.assign(new Error("文件被占用"), { code: "EBUSY" });
        files.rename = original;
        return original(...args);
      };
    });
    for (let i = 1; i <= 10; i++) {
      await selectTreeTask(page, taskId);
      await page.fill('#entry-form [name="content"]', "第" + i + "条");
      await page.fill('#entry-form [name="start"]', "09:00");
      await page.fill('#entry-form [name="end"]', "09:05");
      await submit.click();
      if (i === 1) {
        await page.waitForFunction(() => document.querySelector("#storage-notice").textContent.includes("正在替换数据文件"), null, { timeout: 4000 });
        assert(await submit.isDisabled());
        assert.strictEqual(JSON.parse(fs.readFileSync(testDataFile, "utf8")).records.length, 1);
      }
      await page.waitForFunction(() => !document.querySelector('#entry-form [name="content"]').value);
    }
    await switchView(page, "timeline");
    assert.strictEqual(await calendarRecords(page).count(), 11);
    await switchView(page, "review");
    await page.selectOption("#review-level", "task");
    await page.check("#review-content");
    assert((await page.textContent(".review-table tbody")).includes("第10条"));
    await switchView(page, "work-items");
    assert((await page.textContent("#work-map")).includes("连续录入测试项"));
    assert.strictEqual(JSON.parse(fs.readFileSync(testDataFile, "utf8")).records.length, 11);
    await switchView(page, "timeline");
    await page.locator('[data-action="edit-record"]').first().click();
    await selectTreeTask(page, "task-temp");
    await submit.click();
    await page.locator('[data-project=""] [data-record-id]').first().waitFor();
    assert((await page.locator('[data-project=""]').textContent()).includes("零碎工作"));
    // 在首次读取和创建空文件之间模拟云盘恢复已有数据。
    await electronApp.evaluate(() => {
      const files = process.getBuiltinModule("fs/promises");
      const original = files.readFile;
      files.readFile = async (file, ...args) => {
        if (!String(file).endsWith("test-data.json")) return original(file, ...args);
        files.readFile = original;
        throw Object.assign(new Error("暂时找不到文件"), { code: "ENOENT" });
      };
    });
    const restored = await page.evaluate(() => window.dailyWorkStorage.loadState());
    assert.strictEqual(restored.records.length, 11);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(testDataFile, "utf8")), restored);
    const miniWindow = electronApp.waitForEvent("window");
    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
    const mini = await miniWindow;
    mini.on("pageerror", (error) => errors.push(error.message));
    await mini.waitForFunction(() => typeof expandMini === "function" && !loading);
    await mini.locator("#mini-ball").waitFor();
    assert.strictEqual(await mini.locator("#mini-ball").textContent(),
      await mini.evaluate(() => ballElapsed(state.records)));
    assert.deepStrictEqual(await mini.evaluate(() => {
      const now = new Date(2026, 11, 17, 16, 10);
      const records = [
        { date: "2026-12-17", end: "15:30" },
        { date: "2026-12-16", end: "23:59" },
        { date: "2026-12-17", end: "09:30" },
      ];
      return [ballElapsed(records, now), ballElapsed([], now),
        ballElapsed([{ date: "2026-12-17", end: "17:00" }], now)];
    }), ["0:40", "--", "--"]);
    assert.strictEqual(JSON.parse(fs.readFileSync(windowStateFile, "utf8")).mode, "ball");

    // 单击小球展开精简界面。
    await mini.locator("#mini-ball").click();
    await mini.locator("#mini-panel").waitFor();
    await mini.evaluate(() => { clockTime = () => "23:55"; });
    const miniQuick = mini.locator("#mini-quick-record");
    await miniQuick.waitFor();
    await miniQuick.locator('[data-task-id="task-temp"]').click();
    await miniQuick.locator('[data-quick-start]').click();
    // 时间框（原生时间选择）滚轮：鼠标在小时段调小时，在分钟段调分钟。
    const miniStart = miniQuick.locator('[name="start"]');
    assert.strictEqual(await miniStart.getAttribute("type"), "time");
    await miniStart.fill("23:48");
    const segmentX = await miniStart.evaluate((input) => {
      const style = getComputedStyle(input);
      return { hour: parseFloat(style.paddingLeft) + 4, minute: parseFloat(style.paddingLeft) + parseFloat(style.fontSize) * 2 };
    });
    await miniStart.hover({ position: { x: segmentX.minute, y: 8 } });
    await mini.mouse.wheel(0, -100);
    await mini.mouse.wheel(0, -100);
    assert.strictEqual(await miniStart.inputValue(), "23:50");
    await miniStart.hover({ position: { x: segmentX.hour, y: 8 } });
    await mini.mouse.wheel(0, 100);
    assert.strictEqual(await miniStart.inputValue(), "22:50");
    await miniStart.fill("23:50");
    await miniQuick.locator('[name="content"]').fill("精简模式快速录入");
    await miniQuick.locator('[name="content"]').press("Enter");
    await miniQuick.locator('[data-quick-status]').getByText("已记录 23:50–23:55").waitFor();
    const updated = JSON.parse(fs.readFileSync(testDataFile, "utf8"));
    assert.strictEqual(updated.records.length, 12);
    assert.strictEqual(updated.records.at(-1).content, "精简模式快速录入");
    assert.strictEqual(updated.records.at(-1).end, "23:55");

    assert.strictEqual(await mini.locator("#mini-recent").count(), 0);
    await mini.locator("#mini-full").click();
    await page.waitForFunction(() => !document.querySelector(".app-shell").inert);
    assert.strictEqual(JSON.parse(fs.readFileSync(windowStateFile, "utf8")).mode, "full");
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    await page.waitForFunction(() => state.records.length === 12);
    await page.click(".topbar");
    await page.keyboard.press(modifier + "+z");
    await page.waitForFunction(() => state.records.length === 11, null, { timeout: 3000 });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(testDataFile)), restored);
    await page.evaluate(() => window.dailyWorkWindow.mode("ball"));
    await mini.waitForFunction(() => !loading && state.records.length === 11);
    await mini.locator("#mini-ball").click();
    await mini.locator("#mini-summary").click();
    await mini.keyboard.press(modifier + "+Shift+z");
    await mini.waitForFunction(() => state.records.length === 12, null, { timeout: 3000 });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(testDataFile)), updated);
    await mini.evaluate(() => window.dailyWorkWindow.mode("full"));
    await page.waitForFunction(() => !loading && state.records.length === 12);
    const task = (id, parentId, order, fields = {}) =>
      ({ id, kind: "task", name: id, parentId, order, createdAt, ...fields });
    const readPlanData = () => JSON.parse(fs.readFileSync(testDataFile, "utf8"));
    fs.writeFileSync(testDataFile, JSON.stringify({
      schemaVersion: 4, growth: { nodes: [], edges: [] }, records: [], plans: { "2000-01-01": ["carry"] },
      nodes: [
        TEMP_TASK,
        { id: "dir", kind: "direction", name: "方向", parentId: null, order: 0, createdAt },
        { id: "first", kind: "project", name: "先", parentId: "dir", order: 0, createdAt },
        { id: "second", kind: "project", name: "后", parentId: "dir", order: 1, createdAt },
        { id: "archived", kind: "project", name: "归档", parentId: "dir", order: 2, createdAt, archived: true },
        task("high-late", "second", 1, { priority: "high", deadline: "2030-02-01" }),
        task("high-early", "second", 2, { priority: "high", deadline: "2030-01-02" }),
        task("low-early", "first", 1, { priority: "low", deadline: "2030-01-02" }),
        task("medium-earliest", "first", 2, { priority: "medium", deadline: "2030-01-01" }),
        task("floating", null, 1),
        task("carry", null, 2),
        task("hidden-archived", "archived", 1),
        task("hidden-done", null, 3, { done: true }),
        { id: "unsorted-legacy", kind: "task", name: "未分类", taskType: "standing", parentId: "first", order: 9, createdAt },
      ],
    }));
    await page.reload();
    const reminder = page.locator("#message-dialog");
    await reminder.getByText("上次规划（2000-01-01）还有 1 项没完成，要移到今天的规划吗？").waitFor();
    await reminder.getByRole("button", { name: "移到今天" }).click();
    await page.waitForFunction(() => state.plans[todayString()]?.includes("carry"));
    const planDate = await page.evaluate(() => todayString());
    assert.deepStrictEqual(readPlanData().plans[planDate], ["carry"]);
    assert.equal(readPlanData().nodes.find(n => n.id === "unsorted-legacy").name, "未分类");
    await page.reload();
    await page.waitForFunction(() => typeof loading !== "undefined" && !loading);
    assert.strictEqual(await reminder.isVisible(), false);

    await switchView(page, "plan");
    const pool = page.locator("#plan-pool");
    const list = page.locator("#plan-list");
    const poolIds = () => pool.locator(".plan-row").evaluateAll((rows) => rows.map((row) => row.dataset.node));
    assert.strictEqual(await list.locator(".plan-row").first().getAttribute("data-node"), "task-temp");
    assert.strictEqual(await list.locator('[data-node="task-temp"] input, [data-node="task-temp"] button').count(), 0);
    assert.deepStrictEqual(await poolIds(), ["high-early", "high-late", "medium-earliest", "low-early", "floating"]);
    await page.getByRole("button", { name: "截止日期", exact: true }).click();
    assert.deepStrictEqual(await poolIds(), ["medium-earliest", "high-early", "low-early", "high-late", "floating"]);
    await page.getByRole("button", { name: "项目", exact: true }).click();
    const groupSummaries = pool.locator(".plan-group > summary");
    assert.deepStrictEqual(await groupSummaries.allTextContents(), ["未整理1", "方向 / 先2", "方向 / 后2"]);
    assert.deepStrictEqual(await poolIds(), ["floating", "medium-earliest", "low-early", "high-early", "high-late"]);
    // TODO 少时项目分组默认展开，可手动收起，切换排序后恢复默认。
    assert.strictEqual(await pool.locator(".plan-group:not([open])").count(), 0);
    await groupSummaries.nth(1).click();
    assert.strictEqual(await pool.locator(".plan-group:not([open])").count(), 1);

    const high = '[data-node="high-early"]';
    await pool.locator(high).getByRole("button", { name: "加入今日规划" }).click();
    await list.locator(high).waitFor();
    assert.deepStrictEqual(readPlanData().plans[planDate], ["carry", "high-early"]);
    // 新增时间片上方列出今日规划快捷项，点击即选中对应工作项。
    await switchView(page, "timeline");
    const planChips = page.locator("#entry-plan-chips .plan-chip");
    assert.deepStrictEqual(await planChips.evaluateAll((items) => items.map((item) => item.dataset.taskId)), ["task-temp", "carry", "high-early"]);
    assert.deepStrictEqual(await planChips.allTextContents(), ["未整理 / 零碎工作", "未整理 / carry", "方向 / 后 / high-early"]);
    await planChips.filter({ hasText: "high-early" }).click();
    assert.strictEqual(await entry(page, "taskId").inputValue(), "high-early");
    await switchView(page, "plan");
    await list.locator(high).getByRole("button", { name: "移出今日规划" }).click();
    await pool.locator(high).waitFor();
    assert.deepStrictEqual(readPlanData().plans[planDate], ["carry"]);
    await page.getByRole("button", { name: "优先级", exact: true }).click();
    await pool.locator(high).dragTo(page.locator("#plan-target"), { targetPosition: { x: 24, y: 20 } });
    await list.locator(high).waitFor();
    assert.deepStrictEqual(readPlanData().plans[planDate], ["carry", "high-early"]);
    // 规划中的项拖回左列即移出规划。
    await list.locator(high).dragTo(page.locator("#plan-pool"));
    await pool.locator(high).waitFor();
    assert.deepStrictEqual(readPlanData().plans[planDate], ["carry"]);
    await pool.locator(high).dragTo(page.locator("#plan-target"), { targetPosition: { x: 24, y: 20 } });
    await list.locator(high).waitFor();

    const rightInput = page.getByRole("textbox", { name: "新建并加入今日规划" });
    await rightInput.fill("新建规划项");
    await rightInput.press("Enter");
    await dialog.getByText(/放弃.*未保存/).waitFor();
    await dialog.locator('[value="ok"]').click();
    await list.getByText("未整理 / 新建规划项", { exact: true }).waitFor();
    const created = readPlanData().nodes.find((node) => node.name === "新建规划项");
    assert.strictEqual(created.parentId, null);
    assert.deepStrictEqual(readPlanData().plans[planDate], ["carry", "high-early", created.id]);
    // 回归：设置对话框曾放在隐藏的工作树页里，在今日规划双击会打开看不见的模态框，整个界面卡死。
    await list.getByText("未整理 / 新建规划项", { exact: true }).dblclick();
    await page.locator("#task-dialog").waitFor({ state: "visible" });
    await page.click("#cancel-task-edit");
    await page.locator("#task-dialog").waitFor({ state: "hidden" });
    const leftInput = page.getByRole("textbox", { name: "新建 TODO" });
    await leftInput.fill("新建浮动项");
    await leftInput.press("Enter");
    await pool.getByText("未整理 / 新建浮动项", { exact: true }).waitFor();
    const floating = readPlanData().nodes.find((node) => node.name === "新建浮动项");
    assert.strictEqual(floating.parentId, null);
    assert(floating.order < created.order);
    assert(!readPlanData().plans[planDate].includes(floating.id));

    await list.locator(high).getByRole("checkbox").click();
    const completedPlan = list.locator("details").filter({ hasText: "今日完成（1）" });
    await completedPlan.locator("summary").waitFor();
    assert.strictEqual(await completedPlan.getAttribute("open"), null);
    assert.strictEqual(await completedPlan.locator(high).count(), 1);
    assert.strictEqual(readPlanData().nodes.find((node) => node.id === "high-early").done, true);
    await completedPlan.locator("summary").click();
    await completedPlan.locator(high).getByRole("checkbox").uncheck();
    await completedPlan.waitFor({ state: "hidden" });
    await list.locator(high).waitFor();
    assert.strictEqual(readPlanData().nodes.find((node) => node.id === "high-early").done, undefined);
    const dragRecords = [
      { id: "drag-1", date: today, taskId: "task-temp", start: "09:00", end: "09:30", content: "拖动一", note: "备注" },
      { id: "drag-2", date: today, taskId: "task-temp", start: "09:30", end: "10:00", content: "拖动二", note: "" },
    ];
    await page.evaluate((data) => window.dailyWorkStorage.saveState(data), { ...fixture, records: dragRecords });
    await page.reload();
    await page.waitForSelector(".app-shell:not([inert])");
    await switchView(page, "timeline");
    const side = page.locator("#timeline-side-tree");
    const toggle = page.locator("#timeline-tree-toggle");
    await side.waitFor({ state: "visible" });
    await toggle.click();
    await side.waitFor({ state: "hidden" });
    await toggle.click();
    await page.reload();
    await page.waitForSelector(".app-shell:not([inert])");
    await switchView(page, "timeline");
    await side.waitFor({ state: "visible" });

    const formSplitter = await page.locator("#timeline-form-splitter").boundingBox();
    const formHeight = (await page.locator("#entry-form").boundingBox()).height;
    const timelineHeight = (await page.locator("#timeline-upper").boundingBox()).height;
    const verticalDelta = timelineHeight > 245 ? -40 : 40;
    await page.mouse.move(formSplitter.x + 40, formSplitter.y + 4);
    await page.mouse.down();
    await page.mouse.move(formSplitter.x + 40, formSplitter.y + 4 + verticalDelta, { steps: 5 });
    await page.mouse.up();
    const resizedFormHeight = (await page.locator("#entry-form").boundingBox()).height;
    assert.notStrictEqual(resizedFormHeight, formHeight);
    assert.notStrictEqual((await page.locator("#timeline-upper").boundingBox()).height, timelineHeight);

    const resizeSide = async (delta) => {
      const splitter = page.locator("#timeline-splitter");
      await splitter.scrollIntoViewIfNeeded();
      const { x, y } = await splitter.boundingBox();
      await page.mouse.move(x + 3, y + 8);
      await page.mouse.down();
      await page.mouse.move(x + 3 + delta, y + 8, { steps: 5 });
      await page.mouse.up();
    };
    const initialWidth = (await side.boundingBox()).width;
    await resizeSide(-45);
    const resizedWidth = (await side.boundingBox()).width;
    assert(resizedWidth > initialWidth);
    assert(resizedWidth <= (await page.locator("#timeline-layout").boundingBox()).width / 2 + 1);
    await page.reload();
    await page.waitForSelector(".app-shell:not([inert])");
    await switchView(page, "timeline");
    await side.waitFor({ state: "visible" });
    assert(Math.abs((await side.boundingBox()).width - resizedWidth) < 1);
    assert(Math.abs((await page.locator("#entry-form").boundingBox()).height - resizedFormHeight) < 1);
    await resizeSide(resizedWidth - 80);
    await side.waitFor({ state: "hidden" });
    await resizeSide(-250);
    await side.waitFor({ state: "visible" });

    const project = side.locator('[data-tree-kind="project"][data-tree-id="meeting"] > summary');
    const projectName = project.locator("span").first();
    const initialTask = await entry(page, "taskId").inputValue();
    const isOpen = () => project.evaluate((row) => row.parentElement.open);
    const wasOpen = await isOpen();
    await projectName.click();
    await page.waitForFunction((open) => document.querySelector('summary[data-project-id="meeting"]').parentElement.open !== open, wasOpen);
    assert.equal(await isOpen(), !wasOpen);
    assert.equal(await entry(page, "taskId").inputValue(), initialTask);
    await projectName.dblclick();
    await page.waitForTimeout(300);
    assert.equal(await isOpen(), !wasOpen);
    assert.equal(await entry(page, "taskId").inputValue(), "meeting");
    await selectTreeTask(page, "task-temp");
    const target = side.locator('[data-task-id="work-smoke-002"]');
    const firstDrag = page.locator('[data-record-id="drag-1"] [data-action="edit-record"]');
    const secondDrag = page.locator('[data-record-id="drag-2"] [data-action="edit-record"]');
    const readDragRecords = () => JSON.parse(fs.readFileSync(testDataFile, "utf8")).records;
    const beforeDrag = readDragRecords();
    await firstDrag.dragTo(side.locator('[data-tree-kind="direction"][data-tree-id="review"] > summary'));
    assert.deepStrictEqual(readDragRecords(), beforeDrag);
    await page.locator("#timeline-tree-search").fill("需求评审");
    assert.deepStrictEqual(await side.locator("[data-task-id]").evaluateAll((rows) => rows.map((row) => row.dataset.taskId)), ["work-smoke-002"]);
    assert.deepStrictEqual(await side.locator("details[open]").evaluateAll((rows) => rows.map((row) => row.dataset.treeId)), ["review", "meeting"]);
    await target.waitFor({ state: "visible" });
    const modifiers = [process.platform === "darwin" ? "Meta" : "Control"];
    await firstDrag.click({ modifiers });
    await secondDrag.click({ modifiers });
    assert.strictEqual(await page.locator("#timeline-list .calendar-selected").count(), 2);
    assert(await page.locator("#entry-delete").isDisabled());
    await firstDrag.dragTo(target);
    await page.waitForFunction(() => document.querySelectorAll('[data-project="meeting"] [data-record-id]').length === 2);
    assert.deepStrictEqual(readDragRecords(), beforeDrag.map((record) => ({ ...record, taskId: "work-smoke-002", taskType: "todo" })));
    assert.strictEqual(await target.locator("[data-duration]").textContent(), "1.0h");
    await search.fill("");
    assert(await isOpen(), "清空搜索后保留手动展开状态");
    await page.reload();
    await page.waitForSelector(".app-shell:not([inert])");
    await project.waitFor();
    assert.equal(await isOpen(), false, "有工时的项目也应默认折叠");
    assert.equal(await project.locator("[data-duration]").textContent(), "1.0h");
    await search.fill("需求评审");
    assert(await isOpen());
    await search.fill("");
    assert.equal(await isOpen(), false);
    await projectName.click();
    await target.waitFor();
    await firstDrag.click();
    assert.strictEqual(await entry(page, "recordId").inputValue(), "drag-1");
    assert.strictEqual(await entry(page, "note").inputValue(), "备注");
    await page.evaluate(() => refreshUi({ recordsOnly: true }));
    assert.strictEqual(await page.locator("#timeline-list .calendar-editing").getAttribute("data-record-id"), "drag-1");
    await page.locator("#timeline-summary").click();
    assert.strictEqual(await entry(page, "recordId").inputValue(), "");
    await firstDrag.click();
    await page.locator("#timeline-date").fill("2020-01-02");
    assert.strictEqual(await entry(page, "recordId").inputValue(), "");
    assert.strictEqual(await entry(page, "date").inputValue(), "2020-01-02");
    assert(await isOpen(), "切换日期后保留手动展开状态");
    await selectTreeTask(page, "work-smoke-002");
    await projectName.click();
    await target.waitFor({ state: "hidden" });
    await entry(page, "content").fill("跨日期录入");
    await page.locator('#entry-form button[type="submit"]').click();
    await page.locator("#timeline-list [data-record-id]").waitFor();
    const crossDate = readDragRecords().find((record) => record.content === "跨日期录入");
    assert.strictEqual(crossDate.date, "2020-01-02");
    assert.strictEqual(crossDate.taskId, "work-smoke-002");
    assert.equal(await isOpen(), false, "新增时间片后保留手动折叠状态");

    const readTimelineData = () => JSON.parse(fs.readFileSync(testDataFile, "utf8"));
    const miscTasks = () => readTimelineData().nodes.filter((node) =>
      node.kind === "task" && node.parentId === "meeting" && node.name === "零碎工作");
    assert.strictEqual(miscTasks().length, 0);
    for (const [content, start, end] of [["零碎记录一", "11:00", "11:15"], ["零碎记录二", "11:15", "11:30"]]) {
      await project.locator("span").first().dblclick();
      assert.strictEqual(await page.textContent("#entry-task-path"), "需求沟通 / 产品 / 零碎工作");
      await entry(page, "start").fill(start);
      await entry(page, "end").fill(end);
      await entry(page, "content").fill(content);
      assert.strictEqual(miscTasks().length, content === "零碎记录一" ? 0 : 1);
      await page.locator('#entry-form button[type="submit"]').click();
      await page.waitForFunction((name) => state.records.some((record) => record.content === name), content);
      const tasks = miscTasks();
      assert.strictEqual(tasks.length, 1);
      assert.strictEqual(tasks[0].taskType, "standing");
      assert.strictEqual(readDragRecords().find((record) => record.content === content).taskId, tasks[0].id);
    }
    const miscId = miscTasks()[0].id;
    assert.equal(miscTasks()[0].systemRole, "misc");
    await switchView(page, "work-items");
    const protectedRow = page.locator(`#work-map [data-node="${miscId}"]`);
    if (!await protectedRow.isVisible()) await meeting.locator(".tree-toggle").click();
    assert.equal(await protectedRow.getAttribute("draggable"), "false");
    await protectedRow.dblclick();
    assert.equal(await taskDialog.isVisible(), false);
    await protectedRow.click({ button: "right" });
    assert.equal(await page.locator("#tree-menu").isVisible(), false);
    await switchView(page, "timeline");
    await page.locator(`[data-record-id="${crossDate.id}"] [data-action="edit-record"]`).dragTo(project);
    await page.waitForFunction(({ id, miscId }) => state.records.find((record) => record.id === id)?.taskId === miscId,
      { id: crossDate.id, miscId });
    assert.strictEqual(readDragRecords().find((record) => record.id === crossDate.id).taskId, miscId);
    await switchView(page, "plan");
    assert.strictEqual(await page.locator("#plan-pool").locator('[data-node="task-temp"]').count(), 0);
    assert.strictEqual(await page.locator(`#plan-list [data-node="${miscId}"]`).count(), 0);

    await switchView(page, "work-items");
    await treeAction(page.locator("[data-floating]"), "新建工作项");
    await taskName.fill("周会");
    await taskDialog.locator('[data-type="schedule"]').click();
    assert(await taskPriority.isHidden());
    await taskDialog.locator("[name=start]").fill("13:00");
    await taskDialog.locator("[name=end]").fill("14:00");
    await saveTask.click();
    await taskDialog.waitFor({ state: "hidden" });
    const meetingId = readPlanData().nodes.find((node) => node.name === "周会").id;
    const bookingRow = `[data-node="${meetingId}"]`;
    const count = readDragRecords().length;
    await switchView(page, "timeline");
    await page.locator("#timeline-date").fill(today);
    const booking = page.locator("[data-booking]");
    await booking.click();
    await taskDialog.locator("[name=end]").fill("14:30");
    await saveTask.click();
    await booking.getByText(/14:30/).waitFor();
    assert.strictEqual(readDragRecords().length, count);
    await switchView(page, "plan");
    assert.strictEqual(await pool.locator(bookingRow).count(), 0);
    const booked = list.locator(bookingRow);
    for (const done of [true, false, true]) {
      if (!done) await list.locator("details.tree-completed summary").first().click();
      await booked.getByRole("checkbox").click();
      await page.waitForFunction(({ id, done }) => Boolean(state.nodes.find(n => n.id === id).done) === done, { id: meetingId, done });
      assert.strictEqual(readDragRecords().length, count + 1);
    }
    const savedBooking = readPlanData().nodes.find((node) => node.id === meetingId);
    assert(savedBooking.completedAt);
    assert.strictEqual(savedBooking.originalBooking.end, "14:00");
    assert.strictEqual(readDragRecords().at(-1).end, "14:30");
    await switchView(page, "timeline");
    assert.strictEqual(await booking.count(), 0);
    await switchView(page, "work-items");
    await page.locator("#work-map [data-completed]").filter({ has: page.locator(bookingRow) }).locator("summary").click();
    await page.locator("#work-map " + bookingRow + " .tree-name").dblclick();
    await taskDialog.locator('[data-type="standing"]').click();
    await saveTask.click();
    await dialog.locator('[value="ok"]').click();
    await taskDialog.waitFor({ state: "hidden" });
    await switchView(page, "plan");
    assert.strictEqual(await page.locator("#plan-view " + bookingRow).count(), 0);
    assert.strictEqual(readDragRecords().at(-1).taskType, "schedule");
    await switchView(page, "timeline");
    await search.fill("");
    await selectTreeTask(page, meetingId);
    await entry(page, "content").fill("临时答疑");
    await page.locator('#entry-form button[type="submit"]').click();
    await page.waitForFunction(() => state.records.at(-1).content === "临时答疑");
    assert.strictEqual(readDragRecords().at(-1).taskType, "standing");

    await switchView(page, "work-items");
    await treeAction(page.locator("[data-floating]"), "新建工作项");
    await taskName.fill("取消测试");
    await taskDialog.locator('[data-type="schedule"]').click();
    await taskDialog.locator("[name=start]").fill("16:00");
    await taskDialog.locator("[name=end]").fill("16:30");
    await saveTask.click();
    await taskDialog.waitFor({ state: "hidden" });
    await switchView(page, "timeline");
    await booking.click();
    await page.locator("#cancel-booking").click();
    await dialog.locator('[value="ok"]').click();
    await booking.waitFor({ state: "detached" });
    assert.strictEqual(readDragRecords().length, count + 2);
    // 直接写测试文件，覆盖加载时修复而非保存时修复的路径。
    const recent = { ...fixture.nodes.at(-1), id: "recent", name: "近期完成", parentId: null,
      completedAt: new Date().toISOString() };
    const yesterday = { ...recent, id: "yesterday", name: "昨日完成",
      completedAt: new Date(Date.now() - 86400000).toISOString() };
    const old = { ...recent, id: "old", name: "八天前完成",
      completedAt: new Date(Date.now() - 8 * 86400000).toISOString() };
    const reservation = { ...recent, id: "reservation", name: "只有预约", done: false,
      taskType: "schedule", booking: { date: today, start: "17:00", end: "18:00" } };
    const invalid = { ...reservation, id: "invalid", name: "预约损坏", booking: { date: today } };
    const sample = { ...dragRecords[0], id: "short", start: "09:00", end: "09:01" };
    const raw = JSON.stringify({ ...fixture, nodes: [...fixture.nodes, recent, yesterday, old, reservation, invalid],
      records: [sample, { ...sample, id: "later", start: "15:00", end: "15:30" }] });
    fs.writeFileSync(testDataFile, raw);
    await page.reload();
    await dialog.getByText("以下日程的预约时间无效，已转为待办，请重新设置：预约损坏").waitFor();
    assert.equal(fs.readFileSync(testDataFile, "utf8"), raw);
    await dialog.locator('[value="ok"]').click();
    await switchView(page, "plan");
    const history = page.locator("#plan-history");
    await list.getByText("今日完成（1）").click();
    await list.locator('[data-node="recent"]').waitFor();
    await history.getByText("历史完成（1）").click();
    const historyIds = () => history.locator("[data-node]").evaluateAll((nodes) => nodes.map((node) => node.dataset.node));
    assert.deepEqual(await historyIds(), ["yesterday"]);
    await history.locator("select").selectOption("30");
    assert.deepEqual(await historyIds(), ["yesterday", "old"]);
    await history.locator('[data-node="yesterday"] input').uncheck();
    await list.locator('[data-node="yesterday"]').waitFor();
    assert(readPlanData().plans[today].includes("yesterday"));
    assert.equal(readPlanData().nodes.find((node) => node.id === "invalid").taskType, undefined);

    await switchView(page, "work-items");
    const oldRow = page.locator('#work-map [data-node="old"]');
    await page.locator("#work-map [data-completed]").filter({ has: page.locator('[data-node="old"]') }).locator("summary").click();
    await oldRow.click({ button: "right" });
    const completedMenu = page.locator("#tree-menu");
    await completedMenu.waitFor();
    assert.doesNotMatch(await completedMenu.innerText(), /重新打开|取消完成|归档/);
    await page.keyboard.press("Escape");
    await switchView(page, "plan");
    await history.locator("select").selectOption({ label: "全部" });
    assert.deepEqual(await historyIds(), ["old", "done"]);
    await history.getByRole("checkbox", { name: "取消完成：八天前完成", checked: true }).click();
    await list.locator('[data-node="old"] input:not(:checked)').waitFor();
    await page.waitForFunction(() => {
      const old = state.nodes.find(n => n.id === "old");
      return !old.done && !old.completedAt;
    });
    assert(readPlanData().plans[today].includes("old"));

    await switchView(page, "timeline");
    const short = page.locator('[data-record-id="short"]');
    const compressed = page.locator('[data-action="fill-gap"][data-start="09:01"]');
    const shortBox = await short.boundingBox();
    const gapBox = await compressed.boundingBox();
    assert((await compressed.getAttribute("class")).includes("calendar-gap-collapsed"));
    assert(shortBox.y + shortBox.height <= gapBox.y + 0.01);
    const uncoveredBooking = page.locator('[data-action="fill-gap"][data-end="18:00"]');
    await uncoveredBooking.getByText(/未记录/).waitFor();
    assert(!(await uncoveredBooking.getAttribute("class")).includes("calendar-gap-collapsed"));
    await page.locator('[data-booking="reservation"]').click();
    await taskDialog.waitFor({ state: "visible" });
    await page.locator("#cancel-task-edit").click();

    const submitEntry = page.locator('#entry-form button[type="submit"]');
    await short.locator('[data-action="edit-record"]').click();
    await selectTreeTask(page, "work-smoke-002");
    await submitEntry.click();
    await page.waitForFunction(() => state.records.find((record) => record.id === "short").taskType === "todo");
    await entry(page, "start").fill("22:00");
    await entry(page, "end").fill("01:30");
    await entry(page, "content").fill("跨天按钮");
    await submitEntry.click();
    await dialog.getByText("结束时间需晚于开始时间。").waitFor();
    await dialog.locator('[value="ok"]').click();
    await page.locator("#entry-next-day").click();
    await submitEntry.click();
    await page.waitForFunction(() => state.records.some((record) => record.content === "跨天按钮"));
    assert.equal(readDragRecords().at(-1).endNextDay, true);
    await page.locator("#timeline-date").fill(today);
    await page.locator("#timeline-list [data-record-id] strong").getByText("22:00–翌日01:30").waitFor();
    await page.locator("#timeline-list .calendar-axis").getByText("翌日01:00", { exact: true }).waitFor();
    const overnightId = readDragRecords().at(-1).id;
    await page.locator(`[data-record-id="${overnightId}"] [data-action="edit-record"]`).click();
    assert.equal(await page.locator("#entry-next-day").getAttribute("aria-pressed"), "true");
    await page.locator("#timeline-summary").click();

    await entry(page, "start").fill("23:00");
    await entry(page, "end").fill("翌日1:00");
    await entry(page, "content").fill("跨天前缀");
    await submitEntry.click();
    await page.waitForFunction(() => state.records.some((record) => record.content === "跨天前缀"));
    assert.deepEqual([readDragRecords().at(-1).end, readDragRecords().at(-1).endNextDay], ["01:00", true]);
    assert.deepEqual(await page.evaluate((date) => {
      const overnight = state.records.filter((record) => record.endNextDay);
      const report = DailyReports.summarize(state.records, work.nodePath, { start: date, end: date }, reviewFilters);
      return [allocateByDate(overnight).total, DailyReports.markdown(report).includes("翌日01:30")];
    }, today), [210, true]);

    // 周日跨年到周一：两日总和、单日筛选、导出、项目分摊和时间线应一致。
    const split = await page.evaluate(() => {
      const start = "2023-12-31", end = "2024-01-01";
      const a = { id: "a", date: start, start: "23:00", end: "01:00", endNextDay: true,
        taskId: "work-smoke-002", content: "跨年", note: "" };
      const b = { id: "b", date: end, start: "00:30", end: "02:00", taskId: "task-temp", content: "次日", note: "" };
      state.records = [a, b];
      const result = allocateByDate(state.records);
      const triple = allocateByDate([a, b, { ...b, id: "c", end: "01:00" }]);
      reviewFilters.excludedTypes.clear();
      reviewFilters.excludedWorkItems.clear();
      document.querySelector("#timeline-date").value = end;
      reviewControl("period").value = "day";
      setReviewPeriod();
      renderReview();
      const exportForDay = () => DailyReports.markdown(
        DailyReports.summarize(state.records, work.nodePath, { start: end, end }, reviewFilters));
      renderTimeline();
      const stats = document.querySelector(".review-metrics dd").textContent;
      const timeline = document.querySelector("#timeline-summary").textContent;
      const exported = exportForDay();
      const daily = [start, end].map((day) => allocateRange({ start: day, end: day }).total);
      reviewFilters.excludedWorkItems.add("meeting");
      return {
        daily, total: result.total, shares: [...result.byRecord.values()],
        triple: [...triple.byRecord.values()], stats, timeline, exported, filtered: exportForDay(),
      };
    });
    assert.deepStrictEqual(split.daily, [105, 75]);
    assert.equal(split.total, 180);
    assert.deepStrictEqual(split.shares, split.daily);
    assert.deepStrictEqual(split.triple, [100, 70, 10]);
    assert(split.stats === "1h15min" && split.exported.includes("总计：1.3h"));
    assert(!split.exported.includes("跨年") && split.filtered.includes("总计：1.5h"));
    assert(split.timeline.includes("实际记录 1.3h · 空白 0.0h"));

    assert.deepStrictEqual(errors, []);
  } finally {
    await electronApp.close();
  }

  const savedWindowState = fs.readFileSync(windowStateFile, "utf8");
  assert.strictEqual(JSON.parse(savedWindowState).mode, "full");
  const autostartApp = await electron.launch({
    ...launchOptions,
    args: [...launchOptions.args, "--autostart"],
  });
  try {
    const isMini = (window) => new URL(window.url()).searchParams.get("mode") === "mini";
    const mini = autostartApp.windows().find(isMini) ||
      await autostartApp.waitForEvent("window", { predicate: isMini, timeout: 10000 });
    await mini.locator("#mini-ball").waitFor({ timeout: 10000 });
    // 页面元素可见时，原生窗口可能还在等待 ready-to-show。
    await checkOnlyWindow(autostartApp, mini);
  } finally {
    await autostartApp.close();
  }
  assert.strictEqual(fs.readFileSync(windowStateFile, "utf8"), savedWindowState);

  // 只允许一个实例：再次启动会立即退出，并把已有实例从小球调回主窗口。
  const singleApp = await electron.launch(launchOptions);
  try {
    const singlePage = await singleApp.firstWindow();
    await singlePage.waitForSelector(".app-shell:not([inert])");
    await singleApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
    await singleApp.waitForEvent("window");
    const second = require("child_process").spawn(require("electron"), launchOptions.args,
      { cwd: root, env: launchOptions.env, stdio: "ignore" });
    assert.strictEqual(await new Promise((resolve) => second.on("exit", resolve)), 0);
    await checkOnlyWindow(singleApp, singlePage);
  } finally {
    await singleApp.close();
  }

  // 规划提示与小球录入交错时，确认和拒绝都必须保留已落盘的时间片。
  for (const [autostart, accept] of [[true, true], [true, false], [false, true]]) {
    fs.writeFileSync(windowStateFile, savedWindowState);
    fs.writeFileSync(testDataFile, JSON.stringify({
      schemaVersion: 4, growth: { nodes: [], edges: [] }, records: [], plans: { "2000-01-01": ["carry"] },
      nodes: [TEMP_TASK, { ...TEMP_TASK, id: "carry", name: "待继承", fixed: false }],
    }));
    const instance = await electron.launch({
      ...launchOptions, args: autostart ? [...launchOptions.args, "--autostart"] : launchOptions.args,
    });
    try {
      const windowFor = async (mini) => {
        const predicate = (page) => page.url().includes("index.html") && page.url().includes("mode=mini") === mini;
        return instance.windows().find(predicate) || instance.waitForEvent("window", { predicate, timeout: 10000 });
      };
      const full = await windowFor(false);
      const reminder = full.locator("#message-dialog");
      await full.waitForFunction(() => typeof loading !== "undefined" && !loading);
      if (autostart) {
        assert(await reminder.isHidden());
      } else {
        await reminder.waitFor();
        await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
      }
      const mini = await windowFor(true);
      await mini.waitForFunction(() => typeof loading !== "undefined" && !loading);
      await mini.evaluate(() => { clockTime = () => "01:30"; });
      await mini.locator("#mini-ball").click();
      const quick = mini.locator("#mini-quick-record");
      await quick.locator('[name="start"]').fill("22:00");
      await quick.locator("[data-quick-duration]").getByText(/昨天 22:00/).waitFor();
      await quick.locator('[name="content"]').fill("规划确认前的小球记录");
      await quick.locator('[name="content"]').press("Enter");
      await quick.locator("[data-quick-status]").getByText("已记录 22:00–翌日01:30").waitFor();
      const read = () => JSON.parse(fs.readFileSync(testDataFile, "utf8"));
      const before = read().records;
      assert.strictEqual(before.length, 1);
      const today = await mini.evaluate(() => todayString());
      assert.equal(before[0].endNextDay, true);
      assert.equal(before[0].date, await mini.evaluate((date) => shiftDate(date, -1), today));
      assert.equal(await quick.locator("[data-quick-start]").textContent(), "01:30");
      await mini.locator("#mini-full").click();
      await reminder.getByRole("button", { name: accept ? "移到今天" : "不用了" }).click();
      await full.waitForFunction(() => !saving && !loading && Object.hasOwn(state.plans, todayString()) && state.records.length === 1);
      const after = read();
      assert.deepStrictEqual(after.records, before);
      assert.deepStrictEqual(after.plans[today], accept ? ["carry"] : []);
    } finally {
      await instance.close();
    }
  }

  const oldData = Buffer.from(JSON.stringify({
    schemaVersion: 1, workTypes: ["迁移方向"],
    workItems: [{ id: "legacy", name: "迁移项目", defaultType: "迁移方向" }],
    records: [{ id: "legacy-record", date: "2026-12-17", start: "09:00", end: "09:30",
      content: "迁移时间片", note: "", workItemId: "legacy" }],
  }, null, 2) + "\r\n");
  const backups = () => fs.readdirSync(portableDataDir).filter((name) =>
    /^daily-data\.v1-backup-\d{8}-\d{6}\.json$/.test(name));
  for (const confirm of [false, true]) {
    fs.writeFileSync(testDataFile, oldData);
    const instance = await electron.launch(launchOptions);
    let exited = false;
    instance.on("close", () => { exited = true; });
    try {
      const window = await instance.firstWindow();
      const dialog = window.locator("#message-dialog");
      await dialog.waitFor({ state: "visible" });
      assert((await dialog.textContent()).includes("支持成长复盘"));
      assert.deepStrictEqual(fs.readFileSync(testDataFile), oldData);
      if (confirm) {
        await dialog.locator('[value="ok"]').click();
        await window.waitForSelector(".app-shell:not([inert])");
        assert.strictEqual(backups().length, 1);
        assert.deepStrictEqual(fs.readFileSync(path.join(portableDataDir, backups()[0])), oldData);
        const migrated = JSON.parse(fs.readFileSync(testDataFile, "utf8"));
        assert.strictEqual(migrated.schemaVersion, 4);
        assert.strictEqual(migrated.records.length, 1);
      } else {
        await dialog.locator('[value="cancel"]').click();
        await dialog.getByText("未升级，应用将退出").waitFor();
        const closed = instance.waitForEvent("close");
        await dialog.locator('[value="ok"]').click();
        await closed;
        assert.deepStrictEqual(fs.readFileSync(testDataFile), oldData);
        assert.strictEqual(backups().length, 0);
      }
    } finally {
      if (!exited) await instance.close();
    }
  }
  const { growth: _growth, ...saved } = JSON.parse(fs.readFileSync(testDataFile, "utf8"));
  const reviewed = saved.nodes.map(node => node.kind !== "project" ? node : { ...node, review: {
    aim: "初衷", gain: "", done: false, marks: [["record:legacy-record", "g"]],
    nodes: [{ id: "g", type: "问题", title: "升级前的问题", body: "", tags: "甲、乙" }],
  } });
  for (const version of [2, 3]) {
    const old = { ...saved, schemaVersion: version, nodes: version === 3 ? reviewed : saved.nodes };
    const oldFile = Buffer.from(JSON.stringify(old, null, 2) + "\r\n");
    fs.writeFileSync(testDataFile, oldFile);
    const upgrade = await electron.launch(launchOptions);
    try {
      const window = await upgrade.firstWindow();
      const dialog = window.locator("#message-dialog");
      await dialog.getByText(new RegExp(`daily-data\\.v${version}-backup`)).waitFor();
      assert.deepStrictEqual(fs.readFileSync(testDataFile), oldFile);
      await dialog.locator('[value="ok"]').click();
      await window.waitForSelector(".app-shell:not([inert])");
      const backup = fs.readdirSync(portableDataDir).find(name => name.startsWith(`daily-data.v${version}-backup-`));
      assert.deepStrictEqual(fs.readFileSync(path.join(portableDataDir, backup)), oldFile);
      const upgraded = JSON.parse(fs.readFileSync(testDataFile, "utf8"));
      assert.strictEqual(upgraded.schemaVersion, 4);
      assert.deepStrictEqual(upgraded.records, saved.records);
      if (version === 2) assert.deepStrictEqual(upgraded.nodes, saved.nodes);
      else {
        const project = upgraded.nodes.find(node => node.kind === "project");
        assert.deepStrictEqual(project.review, { aim: "初衷", gain: "", done: false, marks: [["record:legacy-record", ["g"]]] });
        assert.deepStrictEqual(upgraded.growth.nodes, [{ id: "g", type: "问题", title: "升级前的问题", body: "",
          tags: ["甲", "乙"], projectId: project.id, formed: "", solved: false }]);
        await window.click('[data-view="review"]');
        await window.click("#review-growth");
        await window.locator("#growth-desk .growth-node").getByText("升级前的问题").waitFor();
        await window.locator("#growth-desk").getByRole("button", { name: "列表", exact: true }).click();
        await window.locator("#growth-desk article").getByText("升级前的问题").waitFor();
      }
    } finally {
      await upgrade.close();
    }
  }

}

main()
  .finally(() => fs.promises.rm(portableDataDir, { recursive: true, force: true, maxRetries: 5 }))
  .then(() => {
    console.log("Electron smoke test passed.");
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
