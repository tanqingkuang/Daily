const GrowthTools = (() => {
  const hints = {
    演进: "先点原来的认识，再点由它发展出的新认识。",
    对照: "点选两个值得比较的节点，看看它们的异同。顺序不限。",
    相关: "两个节点有联系，但还说不清具体关系。顺序不限。",
    组合: "将选中的节点放入一个新建的综合结果。拖到已有结果上则直接加入。",
    移入: "搜索已有结果，将选中节点移入其中，保留其他归属。",
    移出: "将选中的节点移到上一层，保留其他归属。",
    解散: "将全部直属子节点移到上一层，保留父节点和其他关系。",
  };
  const toolbar = `<div class="growth-segment relation-tools" role="group" aria-label="关联工具">
    ${Object.entries(hints).map(([mode, hint], i) =>
      `<button ${["组合","移入","移出","解散"].includes(mode) ? "data-level" : "data-tool"}="${mode}" aria-describedby="growth-tool-tip-${i}">${mode}</button>
       <span role="tooltip" id="growth-tool-tip-${i}">${hint}</span>`).join("")}
  </div>`;

  const editingText = event => event.target.closest("input,textarea,select,[contenteditable]") || document.querySelector("dialog[open]");

  function bindZoom(canvas, interacting) {
    const scroll = canvas.parentElement;
    const badge = document.createElement("span");
    badge.className = "growth-scale";
    badge.hidden = true;
    scroll.after(badge);
    let scale = 1, timer;
    function zoom(next,x,y) {
      const ratio = next / scale;
      scale = next;
      const left = (scroll.scrollLeft+x)*ratio-x;
      const top = (scroll.scrollTop+y)*ratio-y;
      canvas.style.zoom = String(scale);
      scroll.scrollTo(left,top);
      badge.textContent = Math.round(scale*100)+"%";
      badge.hidden = false;
      clearTimeout(timer);
      timer = setTimeout(() => badge.hidden = true,900);
    }
    scroll.addEventListener("wheel", event => {
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroll.clientHeight : 1);
      if (!event.shiftKey && delta && (!event.deltaX || event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (interacting()) return;
        const r = scroll.getBoundingClientRect();
        zoom(Math.max(.25,Math.min(2,scale*Math.exp(-delta*.002))),
          event.clientX-r.left-scroll.clientLeft,event.clientY-r.top-scroll.clientTop);
      } else if (event.shiftKey && !event.deltaX) {
        event.preventDefault();
        scroll.scrollLeft += delta;
      }
    },{passive:false});
    document.addEventListener("keydown", event => {
      if (!(event.ctrlKey || event.metaKey) || event.key !== "0" || !scroll.clientWidth ||
          editingText(event)) return;
      event.preventDefault();
      if (!interacting()) zoom(1,scroll.clientWidth/2,scroll.clientHeight/2);
    });
  }

  // Keep scrolling while the pointer is stationary, including diagonally.
  function edgeScroll(scroll) {
    let frame, dx, dy, update, last;
    function stop() {
      cancelAnimationFrame(frame);
      frame = update = null;
    }
    function tick(now) {
      const step = Math.min(32,now-last);
      last = now;
      const {scrollLeft,scrollTop} = scroll;
      scroll.scrollBy(dx*step,dy*step);
      if (scrollLeft === scroll.scrollLeft && scrollTop === scroll.scrollTop && step >= 2) return stop();
      update?.();
      frame = requestAnimationFrame(tick);
    }
    function track(x,y,refresh) {
      const rect = scroll.getBoundingClientRect();
      const speed = (start,end) => Math.min(1,Math.max(0,(50-end)/50))-Math.min(1,Math.max(0,(50-start)/50));
      dx = speed(x-Math.max(0,rect.left),Math.min(innerWidth,rect.right)-x);
      dy = speed(y-Math.max(0,rect.top),Math.min(innerHeight,rect.bottom)-y);
      if (!dx && !dy) return stop();
      update = refresh;
      if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    }
    return {track,stop};
  }

  function bindCanvas(canvas, { busy, begin, clear, edges, dragging }) {
    const scroll = canvas.parentElement;
    const box = document.createElement("div");
    box.className = "growth-marquee";
    let drag;
    bindZoom(canvas, () => drag || dragging());
    let space = false;
    document.addEventListener("keydown", event => {
      if (event.code !== "Space" || !scroll.matches(":hover") || editingText(event) || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      space = true;
      canvas.classList.add("pan-ready");
    });
    function releaseSpace() {
      space = false;
      canvas.classList.remove("pan-ready");
    }
    document.addEventListener("keyup", event => { if (event.code === "Space") releaseSpace(); });
    window.addEventListener("blur", releaseSpace);

    function finish() {
      if (!drag) return;
      edges.stop();
      const {id} = drag;
      drag = null;
      box.remove();
      canvas.classList.remove("panning");
      if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    }

    canvas.addEventListener("pointerdown", event => {
      const pan = event.button === 1 || (space && event.button === 0);
      if (busy() || drag || (!pan && (event.button !== 0 || event.target.closest(".growth-node")))) return;
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      drag = { id:event.pointerId, pan, x:event.clientX, y:event.clientY,
        left:scroll.scrollLeft, top:scroll.scrollTop, append:event.ctrlKey || event.metaKey };
      if (pan) canvas.classList.add("panning");
    });
    canvas.addEventListener("contextmenu", event => {
      if (event.ctrlKey && !event.target.closest(".growth-node")) event.preventDefault();
    });
    canvas.addEventListener("pointermove", event => {
      if (event.pointerId !== drag?.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (drag.pan) {
        scroll.scrollTo(drag.left - dx, drag.top - dy);
        return;
      }
      if (!drag.preview) {
        if (Math.hypot(dx,dy) < 4) return;
        drag.preview = begin(drag.append);
        canvas.append(box);
      }
      const preview = () => previewBox(event.clientX,event.clientY);
      preview();
      edges.track(event.clientX,event.clientY,preview);
    });
    function previewBox(clientX,clientY) {
      const rect = canvas.getBoundingClientRect();
      const scale = Number(canvas.style.zoom) || 1;
      const x = drag.x + drag.left - scroll.scrollLeft, y = drag.y + drag.top - scroll.scrollTop;
      const left = Math.max(rect.left,Math.min(x,clientX));
      const top = Math.max(rect.top,Math.min(y,clientY));
      const right = Math.min(rect.right,Math.max(x,clientX));
      const bottom = Math.min(rect.bottom,Math.max(y,clientY));
      Object.assign(box.style, {left:(left-rect.left)/scale+"px", top:(top-rect.top)/scale+"px",
        width:(right-left)/scale+"px", height:(bottom-top)/scale+"px"});
      drag.preview(left,top,right,bottom);
    }
    canvas.addEventListener("pointerup", event => {
      if (event.pointerId !== drag?.id) return;
      const blank = !drag.pan && !drag.preview;
      finish();
      if (blank) clear();
    });
    canvas.addEventListener("lostpointercapture", finish);
    window.addEventListener("blur", finish);
    return finish;
  }

  function bind(root, { connect, busy, takeSelection, level, chosen }) {
    const selector = "article[data-id], .growth-node";
    const idOf = card => card.dataset.id ?? card.dataset.node;
    let mode = "选择", dragging, target;
    const scroll = root.querySelector(".growth-scroll");
    const edges = edgeScroll(scroll);
    const stopCanvas = bindCanvas(root.querySelector(".growth-canvas"), {
      edges, dragging: () => dragging,
      busy, clear() { reset(); takeSelection(); },
      begin(append) {
        includeSelection();
        const base = append ? new Set(chosen) : new Set();
        const cards = [...root.querySelectorAll(".growth-node")];
        return (left,top,right,bottom) => {
          chosen.clear();
          base.forEach(id => chosen.add(id));
          for (const card of cards) {
            const r = card.getBoundingClientRect();
            if (r.right >= left && r.left <= right && r.bottom >= top && r.top <= bottom) chosen.add(idOf(card));
          }
          for (const card of cards) card.classList.toggle("link-source",chosen.has(idOf(card)));
        };
      }
    });

    function highlight() {
      root.classList.toggle("linking", mode !== "选择");
      root.querySelectorAll("[data-tool]").forEach(button =>
        button.setAttribute("aria-pressed", String(button.dataset.tool === mode)));
      root.querySelectorAll(selector).forEach(card =>
        card.classList.toggle("link-source", chosen.has(idOf(card)) && !card.closest("[hidden]")));
    }

    function reset() {
      stopCanvas();
      mode = "选择";
      chosen.clear();
      clearDrag();
      highlight();
    }

    function clearDrag() {
      edges.stop();
      target?.classList.remove("link-target");
      target = dragging = null;
    }

    function includeSelection() {
      if (mode !== "选择" || chosen.size) return;
      const id = takeSelection();
      if (id) chosen.add(id);
    }

    function toggle(id) {
      includeSelection();
      if (!chosen.delete(id)) chosen.add(id);
      highlight();
    }

    // macOS sends a context menu instead of a click for Ctrl + primary button.
    root.addEventListener("contextmenu", event => {
      if (!event.ctrlKey || busy() || event.target.closest(".growth-toggle")) return;
      const card = event.target.closest(selector);
      if (!card) return;
      event.preventDefault();
      toggle(idOf(card));
    });

    // Intercept only linking gestures; ordinary clicks still belong to the list or graph.
    root.addEventListener("click", event => {
      if (busy()) return;
      const action = event.target.closest("[data-level]");
      if (action) {
        mode = "选择";
        highlight();
        return level(action.dataset.level, [...chosen]);
      }
      const tool = event.target.closest("[data-tool]");
      if (tool) {
        if (tool.dataset.tool === mode) return reset();
        includeSelection();
        mode = tool.dataset.tool;
        return highlight();
      }
      const card = event.target.closest(selector);
      if (!card && event.target.closest(".growth-grid")) {
        reset();
        takeSelection();
      }
      if (!card || event.target.closest(".growth-toggle")) return;
      if (mode === "选择" && !event.ctrlKey && !event.metaKey) {
        if (chosen.size) reset();
        return;
      }
      event.stopPropagation();
      const id = idOf(card);
      if (!event.ctrlKey && !event.metaKey && chosen.size && !chosen.has(id)) {
        void connect(mode, [...chosen], id);
      } else {
        toggle(id);
      }
    }, true);
    root.addEventListener("dblclick", event => {
      if ((mode !== "选择" || event.ctrlKey || event.metaKey) && event.target.closest(selector)) event.stopPropagation();
    }, true);

    root.addEventListener("dragstart", event => {
      const card = event.target.closest(selector);
      if (!card || busy() || event.target.closest(".growth-toggle")) return;
      const id = idOf(card);
      dragging = chosen.has(id) ? [...chosen] : [id];
      event.dataTransfer.effectAllowed = "link";
      event.dataTransfer.setData("application/x-growth-nodes", JSON.stringify(dragging));
    });
    scroll.addEventListener("dragleave", event => {
      if (!scroll.contains(event.relatedTarget)) edges.stop();
    });
    window.addEventListener("blur", clearDrag);
    function pointAt(card) {
      if (target !== card) target?.classList.remove("link-target");
      target = null;
      if (!card || !root.contains(card) || dragging.includes(idOf(card))) return;
      target = card;
      card.classList.add("link-target");
    }
    const underPointer = (x,y) => document.elementFromPoint(x,y)?.closest(selector);
    root.addEventListener("dragover", event => {
      if (!dragging) return;
      const {clientX:x,clientY:y} = event;
      const inGraph = scroll.contains(event.target);
      if (inGraph) edges.track(x,y,() => pointAt(underPointer(x,y)));
      else edges.stop();
      pointAt(event.target.closest(selector));
      if (!target && !inGraph) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "link";
    });
    root.addEventListener("dragend", clearDrag);
    root.addEventListener("drop", event => {
      if (!dragging) return;
      event.preventDefault();
      const card = underPointer(event.clientX,event.clientY);
      const ids = dragging;
      clearDrag();
      if (card && root.contains(card) && !busy() && !ids.includes(idOf(card))) void connect("组成", ids, idOf(card));
    });
    return { reset, highlight, active: () => mode !== "选择" || chosen.size > 0 };
  }
  return { toolbar, bind };
})();
