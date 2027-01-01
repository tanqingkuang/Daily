const {z} = require("zod");
const {randomUUID} = require("node:crypto");
const {create,taskType,isSystemTask,MISC_TASK_NAME} = require("./work");
const {todayString} = require("./time");

const id = z.string().min(1);
const name = z.string().trim().min(1);
const recordIds = z.array(id).min(1);
const clock = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);
const fields = {
  description:z.string().optional(),priority:z.enum(["high","medium","low"]).nullable().optional(),
  deadline:z.iso.date().nullable().optional(),taskType:z.enum(["todo","standing","schedule"]).optional(),
  booking:z.strictObject({date:z.iso.date(),start:clock,end:clock}).optional()
};
const operations = {
  assign:{taskId:id,recordIds},
  create:{projectId:id.nullable(),name,...fields,recordIds:recordIds.optional()},
  direction:{name},project:{parentId:id,name,description:z.string().optional()},
  update:{id,name:name.optional(),...fields},
  move:{id,parentId:id.nullable()},merge:{from:id,to:id},
  plan:{taskId:id,date:z.iso.date(),include:z.boolean()},
  complete:{taskId:id,done:z.boolean()},archive:{id,archived:z.boolean()},delete:{id}
};
const actions = z.array(z.discriminatedUnion("op",Object.entries(operations).map(([op,shape])=>
  z.strictObject({op:z.literal(op),...shape})))).min(1).max(200);

function lookup(tree,id,kind) {
  const n=tree.getNode(id);
  if (!n || (kind && n.kind!==kind) || isSystemTask(n)) throw Error("节点不存在或为系统项");
  return n;
}

function destination(tree,parentId,kind,moving=false) {
  if (parentId===null && kind==="task") return;
  const parent=lookup(tree,parentId);
  if ((!moving && tree.archivedAncestor(parent)) || !(parent.kind==="project" || (kind==="project" && parent.kind==="direction")))
    throw Error("父节点无效或已归档");
}

function edit(tree,node,a) {
  const type=a.taskType??taskType(node);
  const booking=a.booking??node.booking;
  if (type==="schedule" && !booking) throw Error("日程需要预约时段");
  if (type!=="schedule" && a.booking) throw Error("仅日程可设置预约");
  if (type!=="todo" && (a.deadline || a.priority)) throw Error("仅待办可设置优先级和截止日期");
  const result=tree.editTask(node,{...node,...a,type,booking},todayString());
  if (result.error) throw Error(result.error);
  return result.changes;
}

function assign(state,task,ids,used) {
  if (!ids) return;
  for (const key of ids) {
    if (used.has(key)) throw Error("时间片重复归类");
    used.add(key);
  }
  const pending=new Set(ids);
  state.records=state.records.map(r=>{
    if (!pending.delete(r.id) || r.taskId===task.id) return r;
    const moved={...r,taskId:task.id,taskType:taskType(task)};
    delete moved.bookingId;
    if (task.bookingId) moved.bookingId=task.bookingId;
    return moved;
  });
  if (pending.size) throw Error("时间片不存在");
}

function insert(state,tree,a,used) {
  const kind=a.op==="create"?"task":a.op;
  const parentId=kind==="direction"?null:kind==="task"?a.projectId:a.parentId;
  if (kind!=="direction") destination(tree,parentId,kind);
  if (kind==="task" && (a.name===MISC_TASK_NAME || state.nodes.some(n=>n.kind==="task" && n.parentId===parentId && n.name===a.name)))
    throw Error("同名工作项已存在或名称保留，请先核对");
  const node={kind,id:kind+"-"+randomUUID(),parentId,name:a.name,order:tree.firstOrder(parentId),createdAt:new Date().toISOString()};
  if (kind==="task") {
    Object.assign(state,edit(tree,node,a));
    assign(state,state.nodes.at(-1),a.recordIds,used);
  } else {
    if (a.description) node.description=a.description;
    state.nodes=[...state.nodes,node];
  }
}

function changeNode(state,tree,a) {
  const node=lookup(tree,a.id);
  const updated={...node};
  switch(a.op) {
    case "archive":
      if (node.done && a.archived) throw Error("已完成工作项不能归档");
      updated.archived=a.archived;
      break;
    case "update":
      if (node.kind==="task") return Object.assign(state,edit(tree,node,a));
      if (Object.keys(a).some(k=>!["op","id","name","description"].includes(k))) throw Error("仅工作项支持这些字段");
      if (a.name) updated.name=a.name;
      if (a.description!==undefined) updated.description=a.description;
      break;
    case "move":
      if (node.kind==="direction") throw Error("方向不能移入其他节点");
      destination(tree,a.parentId,node.kind,true);
      if (tree.nodePath(a.parentId).includes(node)) throw Error("不能移入自己或子项目");
      if (node.parentId===a.parentId) return;
      updated.parentId=a.parentId;
      updated.order=tree.firstOrder(a.parentId);
      break;
  }
  state.nodes=state.nodes.map(n=>n===node?updated:n);
}

function organize(base,input) {
  const state={...base};
  const used=new Set();
  for (const a of actions.parse(input)) {
    const tree=create(state);
    if (["create","direction","project"].includes(a.op)) insert(state,tree,a,used);
    else if (a.op==="delete") {
      const result = tree.deleteNode(a.id);
      if (result.error) throw Error(result.error);
      Object.assign(state, result.changes);
    } else if (a.op==="merge") {
      const from=lookup(tree,a.from,"task"), to=lookup(tree,a.to,"task");
      if (state.nodes.some(n=>n.review?.marks.some(([key])=>key==="task:"+from.id)))
        throw Error("来源仍有工作项级复盘依据，请先整理关联");
      const result=tree.mergeTask(from,to,{preserveNotes:true});
      if (result.error) throw Error(result.error);
      Object.assign(state,result.changes);
    } else if (a.op==="assign") {
      const target = tree.getNode(a.taskId);
      // 调整已有时间片的归属，不编辑作为目标的系统零碎工作。
      const task = tree.isMiscTask(target) ? target : lookup(tree,a.taskId,"task");
      assign(state,task,a.recordIds,used);
    } else if (a.taskId) {
      const task=lookup(tree,a.taskId,"task");
      if (a.op==="complete" && Boolean(task.done)!==a.done) {
        const changes=tree.completion(task,a.done);
        if (!changes || changes.records) throw Error("无法切换状态或该操作会自动新增时间片");
        Object.assign(state,changes);
      }
      if (a.op==="plan") {
        if (a.include && !tree.availableTodo(task)) throw Error("只能加入在用待办");
        const list=new Set(state.plans[a.date]??[]);
        if (a.include) list.add(task.id);
        else list.delete(task.id);
        state.plans={...state.plans,[a.date]:[...list]};
      }
    } else changeNode(state,tree,a);
  }
  return {nodes:state.nodes,records:state.records,plans:state.plans};
}

module.exports={organize,actions};
