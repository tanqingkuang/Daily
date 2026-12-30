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
