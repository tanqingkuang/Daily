const DailyTime = (() => {
  function todayString() {
    return formatDate(new Date());
  }

  function parseDate(dateString) {
    const [year, month, day] = dateString.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  function shiftDate(day, offset) {
    const date = parseDate(day);
    date.setDate(date.getDate() + offset);
    return formatDate(date);
  }

  function formatDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function deadlineStatus(deadline, done, today = new Date()) {
    if (typeof deadline !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return null;
    const timestamp = Date.parse(deadline);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== deadline) return null;
    const localDay = formatDate(today);
    // 用 UTC 日期编号相减，避免夏令时使本地两天之间少于或多于 24 小时。
    const days = (timestamp - Date.parse(localDay)) / 86400000;
    const date = deadline.slice(0, 4) === localDay.slice(0, 4) ? deadline.slice(5) : deadline;
    if (done) return { text: date, kind: "date" };
    if (days < 0) return { text: `⚠ 已过期 ${-days} 天`, kind: "overdue" };
    if (days === 0) return { text: "⏰ 今天到期", kind: "today" };
    if (days === 1) return { text: "明天到期", kind: "tomorrow" };
    return { text: `${date} 到期`, kind: "date" };
  }

  function formatLongDate(dateString) {
    const date = parseDate(dateString);
    return new Intl.DateTimeFormat("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "long",
    }).format(date);
  }

  function weekLabel(day, today = todayString()) {
    const monday = (value) => shiftDate(value, 1 - (parseDate(value).getDay() || 7));
    const start = monday(day);
    // 用日历日期计算周差，避免夏令时改变两次本地午夜之间的小时数。
    const offset = (Date.parse(start) - Date.parse(monday(today))) / 604800000;
    const label = offset === 0 ? "本周" : offset === -1 ? "上周" : offset === 1 ? "下周" :
      offset < 0 ? `${-offset}周前` : `${offset}周后`;
    return { label, start, end: shiftDate(start, 6) };
  }

  function dateRange(range, date, customStart, customEnd) {
    const baseDate = parseDate(date);
    if (range === "custom") return { start: customStart || date, end: customEnd || date };

    if (range === "day") {
      const date = formatDate(baseDate);
      return { start: date, end: date };
    }

    if (range === "week") {
      const day = baseDate.getDay() || 7;
      const start = new Date(baseDate);
      start.setDate(baseDate.getDate() - day + 1);
      const end = new Date(start);
      end.setDate(start.getDate() + 6);
      return { start: formatDate(start), end: formatDate(end) };
    }

    if (range === "month") {
      const start = new Date(baseDate.getFullYear(), baseDate.getMonth(), 1);
      const end = new Date(baseDate.getFullYear(), baseDate.getMonth() + 1, 0);
      return { start: formatDate(start), end: formatDate(end) };
    }

    if (range === "year") return { start: date.slice(0, 4) + "-01-01", end: date.slice(0, 4) + "-12-31" };
    const quarterStartMonth = Math.floor(baseDate.getMonth() / 3) * 3;
    const start = new Date(baseDate.getFullYear(), quarterStartMonth, 1);
    const end = new Date(baseDate.getFullYear(), quarterStartMonth + 3, 0);
    return { start: formatDate(start), end: formatDate(end) };
  }

  function normalizeTime(value) {
    if (typeof value !== "string") return null;
    // 兼容全角冒号、首尾空格
    let raw = value.trim().replace(/：/g, ":");
    if (!raw) return null;

    let hour;
    let minute;
    if (raw.includes(":")) {
      const parts = raw.split(":");
      if (parts.length !== 2) return null;
      [hour, minute] = parts;
    } else if (/^\d{3,4}$/.test(raw)) {
      // 900 -> 9:00，0930 -> 09:30
      hour = raw.slice(0, raw.length - 2);
      minute = raw.slice(-2);
    } else if (/^\d{1,2}$/.test(raw)) {
      // 9 -> 09:00
      hour = raw;
      minute = "0";
    } else {
      return null;
    }

    if (!/^\d{1,2}$/.test(hour) || !/^\d{1,2}$/.test(minute)) return null;
    const h = Number(hour);
    const m = Number(minute);
    if (h > 23 || m > 59) return null;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }

  function minutesBetween(start, end) {
    return Math.max(0, timeMinute(end) - timeMinute(start));
  }

  function recordMinutes(record) {
    return Math.max(0, recordEndMinute(record) - timeMinute(record.start));
  }

  function timeMinute(time) {
    const [hour, minute] = (time ?? "").split(":").map(Number);
    return hour * 60 + minute;
  }

  function recordEndMinute(record) {
    return timeMinute(record.end) + (record.endNextDay ? 1440 : 0);
  }

  function recordEndDate(record) {
    return record.endNextDay ? shiftDate(record.date, 1) : record.date;
  }

  function recordEndLabel(record) {
    return (record.endNextDay ? "翌日" : "") + record.end;
  }

  function allocateMinutes(records) {
    const byRecord = new Map(records.map((record) => [record, 0]));
    const intervals = [...byRecord.keys()].map((record) => ({
      record, start: timeMinute(record.start), end: recordEndMinute(record),
    })).filter(({ start, end }) => Number.isFinite(end - start) && end > start);
    const points = [...new Set(intervals.flatMap(({ start, end }) => [start, end]))].sort((a, b) => a - b);
    let total = 0;
    for (let i = 1; i < points.length; i++) {
      const covered = intervals.filter(({ start, end }) => start <= points[i - 1] && end >= points[i]);
      if (!covered.length) continue;
      const length = points[i] - points[i - 1];
      total += length;
      for (const { record } of covered) byRecord.set(record, byRecord.get(record) + length / covered.length);
    }
    return { total, byRecord };
  }

  function allocateByDate(records, range) {
    // 按自然日分摊，按原记录的起始日汇总。范围外的相邻记录只参与分摊。
    const days = new Map();
    const byRecord = new Map();
    const owners = new Map();
    function add(date, segment, owner) {
      if (!days.has(date)) days.set(date, []);
      days.get(date).push(segment);
      owners.set(segment, owner);
    }
    for (const record of records) {
      const included = !range || (record.date >= range.start && record.date <= range.end);
      if (included) byRecord.set(record, 0);
      if (record.endNextDay) {
        add(record.date, { start: record.start, end: "24:00" }, record);
        add(recordEndDate(record), { start: "00:00", end: record.end }, record);
      } else {
        add(record.date, record, record);
      }
    }
    let total = 0;
    for (const day of days.values()) {
      for (const [segment, minutes] of allocateMinutes(day).byRecord) {
        const owner = owners.get(segment);
        if (!byRecord.has(owner)) continue;
        byRecord.set(owner, byRecord.get(owner) + minutes);
        total += minutes;
      }
    }
    return { total: stableMinutes(total), byRecord };
  }

  // 分摊保留小数，只消除求和在半分钟舍入边界附近产生的浮点尾差。
  function stableMinutes(minutes) {
    const boundary = Math.round(minutes * 2) / 2;
    return Math.abs(minutes - boundary) < 1e-9 ? boundary : minutes;
  }

  function allocateRange(records, range, include) {
    const previous = shiftDate(range.start, -1);
    const next = shiftDate(range.end, 1);
    const context = records.filter((record) =>
      (record.date >= range.start && record.date <= next) || (record.date === previous && record.endNextDay));
    return allocateByDate(include ? context.filter(include) : context, range);
  }

  function formatReportDuration(minutes) {
    minutes = stableMinutes(minutes);
    // 统一格式：不满 1 小时写「45m」，否则保留一位小数，如「4.0h」。
    if (minutes < 60) return `${Math.round(minutes)}m`;
    return `${(minutes / 60).toFixed(1)}h`;
  }

  function formatDetailedDuration(minutes) {
    const hours = Math.floor(minutes / 60);
    const restMinutes = minutes % 60;
    if (hours === 0) return `${restMinutes}min`;
    if (restMinutes === 0) return `${hours}h`;
    return `${hours}h${restMinutes}min`;
  }

  function latestRecord(records, date) {
    return records.reduce((latest, record) =>
      (!date || recordEndDate(record) === date) && (!latest ||
        recordEndDate(record) + record.end >= recordEndDate(latest) + latest.end) ? record : latest, null);
  }

  function clockTime(now) {
    return now.toTimeString().slice(0, 5);
  }

  function ballElapsed(records, now = new Date()) {
    const last = latestRecord(records, formatDate(now));
    const time = clockTime(now);
    const minutes = last && last.end <= time ? minutesBetween(last.end, time) : -1;
    return minutes >= 0 ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}` : "--";
  }

  return {
    todayString, parseDate, shiftDate, formatDate, deadlineStatus, formatLongDate, weekLabel, dateRange,
    normalizeTime, recordMinutes, timeMinute, recordEndMinute, recordEndDate, recordEndLabel,
    allocateMinutes, allocateByDate, allocateRange, formatReportDuration, formatDetailedDuration,
    latestRecord, clockTime, ballElapsed,
  };
})();

if (typeof module !== "undefined") module.exports = DailyTime;
