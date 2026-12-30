const { app, BrowserWindow, dialog, ipcMain, Menu, screen, Tray } = require("electron");
const { mkdirSync, readFileSync, writeFileSync } = require("fs");
const fs = require("fs/promises");
const path = require("path");
const { randomUUID } = require("crypto");
const { isDeepStrictEqual } = require("node:util");
const history = require("./core/history").createHistory();
const { setTimeout: delay } = require("timers/promises");

const { TEMP_TASK, migrateV1, migrateV2, migrateV3, normalizeState } = require("./migrate");
const EMPTY_STATE = { schemaVersion: 4, nodes: [TEMP_TASK], records: [], plans: {}, growth: { nodes: [], edges: [] } };

function getDataDirectory() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return process.env.PORTABLE_EXECUTABLE_DIR;
  }
  if (!app.isPackaged) return __dirname;
  if (process.platform === "darwin") {
    return path.dirname(path.dirname(path.dirname(path.dirname(process.execPath))));
  }
  return path.dirname(process.execPath);
}

function getDataFile() {
  if (process.env.DATA_FILE) {
    return path.resolve(getDataDirectory(), process.env.DATA_FILE);
  }
  return path.join(getDataDirectory(), "daily-data.json");
}

// 只对读取和临时文件写入设限。替换一旦开始，必须等到结果确定。
async function withFileTimeout(operation) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const timeout = new Promise((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(new Error("文件读写超时")), { once: true });
  });
  try {
    return await Promise.race([operation(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function replaceDataFile(tempFile, dataFile, onReplace) {
  // 只重试明确失败的操作。未返回结果时不能再发起替换。
  for (let attempt = 0; ; attempt++) {
    if (onReplace) await onReplace();
    try {
      await fs.rename(tempFile, dataFile);
      return;
    } catch (error) {
      if (attempt >= 4 || !["EBUSY", "EPERM", "EACCES"].includes(error.code)) throw error;
      await delay(100 * 2 ** attempt);
    }
  }
}

async function writeState(nextState, onReplace, preserve = false) {
  const normalized = preserve ? nextState : normalizeState(nextState);
  const dataFile = getDataFile();
  const tempFile = `${dataFile}.${randomUUID()}.tmp`;
  let pending;
  try {
    await withFileTimeout((signal) => {
      pending = fs.writeFile(tempFile, `${JSON.stringify(normalized, null, 2)}\n`, { signal });
      return pending;
    });
    await replaceDataFile(tempFile, dataFile, onReplace);
    return normalized;
  } catch (error) {
    // 超时后底层写入可能仍在进行，等它结束再清理，不影响下一次保存。
    Promise.resolve(pending).catch(() => {}).then(() => fs.unlink(tempFile)).catch(() => {});
    throw error;
  }
}

async function readState(create = true) {
  const dataFile = getDataFile();
  const read = () => withFileTimeout((signal) => fs.readFile(dataFile, { signal }));
  let content;
  try {
    content = await read();
  } catch (error) {
    if (!create || error.code !== "ENOENT") throw error;
    // 云盘可能在读取和创建之间恢复了文件，只允许排他创建。
    try {
      await withFileTimeout((signal) =>
        fs.writeFile(dataFile, `${JSON.stringify(EMPTY_STATE, null, 2)}\n`, { flag: "wx", signal })
      );
      return EMPTY_STATE;
    } catch (createError) {
      if (createError.code !== "EEXIST") throw createError;
      content = await read();
    }
  }
  const parsed = JSON.parse(content.toString("utf8").replace(/^\uFEFF/, ""));
  if (parsed?.schemaVersion === 1 || (parsed?.schemaVersion === undefined &&
      ["workTypes", "workItems", "records"].every((key) => Array.isArray(parsed?.[key])))) {
    const upgraded = migrateV1(parsed);
    return {
      migration: 1,
      content, upgraded,
    };
  }
  if (parsed?.schemaVersion === 2) return { migration: 2, content, upgraded: migrateV2(parsed) };
  if (parsed?.schemaVersion === 3) return { migration: 3, content, upgraded: migrateV3(parsed) };
  const invalidBookings = [];
  const normalized = normalizeState(parsed, invalidBookings);
  return invalidBookings.length ? { ...normalized, invalidBookings } : normalized;
}

let fullStateReady = false;
let approvedSource;

function createWindow(autostart) {
  const startInBall = autostart || windowState.mode === "ball";
  fullWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 680,
    ...windowState.full,
    // 完整模式启动时立刻显示窗口（与旧版一致），不等页面加载完。
    show: !startInBall,
    title: "每日工作记录",
    webPreferences,
  });
  windowState.full = fullWindow.getNormalBounds();
  fullWindow.on("close", () => {
    if (autostart && windowState.mode === "ball") return;
    windowState.full = fullWindow.getNormalBounds();
    saveWindowState();
  });
  fullWindow.on("closed", () => app.quit());
  // 点最小化即收成小球。
  fullWindow.on("minimize", () => {
    if (windowState.mode !== "full") return;
    windowState.full = fullWindow.getNormalBounds();
    showBall();
  });
  if (startInBall) {
    // 小球模式启动：先只加载小球，等它显示后再在后台加载隐藏的主窗口，避免两个页面同时抢资源。
    showBall(!autostart);
    miniWindow.once("ready-to-show", loadFull);
  } else {
    loadFull();
  }
}

let fullLoadRequested = false;
let fullLoaded = false;
function loadFull() {
  if (fullLoadRequested) return;
  fullLoadRequested = true;
  fullWindow.webContents.once("did-finish-load", () => { fullLoaded = true; });
  fullWindow.loadFile(indexFile);
}

const indexFile = path.join(__dirname, "index.html");
const webPreferences = {
  preload: path.join(__dirname, "preload.js"),
  contextIsolation: true,
  nodeIntegration: false,
};
const ballSize = 64;
let fullWindow;
let miniWindow;
let expanded = false;
let dragOffset;
let windowState;

function windowStateFile() {
  return process.env.WINDOW_STATE_FILE || path.join(app.getPath("userData"), "window-state.json");
}

function saveWindowState() {
  try {
    const file = windowStateFile();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(windowState));
  } catch (error) {
    console.warn("无法保存窗口配置", error.message);
  }
}

function isOnScreen({ x, y, width, height }) {
  return [x, y, width, height].every(Number.isSafeInteger) && screen.getAllDisplays().some(({ workArea: a }) =>
    x >= a.x && y >= a.y && x + width <= a.x + a.width && y + height <= a.y + a.height);
}

function readWindowState() {
  let saved;
  try {
    saved = JSON.parse(readFileSync(windowStateFile(), "utf8"));
  } catch {
    // 初次启动或配置损坏时使用默认位置。
  }
  const a = screen.getPrimaryDisplay().workArea;
  const ball = saved?.ball;
  return {
    mode: saved?.mode === "ball" ? "ball" : "full",
    full: saved?.full?.width >= 980 && saved.full.height >= 680 && isOnScreen(saved.full)
      ? saved.full : undefined,
    ball: ball && isOnScreen({ x: ball.x, y: ball.y, width: ballSize, height: ballSize })
      ? { x: ball.x, y: ball.y }
      : { x: a.x + a.width - ballSize - 16, y: a.y + Math.round((a.height - ballSize) * 0.6) },
  };
}

function miniBounds(open) {
  const ball = { ...windowState.ball, width: ballSize, height: ballSize };
  if (!open) return ball;
  const a = screen.getDisplayMatching(ball).workArea;
  const width = Math.min(360, a.width);
  const height = Math.min(400, a.height);
  return {
    x: Math.max(a.x, Math.min(ball.x, a.x + a.width - width)),
    y: Math.max(a.y, Math.min(ball.y, a.y + a.height - height)),
    width,
    height,
  };
}

function resizeMini(open) {
  expanded = open;
  // 透明窗口在部分平台上需要先允许调整大小。
  miniWindow.setResizable(true);
  miniWindow.setBounds(miniBounds(open));
  miniWindow.setResizable(false);
  watchCursor();
}

let cursorWatch;
function watchCursor() {
  clearInterval(cursorWatch);
  if (!expanded) return;
  let outsideSince;
  cursorWatch = setInterval(() => {
    if (!expanded || !miniWindow || windowState.mode !== "ball") return clearInterval(cursorWatch);
    const p = screen.getCursorScreenPoint();
    const b = miniWindow.getBounds();
    if (p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height) {
      outsideSince = undefined;
      return;
    }
    outsideSince ??= Date.now();
    if (Date.now() - outsideSince >= 1000) {
      outsideSince = Date.now();
      miniWindow.webContents.send("window:cursor-left");
    }
  }, 200);
}

function showBall(save = true) {
  fullWindow.hide();
  windowState.mode = "ball";
  if (save) saveWindowState();
  if (miniWindow) {
    resizeMini(false);
    miniWindow.webContents.send("window:refresh");
    miniWindow.showInactive();
    return;
  }
  miniWindow = new BrowserWindow({
    ...miniBounds(false),
    frame: false,
    transparent: true,
    hasShadow: false,
    skipTaskbar: true,
    resizable: false,
    show: false,
    // 透明小窗被系统节流（如 Windows 效率模式）后可能不再重绘而“消失”，关闭后台节流。
    webPreferences: { ...webPreferences, backgroundThrottling: false },
  });
  miniWindow.setAlwaysOnTop(true, "floating");
  miniWindow.once("ready-to-show", () => miniWindow.showInactive());
  miniWindow.on("closed", () => {
    miniWindow = undefined;
    // 小球被系统关闭（如 Alt+F4）时主窗口仍隐藏，直接退出，避免进程残留在后台。
    if (windowState.mode === "ball") app.quit();
  });
  miniWindow.loadFile(indexFile, { query: { mode: "mini" } });
}

function showFull(recordId) {
  miniWindow?.hide();
  dragOffset = undefined;
  windowState.mode = "full";
  saveWindowState();
  const contents = fullWindow.webContents;
  if (fullLoaded) contents.send("window:refresh", recordId);
  else {
    loadFull();
    contents.once("did-finish-load", () => contents.send("window:refresh", recordId));
  }
  if (fullWindow.isMinimized()) fullWindow.restore();
  fullWindow.show();
}

ipcMain.handle("window:version", () => app.getVersion());
ipcMain.handle("window:mode", (event, mode, recordId) => {
  if (mode === "ball" && event.sender === fullWindow?.webContents && windowState.mode === "full") {
    windowState.full = fullWindow.getNormalBounds();
    showBall();
  } else if (mode === "full" && event.sender === miniWindow?.webContents && windowState.mode === "ball") {
    showFull(typeof recordId === "string" ? recordId : undefined);
  }
});

ipcMain.handle("window:expand", (event, open) => {
  if (event.sender !== miniWindow?.webContents || windowState.mode !== "ball" || dragOffset) return false;
  resizeMini(open === true);
  return true;
});

ipcMain.handle("window:move", (event, phase) => {
  if (event.sender !== miniWindow?.webContents || expanded || windowState.mode !== "ball") return;
  const cursor = screen.getCursorScreenPoint();
  if (phase === "start") {
    dragOffset = { x: cursor.x - windowState.ball.x, y: cursor.y - windowState.ball.y };
  } else if (dragOffset && (phase === "move" || phase === "end")) {
    const a = screen.getDisplayNearestPoint(cursor).workArea;
    const right = a.x + a.width - ballSize;
    const bottom = a.y + a.height - ballSize;
    let x = Math.max(a.x, Math.min(cursor.x - dragOffset.x, right));
    let y = Math.max(a.y, Math.min(cursor.y - dragOffset.y, bottom));
    if (phase === "end") {
      if (x - a.x < 24) x = a.x;
      else if (right - x < 24) x = right;
      if (y - a.y < 24) y = a.y;
      else if (bottom - y < 24) y = bottom;
      dragOffset = undefined;
    }
    windowState.ball = { x, y };
    miniWindow.setPosition(x, y);
    if (phase === "end") saveWindowState();
  } else if (phase === "cancel") {
    dragOffset = undefined;
  }
});

ipcMain.handle("window:menu", (event) => {
  if (event.sender !== miniWindow?.webContents || expanded || windowState.mode !== "ball") return;
  const menu = Menu.buildFromTemplate([
    ...historyItems(miniWindow),
    { type: "separator" },
    { label: "回到完整模式", click: () => showFull() },
    { label: "退出", click: () => app.quit() },
  ]);
  return new Promise((resolve) => menu.popup({ window: miniWindow, callback: resolve }));
});

// 初始化也可能写入空状态。读写共用队列，避免并发操作同一临时文件。
let storageQueue = Promise.resolve();
function enqueueStorage(operation) {
  const result = storageQueue.then(operation);
  storageQueue = result.catch(() => {});
  return result;
}

ipcMain.handle("state:load", (event) => enqueueStorage(async () => {
  const full = event.sender === fullWindow?.webContents;
  if (!full && !fullStateReady) return { waitingForFull: true };
  const loaded = await readState();
  if (full) {
    const wasReady = fullStateReady;
    fullStateReady = !loaded.migration;
    approvedSource = loaded.content;
    if (loaded.migration && windowState.mode === "ball") {
      miniWindow?.hide();
      windowState.mode = "full";
      fullWindow.show();
    } else if (!wasReady && fullStateReady) {
      miniWindow?.webContents.send("window:refresh");
    }
  }
  if (loaded.migration) return { migration: loaded.migration };
  const current = businessState(loaded);
  windowBases.set(event.sender, current);
  if (history.observe(current)) updateHistoryMenu();
  // 隐藏主窗口仅在后台预加载，切回完整模式时会重新读取并提示。
  if (full && windowState.mode === "ball") return { ...loaded, deferCarryOver: true };
  return loaded;
}));
ipcMain.handle("state:migrate", (event) => enqueueStorage(async () => {
  if (event.sender !== fullWindow?.webContents || !approvedSource) throw new Error("请先确认升级");
  const loaded = await readState();
  if (!loaded.content?.equals(approvedSource)) throw new Error("旧文件已变化，请重新读取后确认");
  const now = new Date();
  const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate(), "-", now.getHours(),
    now.getMinutes(), now.getSeconds()].map((part) => String(part).padStart(part === "-" ? 1 : 2, "0")).join("");
  const backup = path.join(path.dirname(getDataFile()), `daily-data.v${loaded.migration}-backup-${stamp}.json`);
  const handle = await fs.open(backup, "wx");
  try {
    try {
      await handle.writeFile(loaded.content);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await fs.unlink(backup).catch(() => {});
    throw error;
  }
  await writeState(loaded.upgraded, async () => {
    if (!(await fs.readFile(getDataFile())).equals(loaded.content)) {
      throw new Error("备份后原文件已变化，请重新读取后确认");
    }
  }, loaded.migration === 2 || loaded.migration === 3);
  approvedSource = undefined;
  fullStateReady = true;
  miniWindow?.webContents.send("window:refresh");
  const invalidBookings = [];
  const normalized = normalizeState(loaded.upgraded, invalidBookings);
  windowBases.set(event.sender, normalized);
  history.observe(normalized);
  return invalidBookings.length ? { ...normalized, invalidBookings } : normalized;
}));
ipcMain.handle("state:cancel-migration", (event) => {
  if (event.sender === fullWindow?.webContents && approvedSource) app.quit();
});
const windowBases = new WeakMap();
const { businessState, createStore } = require("./core/state-store");
const store = createStore({
  history,
  read: () => readState(false),
  write: (next, check) => writeState(next, check, true),
});

ipcMain.handle("state:save", ({ sender }, changes, label) => enqueueStorage(async () => {
  if (!fullStateReady) throw new Error("请先完成数据升级");
  try {
    const base = await store.save(windowBases.get(sender), changes, label || "更新记录", () => {
      if (!sender.isDestroyed()) sender.send("state:replacing");
    });
    windowBases.set(sender, base);
  } finally {
    updateHistoryMenu();
  }
}));

ipcMain.handle("history:move", ({ sender }, direction) => enqueueStorage(async () => {
  if (!fullStateReady || !["undo", "redo"].includes(direction) ||
      sender !== activeWindow()?.webContents) return {};
  try {
    const result = await store.move(direction);
    if (result.state) windowBases.set(sender, result.state);
    return result;
  } finally {
    updateHistoryMenu();
  }
}));
ipcMain.handle("state:data-file", () => getDataFile());

let manualWindow;
function showManual() {
  if (manualWindow) {
    if (manualWindow.isMinimized()) manualWindow.restore();
    manualWindow.show();
    manualWindow.focus();
    return;
  }
  manualWindow = new BrowserWindow({
    title: "用户手册", width: 760, height: 740, minWidth: 420, minHeight: 360,
    backgroundColor: "#ffffff",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  manualWindow.on("focus", () => setManualFocus(true));
  manualWindow.on("blur", () => setManualFocus(false));
  manualWindow.on("closed", () => { manualWindow = null; setManualFocus(false); });
  manualWindow.loadFile(path.join(__dirname, "manual.html"));
}

function activeWindow() {
  return windowState.mode === "ball" ? miniWindow : fullWindow;
}

let manualFocused = false;
function setManualFocus(value) {
  manualFocused = value;
  updateHistoryMenu();
}

function historyItems(target) {
  const labels = history.labels();
  return [["undo","撤销"],["redo","重做"]].map(([key,name]) => ({
    label: labels[key] ? name + "：" + labels[key] : name,
    enabled: Boolean(labels[key]) && (!!target || !manualFocused),
    click: () => {
      if (target || !manualFocused) (target || activeWindow())?.webContents.send("history:request", key);
    },
  }));
}

let loginSettings;
let previousLabels;
function updateHistoryMenu() {
  const labels = { ...history.labels(), manualFocused };
  if (isDeepStrictEqual(previousLabels, labels)) return;
  previousLabels = labels;
  setApplicationMenu(loginSettings);
}

function setApplicationMenu(loginOptions) {
  loginSettings = loginOptions;
  const canSetLogin = app.isPackaged && (process.platform === "win32" || process.platform === "darwin");
  const about = {
    label: "关于",
    click: () => dialog.showMessageBox({
      title: "关于",
      message: `每日工作记录 V${app.getVersion()}`,
      buttons: ["确定"],
    }),
  };
  const quit = { label: "退出", role: "quit" };
  const template = [
    { label: "设置", submenu: [{
      label: "开机自启动",
      type: "checkbox",
      enabled: canSetLogin,
      checked: canSetLogin && app.getLoginItemSettings(loginOptions).openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ ...loginOptions, openAtLogin: item.checked });
        item.checked = app.getLoginItemSettings(loginOptions).openAtLogin;
      },
    }] },
    { label: "帮助", submenu: [
      { label: "用户手册", click: showManual },
      { type: "separator" },
      about,
    ] },
  ];
  template.unshift({ label: "编辑", submenu: [
        ...historyItems(),
        { type: "separator" },
        { label: "撤销文本", role: "undo", accelerator: null },
        { label: "重做文本", role: "redo", accelerator: null },
        { label: "剪切", role: "cut" },
        { label: "复制", role: "copy" },
        { label: "粘贴", role: "paste" },
        { label: "全选", role: "selectAll" },
  ] });
  if (process.platform === "darwin") template.unshift({ label: "每日工作记录", submenu: [about, quit] });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// 只允许运行一个实例：再次启动时调出已有的主窗口，避免两个实例各自保存、互相覆盖。
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
app.on("second-instance", () => {
  if (fullWindow) showFull();
});

let tray;
// Windows 托盘图标：小球找不到时也能从这里调出窗口或退出。
function createTray() {
  if (process.platform !== "win32") return;
  tray = new Tray(path.join(__dirname, "build", "icon.ico"));
  tray.setToolTip("每日工作记录");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "打开主窗口", click: () => showFull() },
    { label: "显示小球", click: () => {
      if (windowState.mode === "full") windowState.full = fullWindow.getNormalBounds();
      showBall();
    } },
    { type: "separator" },
    { label: "退出", click: () => app.quit() },
  ]));
  tray.on("click", () => showFull());
}

app.whenReady().then(() => {
  if (!primaryInstance) return;
  windowState = readWindowState();
  const loginOptions = process.platform === "win32" ? {
    path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    args: ["--autostart"],
  } : {};
  const autostart = process.argv.includes("--autostart") ||
    (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin);
  setApplicationMenu(loginOptions);
  createWindow(autostart);
  createTray();
});

app.on("window-all-closed", () => {
  app.quit();
});
