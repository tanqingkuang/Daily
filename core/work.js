const DailyWork = (() => {
  const { formatDate, shiftDate, normalizeTime, recordEndDate, recordEndMinute, timeMinute } =
    typeof module !== "undefined" ? require("./time") : DailyTime;

  function nextId(prefix, collection) {
    return `${prefix}-${Date.now().toString(36)}-${String(collection.length + 1).padStart(3, "0")}`;
  }

  const MISC_TASK_NAME = "零碎工作";

  function isSystemTask(node) {
    return node?.kind === "task" && (node.fixed || node.systemRole === "misc");
  }

  function displayName(node) {
    if (isSystemTask(node)) return MISC_TASK_NAME;
    return node.kind === "task" && node.name === MISC_TASK_NAME ? "零碎工作（独立项）" : node.name;
  }

  function taskType(node) {
    return isSystemTask(node) ? "standing" : node.taskType ?? "todo";
  }

  function createTree(state) {
    function getNode(id) {
      return state.nodes.find((item) => item.id === id);
    }

    function nodePath(taskId) {
      const task = getNode(taskId);
      const project = getNode(task?.parentId);
      return project ? [getNode(project.parentId), project, task] : [task];
    }

    function isMiscTask(node) {
      return isSystemTask(node) && getNode(node.parentId)?.kind === "project";
    }

    function projectMiscTask(projectId) {
      return state.nodes.find((node) => node.parentId === projectId && isMiscTask(node)) ?? {
        id: nextId("task", state.nodes), kind: "task", parentId: projectId, name: MISC_TASK_NAME, taskType: "standing", systemRole: "misc",
        order: firstOrder(projectId), createdAt: new Date().toISOString(),
      };
    }

    function archivedAncestor(task) {
      return nodePath(task.id).find((node) => node?.archived);
    }

    function taskStatus(task) {
      if (archivedAncestor(task)) return "（已归档）";
      return task.done ? "（已完成）" : "";
    }

    function firstOrder(parentId) {
      return state.nodes.reduce((min, node) => node.parentId === parentId ? Math.min(min, node.order) : min, 0) - 1;
    }

    return { getNode, nodePath, isMiscTask, projectMiscTask, taskStatus, archivedAncestor, firstOrder };
  }

  function recentUse(records, getNode) {
    const taskTimes = new Map();
    const projectTimes = new Map();
    const directionTimes = new Map();
    for (const record of records) {
      const time = recordEndDate(record) + record.end;
      const projectId = getNode(record.taskId)?.parentId;
      const directionId = getNode(projectId)?.parentId ?? null;
      for (const [times, id] of [[taskTimes, record.taskId], [projectTimes, projectId], [directionTimes, directionId]]) {
        if (time > (times.get(id) ?? "")) times.set(id, time);
      }
    }
    return { taskTimes, projectTimes, directionTimes };
  }

  function taskPickerGroups(state, { getNode, taskStatus }, editTaskId) {
    const { taskTimes, projectTimes, directionTimes } = recentUse(state.records, getNode);
    const compare = (times) => (a, b) =>
      (times.get(b.id) ?? "").localeCompare(times.get(a.id) ?? "") || a.order - b.order;
    const directions = new Map();
    const projects = new Map();
    for (const task of state.nodes) {
      if (task.kind !== "task") continue;
      const status = taskStatus(task);
      if (status && task.id !== editTaskId) continue;
      const project = getNode(task.parentId);
      const direction = getNode(project?.parentId);
      const directionId = direction?.id ?? null;
      if (!directions.has(directionId)) directions.set(directionId, {
        id: directionId, label: direction?.name ?? "未整理", order: direction?.order ?? Infinity, options: [],
      });
      if (!projects.has(task.parentId)) {
        const group = { id: task.parentId, label: project?.name ?? "—", order: project?.order ?? 0, options: [] };
        projects.set(task.parentId, group);
        directions.get(directionId).options.push(group);
      }
      const name = displayName(task);
      projects.get(task.parentId).options.push({ id: task.id, label: name + status, name, order: task.order });
    }
    for (const { options } of projects.values()) options.sort(compare(taskTimes));
    for (const { options } of directions.values()) options.sort(compare(projectTimes));
    return [...directions.values()].sort(compare(directionTimes));
  }

  function createPlanner(state, { getNode, archivedAncestor, taskStatus }) {
    function plannedTasks(date) {
      // 恢复的异日日程也进入当天计划，原预约仍只在预约日自动列出。
      const manual = (state.plans[date] ?? []).map(getNode).filter(node =>
        node && (taskType(node) === "todo" || (taskType(node) === "schedule" && node.booking.date !== date)));
      const bookings = state.nodes.filter((node) => node.booking?.date === date && taskType(node) === "schedule")
        .sort((a, b) => a.booking.start.localeCompare(b.booking.start));
      return [...bookings, ...manual].filter((node) => !archivedAncestor(node));
    }

    function availableTodo(node) {
      return node?.kind === "task" && taskType(node) === "todo" && !taskStatus(node);
    }

    function carryOver(today) {
      if (Object.hasOwn(state.plans, today)) return null;
      const previous = Object.keys(state.plans).filter(date => date < today && state.plans[date].length).sort().at(-1);
      if (!previous) return null;
      const ids = state.plans[previous].filter(id => availableTodo(getNode(id)));
      return ids.length ? { previous, ids } : null;
    }

    function dailyPlan(today, sort, historyDays) {
      const planned = plannedTasks(today);
      const plannedIds = new Set(planned.map((node) => node.id));
      const pool = state.nodes.filter((node) => availableTodo(node) && !plannedIds.has(node.id));
      const byDeadline = (a, b) =>
        Number(!a.deadline) - Number(!b.deadline) || (a.deadline || "").localeCompare(b.deadline || "");
      const rank = { high: 0, medium: 1, low: 2 };
      // 未设优先级按低优先级处理。
      const byPriority = (a, b) => (rank[a.priority] ?? 2) - (rank[b.priority] ?? 2);
      const byProject = (a, b) => {
        if (a.parentId === b.parentId) return 0;
        if (a.parentId == null) return -1;
        if (b.parentId == null) return 1;
        const projectA = getNode(a.parentId);
        const projectB = getNode(b.parentId);
        const directionA = getNode(projectA?.parentId);
        const directionB = getNode(projectB?.parentId);
        return (directionA?.order ?? 0) - (directionB?.order ?? 0) ||
          (projectA?.order ?? 0) - (projectB?.order ?? 0) || a.parentId.localeCompare(b.parentId);
      };
      const byTaskOrder = (a, b) => a.order - b.order || a.id.localeCompare(b.id);
      const deadlineOrder = (a, b) => byDeadline(a, b) || byPriority(a, b);
      if (sort === "project") {
        pool.sort((a, b) => deadlineOrder(a, b) || byTaskOrder(a, b));
      } else if (sort === "deadline") {
        pool.sort((a, b) => deadlineOrder(a, b) || byProject(a, b) || byTaskOrder(a, b));
      } else {
        pool.sort((a, b) => byPriority(a, b) || byDeadline(a, b) || byProject(a, b) || byTaskOrder(a, b));
      }
      const tasks = state.nodes.filter((node) => node.kind === "task");
      const overdue = tasks.filter((node) => node.booking?.date < today && !node.done &&
        !plannedIds.has(node.id) && !archivedAncestor(node));
      const finished = tasks.filter((node) => node.done && Number.isFinite(Date.parse(node.completedAt)))
        .sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt));
      const completionDay = (node) => formatDate(new Date(node.completedAt));
      const completed = finished.filter((node) => completionDay(node) === today);
      const cutoff = historyDays === 0 ? "" : shiftDate(today, -historyDays);
      const history = finished.filter((node) => completionDay(node) >= cutoff && completionDay(node) < today);
      // 旧版完成项可能没有时间戳，仅在「全部」末尾列出。
      if (historyDays === 0) history.push(...tasks.filter(node => node.done && !Number.isFinite(Date.parse(node.completedAt))));
      return { pool, planned, overdue, completed, history };
    }

    return { plannedTasks, availableTodo, carryOver, dailyPlan };
  }

  function editTask(state, getNode, node, { name, type, description, booking, priority, deadline }, today) {
    if (isSystemTask(node)) return { error: "系统内置的零碎工作不能修改。" };
    if (type === "schedule" && booking.start >= booking.end) return { error: "结束时间需晚于开始时间。" };
    const existing = getNode(node.id);
    const converted = Boolean(existing && taskType(existing) !== type);
    const updated = { ...node, name, taskType: type, description };
    if (converted) {
      delete updated.done;
      delete updated.completedAt;
    }
    if (type === "schedule") {
      updated.booking = booking;
      if (!node.booking) {
        updated.originalBooking = booking;
        updated.bookingId = crypto.randomUUID();
      }
    } else {
      delete updated.booking;
      delete updated.bookingId;
    }
    updated.priority = type === "todo" && priority;
    updated.deadline = type === "todo" && deadline;
    for (const key of ["priority", "deadline", "description"]) if (!updated[key]) delete updated[key];
    const changes = { nodes: existing ? state.nodes.map(item => item === existing ? updated : item) : [...state.nodes, updated] };
    const planned = state.plans[today] ?? [];
    const rescheduled = type === "schedule" && existing?.booking?.date !== booking.date;
    if ((converted || rescheduled) && planned.includes(node.id)) {
      changes.plans = { ...state.plans, [today]: planned.filter(id => id !== node.id) };
    }
    return { changes, converted };
  }

  function completion(state, node, done, now = new Date()) {
    if (taskType(node) === "standing") return null;
    const updated = { ...node };
    if (done) {
      updated.done = true;
      updated.completedAt = now.toISOString();
    } else {
      delete updated.done;
      delete updated.completedAt;
    }
    const changes = { nodes: state.nodes.map((item) => item === node ? updated : item) };
    // 完成状态和实际时间片一次写入。重新打开不撤销已经发生的工作。
    if (updated.done && node.booking && !state.records.some((record) =>
      record.taskId === node.id && record.bookingId === node.bookingId)) {
      changes.records = [...state.records, {
        ...node.booking, id: nextId(node.booking.date.replaceAll("-", ""), state.records),
        taskId: node.id, taskType: "schedule", bookingId: node.bookingId, content: node.name, note: node.description ?? "",
      }];
    }
    const today = formatDate(now);
    if (!done && node.booking?.date !== today) {
      const ids = state.plans[today] ?? [];
      if (!ids.includes(node.id)) changes.plans = { ...state.plans, [today]: [...ids, node.id] };
    }
    return changes;
  }

  function canMergeTask({ taskStatus }, source, target) {
    return source?.kind === "task" && !isSystemTask(source) &&
      target?.kind === "task" && source.id !== target.id && !taskStatus(target);
  }

  function mergeTask(state, source, target) {
    if (!canMergeTask(createTree(state), source, target)) return { error: "请选择可合并的工作项。" };
    const type = taskType(target);
    const records = state.records.map(record => {
      if (record.taskId !== source.id) return record;
      const moved = {
        ...record, taskId: target.id, taskType: type, bookingId: target.bookingId,
        note: record.note ? `${source.name}；${record.note}` : source.name,
      };
      if (!moved.bookingId) delete moved.bookingId;
      return moved;
    });
    const plans = Object.fromEntries(Object.entries(state.plans).map(([date, ids]) => [
      date, [...new Set(ids.flatMap(id => id !== source.id ? [id] : type === "todo" ? [target.id] : []))],
    ]));
    return { changes: { records, plans, nodes: state.nodes.filter(node => node.id !== source.id) } };
  }

  function validateInterval(start, end, endNextDay, quick) {
    if (quick && !start) return "今天还没有记录，没有可接续的时间，请先填写开始时间。";
    if (!start || !end) return "请填写有效的时间，例如 9:00、09:00 或 9:5。";
    const minutes = recordEndMinute({ end, endNextDay }) - timeMinute(start);
    if (minutes > 1440) return "时间片不能超过 24 小时。";
    if (minutes <= 0) return quick ? "开始时间需早于当前时间。" : "结束时间需晚于开始时间。";
  }

  function canRecord(task, project, original, taskStatus) {
    if (task?.kind !== "task") return false;
    if (project) return !taskStatus(project);
    return !taskStatus(task) || task.id === original?.taskId;
  }

  function prepareRecord(state, { getNode, projectMiscTask, taskStatus }, input, quick) {
    let { recordId: id, date, taskId, content, note, start, end, endNextDay } = input;
    if (!date) return { error: "请选择记录日期。" };
    const selected = getNode(taskId);
    const project = !quick && selected?.kind === "project" ? selected : null;
    const task = project ? projectMiscTask(project.id) : selected;
    const original = state.records.find((record) => record.id === id);
    if (!canRecord(task, project, original, taskStatus)) return { error: "请选择可用的工作项。" };
    if (!quick && !content.trim()) return { error: "请填写工作内容。" };
    start = normalizeTime(start);
    end = normalizeTime(end);
    const error = validateInterval(start, end, endNextDay, quick);
    if (error) return { error };
    taskId = task.id;
    const record = {
      ...original,
      taskType: original?.taskId === taskId ? original.taskType : taskType(task),
      bookingId: original?.taskId === taskId ? original.bookingId : task.bookingId,
      id: id || nextId(date.replaceAll("-", ""), state.records),
      date, taskId, content: content.trim(), note: note.trim(), start, end,
    };
    if (endNextDay) record.endNextDay = true;
    else delete record.endNextDay;
    const records = id
      ? state.records.map((entry) => entry.id === id ? record : entry)
      : [...state.records, record];
    return { record, changes: { records, ...(!getNode(taskId) && { nodes: [...state.nodes, task] }) } };
  }

  // 绑定当前数据快照；写入由调用方提供，业务规则不直接修改快照。
  function create(state) {
    const tree = createTree(state);
    async function saveRecord(input, quick, commit) {
      const { record, changes, error } = prepareRecord(state, tree, input, quick);
      if (error) return { error, record: null };
      return { record: await commit(changes) ? record : null };
    }

    return {
      ...tree, ...createPlanner(state, tree), saveRecord,
      taskPickerGroups: id => taskPickerGroups(state, tree, id),
      canMergeTask: (source, target) => canMergeTask(tree, source, target),
      mergeTask: (source, target) => mergeTask(state, source, target),
      editTask: (node, fields, today) => editTask(state, tree.getNode, node, fields, today),
      completion: (node, done, now) => tree.archivedAncestor(node) ? null : completion(state, node, done, now),
    };
  }

  return { create, nextId, MISC_TASK_NAME, taskType, isSystemTask, displayName };
})();

if (typeof module !== "undefined") module.exports = DailyWork;
