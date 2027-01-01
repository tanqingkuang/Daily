const {isDeepStrictEqual:equal} = require("node:util");
const {isSystemTask} = require("./work");

function rows(state,key) {
  return key==="plans" ? new Map(Object.entries(state.plans)) : new Map(state[key].map(row=>[row.id,row]));
}

function changesBetween(before,after) {
  const changes={};
  for (const key of ["nodes","records","plans"]) {
    const old=rows(before,key), next=rows(after,key);
    changes[key]=[];
    for (const id of new Set([...old.keys(),...next.keys()])) {
      const a=old.get(id), b=next.get(id);
      if (!equal(a,b)) changes[key].push({id,before:a??null,after:b??null});
    }
  }
  return changes;
}

// Only assignment metadata may change, even for restores.
function facts({taskId,taskType,bookingId,...record}) { return record; }
function check(changes) {
  for (const {before,after} of changes.records)
    if (!before || !after || !equal(facts(before),facts(after))) throw Error("不能修改时间片原始记录");
  const nodes = new Map(changes.nodes.map(change => [change.id, change]));
  for (const {before,after} of changes.nodes) {
    if (!equal(before?.review,after?.review))
      throw Error("不能修改系统项或复盘内容");
    if (!isSystemTask(before) && !isSystemTask(after)) continue;
    // 恢复前也会备份，项目与零碎工作必须同向增删，不能单独编辑系统项。
    const task = before ?? after;
    const parent = nodes.get(task.parentId);
    const paired = before ? parent?.before?.kind === "project" && !parent.after
                          : parent?.after?.kind === "project" && !parent.before;
    if ((before && after) || task.systemRole !== "misc" || task.fixed || !paired)
      throw Error("不能修改系统项或复盘内容");
  }
}

function restoreWork(state,delta) {
  check(delta);
  const result={};
  for (const key of ["nodes","records","plans"]) {
    const current=rows(state,key);
    for (const {id,before,after} of delta[key]) {
      if (!equal(current.get(id)??null,after)) throw Error("整理后相关内容已变化，无法安全恢复");
      if (before) current.set(id,before);
      else current.delete(id);
    }
    result[key]=key==="plans"?Object.fromEntries(current):[...current.values()];
  }
  const removed=new Set(delta.nodes.filter(d=>!d.before).map(d=>d.id));
  const tasks = new Set(result.nodes.filter(n => n.kind === "task" && !isSystemTask(n)).map(n => n.id));
  if (Object.values(result.plans).some(ids => ids.some(id => !tasks.has(id))))
    throw Error("规划中的工作项已不存在或不可用，无法安全恢复");
  if (result.records.some(r=>removed.has(r.taskId)) ||
      result.nodes.some(n=>removed.has(n.parentId) || n.review?.marks.some(([k])=>k.startsWith("task:") && removed.has(k.slice(5)))) ||
      state.growth.nodes.some(n=>removed.has(n.projectId)))
    throw Error("新增节点已有其他记录或关联，无法移除");
  return result;
}

function capture(before,after) {
  const delta=changesBetween(before,after);
  check(delta);
  return delta;
}
module.exports={changesBetween:capture,restoreWork};
