const { test } = require("node:test");
const assert = require("node:assert/strict");
const { create, seedState } = require("../core/storage");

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
  const store = create({ dailyWorkStorage: { loadState: async () => ({ schemaVersion: 4 }) } });
  await assert.rejects(store.load(), /更新的版本/);
});

test("浏览器提示在桌面应用中升级 v1 和 v2 数据", async () => {
  for (const schemaVersion of [1, 2]) {
    const store = create({ location: { protocol: "file:" }, localStorage: {
      getItem: () => JSON.stringify({ ...seedState, schemaVersion }),
    } });
    await assert.rejects(store.load(), /请在桌面应用中升级旧版数据/);
  }
});
