const { _electron: electron } = require("playwright");
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.resolve(__dirname, "..");
const portableDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "daily-smoke-"));
const windowStateFile = path.join(portableDataDir, "window-state.json");
const testDataFile = path.join(portableDataDir, "test-data.json");

async function switchView(page, viewName) {
  await page.locator(`.nav-item[data-view="${viewName}"]`).click();
}

async function main() {
  const launchOptions = {
    args: ["--disable-gpu", "--disable-software-rasterizer", `--user-data-dir=${path.join(portableDataDir, "profile")}`, "."],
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
      : ["设置", "帮助"];
    assert.deepStrictEqual(menu.labels, expectedLabels);
    assert.strictEqual(menu.hasDevTools, false);
    assert.strictEqual(menu.loginEnabled, false);

    await page.waitForSelector(".app-shell:not([inert]) #entry-title", { timeout: 10000 });

    const lastSaved = await page.evaluate(async () => {
      const storage = window.dailyWorkStorage;
      await Promise.all(Array.from({ length: 20 }, (_, i) => storage.saveState({ workTypes: [String(i)] })));
      return storage.loadState();
    });
    assert.deepStrictEqual(lastSaved.workTypes, ["19"]);

    const today = await page.evaluate(() => todayString());
    await page.evaluate((date) => {
      return window.dailyWorkStorage.saveState({
        schemaVersion: 1,
        workTypes: ["开发实现", "需求沟通"],
        workItems: [
          {
            id: "work-smoke-001",
            name: "每日工作记录工具 <script>bad()</script>",
            defaultType: "开发实现",
            description: "用于验证真实空数据流程。",
            archived: true,
          },
          {
            id: "work-smoke-002",
            name: "需求评审",
            defaultType: "需求沟通",
            description: "用于验证关联工作按类型筛选。",
          },
        ],
        records: [
          {
            id: "record-smoke-001",
            date,
            type: "开发实现",
            workItemId: "work-smoke-001",
            content: "<b>Playwright 自验证流程开发。</b>",
            note: '<img src=x onerror="window.__xss = true">确认新增、统计、导出流程可用。',
            start: "08:30",
            end: "09:15",
          },
        ],
      });
    }, today);
    await page.reload();
    await page.waitForSelector(".app-shell:not([inert]) #entry-title", { timeout: 10000 });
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

    await switchView(page, "record");
    await page.locator('#entry-form select[name="type"]').selectOption("开发实现");
    assert.strictEqual(await page.locator("#work-item-select").textContent(), "该类型下暂无关联工作");
    await page.locator('#entry-form select[name="type"]').selectOption("需求沟通");
    assert((await page.locator("#work-item-select").textContent()).includes("需求评审"));
    assert(!(await page.locator("#work-item-select").textContent()).includes("每日工作记录工具"));

    await switchView(page, "work-items");
    await page.waitForSelector("#work-map");
    const workMapText = await page.locator("#work-map").textContent();
    assert(workMapText.includes("开发实现"));
    assert(workMapText.includes("每日工作记录工具"));
    assert(workMapText.includes("需求沟通"));
    assert(workMapText.includes("需求评审"));
    assert.strictEqual(await page.locator("#work-item-count").textContent(), "1 项进行中 · 1 项已归档");
    assert.strictEqual(await page.locator(".work-map-archived[open]").count(), 0);

    await switchView(page, "timeline");
    await page.waitForSelector("#timeline-list");
    assert((await page.locator("#timeline-list").textContent()).includes("Playwright 自验证流程开发。"));
    assert((await page.locator("#timeline-list").textContent()).includes("<b>Playwright 自验证流程开发。</b>"));
    assert.strictEqual(await page.locator("#timeline-list img").count(), 0);
    assert.strictEqual(await page.locator("#timeline-list script").count(), 0);
    await page.locator('[data-action="edit-record"][data-id="record-smoke-001"]').click();
    assert.strictEqual(await page.locator("#work-item-select").inputValue(), "work-smoke-001");
    assert((await page.locator("#work-item-select").textContent()).includes("（已归档）"));
    await page.locator('#entry-form button[type="submit"]').click();
    await page.waitForSelector("#timeline-view.active");
    assert.strictEqual(JSON.parse(fs.readFileSync(testDataFile, "utf8")).records[0].workItemId, "work-smoke-001");

    await switchView(page, "stats");
    assert(await page.locator('#stats-work-table input[value="work-smoke-001"]').isChecked());
    assert((await page.locator("#stats-work-table").textContent()).includes("Playwright 自验证流程开发。"));
    assert((await page.locator("#stats-work-table").textContent()).includes("<b>Playwright 自验证流程开发。</b>"));
    assert.strictEqual(await page.locator("#stats-work-table b").count(), 0);
    assert.strictEqual(await page.locator("#stats-work-table img").count(), 0);

    await page.getByRole("button", { name: "导出" }).click();
    await page.waitForSelector("#export-markdown");
    const markdown = await page.locator("#export-markdown").inputValue();
    assert(markdown.includes("# 工作统计汇报"));
    assert(markdown.includes("每日工作记录工具"));
    assert(markdown.includes("Playwright 自验证流程开发。"));

    // 新增记录端到端：宽松时间写法应被归一化，结束时间应同步到下次开始时间
    await page.locator("#close-export-modal").click();
    await switchView(page, "record");
    await page.locator('#entry-form select[name="type"]').selectOption("需求沟通");
    await page.locator("#work-item-select").selectOption("work-smoke-002");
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
    await page.locator('[data-view="stats"]').click();
    await page.waitForSelector("#stats-view.active");
    await page.locator('[data-view="record"]').click();
    // 新增后应停留在记录页，不自动跳转到时间线
    await page.waitForFunction(
      () => document.querySelector("#record-mini-timeline").textContent.includes("需求评审"),
      { timeout: 10000 }
    );
    assert(await page.locator("#record-view.active").count(), "新增后应停留在记录页");
    assert.strictEqual(await page.locator("#timeline-view.active").count(), 0);

    // 提交成功后，开始时间应同步为刚才的结束时间（10:05）
    assert.strictEqual(await page.locator('#entry-form input[name="start"]').inputValue(), "10:05");

    // 记录页右侧的当日时间线应体现两条记录，且不含编辑/删除操作
    const miniText = await page.locator("#record-mini-timeline").textContent();
    assert(miniText.includes("每日工作记录工具"));
    assert(miniText.includes("需求评审"));
    assert(miniText.includes("09:05-10:05"));
    assert.strictEqual(await page.locator("#record-mini-timeline-duration").textContent(), "1h45min");
    assert.strictEqual(await page.locator("#record-mini-timeline button").count(), 0);

    // 统计筛选：关闭类型后，该类型和关联工作保留展示但置为未选，并从统计与导出中排除
    await switchView(page, "stats");
    await page.locator('input[data-stats-filter="type"][value="需求沟通"]').uncheck();
    await page.waitForFunction(() => document.querySelector("#stats-type-title").textContent.includes("45min"));
    assert(await page.locator('.stats-filter-row.inactive input[value="需求沟通"]').count(), "被关闭的类型应置灰保留");
    assert(await page.locator('tr.inactive input[value="work-smoke-002"]').count(), "被关闭类型下的关联工作应置灰保留");
    await page.getByRole("button", { name: "导出" }).click();
    await page.waitForSelector("#export-markdown");
    let filteredMarkdown = await page.locator("#export-markdown").inputValue();
    assert(filteredMarkdown.includes("每日工作记录工具"));
    assert(!filteredMarkdown.includes("需求评审"));
    assert(!filteredMarkdown.includes("验证宽松时间输入与时间同步。"));
    await page.locator("#close-export-modal").click();

    // 统计筛选：关闭关联工作后，总时长、类型占比和导出内容都应基于剩余记录重新计算
    await page.locator('input[data-stats-filter="type"][value="需求沟通"]').check();
    await page.locator('input[data-stats-filter="work-item"][value="work-smoke-001"]').uncheck();
    await page.waitForFunction(() => document.querySelector("#stats-type-title").textContent.includes("1h"));
    assert(await page.locator('tr.inactive input[value="work-smoke-001"]').count(), "被关闭的关联工作应置灰保留");
    await page.getByRole("button", { name: "导出" }).click();
    await page.waitForSelector("#export-markdown");
    filteredMarkdown = await page.locator("#export-markdown").inputValue();
    assert(!filteredMarkdown.includes("每日工作记录工具"));
    assert(!filteredMarkdown.includes("Playwright 自验证流程开发。"));
    assert(filteredMarkdown.includes("需求评审"));
    assert(filteredMarkdown.includes("验证宽松时间输入与时间同步。"));
    await page.locator("#close-export-modal").click();

    await switchView(page, "work-items");
    await page.locator(".work-map-archived summary").click();
    const archiveButton = page.locator('[data-action="toggle-work-item-archive"][data-id="work-smoke-001"]');
    await archiveButton.click();
    await archiveButton.filter({ hasText: "归档" }).waitFor();
    assert.strictEqual(JSON.parse(fs.readFileSync(testDataFile, "utf8")).workItems[0].archived, false);
    await switchView(page, "record");
    await page.selectOption('#entry-form [name="type"]', "开发实现");
    assert.strictEqual(await page.locator("#work-item-select").inputValue(), "work-smoke-001");
    await switchView(page, "work-items");
    await archiveButton.click();
    await page.locator(".work-map-archived summary").waitFor();
    assert.strictEqual(JSON.parse(fs.readFileSync(testDataFile, "utf8")).workItems[0].archived, true);

    const saved = JSON.parse(fs.readFileSync(testDataFile, "utf8"));
    assert.strictEqual(saved.records.length, 2);
    const addedRecord = saved.records.find((record) => record.id !== "record-smoke-001");
    assert(addedRecord, "应写入新增记录");
    assert.strictEqual(addedRecord.start, "09:05");
    assert.strictEqual(addedRecord.end, "10:05");
    await switchView(page, "timeline");
    const deleteButtons = page.locator('[data-action="delete-record"]');
    await deleteButtons.first().click();
    await dialog.waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.strictEqual(await deleteButtons.count(), 2);
    await deleteButtons.first().click();
    await dialog.locator('[value="ok"]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-action="delete-record"]').length === 1);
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
    assert.strictEqual(await deleteButtons.count(), 1);
    // 从新建类型、关联工作到连续录入，最后检查各页延迟刷新的数据。
    await switchView(page, "work-items");
    await page.fill('#work-type-form [name="typeName"]', "连续录入");
    await page.click('#work-type-form [type="submit"]');
    await page.waitForFunction(() => document.querySelector("#work-map").textContent.includes("连续录入"));
    await page.selectOption("#work-item-type-select", "连续录入");
    await page.fill('#work-item-form [name="name"]', "录入测试");
    await page.click('#work-item-form [type="submit"]');
    await page.waitForFunction(() => document.querySelector("#work-map").textContent.includes("录入测试"));
    await switchView(page, "record");
    await page.click("#cancel-entry-edit");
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
      await page.selectOption('#entry-form [name="type"]', "连续录入");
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
    assert.strictEqual(await deleteButtons.count(), 11);
    await switchView(page, "stats");
    assert((await page.textContent("#stats-work-table")).includes("第10条"));
    await switchView(page, "work-items");
    assert((await page.textContent("#work-map")).includes("10 条记录"));
    assert.strictEqual(JSON.parse(fs.readFileSync(testDataFile, "utf8")).records.length, 11);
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

    await mini.evaluate(() => expandMini(true));
    await mini.selectOption('#entry-form [name="type"]', "需求沟通");
    await mini.fill('#entry-form [name="start"]', "2350");
    await mini.fill('#entry-form [name="end"]', "23：55");
    await mini.fill('#entry-form [name="content"]', "精简模式快速录入");
    await mini.locator('#entry-form [name="content"]').press("Control+Enter");
    await mini.waitForFunction(() => !document.querySelector('#entry-form [name="content"]').value);
    const updated = JSON.parse(fs.readFileSync(testDataFile, "utf8"));
    assert.strictEqual(updated.records.length, 12);
    assert.strictEqual(updated.records.at(-1).content, "精简模式快速录入");
    assert.strictEqual(updated.records.at(-1).end, "23:55");

    await mini.locator("#mini-recent").click();
    await page.waitForFunction(() => !document.querySelector(".app-shell").inert &&
      document.querySelector('#entry-form [name="content"]').value === "精简模式快速录入");
    assert.strictEqual(await page.locator("#entry-title").textContent(), "编辑工作记录");
    assert.strictEqual(JSON.parse(fs.readFileSync(windowStateFile, "utf8")).mode, "full");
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
    assert.strictEqual(await autostartApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length), 1);
  } finally {
    await autostartApp.close();
  }
  assert.strictEqual(fs.readFileSync(windowStateFile, "utf8"), savedWindowState);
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
