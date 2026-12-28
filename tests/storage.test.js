const { test } = require("node:test");
const assert = require("node:assert/strict");
const { create, seedState } = require("../core/storage");

test("旧记录重复 ID：同一份数据反复加载、编辑、合并及保存后身份稳定，兼容旧复合标记", async () => {
  const r = { id: "dup", taskId: "a", date: "2026-01-01", start: "12:00", end: "13:00", content: "甲", note: "" };
  const legacy = 'duplicate:' + JSON.stringify([r.id,r.taskId,r.date,r.start,r.end,false,r.content,r.note]) + ':1';
  let raw = JSON.stringify({ ...seedState, records: [r, r, { ...r, id: "dup-2" }],
    nodes: [{ kind: "project", review: { marks: [[legacy, ["node"]]] } }] });
  const store = create({ location: { protocol:"file:" }, localStorage: {
    getItem: () => raw, setItem: (_, value) => { raw = value; },
  } });
  const first = await store.load();
  assert.deepEqual(await store.load(), first);
  const ids = first.records.map(record => record.id);
  assert.equal(new Set(ids).size, 3);
  assert.equal(ids[0], "dup");
  assert.equal(ids[2], "dup-2");
  const records = first.records.map(record => ({ ...record, taskId: "merged", note: "合并来源" }));
  await store.save(first, { records });
  const after = await store.load();
  assert.deepEqual(after.records, records);
  assert.deepEqual(after.nodes[0].review.marks, [["record:" + ids[1], ["node"]]]);
});

test("跨项目重复 ID 按原项目恢复普通标记，父项目保留原来处理过的全部来源", () => {
  const project = (id, parentId) => ({ kind: "project", id, parentId, review: { marks: [["record:r",id]] } });
  const nodes = [project("root", "d"), project("p", "root"), project("q", "root"),
    { id: "a", parentId: "p" }, { id: "b", parentId: "q" }];
  const records = ["a","b"].map(taskId => ({ id: "r", taskId }));
  const { normalizeRecordIds } = require("../core/storage");
  const result = normalizeRecordIds({ nodes, records });
  const other = "record:" + result.records[1].id;
  assert.deepEqual(result.nodes[2].review.marks, [[other,"q"]]);
  assert.deepEqual(result.nodes[1].review.marks, [["record:r","p"]]);
  assert.deepEqual(result.nodes[0].review.marks, [["record:r","root"],[other,"root"]]);
  assert.deepEqual(normalizeRecordIds(result), result);
});

test("主窗口只修改规划，不覆盖小球刚写入的时间片", async () => {
  let saved = structuredClone(seedState);
  const store = create({ dailyWorkStorage: {
    loadState: async () => structuredClone(saved),
    saveState: async patch => { saved = { ...saved, ...patch }; },
  } });
  const before = await store.load();
  saved.records.push({ id: "mini", content: "电话沟通" });
  const plans = { "2024-12-31": [] };
  await store.save(before, { plans });
  assert.deepEqual(saved.plans, plans);
  assert.equal(saved.records[0].content, "电话沟通");
});

test("浏览器保存后重新打开，保留未改字段且各次新建互不影响", async () => {
  const files = new Map();
  const host = { location: { protocol: "file:" }, localStorage: {
    getItem: key => files.get(key),
    setItem: (key, value) => files.set(key, value),
  } };
  const store = create(host);
  const initial = await store.load();
  initial.records.push({ id: "one" });
  assert.equal((await store.load()).records.length, 0);
  await store.save(initial, { plans: { "2024-12-31": [] } });
  const reopened = await create(host).load();
  assert.deepEqual(reopened.records, [{ id: "one" }]);
  assert.deepEqual(reopened.plans, { "2024-12-31": [] });
});

test("本地服务拒绝写入时保留原状态，重试提交完整数据", async () => {
  let blocked = true;
  let saved;
  const store = create({ location: { protocol: "http:" }, fetch: async (_, options) => {
    if (options.method !== "PUT") return { ok: true, json: async () => structuredClone(seedState) };
    if (!blocked) saved = JSON.parse(options.body);
    return { ok: !blocked };
  } });
  const current = await store.load();
  const patch = { records: [{ id: "one" }] };
  await assert.rejects(store.save(current, patch));
  assert.deepEqual(current, seedState);
  blocked = false;
  await store.save(current, patch);
  assert.deepEqual(saved, { ...seedState, ...patch });
});

test("读取到更新版数据时明确拒绝，不回退到空白文件", async () => {
  const store = create({ dailyWorkStorage: { loadState: async () => ({ schemaVersion: 5 }) } });
  await assert.rejects(store.load(), /更新的版本/);
});

test("浏览器提示在桌面应用中升级旧版数据", async () => {
  for (const schemaVersion of [1, 2, 3]) {
    const store = create({ location: { protocol: "file:" }, localStorage: {
      getItem: () => JSON.stringify({ ...seedState, schemaVersion }),
    } });
    await assert.rejects(store.load(), /请在桌面应用中升级旧版数据/);
  }
});
