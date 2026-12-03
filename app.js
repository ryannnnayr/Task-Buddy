import {
  intervals, dateKey, asDate, addDays, rangeFor, fresh, normalize, id,
  childrenOf, timerSeconds, subtree, completeItem, firstWorkDay, dueTimestamp, frozenTimerMs
} from './model.js';
import {enablePush, disablePush} from './push.js';

const projectUrl = 'https://wnxnnqbtirgfikywppud.supabase.co';
const publishableKey = 'sb_publishable_rduzWcK3oO4vWvDRQ4J2uA_gMsg6iQL';
const table = 'task_buddy_workspaces';
const db = window.supabase?.createClient(projectUrl, publishableKey, {auth: {storageKey: 'task-buddy-auth'}});
const $ = selector => document.querySelector(selector);
const modal = $('#modal');
const mobileMedia = matchMedia('(max-width: 620px)');
const narrowDevice = () => mobileMedia.matches || (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) <= 620);
const findGroup = groupId => state.groups.find(group => group.id === groupId);
const findItem = itemId => state.items.find(item => item.id === itemId);
const html = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]);
const fontLabels = {system:'System Default', arial:'Arial', verdana:'Verdana', trebuchet:'Trebuchet MS',
  georgia:'Georgia', comic:'Comic Sans', times:'Times New Roman', palatino:'Palatino', courier:'Courier', consolas:'Consolas'};
const fonts = {
  system:'system-ui, sans-serif', arial:'Arial, Helvetica, sans-serif', verdana:'Verdana, Geneva, sans-serif',
  trebuchet:'Trebuchet MS, Arial, sans-serif', georgia:'Georgia, Times New Roman, serif',
  comic:'Comic Sans MS, Comic Sans, cursive', times:'Times New Roman, Times, serif',
  palatino:'Palatino Linotype, Palatino, serif', courier:'Courier New, Courier, monospace',
  consolas:'Consolas, Courier New, monospace'
};
const timerModes = {splash:'Screen Splash', prompt:'Prompt', popup:'Popup', bottom:'Bottom Panel'};
const lower = str => String(str ?? '').trim().toLocaleLowerCase();
const cleanColor = value => /^#[0-9a-f]{6}$/i.test(value) ? value : '#748f67';
const displayDate = (key, options = {month:'short', day:'numeric'}) => asDate(key).toLocaleDateString(undefined, options);
const clock = seconds => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
const formatNumber = value => Number(value.toFixed(2)).toLocaleString();
const minLabel = minutes => minutes < 60 ? formatNumber(minutes) + ' min' :
  Math.floor(minutes / 60) + 'h ' + formatNumber(minutes % 60) + 'm';
const isProject = item => item?.kind === 'project';
const kindLabel = item => isProject(item) ? 'project' : item.parentId && !isProject(findItem(item.parentId)) ? 'component' : 'task';
const visibleItem = item => !item.hidden && !(state.prefs.openOnly && item.completedAt) &&
  !(state.prefs.todayOnly && item.scheduled > dateKey());
function visibleChildren(parentId, groupId) {
  return childrenOf(state, parentId, groupId).flatMap(item =>
    visibleItem(item) ? [item] : visibleChildren(item.id, groupId));
}
const status = value => { $('#sync').textContent = value; };

let state = fresh();
let demo = true;
let account = null;
let revision = null;
let ready = true;
let saving = false;
let active = 'all';
let week = rangeFor(dateKey(), 'weekly').start;
let authGeneration = 0;
let toastId;
let skipCleanupDate = '';
let pdfTask;
let timerWindow = null;
let dismissedAlerts = new Set();
let dueScanAt = 0;
const itemLink = new URLSearchParams(location.search).get('task');

function demoState() {
  const value = fresh();
  const today = dateKey();
  value.groups = [
    {id:id(), name:'Client work', color:'#6f9164', font:'system', size:17},
    {id:id(), name:'Operations', color:'#aa8752', font:'system', size:17}
  ];
  const [client, operations] = value.groups;
  const task = (groupId, name, estimate, project, scheduled, parentId = null) => ({
    id:id(), groupId, name, estimate, project, scheduled, parentId, color:findExampleColor(groupId),
    font:'system', size:16, repeat:'none', weekdays:false
  });
  const findExampleColor = groupId => value.groups.find(group => group.id === groupId).color;
  const review = task(client.id, 'Review field notes', 45, '26-104', today);
  const finished = task(client.id, 'Send site visit recap', 30, '26-104', today);
  value.items = [
    review,
    task(client.id,'Check sampling log',15,'26-104',today,review.id),
    task(client.id,'Draft project update',60,'26-104',addDays(today,2)),
    finished,
    task(operations.id,'Update project tracker',25,'Internal',today)
  ];
  completeItem(value, finished.id, 1200);
  return value;
}

function notify(message) {
  clearTimeout(toastId);
  const toast = $('#toast');
  toast.hidden = false;
  toast.textContent = message;
  toastId = setTimeout(() => {toast.hidden = true;}, 5500);
}

function showSetup(message) {
  $('#setup').textContent = message;
  $('#setup').hidden = !message;
}

function errorText(error) {
  if (error?.code === 'PGRST205' || error?.code === '42P01') return 'The Supabase connection is reachable. Run supabase_setup.sql in the project’s SQL Editor to create the workspace table, then reload.';
  if (error?.code === '42501') return 'Supabase denied access. Check the workspace table grants and Row Level Security policies.';
  return error?.message || 'Could not reach Supabase. Check your connection and try again.';
}

async function loadAccount(user) {
  const generation = ++authGeneration;
  account = user;
  revision = null;
  ready = false;
  demo = !user;
  state = user ? fresh() : demoState();
  closeTimerWindow();
  dismissedAlerts = new Set();
  try {
    dismissedAlerts = new Set(JSON.parse(localStorage.getItem('tb-due-' + (user?.id || 'demo')) || '[]'));
  } catch {}
  dueScanAt = 0;
  active = 'all';
  skipCleanupDate = '';
  $('#account').textContent = user ? 'Sign out' : 'Sign in';
  showSetup('');
  status(user ? 'Loading workspace…' : 'Demo · sign in to save');
  render();
  if (!user) {
    ready = true;
    return;
  }
  try {
    const {data, error} = await db.from(table).select('state,revision').eq('user_id', user.id).maybeSingle();
    if (generation !== authGeneration) return;
    if (error) throw error;
    if (data) {
      state = normalize(data.state);
      revision = data.revision;
    }
    ready = true;
    status('Synced');
    const linked = findItem(itemLink);
    if (linked) {
      active = linked.groupId;
      week = rangeFor(linked.scheduled,'weekly').start;
    }
    render();
    if (linked) document.getElementById('task-' + linked.id)?.scrollIntoView({block:'center'});
    checkCleanup();
  } catch (error) {
    if (generation !== authGeneration) return;
    status('Database setup needed');
    showSetup(errorText(error));
  }
}

async function commit(change) {
  if (!ready || saving) {
    notify(saving ? 'A save is already in progress.' : 'The workspace has not loaded.');
    return false;
  }
  const draft = structuredClone(state);
  try {
    change(draft);
  } catch (error) {
    notify(errorText(error));
    return false;
  }
  if (demo) {
    state = draft;
    render();
    return true;
  }
  saving = true;
  status('Saving…');
  const generation = authGeneration;
  try {
    const result = revision === null
      ? await db.from(table).insert({user_id:account.id, state:draft, revision:1}).select('revision').single()
      : await db.from(table).update({state:draft, revision:revision + 1, updated_at:new Date().toISOString()})
        .eq('user_id',account.id).eq('revision',revision).select('revision').maybeSingle();
    if (generation !== authGeneration) return false;
    if (result.error?.code === '23505' || (!result.error && !result.data)) {
      notify('Your workspace changed on another device. The latest version was loaded. Repeat the change to save it.');
      await loadAccount(account);
      return false;
    }
    if (result.error) throw result.error;
    revision = result.data.revision;
    state = draft;
    status('Saved');
    showSetup('');
    render();
    return true;
  } catch (error) {
    if (generation === authGeneration) {
      status('Save failed');
      notify(errorText(error));
    }
    return false;
  } finally {
    saving = false;
  }
}

function appearance(item) {
  const size = Math.min(30, Math.max(12, Number(item.size) || 16));
  return 'style="font-family:' + (Object.hasOwn(fonts, lower(item.font)) ? fonts[lower(item.font)] : fonts.system) + ';font-size:' + size +
    'px' + (item.textColor ? ';--item-text:' + cleanColor(item.textColor) : '') + '"';
}
const accent = entry => 'style="--accent:' + cleanColor(entry?.color) +
  (entry?.background ? ';--item-background:' + cleanColor(entry.background) : '') +
  (entry?.treeColor ? ';--tree-color:' + cleanColor(entry.treeColor) : '') + '"';
const button = (action, label, itemId = '', css = '') =>
  '<button type="button" class="' + css + '" data-action="' + action + '" data-id="' + html(itemId) + '">' + html(label) + '</button>';

function render() {
  document.documentElement.classList.toggle('dark', state.prefs.darkMode);
  document.querySelector('meta[name="theme-color"]').content = state.prefs.darkMode ? '#111a16' : '#1c2823';
  const today = dateKey();
  $('#today-label').textContent = displayDate(today,{weekday:'long',month:'long',day:'numeric',year:'numeric'});
  $('#view').value = state.prefs.view;
  $('#cleanup').checked = state.prefs.cleanup;
  $('#interval').value = state.prefs.interval;
  $('#interval').disabled = !state.prefs.cleanup;
  $('#desktop').hidden = !narrowDevice();
  $('#desktop').textContent = state.prefs.desktop ? 'Mobile Version' : 'Desktop Version';
  document.documentElement.classList.toggle('mobile-desktop', narrowDevice() && state.prefs.desktop);
  $('#viewport').content = narrowDevice() && state.prefs.desktop ? 'width=1100' : 'width=device-width, initial-scale=1';
  if (active !== 'history' && active !== 'all' && !findGroup(active)) active = 'all';
  const groups = state.groups.filter(group => active === 'all' || active === 'history' || group.id === active);
  $('#page-title').textContent = active === 'history' ? 'Completion history' : findGroup(active)?.name || 'My tasks';
  $('#groups').innerHTML = ['<button class="side-link ' + (active === 'all' ? 'active' : '') + '" data-action="filter" data-id="all">All tasks</button>', ...state.groups.map(g => {
    const count = state.items.filter(i => i.groupId === g.id && !isProject(i) && !i.completedAt && visibleItem(i)).length;
    return '<button class="side-link ' + (active === g.id ? 'active' : '') + '" data-action="filter" data-id="' + html(g.id) + '"><span class="dot" style="--dot:' + cleanColor(g.color) + '"></span>' + html(g.name) + '<span class="side-count">' + count + '</span></button>';
  })].join('');
  renderStats(groups);
  if (active === 'history') $('#board').innerHTML = renderHistory();
  else if (state.prefs.view === 'bulletin') $('#board').innerHTML = renderBulletin(groups);
  else if (state.prefs.view === 'calendar') $('#board').innerHTML = renderCalendar(groups);
  else if (groups.length) $('#board').innerHTML = groups.map(renderGroup).join('');
  else $('#board').innerHTML = '<div class="empty">' + (ready ? 'Create a group to start organizing your tasks.' : 'Your tasks will appear here when the workspace loads.') + '</div>';
  renderTimer();
  renderDueAlerts();
}

function scopedItems(groups) {
  const ids = new Set(groups.map(group => group.id));
  return state.items.filter(item => ids.has(item.groupId));
}

function requiredToday(groups) {
  const today = dateKey();
  return scopedItems(groups).filter(item => !isProject(item) && item.scheduled === today && item.dueTime)
    .sort((left, right) => left.dueTime.localeCompare(right.dueTime));
}

function renderStats(groups) {
  const today = dateKey();
  const {start, end} = rangeFor(today, 'weekly');
  const tasks = scopedItems(groups).filter(item => !isProject(item));
  const open = tasks.filter(item => !item.completedAt);
  const openToday = open.filter(item => item.scheduled === today);
  const closedToday = tasks.filter(item => item.completedDate === today && item.completedAt);
  const minutes = items => items.reduce((total, item) => total + (Number(item.estimate) || 0), 0);
  const hours = amount => formatNumber(amount / 60) + ' h';
  const actual = closedToday.filter(item => typeof item.actual === 'number');
  const stats = [
    [openToday.length, 'Today’s Open Tasks'],
    [closedToday.length, 'Today’s Closed Tasks'],
    [requiredToday(groups).length, 'Today’s Required Tasks', true],
    [hours(minutes(openToday)), 'Today’s open task hours'],
    [hours(minutes(open.filter(item => item.scheduled >= start && item.scheduled <= end))), 'This week’s open task hours'],
    [actual.length || !closedToday.length ? hours(actual.reduce((total, item) => total + item.actual / 60, 0)) : '—', 'Today’s closed task hours']
  ];
  $('#stats').innerHTML = stats.map(([value,label,interactive]) => {
    const body = '<strong>' + html(value) + '</strong><span>' + html(label) + '</span>';
    return interactive ? '<button type="button" class="stat" data-action="required-today">' + body + '</button>' : '<div class="stat">' + body + '</div>';
  }).join('');
}

function requiredTodayDialog() {
  const groups = state.groups.filter(group => active === 'all' || active === 'history' || group.id === active);
  const items = requiredToday(groups);
  showDialog('Today’s Required Tasks', items.length ? '<div class="tool-list required-list">' +
    items.map(item => button('calendar-task',item.dueTime + ' · ' + item.name + (item.completedAt ? ' · Completed' : ''),item.id)).join('') +
    '</div>' : '<p>No tasks are assigned a due time for today.</p>');
}

const collapseButton = (item, action) => '<button type="button" data-action="' + action + '" data-id="' + html(item.id) +
  '" aria-expanded="' + String(!item.collapsed) + '" aria-label="' + (item.collapsed ? 'Maximize ' : 'Minimize ') +
  html(item.name) + '">' + (item.collapsed ? 'Maximize' : 'Minimize') + '</button>';

function groupHeading(group) {
  return '<div class="group-head" ' + accent(group) + '><h3 ' + appearance(group) + '>' + html(group.name) + '</h3>' +
    '<div class="toolbar">' + collapseButton(group,'group-toggle') + button('group-options','Group options',group.id) + '</div></div>';
}

function groupActions(group) {
  return '<div class="group-actions">' + button('project-add','+ New project',group.id) +
    button('task-add','+ New task',group.id,'primary') +
    (state.templates.length ? button('template-use','Use template',group.id) : '') + '</div>';
}

function renderGroup(group) {
  const items = visibleChildren(null, group.id);
  const grid = state.prefs.view === 'cards' ? 'cards' : 'list';
  const content = group.collapsed ? '' : '<div class="group-content">' + groupActions(group) +
    (items.length ? '<div class="' + grid + '">' + items.map(renderItem).join('') + '</div>' :
      '<p class="group-empty">No tasks or projects in this group.</p>') + '</div>';
  return '<section class="group"' + (group.treeColor ? ' style="--tree-color:' + cleanColor(group.treeColor) + '"' : '') +
    '>' + groupHeading(group) + content + '</section>';
}

function projectFor(item) {
  let parent = findItem(item.parentId);
  while (parent && !isProject(parent)) parent = findItem(parent.parentId);
  return parent;
}

function renderItem(item) {
  const done = Boolean(item.completedAt);
  const project = isProject(item);
  const compact = done || item.collapsed;
  const taskTitle = '<div class="task-title">' + (project ? '<small class="project-label">Project</small>' : '') +
    '<strong ' + appearance(item) + '>' + html(item.name) + '</strong>';
  const children = item.collapsed && !done ? [] : visibleChildren(item.id, item.groupId);
  const due = item.dueTime ? '<span>Due ' + html(item.dueTime) + '</span>' : '';
  const notes = item.notes ? '<p class="task-notes">' + html(item.notes) + '</p>' : '';
  const rate = item.rate ?? projectFor(item)?.rate ?? findGroup(item.groupId)?.rate;
  const billing = rate == null ? '' : '<span>' + html(Number(rate).toLocaleString(undefined, {maximumFractionDigits:2})) + ' / hr</span>';
  const info = '<div class="meta"><span>' + html(item.project || 'No project number') + '</span><span>' +
    (project ? 'Budget ' : '') + minLabel(item.estimate) + '</span><span class="' +
    (item.scheduled < dateKey() ? 'late' : '') + '">' + html(displayDate(item.scheduled)) + '</span>' +
    (intervals[item.repeat] && item.repeat !== 'none' ? '<span>' + intervals[item.repeat] + '</span>' : '') + due + billing + '</div>' + notes;
  const actions = done ? button('reopen','Reopen',item.id) :
    (compact ? '' : workButtons(item)) + collapseButton(item,'item-toggle') + button('task-options','Options',item.id);
  const add = compact ? '' : project ? button('project-task','+ New task',item.id,'component-add') :
    button('component-add','+ Add Task Component',item.id,'component-add');
  return '<article id="task-' + html(item.id) + '" class="task' + (project ? ' project' : '') + (done ? ' done' : '') +
    '" ' + accent(item) + '><div class="task-line">' + taskTitle + (compact ? '' : info) +
    '</div><div class="toolbar">' + actions + '</div></div>' + add +
    (children.length ? '<div class="children' + (project && state.prefs.view === 'cards' ? ' cards' : '') + '">' +
      children.map(renderItem).join('') + '</div>' : '') + '</article>';
}

function renderBulletin(groups) {
  if (!groups.length) return '<div class="empty">Create a group to start organizing your tasks.</div>';
  const today = dateKey();
  const lanes = [
    ['Overdue', item => !item.completedAt && item.scheduled < today],
    ['Today', item => !item.completedAt && item.scheduled === today],
    ['Upcoming', item => !item.completedAt && item.scheduled > today],
    ['Completed', item => Boolean(item.completedAt)]
  ];
  return groups.map(group => {
    const items = state.items.filter(item => item.groupId === group.id && visibleItem(item));
    const columns = lanes.map(([label, matches]) => {
      const entries = items.filter(matches);
      const cards = entries.map(item => {
        const parent = findItem(item.parentId);
        const context = isProject(item) ? 'Project' : parent?.name;
        return '<button type="button" class="cal-task bulletin-card' + (item.completedAt ? ' done' : '') +
          '" data-action="calendar-task" data-id="' + html(item.id) + '" ' + accent(item) + '><strong ' + appearance(item) + '>' +
          html(item.name) + '</strong><small>' + html([context, displayDate(item.completedDate || item.scheduled),
            item.completedAt || !item.dueTime ? '' : 'Due ' + item.dueTime].filter(Boolean).join(' · ')) + '</small></button>';
      }).join('');
      return '<section class="bulletin-lane"><h4>' + label + ' <span>' + entries.length + '</span></h4>' +
        (cards || '<p class="group-empty">No items</p>') + '</section>';
    }).join('');
    return '<section class="group">' + groupHeading(group) + (group.collapsed ? '' :
      '<div class="group-content">' + groupActions(group) + '<div class="bulletin">' + columns + '</div></div>') + '</section>';
  }).join('');
}

function renderCalendar(groups) {
  const allowed = new Set(groups.map(group => group.id));
  const items = state.items.filter(item => allowed.has(item.groupId) && visibleItem(item));
  const label = displayDate(week) + ' – ' + displayDate(addDays(week,6),{month:'short',day:'numeric',year:'numeric'});
  const top = '<div class="calendar-top"><strong>' + html(label) + '</strong><div>' + button('week-prev','Previous week') +
    button('week-today','This week') + button('week-next','Next week') + '<input type="date" aria-label="Choose a week" id="week-date" value="' + week + '"></div></div>';
  const sections = groups.map(group => {
    const groupItems = items.filter(item => item.groupId === group.id);
    const days = Array.from({length:7}, (_, offset) => {
      const key = addDays(week, offset);
      const entries = groupItems.filter(item => item.scheduled === key || (item.completedAt && item.completedDate === key && (item.scheduled < week || item.scheduled > addDays(week,6))));
      return '<div class="day ' + (key === dateKey() ? 'is-today' : '') + '"><h3>' + html(displayDate(key,{weekday:'short',day:'numeric'})) + '</h3>' +
        entries.map(item => '<button class="cal-task ' + (item.completedAt ? 'done' : '') + '" data-action="calendar-task" data-id="' + html(item.id) + '" ' + accent(item) + '>' + (isProject(item) ? 'Project · ' : item.parentId ? '↳ ' : '') + html(item.name) + '</button>').join('') +
        button('calendar-add','+ Task',group.id + '|' + key,'component-add') + '</div>';
    });
    return '<section class="group">' + groupHeading(group) +
      (group.collapsed ? '' : '<div class="group-content">' + groupActions(group) +
        '<div class="calendar">' + days.join('') + '</div></div>') + '</section>';
  });
  return top + (sections.length ? sections.join('') : '<div class="empty">Create a group to start scheduling tasks.</div>');
}

function renderHistory() {
  const oldFilters = {query:$('#history-query')?.value || '', from:$('#history-from')?.value || '', through:$('#history-through')?.value || ''};
  queueMicrotask(filterHistory);
  return '<div class="calendar-top"><label>Find a task <input id="history-query" type="search" value="' + html(oldFilters.query) + '"></label><div>' +
    '<label>From <input type="date" id="history-from" value="' + html(oldFilters.from) + '"></label><label>Through <input type="date" id="history-through" value="' + html(oldFilters.through) + '"></label></div></div><div id="history-results"></div>';
}

function filterHistory() {
  const results = $('#history-results');
  if (!results) return;
  const name = lower($('#history-query').value);
  const from = $('#history-from').value;
  const through = $('#history-through').value;
  const events = state.events.filter(event => lower(event.name + ' ' + event.group + ' ' + event.project).includes(name) &&
    (!from || event.date >= from) && (!through || event.date <= through)).slice().reverse();
  results.innerHTML = events.length ? events.map(event => {
    const item = findItem(event.itemId);
    const restore = item?.hidden && item.completedAt === event.completedAt ? button('restore','Restore to task views',item.id) : '';
    return '<div class="history-row"><div><strong>' + html(event.name) + '</strong><br><small>' +
      html(event.group + (event.project ? ' · ' + event.project : '')) + '</small></div><div>' + html(event.date) + ' · ' +
      (typeof event.actual === 'number' ? clock(event.actual) : 'No time recorded') + (restore ? ' ' + restore : '') + '</div></div>';
  }).join('') : '<p class="empty">No completions match this view.</p>';
}

function showDialog(title, content) {
  modal.classList.remove('reorganize-dialog');
  $('#modal-content').innerHTML = '<div class="modal-inner"><div class="modal-title"><h2 id="dialog-title">' + html(title) +
    '</h2><button class="icon-btn" type="button" aria-label="Close dialog" data-action="close">×</button></div>' + content + '</div>';
  modal.setAttribute('aria-labelledby','dialog-title');
  if (!modal.open) modal.showModal();
}

const cancel = () => button('close','Cancel');
const formActions = label => '<div class="modal-actions">' + cancel() + '<button class="primary" type="submit">' + html(label) + '</button></div>';
const message = '<p class="error" role="alert" hidden></p>';
const options = (entries, selected) => Object.entries(entries).map(([value,label]) =>
  '<option value="' + html(value) + '"' + (value === selected ? ' selected' : '') + '>' + html(label) + '</option>').join('');
const textInput = (label,name,value,extra='') => '<label>' + label + '<input name="' + name + '" value="' + html(value) + '" ' + extra + '></label>';

function showForm(title, fields, label, submit) {
  showDialog(title,'<form><div class="fields">' + fields + '</div>' + message + formActions(label) + '</form>');
  const form = modal.querySelector('form');
  form.addEventListener('submit',async event => {
    event.preventDefault();
    const data = new FormData(form);
    const feedback = form.querySelector('.error');
    const buttons = form.querySelectorAll('button[type=submit]');
    buttons.forEach(el => {el.disabled = true;});
    feedback.hidden = true;
    try {
      if (await submit(data)) {
        if (form.isConnected && modal.open) modal.close();
      } else if (form.isConnected) {
        feedback.textContent = 'The change was not saved. Your entries are still here.';
        feedback.hidden = false;
      }
    } catch (error) {
      feedback.textContent = errorText(error);
      feedback.hidden = false;
    } finally {
      buttons.forEach(el => {el.disabled = false;});
    }
  });
  return form;
}

function styleFields(entry, group = false) {
  const fallback = group ? '#e7eee1' : '#ffffff';
  const picker = (label, key, value) =>
    '<label class="row-field">' + label + '<input type="color" name="' + key + '" value="' +
    cleanColor(value) + '"></label>';
  return '<div class="field-row">' + picker('Accent color','color',entry.color) +
    picker('Background color','background',entry.background || fallback) + '</div><div class="field-row">' +
    picker('Tree color','treeColor',entry.treeColor || '#cbd8c6') +
    picker('Font color','textColor',entry.textColor || '#1c2823') + '</div>' +
    '<div class="field-row"><label class="row-field">Font<select name="font">' + options(fontLabels,entry.font || 'system') +
    '</select></label>' + textInput('Font size (px)','size',entry.size,'type="number" min="12" max="30" step="1" required') + '</div>';
}

function readStyle(data, fallback = {}) {
  if (!data.has('font')) return fallback;
  return {
    color:data.get('color'), background:data.get('background'), treeColor:data.get('treeColor'),
    textColor:data.get('textColor'), font:data.get('font'), size:Number(data.get('size'))
  };
}

const rateField = (label, entry) => textInput(label, 'rate', entry.rate ?? '', 'type="number" min="0" step=".01"');
const readRate = data => data.get('rate') === '' ? null : Number(data.get('rate'));

function requiredName(data) {
  const name = String(data.get('name')).trim();
  if (!name) throw new Error('Enter a name.');
  return name;
}

function groupForm(group) {
  const current = group || {name:'',color:'#748f67',font:'system',size:17};
  showForm(group ? 'Edit group' : 'New group',textInput('Group name','name',current.name,'required maxlength="150"') + styleFields(current,true) + rateField('Group billing rate',current),'Save',data => {
    const fields = {name:requiredName(data),rate:readRate(data),...readStyle(data)};
    return commit(draft => {
      if (group) Object.assign(draft.groups.find(g => g.id === group.id),fields);
      else draft.groups.push({id:id(),...fields});
    });
  });
}

function initialItem(group, parent, scheduled) {
  return {name:'', project:parent?.project || '', estimate:0, estimateUnit:'minutes',
    scheduled:scheduled || parent?.scheduled || dateKey(), dueTime:'', notes:'', rate:null,
    repeat:parent ? 'inherit' : 'none', weekdays:false,
    color:parent?.color || group?.color || '#748f67', font:'system',size:16};
}

function itemFields(entry, parent, includeStyle) {
  const project = isProject(entry);
  const unit = entry.estimateUnit || 'minutes';
  const choices = parent && !isProject(parent) ? {inherit:'Inherit from parent',...intervals} : intervals;
  return textInput(project ? 'Project name' : 'Task name','name',entry.name,'required maxlength="200"') +
    textInput('Project number','project',entry.project,'maxlength="120"') +
    '<div class="field-row">' +
    textInput(project ? 'Total time budget' : 'Time estimate','estimate',unit === 'hours' ? Number((entry.estimate / 60).toFixed(6)) : entry.estimate,
      'type="number" min="0" step="any" required') +
    '<label>Estimate unit<select name="estimateUnit">' + options({minutes:'Minutes',hours:'Decimal hours'},unit) + '</select></label></div>' +
    '<div class="field-row">' + textInput(project ? 'Initiation date' : 'Assigned date','scheduled',entry.scheduled,'type="date" required') +
    textInput('Complete by','dueTime',entry.dueTime || '','type="time"') + '</div>' +
    (project ? '' : '<label>Is the task recurring?<select name="repeat">' + options(choices,entry.repeat) + '</select></label>' +
    '<label class="check" data-weekdays><input type="checkbox" name="weekdays"' + (entry.weekdays ? ' checked' : '') +
    '> Only occurs on non-holiday weekdays</label>') +
    '<label>Project Notes<textarea name="notes" rows="3" maxlength="4000">' + html(entry.notes || '') + '</textarea></label>' +
    rateField(project ? 'Project billing rate' : 'Task billing rate',entry) + (includeStyle ? styleFields(entry) : '');
}

function wireItemFields(form) {
  const updateRepeat = () => {
    const eligible = !['none','inherit'].includes(form.elements.repeat.value);
    form.querySelector('[data-weekdays]').hidden = !eligible;
    form.elements.weekdays.disabled = !eligible;
  };
  if (form.elements.repeat) {
    form.elements.repeat.addEventListener('change',updateRepeat);
    updateRepeat();
  }
  let prior = form.elements.estimateUnit.value;
  form.elements.estimateUnit.addEventListener('change', () => {
    const amount = form.elements.estimate.value;
    const unit = form.elements.estimateUnit.value;
    if (amount !== '' && prior !== unit) {
      form.elements.estimate.value = Number((Number(amount) * (unit === 'hours' ? 1/60 : 60)).toFixed(6));
    }
    prior = unit;
  });
}

function readItem(data, current) {
  const name = requiredName(data), repeat = data.get('repeat') || 'none', requested = data.get('scheduled');
  const weekdays = !['none','inherit'].includes(repeat) && data.has('weekdays');
  const scheduled = weekdays ? firstWorkDay(requested) : requested;
  const estimateUnit = data.get('estimateUnit');
  const estimate = Number((Number(data.get('estimate')) * (estimateUnit === 'hours' ? 60 : 1)).toFixed(4));
  if (!Number.isFinite(estimate) || estimate < 0 || estimate > 1000000) throw new Error('Enter an estimate from 0 to 1,000,000 minutes.');
  const dueTime = data.get('dueTime');
  const originalAnchor = requested === current.scheduled ? current.anchorDate : null;
  return {name,project:String(data.get('project')).trim(),estimate,estimateUnit,scheduled,repeat,weekdays,
    notes:String(data.get('notes')).trim(), rate:readRate(data), dueTime,
    dueAt:scheduled === current.scheduled && dueTime === current.dueTime && current.dueAt
      ? current.dueAt : dueTimestamp(scheduled,dueTime),
    anchorDate:originalAnchor || requested, anchorDay:originalAnchor ? current.anchorDay : asDate(requested).getDate(),
    ...readStyle(data,{color:current.color,font:current.font,size:current.size})
  };
}

function taskForm(groupId, parent, item, scheduled, kind = 'task') {
  const current = item || {...initialItem(findGroup(groupId), parent, scheduled), kind};
  const project = isProject(current);
  if (!item && isProject(parent)) current.repeat = 'none';
  const form = showForm(item ? 'Edit ' + kindLabel(item) : project ? 'New project' : parent && !isProject(parent) ? 'Add Task Component' : 'New task',
    itemFields(current,parent,Boolean(item)), 'Save', data => {
      const fields = readItem(data,current);
      return commit(draft => {
        if (item) {
          const target = draft.items.find(i => i.id === item.id);
          if (!target) throw new Error('This item was removed. Reopen the form with a current item.');
          Object.assign(target,fields);
        } else {
          if (!draft.groups.some(group => group.id === groupId) ||
              (parent && !draft.items.some(entry => entry.id === parent.id))) throw new Error('The parent no longer exists.');
          draft.items.push({id:id(),groupId,parentId:parent?.id || null,kind,...fields});
        }
      });
    });
  wireItemFields(form);
}

function move(entries, entry, direction, siblings = entries) {
  const position = siblings.indexOf(entry);
  const other = siblings[position + direction];
  if (!other) return;
  const source = entries.indexOf(entry);
  const target = entries.indexOf(other);
  [entries[source],entries[target]] = [entries[target],entries[source]];
}

function workButtons(item) {
  return (isProject(item) ? '' : button('timer-start',item.pausedMs != null ? 'Resume Timer' : 'Start Work Timer',item.id)) +
    button('complete','Mark as completed',item.id);
}

function itemOptions(item, includeWork = false) {
  if (!item) return;
  if (item.completedAt) {
    showDialog(item.name,'<div class="tool-list">' + button('reopen','Reopen',item.id) + '</div>');
    return;
  }
  const project = isProject(item);
  const siblings = childrenOf(state,item.parentId,item.groupId);
  const position = siblings.indexOf(item);
  const tools = includeWork ? workButtons(item) + (project ? button('project-task','Add task',item.id) :
    button('component-add','Add Task Component',item.id)) : '';
  showDialog(item.name,'<div class="tool-list">' + tools + button('task-edit','Edit ' + kindLabel(item),item.id) +
    collapseButton(item,'item-toggle') +
    (project && state.groups.length > 1 ? button('project-move','Move to another group',item.id) : '') +
    (position > 0 ? button('task-up','Move up',item.id) + button('task-top','Move to top',item.id) : '') +
    (position < siblings.length - 1 ? button('task-down','Move down',item.id) + button('task-bottom','Move to bottom',item.id) : '') +
    button('task-delete','Delete',item.id,'danger') + '</div>');
}

function moveToEdge(entries, entry, siblings, toBottom) {
  if (!entry || siblings.length < 2) return;
  const anchor = toBottom ? siblings.at(-1) : siblings[0];
  if (anchor === entry) return;
  entries.splice(entries.indexOf(entry),1);
  entries.splice(entries.indexOf(anchor) + Number(toBottom),0,entry);
}

function projectMoveForm(item) {
  if (!isProject(item)) return;
  const choices = Object.fromEntries(state.groups.filter(group => group.id !== item.groupId).map(group => [group.id,group.name]));
  showForm('Move ' + item.name,'<label>Destination group<select name="groupId" required>' +
    options(choices,'') + '</select></label>','Move project',data => commit(draft => {
    const groupId = data.get('groupId');
    const project = draft.items.find(entry => entry.id === item.id);
    if (!project || !draft.groups.some(group => group.id === groupId)) throw new Error('Select an available group.');
    const ids = subtree(draft, project.id);
    const lastRoot = childrenOf(draft,null,groupId).at(-1);
    for (const entry of draft.items) {
      if (ids.has(entry.id)) entry.groupId = groupId;
    }
    if (lastRoot) {
      draft.items.splice(draft.items.indexOf(project),1);
      draft.items.splice(draft.items.indexOf(lastRoot)+1,0,project);
    }
  }));
}

function completionForm(item) {
  if (!item || item.completedAt) return;
  showForm('Complete ' + kindLabel(item), '<div class="field-row">' +
    textInput('Time expended to complete:','amount','', 'type="number" min="0" step="any" required') +
    '<label>Unit<select name="unit">' + options({minutes:'Minutes',hours:'Decimal hours'},'minutes') +
    '</select></label></div>', 'Complete', data => {
      const seconds = Math.round(Number(data.get('amount')) * (data.get('unit') === 'hours' ? 3600 : 60));
      if (!Number.isSafeInteger(seconds) || seconds < 0 || String(data.get('amount')).trim() === '') {
        throw new Error('Enter a valid completion duration.');
      }
      return commit(draft => completeItem(draft,item.id,seconds));
    });
}

function groupOptions(group) {
  const position = state.groups.indexOf(group);
  showDialog(group.name,'<div class="tool-list">' + button('group-edit','Edit group',group.id) +
    collapseButton(group,'group-toggle') +
    (position > 0 ? button('group-up','Move up',group.id) : '') +
    (position < state.groups.length - 1 ? button('group-down','Move down',group.id) : '') +
    button('group-delete','Delete',group.id,'danger') + '</div>');
}

function confirmDelete(entry, group) {
  const text = group
    ? 'Deleting this group permanently removes its tasks, components, and their completion records. Use scrubbing to hide completed work and keep its history.'
    : 'Deleting this ' + kindLabel(entry) + ' permanently removes it, its ' +
      (isProject(entry) ? 'tasks and components' : 'components') +
      ', and their completion records. Use scrubbing to hide completed work and keep its history.';
  showForm('Delete ' + entry.name + '?','<p>' + text + '</p>','OK',() => commit(draft => {
    const removal = group ? new Set(draft.items.filter(i => i.groupId === entry.id).map(i => i.id)) : subtree(draft,entry.id);
    if (group) draft.groups = draft.groups.filter(g => g.id !== entry.id);
    draft.items = draft.items.filter(i => !removal.has(i.id));
    draft.events = draft.events.filter(event => !removal.has(event.itemId));
    if (removal.has(draft.timer?.itemId)) draft.timer = null;
  }));
}

function showSettings() {
  const check = (name, label) => '<label class="check"><input type="checkbox" name="' + name + '"' +
    (state.prefs[name] ? ' checked' : '') + '> ' + label + '</label>';
  showForm('Settings', check('openOnly','Show only open tasks') +
    check('todayOnly','Show only work schedule for today') +
    check('promptCompletion','Prompt time completion if complete button is pressed') +
    check('darkMode','Dark Mode') +
    '<label>Timer type<select name="timerType">' + options(timerModes,state.prefs.timerType) + '</select></label>' +
    '<p class="hint" data-popup-warning>Allow pop-ups for Task Buddy if you choose Popup. A blocked pop-up opens the bottom panel instead.</p>' +
    check('push','Allow web push notifications for alerts') +
    '<p class="hint">Push permission is requested on this device. In-app alerts appear while Task Buddy is open.</p>' +
    button('scrub-now','Scrub all completed tasks'), 'Save', async data => {
      const push = data.has('push');
      let subscription;
      if (push) {
        if (!account) throw new Error('Sign in to enable web push on this device.');
        if (!state.prefs.push) subscription = await enablePush();
        else {
          try { subscription = await enablePush(); }
          catch (error) {
            if (!state.prefs.subscriptions.length) throw error;
          }
        }
      }
      const saved = await commit(draft => {
        Object.assign(draft.prefs,{openOnly:data.has('openOnly'), todayOnly:data.has('todayOnly'),
          timerType:data.get('timerType'),push,promptCompletion:data.has('promptCompletion'),darkMode:data.has('darkMode')});
        if (!push) draft.prefs.subscriptions = [];
        else if (subscription) {
          draft.prefs.subscriptions = [
            ...draft.prefs.subscriptions.filter(entry => entry.endpoint !== subscription.endpoint),subscription
          ];
        }
      });
      if (saved && !push) await disablePush();
      return saved;
    });
  const form = modal.querySelector('form');
  const update = () => {form.querySelector('[data-popup-warning]').hidden = form.elements.timerType.value !== 'popup';};
  form.elements.timerType.addEventListener('change',update);
  update();
}

function templateList() {
  showDialog('Task templates','<div class="tool-list">' + button('template-new','New template','','primary') +
    (state.templates.length ? state.templates.map(template =>
      '<div class="template-row"><strong>' + html(template.name) + '</strong><div class="toolbar">' +
      button('template-edit','Edit',template.id) + button('template-copy','Copy',template.id) +
      button('template-delete','Delete',template.id,'danger') + '</div></div>').join('') : '<p>No saved templates.</p>') +
    '</div>');
}

function templateEditor(template, index = 0) {
  const editing = template.nodes[index];
  const readParent = () => template.nodes.find(node => node.id === editing.parentId);
  const tree = () => {
    function branch(parentId, depth) {
      return template.nodes.filter(node => node.parentId === parentId).map(node =>
        '<button type="button" class="template-node" data-node="' + html(node.id) +
        '" style="--depth:' + Math.min(depth,8) + '" aria-pressed="' + (node === editing) + '">' +
        html(node.name || (node.parentId ? 'Unnamed component' : 'Template task')) + '</button>' +
        branch(node.id,depth+1)).join('');
    }
    return branch(null,0);
  };
  const form = showForm('Edit task template',
    textInput('Template name','templateName',template.name,'required maxlength="150"') +
    '<div class="template-tree">' + tree() + '</div><div class="toolbar">' +
    '<button type="button" data-add-node>Add component</button>' +
    (editing.parentId ? '<button type="button" class="danger" data-remove-node>Remove component</button>' : '') +
    '</div>' + itemFields(editing,readParent(),true),'Save template',async data => {
      saveFields(data);
      const saved = await commit(draft => {
        const current = draft.templates.findIndex(entry => entry.id === template.id);
        if (current < 0) draft.templates.push(template);
        else draft.templates[current] = template;
      });
      if (saved) templateList();
      return saved;
    });
  function saveFields(data = new FormData(form)) {
    const name = String(data.get('templateName')).trim();
    if (!name) throw new Error('Enter a template name.');
    template.name = name;
    Object.assign(editing, readItem(data,editing));
  }
  wireItemFields(form);
  form.addEventListener('click', event => {
    const control = event.target.closest('[data-node], [data-add-node], [data-remove-node]');
    if (!control) return;
    try {
      if (!control.hasAttribute('data-remove-node')) {
        if (!form.reportValidity()) return;
        saveFields();
      } else template.name = form.elements.templateName.value.trim();
      if (control.hasAttribute('data-add-node')) {
        template.nodes.push({...initialItem(null,editing),id:id(),parentId:editing.id});
        templateEditor(template,template.nodes.length-1);
      } else if (control.hasAttribute('data-remove-node')) {
        const remove = subtree({items:template.nodes},editing.id);
        template.nodes = template.nodes.filter(node => !remove.has(node.id));
        templateEditor(template,template.nodes.findIndex(node=>node.id===editing.parentId));
      } else {
        templateEditor(template,template.nodes.findIndex(node=>node.id===control.dataset.node));
      }
    } catch (error) {notify(errorText(error));}
  });
}

function newTemplate() {
  templateEditor({id:id(),name:'',nodes:[{...initialItem(),id:id(),parentId:null}]});
}

function useTemplate(groupId) {
  const choices = Object.fromEntries(state.templates.map(template=>[template.id,template.name]));
  showForm('Use a task template','<label>Template<select name="templateId">' + options(choices,'') +
    '</select></label>' + textInput('Assigned date','date',dateKey(),'type="date" required'),'Create task', data => {
      const template = state.templates.find(entry=>entry.id===data.get('templateId'));
      if (!template) throw new Error('Choose a saved template.');
      const anchor = template.nodes.find(node=>!node.parentId);
      const ids = new Map(template.nodes.map(node=>[node.id,id()]));
      const selected = data.get('date');
      return commit(draft => {
        if (!draft.groups.some(group=>group.id===groupId)) throw new Error('This group no longer exists.');
        for (const node of template.nodes) {
          const offset = Math.round((asDate(node.scheduled)-asDate(anchor.scheduled))/86400000);
          const requested = addDays(selected,offset);
          const scheduled = node.weekdays ? firstWorkDay(requested) : requested;
          draft.items.push({...node,id:ids.get(node.id),groupId,parentId:ids.get(node.parentId) || null,
            scheduled,anchorDate:requested,anchorDay:asDate(requested).getDate(),dueAt:dueTimestamp(scheduled,node.dueTime)});
        }
      });
    });
}

function reorganize() {
  const draftOrder = structuredClone({groups:state.groups,items:state.items});
  function rows(entries, kind) {
    return entries.map((entry,index) => '<li data-sort-id="' + html(entry.id) + '" data-sort-kind="' + kind + '">' +
      '<div class="sort-row" draggable="true"><span aria-hidden="true">⠿</span><strong>' + html(entry.name) +
      '</strong>' + (index ? '<button type="button" data-step="-1" aria-label="Move ' + html(entry.name) + ' up">Up</button>' : '') +
      (index < entries.length-1 ? '<button type="button" data-step="1" aria-label="Move ' + html(entry.name) + ' down">Down</button>' : '') +
      '</div>' + nested(entry,kind) + '</li>').join('');
  }
  function nested(entry, kind) {
    const children = kind === 'group'
      ? childrenOf(draftOrder,null,entry.id) : childrenOf(draftOrder,entry.id,entry.groupId);
    return children.length ? '<ul>' + rows(children,'item') + '</ul>' : '';
  }
  const form = showForm('Reorganize groups and tasks',
    '<p>Drag rows or use Up and Down to reorder within their current level.</p><ul class="sort-tree"></ul>','Save',
    () => commit(draft => {
      const rerank = (entries, order) => {
        const ranks = new Map(order.map((entry,i)=>[entry.id,i]));
        entries.sort((a,b)=>(ranks.get(a.id) ?? Infinity)-(ranks.get(b.id) ?? Infinity));
      };
      rerank(draft.groups,draftOrder.groups);
      rerank(draft.items,draftOrder.items);
    }));
  modal.classList.add('reorganize-dialog');
  const root = form.querySelector('.sort-tree');
  const refresh = () => {root.innerHTML = rows(draftOrder.groups,'group');};
  refresh();
  let source;
  function reorder(from, to, below) {
    if (from === to || from.parentNode !== to.parentNode) return;
    const entries = from.dataset.sortKind === 'group' ? draftOrder.groups : draftOrder.items;
    const start = entries.findIndex(entry=>entry.id===from.dataset.sortId);
    const [entry] = entries.splice(start,1);
    const target = entries.findIndex(other=>other.id===to.dataset.sortId);
    entries.splice(target + Number(below),0,entry);
    refresh();
  }
  root.addEventListener('dragstart',event => {
    if (!event.target.matches('.sort-row')) return;
    source = event.target.parentNode;
    event.dataTransfer.setData('text/plain',source.dataset.sortId);
    event.dataTransfer.effectAllowed = 'move';
  });
  root.addEventListener('dragover',event => {
    const row = event.target.closest('.sort-row');
    if (row && source?.parentNode === row.parentNode.parentNode) event.preventDefault();
  });
  root.addEventListener('drop',event => {
    const row = event.target.closest('.sort-row');
    if (!source || !row) return;
    event.preventDefault();
    const bounds = row.getBoundingClientRect();
    reorder(source,row.parentNode,event.clientY > bounds.top+bounds.height/2);
    source = null;
  });
  root.addEventListener('dragend',()=>{source=null;});
  root.addEventListener('click',event => {
    const control = event.target.closest('[data-step]');
    if (!control) return;
    const item = control.closest('[data-sort-id]');
    const down = control.dataset.step === '1';
    const other = down ? item.nextElementSibling : item.previousElementSibling;
    if (other) {
      const itemId = item.dataset.sortId;
      reorder(item,other,down);
      const updated = Array.from(root.querySelectorAll('[data-sort-id]')).find(row=>row.dataset.sortId===itemId);
      updated?.querySelector('.sort-row > button')?.focus();
    }
  });
}

function renderDueAlerts() {
  const alert = $('#due-alerts');
  const now = Date.now();
  const overdue = ready ? state.items.filter(item=>!item.completedAt && item.dueAt && Date.parse(item.dueAt) <= now &&
    !dismissedAlerts.has(item.id + '|' + item.dueAt)) : [];
  const key = overdue.map(item=>item.id + '|' + item.dueAt + '|' + item.name).join('\n');
  if (alert.dataset.key === key) return;
  alert.dataset.key = key;
  alert.innerHTML = overdue.slice(0,5).map(item=>'<div class="due-card"><div><strong>Task due</strong><p>' + html(item.name) +
    ' is still open. Due ' + html(item.dueTime) + ' on ' + html(item.scheduled) + '.</p></div>' +
    button('due-dismiss','Dismiss',item.id) + '</div>').join('');
}

function closeTimerWindow() {
  if (timerWindow && !timerWindow.closed) timerWindow.close();
  timerWindow = null;
}
let splashMinimized = false;
let popupFallback = false;
const timerPrompt = $('#timer-prompt');
timerPrompt.addEventListener('cancel', event => {
  event.preventDefault();
  void timerAction('timer-exit');
});

function reserveTimerWindow() {
  if (state.prefs.timerType !== 'popup') return;
  try {
    timerWindow = window.open(new URL('./timer.html',location.href), 'task-buddy-timer', 'popup,width=420,height=330');
    // Populate this same-origin window once its document has loaded.
    timerWindow?.addEventListener('load', () => {if (state.timer) renderTimer();}, {once:true});
  } catch {
    closeTimerWindow();
  }
  popupFallback = !timerWindow;
  if (popupFallback) notify('The timer pop-up was blocked. Using the bottom panel.');
}

function renderTimer() {
  const panel = $('#timer');
  const timer = state.timer;
  if (!timer) {
    if (timerPrompt.open) timerPrompt.close();
    panel.hidden = true;
    panel.replaceChildren();
    closeTimerWindow();
    return;
  }
  const requested = state.prefs.timerType;
  const usePopup = requested === 'popup' && timerWindow && !timerWindow.closed && !popupFallback;
  const isPrompt = requested === 'prompt';
  let mode = requested === 'popup' && !usePopup ? 'bottom' : requested;
  if (mode === 'splash' && splashMinimized) mode = 'bottom';
  let dest = isPrompt ? timerPrompt : panel;
  if (usePopup) {
    try {dest = timerWindow.document.querySelector('#popup-timer');} catch {}
  }
  if (isPrompt && !timerPrompt.open) {
    if (modal.open) modal.close();
    timerPrompt.showModal();
  } else if (!isPrompt && timerPrompt.open) timerPrompt.close();
  panel.hidden = isPrompt || usePopup;
  if (dest === panel) panel.dataset.mode = mode;
  if (!dest) return;
  const controls = button('timer-toggle',timer.startedAt === null ? 'Continue' : 'Pause') +
    button('timer-exit','Pause and exit') + button('timer-complete','Completed!','','primary') + button('timer-cancel','Cancel') +
    (requested === 'splash' ? button('timer-display',splashMinimized ? 'Full screen' : 'Back to tasks') : '') +
    (requested === 'popup' && !usePopup ? button('timer-reopen-popup','Open timer pop-up') : '');
  dest.innerHTML = '<div class="timer-inner"><div><h2>' + html(findItem(timer.itemId)?.name || 'Work timer') +
    '</h2><p>' + (timer.startedAt === null ? 'Paused' : 'Work timer running') + '</p></div><output data-elapsed>' +
    clock(timerSeconds(timer)) + '</output><div class="timer-controls">' + controls + '</div></div>';
  if (usePopup) dest.onclick = event => {
    const control = event.target.closest('[data-action]');
    if (control) void timerAction(control.dataset.action);
  };
}

async function timerAction(action) {
  if (!state.timer) return;
  if (action === 'timer-display') {
    splashMinimized = !splashMinimized;
    renderTimer();
    return;
  }
  if (action === 'timer-reopen-popup') {
    reserveTimerWindow();
    renderTimer();
    return;
  }
  const now = Date.now();
  await commit(draft => {
    const timer = draft.timer;
    if (!timer) return;
    const item = draft.items.find(entry=>entry.id===timer.itemId);
    if (action === 'timer-toggle') {
      if (timer.startedAt === null) timer.startedAt = now;
      else {
        timer.elapsedMs = frozenTimerMs(timer,now);
        timer.startedAt = null;
      }
      return;
    }
    if (item && action === 'timer-exit') item.pausedMs = frozenTimerMs(timer,now);
    if (item && action === 'timer-complete') completeItem(draft,item.id,timerSeconds(timer,now));
    if (item && action === 'timer-cancel') delete item.pausedMs;
    draft.timer = null;
  });
  checkCleanup();
}

async function startTimer(item) {
  if (state.timer) {
    notify('Finish, cancel, or pause and exit the current timer first.');
    return;
  }
  if (!item || item.completedAt || isProject(item)) return;
  splashMinimized = false;
  popupFallback = false;
  reserveTimerWindow();
  const saved = await commit(draft => {
    draft.timer = {itemId:item.id,elapsedMs:item.pausedMs ?? 0,startedAt:item.pausedMs == null ? Date.now() : null};
  });
  if (saved && modal.open) modal.close();
  if (!saved) closeTimerWindow();
}

function cleanupCandidates(manual = false) {
  const boundary = rangeFor(dateKey(),state.prefs.interval).start;
  return state.items.filter(item=>item.completedDate && !item.hidden &&
    (manual || (state.prefs.cleanup && !item.keep && item.completedDate < boundary)));
}

function checkCleanup() {
  if (!ready || modal.open || timerPrompt.open || saving || skipCleanupDate === dateKey()) return;
  const items = cleanupCandidates();
  if (items.length) cleanupDialog(items,false);
}

function cleanupDialog(items, manual) {
  if (!items.length) {notify('There are no completed tasks to scrub.');return;}
  const fields = '<p>Select the completed items you want to keep on the board. The other items will be hidden. Completion history stays available.</p>' +
    '<label class="check"><input type="checkbox" data-keep-all> Select all to keep</label><div class="keep-list">' +
    items.map(item=>'<label class="check"><input type="checkbox" name="keep" value="' + html(item.id) + '">' +
      html(item.name + ' · ' + (findGroup(item.groupId)?.name || '') + ' · ' + item.completedDate) + '</label>').join('') +
    '</div>';
  const form = showForm(manual ? 'Scrub completed tasks' : 'Review completed tasks',fields,'Apply cleanup',async data => {
    const keep = new Set(data.getAll('keep'));
    const ids = new Set(items.map(item=>item.id));
    const saved = await commit(draft => {
      for (const item of draft.items) {
        if (!ids.has(item.id) || !item.completedAt) continue;
        item.keep = keep.has(item.id);
        item.hidden = !item.keep;
      }
    });
    if (saved) skipCleanupDate = dateKey();
    return saved;
  });
  modal.dataset.cleanup = 'true';
  const all = form.querySelector('[data-keep-all]');
  const checkboxes = [...form.querySelectorAll('[name=keep]')];
  all.addEventListener('change',()=>checkboxes.forEach(box=>{box.checked=all.checked;}));
  form.querySelector('.keep-list').addEventListener('change',()=>{
    const marked = checkboxes.filter(box=>box.checked).length;
    all.checked = marked === checkboxes.length;
    all.indeterminate = marked > 0 && marked < checkboxes.length;
  });
}

function reportForm(byName) {
  const today = dateKey();
  const fields = byName
    ? textInput('Search task or component name','query','','type="search" required list="report-names"') +
      '<datalist id="report-names">' + [...new Set(state.events.map(event => event.name))].map(name => '<option value="' + html(name) + '"></option>').join('') + '</datalist>' +
      '<div class="field-row">' + textInput('From','from',rangeFor(today,'monthly').start,'type="date" required') +
      textInput('Through','through',today,'type="date" required') + '</div>'
    : '<label>Select time period<select name="unit">' + options({daily:'Day',weekly:'Week',monthly:'Month'},'weekly') + '</select></label>' +
      '<input type="hidden" name="date" value="' + today + '"><div class="report-calendar"></div><p id="report-range" aria-live="polite"></p>';
  const form = showForm(byName ? 'Create Task Report' : 'Create Time Period Report',fields,'Download Excel',async data => {
    const range = byName ? {start:data.get('from'),end:data.get('through')} : rangeFor(data.get('date'),data.get('unit'));
    if (range.start > range.end) throw new Error('The end date must be on or after the start date.');
    const query = byName ? lower(data.get('query')) : '';
    if (byName && !query) throw new Error('Enter a task or component name.');
    await generateReport(range,query,byName);
    return true;
  });
  if (!byName) {
    const calendar = form.querySelector('.report-calendar');
    let month = rangeFor(today,'monthly').start;
    function updateRange() {
      const {start,end} = rangeFor(form.elements.date.value,form.elements.unit.value);
      form.querySelector('#report-range').textContent = start + ' through ' + end;
    }
    function drawMonth() {
      const offset = (asDate(month).getDay() + 6) % 7;
      const days = asDate(rangeFor(month,'monthly').end).getDate();
      const nav = '<div class="report-calendar-nav"><button type="button" data-month="-1" aria-label="Previous month">‹</button>' +
        '<strong>' + html(displayDate(month,{month:'long',year:'numeric'})) + '</strong>' +
        '<button type="button" data-month="1" aria-label="Next month">›</button></div>';
      calendar.innerHTML = nav + '<div class="date-grid">' +
        ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day=>'<span>' + day + '</span>').join('') +
        '<span></span>'.repeat(offset) + Array.from({length:days},(_,index)=>{
          const day = addDays(month,index);
          return '<button type="button" data-day="' + day + '" aria-label="' + day + '" aria-pressed="' +
            (day === form.elements.date.value) + '">' + (index+1) + '</button>';
        }).join('') + '</div>';
      updateRange();
    }
    calendar.addEventListener('click',event=>{
      const control = event.target.closest('[data-month], [data-day]');
      if (!control) return;
      if (control.dataset.day) form.elements.date.value = control.dataset.day;
      else {
        const date = asDate(month);
        date.setMonth(date.getMonth() + Number(control.dataset.month));
        month = dateKey(date);
      }
      const target = control.dataset.day ? '[data-day="' + control.dataset.day + '"]' : '[data-month="' + control.dataset.month + '"]';
      drawMonth();
      calendar.querySelector(target)?.focus();
    });
    form.elements.unit.addEventListener('change',updateRange);
    drawMonth();
  }
}

async function generateReport({start,end},query,byName) {
  if (!window.ExcelJS) throw new Error('ExcelJS did not load. Reload and try again.');
  const events = state.events.filter(event => event.date >= start && event.date <= end && (!query || lower(event.name).includes(query)))
    .sort((a,b) => a.completedAt.localeCompare(b.completedAt));
  const workbook = new window.ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Completed tasks',{views:[{state:'frozen',ySplit:4}]});
  sheet.columns = [23,34,19,19,18,34,16,18,18,22,22].map(width => ({width}));
  sheet.mergeCells('A1:K1');
  sheet.getCell('A1').value = byName ? 'Task Buddy | Task Report' : 'Task Buddy | Time Period Report';
  sheet.getCell('A1').font = {bold:true,size:16,color:{argb:'FF25362D'}};
  sheet.mergeCells('A2:K2');
  sheet.getCell('A2').value = start + ' through ' + end + (query ? ' | Task search: ' + query : '');
  const header = sheet.getRow(4);
  header.values = ['Group name','Task / component name','Expected (min)','Expected (hours)','Project number','Notes','Date completed',
    'Time complete (min)','Time complete (hours)','Actual − expected (min)','Actual − expected (hours)'];
  header.font = {bold:true,color:{argb:'FFFFFFFF'}};
  header.fill = {type:'pattern',pattern:'solid',fgColor:{argb:'FF314C3C'}};
  header.alignment = {wrapText:true,vertical:'middle'};
  header.height = 29;
  for (const event of events) {
    const actual = typeof event.actual === 'number' ? event.actual / 60 : null;
    const delta = actual === null ? null : actual - event.estimate;
    const row = sheet.addRow([event.group,event.name,event.estimate,event.estimate/60,event.project,event.notes || '',
      new Date(event.date + 'T00:00:00Z'),actual,actual === null ? null : actual/60,delta,delta === null ? null : delta/60]);
    row.getCell(7).numFmt = 'yyyy-mm-dd';
    for (const index of [3,4,8,9,10,11]) row.getCell(index).numFmt = '0.00;[Red]-0.00;0.00';
    row.getCell(6).alignment = {vertical:'top',wrapText:true};
  }
  if (!events.length) sheet.getCell('A5').value = 'No completed items matched this report.';
  sheet.autoFilter = {from:'A4',to:'K' + Math.max(4,4 + events.length)};
  const bytes = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  const link = Object.assign(document.createElement('a'),{href:url,download:'Task-Buddy-' + (byName ? 'task' : 'period') + '-' + start + '-' + end + '.xlsx'});
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url),10000);
  notify('Downloaded report with ' + events.length + ' completion' + (events.length === 1 ? '.' : 's.'));
}

function signIn() {
  const form = showForm('Sign in to Task Buddy',
    textInput('Email','email','','type="email" autocomplete="email" required') +
    textInput('Account password','password','','type="password" autocomplete="current-password" required minlength="6"') +
    '<button type="button" data-action="signup">Create account</button>','Sign in',async data => {
      if (!db) throw new Error('Supabase client failed to load.');
      const {data:auth,error} = await db.auth.signInWithPassword({email:String(data.get('email')).trim(),password:data.get('password')});
      if (error) throw error;
      if (auth.user && auth.user.id !== account?.id) await loadAccount(auth.user);
      return true;
    });
  form.elements.email.focus();
}

function signUp() {
  showForm('Create a Task Buddy account',
    textInput('Email','email','','type="email" autocomplete="email" required') +
    textInput('Account password','password','','type="password" autocomplete="new-password" required minlength="6"') +
    '<button type="button" data-action="account">Back to sign in</button>','Create account',async data => {
      if (!db) throw new Error('Supabase client failed to load.');
      const {data:auth,error} = await db.auth.signUp({
        email:String(data.get('email')).trim(),password:data.get('password'),
        options:{emailRedirectTo:location.origin + location.pathname}
      });
      if (error) throw error;
      if (auth.session && auth.user.id !== account?.id) await loadAccount(auth.user);
      notify(auth.session ? 'Account created.' : 'Check your email for the confirmation link, then sign in.');
      return true;
    });
}

function openPdf() {
  if (narrowDevice() && !state.prefs.desktop) {
    showDialog('Open PDF','<p>PDF preview is disabled in the mobile layout. Switch to Desktop Version to open a preview.</p>');
    return;
  }
  showDialog('Open PDF','<div class="fields"><label>Choose a PDF<input id="pdf-file" type="file" accept="application/pdf,.pdf"></label></div><p id="pdf-status" role="status"></p><div id="pdf-controls" class="tool-list"></div><div class="pdf-preview"></div>');
  $('#pdf-file').addEventListener('change',async event => {
    const file = event.target.files[0];
    if (!file) return;
    const status = $('#pdf-status');
    const controls = $('#pdf-controls');
    const preview = $('.pdf-preview');
    status.textContent = 'Loading PDF…';
    controls.replaceChildren();
    preview.replaceChildren();
    if (pdfTask?.destroy) pdfTask.destroy().catch(() => {});
    const token = Symbol();
    pdfTask = token;
    let documentPdf;
    try {
      const pdfjs = await import('./vendor/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs',import.meta.url).href;
      documentPdf = await pdfjs.getDocument({data:await file.arrayBuffer(),isEvalSupported:false}).promise;
      if (pdfTask !== token || !preview.isConnected || !modal.open) {
        await documentPdf.destroy();
        return;
      }
      pdfTask = documentPdf;
      let currentPage = 1;
      let renderGeneration = 0;
      async function showPage() {
        const generation = ++renderGeneration;
        const page = await documentPdf.getPage(currentPage);
        if (pdfTask !== documentPdf || generation !== renderGeneration) return;
        const viewport = page.getViewport({scale:1.15});
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
        if (pdfTask !== documentPdf || generation !== renderGeneration) return;
        preview.replaceChildren(canvas);
        status.textContent = 'Page ' + currentPage + ' of ' + documentPdf.numPages;
        controls.querySelectorAll('button').forEach((button,index) => {button.disabled = index === 0 ? currentPage === 1 : currentPage === documentPdf.numPages;});
      }
      for (const [label,offset] of [['Previous page',-1],['Next page',1]]) {
        const button = document.createElement('button');
        button.textContent = label;
        button.addEventListener('click',() => {
          currentPage = Math.min(documentPdf.numPages,Math.max(1,currentPage+offset));
          showPage().catch(error => {if (pdfTask === documentPdf) status.textContent = errorText(error);});
        });
        controls.append(button);
      }
      await showPage();
    } catch (error) {
      if (pdfTask === token || pdfTask === documentPdf) status.textContent = 'Unable to preview this PDF. ' + errorText(error);
    }
  });
}

modal.addEventListener('close', () => {
  if (modal.dataset.cleanup) {
    skipCleanupDate = dateKey();
    delete modal.dataset.cleanup;
  }
  if (pdfTask?.destroy) pdfTask.destroy().catch(() => {});
  pdfTask = null;
  queueMicrotask(checkCleanup);
});

const mutateAndClose = async change => { if (await commit(change) && modal.open) modal.close(); };
const reopen = (draft,itemId) => {
  const item = draft.items.find(i => i.id === itemId);
  Object.assign(item,{completedAt:null,completedDate:null,actual:null,hidden:false,keep:false});
};

document.addEventListener('click',async event => {
  const control = event.target.closest('[data-action]');
  if (!control) return;
  const action = control.dataset.action;
  const selected = control.dataset.id;
  const item = findItem(selected);
  const group = findGroup(selected);
  switch (action) {
    case 'account':
      if (!account) signIn();
      else {
        const {error} = await db.auth.signOut();
        if (error) notify(errorText(error));
        else if (account) await loadAccount(null);
      }
      break;
    case 'settings': showSettings(); break;
    case 'required-today': requiredTodayDialog(); break;
    case 'scrub-now': cleanupDialog(cleanupCandidates(true),true); break;
    case 'reorganize': reorganize(); break;
    case 'templates': templateList(); break;
    case 'template-new': newTemplate(); break;
    case 'template-edit': {
      const template = state.templates.find(entry=>entry.id===selected);
      if (template) templateEditor(structuredClone(template));
      break;
    }
    case 'template-copy': {
      const template = state.templates.find(entry=>entry.id===selected);
      if (template) templateEditor({...structuredClone(template),id:id(),name:template.name + ' copy'});
      break;
    }
    case 'template-delete':
      showForm('Delete template?','<p>Existing tasks created from this template will stay on the board.</p>','Delete',async () => {
        const saved = await commit(draft=>{draft.templates=draft.templates.filter(entry=>entry.id!==selected);});
        if (saved) templateList();
        return saved;
      });
      break;
    case 'template-use': useTemplate(selected); break;
    case 'due-dismiss':
      if (item?.dueAt) {
        dismissedAlerts.add(item.id + '|' + item.dueAt);
        try {localStorage.setItem('tb-due-' + (account?.id || 'demo'), JSON.stringify([...dismissedAlerts].slice(-1000)));} catch {}
        renderDueAlerts();
      }
      break;
    case 'signup': signUp(); break;
    case 'close': modal.close(); break;
    case 'filter': active = selected; render(); break;
    case 'history': active = 'history'; render(); break;
    case 'pdf': openPdf(); break;
    case 'desktop': await commit(draft => {draft.prefs.desktop = !draft.prefs.desktop;}); break;
    case 'period-report': reportForm(false); break;
    case 'task-report': reportForm(true); break;
    case 'group-add': groupForm(); break;
    case 'group-options': groupOptions(group); break;
    case 'group-edit': groupForm(group); break;
    case 'group-toggle':
      await mutateAndClose(draft => {const group = draft.groups.find(entry => entry.id === selected); group.collapsed = !group.collapsed;});
      break;
    case 'group-delete': confirmDelete(group,true); break;
    case 'group-up':
    case 'group-down':
      await mutateAndClose(draft => move(draft.groups,draft.groups.find(g => g.id === selected),action === 'group-up' ? -1 : 1));
      break;
    case 'task-add': taskForm(selected); break;
    case 'project-add': taskForm(selected,null,null,null,'project'); break;
    case 'project-task': taskForm(item.groupId,item,null,dateKey()); break;
    case 'project-move': projectMoveForm(item); break;
    case 'item-toggle':
      await mutateAndClose(draft => {const entry = draft.items.find(row => row.id === selected); entry.collapsed = !entry.collapsed;});
      break;
    case 'calendar-add': taskForm(selected.split('|')[0],null,null,selected.split('|')[1]); break;
    case 'calendar-task': itemOptions(item,true); break;
    case 'component-add': taskForm(item.groupId,item); break;
    case 'task-options': itemOptions(item); break;
    case 'task-edit': taskForm(item.groupId,findItem(item.parentId),item); break;
    case 'task-delete': confirmDelete(item,false); break;
    case 'task-top':
    case 'task-bottom':
      await mutateAndClose(draft => moveToEdge(draft.items, draft.items.find(entry => entry.id === selected),
        childrenOf(draft,item.parentId,item.groupId),action === 'task-bottom'));
      break;
    case 'task-up':
    case 'task-down':
      await mutateAndClose(draft => move(draft.items,draft.items.find(i => i.id === selected),
        action === 'task-up' ? -1 : 1,childrenOf(draft,item.parentId,item.groupId)));
      break;
    case 'complete':
      if (state.timer?.itemId === selected) {
        notify('Use Completed! on the running timer to save its time.');
        break;
      }
      if (state.prefs.promptCompletion) completionForm(item);
      else await mutateAndClose(draft => completeItem(draft,selected,null));
      break;
    case 'restore':
      await commit(draft => Object.assign(draft.items.find(i => i.id === selected),{hidden:false,keep:true}));
      break;
    case 'reopen':
      await mutateAndClose(draft => reopen(draft,selected));
      break;
    case 'timer-start': await startTimer(item); break;
    case 'timer-toggle':
    case 'timer-exit':
    case 'timer-complete':
    case 'timer-cancel':
    case 'timer-display':
    case 'timer-reopen-popup':
      await timerAction(action);
      break;
    case 'week-prev': week = addDays(week,-7); render(); break;
    case 'week-next': week = addDays(week,7); render(); break;
    case 'week-today': week = rangeFor(dateKey(),'weekly').start; render(); break;
  }
  checkCleanup();
});

document.addEventListener('change',async event => {
  const target = event.target;
  if (target.id === 'week-date' && target.value) {
    week = rangeFor(target.value,'weekly').start;
    render();
  }
  if (['view','cleanup','interval'].includes(target.id)) {
    if (target.id === 'view' && active === 'history') active = 'all';
    const saved = await commit(draft => {draft.prefs[target.id] = target.id === 'cleanup' ? target.checked : target.value;});
    if (!saved) render();
    if (saved && target.id !== 'view') skipCleanupDate = '';
    checkCleanup();
  }
});

document.addEventListener('input',event => {
  if (event.target.id.startsWith('history-')) filterHistory();
});

mobileMedia.addEventListener('change',() => render());
let currentDay = dateKey();
setInterval(() => {
  const timer = state.timer;
  if (timer) {
    if (timerWindow?.closed) {
      timerWindow = null;
      popupFallback = true;
      renderTimer();
    }
    let display = document.querySelector('[data-elapsed]');
    if (!display && timerWindow) {
      try {display = timerWindow.document.querySelector('[data-elapsed]');} catch {}
    }
    if (display) display.textContent = clock(timerSeconds(timer));
  }
  if (Date.now() >= dueScanAt) {
    dueScanAt = Date.now() + 1000;
    renderDueAlerts();
  }
  if (dateKey() !== currentDay) {
    currentDay = dateKey();
    render();
    checkCleanup();
  }
},250);

state = demoState();
render();
if (db) {
  db.auth.onAuthStateChange((event,session) => {
    if (event === 'INITIAL_SESSION' || (session?.user?.id || null) !== (account?.id || null)) {
      setTimeout(() => {
        const user = session?.user || null;
        if (event === 'INITIAL_SESSION' || user?.id !== account?.id) loadAccount(user);
      },0);
    }
  });
} else {
  status('Demo · API client unavailable');
  showSetup('Supabase client failed to load. You can use the demo in this tab.');
}
