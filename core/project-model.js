const ProjectModel = (() => {
  const time = typeof module === "undefined" ? DailyTime : require("./time");
  const { displayName } = typeof module === "undefined" ? DailyWork : require("./work");

  // Each project has its own review, including evidence from its subprojects.
  function collect(state, work) {
    const projects = new Map();
    for (const node of state.nodes) {
      if (node.kind !== "project") continue;
      const title = work.nodePath(node.id).map(n => n.name).join(" / ");
      projects.set(node.id, { node, title, tasks: [], minutes: 0, marks: new Map(node.review?.marks) });
    }
    const { byRecord } = time.allocateByDate(state.records);
    const records = new Map();
    for (const r of state.records) {
      if (!records.has(r.taskId)) records.set(r.taskId, []);
      records.get(r.taskId).push(r);
    }
    for (const task of state.nodes) {
      if (task.kind !== "task" || !task.parentId) continue;
      const path = work.nodePath(task.id);
      const list = records.get(task.id) || [];
      list.sort((a,b) => (a.date + a.start).localeCompare(b.date + b.start));
      const minutes = list.reduce((sum,r) => sum + byRecord.get(r), 0);
      const rows = list.map(r => ({
        key: "record:" + r.id, date: r.date, minutes: byRecord.get(r),
        text: [r.content, r.note].filter(Boolean).join(" · ") || "无描述",
        period: r.start + "–" + time.recordEndLabel(r),
      }));
      // A task without records can be handled independently, never pre-mark future records.
      const taskRow = { key: "task:" + task.id, text: rows.length ? "工作项（处理时无时间片）" : "无时间片" };
      if (!rows.length) rows.push(taskRow);
      path.forEach((parent, i) => {
        const project = projects.get(parent.id);
        if (!project) return;
        const title = path.slice(i + 1).map(displayName).join(" / ");
        project.tasks.push({ id: task.id, title, rows, taskRow, minutes });
        project.minutes += minutes;
      });
    }
    return [...projects.values()];
  }

  const handled = (project,task) => task.rows.every(row => project.marks.has(row.key));

  function progress(project) {
    let tasks = 0, records = 0, processed = 0;
    for (const task of project.tasks) {
      if (handled(project,task)) tasks++;
      for (const row of task.rows) {
        if (!row.date) continue;
        records++;
        if (project.marks.has(row.key)) processed++;
      }
    }
    return [[tasks, project.tasks.length], [processed, records]];
  }

  function reviewData({aim = "",gain = "",done = false}, marks, hasNodes) {
    return !done && !aim.trim() && !gain.trim() && !hasNodes && !marks.size
      ? null : {aim, gain, marks:[...marks], done};
  }
  return { collect, progress, handled, reviewData };
})();
if (typeof module !== "undefined") module.exports = ProjectModel;
