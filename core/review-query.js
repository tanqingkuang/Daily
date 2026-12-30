const {z} = require("zod");
const {createHash} = require("node:crypto");
const {create} = require("./work");
const {collect,progress} = require("./project-model");
const {allocateByDate} = require("./time");

const revision = state => createHash("sha256").update(JSON.stringify(state)).digest("hex");
const optional = z.string().min(1).optional();
const filters = {
  view:z.enum(["overview","directions","projects","tasks","plans","records","daily","nodes","edges","tags","marks"]),
  projectId:optional, taskId:optional, nodeId:optional, tag:optional, query:optional,
  start:z.iso.date().optional(),end:z.iso.date().optional(),
  offset:z.int().nonnegative().default(0),limit:z.int().min(1).max(100).default(30)
};

function dataRows(state,f) {
  const {nodes,growth,plans} = state;
  const tree = create(state);
  const inScope = id=> !f.projectId || tree.nodePath(id).some(p=>p.id === f.projectId);
  const inRange = date=>(!f.start || f.start<=date) && (!f.end || date<=f.end);
  const matchesTask = id=>(!f.taskId || f.taskId === id) && inScope(id);
  switch(f.view) {
    case "directions": return nodes.filter(n=>n.kind === "direction");
    case "tasks": return nodes.filter(n=>n.kind === "task" && matchesTask(n.id));
    case "projects": return collect(state,tree).filter(p=>inScope(p.node.id)).map(p=>{
      const {review,...project} = p.node;
      const [tasks,records] = progress(p);
      return {...project,path:p.title,minutes:p.minutes,tasks,records,
        review:review && {aim:review.aim,gain:review.gain,done:review.done}};
    });
    case "plans": return [...new Set([...Object.keys(plans),...nodes.flatMap(n=>n.booking?.date ? [n.booking.date] : [])])]
      .filter(inRange).sort()
      .map(date=>({date,ids:tree.plannedTasks(date).map(n=>n.id).filter(matchesTask),manual:Object.hasOwn(plans,date)}))
      .filter(p=>p.ids.length || (p.manual && !f.taskId && !f.projectId));
    case "marks": return nodes.filter(n=>n.review && (!f.projectId || n.id===f.projectId))
      .flatMap(n=>n.review.marks.filter(([,ids])=>!f.nodeId || ids.includes(f.nodeId))
        .map(([key,ids])=>({projectId:n.id,key,ids})));
    case "nodes": return growth.nodes.filter(n=>(!f.nodeId || n.id===f.nodeId) &&
      (!f.tag || n.tags.includes(f.tag)) && (!f.projectId || n.projectId===f.projectId));
    case "edges": return growth.edges.filter(e=>!f.nodeId || [e.from,e.to].includes(f.nodeId));
    case "tags": return [...new Set(growth.nodes.flatMap(n=>n.tags))];
    case "daily":
    case "records": {
      const {byRecord} = allocateByDate(state.records);
      const rows = state.records.filter(r=>inRange(r.date) && matchesTask(r.taskId));
      if (f.view==="records") return rows.map(r=>({...r,minutes:byRecord.get(r)}));
      const days = new Map();
      for (const r of rows) days.set(r.date,(days.get(r.date)||0)+byRecord.get(r));
      return [...days].sort().map(([date,minutes])=>({date,minutes}));
    }
  }
}

function query(state,input,context={}) {
  const f = z.strictObject(filters).parse(input);
  if (f.start && f.end && f.start>f.end) throw Error("日期范围无效");
  const meta = {revision:revision(state),...context};
  if (f.view==="overview") return {...meta,counts:{work:state.nodes.length,records:state.records.length,
    nodes:state.growth.nodes.length,edges:state.growth.edges.length}};
  let rows = dataRows(state,f);
  if (f.query) rows = rows.filter(row=>JSON.stringify(row).toLowerCase().includes(f.query.toLowerCase()));
  return {...meta,total:rows.length,offset:f.offset,rows:rows.slice(f.offset,f.offset+f.limit)};
}
module.exports = {query,revision,filters};
