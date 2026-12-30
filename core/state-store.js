const { isDeepStrictEqual } = require("node:util");
const { normalizeState } = require("../migrate");

function businessState({ schemaVersion, nodes, records, plans, growth }) {
  return { schemaVersion, nodes, records, plans, growth };
}

// The caller serializes transactions. Only the storage adapter knows about files.
function createStore({ read, write, history }) {
  async function currentState() {
    const loaded = await read();
    if (loaded.migration) throw Error("需要重新加载");
    return businessState(loaded);
  }

  function guardedWrite(current, notify) {
    return next => write(next, async () => {
      const latest = await currentState();
      if (!isDeepStrictEqual(current, latest)) {
        history.observe(latest);
        throw Object.assign(Error("external"), { latest });
      }
      notify?.();
    },current);
  }

  async function save(base, changes, label, notify, strict = false) {
    const current = await currentState();
    const keys = Object.keys(changes);
    // Only compare submitted collections: other windows can change unrelated data.
    if (!base || (strict && !isDeepStrictEqual(base,current)) || keys.some(key => !isDeepStrictEqual(base[key], current[key]))) {
      history.observe(current);
      throw Error("external");
    }
    // IPC retains undefined properties that JSON omits.
    const next = normalizeState({ ...current, ...JSON.parse(JSON.stringify(changes)) });
    await history.commit(current, next, label, guardedWrite(current, notify));
    const updated = { ...base };
    for (const key of keys) updated[key] = next[key];
    return updated;
  }

  async function move(direction) {
    const current = await currentState();
    try {
      return await history.move(direction, current, guardedWrite(current));
    } catch (error) {
      if (!error.latest) throw error;
      return { external: true, state: error.latest };
    }
  }

  return { save, move };
}

module.exports = { businessState, createStore };
