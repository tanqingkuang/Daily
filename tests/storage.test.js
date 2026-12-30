const { test } = require("node:test");
const assert = require("node:assert/strict");
const { create, seedState } = require("../core/storage");

test("回退保护：服务读取错误不降级到本地，恢复后可重试", async () => {
  let disk = seedState, offline = false;
  const store = create({ location: { protocol:"http:" }, localStorage: { getItem: () => null },
    fetch: async (_, options) => {
      if (options.body) disk = JSON.parse(options.body);
      return { ok: !offline, status: offline ? 500 : 200, json: async () => disk };
    } });
  await store.save(await store.load(), { plans: { "2026-12-30": [] } });
  offline = true;
  await assert.rejects(store.move("undo"));
  assert.equal(store.mode, "server");
  offline = false;
  assert.deepEqual((await store.move("undo")).state.plans, seedState.plans);
});

test("全局历史：最多十步，空保存不截断重做，新变更截断，重启不保留", async () => {
  const { createHistory } = require("../core/history");
  let disk = structuredClone(seedState);
  const history = createHistory();
  const write = async next => { disk = next; };
  for (let n = 1; n <= 12; n++) {
    await history.commit(disk, { ...disk, records: [...disk.records, { id: String(n) }] }, "新增时间片", write);
  }
  for (let i = 0; i < 10; i++) await history.move("undo", disk, write);
  assert.equal(disk.records.length, 2);
  assert.equal(history.labels().undo, "");
  await history.commit(disk, structuredClone(disk), "空操作", write);
  await history.move("redo", disk, write);
  assert.equal(disk.records.length, 3);
  await history.commit(disk, { ...disk, plans: { today: ["task"] } }, "调整规划", write);
  assert.deepEqual(history.labels(), { undo: "调整规划", redo: "" });
  assert.equal(createHistory().labels().undo, "");
});

test("全局历史：批量记录、节点、规划和成长关系一步恢复，写失败可重试，外部修改后不回退", async () => {
  const history = require("../core/history").createHistory();
  const before = { ...seedState, nodes: [{ id: "a" }, { id: "b" }], plans: { day: ["b"] },
    records: [{ id: "1", taskId: "b" }, { id: "2", taskId: "b" }],
    growth: { nodes: [{ id: "x" }, { id: "y" }], edges: [{ from: "x", to: "y" }] } };
  const after = { ...before, nodes: [{ id: "a" }], plans: {}, growth: { nodes: [{ id: "x" }], edges: [] },
    records: before.records.map(r => ({ ...r, taskId: "a" })) };
  let disk = before;
  const fail = async () => { throw Error("只读"); };
  const write = async next => { disk = next; };
  await assert.rejects(history.commit(disk, after, "合并", fail), /只读/);
  assert.equal(history.labels().undo, "");
  await history.commit(disk, after, "合并", write);
  await assert.rejects(history.move("undo", disk, fail), /只读/);
  assert.equal(history.labels().undo, "合并");
  await history.move("undo", disk, write);
  assert.deepEqual(disk, before);
  await assert.rejects(history.move("redo", disk, fail), /只读/);
  await history.move("redo", disk, write);
  assert.deepEqual(disk, after);
  disk = { ...disk, plans: { other: ["a"] } };
  assert.equal((await history.move("undo", disk, write)).external, true);
  assert.deepEqual(disk.plans, { other: ["a"] });
  assert.deepEqual(history.labels(), { undo: "", redo: "" });
});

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
