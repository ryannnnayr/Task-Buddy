export const intervals = {
  none: 'No',
  daily: 'Daily',
  weekly: 'Weekly',
  biweekly: 'Every 2 Weeks',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  annually: 'Annually'
};

export function dateKey(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export const asDate = key => new Date(key + 'T12:00:00');
export function addDays(key, count) {
  const date = asDate(key);
  date.setDate(date.getDate() + count);
  return dateKey(date);
}

export function addMonths(key, count, day = asDate(key).getDate()) {
  const date = asDate(key);
  date.setDate(1);
  date.setMonth(date.getMonth() + count);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return dateKey(date);
}

export function rangeFor(key, unit) {
  const date = asDate(key);
  const monday = addDays(key, -((date.getDay() + 6) % 7));
  let start = key;
  let next = addDays(key, 1);
  if (unit === 'weekly' || unit === 'biweekly') {
    start = monday;
    if (unit === 'biweekly') {
      const dayNumber = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
      const offset = ((dayNumber - 4) % 14 + 14) % 14;
      start = addDays(key, -offset);
    }
    next = addDays(start, unit === 'weekly' ? 7 : 14);
  }
  const sizes = { monthly: 1, quarterly: 3, annually: 12 };
  const size = sizes[unit];
  if (size) {
    const month = Math.floor(date.getMonth() / size) * size;
    start = dateKey(new Date(date.getFullYear(), month, 1));
    next = addMonths(start, size, 1);
  }
  return { start, end: addDays(next, -1) };
}

function holidays(year) {
  const fixed = [[0, 1], [5, 19], [6, 4], [10, 11], [11, 25]];
  const keys = [];
  for (const [month, day] of fixed) {
    const date = new Date(year, month, day);
    if (date.getDay() === 6) date.setDate(day - 1);
    if (date.getDay() === 0) date.setDate(day + 1);
    keys.push(dateKey(date));
  }
  for (const [month, weekday, nth] of [[0,1,3],[1,1,3],[4,1,-1],[8,1,1],[9,1,2],[10,4,4]]) {
    const date = new Date(year, month, nth < 0 ? new Date(year, month + 1, 0).getDate() : 1);
    const shift = nth < 0 ? -((date.getDay() - weekday + 7) % 7) : (weekday - date.getDay() + 7) % 7 + (nth - 1) * 7;
    date.setDate(date.getDate() + shift);
    keys.push(dateKey(date));
  }
  return keys;
}

function businessDay(key) {
  const date = asDate(key);
  const year = date.getFullYear();
  return date.getDay() > 0 && date.getDay() < 6 && ![...holidays(year), ...holidays(year + 1)].includes(key);
}

export function firstWorkDay(key) {
  while (!businessDay(key)) key = addDays(key, 1);
  return key;
}

export function nextOccurrence(item) {
  const shifts = { daily: 1, weekly: 7, biweekly: 14 };
  const months = { monthly: 1, quarterly: 3, annually: 12 };
  const base = item.anchorDate || item.scheduled;
  const increment = key => shifts[item.repeat] ? addDays(key, shifts[item.repeat]) : addMonths(key, months[item.repeat], item.anchorDay || asDate(base).getDate());
  let anchorDate = increment(base);
  let scheduled = anchorDate;
  if (item.weekdays) {
    scheduled = firstWorkDay(scheduled);
    while (scheduled <= item.scheduled) {
      anchorDate = increment(anchorDate);
      scheduled = anchorDate;
      scheduled = firstWorkDay(scheduled);
    }
  }
  return {scheduled, anchorDate, anchorDay: item.anchorDay || asDate(base).getDate()};
}

export const fresh = () => ({
  groups: [], items: [], events: [], templates: [],
  prefs: {view: 'list', cleanup: false, interval: 'daily', desktop: false, openOnly: false, todayOnly: false, promptCompletion: true, darkMode: false, timerType: 'splash', push: false, subscriptions: []},
  timer: null
});
export function normalize(raw) {
  return {...fresh(), ...raw, prefs:{...fresh().prefs, ...raw?.prefs}};
}

export function dueTimestamp(date, time) {
  if (!date || !time) return null;
  const due = new Date(date + 'T' + time);
  return Number.isFinite(due.getTime()) ? due.toISOString() : null;
}

export const frozenTimerMs = (timer, now = Date.now()) =>
  Math.max(0, timer.elapsedMs + (timer.startedAt === null ? 0 : now - timer.startedAt));
export const id = () => crypto.randomUUID();
export const childrenOf = (state, parentId, groupId) => state.items.filter(item => item.parentId === parentId && item.groupId === groupId);
export const timerSeconds = (timer, now = Date.now()) => Math.floor(frozenTimerMs(timer, now) / 1000);

export function subtree(state, rootId) {
  const ids = new Set([rootId]);
  for (let size = 0; size !== ids.size;) {
    size = ids.size;
    for (const item of state.items) if (ids.has(item.parentId)) ids.add(item.id);
  }
  return ids;
}

export function completeItem(state, itemId, seconds, now = new Date()) {
  const item = state.items.find(entry => entry.id === itemId);
  if (!item || item.completedAt) return;
  item.completedAt = now.toISOString();
  item.completedDate = dateKey(now);
  item.actual = seconds;
  delete item.pausedMs;
  state.events.push({
    id: id(), itemId, kind: item.kind || 'task', groupId: item.groupId, group: state.groups.find(g => g.id === item.groupId)?.name || '',
    name: item.name, project: item.project, estimate: item.estimate, notes: item.notes || '', completedAt: item.completedAt,
    date: item.completedDate, actual: seconds
  });
  if (item.kind === 'project' || !Object.hasOwn(intervals, item.repeat) || item.repeat === 'none' || item.nextId) return;
  const upcoming = nextOccurrence(item);
  const clone = (source, parentId, plan) => {
    const child = {...source, ...plan, id: id(), parentId, completedAt: null, completedDate: null, actual: null, hidden: false, keep: false, nextId: null, pausedMs: null, dueAt: dueTimestamp(plan.scheduled, source.dueTime)};
    const descendants = childrenOf(state, source.id, source.groupId);
    state.items.push(child);
    for (const descendant of descendants.filter(entry => entry.repeat === 'inherit')) {
      const offset = Math.round((asDate(descendant.scheduled) - asDate(source.scheduled)) / 86400000);
      const scheduled = addDays(child.scheduled, offset);
      clone(descendant, child.id, {scheduled, anchorDate: scheduled, anchorDay: asDate(scheduled).getDate()});
    }
    return child.id;
  };
  item.nextId = clone(item, item.parentId, upcoming);
}
