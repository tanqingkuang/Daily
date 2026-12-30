const fs = require("node:fs/promises");
const path = require("node:path");
const {randomUUID} = require("node:crypto");
const {isDeepStrictEqual} = require("node:util");
const {atomic} = require("./partitions");
const {apply} = require("./review-actions");
const {revision,query} = require("./review-query");

function snapshot({nodes,growth}) {
  return {growth,projects:nodes.filter(n=>n.review).map(n=>[n.id,n.review])};
}

function restored(state,{projects,growth}) {
  const map = new Map(projects);
  const nodes = state.nodes.map(({review,...node})=>{
    if (node.kind==="project" && map.has(node.id)) {
      node.review = map.get(node.id);
      map.delete(node.id);
    }
    return node;
  });
  if (map.size) throw Error("备份中的项目已不存在，无法完整恢复");
  return {nodes,growth};
}

function backups(directory) {
  const file = id=>path.join(directory,id);
  const names = async()=> (await fs.readdir(directory).catch(e=>{
    if (e.code==="ENOENT") return [];
    throw e;
  })).filter(name=>/^\d{13}-[a-f0-9-]{36}\.json$/.test(name)).sort().reverse();
  async function load(id) {
    if (!(await names()).includes(id)) throw Error("找不到备份");
    const data = JSON.parse(await fs.readFile(file(id),"utf8"));
    if (data.checksum!==revision(data.review)) throw Error("备份校验失败");
    return data;
  }
  async function save(state,summary) {
    await fs.mkdir(directory,{recursive:true});
    const existing = await names();
    const time = Math.max(Date.now(),Number(existing[0]?.slice(0,13)||0)+1);
    const id = time+"-"+randomUUID()+".json";
    const review = snapshot(state);
    await atomic(file(id),JSON.stringify({summary,time,review,checksum:revision(review)}));
    await load(id);
    return {discard:()=>fs.unlink(file(id)),prune:async()=> {
      for (const name of existing.slice(19)) await fs.unlink(file(name)); // Keep the new snapshot plus 19 older ones.
    }
    };
  }
  async function list() {
    const rows = [];
    for (const id of await names()) {
      try {
        const {summary,time} = await load(id);
        rows.push({id,summary,time});
      } catch { rows.push({id,summary:"备份不可用",time:Number(id.slice(0,13)),invalid:true}); }
    }
    return rows;
  }
  return {load,save,list};
}

// All calls are serialized by the same queue as UI saves and history navigation.
function transactions({directory,current,store,dirty,refresh,unlock=()=>{}}) {
  const archive = backups(directory);
  async function commit(expected,summary,produce) {
    const state = await current();
    if (revision(state)!==expected) throw Error("资料已变化，请重新读取并确认");
    if (await dirty()) throw Error("请先保存或放弃当前编辑");
    const {nodes,growth} = await produce(state);
    if (isDeepStrictEqual(nodes,state.nodes) && isDeepStrictEqual(growth,state.growth))
      return {revision:expected,changed:false};
    const backup = await archive.save(state,summary);
    try {
      if (await dirty(true)) throw Error("请先保存或放弃当前编辑");
      await store.save(state,{nodes,growth},summary,undefined,true);
    } catch (error) {
      await backup.discard().catch(()=>{});
      throw error;
    } finally {
      await unlock();
    }
    refresh();
    await backup.prune().catch(()=>console.warn("复盘旧备份清理失败"));
    return {changed:true,revision:revision(await current())};
  }
  return {
    read:async(filters,context)=>query(await current(),filters,{...context,draft:await dirty()}),
    write:({revision,summary,actions})=>commit(revision,"AI 复盘："+summary,state=>apply(state,actions)),
    list:async()=>({revision:revision(await current()),backups:await archive.list()}),
    restore:(id,expected)=>commit(expected,"恢复前自动备份",async state=>restored(state,(await archive.load(id)).review))
  };
}
module.exports = {transactions,backups};
