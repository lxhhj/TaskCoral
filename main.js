'use strict';

const { app, BrowserWindow, Tray, ipcMain, dialog, nativeImage, screen, Notification, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');

const APP_NAME = 'TaskCoral · 任务夹';
const WIN_DEFAULT = { width: 400, height: 600 };
const WIN_MIN = { width: 320, height: 420 };
const QUADRANTS = new Set(['q1', 'q2', 'q3', 'q4']);

// Windows 原生 Toast 通知需要 AppUserModelID
app.setAppUserModelId('bond.lxhhj.taskcoral');

let win = null;
let tray = null;
let quitting = false;
let config = { windowBounds: null, alwaysOnTop: true };

/* ---------------- JSON 持久化 ---------------- */

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

const dataFile = () => path.join(app.getPath('userData'), 'tasks.json');
const configFile = () => path.join(app.getPath('userData'), 'config.json');
const saveConfig = () => writeJSON(configFile(), config);

function debounce(fn, wait) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

function sanitizeIso(value) {
  if (typeof value !== 'string' || !value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function sanitizeRecurrence(value) {
  if (!value || typeof value !== 'object') return null;
  const type = ['daily', 'weekdays', 'weekly', 'monthly'].includes(value.type) ? value.type : null;
  if (!type) return null;
  if (type === 'daily') {
    const n = Math.round(Number(value.interval)) || 1;
    return { type, interval: Math.min(31, Math.max(1, n)) };
  }
  if (type === 'weekly') {
    const days = Array.isArray(value.days)
      ? [...new Set(value.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
      : [];
    return { type, days: days.length ? days : [1] };
  }
  const dom = Math.round(Number(value.dayOfMonth)) || 1;
  return { type, dayOfMonth: Math.min(31, Math.max(1, dom)) };
}

function sanitizeTasks(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter((t) => t && typeof t === 'object')
    .map((t, i) => ({
      id: typeof t.id === 'string' && t.id ? t.id : `t-${Date.now()}-${i}`,
      text: String(t.text ?? '').slice(0, 500),
      note: typeof t.note === 'string' ? t.note.slice(0, 2000) : '',
      quadrant: QUADRANTS.has(t.quadrant) ? t.quadrant : 'q4',
      done: !!t.done,
      createdAt: Number(t.createdAt) || Date.now(),
      order: Number.isFinite(Number(t.order)) ? Number(t.order) : i + 1,
      dueAt: sanitizeIso(t.dueAt),
      remindAt: sanitizeIso(t.remindAt),
      recurrence: sanitizeRecurrence(t.recurrence),
    }));
}

/* ---------------- 数据备份（启动时 + 导入前，保留最近 7 份） ---------------- */

const backupDir = () => path.join(app.getPath('userData'), 'backups');
const MAX_BACKUPS = 7;

function backupTasks(tag) {
  try {
    const src = dataFile();
    if (!fs.existsSync(src)) return;
    const dir = backupDir();
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    fs.copyFileSync(src, path.join(dir, `tasks-${tag}-${stamp}.json`));
    const files = fs.readdirSync(dir).filter((f) => /^tasks-.*\.json$/.test(f)).sort();
    while (files.length > MAX_BACKUPS) fs.unlinkSync(path.join(dir, files.shift()));
  } catch (err) {
    console.error('备份失败', err);
  }
}

/* ---------------- 提醒引擎（每 30s 扫描，Windows Toast 通知） ---------------- */

let tasksCache = [];
let reminderTimer = null;
const firedReminders = new Set();
const REMINDER_SCAN_MS = 30000;
const REMINDER_LATE_WINDOW_MS = 5 * 60 * 1000; // 只补发 5 分钟内的过期提醒

function fmtDueLabel(iso) {
  const d = new Date(iso);
  const now = new Date();
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const day = sameDay(d, now) ? '今天' : sameDay(d, new Date(now.getTime() + 86400000)) ? '明天' : `${d.getMonth() + 1}月${d.getDate()}日`;
  const pad = (x) => String(x).padStart(2, '0');
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function scanReminders() {
  const now = Date.now();
  for (const t of tasksCache) {
    if (t.done || !t.remindAt) continue;
    const at = Date.parse(t.remindAt);
    if (!Number.isFinite(at) || at > now) continue;
    const key = `${t.id}|${t.remindAt}`;
    if (firedReminders.has(key)) continue;
    firedReminders.add(key);
    if (now - at > REMINDER_LATE_WINDOW_MS) continue; // 过久不补发，避免打扰
    try {
      const n = new Notification({
        title: '任务提醒',
        body: `${t.text}\n截止：${t.dueAt ? fmtDueLabel(t.dueAt) : '未设置'}`,
      });
      n.on('click', () => showWindow());
      n.show();
      console.log(`[${APP_NAME}] 已触发提醒: ${t.text}`);
    } catch (err) {
      console.error('提醒通知失败', err);
    }
  }
  if (firedReminders.size > 500) firedReminders.clear();
}

function startReminderLoop() {
  if (reminderTimer) clearInterval(reminderTimer);
  reminderTimer = setInterval(scanReminders, REMINDER_SCAN_MS);
  scanReminders();
}

/* ---------------- 托盘图标：运行时生成 PNG，零依赖 ---------------- */

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, body, crc]);
}

/** 深海四象限罗盘徽章：小尺寸下优先保留轮廓、中心识别点和象限语义。 */
function makeQuadrantIcon(size = 32) {
  const colors = {
    sea: [47, 184, 176], ink: [16, 35, 49], paper: [245, 241, 232],
    q1: [232, 117, 101], q2: [85, 167, 217], q3: [228, 178, 83], q4: [135, 151, 165],
  };
  const scale = size / 512;
  const rowLen = size * 4 + 1;
  const raw = Buffer.alloc(rowLen * size);
  const outer = 62 * scale;
  const inner = 100 * scale;
  const gap = Math.max(0.8, 13 * scale);
  const center = size / 2;
  const radius = 70 * scale;
  const setPixel = (p, c, a) => { raw[p++] = c[0]; raw[p++] = c[1]; raw[p++] = c[2]; raw[p++] = a; };
  const roundedDistance = (x, y, left, top, right, bottom, r) => {
    const dx = Math.max(left - x, 0, x - right);
    const dy = Math.max(top - y, 0, y - bottom);
    if (dx === 0 && dy === 0) return -Math.min(x - left, right - x, y - top, bottom - y);
    return Math.hypot(dx, dy) - r;
  };
  let p = 0;
  for (let y = 0; y < size; y++) {
    raw[p++] = 0;
    for (let x = 0; x < size; x++) {
      const edge = roundedDistance(x + 0.5, y + 0.5, outer, outer, size - outer - 1, size - outer - 1, radius);
      const edgeAlpha = edge > 1 ? 0 : edge > 0 ? Math.round(255 * (1 - edge)) : 255;
      if (!edgeAlpha) { setPixel(p, colors.ink, 0); p += 4; continue; }
      let color = colors.ink;
      let alpha = edgeAlpha;
      const inPanel = x >= inner && x < size - inner && y >= inner && y < size - inner;
      const inGap = Math.abs(x - center) < gap || Math.abs(y - center) < gap;
      if (inPanel && !inGap) {
        if (y < center && x < center) color = colors.q1;
        else if (y < center) color = colors.q2;
        else if (x < center) color = colors.q3;
        else color = colors.q4;
      }
      const dx = Math.abs(x + 0.5 - center);
      const dy = Math.abs(y + 0.5 - center);
      const arm = 22 * scale;
      const tip = 34 * scale;
      if ((dx < arm && dy < tip) || (dy < arm && dx < tip)) { color = colors.paper; alpha = edgeAlpha; }
      setPixel(p, color, alpha); p += 4;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return nativeImage.createFromBuffer(png);
}

/* ---------------- 开机自启（与系统实际状态双向同步） ---------------- */

// 开发模式下显式带上应用目录，避免登录启动时工作目录不对
const LAUNCH_ARGS = app.isPackaged ? [] : [path.resolve(__dirname)];

function getAutoLaunch() {
  return app.getLoginItemSettings({ path: process.execPath, args: LAUNCH_ARGS }).openAtLogin;
}

function setAutoLaunch(flag) {
  app.setLoginItemSettings({ openAtLogin: !!flag, path: process.execPath, args: LAUNCH_ARGS });
}

/* ---------------- 主窗口 ---------------- */

function sanitizeBounds(b) {
  if (!b || typeof b !== 'object') b = {};
  const width = Math.max(WIN_MIN.width, Math.min(1600, Math.round(Number(b.width) || WIN_DEFAULT.width)));
  const height = Math.max(WIN_MIN.height, Math.min(2000, Math.round(Number(b.height) || WIN_DEFAULT.height)));
  const x = Number.isFinite(Number(b.x)) ? Math.round(b.x) : null;
  const y = Number.isFinite(Number(b.y)) ? Math.round(b.y) : null;
  if (x === null || y === null) return { width, height };
  // 保存的位置落在任何显示器工作区外（如拔掉外接屏）时放弃坐标
  const ok = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return x + width > a.x + 60 && x < a.x + a.width - 60 &&
           y + height > a.y + 40 && y < a.y + a.height - 40;
  });
  return ok ? { width, height, x, y } : { width, height };
}

function createWindow() {
  const bounds = sanitizeBounds(config.windowBounds);
  win = new BrowserWindow({
    ...bounds,
    title: APP_NAME,
    frame: false,
    transparent: true,
    resizable: true,
    alwaysOnTop: config.alwaysOnTop !== false,
    skipTaskbar: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.setAlwaysOnTop(config.alwaysOnTop !== false, 'floating');
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => win.show());

  const persistBounds = debounce(() => {
    if (win && !win.isDestroyed()) {
      config.windowBounds = win.getBounds();
      saveConfig();
    }
  }, 400);
  win.on('move', persistBounds);
  win.on('resize', persistBounds);

  // 关闭 = 隐藏到托盘；真正退出走托盘菜单
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });

  // 置顶状态被系统或其他途径改变时，同步配置与渲染层
  win.on('always-on-top-changed', (_e, flag) => {
    config.alwaysOnTop = flag;
    saveConfig();
    if (win && !win.isDestroyed()) win.webContents.send('app:always-on-top-changed', flag);
  });
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  win.show();
  win.focus();
}

function toggleWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible()) win.hide();
  else showWindow();
}

function setAlwaysOnTop(flag) {
  if (!win || win.isDestroyed()) return;
  win.setAlwaysOnTop(!!flag, 'floating');
}

/* ---------------- 托盘菜单窗口（钉钉风自绘，替代原生菜单） ---------------- */

const MENU_SIZE = { width: 112, height: 218 };
const MENU_POS_EXTRA_Y = 15; // 右键定位计算完成后的强制下移量（px），让菜单更贴近任务栏
let menuWin = null;

function createMenuWindow() {
  menuWin = new BrowserWindow({
    width: MENU_SIZE.width,
    height: MENU_SIZE.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-menu.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  menuWin.setAlwaysOnTop(true, 'floating');
  menuWin.loadFile(path.join(__dirname, 'src', 'menu.html'));
  menuWin.webContents.once('did-finish-load', () => pushMenuState());
  // 失焦即收起（点击菜单外任何区域）
  menuWin.on('blur', () => {
    if (menuWin && !menuWin.isDestroyed()) menuWin.hide();
  });
}

function pushMenuState() {
  if (!menuWin || menuWin.isDestroyed()) return;
  menuWin.webContents.send('menu:state', {
    visible: !!(win && !win.isDestroyed() && win.isVisible()),
    topmost: !!(win && !win.isDestroyed() && win.isAlwaysOnTop()),
    autolaunch: getAutoLaunch(),
  });
}

/** 菜单左下角 = 鼠标右键点击位置（常规菜单定位），越界时钳制到工作区内 */
function showTrayMenu() {
  if (!menuWin || menuWin.isDestroyed() || !tray) return;
  pushMenuState();
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const wa = display.workArea;
  const sa = display.bounds; // 屏幕物理边界（含任务栏区域）
  let x = Math.round(cursor.x); // 左缘 = 鼠标位置
  // 下缘 = 右键点击点 + 强加项（允许压住任务栏，直达图标）
  let y = Math.round(cursor.y - MENU_SIZE.height + MENU_POS_EXTRA_Y);
  if (x + MENU_SIZE.width > wa.x + wa.width - 4) x = Math.round(wa.x + wa.width - MENU_SIZE.width - 4);
  if (y < wa.y + 4) y = Math.round(cursor.y + 4); // 上方放不下时改为向下展开
  // 兜底只用屏幕边界钳制（不用工作区，否则会被顶回任务栏上方）
  y = Math.min(y, Math.round(sa.y + sa.height - MENU_SIZE.height));
  menuWin.setPosition(x, y, false);
  menuWin.show();
  menuWin.focus();
}

function handleMenuAction(action) {
  switch (action) {
    case 'toggle-visibility':
      toggleWindow();
      break;
    case 'toggle-topmost':
      setAlwaysOnTop(!(win && win.isAlwaysOnTop()));
      break;
    case 'toggle-autolaunch':
      setAutoLaunch(!getAutoLaunch());
      break;
    case 'export':
      exportFromTray();
      break;
    case 'import':
      importFromTray();
      break;
    case 'about':
      shell.openExternal('https://lxhhj.bond');
      break;
    case 'quit':
      quitting = true;
      app.quit();
      break;
  }
}

function createTray() {
  tray = new Tray(makeQuadrantIcon(32));
  tray.setToolTip(APP_NAME);
  // 不用 setContextMenu：左键单击切换显示/隐藏，右键弹自绘菜单
  tray.on('click', () => toggleWindow());
  tray.on('right-click', () => showTrayMenu());
}

/* ---------------- 导出 ---------------- */

async function exportTasks(tasks) {
  if (!win || win.isDestroyed()) return { ok: false, canceled: true };
  const data = Array.isArray(tasks) ? tasks : sanitizeTasks(readJSON(dataFile(), { tasks: [] }).tasks);
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const res = await dialog.showSaveDialog(win, {
    title: '导出任务数据',
    defaultPath: path.join(app.getPath('documents'), `${APP_NAME}_${stamp}.json`),
    filters: [{ name: 'JSON 文件', extensions: ['json'] }],
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };
  writeJSON(res.filePath, {
    app: APP_NAME,
    exportedAt: new Date().toISOString(),
    count: data.length,
    tasks: data,
  });
  return { ok: true, filePath: res.filePath, count: data.length };
}

async function exportFromTray() {
  const r = await exportTasks();
  if (r.ok && win && !win.isDestroyed()) {
    dialog.showMessageBox(win, {
      type: 'info',
      title: '导出成功',
      message: `已导出 ${r.count} 条任务到：\n${r.filePath}`,
      buttons: ['确定'],
    });
  }
}

/* ---------------- 导入（托盘触发，导入前自动备份） ---------------- */

async function importFromTray() {
  if (!win || win.isDestroyed()) return;
  const res = await dialog.showOpenDialog(win, {
    title: '导入任务数据',
    filters: [{ name: 'JSON 文件', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths[0]) return;

  let imported;
  try {
    const raw = readJSON(res.filePaths[0], null);
    const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.tasks) ? raw.tasks : null;
    if (!list) throw new Error('文件格式不正确，需要 {tasks:[...]} 或任务数组');
    imported = sanitizeTasks(list);
  } catch (err) {
    dialog.showMessageBox(win, { type: 'error', title: '导入失败', message: String(err.message || err), buttons: ['确定'] });
    return;
  }
  if (!imported.length) {
    dialog.showMessageBox(win, { type: 'warning', title: '导入', message: '文件中没有可导入的任务。', buttons: ['确定'] });
    return;
  }

  const box = await dialog.showMessageBox(win, {
    type: 'question',
    title: '导入任务数据',
    message: `将导入 ${imported.length} 条任务`,
    detail: '合并：保留现有任务，追加导入的任务。\n覆盖：清空现有任务，仅保留导入的任务。\n导入前会自动备份当前数据。',
    buttons: ['合并', '覆盖当前', '取消'],
    defaultId: 0,
    cancelId: 2,
  });
  if (box.response === 2) return;

  backupTasks('pre-import');
  let merged;
  if (box.response === 0) {
    const existing = sanitizeTasks(readJSON(dataFile(), { tasks: [] }).tasks);
    const ids = new Set(existing.map((t) => t.id));
    const added = imported.map((t) => {
      if (!ids.has(t.id)) {
        ids.add(t.id);
        return t;
      }
      return { ...t, id: `t-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` };
    });
    merged = [...existing, ...added];
  } else {
    merged = imported;
  }
  writeJSON(dataFile(), { tasks: merged });
  tasksCache = merged;
  if (win && !win.isDestroyed()) win.webContents.send('tasks:updated', merged);
  dialog.showMessageBox(win, { type: 'info', title: '导入成功', message: `已导入 ${imported.length} 条任务`, buttons: ['确定'] });
}

/* ---------------- IPC ---------------- */

function registerIpc() {
  ipcMain.handle('tasks:load', () => {
    const tasks = sanitizeTasks(readJSON(dataFile(), { tasks: [] }).tasks);
    tasksCache = tasks;
    return tasks;
  });

  ipcMain.handle('tasks:save', (_e, tasks) => {
    tasksCache = sanitizeTasks(tasks);
    writeJSON(dataFile(), { tasks: tasksCache });
    return true;
  });

  ipcMain.handle('app:get-state', () => ({
    alwaysOnTop: !!(win && win.isAlwaysOnTop()),
    openAtLogin: getAutoLaunch(),
  }));

  ipcMain.handle('app:toggle-always-on-top', () => {
    setAlwaysOnTop(!(win && win.isAlwaysOnTop()));
    return win.isAlwaysOnTop();
  });

  ipcMain.handle('window:hide', () => {
    if (win && !win.isDestroyed()) win.hide();
    return true;
  });

  ipcMain.handle('window:get-bounds', () => (win && !win.isDestroyed() ? win.getBounds() : { ...WIN_DEFAULT }));

  // 右下角手柄拖拽缩放（透明无边框窗口的原生边缘缩放不可靠）
  ipcMain.on('window:resize', (_e, w, h) => {
    if (!win || win.isDestroyed()) return;
    const width = Math.max(WIN_MIN.width, Math.min(1600, Math.round(Number(w) || WIN_MIN.width)));
    const height = Math.max(WIN_MIN.height, Math.min(2000, Math.round(Number(h) || WIN_MIN.height)));
    win.setSize(width, height);
  });

  ipcMain.handle('app:export', (_e, tasks) => exportTasks(tasks));
  ipcMain.on('app:import', () => importFromTray());

  // 托盘自绘菜单
  ipcMain.on('menu:action', (_e, action) => {
    if (menuWin && !menuWin.isDestroyed()) menuWin.hide();
    handleMenuAction(String(action));
  });
  ipcMain.on('menu:hide', () => {
    if (menuWin && !menuWin.isDestroyed()) menuWin.hide();
  });
}

/* ---------------- 启动 ---------------- */

// 绿色单文件版（portable）：数据跟随 exe 所在目录的 Data/，U盘拷走即带走全部数据
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
if (portableDir) app.setPath('userData', path.join(portableDir, 'Data'));

// 旧版「柳晓任务夹」数据目录迁移：新目录还没有数据时整体搬过来（含备份）
(function migrateLegacyData() {
  try {
    const newDir = app.getPath('userData');
    // 历史命名链：柳晓任务夹 → CoralQ·任务夹 → TaskCoral · 任务夹（当前）
    const legacyDirs = ['CoralQ·任务夹', '柳晓任务夹'].map((n) => path.join(app.getPath('appData'), n));
    const legacyDir = legacyDirs.find(
      (d) => path.resolve(d) !== path.resolve(newDir) && fs.existsSync(path.join(d, 'tasks.json'))
    );
    if (!legacyDir) return;
    if (fs.existsSync(path.join(newDir, 'tasks.json'))) return;
    fs.mkdirSync(newDir, { recursive: true });
    for (const f of ['tasks.json', 'config.json']) {
      const src = path.join(legacyDir, f);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(newDir, f));
    }
    const legacyBackups = path.join(legacyDir, 'backups');
    if (fs.existsSync(legacyBackups)) {
      fs.cpSync(legacyBackups, path.join(newDir, 'backups'), { recursive: true });
    }
    console.log(`[${APP_NAME}] 旧数据已迁移: ${legacyDir} → ${newDir}`);
  } catch (err) {
    console.error('旧数据迁移失败', err);
  }
})();

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  app.whenReady().then(() => {
    config = { windowBounds: null, alwaysOnTop: true, ...readJSON(configFile(), {}) };
    backupTasks('startup'); // 启动即备份一次旧数据
    tasksCache = sanitizeTasks(readJSON(dataFile(), { tasks: [] }).tasks);
    registerIpc();
    createWindow();
    createMenuWindow();
    createTray();
    startReminderLoop();
    console.log(`[${APP_NAME}] 已启动，数据目录: ${app.getPath('userData')}`);
  });

  app.on('before-quit', () => {
    quitting = true;
    if (reminderTimer) clearInterval(reminderTimer);
    if (win && !win.isDestroyed()) {
      config.windowBounds = win.getBounds();
      saveConfig();
    }
  });

  // 常驻托盘：窗口关闭/隐藏不退出
  app.on('window-all-closed', () => {});
}
