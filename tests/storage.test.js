const { test } = require("node:test");
const assert = require("node:assert/strict");
const { create, seedState } = require("../core/storage");

async function partitionFixture(t) {
  const fs = require("node:fs/promises");
  const dir = await fs.mkdtemp(require("path").join(require("os").tmpdir(),"daily-split-"));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const {createPartitions} = require("../core/partitions");
  const disk = createPartitions(dir);
  const record = (id,date) => ({id,date,taskId:"task-temp",start:"09:00",end:"10:00",note:"",content:id});
  const data = {...seedState,records:[record("a","2026-04-01"),record("b","2026-03-31")]};
  await disk.write(data);
  return {fs,dir,disk,data,createPartitions};
}

test("升级检视：V1 缺省说明与归档标志可拆分重读",async t=>{
  const {dir,createPartitions}=await partitionFixture(t);
  const old=require("../migrate").migrateV1({workTypes:[],workItems:[{id:"a",name:"A"}],records:[]});
  const disk=createPartitions(dir+"/legacy");
  await disk.write(old);
  assert.deepEqual(await disk.read(),JSON.parse(JSON.stringify(old)));
});

test("升级检视：损坏的恢复内容不得覆盖分片或丢弃日志",async t=>{
  const {dir,fs,disk}=await partitionFixture(t);
  const base=await fs.readFile(dir+"/manifest.json","utf8");
  const current=await fs.readFile(dir+"/work-tree.json","utf8");
  const previous=JSON.parse(base);
  const hash=previous.hashes["work-tree.json"];
  previous.hashes["work-tree.json"]=require("node:crypto").createHash("sha256").update(current+" ").digest("hex");
  const original=JSON.stringify(previous);
  await fs.writeFile(dir+"/manifest.json",original);
  const pending=JSON.stringify({base:original,next:base,changes:[["work-tree.json","{}",hash]]});
  await fs.writeFile(dir+"/.pending.json",pending);
  await assert.rejects(disk.read);
  assert.equal(await fs.readFile(dir+"/work-tree.json","utf8"),current);
  assert.equal(await fs.readFile(dir+"/.pending.json","utf8"),pending);
});

test("分片：跨季移动、撤销和重做保留原有顺序，复盘写入不触碰工作文件",async t=>{
  const {fs,dir,disk,data} = await partitionFixture(t);
  const tree = dir+"/work-tree.json";
  const initial = (await fs.stat(tree)).ino;
  const store = require("../core/state-store").createStore({
    history:require("../core/history").createHistory(),read:disk.read,write:disk.write
  });
  assert.deepEqual(await disk.read(),data);
  const records = data.records.map(r=>({...r,date:"2026-04-02"}));
  await store.save(data,{records},"跨季");
  assert.deepEqual((await disk.read()).records,records);
  await store.move("undo");
  assert.deepEqual(await disk.read(),data);
  await store.move("redo");
  const quarter = dir+"/Records/2026-Q2.json";
  const before = (await fs.stat(quarter)).ino;
  const growth = {nodes:[{id:"a",type:"结果",title:"试验",body:"",projectId:null,tags:[],formed:""}],edges:[]};
  await store.save(await disk.read(),{growth},"复盘");
  assert.equal((await fs.stat(quarter)).ino,before);
  assert.equal((await fs.stat(tree)).ino,initial);
  assert.deepEqual(JSON.parse(await fs.readFile(dir+"/review.json")).growth,growth);
});

test("分片：云盘先同步了新增季度但清单未到时拒绝加载",async t=>{
  const {fs,dir,disk} = await partitionFixture(t);
  await fs.writeFile(dir+"/Records/2026-Q3.json",'{"records":[]}');
  await assert.rejects(disk.read,/同步/);
});

test("分片：缺少季度时拒绝读写，不能以空数据覆盖",async t=>{
  const {fs,dir,disk,data} = await partitionFixture(t);
  await fs.unlink(dir+"/Records/2026-Q1.json");
  await assert.rejects(disk.read);
  await assert.rejects(disk.write(data,async()=>{}));
});

test("分片：进程意外退出后重开恢复上次完整数据",async t=>{
  const {dir,fs,data,createPartitions} = await partitionFixture(t);
  const script = `
    const {createPartitions} = require("./core/partitions");
    const fs = require("node:fs/promises");
    const disk = createPartitions(process.argv[1],async(from,to)=>{
      await fs.rename(from,to);
      process.exit(42);
    });
    disk.read().then(state=>disk.write({...state,plans:{"2026-01-01":[]},records:[]},async()=>{}));
  `;
  assert.equal(require("node:child_process").spawnSync(process.execPath,["-e",script,dir]).status,42);
  assert.deepEqual(await createPartitions(dir).read(),data);
  assert.ok(!(await fs.readdir(dir)).includes(".pending.json"));
});

test("分片：多文件写入中断后恢复原有版本",async t=>{
  const {dir,disk,data,createPartitions} = await partitionFixture(t);
  let n=0;
  const broken=createPartitions(dir,async (from,to)=>{
    if (++n===2) throw Error("中断");
    await require("fs/promises").rename(from,to);
  });
  await assert.rejects(broken.write({...data,plans:{"2026-01-01":[]},records:[]},async()=>{}));
  assert.deepEqual(await disk.read(),data);
});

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

test("复盘检视：写入复盘不能顺带规范化工作文件",async t=>{
  const {fs,dir,disk,data}=await partitionFixture(t);
  await disk.write({...data,plans:{"2026-01-01":["task-temp"]}},()=>{},data);
  const before=await fs.readFile(dir+"/work-tree.json","utf8");
  const state=await disk.read();
  const growth={nodes:[{id:"x",title:"结果",body:"",type:"结果",projectId:null,tags:[],formed:""}],edges:[]};
  await disk.write({...state,growth},()=>{},state);
  assert.equal(await fs.readFile(dir+"/work-tree.json","utf8"),before);
  assert.deepEqual((await disk.read()).growth,growth);
});
