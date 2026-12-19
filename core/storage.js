const DailyStorage = (() => {
  const STORAGE_KEY = "daily-work-tracker-state-v4";
  const seedState = { schemaVersion: 2, nodes: [{
    id: "task-temp", kind: "task", parentId: null, name: "临时工作", fixed: true,
    order: 0, createdAt: "1970-01-01T00:00:00.000Z",
  }], records: [], plans: {} };

  function normalizeState(value) {
    if (value?.schemaVersion > 2) throw new Error("数据文件来自更新的版本");
    if (value?.schemaVersion !== 2) throw new Error("请在桌面应用中升级旧版数据");
    return value;
  }

  function create(host) {
    const desktop = host.dailyWorkStorage;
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
        } catch (error) {
          if (mode === "server") throw error;
        }
      }
      mode = "browser";
      const saved = host.localStorage.getItem(STORAGE_KEY);
      return saved ? normalizeState(JSON.parse(saved)) : structuredClone(seedState);
    }

    async function save(current, changes) {
      const next = { ...current, ...changes };
      // 桌面端由主进程合并最新数据，不能用当前窗口的旧快照覆盖其他窗口。
      if (mode === "desktop") {
        await desktop.saveState(changes);
      } else if (mode === "server") {
        const response = await host.fetch("/api/state", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(next),
        });
        if (!response.ok) throw new Error("Failed to persist state");
      } else {
        host.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      }
      return next;
    }

    return {
      get mode() { return mode; },
      load, save,
      migrate: () => desktop.migrate(),
      cancelMigration: () => desktop.cancelMigration(),
      onReplacing: callback => desktop?.onReplacing(callback),
    };
  }

  return { create, seedState };
})();

if (typeof module !== "undefined") module.exports = DailyStorage;
