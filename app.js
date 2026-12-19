const STORAGE_KEY = "daily-work-tracker-state-v4";
const TYPE_COLORS = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#dc2626", "#0891b2"];
const seedState = { schemaVersion: 2, nodes: [{
  id: "task-temp", kind: "task", parentId: null, name: "临时工作", fixed: true,
  order: 0, createdAt: "1970-01-01T00:00:00.000Z",
}], records: [], plans: {} };

let state = structuredClone(seedState);
let activeStatsRange = "day";
const statsFilters = {
  excludedTypes: new Set(),
  excludedWorkItems: new Set(),
};
let persistenceMode = "browser";
function storageNotice(message, retry = false) {
  const notice = document.querySelector("#storage-notice");
  notice.hidden = !message;
  notice.querySelector("span").textContent = message || "";
  document.querySelector("#retry-load").hidden = !retry;
}

function normalizeState(value) {
  if (value?.schemaVersion > 2) throw new Error("数据文件来自更新的版本");
  if (value?.schemaVersion !== 2) throw new Error("请在桌面应用中升级旧版数据");
  return value;
}

function setPersistenceStatus(message, mode = persistenceMode) {
  const status = document.querySelector("#sync-status");
  const detail = document.querySelector("#sync-detail");
  if (status) status.textContent = message;
  if (!detail) return;
  detail.textContent =
    mode === "desktop"
      ? "自动保存到同目录 daily-data.json。"
      : mode === "server"
        ? "通过本地服务自动保存到 daily-data.json，适合放在百度云盘同步目录。"
        : "当前使用浏览器本地存储；双击启动脚本后可自动写入 daily-data.json。";
}

async function loadStateFromStorage() {
  if (window.dailyWorkStorage) {
    persistenceMode = "desktop";
    const loaded = await window.dailyWorkStorage.loadState();
    setPersistenceStatus("桌面应用自动保存");
    if (isMini && (loaded.waitingForFull || loaded.migration)) return null;
    if (loaded.migration) {
      const [types, projects, records] = loaded.migration;
      if (!(await showMessage(`检测到旧版数据（${types} 个类型、${projects} 个关联工作、${records} 条记录），需要升级为新格式。会先自动备份原文件为 daily-data.v1-backup-YYYYMMDD-HHmmss.json。是否继续？`, true))) {
        await showMessage("未升级，应用将退出");
        await window.dailyWorkStorage.cancelMigration();
        return null;
      }
      return window.dailyWorkStorage.migrate();
    }
    return { ...normalizeState(loaded), invalidBookings: loaded.invalidBookings };
  }

  if (window.location.protocol !== "file:") {
    try {
      const response = await fetch("/api/state", { cache: "no-store" });
      if (response.ok) {
        persistenceMode = "server";
        setPersistenceStatus("自动保存到 JSON", "server");
        return normalizeState(await response.json());
      }
    } catch (error) {
      if (persistenceMode === "server") throw error;
    }
  }

  persistenceMode = "browser";
  setPersistenceStatus("浏览器本地保存", "browser");
  const saved = localStorage.getItem(STORAGE_KEY);
  return saved ? normalizeState(JSON.parse(saved)) : structuredClone(seedState);
}

async function writeState(payload, changes) {
  if (persistenceMode === "desktop") {
    await window.dailyWorkStorage.saveState(changes);
    setPersistenceStatus("已保存到 JSON", "desktop");
    return;
  }

  if (persistenceMode === "server") {
    const response = await fetch("/api/state", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new Error("Failed to persist state");
    }
    setPersistenceStatus("已保存到 JSON", "server");
    return;
  }

  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  setPersistenceStatus("已保存到浏览器", "browser");
}

function showMessage(message, needsConfirmation = false, { ok = "确定", cancel = "取消" } = {}) {
  const dialog = document.querySelector("#message-dialog");
  dialog.querySelector("p").textContent = message;
  const cancelButton = dialog.querySelector("[value=cancel]");
  cancelButton.hidden = !needsConfirmation;
  cancelButton.textContent = cancel;
  dialog.querySelector("[value=ok]").textContent = ok;
  dialog.returnValue = "";
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
    dialog.showModal();
  });
}

const dailyWindow = window.dailyWorkWindow;
const isMini = Boolean(dailyWindow && new URLSearchParams(location.search).get("mode") === "mini");
let loading = true;
let hasLoaded = false;
let saving = false;
let replacingFile = false;
window.dailyWorkStorage?.onReplacing(() => {
  if (saving) replacingFile = true;
});

async function saveChanges(changes) {
  if (saving || loading) return false;
  saving = true;
  replacingFile = false;
  const buttons = document.querySelectorAll(".entry-panel :is(input, textarea, select, button):enabled, .quick-record :is(input, button):enabled, #timeline-date, [data-action]");
  buttons.forEach((button) => { button.disabled = true; });
  setPersistenceStatus("正在保存...");
  const started = performance.now();
  const slow = setInterval(() => {
    const seconds = Math.floor((performance.now() - started) / 1000);
    const stage = replacingFile ? "正在替换数据文件" : "正在写入记录";
    storageNotice(`${stage}，已等待 ${seconds} 秒。请勿关闭窗口，仍可查看统计。`);
  }, 1000);
  try {
    const next = { ...state, ...changes };
    await writeState(next, changes);
    state = next;
    return true;
  } catch {
    clearInterval(slow);
    storageNotice();
    setPersistenceStatus("保存失败");
    await showMessage(replacingFile
      ? "保存失败，无法替换数据文件。请检查文件占用和目录权限，然后重试。"
      : "保存失败，变更未生效。请检查数据文件所在目录是否可写，然后重试。");
    return false;
  } finally {
    clearInterval(slow);
    storageNotice();
    saving = false;
    buttons.forEach((button) => { button.disabled = false; });
  }
}

function todayString() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseDate(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function shiftDate(day, offset) {
  const date = parseDate(day);
  date.setDate(date.getDate() + offset);
  return formatDate(date);
}

function formatDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function deadlineStatus(deadline, done, today = new Date()) {
  if (typeof deadline !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return null;
  const timestamp = Date.parse(deadline);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== deadline) return null;
  const localDay = formatDate(today);
  // 用 UTC 日期编号相减，避免夏令时使本地两天之间少于或多于 24 小时。
  const days = (timestamp - Date.parse(localDay)) / 86400000;
  const date = deadline.slice(0, 4) === localDay.slice(0, 4) ? deadline.slice(5) : deadline;
  if (done) return { text: date, kind: "date" };
  if (days < 0) return { text: `⚠ 已过期 ${-days} 天`, kind: "overdue" };
  if (days === 0) return { text: "⏰ 今天到期", kind: "today" };
  if (days === 1) return { text: "明天到期", kind: "tomorrow" };
  return { text: `${date} 到期`, kind: "date" };
}

function formatLongDate(dateString) {
  const date = parseDate(dateString);
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
  }).format(date);
}

function weekLabel(day, today = todayString()) {
  const monday = (value) => shiftDate(value, 1 - (parseDate(value).getDay() || 7));
  const start = monday(day);
  // 用日历日期计算周差，避免夏令时改变两次本地午夜之间的小时数。
  const offset = (Date.parse(start) - Date.parse(monday(today))) / 604800000;
  const label = offset === 0 ? "本周" : offset === -1 ? "上周" : offset === 1 ? "下周" :
    offset < 0 ? `${-offset}周前` : `${offset}周后`;
  return { label, start, end: shiftDate(start, 6) };
}

function updateDates() {
  const today = todayString();
  const day = document.querySelector("#timeline-date").value || today;
  document.querySelector("#timeline-date").dataset.current = day;
  const week = weekLabel(day, today);
  document.querySelector(".eyebrow").textContent = formatLongDate(today);
  document.querySelector("#weekday").textContent = "周" + "日一二三四五六"[parseDate(day).getDay()];
  document.querySelector("#relative-week").textContent = week.label;
  document.querySelector("#date-nav label").title = `${formatLongDate(day)} · ${week.start} 至 ${week.end}`;
  document.querySelector('#date-nav [data-step="0"]').disabled = day === today;
}

function getRange(range) {
  const baseDate = parseDate(document.querySelector("#timeline-date").value || todayString());
  if (range === "custom") {
    return {
      start: document.querySelector("#stats-start-date").value || formatDate(baseDate),
      end: document.querySelector("#stats-end-date").value || formatDate(baseDate),
    };
  }

  if (range === "day") {
    const date = formatDate(baseDate);
    return { start: date, end: date };
  }

  if (range === "week") {
    const day = baseDate.getDay() || 7;
    const start = new Date(baseDate);
    start.setDate(baseDate.getDate() - day + 1);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { start: formatDate(start), end: formatDate(end) };
  }

  if (range === "month") {
    const start = new Date(baseDate.getFullYear(), baseDate.getMonth(), 1);
    const end = new Date(baseDate.getFullYear(), baseDate.getMonth() + 1, 0);
    return { start: formatDate(start), end: formatDate(end) };
  }

  const quarterStartMonth = Math.floor(baseDate.getMonth() / 3) * 3;
  const start = new Date(baseDate.getFullYear(), quarterStartMonth, 1);
  const end = new Date(baseDate.getFullYear(), quarterStartMonth + 3, 0);
  return { start: formatDate(start), end: formatDate(end) };
}

function recordsInRange(range = getRange(activeStatsRange)) {
  return state.records.filter((record) => record.date >= range.start && record.date <= range.end);
}

function getNode(id) {
  return state.nodes.find((item) => item.id === id);
}

function normalizeTime(value) {
  if (typeof value !== "string") return null;
  // 兼容全角冒号、首尾空格
  let raw = value.trim().replace(/：/g, ":");
  if (!raw) return null;

  let hour;
  let minute;
  if (raw.includes(":")) {
    const parts = raw.split(":");
    if (parts.length !== 2) return null;
    [hour, minute] = parts;
  } else if (/^\d{3,4}$/.test(raw)) {
    // 900 -> 9:00，0930 -> 09:30
    hour = raw.slice(0, raw.length - 2);
    minute = raw.slice(-2);
  } else if (/^\d{1,2}$/.test(raw)) {
    // 9 -> 09:00
    hour = raw;
    minute = "0";
  } else {
    return null;
  }

  if (!/^\d{1,2}$/.test(hour) || !/^\d{1,2}$/.test(minute)) return null;
  const h = Number(hour);
  const m = Number(minute);
  if (h > 23 || m > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function minutesBetween(start, end) {
  return Math.max(0, timeMinute(end) - timeMinute(start));
}

function recordMinutes(record) {
  return Math.max(0, recordEndMinute(record) - timeMinute(record.start));
}

function timeMinute(time) {
  const [hour, minute] = (time ?? "").split(":").map(Number);
  return hour * 60 + minute;
}

function recordEndMinute(record) {
  return timeMinute(record.end) + (record.endNextDay ? 1440 : 0);
}

function recordEndDate(record) {
  return record.endNextDay ? shiftDate(record.date, 1) : record.date;
}

function recordEndLabel(record) {
  return (record.endNextDay ? "翌日" : "") + record.end;
}

function allocateMinutes(records) {
  const byRecord = new Map(records.map((record) => [record, 0]));
  const intervals = [...byRecord.keys()].map((record) => ({
    record, start: timeMinute(record.start), end: recordEndMinute(record),
  })).filter(({ start, end }) => Number.isFinite(end - start) && end > start);
  const points = [...new Set(intervals.flatMap(({ start, end }) => [start, end]))].sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const covered = intervals.filter(({ start, end }) => start <= points[i - 1] && end >= points[i]);
    if (!covered.length) continue;
    const length = points[i] - points[i - 1];
    total += length;
    for (const { record } of covered) byRecord.set(record, byRecord.get(record) + length / covered.length);
  }
  return { total, byRecord };
}

function allocateByDate(records, range) {
  // 按自然日分摊，按原记录的起始日汇总。范围外的相邻记录只参与分摊。
  const days = new Map();
  const byRecord = new Map();
  const owners = new Map();
  function add(date, segment, owner) {
    if (!days.has(date)) days.set(date, []);
    days.get(date).push(segment);
    owners.set(segment, owner);
  }
  for (const record of records) {
    const included = !range || (record.date >= range.start && record.date <= range.end);
    if (included) byRecord.set(record, 0);
    if (record.endNextDay) {
      add(record.date, { start: record.start, end: "24:00" }, record);
      add(recordEndDate(record), { start: "00:00", end: record.end }, record);
    } else {
      add(record.date, record, record);
    }
  }
  let total = 0;
  for (const day of days.values()) {
    for (const [segment, minutes] of allocateMinutes(day).byRecord) {
      const owner = owners.get(segment);
      if (!byRecord.has(owner)) continue;
      byRecord.set(owner, byRecord.get(owner) + minutes);
      total += minutes;
    }
  }
  return { total, byRecord };
}

function allocateRange(range, filtered = false) {
  const previous = shiftDate(range.start, -1);
  const next = shiftDate(range.end, 1);
  const context = state.records.filter((record) =>
    (record.date >= range.start && record.date <= next) || (record.date === previous && record.endNextDay));
  return allocateByDate(filtered ? getFilteredStatsRecords(context) : context, range);
}

function formatReportDuration(minutes) {
  // 统一格式：不满 1 小时写「45m」，否则保留一位小数，如「4.0h」。
  if (minutes < 60) return `${Math.round(minutes)}m`;
  return `${(minutes / 60).toFixed(1)}h`;
}

function formatDetailedDuration(minutes) {
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours === 0) return `${restMinutes}min`;
  if (restMinutes === 0) return `${hours}h`;
  return `${hours}h${restMinutes}min`;
}

function nextId(prefix, collection) {
  return `${prefix}-${Date.now().toString(36)}-${String(collection.length + 1).padStart(3, "0")}`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function nodePath(taskId) {
  const task = getNode(taskId);
  const project = getNode(task?.parentId);
  return project ? [getNode(project.parentId), project, task] : [task];
}

function pathLabel(taskId) {
  const path = nodePath(taskId);
  return [...(path.length === 1 ? ["未整理"] : []), ...path.map((node) => node.name)].join(" / ");
}

const MISC_TASK_NAME = "零碎工作";

function isMiscTask(node) {
  return node?.kind === "task" && node.name === MISC_TASK_NAME && getNode(node.parentId)?.kind === "project";
}

function projectMiscTask(projectId) {
  return state.nodes.find((node) => node.parentId === projectId && isMiscTask(node)) ?? {
    id: nextId("task", state.nodes), kind: "task", parentId: projectId, name: MISC_TASK_NAME, taskType: "standing",
    order: firstOrder(projectId), createdAt: new Date().toISOString(),
  };
}

function taskType(node) {
  return node.fixed ? "standing" : node.taskType ?? "todo";
}

function taskSymbol(node) {
  const type = taskType(node);
  const [icon, title] = { todo: ["list-todo", "待办项"], schedule: ["calendar-days", "日程项"],
    standing: ["infinity", "常驻项"] }[type];
  return `<span class="task-symbol ${type}" title="${title}" aria-label="${title}"><i data-lucide="${icon}"></i></span>`;
}

function plannedTasks(date) {
  const todos = (state.plans[date] ?? []).map(getNode).filter((node) => node && taskType(node) === "todo");
  const bookings = state.nodes.filter((node) => node.booking?.date === date && taskType(node) === "schedule")
    .sort((a, b) => a.booking.start.localeCompare(b.booking.start));
  return [...bookings, ...todos].filter((node) => !nodePath(node.id).some((entry) => entry.archived));
}

function taskStatus(task) {
  if (nodePath(task.id).some((node) => node?.archived)) return "（已归档）";
  return task.done ? "（已完成）" : "";
}


function createTaskPicker(container, { onChange, getEditTaskId } = {}) {
  container.classList.add("task-picker");
  container.innerHTML = '<input type="hidden" name="taskId">';
  const field = container.firstElementChild;
  let groups;
  let directionGroup;
  let projectGroup;

  function createSegment(key, label, getOptions, choose) {
    const segment = document.createElement("div");
    const listId = `${container.id}-${key}-options`;
    segment.className = "task-picker-segment";
    segment.dataset.pickerSegment = key;
    segment.innerHTML = `
      <input type="text" role="combobox" aria-label="${label}" placeholder="${label}"
        autocomplete="off" aria-autocomplete="list" aria-expanded="false" aria-controls="${listId}">
      <span class="task-picker-arrow" aria-hidden="true">⌄</span>
      <div id="${listId}" role="listbox" aria-label="${label}" hidden></div>`;
    container.append(segment);
    const input = segment.firstElementChild;
    const list = segment.lastElementChild;
    let options = [];
    let active = -1;
    let selected;

    function highlight(index) {
      list.children[active]?.classList.remove("active");
      active = index;
      const option = list.children[active];
      if (option) {
        option.classList.add("active");
        input.setAttribute("aria-activedescendant", option.id);
        option.scrollIntoView({ block: "nearest" });
      } else {
        input.removeAttribute("aria-activedescendant");
      }
    }

    function show(query = "") {
      const search = query.trim().toLowerCase();
      options = getOptions().filter(({ label, name = label }) => name.toLowerCase().includes(search));
      list.replaceChildren(...options.map((option, index) => {
        const row = document.createElement("div");
        row.id = `${listId}-${index}`;
        row.dataset.optionId = option.id ?? "";
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(option === selected));
        row.textContent = option.label;
        return row;
      }));
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      highlight(-1);
    }

    function close() {
      list.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.value = selected?.label ?? "";
      highlight(-1);
    }

    function open() {
      if (input.disabled || !list.hidden) return;
      show();
      input.select();
    }

    function commit(index) {
      if (options[index]) choose(options[index]);
    }

    input.addEventListener("focus", open);
    input.addEventListener("click", () => {
      open();
      if (input.value === selected?.label) input.select();
    });
    input.addEventListener("blur", close);
    input.addEventListener("input", () => show(input.value));
    list.addEventListener("mousedown", (event) => event.preventDefault());
    list.addEventListener("click", (event) => commit([...list.children].indexOf(event.target)));
    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        open();
        if (options.length) {
          const next = event.key === "ArrowDown" ? active + 1 : active < 0 ? options.length - 1 : active - 1;
          highlight(Math.max(0, Math.min(next, options.length - 1)));
        }
      } else if (!list.hidden && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (!list.hidden && event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        commit(active < 0 && options.length === 1 ? 0 : active);
      }
    });
    return {
      select(option, disabled = false) {
        selected = option;
        input.disabled = disabled;
        input.title = option?.label ?? "";
        close();
      },
      focus() {
        input.focus();
        open();
      },
    };
  }

  function selectTask(task) {
    field.value = task?.id ?? "";
    workItem.select(task);
  }

  const direction = createSegment("direction", "方向", () => groups, (option) => {
    const changed = directionGroup !== option;
    if (changed) {
      directionGroup = option;
      projectGroup = option.id === null ? option.options[0] : undefined;
      selectTask();
    }
    direction.select(directionGroup);
    project.select(projectGroup, option.id === null);
    if (changed) onChange?.(field.value);
    if (option.id === null) workItem.focus();
    else project.focus();
  });
  const project = createSegment("project", "项目", () => directionGroup?.options ?? [], (option) => {
    if (projectGroup !== option) {
      projectGroup = option;
      selectTask();
      onChange?.(field.value);
    }
    project.select(projectGroup);
    workItem.focus();
  });
  const workItem = createSegment("task", "工作项", () => projectGroup?.options ?? [], (task) => {
    selectTask(task);
    onChange?.(field.value);
  });

  function taskPath(taskId) {
    for (const direction of groups) {
      for (const project of direction.options) {
        const task = project.options.find(({ id }) => id === taskId);
        if (task) return [direction, project, task];
      }
    }
  }

  function setValue(taskId, fallbackId) {
    const [chosenDirection, chosenProject, task] =
      taskPath(taskId) ?? taskPath(fallbackId) ?? taskPath("task-temp") ?? [];
    directionGroup = chosenDirection;
    projectGroup = chosenProject;
    direction.select(directionGroup);
    project.select(projectGroup, directionGroup?.id === null);
    selectTask(task);
  }

  function refresh() {
    groups = taskPickerGroups(getEditTaskId?.());
    setValue(field.value, latestRecord(state.records)?.taskId);
  }

  refresh();
  return { setValue, getValue: () => field.value, refresh };
}

function taskPickerGroups(editTaskId) {
  const taskTimes = new Map();
  const projectTimes = new Map();
  const directionTimes = new Map();
  for (const record of state.records) {
    const time = recordEndDate(record) + record.end;
    const projectId = getNode(record.taskId)?.parentId;
    const directionId = getNode(projectId)?.parentId ?? null;
    for (const [times, id] of [[taskTimes, record.taskId], [projectTimes, projectId], [directionTimes, directionId]]) {
      if (time > (times.get(id) ?? "")) times.set(id, time);
    }
  }
  const compare = (times) => (a, b) =>
    (times.get(b.id) ?? "").localeCompare(times.get(a.id) ?? "") || a.order - b.order;
  const directions = new Map();
  const projects = new Map();
  for (const task of state.nodes) {
    if (task.kind !== "task") continue;
    const status = task ? taskStatus(task) : "";
    if (status && task.id !== editTaskId) continue;
    const project = getNode(task.parentId);
    const direction = getNode(project?.parentId);
    const directionId = direction?.id ?? null;
    if (!directions.has(directionId)) directions.set(directionId, {
      id: directionId, label: direction?.name ?? "未整理", order: direction?.order ?? Infinity, options: [],
    });
    if (!projects.has(task.parentId)) {
      const group = { id: task.parentId, label: project?.name ?? "—", order: project?.order ?? 0, options: [] };
      projects.set(task.parentId, group);
      directions.get(directionId).options.push(group);
    }
    projects.get(task.parentId).options.push({ id: task.id, label: task.name + status, name: task.name, order: task.order });
  }
  for (const { options } of projects.values()) options.sort(compare(taskTimes));
  for (const { options } of directions.values()) options.sort(compare(projectTimes));
  return [...directions.values()].sort(compare(directionTimes));
}

function selectEntryTask(id) {
  const form = document.querySelector("#entry-form");
  form.elements.taskId.value = id;
  const task = getNode(id);
  const project = task.kind === "project" ? task : getNode(task.parentId);
  const selectingProject = task.kind === "project";
  document.querySelector("#entry-task-path").textContent = selectingProject
    ? [getNode(project.parentId).name, project.name, MISC_TASK_NAME].join("/")
    : nodePath(id).map((node) => node.name).join("/") + taskStatus(task);
  document.querySelectorAll("#timeline-tree-rows [data-project-id]").forEach((row) => {
    row.setAttribute("aria-current", String(row.dataset.projectId === project?.id && (selectingProject || isMiscTask(task))));
  });
  document.querySelectorAll("#timeline-tree-rows [data-task-id]").forEach((row) => {
    row.setAttribute("aria-pressed", String(row.dataset.taskId === id));
  });
}

function renderEntryTasks(preferredId) {
  const { taskId, recordId } = document.querySelector("#entry-form").elements;
  const task = getNode(preferredId ?? taskId.value);
  const original = state.records.find((record) => record.id === recordId.value);
  selectEntryTask((task?.kind === "project" && !taskStatus(task)) ||
    (task?.kind === "task" && (!taskStatus(task) || original?.taskId === task.id)) ? task.id : "task-temp");
  renderPlanChips(document.querySelector("#entry-plan-chips"), selectEntryTask);
}

// 新增时间片上方列出今日规划快捷项。
function renderPlanChips(chips, choose) {
  const tasks = [getNode("task-temp"), ...plannedTasks(todayString())]
    .filter((node) => node?.kind === "task" && !taskStatus(node));
  chips.innerHTML = tasks.map((node) =>
    `<button type="button" class="plan-chip" data-task-id="${escapeHtml(node.id)}" title="${escapeHtml(pathLabel(node.id))}">${escapeHtml(nodePath(node.id).map((entry) => entry.name).join("/"))}</button>`).join("");
  chips.onclick = (event) => {
    const id = event.target.closest(".plan-chip")?.dataset.taskId;
    if (id) choose(id);
  };
}

const toggledNodes = new Set();
const openArchives = new Set();
const openCompleted = new Set();
const FLOATING = "floating";
const ROOT = "root";
const PRIORITIES = ["high", "medium", "low"];

function nodeChildren(kind, parentId) {
  return state.nodes.filter((node) => node.kind === kind && node.parentId === parentId)
    .sort((a, b) => a.order - b.order);
}

function renderWorkItems() {
  const today = new Date();
  document.querySelector("#tree-menu").hidden = true;
  const totals = new Map();
  let floatingMinutes = 0;
  for (const [record, minutes] of allocateByDate(state.records).byRecord) {
    const path = nodePath(record.taskId);
    if (path.length === 1) floatingMinutes += minutes;
    for (const node of path) totals.set(node.id, (totals.get(node.id) ?? 0) + minutes);
  }
  function branch(nodes, group) {
    const archived = nodes.filter((node) => node.archived);
    const completed = nodes.filter((node) => !node.archived && node.kind === "task" && node.done);
    return nodes.filter((node) => !node.archived && !(node.kind === "task" && node.done)).map(row).join("") + (archived.length ?
      `<details class="tree-archive" data-archive="${escapeHtml(group)}" ${openArchives.has(group) ? "open" : ""}>
        <summary>已归档（${archived.length}）</summary>${archived.map(row).join("")}
      </details>` : "") + (completed.length ?
      `<details class="tree-completed" data-completed="${escapeHtml(group)}" ${openCompleted.has(group) ? "open" : ""}>
        <summary>已完成（${completed.length}）</summary>${completed.map(row).join("")}
      </details>` : "");
  }
  function row(node) {
    const { id, kind } = node;
    const childKind = kind === "direction" ? "project" : "task";
    const expandable = kind !== "task";
    const priority = !expandable && !node.fixed && PRIORITIES.includes(node.priority) && node.priority;
    const deadline = !expandable && !node.fixed &&
      deadlineStatus(node.deadline, node.done || nodePath(id).some((entry) => entry.archived), today);
    const open = toggledNodes.has(id) === (kind === "project");
    return `<div class="tree-node">
      <div class="tree-row tree-${kind}${priority ? " tree-priority-" + priority : ""}" data-node="${escapeHtml(id)}" draggable="${kind !== "direction" && !node.fixed}">
        ${expandable ? `<button type="button" class="text-button tree-toggle" aria-expanded="${open}" aria-label="${open ? "折叠" : "展开"}" data-action="tree-toggle" data-id="${escapeHtml(id)}">${open ? "▾" : "▸"}</button>` : ""}
        ${expandable ? "" : taskSymbol(node)}
        ${kind === "project" ? '<span class="tree-project-icon" aria-hidden="true">📁</span>' : ""}
        <span class="tree-name${node.done ? " tree-done" : ""}" title="${escapeHtml(node.description ?? "")}">${escapeHtml(node.name)}</span>
        ${node.booking ? `<small class="booking-time">${escapeHtml(node.booking.date)} ${escapeHtml(node.booking.start)}–${escapeHtml(node.booking.end)}</small>` : ""}
        <span class="tree-duration">${formatReportDuration(totals.get(id) ?? 0)}</span>
        ${deadline ? `<span class="tree-deadline tree-deadline-${deadline.kind}">${deadline.text}</span>` : ""}
        ${expandable ? `<button type="button" class="text-button tree-add" data-action="tree-plus" data-id="${escapeHtml(id)}" aria-label="${kind === "direction" ? "新建项目" : "新建工作项"}" title="${kind === "direction" ? "新建项目" : "新建工作项"}">+</button>` : ""}
      </div>
      ${expandable && open ? `<div class="tree-children">${branch(nodeChildren(childKind, id), "node:" + id)}</div>` : ""}
    </div>`;
  }
  const open = !toggledNodes.has(FLOATING);
  const unsorted = nodeChildren("task", null).filter((node) => !node.fixed && !node.archived && !node.done).length;
  document.querySelector("#work-map").innerHTML = `
    <div class="tree-row tree-direction" data-floating>
      <button class="text-button tree-toggle" aria-expanded="${open}" aria-label="${open ? "折叠未整理" : "展开未整理"}" data-action="tree-toggle-floating" type="button">${open ? "▾" : "▸"}</button>
      <span class="tree-floating-name">未整理</span><span class="tree-duration">${formatReportDuration(floatingMinutes)}</span>
      ${unsorted ? `<span class="tree-badge" title="${unsorted} 个工作项待整理到项目">${unsorted} 待整理</span>` : ""}
      <button type="button" class="text-button tree-add" data-action="tree-plus" aria-label="新建浮动工作项" title="新建浮动工作项">+</button>
    </div>
    ${open ? `<div class="tree-children">${branch(nodeChildren("task", null), FLOATING)}</div>` : ""}` +
    branch(nodeChildren("direction", null), ROOT);
  window.lucide?.createIcons();
}

const timelineSelection = new Set();
const timelineBranches = new Map();
const timelineDragType = "application/x-daily-records";
let timelineDragged = [];
let timelineHoverTimer;
let timelineTreeData;

function renderTimelineTree() {
  const { byRecord } = timelineTreeData;
  const search = document.querySelector("#timeline-tree-search").value.trim().toLowerCase();
  const totals = new Map();
  let floatingMinutes = 0;
  for (const [record, minutes] of byRecord) {
    const path = nodePath(record.taskId);
    if (path.length === 1) floatingMinutes += minutes;
    for (const node of path) totals.set(node.id, (totals.get(node.id) ?? 0) + minutes);
  }
  const visible = (node) => node?.kind === "task" && !taskStatus(node);
  const duration = (minutes) => minutes ? formatReportDuration(minutes) : "—";
  const matches = (name) => name.toLowerCase().includes(search);
  const selectedTask = document.querySelector("#entry-form").elements.taskId.value;
  const taskRow = (task, name = task.name) =>
    `<button type="button" class="timeline-tree-row" data-task-id="${escapeHtml(task.id)}" aria-pressed="${task.id === selectedTask}">
      <span>${escapeHtml(name)}</span><span data-duration>${duration(totals.get(task.id))}</span>
    </button>`;
  const branch = (id, kind, name, minutes, children) => {
    const open = Boolean(search) || (timelineBranches.get(id) ?? (kind !== "project"));
    const selected = id === selectedTask || (isMiscTask(getNode(selectedTask)) && getNode(selectedTask).parentId === id);
    return `<details data-tree-kind="${kind}" data-tree-id="${escapeHtml(id)}"${open ? " open" : ""}>
      <summary class="timeline-tree-row"${kind === "project" ? ` data-project-id="${escapeHtml(id)}" aria-current="${selected}" title="单击展开或收起，双击项目名记入零碎工作"` : ""}><span>${escapeHtml(name)}</span><span data-duration>${duration(minutes)}</span></summary>
      <div class="timeline-tree-children">${children}</div>
    </details>`;
  };
  const directions = nodeChildren("direction", null).filter((node) => !node.archived).map((direction) => {
    const projects = nodeChildren("project", direction.id).filter((node) => !node.archived).map((project) => {
      const parentMatches = matches(direction.name) || matches(project.name);
      const tasks = nodeChildren("task", project.id).filter(visible)
        .filter((task) => parentMatches || matches(task.name));
      return tasks.length || parentMatches
        ? branch(project.id, "project", project.name, totals.get(project.id), tasks.map((task) => taskRow(task)).join("")) : "";
    }).join("");
    return projects || matches(direction.name)
      ? branch(direction.id, "direction", direction.name, totals.get(direction.id), projects) : "";
  }).join("");
  const floating = nodeChildren("task", null).filter(visible)
    .filter((task) => matches("未整理") || matches(task.name)).map((task) => taskRow(task)).join("");
  const planned = plannedTasks(todayString()).filter(visible)
    .filter((task) => task.id !== "task-temp").map((task) => {
      const name = nodePath(task.id).map((node) => node.name).join("/");
      return matches(name) ? taskRow(task, name) : "";
    }).join("");
  document.querySelector("#timeline-tree-rows").innerHTML =
    `<h3>今日规划</h3>${planned}<h3>全部工作项</h3>${directions}
      ${floating || matches("未整理") ? branch("", "floating", "未整理", floatingMinutes, floating) : ""}`;
}

function bindTimelineTree() {
  const layout = document.querySelector("#timeline-layout");
  const list = document.querySelector("#timeline-list");
  const splitter = document.querySelector("#timeline-splitter");
  const toggle = document.querySelector("#timeline-tree-toggle");
  const aside = document.querySelector("#timeline-side-tree");
  const search = document.querySelector("#timeline-tree-search");
  const rows = document.querySelector("#timeline-tree-rows");
  const key = "daily-timeline-sidetree";
  let preference;
  try { preference = JSON.parse(localStorage.getItem(key)); } catch { /* 使用默认布局 */ }
  let width = Math.max(220, Number(preference?.width) || 280);
  let open = preference?.open !== false;
  let resize;
  function show(visible, size) {
    aside.hidden = !visible;
    aside.style.setProperty("--timeline-tree-width", `${size}px`);
    toggle.textContent = visible ? "›" : "‹";
    toggle.setAttribute("aria-expanded", String(visible));
    toggle.setAttribute("aria-label", visible ? "收起工作树" : "展开工作树");
  }
  function remember() {
    localStorage.setItem(key, JSON.stringify({ open, width }));
    show(open, width);
  }
  show(open, width);
  toggle.onclick = () => { open = !open; remember(); };
  splitter.onpointerdown = (event) => {
    if (event.button !== 0 || toggle.contains(event.target)) return;
    resize = { x: event.clientX, start: aside.getBoundingClientRect().width, pointer: event.pointerId };
    splitter.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  splitter.onpointermove = (event) => {
    if (resize?.pointer !== event.pointerId) return;
    resize.raw = resize.start + resize.x - event.clientX;
    show(resize.raw > 0, Math.max(220, Math.min(resize.raw, layout.clientWidth / 2)));
  };
  splitter.onpointerup = (event) => {
    if (resize?.pointer !== event.pointerId) return;
    if (resize.raw !== undefined) {
      open = resize.raw >= 120;
      if (open) width = aside.getBoundingClientRect().width;
      remember();
    }
    resize = null;
  };
  splitter.onlostpointercapture = () => { resize = null; show(open, width); };

  search.oninput = () => { clearHover(); renderTimelineTree(); };
  let pendingToggle;
  rows.onclick = (event) => {
    const task = event.target.closest("[data-task-id]");
    if (task && !saving && !loading) selectEntryTask(task.dataset.taskId);
    const summary = event.target.closest("summary");
    if (!summary) return;
    const branch = summary.parentElement;
    const toggle = () => {
      if (!branch.isConnected) return;
      branch.open = !branch.open;
      if (!search.value.trim()) timelineBranches.set(branch.dataset.treeId, branch.open);
    };
    event.preventDefault();
    if (!summary.dataset.projectId || !event.detail || !event.target.closest("summary > span:first-child")) {
      toggle();
      return;
    }
    // 等待第二次点击，避免双击选中时树先收起又展开。
    if (event.detail === 2 && pendingToggle?.branch === branch) {
      clearTimeout(pendingToggle.timer);
      if (pendingToggle.wasOpen !== branch.open) toggle();
      pendingToggle = null;
    } else {
      pendingToggle = { branch, wasOpen: branch.open, timer: setTimeout(toggle, 250) };
    }
  };
  rows.ondblclick = (event) => {
    const name = event.target.closest("summary[data-project-id] > span:first-child");
    if (name && !saving && !loading) selectEntryTask(name.parentElement.dataset.projectId);
  };

  list.addEventListener("click", (event) => {
    const block = event.target.closest("[data-record-id]");
    if (!block || saving || loading) return;
    if (event.ctrlKey || event.metaKey) {
      event.stopPropagation();
      const id = block.dataset.recordId;
      if (timelineSelection.has(id)) timelineSelection.delete(id);
      else timelineSelection.add(id);
      block.classList.toggle("calendar-selected", timelineSelection.has(id));
      return;
    }
    timelineSelection.clear();
    list.querySelectorAll(".calendar-selected").forEach((row) => row.classList.remove("calendar-selected"));
    editRecord(block.dataset.recordId);
  });
  list.ondragstart = (event) => {
    const block = event.target.closest("[data-record-id]");
    if (!block || saving || loading) { event.preventDefault(); return; }
    const id = block.dataset.recordId;
    const ids = timelineSelection.has(id) ? [...timelineSelection] : [id];
    timelineDragged = timelineTreeData.records.filter((record) => ids.includes(record.id));
    event.dataTransfer.setData(timelineDragType, JSON.stringify(timelineDragged.map((record) => record.id)));
    event.dataTransfer.effectAllowed = "move";
  };
  const dropSelector = "[data-task-id], [data-project-id]";
  let hovered;
  let originalDuration;
  function clearHover() {
    clearTimeout(timelineHoverTimer);
    if (hovered?.matches(dropSelector)) {
      hovered.classList.remove("timeline-drop-target");
      hovered.querySelector("[data-duration]").textContent = originalDuration;
    }
    hovered = null;
  }
  list.ondragend = () => { timelineDragged = []; clearHover(); };
  rows.ondragover = (event) => {
    if (saving || loading || !timelineDragged.length || !event.dataTransfer.types.includes(timelineDragType)) return;
    const row = event.target.closest(".timeline-tree-row");
    if (row?.matches(dropSelector)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    }
    if (row === hovered) return;
    clearHover();
    hovered = row;
    if (row?.matches(dropSelector)) {
      const duration = row.querySelector("[data-duration]");
      originalDuration = duration.textContent;
      duration.textContent = "+" + formatDetailedDuration(timelineDragged.reduce((sum, record) => sum + recordMinutes(record), 0));
      row.classList.add("timeline-drop-target");
    }
    if (row?.parentElement.matches('details[data-tree-kind="project"]:not([open])')) {
      const branch = row.parentElement;
      timelineHoverTimer = setTimeout(() => {
        branch.open = true;
        timelineBranches.set(branch.dataset.treeId, true);
      }, 600);
    }
  };
  rows.ondragleave = (event) => {
    if (hovered?.contains(event.target) && !hovered.contains(event.relatedTarget)) clearHover();
  };
  rows.ondrop = async (event) => {
    const target = event.target.closest(dropSelector);
    clearHover();
    if (!target || saving || loading || !timelineDragged.length ||
        !event.dataTransfer.types.includes(timelineDragType)) return;
    event.preventDefault();
    const ids = timelineDragged.map((record) => record.id);
    if (event.dataTransfer.getData(timelineDragType) !== JSON.stringify(ids)) return;
    const task = target.dataset.projectId ? projectMiscTask(target.dataset.projectId) : getNode(target.dataset.taskId);
    const taskId = task.id;
    const changed = new Set(timelineDragged.filter((record) => record.taskId !== taskId));
    timelineDragged = [];
    if (changed.size && await saveChanges({
      ...(!getNode(taskId) && { nodes: [...state.nodes, task] }),
      records: state.records.map((record) => changed.has(record)
        ? { ...record, taskId, taskType: taskType(task), bookingId: task.bookingId } : record),
    })) {
      const form = document.querySelector("#entry-form");
      const previous = [...changed].find((record) => record.id === form.elements.recordId.value);
      if (previous?.taskId === form.elements.taskId.value) selectEntryTask(taskId);
      refreshUi({ recordsOnly: true });
    }
  };
}

function timelineScale(span, fixed = 0) {
  const list = document.querySelector("#timeline-list");
  const available = list.clientHeight - 72 - fixed; // 表头 52px + 底部留白 + 横向滚动条
  return available > 0 ? Math.min(1.6, Math.max(0.4, available / span)) : 1.6;
}

let timelineLastScale = null;
new ResizeObserver(() => {
  const view = document.querySelector("#timeline-view");
  if (!view?.classList.contains("active") || timelineLastScale === null) return;
  const span = timelineLastScale.span;
  if (Math.abs(timelineScale(span, timelineLastScale.fixed) - timelineLastScale.scale) > 0.02) renderTimeline();
}).observe(document.querySelector("#timeline-list"));

function renderTimeline() {
  const date = document.querySelector("#timeline-date").value || todayString();
  const list = document.querySelector("#timeline-list");
  const records = state.records.filter((record) => record.date === date);
  const form = document.querySelector("#entry-form");
  if (form.elements.recordId.value && !records.some((record) => record.id === form.elements.recordId.value)) resetEntryForm();
  // 预约只参与排版，不进入实际工时、统计或导出。
  const reservations = plannedTasks(date).filter((task) => task.booking && !task.done)
    .map((task) => ({ ...task.booking, taskId: task.id, reservation: true }));
  const blocks = [...records, ...reservations].map((record) => {
    const start = timeMinute(record.start);
    return { record, start, end: Math.max(start, recordEndMinute(record)) };
  }).sort((a, b) => a.start - b.start);
  const { total, byRecord } = allocateRange({ start: date, end: date });
  timelineSelection.clear();
  timelineDragged = [];
  clearTimeout(timelineHoverTimer);
  timelineTreeData = { records, byRecord };
  renderTimelineTree();
  const first = blocks[0]?.start ?? 0;
  const last = blocks.reduce((end, block) => Math.max(end, block.end), first);
  const actual = blocks.filter(({ record }) => !record.reservation);
  const span = last - first;
  document.querySelector("#timeline-summary").textContent =
    `实际记录 ${(total / 60).toFixed(1)}h · 空白 ${((span - allocateMinutes(records).total) / 60).toFixed(1)}h`;
  if (!blocks.length) {
    list.innerHTML = '<div class="empty-state">这一天还没有记录。</div>';
    return;
  }

  const origin = Math.floor(first / 60) * 60;
  const limit = (Math.floor(last / 60) + 1) * 60;
  const clock = (minute) => [Math.floor(minute / 60) % 24, minute % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");
  const clockLabel = (minute) => (minute >= 1440 ? "翌日" : "") + clock(minute);

  const blanks = [];
  let coveredUntil = first;
  for (const { start, end } of actual.filter((block) => block.end > block.start)) {
    if (start - coveredUntil >= 5) blanks.push({ from: coveredUntil, to: start });
    coveredUntil = Math.max(coveredUntil, end);
  }
  if (last > coveredUntil) blanks.push({ from: coveredUntil, to: last });
  const COLLAPSED = 26;
  const collapsed = blanks.filter(({ from, to }) => to - from >= 30 &&
    !blocks.some(({ record, start, end }) => record.reservation && start < to && end > from));
  const collapsedMinutes = collapsed.reduce((sum, { from, to }) => sum + to - from, 0);
  // 纵向按当天时间范围（扣除压缩的空白）铺满可用高度，每小时最高 96px；最低 24px/小时，再长才滚动。
  const scale = timelineScale(limit - origin - collapsedMinutes, collapsed.length * COLLAPSED);
  timelineLastScale = { span: limit - origin - collapsedMinutes, fixed: collapsed.length * COLLAPSED, scale };
  // 时间片终点取插入前的坐标，下一段的起点取插入后的坐标。
  const offsets = [];
  const position = (minute, endEdge = false) => {
    let y = (minute - origin) * scale;
    for (const { from, to } of collapsed) {
      if (minute <= from) break;
      const inside = Math.min(minute, to) - from;
      y += inside * (COLLAPSED / (to - from) - scale);
    }
    for (const { at, pixels } of offsets) {
      if (minute < at || (endEdge && minute === at)) break;
      y += pixels;
    }
    return y;
  };
  const visualEnd = ({ start, end }) => Math.max(position(end, true), position(start) + 28);
  for (const { from } of blanks) {
    const top = position(from);
    const bottom = actual.reduce((max, block) => block.start < from && block.end <= from
      ? Math.max(max, visualEnd(block)) : max, top);
    if (bottom > top) offsets.push({ at: from, pixels: bottom - top });
  }

  let ticks = "";
  let labels = "";
  let lastLabel = -Infinity;
  // 上限两天，防止异常时间值让循环失控。
  for (let hour = origin; hour <= limit && hour <= origin + 2880; hour += 60) {
    if (collapsed.some(({ from, to }) => hour > from && hour < to)) continue;
    const top = position(hour);
    ticks += `<div class="calendar-tick" style="top:${top}px"></div>`;
    if (top - lastLabel >= 16) {
      labels += `<span style="top:${top}px">${clockLabel(hour)}</span>`;
      lastLabel = top;
    }
  }

  const gaps = blanks.map(({ from, to }) => {
    const top = position(from);
    const short = collapsed.some((gap) => gap.from === from) ? ` · ${formatDetailedDuration(to - from)}` : "";
    return `<button type="button" class="calendar-gap${short ? " calendar-gap-collapsed" : ""}" data-action="fill-gap" data-date="${escapeHtml(from >= 1440 ? shiftDate(date, 1) : date)}"
      data-start="${clock(from)}" data-end="${clock(to)}" data-next-day="${from < 1440 && to >= 1440}" style="top:${top}px;height:${position(to, true) - top}px">${clockLabel(from)}–${clockLabel(to)} 未记录${short}</button>`;
  }).join("");
  const byProject = new Map();
  for (const block of blocks) {
    const project = nodePath(block.record.taskId).find((node) => node?.kind === "project");
    const id = project?.id ?? null;
    if (!byProject.has(id)) byProject.set(id, []);
    byProject.get(id).push(block);
  }

  const hues = [220, 158, 35, 263, 0, 192];
  const columns = nodeChildren("direction", null).flatMap((direction, directionIndex) =>
    nodeChildren("project", direction.id).map((project, projectIndex) => {
      const shade = projectIndex % 4;
      const saturation = (80 - shade * 7) / (1 + Math.floor(projectIndex / 4) / 4);
      const color = `hsl(${hues[directionIndex % hues.length]} ${saturation}% ${36 + shade * 7}%)`;
      return { id: project.id, name: project.name, direction: direction.name, color };
    }));
  columns.push({ id: null, name: "未整理", direction: "", color: "#64748b" });

  const entries = columns.filter(({ id }) => byProject.has(id)).map(({ id, name, direction, color }) => {
    const projectBlocks = byProject.get(id);
    const clusters = [];
    let clusterEnd = -Infinity;
    for (const block of projectBlocks) {
      if (position(block.start) >= clusterEnd) clusters.push([]);
      clusters.at(-1).push(block);
      // 按显示高度（含最小高度）判断是否并排，避免短记录压住下一条。
      clusterEnd = Math.max(clusterEnd, visualEnd(block));
    }
    const minutes = projectBlocks.reduce((sum, { record }) => sum + (byRecord.get(record) ?? 0), 0);
    const subtitle = [direction, formatDetailedDuration(Math.round(minutes))].filter(Boolean).join(" · ");
    const projectEntries = clusters.map((cluster) => {
      const columnEnds = [];
      for (const block of cluster) {
        const available = columnEnds.findIndex((end) => end <= position(block.start));
        block.column = available < 0 ? columnEnds.length : available;
        columnEnds[block.column] = visualEnd(block);
      }
      const width = 100 / columnEnds.length;
      return cluster.map(({ record, start, end, column }) => {
        if (record.reservation) {
          const task = getNode(record.taskId);
          const label = escapeHtml(task.name);
          return `<article class="calendar-record booking" style="top:${position(start)}px;height:${position(end, true) - position(start)}px;left:${column * width}%;width:${width}%">
            <button type="button" class="calendar-edit" data-booking="${escapeHtml(task.id)}" title="预约 · ${label}">
              <strong>${escapeHtml(record.start)}–${escapeHtml(record.end)} · 预约</strong><span>${label}</span>
            </button></article>`;
        }
        const id = escapeHtml(record.id);
        const title = escapeHtml([record.start + "–" + recordEndLabel(record), pathLabel(record.taskId), record.content, record.note].filter(Boolean).join("\n"));
        return `<article class="calendar-record${record.id === form.elements.recordId.value ? " calendar-editing" : ""}" data-record-id="${id}" style="top:${position(start)}px;
          height:${position(end, true) - position(start)}px;left:${column * width}%;width:${width}%">
          <button type="button" draggable="true" class="calendar-edit" data-action="edit-record" data-id="${id}" title="${title}">
            <strong>${escapeHtml(record.start)}–${escapeHtml(recordEndLabel(record))}</strong>
            <span>${escapeHtml(getNode(record.taskId).name)} · ${escapeHtml(record.content.split(/\r?\n/, 1)[0])}</span>
          </button>
        </article>`;
      }).join("");
    }).join("");
    return `<section class="calendar-project" data-project="${escapeHtml(id ?? "")}" style="--record-color:${color}">
      <header class="calendar-heading"><strong title="${escapeHtml(name)}">${escapeHtml(name)}</strong><span>${escapeHtml(subtitle)}</span></header>
      <div class="calendar-track">${projectEntries}</div>
    </section>`;
  });

  list.innerHTML = `<div class="calendar-scroll"><div class="calendar-grid" style="--project-count:${entries.length};--track-height:${position(limit)}px">
    <div class="calendar-axis"><div class="calendar-track">${labels}</div></div>
    ${entries.join("")}
    <div class="calendar-overlay">${ticks}${gaps}</div>
  </div></div>`;
}

function reportPath(taskId) {
  const path = nodePath(taskId);
  return path.length === 3 ? path : [
    { id: null, name: "未整理" }, { id: null, name: "浮动工作项" }, ...path,
  ];
}

function groupRecords(records, byRecord = allocateByDate(records).byRecord) {
  const groups = new Map();
  for (const record of records) {
    let siblings = groups;
    for (const node of reportPath(record.taskId)) {
      if (!siblings.has(node.id)) siblings.set(node.id, { ...node, minutes: 0, children: new Map(), records: [] });
      const group = siblings.get(node.id);
      group.minutes += byRecord.get(record) ?? 0;
      group.records.push(record);
      siblings = group.children;
    }
  }
  return groups;
}

function byMinutes(groups) {
  return [...groups.values()].sort((a, b) => b.minutes - a.minutes);
}

function getFilteredStatsRecords(records) {
  return records.filter((record) => {
    const [direction, project] = reportPath(record.taskId);
    return !statsFilters.excludedTypes.has(direction.id) && !statsFilters.excludedWorkItems.has(project.id);
  });
}

function renderStats() {
  const range = getRange(activeStatsRange);
  const records = recordsInRange(range);
  const { total, byRecord: selected } = allocateRange(range, true);
  document.querySelector("#stats-type-title").textContent =
    `方向占比（${range.start} 至 ${range.end}，${formatReportDuration(total)}）`;
  const groups = byMinutes(groupRecords(records, selected));
  const percent = (minutes) => `${(total ? minutes / total * 100 : 0).toFixed(1)}%`;
  const includedMinutes = (group) => group.records.reduce((sum, record) =>
    sum + (selected.get(record) ?? 0), 0);
  function filter(group, type, disabled = false) {
    const set = type === "type" ? statsFilters.excludedTypes : statsFilters.excludedWorkItems;
    return `<input type="checkbox" aria-label="${escapeHtml(group.name)}" data-stats-filter="${type}"
      value="${escapeHtml(JSON.stringify(group.id))}" ${!disabled && !set.has(group.id) ? "checked" : ""} ${disabled ? "disabled" : ""} />`;
  }
  document.querySelector("#stats-type-bars").innerHTML = groups.map((group, index) => {
    const share = percent(includedMinutes(group));
    return `<label class="stats-filter-row ${statsFilters.excludedTypes.has(group.id) ? "inactive" : ""}"><span class="stats-filter-name">${filter(group, "type")}${escapeHtml(group.name)}</span>
      <b><i style="width:${share};background:${TYPE_COLORS[index % TYPE_COLORS.length]}"></i></b><strong>${share}</strong></label>`;
  }).join("") || "当前范围没有时间片。";
  function row(group, depth, checkbox = "") {
    const minutes = includedMinutes(group);
    return `<tr class="stats-level-${depth}"><td class="stats-tree-name">${checkbox}${escapeHtml(group.name)}</td>
      <td>${formatReportDuration(minutes)}</td><td>${percent(minutes)}</td><td>${depth === 2 ? group.records.filter((record) => selected.has(record)).map((record) => escapeHtml(record.content)).join("；") : ""}</td></tr>`;
  }
  document.querySelector("#stats-work-table").innerHTML = groups.map((direction) =>
    row(direction, 0) + byMinutes(direction.children).map((project) =>
      row(project, 1, filter(project, "project", statsFilters.excludedTypes.has(direction.id))) +
      byMinutes(project.children).map((task) => row(task, 2)).join("")).join("")
  ).join("") || '<tr><td colspan="4">当前范围没有时间片。</td></tr>';
}

function buildExportMarkdown() {
  const range = getRange(activeStatsRange);
  const { total, byRecord } = allocateRange(range, true);
  const records = [...byRecord.keys()];
  const groups = byMinutes(groupRecords(records, byRecord));
  const lines = ["# 工作统计汇报", "", `统计范围：${range.start} 至 ${range.end}`,
    `总计：${formatReportDuration(total)}`, ""];
  for (const direction of groups) {
    const percent = total ? direction.minutes / total * 100 : 0;
    lines.push(`## ${direction.name}——${formatReportDuration(direction.minutes)}：${percent.toFixed(1)}%`, "");
    for (const project of byMinutes(direction.children)) {
      lines.push(`### ${project.name}——${formatReportDuration(project.minutes)}`, "");
      for (const task of byMinutes(project.children)) {
        lines.push(`#### ${task.name}——${formatReportDuration(task.minutes)}`);
        task.records.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start))
          .forEach((record, index) => lines.push(
            `   ${String.fromCharCode(97 + index)}. ${record.content}${record.endNextDay ? `（${record.start}–${recordEndLabel(record)}）` : ""} —— ${formatReportDuration(recordMinutes(record))}`));
        lines.push("");
      }
    }
  }
  return lines.join("\n").trim();
}

// 只在数据变化后首次打开对应页面时重建列表。
const viewRenderers = {
  plan: renderPlan,
  timeline: renderTimeline,
  stats: renderStats,
  "work-items": renderWorkItems,
};
const dirtyViews = new Set();

function renderCurrentView() {
  const name = document.querySelector(".nav-item.active").dataset.view;
  if (!dirtyViews.has(name)) return;
  viewRenderers[name]();
  dirtyViews.delete(name);
}

function refreshUi({ recordsOnly = false } = {}) {
  if (!recordsOnly) renderEntryTasks();
  updateDates();
  Object.keys(viewRenderers).forEach((name) => dirtyViews.add(name));
  renderCurrentView();
}

function switchView(viewName) {
  document.querySelectorAll(".nav-item").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === viewName);
  });
  document.querySelectorAll(".view").forEach((view) => {
    view.classList.toggle("active", view.id === `${viewName}-view`);
  });
  document.querySelector("#view-motto").textContent = VIEW_MOTTOS[viewName] ?? "";
  renderCurrentView();
}

const VIEW_MOTTOS = {
  "work-items": "凡事预则立，不预则废",
  plan: "不积跬步无以至千里",
  timeline: "逝者如斯夫，不舍昼夜",
  stats: "未经反省的人生是不值得过的",
};

let entryBaseline;
function entrySnapshot() {
  const fields = document.querySelector("#entry-form").elements;
  return JSON.stringify([fields.taskId.value, fields.content.value, fields.note.value,
    fields.start.value, fields.end.value, document.querySelector("#entry-next-day").getAttribute("aria-pressed")]);
}

function resetEntryForm(defaultStart) {
  const form = document.querySelector("#entry-form");
  form.reset();
  setEntryNextDay(false);
  form.elements.recordId.value = "";
  form.elements.date.value = document.querySelector("#timeline-date").value || todayString();
  renderEntryTasks(latestRecord(state.records)?.taskId ?? "task-temp");
  form.elements.start.value = defaultStart || "09:30";
  form.elements.end.value = "10:45";
  document.querySelector("#entry-title").textContent = "新增时间片";
  document.querySelector("#entry-delete").disabled = true;
  document.querySelector(".calendar-editing")?.classList.remove("calendar-editing");
  entryBaseline = entrySnapshot();
}

function setEntryNextDay(active) {
  document.querySelector("#entry-next-day").setAttribute("aria-pressed", String(active));
}

function fillForm(entry) {
  const form = document.querySelector("#entry-form");
  form.elements.date.value = entry.date ?? document.querySelector("#timeline-date").value;
  selectEntryTask(entry.taskId);
  form.elements.content.value = entry.content;
  form.elements.note.value = entry.note;
  form.elements.start.value = entry.start;
  form.elements.end.value = entry.end;
  setEntryNextDay(Boolean(entry.endNextDay));
  entryBaseline = entrySnapshot();
}

function editRecord(id) {
  const record = state.records.find((item) => item.id === id);
  if (!record) return;
  document.querySelector("#entry-form").elements.recordId.value = id;
  fillForm(record);
  document.querySelector("#entry-title").textContent = "编辑时间片";
  document.querySelector("#entry-delete").disabled = false;
  switchView("timeline");
  document.querySelector("#timeline-list").querySelectorAll("[data-record-id]").forEach((block) => {
    block.classList.toggle("calendar-editing", block.dataset.recordId === id);
  });
}

async function deleteRecord(id) {
  if (!id || saving || loading) return;
  if (!(await showMessage("确认删除这个时间片？", true))) return;
  if (!(await saveChanges({ records: state.records.filter((record) => record.id !== id) }))) return;
  resetEntryForm();
  refreshUi({ recordsOnly: true });
}

function openExportModal() {
  const modal = document.querySelector("#export-modal");
  const textarea = document.querySelector("#export-markdown");
  textarea.value = buildExportMarkdown();
  document.querySelector("#copy-status").textContent = "可复制到汇报文档中继续调整。";
  modal.classList.add("active");
  modal.setAttribute("aria-hidden", "false");
  textarea.focus();
  textarea.select();
}

function closeExportModal() {
  const modal = document.querySelector("#export-modal");
  modal.classList.remove("active");
  modal.setAttribute("aria-hidden", "true");
}

async function copyText(text, statusElement) {
  try {
    await navigator.clipboard.writeText(text);
    statusElement.textContent = "已复制。";
  } catch {
    statusElement.textContent = "复制失败，可手动选中复制。";
  }
}

async function saveRecord({ recordId: id, date, taskId, content, note, start, end, endNextDay }, quick = false) {
  const selected = getNode(taskId);
  const project = !quick && selected?.kind === "project" ? selected : null;
  const task = project ? projectMiscTask(project.id) : selected;
  const original = state.records.find((record) => record.id === id);
  start = normalizeTime(start);
  end = normalizeTime(end);
  const minutes = recordEndMinute({ end, endNextDay }) - timeMinute(start);
  const error = !date ? "请选择记录日期。"
    : task?.kind !== "task" || (project ? taskStatus(project) : taskStatus(task) && task.id !== original?.taskId) ? "请选择可用的工作项。"
    : !quick && !content.trim() ? "请填写工作内容。"
    : quick && !start ? "今天还没有记录，没有可接续的时间，请先填写开始时间。"
    : !start || !end ? "请填写有效的时间，例如 9:00、09:00 或 9:5。"
    : minutes > 1440 ? "时间片不能超过 24 小时。"
    : minutes <= 0 ? (quick ? "开始时间需早于当前时间。" : "结束时间需晚于开始时间。")
    : "";
  if (error) {
    await showMessage(error);
    return null;
  }

  taskId = task.id;
  const record = {
    ...original,
    taskType: original?.taskId === taskId ? original.taskType : taskType(task),
    bookingId: original?.taskId === taskId ? original.bookingId : task.bookingId,
    id: id || nextId(date.replaceAll("-", ""), state.records),
    date, taskId, content: content.trim(), note: note.trim(), start, end,
  };
  if (endNextDay) record.endNextDay = true;
  else delete record.endNextDay;
  const records = id
    ? state.records.map((entry) => entry.id === id ? record : entry)
    : [...state.records, record];
  return await saveChanges({ records, ...(!getNode(taskId) && { nodes: [...state.nodes, task] }) }) ? record : null;
}

let quickRecord;

function bindQuickRecord(form) {
  form.classList.add("quick-record");
  form.setAttribute("aria-label", "快速记录");
  form.append(document.querySelector("#quick-record-template").content.cloneNode(true));
  const content = form.elements.content;
  const start = form.elements.start;
  const toggle = form.querySelector("[data-quick-start]");
  const duration = form.querySelector("[data-quick-duration]");
  const status = form.querySelector("[data-quick-status]");
  const chips = form.querySelector(".plan-chips");
  start.id = `${form.id}-start`;
  toggle.setAttribute("aria-controls", start.id);
  const pickerContainer = form.querySelector(".quick-picker");
  pickerContainer.id = `${form.id}-picker`;
  const picker = createTaskPicker(pickerContainer);
  let expanded = false;
  let feedback;
  let chipDate;

  function choose(id) {
    picker.setValue(id);
  }

  function updateTime(now = new Date()) {
    const date = formatDate(now);
    const end = clockTime(now);
    const last = latestRecord(state.records, date);
    start.hidden = !(expanded || !last);
    toggle.hidden = !last || !start.hidden;
    toggle.textContent = last?.end ?? "";
    toggle.setAttribute("aria-expanded", String(!start.hidden));
    // 展开后留空时仍按接续上一条计算。
    const from = normalizeTime(start.hidden ? "" : start.value) || last?.end;
    const overnight = !start.hidden && normalizeTime(start.value) && from > end;
    const minutes = from ? recordEndMinute({ end, endNextDay: overnight }) - timeMinute(from) : null;
    duration.textContent = minutes === null || minutes <= 0 ? "→ 现在" : `${overnight ? "昨天 " + from + " " : ""}→ 现在 · 共 ${formatDetailedDuration(minutes)}`;
    if (chipDate !== date) {
      chipDate = date;
      renderPlanChips(chips, choose);
    }
  }

  function refresh(initial = false) {
    picker.refresh();
    if (initial) picker.setValue(latestRecord(state.records)?.taskId);
    renderPlanChips(chips, choose);
    updateTime();
  }

  toggle.addEventListener("click", () => {
    expanded = start.hidden;
    start.value = expanded ? toggle.textContent : "";
    updateTime();
    if (expanded) start.focus();
  });
  start.addEventListener("input", () => updateTime());
  content.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    form.requestSubmit();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (saving || loading) return;
    const now = new Date();
    const date = formatDate(now);
    updateTime(now);
    const end = clockTime(now);
    const from = (!start.hidden && start.value) || toggle.textContent;
    const explicitStart = normalizeTime(start.hidden ? "" : start.value);
    const endNextDay = Boolean(explicitStart && explicitStart > end);
    // ponytail: 跨天只认 12 小时以内，超出多半是手误（如早上把 10:00 填成开始时间）。
    if (endNextDay && timeMinute(end) + 1440 - timeMinute(explicitStart) > 720) {
      await showMessage("开始时间晚于现在。若是昨晚开始的工作，跨天时长不能超过 12 小时。");
      return;
    }
    const record = await saveRecord({
      date: endNextDay ? shiftDate(date, -1) : date, endNextDay, taskId: picker.getValue(), content: content.value, note: "",
      start: from, end,
    }, true);
    if (!record) return;
    content.value = "";
    start.value = "";
    expanded = false;
    if (isMini) refreshMini();
    else {
      document.querySelector("#timeline-date").value = record.date;
      document.querySelector("#entry-form").elements.date.value = record.date;
      refreshUi({ recordsOnly: true });
    }
    updateTime();
    status.textContent = `已记录 ${record.start}–${recordEndLabel(record)}`;
    clearTimeout(feedback);
    feedback = setTimeout(() => { status.textContent = ""; }, 3000);
  });

  function tick() {
    updateTime();
    setTimeout(tick, 60000 - Date.now() % 60000);
  }
  tick();
  return {
    choose, refresh,
  };
}

// 聚焦的时间输入框上滚轮加减：文本框按光标在冒号前后、time 输入框按鼠标位于小时段或分钟段，调小时或分钟。
document.addEventListener("wheel", (event) => {
  const input = event.target.closest?.('input[name="start"], input[name="end"]');
  if (!input || input !== document.activeElement) return;
  event.preventDefault();
  const [h, m] = (normalizeTime(input.value) || clockTime(new Date())).split(":").map(Number);
  const colon = input.value.indexOf(":");
  const style = getComputedStyle(input);
  const hourPart = input.type === "time"
    ? event.offsetX < parseFloat(style.paddingLeft) + parseFloat(style.fontSize) * 1.3
    : colon >= 0 && (input.selectionStart ?? 99) <= colon;
  const total = (h * 60 + m + Math.sign(-event.deltaY) * (hourPart ? 60 : 1) + 1440) % 1440;
  input.value = `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  if (input.type !== "time") input.setSelectionRange(hourPart ? 0 : 3, hourPart ? 2 : 5);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}, { passive: false });

function bindEntryForm() {
  const form = document.querySelector("#entry-form");
  const date = document.querySelector("#timeline-date");
  const view = document.querySelector("#timeline-view");
  const cancelEdit = () => {
    if (!saving && form.elements.recordId.value) resetEntryForm();
  };
  const nextDay = document.querySelector("#entry-next-day");
  nextDay.onclick = () => setEntryNextDay(nextDay.getAttribute("aria-pressed") !== "true");
  function normalizeEnd() {
    const input = form.elements.end;
    const value = input.value.trim();
    if (!value.startsWith("翌日")) return;
    const time = normalizeTime(value.slice(2));
    if (!time) return;
    input.value = time;
    setEntryNextDay(true);
  }
  form.elements.end.addEventListener("change", normalizeEnd);
  document.querySelector("#entry-delete").onclick = () => deleteRecord(form.elements.recordId.value);
  view.addEventListener("click", (event) => {
    if (!event.target.closest("[data-booking], [data-record-id], #entry-form, #timeline-side-tree, #timeline-splitter, #timeline-form-splitter, #date-nav")) cancelEdit();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && view.classList.contains("active") && !document.querySelector("dialog[open]")) cancelEdit();
  });
  form.elements.date.addEventListener("change", () => {
    if (!form.elements.date.value || form.elements.recordId.value) return;
    date.value = form.elements.date.value;
    refreshUi({ recordsOnly: true });
  });
  async function navigateTo(day) {
    if (!day || day === date.value || saving || loading) return;
    const editingNewDate = form.elements.recordId.value && form.elements.date.value !== date.value;
    if ((editingNewDate || entrySnapshot() !== entryBaseline) &&
        !(await showMessage("切换日期会放弃尚未保存的修改，继续吗？", true))) return;
    date.value = day;
    resetEntryForm();
    refreshUi();
  }
  date.onchange = () => {
    const day = date.value;
    date.value = date.dataset.current;
    void navigateTo(day);
  };
  document.querySelector("#date-nav").onclick = (event) => {
    const button = event.target.closest("[data-step]");
    if (!button) return;
    const step = Number(button.dataset.step);
    void navigateTo(step ? shiftDate(date.value, step) : todayString());
  };

  const splitter = document.querySelector("#timeline-form-splitter");
  const main = document.querySelector("#timeline-main");
  const key = "daily-timeline-form-height";
  const height = Number(localStorage.getItem(key));
  if (height > 0) main.style.setProperty("--entry-height", `${height}px`);
  let resize;
  splitter.onpointerdown = (event) => {
    if (event.button !== 0) return;
    resize = { y: event.clientY, height: form.getBoundingClientRect().height };
    splitter.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  splitter.onpointermove = (event) => {
    if (!resize || !splitter.hasPointerCapture(event.pointerId)) return;
    main.style.setProperty("--entry-height", `${resize.height + resize.y - event.clientY}px`);
  };
  splitter.onpointerup = () => {
    if (resize) localStorage.setItem(key, String(form.getBoundingClientRect().height));
  };
  splitter.onlostpointercapture = () => { resize = null; };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving || loading) return;
    normalizeEnd();
    const formData = new FormData(form);
    const id = formData.get("recordId");
    const nextRecord = await saveRecord({
      ...Object.fromEntries(formData), endNextDay: nextDay.getAttribute("aria-pressed") === "true",
    });
    if (!nextRecord) return;
    document.querySelector("#timeline-date").value = id ? nextRecord.date : recordEndDate(nextRecord);
    // 新增成功后，把结束时间同步为下一条的开始时间，下次只需改结束时间
    resetEntryForm(id ? undefined : nextRecord.end);
    refreshUi({ recordsOnly: true });
  });

}

// 新建节点排在同级最前面，子项很多时也能马上看到。
function firstOrder(parentId) {
  return state.nodes.reduce((min, node) => node.parentId === parentId ? Math.min(min, node.order) : min, 0) - 1;
}

const PLAN_SORT_KEY = "daily-plan-sort";

function availableTodo(node) {
  return node?.kind === "task" && taskType(node) === "todo" && !taskStatus(node);
}

let historyDays = 7;
function renderPlan() {
  const sort = localStorage.getItem(PLAN_SORT_KEY) ?? "priority";
  const today = todayString();
  const planned = plannedTasks(today);
  const plannedIds = new Set(planned.map((node) => node.id));
  const pool = state.nodes.filter((node) => availableTodo(node) && !plannedIds.has(node.id));
  const byDeadline = (a, b) => (a.deadline || "9999-12-31").localeCompare(b.deadline || "9999-12-31");
  const rank = { high: 0, medium: 1, low: 2 };
  // 未设优先级按低优先级处理。
  const byPriority = (a, b) => (rank[a.priority] ?? 2) - (rank[b.priority] ?? 2);
  const priorityOrder = (a, b) => byPriority(a, b) || byDeadline(a, b) || a.order - b.order;

  for (const button of document.querySelectorAll("[data-plan-sort]")) {
    const active = button.dataset.planSort === sort;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active);
  }

  function row(node, inPool) {
    const name = escapeHtml(node.name);
    const completedDate = node.done ? new Date(node.completedAt) : null;
    const completedTime = completedDate ? `<small title="完成时间">${formatDate(completedDate).slice(5)} ${clockTime(completedDate)}</small>` : "";
    const priority = PRIORITIES.includes(node.priority) ? " tree-priority-" + node.priority : "";
    const deadline = deadlineStatus(node.deadline, Boolean(taskStatus(node)));
    const path = node.parentId === null ? "未整理" : nodePath(node.id).slice(0, -1).map((entry) => entry.name).join(" / ");
    return `<div class="tree-row tree-task plan-row${priority}" data-node="${escapeHtml(node.id)}" draggable="${!node.fixed && !node.booking && !node.done}">
      ${!node.fixed ? `<input class="tree-complete" type="checkbox" aria-label="完成：${name}"${node.done ? " checked" : ""} />` : ""}
      <span class="plan-name"><span class="${node.done ? "tree-done" : ""}">${name}</span>${node.fixed ? "" : `<small>${escapeHtml(path)}${node.booking ? ` · ${node.booking.date === today ? "" : node.booking.date + " "}${node.booking.start}–${node.booking.end}` : ""}</small>`}</span>
      ${deadline ? `<span class="tree-deadline tree-deadline-${deadline.kind}">${deadline.text}</span>` : ""}
      ${node.fixed ? "<small>常驻</small>" : node.done ? completedTime : node.booking ? "<small>日程</small>" : `<button type="button" class="text-button" data-action="${inPool ? "plan-add" : "plan-remove"}" aria-label="${inPool ? "加入今日规划" : "移出今日规划"}" title="${inPool ? "加入今日规划" : "移出今日规划"}">${inPool ? "→" : "×"}</button>`}
    </div>`;
  }

  const poolRows = (nodes) => nodes.map((node) => row(node, true)).join("");
  let poolHtml;
  if (sort === "project") {
    const groups = new Map();
    for (const node of pool.sort(priorityOrder)) {
      if (!groups.has(node.parentId)) groups.set(node.parentId, []);
      groups.get(node.parentId).push(node);
    }
    const projects = nodeChildren("direction", null).flatMap((direction) => nodeChildren("project", direction.id));
    poolHtml = [null, ...projects.map((project) => project.id)].map((id) => {
      const group = groups.get(id);
      if (!group) return "";
      const label = id === null ? "未整理" : nodePath(group[0].id).slice(0, -1).map((node) => node.name).join(" / ");
      const key = id ?? FLOATING;
      const open = planGroupOpen.get(key) ?? pool.length <= PLAN_GROUP_OPEN_LIMIT;
      return `<details class="plan-group" data-plan-group="${escapeHtml(key)}"${open ? " open" : ""}><summary>${escapeHtml(label)}<small>${group.length}</small></summary>${poolRows(group)}</details>`;
    }).join("");
  } else {
    poolHtml = poolRows(pool.sort(sort === "deadline"
      ? (a, b) => byDeadline(a, b) || byPriority(a, b) || a.order - b.order : priorityOrder));
  }
  document.querySelector("#plan-pool").innerHTML = poolHtml;

  const planRows = (nodes) => nodes.map((node) => row(node, false)).join("");
  const tasks = state.nodes.filter((node) => node.kind === "task" &&
    !nodePath(node.id).some((entry) => entry.archived));
  const overdue = tasks.filter((node) => node.booking?.date < today && !node.done);
  const finished = tasks.filter((node) => node.done && Number.isFinite(Date.parse(node.completedAt)))
    .sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt));
  const completionDay = (node) => formatDate(new Date(node.completedAt));
  const completed = finished.filter((node) => completionDay(node) === today);
  const cutoff = shiftDate(today, -historyDays);
  const history = finished.filter((node) => completionDay(node) >= cutoff && completionDay(node) < today);
  const container = document.querySelector("#plan-history");
  const open = container.querySelector("details")?.open;
  container.innerHTML = `<details class="tree-completed" ${open ? "open" : ""}>
    <summary title="不含今天，按完成时间倒序排列">历史完成（${history.length}）</summary>
    <div class="history-controls"><select aria-label="历史完成范围" title="不含今天">
      <option value="7">近 7 天</option><option value="30">近 30 天</option>
    </select></div>
    ${planRows(history) || '<p class="plan-hint">这段时间没有完成记录</p>'}</details>`;
  container.querySelector("select").value = String(historyDays);
  document.querySelector("#plan-list").innerHTML = row(getNode("task-temp"), false) +
    planRows(planned.filter((node) => !node.done)) +
    (completed.length ? `<details class="tree-completed"><summary>今日完成（${completed.length}）</summary>${planRows(completed)}</details>` : "") +
    (overdue.length ? `<details open class="tree-completed"><summary>待确认日程（${overdue.length}）</summary>${planRows(overdue)}</details>` : "");
}

// 项目排列时：TODO 不多于该数量默认展开各项目，否则默认收起；手动展开/收起保持到下次切换排序。
const PLAN_GROUP_OPEN_LIMIT = 12;
const planGroupOpen = new Map();

async function savePlan(date, ids, changes = {}) {
  if (!(await saveChanges({ ...changes, plans: { ...state.plans, [date]: ids } }))) return false;
  refreshUi();
  return true;
}

async function carryOverPlan() {
  const today = todayString();
  if (Object.hasOwn(state.plans, today)) return;
  const previous = Object.keys(state.plans).filter((date) => date < today && state.plans[date].length).sort().at(-1);
  if (!previous) return;
  const ids = state.plans[previous].filter((id) => availableTodo(getNode(id)));
  if (!ids.length) return;
  const accepted = await showMessage(`上次规划（${previous}）还有 ${ids.length} 项没完成，要移到今天的规划吗？`, true,
    { ok: "移到今天", cancel: "不用了" });
  await savePlan(today, accepted ? ids : []);
}

function bindPlan(editTask, changeCompletion, saveNodes) {
  const view = document.querySelector("#plan-view");
  const pool = document.querySelector("#plan-pool");
  const target = document.querySelector("#plan-target");
  const dragType = "application/x-daily-plan-task";
  const removeType = "application/x-daily-plan-remove";
  const poolCard = pool.closest(".plan-card");
  document.querySelector("#plan-history").onchange = (event) => {
    if (!event.target.matches("select")) return;
    historyDays = Number(event.target.value);
    renderPlan();
  };

  function changePlan(id, add) {
    const today = todayString();
    const ids = state.plans[today] ?? [];
    if (add ? !availableTodo(getNode(id)) || ids.includes(id) : !ids.includes(id)) return;
    return savePlan(today, add ? [...ids, id] : ids.filter((entry) => entry !== id));
  }

  view.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button?.dataset.planSort && !saving && !loading) {
      localStorage.setItem(PLAN_SORT_KEY, button.dataset.planSort);
      planGroupOpen.clear();
      renderPlan();
    }
    const action = button?.dataset.action;
    if (action === "plan-add" || action === "plan-remove") {
      void changePlan(button.closest(".plan-row").dataset.node, action === "plan-add");
    }
  });
  view.addEventListener("dblclick", (event) => {
    const row = event.target.closest(".plan-row");
    if (row && !event.target.closest("input, button")) editTask(getNode(row.dataset.node));
  });
  view.addEventListener("change", changeCompletion);
  pool.addEventListener("toggle", (event) => {
    const key = event.target.dataset?.planGroup;
    if (key && event.target.isConnected) planGroupOpen.set(key, event.target.open);
  }, true);
  // 池中的行拖到右列＝加入规划；规划中的行拖回左列＝移出规划。
  view.addEventListener("dragstart", (event) => {
    const row = event.target.closest(".plan-row");
    if (!row || !row.draggable || saving || loading) return event.preventDefault();
    event.dataTransfer.setData(pool.contains(row) ? dragType : removeType, row.dataset.node);
    event.dataTransfer.effectAllowed = "move";
  });
  target.addEventListener("dragover", (event) => {
    if (saving || loading || !event.dataTransfer.types.includes(dragType)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  });
  poolCard.addEventListener("dragover", (event) => {
    if (saving || loading || !event.dataTransfer.types.includes(removeType)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  });
  poolCard.addEventListener("drop", (event) => {
    const id = event.dataTransfer.getData(removeType);
    if (!id) return;
    event.preventDefault();
    void changePlan(id, false);
  });
  target.addEventListener("drop", (event) => {
    const id = event.dataTransfer.getData(dragType);
    if (!id) return;
    event.preventDefault();
    void changePlan(id, true);
  });
  view.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    const input = form.elements.name;
    const name = input.value.trim();
    if (!name || saving || loading) return;
    const node = {
      kind: "task", parentId: null, id: nextId("task", state.nodes), name,
      createdAt: new Date().toISOString(), order: firstOrder(null),
    };
    const changes = { nodes: [...state.nodes, node] };
    const today = todayString();
    if (form.hasAttribute("data-join-plan")) {
      if (!(await savePlan(today, [...(state.plans[today] ?? []), node.id], changes))) return;
    } else if (!(await saveNodes(changes.nodes))) {
      return;
    }
    if (input.value.trim() === name) form.reset();
  });
}

function bindTree() {
  const map = document.querySelector("#work-map");
  const view = map.closest(".view");
  const menu = document.querySelector("#tree-menu");
  const dialog = document.querySelector("#tree-dialog");
  const form = dialog.querySelector("form");
  const taskDialog = document.querySelector("#task-dialog");
  const taskForm = taskDialog.querySelector("form");
  const fields = taskForm.elements;
  const priorityPills = taskForm.querySelectorAll("[data-priority]");
  const datePills = taskForm.querySelectorAll("[data-date]");
  const customDate = taskForm.querySelector('[data-date="custom"]');
  let priority = "";
  let taskId;
  let selectedType;
  const cancelBooking = document.querySelector("#cancel-booking");
  function selectType(type) {
    selectedType = type;
    for (const pill of taskForm.querySelectorAll("[data-type]")) {
      pill.setAttribute("aria-pressed", String(pill.dataset.type === type));
    }
    priorityPills[0].parentElement.hidden = type !== "todo";
    taskForm.querySelector(".task-deadline-row").hidden = type !== "todo";
    const booking = document.querySelector("#booking-fields");
    booking.hidden = booking.disabled = type !== "schedule";
    const node = getNode(taskId);
    cancelBooking.hidden = type !== "schedule" || !node?.booking || node.done || node.archived;
  }
  taskForm.querySelectorAll("[data-type]").forEach((button) => {
    button.onclick = () => selectType(button.dataset.type);
  });
  document.querySelector("#timeline-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-booking]");
    if (button) editTask(getNode(button.dataset.booking));
  });
  let draggedId;
  let draft;

  function edit(node, kind, parentId) {
    draft = node ?? {
      kind, parentId, id: nextId(kind, state.nodes), createdAt: new Date().toISOString(),
      order: firstOrder(parentId),
    };
    if (kind === "task") return editTask(draft);
    dialog.querySelector("h3").textContent = node ? "编辑描述" :
      { direction: "新建方向", project: "新建项目", task: "新建工作项" }[kind];
    form.elements.name.closest("label").hidden = Boolean(node);
    form.elements.name.disabled = Boolean(node);
    form.elements.name.value = node?.name ?? "";
    form.elements.description.value = node?.description ?? "";
    form.elements.description.closest("label").hidden = draft.kind !== "project";
    dialog.showModal();
  }

  async function saveNodes(nodes) {
    if (await saveChanges({ nodes })) {
      refreshUi();
      return true;
    }
    return false;
  }

  function selectPriority(value) {
    priority = value;
    for (const pill of priorityPills) pill.setAttribute("aria-pressed", pill.dataset.priority === value);
  }

  function setDeadline(value, choice, now = new Date()) {
    fields.deadline.value = value;
    for (const pill of datePills) pill.setAttribute("aria-pressed", pill.dataset.date === choice);
    const dateLabel = value.startsWith(now.getFullYear() + "-") ? value.slice(5) : value;
    customDate.textContent = (choice === "custom" ? dateLabel : "选择日期") + " ˅";
  }

  for (const pill of priorityPills) {
    pill.addEventListener("click", () => selectPriority(priority === pill.dataset.priority ? "" : pill.dataset.priority));
  }
  for (const pill of datePills) {
    pill.addEventListener("click", () => {
      const choice = pill.dataset.date;
      if (choice === "custom") {
        if (typeof fields.deadline.showPicker === "function") fields.deadline.showPicker();
        else {
          fields.deadline.focus();
          fields.deadline.click();
        }
        return;
      }
      const date = new Date();
      if (choice === "tomorrow") date.setDate(date.getDate() + 1);
      setDeadline(choice ? formatDate(date) : "", choice);
    });
  }
  fields.deadline.addEventListener("change", () => {
    const value = fields.deadline.value;
    setDeadline(value, value ? "custom" : "");
  });

  function editTask(node) {
    if (node.fixed || saving || loading) return;
    taskId = node.id;
    taskDialog.querySelector("h3").textContent = node.name ? "工作项设置" : "新建工作项";
    fields.name.value = node.name ?? "";
    fields.day.value = node.booking?.date ?? todayString();
    fields.start.value = node.booking?.start ?? "";
    fields.end.value = node.booking?.end ?? "";
    selectType(taskType(node));
    selectPriority(node.priority ?? "");
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const value = node.deadline ?? "";
    let choice = "";
    if (value) {
      if (value === formatDate(now)) choice = "today";
      else if (value === formatDate(tomorrow)) choice = "tomorrow";
      else choice = "custom";
    }
    setDeadline(value, choice, now);
    fields.description.value = node.description ?? "";
    taskDialog.showModal();
  }

  cancelBooking.onclick = async () => {
    const node = getNode(taskId);
    if (!node?.booking || !(await showMessage("取消预约并归档此日程？已有时间片将保留。", true))) return;
    if (await saveNodes(state.nodes.map((item) => item === node ? { ...node, archived: true } : item))) taskDialog.close();
  };
  document.querySelector("#cancel-task-edit").onclick = () => taskDialog.close();
  taskForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = fields.name.value.trim();
    const existing = getNode(taskId);
    const node = existing ?? (draft?.id === taskId ? draft : null);
    if (!name || saving || loading || !node || node.fixed) return;
    const booking = { date: fields.day.value, start: fields.start.value, end: fields.end.value };
    if (selectedType === "schedule" && booking.start >= booking.end) return showMessage("结束时间需晚于开始时间。");
    const updated = { ...node, name, taskType: selectedType, description: fields.description.value.trim() };
    const converted = existing && taskType(node) !== selectedType;
    if (converted) {
      if (!(await showMessage("转换类型将清除不适用的属性和当前完成状态，保留历史时间片。继续吗？", true))) return;
      delete updated.done;
      delete updated.completedAt;
    }
    if (selectedType === "schedule") {
      updated.booking = booking;
      if (!node.booking) {
        updated.originalBooking = booking;
        updated.bookingId = crypto.randomUUID();
      }
    } else {
      delete updated.booking;
      delete updated.bookingId;
    }
    updated.priority = selectedType === "todo" && priority;
    updated.deadline = selectedType === "todo" && fields.deadline.value;
    for (const key of ["priority", "deadline", "description"]) if (!updated[key]) delete updated[key];
    const nodes = existing ? state.nodes.map((item) => item === existing ? updated : item) : [...state.nodes, updated];
    const today = todayString();
    const planned = state.plans[today] ?? [];
    const saved = converted && planned.includes(taskId)
      ? await savePlan(today, planned.filter((id) => id !== taskId), { nodes })
      : await saveNodes(nodes);
    if (saved) taskDialog.close();
  });

  async function changeCompletion(event) {
    const checkbox = event.target;
    if (!checkbox.matches(".tree-complete")) return;
    const node = getNode(checkbox.closest(".tree-row").dataset.node);
    if (!await setCompletion(node, checkbox.checked, Boolean(checkbox.closest("#plan-history")))) {
      checkbox.checked = Boolean(node.done);
    }
  }

  async function setCompletion(node, done, addToToday = false) {
    if (taskType(node) === "standing") return false;
    const updated = { ...node };
    if (done) {
      updated.done = true;
      updated.completedAt = new Date().toISOString();
    } else {
      delete updated.done;
      delete updated.completedAt;
    }
    const changes = { nodes: state.nodes.map((item) => item === node ? updated : item) };
    // 完成状态和实际时间片一次写入。重新打开不撤销已经发生的工作。
    if (updated.done && node.booking && !state.records.some((record) =>
      record.taskId === node.id && record.bookingId === node.bookingId)) {
      changes.records = [...state.records, {
        ...node.booking, id: nextId(node.booking.date.replaceAll("-", ""), state.records),
        taskId: node.id, taskType: "schedule", bookingId: node.bookingId, content: node.name, note: node.description ?? "",
      }];
    }
    if (!done && addToToday && taskType(node) === "todo") {
      const today = todayString();
      const ids = state.plans[today] ?? [];
      return savePlan(today, [...new Set([...ids, node.id])], changes);
    }
    if (!await saveChanges(changes)) return false;
    refreshUi();
    return true;
  }
  bindPlan(editTask, changeCompletion, saveNodes);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = form.elements.name.disabled ? draft.name : form.elements.name.value.trim();
    if (!name || saving || loading) return;
    const updated = { ...draft, name };
    if (draft.kind === "project") updated.description = form.elements.description.value.trim();
    dialog.close();
    await saveNodes(getNode(draft.id) ? state.nodes.map((node) => node.id === draft.id ? updated : node) :
      [...state.nodes, updated]);
  });
  document.querySelector("#cancel-tree-edit").addEventListener("click", () => dialog.close());
  document.querySelector("#add-direction").addEventListener("click", () => edit(null, "direction", null));
  document.querySelector("#add-task").onclick = () => {
    toggledNodes.delete(FLOATING);
    edit(null, "task", null);
  };

  map.addEventListener("toggle", (event) => {
    const { archive, completed } = event.target.dataset;
    const key = archive ?? completed;
    if (!key || !event.target.isConnected) return;
    const groups = archive ? openArchives : openCompleted;
    if (event.target.open) groups.add(key);
    else groups.delete(key);
  }, true);

  map.addEventListener("click", (event) => {
    const button = event.target.closest(".tree-toggle");
    if (!button || saving || loading) return;
    const { action, id } = button.dataset;
    const key = action === "tree-toggle" ? id : FLOATING;
    if (!toggledNodes.delete(key)) toggledNodes.add(key);
    renderWorkItems();
    const replacement = [...map.querySelectorAll(".tree-toggle")].find((item) =>
      item.dataset.action === action && item.dataset.id === id);
    replacement?.focus();
  });

  function rename(name, node) {
    if (!name || !node || node.fixed || saving || loading) return;
    const input = document.createElement("input");
    input.className = "tree-name-input";
    input.setAttribute("aria-label", "名称");
    input.value = node.name;
    const row = name.closest(".tree-row");
    const draggable = row.draggable;
    row.draggable = false;
    name.replaceWith(input);
    let finished = false;
    function finish(save) {
      // 移除输入框时会触发 blur，用标记防止 Esc 取消后又被 blur 当成保存。
      if (finished) return;
      finished = true;
      const value = input.value.trim();
      row.draggable = draggable;
      input.replaceWith(name);
      if (save && value && value !== node.name && !saving && !loading) {
        void saveNodes(state.nodes.map((entry) => entry.id === node.id ? { ...entry, name: value } : entry));
      }
    }
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("keydown", (event) => {
      if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
      event.preventDefault();
      finish(event.key === "Enter");
    });
    input.focus();
    input.select();
  }

  // 行尾「+」：直接新建一个默认名称的子节点，展开父节点后进入就地改名。
  map.addEventListener("click", async (event) => {
    const button = event.target.closest('[data-action="tree-plus"]');
    if (!button || saving || loading) return;
    const parentId = button.dataset.id ?? null;
    const parent = getNode(parentId);
    const kind = parent?.kind === "direction" ? "project" : "task";
    const node = {
      kind, parentId, id: nextId(kind, state.nodes), createdAt: new Date().toISOString(),
      order: firstOrder(parentId), name: kind === "project" ? "新项目" : "新工作项",
    };
    if (!parent) toggledNodes.delete(FLOATING);
    else if (parent.kind === "direction") toggledNodes.delete(parentId);
    else toggledNodes.add(parentId);
    if (!(await saveNodes([...state.nodes, node]))) return;
    const name = map.querySelector(`[data-node="${CSS.escape(node.id)}"] .tree-name`);
    rename(name, getNode(node.id));
  });

  map.addEventListener("dblclick", (event) => {
    // 工作项整行（复选框除外）双击都打开设置框；方向/项目仍只在名称上双击改名。
    const row = event.target.closest(".tree-row[data-node]");
    const node = row && getNode(row.dataset.node);
    if (!node || event.target.closest("input, button")) return;
    if (node.kind === "task") editTask(node);
    else if (event.target.closest(".tree-name")) rename(event.target.closest(".tree-name"), node);
  });

  let menuRow;
  function closeMenu() {
    menu.hidden = true;
    menuRow?.classList.remove("tree-menu-active");
    menuRow = undefined;
  }

  document.addEventListener("click", (event) => {
    if (!menu.contains(event.target)) closeMenu();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeMenu();
  });
  document.addEventListener("scroll", closeMenu, true);

  view.addEventListener("contextmenu", (event) => {
    if (event.target.closest("input, textarea, dialog, .tree-archive > summary, .tree-completed > summary, #tree-menu")) return;
    event.preventDefault();
    closeMenu();
    const row = event.target.closest(".tree-row");
    const node = getNode(row?.dataset.node);
    if (node?.fixed || saving || loading) return;
    const actions = [];
    if (!node) {
      actions.push(row?.hasAttribute("data-floating") ? ["tree-add-task", "新建浮动工作项"] :
        ["tree-add-direction", "新建方向"]);
    } else {
      if (node.kind === "direction") actions.push(["tree-add-project", "新建项目"]);
      if (node.kind === "project") actions.push(["tree-add-task", "新建工作项"]);
      if (node.kind === "task") actions.push(["tree-settings", "设置…"]);
      if (node.kind === "task" && node.done) actions.push(["tree-reopen", "重新打开"]);
      if (node.kind === "project") actions.push(["tree-description", "编辑描述"]);
      actions.push(["tree-archive", node.archived ? "激活" : "归档"], ["tree-delete", "删除"]);
    }
    menu.innerHTML = actions.map(([action, label]) =>
      `<button type="button" class="text-button" data-action="${action}">${label}</button>`).join("");
    menuRow = row;
    row?.classList.add("tree-menu-active");
    menu.hidden = false;
    menu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - menu.offsetWidth))}px`;
    menu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - menu.offsetHeight))}px`;
  });

  menu.addEventListener("click", async (event) => {
    const action = event.target.closest("button")?.dataset.action;
    if (!action) return;
    const row = menuRow;
    const id = row?.dataset.node;
    const node = getNode(id);
    closeMenu();
    if (saving || loading) return;
    if (action === "tree-add-direction") edit(null, "direction", null);
    if (action === "tree-add-project" || action === "tree-add-task") {
      edit(null, action === "tree-add-project" ? "project" : "task", node?.id ?? null);
      return;
    }
    if (!node || node.fixed) return;
    if (action === "tree-settings") editTask(node);
    if (action === "tree-reopen" && node.done) await setCompletion(node, false);
    if (action === "tree-description") edit(node);
    if (action === "tree-archive") {
      await saveNodes(state.nodes.map((entry) => entry === node ? { ...entry, archived: !entry.archived } : entry));
    }
    if (action === "tree-delete") {
      if (state.nodes.some((entry) => entry.parentId === id) ||
          state.records.some((record) => record.taskId === id)) {
        await showMessage("此节点还有子节点或时间片，无法删除。");
        return;
      }
      if (await showMessage("确认删除这个节点？", true)) {
        await saveNodes(state.nodes.filter((entry) => entry !== node));
      }
    }
  });

  function nextOrder(parentId) {
    return state.nodes.reduce((max, node) => node.parentId === parentId ? Math.max(max, node.order) : max, -1) + 1;
  }

  function dropTarget(event) {
    const source = getNode(draggedId);
    const row = event.target.closest("[data-node], [data-floating]");
    if (!source || source.fixed || !row || saving || loading) return;
    const target = getNode(row.dataset.node);
    const parentId = target?.id ?? null;
    if (source.parentId === parentId) return;
    if ((source.kind === "project" && target?.kind === "direction") ||
        (source.kind === "task" && (target?.kind === "project" || row.hasAttribute("data-floating")))) {
      return { source, row, parentId };
    }
  }

  function clearDrop() {
    map.querySelector(".tree-drop")?.classList.remove("tree-drop");
  }
  map.addEventListener("dragstart", (event) => {
    const row = event.target.closest('[draggable="true"]');
    if (!row || saving || loading) return event.preventDefault();
    draggedId = row.dataset.node;
    event.dataTransfer.setData("text/plain", draggedId);
    event.dataTransfer.effectAllowed = "move";
  });
  map.addEventListener("dragover", (event) => {
    clearDrop();
    const target = dropTarget(event);
    if (!target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    target.row.classList.add("tree-drop");
  });
  map.addEventListener("dragleave", clearDrop);
  map.addEventListener("dragend", () => {
    draggedId = undefined;
    clearDrop();
  });
  map.addEventListener("drop", async (event) => {
    const target = dropTarget(event);
    clearDrop();
    if (!target) return;
    event.preventDefault();
    const { source, parentId } = target;
    draggedId = undefined;
    await saveNodes(state.nodes.map((node) => node === source ?
      { ...node, parentId, order: nextOrder(parentId) } : node));
  });
}

function bindEvents() {
  document.querySelectorAll(".nav-item").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.view));
  });

  bindEntryForm();

  bindTree();
  bindTimelineTree();

  document.querySelectorAll("#stats-view .segmented button").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll("#stats-view .segmented button").forEach((item) => {
        item.classList.toggle("active", item === button);
      });
      activeStatsRange = button.dataset.range;
      document.querySelector("#custom-range").classList.toggle("active", activeStatsRange === "custom");
      renderStats();
    });
  });

  document.querySelector("#stats-start-date").addEventListener("change", renderStats);
  document.querySelector("#stats-end-date").addEventListener("change", renderStats);
  document.querySelector("#stats-view").addEventListener("change", (event) => {
    const input = event.target.closest("[data-stats-filter]");
    if (!input) return;
    const filterType = input.dataset.statsFilter;
    const targetSet = filterType === "type" ? statsFilters.excludedTypes : statsFilters.excludedWorkItems;
    if (input.checked) {
      targetSet.delete(JSON.parse(input.value));
    } else {
      targetSet.add(JSON.parse(input.value));
    }
    renderStats();
  });

  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-action]");
    if (!button || saving) return;
    const { action } = button.dataset;
    if (action === "fill-gap") {
      const { date, start, end, nextDay } = button.dataset;
      resetEntryForm(start);
      const form = document.querySelector("#entry-form");
      form.elements.date.value = date;
      form.elements.end.value = end;
      setEntryNextDay(nextDay === "true");
      form.elements.content.focus();
    }
  });

  document.querySelector("#export-report").addEventListener("click", openExportModal);
  document.querySelector("#close-export-modal").addEventListener("click", closeExportModal);
  document.querySelector("#copy-export-markdown").addEventListener("click", async () => {
    const textarea = document.querySelector("#export-markdown");
    textarea.select();
    await copyText(textarea.value, document.querySelector("#copy-status"));
  });
  document.querySelector("#export-modal").addEventListener("click", (event) => {
    if (event.target.id === "export-modal") closeExportModal();
  });
}

function latestRecord(records, date) {
  return records.reduce((latest, record) =>
    (!date || recordEndDate(record) === date) && (!latest ||
      recordEndDate(record) + record.end >= recordEndDate(latest) + latest.end) ? record : latest, null);
}

function clockTime(now) {
  return now.toTimeString().slice(0, 5);
}

function ballElapsed(records, now = new Date()) {
  const last = latestRecord(records, formatDate(now));
  const time = clockTime(now);
  const minutes = last && last.end <= time ? minutesBetween(last.end, time) : -1;
  return minutes >= 0 ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}` : "--";
}

function refreshMini() {
  const now = new Date();
  const date = formatDate(now);
  document.querySelector("#mini-summary").textContent =
    `${Number(date.slice(5, 7))}/${Number(date.slice(8))} 周${"日一二三四五六"[new Date(`${date}T00:00`).getDay()]} · 已记 ${formatDetailedDuration(Math.round(allocateRange({ start: date, end: date }).total))}`;
  document.querySelector("#mini-ball").textContent = ballElapsed(state.records, now);
  document.querySelector("#timeline-date").value = date;
  quickRecord.refresh();
}

function bindMini() {
  const ball = document.querySelector("#mini-ball");
  const panel = document.querySelector("#mini-panel");
  const form = document.querySelector("#mini-quick-record");
  quickRecord = bindQuickRecord(form);

  let hoverTimer;
  let clickTimer;
  let pointer;
  let suppressHover = false;
  let menuOpen = false;
  let transitioning = false;

  async function setExpanded(open) {
    if (transitioning) return;
    transitioning = true;
    try {
      if (!(await dailyWindow.expand(open))) return;
      if (open && !loading) refreshMini();
      ball.hidden = open;
      panel.hidden = !open;
      document.body.classList.toggle("mini-expanded", open);
    } finally {
      transitioning = false;
    }
  }

  function scheduleHover(delay = 800) {
    clearTimeout(hoverTimer);
    if (!suppressHover) hoverTimer = setTimeout(() => {
      if (!pointer && !menuOpen && ball.matches(":hover")) setExpanded(true);
    }, delay);
  }

  function returnFull(recordId) {
    clearTimeout(hoverTimer);
    if (!saving) dailyWindow.mode("full", recordId);
  }

  ball.addEventListener("pointerenter", () => scheduleHover());
  ball.addEventListener("pointerleave", () => {
    clearTimeout(hoverTimer);
    suppressHover = false;
  });
  ball.addEventListener("pointerdown", (event) => {
    clearTimeout(hoverTimer);
    clearTimeout(clickTimer);
    if (event.button !== 0) {
      // 按下右键（或中键）后，直到鼠标离开小球前都不再自动展开，方便用右键菜单。
      suppressHover = true;
      return;
    }
    pointer = { id: event.pointerId, x: event.screenX, y: event.screenY, moved: false };
    ball.setPointerCapture(event.pointerId);
    dailyWindow.move("start");
  });
  ball.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointer?.id) return;
    if (Math.hypot(event.screenX - pointer.x, event.screenY - pointer.y) >= 4) pointer.moved = true;
    if (pointer.moved) dailyWindow.move("move");
  });
  function finishPointer(event) {
    if (event.pointerId !== pointer?.id) return;
    suppressHover = pointer.moved;
    // 单击（未拖动）稍等片刻再展开，给双击回完整模式留出判断时间。
    if (!pointer.moved && event.type === "pointerup") {
      clearTimeout(clickTimer);
      clickTimer = setTimeout(() => setExpanded(true), 250);
    }
    dailyWindow.move(pointer.moved ? "end" : "cancel");
    pointer = undefined;
    scheduleHover(500);
  }
  ball.addEventListener("pointerup", finishPointer);
  ball.addEventListener("lostpointercapture", finishPointer);
  ball.addEventListener("dblclick", () => {
    clearTimeout(clickTimer);
    if (!suppressHover) returnFull();
  });
  ball.addEventListener("contextmenu", async (event) => {
    event.preventDefault();
    clearTimeout(hoverTimer);
    menuOpen = true;
    try {
      await dailyWindow.menu();
    } finally {
      menuOpen = false;
    }
  });
  // 主进程按真实光标位置判断：光标离开小窗满 1 秒后每秒通知一次。
  // 不依赖 DOM 的 pointerleave：窗口展开后若光标没在新区域里移动过，离开时收不到该事件。
  dailyWindow.onCursorLeft(() => {
    // 只看鼠标是否离开：已填内容会保留。例外：开始时间框获得焦点时（系统时间选择弹层会伸出小窗外）、下拉列表展开、弹窗或保存中。
    if (!panel.hidden && !form.querySelector('[name="start"]:focus, [aria-expanded="true"][role="combobox"]') &&
        !document.querySelector("#message-dialog").open && !saving) setExpanded(false);
  });
  document.querySelector("#mini-full").addEventListener("click", () => returnFull());
  panel.addEventListener("keydown", (event) => {
    if (!event.defaultPrevented && event.ctrlKey && event.key === "Enter" &&
        !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  let summaryDate = todayString();
  function updateBallClock() {
    if (!panel.hidden && !saving && !loading && summaryDate !== todayString()) {
      summaryDate = todayString();
      refreshMini();
    }
    document.querySelector("#mini-ball").textContent = ballElapsed(state.records);
    setTimeout(updateBallClock, 60000 - Date.now() % 60000);
  }
  updateBallClock();
  return setExpanded;
}



let expandMini;
let pendingRecordId;
let lastBookingWarning;
async function refreshFromStorage() {
  const shell = document.querySelector(".app-shell");
  loading = true;
  shell.inert = true;
  if (isMini) document.querySelector("#mini-quick-record").inert = true;
  storageNotice("正在读取工作记录…");
  try {
    const loaded = await loadStateFromStorage();
    if (!loaded) {
      storageNotice(isMini ? "请回到完整模式读取或升级数据。" : "未升级，应用将退出");
      return false;
    }
    const { deferCarryOver, invalidBookings, ...data } = loaded;
    state = data;
    if (!hasLoaded) quickRecord?.refresh(true);
    if (isMini) {
      refreshMini();
      document.querySelector("#mini-quick-record").inert = false;
    } else {
      if (pendingRecordId) {
        document.querySelector("#timeline-date").value =
          state.records.find((record) => record.id === pendingRecordId)?.date ?? todayString();
      }
      if (!hasLoaded || pendingRecordId) resetEntryForm();
      refreshUi();
      if (pendingRecordId) {
        editRecord(pendingRecordId);
        pendingRecordId = undefined;
      }
      shell.inert = false;
    }
    hasLoaded = true;
    loading = false;
    storageNotice();
    const warning = invalidBookings?.join("、");
    if (!deferCarryOver && warning && warning !== lastBookingWarning) {
      lastBookingWarning = warning;
      if (isMini) await expandMini(true);
      await showMessage(`以下日程的预约时间无效，已转为待办，请重新设置：${warning}`);
    }
    if (!warning) lastBookingWarning = undefined;
    if (!isMini && !deferCarryOver) await carryOverPlan();
    return true;
  } catch (error) {
    setPersistenceStatus("读取失败");
    storageNotice(error.message.includes("数据文件来自更新的版本") ? "数据文件来自更新的版本" :
      `无法读取或升级数据，请检查 JSON 文件和同步状态后重试。
${error.message}`, true);
    return false;
  }
}

function init() {
  const today = todayString();
  document.querySelector("#timeline-date").value = today;
  document.querySelector("#stats-start-date").value = today;
  document.querySelector("#stats-end-date").value = today;
  if (isMini) {
    document.body.classList.add("mini-mode");
    document.querySelector("#mini-ball").hidden = false;
    expandMini = bindMini();
  } else {
    bindEvents();
    resetEntryForm();
    window.lucide?.createIcons();
    let planDay = today;
    function refreshDay() {
      if (loading || saving || planDay === todayString()) return;
      planDay = todayString();
      refreshUi();
    }
    window.addEventListener("focus", refreshDay);
    setInterval(refreshDay, 30000);
  }
  let refresh = refreshFromStorage();
  document.querySelector("#retry-load").addEventListener("click", () => {
    refresh = refresh.then(refreshFromStorage);
  });
  dailyWindow?.onRefresh((recordId) => {
    pendingRecordId = recordId;
    if (isMini) {
      document.querySelector("#mini-panel").hidden = true;
      document.querySelector("#mini-ball").hidden = false;
      document.body.classList.remove("mini-expanded");
    }
    refresh = refresh.then(refreshFromStorage);
  });
}

window.addEventListener("DOMContentLoaded", init);
