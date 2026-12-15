const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("fs/promises");
const path = require("path");
const { randomUUID } = require("crypto");
const { setTimeout: delay } = require("timers/promises");

const EMPTY_STATE = {
  schemaVersion: 1,
  workTypes: [],
  workItems: [],
  records: [],
};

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

function normalizeState(value) {
  return {
    schemaVersion: 1,
    workTypes: Array.isArray(value?.workTypes) ? value.workTypes : [],
    workItems: Array.isArray(value?.workItems) ? value.workItems : [],
    records: Array.isArray(value?.records) ? value.records : [],
  };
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

async function replaceDataFile(tempFile, dataFile) {
  // 只重试明确失败的操作。未返回结果时不能再发起替换。
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tempFile, dataFile);
      return;
    } catch (error) {
      if (attempt >= 4 || !["EBUSY", "EPERM", "EACCES"].includes(error.code)) throw error;
      await delay(100 * 2 ** attempt);
    }
  }
}

async function writeState(nextState, onReplace) {
  const normalized = normalizeState(nextState);
  const dataFile = getDataFile();
  const tempFile = `${dataFile}.${randomUUID()}.tmp`;
  let pending;
  try {
    await withFileTimeout((signal) => {
      pending = fs.writeFile(tempFile, `${JSON.stringify(normalized, null, 2)}\n`, { signal });
      return pending;
    });
    onReplace?.();
    await replaceDataFile(tempFile, dataFile);
    return normalized;
  } catch (error) {
    // 超时后底层写入可能仍在进行，等它结束再清理，不影响下一次保存。
    Promise.resolve(pending).catch(() => {}).then(() => fs.unlink(tempFile)).catch(() => {});
    throw error;
  }
}

async function readState() {
  const dataFile = getDataFile();
  const read = () => withFileTimeout((signal) => fs.readFile(dataFile, { encoding: "utf8", signal }));
  let content;
  try {
    content = await read();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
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
  const parsed = JSON.parse(content);
  if (!Array.isArray(parsed?.records) || !Array.isArray(parsed.workItems) || !Array.isArray(parsed.workTypes) ||
      parsed.records.some((entry) => typeof entry?.start !== "string" || typeof entry?.end !== "string") ||
      parsed.workItems.some((item) => !item || typeof item !== "object")) {
    throw new Error("工作记录数据格式异常");
  }
  return normalizeState(parsed);
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 680,
    title: "每日工作记录",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  window.loadFile(path.join(__dirname, "index.html"));
}

// 初始化也可能写入空状态。读写共用队列，避免并发操作同一临时文件。
let storageQueue = Promise.resolve();
function enqueueStorage(operation) {
  const result = storageQueue.then(operation);
  storageQueue = result.catch(() => {});
  return result;
}

ipcMain.handle("state:load", () => enqueueStorage(readState));
ipcMain.handle("state:save", (event, nextState) => enqueueStorage(async () => {
  // 只返回完成信号，避免每次录入都把完整历史再次复制到页面。
  await writeState(nextState, () => {
    if (!event.sender.isDestroyed()) event.sender.send("state:replacing");
  });
}));
ipcMain.handle("state:data-file", () => getDataFile());

app.whenReady().then(() => {
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  app.quit();
});
