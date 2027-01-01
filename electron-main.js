const { app, dialog, ipcMain, Menu, screen, Tray } = require("electron");
const quietTest = !app.isPackaged && process.argv.includes("--daily-quiet-test");
const { BrowserWindow } = quietTest ? require("./tests/quiet-electron") : require("electron");
const { mkdirSync, readFileSync, writeFileSync } = require("fs");
const fs = require("fs/promises");
const path = require("path");
const { randomUUID } = require("crypto");
const { isDeepStrictEqual } = require("node:util");
const history = require("./core/history").createHistory();
const { setTimeout: delay } = require("timers/promises");

const { TEMP_TASK, migrateV1, migrateV2, migrateV3, normalizeState } = require("./migrate");
const EMPTY_STATE = { schemaVersion: 4, nodes: [TEMP_TASK], records: [], plans: {}, growth: { nodes: [], edges: [] } };
const {createPartitions,atomic} = require("./core/partitions");
const dataRoot = path.join(getDataDirectory(),"Data");
const partitions = process.env.DATA_FILE ? null : createPartitions(dataRoot,replaceDataFile);
const preferencesFile = path.join(dataRoot,"config.json");
const sortOptions = ["priority","deadline","project"];
let defaultSort = "priority";
async function ensureConfig() {
  try {
    await fs.writeFile(preferencesFile,JSON.stringify({planSort:defaultSort,startup:"last"},null,2)+"\n",{flag:"wx"});
  } catch (e) {
    if (e.code!=="EEXIST") console.warn("未能初始化共享配置，沿用本机偏好",e.message);
  }
  if (windowState.workspace !== dataRoot) {
    windowState.workspace = dataRoot;
    saveWindowState();
  }
}
const {todayString} = require("./core/time");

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

async function readLegacy(create = true) {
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

async function readState(create = true) {
  if (!partitions) return readLegacy(create);
  const current = await partitions.read();
  if (current) {
    if (create) await ensureConfig();
    return current;
  }
  if (!create || fullStateReady || windowState.workspace===dataRoot)
    throw Error("未找到已使用的 Data 目录或清单，请检查同步状态");
  let source;
  try { source = await fs.readFile(getDataFile()); }
  catch (e) {
    if (e.code!=="ENOENT") throw e;
    await partitions.write(EMPTY_STATE,undefined,undefined,async()=>{
      try { await fs.access(getDataFile()); }
      catch (error) { if (error.code==="ENOENT") return; throw error; }
      throw Error("external");
    });
    await ensureConfig();
    return EMPTY_STATE;
  }
  const legacy = await readLegacy(false);
  if (!(await fs.readFile(getDataFile())).equals(source)) throw Error("external");
  return legacy.migration ? legacy : {migration:4,content:source,upgraded:JSON.parse(source.toString().replace(/^\uFEFF/,""))};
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
  const dir = process.platform==="win32" && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA,"Daily") : app.getPath("userData");
  return process.env.WINDOW_STATE_FILE || path.join(dir,"device-config.json");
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
    try { saved = JSON.parse(readFileSync(windowStateFile(), "utf8")); }
    catch (error) {
      if (error.code!=="ENOENT" || process.env.WINDOW_STATE_FILE) throw error;
      saved = JSON.parse(readFileSync(path.join(app.getPath("userData"),"window-state.json"),"utf8"));
    }
  } catch {
    // 初次启动或配置损坏时使用默认位置。
  }
  const a = screen.getPrimaryDisplay().workArea;
  const ball = saved?.ball;
  return {
    layout: saved?.layout ?? {},
    workspace: saved?.workspace,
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
  if (loaded.migration) return { migration: loaded.migration, split: Boolean(partitions) };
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
  const backupDir = partitions ? path.join(dataRoot,"Backups","migration") : path.dirname(getDataFile());
  await fs.mkdir(backupDir,{recursive:true});
  const backup = path.join(backupDir, `daily-data.v${loaded.migration}-backup-${stamp}.json`);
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
  const checkSource = async () => {
    if (!(await fs.readFile(getDataFile())).equals(loaded.content)) {
      throw new Error("备份后原文件已变化，请重新读取后确认");
    }
  };
  if (partitions) {
    if (!(await fs.readFile(backup)).equals(loaded.content)) throw Error("备份校验失败");
    await checkSource();
    await partitions.write(normalizeState(loaded.upgraded),undefined,undefined,checkSource);
    await ensureConfig();
  } else await writeState(loaded.upgraded,checkSource,loaded.migration === 2 || loaded.migration === 3);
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
  write: partitions ? (next,check,current) => {
    const ids = new Set(next.records.map(record=>record.id));
    const today = todayString();
    if (current.records.some(record=>record.date<today && !ids.has(record.id)))
      throw Error("历史时间片不能删除");
    return partitions.write(next,check,current);
  } : (next, check) => writeState(next, check, true),
});

const reviews = require("./core/review-transactions").transactions({
  directory:path.join(dataRoot,"Backups","review"),store,
  current:async()=>{
    if (!partitions || !fullStateReady) throw Error("请先打开应用并完成数据升级");
    return businessState(await readState(false));
  },
  dirty:async(lock=false,work=false)=> !fullWindow || fullWindow.isDestroyed() || fullWindow.webContents.executeJavaScript(
    `(() => {
      if (loading || projectDesk.hasAnyDraft() || document.querySelector(":is(#growth-desk,#project-desk) dialog[open]")) return true;
      if (${work} && (saving || entryModified() || document.querySelector("dialog[open]:not(#assistant), .tree-name-input"))) return true;
      if (${lock}) document.body.inert = true;
      return false;
    })()`
  ),
  unlock:async()=>{
    if (fullWindow && !fullWindow.isDestroyed())
      await fullWindow.webContents.executeJavaScript("document.body.inert = false").catch(()=>{});
  },
  refresh:()=>{
    updateHistoryMenu();
    if (fullWindow && !fullWindow.isDestroyed()) fullWindow.webContents.send("window:refresh");
  }
});

const isolatedHome = process.env.WINDOW_STATE_FILE && path.dirname(windowStateFile());
const home = isolatedHome || app.getPath("home");
const codexDir = (!isolatedHome && process.env.CODEX_HOME) || path.join(home,".codex");
const codexPaths = {
  config:path.join(codexDir,"config.toml"),
  skill:path.join(home,".agents","skills","daily-review","SKILL.md"),
  source:path.join(__dirname,"daily-review","SKILL.md")
};
const assistant = require("./core/assistant").assistant({
  codex:require("./core/codex-setup").setup(codexPaths),
  file:path.join(path.dirname(windowStateFile()),"review-assistant.json"),
  workspace:dataRoot,reviews,enqueue:enqueueStorage,version:app.getVersion()
});
app.on("before-quit",assistant.stop);
ipcMain.handle("assistant",async({sender},command,args)=>{
  if (sender!==fullWindow?.webContents || !partitions || !fullStateReady) throw Error("请先打开分片工作区");
  if (command==="install" || command==="reset") {
    const install=command==="install";
    const result=await dialog.showMessageBox(fullWindow,{
      type:"question",buttons:["取消",install?"开启并配置":"重置密钥"],defaultId:0,cancelId:0,
      message:install?"开启本机 MCP 并为 Codex 配置 Daily？":"让所有旧连接密钥立即失效？",
      detail:install?"Codex 将能读取工作资料、修改工作树、规划、归属和复盘。将保存偏好并更新以下文件，已有文件变更前在原目录备份：\n"+
        codexPaths.config+"\n"+codexPaths.skill:"所有客户端都要重新配置。普通关闭连接无需重置密钥。"
    });
    if (result.response!==1) return "已取消";
  }
  if (command==="export") {
    const result = await dialog.showOpenDialog(fullWindow,{title:"选择导出 daily-review 的目录",properties:["openDirectory","createDirectory"]});
    if (result.canceled) return "";
    const dir = path.join(result.filePaths[0],"daily-review");
    await fs.mkdir(dir,{recursive:true});
    await fs.copyFile(path.join(__dirname,"daily-review","SKILL.md"),path.join(dir,"SKILL.md"),fs.constants.COPYFILE_EXCL);
    return "已导出到 "+dir;
  }
  if (command==="restore" || command==="restoreWork") {
    const result = await dialog.showMessageBox(fullWindow,{type:"warning",buttons:["取消","恢复"],defaultId:0,cancelId:0,
      message:command==="restoreWork" ? "撤回这批工作整理？仅还原相关归属和工作项，恢复前会自动备份。" :
        "恢复全部项目和成长复盘？当前复盘将先自动备份，工作记录保持不变。"});
    if (result.response!==1) return "";
  }
  return enqueueStorage(async()=>{
    if (command==="copy") {
      require("electron").clipboard.writeText(assistant.connection(args));
      return "配置已复制，含本机密钥，请勿分享。";
    }
    if (command==="save") await assistant.configure(args);
    if (command==="install") await assistant.install(args.preferences);
    if (command==="reset") await assistant.reset();
    if (command==="restore") await reviews.restore(args.id,args.revision);
    if (command==="restoreWork") await reviews.restoreWork(args.id,args.revision);
    return assistant.status();
  });
});

ipcMain.handle("state:save", ({ sender }, changes, label) => enqueueStorage(async () => {
  if (!fullStateReady) throw new Error("请先完成数据升级");
  try {
    const previous = windowBases.get(sender);
    const base = await store.save(previous, changes, label || "更新记录", () => {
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
ipcMain.handle("state:data-file", () => partitions ? dataRoot : getDataFile());

ipcMain.handle("settings:load", async (_, defaults) => {
  if (!partitions) return null;
  windowState.layout = {...defaults.layout,...windowState.layout};
  let config;
  try { config = JSON.parse(await fs.readFile(preferencesFile,"utf8")); }
  catch (error) {
    if (error.code!=="ENOENT") throw error;
    defaultSort = sortOptions.includes(defaults.planSort) ? defaults.planSort : "priority";
    config = {planSort:defaultSort};
  }
  return {layout:windowState.layout,planSort:config.planSort};
});
ipcMain.handle("settings:save", (_,key,value) => enqueueStorage(async()=>{
  if (!partitions || !fullStateReady) return;
  if (key==="planSort" && sortOptions.includes(value)) {
    const config = JSON.parse(await fs.readFile(preferencesFile,"utf8"));
    await atomic(preferencesFile,JSON.stringify({...config,planSort:value},null,2)+"\n");
  } else if (["daily-timeline-sidetree","daily-timeline-form-height"].includes(key)) {
    windowState.layout[key] = value;
    saveWindowState();
  }
}));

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
      label:"AI 辅助复盘",enabled:Boolean(partitions),
      click:()=>{
        if (windowState.mode==="ball") showFull();
        fullWindow.webContents.send("assistant:open");
      }
    },{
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
  if (quietTest || process.platform !== "win32") return;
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
  if (partitions) enqueueStorage(assistant.init);
  windowState = readWindowState();
  let forceFull = false;
  if (partitions) {
    try {
      const {startup} = JSON.parse(readFileSync(preferencesFile,"utf8"));
      if (["ball","full"].includes(startup)) windowState.mode = startup;
      forceFull = startup==="full";
    } catch { /* No shared startup preference yet. */ }
  }
  const loginOptions = process.platform === "win32" ? {
    path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    args: ["--autostart"],
  } : {};
  const autostart = process.argv.includes("--autostart") ||
    (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin);
  setApplicationMenu(loginOptions);
  createWindow(autostart && !forceFull);
  createTray();
});

app.on("window-all-closed", () => {
  app.quit();
});
