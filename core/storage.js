const DailyStorage = (() => {
  const STORAGE_KEY = "daily-work-tracker-state-v4";
  const seedState = { schemaVersion: 4, nodes: [{
    id: "task-temp", kind: "task", parentId: null, name: "临时工作", fixed: true,
    order: 0, createdAt: "1970-01-01T00:00:00.000Z",
  }], records: [], plans: {}, growth: { nodes: [], edges: [] } };

  // Main and mini windows can load the same file before either writes it.
  // Reserve existing IDs first and assign the same replacements on every read.
  function normalizeRecordIds(value) {
    const reserved = new Set();
    const collisions = new Set();
    for (const { id } of value.records) {
      if (reserved.has(id)) collisions.add(id);
      reserved.add(id);
    }
    const legacy = value.nodes.some(n => n.review?.marks?.some(([key]) => key.startsWith("duplicate:")));
    if (!collisions.size && !legacy) return value;

    const next = new Map();
    const remap = new Map();
    const occurrences = new Map();
    const byId = new Map(value.nodes.map(n => [n.id, n]));
    const sources = new Map();
    const records = value.records.map(r => {
      let id = r.id;
      let suffix = next.get(id) || 1;
      if (next.has(id)) {
        do { id = r.id + "-" + (++suffix); } while (reserved.has(id));
        reserved.add(id);
      }
      next.set(r.id, suffix);
      // Old ordinary marks applied to all matching slices within that project only.
      if (collisions.has(r.id)) {
        const parent = byId.get(r.taskId)?.parentId;
        let project = byId.get(parent);
        const visited = new Set();
        while (project?.kind === "project" && !visited.has(project)) {
          visited.add(project);
          if (!sources.has(project)) sources.set(project, new Map());
          const map = sources.get(project);
          const key = "record:" + r.id;
          if (!map.has(key)) map.set(key, []);
          map.get(key).push("record:" + id);
          project = byId.get(project.parentId);
        }
      }
      if (legacy) {
        // Only used to recover marks saved by the previous preview build.
        const slot = JSON.stringify([r.id, r.taskId, r.date, r.start, r.end, !!r.endNextDay, r.content, r.note]);
        const index = occurrences.get(slot) || 0;
        occurrences.set(slot, index + 1);
        remap.set("duplicate:" + slot + ":" + index, "record:" + id);
      }
      return id === r.id ? r : { ...r, id };
    });
    const nodes = value.nodes.map(n => {
      if (!n.review) return n;
      const marks = n.review.marks.flatMap(([key, ids]) => {
        const keys = sources.get(n)?.get(key) ?? [remap.get(key) ?? key];
        return keys.map(source => [source, ids]);
      });
      return { ...n, review: { ...n.review, marks } };
    });
    return { ...value, records, nodes };
  }

  function normalizeState(value) {
    if (value?.schemaVersion > 4) throw new Error("数据文件来自更新的版本");
    if (value?.schemaVersion !== 4) throw new Error("请在桌面应用中升级旧版数据");
    return normalizeRecordIds(value);
  }

  function create(host) {
    const desktop = host.dailyWorkStorage;
    const history = !desktop && (typeof module === "undefined" ? DailyHistory : require("./history")).createHistory();
    let mode = "browser";

    async function load() {
      if (desktop) {
        mode = "desktop";
        const data = await desktop.loadState();
        return data.waitingForFull || data.migration ? data : normalizeState(data);
      }
      if (host.location.protocol !== "file:") {
        try {
          const response = await host.fetch("/api/state", { cache: "no-store" });
          if (response.ok) {
            mode = "server";
            return normalizeState(await response.json());
          }
          if (mode === "server") throw Error("读取失败：" + response.status);
        } catch (error) {
          if (mode === "server") throw error;
        }
      }
      mode = "browser";
      const saved = host.localStorage.getItem(STORAGE_KEY);
      return saved ? normalizeState(JSON.parse(saved)) : structuredClone(seedState);
    }

    async function write(next) {
      if (mode === "server") {
        const response = await host.fetch("/api/state", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(next),
        });
        if (!response.ok) throw new Error("Failed to persist state");
      } else {
        host.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      }
    }

    async function save(current, changes, label = "更新记录") {
      const next = normalizeRecordIds({ ...current, ...changes });
      if (desktop) await desktop.saveState(changes, label);
      else {
        const persisted = JSON.parse(JSON.stringify(next));
        await history.commit(current, persisted, label, write);
        return persisted;
      }
      return next;
    }

    async function move(direction) {
      if (desktop) return desktop.move(direction);
      return history.move(direction, await load(), write);
    }

    return {
      get mode() { return mode; },
      load, save, move,
      migrate: () => desktop.migrate(),
      cancelMigration: () => desktop.cancelMigration(),
      onReplacing: callback => desktop?.onReplacing(callback),
    };
  }

  return { create, seedState, normalizeRecordIds };
})();

if (typeof module !== "undefined") module.exports = DailyStorage;
