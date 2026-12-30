const DailyHistory = (() => {
  const HISTORY_LIMIT = 10;
  const equal = typeof module !== "undefined" ? require("node:util").isDeepStrictEqual
    : (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

  // Keep sparse edits separate. For insertions/deletions retain only the replaced
  // interval, including its position so undo restores the original display order.
  function arrayChanges(before, after) {
    const edits = [];
    if (before.length === after.length) {
      for (let i = 0; i < before.length; i++) {
        if (!equal(before[i], after[i])) edits.push([i, [before[i]], [after[i]]]);
      }
    } else {
      let start = 0, tail = 0;
      const limit = Math.min(before.length, after.length);
      while (start < limit && equal(before[start], after[start])) start++;
      while (tail < limit - start && equal(before.at(-1-tail), after.at(-1-tail))) tail++;
      edits.push([start, before.slice(start, before.length-tail), after.slice(start, after.length-tail)]);
    }
    return edits;
  }

  function delta(before, after) {
    const arrays = [];
    for (const [group, key] of [[null,"nodes"], [null,"records"], ["growth","nodes"], ["growth","edges"]]) {
      const edits = arrayChanges((group ? before[group] : before)[key], (group ? after[group] : after)[key]);
      if (edits.length) arrays.push({ group, key, edits });
    }
    const plans = [];
    for (const day of new Set([...Object.keys(before.plans), ...Object.keys(after.plans)])) {
      if (!equal(before.plans[day], after.plans[day])) plans.push([day, before.plans[day], after.plans[day]]);
    }
    return arrays.length || plans.length ? { arrays, plans } : null;
  }

  function apply(current, change, undo) {
    const next = { ...current, growth: { ...current.growth }, plans: { ...current.plans } };
    for (const { group, key, edits } of change.arrays) {
      const parent = group ? next[group] : next;
      const rows = parent[key];
      const [start, before, after] = edits[0];
      if (before.length !== after.length) {
        const [remove, add] = undo ? [after, before] : [before, after];
        parent[key] = rows.slice(0, start).concat(add, rows.slice(start + remove.length));
      } else {
        parent[key] = rows.slice();
        for (const [index, oldRow, newRow] of edits) parent[key][index] = (undo ? oldRow : newRow)[0];
      }
    }
    for (const [day, before, after] of change.plans) {
      const ids = undo ? before : after;
      if (ids === undefined) delete next.plans[day];
      else next.plans[day] = ids;
    }
    return next;
  }

  function createHistory() {
    const past = [], future = [];
    let expected;
    function observe(state) {
      const external = expected !== undefined && !equal(expected,state);
      if (external) past.length = future.length = 0;
      expected = state;
      return external;
    }
    async function commit(current, next, label, write) {
      observe(current);
      const change = delta(current, next);
      await write(next);
      expected = next;
      if (!change) return;
      past.push({ label, change });
      if (past.length > HISTORY_LIMIT) past.shift();
      future.length = 0;
    }
    async function move(direction, current, write) {
      if (observe(current)) return { external: true, state: current };
      const undo = direction === "undo";
      const [from, to] = undo ? [past,future] : [future,past];
      const entry = from.at(-1);
      if (!entry) return {};
      const state = apply(current, entry.change, undo);
      await write(state);
      expected = state;
      to.push(from.pop());
      return { state, label: entry.label };
    }
    const labels = () => ({ undo: past.at(-1)?.label || "", redo: future.at(-1)?.label || "" });
    return { commit, move, labels, observe };
  }
  return { createHistory, HISTORY_LIMIT };
})();
if (typeof module !== "undefined") module.exports = DailyHistory;
