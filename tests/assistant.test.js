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
