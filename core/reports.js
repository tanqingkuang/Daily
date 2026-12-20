const DailyReports = (() => {
  const { displayName } = typeof module !== "undefined" ? require("./work") : DailyWork;
  const { allocateRange, recordMinutes, recordEndLabel, formatReportDuration } =
    typeof module !== "undefined" ? require("./time") : DailyTime;

  function byMinutes(groups) {
    return [...groups.values()].sort((a, b) => b.minutes - a.minutes);
  }

  // 页面保留未选中的行供重新勾选，导出只包含勾选的记录。
  function summarize(records, nodePath, range, filters, keepExcluded = false) {
    function reportPath(taskId) {
      const path = nodePath(taskId);
      return path.length === 3 ? path : [{ id: null, name: "未整理" }, ...path];
    }

    function groupRecords(records, byRecord) {
      const groups = new Map();
      for (const record of records) {
        let siblings = groups;
        for (const node of reportPath(record.taskId)) {
          if (!siblings.has(node.id)) siblings.set(node.id, { ...node, name: displayName(node), minutes: 0, children: new Map(), records: [] });
          const group = siblings.get(node.id);
          group.minutes += byRecord.get(record) ?? 0;
          group.records.push(record);
          siblings = group.children;
        }
      }
      return groups;
    }

    const { total, byRecord } = allocateRange(records, range, record => {
      const [direction, project] = reportPath(record.taskId);
      return !filters.excludedTypes.has(direction.id) && (direction.id === null || !filters.excludedWorkItems.has(project.id));
    });
    const rows = keepExcluded
      ? records.filter(r => r.date >= range.start && r.date <= range.end)
      : [...byRecord.keys()];
    return { range, total, byRecord, groups: byMinutes(groupRecords(rows, byRecord)) };
  }

  function markdown({ range, total, groups, byRecord }) {
    const lines = ["# 工作统计汇报", "", `统计范围：${range.start} 至 ${range.end}`,
      `总计：${formatReportDuration(total)}`, ""];
    for (const [record, minutes] of byRecord) {
      if (minutes < recordMinutes(record)) {
        lines.push("> 汇总按重叠时段分摊工时，明细显示每条时间片的原始时长。", "");
        break;
      }
    }
    for (const direction of groups) {
      const percent = total ? direction.minutes / total * 100 : 0;
      lines.push(`## ${direction.name}——${formatReportDuration(direction.minutes)}：${percent.toFixed(1)}%`, "");
      for (const child of byMinutes(direction.children)) {
        const direct = direction.id === null;
        if (!direct) lines.push(`### ${child.name}——${formatReportDuration(child.minutes)}`, "");
        for (const task of direct ? [child] : byMinutes(child.children)) {
          lines.push(`${direct ? "###" : "####"} ${task.name}——${formatReportDuration(task.minutes)}`);
          task.records.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start))
            .forEach((record, index) => lines.push(
              `   ${String.fromCharCode(97 + index)}. ${record.content}${record.endNextDay ? `（${record.start}–${recordEndLabel(record)}）` : ""} —— ${formatReportDuration(recordMinutes(record))}`));
          lines.push("");
        }
      }
    }
    return lines.join("\n").trim();
  }

  return { summarize, markdown, byMinutes };
})();

if (typeof module !== "undefined") module.exports = DailyReports;
