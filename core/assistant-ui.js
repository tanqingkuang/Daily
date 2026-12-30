(() => {
  const api = window.dailyWorkWindow;
  if (!api) return;
  const dialog = document.querySelector("#assistant");
  const find = selector=>dialog.querySelector(selector);
  const note = find("output");
  let revision;

  function render(data) {
    revision = data.revision;
    find("textarea").value = data.preferences;
    find("input").checked = data.enabled;
    find("small").textContent = data.url || "已关闭";
    for (const button of dialog.querySelectorAll("[data-copy]")) button.disabled = !data.enabled;
    const list = find("select");
    list.replaceChildren(...data.backups.map(item=>{
      const option = new Option(new Date(item.time).toLocaleString()+" · "+item.summary,item.id);
      option.disabled = Boolean(item.invalid);
      return option;
    }));
    if (!list.length) list.add(new Option("暂无备份",""));
    find("[data-action=restore]").disabled = !list.value;
    note.textContent = data.error;
  }

  async function run(command,args) {
    dialog.inert = true;
    try {
      const data = await api.assistant(command,args);
      if (typeof data==="string") note.textContent = data;
      else render(data);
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
    if (action==="save") return run(action,{enabled:find("input").checked,preferences:find("textarea").value});
    if (action==="restore") return run(action,{id:find("select").value,revision});
    if (action==="export") run(action);
  };
})();
