const DailyActivity = (() => {
  const { taskType, displayName } = typeof module !== "undefined" ? require("./work") : DailyWork;
  const { formatDate, todayString, recordMinutes, recordEndMinute, timeMinute } =
    typeof module !== "undefined" ? require("./time") : DailyTime;

  const daysBetween = (start, end) => (Date.parse(end) - Date.parse(start)) / 86400000;
  const localDay = stamp => Number.isFinite(Date.parse(stamp)) ? formatDate(new Date(stamp)) : "";
  const sum = (items, field) => items.reduce((n, item) => n + item[field], 0);

  function rhythm({ total, byRecord }, { work, short = 15 }, dates, duration, share) {
    const days = new Map();
    const bands = [
      { label: "≤ " + short + " 分钟", records: [] },
      { label: "> " + short + " 分钟且 < 1 小时", records: [] },
      { label: "≥ 1 小时", records: [] },
    ];
    for (const r of byRecord.keys()) {
      if (!days.has(r.date)) days.set(r.date, []);
      days.get(r.date).push(r);
      const length = recordMinutes(r);
      bands[length <= short ? 0 : length < 60 ? 1 : 2].records.push(r);
    }
    const daily = [];
    for (const [date, records] of days) {
      records.sort((a,b) => a.start.localeCompare(b.start) || recordEndMinute(a) - recordEndMinute(b));
      let switches = 0, projects = 0, longest = 0, run = 0, end = -1, previous;
      // 只对同日不重叠的相邻记录计切换，重叠区间不推测任务执行顺序。
      for (const [i, r] of records.entries()) {
        const start = timeMinute(r.start);
        // 同时开始或同时结束时，没有唯一的切换对象，也不能拼接连续投入。
        const uniqueStart = records[i + 1]?.start !== r.start && records[i - 1]?.start !== r.start;
        const adjacent = uniqueStart && previous && start >= end;
        if (adjacent && previous.taskId !== r.taskId) {
          switches++;
          if (work.getNode(previous.taskId)?.parentId !== work.getNode(r.taskId)?.parentId) projects++;
        }
        run = adjacent && start === end && previous.taskId === r.taskId ? run + recordMinutes(r) : recordMinutes(r);
        longest = Math.max(longest, run);
        previous = recordEndMinute(r) > end ? r : null;
        end = Math.max(end, recordEndMinute(r));
      }
      daily.push({ date, records, switches, projects, longest,
        minutes: records.reduce((n,r) => n + byRecord.get(r), 0),
        shortCount: records.filter(r => recordMinutes(r) <= short).length });
    }
    daily.sort((a,b) => b.date.localeCompare(a.date));
    const lookup = new Map(daily.map(d => [d.date, d]));
    const trend = { name: "每小时切换次数", labels: ["工作项切换（次/小时）", "其中跨项目（次/小时）"],
      points: dates.map(date => {
        const day = lookup.get(date);
        const hourly = count => Number((count * 60 / day.minutes).toFixed(2));
        return { date, values: day?.minutes > 0 ? [hourly(day.switches), hourly(day.projects)] : [null, null] };
      }) };
    const metrics = [["总工时", duration(total)], ["时间片", byRecord.size], ["短时间片", bands[0].records.length],
      ["工作项切换", sum(daily,"switches")], ["其中跨项目", sum(daily,"projects")],
      ["日均切换", (sum(daily,"switches") / daily.length).toFixed(1)],
      ["最长连续", duration(Math.max(...daily.map(d => d.longest)))]];
    const sections = [
      { name: "时间片长度", percentages: [2, 4], headers: ["原始时长", "时间片", "占片数", "分摊投入", "占总工时"],
        tips: ["分组按时间片原始长度，投入按重叠分摊后的工时"],
        rows: bands.map(({label, records}, i) => {
          const minutes = records.reduce((n,r) => n + byRecord.get(r), 0);
          return { cells: [label, records.length, share(records.length, byRecord.size), duration(minutes), share(minutes, total)],
            detailKey: records.length ? "band:" + i : null, records };
        }) },
      { name: "每日节奏", headers: ["日期", "投入", "时间片", "短片", "切换", "跨项目", "最长连续"],
        tips: ["按时间片开始日期", "", "", "原始时长不超过所选上限", "同日相邻且不重叠的不同工作项，不代表被打断",
          "工作项切换中，直属项目变化的次数，含未整理", "同一工作项首尾相接的原始时长"],
        rows: daily.map(d => ({ detailKey: "day:" + d.date, records: d.records, keepTrend: true,
          cells: [d.date, duration(d.minutes), d.records.length, d.shortCount, d.switches, d.projects, duration(d.longest)] })) },
    ];
    const rule = "按起始日统计。同日相邻且不重叠的不同工作项计切换，直属项目变化计跨项目（含未整理），不等于打断。每小时切换次数按当日分摊总工时折算。连续指同一工作项首尾相接的原始时长。日均按记录日计算。";
    return { metrics, sections, trend, rule };
  }

  function activityIndex(records,work,byRecord,today) {
    const stats = new Map();
    function activity(id) {
      if (!stats.has(id)) stats.set(id, { records: [], days: new Set(), minutes: 0, last: "" });
      return stats.get(id);
    }
    const paths = new Map();
    for (const r of records) {
      if (!paths.has(r.taskId)) paths.set(r.taskId, work.nodePath(r.taskId));
      for (const node of paths.get(r.taskId)) {
        if (node.kind === "direction") continue;
        const item = activity(node.id);
        if (r.date <= today && r.date > item.last) item.last = r.date;
        if (byRecord.has(r)) {
          item.records.push(r);
          item.days.add(r.date);
          item.minutes += byRecord.get(r);
        }
      }
    }
    return activity;
  }

  function follow({ range, byRecord }, { state, work, today = todayString() }, dates, duration) {
    const inside = date => date >= range.start && date <= range.end;
    const period = new Set(dates);
    const plans = new Map();
    function plan(id, date) {
      if (!period.has(date)) return;
      if (!plans.has(id)) plans.set(id, new Set());
      plans.get(id).add(date);
    }
    for (const [date, ids] of Object.entries(state.plans)) {
      if (period.has(date) && Array.isArray(ids)) for (const id of ids) plan(id, date);
    }
    const plannedToday = new Set(work.plannedTasks(today).map(t => t.id));
    const activity = activityIndex(state.records,work,byRecord,today);
    const planned = [], pool = [], projects = [], done = [];
    let overdue = 0, missed = 0;
    for (const node of state.nodes) {
      if (node.kind === "direction" || (node.kind === "task" && taskType(node) === "standing")) continue;
      const { id } = node;
      const item = activity(id);
      const path = work.nodePath(id).map(displayName);
      if (!node.parentId) path.unshift("未整理");
      const name = path.join(" / ");
      const created = localDay(node.createdAt);
      const known = created && Date.parse(node.createdAt) > 0 && created <= today;
      const age = known ? daysBetween(created, today) : null;
      const idle = item.last ? daysBetween(item.last, today) : age;
      const row = { records: item.records, idle };
      const last = item.last || "无记录";
      if (node.kind === "project") {
        if (!work.archivedAncestor(node) && (!known || created <= range.end || item.records.length)) {
          projects.push({ ...row, detailKey: "project:" + id, cells: [name, duration(item.minutes), item.days.size, last, idle ?? "—"] });
        }
        continue;
      }
      if (node.booking) plan(id, node.booking.date);
      const completed = node.done && localDay(node.completedAt);
      if (completed && inside(completed)) {
        done.push({ ...row, detailKey: "done:" + id, cells: [name, completed, plans.get(id)?.size || 0, duration(item.minutes)] });
      }
      if (node.done || work.archivedAncestor(node)) continue;
      const deadline = node.deadline || node.booking?.date;
      const late = deadline && deadline < today;
      const due = deadline ? deadline + (late ? " 已逾期" : "") : "—";
      const priority = ({ high: "高", medium: "中", low: "低" })[node.priority] || "—";
      const scheduled = plans.get(id);
      const inPool = taskType(node) === "todo" && !plannedToday.has(id);
      if (late && (scheduled || node.booking || inPool)) overdue++;
      if (scheduled || (node.booking && late)) {
        const blank = [...(scheduled || [])].filter(date => date <= today && !item.days.has(date)).length;
        if (blank) missed++;
        planned.push({ ...row, detailKey: "plan:" + id, blank, cells: [name, scheduled?.size || 0, blank, duration(item.minutes), last, due] });
      }
      if (inPool) {
        pool.push({ ...row, detailKey: "pool:" + id, cells: [name, priority, age ?? "—", last, duration(item.minutes), due] });
      }
    }
    const byIdle = (a,b) => (b.idle ?? -1) - (a.idle ?? -1);
    const sections = [
      { name: "期内规划及逾期日程 · 当前未完成", headers: ["工作项", "规划天", "无记录天", "期内投入", "最近记录", "截止 / 日程"],
        tips: ["与当前 TODO 池可能重复", "所选期间进入规划的不同日期数，含日程", "截至今天，计划当日没有该项时间片的天数，不等于未做",
          "", "截至今天最近一次记录，不限所选期间"],
        rows: planned.sort((a,b) => b.blank - a.blank || byIdle(a,b)) },
      { name: "当前 TODO 池", headers: ["工作项", "优先级", "创建至今天数", "最近记录", "期内投入", "截止"],
        tips: ["今天未列入规划的在用待办，可能与期内规划重叠", "", "创建至今天数，不是入池时长；旧数据未知时显示横线",
          "截至今天最近一次记录，不限所选期间"],
        rows: pool.sort(byIdle) },
      { name: "项目投入", headers: ["项目", "期内投入", "记录天数", "最近记录", "无记录天数"],
        tips: ["仅列出未归档项目", "按当前归属汇总，包含子项目工时", "", "截至今天最近一次记录", "从最近一次记录或创建日到今天，未知时显示横线"],
        rows: projects.sort(byIdle) },
      { name: "期内完成", headers: ["工作项", "完成日期", "规划天", "期内投入"],
        rows: done.sort((a,b) => b.cells[1].localeCompare(a.cells[1])) },
    ];
    const metrics = [["规划未结", planned.length], ["有空白规划日", missed], ["当前池中", pool.length],
      ["逾期（去重）", overdue], ["期内完成", done.length], ["在用项目", projects.length],
      ["零投入项目", projects.filter(p => !p.records.length).length]];
    const rule = "当前状态截至 " + today + "，不是历史快照。期内规划与当前待办池可能重叠，逾期按两表去重。无记录按时间片起始日，项目从最近记录或创建日算至今天；不代表没有进展。";
    return { metrics, sections: sections.filter(s => s.rows.length), rule };
  }

  return { rhythm, follow };
})();

if (typeof module !== "undefined") module.exports = DailyActivity;
