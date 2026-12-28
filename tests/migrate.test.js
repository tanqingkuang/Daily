const assert = require("node:assert/strict");
const { migrateV1, migrateV2, migrateV3, normalizeState } = require("../migrate");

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
const result = migrateV1(legacy);
assert.deepEqual(legacy, snapshot);
assert.deepEqual(result, migrateV1(legacy));
assert.deepEqual(result, normalizeState(result));
const reviewed = structuredClone(result);
const review = { aim: "初衷", gain: "", done: false, marks: [["record:r1", ["n"]], ["record:r2", []]] };
reviewed.growth.nodes.push({ id: "n", title: "结果", type: "结果", body: "", tags: [], projectId: null, formed: "" });
reviewed.nodes.find(n => n.kind === "project").review = review;
assert.deepEqual(normalizeState(reviewed), reviewed);
reviewed.growth.nodes.length = 0;
assert.throws(() => normalizeState(reviewed), /项目复盘/);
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
  return normalizeState({ ...result, nodes: result.nodes.map((node) =>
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
assert.deepEqual(normalizeState({ ...result, nodes: [...result.nodes, floating] }).nodes.at(-1), floating);
const fixed = result.nodes.find((node) => node.fixed);
assert.deepEqual(normalizeTask(fixed.id, attributes), fixed);
assert.equal(result.records.length, legacy.records.length);
for (const [index, { type, workItemId, ...record }] of legacy.records.entries()) {
  assert.deepEqual(result.records[index], { ...record, taskId: index ? "task-temp" : assigned.id });
}
assert.throws(() => normalizeState({ ...result, schemaVersion: 5 }), /来自更新的版本/);
assert.throws(() => normalizeState({ ...result, nodes: result.nodes.filter((node) => !node.fixed) }), /格式异常/);
assert.throws(() => normalizeState({ ...result,
  records: [{ ...result.records[0], taskId: projects[0].id }],
}), /格式异常/);
const planned = normalizeState({ ...result, nodes: [...result.nodes, floating], plans: {
  "2026-12-17": [floating.id, floating.id, misc.id, "missing", projects[0].id, fixed.id],
  "2026-02-30": [assigned.id],
  "2026-2-03": [assigned.id],
  "2026-12-18": [],
} });
assert.deepEqual(planned.plans, { "2026-12-17": [floating.id], "2026-12-18": [] });
assert.deepEqual(normalizeState(planned), planned);
const oldVersion = { ...result, nodes: result.nodes.map(({ systemRole, ...node }) => node) };
assert.deepEqual(normalizeState(oldVersion), oldVersion);
const named = { ...misc, id: "custom" };
delete named.systemRole;
assert.deepEqual(normalizeState({ ...oldVersion, nodes: [...oldVersion.nodes, named] }).nodes.at(-1), named);
const projectId = misc.parentId;
const legacyMisc = { ...named, id: "task-mjabc-004" };
const legacyTodo = { ...named, id: "task-mjabc-003", taskType: "todo" };
const legacyRecord = { ...result.records[0], taskId: legacyMisc.id };
const upgraded = migrateV2({ ...result, schemaVersion: 2,
  nodes: result.nodes.filter(node => node.id !== misc.id).concat(legacyTodo, legacyMisc, named),
  records: [legacyRecord],
});
assert.equal(upgraded.nodes.find(node => node.id === legacyMisc.id).systemRole, "misc");
assert.deepEqual(upgraded.nodes.find(node => node.id === legacyTodo.id), legacyTodo);
assert.deepEqual(upgraded.nodes.at(-1), named);
assert.deepEqual(upgraded.records, [legacyRecord]);
assert.equal(require("../core/work").create(normalizeState(upgraded)).projectMiscTask(projectId).id, legacyMisc.id);
for (const plans of [[], { "2026-12-17": "task" }, { "2026-12-17": [1] }]) {
  assert.throws(() => normalizeState({ ...result, plans }), /格式异常/);
}
const invalidBookings = [];
const booking = { date: "2026-12-19", start: "09:00", end: "10:00" };
const schedule = { taskType: "schedule", booking, bookingId: "test", originalBooking: booking };
for (const changes of [{ archived: true }, { parentId: null }, { name: "例会" }, schedule,
  { taskType: "todo", done: true, ...attributes }]) {
  const updated = { ...misc, ...changes };
  const input = { ...result, nodes: result.nodes.map(node => node.id === misc.id ? updated : node) };
  const restored = normalizeState(input);
  const { systemRole, ...expected } = updated;
  assert.deepEqual(restored.nodes.find(node => node.id === misc.id), expected);
  assert.deepEqual(restored.records, result.records);
  assert.deepEqual(normalizeState(restored), restored);
}
const custom = { ...assigned, ...schedule, id: "custom", name: "未分类" };
const isolated = { ...result, records: [], nodes: result.nodes.filter(n => n.id !== misc.id).concat(custom) };
assert.deepEqual(normalizeState(isolated).nodes.at(-1), custom);
const schedules = [booking, { ...booking, end: "09:00" }, { ...booking, date: "2026-02-30" },
  { ...booking, start: "9:00" }, { date: booking.date, start: booking.start }, undefined]
  .map((value, index) => ({ ...assigned, id: `schedule-${index}`, name: `日程 ${index}`,
    taskType: "schedule", booking: value, bookingId: "appointment", originalBooking: booking }));
const repaired = normalizeState({ ...result, nodes: [...result.nodes, ...schedules] }, invalidBookings);
assert.deepEqual(invalidBookings, schedules.slice(1).map((node) => node.name));
assert.deepEqual(repaired.nodes.at(-6), schedules[0]);
for (const node of repaired.nodes.slice(-5)) {
  for (const key of ["taskType", "booking", "originalBooking", "bookingId"]) assert(!(key in node));
}
assert.deepEqual(repaired.records, result.records);
for (const endNextDay of [true, false, "true", 1, null]) {
  const record = { ...result.records[0], start: "22:00", end: "01:30", endNextDay };
  const normalize = () => normalizeState({ ...result, records: [record] }).records[0];
  if (typeof endNextDay === "boolean") {
    const normalized = normalize();
    assert.equal(normalized.endNextDay, endNextDay || undefined);
    assert.equal("endNextDay" in normalized, endNextDay);
  } else {
    assert.throws(normalize, /格式异常/);
  }
}
console.log("迁移单元测试通过");

assert.equal(result.schemaVersion, 4);
assert.deepEqual(result.growth, { nodes: [], edges: [] });
const { growth: _growth, ...withoutGrowth } = result;
const v2 = { ...withoutGrowth, schemaVersion: 2, plans: { "2026-12-21": ["unknown", "unknown"] } };
assert.deepEqual(migrateV2(v2), { ...v2, schemaVersion: 4, growth: { nodes: [], edges: [] } });
assert.equal(v2.schemaVersion, 2);

const nested = structuredClone(result);
let parentId = projects[0].id;
for (let level = 2; level <= 4; level++) {
  const id = "nested-" + level;
  nested.nodes.push({ ...projects[0], id, parentId, archived: false });
  parentId = id;
}
assert.doesNotThrow(() => normalizeState(nested));
assert.throws(() => normalizeState({ ...nested, nodes: [...nested.nodes,
  { ...projects[0], id: "too-deep", parentId }] }), /格式异常/);
assert.throws(() => normalizeState({ ...nested, nodes: nested.nodes.map(node =>
  node.id === projects[0].id ? { ...node, parentId } : node) }), /格式异常/);
assert.throws(() => normalizeState({ ...nested, nodes: [...nested.nodes,
  { ...misc, id: "misplaced", systemRole: undefined, parentId: directions[0].id }] }), /格式异常/);

// v3 → v4：节点搬出项目，内容、关联和忽略都不丢，其余数据原样保留。
const project = (id, nodes, marks) => ({ ...projects[0], id, archived: false,
  review: { aim: "初衷" + id, gain: "", done: true, nodes, marks } });
const growthNode = (id, type, title, tags = "") => ({ id, type, title, body: title + "的描述", tags });
const v3 = { ...withoutGrowth, schemaVersion: 3, plans: { "2026-12-21": ["unknown"] }, nodes: [...result.nodes,
  project("a", [growthNode("n", "结果", "甲", "验证， 方法、验证,"), growthNode("q", "问题", "乙")],
    [["record:r1", "n"], ["record:r2", null], ["task:x", "q"]]),
  project("b", [growthNode("n", "结果", "丙"), growthNode("n-2", "问题", "丁")],
    [["record:r1", "n"], ["record:r2", "n-2"]]),
] };
const before = structuredClone(v3);
const v4 = migrateV3(v3);
assert.deepEqual(v3, before);
assert.deepEqual(migrateV3(v3), v4);
assert.equal(v4.schemaVersion, 4);
assert.deepEqual(v4.records, v3.records);
assert.deepEqual(v4.plans, v3.plans);
assert.deepEqual(v4.growth, { edges: [], nodes: [
  { id: "n", type: "结果", title: "甲", body: "甲的描述", tags: ["验证", "方法"], projectId: "a", formed: "" },
  { id: "q", type: "问题", title: "乙", body: "乙的描述", tags: [], projectId: "a", formed: "", solved: false },
  { id: "n-3", type: "结果", title: "丙", body: "丙的描述", tags: [], projectId: "b", formed: "" },
  { id: "n-2", type: "问题", title: "丁", body: "丁的描述", tags: [], projectId: "b", formed: "", solved: false },
] });
const reviewOf = id => v4.nodes.find(node => node.id === id).review;
assert.deepEqual(reviewOf("a"), { aim: "初衷a", gain: "", done: true,
  marks: [["record:r1", ["n"]], ["record:r2", []], ["task:x", ["q"]]] });
assert.deepEqual(reviewOf("b").marks, [["record:r1", ["n-3"]], ["record:r2", ["n-2"]]]);
assert.deepEqual(v4.nodes.slice(0, -2), v3.nodes.slice(0, -2));
assert.deepEqual(normalizeState(normalizeState(v4)), normalizeState(v4));
assert.deepEqual(normalizeState(v4).growth, v4.growth);
assert.throws(() => normalizeState(v3), /格式异常/);
assert.throws(() => migrateV3({ ...v3, nodes: [...v3.nodes, project("c", [], [["record:r1", "没有"]])] }), /项目复盘/);

// 关系的界面以后才做，但存法和校验这次定下。
const [g1, g2] = v4.growth.nodes;
const withGrowth = growth => normalizeState({ ...v4, growth: { ...v4.growth, ...growth } });
const edge = { type: "演进", from: "n", to: "q", why: "条件变了", extra: 1 };
assert.deepEqual(withGrowth({ edges: [edge] }).growth.edges, [edge]);
for (const broken of [{ ...edge, to: "n" }, { ...edge, to: "没有" }, { ...edge, type: "依赖" }, { ...edge, why: null }]) {
  assert.throws(() => withGrowth({ edges: [broken] }), /成长节点/);
}
for (const change of [{ title: " " }, { id: "q" }, { tags: "标签" }, { formed: "去年" }, { projectId: "没有" },
  { solved: true }, { type: "认识" }, { mainId: "没有" }]) {
  assert.throws(() => withGrowth({ nodes: [{ ...g1, ...change }, ...v4.growth.nodes.slice(1)] }), /成长节点/, JSON.stringify(change));
}
for (const formed of ["", "2026", "2026Q4"]) {
  assert.equal(withGrowth({ nodes: [{ ...g1, formed, mainId: "q" }, ...v4.growth.nodes.slice(1)] }).growth.nodes[0].formed, formed);
}
const { solved: _solved, ...unsolved } = g2;
assert.throws(() => withGrowth({ nodes: [g1, unsolved, ...v4.growth.nodes.slice(2)] }), /成长节点/);
