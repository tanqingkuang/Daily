const DailyProjectReview = (() => {
  const { dateRange, shiftDate, todayString } = typeof module !== "undefined" ? require("./time") : DailyTime;
  const { displayName, shortPath } = typeof module !== "undefined" ? require("./work") : DailyWork;

  function projects(groups) {
    const result = [];
    function visit(group) {
      if (group.kind === "project") result.push(group);
      for (const child of group.children.values()) visit(child);
    }
    groups.forEach(visit);
    return result.sort((a, b) => b.minutes - a.minutes);
  }

  function fullRange(records, nodePath, id, today = todayString()) {
    let start = "", end = "";
    for (const record of records) {
      if (!nodePath(record.taskId).some(node => node.id === id)) continue;
      if (!start || record.date < start) start = record.date;
      if (record.date > end) end = record.date;
    }
    return start ? { start, end: end > today ? end : today } : null;
  }

  function defaultGrain(range) {
    return Date.parse(range.end) - Date.parse(range.start) < 112 * 86400000 ? "week" : "month";
  }

  function build(summary, { projectId, work, state, grain = defaultGrain(summary.range), detailId, notes },
      { calendar, dailyTrend, duration, share, recordSection }) {
    const { range, total, byRecord } = summary;
    const path = work.nodePath(projectId).map(displayName).join(" / ");
    const title = "项目复盘 · " + path;
    const project = projects(summary.groups).find(group => group.id === projectId);
    if (!project) return { title, metrics: [], sections: [] };

    const { minutes, records } = project;
    const projectDepth = work.nodePath(projectId).length;
    const short = record => shortPath(work.nodePath(record.taskId).slice(projectDepth));
    const dates = calendar(range);
    const days = dailyTrend(dates, byRecord, project, path).points;
    const segments = [];
    const byDate = new Map();
    let segment;
    for (const day of days) {
      if (!segment || day.date > segment.end) {
        const end = dateRange(grain, day.date).end;
        segment = { start: day.date, end: end < range.end ? end : range.end, minutes: 0, total: 0,
          records: [], tasks: new Map() };
        segments.push(segment);
      }
      segment.minutes += day.minutes;
      segment.total += day.total;
      byDate.set(day.date, segment);
    }
    const tasks = new Set();
    for (const record of records) {
      const { records: slices, tasks: ranking } = byDate.get(record.date);
      slices.push(record);
      tasks.add(record.taskId);
      const item = ranking.get(record.taskId) || { name: short(record), minutes: 0 };
      item.minutes += byRecord.get(record);
      ranking.set(record.taskId, item);
    }
    const rule = "含所选项目及其后代。按时间片起始日归类，重叠时段平分后汇总。";
    const shareTip = "项目分摊投入除以同期全部时间片分摊工时";
    const periodTip = (grain === "week" ? "按周一分段" : "按自然月分段") + "，首末段按所选范围截取";
    const segmentRows = segments.map(s => ({
      expandable: true, detailKey: s.records.length ? "segment:" + s.start : null, records: s.records,
      cells: [s.start + " 至 " + s.end, duration(s.minutes), share(s.minutes, s.total), s.records.length,
        [...s.tasks.values()].sort((a, b) => b.minutes - a.minutes).slice(0, 3).map(item => item.name).join("、")],
    }));

    const structure = [];
    const children = new Map();
    for (const node of state.nodes) {
      if (!children.has(node.parentId)) children.set(node.parentId, []);
      children.get(node.parentId).push(node);
    }
    function visit(node, group, depth) {
      const slices = group?.records || [];
      const invested = group?.minutes || 0;
      structure.push({ depth, title: work.nodePath(node.id).map(displayName).join(" / "),
        expandable: node.kind === "project", detailKey: slices.length ? "node:" + node.id : null, records: slices,
        cells: [displayName(node), duration(invested), share(invested, minutes), slices.length] });
      const descendants = [...(children.get(node.id) || [])].sort((a, b) =>
        (group?.children.get(b.id)?.minutes || 0) - (group?.children.get(a.id)?.minutes || 0));
      for (const child of descendants) visit(child, group?.children.get(child.id), depth + 1);
    }
    // 从第 1 层开始，避免顶层工作项按小计行加粗；同级按投入降序。
    [...(children.get(projectId) || [])].sort((a, b) =>
      (project.children.get(b.id)?.minutes || 0) - (project.children.get(a.id)?.minutes || 0))
      .forEach(node => visit(node, project.children.get(node.id), 1));

    const timeline = recordSection(records.map(record => ({ record, path: short(record) })),
      "工作内容时间线", byRecord, false);
    timeline.details = false;
    timeline.tips = ["按起始日期和时段升序", "原始时间片时段", "相对于所选项目的工作项短路径",
      "时间片记录的工作内容", rule];
    const first = timeline.rows[0].cells[0], last = timeline.rows.at(-1).cells[0];
    const sections = [
      { name: "分段投入", headers: ["时段", "投入", "占同期总工时", "时间片", "主要工作项"],
        tips: [periodTip, rule, shareTip, "段内项目时间片数", "按分摊投入降序取前三个工作项"],
        percentages: [2], rows: segmentRows },
      { name: "项目结构", headers: ["工作树", "投入", "占项目工时", "时间片"],
        tips: ["所选项目下的子项目和工作项", rule, "节点分摊投入除以所选项目在范围内的分摊投入", "含该节点后代的时间片数"],
        percentages: [2], rows: structure },
      { ...timeline, previewLimit: 200 },
    ];
    const selected = [...segmentRows, ...structure].find(row => row.detailKey && row.detailKey === detailId);
    if (selected) sections.push(recordSection(selected.records.map(record => ({
      record, path: work.nodePath(record.taskId).map(displayName).join(" / "),
    })), "时间片明细 · " + (selected.title || selected.cells[0]), byRecord, notes));
    return { title, rule, sections, metrics: [
      ["总投入", duration(minutes), rule], ["起止日期", first + " 至 " + last, "范围内首末时间片的起始日期"],
      ["投入天数", new Set(records.map(record => record.date)).size, "有项目时间片的不同起始日期数"],
      ["时间片数", records.length, "范围内项目时间片数"], ["工作项数", tasks.size, "范围内有项目时间片的不同工作项数"],
      ["占同期总工时", share(minutes, total), shareTip],
    ], trend: { type: "bar", name: "分段投入", rule: periodTip + "。" + rule, labels: ["投入（小时）"],
      points: segments.map(s => ({ date: s.start, values: [s.minutes / 60] })) } };
  }

  function markdown(report, format) {
    return format({ ...report, trend: null, sections: report.sections.filter(section => !section.details) }) +
      "\n\n## 思考提示（可选填写）\n\n### 这段时间的预期\n\n### 实际产出\n\n### 这些投入是否值得，有没有更好的工作方式";
  }

  return { build, markdown, projects, fullRange, defaultGrain };
})();

if (typeof module !== "undefined") module.exports = DailyProjectReview;
