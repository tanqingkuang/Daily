const GrowthGraph = (() => {
  const growthApi = typeof module !== 'undefined' && module.exports ? require('./growth-model') : GrowthModel;
  const {layout,W,H,directed} = typeof module === "undefined" ? GrowthLayout : require("./growth-layout");
  const LIMIT = 30;

  function composition(edges) {
    const parts = growthApi.incomingIndex(edges,'组成');
    const contents = new Map();
    for (const id of parts.keys()) {
      contents.set(id,growthApi.reachable(parts,id));
    }
    return {parts,contents};
  }

  function projectEdges(edges, representatives) {
    const groups = new Map();
    for (const edge of edges) {
      if (edge.type === '组成') continue;
      const a = representatives.get(edge.from), b = representatives.get(edge.to);
      // A relation inside one container is shown only when that container opens.
      if (!a?.length || !b?.length || a.some(id => b.includes(id))) continue;
      const type = edge.type, from = a[0], to = b[0];
      const key = JSON.stringify([type,...(directed(type) ? [from,to] : [from,to].sort())]);
      if (!groups.has(key)) groups.set(key, {type,from,to,sources:[],lifted:false});
      const group = groups.get(key);
      group.sources.push(edge);
      if (edge.from !== from || edge.to !== to) group.lifted = true;
    }
    return [...groups.values()];
  }

  function neighborhood(growth, id, depth) {
    if (!growth.nodes.some(node => node.id === id)) return [];
    const seen = new Set([id]);
    for (let step=0; step<depth; step++) {
      const frontier = new Set(seen);
      for (const {from,to} of growth.edges) {
        if (frontier.has(from)) seen.add(to);
        if (frontier.has(to)) seen.add(from);
      }
      if (seen.size === frontier.size) break;
    }
    return [...seen];
  }
  function scene(growth, {view, trail = [], near}) {
    const {nodes} = growth;
    const byId = new Map(nodes.map(node => [node.id,node]));
    const edges = growth.edges.filter(({from,to}) => byId.has(from) && byId.has(to));
    const {parts,contents} = composition(edges);
    const sub = trail.at(-1);
    let visible = nodes;
    if (view === 'near' && byId.has(near?.id)) {
      const ids = new Set(neighborhood(growth,near.id,near.depth));
      visible = nodes.filter(node => ids.has(node.id));
    } else if (view !== 'all') {
      const children = new Set(parts.get(sub));
      const nested = new Set([...parts.values()].flat());
      visible = nodes.filter(({id}) => children.size ? children.has(id) : !nested.has(id));
    }

    const reps = new Map(visible.map(({id}) => [id,[id]]));
    if (view !== 'all' && view !== 'near') {
      for (const parent of visible) {
        for (const id of contents.get(parent.id) ?? []) {
          if (!reps.has(id)) reps.set(id,[]);
          if (reps.get(id)[0] !== id) reps.get(id).push(parent.id);
        }
      }
      // Shared members project to their primary visible owner.
      for (const [id, candidates] of reps) {
        if (candidates.length < 2) continue;
        let owner = id;
        const seen = new Set();
        while (owner !== undefined && !candidates.includes(owner) && !seen.has(owner)) {
          seen.add(owner);
          owner = growthApi.mainOwner(growth,owner);
        }
        if (candidates.includes(owner)) reps.set(id,[owner,...candidates.filter(id => id !== owner)]);
      }
    }
    return {visible, shown:projectEdges(edges,reps), contents};
  }




  const kinds = [
    ['演进','#526b84',''], ['跨层','#08786e','9 4 2 4'],
    ['对照','#7954a3','6 4'], ['相关','#647181','2 4']
  ];
  const marker = type => 'growth-arrow-' + kinds.findIndex(kind => kind[0] === type);
  const edgeLine = ([type,color,dash], path, arrow) =>
    `<path class="growth-line" d="${path}" stroke="${color}" stroke-dasharray="${dash}" ${arrow ? `marker-end="url(#${marker(type)})"` : ''}/>`;
  const legend = kinds.map(kind => `<small><svg width="31" height="12" viewBox="0 0 31 12" aria-hidden="true">
    ${edgeLine(kind,'M1 6 H25',false)}${directed(kind[0]) ? `<path d="M23 2 L30 6 L23 10 Z" fill="${kind[1]}"/>` : ''}</svg> ${kind[0]}</small>`).join('');
  const empty = '还没有成长节点。可以在这里新建，也可以在项目复盘里提炼。';

  function create(root, {escape: esc, onSelect, onPaint, onChange = () => {}, projectName = () => '不属于任何项目'}) {
    root.innerHTML = `<div class="growth-segment" role="group" aria-label="图谱范围">
      <button data-scope="all">全部铺开</button><button data-scope="top">先看高层</button></div>
      <nav aria-label="子图路径" hidden></nav><p class="growth-no-relations" title="选择关系后依次点两个节点，或拖到另一个结果上建立组成关系" hidden>暂无节点关系</p>
      <p class="growth-empty" hidden>${empty}</p>
      <div class="growth-scroll"><div class="growth-canvas" aria-label="成长图谱"></div></div>`;
    const scroll = root.querySelector('.growth-scroll'), canvas = root.querySelector('.growth-canvas');
    const nav = root.querySelector('nav');
    let growth, selected, matches, view, trail = [], near, previous, current, byId;
    let painted, lastWidth, lastHeight, frame, pendingReveal, resetScroll;
    const defs = kinds.filter(([type]) => directed(type) || type === '跨层').map(([type,color]) =>
      `<marker id="${marker(type)}" markerWidth="8" markerHeight="8" refX="8" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L8 4 L0 8 Z" fill="${color}"/></marker>`).join('');

    function drawRelation(edge, path) {
      const kind = kinds.find(([type]) => type === (edge.lifted ? '跨层' : edge.type));
      const title = edge.sources.map(({type,from,to,why}) =>
        `${type}：${byId.get(from).title} ${directed(type) ? '→' : '↔'} ${byId.get(to).title}${why ? ' · '+why : ''}`).join('\n');
      return `<g class="growth-edge${edge.lifted ? ' lifted' : ''}"><title>${esc(title)}</title>
        ${edgeLine(kind,path,directed(edge.type))}
        <path d="${path}" fill="none" stroke="transparent" stroke-width="12" pointer-events="stroke"/></g>`;
    }

    function caption(node) {
      const count = growthApi.owners(growth,node.id).length;
      const shared = count > 1 ? '属于 '+count+' 处' : '';
      const members = current.contents.get(node.id);
      if (view !== 'top' || node.id === trail.at(-1) || !members) return shared;
      const open = [...members].filter(id => byId.get(id).type === '问题' && !byId.get(id).solved).length;
      return '含 '+members.size+(open ? ' · '+open+' 未解决' : '')+(shared ? ' · '+shared : '');
    }

    function draw() {
      const width = scroll.clientWidth, height = scroll.clientHeight;
      if (!current || !width || root.closest('[hidden]')) return;
      const {visible,shown,contents} = current;
      if (painted !== current || width !== lastWidth || height !== lastHeight) {
        const focused = canvas.contains(document.activeElement) ? document.activeElement.dataset.node : undefined;
        const left = scroll.scrollLeft, top = scroll.scrollTop;
        const placed = layout(visible,shown,width,height);
        canvas.style.width = Math.max(width,placed.width)+'px';
        canvas.style.height = Math.max(height,placed.height)+'px';
        canvas.innerHTML = `<svg width="${placed.width}" height="${placed.height}" aria-hidden="true"><defs>${defs}</defs>
          ${placed.separators.map(y => `<path d="M0 ${y} H${placed.width}" stroke="#edf3f8"/>`).join('')}
          ${shown.map((edge,i) => drawRelation(edge,placed.paths[i])).join('')}</svg>
          <div class="growth-axis">${view === 'top' && !trail.length ? '<small class="growth-note">双击深蓝卡片看它由什么组成</small>' : ''}
          ${placed.marks.map(([x,y,label]) => `<span style="left:${x}px;top:${y}px">${label}</span>`).join('')}</div>
          ${placed.label === undefined ? '' : `<small class="growth-note" style="top:${placed.label}px">还没有连上来路的节点</small>`}
          ${visible.map(node => {
            const [x,y] = placed.positions.get(node.id);
            const badge = caption(node);
            const [kind,label] = node.type === '问题' ? node.solved ? ['solved','已解决的问题'] : ['open','未解决的问题'] :
              contents.has(node.id) ? ['summary','综合结果'] : ['result','结果'];
            const description = esc([label,node.title,projectName(node.projectId),
              node.formed ? node.formed.length === 4 ? node.formed+' 年' : node.formed.replace('Q',' Q') : '时间不详',badge].filter(Boolean).join(' · '));
            return `<button draggable="true" class="growth-node ${kind}" data-node="${esc(node.id)}" style="left:${x-W/2}px;top:${y-H/2}px"
              title="${description}" aria-label="${description}"><strong>${esc(node.title)}</strong>${badge ? `<small>${esc(badge)}</small>` : ''}</button>`;
          }).join('')}`;
        scroll.scrollLeft = resetScroll ? 0 : left;
        scroll.scrollTop = resetScroll ? 0 : top;
        resetScroll = false;
        card(focused)?.focus({preventScroll:true});
        onPaint();
        painted = current;
        lastWidth = width;
        lastHeight = height;
      }

      const route = selected ? growthApi.ancestors(growth,selected) : new Set();
      if (selected) route.add(selected);
      const nearby = new Set(route);
      if (near && selected === near.id) visible.forEach(node => nearby.add(node.id));
      for (const {from,to} of shown) {
        if (from === selected) nearby.add(to);
        if (to === selected) nearby.add(from);
      }
      const passes = id => matches(byId.get(id)) || view === 'top' && id !== trail.at(-1) &&
        [...(contents.get(id) ?? [])].some(member => matches(byId.get(member)));
      for (const button of canvas.querySelectorAll('[data-node]')) {
        const id = button.dataset.node;
        button.classList.toggle('dim',id !== near?.id && (selected ? !nearby.has(id) : !passes(id)));
        button.setAttribute('aria-pressed',id === selected);
      }
      canvas.querySelectorAll('g.growth-edge').forEach((path,i) => {
        const {type,from,to} = shown[i];
        const incident = from === selected || to === selected;
        const hot = directed(type) && route.has(from) && route.has(to);
        path.classList.toggle('hot',hot);
        path.classList.toggle('dim',selected ? !hot && !incident : !passes(from) || !passes(to));
      });
      if (pendingReveal) {
        const target = card(pendingReveal);
        if (target) {
          const scale = Number(canvas.style.zoom) || 1;
          const x = target.offsetLeft*scale, y = target.offsetTop*scale;
          if (x < scroll.scrollLeft) scroll.scrollLeft = x;
          else if (x+W*scale > scroll.scrollLeft+width) scroll.scrollLeft = x+W*scale-width;
          if (y < scroll.scrollTop+68*scale) scroll.scrollTop = Math.max(0,y-76*scale);
          else if (y+H*scale > scroll.scrollTop+height) scroll.scrollTop = y+H*scale-height;
        }
        pendingReveal = undefined;
      }
    }

    function card(id) {
      return [...canvas.querySelectorAll('[data-node]')].find(button => button.dataset.node === id);
    }

    function schedule() {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => { frame = undefined; draw(); });
    }

    function updateScene() {
      current = scene(growth,{view,trail,near});
    }

    function exitNear() {
      [view,trail] = previous;
      near = previous = undefined;
    }

    function enterNear(id) {
      previous ??= [view,trail];
      view = 'near';
      trail = [];
      near = {id,depth:2};
    }

    function ensureVisible(id, fromList = false) {
      if (!byId?.has(id)) return;
      if (!current.visible.some(node => node.id === id)) {
        if (!fromList && growth.nodes.length > LIMIT) enterNear(id);
        else showLevel(id);
        updateScene();
      }
      pendingReveal = id;
    }

    function parentPath(id) {
      const path = [];
      const seen = new Set([id]);
      for (let parent = growthApi.mainOwner(growth,id); parent && !seen.has(parent); parent = growthApi.mainOwner(growth,parent)) {
        seen.add(parent);
        path.unshift(parent);
      }
      return path;
    }

    function showLevel(id) {
      view = 'top';
      near = previous = undefined;
      trail = parentPath(id);
    }

    function render(next, options) {
      if (growth !== next) {
        growth = next;
        byId = new Map(growth.nodes.map(node => [node.id,node]));
        view ??= 'top';
        if (near && !byId.has(near.id)) exitNear();
        if (options.destination && byId.has(options.destination) &&
            (view !== 'top' || !current?.visible.some(node => node.id === options.destination))) showLevel(options.destination);
        const summaries = new Set(growth.edges.filter(edge => edge.type === '组成').map(edge => edge.to));
        const repair = path => {
          const last = path.findLast(id => byId.has(id) && summaries.has(id));
          if (!last) return [];
          const prefix = path.slice(0,path.indexOf(last)+1);
          // A shared node can have several valid paths. Keep the user's path while its edges exist.
          const valid = prefix.every((id,i) => {
            const parents = growthApi.owners(growth,id);
            return i ? parents.includes(prefix[i-1]) : !parents.length;
          });
          return valid ? prefix : [...parentPath(last),last];
        };
        trail = repair(trail);
        if (previous) previous[1] = repair(previous[1]);
        updateScene();
      }
      if (options.selected && (options.fromList || selected !== options.selected)) ensureVisible(options.selected, options.fromList);
      selected = options.selected;
      matches = options.matches;
      root.querySelectorAll('[data-scope]').forEach(button => button.setAttribute('aria-pressed',button.dataset.scope === view));
      nav.hidden = !trail.length && !near;
      const info = near ? `以『${esc(byId.get(near.id).title)}』为中心 · ${near.depth} 步 · 显示 ${current.visible.length} / 总数 ${growth.nodes.length}
        <button data-near="less" ${near.depth <= 1 ? 'disabled' : ''}>少一步</button>
        <button data-near="more" ${neighborhood(growth,near.id,near.depth+1).length === current.visible.length ? 'disabled' : ''}>再往外一步</button>
        <button data-near="exit">退出</button>` :
        trail.length ? ['高层',...trail.map(id => byId.get(id).title)].map((title,index) =>
          `<button data-back="${index}">${esc(title)}</button>`).join(' / ') : '';
      if (nav.innerHTML !== info) {
        const index = [...nav.children].indexOf(document.activeElement);
        nav.innerHTML = info;
        if (index >= 0) nav.children[index]?.focus();
      }
      root.querySelector('.growth-no-relations').hidden = !growth.nodes.length || !!growth.edges.length;
      root.querySelector('.growth-empty').hidden = !!growth.nodes.length;
      scroll.hidden = !growth.nodes.length;
      schedule();
      const members = current.contents.get(selected);
      return members ? current.visible.flatMap(node => {
        const other = current.contents.get(node.id);
        if (node.id === selected || !other || other.has(selected) || members.has(node.id)) return [];
        const count = [...members].filter(id => other.has(id)).length;
        return count ? [{node,count}] : [];
      }) : [];
    }

    function change(id = selected) {
      resetScroll = true;
      pendingReveal = undefined;
      updateScene();
      render(growth,{selected,matches});
      if (id && current.visible.some(node => node.id === id)) {
        if (id !== selected) onSelect(id);
        else onChange();
      } else if (selected) onSelect('');
      else onChange();
    }

    function open(id, around = false) {
      if (!byId?.has(id)) return;
      if (around) enterNear(id);
      else {
        if (!current.contents.has(id)) return;
        if (view !== 'top' || !current.visible.some(node => node.id === id)) showLevel(id);
        const index = trail.indexOf(id);
        trail = index < 0 ? [...trail,id] : trail.slice(0,index+1);
        view = 'top';
        near = previous = undefined;
      }
      change(id);
    }

    root.addEventListener('click',event => {
      const button = event.target.closest('button');
      if (!button) return;
      const {node,scope,back,near: action} = button.dataset;
      if (node !== undefined) {
        if (event.detail < 2) onSelect(node === selected ? '' : node);
        return;
      }
      if (action === 'exit') exitNear();
      else if (action) near.depth += action === 'less' ? -1 : 1;
      else {
        view = scope ?? 'top';
        trail = back === undefined ? [] : trail.slice(0,Number(back));
        near = previous = undefined;
      }
      change();
    });
    canvas.addEventListener('dblclick',event => {
      const id = event.target.closest('[data-node]')?.dataset.node;
      if (id !== undefined) open(id);
    });
    new ResizeObserver(schedule).observe(scroll);
    window.addEventListener('resize',schedule);
    return {render,open, visibleIds: () => new Set(current.visible.map(node => node.id)),
      path: () => view === 'top' ? [...trail] : null};
  }

  return {LIMIT,scene,neighborhood,layout,create,legend,empty};
})();
if (typeof module !== 'undefined') module.exports = GrowthGraph;
