const storage = DailyStorage.create(window);
let state = structuredClone(DailyStorage.seedState);
const reviewFilters = {
  excludedTypes: new Set(),
  excludedWorkItems: new Set(),
};
function storageNotice(message, retry = false) {
  const notice = document.querySelector("#storage-notice");
  notice.hidden = !message;
  notice.querySelector("span").textContent = message || "";
  document.querySelector("#retry-load").hidden = !retry;
}

function setPersistenceStatus(message, mode = storage.mode) {
  const status = document.querySelector("#sync-status");
  const detail = document.querySelector("#sync-detail");
  if (status) status.textContent = message;
  if (!detail) return;
  detail.textContent =
    mode === "desktop"
      ? (desktopSettings ? "数据目录：Data" : "数据文件：daily-data.json")
      : mode === "server"
        ? "通过本地服务自动保存到 daily-data.json，适合放在百度云盘同步目录。"
        : "当前使用浏览器本地存储；双击启动脚本后可自动写入 daily-data.json。";
}

async function loadStateFromStorage() {
  const loaded = await storage.load();
  if (storage.mode === "desktop") {
    setPersistenceStatus("本地存储");
    if (isMini && (loaded.waitingForFull || loaded.migration)) return null;
    if (loaded.migration) {
      const version = loaded.migration;
      const message = loaded.split
        ? "将原文件备份到 Data/Backups/migration，再拆分工作树、季度时间片和复盘数据。原 daily-data.json 会保留但不再更新。请先退出其他电脑的应用，之后只使用新版并等待同步完成。是否继续？"
        : `需要升级数据格式，以支持成长复盘。请先在其他电脑上退出应用并换成新版，旧版将无法打开升级后的数据。升级前会自动备份为 daily-data.v${version}-backup-YYYYMMDD-HHmmss.json。是否继续？`;
      if (!(await showMessage(message, true))) {
        await showMessage("未升级，应用将退出");
        await storage.cancelMigration();
        return null;
      }
      return storage.migrate();
    }
  } else {
    setPersistenceStatus(storage.mode === "server" ? "自动保存到 JSON" : "浏览器本地保存");
  }
  return loaded;
}

function showMessage(message, needsConfirmation = false, { ok = "确定", cancel = "取消", title = "" } = {}) {
  const dialog = document.querySelector("#message-dialog");
  dialog.querySelector("p").textContent = message;
  dialog.querySelector("p").title = title;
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
let desktopSettings;
function rememberPreference(key,value) {
  localStorage.setItem(key,value);
  if (desktopSettings) dailyWindow.saveSetting(key===PLAN_SORT_KEY ? "planSort" : key,value)
    .catch(()=>storageNotice("配置保存失败，工作数据不受影响。"));
}
const isMini = Boolean(dailyWindow && new URLSearchParams(location.search).get("mode") === "mini");
let loading = true;
let hasLoaded = false;
let saving = false;
let replacingFile = false;
storage.onReplacing(() => {
  if (saving) replacingFile = true;
});

async function saveChanges(changes, label = "更新记录") {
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
    const next = await storage.save(state, changes, label);
    setPersistenceStatus(storage.mode === "browser" ? "已保存到浏览器" : "已保存到 JSON");
    replaceState(next);
    return true;
  } catch (error) {
    clearInterval(slow);
    storageNotice();
    setPersistenceStatus("保存失败");
    if (error.message.includes("external")) {
      await showMessage("数据文件已更新，本次修改未保存。请重新读取后再操作。");
      void refreshFromStorage();
      return false;
    }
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

const {
  todayString, parseDate, shiftDate, formatDate, deadlineStatus, formatLongDate, weekLabel,
  recordMinutes, timeMinute, recordEndMinute, recordEndDate, recordEndLabel,
  allocateMinutes, allocateByDate, formatReportDuration, formatDetailedDuration,
  latestRecord, ballElapsed,
} = DailyTime;
let clockTime = DailyTime.clockTime;
function normalizeTime(value) { return DailyTime.normalizeTime(value); }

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

const { nextId, MISC_TASK_NAME, taskType, isSystemTask, displayName, shortPath } = DailyWork;
let work = DailyWork.create(state);
function replaceState(next) {
  state = next;
  work = DailyWork.create(state);
}

function allocateRange(range) {
  return DailyTime.allocateRange(state.records, range);
}


function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}


function labelPath(id) {
  const path = work.nodePath(id);
  return path[0]?.kind === "task" ? [{ name: "未整理" }, ...path] : path;
}

function pathLabel(id) {
  return labelPath(id).map(displayName).join(" / ");
}

function taskSymbol(node) {
  const type = taskType(node);
  const [icon, title] = { todo: ["list-todo", "待办项"], schedule: ["calendar-days", "日程项"],
    standing: ["infinity", "常驻项"] }[type];
  return `<span class="task-symbol ${type}" title="${title}" aria-label="${title}"><i data-lucide="${icon}"></i></span>`;
}


function createPickerField(container, key, label) {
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
  return { input, list, listId };
}

function createSegment(container, key, label, getOptions, choose) {
  const { input, list, listId } = createPickerField(container, key, label);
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
    options = getOptions().filter(({ label }) => label.toLowerCase().includes(search));
    list.replaceChildren(...options.map((option, index) => {
      const row = document.createElement("div");
      row.id = `${listId}-${index}`;
      row.dataset.optionId = option.id ?? "";
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(option === selected));
      const text = option.label;
      const match = search ? text.toLowerCase().indexOf(search) : -1;
      if (match < 0) row.textContent = text;
      else {
        const mark = document.createElement("mark");
        mark.textContent = text.slice(match, match + search.length);
        row.append(text.slice(0, match), mark, text.slice(match + search.length));
      }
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
    if (!list.hidden) return;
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
  list.addEventListener("click", (event) => commit([...list.children].indexOf(event.target.closest('[role="option"]'))));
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
    select(option) {
      selected = option;
      input.title = option?.label ?? "";
      close();
    },
  };
}

function createTaskPicker(container, { onChange, getEditTaskId } = {}) {
  container.classList.add("task-picker");
  container.innerHTML = '<input type="hidden" name="taskId">';
  const field = container.firstElementChild;
  let options = [];

  function select(option) {
    field.value = option?.id ?? "";
    segment.select(option);
  }

  const segment = createSegment(container, "task", "搜索项目或工作项", () => options, (option) => {
    select(option);
    onChange?.(field.value);
  });

  function setValue(id, fallbackId) {
    select(options.find(option => option.id === id) ?? options.find(option => option.id === fallbackId) ??
      options.find(option => option.id === "task-temp"));
  }

  function refresh() {
    const id = field.value;
    options = work.taskPickerGroups(getEditTaskId?.()).flatMap(group => [
      ...(group.id !== null && !work.taskStatus(work.getNode(group.id)) ?
        [{ id: group.id, label: group.label }] : []),
      ...group.options.map(option => ({ ...option, label: `${group.label} / ${option.label}` })),
    ]);
    setValue(id, latestRecord(state.records)?.taskId);
  }

  refresh();
  return { setValue, getValue: () => field.value, refresh };
}

let entryPicker;
function selectEntryTask(id) {
  const task = work.getNode(id);
  const project = task.kind === "project" ? task : work.getNode(task.parentId);
  const selectingProject = task.kind === "project";
  entryPicker.setValue(id);
  const path = selectingProject ? [...labelPath(id), { name: MISC_TASK_NAME }] : labelPath(id);
  const label = document.querySelector("#entry-task-path");
  label.textContent = shortPath(path) + work.taskStatus(task);
  label.title = path.map(displayName).join(" / ");
  document.querySelectorAll("#timeline-tree-rows [data-project-id]").forEach((row) => {
    row.setAttribute("aria-current", String(row.dataset.projectId === project?.id && (selectingProject || work.isMiscTask(task))));
  });
  document.querySelectorAll("#timeline-tree-rows [data-task-id]").forEach((row) => {
    row.setAttribute("aria-pressed", String(row.dataset.taskId === id));
  });
}

function renderEntryTasks(preferredId) {
  const { taskId, recordId } = document.querySelector("#entry-form").elements;
  const task = work.getNode(preferredId ?? taskId.value);
  const original = state.records.find((record) => record.id === recordId.value);
  entryPicker.refresh();
  selectEntryTask((task?.kind === "project" && !work.taskStatus(task)) ||
    (task?.kind === "task" && (!work.taskStatus(task) || original?.taskId === task.id)) ? task.id : "task-temp");
  renderPlanChips(document.querySelector("#entry-plan-chips"), selectEntryTask);
}

// 新增时间片上方列出今日规划快捷项。
function renderPlanChips(chips, choose) {
  const tasks = [work.getNode("task-temp"), ...work.plannedTasks(todayString())]
    .filter((node) => node?.kind === "task" && !work.taskStatus(node));
  chips.innerHTML = tasks.map((node) =>
    `<button type="button" class="plan-chip" data-task-id="${escapeHtml(node.id)}" title="${escapeHtml(pathLabel(node.id))}">${escapeHtml(shortPath(labelPath(node.id)))}</button>`).join("");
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

function treeNameTip(node) {
  if (isSystemTask(node)) return "系统内置，用于无需单独建项的工作，可直接关联时间片";
  const edit = node.kind === "task" ? "双击打开设置" : "双击名称改名";
  return escapeHtml([node.description, edit + "，右键查看更多操作"].filter(Boolean).join("\n"));
}

function treeTaskStatus(node, today) {
  if (node.kind !== "task" || isSystemTask(node)) return {};
  const priority = PRIORITIES.includes(node.priority) && node.priority;
  const deadline = deadlineStatus(node.deadline, Boolean(work.taskStatus(node)), today);
  return { priority, deadline };
}

function treeNodeControls(node, open) {
  const { id, kind } = node;
  if (kind === "task") return taskSymbol(node);
  return `<button type="button" class="text-button tree-toggle" aria-expanded="${open}" aria-label="${open ? "折叠" : "展开"}" data-action="tree-toggle" data-id="${escapeHtml(id)}">${open ? "▾" : "▸"}</button>` +
    (kind === "project" ? '<span class="tree-project-icon" aria-hidden="true">📁</span>' : "");
}

function treeDurations() {
  const totals = new Map();
  let floatingMinutes = 0;
  for (const [record, minutes] of allocateByDate(state.records).byRecord) {
    const path = work.nodePath(record.taskId);
    if (path.length === 1) floatingMinutes += minutes;
    for (const node of path) totals.set(node.id, (totals.get(node.id) ?? 0) + minutes);
  }
  return { totals, floatingMinutes };
}

function renderWorkItems() {
  const today = new Date();
  document.querySelector("#tree-menu").hidden = true;
  const { totals, floatingMinutes } = treeDurations();
  function addButton(kind, label) {
    return `<button type="button" class="text-button tree-add" data-action="tree-add-${kind}" aria-label="新建${label}" title="新建${label}">+${label}</button>`;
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
    const expandable = kind !== "task";
    const { priority, deadline } = treeTaskStatus(node, today);
    const open = toggledNodes.has(id) === (kind === "project");
    return `<div class="tree-node">
      <div class="tree-row tree-${kind}${priority ? " tree-priority-" + priority : ""}" data-node="${escapeHtml(id)}" draggable="${kind !== "direction" && !isSystemTask(node)}">
        ${treeNodeControls(node, open)}
        <span class="tree-name${node.done ? " tree-done" : ""}" title="${treeNameTip(node)}">${escapeHtml(displayName(node))}</span>
        ${node.booking ? `<small class="booking-time">${escapeHtml(node.booking.date)} ${escapeHtml(node.booking.start)}–${escapeHtml(node.booking.end)}</small>` : ""}
        <span class="tree-duration">${formatReportDuration(totals.get(id) ?? 0)}</span>
        ${deadline ? `<span class="tree-deadline tree-deadline-${deadline.kind}">${deadline.text}</span>` : ""}
        ${kind === "direction" ? addButton("project", "项目") : ""}
        ${kind === "project" && work.depth(id) < 5 ? addButton("project", "子项目") : ""}
        ${kind === "project" ? addButton("task", "工作项") : ""}
      </div>
      ${expandable && open ? `<div class="tree-children">${branch([...nodeChildren("project", id), ...nodeChildren("task", id)].sort((a, b) => a.order - b.order), "node:" + id)}</div>` : ""}
    </div>`;
  }
  const open = !toggledNodes.has(FLOATING);
  const unsorted = nodeChildren("task", null).filter((node) => !isSystemTask(node) && !node.archived && !node.done).length;
  document.querySelector("#work-map").innerHTML = `
    <div class="tree-floating-column">
    <div class="tree-row tree-direction" data-floating>
      <button class="text-button tree-toggle" aria-expanded="${open}" aria-label="${open ? "折叠未整理" : "展开未整理"}" data-action="tree-toggle-floating" type="button">${open ? "▾" : "▸"}</button>
      <span class="tree-floating-name">未整理</span><span class="tree-duration">${formatReportDuration(floatingMinutes)}</span>
      ${unsorted ? `<span class="tree-badge" title="${unsorted} 个工作项待整理到项目">${unsorted} 待整理</span>` : ""}
      ${addButton("task", "工作项")}
    </div>
    ${open ? `<div class="tree-children">${branch(nodeChildren("task", null), FLOATING)}</div>` : ""}
    </div>
    <div>${branch(nodeChildren("direction", null), ROOT)}</div>` +
    (state.nodes.every(node => isSystemTask(node)) ? '<p class="plan-hint">不必先分类。新建工作项会先放在「未整理」。</p>' : "");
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
    const path = work.nodePath(record.taskId);
    if (path.length === 1) floatingMinutes += minutes;
    for (const node of path) totals.set(node.id, (totals.get(node.id) ?? 0) + minutes);
  }
  const visible = (node) => node?.kind === "task" && !work.taskStatus(node);
  const duration = (minutes) => minutes ? formatReportDuration(minutes) : "—";
  const matches = (name) => name.toLowerCase().includes(search);
  const selectedTask = document.querySelector("#entry-form").elements.taskId.value;
  const taskRow = (task, name = displayName(task)) =>
    `<button type="button" class="timeline-tree-row" ${name !== displayName(task) ? `title="${escapeHtml(pathLabel(task.id))}"` : ""} data-task-id="${escapeHtml(task.id)}" aria-pressed="${task.id === selectedTask}">
      <span>${escapeHtml(name)}</span><span data-duration>${duration(totals.get(task.id))}</span>
    </button>`;
  const branch = (id, kind, name, minutes, children) => {
    const open = Boolean(search) || (timelineBranches.get(id) ?? (kind !== "project"));
    const selected = id === selectedTask || (work.isMiscTask(work.getNode(selectedTask)) && work.getNode(selectedTask).parentId === id);
    return `<details data-tree-kind="${kind}" data-tree-id="${escapeHtml(id)}"${open ? " open" : ""}>
      <summary class="timeline-tree-row"${kind === "project" ? ` data-project-id="${escapeHtml(id)}" aria-current="${selected}" title="单击展开或收起，双击项目名记入零碎工作"` : ""}><span>${escapeHtml(name)}</span><span data-duration>${duration(minutes)}</span></summary>
      <div class="timeline-tree-children">${children}</div>
    </details>`;
  };
  function projectBranch(project, ancestorMatches) {
    const parentMatches = ancestorMatches || matches(project.name);
    const children = nodeChildren("project", project.id).filter(node => !node.archived)
      .map(node => projectBranch(node, parentMatches)).join("") +
      nodeChildren("task", project.id).filter(visible)
        .filter(task => parentMatches || matches(displayName(task))).map(task => taskRow(task)).join("");
    return children || parentMatches
      ? branch(project.id, "project", project.name, totals.get(project.id), children) : "";
  }
  const directions = nodeChildren("direction", null).filter(node => !node.archived).map(direction => {
    const projects = nodeChildren("project", direction.id).filter(node => !node.archived)
      .map(project => projectBranch(project, matches(direction.name))).join("");
    return projects || matches(direction.name)
      ? branch(direction.id, "direction", direction.name, totals.get(direction.id), projects) : "";
  }).join("");
  const floating = nodeChildren("task", null).filter(visible)
    .filter((task) => matches("未整理") || matches(displayName(task))).map((task) => taskRow(task)).join("");
  const planned = work.plannedTasks(todayString()).filter(visible)
    .filter((task) => task.id !== "task-temp").map((task) => {
      return matches(pathLabel(task.id)) ? taskRow(task, shortPath(labelPath(task.id))) : "";
    }).join("");
  document.querySelector("#timeline-tree-rows").innerHTML =
    search && !planned && !directions && !floating && !matches("未整理") ? '<p class="plan-hint">没有匹配的工作项，换个关键词试试。</p>' :
    `${planned ? "<h3>今日规划</h3>" + planned : ""}<h3>全部工作项</h3>${directions}
      ${floating || matches("未整理") ? branch("", "floating", "未整理", floatingMinutes, floating) : ""}`;
}

function bindTimelineSplitter() {
  const layout = document.querySelector("#timeline-layout");
  const splitter = document.querySelector("#timeline-splitter");
  const toggle = document.querySelector("#timeline-tree-toggle");
  const aside = document.querySelector("#timeline-side-tree");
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
    toggle.title = toggle.getAttribute("aria-label");
  }
  function remember() {
    rememberPreference(key, JSON.stringify({ open, width }));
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
}

function bindTimelineBranches(rows, search) {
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
}

function bindRecordSelection(list) {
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
}

async function dropTimelineRecords(event, dropSelector, clearHover) {
  const target = event.target.closest(dropSelector);
  clearHover();
  if (!target || saving || loading || !timelineDragged.length ||
      !event.dataTransfer.types.includes(timelineDragType)) return;
  event.preventDefault();
  const ids = timelineDragged.map((record) => record.id);
  if (event.dataTransfer.getData(timelineDragType) !== JSON.stringify(ids)) return;
  const task = target.dataset.projectId ? work.projectMiscTask(target.dataset.projectId) : work.getNode(target.dataset.taskId);
  const taskId = task.id;
  const changed = new Set(timelineDragged.filter((record) => record.taskId !== taskId));
  timelineDragged = [];
  if (changed.size && await saveChanges({
    ...(!work.getNode(taskId) && { nodes: [...state.nodes, task] }),
    records: state.records.map((record) => changed.has(record)
      ? { ...record, taskId, taskType: taskType(task), bookingId: task.bookingId } : record),
  }, changed.size > 1 ? "批量移动时间片" : "移动时间片")) {
    const form = document.querySelector("#entry-form");
    const previous = [...changed].find((record) => record.id === form.elements.recordId.value);
    const keepSelection = previous?.taskId === form.elements.taskId.value;
    entryPicker.refresh();
    if (previous) {
      // 拖放只保存归属，保留其他字段及尚未提交的手动选择。
      entryBaseline.taskId = taskId;
      if (keepSelection) selectEntryTask(taskId);
    }
    refreshUi({ recordsOnly: true });
  }
}

function bindTimelineDrop(list, rows, search) {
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
        if (!search.value.trim()) timelineBranches.set(branch.dataset.treeId, true);
      }, 600);
    }
  };
  rows.ondragleave = (event) => {
    if (hovered?.contains(event.target) && !hovered.contains(event.relatedTarget)) clearHover();
  };
  rows.ondrop = event => dropTimelineRecords(event, dropSelector, clearHover);
  return clearHover;
}

function bindTimelineTree() {
  const list = document.querySelector("#timeline-list");
  const search = document.querySelector("#timeline-tree-search");
  const rows = document.querySelector("#timeline-tree-rows");
  bindTimelineSplitter();
  bindTimelineBranches(rows, search);
  bindRecordSelection(list);
  const clearHover = bindTimelineDrop(list, rows, search);
  search.oninput = () => { clearHover(); renderTimelineTree(); };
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

function timelineBlocks(records, date) {
  // 预约只参与排版，不进入实际工时、统计或导出。
  const reservations = work.plannedTasks(date).filter((task) => task.booking?.date === date && !task.done)
    .map((task) => ({ ...task.booking, taskId: task.id, reservation: true }));
  return [...records, ...reservations].map((record) => {
    const start = timeMinute(record.start);
    return { record, start, end: Math.max(start, recordEndMinute(record)), project: work.firstProject(record.taskId)?.id ?? null };
  }).sort((a, b) => a.start - b.start);
}

function timelineGeometry(blocks, first, last) {
  const actual = blocks.filter(({ record }) => !record.reservation);
  const origin = Math.floor(first / 60) * 60;
  const limit = (Math.floor(last / 60) + 1) * 60;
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
  // 短记录有最小高度：在空白和同项目后续记录的起点拉长时间轴，让它们排在短记录下方。须按时间先后累加。
  const blankStarts = new Set(blanks.map(({ from }) => from));
  const starts = new Set([...blankStarts, ...blocks.map(({ start }) => start)]);
  for (const at of [...starts].sort((a, b) => a - b)) {
    const projects = new Set(blocks.filter(({ start }) => start === at).map(({ project }) => project));
    const top = position(at);
    const bottom = blocks.filter(({ record, start, end, project }) => start < at && end <= at &&
      (projects.has(project) || (blankStarts.has(at) && !record.reservation)))
      .reduce((max, block) => Math.max(max, visualEnd(block)), top);
    if (bottom > top) offsets.push({ at, pixels: bottom - top });
  }
  return { origin, limit, blanks, collapsed, position };
}

const clock = (minute) => [Math.floor(minute / 60) % 24, minute % 60]
  .map((part) => String(part).padStart(2, "0")).join(":");
const clockLabel = (minute) => (minute >= 1440 ? "翌日" : "") + clock(minute);

function timelineAxis(date, { origin, limit, position, blanks, collapsed }) {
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
      title="点击补录这段时间" data-start="${clock(from)}" data-end="${clock(to)}" data-next-day="${from < 1440 && to >= 1440}" style="top:${top}px;height:${position(to, true) - top}px">${clockLabel(from)}–${clockLabel(to)} 未记录${short}</button>`;
  }).join("");
  return { labels, ticks, gaps };
}

function timelineProjects(blocks) {
  const byProject = new Map();
  for (const block of blocks) {
    if (!byProject.has(block.project)) byProject.set(block.project, []);
    byProject.get(block.project).push(block);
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
  return columns.filter(({ id }) => byProject.has(id)).map(column => ({ ...column, blocks: byProject.get(column.id) }));
}

// 只有时间真正重叠才并排；异常的零时长记录按 1 分钟算，避免盖住同一时刻的记录。
const occupiedEnd = ({ start, end }) => Math.max(end, start + 1);

function timelineClusters(projectBlocks) {
  const clusters = [];
  let clusterEnd = -Infinity;
  for (const block of projectBlocks) {
    if (block.start >= clusterEnd) clusters.push([]);
    clusters.at(-1).push(block);
    clusterEnd = Math.max(clusterEnd, occupiedEnd(block));
  }
  return clusters;
}

function timelineCluster(cluster, { position }, editingId) {
  const columnEnds = [];
  for (const block of cluster) {
    const available = columnEnds.findIndex((end) => end <= block.start);
    block.column = available < 0 ? columnEnds.length : available;
    columnEnds[block.column] = occupiedEnd(block);
  }
  const width = 100 / columnEnds.length;
  return cluster.map(({ record, start, end, column }) => {
    if (record.reservation) {
      const task = work.getNode(record.taskId);
      const label = escapeHtml(shortPath(labelPath(task.id)));
      return `<article class="calendar-record booking" style="top:${position(start)}px;height:${position(end, true) - position(start)}px;left:${column * width}%;width:${width}%">
        <button type="button" class="calendar-edit" data-booking="${escapeHtml(task.id)}" title="预约 · ${escapeHtml(pathLabel(task.id))}&#10;点击修改或取消预约，预约本身不计工时">
          <strong>${escapeHtml(record.start)}–${escapeHtml(record.end)} · 预约</strong><span>${label}</span>
        </button></article>`;
    }
    const id = escapeHtml(record.id);
    const title = escapeHtml([record.start + "–" + recordEndLabel(record), pathLabel(record.taskId), record.content, record.note].filter(Boolean).join("\n"));
    return `<article class="calendar-record${record.id === editingId ? " calendar-editing" : ""}" data-record-id="${id}" style="top:${position(start)}px;
      height:${position(end, true) - position(start)}px;left:${column * width}%;width:${width}%">
      <button type="button" draggable="true" class="calendar-edit" data-action="edit-record" data-id="${id}" title="${title}&#10;单击编辑，拖到右侧工作树更换归属。按住 ${navigator.platform.startsWith("Mac") ? "Command" : "Ctrl"} 单击可多选">
        <strong>${escapeHtml(record.start)}–${escapeHtml(recordEndLabel(record))}</strong>
        <span>${escapeHtml(shortPath(labelPath(record.taskId)))} · ${escapeHtml(record.content.split(/\r?\n/, 1)[0])}</span>
      </button>
    </article>`;
  }).join("");
}

function timelineColumn({ id, name, direction, color, blocks }, geometry, byRecord, editingId) {
  const minutes = blocks.reduce((sum, { record }) => sum + (byRecord.get(record) ?? 0), 0);
  const subtitle = [direction, formatDetailedDuration(Math.round(minutes))].filter(Boolean).join(" · ");
  const projectEntries = timelineClusters(blocks)
    .map(cluster => timelineCluster(cluster, geometry, editingId)).join("");
  return `<section class="calendar-project" data-project="${escapeHtml(id ?? "")}" style="--record-color:${color}">
    <header class="calendar-heading"><strong title="${escapeHtml(name)}">${escapeHtml(name)}</strong><span>${escapeHtml(subtitle)}</span></header>
    <div class="calendar-track">${projectEntries}</div>
  </section>`;
}

function renderTimeline() {
  const date = document.querySelector("#timeline-date").value || todayString();
  const list = document.querySelector("#timeline-list");
  const records = state.records.filter((record) => record.date === date);
  const form = document.querySelector("#entry-form");
  if (form.elements.recordId.value && !records.some((record) => record.id === form.elements.recordId.value)) resetEntryForm();
  const blocks = timelineBlocks(records, date);
  const { total, byRecord } = allocateRange({ start: date, end: date });
  timelineSelection.clear();
  timelineDragged = [];
  clearTimeout(timelineHoverTimer);
  timelineTreeData = { records, byRecord };
  renderTimelineTree();
  const first = blocks[0]?.start ?? 0;
  const last = blocks.reduce((end, block) => Math.max(end, block.end), first);
  const span = last - first;
  document.querySelector("#timeline-summary").textContent =
    `实际记录 ${(total / 60).toFixed(1)}h · 空白 ${((span - allocateMinutes(records).total) / 60).toFixed(1)}h`;
  if (!blocks.length) {
    list.innerHTML = '<div class="empty-state">这一天还没有记录。可以在下方直接记一笔，稍后再整理。</div>';
    return;
  }
  const geometry = timelineGeometry(blocks, first, last);
  const { labels, ticks, gaps } = timelineAxis(date, geometry);
  const entries = timelineProjects(blocks)
    .map(project => timelineColumn(project, geometry, byRecord, form.elements.recordId.value));
  list.innerHTML = `<div class="calendar-scroll"><div class="calendar-grid" style="--project-count:${entries.length};--track-height:${geometry.position(geometry.limit)}px">
    <div class="calendar-axis"><div class="calendar-track">${labels}</div></div>
    ${entries.join("")}
    <div class="calendar-overlay">${ticks}${gaps}</div>
  </div></div>`;
}

const reviewControl = name => document.getElementById("review-" + name);
let reviewReport;
let reviewDetailId = null;
let reviewChart;
const projectDesk = ProjectDesk.create(document.getElementById("project-desk"), {
  escape: escapeHtml, confirm: message => showMessage(message, true),
  async save(project, review, edits) {
    if (refreshWaiting) {
      await showMessage("工作记录刚有更新，请重新操作。");
      return false;
    }
    if (!state.nodes.includes(project)) return false;
    if (!review && !project.review && !edits.length) return true;
    const updated = { ...project, review };
    if (!review) delete updated.review;
    const changes = { nodes: state.nodes.map(node => node === project ? updated : node) };
    if (edits.length) changes.growth = { ...state.growth, nodes: DailyGrowth.merge(state.growth.nodes, edits) };
    return saveChanges(changes, review?.done ? "完成项目复盘" : project.review?.done ? "重新打开项目复盘" : "保存项目复盘");
  },
  refresh: renderReview,
});
const growthDesk = DailyGrowth.create(document.getElementById("growth-desk"), {
  escape: escapeHtml,
  save: saveChanges,
  stale: () => refreshWaiting,
  blocked: () => projectDesk.hasVisibleDraft(state, work) ? "项目复盘有未保存的修改，请先保存或放弃。" : "",
  notify: showMessage,
  refresh: renderReview,
});
const reviewRange = () => ({ start: reviewControl("start").value, end: reviewControl("end").value });

function drawReviewTrend({ points, name, labels, type = "line" }) {
  const blue = "#2875ce", teal = "#008578";
  const peak = points.reduce((max, day) => Math.max(max, day.percent ?? 0), 0);
  const percentMax = [5, 10, 20, 40, 60, 80].find(limit => peak <= limit + 1e-9) ?? 100;
  const ticks = { count: 5, autoSkip: false };
  reviewChart = new Chart(reviewControl("chart"), {
    type,
    data: {
      labels: points.map(p => p.date),
      datasets: labels ? labels.map((label, i) => ({
        label, data: points.map(p => p.values[i]), borderColor: i ? teal : blue,
        backgroundColor: i ? teal : blue, borderDash: i ? [5, 3] : [],
      })) : [
        { label: "投入（小时）", data: points.map(p => p.minutes / 60), borderColor: blue, backgroundColor: blue },
        { label: "占当日总工时", data: points.map(p => p.percent), yAxisID: "percent",
          borderColor: teal, backgroundColor: teal, borderDash: [5, 3] },
      ],
    },
    options: {
      animation: false, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      elements: { line: { borderWidth: 2 }, point: { radius: points.length > 60 ? 1 : 3 } },
      plugins: {
        legend: { onClick: null, labels: { boxHeight: 2, boxWidth: 18 } },
        tooltip: { callbacks: { label: ({ datasetIndex, dataIndex }) => {
          const day = points[dataIndex];
          if (labels) return labels[datasetIndex] + "：" + day.values[datasetIndex];
          return datasetIndex ? "占当日总工时：" + day.percent.toFixed(1) + "%" :
            "投入：" + DailyReview.duration(day.minutes) + (day.total ? "" : "（当日无记录）");
        } } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 10, maxRotation: 0,
          callback: i => type === "bar" || points.length > 366 ? points[i].date : points[i].date.slice(5) } },
        y: { min: 0, ticks: labels ? { maxTicksLimit: 5 } : { ...ticks, color: blue } },
        percent: { display: !labels, position: "right", min: 0, max: percentMax, grid: { display: false },
          ticks: { ...ticks, color: teal, callback: n => n + "%" } },
      },
    },
  });
  reviewChart.canvas.setAttribute("aria-label", name + (labels ? labels.join("、") : "每日投入和占当日总工时比例"));
}

function setReviewPeriod() {
  const period = reviewControl("period").value;
  if (period === "custom") return;
  const range = DailyTime.dateRange(period, document.querySelector("#timeline-date").value || todayString());
  reviewControl("start").value = range?.start || "";
  reviewControl("end").value = range?.end || "";
}

function renderReview() {
  const level = reviewControl("level").value;
  const project = reviewControl("project").classList.contains("active");
  const growth = reviewControl("growth").classList.contains("active");
  const mode = reviewControl("mode").querySelector(".active").id.slice("review-".length);
  reviewControl("mode").hidden = project || growth;
  document.getElementById("project-desk").hidden = !project;
  document.getElementById("growth-desk").hidden = !growth;
  reviewControl("analysis").hidden = project || growth;
  if (project || growth) {
    reviewChart?.destroy();
    reviewChart = reviewReport = null;
    reviewControl("results").replaceChildren();
    (growth ? growthDesk : projectDesk).render(state, work);
    return;
  }
  const time = mode === "time";
  const allRecords = { excludedTypes: new Set(), excludedWorkItems: new Set() };
  reviewControl("content").closest("label").hidden = !time;
  reviewControl("short").hidden = mode !== "rhythm";
  reviewControl("parent").closest("label").hidden = !time;
  reviewChart?.destroy();
  reviewChart = null;
  reviewControl("level").hidden = !time;
  reviewControl("notes").disabled = true;
  reviewControl("parent").disabled = !time || (level === "direction" && !reviewDetailId);
  const range = reviewRange();
  const results = reviewControl("results");
  const empty = text => {
    reviewDetailId = null;
    reviewReport = null;
    reviewControl("export").disabled = true;
    results.innerHTML = `<p class="empty-state">${text}</p>`;
  };
  const error = DailyReview.rangeError(range);
  if (error) return empty(error);
  const summary = DailyReports.summarize(state.records, work.nodePath, range,
    time ? reviewFilters : allRecords, time);
  if (!(time ? summary.groups.length : summary.byRecord.size) && mode !== "follow") return empty("这段时间没有时间片");
  const options = { mode, level, state, work, short: Number(reviewControl("short").value), notes: reviewControl("notes").checked,
    parentShare: reviewControl("parent").checked, filters: time ? reviewFilters : undefined,
    content: time && reviewControl("content").checked };
  reviewReport = DailyReview.build(summary, { ...options, detailId: reviewDetailId });
  const visible = id => !id || reviewReport.sections.some(s => s.rows.some(r => r.detailKey === id));
  if (!visible(reviewDetailId)) return clearReviewFilter();
  if (!reviewReport.sections.length && !reviewReport.trend) return empty("暂无可复盘的工作项");
  const details = reviewReport.sections.find(s => s.details);
  reviewControl("notes").disabled = !details;
  reviewControl("export").disabled = false;
  const metrics = reviewReport.metrics.map(([label, value, tip]) =>
    `<div${tip ? ` title="${escapeHtml(tip)}"` : ""}><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("");
  function row({ cells, depth = 0, title = "", hints = [], subtotal, task, detailKey, records, keepTrend, filter, excluded, expandable }, percentages) {
    const highlight = subtotal || (title && !depth);
    const active = Boolean(detailKey) && detailKey === reviewDetailId;
    const branch = expandable || (time && !task);
    const tip = active ? "再次双击收起" : branch ? "双击展开此分支并查看每日趋势" :
      keepTrend ? "双击查看当天时间片" : records?.length === 0 ? "双击查看每日趋势" : "双击查看每日趋势和时间片";
    const drill = detailKey ? `data-review-key="${escapeHtml(detailKey)}" tabindex="0" aria-current="${active}"${branch ? ` aria-expanded="${active}"` : ""} title="${tip}"` : "";
    const checkbox = filter ? `<input type="checkbox" data-review-filter="${filter.type}" value="${escapeHtml(JSON.stringify(filter.id))}"
      aria-label="${escapeHtml(cells[0])}" title="只统计和导出勾选的内容，工时和占比会随选择重新计算"
      ${excluded ? "" : "checked"} ${filter.disabled ? "disabled" : ""} />` : "";
    return `<tr ${drill} class="${highlight ? "review-total" : ""}${excluded ? " review-excluded" : ""}">${cells.map((cell, i) => {
      const hint = i ? hints[i] : title && title + " · " + tip;
      const indent = i ? "" : ` style="padding-left:${10 + depth * 16}px"`;
      const bar = percentages.includes(i) && cell !== "—" ?
        `<span class="review-bar"><i style="width:${cell}"></i></span>` : "";
      return `<td${indent}${hint ? ` title="${escapeHtml(hint)}"` : ""}>${i === 0 ? checkbox : ""}${bar}${escapeHtml(cell)}</td>`;
    }).join("")}</tr>`;
  }
  function table({ headers, rows, percentages = [], tips = [], previewLimit }) {
    return `<table><thead><tr>${headers.map((h,i) => `<th${tips[i] ? ` title="${escapeHtml(tips[i])}"` : ""}>${escapeHtml(h)}</th>`).join("")}</tr></thead>
      <tbody>${(previewLimit ? rows.slice(-previewLimit) : rows).map(item => row(item, percentages)).join("")}</tbody></table>`;
  }
  results.innerHTML = `<dl class="review-metrics" title="${escapeHtml(reviewReport.rule || "按有记录的日期计算日均；方向数不含未整理，项目数含上级项目，工作项数含系统项")}">${metrics}</dl>` +
    (reviewReport.trend ? `<section id="review-trend">
      <div id="review-details" title="${escapeHtml(reviewReport.trend.rule || "")}">${"每日趋势 · " + escapeHtml(reviewReport.trend.name)}
        <button ${reviewDetailId ? "" : "hidden"} type="button" class="icon-button" id="review-clear" title="收起" aria-label="收起"><i data-lucide="x"></i></button></div>
      <div class="review-chart"><canvas id="review-chart" role="img"></canvas></div>
    </section>` : "") +
    reviewReport.sections.filter(s => !s.details).map(s =>
      `<section>${time ? "" : `<h3>${escapeHtml(s.name)}</h3>`}${s.previewLimit && s.rows.length > s.previewLimit ? `<p>仅显示最近 ${s.previewLimit} 条，导出可查看全部。</p>` : ""}<div class="review-table">${table(s)}</div></section>`).join("");
  if (details) {
    const active = results.querySelector('[aria-current="true"]');
    active.insertAdjacentHTML("afterend", `<tr class="review-inline"><td colspan="${active.cells.length}">
      <div id="review-records">${table(details)}</div></td></tr>`);
  }
  if (reviewReport.trend) {
    drawReviewTrend(reviewReport.trend);
    window.lucide?.createIcons();
    reviewControl("clear").onclick = clearReviewFilter;
  }
}

function clearReviewFilter() {
  reviewDetailId = null;
  renderReview();
}

function bindReview() {
  reviewControl("mode").onclick = event => {
    const button = event.target.closest("button");
    if (!button || button.classList.contains("active")) return;
    for (const item of reviewControl("mode").querySelectorAll("button")) {
      item.classList.toggle("active", item === button);
      item.setAttribute("aria-pressed", String(item === button));
    }
    clearReviewFilter();
  };
  reviewControl("tabs").onclick = event => {
    const tab = event.target.closest("[role=tab]");
    if (!tab || tab.classList.contains("active")) return;
    for (const item of reviewControl("tabs").querySelectorAll("[role=tab]")) {
      item.classList.toggle("active", item === tab);
      item.setAttribute("aria-selected", String(item === tab));
    }
    clearReviewFilter();
  };
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && reviewDetailId && reviewControl("view").classList.contains("active") &&
        !document.querySelector("#export-modal.active, dialog[open]")) clearReviewFilter();
  });
  function filterDetails(event) {
    const row = event.target.closest("[data-review-key]");
    if (!row || event.target.closest("input, button")) return;
    const id = row.dataset.reviewKey;
    reviewDetailId = reviewDetailId === id ? null : id;
    renderReview();
    const next = reviewControl("results").querySelector(`[data-review-key="${CSS.escape(id)}"]`);
    next?.focus({ preventScroll: true });
    const trend = reviewControl("trend");
    if (trend) next?.style.setProperty("scroll-margin-top", trend.offsetHeight + "px");
    next?.scrollIntoView({ block: next.getBoundingClientRect().bottom + 150 > window.innerHeight ? "start" : "nearest" });
  }
  reviewControl("results").ondblclick = filterDetails;
  reviewControl("results").onkeydown = event => {
    if (event.key === "Enter") filterDetails(event);
  };
  reviewControl("view").onchange = ({ target }) => {
    if (target.closest("#project-desk, #growth-desk")) return;
    if (target.dataset.reviewFilter) {
      const set = reviewFilters[target.dataset.reviewFilter];
      const id = JSON.parse(target.value);
      if (target.checked) set.delete(id);
      else set.add(id);
      renderReview();
      reviewControl("results").querySelector(`[data-review-filter="${target.dataset.reviewFilter}"][value="${CSS.escape(target.value)}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (!["review-notes", "review-parent", "review-content"].includes(target.id)) reviewDetailId = null;
    if (target.id === "review-period") setReviewPeriod();
    if (target.type === "date") reviewControl("period").value = "custom";
    renderReview();
  };
  reviewControl("export").onclick = () => {
    const time = reviewControl("time").classList.contains("active") && !reviewControl("project").classList.contains("active");
    const text = time
      ? DailyReports.markdown(DailyReports.summarize(state.records, work.nodePath, reviewReport.range, reviewFilters))
      : DailyReview.markdown(reviewReport);
    openExportModal(text, time);
  };
}

// 只在数据变化后首次打开对应页面时重建列表。
const viewRenderers = {
  plan: renderPlan,
  timeline: renderTimeline,
  review: renderReview,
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
  if (viewName === "review") {
    setReviewPeriod();
    dirtyViews.add("review");
  }
  renderCurrentView();
}

const VIEW_MOTTOS = {
  "work-items": "凡事预则立，不预则废",
  plan: "不积跬步无以至千里",
  timeline: "逝者如斯夫，不舍昼夜",
  review: "未经反省的人生是不值得过的",
};

let entryBaseline;
let entryAutoEnd = false;
function entrySnapshot() {
  const fields = document.querySelector("#entry-form").elements;
  return {
    taskId: fields.taskId.value, content: fields.content.value, note: fields.note.value,
    start: fields.start.value, end: fields.end.value,
    nextDay: document.querySelector("#entry-next-day").getAttribute("aria-pressed"),
  };
}

function entryModified() {
  const fields = document.querySelector("#entry-form").elements;
  if (fields.recordId.value && fields.date.value !== document.querySelector("#timeline-date").value) return true;
  return Object.entries(entrySnapshot()).some(([key, value]) => value !== entryBaseline[key]);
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
  entryAutoEnd = true;
}

function setEntryNextDay(active) {
  document.querySelector("#entry-next-day").setAttribute("aria-pressed", String(active));
}

function fillForm(entry) {
  const form = document.querySelector("#entry-form");
  form.elements.date.value = entry.date ?? document.querySelector("#timeline-date").value;
  entryPicker.refresh();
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
  document.querySelector("#entry-delete").disabled = record.date < todayString();
  switchView("timeline");
  document.querySelector("#timeline-list").querySelectorAll("[data-record-id]").forEach((block) => {
    block.classList.toggle("calendar-editing", block.dataset.recordId === id);
  });
}

async function deleteRecord(id) {
  if (!id || saving || loading) return;
  if (state.records.find(record=>record.id===id)?.date < todayString())
    return showMessage("历史时间片可编辑，不能删除。");
  if (!(await showMessage("确认删除这个时间片？", true))) return;
  if (!(await saveChanges({ records: state.records.filter((record) => record.id !== id) }, "删除时间片"))) return;
  resetEntryForm();
  refreshUi({ recordsOnly: true });
}

function openExportModal(text, time) {
  const modal = document.querySelector("#export-modal");
  const textarea = document.querySelector("#export-markdown");
  modal.querySelector(".modal-header p").textContent = time ?
    "按方向统计占比，按方向、项目和工作项组织时间片，并保留每条的时长。" : "按当前复盘范围、分析项和展示粒度生成。";
  textarea.value = text;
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

async function saveRecord(input, quick = false) {
  const { record, error } = await work.saveRecord(input, quick,
    changes => saveChanges(changes, input.recordId ? "修改时间片" : "新增时间片"));
  if (error) await showMessage(error);
  return record;
}

let quickRecord;

function quickInterval(start, toggle, now) {
  const date = formatDate(now);
  const end = clockTime(now);
  const from = (!start.hidden && start.value) || toggle.textContent;
  const explicitStart = normalizeTime(start.hidden ? "" : start.value);
  const endNextDay = Boolean(explicitStart && explicitStart > end);
  return { date, from, end, explicitStart, endNextDay };
}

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
  return bindQuickInputs(form, { content, start, toggle, duration, status, chips, picker });
}

function bindQuickInputs(form, { content, start, toggle, duration, status, chips, picker }) {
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
    updateTime(now);
    const { date, from, end, explicitStart, endNextDay } = quickInterval(start, toggle, now);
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

function bindDateNavigation(form, date) {
  form.elements.date.addEventListener("change", () => {
    if (!form.elements.date.value || form.elements.recordId.value) return;
    date.value = form.elements.date.value;
    refreshUi({ recordsOnly: true });
  });
  async function navigateTo(day) {
    if (!day || day === date.value || saving || loading) return;
    if (entryModified() &&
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
}

function bindEntryResize(form) {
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
    if (resize) rememberPreference(key, String(form.getBoundingClientRect().height));
  };
  splitter.onlostpointercapture = () => { resize = null; };
}

function bindEntryForm() {
  const form = document.querySelector("#entry-form");
  const date = document.querySelector("#timeline-date");
  const view = document.querySelector("#timeline-view");
  const cancelEdit = () => {
    if (!saving && form.elements.recordId.value) resetEntryForm();
  };
  entryPicker = createTaskPicker(document.querySelector("#entry-picker"), {
    onChange: selectEntryTask, getEditTaskId: () =>
      state.records.find(record => record.id === form.elements.recordId.value)?.taskId,
  });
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
  // 新增今天的时间片时，点进表单把未改动过的结束时间更新为现在；补记、编辑和空档填充不改。
  const autoEnd = event => {
    const end = form.elements.end;
    const now = clockTime(new Date());
    if (!entryAutoEnd || event.target.closest("#entry-next-day") || form.elements.recordId.value ||
      form.elements.date.value !== todayString() || nextDay.getAttribute("aria-pressed") === "true" ||
      !(normalizeTime(form.elements.start.value) < now) || end.value === now) return;
    end.value = now;
    entryBaseline.end = now;
    if (event.target === end) end.select();
  };
  form.elements.end.addEventListener("input", () => { entryAutoEnd = false; });
  form.addEventListener("pointerdown", autoEnd);
  form.addEventListener("focusin", autoEnd);
  document.querySelector("#entry-delete").onclick = () => deleteRecord(form.elements.recordId.value);
  view.addEventListener("click", (event) => {
    if (!event.target.closest("[data-booking], [data-record-id], #entry-form, #timeline-side-tree, #timeline-splitter, #timeline-form-splitter, #date-nav")) cancelEdit();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && view.classList.contains("active") && !document.querySelector("dialog[open]")) cancelEdit();
  });
  bindDateNavigation(form, date);
  bindEntryResize(form);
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

const PLAN_SORT_KEY = "daily-plan-sort";


let historyDays = 7;
function planRowAction(node, inPool) {
  if (isSystemTask(node)) return "<small>常驻</small>";
  if (node.done) {
    const completedDate = new Date(node.completedAt);
    if (!Number.isFinite(Date.parse(node.completedAt))) return "<small>日期未知</small>";
    return `<small title="完成时间">${formatDate(completedDate).slice(5)} ${clockTime(completedDate)}</small>`;
  }
  if (node.booking) return "<small>日程</small>";
  const label = inPool ? "加入今日规划" : "移出今日规划";
  return `<button type="button" class="text-button" data-action="${inPool ? "plan-add" : "plan-remove"}" aria-label="${label}" title="${label}">${inPool ? "→" : "×"}</button>`;
}

function planRowBooking(node, today) {
  const booking = node.booking;
  const date = booking && booking.date !== today ? booking.date + " " : "";
  return booking ? `<small>${escapeHtml(date + booking.start + "–" + booking.end)}</small>` : "";
}

function renderPlanRow(node, inPool, today) {
  const name = escapeHtml(displayName(node));
  const draggable = !isSystemTask(node) && !node.booking && !node.done;
  const archived = node.done && work.archivedAncestor(node);
  const tip = archived ? `请先在工作树中对「${escapeHtml(displayName(archived))}」取消归档` :
    isSystemTask(node) ? "随手记录，无需勾选完成" : "双击打开设置" +
    (draggable ? (inPool ? "，拖到右侧加入今日规划" : "，拖回左侧移出今日规划") : "");
  const completion = archived ? tip : node.done ? "取消完成，回到今日待办" :
    node.booking ? "勾选完成；如本次预约尚无实际记录，将按预约时间补记" : "勾选后移入今日完成";
  const priority = PRIORITIES.includes(node.priority) ? " tree-priority-" + node.priority : "";
  const deadline = deadlineStatus(node.deadline, Boolean(work.taskStatus(node)));
  return `<div class="tree-row tree-task plan-row${priority}" data-node="${escapeHtml(node.id)}" draggable="${draggable}">
    ${!isSystemTask(node) ? `<input class="tree-complete" type="checkbox" title="${completion}" aria-label="${node.done ? "取消完成" : "完成"}：${name}"${node.done ? " checked" : ""}${archived ? " disabled" : ""} />` : ""}
    <span class="plan-name" title="${tip}"><span class="${node.done ? "tree-done" : ""}" title="${escapeHtml(pathLabel(node.id))}">${escapeHtml(shortPath(labelPath(node.id)))}</span>${planRowBooking(node, today)}</span>
    ${deadline ? `<span class="tree-deadline tree-deadline-${deadline.kind}">${deadline.text}</span>` : ""}
    ${planRowAction(node, inPool)}
  </div>`;
}

function renderPlan() {
  const sort = localStorage.getItem(PLAN_SORT_KEY) ?? "priority";
  const today = todayString();
  const { planned, pool, overdue, completed, history } = work.dailyPlan(today, sort, historyDays);

  for (const button of document.querySelectorAll("[data-plan-sort]")) {
    const active = button.dataset.planSort === sort;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active);
  }
  const row = (node, inPool) => renderPlanRow(node, inPool, today);

  const poolRows = (nodes) => nodes.map((node) => row(node, true)).join("");
  let poolHtml;
  if (sort === "project") {
    const groups = new Map();
    for (const node of pool) {
      if (!groups.has(node.parentId)) groups.set(node.parentId, []);
      groups.get(node.parentId).push(node);
    }
    poolHtml = work.projectOrder().map((id) => {
      const group = groups.get(id);
      if (!group) return "";
      const label = id === null ? "未整理" : shortPath(labelPath(id));
      const key = id ?? FLOATING;
      const open = planGroupOpen.get(key) ?? pool.length <= PLAN_GROUP_OPEN_LIMIT;
      return `<details class="plan-group" data-plan-group="${escapeHtml(key)}"${open ? " open" : ""}><summary title="${escapeHtml(id === null ? label : pathLabel(id))}">${escapeHtml(label)}<small>${group.length}</small></summary>${poolRows(group)}</details>`;
    }).join("");
  } else {
    poolHtml = poolRows(pool);
  }
  document.querySelector("#plan-pool").innerHTML = poolHtml || '<p class="plan-hint">有事先记下来，不必马上安排日期。</p>';

  const planRows = (nodes) => nodes.map((node) => row(node, false)).join("");
  const container = document.querySelector("#plan-history");
  const open = container.querySelector("details")?.open;
  container.innerHTML = `<details class="tree-completed" ${open ? "open" : ""}>
    <summary title="不含今天，按完成时间倒序排列">历史完成（${history.length}）</summary>
    <div class="history-controls"><select aria-label="历史完成范围" title="不含今天">
      <option value="7">近 7 天</option><option value="30">近 30 天</option><option value="0">全部</option>
    </select></div>
    ${planRows(history) || '<p class="plan-hint">这段时间没有完成记录</p>'}</details>`;
  container.querySelector("select").value = String(historyDays);
  const pending = planned.filter((node) => !node.done);
  document.querySelector("#plan-list").innerHTML = row(work.getNode("task-temp"), false) +
    planRows(pending) +
    (!pending.length && !completed.length && !overdue.length ? '<p class="plan-hint">今天想做什么？从左侧选一项，或在上方直接添加。</p>' : "") +
    (completed.length ? `<details class="tree-completed"><summary>今日完成（${completed.length}）</summary>${planRows(completed)}</details>` : "") +
    (overdue.length ? `<details open class="tree-completed"><summary>待确认日程（${overdue.length}）</summary>${planRows(overdue)}</details>` : "");
}

// 项目排列时：TODO 不多于该数量默认展开各项目，否则默认收起；手动展开/收起保持到下次切换排序。
const PLAN_GROUP_OPEN_LIMIT = 12;
const planGroupOpen = new Map();

async function savePlan(date, ids, changes = {}) {
  return saveWorkChanges({ ...changes, plans: { ...state.plans, [date]: ids } },
    { label: changes.nodes ? "新建并加入今日规划" : "调整今日规划" });
}

async function carryOverPlan() {
  const today = todayString();
  const pending = work.carryOver(today);
  if (!pending) return;
  const { previous, ids } = pending;
  const accepted = await showMessage(`上次规划（${previous}）还有 ${ids.length} 项没完成，要移到今天的规划吗？`, true,
    { ok: "移到今天", cancel: "不用了" });
  await savePlan(today, accepted ? ids : []);
}

function bindPlanDrag(view, pool, changePlan) {
  const target = document.querySelector("#plan-target");
  const dragType = "application/x-daily-plan-task";
  const removeType = "application/x-daily-plan-remove";
  const poolCard = pool.closest(".plan-card");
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
}

function bindPlanCreation(view, saveNodes) {
  view.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target;
    const input = form.elements.name;
    const name = input.value.trim();
    if (!name || saving || loading) return;
    const node = {
      kind: "task", parentId: null, id: nextId("task", state.nodes), name,
      createdAt: new Date().toISOString(), order: work.firstOrder(null),
    };
    const changes = { nodes: [...state.nodes, node] };
    const today = todayString();
    if (form.hasAttribute("data-join-plan")) {
      if (!(await savePlan(today, [...(state.plans[today] ?? []), node.id], changes))) return;
    } else if (!(await saveNodes(changes.nodes, { label: "新建工作项" }))) {
      return;
    }
    if (input.value.trim() === name) form.reset();
  });
}

function bindPlan(editTask, changeCompletion, saveNodes) {
  const view = document.querySelector("#plan-view");
  const pool = document.querySelector("#plan-pool");
  document.querySelector("#plan-history").onchange = (event) => {
    if (!event.target.matches("select")) return;
    historyDays = Number(event.target.value);
    renderPlan();
  };

  function changePlan(id, add) {
    const today = todayString();
    const ids = state.plans[today] ?? [];
    if (add ? !work.availableTodo(work.getNode(id)) || ids.includes(id) : !ids.includes(id)) return;
    return savePlan(today, add ? [...ids, id] : ids.filter((entry) => entry !== id));
  }

  view.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button?.dataset.planSort && !saving && !loading) {
      rememberPreference(PLAN_SORT_KEY, button.dataset.planSort);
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
    if (!row || event.target.closest("input, button")) return;
    const node = work.getNode(row.dataset.node);
    if (!work.archivedAncestor(node)) editTask(node);
  });
  view.addEventListener("change", changeCompletion);
  pool.addEventListener("toggle", (event) => {
    const key = event.target.dataset?.planGroup;
    if (key && event.target.isConnected) planGroupOpen.set(key, event.target.open);
  }, true);
  bindPlanDrag(view, pool, changePlan);
  bindPlanCreation(view, saveNodes);
}

// 工作树变更使时间片编辑上下文失效；单纯调整计划和直接录入时间片不受影响。
async function saveWorkChanges(changes, { confirmation = "", title = "", label } = {}) {
  if (saving || loading) return false;
  if (changes.nodes && entryModified()) {
    confirmation += "继续操作将放弃时间片中尚未保存的修改，是否继续？";
  }
  if (confirmation && !(await showMessage(confirmation, true, { title }))) return false;
  if (!(await saveChanges(changes, label))) return false;
  if (changes.nodes) resetEntryForm();
  refreshUi({ recordsOnly: Boolean(changes.nodes) });
  return true;
}

function saveNodes(nodes, options) {
  return saveWorkChanges({ nodes }, options);
}

async function changeCompletion(event) {
  const checkbox = event.target;
  if (!checkbox.matches(".tree-complete")) return;
  const node = work.getNode(checkbox.closest(".tree-row").dataset.node);
  if (!await setCompletion(node, checkbox.checked)) {
    checkbox.checked = Boolean(node.done);
  }
}

async function setCompletion(node, done) {
  const changes = work.completion(node, done);
  return changes ? saveWorkChanges(changes, { label: done ? "完成工作项" : "取消完成" }) : false;
}

function bindTaskDeadline(taskForm) {
  const datePills = taskForm.querySelectorAll("[data-date]");
  const customDate = taskForm.querySelector('[data-date="custom"]');
  const { deadline } = taskForm.elements;
  function setDeadline(value, choice, now = new Date()) {
    deadline.value = value;
    for (const pill of datePills) pill.setAttribute("aria-pressed", pill.dataset.date === choice);
    const dateLabel = value.startsWith(now.getFullYear() + "-") ? value.slice(5) : value;
    customDate.textContent = (choice === "custom" ? dateLabel : "选择日期") + " ˅";
  }
  for (const pill of datePills) {
    pill.addEventListener("click", () => {
      const choice = pill.dataset.date;
      if (choice === "custom") {
        if (typeof deadline.showPicker === "function") deadline.showPicker();
        else {
          deadline.focus();
          deadline.click();
        }
        return;
      }
      const date = new Date();
      if (choice === "tomorrow") date.setDate(date.getDate() + 1);
      setDeadline(choice ? formatDate(date) : "", choice);
    });
  }
  deadline.addEventListener("change", () => {
    const value = deadline.value;
    setDeadline(value, value ? "custom" : "");
  });
  return function loadDeadline(value = "") {
    const now = new Date();
    const today = formatDate(now);
    let choice = "";
    if (value === today) choice = "today";
    else if (value === shiftDate(today, 1)) choice = "tomorrow";
    else if (value) choice = "custom";
    setDeadline(value, choice, now);
  };
}

function bindTaskEditor() {
  const taskDialog = document.querySelector("#task-dialog");
  const taskForm = taskDialog.querySelector("form");
  const fields = taskForm.elements;
  const priorityPills = taskForm.querySelectorAll("[data-priority]");
  const loadDeadline = bindTaskDeadline(taskForm);
  let priority = "";
  let draft;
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
    const node = work.getNode(taskId);
    cancelBooking.hidden = type !== "schedule" || !node?.booking || node.done || node.archived;
  }
  taskForm.querySelectorAll("[data-type]").forEach((button) => {
    button.onclick = () => selectType(button.dataset.type);
  });
  document.querySelector("#timeline-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-booking]");
    if (button) editTask(work.getNode(button.dataset.booking));
  });
  function selectPriority(value) {
    priority = value;
    for (const pill of priorityPills) pill.setAttribute("aria-pressed", pill.dataset.priority === value);
  }
  for (const pill of priorityPills) {
    pill.addEventListener("click", () => selectPriority(priority === pill.dataset.priority ? "" : pill.dataset.priority));
  }
  function editTask(node) {
    if (isSystemTask(node) || saving || loading) return;
    draft = work.getNode(node.id) ? null : node;
    taskId = node.id;
    taskDialog.querySelector("h3").textContent = node.name ? "工作项设置" : "新建工作项";
    fields.name.value = node.name ?? "";
    fields.day.value = node.booking?.date ?? todayString();
    fields.start.value = node.booking?.start ?? "";
    fields.end.value = node.booking?.end ?? "";
    selectType(taskType(node));
    selectPriority(node.priority ?? "");
    loadDeadline(node.deadline ?? "");
    fields.description.value = node.description ?? "";
    taskDialog.showModal();
  }

  cancelBooking.onclick = async () => {
    const node = work.getNode(taskId);
    if (!node?.booking) return;
    if (await saveNodes(state.nodes.map((item) => item === node ? { ...node, archived: true } : item),
      { confirmation: "取消预约并归档此日程？已有时间片将保留。", label: "取消预约" })) taskDialog.close();
  };
  document.querySelector("#cancel-task-edit").onclick = () => taskDialog.close();
  taskForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = fields.name.value.trim();
    const existing = work.getNode(taskId);
    const node = existing ?? draft;
    if (!name || saving || loading || !node || isSystemTask(node)) return;
    const booking = { date: fields.day.value, start: fields.start.value, end: fields.end.value };
    const { error, converted, changes } = work.editTask(node, {
      name, type: selectedType, booking, priority, deadline: fields.deadline.value,
      description: fields.description.value.trim(),
    }, todayString());
    if (error) return showMessage(error);
    const confirmation = converted ? "转换类型将清除不适用的属性和当前完成状态，保留历史时间片。继续吗？" : "";
    if (await saveWorkChanges(changes, { confirmation, label: existing ? "修改工作项" : "新建工作项" })) taskDialog.close();
  });
  return editTask;
}

function bindNodeEditor(editTask) {
  const dialog = document.querySelector("#tree-dialog");
  const form = dialog.querySelector("form");
  let draft;

  function edit(node, kind, parentId) {
    if (kind === "project" && !node && work.depth(parentId) >= 5) return showMessage("项目最多嵌套 4 层。");
    draft = node ?? {
      kind, parentId, id: nextId(kind, state.nodes), createdAt: new Date().toISOString(),
      order: work.firstOrder(parentId),
    };
    if (kind === "task") {
      if (parentId === null) toggledNodes.delete(FLOATING);
      else toggledNodes.add(parentId);
      return editTask(draft);
    }
    dialog.querySelector("h3").textContent = node ? "编辑描述" :
      { direction: "新建方向", project: "新建项目", task: "新建工作项" }[kind];
    form.elements.name.closest("label").hidden = Boolean(node);
    form.elements.name.disabled = Boolean(node);
    form.elements.name.value = node?.name ?? "";
    form.elements.description.value = node?.description ?? "";
    form.elements.description.closest("label").hidden = draft.kind !== "project";
    dialog.showModal();
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = form.elements.name.disabled ? draft.name : form.elements.name.value.trim();
    if (!name || saving || loading) return;
    if (!work.getNode(draft.id) && draft.kind === "project" && work.depth(draft.parentId) >= 5) {
      dialog.close();
      return showMessage("项目最多嵌套 4 层。");
    }
    if (!work.getNode(draft.id) && draft.kind === "project") {
      if (work.getNode(draft.parentId)?.kind === "project") toggledNodes.add(draft.parentId);
      else toggledNodes.delete(draft.parentId);
    }
    const updated = { ...draft, name };
    if (draft.kind === "project") updated.description = form.elements.description.value.trim();
    const existing = work.getNode(draft.id);
    const label = (existing ? "修改" : "新建") + (draft.kind === "project" ? "项目" : "方向");
    if (await saveNodes(existing ? state.nodes.map((node) => node.id === draft.id ? updated : node) :
      [...state.nodes, updated], { label })) dialog.close();
  });
  document.querySelector("#cancel-tree-edit").addEventListener("click", () => dialog.close());
  document.querySelector("#add-direction").addEventListener("click", () => edit(null, "direction", null));
  document.querySelector("#add-task").onclick = () => {
    toggledNodes.delete(FLOATING);
    edit(null, "task", null);
  };
  return edit;
}

function bindTreeExpansion(map) {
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
}

function renameTreeNode(name, node) {
  if (!name || !node || isSystemTask(node) || saving || loading) return;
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
      void saveNodes(state.nodes.map((entry) => entry.id === node.id ? { ...entry, name: value } : entry), { label: "重命名" });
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

function bindTreeEditing(map, editTask) {
  map.addEventListener("dblclick", (event) => {
    // 工作项整行（复选框除外）双击都打开设置框；方向/项目仍只在名称上双击改名。
    const row = event.target.closest(".tree-row[data-node]");
    const node = row && work.getNode(row.dataset.node);
    if (!node || event.target.closest("input, button")) return;
    if (node.kind === "task") editTask(node);
    else if (event.target.closest(".tree-name")) renameTreeNode(event.target.closest(".tree-name"), node);
  });
}

async function deleteTreeNode(node) {
  if (node.review || state.growth.nodes.some(entry => entry.projectId === node.id)) {
    await showMessage("此项目已有复盘内容或成长节点，请归档保留。");
    return;
  }
  const children = state.nodes.filter(entry => entry.parentId === node.id);
  const ids = new Set([node.id, ...children.map(child => child.id)]);
  if (children.some(child => !work.isMiscTask(child)) ||
      state.records.some(record => ids.has(record.taskId))) {
    await showMessage("此节点还有子节点或时间片，无法删除。");
    return;
  }
  const draft = projectDesk.hasDraft(node.id);
  const confirmation = draft ? "此项目有未保存的复盘草稿。确认放弃草稿并删除项目？" : "确认删除这个节点？";
  if (await saveNodes(state.nodes.filter(entry => !ids.has(entry.id)), { confirmation, label: "删除工作树节点" }) && draft)
    projectDesk.discardDraft(node.id);
}

async function confirmTaskMerge(source, target) {
  if (!work.canMergeTask(source, target)) return;
  const records = state.records.filter(record => record.taskId === source.id);
  const duration = formatReportDuration(records.reduce((sum, record) => sum + recordMinutes(record), 0));
  const { changes } = work.mergeTask(source, target);
  if (changes) await saveWorkChanges(changes, {
    confirmation: `将把 ${records.length} 条时间片、共 ${duration} 转到「${shortPath(labelPath(target.id))}」，并删除「${shortPath(labelPath(source.id))}」。`,
    title: `${pathLabel(source.id)} → ${pathLabel(target.id)}`, label: "合并工作项",
  });
}

function chooseMergeTarget(source) {
  const dialog = document.querySelector("#merge-dialog");
  const select = dialog.querySelector("select");
  select.innerHTML = work.taskPickerGroups().map(project => {
    const options = project.options.filter(({ id }) => work.canMergeTask(source, work.getNode(id)));
    return options.length ? `<optgroup label="${escapeHtml(project.label)}">
      ${options.map(({ id, label }) => `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`).join("")}
    </optgroup>` : "";
  }).join("");
  dialog.querySelector("[value=ok]").disabled = !select.options.length;
  dialog.returnValue = "";
  dialog.addEventListener("close", () => {
    if (dialog.returnValue === "ok") void confirmTaskMerge(source, work.getNode(select.value));
  }, { once: true });
  dialog.showModal();
}

function treeMenuActions(node, row) {
  const actions = [];
  if (!node) {
    actions.push(row?.hasAttribute("data-floating") ? ["tree-add-task", "新建工作项"] :
      ["tree-add-direction", "新建方向"]);
  } else {
    if (node.kind === "direction") actions.push(["tree-add-project", "新建项目"]);
    if (node.kind === "project") {
      if (work.depth(node.id) < 5) actions.push(["tree-add-project", "新建子项目"]);
      actions.push(["tree-add-task", "新建工作项"]);
      if (!state.nodes.some(child => child.parentId === node.id && work.isMiscTask(child))) {
        actions.push(["tree-add-misc", "添加零碎工作"]);
      }
    }
    if (node.kind === "task") actions.push(["tree-settings", "设置…"]);
    if (node.kind === "task" && !isSystemTask(node)) {
      actions.push(["tree-merge", "合并到…"]);
      if (node.parentId !== null) actions.push(["tree-move-floating", "移回未整理"]);
    }
    if (node.kind === "project") actions.push(["tree-description", "编辑描述"]);
    if (node.archived || !node.done) actions.push(["tree-archive", node.archived ? "取消归档" : "归档"]);
    actions.push(["tree-delete", "删除"]);
  }
  return actions;
}

async function runTreeAction(action, node, edit, editTask) {
  if (action === "tree-add-direction") edit(null, "direction", null);
  if (action === "tree-add-project" || action === "tree-add-task") {
    edit(null, action === "tree-add-project" ? "project" : "task", node?.id ?? null);
    return;
  }
  if (!node || isSystemTask(node)) return;
  if (action === "tree-add-misc" && node.kind === "project") {
    const task = work.projectMiscTask(node.id);
    if (!state.nodes.includes(task)) await saveNodes([...state.nodes, task], { label: "添加零碎工作" });
  }
  if (action === "tree-move-floating" && node.kind === "task" && node.parentId !== null) {
    await saveNodes(state.nodes.map(entry => entry === node ?
      { ...entry, parentId: null, order: nextOrder(null) } : entry), { label: "移回未整理" });
  }
  if (action === "tree-settings") editTask(node);
  if (action === "tree-merge") chooseMergeTarget(node);
  if (action === "tree-description") edit(node);
  if (action === "tree-archive" && (node.archived || !node.done)) {
    await saveNodes(state.nodes.map((entry) => entry === node ? { ...entry, archived: !entry.archived } : entry),
      { label: node.archived ? "取消归档" : "归档" });
  }
  if (action === "tree-delete") await deleteTreeNode(node);
}

function bindTreeMenu(view, edit, editTask) {
  const menu = document.querySelector("#tree-menu");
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
    openMenu(event);
  });
  view.addEventListener("click", event => {
    const button = event.target.closest(".tree-add");
    if (!button || saving || loading) return;
    const node = work.getNode(button.closest(".tree-row").dataset.node);
    runTreeAction(button.dataset.action, node, edit, editTask);
  });
  function openMenu(event) {
    closeMenu();
    const row = event.target.closest(".tree-row");
    const node = work.getNode(row?.dataset.node);
    if (isSystemTask(node) || saving || loading) return;
    const actions = treeMenuActions(node, row);
    menu.innerHTML = actions.map(([action, label]) =>
      `<button type="button" class="text-button" data-action="${action}">${label}</button>`).join("");
    menuRow = row;
    row?.classList.add("tree-menu-active");
    menu.hidden = false;
    menu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - menu.offsetWidth))}px`;
    menu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - menu.offsetHeight))}px`;
  }

  menu.addEventListener("click", async (event) => {
    const action = event.target.closest("button")?.dataset.action;
    if (!action) return;
    const row = menuRow;
    const id = row?.dataset.node;
    const node = work.getNode(id);
    closeMenu();
    if (saving || loading) return;
    await runTreeAction(action, node, edit, editTask);
  });
}

function nextOrder(parentId) {
  return state.nodes.reduce((max, node) => node.parentId === parentId ? Math.max(max, node.order) : max, -1) + 1;
}

function treeDropTarget(event, draggedId) {
  const source = work.getNode(draggedId);
  // 左列空白处也视为「未整理」标题，方便把工作项移回未整理。
  const row = event.target.closest("[data-node], [data-floating]") ??
    event.target.closest(".tree-floating-column")?.querySelector("[data-floating]");
  if (!source || isSystemTask(source) || !row || saving || loading) return;
  const target = work.getNode(row.dataset.node);
  if (work.canMergeTask(source, target)) return { source, row, merge: target };
  const parentId = target?.id ?? null;
  if (source.parentId === parentId) return;
  if (source.kind === "project" && ["direction", "project"].includes(target?.kind)) {
    const path = work.nodePath(target.id);
    if (path.includes(source)) return { source, row, error: "不能把项目移到自身或自己的后代。" };
    const height = state.nodes.filter(node => node.kind === "project").reduce((max, node) => {
      const chain = work.nodePath(node.id);
      return chain.includes(source) ? Math.max(max, chain.length - chain.indexOf(source)) : max;
    }, 1);
    if (path.length + height > 5) return { source, row, error: "项目最多嵌套 4 层。" };
    return { source, row, parentId };
  }
  if (source.kind === "task" && (target?.kind === "project" || row.hasAttribute("data-floating"))) {
    return { source, row, parentId };
  }
}

function bindTreeDrag(map) {
  let draggedId;
  const dropTarget = event => treeDropTarget(event, draggedId);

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
    if (!target.error) target.row.classList.add("tree-drop");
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
    const { source, parentId, merge } = target;
    draggedId = undefined;
    if (target.error) return showMessage(target.error);
    if (merge) return confirmTaskMerge(source, merge);
    await saveNodes(state.nodes.map((node) => node === source ?
      { ...node, parentId, order: nextOrder(parentId) } : node), { label: "移动工作树节点" });
  });
}

function bindTree() {
  const map = document.querySelector("#work-map");
  const view = map.closest(".view");
  const editTask = bindTaskEditor();
  const edit = bindNodeEditor(editTask);
  bindPlan(editTask, changeCompletion, saveNodes);
  bindTreeExpansion(map);
  bindTreeEditing(map, editTask);
  bindTreeMenu(view, edit, editTask);
  bindTreeDrag(map);
}

function bindExportControls() {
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

function bindEvents() {
  document.querySelectorAll(".nav-item").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.view));
  });

  bindEntryForm();

  bindTree();
  bindTimelineTree();
  bindExportControls();
  bindReview();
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
      entryAutoEnd = false;
      setEntryNextDay(nextDay === "true");
      form.elements.content.focus();
    }
  });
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

function bindBallPointer(ball, setExpanded) {
  let hoverTimer;
  let clickTimer;
  let pointer;
  let suppressHover = false;
  let menuOpen = false;
  function returnFull(recordId) {
    clearTimeout(hoverTimer);
    if (!saving) dailyWindow.mode("full", recordId);
  }
  function scheduleHover(delay = 800) {
    clearTimeout(hoverTimer);
    if (!suppressHover) hoverTimer = setTimeout(() => {
      if (!pointer && !menuOpen && ball.matches(":hover")) setExpanded(true);
    }, delay);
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
  return returnFull;
}

function bindMini() {
  const ball = document.querySelector("#mini-ball");
  const panel = document.querySelector("#mini-panel");
  const form = document.querySelector("#mini-quick-record");
  quickRecord = bindQuickRecord(form);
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

  const returnFull = bindBallPointer(ball, setExpanded);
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
function showLoadedState(shell) {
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
}

let refreshWaiting = false;
async function refreshFromStorage() {
  let editor;
  while ((editor = document.querySelector(":is(#project-desk, #growth-desk) dialog[open]"))) {
    refreshWaiting = true;
    await new Promise(resolve => editor.addEventListener("close", resolve, { once: true }));
  }
  refreshWaiting = false;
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
    const editId = !isMini && document.querySelector("#entry-form").elements.recordId.value;
    const changed = editId && JSON.stringify(state.records.find(r => r.id === editId)) !==
      JSON.stringify(data.records.find(r => r.id === editId));
    replaceState(data);
    if (changed) resetEntryForm();
    showLoadedState(shell);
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

async function moveHistory(direction) {
  if (saving || loading || document.querySelector("dialog[open], #export-modal.active")) return;
  if (!isMini && projectDesk.hasVisibleDraft(state, work)) {
    return showMessage("项目复盘有未保存的修改，请先保存或放弃。");
  }
  if (!isMini && entryModified() && !await showMessage("继续将放弃尚未保存的时间片修改，是否继续？", true)) return;
  const container = document.querySelector(isMini ? "#mini-quick-record" : ".app-shell");
  saving = container.inert = true;
  try {
    const result = await storage.move(direction);
    if (!result.state) return;
    replaceState(result.state);
    if (isMini) {
      refreshMini();
      document.querySelector("[data-quick-status]").textContent = "";
    } else {
      resetEntryForm();
      reviewDetailId = null;
      refreshUi();
    }
    if (result.external) {
      if (isMini) await expandMini(true);
      await showMessage("数据文件已被外部修改，已重新加载并清空撤销历史。");
    } else {
      setPersistenceStatus((direction === "undo" ? "已撤销：" : "已重做：") + result.label);
    }
  } catch (error) {
    if (isMini) await expandMini(true);
    await showMessage(error.message.includes("历史时间片") ? "此操作会删除历史时间片，无法撤销或重做。" : "无法撤销或重做，请检查数据文件后重试。");
  } finally {
    saving = container.inert = false;
  }
}

function historyDirection(event, isMac) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey ||
      event.target.isContentEditable || event.target.closest?.("textarea, input:not([type=checkbox],[type=radio],[type=button])")) return null;
  if (!(isMac ? event.metaKey : event.ctrlKey)) return null;
  const key = event.key.toLowerCase();
  if (!isMac && key === "y" && !event.shiftKey) return "redo";
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  return null;
}

function bindHistory() {
  window.dailyWorkStorage?.onHistory(moveHistory);
  const isMac = navigator.platform.startsWith("Mac");
  document.addEventListener("keydown", event => {
    const direction = historyDirection(event, isMac);
    if (!direction) return;
    event.preventDefault();
    void moveHistory(direction);
  });
}

async function init() {
  bindHistory();
  const today = todayString();
  document.querySelector("#timeline-date").value = today;
  if (isMini) {
    document.body.classList.add("mini-mode");
    document.querySelector("#mini-ball").hidden = false;
    expandMini = bindMini();
  } else {
    if (dailyWindow?.settings) {
      try {
        const keys = ["daily-timeline-sidetree","daily-timeline-form-height"];
        desktopSettings = await dailyWindow.settings({planSort:localStorage.getItem(PLAN_SORT_KEY),
          layout:Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)]))});
        if (desktopSettings) {
          if (desktopSettings.planSort) localStorage.setItem(PLAN_SORT_KEY,desktopSettings.planSort);
          for (const key of keys) if (desktopSettings.layout[key]) localStorage.setItem(key,desktopSettings.layout[key]);
        }
      } catch { console.warn("无法读取个人设置，沿用本机偏好"); }
    }
    dailyWindow?.getVersion().then(version => {
      document.querySelector(".version-badge").textContent = "V" + version;
    });
    bindEvents();
    resetEntryForm();
    window.lucide?.createIcons();
    let planDay = today;
    function refreshDay() {
      if (loading || saving || planDay === todayString()) return;
      // Rebuilding the view invalidates open editors and pending confirmations.
      if (document.querySelector("dialog[open]")) return;
      planDay = todayString();
      const editing = document.querySelector("#entry-form").elements.recordId.value;
      const record = editing && state.records.find(row => row.id === editing);
      if (record) document.querySelector("#entry-delete").disabled = record.date < planDay;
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
