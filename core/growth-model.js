const GrowthModel = (() => {
  const parseTags = text => [...new Set(text.split(/[、，,]/).map(tag => tag.trim()).filter(Boolean))];
  const availableTags = nodes => [...new Set(nodes.flatMap(node => node.tags))].sort();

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
  return { parseTags, availableTags, merge, filter, directed, same, owners, mainOwner, ancestors, incomingIndex, reachable, membership, levelContext, moveTargets, link, unlink, regroup, remove, combine, summaryError };
})();
if (typeof module !== "undefined") module.exports = GrowthModel;
