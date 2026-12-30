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

test("跨会话保持地址和密钥，关闭再开启后旧密钥失效",async t=>{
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
