const assert = require("node:assert/strict");
const { migrateV1ToV2, normalizeV2 } = require("../migrate");

const first = { id: "r1", date: "2026-12-17", start: "09:00", end: "10:15",
  workItemId: "p1", type: "甲", content: "原样保留\n", note: "注" };
const second = { ...first, id: "r2", workItemId: "missing" };
const legacy = {
  workTypes: ["甲", "乙"],
  workItems: [
    { id: "p1", defaultType: "补建", name: "同名", description: "描述", archived: true },
    { id: "p2", defaultType: "甲", name: "同名" },
  ],
  records: [first, second],
};
const snapshot = structuredClone(legacy);
const result = migrateV1ToV2(legacy);
assert.deepEqual(legacy, snapshot);
assert.deepEqual(result, migrateV1ToV2(legacy));
assert.deepEqual(result, normalizeV2(result));
assert.deepEqual(result.plans, {});
const directions = result.nodes.filter((node) => node.kind === "direction");
assert.deepEqual(directions.map((node) => node.name), ["甲", "乙", "补建"]);
const projects = result.nodes.filter((node) => node.kind === "project");
assert.equal(projects.length, 2);
assert.equal(projects[0].parentId, directions[2].id);
assert.equal(projects[0].description, "描述");
assert.equal(projects[0].archived, true);
for (const project of projects) {
  const children = result.nodes.filter((node) => node.parentId === project.id);
  assert.deepEqual(children.map((node) => [node.kind, node.name]), [["task", "零碎工作"]]);
}
const misc = result.nodes.find((node) => node.parentId === projects[0].id);
assert.equal(misc.taskType, "standing");
assert.equal(misc.systemRole, "misc");
const { taskType: _miscType, systemRole: _role, ...assigned } = { ...misc, name: "普通任务" };
const attributes = { priority: "high", deadline: "2026-12-20" };
function normalizeTask(id, fields) {
  return normalizeV2({ ...result, nodes: result.nodes.map((node) =>
    node.id === id ? { ...(id === assigned.id ? assigned : node), ...fields } : node) }).nodes.find((node) => node.id === id);
}
assert.deepEqual(normalizeTask(assigned.id, attributes), { ...assigned, ...attributes });
assert.deepEqual(normalizeTask(assigned.id, { priority: "urgent", deadline: "2026-2-20" }), assigned);
assert.deepEqual(normalizeTask(assigned.id, { deadline: "2026-02-30" }), assigned);
assert.deepEqual(normalizeTask(assigned.id, { name: "未分类", ...attributes, done: true }),
  { ...assigned, name: "未分类", ...attributes, done: true });
for (const node of [directions[0], projects[0]]) {
  assert.deepEqual(normalizeTask(node.id, { name: "未分类" }), { ...node, name: "未分类" });
}
const floating = { ...assigned, id: "floating", parentId: null, name: "未分类" };
assert.deepEqual(normalizeV2({ ...result, nodes: [...result.nodes, floating] }).nodes.at(-1), floating);
const fixed = result.nodes.find((node) => node.fixed);
assert.deepEqual(normalizeTask(fixed.id, attributes), fixed);
assert.equal(result.records.length, legacy.records.length);
for (const [index, { type, workItemId, ...record }] of legacy.records.entries()) {
  assert.deepEqual(result.records[index], { ...record, taskId: index ? "task-temp" : assigned.id });
}
assert.throws(() => normalizeV2({ ...result, schemaVersion: 3 }), /来自更新的版本/);
assert.throws(() => normalizeV2({ ...result, nodes: result.nodes.filter((node) => !node.fixed) }), /格式异常/);
assert.throws(() => normalizeV2({ ...result,
  records: [{ ...result.records[0], taskId: projects[0].id }],
}), /格式异常/);
const planned = normalizeV2({ ...result, nodes: [...result.nodes, floating], plans: {
  "2026-12-17": [floating.id, floating.id, misc.id, "missing", projects[0].id, fixed.id],
  "2026-02-30": [assigned.id],
  "2026-2-03": [assigned.id],
  "2026-12-18": [],
} });
assert.deepEqual(planned.plans, { "2026-12-17": [floating.id], "2026-12-18": [] });
assert.deepEqual(normalizeV2(planned), planned);
const oldVersion = { ...result, nodes: result.nodes.map(({ systemRole, ...node }) => node) };
assert.deepEqual(normalizeV2(oldVersion), result);
const named = { ...misc, id: "custom" };
delete named.systemRole;
assert.deepEqual(normalizeV2({ ...oldVersion, nodes: [...oldVersion.nodes, named] }).nodes.at(-1), named);
const projectId = misc.parentId;
const legacyMisc = { ...named, id: "task-mjabc-004" };
const legacyTodo = { ...named, id: "task-mjabc-003", taskType: "todo" };
const legacyRecord = { ...result.records[0], taskId: legacyMisc.id };
const normalized = normalizeV2({ ...result,
  nodes: result.nodes.filter(node => node.id !== misc.id).concat(legacyTodo, legacyMisc, named),
  records: [legacyRecord],
});
assert.equal(normalized.nodes.find(node => node.id === legacyMisc.id).systemRole, "misc");
assert.deepEqual(normalized.nodes.find(node => node.id === legacyTodo.id), legacyTodo);
assert.deepEqual(normalized.nodes.at(-1), named);
assert.deepEqual(normalized.records, [legacyRecord]);
assert.equal(require("../core/work").create(normalized).projectMiscTask(projectId).id, legacyMisc.id);
for (const plans of [[], { "2026-12-17": "task" }, { "2026-12-17": [1] }]) {
  assert.throws(() => normalizeV2({ ...result, plans }), /格式异常/);
}
const invalidBookings = [];
const booking = { date: "2026-12-19", start: "09:00", end: "10:00" };
const schedule = { taskType: "schedule", booking, bookingId: "test", originalBooking: booking };
for (const changes of [{ archived: true }, { parentId: null }, { name: "例会" }, schedule,
  { taskType: "todo", done: true, ...attributes }]) {
  const updated = { ...misc, ...changes };
  const input = { ...result, nodes: result.nodes.map(node => node.id === misc.id ? updated : node) };
  const restored = normalizeV2(input);
  const { systemRole, ...expected } = updated;
  assert.deepEqual(restored.nodes.find(node => node.id === misc.id), expected);
  assert.deepEqual(restored.records, result.records);
  assert.deepEqual(normalizeV2(restored), restored);
}
const custom = { ...assigned, ...schedule, id: "custom", name: "未分类" };
const isolated = { ...result, records: [], nodes: result.nodes.filter(n => n.id !== misc.id).concat(custom) };
assert.deepEqual(normalizeV2(isolated).nodes.at(-1), custom);
const schedules = [booking, { ...booking, end: "09:00" }, { ...booking, date: "2026-02-30" },
  { ...booking, start: "9:00" }, { date: booking.date, start: booking.start }, undefined]
  .map((value, index) => ({ ...assigned, id: `schedule-${index}`, name: `日程 ${index}`,
    taskType: "schedule", booking: value, bookingId: "appointment", originalBooking: booking }));
const repaired = normalizeV2({ ...result, nodes: [...result.nodes, ...schedules] }, invalidBookings);
assert.deepEqual(invalidBookings, schedules.slice(1).map((node) => node.name));
assert.deepEqual(repaired.nodes.at(-6), schedules[0]);
for (const node of repaired.nodes.slice(-5)) {
  for (const key of ["taskType", "booking", "originalBooking", "bookingId"]) assert(!(key in node));
}
assert.deepEqual(repaired.records, result.records);
for (const endNextDay of [true, false, "true", 1, null]) {
  const record = { ...result.records[0], start: "22:00", end: "01:30", endNextDay };
  const normalize = () => normalizeV2({ ...result, records: [record] }).records[0];
  if (typeof endNextDay === "boolean") {
    const normalized = normalize();
    assert.equal(normalized.endNextDay, endNextDay || undefined);
    assert.equal("endNextDay" in normalized, endNextDay);
  } else {
    assert.throws(normalize, /格式异常/);
  }
}
console.log("迁移单元测试通过");
