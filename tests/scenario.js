const time = require("../core/time");
const work = require("../core/work");
const reports = require("../core/reports");
const { seedState } = require("../core/storage");

function scenario({ records = [], nodes = [], plans = {}, date = "2024-12-31", range = "day",
  start, end, excludedProjects = [], excludedDirections = [] } = {}) {
  const state = structuredClone({ records, nodes, plans });
  if (!state.nodes.some(node => node.id === "task-temp")) {
    state.nodes.unshift(structuredClone(seedState.nodes[0]));
  }
  const tasks = work.create(state);
  const filters = { excludedTypes: new Set(excludedDirections), excludedWorkItems: new Set(excludedProjects) };
  return {
    async save(input, succeed = true) {
      let changes;
      const result = await tasks.saveRecord({ note: "", ...input }, false, patch => {
        if (succeed) changes = patch;
        return succeed;
      });
      return { ...result, changes };
    },
    hours(start, end) {
      const { total, byRecord } = time.allocateRange(state.records, { start, end });
      return { total, shares: [...byRecord.values()] };
    },
    week: (selected, today) => time.weekLabel(selected, today).label,
    reminder: (deadline, done, now) => time.deadlineStatus(deadline, done, now)?.text,
    candidates: () => state.nodes.filter(tasks.availableTodo).map(n => n.name),
    plan: day => tasks.plannedTasks(day).map(n => n.name),
    carryOver: tasks.carryOver,
    edit(id, input, today) {
      const node = tasks.getNode(id);
      const result = tasks.editTask(node, { name: node.name, ...input }, today);
      if (result.error) return result;
      return { ...state, ...result.changes };
    },
    agenda(day, sort = "priority", days = 7) {
      const groups = tasks.dailyPlan(day, sort, days);
      return Object.fromEntries(Object.entries(groups).map(([key, items]) => [key, items.map(n => n.name)]));
    },
    complete(id, done, now, addToday = false) {
      const patch = tasks.completion(tasks.getNode(id), done, addToday, now);
      return { ...state, ...patch };
    },
    report() {
      const period = time.dateRange(range, date, start, end);
      return reports.markdown(reports.summarize(state.records, tasks.nodePath, period, filters));
    },
    elapsed: now => time.ballElapsed(state.records, now),
    time: time.normalizeTime,
    choices(editId) {
      return tasks.taskPickerGroups(editId)
        .flatMap(direction => direction.options)
        .flatMap(project => project.options.map(task => task.name));
    },
  };
}

module.exports = { scenario };
