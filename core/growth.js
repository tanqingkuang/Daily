const DailyGrowth = (() => {
  const parseTags = text => [...new Set(text.split(/[、，,]/).map(tag => tag.trim()).filter(Boolean))];
  const availableTags = nodes => [...new Set(nodes.flatMap(node => node.tags))].sort();

  function bindTags(form, nodes) {
    const input = form.elements.tags;
    const options = availableTags(nodes);
    if (!options.length) return;
    const list = document.createElement("div");
    list.className = "growth-tags";
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "已有标签");
    const buttons = options.map(tag => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = tag;
      button.onclick = () => {
        const selected = new Set(parseTags(input.value));
        if (!selected.delete(tag)) selected.add(tag);
        input.value = [...selected].join("、");
        sync();
      };
      list.append(button);
      return button;
    });
    function sync() {
      const selected = new Set(parseTags(input.value));
      for (const button of buttons) button.setAttribute("aria-pressed", String(selected.has(button.textContent)));
    }
    input.closest("label").after(list);
    input.addEventListener("input", sync);
    sync();
  }

  function merge(nodes, edits) {
    const byId = new Map(nodes.map(node => [node.id, node]));
    for (const node of edits) byId.set(node.id, node);
    return [...byId.values()];
  }

  function filter(nodes, { query = "", tag = "", status = "", projectName = () => "", summaries = new Set() }) {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return nodes.filter(node => {
      const question = node.type === "问题";
      const statuses = question ? ["question", node.solved ? "solved" : "open"] : summaries.has(node.id) ? ["result", "summary"] : ["result"];
      const text = [node.title, node.body, ...node.tags, node.formed, projectName(node.projectId)].join(" ").toLowerCase();
      return (!tag || node.tags.includes(tag)) && (!status || statuses.includes(status)) && words.every(word => text.includes(word));
    });
  }

  const directed = type => type === "演进" || type === "组成";
  const same = (a, b) => a.type === b.type && (a.from === b.from && a.to === b.to ||
    !directed(a.type) && a.from === b.to && a.to === b.from);
  const owners = (growth, id) => [...new Set(growth.edges.filter(e => e.type === "组成" && e.from === id).map(e => e.to))];

  function mainOwner(growth, id) {
    const ids = owners(growth, id);
    const main = growth.nodes.find(node => node.id === id)?.mainId;
    return ids.includes(main) ? main : ids[0];
  }

  function incomingIndex(edges, type) {
    const index = new Map();
    for (const edge of edges) {
      if (!directed(edge.type) || (type && edge.type !== type)) continue;
      if (!index.has(edge.to)) index.set(edge.to,[]);
      index.get(edge.to).push(edge.from);
    }
    return index;
  }

  function reachable(index, id) {
    const seen = new Set([id]);
    const pending = [id];
    while (pending.length) {
      const to = pending.pop();
      for (const from of index.get(to) ?? []) {
        if (seen.has(from)) continue;
        seen.add(from);
        pending.push(from);
      }
    }
    seen.delete(id);
    return seen;
  }

  const ancestors = (growth,id,type) => reachable(incomingIndex(growth.edges,type),id);

  function membership(growth) {
    const parts = incomingIndex(growth.edges,"组成");
    const parents = new Map();
    for (const {type,from,to} of growth.edges) {
      if (type !== "组成") continue;
      if (!parents.has(from)) parents.set(from,new Set());
      parents.get(from).add(to);
    }
    return { parts, parents };
  }

  function levelContext(index,ids,path) {
    const {parents} = index;
    if (!ids.length) return {error:"请先选择成长节点。"};
    const parent = path ? path.at(-1) : parents.get(ids[0])?.values().next().value;
    for (const id of ids) {
      const all = parents.get(id);
      if ((!path && all?.size > 1) || (parent ? !all?.has(parent) : all?.size))
        return {error:"请选择同一层的节点。多重归属请在对应子图中操作。"};
    }
    return {parent};
  }

  function moveTargets(nodes,index,ids,parent) {
    const excluded = new Set([parent,...ids]);
    for (const id of ids) reachable(index.parts,id).forEach(child => excluded.add(child));
    return nodes.filter(n => n.type === "结果" && !excluded.has(n.id) &&
      !ids.every(id => index.parents.get(id)?.has(n.id)));
  }

  function link(growth, additions, {editing = false} = {}) {
    const edges = [...growth.edges];
    const nodes = new Map(growth.nodes.map(node => [node.id, node]));
    for (const edge of additions) {
      const { type, from, to } = edge;
      if (!nodes.has(from) || !nodes.has(to)) return { error: "节点不存在" };
      if (from === to) return { error: "不能和自己建立关系" };
      if (!["演进", "组成", "对照", "相关"].includes(type)) return { error: "关系类型无效" };
      if (type === "组成" && nodes.get(to).type !== "结果") return { error: "只有结果可以由其他节点组成" };
      const index = edges.findIndex(other => same(edge, other));
      if (index >= 0) {
        if (editing || edge.why) edges[index] = { ...edges[index], why: edge.why ?? "" };
      }
      else {
        if (directed(type) && ancestors({ edges }, from, type).has(to)) return { error: "这样会绕成圈，请检查方向" };
        edges.push({ ...edge, why: edge.why ?? "" });
      }
    }
    return { growth: { ...growth, edges } };
  }

  function withoutMain(node) {
    const { mainId, ...rest } = node;
    return rest;
  }

  function unlink(growth, edge) {
    const removed = growth.edges.find(other => same(edge, other));
    if (!removed) return { growth };
    const nodes = removed.type === "组成" ? growth.nodes.map(node =>
      node.id === removed.from && node.mainId === removed.to ? withoutMain(node) : node) : growth.nodes;
    return { growth: { ...growth, nodes, edges: growth.edges.filter(other => other !== removed) } };
  }

  // Replace only the membership being edited; shared nodes keep their other owners.
  function regroup(growth, ids, parent, destination, group) {
    if (!group && parent === destination) return {growth};
    const members = new Set(ids);
    const edges = growth.edges.filter(e => e.type !== "组成" || e.to !== parent || !members.has(e.from));
    const nodes = growth.nodes.map(node => {
      if (!parent || !members.has(node.id) || mainOwner(growth,node.id) !== parent) return node;
      return destination ? { ...node, mainId:destination } : withoutMain(node);
    });
    if (group) nodes.push(group);
    const additions = [];
    function attach(from,to) {
      if (!to || edges.some(e => e.type === "组成" && e.from === from && e.to === to)) return;
      additions.push({type:"组成",from,to,why:""});
    }
    ids.forEach(id => attach(id,destination));
    if (group) attach(group.id,parent);
    return link({ ...growth,nodes,edges }, additions);
  }

  function updateMarks(nodes, source, target) {
    const records = new Set(), reopened = new Set();
    const updated = nodes.map(node => {
      if (!node.review?.marks.some(([, ids]) => ids.includes(source))) return node;
      let reopen = false;
      const marks = node.review.marks.flatMap(([key, ids]) => {
        if (!ids.includes(source)) return [[key, ids]];
        records.add(key);
        const next = target === undefined ? ids.filter(id => id !== source) :
          [...new Set(ids.map(id => id === source ? target : id))];
        if (!next.length) { reopened.add(key); reopen = true; }
        return next.length ? [[key, next]] : [];
      });
      return { ...node, review: { ...node.review, marks, ...(reopen && node.review.done ? {done:false} : {}) } };
    });
    return { nodes: updated, records: records.size, reopened: reopened.size };
  }

  function remove(state, id) {
    const { growth } = state;
    if (!growth.nodes.some(node => node.id === id)) return { error: "节点不存在" };
    const edges = growth.edges.filter(e => e.from === id || e.to === id);
    const { nodes, records, reopened } = updateMarks(state.nodes, id);
    return { changes: { nodes, growth: { ...growth, edges: growth.edges.filter(e => !edges.includes(e)),
      nodes: growth.nodes.filter(node => node.id !== id).map(node => node.mainId === id ? withoutMain(node) : node) } },
    impact: { edges, records, reopened } };
  }

  function combine(state, sourceId, targetId) {
    const { growth } = state;
    const source = growth.nodes.find(node => node.id === sourceId);
    const target = growth.nodes.find(node => node.id === targetId);
    if (!source || !target) return { error: "节点不存在" };
    if (source === target) return { error: "不能合并同一个节点" };
    if (source.type !== target.type) return { error: "结果和问题不能合并，可以用演进连起来" };
    const replace = id => id === sourceId ? targetId : id;
    const edges = [];
    for (const edge of growth.edges) {
      const from = replace(edge.from), to = replace(edge.to);
      if (from === to) continue;
      const next = { ...edge, from, to };
      const index = edges.findIndex(other => same(next, other));
      if (index < 0) edges.push(next);
      else if (!edges[index].why && next.why) edges[index] = { ...edges[index], why: next.why };
    }
    if (edges.some(e => directed(e.type) && ancestors({ edges }, e.from, e.type).has(e.to))) {
      return { error: "合并后关系会绕成圈，请先调整" };
    }
    const merged = { ...target, tags: [...new Set([...target.tags, ...source.tags])],
      formed: target.formed || source.formed, projectId: target.projectId || source.projectId,
      body: [target.body, `合并自「${source.title}」${source.body ? "\n" + source.body : ""}`].filter(Boolean).join("\n\n") };
    const growthNodes = growth.nodes.filter(node => node !== source).map(node => {
      const valid = id => id !== node.id && owners({ edges }, node.id).includes(id);
      const mainId = [node.mainId, ...(node === target ? [source.mainId] : [])].map(replace).find(valid);
      const next = node === target ? merged : node;
      return mainId === next.mainId ? next : mainId === undefined ? withoutMain(next) : { ...next, mainId };
    });
    const retained = growth.edges.filter(e => e.from !== sourceId && e.to !== sourceId);
    const transferred = edges.filter(e => !retained.some(other => same(e, other))).length;
    const { nodes, records } = updateMarks(state.nodes, sourceId, targetId);
    return { changes: { nodes, growth: { ...growth, nodes: growthNodes, edges } }, impact: { edges: transferred, records } };
  }

  const summaryError = "综合结果不能改成问题，请先断开它的组成";

  function fields(node = {}, esc) {
    return `<label>类型 <select name="type"><option>结果</option><option value="问题" ${node.type === "问题" ? "selected" : ""}>问题</option></select></label>
      <label>标题<input name="title" required autofocus value="${esc(node.title ?? "")}"></label>
      <label>描述<textarea name="body" rows="4">${esc(node.body ?? "")}</textarea></label>
      <label>标签<input name="tags" placeholder="输入新标签，用顿号或逗号隔开" value="${esc(node.tags?.join("、") ?? "")}"></label>
      <label>形成时间<input name="formed" pattern="[0-9]{4}([Qq][1-4])?" placeholder="可不填，如 2026 或 2026Q4" value="${esc(node.formed ?? "")}"></label>
      <label class="growth-solved">已解决 <input type="checkbox" name="solved" ${node.solved ? "checked" : ""}></label>`;
  }

  function read(form, node = {}) {
    const { type, title, body, tags, formed, solved, projectId } = Object.fromEntries(new FormData(form));
    if (!title.trim()) return null;
    const result = { ...node, id: node.id ?? globalThis.crypto.randomUUID(), type, title: title.trim(),
      body, tags: parseTags(tags), formed: formed.toUpperCase(),
      projectId: projectId === undefined ? node.projectId ?? null : projectId || null };
    if (type === "问题") result.solved = solved !== undefined;
    else delete result.solved;
    return result;
  }

  function create(root, { escape: esc, save, refresh, blocked = () => "", stale = () => false, notify }) {
    const find = selector => root.querySelector(selector);
    const unassigned = "不属于任何项目";
    const labels = { result: "结果", summary: "综合结果", open: "未解决的问题", solved: "已解决的问题" };
    const statusOf = node => node.type === "结果" ? (summaries.has(node.id) ? "summary" : "result") : node.solved ? "solved" : "open";
    let nodes, projects, sources, workTree, busy, state, summaries, selectedId, hierarchy;
    let displayMode = "graph", graphMode, sharing = [], destination;
    root.innerHTML = `<dialog></dialog><div class="tools">
      <div class="growth-segment" role="group" aria-label="显示方式">
        <button data-display="graph">图谱</button><button data-display="list">列表</button>
      </div>
      <input type="search" aria-label="搜索成长节点" placeholder="搜索">
      <select aria-label="标签"></select>
      <select aria-label="节点范围"><option value="">全部</option><option value="result">结果</option>
      <option value="summary">综合结果</option><option value="question">问题</option><option value="open">未解决</option><option value="solved">已解决</option></select>
      ${GrowthTools.toolbar}
      <button class="primary-button growth-new">新建成长节点</button></div>
      <div class="row growth-legend">${Object.entries(labels).map(([key, label]) =>
        `<small><i class="${key}"></i>${label}</small>`).join("")}<span class="row growth-line-legend" hidden>${GrowthGraph.legend}</span><small role="status"></small></div><div class="growth-columns"><div class="growth-graph" hidden></div><div class="growth-grid"></div><aside aria-label="节点详情" tabindex="-1"></aside></div>`;
    const dialog = find("dialog");
    const search = find("input");
    const [tag, status] = root.querySelectorAll("select");
    const projectName = id => projects.get(id)?.title ?? unassigned;

    const graphRoot = find(".growth-graph");
    const selection = { chosen: new Set(), visible: new Set() };
    const graph = GrowthGraph.create(graphRoot, {
      escape: esc, projectName, onPaint: () => tools.highlight(), onChange: draw, onSelect: id => { if (!busy) select(id); },
    });
    const tools = GrowthTools.bind(root, {
      connect, level, chosen: selection.chosen, busy: () => busy,
      takeSelection() {
        const id = selectedId;
        if (!id) return;
        selectedId = null;
        redraw();
        return selection.visible.has(id) ? id : null;
      },
    });

    async function connect(type, ids, to) {
      const additions = ids.map(from => ({ type, from, to, why: "" }))
        .filter(edge => !state.growth.edges.some(existing => same(existing, edge)));
      if (!additions.length) return notify("所选节点已有关联，无需重复添加。");
      if (type === "组成") return level("移入",ids,to);
      const result = link(state.growth, additions);
      if (result.error) return notify(result.error);
      await persist(result, "添加" + type + "关系", null);
    }

    function render(next, work) {
      // 换一个 growth 对象让图谱重画，项目改名等变化才会显示。
      state = { ...next, growth: { ...next.growth } };
      hierarchy = membership(state.growth);
      summaries = hierarchy.parts;
      nodes = state.growth.nodes;
      if (!nodes.some(node => node.id === selectedId)) selectedId = null;
      workTree = work;
      projects = new Map(ProjectDesk.collect(state, work).map(project => [project.node.id, project]));
      sources = new Map();
      for (const project of projects.values()) {
        for (const task of project.tasks) {
          for (const row of new Set([...task.rows, task.taskRow])) {
            for (const id of project.marks.get(row.key) ?? []) {
              if (!sources.has(id)) sources.set(id, new Map());
              sources.get(id).set(row.key, [project.title, task.title, row.date, row.period, row.text].filter(Boolean).join(" · "));
            }
          }
        }
      }
      const selected = tag.value;
      tag.innerHTML = '<option value="">全部标签</option>' + availableTags(nodes).map(value =>
        `<option value="${esc(value)}">${esc(value)}</option>`).join("");
      if ([...tag.options].some(option => option.value === selected)) tag.value = selected;
      draw();
    }

    // 重画会换掉按钮，记下焦点所在的那个，重画后找回；它已不在时落到详情栏。
    // 「断开」按序号编号，重画后同号的是下一条关系，不找回，免得连按回车接着断开。
    const focusKey = el => JSON.stringify([el.closest("[data-id]")?.dataset.id, el.className, { ...el.dataset }]);
    function draw() {
      tools.reset();
      const active = document.activeElement;
      const area = active?.closest("#growth-desk :is(aside, .growth-grid)");
      const key = area && focusKey(active);
      redraw();
      if (area) ([...area.querySelectorAll("button")].find(el => el.dataset.unlink === undefined && focusKey(el) === key) ?? find("aside")).focus({ preventScroll: true });
    }

    function redraw() {
      const shown = filter(nodes, { query: search.value, tag: tag.value, status: status.value, projectName, summaries });
      find("[role=status]").textContent = shown.length === nodes.length ? `共 ${nodes.length} 个` : `${shown.length} / ${nodes.length}`;
      const fromList = graphMode === false;
      graphMode = displayMode === "graph";
      root.querySelectorAll("[data-display]").forEach(button =>
        button.setAttribute("aria-pressed", (button.dataset.display === "graph") === graphMode));
      graphRoot.hidden = find(".growth-line-legend").hidden = !graphMode;
      const grid = find(".growth-grid");
      grid.hidden = graphMode;
      const matching = new Set(shown.map(node => node.id));
      selection.visible = matching;
      if (!graphMode && !matching.has(selectedId)) selectedId = null;
      if (graphMode) {
        sharing = graph.render(state.growth, { selected: selectedId, fromList, destination, matches: node => matching.has(node.id) });
        selection.visible = graph.visibleIds();
        if (selectedId && !selection.visible.has(selectedId)) {
          selectedId = null;
          sharing = graph.render(state.growth, { selected: null, matches: node => matching.has(node.id) });
        }
      } else grid.innerHTML = shown.map(node => {
        const status = statusOf(node);
        const count = owners(state.growth, node.id).length;
        const label = esc(`${labels[status]} · ${node.title}`);
        return `<article draggable="true" data-id="${esc(node.id)}" class="${status}${node.id === selectedId ? " selected" : ""}" title="${label}" aria-label="${label}">
          <button class="plain growth-title" aria-pressed="${node.id === selectedId}" aria-label="${label}">${esc(node.title)}</button><p>${esc(node.body)}</p>
          <small>${esc([projectName(node.projectId), node.formed, node.tags.join("、"),
            `依据 ${sources.get(node.id)?.size ?? 0}`, count > 1 ? `属于 ${count} 处` : ""].filter(Boolean).join(" · "))}</small>
          ${node.type === "结果" ? "" : `<div><button class="plain link growth-toggle">${node.solved ? "重新打开" : "标记已解决"}</button></div>`}</article>`;
      }).join("") || `<p>${nodes.length ? "没有符合条件的节点" : GrowthGraph.empty}</p>`;
      find("aside").innerHTML = details(byId(selectedId));
    }

    const byId = id => nodes.find(node => node.id === id);
    const toggleLabel = node => node.solved ? "重新打开" : "标记已解决";
    const other = (edge, id) => byId(edge.from === id ? edge.to : edge.from);
    const nodeButton = node => `<button class="plain link" data-select="${esc(node.id)}">${esc(node.title)}</button>`;

    function select(id) {
      selectedId = id;
      if (!graphMode && id && !filter(nodes, { query: search.value, tag: tag.value, status: status.value, projectName, summaries }).some(node => node.id === id)) {
        search.value = tag.value = status.value = "";
      }
      draw();
      if (graphMode) return;
      const card = [...root.querySelectorAll("article")].find(card => card.dataset.id === id);
      if (id) card?.scrollIntoView({ block: "nearest" });
    }

    function details(node) {
      if (!node) return "<h3>还没解决的问题</h3>" + nodes.filter(n => n.type === "问题" && !n.solved)
        .map(n => `<div>${nodeButton(n)}</div>`).join("");
      const { id } = node;
      const edges = state.growth.edges.filter(edge => edge.from === id || edge.to === id);
      const primary = mainOwner(state.growth, id);
      const belongs = edges.filter(e => e.type === "组成" && e.from === id).sort((a, b) => (b.to === primary) - (a.to === primary));
      const parts = edges.filter(e => e.type === "组成" && e.to === id);
      const incoming = edges.filter(e => e.type === "演进" && e.to === id);
      const section = (title, rows) => rows.length ? `<section><h4>${title}</h4>${rows.join("")}</section>` : "";
      const direct = (edge, extra = "") => {
        const peer = other(edge, id);
        const index = state.growth.edges.indexOf(edge);
        return `<div>${nodeButton(peer)} <small>${esc(edge.type)}${edge.why ? " · 为什么：" + esc(edge.why) : ""}</small> ${extra}
          <button class="plain link" data-edit-edge="${index}" aria-label="修改与 ${esc(peer.title)} 的关系">修改</button>
          <button class="plain link" data-unlink="${index}" aria-label="断开与 ${esc(peer.title)} 的关系">断开</button></div>`;
      };
      const origins = [...ancestors(state.growth, id)].filter(key => !parts.some(e => e.from === key) || incoming.some(e => e.from === key))
        .map(byId).sort((a, b) => a.formed.localeCompare(b.formed)).map(n => {
          const edge = incoming.find(e => e.from === n.id);
          return edge ? direct(edge) : `<div>${nodeButton(n)}</div>`;
        });
      return `<h3>${esc(node.title)}</h3>
        <small>${esc([labels[statusOf(node)], node.formed, projectName(node.projectId), node.tags.join("、")].filter(Boolean).join(" · "))}</small>
        <p>${esc(node.body)}</p><div class="row">
        <button class="plain link" data-growth-action="edit">编辑</button>
        ${node.type === "问题" ? `<button class="plain link" data-growth-action="toggle">${toggleLabel(node)}</button>` : ""}
        <button class="plain link" data-growth-action="link">添加关系</button>
        ${graphMode ? '<button class="plain link" data-growth-action="near">只看它周围</button>' : ""}
        ${graphMode && summaries.has(id) ? '<button class="plain link" data-growth-action="expand">展开它的组成</button>' : ""}
        <button class="plain link" data-growth-action="combine">合并</button>
        <button class="plain link" data-growth-action="remove">删除</button></div>
        ${section("归属", belongs.map(e => direct(e, belongs.length < 2 ? "" : e.to === primary ? "<small>主要归属</small>" :
          `<button class="plain link" data-main="${esc(e.to)}">设为主要归属</button>`)))}
        ${section("组成", parts.map(e => direct(e)))}
        ${graphMode ? section("共用的节点", sharing.map(({ node: peer, count }) =>
          `<div>${nodeButton(peer)} <small>共用 ${count} 个</small></div>`)) : ""}
        ${section("来路", origins)}
        ${section("后来", edges.filter(e => e.type === "演进" && e.from === id).map(e => direct(e)))}
        ${section("对照与相关", edges.filter(e => !directed(e.type)).map(e => direct(e)))}
        ${section("依据", [...(sources.get(id)?.values() ?? [])].map(line => `<p>${esc(line)}</p>`))}`;
    }

    async function persist(changes, label, id = selectedId, focusParent) {
      busy = true;
      try {
        if (!await save(changes, label)) return false;
        if (dialog.open) dialog.close();
        const moved = id !== selectedId;
        selectedId = id;
        destination = focusParent;
        refresh();
        destination = undefined;
        if (id && moved && !graphMode) select(id);
        return true;
      } finally { busy = false; }
    }

    const nodeChanges = node => ({ growth: { ...state.growth, nodes: merge(nodes, [node]) } });

    function popup(title, content, submit, label = "确定") {
      dialog.innerHTML = `<form><h3>${title}</h3>${content}<p role="alert"></p>
        <div class="end row"><button class="primary-button">${label}</button>
        <button type="button" class="secondary-button" ${label === "删除" ? "autofocus" : ""}>取消</button></div></form>`;
      const form = dialog.querySelector("form");
      form.querySelector("[type=button]").onclick = () => { if (!busy) dialog.close(); };
      form.onsubmit = async event => {
        event.preventDefault();
        if (busy) return;
        const alert = form.querySelector("[role=alert]");
        const result = submit(form);
        if (!result) return;
        if (result.error) {
          alert.textContent = result.error;
          return;
        }
        // 小球撤销可能使整个成长节点或关系集合过期。
        if (stale()) {
          dialog.close();
          return notify("工作记录刚有更新，请重新操作。");
        }
        const button = form.querySelector(".primary-button");
        button.disabled = true;
        try {
          if (!await persist(result.changes, result.label, result.id, result.destination)) alert.textContent = "保存失败，请重试";
        } catch {
          alert.textContent = "保存失败，请重试";
        } finally { button.disabled = false; }
      };
      dialog.showModal();
      return form;
    }

    function level(action, ids, target) {
      if (!ids.length && selectedId) ids = [selectedId];
      if (ids.some(id => !selection.visible.has(id))) return notify("请重新选择当前可见的节点。");
      const path = graphMode ? graph.path() : null;
      const {parent,error} = levelContext(hierarchy,ids,path);
      if (error) return notify(error);
      if (action === "解散") return dissolveDialog(ids,parent);
      if (action === "组合") return edit(undefined,{ids,parent});
      if (action === "移入" && !target) return moveDialog(ids,parent);
      if (action === "移出") {
        if (!parent) return notify("已在高层，无需移出。");
        if (!path && hierarchy.parents.get(parent)?.size > 1) return notify("多重归属请在对应子图中操作。");
        target = path ? path.at(-2) : mainOwner(state.growth,parent);
      }
      const changes = regroup(state.growth,ids,parent,target);
      if (changes.error) return notify(changes.error);
      return persist(changes,action+"成长节点",null,target);
    }

    function dissolveDialog(ids,destination) {
      const [id] = ids;
      const children = hierarchy.parts.get(id);
      if (ids.length !== 1 || !children) return notify("请选择一个有子节点的综合结果。");
      const label = destination ? "「"+esc(byId(destination).title)+"」" : "高层";
      return popup("解散「"+esc(byId(id).title)+"」",
        `<p>移出全部 ${children.length} 个直属子节点，保留父节点及其他关系。</p>
         <p>移至${label}。仍有其他归属的节点会保留原归属。</p>`, () => {
          const changes = regroup(state.growth,children,id,destination);
          return changes.error ? changes : {changes,label:"解散成长节点",id:null};
        }, "确认解散");
    }

    function moveDialog(ids,parent) {
      const targets = moveTargets(nodes,hierarchy,ids,parent);
      if (!targets.length) return notify("没有可移入的结果。");
      const form = popup("移入已有结果（"+ids.length+" 个节点）",picker,() => {
        const to = form.querySelector('[name="peer"]:checked')?.value;
        if (!to) return {error:"请选择目标结果"};
        const changes = regroup(state.growth,ids,parent,to);
        return changes.error ? changes : {changes,label:"移入成长节点",id:to,destination:to};
      },"确认移入");
      pick(form,targets,new Set(),false);
      form.querySelector("input").focus();
    }

    function edit(node, group) {
      const lines = [...(sources.get(node?.id)?.values() ?? [])];
      const title = group ? "组合 "+group.ids.length+" 个节点为新结果" : (node ? "编辑" : "新建")+"成长节点";
      const form = popup(title, `${fields(node, esc)}
        <label>来源项目 <select name="projectId"><option value="">${unassigned}</option>
        ${[...projects.values()].map(project => `<option value="${esc(project.node.id)}"
          ${project.node.id === node?.projectId ? "selected" : ""}>${esc(project.title)}${workTree.archivedAncestor(project.node) ? "（已归档）" : ""}</option>`).join("")}</select></label>
        ${lines.length ? "<h3>依据</h3>" + lines.map(line => `<p>${esc(line)}</p>`).join("") : ""}`, form => {
        const updated = read(form, node);
        if (!updated) return void form.elements.title.focus();
        if (group) {
          updated.type = "结果";
          const changes = regroup(state.growth,group.ids,group.parent,updated.id,updated);
          return changes.error ? changes : { changes,id:updated.id,label:"组合成长节点",destination:updated.id };
        }
        if (updated.type === "问题" && summaries.has(updated.id)) return { error: summaryError };
        return { changes: nodeChanges(updated), id: updated.id, label: node ? "修改成长节点" : "新增成长节点" };
      });
      if (group) form.elements.type.disabled = true;
      bindTags(form, nodes);
    }

    const picker = '<input type="search" aria-label="查找节点" placeholder="查找节点"><div class="growth-picker"></div>';
    function pick(form, candidates, chosen, multiple, change = () => {}) {
      const input = form.querySelector("[type=search]");
      const list = form.querySelector(".growth-picker");
      const show = () => {
        list.innerHTML = filter(candidates, { query: input.value, projectName }).map(n =>
          `<label><input type="${multiple ? "checkbox" : "radio"}" name="peer" value="${esc(n.id)}"
          ${chosen.has(n.id) ? "checked" : ""}> ${esc(n.title)} <small>${esc(projectName(n.projectId))}</small></label>`).join("");
      };
      list.onchange = ({ target }) => {
        if (!multiple) chosen.clear();
        if (target.checked) chosen.add(target.value);
        else chosen.delete(target.value);
        change();
      };
      input.oninput = show;
      show();
    }

    function relation(node, edge) {
      const options = [
        ["演进", true, "来路：从所选节点发展到这里"], ["演进", false, "后来：从这里发展到所选节点"],
        ["组成", false, "归属：这里是所选节点的一部分"], ["组成", true, "组成：所选节点是这里的一部分"],
        ["对照", false, "对照：放在一起比较"], ["相关", false, "相关：有联系，还说不清"],
      ].filter(([type, reverse]) => !(node.type === "问题" && type === "组成" && reverse));
      const initial = edge ? options.findIndex(([type, reverse]) =>
        type === edge.type && (!directed(type) || reverse === (edge.to === node.id))) : 0;
      const chosen = new Set(edge ? [other(edge, node.id).id] : []);
      const form = popup(edge ? "修改关系" : "添加关系", `<label>关系 <select name="relation" aria-label="关系">
        ${options.map(([, , label], i) => `<option value="${i}" ${i === initial ? "selected" : ""}>${label}</option>`).join("")}</select></label>
        ${edge ? `<p>${esc(other(edge, node.id).title)}</p>` : picker}
        <label>为什么<input name="why" value="${esc(edge?.why ?? "")}"></label>`, form => {
        if (!chosen.size) return { error: "请选择节点" };
        const [type, reverse] = options[form.elements.relation.value];
        const why = form.elements.why.value.trim();
        const additions = [...chosen].map(id => ({type, from: reverse ? id : node.id, to: reverse ? node.id : id, why}));
        const moved = edge && !same(edge, additions[0]);
        if (moved && state.growth.edges.some(old => same(old, additions[0]))) return { error: "已有这种关系，请直接修改那一条" };
        const base = moved ? unlink(state.growth, edge).growth : state.growth;
        const result = link(base, additions, {editing: Boolean(edge)});
        return result.error ? result : { changes: result, label: edge ? "修改成长关系" : "添加成长关系" };
      });
      if (!edge) pick(form, nodes.filter(n => n !== node), chosen, true);
    }

    function combineDialog(node) {
      const chosen = new Set();
      let preview;
      const form = popup("合并节点", picker + `<div class="growth-keep"></div><p>合并后可撤销，仅保留本次运行的最近 ${DailyHistory.HISTORY_LIMIT} 步。</p>`, () =>
        preview ? { ...preview, id: form.elements.keep.value, label: "合并成长节点" } : { error: "请选择节点" });
      const keep = form.querySelector(".growth-keep");
      function update() {
        const peer = byId([...chosen][0]);
        keep.innerHTML = [node, peer].map((n, i) => `<label><input type="radio" name="keep" value="${esc(n.id)}"
          ${i === 0 ? "checked" : ""}> 保留「${esc(n.title)}」</label>`).join("") + '<p class="growth-impact"></p>';
        count();
      }
      function count() {
        const peer = [...chosen][0];
        const target = form.elements.keep.value;
        preview = combine(state, target === node.id ? peer : node.id, target);
        const { impact, error } = preview;
        keep.querySelector(".growth-impact").textContent = error ?? `转入关系 ${impact.edges} 条，依据 ${impact.records} 条`;
        form.querySelector("[role=alert]").textContent = "";
      }
      keep.onchange = count;
      pick(form, nodes.filter(n => n !== node && n.type === node.type), chosen, false, update);
    }

    function removeDialog(node) {
      const result = remove(state, node.id);
      const { edges, records, reopened } = result.impact;
      popup("删除节点", `<p>${esc(node.title)}</p>${edges.slice(0, 8).map(edge =>
        `<div>${esc(edge.type)} · ${esc(other(edge, node.id).title)}</div>`).join("")}
        ${edges.length > 8 ? `<div>等 ${edges.length} 条</div>` : ""}
        <p>断开关系 ${edges.length} 条，依据 ${records} 条，其中 ${reopened} 条回到未处理。</p>
        ${summaries.has(node.id) ? "<p>组成它的节点都保留</p>" : ""}<p>删除后可撤销，仅保留本次运行的最近 ${DailyHistory.HISTORY_LIMIT} 步。</p>`,
      () => ({ ...result, id: null, label: "删除成长节点" }), "删除");
    }

    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    search.oninput = event => { if (!event.isComposing) draw(); };
    search.oncompositionend = tag.onchange = status.onchange = draw;
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape" || root.closest("[hidden]") || document.querySelector("dialog[open]") || busy) return;
      if (tools.active()) tools.reset();
      else if (selectedId) select(null);
    });
    root.onclick = event => {
      if (busy || dialog.contains(event.target)) return;
      const button = event.target.closest("button");
      const data = button?.dataset ?? {};
      if (data.display) {
        displayMode = data.display;
        return draw();
      }
      if (button?.matches(".growth-new")) return edit();
      if (data.select !== undefined) return select(data.select);
      const card = event.target.closest("article[data-id]");
      if (card) {
        const node = byId(card.dataset.id);
        if (button?.matches(".growth-toggle")) return persist(nodeChanges({ ...node, solved: !node.solved }), "修改问题状态");
        return select(selectedId === node.id ? null : node.id);
      }
      const node = byId(selectedId);
      if (!node) return;
      if (data.main !== undefined) return persist(nodeChanges({ ...node, mainId: data.main }), "修改主要归属");
      if (data.unlink !== undefined) return event.detail > 1 ? undefined : persist(unlink(state.growth, state.growth.edges[data.unlink]), "断开成长关系");
      if (data.editEdge !== undefined) return relation(node, state.growth.edges[data.editEdge]);
      if (data.growthAction === "near" || data.growthAction === "expand") return graph.open(node.id, data.growthAction === "near");
      if (data.growthAction === "edit") return edit(node);
      if (data.growthAction === "toggle") return persist(nodeChanges({ ...node, solved: !node.solved }), "修改问题状态");
      if (data.growthAction === "link") return relation(node);
      if (data.growthAction === "combine" || data.growthAction === "remove") {
        const message = blocked();
        if (message) return notify(message);
        return data.growthAction === "combine" ? combineDialog(node) : removeDialog(node);
      }
    };
    return { render };
  }
  return { parseTags, merge, filter, fields, bindTags, read, owners, mainOwner, ancestors, incomingIndex, reachable, link, unlink, regroup, remove, combine, summaryError, create };
})();
if (typeof module !== "undefined") module.exports = DailyGrowth;
