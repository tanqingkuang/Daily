const ProjectDesk = (() => {
  const time = typeof module === "undefined" ? DailyTime : require("./time");
  const { displayName } = typeof module === "undefined" ? DailyWork : require("./work");

  // Each project has its own review, including evidence from its subprojects.
  function collect(state, work) {
    const projects = new Map();
    for (const node of state.nodes) {
      if (node.kind !== "project") continue;
      const title = work.nodePath(node.id).map(n => n.name).join(" / ");
      projects.set(node.id, { node, title, tasks: [], minutes: 0, marks: new Map(node.review?.marks) });
    }
    const { byRecord } = time.allocateByDate(state.records);
    const records = new Map();
    for (const r of state.records) {
      if (!records.has(r.taskId)) records.set(r.taskId, []);
      records.get(r.taskId).push(r);
    }
    for (const task of state.nodes) {
      if (task.kind !== "task" || !task.parentId) continue;
      const path = work.nodePath(task.id);
      const list = records.get(task.id) || [];
      list.sort((a,b) => (a.date + a.start).localeCompare(b.date + b.start));
      const minutes = list.reduce((sum,r) => sum + byRecord.get(r), 0);
      const rows = list.map(r => ({
        key: "record:" + r.id, date: r.date, minutes: byRecord.get(r),
        text: [r.content, r.note].filter(Boolean).join(" · ") || "无描述",
        period: r.start + "–" + time.recordEndLabel(r),
      }));
      // A task without records can be handled independently, never pre-mark future records.
      const taskRow = { key: "task:" + task.id, text: rows.length ? "工作项（处理时无时间片）" : "无时间片" };
      if (!rows.length) rows.push(taskRow);
      path.forEach((parent, i) => {
        const project = projects.get(parent.id);
        if (!project) return;
        const title = path.slice(i + 1).map(displayName).join(" / ");
        project.tasks.push({ id: task.id, title, rows, taskRow, minutes });
        project.minutes += minutes;
      });
    }
    return [...projects.values()];
  }

  function progress(project) {
    let tasks = 0, records = 0, processed = 0;
    for (const task of project.tasks) {
      if (task.rows.every(row => project.marks.has(row.key))) tasks++;
      for (const row of task.rows) {
        if (!row.date) continue;
        records++;
        if (project.marks.has(row.key)) processed++;
      }
    }
    return [[tasks, project.tasks.length], [processed, records]];
  }

  function create(root, { escape: esc, confirm, save, refresh }) {
    const icon = name => `<i data-lucide="${name}"></i>`;
    const duration = n => time.formatDetailedDuration(Math.round(n));
    const find = selector => root.querySelector(selector);
    const selected = new Set();
    const expanded = new Set();
    const drafts = new Map();
    let projects, current, draft, dragging, showAll = false, busy = false;
    const lastKey = "daily-project-review";
    const pending = task => task.rows.filter(row => !current.marks.has(row.key));
    // Historical task decisions remain traceable but never participate in slice progress.
    const evidence = task => task.rows[0].date && current.marks.has(task.taskRow.key)
      ? [...task.rows, task.taskRow] : task.rows;
    const phase = p => p.node.review?.done ? "已复盘" : p.node.review ? "复盘中" : "未复盘";

    function meters(project) {
      return progress(project).map(([n,total],i) =>
        `<span>${i ? "时间片" : "工作项"} <progress max="${total || 1}" value="${n}"></progress>
        ${n}/${total} <b>${total ? Math.round(n*100/total)+"%" : "—"}</b></span>`).join("");
    }

    function render(state, work) {
      projects = collect(state, work);
      for (const p of projects) {
        const saved = drafts.get(p.node.id);
        if (saved) p.marks = saved.marks;
      }
      const active = projects.filter(p => !p.node.review?.done);
      const id = current?.node.id ?? localStorage.getItem(lastKey);
      switchTo(active.find(p => p.node.id === id) || active[0]);
    }

    function switchTo(p) {
      const changed = p?.node.id !== current?.node.id;
      if (changed) {
        showAll = false;
        expanded.clear();
        if (p) {
          const first = p.tasks.find(t => t.rows.some(r => !p.marks.has(r.key)));
          if (first) expanded.add(first.id);
          localStorage.setItem(lastKey,p.node.id);
        }
      }
      selected.clear();
      current = p;
      if (p) {
        draft = drafts.get(p.node.id) || {
          aim: p.node.review?.aim || "", gain: p.node.review?.gain || "",
          nodes: structuredClone(p.node.review?.nodes || []), marks: p.marks,
          base: JSON.stringify(p.node.review),
        };
      }
      draw(changed);
    }

    function dirty() {
      drafts.set(current.node.id,draft);
      find(".message").textContent = "未保存";
    }

    async function persist(done = false) {
      if (busy) return;
      const p = current;
      // Discard stale decisions only on explicit save, including for moved records.
      const marks = new Map();
      for (const task of p.tasks) {
        for (const { key } of evidence(task)) {
          if (p.marks.has(key)) marks.set(key, p.marks.get(key));
        }
      }
      const remaining = p.tasks.flatMap(pending);
      if (done) {
        const prompt = remaining.length ? "还有 " + remaining.length + " 条记录未处理，全部忽略并完成复盘？" : "确认完成项目复盘？";
        if (!await confirm(prompt) || p !== current) return;
        remaining.forEach(r => marks.set(r.key,null));
      }
      if (draft.base !== JSON.stringify(p.node.review)) {
        if (!await confirm("项目复盘已在其他位置更新，仍用当前草稿覆盖？") || p !== current) return;
      }
      const { aim, gain, nodes } = draft;
      const empty = !done && !aim.trim() && !gain.trim() && !nodes.length && !marks.size;
      if (await write(p, empty ? null : { aim, gain, nodes, marks: [...marks], done })) {
        drafts.delete(p.node.id);
        refresh();
        if (!done && current?.node.id === p.node.id) find(".message").textContent = "已保存";
      }
    }

    async function write(p,review) {
      busy = root.inert = true;
      try {
        return await save(p.node, review);
      } finally {
        busy = root.inert = false;
      }
    }

    function popup(content) {
      const dialog = find("dialog");
      dialog.innerHTML = content + '<div class="end"><button class="secondary-button" data-do="close">取消</button></div>';
      if (!dialog.open) dialog.showModal();
      lucide.createIcons();
    }

    function choose(done = false) {
      const choices = projects.map((p,i) => Boolean(p.node.review?.done) !== done ? "" :
        `<button class="plain choose" data-do="pick" data-i="${i}">
        <span class="row"><b class="grow">${esc(p.title)}</b>${done ? "重新打开" : drafts.has(p.node.id) ? "未保存" : phase(p)}</span>
        <span class="row">${meters(p)}</span></button>`).join("");
      popup(`<div class="row"><h3 class="grow">选择项目</h3><button class="plain link" data-do="${done ? "choose" : "history"}">${done ? "返回待复盘" : "查看已复盘"}</button></div>
        ${choices || "<p>暂无项目</p>"}`);
    }

    function linked(node) {
      return current.tasks.flatMap(t => evidence(t).filter(r => current.marks.get(r.key) === node.id)
        .map(r => [t.title,r.date,r.period,r.text].filter(Boolean).join(" · ")));
    }

    function nodeHtml(n,i) {
      const count = linked(n).length;
      return `<article data-node="${i}">
        <div class="row"><span class="kind ${n.type === "问题" ? "question" : ""}">${esc(n.type)}</span>
        <strong class="grow">${esc(n.title)}</strong><button class="plain" data-do="edit" data-i="${i}" title="编辑节点">${icon("square-pen")}</button></div>
        <p>${esc(n.body)}</p><div class="row"><small class="grow">${esc(n.tags)}</small>
        <button class="plain link" data-do="sources" data-i="${i}">${count ? "关联记录 " + count : "项目整体"}</button></div>
      </article>`;
    }

    function edit(i) {
      const n = draft.nodes[i];
      popup(`<form>
        <h3>${n ? "编辑" : "新建"}成长节点</h3>
        <label>类型 <select name="type"><option>结果</option><option ${n?.type === "问题" ? "selected" : ""}>问题</option></select></label>
        <label>标题<input required autofocus name="title" value="${esc(n?.title || "")}"></label>
        <label>描述<textarea rows="4" name="body">${esc(n?.body || "")}</textarea></label>
        <label>标签<input name="tags" value="${esc(n?.tags || "")}"></label>
        <div class="row"><small class="grow">${n ? "" : selected.size ? "关联已选 " + selected.size + " 条记录" : "关联项目整体"}</small>
        <button class="primary-button">确定</button></div></form>`);
      find("form").onsubmit = event => {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(event.target));
        values.title = values.title.trim();
        if (!values.title) return event.target.elements.title.focus();
        if (n) {
          Object.assign(n,values);
          update();
        } else {
          const node = { ...values, id: crypto.randomUUID() };
          draft.nodes.push(node);
          process(selected,node.id);
        }
      };
    }

    function draw(resetScroll = false) {
      clearDrag();
      const scroll = resetScroll ? [] : [...root.querySelectorAll(".sheet")].map(el => el.scrollTop);
      root.innerHTML = "<dialog></dialog>";
      if (!current) {
        root.insertAdjacentHTML("beforeend", '<p>暂无待复盘项目</p><button class="secondary-button" data-do="history">查看已复盘</button>');
        return;
      }
      root.insertAdjacentHTML("beforeend",`
      <div class="tools">
        <button class="secondary-button project" data-do="choose">${esc(current.title)} ▾</button>
        <small>${phase(current)}</small><small class="grow message" role="status">${drafts.has(current.node.id) ? "未保存" : ""}</small>
        <button class="primary-button" data-do="save">保存</button><button class="secondary-button" data-do="finish">完成复盘</button>
      </div>
      <div class="row stats" title="含子项目，重叠工时按时间片分摊"><span>总投入 <b>${duration(current.minutes)}</b></span>${meters(current)}</div>
      <div class="columns notes">
        <label>初衷<textarea name="aim" rows="2" placeholder="最初希望从这个项目中得到什么？">${esc(draft.aim)}</textarea></label>
        <label>得失<textarea name="gain" rows="2" placeholder="回头看，这些投入是否值得？">${esc(draft.gain)}</textarea></label>
      </div>
      <div class="columns"><section>
        <div class="tools"><h3>工作记录</h3><select aria-label="处理状态"><option>未处理</option><option ${showAll ? "selected" : ""}>全部记录</option></select>
        <div class="grow"><button class="plain link" data-do="clear" title="取消全部勾选" aria-label="取消全部勾选"><span></span> ${icon("x")}</button></div>
        <button class="plain link" data-do="ignore">忽略</button><button class="secondary-button" data-do="link">关联</button></div>
        <div class="sheet list"></div></section>
        <section><div class="tools"><h3 class="grow">结果与问题 <small>${draft.nodes.length}</small></h3>
        <button class="secondary-button" data-do="new">${icon("plus")}新建成长节点</button></div>
        <div class="sheet">${draft.nodes.map(nodeHtml).join("") || '<p class="empty">暂无结果或问题</p>'}</div></section>
      </div>`);
      find(".tools select").onchange = () => { showAll = !showAll; selected.clear(); draw(); };
      root.querySelectorAll(".notes textarea").forEach(el => {
        el.oninput = () => { draft[el.name] = el.value; dirty(); };
      });
      drawList();
      lucide.createIcons();
      root.querySelectorAll(".sheet").forEach((el,i) => { el.scrollTop = scroll[i] || 0; });
    }

    const check = title => `<input type="checkbox" title="${title}" aria-label="${title}">`;
    function drawList() {
      const list = find(".list");
      list.innerHTML = current.tasks.map((task,i) => {
        const left = pending(task);
        if (!showAll && !left.length) return "";
        return `<details data-task="${i}" ${expanded.has(task.id) ? "open" : ""}>
        <summary>${icon("chevron-right")}${left.length ? check("选中整项未处理记录") : ""}
        <b class="grow">${esc(task.title)}</b>
        <small>${!left.length ? "已处理" : task.rows[0].date ? left.length + " 片未处理" : "未处理"}</small>
        <b title="全部投入">${duration(task.minutes)}</b></summary>
        ${evidence(task).map((row,j) => {
          const mark = current.marks.get(row.key);
          if (!showAll && mark !== undefined) return "";
          const node = draft.nodes.find(n => n.id === mark);
          return `<div class="record" data-index="${j}">
            ${mark === undefined ? check("选择记录") : `<small title="${esc(node?.title || "")}">${mark ? "已关联" : "已忽略"}</small>
            <button class="plain link" data-do="undo">撤销</button>`}
            ${row.date ? `<small>${esc(row.date)}<br>${esc(row.period)}</small>` : ""}
            <span class="grow">${esc(row.text)}</span>${row.date ? duration(row.minutes) : ""}</div>`;
        }).join("")}</details>`;
      }).join("") || '<p class="empty">暂无未处理记录</p>';
      list.querySelectorAll("details").forEach(el => {
        const task = current.tasks[el.dataset.task];
        el.ontoggle = () => {
          if (!el.isConnected) return;
          if (el.open) expanded.add(task.id);
          else expanded.delete(task.id);
        };
        enable(el.querySelector("summary"), pending(task));
        el.querySelectorAll(".record").forEach(row => enable(row,[task.rows[row.dataset.index]]));
      });
      updateSelection();
    }

    function enable(el,rows) {
      const box = el.querySelector("input");
      if (!box) return;
      box.onchange = () => {
        for (const {key} of rows) box.checked ? selected.add(key) : selected.delete(key);
        updateSelection();
      };
      el.draggable = true;
      el.title = "拖到右侧结果或问题上关联";
      el.ondragstart = e => {
        const keys = rows.map(r => r.key);
        dragging = keys.every(key => selected.has(key)) ? [...selected] : keys;
        e.dataTransfer.effectAllowed = "link";
        e.dataTransfer.setData("application/x-daily-review", String(dragging.length));
      };
      el.ondragend = clearDrag;
    }

    function updateSelection() {
      root.querySelectorAll("details").forEach(el => {
        const box = el.querySelector("summary input");
        if (!box) return;
        const task = current.tasks[el.dataset.task];
        const left = pending(task);
        const count = left.filter(r => selected.has(r.key)).length;
        box.checked = count === left.length;
        box.indeterminate = count > 0 && !box.checked;
        el.querySelectorAll(".record input").forEach(input => {
          input.checked = selected.has(task.rows[input.closest(".record").dataset.index].key);
        });
      });
      find('[data-do="clear"]').hidden = !selected.size;
      find('[data-do="clear"] span').textContent = "已选 " + selected.size;
      find('[data-do="ignore"]').disabled = find('[data-do="link"]').disabled = !selected.size;
    }

    function clearDrag() {
      dragging = null;
      find(".target")?.classList.remove("target");
    }
    root.ondragover = e => {
      if (!dragging) return;
      const target = e.target.closest("article");
      find(".target")?.classList.remove("target");
      if (!target) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "link";
      target.classList.add("target");
    };
    root.ondrop = e => {
      const target = e.target.closest("article");
      if (!dragging || !target) return;
      e.preventDefault();
      const keys = dragging;
      clearDrag();
      process(keys,draft.nodes[target.dataset.node].id);
    };

    function update() {
      find("dialog").close();
      draw();
      dirty();
    }
    function process(keys,mark) {
      for (const key of keys) {
        current.marks.set(key,mark);
        selected.delete(key);
      }
      update();
    }

    root.onclick = async event => {
      const button = event.target.closest("[data-do]");
      if (!button || busy) return;
      const i = button.dataset.i;
      switch (button.dataset.do) {
        case "save": return persist();
        case "finish": return persist(true);
        case "choose": return choose();
        case "history": return choose(true);
        case "close": return find("dialog").close();
        case "pick": {
          const p = projects[i];
          find("dialog").close();
          if (p.node.review?.done) {
            if (!await write(p,{ ...p.node.review, done:false })) return;
            current = null;
            localStorage.setItem(lastKey,p.node.id);
            return refresh();
          }
          return switchTo(p);
        }
        case "clear": selected.clear(); return updateSelection();
        case "ignore": return process(selected,null);
        case "undo": {
          const task = current.tasks[button.closest("details").dataset.task];
          current.marks.delete(evidence(task)[button.closest(".record").dataset.index].key);
          return update();
        }
        case "link":
          return popup(`<h3>关联 ${selected.size} 条记录</h3>` + draft.nodes.map((n,j) =>
            `<button class="plain choose" data-do="attach" data-i="${j}">${esc(n.type)} · ${esc(n.title)}</button>`).join("") +
            '<button class="secondary-button" data-do="new">新建成长节点</button>');
        case "attach": return process(selected,draft.nodes[i].id);
        case "new": return edit();
        case "edit": return edit(i);
        case "sources": {
          const node = draft.nodes[i];
          return popup(`<h3>${esc(node.title)}</h3>` +
            (linked(node).map(line => `<p>${esc(line)}</p>`).join("") || `<p>${esc(current.title)}</p>`));
        }
      }
    };
    return { render };
  }
  return { create, collect, progress };
})();
if (typeof module !== "undefined") module.exports = ProjectDesk;
