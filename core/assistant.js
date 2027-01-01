const fs = require("node:fs/promises");
const path = require("node:path");
const {randomBytes} = require("node:crypto");
const {atomic} = require("./partitions");
const {connectionId} = require("./codex-setup");

function assistant({file,workspace,reviews,enqueue,version,codex}) {
  let config = {enabled:false,preferences:""};
  let server, error = "", lastAccess;
  function stop() {
    server?.close();
    server = null;
  }

  async function start(next) {
    let running;
    const schedule = operation=>args=>enqueue(()=>{
      if (!server || server!==running) throw Error("连接已关闭");
      lastAccess = Date.now();
      return operation(args);
    });
    running = await require("./review-mcp").listen({
      version,port:next.port,token:next.token,
      read:schedule(f=>reviews.read(f,{version,preferences:config.preferences})),
      organize:schedule(reviews.organize),
      write:schedule(reviews.write)
    });
    return running;
  }

  async function init() {
    try {
      const saved = JSON.parse(await fs.readFile(file,"utf8"));
      if (saved.workspace!==workspace) return;
      config = saved;
      if (saved.enabled && saved.scope==="work-and-review") server = await start(saved);
      else if (saved.enabled) error = "新增工作整理权限，请重新开启连接并保存。";
    } catch (e) {
      if (e.code!=="ENOENT") error = "连接启动失败，请重新开启";
    }
  }

  async function configure({enabled,preferences},{install=false,reset=false}={}) {
    if (typeof enabled!=="boolean" || typeof preferences!=="string" || preferences.length>4000)
      throw Error("请检查配置");
    const next = {enabled,preferences,workspace,scope:"work-and-review"};
    if (config.previousId) next.previousId = config.previousId;
    const rotate = reset || config.scope !== next.scope;
    if (rotate && config.port && config.token && !next.previousId)
      next.previousId = connectionId("http://127.0.0.1:"+config.port+"/mcp","Bearer "+config.token);
    if (!rotate && config.token && config.port) {
      next.port=config.port;
      next.token=config.token;
    }
    let running;
    if (enabled) {
      next.token ??= randomBytes(32).toString("hex");
      running = (!reset && server) || await start(next);
      next.port = running.port;
    }
    try {
      await fs.mkdir(path.dirname(file),{recursive:true});
      const save = ()=>atomic(file,JSON.stringify(next),async(temp,dest)=>{
        await fs.chmod(temp,0o600);
        await fs.rename(temp,dest);
      });
      if (install) {
        const previousId = next.previousId;
        delete next.previousId;
        await codex.install({url:running.url,token:next.token,previousId},save);
      }
      else await save();
    } catch (e) {
      if (running!==server) running?.close();
      throw e;
    }
    if (server!==running) stop();
    if (reset) lastAccess=undefined;
    server = running;
    config = next;
    error = "";
  }

  function connection(format) {
    if (!server) throw Error("请先开启连接");
    const auth = "Bearer "+config.token;
    if (format==="codex") return '[mcp_servers.daily]\nurl = "'+server.url+'"\nhttp_headers = { Authorization = "'+auth+'" }';
    return JSON.stringify({mcpServers:{daily:{url:server.url,headers:{Authorization:auth}}}},null,2);
  }
  async function status() {
    const conn=config.port && config.scope==="work-and-review" ?
      {url:"http://127.0.0.1:"+config.port+"/mcp",token:config.token}:null;
    return {enabled:Boolean(server),url:server?.url,preferences:config.preferences,error,lastAccess,
      codex:await codex?.status(conn),...await reviews.list()};
  }
  return {init,configure,stop,connection,status,
    install:preferences=>configure({enabled:true,preferences},{install:true}),
    reset:()=>configure({enabled:Boolean(server),preferences:config.preferences},{reset:true})};
}
module.exports = {assistant};
