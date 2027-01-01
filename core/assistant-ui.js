(() => {
  const api = window.dailyWorkWindow;
  if (!api) return;
  const dialog = document.querySelector("#assistant");
  const find = selector=>dialog.querySelector(selector);
  const note = find("output");
  let revision;
  const enabled = find("[name=enabled]");

  function render(data) {
    revision = data.revision;
    find("textarea").value = data.preferences;
    enabled.checked = data.enabled;
    const access=data.lastAccess ? new Date(data.lastAccess).toLocaleString() : "暂无";
    find("small").textContent = (data.url || "已关闭")+" · 本次运行最近访问："+access;
    find("[data-action=reset]").disabled=!data.enabled;
    const info=data.codex;
    find("[data-codex]").textContent=info.error ||
      (info.linked?"连接已配置":"连接待配置")+" · "+(info.installed?"Skill 已安装":"Skill 待安装或更新");
    find("[data-action=install]").textContent=info.ready && data.enabled?"重新配置":"一键配置 Codex";
    for (const button of dialog.querySelectorAll("[data-copy]")) button.disabled = !data.enabled;
    showBackups("restore",data.backups,"暂无复盘备份");
    showBackups("restoreWork",data.workBackups,"暂无整理备份");
    note.textContent = data.error;
  }

  function showBackups(action,items,placeholder) {
    const button = find("[data-action="+action+"]");
    const list = button.previousElementSibling;
    list.replaceChildren(...items.map(item=>{
      const option = new Option(new Date(item.time).toLocaleString()+" · "+item.summary,item.id);
      option.disabled = Boolean(item.invalid);
      return option;
    }));
    if (!list.length) list.add(new Option(placeholder,""));
    button.disabled = !list.value;
  }

  async function run(command,args) {
    dialog.inert = true;
    try {
      const data = await api.assistant(command,args);
      if (typeof data==="string") note.textContent = data;
      else {
        render(data);
        if (command==="install" && data.codex.ready) note.textContent="已配置连接并安装 Skill，请重启 Codex。";
        if (command==="reset") note.textContent="旧密钥已失效，请重新配置客户端。";
      }
    } catch (error) { note.textContent = error.message; }
    finally { dialog.inert = false; }
  }

  api.onAssistant(()=>{
    if (!dialog.open) dialog.showModal();
    run("status");
  });
  dialog.onclick = event=>{
    const button = event.target.closest("button");
    if (!button) return;
    const {action,copy} = button.dataset;
    if (copy) return run("copy",copy);
    if (action==="close") return dialog.close();
    if (action==="save") return run(action,{enabled:enabled.checked,preferences:find("textarea").value});
    if (action==="install") return run(action,{preferences:find("textarea").value});
    if (action==="reset") return run(action);
    if (action==="restore" || action==="restoreWork") return run(action,{id:button.previousElementSibling.value,revision});
    if (action==="export") run(action);
  };
})();
