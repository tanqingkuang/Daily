const DailyReview = (() => {
  const { isSystemTask, displayName } = typeof module !== "undefined" ? require("./work") : DailyWork;
  const projectReview = typeof module !== "undefined" ? require("./review-project") : DailyProjectReview;
  const activity = typeof module !== "undefined" ? require("./review-activity") : DailyActivity;
  const { byMinutes } = typeof module !== "undefined" ? require("./reports") : DailyReports;
  const { recordEndLabel, formatDetailedDuration } = typeof module !== "undefined" ? require("./time") : DailyTime;

  const duration = minutes => minutes > 0 && minutes < 0.5 ? "<1min" : formatDetailedDuration(Math.round(minutes));
  const share = (minutes, base) => base ? (minutes * 100 / base).toFixed(1) + "%" : "—";

  function rangeError({ start, end }, fullProject = false) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) ||
        !Number.isFinite(Date.parse(end) - Date.parse(start)) || start > end) return "请选择有效的起止日期";
    return !fullProject && Date.parse(end) - Date.parse(start) >= 3660 * 86400000 ? "单次复盘最多 3660 天，请缩短日期范围" : "";
  }

  function calendar(range) {
    const start = Date.parse(range.start);
    const count = 1 + (Date.parse(range.end) - start) / 86400000;
    return Array.from({ length: count }, (_, i) => new Date(start + i * 86400000).toISOString().slice(0, 10));
  }

  function dailyTrend(dates, byRecord, group, name) {
    const selected = new Set(group.records);
    const days = new Map();
    for (const [record, minutes] of byRecord) {
      const day = days.get(record.date) || { date: record.date, total: 0, minutes: 0 };
      day.total += minutes;
      if (selected.has(record)) day.minutes += minutes;
      days.set(day.date, day);
    }
    const points = dates.map(date => days.get(date) || { date, total: 0, minutes: 0 });
    for (const day of points) day.percent = day.total ? day.minutes * 100 / day.total : null;
    return { name, points };
  }

  function totalTrend(dates, byRecord) {
    const hours = new Map();
    for (const [record, minutes] of byRecord) hours.set(record.date, (hours.get(record.date) || 0) + minutes / 60);
    return { name: "总投入", labels: ["投入（小时）"], points: dates.map(date => ({ date, values: [Math.round((hours.get(date) || 0) * 100) / 100] })) };
  }

  // 汇总、明细与趋势使用同一份分摊结果。
  function build(summary, options) {
    const { range, total, byRecord, groups } = summary;
    const { mode, level, notes, filters, content, parentShare = true, detailId = null } = options;
    const error = rangeError(range, options.fullProject);
    if (error) throw new RangeError(error);
    if (mode === "project") return { range, mode, ...projectReview.build(summary, options,
      { calendar, dailyTrend, duration, share, recordSection }) };
    if (mode === "rhythm" || mode === "follow") {
      const dates = calendar(range);
      const report = activity[mode](summary, options, dates, duration, share);
      const selected = detailId && report.sections.flatMap(section => section.rows).find(row => row.detailKey === detailId);
      if (selected) {
        const name = selected.cells[0];
        if (!selected.keepTrend) {
          const title = mode === "rhythm" ? "时间片投入 · " + name : name;
          report.trend = dailyTrend(dates, byRecord, selected, title);
        }
        const rows = selected.records.map(record => {
          const path = options.work.nodePath(record.taskId).map(displayName);
          if (path.length === 1) path.unshift("未整理");
          return { record, path: path.join(" / ") };
        });
        if (rows.length) report.sections.push(recordSection(rows, "时间片明细 · " + name, byRecord, notes));
      }
      return { range, ...report };
    }
    const time = mode === "time";
    const misc = mode === "misc";
    if (!time && !misc) throw new Error("未知复盘类型");
    const days = new Set([...byRecord.keys()].map(r => r.date)).size;
    const projects = [];
    const buckets = { project: [], loose: [] };
    const tree = [];
    let tasks = 0;
    let focus;
    let detailName = "";
    const rows = [];
    const compare = parentShare && (level !== "direction" || detailId);
    const taskNames = new Map();
    function collectTaskNames(group) {
      if (group.kind === "task") taskNames.set(group.id, group.name);
      else for (const child of group.children.values()) collectTaskNames(child);
    }
    if (content) groups.forEach(collectTaskNames);
    function visit(group, path, parent, ancestors = [], inherited = false) {
      const names = [...path, group.name];
      const key = group.id === null ? "unassigned" : "node:" + group.id;
      if (key === detailId) {
        focus = group;
        detailName = names.join(" / ");
      }
      const task = group.kind === "task";
      const project = group.kind === "project";
      const type = project ? "excludedWorkItems" : "excludedTypes";
      const filter = filters && !task ? { id: group.id, type, disabled: inherited } : undefined;
      const excluded = inherited || Boolean(filter && filters[type].has(group.id));
      const records = filters ? group.records.filter(record => byRecord.has(record)) : group.records;
      if (time) {
        const cells = [group.name, duration(group.minutes), share(group.minutes, total),
          ...(compare ? [parent ? share(group.minutes, parent.minutes) : "—"] : []), records.length];
        const hints = ["", "", duration(group.minutes) + " / 全部 " + duration(total),
          compare && parent ? duration(group.minutes) + " / " + parent.name + " " + duration(parent.minutes) : ""];
        if (content) {
          const items = new Map();
          for (const record of records) {
            if (!items.has(record.taskId)) items.set(record.taskId, []);
            items.get(record.taskId).push(record.content);
          }
          const full = task ? records.map(record => record.content).join("；") :
            [...items].map(([id, contents]) => taskNames.get(id) + "：" + contents.join("；")).join("｜");
          const chars = [...full];
          hints[cells.length] = task ? "" : full;
          cells.push(!task && chars.length > 80 ? chars.slice(0, 79).join("") + "…" : full);
        }
        tree.push({ cells, filter, excluded, ancestors, task, detailKey: key, depth: path.length, title: names.join(" / "), hints });
      }
      if (task) {
        if (!excluded) tasks++;
        const selectedMisc = misc && isSystemTask(group);
        if (selectedMisc) buckets[group.fixed ? "loose" : "project"].push(group);
        if ((time || selectedMisc) && key === detailId) {
          for (const r of records) rows.push({ record: r, path: names.join(" / ") });
        }
        return;
      }
      if (project) projects.push({ group, path: names.join(" / "), excluded });
      for (const child of byMinutes(group.children)) visit(child, names, group, [...ancestors, key], excluded);
    }
    for (const group of groups) visit(group, []);
    const metrics = [["总工时", duration(total)], ["记录天数", days], ["日均工时", days ? duration(total / days) : "—"],
      ["方向", groups.filter(g => g.kind === "direction" && !filters?.excludedTypes.has(g.id)).length],
      ["项目", projects.filter(p => !p.excluded).length],
      ["工作项", tasks], ["时间片", byRecord.size]];
    const sections = [];
    if (misc) {
      function summary(label, items, key) {
        const minutes = items.reduce((sum, g) => sum + g.minutes, 0);
        const count = items.reduce((sum, g) => sum + g.records.length, 0);
        if (key && key === detailId && count) {
          focus = { records: items.flatMap(g => g.records) };
          detailName = label;
          const paths = new Map(projects.map(p => [p.group.id, p.path]));
          for (const item of items) {
            const path = (paths.get(item.parentId) || "未整理") + " / " + item.name;
            for (const record of item.records) rows.push({ record, path });
          }
        }
        return { detailKey: count ? key : undefined,
          cells: [label, duration(minutes), share(minutes, total), count, count ? duration(minutes / count) : "—"] };
      }
      sections.push({ name: "零碎工作", percentages: [2], headers: ["类别", "投入", "占总工时", "时间片", "单次平均"], rows: [
        summary("项目内零碎工作", buckets.project, "misc:projects"),
        { ...summary("未整理下的零碎工作", buckets.loose), detailKey: buckets.loose.length ? "node:" + buckets.loose[0].id : undefined },
        { ...summary("零碎工作合计", [...buckets.project, ...buckets.loose], "misc:all"), subtotal: true },
      ] });
      // 每条零碎工作只列在直属项目，分母包含该项目的下级工时。
      if (buckets.project.length) {
        const paths = new Map(projects.map(p => [p.group.id, p]));
        sections.push({ name: "项目内零碎工作", percentages: [3], headers: ["项目", "含下级总工时", "直属零碎工时", "占项目工时", "时间片", "单次平均"],
          rows: byMinutes(buckets.project).map(g => {
            const { group, path } = paths.get(g.parentId);
            return { detailKey: "node:" + g.id, cells: [path, duration(group.minutes), duration(g.minutes), share(g.minutes, group.minutes),
              g.records.length, duration(g.minutes / g.records.length)] };
          }) });
      }
    }
    if (time) {
      const selected = tree.find(row => row.detailKey === detailId);
      const branch = selected?.task ? selected.ancestors.at(-1) : selected?.detailKey;
      const visible = tree.filter(row => {
        if (!row.depth) return true;
        if (!selected) return level === "task" || (level === "project" && !row.task);
        // 方向展开整棵子树；项目路径上保留同级项目入口，不展开旁支。
        if (!selected.depth) return row.ancestors.includes(branch);
        const parent = row.ancestors.at(-1);
        return parent === branch || (!row.task && selected.ancestors.includes(parent));
      });
      sections.push({ name: "时间分配", percentages: compare ? [2, 3] : [2], headers: ["工作树", "投入", "占总工时", ...(compare ? ["占上级工时"] : []), "时间片", ...(content ? ["工作内容"] : [])], rows: visible });
    }
    if (rows.length) sections.push(recordSection(rows, (time ? "时间片明细" : "零碎工作明细") + " · " + detailName, byRecord, notes));
    // 未选中任何行时，时间分配展示勾选范围内的每日总投入。
    const trend = focus ? dailyTrend(calendar(range), byRecord, focus, detailName) : time ? totalTrend(calendar(range), byRecord) : null;
    return { range, metrics, sections, trend };
  }

  function recordSection(rows, name, byRecord, notes) {
    rows.sort((a,b) => a.record.date.localeCompare(b.record.date) || a.record.start.localeCompare(b.record.start));
    return { details: true, name, headers: ["日期", "时段", "归属", "工作内容", "计入工时", ...(notes ? ["备注"] : [])],
      rows: rows.map(({ record: r, path }) => ({ cells: [r.date, r.start + "–" + recordEndLabel(r), path,
        r.content, duration(byRecord.get(r)), ...(notes ? [r.note] : [])] })) };
  }

  function markdown(report) {
    return report.mode === "project" ? projectReview.markdown(report, formatMarkdown) : formatMarkdown(report);
  }

  function formatMarkdown({ range, metrics, sections, trend, rule, title = "时间复盘" }) {
    const lines = ["# " + title, "", range.start + " 至 " + range.end, "",
      metrics.map(([key, value]) => key + "：" + value).join(" · "), "",
      rule || "工时按重叠时段分摊，日均按有记录的天数计算。"];
    const row = cells => "| " + cells.map(c => String(c).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
      .replaceAll("|", "&#124;").replace(/\r?\n/g, "<br>")).join(" | ") + " |";
    if (trend) {
      lines.push("", "## 每日趋势 · " + trend.name, "", row(["日期", ...(trend.labels || ["投入", "占当日工时"])]), row(["---", "---", "---"]));
      for (const day of trend.points) lines.push(row([day.date, ...(day.values
        ? day.values.map(n => n ?? "—") : [duration(day.minutes), share(day.minutes, day.total)])]));
    }
    for (const section of sections) {
      lines.push("", "## " + section.name, "", row(section.headers), row(section.headers.map(() => "---")));
      for (const { cells, title } of section.rows) lines.push(row(title ? [title, ...cells.slice(1)] : cells));
    }
    return lines.join("\n");
  }
  return { build, markdown, duration, rangeError };
})();

if (typeof module !== "undefined") module.exports = DailyReview;
