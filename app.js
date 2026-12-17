const STORAGE_KEY = "daily-work-tracker-state-v4";
const TYPE_COLORS = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#dc2626", "#0891b2"];

const seedState = {
  schemaVersion: 1,
  workTypes: [],
  workItems: [],
  records: [],
};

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

function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return structuredClone(seedState);
    const parsed = JSON.parse(saved);
    return {
      workTypes: Array.isArray(parsed.workTypes) ? parsed.workTypes : structuredClone(seedState.workTypes),
      workItems: Array.isArray(parsed.workItems) ? parsed.workItems : structuredClone(seedState.workItems),
      records: Array.isArray(parsed.records) ? parsed.records : structuredClone(seedState.records),
    };
  } catch {
    return structuredClone(seedState);
  }
}

function normalizeState(value) {
  return {
    schemaVersion: 1,
    workTypes: Array.isArray(value?.workTypes) ? value.workTypes : [],
    workItems: Array.isArray(value?.workItems) ? value.workItems : [],
    records: Array.isArray(value?.records) ? value.records : [],
  };
}

function setPersistenceStatus(message, mode = persistenceMode) {
  const status = document.querySelector("#sync-status");
  const detail = document.querySelector("#sync-detail");
  if (status) status.textContent = message;
  if (!detail) return;
  detail.textContent =
    mode === "desktop"
      ? "桌面应用会自动保存到同目录 daily-data.json，关闭窗口即退出。"
      : mode === "server"
        ? "通过本地服务自动保存到 daily-data.json，适合放在百度云盘同步目录。"
        : "当前使用浏览器本地存储；双击启动脚本后可自动写入 daily-data.json。";
}

async function loadStateFromStorage() {
  if (window.dailyWorkStorage) {
    persistenceMode = "desktop";
    const loaded = await window.dailyWorkStorage.loadState();
    setPersistenceStatus("桌面应用自动保存");
    return normalizeState(loaded);
  }

  if (window.location.protocol !== "file:") {
    try {
      const response = await fetch("/api/state", { cache: "no-store" });
      if (response.ok) {
        persistenceMode = "server";
        setPersistenceStatus("自动保存到 JSON", "server");
        return normalizeState(await response.json());
      }
    } catch {
      persistenceMode = "browser";
    }
  }

  persistenceMode = "browser";
  setPersistenceStatus("浏览器本地保存", "browser");
  return normalizeState(loadState());
}

async function writeState(payload) {
  if (persistenceMode === "desktop") {
    await window.dailyWorkStorage.saveState(payload);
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

function showMessage(message, needsConfirmation = false) {
  const dialog = document.querySelector("#message-dialog");
  dialog.querySelector("p").textContent = message;
  dialog.querySelector("[value=cancel]").hidden = !needsConfirmation;
  dialog.returnValue = "";
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
    dialog.showModal();
  });
}

const dailyWindow = window.dailyWorkWindow;
const isMini = Boolean(dailyWindow && new URLSearchParams(location.search).get("mode") === "mini");
let loading = true;
let saving = false;
let replacingFile = false;
window.dailyWorkStorage?.onReplacing(() => {
  if (saving) replacingFile = true;
});

async function saveChanges(changes) {
  if (saving || loading) return false;
  saving = true;
  replacingFile = false;
  const buttons = document.querySelectorAll(".entry-panel :is(input, textarea, select, button), #timeline-date, [data-action]");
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
    await writeState(next);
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

function formatDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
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

function getWorkItem(id) {
  return state.workItems.find((item) => item.id === id);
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
  const [startHour, startMinute] = start.split(":").map(Number);
  const [endHour, endMinute] = end.split(":").map(Number);
  return Math.max(0, endHour * 60 + endMinute - (startHour * 60 + startMinute));
}

function recordMinutes(record) {
  return minutesBetween(record.start, record.end);
}

function formatDuration(start, end) {
  return formatReportDuration(minutesBetween(start, end));
}

function formatReportDuration(minutes) {
  if (minutes < 60) return `${minutes}min`;
  const hours = minutes / 60;
  if (Number.isInteger(hours)) return `${hours}h`;
  return `${hours.toFixed(1)}h`;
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

function getWorkItemsForType(type) {
  return state.workItems.filter((item) => item.defaultType === type);
}

function renderWorkItemSelect(preferredId) {
  const select = document.querySelector("#work-item-select");
  const form = document.querySelector("#entry-form");
  const selectedType = form.elements.type.value;
  const record = state.records.find((item) => item.id === form.elements.recordId.value);
  const archivedItem = record?.type === selectedType ? getWorkItem(record.workItemId) : undefined;
  const workItems = getWorkItemsForType(selectedType).filter((item) => item.archived !== true);
  if (archivedItem?.archived === true) workItems.push(archivedItem);
  const currentValue = preferredId ?? select.value;

  if (!selectedType) {
    select.innerHTML = `<option value="">请先新建工作类型</option>`;
    return;
  }

  if (workItems.length === 0) {
    select.innerHTML = `<option value="">该类型下暂无关联工作</option>`;
    return;
  }

  select.innerHTML = workItems.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}${item.archived === true ? "（已归档）" : ""}</option>`).join("");
  select.value = workItems.some((item) => item.id === currentValue) ? currentValue : workItems[0].id;
}

function renderTypeSelects() {
  const entryType = document.querySelector('#entry-form select[name="type"]').value;
  const workItemType = document.querySelector("#work-item-type-select").value;
  const options = state.workTypes.map((type) => `<option>${escapeHtml(type)}</option>`).join("");
  document.querySelector('#entry-form select[name="type"]').innerHTML = options;
  document.querySelector("#work-item-type-select").innerHTML = options;
  if (state.workTypes.includes(entryType)) {
    document.querySelector('#entry-form select[name="type"]').value = entryType;
  }
  if (state.workTypes.includes(workItemType)) {
    document.querySelector("#work-item-type-select").value = workItemType;
  }
}

function renderWorkTypes() {
  document.querySelector("#work-type-count").textContent = `${state.workTypes.length} 项`;
}

function renderWorkItems() {
  const map = document.querySelector("#work-map");
  const archivedCount = state.workItems.filter((item) => item.archived === true).length;
  document.querySelector("#work-item-count").textContent = `${state.workItems.length - archivedCount} 项进行中 · ${archivedCount} 项已归档`;
  if (state.workTypes.length === 0) {
    map.innerHTML = `<div class="empty-state">还没有工作类型。先在上方新建一个类型。</div>`;
    return;
  }

  const typeCounts = new Map();
  const itemCounts = new Map();
  for (const { type, workItemId } of state.records) {
    typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
    itemCounts.set(workItemId, (itemCounts.get(workItemId) ?? 0) + 1);
  }
  map.innerHTML = state.workTypes
    .map((type) => {
      const typeItems = getWorkItemsForType(type);
      const archivedItems = typeItems.filter((item) => item.archived === true);
      const typeCount = typeCounts.get(type) ?? 0;
      const itemsHtml =
        typeItems.length > 0
          ? typeItems
              .filter((item) => item.archived !== true)
              .map((item) => {
                const count = itemCounts.get(item.id) ?? 0;
                return `
                  <article class="work-map-item">
                    <div class="work-map-title-row">
                      <div>
                        <strong>${escapeHtml(item.name)}</strong>
                        <span>${count} 条记录</span>
                      </div>
                      <div class="item-actions inline-actions">
                        <button class="text-button" type="button" data-action="edit-work-item" data-id="${escapeHtml(item.id)}">编辑</button>
                        <button class="text-button" type="button" data-action="toggle-work-item-archive" data-id="${escapeHtml(item.id)}">归档</button>
                        <button class="text-button danger" type="button" data-action="delete-work-item" data-id="${escapeHtml(item.id)}">删除</button>
                      </div>
                    </div>
                    <p>${escapeHtml(item.description || "暂无说明")}</p>
                  </article>
                `;
              })
              .join("")
          : `<div class="empty-state compact-empty">这个类型下还没有关联工作。</div>`;
      return `
        <article class="work-map-row">
          <div class="work-map-type">
            <div class="work-map-title-row">
              <div>
                <strong>${escapeHtml(type)}</strong>
                <span>${typeItems.length} 个工作项 / ${typeCount} 条记录</span>
              </div>
              <div class="item-actions inline-actions">
                <button class="text-button" type="button" data-action="edit-work-type" data-id="${escapeHtml(type)}">编辑</button>
                <button class="text-button danger" type="button" data-action="delete-work-type" data-id="${escapeHtml(type)}">删除</button>
              </div>
            </div>
          </div>
          <div class="work-map-items">
            ${itemsHtml}
            ${archivedItems.length ? `
              <details class="work-map-archived">
                <summary>已归档（${archivedItems.length}）</summary>
                ${archivedItems.map((item) => `
                  <div class="work-map-title-row">
                    <div>${escapeHtml(item.name)}</div>
                    <div class="item-actions inline-actions">
                      <button class="text-button" type="button" data-action="toggle-work-item-archive" data-id="${escapeHtml(item.id)}">激活</button>
                      <button class="text-button" type="button" data-action="edit-work-item" data-id="${escapeHtml(item.id)}">编辑</button>
                      <button class="text-button danger" type="button" data-action="delete-work-item" data-id="${escapeHtml(item.id)}">删除</button>
                    </div>
                  </div>
                `).join("")}
              </details>
            ` : ""}
          </div>
        </article>
      `;
    })
    .join("");
}

function renderTimeline() {
  const selectedDate = document.querySelector("#timeline-date").value || todayString();
  const list = document.querySelector("#timeline-list");
  const dayRecords = state.records
    .filter((record) => record.date === selectedDate)
    .sort((a, b) => a.start.localeCompare(b.start));

  if (dayRecords.length === 0) {
    list.innerHTML = `<div class="empty-state">这一天还没有记录。</div>`;
    return;
  }

  list.innerHTML = dayRecords
    .map((record) => {
      const workItem = getWorkItem(record.workItemId);
      const safeId = escapeHtml(record.id);
      return `
        <article class="timeline-item">
          <div class="time-block">
            <strong>${escapeHtml(record.start)} - ${escapeHtml(record.end)}</strong><br />
            <span>${formatDuration(record.start, record.end)}</span>
          </div>
          <div class="timeline-main">
            <h4>${escapeHtml(workItem?.name ?? "未命名工作")}</h4>
            <p>${escapeHtml(record.content)}</p>
            ${record.note ? `<p class="note-line">${escapeHtml(record.note)}</p>` : ""}
            <div class="item-actions">
              <button class="text-button" type="button" data-action="edit-record" data-id="${safeId}">编辑</button>
              <button class="text-button danger" type="button" data-action="delete-record" data-id="${safeId}">删除</button>
            </div>
          </div>
          <span class="tag">${escapeHtml(record.type)}</span>
        </article>
      `;
    })
    .join("");
}

function renderMiniTimeline() {
  const list = document.querySelector("#record-mini-timeline");
  if (!list) return;
  const duration = document.querySelector("#record-mini-timeline-duration");
  const selectedDate = document.querySelector("#timeline-date").value || todayString();
  const dayRecords = state.records
    .filter((record) => record.date === selectedDate)
    .sort((a, b) => a.start.localeCompare(b.start));
  const totalMinutes = dayRecords.reduce((sum, record) => sum + recordMinutes(record), 0);

  if (duration) {
    duration.textContent = formatDetailedDuration(totalMinutes);
  }

  if (dayRecords.length === 0) {
    list.innerHTML = `<div class="mini-timeline-empty">这一天还没有记录。</div>`;
    return;
  }

  list.innerHTML = dayRecords
    .map((record) => {
      const workItem = getWorkItem(record.workItemId);
      return `
        <div class="mini-timeline-item" title="${escapeHtml(record.content)}">
          <span class="mini-time">${escapeHtml(record.start)}-${escapeHtml(record.end)}</span>
          <span class="mini-name">${escapeHtml(workItem?.name ?? "未命名工作")}</span>
          <span class="mini-tag">${escapeHtml(record.type)}</span>
        </div>
      `;
    })
    .join("");
}

function getTypeStats(records) {
  const groups = new Map();
  records.forEach((record) => {
    groups.set(record.type, (groups.get(record.type) ?? 0) + recordMinutes(record));
  });
  return Array.from(groups.entries())
    .map(([type, minutes], index) => ({
      type,
      minutes,
      color: TYPE_COLORS[index % TYPE_COLORS.length],
    }))
    .sort((a, b) => b.minutes - a.minutes);
}

function getFilteredStatsRecords(records) {
  return records.filter((record) => {
    return !statsFilters.excludedTypes.has(record.type) && !statsFilters.excludedWorkItems.has(record.workItemId);
  });
}

function getStatsWorkGroups(records, selectedRecords) {
  const selectedIds = new Set(selectedRecords.map((record) => record.id));
  const groups = new Map();

  records.forEach((record) => {
    const workItem = getWorkItem(record.workItemId);
    const group = groups.get(record.workItemId) ?? {
      id: record.workItemId,
      name: workItem?.name ?? "未命名工作",
      type: workItem?.defaultType ?? record.type,
      minutes: 0,
      selectedMinutes: 0,
      contents: [],
      selectedContents: [],
    };
    const minutes = recordMinutes(record);
    group.minutes += minutes;
    group.contents.push(record.content);
    if (selectedIds.has(record.id)) {
      group.selectedMinutes += minutes;
      group.selectedContents.push(record.content);
    }
    groups.set(record.workItemId, group);
  });

  return Array.from(groups.values()).sort((a, b) => b.selectedMinutes - a.selectedMinutes || b.minutes - a.minutes);
}

function updateSummary() {
  const today = document.querySelector("#timeline-date").value || todayString();
  const dayRecords = state.records.filter((record) => record.date === today);
  const totalMinutes = dayRecords.reduce((sum, record) => sum + recordMinutes(record), 0);
  const typeStats = getTypeStats(dayRecords);

  document.querySelector(".eyebrow").textContent = formatLongDate(today);
  document.querySelector("#today-record-count").textContent = `${dayRecords.length} 条记录`;
  document.querySelector("#total-hours").textContent = formatReportDuration(totalMinutes);
  document.querySelector("#today-main-type").textContent = typeStats[0]?.type ?? "-";
  document.querySelector("#today-note-count").textContent = `${dayRecords.filter((record) => record.note).length} 项`;

  const chart = document.querySelector("#today-mini-chart");
  const legend = document.querySelector("#today-legend");
  chart.innerHTML = totalMinutes
    ? typeStats
        .map((item) => `<span style="--w: ${(item.minutes / totalMinutes) * 100}%; --c: ${item.color}"></span>`)
        .join("")
    : `<span style="--w: 100%; --c: #e5e7eb"></span>`;
  legend.innerHTML = typeStats
    .map((item) => `<span><b style="background:${item.color}"></b>${escapeHtml(item.type)}</span>`)
    .join("");
}

function renderStats() {
  const range = getRange(activeStatsRange);
  const rangeRecords = recordsInRange(range);
  const selectedRecords = getFilteredStatsRecords(rangeRecords);
  const totalMinutes = selectedRecords.reduce((sum, record) => sum + recordMinutes(record), 0);
  const typeStats = getTypeStats(selectedRecords);
  const typeStatsByName = new Map(typeStats.map((item) => [item.type, item]));
  const visibleTypeStats = getTypeStats(rangeRecords).map((item) => {
    const selectedItem = typeStatsByName.get(item.type);
    return {
      ...item,
      selectedMinutes: selectedItem?.minutes ?? 0,
      color: selectedItem?.color ?? item.color,
      checked: !statsFilters.excludedTypes.has(item.type),
    };
  });
  const bars = document.querySelector("#stats-type-bars");
  document.querySelector("#stats-type-title").textContent =
    `类型占比（${range.start} 至 ${range.end}，${formatReportDuration(totalMinutes)}）`;

  bars.innerHTML = visibleTypeStats.length
    ? visibleTypeStats
        .map((item) => {
          const percent = totalMinutes === 0 ? 0 : (item.selectedMinutes / totalMinutes) * 100;
          const safeType = escapeHtml(item.type);
          return `
            <label class="stats-filter-row ${item.checked ? "" : "inactive"}">
              <span class="stats-filter-name">
                <input type="checkbox" data-stats-filter="type" value="${safeType}" ${item.checked ? "checked" : ""} />
                <span>${safeType}</span>
              </span>
              <b><i style="width: ${percent}%; background:${item.color}"></i></b>
              <strong>${percent.toFixed(1)}%</strong>
            </label>
          `;
        })
        .join("")
    : `<div class="empty-state compact">当前范围没有记录。</div>`;

  const rows = getStatsWorkGroups(rangeRecords, selectedRecords);
  document.querySelector("#stats-work-table").innerHTML = rows.length
    ? rows
        .map((row) => {
          const checked = !statsFilters.excludedWorkItems.has(row.id) && !statsFilters.excludedTypes.has(row.type);
          const safeId = escapeHtml(row.id);
          const contents = row.selectedContents.length ? row.selectedContents : row.contents;
          return `
            <tr class="${checked ? "" : "inactive"}">
              <td>
                <label class="stats-table-check">
                  <input type="checkbox" data-stats-filter="work-item" value="${safeId}" ${checked ? "checked" : ""} ${statsFilters.excludedTypes.has(row.type) ? "disabled" : ""} />
                  <span>${escapeHtml(row.name)}</span>
                </label>
              </td>
              <td>${formatReportDuration(checked ? row.selectedMinutes : row.minutes)}</td>
              <td>${contents.map((content) => escapeHtml(content)).join("；")}</td>
            </tr>
          `;
        })
        .join("")
    : `<tr><td colspan="3">当前范围没有记录。</td></tr>`;
}

function groupRecordsForReport(records) {
  const typeGroups = new Map();

  records.forEach((record) => {
    const workItem = getWorkItem(record.workItemId);
    const typeGroup = typeGroups.get(record.type) ?? {
      type: record.type,
      minutes: 0,
      workItems: new Map(),
    };
    const workItemGroup = typeGroup.workItems.get(record.workItemId) ?? {
      name: workItem?.name ?? "未命名工作",
      minutes: 0,
      records: [],
    };

    const minutes = recordMinutes(record);
    workItemGroup.records.push(record);
    workItemGroup.minutes += minutes;
    typeGroup.minutes += minutes;
    typeGroup.workItems.set(record.workItemId, workItemGroup);
    typeGroups.set(record.type, typeGroup);
  });

  return Array.from(typeGroups.values())
    .map((group) => ({
      ...group,
      workItems: Array.from(group.workItems.values()).sort((a, b) => b.minutes - a.minutes),
    }))
    .sort((a, b) => b.minutes - a.minutes);
}

function buildExportMarkdown() {
  const range = getRange(activeStatsRange);
  const typeGroups = groupRecordsForReport(getFilteredStatsRecords(recordsInRange(range)));
  const totalMinutes = typeGroups.reduce((sum, group) => sum + group.minutes, 0);
  const lines = [
    "# 工作统计汇报",
    "",
    `统计范围：${range.start} 至 ${range.end}`,
    `总计：${formatReportDuration(totalMinutes)}`,
    "",
  ];

  typeGroups.forEach((typeGroup) => {
    const percent = totalMinutes === 0 ? 0 : (typeGroup.minutes / totalMinutes) * 100;
    lines.push(`## ${typeGroup.type}——${formatReportDuration(typeGroup.minutes)}：${percent.toFixed(1)}%`);
    lines.push("");

    typeGroup.workItems.forEach((workItemGroup, workIndex) => {
      lines.push(`${workIndex + 1}. ${workItemGroup.name}——${formatReportDuration(workItemGroup.minutes)}`);
      workItemGroup.records
        .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start))
        .forEach((record, recordIndex) => {
          const letter = String.fromCharCode(97 + recordIndex);
          lines.push(`   ${letter}. ${record.content} —— ${formatReportDuration(recordMinutes(record))}`);
        });
      lines.push("");
    });
  });

  return lines.join("\n").trim();
}

// 只在数据变化后首次打开对应页面时重建列表。
const viewRenderers = {
  record: renderMiniTimeline,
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
  if (!recordsOnly) {
    renderTypeSelects();
    renderWorkItemSelect();
    renderWorkTypes();
  }
  updateSummary();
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
  renderCurrentView();
}

function resetEntryForm(defaultStart) {
  const form = document.querySelector("#entry-form");
  form.reset();
  form.elements.recordId.value = "";
  form.elements.date.value = document.querySelector("#timeline-date").value || todayString();
  form.elements.type.value = state.workTypes[0] ?? "";
  renderWorkItemSelect();
  form.elements.start.value = defaultStart || "09:30";
  form.elements.end.value = "10:45";
  document.querySelector("#entry-title").textContent = "新增一条工作记录";
  document.querySelector("#entry-submit-label").textContent = "加入今日记录";
}

function fillForm(entry) {
  const form = document.querySelector("#entry-form");
  form.elements.date.value = entry.date ?? document.querySelector("#timeline-date").value;
  form.elements.type.value = entry.type;
  renderWorkItemSelect(entry.workItemId);
  form.elements.workItemId.value = entry.workItemId;
  form.elements.content.value = entry.content;
  form.elements.note.value = entry.note;
  form.elements.start.value = entry.start;
  form.elements.end.value = entry.end;
}

function editRecord(id) {
  const record = state.records.find((item) => item.id === id);
  if (!record) return;
  document.querySelector("#entry-form").elements.recordId.value = id;
  fillForm(record);
  document.querySelector("#entry-title").textContent = "编辑工作记录";
  document.querySelector("#entry-submit-label").textContent = "保存修改";
  switchView("record");
}

async function deleteRecord(id) {
  if (!(await showMessage("确认删除这条工作记录？", true))) return;
  if (!(await saveChanges({ records: state.records.filter((record) => record.id !== id) }))) return;
  refreshUi({ recordsOnly: true });
}

function resetWorkItemForm() {
  const form = document.querySelector("#work-item-form");
  form.reset();
  form.elements.workItemId.value = "";
  form.elements.name.value = "";
  form.elements.description.value = "";
  form.elements.defaultType.value = state.workTypes[0] ?? "";
  document.querySelector("#work-item-title").textContent = "维护关联工作";
  document.querySelector("#work-item-submit-label").textContent = "新建关联工作";
}

function editWorkItem(id) {
  const item = getWorkItem(id);
  if (!item) return;
  const form = document.querySelector("#work-item-form");
  form.elements.workItemId.value = item.id;
  form.elements.name.value = item.name;
  form.elements.defaultType.value = item.defaultType;
  form.elements.description.value = item.description;
  document.querySelector("#work-item-title").textContent = "编辑关联工作";
  document.querySelector("#work-item-submit-label").textContent = "保存修改";
}

async function deleteWorkItem(id) {
  const used = state.records.some((record) => record.workItemId === id);
  if (used) {
    await showMessage("这个关联工作已经被记录引用，不能直接删除。可以先编辑名称，或者删除相关记录后再删。");
    return;
  }
  if (!(await showMessage("确认删除这个关联工作？", true))) return;
  if (!(await saveChanges({ workItems: state.workItems.filter((item) => item.id !== id) }))) return;
  refreshUi();
}

function resetWorkTypeForm() {
  const form = document.querySelector("#work-type-form");
  form.reset();
  form.elements.oldType.value = "";
  form.elements.typeName.value = "";
  document.querySelector("#work-type-title").textContent = "维护工作类型";
  document.querySelector("#work-type-submit-label").textContent = "新建工作类型";
}

function editWorkType(type) {
  const form = document.querySelector("#work-type-form");
  form.elements.oldType.value = type;
  form.elements.typeName.value = type;
  document.querySelector("#work-type-title").textContent = "编辑工作类型";
  document.querySelector("#work-type-submit-label").textContent = "保存修改";
}

async function deleteWorkType(type) {
  const usedByRecords = state.records.some((record) => record.type === type);
  const usedByWorkItems = state.workItems.some((item) => item.defaultType === type);
  if (usedByRecords || usedByWorkItems) {
    await showMessage("这个工作类型已经被记录或关联工作引用，不能直接删除。可以先编辑名称，或调整相关数据后再删。");
    return;
  }
  if (state.workTypes.length <= 1) {
    await showMessage("至少需要保留一个工作类型。");
    return;
  }
  if (!(await showMessage("确认删除这个工作类型？", true))) return;
  if (!(await saveChanges({ workTypes: state.workTypes.filter((item) => item !== type) }))) return;
  resetWorkTypeForm();
  refreshUi();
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

function bindEntryForm() {
  document.querySelector('#entry-form select[name="type"]').addEventListener("change", () => {
    renderWorkItemSelect();
  });
  document.querySelector("#cancel-entry-edit").addEventListener("click", () => resetEntryForm());

  document.querySelector("#entry-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving || loading) return;
    const form = event.currentTarget;
    const formData = new FormData(form);
    const id = formData.get("recordId");
    if (!formData.get("date")) {
      await showMessage("请选择记录日期。");
      return;
    }
    if (!formData.get("type")) {
      await showMessage("请先在“关联工作”页面新建一个工作类型。");
      return;
    }
    if (!formData.get("workItemId")) {
      await showMessage("请先在“关联工作”页面为当前工作类型新建一个关联工作。");
      return;
    }
    const selectedWorkItem = getWorkItem(formData.get("workItemId"));
    const originalRecord = state.records.find((record) => record.id === id);
    const validWorkItem = selectedWorkItem?.archived === true
      ? originalRecord?.workItemId === selectedWorkItem.id && originalRecord.type === formData.get("type")
      : selectedWorkItem?.defaultType === formData.get("type");
    if (!validWorkItem) {
      await showMessage("请选择当前工作类型下的关联工作。");
      return;
    }
    if (!formData.get("content").trim()) {
      await showMessage("请填写工作内容。");
      return;
    }
    const startTime = normalizeTime(formData.get("start"));
    const endTime = normalizeTime(formData.get("end"));
    if (!startTime || !endTime) {
      await showMessage("请填写有效的时间，例如 9:00、09:00 或 9:5。");
      return;
    }
    if (isMini && (formData.get("date") !== todayString() || startTime >= endTime)) {
      await showMessage("请填写今天的有效时段，结束时间需晚于开始时间。");
      return;
    }
    const nextRecord = {
      id: id || nextId(formData.get("date").replaceAll("-", ""), state.records),
      date: formData.get("date"),
      type: formData.get("type"),
      workItemId: formData.get("workItemId"),
      content: formData.get("content").trim(),
      note: formData.get("note").trim(),
      start: startTime,
      end: endTime,
    };

    const records = id
      ? state.records.map((record) => (record.id === id ? nextRecord : record))
      : [...state.records, nextRecord];
    if (!(await saveChanges({ records }))) return;
    if (isMini) {
      miniBaseline = undefined;
      form.querySelector("details").open = false;
      refreshMini();
      return;
    }
    document.querySelector("#timeline-date").value = nextRecord.date;
    // 新增成功后，把结束时间同步为下一条的开始时间，下次只需改结束时间
    resetEntryForm(id ? undefined : nextRecord.end);
    refreshUi({ recordsOnly: true });
    // 编辑已有记录后回到时间线；新增后留在记录页，便于连续录入
    if (id) {
      switchView("timeline");
    }
  });

}

function bindEvents() {
  document.querySelectorAll(".nav-item").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.view));
  });

  bindEntryForm();

  document.querySelector("#work-item-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    const formData = new FormData(form);
    const id = formData.get("workItemId");
    const name = formData.get("name").trim();
    if (state.workTypes.length === 0) {
      await showMessage("请先新建一个工作类型。");
      return;
    }
    if (!name) {
      await showMessage("请填写关联工作名称。");
      return;
    }
    const item = {
      ...getWorkItem(id),
      id: id || nextId("work", state.workItems),
      name,
      defaultType: formData.get("defaultType"),
      description: formData.get("description").trim(),
    };

    const workItems = id
      ? state.workItems.map((workItem) => (workItem.id === id ? item : workItem))
      : [...state.workItems, item];
    if (!(await saveChanges({ workItems }))) return;
    refreshUi();
    if (item.archived !== true && !document.querySelector("#entry-form").elements.recordId.value) {
      document.querySelector('#entry-form select[name="type"]').value = item.defaultType;
      renderWorkItemSelect(item.id);
    }
    resetWorkItemForm();
  });

  document.querySelector("#cancel-work-item-edit").addEventListener("click", resetWorkItemForm);

  document.querySelector("#work-type-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    const formData = new FormData(form);
    const oldType = formData.get("oldType");
    const typeName = formData.get("typeName").trim();

    if (!typeName) {
      await showMessage("请填写工作类型名称。");
      return;
    }

    if (state.workTypes.includes(typeName) && typeName !== oldType) {
      await showMessage("这个工作类型已经存在。");
      return;
    }

    const changes = { workTypes: [...state.workTypes, typeName] };
    if (oldType) {
      changes.workTypes = state.workTypes.map((type) => (type === oldType ? typeName : type));
      changes.records = state.records.map((record) =>
        record.type === oldType ? { ...record, type: typeName } : record
      );
      changes.workItems = state.workItems.map((item) =>
        item.defaultType === oldType ? { ...item, defaultType: typeName } : item
      );
    }
    if (!(await saveChanges(changes))) return;
    resetWorkTypeForm();
    refreshUi();
  });

  document.querySelector("#cancel-work-type-edit").addEventListener("click", resetWorkTypeForm);


  document.querySelector("#work-item-select").addEventListener("change", (event) => {
    const item = getWorkItem(event.target.value);
    if (item && item.archived !== true) {
      document.querySelector("#entry-form").elements.type.value = item.defaultType;
    }
  });

  document.querySelector("#timeline-date").addEventListener("change", () => {
    resetEntryForm();
    refreshUi();
  });

  document.querySelectorAll(".segmented button").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".segmented button").forEach((item) => {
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
      targetSet.delete(input.value);
    } else {
      targetSet.add(input.value);
    }
    renderStats();
  });

  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-action]");
    if (!button || saving) return;
    const { action, id } = button.dataset;
    if (action === "edit-record") editRecord(id);
    if (action === "delete-record") await deleteRecord(id);
    if (action === "edit-work-item") editWorkItem(id);
    if (action === "delete-work-item") await deleteWorkItem(id);
    if (action === "toggle-work-item-archive") {
      const workItems = state.workItems.map((item) => item.id === id ? { ...item, archived: item.archived !== true } : item);
      if (await saveChanges({ workItems })) refreshUi();
    }
    if (action === "edit-work-type") editWorkType(id);
    if (action === "delete-work-type") await deleteWorkType(id);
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
    (!date || record.date === date) && (!latest ||
      record.date + record.end >= latest.date + latest.end) ? record : latest, null);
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

let miniBaseline;
function miniFormValues() {
  return JSON.stringify([...new FormData(document.querySelector("#entry-form"))]);
}

function miniHasDraft() {
  return miniBaseline !== undefined && miniBaseline !== miniFormValues();
}

function refreshMini() {
  const now = new Date();
  const date = formatDate(now);
  const records = state.records.filter((record) => record.date === date);
  const lastToday = latestRecord(records, date);
  const last = latestRecord(state.records);
  const form = document.querySelector("#entry-form");
  const draft = miniHasDraft() ? JSON.parse(miniFormValues()) : null;
  const recent = document.querySelector("#mini-recent");
  recent.disabled = !last;
  recent.dataset.recordId = last?.id ?? "";
  recent.textContent = last
    ? `${last.date === date ? "" : last.date + " "}${last.start}–${last.end} · ${last.type} · ${getWorkItem(last.workItemId)?.name ?? "—"}`
    : "暂无记录";
  document.querySelector("#mini-summary").textContent =
    `${formatLongDate(date)} · 今日已记 ${formatDetailedDuration(records.reduce((sum, record) => sum + recordMinutes(record), 0))}`;
  document.querySelector("#mini-ball").textContent = ballElapsed(state.records, now);
  renderTypeSelects();
  document.querySelector("#timeline-date").value = date;
  resetEntryForm(lastToday?.end);
  if (state.workTypes.includes(last?.type)) form.elements.type.value = last.type;
  renderWorkItemSelect(last?.workItemId);
  form.elements.end.value = clockTime(now);
  miniBaseline = miniFormValues();
  if (draft) {
    for (const [name, value] of draft) {
      if (name !== "workItemId" && name !== "date") form.elements[name].value = value;
    }
    renderWorkItemSelect(new Map(draft).get("workItemId"));
  }
}

function bindMini() {
  const ball = document.querySelector("#mini-ball");
  const panel = document.querySelector("#mini-panel");
  const form = document.querySelector("#entry-form");
  const recent = document.querySelector("#mini-recent");
  const note = form.elements.note.closest("label");
  const details = document.createElement("details");
  details.className = "wide";
  const summary = document.createElement("summary");
  summary.textContent = "备注";
  note.replaceWith(details);
  note.querySelector("span").remove();
  details.append(summary, note);
  panel.append(form);
  bindEntryForm();

  let hoverTimer;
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
    dailyWindow.move(pointer.moved ? "end" : "cancel");
    pointer = undefined;
    scheduleHover(500);
  }
  ball.addEventListener("pointerup", finishPointer);
  ball.addEventListener("lostpointercapture", finishPointer);
  ball.addEventListener("dblclick", () => {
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
    if (!panel.hidden && !form.querySelector("input:focus, select:focus, textarea:focus") &&
        !document.querySelector("#message-dialog").open && !saving && !miniHasDraft()) setExpanded(false);
  });
  document.querySelector("#mini-full").addEventListener("click", () => returnFull());
  recent.addEventListener("click", () => returnFull(recent.dataset.recordId));
  panel.addEventListener("keydown", (event) => {
    if (event.ctrlKey && event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  function updateBallClock() {
    if (!panel.hidden && !saving && !loading && form.elements.date.value !== todayString()) refreshMini();
    document.querySelector("#mini-ball").textContent = ballElapsed(state.records);
    setTimeout(updateBallClock, 60000 - Date.now() % 60000);
  }
  updateBallClock();
  return setExpanded;
}



let expandMini;
let pendingRecordId;
async function refreshFromStorage() {
  const shell = document.querySelector(".app-shell");
  loading = true;
  shell.inert = true;
  if (isMini) document.querySelector("#entry-form").inert = true;
  storageNotice("正在读取工作记录…");
  try {
    state = await loadStateFromStorage();
    if (isMini) {
      refreshMini();
      document.querySelector("#entry-form").inert = false;
    } else {
      if (pendingRecordId) {
        document.querySelector("#timeline-date").value =
          state.records.find((record) => record.id === pendingRecordId)?.date ?? todayString();
      }
      refreshUi();
      if (pendingRecordId) {
        editRecord(pendingRecordId);
        pendingRecordId = undefined;
      }
      shell.inert = false;
    }
    loading = false;
    storageNotice();
    return true;
  } catch {
    setPersistenceStatus("读取失败");
    storageNotice("无法读取工作记录，请检查 JSON 文件和同步状态后重试。", true);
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
    resetWorkItemForm();
    resetWorkTypeForm();
    window.lucide?.createIcons();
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
