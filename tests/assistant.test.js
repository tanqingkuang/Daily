const test = require("node:test");
const assert = require("node:assert/strict");
const { apply } = require("../core/review-actions");
const sample = () => ({
  schemaVersion:4, plans:[], growth:{nodes:[],edges:[]},
  nodes:[{kind:"direction",id:"d",name:"方向"},{kind:"project",id:"p",parentId:"d",name:"项目"},
    {kind:"task",id:"t",name:"设计",parentId:"p"}],
  records:[{id:"r",taskId:"t",date:"2026-01-01",start:"10:00",end:"11:00",content:"测试"}]
});
const create = {op:"create",id:"a",type:"问题",title:"原因？",projectId:"p"};
const mark = {op:"mark",projectId:"p",keys:["task:t"],ids:["a"]};
test("批量关联仅覆盖当前时间片，删除节点恢复待处理",()=>{
  const state = sample();
  const next = apply(state,[create, mark]);
  assert.deepEqual(next.nodes[1].review.marks,[["record:r",["a"]]]);
  assert.deepEqual(state,sample());
  assert.deepEqual(apply(next,[{op:"remove",id:"a"}]).nodes[1].review.marks,[]);
});
test("非法操作、越权字段、循环关系拒绝整批",()=>{
  const state = sample();
  const link = {op:"link",type:"演进",from:"a",to:"b"};
  for(const invalid of [{op:"record"},{...mark,keys:["record:missing"]},{...create,id:"x",records:[]},
    {...link,from:"b",to:"a"}]) {
    assert.throws(()=>apply(state,[create,{...create,id:"b"},link,invalid]));
    assert.deepEqual(state,sample());
  }
});

const {query} = require("../core/review-query");
test("按需检索项目、日期和节点，不在概览暴露原文",()=>{
  const state = apply(sample(),[create,mark]);
  assert.equal(query(state,{view:"overview"}).rows,undefined);
  assert.equal(query(state,{view:"records",projectId:"p",query:"测试"}).rows[0].minutes,60);
  assert.equal(query(state,{view:"marks",nodeId:"a"}).total,1);
  assert.equal(query(state,{view:"daily",start:"2026-02-01"}).total,0);
  assert.deepEqual(query(state,{view:"projects"}).rows[0].records,[1,1]);
});

test("MCP 仅接受本机授权客户端，可协商并按需读取",async t=>{
  const {listen} = require("../core/review-mcp");
  const {Client} = require("@modelcontextprotocol/sdk/client/index.js");
  const {StreamableHTTPClientTransport} = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const service = await listen({token:"secret",version:"1",read:f=>query(sample(),f)});
  t.after(()=>service.close());
  const headers = {Authorization:"Bearer secret"};
  assert.equal((await fetch(service.url)).status,403);
  assert.equal((await fetch(service.url,{headers:{...headers,Origin:"https://example.org"}})).status,403);
  const client = new Client({name:"test",version:"1"});
  await client.connect(new StreamableHTTPClientTransport(new URL(service.url),{requestInit:{headers}}));
  t.after(()=>client.close());
  assert.deepEqual((await client.listTools()).tools.map(t=>t.name),["daily_read"]);
  const result = await client.callTool({name:"daily_read",arguments:{view:"overview"}});
  assert.equal(JSON.parse(result.content[0].text).counts.records,1);
});

const fs = require("node:fs/promises");
const path = require("node:path");
async function setup(t) {
  const directory = await fs.mkdtemp(path.join(require("node:os").tmpdir(),"review-"));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const box = {state:sample(),dirty:false};
  const tx = require("../core/review-transactions").transactions({
    directory,current:()=>box.state,dirty:()=>box.check ? box.check() : box.dirty,refresh:()=>{},
    store:{save:async(state,changes)=>{if(box.fail) throw Error('blocked');box.state={...state,...changes};}}
  });
  const write = async(actions,revision)=>tx.write({actions,summary:"测试",revision:revision??(await tx.list()).revision});
  return {box,write,tx,directory};
}
test("拒绝草稿、过期写入及备份失败，不修改业务数据",async t=>{
  const {box,write,tx,directory} = await setup(t);
  box.dirty = true;
  await assert.rejects(write([create]),/保存/);
  box.dirty = false;
  await assert.rejects(write([create],"old"),/变化/);
  const {revision} = await tx.list();
  await fs.rmdir(directory);
  await fs.writeFile(directory,"blocked");
  await assert.rejects(write([create],revision));
  assert.deepEqual(box.state,sample());
});
test("保留最近 20 份，恢复最早一份前再次备份，不还原时间片",async t=>{
  const {box,write,tx} = await setup(t);
  await write([create]);
  for(let i=1;i<=20;i++) await write([{op:"update",id:"a",title:String(i)}]);
  const {backups,revision} = await tx.list();
  assert.equal(backups.length,20);
  box.state.records[0].content = "后补";
  await assert.rejects(tx.restore(backups.at(-1).id,revision));
  await tx.restore(backups.at(-1).id,(await tx.list()).revision);
  assert.equal(box.state.growth.nodes[0].title,create.title);
  assert.equal(box.state.records[0].content,"后补");
  const list = await tx.list();
  assert.equal(list.backups.length,20);
  await tx.restore(list.backups[0].id,list.revision);
  assert.equal(box.state.growth.nodes[0].title,"20");
});

test("复盘检视：备份期间开始编辑必须阻止写入",async t=>{
  const {box,write}=await setup(t);
  let count=0;
  box.check=()=>++count>1;
  await assert.rejects(write([create]),/保存/);
  assert.deepEqual(box.state,sample());
});
test("复盘检视：失败写入不消耗备份配额",async t=>{
  const {box,write,tx}=await setup(t);
  box.fail=true;
  await assert.rejects(write([create]),/blocked/);
  assert.equal((await tx.list()).backups.length,0);
});
test("复盘检视：已完成项目删除唯一关联后重新打开",()=>{
  const state=apply(sample(),[create,mark,{op:"project",projectId:"p",done:true},{op:"remove",id:"a"}]);
  assert.equal(state.nodes[1].review.done,false);
});
test("复盘检视：原地移动不损失说明",()=>{
  const state=apply(sample(),[create,{...create,id:"b",type:"结果"},{op:"link",type:"组成",from:"a",to:"b",why:"原因"}]);
  assert.deepEqual(apply(state,[{op:"move",ids:["a"],parent:"b",destination:"b"}]),state);
});
test("复盘检视：计划含自动日程和用户明确留空的日期",()=>{
  const state=sample();
  state.plans={"2026-01-02":[]};
  Object.assign(state.nodes[2],{taskType:"schedule",booking:{date:"2026-01-01",start:"09:00",end:"10:00"}});
  assert.deepEqual(query(state,{view:"plans"}).rows.map(r=>r.ids),[["t"],[]]);
});

test("跨会话及开关保持地址和密钥，仅重置时旧密钥失效",async t=>{
  const {tx,directory}=await setup(t);
  const options={reviews:tx,workspace:"temp",file:path.join(directory,"device.json"),version:"1",enqueue:run=>run()};
  const fresh=()=>require("../core/assistant").assistant(options);
  const first=fresh();
  t.after(()=>first.stop());
  await first.init();
  assert.equal((await first.status()).enabled,false);
  await first.configure({enabled:true,preferences:"偏好"});
  const original=first.connection("codex");
  const {url,headers}=JSON.parse(first.connection("generic")).mcpServers.daily;
  assert.ok(original.includes(url) && original.includes(headers.Authorization));
  first.stop();
  const next=fresh();
  t.after(()=>next.stop());
  await next.init();
  assert.equal(next.connection("codex"),original);
  await next.configure({enabled:false,preferences:""});
  assert.throws(()=>next.connection("generic"));
  await next.configure({enabled:true,preferences:""});
  assert.equal(next.connection("codex"),original);
  await next.reset();
  assert.notEqual(next.connection("codex"),original);
  assert.equal((await fetch((await next.status()).url,{headers})).status,403);
});

test("组合、解除归属、解决问题和合并不丢材料",()=>{
  const project={op:"project",projectId:"p",aim:"目的",gain:"收获"};
  const parent={...create,id:"b",type:"结果"};
  const move={op:"move",ids:["a"],parent:null,destination:"b"};
  const state=apply(sample(),[create,mark,parent,project,move]);
  assert.throws(()=>apply(state,[{op:"update",id:"b",type:"问题"}]));
  const next=apply(state,[{...move,parent:"b",destination:null},{...create,id:"c"},
    {op:"merge",from:"a",to:"c"},{op:"update",id:"c",solved:true,tags:["验证"]}]);
  assert.equal(query(next,{view:"edges"}).total,0);
  assert.equal(query(next,{view:"nodes",tag:"验证"}).rows[0].solved,true);
  assert.deepEqual(query(next,{view:"marks"}).rows[0].ids,["c"]);
  assert.deepEqual(query(next,{view:"tags"}).rows,["验证"]);
});


const organizeBatch = [{op:"create",name:"技术研究",projectId:"p",taskType:"standing",recordIds:["r"]}];
function organize(state,actions) {
  return require("../core/organize").organize(state,actions);
}
test("整理只移动指定零碎时间片，保留原文、日期和总投入",()=>{
  const state=sample();
  state.nodes[2].systemRole="misc";
  state.records[0].note=" 原始备注 ";
  state.records.push({...state.records[0],id:"keep",start:"10:30",end:"11:30"});
  const next={...state,...organize(state,organizeBatch)};
  const task=next.nodes.at(-1);
  assert.equal(task.name,"技术研究");
  assert.equal(task.taskType,"standing");
  assert.deepEqual(next.records[0],{...state.records[0],taskId:task.id,taskType:"standing"});
  assert.deepEqual(next.records[1],state.records[1]);
  assert.deepEqual(query(next,{view:"daily"}).rows,query(state,{view:"daily"}).rows);
  assert.equal(state.nodes.length,3);
  assert.equal(state.records[0].taskId,"t");
});
test("整理不能修改事实、越权删除或重复归类",()=>{
  const state=sample();
  for(const invalid of [{content:"改写"},{end:"12:00"},{recordIds:["不存在"]},{recordIds:["r","r"]},{projectId:"d"}])
    assert.throws(()=>organize(state,[{...organizeBatch[0],...invalid}]));
  assert.throws(()=>organize(state,[...organizeBatch,{op:"assign",taskId:"t",recordIds:["r"]}]));
  assert.throws(()=>organize(state,[{op:"delete",id:"t"}]));
  assert.deepEqual(state,sample());
});
test("合并删除来源、去重计划，不向备注添加任何内容；恢复保留后补记录",()=>{
  const state=sample();
  state.plans={"2026-01-01":["t","b"]};
  state.records[0].note=" 保留 ";
  state.nodes.push({kind:"task",id:"b",parentId:null,name:"临时分析"});
  const next=organize(state,[{op:"move",id:"b",parentId:"p"},{op:"merge",from:"t",to:"b"}]);
  assert.equal(next.nodes.some(n=>n.id==="t"),false);
  assert.deepEqual(next.plans,{"2026-01-01":["b"]});
  assert.deepEqual(next.records[0],{...state.records[0],taskId:"b",taskType:"todo"});
  const {restoreWork,changesBetween}=require("../core/organize-backup");
  const delta=changesBetween(state,next);
  const extra={...next.records[0],id:"other"};
  const restored=restoreWork({...state,...next,records:[...next.records,extra]},delta);
  assert.deepEqual(restored.records,[state.records[0],extra]);
  assert.deepEqual(restored.plans,state.plans);
  assert.ok(restored.nodes.find(n=>n.id==="t"));
});
test("编辑、规划、完成、取消完成和归档共享界面规则",()=>{
  const state={...sample(),plans:{}};
  const next=organize(state,[{op:"update",id:"t",name:"整理",priority:"high",deadline:"2027-01-01"},
    {op:"plan",taskId:"t",date:"2026-01-01",include:true},{op:"complete",taskId:"t",done:true}]);
  assert.equal(next.nodes[2].done,true);
  assert.equal(next.nodes[2].priority,"high");
  assert.deepEqual(next.plans["2026-01-01"],["t"]);
  const more=organize(next,[{op:"complete",taskId:"t",done:false},{op:"archive",id:"p",archived:true}]);
  assert.equal(more.nodes[1].archived,true);
  assert.ok(!more.nodes[2].done);
});

test("AI 日程支持创建预约，不隐式生成时间片",()=>{
  const state=organize(sample(),[{op:"create",name:"评审",projectId:"p",taskType:"schedule",
    booking:{date:"2027-01-02",start:"09:00",end:"10:00"}}]);
  assert.throws(()=>organize(state,[{op:"complete",taskId:state.nodes.at(-1).id,done:true}]),/自动新增/);
});
test("撤回整理不能移除后续已有记录的工作项",()=>{
  const state=sample(),next={...state,...organize(state,organizeBatch)};
  const {changesBetween,restoreWork}=require("../core/organize-backup");
  const delta=changesBetween(state,next);
  next.records.push({...next.records[0],id:"later"});
  assert.throws(()=>restoreWork(next,delta),/已有其他/);
});

test("一键安装并更新 Codex 和 Skill，保留用户配置，重复执行不重复备份",async t=>{
  const {directory}=await setup(t);
  const config=path.join(directory,"config.toml"), skill=path.join(directory,"daily-review","SKILL.md");
  const before='# keep\n[mcp_servers.other]\nurl="https://example.org"\n[mcp_servers.daily]\nurl="http://127.0.0.1:1111/mcp" # old\nhttp_headers={Authorization="Bearer old"}\nenabled=true\n';
  await fs.writeFile(config,before);
  await fs.mkdir(path.dirname(skill));
  await fs.writeFile(skill,"old");
  const api=require("../core/codex-setup").setup({config,skill,source:__filename});
  const conn={url:"http://127.0.0.1:2222/mcp",token:"abc",
    previousId:require("../core/codex-setup").connectionId("http://127.0.0.1:1111/mcp","Bearer old")};
  await api.install(conn);
  const result=await fs.readFile(config,"utf8");
  assert.ok(result.startsWith(before.split("[mcp_servers.daily]")[0]));
  assert.match(result,/# old/);
  assert.match(result,/Bearer abc/);
  assert.equal(await fs.readFile(skill,"utf8"),await fs.readFile(__filename,"utf8"));
  assert.equal((await api.status(conn)).ready,true);
  const entries=await fs.readdir(directory);
  assert.ok(entries.some(n=>n.endsWith(".bak")));
  await api.install(conn);
  assert.deepEqual(await fs.readdir(directory),entries);
  assert.equal(await fs.readFile(config,"utf8"),result);
  await fs.writeFile(config,"[invalid");
  await assert.rejects(api.install(conn));
  assert.equal(await fs.readFile(config,"utf8"),"[invalid");
});

test("配置失败回滚两份文件，不接管同名服务",async t=>{
  const {directory}=await setup(t);
  const config=path.join(directory,"config.toml"), skill=path.join(directory,"SKILL.md");
  const api=require("../core/codex-setup").setup({config,skill,source:__filename});
  const conn={url:"http://127.0.0.1:3333/mcp",token:"abc"};
  await fs.writeFile(config,"[mcp_servers.daily]\ncommand='other'");
  await assert.rejects(api.install(conn),/同名/);
  await fs.writeFile(config,"# original");
  await fs.writeFile(skill,"old");
  await assert.rejects(api.install(conn,async()=>{throw Error("failed");}),/failed/);
  assert.equal(await fs.readFile(config,"utf8"),"# original");
  assert.equal(await fs.readFile(skill,"utf8"),"old");
});

test("更新 Codex 分表请求头，保留其他 header 与注释",async t=>{
  const {directory}=await setup(t);
  const config=path.join(directory,"config.toml"),skill=path.join(directory,"SKILL.md");
  await fs.writeFile(config,'[mcp_servers.daily]\n"url"="http://127.0.0.1:1111/mcp"\n[mcp_servers.daily.http_headers]\n"Authorization"="Bearer old" # keep\nX="x"\n');
  const api=require("../core/codex-setup").setup({config,skill,source:__filename});
  await api.install({url:"http://127.0.0.1:3333/mcp",token:"abc",
    previousId:require("../core/codex-setup").connectionId("http://127.0.0.1:1111/mcp","Bearer old")});
  assert.match(await fs.readFile(config,"utf8"),/Bearer abc" # keep\nX="x"/);
});

test("整理已结束工作：可改名、迁入迁出和合并，不重置完成时间或引入新规划",()=>{
  for(const status of [{done:true,completedAt:"2026-12-28T10:00:00Z"},{archived:true},{}]) {
    const state=sample();
    state.plans={"2027-01-01":["t"]};
    if (!status.done && !status.archived) state.nodes[1].archived=true;
    state.nodes.push({kind:"task",id:"closed",name:"旧项",parentId:"p",...status});
    const assigned=organize(state,[{op:"assign",recordIds:["r"],taskId:"closed"},
      {op:"update",id:"closed",name:"已整理"}]);
    assert.equal(assigned.records[0].taskId,"closed");
    assert.equal(assigned.nodes.at(-1).name,"已整理");
    assert.equal(assigned.nodes.at(-1).completedAt,status.completedAt);
    assert.equal(assigned.nodes.at(-1).done,status.done);
    assert.equal(assigned.nodes.at(-1).archived,status.archived);
    assert.deepEqual(assigned.plans,state.plans);
    const back=organize({...state,...assigned},[{op:"assign",recordIds:["r"],taskId:"t"}]);
    assert.equal(back.records[0].taskId,"t");
    const merged=organize(state,[{op:"merge",from:"t",to:"closed"}]);
    assert.equal(merged.records[0].taskId,"closed");
    assert.deepEqual(merged.nodes.at(-1),state.nodes.at(-1));
    assert.deepEqual(merged.plans["2027-01-01"],[]);
    assert.throws(()=>organize(state,[{op:"plan",date:"2027-01-01",taskId:"closed",include:true}]));
  }
});
test("允许移动已有工作项到归档项目，不允许在归档项目新增工作项",()=>{
  const state=sample();
  state.nodes.push({kind:"project",name:"旧项目",id:"old",parentId:"d",archived:true});
  const moved=organize(state,[{op:"move",id:"t",parentId:"old"}]);
  assert.equal(moved.nodes[2].parentId,"old");
  assert.throws(()=>organize(state,[{op:"create",name:"新任务",projectId:"old"}]));
});

test("删除项目：迁出最后一条时间片后可连同系统零碎工作删除", () => {
  const state = sample();
  Object.assign(state.nodes[2], { systemRole: "misc", taskType: "standing" });
  state.nodes.push({ kind: "task", id: "other", parentId: null, name: "保留" });
  state.plans = { "2026-01-01": ["other", "t"] };
  const remove = { op: "delete", id: "p" };
  assert.throws(() => organize(state, [remove]));
  const result = organize(state, [{ op: "assign", taskId: "other", recordIds: ["r"] }, remove]);
  assert.deepEqual(result.nodes.map(n => n.id), ["d", "other"]);
  assert.deepEqual(result.plans, { "2026-01-01": ["other"] });
  assert.equal(result.records[0].taskId, "other");
  assert.equal(state.records[0].taskId, "t");
});

test("删除项目：普通同名项、子项目、复盘依据和成长节点不能随项目清除", () => {
  const state = sample();
  state.records = [];
  state.nodes[2].name = "零碎工作";
  const remove = input => organize(input, [{ op: "delete", id: "p" }]);
  assert.throws(() => remove(state));
  state.nodes[2].systemRole = "misc";
  assert.throws(() => organize(state, [{ op: "delete", id: "t" }]));
  assert.throws(() => remove({ ...state, nodes: [...state.nodes, { kind: "project", parentId: "p", id: "sub" }] }));
  assert.throws(() => remove({ ...state, growth: { nodes: [{ projectId: "p" }] } }));
  state.nodes[1].review = { aim: "保留", marks: [] };
  assert.throws(() => remove(state));
  delete state.nodes[1].review;
  state.nodes.push({ kind: "project", id: "q", parentId: "d", review: { marks: [["task:t", []]] } });
  assert.throws(() => remove(state));
});

test("整理备份：系统零碎工作仅可随所属项目一起删除和恢复", () => {
  const { changesBetween, restoreWork } = require("../core/organize-backup");
  const state = sample();
  state.records = [];
  state.plans = {};
  const [direction, project, misc] = state.nodes;
  Object.assign(misc, { systemRole: "misc", taskType: "standing" });
  const changed = nodes => changesBetween(state, { ...state, nodes });
  assert.throws(() => changed([direction, project]), /系统项/);
  assert.throws(() => changed([direction, project, { ...misc, name: "改名" }]), /系统项/);
  const empty = { ...state, nodes: [direction] };
  const restored = restoreWork(empty, changesBetween(state, empty));
  assert.deepEqual(restored.nodes, state.nodes);
  const reversed = changesBetween(empty, restored);
  assert.deepEqual(restoreWork(state, reversed).nodes, empty.nodes);
  assert.throws(() => restoreWork({ ...state, records: sample().records }, reversed), /已有其他/);
});

test("已有项目零碎工作可接收时间片，但仍不能直接编辑系统项", () => {
  const state = sample();
  state.nodes.push({ id: "misc", parentId: "p", kind: "task", systemRole: "misc", name: "零碎工作" });
  Object.assign(state.records[0], { note: " 保留原文 ", bookingId: "old" });
  const assign = { op: "assign", taskId: "misc", recordIds: ["r"] };
  const result = organize(state, [assign]);
  const { bookingId, ...record } = state.records[0];
  assert.deepEqual(result.records, [{ ...record, taskId: "misc", taskType: "standing" }]);
  assert.deepEqual(result.nodes, state.nodes);
  assert.deepEqual(result.plans, state.plans);
  for (const action of [
    { op: "move", id: "misc", parentId: null }, { op: "update", id: "misc", name: "其他" },
    { op: "delete", id: "misc" }, { op: "complete", taskId: "misc", done: true },
    { op: "plan", taskId: "misc", date: "2026-01-01", include: false },
    { ...assign, taskId: "p" }, { ...assign, taskId: "unknown" },
  ]) assert.throws(() => organize(state, [action]));
});

test("恢复旧规划遇到已删除工作项时整批拒绝，不能只恢复剩余项", () => {
  const { changesBetween, restoreWork } = require("../core/organize-backup");
  const state = sample();
  state.nodes.push({ kind: "task", id: "a", parentId: "p", name: "A" });
  const date = "2026-01-01";
  state.plans = { [date]: ["a", "t"] };
  const cleared = organize(state, ["a", "t"].map(taskId => ({ op: "plan", taskId, date, include: false })));
  const delta = changesBetween(state, cleared);
  const current = { ...state, ...organize({ ...state, ...cleared }, [{ op: "delete", id: "a" }]) };
  assert.throws(() => restoreWork(current, delta), /规划/);
  assert.deepEqual(current.plans[date], []);
});

test("不接管其他同名本机服务，也不写入 Skill", async t => {
  const { directory } = await setup(t);
  const config = path.join(directory,"config.toml"), skill = path.join(directory,"SKILL.md");
  const api = require("../core/codex-setup").setup({config,skill,source:__filename});
  for (const auth of ["Basic unrelated", "Bearer unrelated", ""]) {
    const original = '[mcp_servers.daily]\nurl="http://127.0.0.1:9999/mcp"\n' +
      (auth ? 'http_headers={Authorization="'+auth+'"}\n' : "");
    await fs.writeFile(config,original);
    await assert.rejects(api.install({url:"http://127.0.0.1:1111/mcp", token:"abc"}), /同名/);
    assert.equal(await fs.readFile(config,"utf8"),original);
    await assert.rejects(fs.stat(skill), {code:"ENOENT"});
  }
});

test("旧版授权升级后仍能识别自己的 Codex 连接", async t => {
  const { tx, directory } = await setup(t);
  const file = path.join(directory, "device.json");
  const config = path.join(directory, "config.toml");
  const skill = path.join(directory, "SKILL.md");
  await fs.writeFile(file, JSON.stringify({ enabled: true, workspace: "temp", port: 1111, token: "old" }));
  await fs.writeFile(config, '[mcp_servers.daily]\nurl="http://127.0.0.1:1111/mcp"\nhttp_headers={Authorization="Bearer old"}\n');
  const codex = require("../core/codex-setup").setup({ config, skill, source: __filename });
  const service = require("../core/assistant").assistant({
    reviews: tx, workspace: "temp", file, version: "1", enqueue: run => run(), codex,
  });
  t.after(() => service.stop());
  await service.init();
  assert.equal((await service.status()).enabled, false);
  await service.install("");
  assert.equal((await service.status()).codex.ready, true);
  assert.doesNotMatch(await fs.readFile(config, "utf8"), /Bearer old/);
});
