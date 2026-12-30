const { z } = require("zod");
const graph = require("./growth-model");
const desk = require("./project-model");
const work = require("./work");

const id = z.string().trim().min(1);
const ids = z.array(id);
const text = z.string().optional();
const node = {
  id, title:id, type:z.enum(["问题","结果"]), body:text, projectId:id.nullable().optional(),
  tags:ids.optional(), formed:z.string().regex(/^(\d{4}(Q[1-4])?)?$/).optional(), solved:z.boolean().optional()
};
const edge = {type:z.enum(["组成","演进","对照","相关"]),from:id,to:id};
const operations = {
  project:{projectId:id, aim:text, gain:text, done:z.boolean().optional()},
  mark:{projectId:id, keys:ids.min(1), ids:ids.nullable()},
  create:node, update:{...z.strictObject(node).partial().shape,id},
  remove:{id}, merge:{from:id,to:id}, link:{...edge,why:text}, unlink:edge,
  move:{ids:ids.min(1),parent:id.nullable(),destination:id.nullable()}
};
const actions = z.array(z.discriminatedUnion("op",Object.entries(operations).map(([op,shape]) =>
  z.strictObject({op:z.literal(op),...shape})))).min(1).max(200);

function markRows(project,{keys,ids}) {
  const rows = new Map();
  for (const task of project.tasks) {
    for (const row of task.rows) rows.set(row.key,[row]);
    rows.set(task.taskRow.key, task.rows);
  }
  for (const key of keys) {
    if (!rows.has(key)) throw Error("材料不属于项目");
    for (const row of rows.get(key)) {
      if (ids === null) project.marks.delete(row.key);
      else project.marks.set(row.key,[...new Set(ids)]);
    }
  }
}

function review(state,action) {
  const p = desk.collect(state,work.create(state)).find(p=>p.node.id === action.projectId);
  if (!p) throw Error("项目不存在");
  const current = p.node.review || {};
  if (action.op === "mark") {
    if (current.done) throw Error("请先重新打开复盘");
    if (action.ids?.some(id=>!state.growth.nodes.some(n=>n.id === id))) throw Error("成长节点不存在");
    markRows(p,action);
  }
  if (action.done && desk.progress(p).some(([n,total])=>n !== total)) throw Error("还有未处理的材料");
  const data = desk.reviewData({...current,...action}, p.marks,state.growth.nodes.some(n=>n.projectId === p.node.id));
  if (data) p.node.review = data;
  else delete p.node.review;
}

function edit(state,{op,...fields}) {
  const {nodes,edges} = state.growth;
  const old = nodes.find(n=>n.id === fields.id);
  if (Boolean(old) !== (op === "update")) throw Error("节点不存在或 ID 重复");
  const next = {body:"",tags:[],formed:"",projectId:null,...old,...fields};
  if (next.projectId && !state.nodes.some(n=>n.kind === "project" && n.id === next.projectId)) throw Error("项目不存在");
  if (next.type === "问题") {
    if (edges.some(e=>e.type === "组成" && e.to === next.id)) throw Error(graph.summaryError);
    next.solved ??= false;
  } else {
    if ("solved" in fields) throw Error("仅问题可标为解决");
    delete next.solved;
  }
  if (old) nodes[nodes.indexOf(old)] = next;
  else nodes.push(next);
}

function change(state,action) {
  const {op,...a} = action;
  const g = state.growth;
  switch (op) {
    case "remove": return graph.remove(state,a.id);
    case "merge": return graph.combine(state,a.from,a.to);
    case "link": return graph.link(g,[a],{editing:a.why !== undefined});
    case "unlink": return graph.unlink(g,a);
    case "move":
      for (const id of a.ids) {
        const parents = graph.owners(g,id);
        if (!g.nodes.some(n=>n.id === id) || (a.parent ? !parents.includes(a.parent) : parents.length))
          throw Error("原层级不匹配");
      }
      return graph.regroup(g,a.ids,a.parent,a.destination);
  }
}

function apply(base,input) {
  const state = {...base,nodes:structuredClone(base.nodes),growth:structuredClone(base.growth)};
  for (const action of actions.parse(input)) {
    if (["mark","project"].includes(action.op)) review(state,action);
    else if (["create","update"].includes(action.op)) edit(state,action);
    else {
      const result = change(state,action);
      if (result.error) throw Error(result.error);
      Object.assign(state,result.changes ?? {growth:result.growth});
    }
  }
  return state;
}
module.exports = {actions,apply};
