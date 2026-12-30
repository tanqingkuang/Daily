const fs = require("node:fs/promises");
const path = require("node:path");
const {randomBytes} = require("node:crypto");
const {atomic} = require("./partitions");

function assistant({file,workspace,reviews,enqueue,version}) {
  let config = {enabled:false,preferences:""};
  let server, error = "";
  function stop() {
    server?.close();
    server = null;
  }

  async function start(next) {
    let running;
    const schedule = operation=>args=>enqueue(()=>{
      if (!server || server!==running) throw Error("连接已关闭");
      return operation(args);
    });
    running = await require("./review-mcp").listen({
      version,port:next.port,token:next.token,
      read:schedule(f=>reviews.read(f,{version,preferences:config.preferences})),
      write:schedule(reviews.write)
    });
    return running;
  }

  async function init() {
    try {
      const saved = JSON.parse(await fs.readFile(file,"utf8"));
      if (saved.workspace!==workspace) return;
      config = saved;
      if (saved.enabled) server = await start(saved);
    } catch (e) {
      if (e.code!=="ENOENT") error = "连接启动失败，请重新开启";
    }
  }

  async function configure({enabled,preferences}) {
    if (typeof enabled!=="boolean" || typeof preferences!=="string" || preferences.length>4000)
      throw Error("请检查配置");
    const next = {enabled,preferences,workspace};
    let running;
    if (enabled) {
      next.token = server ? config.token : randomBytes(32).toString("hex");
      running = server || await start(next);
      next.port = running.port;
    }
    try {
      await fs.mkdir(path.dirname(file),{recursive:true});
      await atomic(file,JSON.stringify(next),async(temp,dest)=>{
        await fs.chmod(temp,0o600);
        await fs.rename(temp,dest);
      });
    } catch (e) {
      if (running!==server) running?.close();
      throw e;
    }
    if (!enabled) stop();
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
    return {enabled:Boolean(server),url:server?.url,preferences:config.preferences,error,...await reviews.list()};
  }
  return {init,configure,stop,connection,status};
}
module.exports = {assistant};
