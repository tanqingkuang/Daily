const fs = require("node:fs/promises");
const path = require("node:path");
const {randomUUID,createHash} = require("node:crypto");
const {parseTOML,getStaticTOMLValue} = require("toml-eslint-parser");

function parse(text) {
  try {
    const ast = parseTOML(text);
    return {tables:ast.body[0].body,daily:getStaticTOMLValue(ast).mcp_servers?.daily};
  } catch {
    throw Error("无法解析 Codex 配置，请检查 config.toml");
  }
}

const keyOf=entry=>entry.key.keys[0].name??entry.key.keys[0].value;

function connectionId(url,auth) {
  return createHash("sha256").update(JSON.stringify([url,auth])).digest("hex");
}

function patch(text,{url,token,previousId}) {
  const {tables,daily} = parse(text);
  const auth = "Bearer "+token;
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const header = "[mcp_servers.daily]";
  const values = {url:JSON.stringify(url),http_headers:"{ Authorization = "+JSON.stringify(auth)+" }"};
  const table = tables.find(t=>t.resolvedKey?.length===2 && t.resolvedKey[0]==="mcp_servers" && t.resolvedKey[1]==="daily");
  const existingAuth = daily?.http_headers?.Authorization;
  const known = daily?.url === url && existingAuth === auth ||
    (previousId && connectionId(daily?.url,existingAuth) === previousId);
  if (daily!==undefined && (!table || !known || daily.command || daily.bearer_token_env_var ||
      daily.env_http_headers || daily.oauth))
    throw Error("已有同名的非 Daily 服务或自定义配置，请先核对");
  if (daily?.enabled===false) values.enabled="true";
  const edits = [];
  if (table) {
    const headers=tables.find(t=>t.resolvedKey?.length===3 && t.resolvedKey[0]==="mcp_servers" &&
      t.resolvedKey[1]==="daily" && t.resolvedKey[2]==="http_headers");
    if (headers) {
      const field=headers.body.find(e=>keyOf(e)==="Authorization");
      if (field) edits.push([...field.value.range,JSON.stringify(auth)]);
      else edits.push([headers.range[1],headers.range[1],newline+"Authorization = "+JSON.stringify(auth)]);
      delete values.http_headers;
    }
    for (const entry of table.body) {
      const key=keyOf(entry);
      if (!Object.hasOwn(values,key)) continue;
      if (entry.key.keys.length!==1) throw Error("请先核对 Daily 的自定义配置");
      if (key==="http_headers") {
        if (entry.value.type!=="TOMLInlineTable") throw Error("请检查 Daily 请求头");
        const field=entry.value.body.find(e=>keyOf(e)==="Authorization");
        if (field) edits.push([...field.value.range,JSON.stringify(auth)]);
        else edits.push([entry.value.range[0]+1,entry.value.range[0]+1,
          "Authorization = "+JSON.stringify(auth)+(entry.value.body.length?", ":"")]);
      } else edits.push([...entry.value.range,values[key]]);
      delete values[key];
    }
  }
  const lines=Object.entries(values).map(([k,v])=>k+" = "+v).join(newline);
  if (!table) text+=(text && !text.endsWith("\n")?newline:"")+header+newline+lines+newline;
  else if (lines) edits.push([table.range[1],table.range[1],newline+lines]);
  for (const [start,end,value] of edits.sort((a,b)=>b[0]-a[0]))
    text=text.slice(0,start)+value+text.slice(end);
  const saved=parse(text).daily;
  if (saved?.url!==url || saved.http_headers?.Authorization!==auth || saved.enabled===false)
    throw Error("无法安全更新 Daily 配置");
  return text;
}

async function read(file) {
  try {
    if (!(await fs.lstat(file)).isFile()) throw Error("配置目标不是普通文件");
    return await fs.readFile(file,"utf8");
  } catch (e) {
    if (e.code==="ENOENT") return null;
    throw e;
  }
}

async function replace(file,before,after) {
  const tmp=file+"."+randomUUID()+".tmp";
  try {
    if (after!==null) await fs.writeFile(tmp,after,{mode:0o600,flag:"wx",flush:true});
    if (await read(file)!==before) throw Error("文件已在其他位置修改，请重试");
    if (after===null) await fs.unlink(file);
    else await fs.rename(tmp,file);
  } finally { await fs.rm(tmp,{force:true}); }
}

function setup({config,skill,source}) {
  async function status(conn) {
    try {
      const daily=parse(await read(config)??"").daily;
      const linked=Boolean(conn && daily?.url===conn.url && daily.enabled!==false &&
        daily.http_headers?.Authorization==="Bearer "+conn.token);
      const installed=await read(skill)===await fs.readFile(source,"utf8");
      return {linked,installed,ready:linked && installed};
    } catch { return {error:"配置不可读，请检查文件或权限"}; }
  }

  async function install(conn,save=async()=>{}) {
    const original=await read(config);
    const changes=[
      [config,original,patch(original??"",conn)],
      [skill,await read(skill),await fs.readFile(source,"utf8")]
    ].filter(([,a,b])=>a!==b);
    const suffix="."+Date.now()+"-"+randomUUID()+".bak";
    const done=[];
    try {
      for (const [file,before] of changes) {
        await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
        if (before!==null) await fs.writeFile(file+suffix,before,{flag:"wx",mode:0o600,flush:true});
      }
      for (const change of changes) {
        await replace(...change);
        done.push(change);
      }
      if (!(await status(conn)).ready) throw Error("配置校验失败");
      await save();
    } catch (e) {
      for (const [file,before,after] of done.reverse()) await replace(file,after,before);
      throw e;
    }
  }
  return {install,status};
}
module.exports={setup,connectionId};
