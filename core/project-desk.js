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

  const handled = (project,task) => task.rows.every(row => project.marks.has(row.key));

  function progress(project) {
    let tasks = 0, records = 0, processed = 0;
    for (const task of project.tasks) {
      if (handled(project,task)) tasks++;
      for (const row of task.rows) {
        if (!row.date) continue;
        records++;
        if (project.marks.has(row.key)) processed++;
      }
    }
    return [[tasks, project.tasks.length], [processed, records]];
  }

  function reviewData({aim = "",gain = "",done = false}, marks, hasNodes) {
    return !done && !aim.trim() && !gain.trim() && !hasNodes && !marks.size
      ? null : {aim, gain, marks:[...marks], done};
  }

  function create(root, { escape: esc, confirm, save, refresh }) {
    const icon = name => `<i data-lucide="${name}"></i>`;
    const duration = n => time.formatDetailedDuration(Math.round(n));
    const find = selector => root.querySelector(selector);
    const selected = new Set();
    const expanded = new Set();
    const drafts = new Map();
    let projects, current, draft, dragging, growth, growthEdges, query = "", showAll = false, busy = false;
    const lastKey = "daily-project-review";
    const pending = task => task.rows.filter(row => !current.marks.has(row.key));
    // Historical task decisions remain traceable but never participate in slice progress.
    const evidence = task => task.rows[0].date && current.marks.has(task.taskRow.key)
      ? [...task.rows, task.taskRow] : task.rows;
    function phase(p) {
      if (p.node.review?.done) return "已复盘";
      if (p.tasks.every(task => handled(p,task))) return "待总结";
      return p.node.review || p.marks.size ? "复盘中" : "未复盘";
    }

    const editedNodes = () => [...draft.edits.values()].map(edit => edit.node);
    const isSummaryQuestion = node => node.type === "问题" &&
      growthEdges.some(edge => edge.type === "组成" && edge.to === node.id);
    function visibleNodes() {
      const referenced = new Set([...current.marks.values()].flat());
      return DailyGrowth.merge(growth, editedNodes()).filter(node =>
        node.projectId === current.node.id || referenced.has(node.id));
    }

    function meters(project) {
      return progress(project).map(([n,total],i) =>
        `<span>${i ? "时间片" : "工作项"} <progress max="${total || 1}" value="${n}"></progress>
        ${n}/${total} <b>${total ? Math.round(n*100/total)+"%" : "—"}</b></span>`).join("");
    }

    function render(state, work) {
      growth = state.growth.nodes;
      growthEdges = state.growth.edges;
      // 无时间片的工作项也有一条占位记录，只有实际时间片带日期。
      projects = collect(state, work).filter(p => p.tasks.some(task => task.rows.some(row => row.date)));
      const order = new Map(work.projectOrder().map((id, index) => [id, index]));
      projects.sort((a, b) => (order.get(a.node.id) ?? Infinity) - (order.get(b.node.id) ?? Infinity));
      for (const p of projects) {
        const saved = drafts.get(p.node.id);
        if (!saved) continue;
        p.marks = saved.marks;
        // 关联的节点可能已在别处删除；一个都不剩时回到未处理。
        const exists = new Set([...growth.map(node => node.id), ...saved.edits.keys()]);
        for (const [key, ids] of p.marks) {
          const kept = ids.filter(id => exists.has(id));
          if (kept.length) p.marks.set(key, kept);
          else if (ids.length) p.marks.delete(key);
        }
      }
      const active = projects.filter(p => !p.node.review?.done);
      const id = current?.node.id ?? localStorage.getItem(lastKey);
      switchTo(active.find(p => p.node.id === id) || active[0]);
    }

    function switchTo(p) {
      const changed = p?.node.id !== current?.node.id;
      if (changed) {
        showAll = false;
        query = "";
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
          edits: new Map(), marks: p.marks,
          base: JSON.stringify(p.node.review),
        };
      }
      draw(changed);
    }

    function dirty() {
      drafts.set(current.node.id,draft);
      find(".message").textContent = "未保存";
      find('[data-do="discard"]').hidden = false;
    }

    async function persist(done = false) {
      if (busy) return;
      const p = current;
      if (editedNodes().some(isSummaryQuestion)) {
        find(".message").textContent = DailyGrowth.summaryError;
        return;
      }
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
        remaining.forEach(r => marks.set(r.key,[]));
      }
      if (draft.base !== JSON.stringify(p.node.review) || [...draft.edits].some(([id, edit]) =>
        edit.base !== JSON.stringify(growth.find(node => node.id === id)))) {
        if (!await confirm("项目复盘已在其他位置更新，仍用当前草稿覆盖？") || p !== current) return;
      }
      const { aim, gain } = draft;
      const review = reviewData({aim,gain,done}, marks, visibleNodes().some(node => node.projectId === p.node.id));
      if (await write(p, review, editedNodes())) {
        drafts.delete(p.node.id);
        refresh();
        if (!done && current?.node.id === p.node.id) find(".message").textContent = "已保存";
      }
    }

    async function write(p,review,edits = []) {
      busy = root.inert = true;
      try {
        return await save(p.node, review, edits);
      } finally {
        busy = root.inert = false;
      }
    }

    function popup(content) {
      const dialog = find("dialog");
      dialog.innerHTML = content;
      if (!dialog.querySelector('[data-do="close"]')) {
        dialog.insertAdjacentHTML("beforeend", '<div class="end"><button class="secondary-button" data-do="close">取消</button></div>');
      }
      if (!dialog.open) dialog.showModal();
      lucide.createIcons();
    }

    function choose(done = false) {
      const choices = projects.map((p,i) => Boolean(p.node.review?.done) !== done ? "" :
        `<button class="plain choose" data-do="pick" data-i="${i}" aria-current="${p.node.id === current?.node.id}">
        <span class="row"><b class="grow">${esc(p.title)}</b>${p.node.id === current?.node.id ? '<span class="current-label">当前</span>' : ""}${drafts.has(p.node.id) ? "未保存 · " : ""}${done ? "重新打开" : phase(p)}</span>
        <span class="row">${meters(p)}</span></button>`).join("");
      popup(`<div class="row"><h3 class="grow">选择项目</h3>
          <button class="plain link" data-do="${done ? "choose" : "history"}">${done ? "返回待复盘" : "查看已复盘"}</button>
          <button class="plain project-close" data-do="close" aria-label="关闭" title="关闭">${icon("x")}</button>
        </div>
        <div class="project-choices">${choices || "<p>暂无项目</p>"}</div>`);
    }

    function linked(node) {
      return current.tasks.flatMap(t => evidence(t).filter(r => current.marks.get(r.key)?.includes(node.id))
        .map(r => [t.title,r.date,r.period,r.text].filter(Boolean).join(" · ")));
    }

    function nodeHtml(n,i) {
      const count = linked(n).length;
      return `<article data-node="${i}">
        <div class="row"><span class="kind ${n.type === "问题" ? "question" : ""}">${esc(n.type)}</span>
        <strong class="grow">${esc(n.title)}</strong><button class="plain" data-do="edit" data-i="${i}" title="编辑节点">${icon("square-pen")}</button></div>
        <p>${esc(n.body)}</p><div class="row"><small class="grow">${esc(n.tags.join("、"))}</small>
        <button class="plain link" data-do="sources" data-i="${i}">${count ? "关联记录 " + count : "项目整体"}</button></div>
      </article>`;
    }

    function edit(i) {
      const n = visibleNodes()[i];
      const base = n ? JSON.stringify(growth.find(node => node.id === n.id)) : undefined;
      popup(`<form>
        <h3>${n ? "编辑" : "新建"}成长节点</h3>
        ${DailyGrowth.fields(n, esc)}
        <p role="alert"></p><div class="row"><small class="grow">${n ? "" : selected.size ? "关联已选 " + selected.size + " 条记录" : "关联项目整体"}</small>
        <button class="primary-button">确定</button></div></form>`);
      const form = find("form");
      DailyGrowth.bindTags(form, [...growth, ...editedNodes()]);
      form.onsubmit = event => {
        event.preventDefault();
        const node = DailyGrowth.read(event.target, n ?? { projectId: current.node.id });
        if (!node) return event.target.elements.title.focus();
        if (isSummaryQuestion(node)) {
          event.target.querySelector("[role=alert]").textContent = DailyGrowth.summaryError;
          return;
        }
        draft.edits.set(node.id, { node, base: draft.edits.has(node.id) ? draft.edits.get(node.id).base : base });
        if (n) update();
        else process(selected, node.id);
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
      const nodes = visibleNodes();
      root.insertAdjacentHTML("beforeend",`
      <div class="tools">
        <button class="secondary-button project" data-do="choose">${esc(current.title)} ▾</button>
        <small>${phase(current)}</small><small class="grow message" role="status">${drafts.has(current.node.id) ? "未保存" : ""}</small>
        <button class="plain link" data-do="discard" ${drafts.has(current.node.id) ? "" : "hidden"}>放弃修改</button>
        <button class="primary-button" data-do="save">保存</button><button class="secondary-button" data-do="finish">完成复盘</button>
      </div>
      <div class="row stats" title="含子项目，重叠工时按时间片分摊"><span>总投入 <b>${duration(current.minutes)}</b></span>${meters(current)}</div>
      <div class="columns notes">
        <label>初衷<textarea name="aim" rows="2" placeholder="最初希望从这个项目中得到什么？">${esc(draft.aim)}</textarea></label>
        <label>得失<textarea name="gain" rows="2" placeholder="回头看，这些投入是否值得？">${esc(draft.gain)}</textarea></label>
      </div>
      <div class="columns"><section>
        <div class="tools"><h3>工作记录</h3><select aria-label="处理状态"><option>未处理</option><option ${showAll ? "selected" : ""}>全部记录</option></select>
        <input type="search" aria-label="搜索工作记录" placeholder="搜索" value="${esc(query)}">
        <div class="grow"><button class="plain link" data-do="clear" title="取消全部勾选" aria-label="取消全部勾选"><span></span> ${icon("x")}</button></div>
        <button class="plain link" data-do="ignore">忽略</button><button class="secondary-button" data-do="link">关联</button></div>
        <div class="sheet list"></div></section>
        <section><div class="tools"><h3 class="grow">结果与问题 <small>${nodes.length}</small></h3>
        <button class="secondary-button" data-do="new">${icon("plus")}新建成长节点</button></div>
        <div class="sheet">${nodes.map(nodeHtml).join("") || '<p class="empty">暂无结果或问题</p>'}</div></section>
      </div>`);
      find(".tools select").onchange = () => { showAll = !showAll; selected.clear(); drawList(); };
      const search = find("input[type=search]");
      const searchList = () => { query = search.value; drawList(); };
      search.oninput = event => { if (!event.isComposing) searchList(); };
      search.oncompositionend = searchList;
      root.querySelectorAll(".notes textarea").forEach(el => {
        el.oninput = () => { draft[el.name] = el.value; dirty(); };
      });
      drawList();
      root.querySelectorAll(".sheet").forEach((el,i) => { el.scrollTop = scroll[i] || 0; });
    }

    const check = title => `<input type="checkbox" title="${title}" aria-label="${title}">`;
    function drawList() {
      const list = find(".list");
      const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const searching = words.length > 0;
      const nodes = new Map(visibleNodes().map(node => [node.id, node]));
      list.innerHTML = current.tasks.map((task,i) => {
        const left = pending(task);
        const rows = evidence(task);
        const matches = row => (searching || showAll || !current.marks.has(row.key)) &&
          words.every(word => [task.title, row.date, row.text].join(" ").toLowerCase().includes(word));
        if (!rows.some(matches)) return "";
        return `<details data-task="${i}" ${searching || expanded.has(task.id) ? "open" : ""}>
        <summary>${icon("chevron-right")}${left.length ? check("选中整项未处理记录") : ""}
        <b class="grow">${esc(task.title)}</b>
        <small>${!left.length ? "已处理" : task.rows[0].date ? left.length + " 片未处理" : "未处理"}</small>
        <b title="全部投入">${duration(task.minutes)}</b></summary>
        ${rows.map((row,j) => {
          const mark = current.marks.get(row.key);
          if (!matches(row)) return "";
          const title = mark?.map(id => nodes.get(id)?.title).filter(Boolean).join("、") ?? "";
          return `<div class="record" data-index="${j}">
            ${check("选择记录")}${mark === undefined ? "" : `<small title="${esc(title)}">${mark.length > 1 ? "已关联 " + mark.length : mark.length ? "已关联" : "已忽略"}</small>
            <button class="plain link" data-do="undo">撤销</button>`}
            ${row.date ? `<small>${esc(row.date)}<br>${esc(row.period)}</small>` : ""}
            <span class="grow">${esc(row.text)}</span>${row.date ? duration(row.minutes) : ""}</div>`;
        }).join("")}</details>`;
      }).join("") || `<p class="empty">${searching ? "没有符合条件的记录" : "暂无未处理记录"}</p>`;
      list.querySelectorAll("details").forEach(el => {
        const task = current.tasks[el.dataset.task];
        el.ontoggle = () => {
          if (!el.isConnected || searching) return;
          if (el.open) expanded.add(task.id);
          else expanded.delete(task.id);
        };
        enable(el.querySelector("summary"), pending(task));
        el.querySelectorAll(".record").forEach(row => enable(row,[evidence(task)[row.dataset.index]]));
      });
      updateSelection();
      lucide.createIcons();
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
        const task = current.tasks[el.dataset.task];
        const left = pending(task);
        const count = left.filter(r => selected.has(r.key)).length;
        if (box) {
          box.checked = count === left.length;
          box.indeterminate = count > 0 && !box.checked;
        }
        el.querySelectorAll(".record input").forEach(input => {
          input.checked = selected.has(evidence(task)[input.closest(".record").dataset.index].key);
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
      process(keys,visibleNodes()[target.dataset.node].id);
    };

    function update() {
      find("dialog").close();
      draw();
      dirty();
    }
    function process(keys,mark) {
      for (const key of keys) {
        const ids = current.marks.get(key) ?? [];
        if (mark === null) {
          if (!current.marks.has(key)) current.marks.set(key, []);
        } else if (!ids.includes(mark)) current.marks.set(key, [...ids, mark]);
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
        case "discard": {
          const p = current;
          if (!await confirm("放弃这个项目未保存的修改？") || p !== current) return;
          drafts.delete(p.node.id);
          return refresh();
        }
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
          return popup(`<h3>关联 ${selected.size} 条记录</h3>` + visibleNodes().map((n,j) =>
            `<button class="plain choose" data-do="attach" data-i="${j}">${esc(n.type)} · ${esc(n.title)}</button>`).join("") +
            '<button class="secondary-button" data-do="new">新建成长节点</button>');
        case "attach": return process(selected,visibleNodes()[i].id);
        case "new": return edit();
        case "edit": return edit(i);
        case "sources": {
          const node = visibleNodes()[i];
          return popup(`<h3>${esc(node.title)}</h3>` +
            (linked(node).map(line => `<p>${esc(line)}</p>`).join("") || `<p>${esc(current.title)}</p>`));
        }
      }
    };
    function hasVisibleDraft(state, work) {
      if (!drafts.size) return false;
      // 时间片可能刚在其他页面移走，不能用上次渲染的项目列表判断。
      const tasks = new Set(state.records.map(record => record.taskId));
      for (const id of tasks) {
        if (work.nodePath(id).some(node => drafts.has(node.id))) return true;
      }
      return false;
    }
    return { render, hasAnyDraft: () => busy || drafts.size > 0, hasDraft: id => drafts.has(id), discardDraft: id => drafts.delete(id), hasVisibleDraft };
  }
  return { create, collect, progress, reviewData };
})();
if (typeof module !== "undefined") module.exports = ProjectDesk;
