const GrowthGraph = (() => {
  const growthApi = typeof module !== 'undefined' && module.exports ? require('./growth') : DailyGrowth;
  const W = 140, H = 44, ROW = 76, COL = 164, LIMIT = 30;
  const directed = type => type === '演进' || type === '组成';
  const quarter = ({formed}) => formed ? Number(formed.slice(0,4))*4 + (formed.length === 4 ? 1.5 : Number(formed.at(-1))-1) : Infinity;
  const chronological = list => [...list].sort((a,b) => quarter(a) - quarter(b));

  function composition(edges) {
    const parts = new Map();
    const predecessors = new Map();
    for (const [type,from,to] of edges) {
      const index = type === '组成' ? parts : type === '演进' ? predecessors : null;
      if (!index) continue;
      if (!index.has(to)) index.set(to,[]);
      index.get(to).push(from);
    }
    const isSummary = id => parts.has(id);
    const contents = new Map();
    for (const id of parts.keys()) {
      const seen = new Set([id]);
      const pending = [...parts.get(id)];
      while (pending.length) {
        const item = pending.pop();
        if (seen.has(item)) continue;
        seen.add(item);
        pending.push(...(parts.get(item) || []));
        pending.push(...(predecessors.get(item) || []).filter(from => !isSummary(from)));
      }
      seen.delete(id);
      contents.set(id,seen);
    }
    return {parts,contents};
  }

  function uniqueEdges(input) {
    const seen = new Set();
    return input.filter(([type,from,to]) => {
      const key = JSON.stringify([type,...(directed(type) ? [from,to] : [from,to].sort())]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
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
    const edges = uniqueEdges(growth.edges.filter(({from,to}) => byId.has(from) && byId.has(to))
      .map(({type,from,to,why}) => [type,from,to,why]));
    const {parts,contents} = composition(edges);
    const mainOwner = id => growthApi.mainOwner(growth,id);
    const valid = trail.findIndex(id => !parts.has(id));
    if (valid >= 0) trail = trail.slice(0,valid);
    if (view !== 'near' || !byId.has(near?.id)) near = undefined;
    const sub = near ? undefined : trail.at(-1);
    const pool = near ? new Set(neighborhood(growth,near.id,near.depth)) : sub === undefined ? new Set(nodes.map(node => node.id)) : new Set([...contents.get(sub),sub]);
    if (sub !== undefined) {
      for (const [type,from,to] of edges) {
        if (type === '演进' && (from === sub || contents.get(sub).has(from)) && byId.get(to).type === '问题') pool.add(to);
      }
    }
    const retained = new Set([sub,...(parts.get(sub) || [])]);
    const hidden = new Set();
    if (view === 'top') {
      for (const id of pool) {
        if (!retained.has(id) && [...pool].some(parent => parent !== sub && contents.get(parent)?.has(id) && !contents.get(id)?.has(parent))) hidden.add(id);
      }
    }
    const visible = nodes.filter(node => pool.has(node.id) && !hidden.has(node.id));
    // 收起来的卡片由哪些看得见的综合结果代表，主要归属排在最前
    const endpoints = id => {
      if (!pool.has(id)) return [];
      if (!hidden.has(id)) return [id];
      const exposed = [...pool].filter(parent => parent !== sub && !hidden.has(parent) && contents.get(parent)?.has(id));
      if (!exposed.length) return sub !== undefined && contents.get(sub).has(id) ? [sub] : [];
      let home = id;
      for (const seen = new Set(); home !== undefined && !exposed.includes(home) && !seen.has(home); home = mainOwner(home)) seen.add(home);
      return exposed.includes(home) ? [home,...exposed.filter(parent => parent !== home)] : exposed;
    };
    const lifted = new Map([...pool].map(id => [id,endpoints(id)]));
    // 两端能归到同一张综合结果时，这条线属于它的内部；共用不等于互为组成，不能画成综合结果之间的线
    const drawn = uniqueEdges(edges.flatMap(([type,from,to,why]) => {
      const a = lifted.get(from) || [], b = lifted.get(to) || [];
      return a.length && b.length && !a.some(id => b.includes(id)) ? [[type,a[0],b[0],why]] : [];
    }));
    // 每张卡片平时只画一条组成线：当前展开的综合结果优先，其次主要归属；其余选中时才亮出来
    const targets = new Map();
    for (const [type,from,to] of drawn) if (type === '组成') targets.set(from,[...(targets.get(from) || []),to]);
    const main = from => [sub,mainOwner(from)].find(id => targets.get(from).includes(id)) ?? targets.get(from)[0];
    const secondary = ([type,from,to]) => type === '组成' && to !== main(from);
    const relation = ([type,from,to,why]) => ({type,from,to,why});
    return {visible,shown:drawn.filter(edge => !secondary(edge)).map(relation),
      extra:drawn.filter(secondary).map(relation),contents};
  }

  function curve([x,y],[u,v],type) {
    if (Math.abs(u-x) >= W+30 || y === v) {
      const sign = Math.sign(u-x);
      x += sign*W/2;
      u -= sign*W/2;
      // 无方向的线错开卡片中点，免得和箭头重合；组成线靠近终点再转弯，免得擦过中间的卡片
      if (!directed(type)) { y += 12; v += 12; }
      const mid = type === '组成' ? u-sign*30 : (x+u)/2;
      return [[x,y],[mid,y],[mid,v],[u,v]];
    }
    if (directed(type)) { x += 18; u -= 18; }
    const sign = Math.sign(v-y);
    y += sign*H/2;
    v -= sign*H/2;
    const mid = (y+v)/2;
    return [[x,y],[x,mid],[u,mid],[u,v]];
  }

  const pathText = ([start,...rest]) => 'M'+start.join(' ')+' C'+rest.map(point => point.join(' ')).join(' ');

  function layout(items, edges, available, height) {
    const links = edges.map(({type,from,to}) => [type,from,to]);
    const candidate = wide => {
      const result = placeLayout(items,links,available,items,wide);
      const screens = Math.max(1,result.width/Math.max(1,available)) *
        Math.max(1,result.height/Math.max(1,height));
      result.stats = {...result.stats,wide,screens};
      return result;
    };
    const cost = ({stats}) => stats.screens + stats.pierced*0.05 + stats.crossings*0.01;
    const fitted = candidate(false), wide = candidate(true);
    return cost(wide) < cost(fitted) ? wide : fitted;
  }

  function placeLayout(items, links, available, domain, wide) {
    const dated = [...new Set(domain.map(quarter).filter(Number.isFinite).map(Math.floor))].sort((a,b) => a-b);
    const unknown = domain.some(node => !node.formed);
    const slots = new Map();
    const gaps = [];
    let column = Number(unknown);
    dated.forEach((q,i) => {
      const previous = dated[i-1];
      if (i && q-previous > 4) {
        gaps.push(column++);
      } else if (i) {
        for (let j=previous+1; j<q; j++) slots.set(j,column++);
      }
      slots.set(q,column++);
    });
    const step = wide ? COL : Math.min(W,Math.max(64,(available-COL)/Math.max(1,column-1)));
    const xAt = col => COL/2+step*col;
    const marks = unknown ? [[COL/2,46,'时间不详']] : [];
    const years = new Map();
    for (const [q,col] of slots) {
      const year = Math.floor(q/4);
      if (!years.has(year)) years.set(year,[]);
      years.get(year).push(col);
      marks.push([xAt(col),46,'Q'+(q%4+1)]);
    }
    for (const [year,cols] of years) marks.push([xAt((cols[0]+cols.at(-1))/2),28,year]);
    for (const col of gaps) marks.push([xAt(col),46,'⋯']);

    const ordered = chronological(items);
    const index = new Map(ordered.map((node,i) => [node.id,i]));
    const connections = links.map(([type,from,to]) => [type,index.get(from),index.get(to)]);
    const neighbors = ordered.map(() => []);
    const incoming = ordered.map(() => []);
    for (const [type,a,b] of connections) {
      if (!directed(type)) continue;
      neighbors[a].push(b);
      neighbors[b].push(a);
      incoming[b].push(a);
    }
    const groups = [], isolated = [], visited = new Set();
    ordered.forEach((node,i) => {
      if (!neighbors[i].length) {
        isolated.push(i);
      } else if (!visited.has(i)) {
        const group = [i];
        visited.add(i);
        for (const j of group) {
          for (const k of neighbors[j]) {
            if (visited.has(k)) continue;
            visited.add(k);
            group.push(k);
          }
        }
        groups.push(group.sort((a,b) => a-b));
      }
    });
    if (isolated.length) groups.push(isolated);
    const xs = ordered.map(node => {
      const q = quarter(node);
      return xAt(Number.isFinite(q) ? slots.get(Math.floor(q)) + q%1 : 0);
    });

    const rows = [];
    const fits = (group,i,row,skip) => group.every(j => j === i || j === skip || rows[j] !== row || Math.abs(xs[i]-xs[j]) >= COL);
    for (const group of groups) {
      let count = 0;
      for (const i of group) {
        const predecessors = incoming[i].filter(j => rows[j] !== undefined);
        const center = predecessors.length ? predecessors.reduce((sum,j) => sum+rows[j],0)/predecessors.length : 0;
        const choices = Array.from({length:count},(_,r) => r).sort((a,b) => Math.abs(a-center)-Math.abs(b-center));
        rows[i] = choices.find(r => fits(group,i,r)) ?? count++;
      }
    }

    function place() {
      const points = [], separators = [];
      let y = 80, count = 0, label;
      for (const group of groups) {
        if (count) {
          separators.push(y+14);
          y += 28;
        }
        if (group === isolated) {
          label = y;
          y += 34;
        }
        const used = [...new Set(group.map(i => rows[i]))].sort((a,b) => a-b);
        group.forEach(i => { points[i] = [xs[i],y+H/2+ROW*used.indexOf(rows[i])]; });
        y += ROW*used.length;
        count += used.length;
      }
      return {points,separators,label,height:y,rows:count};
    }
    const geometry = (points,e) => {
      const [type,a,b] = connections[e];
      const controls = curve(points[a],points[b],type);
      const samples = Array.from({length:13},(_,i) => {
        const t = i/12, s = 1-t;
        return controls[0].map((_,axis) => s*s*s*controls[0][axis]+3*s*s*t*controls[1][axis]+
          3*s*t*t*controls[2][axis]+t*t*t*controls[3][axis]);
      });
      return {controls,samples,minX:Math.min(...samples.map(p => p[0])),maxX:Math.max(...samples.map(p => p[0])),
        minY:Math.min(...samples.map(p => p[1])),maxY:Math.max(...samples.map(p => p[1]))};
    };
    // Clip each sampled segment to the card interior.
    function pierces(line,[x,y]) {
      if (line.maxX <= x-W/2 || line.minX >= x+W/2 || line.maxY <= y-H/2 || line.minY >= y+H/2) return false;
      return line.samples.some(([a,b],i) => {
        if (!i) return false;
        const [u,v] = line.samples[i-1];
        let lo = 0, hi = 1;
        for (const [origin,delta,min,max] of [[u,a-u,x-W/2,x+W/2],[v,b-v,y-H/2,y+H/2]]) {
          if (!delta) {
            if (origin <= min || origin >= max) return false;
            continue;
          }
          const first = (min-origin)/delta, last = (max-origin)/delta;
          lo = Math.max(lo,Math.min(first,last));
          hi = Math.min(hi,Math.max(first,last));
        }
        return lo < hi;
      });
    }
    const side = (a,b,c) => (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
    function crosses(a,b) {
      if (a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY) return false;
      return a.samples.some((p,i) => i && b.samples.some((q,j) => {
        if (!j) return false;
        const u = a.samples[i-1], v = b.samples[j-1];
        const s = side(u,p,v), t = side(u,p,q), r = side(v,q,u), w = side(v,q,p);
        return s*t <= 0 && r*w <= 0 && (s || t) && (r || w);
      }));
    }

    let placement = place();
    let lines = connections.map((_,e) => geometry(placement.points,e));
    function measure(points, paths, changed, affected) {
      let pierced = 0, crossings = 0, vertical = 0;
      const moved = changed.flatMap((value,i) => value ? [i] : []);
      connections.forEach(([,a,b],e) => {
        if (affected[e]) vertical += Math.abs(points[a][1]-points[b][1]);
        if (affected[e]) {
          for (let i=0; i<points.length; i++) {
            if (i !== a && i !== b && pierces(paths[e],points[i])) pierced++;
          }
        } else {
          for (const i of moved) if (pierces(paths[e],points[i])) pierced++;
        }
        for (let f=0; f<e; f++) {
          if (!affected[e] && !affected[f]) continue;
          const [,c,d] = connections[f];
          if (a !== c && a !== d && b !== c && b !== d && crosses(paths[e],paths[f])) crossings++;
        }
      });
      return {pierced,crossings,vertical};
    }
    const cost = (metrics,count) => 1000*metrics.pierced + 48*metrics.crossings + metrics.vertical/ROW + 5*count;
    function tryRows(i,row,j) {
      const previous = rows[i];
      rows[i] = row;
      if (j !== undefined) rows[j] = previous;
      const next = place();
      const changed = next.points.map((point,k) => point[1] !== placement.points[k][1]);
      const affected = connections.map(([,a,b]) => changed[a] || changed[b]);
      const paths = lines.map((line,e) => affected[e] ? geometry(next.points,e) : line);
      if (cost(measure(next.points,paths,changed,affected),next.rows) <
          cost(measure(placement.points,lines,changed,affected),placement.rows)) {
        placement = next;
        lines = paths;
        return true;
      }
      rows[i] = previous;
      if (j !== undefined) rows[j] = row;
      return false;
    }
    // Bound the search by candidate evaluations so the result is independent of machine speed.
    let budget = items.length <= 30 ? 10000 : Math.max(180,Math.floor(44000/items.length)), improved = true;
    while (improved && budget) {
      improved = false;
      for (const group of groups) {
        if (group === isolated) continue;
        for (const i of group) {
          const last = Math.max(...group.map(j => rows[j]));
          for (let row=0; row<=last+1 && budget; row++) {
            if (row === rows[i]) continue;
            if (fits(group,i,row)) {
              budget--;
              if (tryRows(i,row)) { improved = true; break; }
            } else {
              const j = group.find(j => rows[j] === row && Math.abs(xs[i]-xs[j]) < COL);
              if (!fits(group,i,row,j) || !fits(group,j,rows[i],i)) continue;
              budget--;
              if (tryRows(i,row,j)) { improved = true; break; }
            }
          }
        }
      }
    }
    const {points} = placement;
    const {pierced,crossings} = measure(points,lines,[],lines.map(() => true));
    let overlaps = 0;
    points.forEach(([x,y],i) => {
      for (let j=0; j<i; j++) if (Math.abs(x-points[j][0]) < W && Math.abs(y-points[j][1]) < H) overlaps++;
    });
    const stats = {nodes:items.length,edges:links.length,rows:placement.rows,groups:groups.length,crossings,pierced,overlaps};
    return {...placement,stats,marks,width:Math.max(available,xAt(Math.max(0,column-1,...xs.map(x => (x-COL/2)/step)))+COL/2),
      positions:new Map(ordered.map((node,i) => [node.id,points[i]])),paths:lines.map(({controls}) => pathText(controls))};
  }


  const kinds = [
    ['演进','#526b84',''], ['组成','#2f80ed',''],
    ['对照','#7954a3','6 4'], ['相关','#647181','2 4']
  ];
  const marker = type => 'growth-arrow-' + kinds.findIndex(kind => kind[0] === type);
  const edgeLine = ([type,color,dash], path, arrow) =>
    `<path class="growth-edge${type === '组成' ? ' part' : ''}" d="${path}" stroke="${color}" stroke-dasharray="${dash}" ${arrow ? `marker-end="url(#${marker(type)})"` : ''}/>`;
  const legend = kinds.map(kind => `<small><svg width="31" height="12" viewBox="0 0 31 12" aria-hidden="true">
    ${edgeLine(kind,'M1 6 H25',false)}${directed(kind[0]) ? `<path d="M23 2 L30 6 L23 10 Z" fill="${kind[1]}"/>` : ''}</svg> ${kind[0]}</small>`).join('');
  const empty = '还没有成长节点。可以在这里新建，也可以在项目复盘里提炼。';

  function create(root, {escape: esc, onSelect, onChange = () => {}, projectName = () => '不属于任何项目'}) {
    root.innerHTML = `<div class="growth-segment" role="group" aria-label="图谱范围">
      <button data-scope="all">全部铺开</button><button data-scope="top">先看高层</button></div>
      <nav aria-label="子图路径" hidden></nav><p class="growth-no-relations" hidden>还没有关系。选中一张卡片，点「添加关系」把它们连起来。</p>
      <p class="growth-empty" hidden>${empty}</p>
      <div class="growth-scroll"><div class="growth-canvas" aria-label="成长图谱"></div></div>`;
    const scroll = root.querySelector('.growth-scroll'), canvas = root.querySelector('.growth-canvas');
    const nav = root.querySelector('nav');
    let growth, selected, matches, view, trail = [], near, previous, current, byId;
    let painted, lastWidth, lastHeight, frame, pendingReveal, resetScroll;
    const defs = kinds.filter(([type]) => directed(type)).map(([type,color]) =>
      `<marker id="${marker(type)}" markerWidth="8" markerHeight="8" refX="8" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L8 4 L0 8 Z" fill="${color}"/></marker>`).join('');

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
      const {visible,shown,extra,contents} = current;
      if (painted !== current || width !== lastWidth || height !== lastHeight) {
        const focused = canvas.contains(document.activeElement) ? document.activeElement.dataset.node : undefined;
        const left = scroll.scrollLeft, top = scroll.scrollTop;
        const placed = layout(visible,shown,width,height);
        const edges = [...shown,...extra];
        canvas.style.width = placed.width+'px';
        canvas.style.height = placed.height+'px';
        canvas.innerHTML = `<svg width="${placed.width}" height="${placed.height}" aria-hidden="true"><defs>${defs}</defs>
          ${placed.separators.map(y => `<path d="M0 ${y} H${placed.width}" stroke="#edf3f8"/>`).join('')}
          ${edges.map(({type,from,to},i) => edgeLine(kinds.find(kind => kind[0] === type),
            placed.paths[i] ?? pathText(curve(placed.positions.get(from),placed.positions.get(to),type)),directed(type))).join('')}</svg>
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
            return `<button class="growth-node ${kind}" data-node="${esc(node.id)}" style="left:${x-W/2}px;top:${y-H/2}px"
              title="${description}" aria-label="${description}"><strong>${esc(node.title)}</strong>${badge ? `<small>${esc(badge)}</small>` : ''}</button>`;
          }).join('')}`;
        scroll.scrollLeft = resetScroll ? 0 : left;
        scroll.scrollTop = resetScroll ? 0 : top;
        resetScroll = false;
        card(focused)?.focus({preventScroll:true});
        painted = current;
        lastWidth = width;
        lastHeight = height;
      }

      const route = selected ? growthApi.ancestors(growth,selected) : new Set();
      if (selected) route.add(selected);
      const nearby = new Set(route);
      if (near && selected === near.id) visible.forEach(node => nearby.add(node.id));
      const edges = [...shown,...extra];
      for (const {from,to} of edges) {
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
      canvas.querySelectorAll('.growth-edge').forEach((path,i) => {
        const {type,from,to} = edges[i];
        const incident = from === selected || to === selected;
        const hot = directed(type) && route.has(from) && route.has(to);
        path.style.display = i >= shown.length && !incident ? 'none' : '';
        path.classList.toggle('hot',hot);
        path.classList.toggle('dim',selected ? !hot && !incident : !passes(from) || !passes(to));
      });
      if (pendingReveal) {
        const target = card(pendingReveal);
        if (target) {
          const x = target.offsetLeft, y = target.offsetTop;
          if (x < scroll.scrollLeft) scroll.scrollLeft = x;
          else if (x+W > scroll.scrollLeft+width) scroll.scrollLeft = x+W-width;
          if (y < scroll.scrollTop+68) scroll.scrollTop = Math.max(0,y-76);
          else if (y+H > scroll.scrollTop+height) scroll.scrollTop = y+H-height;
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

    function ensureVisible(id) {
      if (!byId?.has(id)) return;
      if (!current.visible.some(node => node.id === id)) {
        if (growth.nodes.length > LIMIT) enterNear(id);
        else {
          view = 'all';
          trail = [];
          near = previous = undefined;
        }
        updateScene();
      }
      pendingReveal = id;
    }

    function render(next, options) {
      if (growth !== next) {
        growth = next;
        byId = new Map(growth.nodes.map(node => [node.id,node]));
        view ??= growth.nodes.length > LIMIT ? 'top' : 'all';
        if (near && !byId.has(near.id)) exitNear();
        const summaries = new Set(growth.edges.filter(edge => edge.type === '组成').map(edge => edge.to));
        const trim = path => {
          const invalid = path.findIndex(id => !byId.has(id) || !summaries.has(id));
          return invalid < 0 ? path : path.slice(0,invalid);
        };
        trail = trim(trail);
        if (previous) previous[1] = trim(previous[1]);
        updateScene();
      }
      if (selected !== options.selected && options.selected) ensureVisible(options.selected);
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

    function reveal(id) {
      if (!byId?.has(id)) return;
      ensureVisible(id);
      render(growth,{selected,matches});
      onChange();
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
        const index = trail.indexOf(id);
        trail = index < 0 ? [...trail,id] : trail.slice(0,index+1);
        view = 'top';
        near = previous = undefined;
      }
      change(id);
    }

    root.addEventListener('click',event => {
      const button = event.target.closest('button');
      if (!button) {
        if (canvas.contains(event.target) && selected) onSelect('');
        return;
      }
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
    return {render,open,reveal};
  }

  return {LIMIT,scene,neighborhood,layout,create,legend,empty};
})();
if (typeof module !== 'undefined') module.exports = GrowthGraph;
