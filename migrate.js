const { normalizeRecordIds } = require("./core/storage");
const MISC_TASK_NAME = "零碎工作";

const TEMP_TASK = {
  id: "task-temp", kind: "task", parentId: null, name: "临时工作",
  fixed: true, order: 0, createdAt: "1970-01-01T00:00:00.000Z",
};

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function validReview(review) {
  if (!review || typeof review.aim !== "string" || typeof review.gain !== "string" ||
      typeof review.done !== "boolean" || !Array.isArray(review.nodes) || !Array.isArray(review.marks)) return false;
  const ids = new Set();
  for (const node of review.nodes) {
    if (!node || !["结果", "问题"].includes(node.type) ||
        !["id", "title", "body", "tags"].every(k => typeof node[k] === "string") ||
        !node.id || !node.title.trim() || ids.has(node.id)) return false;
    ids.add(node.id);
  }
  return review.marks.every(pair => Array.isArray(pair) && pair.length === 2 &&
    typeof pair[0] === "string" && (pair[1] === null || ids.has(pair[1])));
}

function validateV3(value) {
  if (value?.schemaVersion > 3) throw new Error("数据文件来自更新的版本");
  const fail = () => { throw new Error("时间片数据格式异常"); };
  if (value?.schemaVersion !== 3 || !Array.isArray(value.nodes) ||
      !Array.isArray(value.records) || !value.plans || typeof value.plans !== "object" ||
      Array.isArray(value.plans)) fail();
  const byId = new Map();
  for (const node of value.nodes) {
    if (typeof node?.id !== "string" || !node.id || byId.has(node.id) ||
        typeof node.name !== "string" || !node.name.trim() ||
        typeof node.createdAt !== "string" || !Number.isInteger(node.order)) fail();
    byId.set(node.id, node);
    if (node.kind === "project" && node.review !== undefined && !validReview(node.review)) {
      throw new Error("项目复盘数据格式异常");
    }
  }
  const temp = byId.get(TEMP_TASK.id);
  if (!temp?.fixed || temp.name !== TEMP_TASK.name || temp.kind !== "task" ||
      temp.parentId !== null || temp.done || temp.archived) fail();
  const miscProjects = new Set();
  for (const node of value.nodes) {
    const parent = byId.get(node.parentId);
    if (node.systemRole === "misc") {
      if (node.kind !== "task" || parent?.kind !== "project" || node.taskType !== "standing" ||
          node.archived || node.done || miscProjects.has(node.parentId)) fail();
      miscProjects.add(node.parentId);
    }
    if (node.taskType !== undefined && !["todo", "standing", "schedule"].includes(node.taskType)) fail();
    if ((node.fixed && node !== temp) || !(
      (node.kind === "direction" && node.parentId === null) ||
      (node.kind === "project" && ["direction", "project"].includes(parent?.kind)) ||
      (node.kind === "task" && (node.parentId === null || parent?.kind === "project"))
    )) fail();
  }
  for (const node of value.nodes) {
    let depth = 0;
    for (let ancestor = node; ancestor?.kind === "project"; ancestor = byId.get(ancestor.parentId)) {
      if (++depth > 4) fail();
    }
  }
  for (const record of value.records) {
    if (byId.get(record?.taskId)?.kind !== "task" ||
        ("endNextDay" in record && typeof record.endNextDay !== "boolean") ||
        !["id", "date", "start", "end", "content", "note"].every((key) => typeof record[key] === "string")) fail();
  }
  for (const [date, ids] of Object.entries(value.plans)) {
    if (validDate(date) && (!Array.isArray(ids) || ids.some((id) => typeof id !== "string"))) fail();
  }
  return value;
}

// 旧版允许编辑系统项，却会原样保留新版本的标记。只移除失效的标记，保留用户修改。
function reconcileMiscRoles(value) {
  if (value?.schemaVersion !== 3 || !Array.isArray(value.nodes)) return value;
  const marked = new Set();
  const nodes = value.nodes.map(node => {
    if (node?.kind !== "task" || node.systemRole !== "misc") return node;
    if (node.parentId !== null && node.name === MISC_TASK_NAME && node.taskType === "standing" &&
        !node.done && !node.archived && !marked.has(node.parentId)) {
      marked.add(node.parentId);
      return node;
    }
    const { systemRole, ...ordinary } = node;
    return ordinary;
  });
  return { ...value, nodes };
}

// 兼容 V1.1.6 直接记到项目时按名称创建的「零碎工作」。
function inferMiscRoles(value) {
  const { nodes } = value;
  const byId = new Map(nodes.map(node => [node.id, node]));
  const marked = new Set(nodes.filter(node => node.systemRole === "misc").map(node => node.parentId));
  return { ...value, nodes: nodes.map(node => {
    if (node.kind !== "task" || node.systemRole != null || byId.get(node.parentId)?.kind !== "project" ||
        marked.has(node.parentId) || node.name !== MISC_TASK_NAME ||
        node.taskType !== "standing" || node.archived || node.done || node.booking != null) return node;
    marked.add(node.parentId);
    return { ...node, systemRole: "misc" };
  }) };
}

function normalizeV3(value, invalidBookings = []) {
  const { nodes, records, plans } = validateV3(reconcileMiscRoles(value));
  const normalizedNodes = nodes.map((node) => {
    const { priority, deadline, ...normalized } = node;
    if (normalized.taskType === "schedule") {
      const { date, start, end } = node.booking ?? {};
      const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
      if (!validDate(date) || typeof start !== "string" || typeof end !== "string" ||
          !time.test(start) || !time.test(end) || start >= end) {
        invalidBookings.push(node.name);
        for (const key of ["taskType", "booking", "originalBooking", "bookingId"]) delete normalized[key];
      }
    }
    if (node.kind === "task" && !node.fixed && (!normalized.taskType || normalized.taskType === "todo")) {
      if (["high", "medium", "low"].includes(priority)) normalized.priority = priority;
      if (validDate(deadline)) normalized.deadline = deadline;
    }
    return normalized;
  });
  const taskIds = new Set(normalizedNodes.filter(node => node.kind === "task" && !node.fixed && !node.systemRole)
    .map(node => node.id));
  const normalizedPlans = Object.fromEntries(Object.entries(plans)
    .filter(([date]) => validDate(date))
    .map(([date, ids]) => [date, [...new Set(ids)].filter((id) => taskIds.has(id))]));
  return normalizeRecordIds({ schemaVersion: 3, nodes: normalizedNodes, records: records.map(({ endNextDay, ...record }) =>
    endNextDay === true ? { ...record, endNextDay } : record), plans: normalizedPlans });
}

function migrateV1ToV3(v1) {
  if (!Array.isArray(v1?.workTypes) || !Array.isArray(v1.workItems) || !Array.isArray(v1.records) ||
      v1.workTypes.some((name) => typeof name !== "string")) throw new Error("旧版数据格式异常");
  const nodes = [];
  const directions = new Map();
  const tasks = new Map();
  function add(kind, parentId, name, extra) {
    const id = `${kind}-v1-${nodes.length}`;
    nodes.push({ id, kind, parentId, name, order: nodes.length, createdAt: TEMP_TASK.createdAt, ...extra });
    return id;
  }
  function direction(name) {
    if (!directions.has(name)) directions.set(name, add("direction", null, name));
    return directions.get(name);
  }
  v1.workTypes.forEach(direction);
  for (const item of v1.workItems) {
    const parentId = direction(item.defaultType || "未指定方向");
    const projectId = add("project", parentId, item.name, {
      description: item.description, archived: item.archived,
    });
    tasks.set(item.id, add("task", projectId, MISC_TASK_NAME, { taskType: "standing" }));
  }
  const records = v1.records.map(({ id, date, start, end, workItemId, content, note = "" }) =>
    ({ id, date, start, end, taskId: (workItemId ? tasks.get(workItemId) : undefined) ?? TEMP_TASK.id, content, note }));
  nodes.push({ ...TEMP_TASK, order: nodes.length });
  return normalizeV3(inferMiscRoles({ schemaVersion: 3, nodes, records, plans: {} }));
}

function migrateV2ToV3(value) {
  const upgraded = { ...value, schemaVersion: 3 };
  return inferMiscRoles(validateV3(reconcileMiscRoles(upgraded)));
}

module.exports = { TEMP_TASK, migrateV1ToV3, normalizeV3, validateV3, migrateV2ToV3 };
