const GrowthLayout = (() => {
  const W = 140, H = 44, ROW = 76, COL = 164;
  const directed = type => type === '演进';
  const quarter = ({formed}) => formed ? Number(formed.slice(0,4))*4 + (formed.length === 4 ? 1.5 : Number(formed.at(-1))-1) : Infinity;
  const chronological = list => [...list].sort((a,b) => quarter(a) - quarter(b));

  function curve([x,y],[u,v],type) {
    if (Math.abs(u-x) >= W+30 || y === v) {
      const sign = Math.sign(u-x);
      x += sign*W/2;
      u -= sign*W/2;
      // 无方向的线错开卡片中点，免得和箭头重合
      if (!directed(type)) { y += 12; v += 12; }
      const mid = (x+u)/2;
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

  function timeline(domain,available,wide) {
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

    return {marks,xAt,slots,column,step};
  }

  function connectGroups(ordered,links) {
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
    return {groups,isolated,incoming,connections};
  }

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

  function optimize(size,groups,isolated,rows,xs,fits,tryRows) {
    // Bound the search by candidate evaluations so the result is independent of machine speed.
    let budget = size <= 30 ? 10000 : Math.max(180,Math.floor(44000/size)), improved = true;
    function improve(group,i) {
      const last = Math.max(...group.map(j => rows[j]));
      for (let row=0; row<=last+1 && budget; row++) {
        if (row === rows[i]) continue;
        let swap;
        if (!fits(group,i,row)) {
          swap = group.find(j => rows[j] === row && Math.abs(xs[i]-xs[j]) < COL);
          if (!fits(group,i,row,swap) || !fits(group,swap,rows[i],i)) continue;
        }
        budget--;
        if (tryRows(i,row,swap)) return true;
      }
      return false;
    }
    while (improved && budget) {
      improved = false;
      for (const group of groups) {
        if (group === isolated) continue;
        for (const i of group) if (improve(group,i)) improved = true;
      }
    }
  }

  function placeLayout(items, links, available, domain, wide) {
    const {marks,xAt,slots,column,step} = timeline(domain,available,wide);
    const ordered = chronological(items);
    const {groups,isolated,incoming,connections} = connectGroups(ordered,links);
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
    optimize(items.length,groups,isolated,rows,xs,fits,tryRows);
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


  return {layout,W,H,directed};
})();
if(typeof module!=="undefined") module.exports=GrowthLayout;
