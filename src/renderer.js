'use strict';

/* TaskCoral · 任务夹 —— 渲染进程：渲染 / 增删改 / 拖拽 / 防抖保存 / 详情 / 搜索 / 提醒字段 / 重复任务 */

const QUADRANTS = {
  q1: '紧急 · 重要',
  q2: '重要 · 不紧急',
  q3: '紧急 · 不重要',
  q4: '不紧急 · 不重要',
};

const SAVE_DEBOUNCE_MS = 300;
const WEEK_CN = ['日', '一', '二', '三', '四', '五', '六'];

let tasks = [];
let saveTimer = null;
let editing = null; // { id, input, original }
let detailId = null;
const deletedStack = [];
const searchState = { open: false, query: '', filter: 'all' };

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* ---------- 工具 ---------- */

function newId() {
  return (window.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 1800);
}

function truncate(s, n = 14) {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

const pad2 = (n) => String(n).padStart(2, '0');
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

/* ---------- 持久化（300ms 防抖自动写盘） ---------- */

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
}

function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  window.api.saveTasks(tasks).catch((err) => console.error('保存失败', err));
}

/* ---------- 数据 ---------- */

function tasksOf(quadrant) {
  return tasks
    .filter((t) => t.quadrant === quadrant)
    .sort((a, b) => (a.done - b.done) || (a.order - b.order) || (a.createdAt - b.createdAt));
}

/* ---------- 日期工具 ---------- */

function validIso(v) {
  if (typeof v !== 'string' || !v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** 截止时间 → { label: '明天 17:00', state: 'overdue'|'today'|'future' } */
function dueInfo(iso) {
  const d = new Date(iso);
  const now = new Date();
  const day = sameDay(d, now) ? '今天' : sameDay(d, addDays(now, 1)) ? '明天' : `${d.getMonth() + 1}/${d.getDate()}`;
  const state = d.getTime() < now.getTime() ? 'overdue' : sameDay(d, now) ? 'today' : 'future';
  return { label: `${day} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`, state };
}

function fmtFull(ts) {
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function toLocalInput(iso) {
  if (!iso) return '';
  const x = new Date(iso);
  return `${x.getFullYear()}-${pad2(x.getMonth() + 1)}-${pad2(x.getDate())}T${pad2(x.getHours())}:${pad2(x.getMinutes())}`;
}

function fromLocalInput(v) {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/* ---------- 快捷输入日期解析：「明天17点 提交周报」 ---------- */

function extractDateToken(text, now) {
  const rel = [['大后天', 3], ['后天', 2], ['明天', 1], ['今天', 0]];
  for (const [w, off] of rel) {
    if (text.includes(w)) return { date: addDays(startOfDay(now), off), rest: text.replace(w, ' ') };
  }
  let m = text.match(/(周|星期)([一二三四五六日天])/);
  if (m) {
    const map = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 0, '天': 0 };
    let delta = (map[m[2]] - now.getDay() + 7) % 7;
    if (delta === 0) delta = 7;
    return { date: addDays(startOfDay(now), delta), rest: text.replace(m[0], ' ') };
  }
  m = text.match(/(\d{1,2})月(\d{1,2})[日号]/);
  if (m) {
    const month = Number(m[1]) - 1;
    const day = Number(m[2]);
    let d = new Date(now.getFullYear(), month, day);
    if (d.getTime() < startOfDay(now).getTime()) d = new Date(now.getFullYear() + 1, month, day);
    return { date: d, rest: text.replace(m[0], ' ') };
  }
  m = text.match(/(\d{1,2})-(\d{1,2})/);
  if (m) {
    const month = Number(m[1]) - 1;
    const day = Number(m[2]);
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      let d = new Date(now.getFullYear(), month, day);
      if (d.getTime() < startOfDay(now).getTime()) d = new Date(now.getFullYear() + 1, month, day);
      return { date: d, rest: text.replace(m[0], ' ') };
    }
  }
  return null;
}

/** 「明天17点 提交周报」→ { text: '提交周报', dueAt: ISO }；无日期词时原样返回 */
function parseQuickAdd(raw) {
  let text = raw.trim();
  const now = new Date();
  let timePart = null;
  const tm = text.match(/(\d{1,2}):(\d{2})/) || text.match(/(\d{1,2})点(半)?\s*(\d{1,2})?分?/);
  if (tm) {
    const h = Number(tm[1]);
    const min = tm[0].includes(':') ? Number(tm[2]) : tm[2] === '半' ? 30 : Number(tm[3] || 0);
    if (h >= 0 && h < 24 && min >= 0 && min < 60) {
      timePart = { h, min };
      text = text.replace(tm[0], ' ');
    }
  }
  const datePart = extractDateToken(text, now);
  if (datePart) text = datePart.rest;
  let dueAt = null;
  if (timePart || datePart) {
    const d = datePart ? new Date(datePart.date) : new Date(now);
    if (timePart) {
      d.setHours(timePart.h, timePart.min, 0, 0);
      if (!datePart && d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1); // 只写时间且已过 → 明天
    } else {
      d.setHours(9, 0, 0, 0); // 只写日期 → 当天 09:00
    }
    dueAt = d.toISOString();
  }
  text = text.replace(/\s+/g, ' ').trim();
  return { text, dueAt };
}

/* ---------- 重复任务 ---------- */

function recurrenceLabel(r) {
  if (!r) return '';
  if (r.type === 'daily') return r.interval > 1 ? `${r.interval}天一次` : '每天';
  if (r.type === 'weekdays') return '工作日';
  if (r.type === 'weekly') {
    const days = (r.days || []).map((d) => `周${WEEK_CN[d]}`).join('、');
    return days || '每周';
  }
  if (r.type === 'monthly') return `每月${r.dayOfMonth}号`;
  return '';
}

/** 从当前截止时间按规则推算下一次时间 */
function nextOccurrence(dueIso, rule) {
  const base = dueIso ? new Date(dueIso) : new Date();
  const keepH = base.getHours();
  const keepM = base.getMinutes();
  let next;
  if (rule.type === 'daily') {
    next = addDays(base, Math.max(1, rule.interval || 1));
  } else if (rule.type === 'weekdays') {
    next = addDays(base, 1);
    while (next.getDay() === 0 || next.getDay() === 6) next = addDays(next, 1);
  } else if (rule.type === 'weekly') {
    const days = (rule.days && rule.days.length ? rule.days : [1]).slice().sort((a, b) => a - b);
    const cur = startOfDay(base);
    next = addDays(cur, 7);
    for (let i = 1; i <= 7; i++) {
      const cand = addDays(cur, i);
      if (days.includes(cand.getDay())) { next = cand; break; }
    }
  } else { // monthly：下个月同号，超出月末则钳制
    const dom = Math.min(31, Math.max(1, rule.dayOfMonth || 1));
    next = new Date(base.getFullYear(), base.getMonth() + 1, 1, keepH, keepM, 0, 0);
    const daysInMonth = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    next.setDate(Math.min(dom, daysInMonth));
    return next.toISOString();
  }
  next.setHours(keepH, keepM, 0, 0);
  return next.toISOString();
}

/** 完成「有重复规则」的任务时，滚动生成下一次任务 */
function spawnNextOccurrence(task) {
  const nextDue = nextOccurrence(task.dueAt, task.recurrence);
  let remindAt = null;
  if (task.remindAt && task.dueAt) {
    // 保持「提醒提前量」不变
    const offset = new Date(task.dueAt).getTime() - new Date(task.remindAt).getTime();
    remindAt = new Date(new Date(nextDue).getTime() - offset).toISOString();
  } else if (task.remindAt && !task.dueAt) {
    remindAt = nextDue;
  }
  const next = {
    id: newId(),
    text: task.text,
    note: task.note || '',
    quadrant: task.quadrant,
    done: false,
    createdAt: Date.now(),
    order: task.order + 0.5,
    dueAt: nextDue,
    remindAt,
    recurrence: task.recurrence ? { ...task.recurrence } : null,
  };
  const idx = tasks.indexOf(task);
  tasks.splice(idx < 0 ? tasks.length : idx + 1, 0, next);
  toast(`已生成下次任务：${truncate(task.text)}（${dueInfo(nextDue).label}）`);
}

/* ---------- 搜索过滤 ---------- */

function matchesFilters(task) {
  const q = searchState.query.trim().toLowerCase();
  if (q && !task.text.toLowerCase().includes(q) && !(task.note || '').toLowerCase().includes(q)) return false;
  switch (searchState.filter) {
    case 'undone': return !task.done;
    case 'done': return task.done;
    case 'today': return !!task.dueAt && sameDay(new Date(task.dueAt), new Date());
    case 'overdue': return !!task.dueAt && new Date(task.dueAt).getTime() < Date.now() && !task.done;
    default: return true;
  }
}

function toggleSearch(open) {
  searchState.open = open;
  $('#searchbar').hidden = !open;
  $('#btn-search').classList.toggle('active', open);
  if (open) {
    $('#search-input').focus();
  } else {
    if (searchState.query || searchState.filter !== 'all') clearSearch(false);
  }
}

function clearSearch(refocus) {
  searchState.query = '';
  searchState.filter = 'all';
  $('#search-input').value = '';
  $$('.filter-chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === 'all'));
  render();
  if (refocus) $('#search-input').focus();
}

/* ---------- 渲染 ---------- */

function render() {
  if (editing) finalizeEdit(); // DOM 重建前从输入框收值
  let matched = 0;
  const filtering = searchState.open && (searchState.query.trim() || searchState.filter !== 'all');
  for (const q of Object.keys(QUADRANTS)) {
    const section = $(`.quadrant[data-quadrant="${q}"]`);
    const list = $('.q-list', section);
    const items = tasksOf(q);
    list.textContent = '';
    let visibleInQuadrant = 0;
    for (const t of items) {
      const card = buildCard(t);
      const ok = !filtering || matchesFilters(t);
      if (ok) visibleInQuadrant++;
      else card.classList.add('filter-hidden');
      list.appendChild(card);
    }
    matched += visibleInQuadrant;
    // 过滤中不把「无匹配」当成空象限
    section.classList.toggle('is-empty', items.length === 0);
    $('.q-badge', section).textContent = String(items.length);
  }
  const count = $('#search-count');
  count.hidden = !filtering;
  if (filtering) count.textContent = `找到 ${matched} 条`;
}

function buildCard(task) {
  const li = document.createElement('li');
  li.className = 'task' + (task.done ? ' done' : '');
  li.dataset.id = task.id;
  li.draggable = true;
  li.tabIndex = 0;
  li.setAttribute('aria-label', `${task.done ? '已完成' : '未完成'}任务：${task.text}`);

  const main = document.createElement('div');
  main.className = 'task-main';

  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'task-check';
  check.checked = task.done;
  check.title = task.done ? '标记为未完成' : '标记为已完成';
  check.addEventListener('change', () => {
    task.done = check.checked;
    li.setAttribute('aria-label', `${task.done ? '已完成' : '未完成'}任务：${task.text}`);
    if (task.done && task.recurrence) spawnNextOccurrence(task);
    scheduleSave();
    render();
  });

  const text = document.createElement('span');
  text.className = 'task-text';
  text.textContent = task.text;
  text.title = '单击快编 · 双击详情';
  text.addEventListener('click', () => beginEdit(task.id));

  const info = document.createElement('button');
  info.className = 'task-info';
  info.type = 'button';
  info.title = '详情';
  info.setAttribute('aria-label', `查看任务详情：${task.text}`);
  info.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 8h.01" /></svg>';
  info.addEventListener('click', () => openDetail(task.id));

  const del = document.createElement('button');
  del.className = 'task-del';
  del.type = 'button';
  del.title = '删除';
  del.setAttribute('aria-label', `删除任务：${task.text}`);
  del.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';
  del.addEventListener('click', () => deleteTask(task));

  main.append(check, text, info, del);
  li.append(main);

  li.addEventListener('dblclick', () => openDetail(task.id));

  const recLabel = recurrenceLabel(task.recurrence);
  if (task.dueAt || task.recurrence || task.note) {
    const meta = document.createElement('div');
    meta.className = 'task-meta';
    if (task.dueAt) {
      const { label, state } = dueInfo(task.dueAt);
      const due = document.createElement('span');
      due.className = `chip chip-due ${state}`;
      due.textContent = label;
      meta.append(due);
    }
    if (recLabel) {
      const rec = document.createElement('span');
      rec.className = 'chip chip-rec';
      rec.textContent = `↻ ${recLabel}`;
      meta.append(rec);
    }
    if (task.note) {
      const note = document.createElement('span');
      note.className = 'chip chip-note';
      note.title = task.note;
      note.textContent = '备注';
      meta.append(note);
    }
    li.append(meta);
  }

  li.addEventListener('dragstart', (e) => {
    li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', task.id);
  });
  li.addEventListener('dragend', () => li.classList.remove('dragging'));

  return li;
}

/* ---------- 行内编辑 ---------- */

function beginEdit(id) {
  if (editing) commitEdit();
  const task = tasks.find((t) => t.id === id);
  const textEl = $(`.task[data-id="${id}"] .task-text`);
  if (!task || !textEl) return;

  const input = document.createElement('input');
  input.className = 'edit-input';
  input.type = 'text';
  input.maxLength = 200;
  input.value = task.text;
  textEl.replaceWith(input);
  input.focus();
  input.select();

  editing = { id, input, original: task.text };
  // 编辑期间禁用该卡片拖拽，避免拖拽打断文本选择
  input.closest('.task').draggable = false;

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      editing = null;
      render();
    }
  });
  // 延迟提交，给卡片上的按钮 click 留出触发时间（避免 DOM 重建吞掉点击）
  input.addEventListener('blur', () => {
    setTimeout(() => {
      if (editing && editing.input === input) commitEdit();
    }, 120);
  });
}

function finalizeEdit() {
  const { id, input, original } = editing;
  editing = null;
  const task = tasks.find((t) => t.id === id);
  if (!task) return;
  const value = ((input && input.value) || '').trim();
  if (value && value !== original) {
    task.text = value;
    scheduleSave();
  }
}

function commitEdit() {
  if (!editing) return;
  finalizeEdit();
  render();
}

/* ---------- 详情抽屉 ---------- */

const d = {
  overlay: null, title: null, note: null, due: null, remind: null,
  recType: null, recDetail: null, quadrant: null, meta: null,
};

function clampInt(v, min, max, fallback) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function buildRecFromControls(type, prev) {
  if (type === 'daily') return { type, interval: clampInt(prev && prev.type === 'daily' ? prev.interval : 1, 1, 31, 1) };
  if (type === 'weekdays') return { type };
  if (type === 'weekly') return { type, days: prev && prev.type === 'weekly' && prev.days && prev.days.length ? prev.days.slice() : [1] };
  return { type: 'monthly', dayOfMonth: clampInt(prev && prev.type === 'monthly' ? prev.dayOfMonth : new Date().getDate(), 1, 31, 1) };
}

function numberField(label, value, min, max, onChange) {
  const wrap = document.createElement('label');
  wrap.className = 'num-field';
  wrap.append(document.createTextNode(label));
  const input = document.createElement('input');
  input.type = 'number';
  input.min = String(min);
  input.max = String(max);
  input.value = String(value);
  input.addEventListener('change', () => onChange(clampInt(input.value, min, max, value)));
  wrap.append(input);
  return wrap;
}

function renderRecDetail(rec) {
  d.recDetail.textContent = '';
  if (!rec) {
    d.recDetail.hidden = true;
    return;
  }
  d.recDetail.hidden = false;
  if (rec.type === 'daily') {
    d.recDetail.append(numberField('间隔（天）', rec.interval, 1, 31, (v) => {
      applyDetail((t) => { if (t.recurrence && t.recurrence.type === 'daily') t.recurrence.interval = v; });
    }));
  } else if (rec.type === 'weekly') {
    for (let i = 0; i < 7; i++) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'day-chip' + (rec.days.includes(i) ? ' active' : '');
      chip.textContent = WEEK_CN[i];
      chip.addEventListener('click', () => applyDetail((t) => {
        const r = t.recurrence;
        if (!r || r.type !== 'weekly') return;
        const set = new Set(r.days);
        if (set.has(i)) {
          if (set.size > 1) set.delete(i); // 至少保留一天
        } else {
          set.add(i);
        }
        r.days = [...set].sort((a, b) => a - b);
        renderRecDetail(r);
      }));
      d.recDetail.append(chip);
    }
  } else if (rec.type === 'monthly') {
    d.recDetail.append(numberField('每月', rec.dayOfMonth, 1, 31, (v) => {
      applyDetail((t) => { if (t.recurrence && t.recurrence.type === 'monthly') t.recurrence.dayOfMonth = v; });
    }));
    d.recDetail.append(document.createTextNode('号'));
  }
}

function applyDetail(mutate) {
  const task = tasks.find((t) => t.id === detailId);
  if (!task) return;
  mutate(task);
  scheduleSave();
  render(); // 只重建网格；抽屉 DOM 独立，输入不被打断
}

function openDetail(id) {
  if (editing) commitEdit();
  const task = tasks.find((t) => t.id === id);
  if (!task) return;
  detailId = id;
  d.title.value = task.text;
  d.note.value = task.note || '';
  d.due.value = toLocalInput(task.dueAt);
  d.remind.value = toLocalInput(task.remindAt);
  d.recType.value = task.recurrence ? task.recurrence.type : '';
  d.quadrant.value = task.quadrant;
  renderRecDetail(task.recurrence);
  d.meta.textContent = `创建于 ${fmtFull(task.createdAt)}`;
  d.overlay.hidden = false;
}

function closeDetail() {
  if (!detailId) return;
  detailId = null;
  d.overlay.hidden = true;
}

function wireDetail() {
  d.overlay = $('#detail-overlay');
  d.title = $('#d-title');
  d.note = $('#d-note');
  d.due = $('#d-due');
  d.remind = $('#d-remind');
  d.recType = $('#d-rec-type');
  d.recDetail = $('#d-rec-detail');
  d.quadrant = $('#d-quadrant');
  d.meta = $('#d-meta');

  $('#detail-close').addEventListener('click', closeDetail);
  d.overlay.addEventListener('mousedown', (e) => {
    if (e.target === d.overlay) closeDetail();
  });

  d.title.addEventListener('input', () => applyDetail((t) => {
    const v = d.title.value.trim();
    if (v) t.text = v;
  }));

  d.note.addEventListener('input', () => applyDetail((t) => { t.note = d.note.value; }));

  d.due.addEventListener('change', () => applyDetail((t) => {
    t.dueAt = fromLocalInput(d.due.value);
    // 设了截止但没提醒 → 自动补「截止前 30 分钟」
    if (t.dueAt && !t.remindAt) {
      t.remindAt = new Date(new Date(t.dueAt).getTime() - 1800000).toISOString();
      d.remind.value = toLocalInput(t.remindAt);
    }
  }));
  $('#d-due-today').addEventListener('click', () => {
    const x = startOfDay(new Date());
    x.setHours(9, 0, 0, 0);
    d.due.value = toLocalInput(x.toISOString());
    d.due.dispatchEvent(new Event('change'));
  });
  $('#d-due-tomorrow').addEventListener('click', () => {
    const x = addDays(startOfDay(new Date()), 1);
    x.setHours(9, 0, 0, 0);
    d.due.value = toLocalInput(x.toISOString());
    d.due.dispatchEvent(new Event('change'));
  });
  $('#d-due-clear').addEventListener('click', () => {
    d.due.value = '';
    d.due.dispatchEvent(new Event('change'));
  });

  d.remind.addEventListener('change', () => applyDetail((t) => { t.remindAt = fromLocalInput(d.remind.value); }));
  $('#d-remind-clear').addEventListener('click', () => {
    d.remind.value = '';
    d.remind.dispatchEvent(new Event('change'));
  });

  d.recType.addEventListener('change', () => applyDetail((t) => {
    t.recurrence = d.recType.value ? buildRecFromControls(d.recType.value, t.recurrence) : null;
    renderRecDetail(t.recurrence);
  }));

  d.quadrant.addEventListener('change', () => applyDetail((t) => {
    if (t.quadrant === d.quadrant.value) return;
    t.quadrant = d.quadrant.value;
    const siblings = tasks.filter((x) => x !== t && x.quadrant === t.quadrant).sort((a, b) => a.order - b.order);
    t.order = (siblings.length ? siblings[siblings.length - 1].order : 0) + 1;
  }));

  $('#d-delete').addEventListener('click', () => {
    const task = tasks.find((t) => t.id === detailId);
    closeDetail();
    if (task) deleteTask(task);
  });
}

/* ---------- 增 / 删 / 撤销 ---------- */

function addTask(quadrant, text, extra = {}) {
  const siblings = tasksOf(quadrant);
  const last = siblings[siblings.length - 1];
  tasks.push({
    id: newId(),
    text,
    note: '',
    quadrant,
    done: false,
    createdAt: Date.now(),
    order: (last ? last.order : 0) + 1,
    dueAt: extra.dueAt || null,
    remindAt: null,
    recurrence: null,
  });
  scheduleSave();
  render();
}

function deleteTask(task) {
  const idx = tasks.indexOf(task);
  if (idx < 0) return;
  tasks.splice(idx, 1);
  deletedStack.push(task);
  if (deletedStack.length > 100) deletedStack.shift();
  scheduleSave();
  render();
  toast(`已删除「${truncate(task.text)}」，Ctrl+Z 可撤销`);
}

function undoDelete() {
  const task = deletedStack.pop();
  if (!task) return;
  tasks.push(task);
  scheduleSave();
  render();
  toast('已撤销删除');
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (detailId) { closeDetail(); return; }
    if (searchState.open) {
      if (searchState.query || searchState.filter !== 'all') clearSearch(true);
      else toggleSearch(false);
      return;
    }
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    toggleSearch(!searchState.open);
    return;
  }
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return;
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || editing) return; // 输入框内交给原生撤销
  e.preventDefault();
  undoDelete();
});

/* ---------- 拖拽跨象限 ---------- */

function wireDragAndDrop() {
  for (const section of $$('.quadrant')) {
    section.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      section.classList.add('drag-over');
    });
    section.addEventListener('dragleave', (e) => {
      if (!section.contains(e.relatedTarget)) section.classList.remove('drag-over');
    });
    section.addEventListener('drop', (e) => {
      e.preventDefault();
      section.classList.remove('drag-over');
      const id = e.dataTransfer.getData('text/plain');
      const task = tasks.find((t) => t.id === id);
      if (!task) return;
      moveTo(task, section.dataset.quadrant, hitTest(section, e.clientY));
    });
  }
  document.addEventListener('dragend', clearDragHighlight);
}

function clearDragHighlight() {
  for (const el of $$('.quadrant.drag-over')) el.classList.remove('drag-over');
}

/** 返回鼠标下方应插入位置之前的卡片 id；null 表示追加到末尾 */
function hitTest(section, clientY) {
  for (const card of $$('.task:not(.dragging)', section)) {
    const r = card.getBoundingClientRect();
    if (clientY < r.top + r.height / 2) return card.dataset.id;
  }
  return null;
}

function moveTo(task, quadrant, beforeId) {
  task.quadrant = quadrant;
  const siblings = tasks
    .filter((t) => t !== task && t.quadrant === quadrant)
    .sort((a, b) => a.order - b.order);
  const i = siblings.findIndex((t) => t.id === beforeId);
  if (i < 0) {
    task.order = (siblings.length ? siblings[siblings.length - 1].order : 0) + 1;
  } else {
    const prev = siblings[i - 1];
    const next = siblings[i];
    task.order = prev ? (prev.order + next.order) / 2 : next.order - 0.5;
  }
  scheduleSave();
  render();
}

/* ---------- 象限快捷输入（支持日期词解析） ---------- */

function wireQuickInput() {
  for (const input of $$('.q-input')) {
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const { text, dueAt } = parseQuickAdd(input.value);
      if (!text) return;
      addTask(input.closest('.quadrant').dataset.quadrant, text, { dueAt });
      input.value = '';
      if (dueAt) toast(`已识别截止：${dueInfo(dueAt).label}`);
    });
  }
}

/* ---------- 头部按钮 / 搜索 ---------- */

async function wireHeader() {
  const pinBtn = $('#btn-pin');
  const applyPin = (flag) => pinBtn.classList.toggle('active', !!flag);
  pinBtn.addEventListener('click', async () => {
    applyPin(await window.api.toggleAlwaysOnTop());
  });
  // 托盘改了置顶，这里同步亮灭
  window.api.onAlwaysOnTopChanged(applyPin);
  try {
    applyPin((await window.api.getState()).alwaysOnTop);
  } catch { /* 状态获取失败不阻塞 UI */ }

  $('#btn-close').addEventListener('click', () => window.api.hideWindow());

  $('#btn-search').addEventListener('click', () => toggleSearch(!searchState.open));
  $('#search-input').addEventListener('input', (e) => {
    searchState.query = e.target.value;
    render();
  });
  for (const chip of $$('.filter-chip')) {
    chip.addEventListener('click', () => {
      searchState.filter = chip.dataset.filter;
      $$('.filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
      render();
    });
  }

  // 导入后由宿主推送最新数据
  window.api.onTasksUpdated((list) => {
    tasks = normalize(list);
    deletedStack.length = 0;
    render();
    toast('数据已更新');
  });
}

/* ---------- 右下角缩放手柄（透明无边框窗口的原生边缘缩放不可靠） ---------- */

function wireResizeGrip() {
  const grip = $('#resize-grip');
  let start = null;
  grip.addEventListener('mousedown', async (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const b = await window.api.getBounds();
    start = { x: e.screenX, y: e.screenY, w: b.width, h: b.height };
  });
  window.addEventListener('mousemove', (e) => {
    if (!start) return;
    const w = Math.max(320, Math.round(start.w + e.screenX - start.x));
    const h = Math.max(420, Math.round(start.h + e.screenY - start.y));
    window.api.resizeWindow(w, h);
  });
  const stop = () => { start = null; };
  window.addEventListener('mouseup', stop);
  grip.addEventListener('dblclick', stop);
}

/* ---------- 启动 ---------- */

function normalizeRecurrence(r) {
  if (!r || typeof r !== 'object') return null;
  const type = ['daily', 'weekdays', 'weekly', 'monthly'].includes(r.type) ? r.type : null;
  if (!type) return null;
  if (type === 'daily') return { type, interval: clampInt(r.interval, 1, 31, 1) };
  if (type === 'weekly') {
    const days = Array.isArray(r.days)
      ? [...new Set(r.days.map(Number).filter((x) => x >= 0 && x <= 6))].sort((a, b) => a - b)
      : [];
    return { type, days: days.length ? days : [1] };
  }
  return { type: 'monthly', dayOfMonth: clampInt(r.dayOfMonth, 1, 31, 1) };
}

function normalize(list) {
  return (Array.isArray(list) ? list : [])
    .filter((t) => t && typeof t.text === 'string')
    .map((t, i) => ({
      id: typeof t.id === 'string' && t.id ? t.id : newId(),
      text: t.text.slice(0, 200),
      note: typeof t.note === 'string' ? t.note.slice(0, 2000) : '',
      quadrant: QUADRANTS[t.quadrant] ? t.quadrant : 'q4',
      done: !!t.done,
      createdAt: Number(t.createdAt) || Date.now(),
      order: Number.isFinite(Number(t.order)) ? Number(t.order) : i + 1,
      dueAt: validIso(t.dueAt),
      remindAt: validIso(t.remindAt),
      recurrence: normalizeRecurrence(t.recurrence),
    }));
}

function initDate() {
  const dt = new Date();
  const week = '日一二三四五六'[dt.getDay()];
  $('#today').textContent = `${dt.getMonth() + 1}月${dt.getDate()}日 周${week}`;
}

async function init() {
  initDate();
  wireQuickInput();
  wireDragAndDrop();
  wireDetail();
  wireHeader();
  wireResizeGrip();
  try {
    tasks = normalize(await window.api.loadTasks());
  } catch (err) {
    console.error('读取任务失败', err);
    tasks = [];
  }
  render();
  // 防抖窗口期的兜底写盘
  window.addEventListener('beforeunload', flushSave);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushSave();
  });
}

init();
