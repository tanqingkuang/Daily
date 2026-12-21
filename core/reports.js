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
      return path[0]?.kind === "direction" ? path : [{ id: null, name: "未整理" }, ...path];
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
      const [direction, ...children] = reportPath(record.taskId);
      return !filters.excludedTypes.has(direction.id) && !children.some(node =>
        node.kind === "project" && filters.excludedWorkItems.has(node.id));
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
    function append(group, level, suffix = "") {
      const indent = "  ".repeat(Math.max(0, level - 7));
      lines.push(`${level <= 6 ? "#".repeat(level) : indent + "-"} ${group.name}——${formatReportDuration(group.minutes)}${suffix}`);
      if (group.children.size) {
        lines.push("");
        for (const child of byMinutes(group.children)) append(child, level + 1);
      } else {
        [...group.records].sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start))
          .forEach((record, index) => lines.push(
            `${indent}   ${String.fromCharCode(97 + index)}. ${record.content}${record.endNextDay ? `（${record.start}–${recordEndLabel(record)}）` : ""} —— ${formatReportDuration(recordMinutes(record))}`));
        lines.push("");
      }
    }
    for (const direction of groups) {
      const percent = total ? direction.minutes / total * 100 : 0;
      append(direction, 2, `：${percent.toFixed(1)}%`);
    }
    return lines.join("\n").trim();
  }

  return { summarize, markdown, byMinutes };
})();

if (typeof module !== "undefined") module.exports = DailyReports;
