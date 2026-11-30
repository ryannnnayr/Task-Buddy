import {
  intervals, dateKey, asDate, addDays, rangeFor, fresh, normalize, id,
  childrenOf, timerSeconds, subtree, completeItem, firstWorkDay
} from './model.js';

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
const fonts = {system: 'system-ui, sans-serif', courier: 'Courier New, monospace', georgia: 'Georgia, serif'};
const lower = str => String(str ?? '').trim().toLocaleLowerCase();
const cleanColor = value => /^#[0-9a-f]{6}$/i.test(value) ? value : '#748f67';
const displayDate = (key, options = {month:'short', day:'numeric'}) => asDate(key).toLocaleDateString(undefined, options);
const clock = seconds => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
const minLabel = minutes => minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm';
const visibleItem = item => !item.hidden;
function visibleChildren(parentId, groupId) {
  return childrenOf(state, parentId, groupId).flatMap(item =>
    item.hidden ? visibleChildren(item.id, groupId) : [item]);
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
    render();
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
  change(draft);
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
  return 'style="font-family:' + (fonts[item.font] || fonts.system) + ';font-size:' + size + 'px"';
}
const accent = entry => 'style="--accent:' + cleanColor(entry?.color) + '"';
const button = (action, label, itemId = '', css = '') =>
  '<button type="button" class="' + css + '" data-action="' + action + '" data-id="' + html(itemId) + '">' + html(label) + '</button>';

function render() {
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
  const groups = state.groups.filter(group => active === 'all' || group.id === active);
  $('#page-title').textContent = active === 'history' ? 'Completion history' : findGroup(active)?.name || 'My tasks';
  $('#groups').innerHTML = ['<button class="side-link ' + (active === 'all' ? 'active' : '') + '" data-action="filter" data-id="all">All tasks</button>', ...state.groups.map(g => {
    const count = state.items.filter(i => i.groupId === g.id && !i.completedAt && visibleItem(i)).length;
    return '<button class="side-link ' + (active === g.id ? 'active' : '') + '" data-action="filter" data-id="' + html(g.id) + '"><span class="dot" style="--dot:' + cleanColor(g.color) + '"></span>' + html(g.name) + '<span class="side-count">' + count + '</span></button>';
  })].join('');
  const items = state.items.filter(i => (active === 'all' || active === 'history' || i.groupId === active) && visibleItem(i));
  const open = items.filter(i => !i.completedAt);
  const done = items.length - open.length;
  const planned = open.reduce((total, item) => total + item.estimate, 0);
  $('#stats').innerHTML = [[open.length,'Open items'],[done,'Completed items'],[minLabel(planned),'Estimated work remaining']].map(([value,label]) => '<div class="stat"><strong>' + value + '</strong><span>' + label + '</span></div>').join('');
  if (active === 'history') $('#board').innerHTML = renderHistory();
  else if (state.prefs.view === 'calendar') $('#board').innerHTML = renderCalendar(groups);
  else if (groups.length) $('#board').innerHTML = groups.map(renderGroup).join('');
  else $('#board').innerHTML = '<div class="empty">' + (ready ? 'Create a group to start organizing your tasks.' : 'Your tasks will appear here when the workspace loads.') + '</div>';
  renderTimer();
}

function renderGroup(group) {
  const items = visibleChildren(null, group.id);
  return '<section class="group"><div class="group-head" ' + accent(group) + '><h3 ' + appearance(group) + '>' + html(group.name) + '</h3>' +
    '<div class="toolbar">' + button('group-options','Group options',group.id) + '</div></div><div class="group-content"><div class="group-actions">' +
    button('task-add','+ New task',group.id,'primary') + '</div>' +
    (items.length ? '<div class="' + (state.prefs.view === 'cards' ? 'cards' : 'list') + '">' + items.map(renderItem).join('') + '</div>' : '<p class="group-empty">No tasks in this group.</p>') +
    '</div></section>';
}

function renderItem(item) {
  const done = Boolean(item.completedAt);
  const taskTitle = '<div class="task-title"><strong ' + appearance(item) + '>' + html(item.name) + '</strong>';
  const children = visibleChildren(item.id, item.groupId);
  const info = '<div class="meta"><span>' + html(item.project || 'No project number') + '</span><span>' + minLabel(item.estimate) + '</span><span class="' +
    (item.scheduled < dateKey() ? 'late' : '') + '">' + html(displayDate(item.scheduled)) + '</span>' + (item.repeat !== 'none' && item.repeat !== 'inherit' ? '<span>' + intervals[item.repeat] + '</span>' : '') + '</div>';
  const actions = done ? button('reopen','Reopen',item.id) :
    button('timer-start','Start Work Timer',item.id) + button('complete','Mark as completed',item.id) + button('task-options','Options',item.id);
  return '<article class="task ' + (done ? 'done' : '') + '" ' + accent(item) + '><div class="task-line">' + taskTitle + (done ? '' : info) +
    '</div><div class="toolbar">' + actions + '</div></div>' +
    (done ? '' : button('component-add','+ Add Task Component',item.id,'component-add')) +
    (children.length ? '<div class="children">' + children.map(renderItem).join('') + '</div>' : '') + '</article>';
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
        entries.map(item => '<button class="cal-task ' + (item.completedAt ? 'done' : '') + '" data-action="calendar-task" data-id="' + html(item.id) + '" ' + accent(item) + '>' + (item.parentId ? '↳ ' : '') + html(item.name) + '</button>').join('') +
        button('calendar-add','+ Task',group.id + '|' + key,'component-add') + '</div>';
    });
    return '<section class="group"><div class="group-head" ' + accent(group) + '><h3 ' + appearance(group) + '>' + html(group.name) + '</h3><div class="toolbar">' +
      button('group-options','Group options',group.id) + '</div></div><div class="calendar">' + days.join('') + '</div></section>';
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
      (event.actual === null ? 'No timer' : clock(event.actual)) + (restore ? ' ' + restore : '') + '</div></div>';
  }).join('') : '<p class="empty">No completions match this view.</p>';
}

function showDialog(title, content) {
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

function styleFields(entry) {
  return '<div class="field-row"><label class="row-field">Color<input type="color" name="color" value="' + cleanColor(entry.color) +
    '"></label><label class="row-field">Font<select name="font">' + options({system:'System',courier:'Courier',georgia:'Georgia'},entry.font) +
    '</select></label></div>' + textInput('Font size (px)','size',entry.size,'type="number" min="12" max="30" step="1" required');
}

function requiredName(data) {
  const name = String(data.get('name')).trim();
  if (!name) throw new Error('Enter a name.');
  return name;
}

function groupForm(group) {
  const current = group || {name:'',color:'#748f67',font:'system',size:17};
  showForm(group ? 'Edit group' : 'New group',textInput('Group name','name',current.name,'required maxlength="150"') + styleFields(current),'Save',data => {
    const fields = {name:requiredName(data),color:data.get('color'),font:data.get('font'),size:Number(data.get('size'))};
    return commit(draft => {
      if (group) Object.assign(draft.groups.find(g => g.id === group.id),fields);
      else draft.groups.push({id:id(),...fields});
    });
  });
}

function effectiveRepeat(item) {
  if (!item) return 'none';
  if (item.repeat !== 'inherit') return item.repeat;
  return effectiveRepeat(findItem(item.parentId));
}

function taskForm(groupId, parent, item, scheduled) {
  const group = findGroup(groupId);
  const current = item || {
    name:'', project:parent?.project || '', estimate:0, scheduled:scheduled || parent?.scheduled || dateKey(),
    repeat:parent ? 'inherit' : 'none', weekdays:false, color:group.color,font:'system',size:16
  };
  const repeatOptions = parent ? {inherit:'Inherit from parent (' + intervals[effectiveRepeat(parent)] + ')',...intervals} : intervals;
  const form = showForm(item ? 'Edit task' : parent ? 'Add Task Component' : 'New task',
    textInput('Task name','name',current.name,'required maxlength="200"') + textInput('Project number','project',current.project,'maxlength="120"') +
    '<div class="field-row">' + textInput('Time estimate (minutes)','estimate',current.estimate,'class="row-field" type="number" min="0" step="1" max="1000000" required') +
    textInput('Scheduled date','scheduled',current.scheduled,'class="row-field" type="date" required') + '</div>' +
    '<label>Is the task recurring?<select name="repeat">' + options(repeatOptions,current.repeat) + '</select></label>' +
    '<label class="check" id="weekdays-option"><input type="checkbox" name="weekdays"' + (current.weekdays ? ' checked' : '') + '> Only occurs on non-holiday weekdays</label>' +
    (item ? styleFields(current) : ''),'Save', data => {
      const name = requiredName(data);
      const repeat = data.get('repeat');
      const requested = data.get('scheduled');
      const weekdays = repeat !== 'none' && repeat !== 'inherit' && data.has('weekdays');
      const scheduledDate = weekdays ? firstWorkDay(requested) : requested;
      const fields = {name,project:String(data.get('project')).trim(),estimate:Number(data.get('estimate')),scheduled:scheduledDate,
        repeat,weekdays,anchorDate:requested === current.scheduled && item ? item.anchorDate || requested : requested,
        anchorDay:requested === current.scheduled && item ? item.anchorDay || asDate(requested).getDate() : asDate(requested).getDate(),
        color:data.get('color') || current.color,font:data.get('font') || current.font,size:Number(data.get('size') || current.size)};
      return commit(draft => {
        if (item) Object.assign(draft.items.find(i => i.id === item.id),fields);
        else draft.items.push({id:id(),groupId,parentId:parent?.id || null,...fields});
      });
    });
  const update = () => {
    const recurring = !['none','inherit'].includes(form.elements.repeat.value);
    form.querySelector('#weekdays-option').hidden = !recurring;
    form.elements.weekdays.disabled = !recurring;
  };
  form.elements.repeat.addEventListener('change',update);
  update();
}

function move(entries, entry, direction, siblings = entries) {
  const position = siblings.indexOf(entry);
  const other = siblings[position + direction];
  if (!other) return;
  const source = entries.indexOf(entry);
  const target = entries.indexOf(other);
  [entries[source],entries[target]] = [entries[target],entries[source]];
}

function itemOptions(item, includeWork = false) {
  if (item.completedAt) {
    showDialog(item.name,'<div class="tool-list">' + button('reopen','Reopen',item.id) + '</div>');
    return;
  }
  const siblings = childrenOf(state,item.parentId,item.groupId);
  const position = siblings.indexOf(item);
  const tools = includeWork ? button('timer-start','Start Work Timer',item.id) +
    button('complete','Mark as completed',item.id) + button('component-add','Add Task Component',item.id) : '';
  showDialog(item.name,'<div class="tool-list">' + tools + button('task-edit','Edit task',item.id) +
    (position > 0 ? button('task-up','Move up',item.id) : '') +
    (position < siblings.length - 1 ? button('task-down','Move down',item.id) : '') +
    button('task-delete','Delete',item.id,'danger') + '</div>');
}

function groupOptions(group) {
  const position = state.groups.indexOf(group);
  showDialog(group.name,'<div class="tool-list">' + button('group-edit','Edit group',group.id) +
    (position > 0 ? button('group-up','Move up',group.id) : '') +
    (position < state.groups.length - 1 ? button('group-down','Move down',group.id) : '') +
    button('group-delete','Delete',group.id,'danger') + '</div>');
}

function confirmDelete(entry, group) {
  const text = group
    ? 'All tasks and components in this group will be deleted from your board. Their past completions will remain in history.'
    : 'This task and all its components will be deleted from your board. Past completions will remain in history.';
  showForm('Delete ' + entry.name + '?','<p>' + text + '</p>','OK',() => commit(draft => {
    const removal = group ? new Set(draft.items.filter(i => i.groupId === entry.id).map(i => i.id)) : subtree(draft,entry.id);
    if (group) draft.groups = draft.groups.filter(g => g.id !== entry.id);
    draft.items = draft.items.filter(i => !removal.has(i.id));
    if (removal.has(draft.timer?.itemId)) draft.timer = null;
  }));
}

function renderTimer() {
  const panel = $('#timer');
  const timer = state.timer;
  const root = $('.workspace');
  root.inert = Boolean(timer);
  $('.top').inert = Boolean(timer);
  panel.hidden = !timer;
  if (!timer) {
    panel.replaceChildren();
    return;
  }
  panel.innerHTML = '<h2>' + html(findItem(timer.itemId)?.name || 'Work timer') + '</h2><p>' +
    (timer.startedAt === null ? 'Paused' : 'Work timer running') + '</p><output id="elapsed">' + clock(timerSeconds(timer)) + '</output><div class="timer-controls">' +
    button('timer-toggle',timer.startedAt === null ? 'Continue' : 'Pause') + button('timer-complete','Completed!','','primary') +
    button('timer-cancel','Cancel') + '</div>';
  panel.querySelector('button').focus({preventScroll:true});
}

function cleanupCandidates() {
  const boundary = rangeFor(dateKey(),state.prefs.interval).start;
  return state.prefs.cleanup ? state.items.filter(i => i.completedDate && i.completedDate < boundary && !i.hidden && !i.keep) : [];
}

function checkCleanup() {
  if (!ready || modal.open || state.timer || saving || skipCleanupDate === dateKey()) return;
  const items = cleanupCandidates();
  if (!items.length) return;
  const fields = '<p>These completed items are ready to hide from the task views. Select any you want to keep visible.</p><div class="keep-list">' +
    items.map(item => '<label class="check"><input type="checkbox" name="keep" value="' + html(item.id) + '">' +
      html(item.name + ' · ' + (findGroup(item.groupId)?.name || '') + ' · ' + item.completedDate) + '</label>').join('') +
    '</div><p>All completions will still be available in history and reports.</p>';
  const form = showForm('Review completed tasks',fields,'Apply cleanup',async data => {
    const keep = new Set(data.getAll('keep'));
    const ids = new Set(items.map(item => item.id));
    const saved = await commit(draft => {
      for (const item of draft.items) {
        if (!ids.has(item.id)) continue;
        if (keep.has(item.id)) item.keep = true;
        else item.hidden = true;
      }
    });
    if (saved) skipCleanupDate = dateKey();
    return saved;
  });
  form.dataset.cleanup = 'true';
  modal.dataset.cleanup = 'true';
}

function reportForm(byName) {
  const today = dateKey();
  const fields = byName
    ? textInput('Search task or component name','query','','type="search" required list="report-names"') +
      '<datalist id="report-names">' + [...new Set(state.events.map(event => event.name))].map(name => '<option value="' + html(name) + '"></option>').join('') + '</datalist>' +
      '<div class="field-row">' + textInput('From','from',rangeFor(today,'monthly').start,'type="date" required') +
      textInput('Through','through',today,'type="date" required') + '</div>'
    : '<label>Select time period<select name="unit">' + options({daily:'Day',weekly:'Week',monthly:'Month'},'weekly') + '</select></label>' +
      textInput('Choose a date in the period','date',today,'type="date" required') + '<p id="report-range"></p>';
  const form = showForm(byName ? 'Create Task Report' : 'Create Time Period Report',fields,'Download Excel',async data => {
    const range = byName ? {start:data.get('from'),end:data.get('through')} : rangeFor(data.get('date'),data.get('unit'));
    if (range.start > range.end) throw new Error('The end date must be on or after the start date.');
    await generateReport(range,byName ? lower(data.get('query')) : '',byName);
    return true;
  });
  if (!byName) {
    const update = () => {
      if (!form.elements.date.value) return;
      const {start,end} = rangeFor(form.elements.date.value,form.elements.unit.value);
      form.querySelector('#report-range').textContent = start + ' through ' + end;
    };
    form.addEventListener('change',update);
    update();
  }
}

async function generateReport({start,end},query,byName) {
  if (!window.ExcelJS) throw new Error('ExcelJS did not load. Reload and try again.');
  const events = state.events.filter(event => event.date >= start && event.date <= end && (!query || lower(event.name).includes(query)))
    .sort((a,b) => a.completedAt.localeCompare(b.completedAt));
  const workbook = new window.ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Completed tasks',{views:[{state:'frozen',ySplit:4}]});
  sheet.columns = [24,36,21,20,17,18,26].map(width => ({width}));
  sheet.mergeCells('A1:G1');
  sheet.getCell('A1').value = byName ? 'Task Buddy | Task Report' : 'Task Buddy | Time Period Report';
  sheet.getCell('A1').font = {bold:true,size:16,color:{argb:'FF25362D'}};
  sheet.mergeCells('A2:G2');
  sheet.getCell('A2').value = start + ' through ' + end + (query ? ' | Task search: ' + query : '');
  const header = sheet.getRow(4);
  header.values = ['Group name','Task / component name','Expected duration (min)','Project number','Date completed','Time complete','Actual − expected (min)'];
  header.font = {bold:true,color:{argb:'FFFFFFFF'}};
  header.fill = {type:'pattern',pattern:'solid',fgColor:{argb:'FF314C3C'}};
  header.alignment = {wrapText:true,vertical:'middle'};
  header.height = 29;
  for (const event of events) {
    const row = sheet.addRow([event.group,event.name,event.estimate,event.project,new Date(event.date + 'T00:00:00Z'),
      event.actual === null ? null : event.actual/86400,event.actual === null ? null : (event.actual/60) - event.estimate]);
    row.getCell(5).numFmt = 'yyyy-mm-dd';
    row.getCell(6).numFmt = '[h]:mm:ss';
    row.getCell(7).numFmt = '0.00;[Red]-0.00;0.00';
  }
  if (!events.length) sheet.getCell('A5').value = 'No completed items matched this report.';
  sheet.autoFilter = {from:'A4',to:'G' + Math.max(4,4 + events.length)};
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
    case 'group-delete': confirmDelete(group,true); break;
    case 'group-up':
    case 'group-down':
      await mutateAndClose(draft => move(draft.groups,draft.groups.find(g => g.id === selected),action === 'group-up' ? -1 : 1));
      break;
    case 'task-add': taskForm(selected); break;
    case 'calendar-add': taskForm(selected.split('|')[0],null,null,selected.split('|')[1]); break;
    case 'calendar-task': itemOptions(item,true); break;
    case 'component-add': taskForm(item.groupId,item); break;
    case 'task-options': itemOptions(item); break;
    case 'task-edit': taskForm(item.groupId,findItem(item.parentId),item); break;
    case 'task-delete': confirmDelete(item,false); break;
    case 'task-up':
    case 'task-down':
      await mutateAndClose(draft => move(draft.items,draft.items.find(i => i.id === selected),
        action === 'task-up' ? -1 : 1,childrenOf(draft,item.parentId,item.groupId)));
      break;
    case 'complete':
      await mutateAndClose(draft => completeItem(draft,selected,null));
      break;
    case 'restore':
      await commit(draft => Object.assign(draft.items.find(i => i.id === selected),{hidden:false,keep:true}));
      break;
    case 'reopen':
      await mutateAndClose(draft => reopen(draft,selected));
      break;
    case 'timer-start':
      await mutateAndClose(draft => {draft.timer = {itemId:selected,elapsedMs:0,startedAt:Date.now()};});
      $('#timer button')?.focus();
      break;
    case 'timer-toggle':
      await commit(draft => {
        const now = Date.now();
        if (draft.timer.startedAt === null) draft.timer.startedAt = now;
        else {
          draft.timer.elapsedMs += Math.max(0,now - draft.timer.startedAt);
          draft.timer.startedAt = null;
        }
      });
      break;
    case 'timer-cancel':
      await commit(draft => {draft.timer = null;});
      break;
    case 'timer-complete':
      await commit(draft => {
        completeItem(draft,draft.timer.itemId,timerSeconds(draft.timer));
        draft.timer = null;
      });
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
  if (timer && $('#elapsed')) $('#elapsed').textContent = clock(timerSeconds(timer));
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
