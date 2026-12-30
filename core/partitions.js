const fs = require("node:fs/promises");
const path = require("node:path");
const {createHash,randomUUID} = require("node:crypto");
const {isDeepStrictEqual} = require("node:util");
const {normalizeState} = require("../migrate");

const TREE = "work-tree.json", REVIEW = "review.json", INDEX = "manifest.json";
const JOURNAL = ".pending.json";
const encode = value => JSON.stringify(value,null,2)+"\n";
const digest = text => createHash("sha256").update(text).digest("hex");
const invalid = () => { throw Error("数据分片缺失或不同步，请等待同步完成后重试"); };
const allowed = name => name === TREE || name === REVIEW || /^Records\/\d{4}-Q[1-4]\.json$/.test(name);

function quarter(date) {
  if (!/^\d{4}-(0[1-9]|1[012])-\d\d$/.test(date)) throw Error("时间片日期异常");
  return date.slice(0,4)+"-Q"+Math.ceil(Number(date.slice(5,7))/3);
}

function split(state) {
  const projects = [];
  const nodes = state.nodes.map(({review,...node}) => {
    if (review !== undefined) projects.push([node.id,review]);
    return node;
  });
  const files = new Map([[TREE,encode({nodes,plans:state.plans})],[REVIEW,encode({projects,growth:state.growth})]]);
  const buckets = new Map(), order = [];
  for (const record of state.records) {
    const key = quarter(record.date);
    if (!buckets.has(key)) buckets.set(key,[]);
    buckets.get(key).push(record);
    // Preserve insertion order even when older quarters are backfilled.
    if (order.at(-1)?.[0] === key) order.at(-1)[1]++;
    else order.push([key,1]);
  }
  for (const [key,records] of buckets) files.set("Records/"+key+".json",encode({records}));
  return {files,order};
}

function join(files,order) {
  const tree = JSON.parse(files.get(TREE));
  const {projects,growth} = JSON.parse(files.get(REVIEW));
  const reviews = new Map(projects);
  const nodes = tree.nodes.map(node => {
    if (!reviews.has(node.id)) return node;
    const review = reviews.get(node.id);
    reviews.delete(node.id);
    return {...node,review};
  });
  if (reviews.size) invalid();
  const buckets = new Map(), records = [];
  for (const [name,text] of files) {
    if (!name.startsWith("Records/")) continue;
    const key = name.slice(8,-5);
    const rows = JSON.parse(text).records;
    if (rows.some(r => quarter(r.date)!==key)) invalid();
    buckets.set(key,{rows,index:0});
  }
  for (const [key,count] of order) {
    const group = buckets.get(key);
    if (!group || !Number.isSafeInteger(count) || count<=0 || group.index+count>group.rows.length) invalid();
    for (let i=0;i<count;i++) records.push(group.rows[group.index++]);
  }
  for (const {rows,index} of buckets.values()) if (index!==rows.length) invalid();
  return {schemaVersion:4,nodes,plans:tree.plans,records,growth};
}

async function optional(file) {
  try { return await fs.readFile(file,{encoding:"utf8",signal:AbortSignal.timeout(15000)}); }
  catch (error) { if (error.code!=="ENOENT") throw error; return null; }
}

async function atomic(file,text,replace=fs.rename,check) {
  const temp = file+"."+randomUUID()+".tmp";
  try {
    await fs.writeFile(temp,text,{flag:"wx",flush:true,signal:AbortSignal.timeout(15000)});
    if (check) await check();
    await replace(temp,file,check);
  } finally { await fs.rm(temp,{force:true}).catch(()=>{}); }
}

// The manifest is the commit point. A pending journal contains only changed files.
function createPartitions(dir,replace=fs.rename) {
  const file = name => path.join(dir,name);
  const get = name => optional(file(name));

  async function recover() {
    const pending = await get(JOURNAL);
    if (pending===null) return;
    const {base,next,changes} = JSON.parse(pending);
    const index = await get(INDEX);
    if (index!==next && index!==base) invalid();
    const old = base===null ? {} : parseManifest(base).hashes;
    const updated = parseManifest(next).hashes;
    const changed = new Set([...Object.keys(old),...Object.keys(updated)].filter(name=>old[name]!==updated[name]));
    const rollback = [];
    // Validate the complete journal before replacing even the first file.
    for (const [name,before,afterHash] of changes) {
      if (!allowed(name) || !changed.delete(name)) invalid();
      if ((before===null ? null : digest(before))!==(old[name]??null) ||
          afterHash!==(updated[name]??null)) invalid();
      const current = await get(name);
      if (index===base && current===before) continue;
      if ((current===null ? null : digest(current))!==afterHash) invalid();
      if (index===base) rollback.push([name,before,current]);
    }
    if (changed.size) invalid();
    for (const [name,before,current] of rollback) {
      const check = async()=>{
        if (await get(INDEX)!==base || await get(name)!==current) invalid();
      };
      if (before===null) { await check(); await fs.unlink(file(name)); }
      else await atomic(file(name),before,fs.rename,check);
    }
    await fs.unlink(file(JOURNAL));
  }

  function parseManifest(text) {
    const manifest = JSON.parse(text);
    const {format,hashes,order} = manifest;
    if (format!==1 || !hashes[TREE] || !hashes[REVIEW] || !Array.isArray(order)) invalid();
    for (const [name,hash] of Object.entries(hashes))
      if (!allowed(name) || !/^[0-9a-f]{64}$/.test(hash)) invalid();
    return manifest;
  }

  async function snapshot() {
    await recover();
    const base = await get(INDEX);
    if (base===null) {
      for (const name of [TREE,REVIEW]) if (await get(name)!==null) invalid();
      const entries = await fs.readdir(file("Records")).catch(e=>{if(e.code==="ENOENT") return []; throw e;});
      if (entries.some(name=>name.endsWith(".json"))) invalid();
      return {base,files:new Map()};
    }
    const {hashes,order} = parseManifest(base);
    const names = await fs.readdir(file("Records")).catch(error=>{
      if (error.code==="ENOENT") return [];
      throw error;
    });
    if (names.some(name=>allowed("Records/"+name) && !hashes["Records/"+name])) invalid();
    const files = new Map();
    for (const [name,hash] of Object.entries(hashes)) {
      if (!allowed(name)) invalid();
      const text = await get(name);
      if (text===null || digest(text)!==hash) invalid();
      files.set(name,text);
    }
    if (base!==await get(INDEX)) invalid();
    return {base,files,state:join(files,order)};
  }

  async function read() {
    const {state} = await snapshot();
    if (!state) return null;
    const invalidBookings = [];
    const result = normalizeState(state,invalidBookings);
    return invalidBookings.length ? {...result,invalidBookings} : result;
  }

  async function write(state,guard,expected,checkSource) {
    const {base,files:old,state:previous} = await snapshot();
    if (expected && (!previous || !isDeepStrictEqual(normalizeState(previous),expected))) throw Error("external");
    if (!expected && previous && !guard) throw Error("external");
    const {files,order} = split(state);
    if (!isDeepStrictEqual(join(files,order),state)) invalid();
    // Preserve original bytes when a review-only operation sees normalized legacy fields.
    if (expected && previous) {
      const work = ({records,plans,nodes})=>({records,plans,nodes:nodes.map(({review,...node})=>node)});
      if (isDeepStrictEqual(work(expected),work(state))) {
        for (const [name,text] of old) if (name!==REVIEW) files.set(name,text);
      }
    }
    const hashes = Object.fromEntries([...files].map(([name,text])=>[name,digest(text)]));
    const next = encode({format:1,hashes,order});
    await guard?.();
    if (base===next) return;
    const changes = [];
    for (const name of new Set([...old.keys(),...files.keys()])) {
      if (old.get(name)!==files.get(name)) changes.push([name,old.get(name)??null,hashes[name]??null]);
    }
    await fs.mkdir(file("Records"),{recursive:true});
    await atomic(file(JOURNAL),encode({base,next,changes}),fs.rename,async()=>{
      if (await get(JOURNAL)!==null || base!==await get(INDEX)) throw Error("external");
    });
    try {
      for (const [name,before] of changes) {
        const check = async () => {
          if (base!==await get(INDEX) || before!==await get(name)) throw Error("external");
        };
        if (files.has(name)) await atomic(file(name),files.get(name),replace,check);
        else { await check(); await fs.unlink(file(name)); }
      }
      await atomic(file(INDEX),next,replace,async()=>{
        if (base!==await get(INDEX)) throw Error("external");
        for (const [name,hash] of Object.entries(hashes)) {
          const text = await get(name);
          if (text===null || digest(text)!==hash) throw Error("external");
        }
        await checkSource?.();
      });
    } catch (error) {
      await recover();
      throw error;
    }
    await fs.unlink(file(JOURNAL)).catch(()=>{});
  }
  return {read,write};
}

module.exports = {createPartitions,atomic};
