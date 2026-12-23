// Панель администратора: SPA без сборки, общается с admin-server.js.
// Разделы: #overview, #messages, #logs, #errors, #voices, #people.

const view = document.getElementById('view');
const ticker = document.getElementById('ticker');
const toastEl = document.getElementById('toast');
const clockEl = document.getElementById('clock');
const statusEl = document.getElementById('bot-status');
const statusText = document.getElementById('bot-status-text');
const updatedEl = document.getElementById('updated-at');
const errorBadge = document.getElementById('error-badge');
const autoRefreshEl = document.getElementById('auto-refresh');

const TABS = new Set(['overview', 'messages', 'logs', 'whisper', 'errors', 'voices', 'people', 'memes', 'control']);
const AUTO_KEY = 'discord-panel.auto-refresh';
const state = {
  refresh: null,
  autoTimer: null,
  loading: false,
  refreshQueued: false,
  routeSeq: 0,
};

// Автообновление включено по умолчанию и запоминается между открытиями:
// иначе после перезапуска панель молча стоит на старых данных.
try {
  autoRefreshEl.checked = localStorage.getItem(AUTO_KEY) !== '0';
} catch {
  autoRefreshEl.checked = true;
}

// ---------- Утилиты ----------

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function highlight(text, query) {
  const safe = escapeHtml(text);
  if (!query) return safe;
  const needle = query.toLowerCase();
  const lower = safe.toLowerCase();
  let out = '';
  let from = 0;
  while (true) {
    const at = lower.indexOf(needle, from);
    if (at < 0) break;
    out += safe.slice(from, at);
    out += `<mark>${safe.slice(at, at + needle.length)}</mark>`;
    from = at + needle.length;
    if (from >= safe.length) break;
  }
  return out + safe.slice(from);
}

function plural(n, one, few, many) {
  const value = Math.abs(Number(n) || 0);
  const mod10 = value % 10;
  const mod100 = value % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function fmtNumber(n) {
  return new Intl.NumberFormat('ru-RU').format(Number(n) || 0);
}

function fmtBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} Б`;
  const units = ['КБ', 'МБ', 'ГБ'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`;
}

function parseTs(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? new Date(value) : null;
  }
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? new Date(time) : null;
}

function fmtDate(value) {
  const date = parseTs(value);
  if (!date) return '—';
  return date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function fmtTime(value) {
  const date = parseTs(value);
  if (!date) return '—';
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function fmtDateTime(value) {
  const date = parseTs(value);
  if (!date) return '—';
  return `${date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' })} ${date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
}

function relative(value) {
  const date = parseTs(value);
  if (!date) return '—';
  const diff = Date.now() - date.getTime();
  const min = Math.round(diff / 60_000);
  if (min < 1) return 'только что';
  if (min < 60) return `${min} ${plural(min, 'минуту', 'минуты', 'минут')} назад`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} ${plural(hours, 'час', 'часа', 'часов')} назад`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} ${plural(days, 'день', 'дня', 'дней')} назад`;
  return fmtDate(value);
}

function initials(name) {
  const clean = String(name || '?').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function colorFor(name) {
  let hash = 0;
  const text = String(name || '?');
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  }
  const palette = ['#e8b567', '#96b98d', '#8aa9c4', '#df806e', '#c9a6d4', '#7fc3b8', '#d8b4a0', '#a9b86a'];
  return palette[hash % palette.length];
}

function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle('is-error', isError);
  toastEl.classList.add('is-visible');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toastEl.classList.remove('is-visible'), 3200);
}

async function api(path, params = {}) {
  const url = new URL(path, location.origin);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, value);
  }
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function skeleton(rows = 3) {
  return `<div class="loading">${Array.from({ length: rows }, () => '<div class="skeleton"></div>').join('')}<div class="skeleton short"></div></div>`;
}

function emptyState(title, text) {
  return `<div class="empty-state"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(text)}</p></div>`;
}

function pageHead(title, sub, actions = '') {
  return `
    <div class="page-head">
      <div>
        <h1 class="page-title">${escapeHtml(title)}</h1>
        ${sub ? `<p class="page-sub">${sub}</p>` : ''}
      </div>
      ${actions ? `<div class="page-actions">${actions}</div>` : ''}
    </div>`;
}

function pager(result, onPage) {
  const pages = Math.max(1, Number(result.pages) || 1);
  const current = Math.min(Math.max(Number(result.page) || 1, 1), pages);
  const windowSize = 5;
  let start = Math.max(1, current - Math.floor(windowSize / 2));
  const end = Math.min(pages, start + windowSize - 1);
  start = Math.max(1, end - windowSize + 1);

  const buttons = [];
  for (let page = start; page <= end; page += 1) {
    buttons.push(`<button class="page-btn" data-page="${page}" ${page === current ? 'aria-current="page"' : ''}>${page}</button>`);
  }

  return `
    <div class="pager" data-pages="${pages}">
      <div class="pager-total">Всего <b>${fmtNumber(result.total)}</b> · страница <b>${current}</b> из <b>${pages}</b></div>
      <div class="pager-pages">
        <button class="page-btn" data-page="${current - 1}" ${current <= 1 ? 'disabled' : ''}>←</button>
        ${buttons.join('')}
        <button class="page-btn" data-page="${current + 1}" ${current >= pages ? 'disabled' : ''}>→</button>
      </div>
    </div>`;
}

function bindPager(root, handler) {
  root.querySelectorAll('[data-page]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.disabled) return;
      handler(Number(button.dataset.page));
    });
  });
}

function debounce(fn, wait = 380) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

// ---------- Шапка ----------

async function refreshHealth() {
  try {
    const health = await api('/api/health');
    const alive = health.bot?.alive;
    statusEl.className = `status ${alive ? 'status-online' : 'status-offline'}`;
    statusText.textContent = alive ? `бот работает · ${health.bot.pid}` : 'бот остановлен';
    statusEl.title = alive ? 'Процесс бота отвечает' : 'PID-файл не найден или процесс завершён';
  } catch {
    statusEl.className = 'status status-offline';
    statusText.textContent = 'сервер панели недоступен';
  }
}

function tickClock() {
  clockEl.textContent = new Date().toLocaleTimeString('ru-RU');
}

// ---------- Обзор ----------

async function renderOverview(silent = false, seq = state.routeSeq) {
  if (!silent) view.innerHTML = skeleton(4);
  const data = await api('/api/overview');
  if (seq !== state.routeSeq) return;

  const history = data.history;
  const logs = data.logs;
  const memoryData = data.memory;
  const bot = data.bot;
  const aiReply = data.aiReply || null;
  let controlAi = null;
  try { controlAi = (await api('/api/control')).ai; } catch { controlAi = null; }
  if (seq !== state.routeSeq) return;
  const aiNext = controlAi && !controlAi.anyAvailable
    ? (controlAi.providers || []).filter((p) => !p.available).sort((a, b) => a.remainingSec - b.remainingSec)[0]
    : null;
  const maxActivity = Math.max(1, ...data.activity.map((d) => d.count));
  const maxAuthor = Math.max(1, ...data.authors.map((a) => a.messages));

  view.innerHTML = `
    ${pageHead('Обзор', 'Состояние бота, архива и памяти на этом ПК.')}
    <div class="overview-grid">
      <div class="panel">
        <div class="panel-head">
          <h2 class="panel-title">Бот</h2>
          <span class="panel-note">PID ${escapeHtml(bot.pid ?? '—')}</span>
        </div>
        <div class="status-list">
          <div class="status-row"><span class="status-key">Процесс</span><span class="status-value ${bot.alive ? 'is-good' : 'is-bad'}">${bot.alive ? 'работает' : 'не запущен'}</span></div>
          <div class="status-row"><span class="status-key">Лог бота</span><span class="status-value">${bot.log?.exists ? `${fmtBytes(bot.log.size)} · ${relative(bot.log.mtime)}` : 'нет файла'}</span></div>
          <div class="status-row"><span class="status-key">Живой архив</span><span class="status-value">${history.live?.exists ? `${fmtNumber(history.liveRows)} записей · ${fmtBytes(history.live.size)}` : 'нет файла'}</span></div>
          <div class="status-row"><span class="status-key">История</span><span class="status-value">${history.export?.exists ? `${fmtNumber(history.exportRows)} в выгрузке · ${fmtBytes(history.export.size)}` : 'нет выгрузки'}</span></div>
          <div class="status-row"><span class="status-key">Память AI</span><span class="status-value">${memoryData.savedAt ? `${memoryData.chat} сообщ. · ${memoryData.voice} голос. · ${relative(memoryData.savedAt)}` : 'пусто'}</span></div>
          <div class="status-row"><span class="status-key">Лимит ИИ</span><span class="status-value ${controlAi && controlAi.anyAvailable ? 'is-good' : controlAi ? 'is-bad' : ''}">${controlAi ? (controlAi.anyAvailable ? 'доступен' : `пауза ${fmtRemaining(aiNext?.remainingSec || 0)}`) : '—'}</span></div>
          <div class="status-row"><span class="status-key">Модель ответа</span><span class="status-value mono" title="${escapeHtml(aiReply ? `${fmtDateTime(aiReply.ts)} · ${aiReply.provider}` : 'Пока нет ответов ИИ')}">${aiReply ? `${escapeHtml(aiReply.model)} · ${escapeHtml(aiReply.provider)}` : '—'}</span></div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <h2 class="panel-title">Архив</h2>
          <span class="panel-note">${history.export ? 'выгрузка + живой' : 'только живой'}</span>
        </div>
        <div class="status-list">
          <div class="status-row"><span class="status-key">Сообщений всего</span><span class="status-value is-good">${fmtNumber(history.messages)}</span></div>
          <div class="status-row"><span class="status-key">Первое</span><span class="status-value">${fmtDateTime(history.firstTs)}</span></div>
          <div class="status-row"><span class="status-key">Последнее</span><span class="status-value">${fmtDateTime(history.lastTs)}</span></div>
          <div class="status-row"><span class="status-key">Людей в истории</span><span class="status-value">${fmtNumber(data.authorCount)}</span></div>
          <div class="status-row"><span class="status-key">Профилей</span><span class="status-value">${fmtNumber(data.people.count)} · ${escapeHtml(data.people.updatedAt || '—')}</span></div>
        </div>
      </div>

      <div class="panel span-2">
        <div class="panel-head">
          <h2 class="panel-title">Активность за две недели</h2>
          <span class="panel-note">${fmtNumber(data.activity.reduce((sum, d) => sum + d.count, 0))} сообщений · ${fmtNumber(history.messages)} в архиве</span>
        </div>
        <div class="chart-wrap">
          <div class="chart" role="img" aria-label="Сообщения по дням">
            ${data.activity.map((day) => `
              <div class="bar-col" title="${escapeHtml(day.date)}: ${day.count}">
                <div class="bar" style="height:${Math.max(2, Math.round((day.count / maxActivity) * 100))}%"></div>
                <div class="bar-label">${escapeHtml(day.date.slice(5))}</div>
              </div>`).join('')}
          </div>
          <div class="chart-foot"><span>${fmtDate(data.activity[0]?.date)}</span><span>сегодня</span></div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <h2 class="panel-title">Кто пишет</h2>
          <a class="panel-note" href="#people">все люди →</a>
        </div>
        ${data.authors.map((author) => `
          <div class="author-row">
            <span class="author-name" title="${escapeHtml(author.username)}">${escapeHtml(author.nicks[0] || author.username)}</span>
            <span class="author-bar"><i style="width:${Math.round((author.messages / maxAuthor) * 100)}%"></i></span>
            <span class="author-count">${fmtNumber(author.messages)}</span>
          </div>`).join('')}
      </div>

      <div class="panel">
        <div class="panel-head">
          <h2 class="panel-title">Последние сообщения</h2>
          <a class="panel-note" href="#messages">все →</a>
        </div>
        <div class="recent-list">
          ${data.recent.map((msg) => `
            <div class="recent-item">
              <span class="recent-time">${escapeHtml(fmtDateTime(msg.ts))}</span>
              <span class="recent-body">
                <span class="recent-author">${escapeHtml(msg.author.nick || msg.author.name)}</span>
                <span class="recent-text">${escapeHtml(msg.content || msg.transcript || '— вложение —')}</span>
              </span>
            </div>`).join('')}
        </div>
      </div>

      <div class="panel span-2">
        <div class="panel-head">
          <h2 class="panel-title">Ошибки и предупреждения</h2>
          <span class="panel-note"><a href="#errors">ошибок: ${fmtNumber(logs.errors)}</a> · предупреждений: ${fmtNumber(logs.warns)} · за ${fmtNumber(logs.windowMin || 5)} мин</span>
        </div>
        ${data.errors.length ? `<div class="error-list">${data.errors.map((entry) => `
          <div class="error-item">
            <div class="error-time">${escapeHtml(entry.ts)}</div>
            <div class="error-text">${escapeHtml(entry.text)}</div>
          </div>`).join('')}</div>` : emptyState('Ошибок нет', 'В логе не нашлось строк с ошибками.')}
      </div>
    </div>`;

  ticker.innerHTML = [
    `<span class="ticker-item">бот <b>${bot.alive ? 'онлайн' : 'офлайн'}</b></span>`,
    `<span class="ticker-item">сообщений <b>${fmtNumber(history.messages)}</b></span>`,
    `<span class="ticker-item">людей <b>${fmtNumber(data.people.count)}</b></span>`,
    `<span class="ticker-item">память <b>${memoryData.chat}</b> сообщ.</span>`,
    logs.errors
      ? `<span class="ticker-item is-error">ошибок <b>${fmtNumber(logs.errors)}</b></span>`
      : '<span class="ticker-item">ошибок <b>0</b></span>',
    `<span class="ticker-item">лог за ${fmtNumber(logs.windowMin || 5)} мин <b>${fmtNumber(logs.total)}</b></span>`,
    controlAi
      ? `<span class="ticker-item${controlAi.anyAvailable ? '' : ' is-error'}">ИИ <b>${controlAi.anyAvailable ? 'доступен' : `пауза ${fmtRemaining(aiNext?.remainingSec || 0)}`}</b></span>`
      : '<span class="ticker-item">ИИ <b>—</b></span>',
    aiReply
      ? `<span class="ticker-item">модель <b>${escapeHtml(aiReply.model)}</b></span>`
      : '<span class="ticker-item">модель <b>—</b></span>',
  ].join('');

  errorBadge.hidden = !logs.errors;
  errorBadge.textContent = logs.errors;
  updatedEl.textContent = `обновлено ${fmtTime(data.generatedAt)}`;
  state.refresh = () => renderOverview(true);
}

// ---------- Сообщения ----------

const filters = {
  q: '',
  author: '',
  from: '',
  to: '',
  order: 'desc',
  kind: 'all',
  pageSize: '50',
};

const MESSAGE_KINDS = [
  ['all', 'Все сообщения'],
  ['image', 'Изображения'],
  ['gif', 'Гифки'],
  ['text', 'Только текст'],
];

async function renderMessages(seq = state.routeSeq) {
  const page = Number(state.messagesPage) || 1;
  view.innerHTML = `
    ${pageHead('Сообщения', 'Вся история чата: текст, вложения, реакции и расшифровки голосовых.')}
    <div class="kind-tabs" id="msg-kinds" role="group" aria-label="Что показывать">
      ${MESSAGE_KINDS.map(([value, label]) => `<button type="button" class="kind-tab ${filters.kind === value ? 'is-active' : ''}" data-kind="${value}">${label}</button>`).join('')}
    </div>
    <form class="toolbar" id="msg-form">
      <label class="field field-search">
        <span class="field-label">Поиск по тексту и автору</span>
        <input class="input" name="q" type="search" placeholder="например: дота" value="${escapeHtml(filters.q)}" autocomplete="off">
      </label>
      <label class="field">
        <span class="field-label">Автор</span>
        <select class="select" name="author"><option value="">все</option></select>
      </label>
      <label class="field">
        <span class="field-label">С даты</span>
        <input class="input" name="from" type="date" value="${escapeHtml(filters.from)}">
      </label>
      <label class="field">
        <span class="field-label">По дату</span>
        <input class="input" name="to" type="date" value="${escapeHtml(filters.to)}">
      </label>
      <label class="field">
        <span class="field-label">Порядок</span>
        <select class="select" name="order">
          <option value="desc" ${filters.order === 'desc' ? 'selected' : ''}>сначала новые</option>
          <option value="asc" ${filters.order === 'asc' ? 'selected' : ''}>сначала старые</option>
        </select>
      </label>
      <label class="field">
        <span class="field-label">На странице</span>
        <select class="select" name="pageSize">
          ${[25, 50, 100, 200].map((size) => `<option value="${size}" ${Number(filters.pageSize) === size ? 'selected' : ''}>${size}</option>`).join('')}
        </select>
      </label>
      <div class="field toolbar-actions">
        <span class="field-label">&nbsp;</span>
        <button class="btn btn-primary" type="submit">Найти</button>
      </div>
    </form>
    <div id="msg-result">${skeleton(5)}</div>`;

  const form = document.getElementById('msg-form');
  const result = document.getElementById('msg-result');
  const kinds = document.getElementById('msg-kinds');

  kinds.addEventListener('click', (event) => {
    const button = event.target.closest('.kind-tab');
    if (!button) return;
    filters.kind = button.dataset.kind;
    kinds.querySelectorAll('.kind-tab').forEach((node) => node.classList.toggle('is-active', node === button));
    state.messagesPage = 1;
    loadMessages(1);
  });

  // Один делегированный обработчик: работает и для новых сообщений,
  // которые автообновление вставляет без перерисовки страницы.
  result.addEventListener('click', (event) => {
    const node = event.target.closest('.msg-author');
    if (!node) return;
    const form = document.getElementById('msg-form');
    if (!form) return;
    form.author.value = node.dataset.author || '';
    syncMessageFilters(form);
    state.messagesPage = 1;
    loadMessages(1);
  });

  form.q.addEventListener('input', debounce(() => {
    filters.q = form.q.value.trim();
    state.messagesPage = 1;
    loadMessages(1);
  }, 420));

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    syncMessageFilters(form);
    state.messagesPage = 1;
    loadMessages(1);
  });

  form.author.addEventListener('change', () => { syncMessageFilters(form); state.messagesPage = 1; loadMessages(1); });
  form.order.addEventListener('change', () => { syncMessageFilters(form); state.messagesPage = 1; loadMessages(1); });
  form.pageSize.addEventListener('change', () => { syncMessageFilters(form); state.messagesPage = 1; loadMessages(1); });
  form.from.addEventListener('change', () => { syncMessageFilters(form); state.messagesPage = 1; loadMessages(1); });
  form.to.addEventListener('change', () => { syncMessageFilters(form); state.messagesPage = 1; loadMessages(1); });

  try {
    const authors = await api('/api/authors');
    if (seq !== state.routeSeq || !result.isConnected) return;
    const select = form.author;
    const sorted = [...authors.authors].sort((a, b) => b.messages - a.messages);
    select.innerHTML = '<option value="">все</option>' + sorted.map((author) => {
      const label = author.nicks[0] ? `${author.nicks[0]} · ${author.username}` : author.username;
      return `<option value="${escapeHtml(author.username)}" ${filters.author === author.username ? 'selected' : ''}>${escapeHtml(label)} (${fmtNumber(author.messages)})</option>`;
    }).join('');
  } catch {
    // список авторов не критичен
  }
  if (seq !== state.routeSeq || !result.isConnected) return;

  await loadMessages(page, { seq });
  if (seq !== state.routeSeq || !result.isConnected) return;
  state.refresh = () => {
    // На первой странице «сначала новые» обновляем ленту точечно,
    // на остальных страницах автообновление не дёргает читаемую страницу.
    if ((state.messagesPage || 1) === 1 && filters.order === 'desc') {
      loadMessages(1, { silent: true });
    }
  };
}

function syncMessageFilters(form) {
  filters.q = form.q.value.trim();
  filters.author = form.author.value;
  filters.from = form.from.value;
  filters.to = form.to.value;
  filters.order = form.order.value;
  filters.pageSize = form.pageSize.value;
}

function msgSignature(msg) {
  return [
    msg.editedTs || '',
    msg.deleted ? 1 : 0,
    msg.deletedTs || '',
    msg.editedTs || '',
    (msg.history || []).length,
    String(msg.content || '').length,
    String(msg.transcript || '').length,
    (msg.attachments || []).length,
    (msg.reactions || []).length,
  ].join('|');
}

function setResultTotal(result, total) {
  const found = result.querySelector('.result-meta b');
  if (found) found.textContent = fmtNumber(total);
  const pagerTotal = result.querySelector('.pager-total b');
  if (pagerTotal) pagerTotal.textContent = fmtNumber(total);
}

// Тихий режим автообновления: страница не перерисовывается,
// новые сообщения вставляются сверху, изменённые и удалённые — обновляются на месте.
function mergeMessages(result, data, query) {
  const feed = result.querySelector('.feed');
  if (!feed) return false;

  const byId = new Map(data.items.map((msg) => [msg.id, msg]));
  const existing = new Map([...feed.querySelectorAll('.message')].map((node) => [node.dataset.id, node]));

  // Изменённые и удалённые сообщения обновляем точечно.
  for (const [id, node] of existing) {
    const fresh = byId.get(id);
    if (fresh && node.dataset.sig !== msgSignature(fresh)) {
      node.outerHTML = messageHtml(fresh, query);
    }
  }

  const freshItems = data.items.filter((msg) => !existing.has(msg.id));
  setResultTotal(result, data.total);
  if (!freshItems.length) return true;

  const beforeHeight = document.documentElement.scrollHeight;
  const html = freshItems.slice().reverse().map((msg) => messageHtml(msg, query)).join('');
  feed.insertAdjacentHTML('afterbegin', html);

  const inserted = new Set(freshItems.map((msg) => msg.id));
  feed.querySelectorAll('.message').forEach((node) => {
    if (inserted.has(node.dataset.id)) node.classList.add('is-fresh');
  });

  // Если пользователь читает ниже, компенсируем сдвиг — текст не «прыгает».
  if (window.scrollY > 140) {
    const afterHeight = document.documentElement.scrollHeight;
    window.scrollBy(0, afterHeight - beforeHeight);
  }

  const found = result.querySelector('.result-meta span');
  if (found) {
    found.innerHTML = `Найдено <b>${fmtNumber(data.total)}</b> ${plural(data.total, 'сообщение', 'сообщения', 'сообщений')}`;
  }
  return true;
}

async function loadMessages(page, { silent = false, seq = state.routeSeq } = {}) {
  const result = document.getElementById('msg-result');
  if (!result) return;
  const canMerge = silent
    && filters.order === 'desc'
    && Number(page) === 1
    && Boolean(result.querySelector('.feed'));
  if (!canMerge) result.innerHTML = skeleton(5);
  try {
    const data = await api('/api/messages', { ...filters, page, pageSize: filters.pageSize });
    if (seq !== state.routeSeq || !result.isConnected) return;
    state.messagesPage = data.page;

    if (canMerge && mergeMessages(result, data, filters.q)) {
      updatedEl.textContent = `обновлено ${fmtTime(new Date().toISOString())}`;
      return;
    }

    if (!data.items.length) {
      result.innerHTML = emptyState('Ничего не найдено', 'Попробуй изменить запрос, автора, тип или диапазон дат.');
      return;
    }

    const query = filters.q;
    result.innerHTML = `
      <div class="result-meta">
        <span>Найдено <b>${fmtNumber(data.total)}</b> ${plural(data.total, 'сообщение', 'сообщения', 'сообщений')}</span>
        <span class="mono">${escapeHtml(filters.author || 'все авторы')}${filters.from ? ` · с ${escapeHtml(filters.from)}` : ''}${filters.to ? ` · по ${escapeHtml(filters.to)}` : ''}</span>
      </div>
      <div class="feed">
        ${data.items.map((msg) => messageHtml(msg, query)).join('')}
      </div>
      ${pager(data, (next) => loadMessages(next))}`;

    bindPager(result, (next) => loadMessages(next));

    updatedEl.textContent = `обновлено ${fmtTime(new Date().toISOString())}`;
  } catch (error) {
    if (!silent && seq === state.routeSeq && result.isConnected) {
      result.innerHTML = emptyState('Не удалось загрузить', error.message);
      toast(error.message, true);
    }
  }
}

function mediaHtml(file) {
  const kind = file.kind || (/^image\//.test(String(file.contentType || '')) ? 'image' : null);
  if (!kind || !file.url) return '';
  const name = file.name || (kind === 'gif' ? 'гифка' : 'изображение');
  return `
    <a class="media" href="${escapeHtml(file.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(name)}">
      <img class="media-img" src="${escapeHtml(file.url)}" alt="${escapeHtml(name)}" data-name="${escapeHtml(name)}" loading="lazy" decoding="async">
      <span class="media-tag">${kind === 'gif' ? 'gif' : 'изображение'}</span>
    </a>`;
}

function editHistoryHtml(msg, query) {
  const history = msg.history || [];
  if (!history.length) return '';
  return `
    <div class="edit-history">
      <span class="edit-history-label">до изменения</span>
      ${history.map((item) => `
        <div class="edit-version">
          <span class="edit-version-stamp">${escapeHtml(fmtDateTime(item.ts))}</span>
          <span class="edit-version-text">${item.content ? highlight(item.content, query) : '<span class="msg-gone">без текста</span>'}</span>
        </div>`).join('')}
    </div>`;
}

function messageHtml(msg, query) {
  const author = msg.author || {};
  const name = author.nick || author.name || (msg.deleted ? 'удалённое сообщение' : 'неизвестный');
  const chips = [];
  const media = [];
  const audio = [];

  for (const file of msg.attachments || []) {
    const isVoice = String(file.contentType || '').startsWith('audio') || /\.(ogg|opus|mp3|m4a|wav)$/i.test(file.name || '');
    if (isVoice) {
      chips.push(`<span class="chip voice">голосовое · ${escapeHtml(file.name || file.contentType || 'без имени')}${file.size ? ` · ${fmtBytes(file.size)}` : ''}</span>`);
      if (!msg.transcript) chips.push('<span class="chip">без расшифровки</span>');
      if (file.url) audio.push(`<audio class="voice-audio" controls preload="none" src="${escapeHtml(file.url)}"></audio>`);
      continue;
    }
    const mediaItem = mediaHtml(file);
    if (mediaItem) { media.push(mediaItem); continue; }
    chips.push(`<span class="chip file">файл · ${escapeHtml(file.name || file.contentType || 'без имени')}${file.size ? ` · ${fmtBytes(file.size)}` : ''}</span>`);
  }

  for (const reaction of msg.reactions || []) {
    chips.push(`<span class="chip reaction">${escapeHtml(reaction.emoji || reaction.name || '?')} ${fmtNumber(reaction.count || 0)}</span>`);
  }

  if (msg.deleted) chips.push(`<span class="chip deleted">удалено ${escapeHtml(fmtDateTime(msg.deletedTs))}</span>`);
  if (msg.editedTs) chips.push(`<span class="chip edit">изменено ${escapeHtml(fmtDateTime(msg.editedTs))}</span>`);
  if (msg.replyTo) chips.push('<span class="chip">ответ на сообщение</span>');

  return `
    <article class="message${msg.deleted ? ' is-deleted' : ''}" data-id="${escapeHtml(msg.id)}" data-sig="${escapeHtml(msgSignature(msg))}">
      <div class="msg-time">
        <span class="date">${escapeHtml(fmtDate(msg.ts))}</span>
        <span>${escapeHtml(fmtTime(msg.ts))}</span>
      </div>
      <div class="avatar" style="--avatar:${colorFor(name)}" aria-hidden="true">${escapeHtml(initials(name))}</div>
      <div class="msg-body">
        <div class="msg-head">
          <span class="msg-author" data-author="${escapeHtml(author.username || author.name || author.id || '')}" title="Показать только этого автора">${escapeHtml(name)}</span>
          ${author.name && author.name !== name ? `<span class="msg-nick">@${escapeHtml(author.name)}</span>` : ''}
          <span class="msg-id">${escapeHtml(msg.id)}</span>
        </div>
        ${editHistoryHtml(msg, query)}
        ${msg.content ? `<div class="msg-text">${highlight(msg.content, query)}</div>` : (msg.deleted ? '<div class="msg-text msg-gone">сообщение удалено</div>' : '')}
        ${msg.transcript ? `<div class="transcript"><span class="transcript-label">расшифровка</span>${highlight(msg.transcript, query)}</div>` : ''}
        ${media.length ? `<div class="media-grid">${media.join('')}</div>` : ''}
        ${audio.length ? `<div class="audio-list">${audio.join('')}</div>` : ''}
        ${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}
      </div>
    </article>`;
}

// ---------- Логи и ошибки ----------

const logFilters = { level: 'all', q: '' };

function logKey(entry) {
  const text = String(entry?.text || '');
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${entry?.ts || ''}|${hash.toString(36)}`;
}

function logRowHtml(entry, query = '', fresh = false) {
  return `
          <div class="log-row is-${escapeHtml(entry.level)}${fresh ? ' is-fresh' : ''}" data-log-key="${escapeHtml(logKey(entry))}">
            <span class="log-time">${escapeHtml(entry.ts)}</span>
            <span class="log-level ${escapeHtml(entry.level)}">${escapeHtml(entry.level)}</span>
            <span class="log-text">${highlight(entry.text, query)}</span>
          </div>`;
}

// Тихий режим логов: старые строки не перерисовываются, новые въезжают сверху,
// выпавшие из окна 5 минут — убираются.
function mergeLogs(result, data, query) {
  const list = result.querySelector('.log-list');
  if (!list) return false;

  const existing = new Set([...list.querySelectorAll('.log-row')].map((node) => node.dataset.logKey));
  const incoming = data.items.map((entry) => ({ key: logKey(entry), entry }));
  const incomingKeys = new Set(incoming.map((item) => item.key));

  list.querySelectorAll('.log-row').forEach((node) => {
    if (!incomingKeys.has(node.dataset.logKey)) node.remove();
  });

  const fresh = incoming.filter((item) => !existing.has(item.key));
  if (fresh.length) {
    list.insertAdjacentHTML('afterbegin', fresh.map((item) => logRowHtml(item.entry, query, true)).join(''));
  }

  result.querySelectorAll('[data-count]').forEach((node) => {
    const value = data.counts?.[node.dataset.count];
    if (value !== undefined) node.textContent = fmtNumber(value);
  });

  const pagerHost = result.querySelector('.pager');
  if (pagerHost) {
    const pages = Math.max(1, Number(data.pages) || 1);
    if (Number(pagerHost.dataset.pages) === pages) {
      const values = [fmtNumber(data.total), String(Math.max(1, Number(data.page) || 1)), String(pages)];
      pagerHost.querySelectorAll('.pager-total b').forEach((node, index) => {
        if (values[index] !== undefined) node.textContent = values[index];
      });
    } else {
      pagerHost.outerHTML = pager(data, (next) => loadLogs(next));
      bindPager(result, (next) => loadLogs(next));
    }
  }

  return true;
}

async function renderLogs(onlyErrors = false, seq = state.routeSeq, whisperOnly = false) {
  if (whisperOnly) {
    logFilters.level = 'all';
    logFilters.q = '';
  } else if (onlyErrors) {
    logFilters.level = 'error';
    logFilters.q = '';
  } else {
    logFilters.level = 'all';
  }
  logFilters.source = whisperOnly ? 'whisper' : 'bot';
  const page = Number(state.logsPage) || 1;
  const title = whisperOnly ? 'Whisper' : onlyErrors ? 'Ошибки' : 'Логи';
  const description = whisperOnly
    ? 'Служебный вывод whisper-server: загрузка модели и обработка аудио. Остальные записи — во вкладке «Логи».'
    : onlyErrors
      ? 'Свежие ошибки и сбои за последние 5 минут. Полный лог — во вкладке «Логи».'
      : 'Свежие записи bot.log за последние 5 минут. Служебный вывод Whisper — во вкладке «Whisper».';

  view.innerHTML = `
    ${pageHead(title, description)}
    <form class="toolbar toolbar-narrow" id="log-form">
      <label class="field field-search">
        <span class="field-label">Поиск по логу</span>
        <input class="input" name="q" type="search" placeholder="текст или дата" value="${escapeHtml(logFilters.q)}" autocomplete="off">
      </label>
      <label class="field">
        <span class="field-label">Уровень</span>
        <select class="select" name="level">
          ${[['all', 'все'], ['error', 'ошибки'], ['warn', 'предупреждения'], ['info', 'информация']].map(([value, label]) => `<option value="${value}" ${logFilters.level === value ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
      </label>
      <div class="field">
        <span class="field-label">&nbsp;</span>
        <button class="btn btn-primary" type="submit">Показать</button>
      </div>
    </form>
    <div id="log-result">${skeleton(6)}</div>`;

  const form = document.getElementById('log-form');

  form.level.addEventListener('change', () => { logFilters.level = form.level.value; state.logsPage = 1; loadLogs(1); });
  form.q.addEventListener('input', debounce(() => {
    logFilters.q = form.q.value.trim();
    state.logsPage = 1;
    loadLogs(1);
  }, 420));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    logFilters.q = form.q.value.trim();
    logFilters.level = form.level.value;
    state.logsPage = 1;
    loadLogs(1);
  });

  await loadLogs(page, { seq });
  if (seq !== state.routeSeq) return;
  state.refresh = () => loadLogs(state.logsPage || 1, { silent: true });
}

async function loadLogs(page, { silent = false, seq = state.routeSeq } = {}) {
  const result = document.getElementById('log-result');
  if (!result) return;
  const canMerge = silent && Number(page) === 1 && Boolean(result.querySelector('.log-list'));
  if (!silent) result.innerHTML = skeleton(6);
  try {
    const data = await api('/api/logs', { ...logFilters, page, pageSize: 80 });
    if (seq !== state.routeSeq || !result.isConnected) return;
    state.logsPage = data.page;

    if (!data.items.length) {
      result.innerHTML = emptyState('Пусто', `За последние ${fmtNumber(data.minutes ?? 5)} мин строк по такому фильтру нет.`);
      return;
    }

    if (canMerge && mergeLogs(result, data, logFilters.q)) {
      updatedEl.textContent = `обновлено ${fmtTime(new Date().toISOString())}`;
      return;
    }

    result.innerHTML = `
      <div class="result-meta">
        <div class="count-chips">
          <span class="count-chip">всего <b data-count="all">${fmtNumber(data.counts.all)}</b></span>
          <span class="count-chip is-error">ошибки <b data-count="error">${fmtNumber(data.counts.error)}</b></span>
          <span class="count-chip">предупреждения <b data-count="warn">${fmtNumber(data.counts.warn)}</b></span>
          <span class="count-chip">информация <b data-count="info">${fmtNumber(data.counts.info)}</b></span>
        </div>
        <span class="mono">за ${fmtNumber(data.minutes ?? 5)} мин · bot.log</span>
      </div>
      <div class="log-list">
        ${data.items.map((entry) => logRowHtml(entry, logFilters.q)).join('')}
      </div>
      ${pager(data, (next) => loadLogs(next))}`;

    bindPager(result, (next) => loadLogs(next));
    updatedEl.textContent = `обновлено ${fmtTime(new Date().toISOString())}`;
  } catch (error) {
    if (!silent && seq === state.routeSeq && result.isConnected) {
      result.innerHTML = emptyState('Не удалось загрузить', error.message);
      toast(error.message, true);
    }
  }
}

// ---------- Голосовые ----------

const voiceFilters = { q: '' };

async function renderVoices(seq = state.routeSeq) {
  const page = Number(state.voicesPage) || 1;
  view.innerHTML = `
    ${pageHead('Голосовые', 'Расшифровки голосовых и плеер прямо в ленте. Нет текста — запусти npm run transcribe.')}
    <form class="toolbar toolbar-narrow" id="voice-form">
      <label class="field field-search">
        <span class="field-label">Поиск по расшифровке</span>
        <input class="input" name="q" type="search" placeholder="например: привет" value="${escapeHtml(voiceFilters.q)}" autocomplete="off">
      </label>
      <div class="field">
        <span class="field-label">&nbsp;</span>
        <button class="btn btn-primary" type="submit">Найти</button>
      </div>
    </form>
    <div id="voice-result">${skeleton(5)}</div>`;

  const form = document.getElementById('voice-form');
  const result = document.getElementById('voice-result');

  form.q.addEventListener('input', debounce(() => {
    voiceFilters.q = form.q.value.trim();
    state.voicesPage = 1;
    loadVoices(1);
  }, 420));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    voiceFilters.q = form.q.value.trim();
    state.voicesPage = 1;
    loadVoices(1);
  });

  await loadVoices(page, { seq });
  if (seq !== state.routeSeq) return;
  state.refresh = () => loadVoices(state.voicesPage || 1, { silent: true });
}

async function loadVoices(page, { silent = false, seq = state.routeSeq } = {}) {
  const result = document.getElementById('voice-result');
  if (!result) return;
  if (!silent) result.innerHTML = skeleton(5);
  try {
    const data = await api('/api/voices', { ...voiceFilters, page, pageSize: 50 });
    if (seq !== state.routeSeq || !result.isConnected) return;
    state.voicesPage = data.page;

    if (!data.items.length) {
      result.innerHTML = emptyState('Голосовых нет', 'Либо в архиве не встретилось аудио, либо запрос слишком узкий.');
      return;
    }

    result.innerHTML = `
      <div class="result-meta">
        <span>Найдено <b>${fmtNumber(data.total)}</b> ${plural(data.total, 'голосовое', 'голосовых', 'голосовых')}</span>
        <span class="mono">${data.stats ? `расшифровано ${fmtNumber(data.stats.transcribed)} из ${fmtNumber(data.stats.total)}` : 'сначала новые'}</span>
      </div>
      <div class="feed">${data.items.map((msg) => messageHtml(msg, voiceFilters.q)).join('')}</div>
      ${pager(data, (next) => loadVoices(next))}`;
    bindPager(result, (next) => loadVoices(next));
  } catch (error) {
    if (!silent && seq === state.routeSeq && result.isConnected) {
      result.innerHTML = emptyState('Не удалось загрузить', error.message);
      toast(error.message, true);
    }
  }
}

// ---------- Люди ----------

async function renderPeople(seq = state.routeSeq) {
  view.innerHTML = skeleton(3);
  const data = await api('/api/people');
  if (seq !== state.routeSeq) return;

  if (!data.people.length) {
    view.innerHTML = pageHead('Люди', 'Профили участников из participants.json.') + emptyState('Профилей нет', 'Запусти npm run profiles, чтобы собрать их из истории.');
    return;
  }

  view.innerHTML = `
    ${pageHead('Люди', `Профили из participants.json · обновлено ${escapeHtml(data.updatedAt || '—')} · ${fmtNumber(data.people.length)} человек.`)}
    <div class="people-grid">
      ${data.people.map((person, index) => personHtml(person, index)).join('')}
    </div>`;

  ticker.innerHTML = [
    `<span class="ticker-item">профилей <b>${fmtNumber(data.people.length)}</b></span>`,
    `<span class="ticker-item">канал <b>${escapeHtml(data.channel || '—')}</b></span>`,
    `<span class="ticker-item">обновлено <b>${escapeHtml(data.updatedAt || '—')}</b></span>`,
  ].join('');
  updatedEl.textContent = `обновлено ${fmtTime(new Date().toISOString())}`;
}

function personHtml(person, index) {
  const accents = ['#e8b567', '#96b98d', '#8aa9c4', '#df806e', '#c9a6d4', '#7fc3b8'];
  const live = person.live;
  const history = person.history;

  const stats = [];
  if (history) {
    stats.push(`сообщений <b>${fmtNumber(history.messages)}</b>`);
    stats.push(`с текстом <b>${fmtNumber(history.textMessages)}</b>`);
    if (history.voice) stats.push(`голосовых <b>${fmtNumber(history.voice)}</b>`);
    if (history.firstTs) stats.push(`с <b>${escapeHtml(fmtDate(history.firstTs))}</b>`);
    if (history.lastTs) stats.push(`последнее <b>${escapeHtml(fmtDate(history.lastTs))}</b>`);
  } else if (live?.messages) {
    stats.push(`сообщений <b>${fmtNumber(live.messages)}</b>`);
    if (live.lastSeen) stats.push(`последнее <b>${escapeHtml(relative(live.lastSeen))}</b>`);
  }

  const lastSeen = live?.lastSeen || history?.lastTs;

  return `
    <article class="person" style="--person-accent:${accents[index % accents.length]}">
      <div class="person-head">
        <h3 class="person-name">${escapeHtml(person.name || person.id)}</h3>
        <span class="person-live">${lastSeen ? escapeHtml(relative(lastSeen)) : 'нет активности'}</span>
      </div>
      ${person.aliases?.length ? `<div class="person-alias">${person.aliases.map((alias) => escapeHtml(alias)).join(' · ')}</div>` : ''}
      ${person.summary ? `<p class="person-summary">${escapeHtml(person.summary)}</p>` : ''}
      ${person.topics?.length ? `<div class="person-topics">${person.topics.map((topic) => `<span class="topic">${escapeHtml(topic)}</span>`).join('')}</div>` : ''}
      ${person.style ? `<p class="person-style">${escapeHtml(person.style)}</p>` : ''}
      ${person.notes ? `<div class="person-notes">${escapeHtml(person.notes)}</div>` : ''}
      ${stats.length ? `<div class="person-stats">${stats.map((item) => `<span>${item}</span>`).join('')}</div>` : ''}
    </article>`;
}

// ---------- Мемы ----------

const memeFilters = { q: '' };

async function renderMemes(seq = state.routeSeq) {
  const page = Number(state.memesPage) || 1;
  view.innerHTML = `
    ${pageHead('Мемы', 'Автомемы из войса: громкие и смешные фразы, вырезанные ботом в eblani/мемы.')}
    <form class="toolbar toolbar-narrow" id="meme-form">
      <label class="field field-search">
        <span class="field-label">Поиск по тексту и автору</span>
        <input class="input" name="q" type="search" placeholder="например: привет" value="${escapeHtml(memeFilters.q)}" autocomplete="off">
      </label>
      <div class="field">
        <span class="field-label">&nbsp;</span>
        <button class="btn btn-primary" type="submit">Найти</button>
      </div>
    </form>
    <div id="meme-result">${skeleton(4)}</div>`;

  const form = document.getElementById('meme-form');
  form.q.addEventListener('input', debounce(() => {
    memeFilters.q = form.q.value.trim();
    state.memesPage = 1;
    loadMemes(1);
  }, 420));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    memeFilters.q = form.q.value.trim();
    state.memesPage = 1;
    loadMemes(1);
  });

  await loadMemes(page, { seq });
  if (seq !== state.routeSeq) return;
  state.refresh = () => loadMemes(state.memesPage || 1, { silent: true });
}

async function loadMemes(page, { silent = false, seq = state.routeSeq } = {}) {
  const result = document.getElementById('meme-result');
  if (!result) return;
  if (!silent) result.innerHTML = skeleton(4);
  try {
    const data = await api('/api/memes', { ...memeFilters, page, pageSize: 50 });
    if (seq !== state.routeSeq || !result.isConnected) return;
    state.memesPage = data.page;

    if (!data.items.length) {
      result.innerHTML = emptyState('Мемов нет', data.total ? 'По этому фильтру ничего не нашлось.' : 'Пока бот не вырезал ни одного автомема из войса.');
      return;
    }

    result.innerHTML = `
      <div class="result-meta">
        <span><b>${fmtNumber(data.total)}</b> ${plural(data.total, 'мем', 'мема', 'мемов')} · обновлено ${escapeHtml(fmtTime(data.generatedAt))}</span>
        <span class="mono">eblani/мемы · !мемы в чате</span>
      </div>
      <div class="feed">
        ${data.items.map((meme) => memeHtml(meme, memeFilters.q)).join('')}
      </div>
      ${pager(data, (next) => loadMemes(next))}`;
    bindPager(result, (next) => loadMemes(next));
    updatedEl.textContent = `обновлено ${fmtTime(new Date().toISOString())}`;
  } catch (error) {
    if (!silent && seq === state.routeSeq && result.isConnected) {
      result.innerHTML = emptyState('Не удалось загрузить', error.message);
      toast(error.message, true);
    }
  }
}

function memeHtml(meme, query) {
  const name = meme.user || 'кто-то';
  return `
    <article class="message">
      <div class="msg-time">
        <span class="date">${escapeHtml(fmtDate(meme.at))}</span>
        <span>${escapeHtml(fmtTime(meme.at))}</span>
      </div>
      <div class="avatar" style="--avatar:${colorFor(name)}" aria-hidden="true">${escapeHtml(initials(name))}</div>
      <div class="msg-body">
        <div class="msg-head">
          <span class="msg-author">${escapeHtml(name)}</span>
          ${meme.text ? `<span class="msg-id">${escapeHtml(meme.text)}</span>` : ''}
        </div>
        ${meme.text ? `<div class="msg-text">${highlight(meme.text, query)}</div>` : ''}
        ${meme.url ? `<div class="audio-list"><audio class="voice-audio" controls preload="none" src="${escapeHtml(meme.url)}"></audio></div>` : ''}
        <div class="chips">
          <span class="chip">мем · ${escapeHtml(meme.file || 'без имени')}${meme.size ? ` · ${fmtBytes(meme.size)}` : ''}</span>
          ${meme.seconds ? `<span class="chip">${escapeHtml(String(meme.seconds))} сек</span>` : ''}
          <span class="chip">${escapeHtml(relative(meme.at))}</span>
        </div>
      </div>
    </article>`;
}

// ---------- Управление ----------

const SETTING_META = [
  { key: 'voice', title: 'Распознавание голоса', note: 'Whisper слушает войс и превращает речь в текст.' },
  { key: 'tts', title: 'Озвучка ответов (Piper)', note: 'Бот проговаривает ответы вслух в голосовом канале.' },
  { key: 'sounds', title: 'Случайные звуки', note: 'Бот иногда кидает мемы из папки eblani.' },
  { key: 'autoJoin', title: 'Автовход в войс', note: 'Заходит в канал, как только там появляются люди.' },
  { key: 'memes', title: 'Автомемы', note: 'Вырезает громкие и мемные фразы из войса в eblani/мемы.' },
  { key: 'tsundere', title: 'Режим «цундере»', note: 'Ворчит и смущается, но всё равно помогает.' },
  { key: 'femboy', title: 'Режим «фембой»', note: 'Мягкий и ласковый тон: «зая», «солнышко», эмодзи.' },
];

const NUMBER_SETTING_META = [
  { key: 'soundDelaySec', title: 'Задержка между звуками', note: 'Пауза после случайного звука, от 5 до 3600 секунд.', min: 5, max: 3600, step: 5 },
];

function settingNumberHtml(meta, value) {
  return `
    <div class="setting-row">
      <div class="setting-text">
        <span class="setting-title">${escapeHtml(meta.title)}</span>
        <span class="setting-note">${escapeHtml(meta.note)}</span>
      </div>
      <label class="setting-number">
        <input class="input" type="number" data-setting-number="${escapeHtml(meta.key)}" min="${meta.min}" max="${meta.max}" step="${meta.step}" value="${escapeHtml(value ?? meta.min)}">
        <span>сек</span>
      </label>
    </div>`;
}

async function apiPost(path, body) {
  const res = await fetch(new URL(path, location.origin), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function fmtRemaining(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `${s} с`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} ч ${rest} мин` : `${h} ч`;
}

function aiLimitRowsHtml(ai) {
  if (!ai || !ai.enabled) {
    return `<div class="status-row"><span class="status-key">ИИ</span><span class="status-value is-bad">выключен или нет ключа</span></div>`;
  }
  const rows = (ai.providers || []).map((p) => {
    const state = p.available
      ? '<span class="status-value is-good">доступен</span>'
      : `<span class="status-value is-bad">пауза ${escapeHtml(fmtRemaining(p.remainingSec))}</span>`;
    const model = p.model ? ` · ${escapeHtml(p.model)}` : '';
    const fb = p.fallbackModel ? ` (фолбэк ${escapeHtml(p.fallbackModel)})` : '';
    return `<div class="status-row"><span class="status-key">${escapeHtml(p.label || 'провайдер')}${model}${fb}</span>${state}</div>`;
  });
  const next = !ai.anyAvailable && ai.nextAvailableAt
    ? `<div class="status-row"><span class="status-key">Следующий доступ</span><span class="status-value mono">${escapeHtml(fmtDateTime(ai.nextAvailableAt))}</span></div>`
    : '';
  const busy = ai.busy
    ? `<div class="status-row"><span class="status-key">Сейчас</span><span class="status-value">мозг отвечает…</span></div>`
    : '';
  return rows.join('') + next + busy;
}

function controlVoiceBadge(voice) {
  if (!voice || !voice.connected) {
    return '<span class="status-value is-bad">не подключён</span>';
  }
  const humanLabel = voice.humans > 0
    ? `${fmtNumber(voice.humans)} ${plural(voice.humans, 'человек', 'человека', 'человек')}`
    : 'людей нет';
  return `<span class="status-value ${voice.humans > 0 ? 'is-good' : ''}">#${escapeHtml(voice.channelName || voice.channelId || '—')} · ${humanLabel}</span>`;
}

function settingToggleHtml(meta, enabled, disabled) {
  return `
    <div class="setting-row">
      <div class="setting-text">
        <span class="setting-title">${escapeHtml(meta.title)}</span>
        <span class="setting-note">${escapeHtml(meta.note)}</span>
      </div>
      <label class="switch${disabled ? ' is-disabled' : ''}" title="${escapeHtml(meta.title)}">
        <input type="checkbox" data-setting="${escapeHtml(meta.key)}" ${enabled ? 'checked' : ''} ${disabled ? 'disabled' : ''}>
        <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
      </label>
    </div>`;
}

function renderControlShell() {
  view.innerHTML = `
    ${pageHead('Управление', 'Говори от лица бота и переключай войс-функции. Работает, пока бот запущен.')}
    <div class="control-grid">
      <div class="panel">
        <div class="panel-head">
          <h2 class="panel-title">Связь с ботом</h2>
          <span class="panel-note" id="control-pid">—</span>
        </div>
        <div class="status-list" id="control-status">
          <div class="status-row"><span class="status-key">Состояние</span><span class="status-value">проверяю…</span></div>
        </div>
      </div>

      <div class="panel span-2">
        <div class="panel-head">
          <h2 class="panel-title">Сказать от лица бота</h2>
          <span class="panel-note">макс. 2000 символов</span>
        </div>
        <form class="control-form" id="control-say-form">
          <label class="field field-search">
            <span class="field-label">Текст</span>
            <textarea class="input control-textarea" name="text" rows="3" maxlength="2000" placeholder="Что сказать…" required></textarea>
          </label>
          <div class="control-say-actions">
            <label class="check"><input type="checkbox" name="chat" checked> <span>в чат</span></label>
            <label class="check"><input type="checkbox" name="voice"> <span>в войс</span></label>
            <span class="control-spacer"></span>
            <button class="btn btn-primary" type="submit" id="control-say-btn">Сказать</button>
          </div>
        </form>
      </div>

      <div class="panel span-2">
        <div class="panel-head">
          <h2 class="panel-title">Настройки</h2>
          <span class="panel-note">сохраняются в bot-settings.json</span>
        </div>
        <div class="settings-list" id="control-settings">${skeleton(4)}</div>
      </div>
    </div>`;

  const form = document.getElementById('control-say-form');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    sendControlSay(form);
  });

  const settings = document.getElementById('control-settings');
  settings.addEventListener('change', (event) => {
    const input = event.target.closest('input[data-setting]');
    if (input) {
      toggleControlSetting(input.dataset.setting, input.checked, input);
      return;
    }
    const number = event.target.closest('input[data-setting-number]');
    if (number) saveControlNumber(number.dataset.settingNumber, number.value, number);
  });
}

async function renderControl(silent = false, seq = state.routeSeq) {
  if (seq === state.routeSeq && state.tab !== 'control') return;
  if (!silent || !document.getElementById('control-status')) {
    renderControlShell();
  }
  try {
    const data = await api('/api/control');
    if (seq !== state.routeSeq) return;
    applyControlState(data);
  } catch (error) {
    if (seq !== state.routeSeq) return;
    applyControlOffline(error.message);
  }
}

function applyControlState(data) {
  const status = document.getElementById('control-status');
  const pid = document.getElementById('control-pid');
  if (!status) return;
  const voice = data.voice || {};
  const settings = data.settings || {};

  if (pid) pid.textContent = data.pid ? `PID ${data.pid}` : 'PID —';

  status.innerHTML = `
    <div class="status-row"><span class="status-key">Бот</span><span class="status-value is-good">на связи</span></div>
    <div class="status-row"><span class="status-key">Голосовой канал</span>${controlVoiceBadge(voice)}</div>
    <div class="status-row"><span class="status-key">Статус войса</span><span class="status-value mono">${escapeHtml(voice.status || 'missing')}</span></div>
    <div class="status-row"><span class="status-key">Переподключить войс</span><span class="status-value"><button class="btn btn-ghost btn-small" type="button" id="control-reconnect">Переподключить</button></span></div>
    ${aiLimitRowsHtml(data.ai)}`;

  const reconnect = document.getElementById('control-reconnect');
  if (reconnect) reconnect.addEventListener('click', reconnectControlVoice);

  const settingsHost = document.getElementById('control-settings');
  if (settingsHost) {
    const voiceOff = !voice.connected;
    settingsHost.innerHTML = [
      ...SETTING_META.map((meta) => settingToggleHtml(meta, Boolean(settings[meta.key]), meta.key === 'tts' && voiceOff)),
      ...NUMBER_SETTING_META.map((meta) => settingNumberHtml(meta, settings[meta.key])),
    ].join('');
  }
}

function applyControlOffline(message) {
  const status = document.getElementById('control-status');
  const pid = document.getElementById('control-pid');
  const settingsHost = document.getElementById('control-settings');
  if (pid) pid.textContent = 'PID —';
  if (status) {
    status.innerHTML = `
      <div class="status-row"><span class="status-key">Бот</span><span class="status-value is-bad">недоступен</span></div>
      <div class="status-row"><span class="status-key">Причина</span><span class="status-value">${escapeHtml(message || 'нет ответа')}</span></div>`;
  }
  if (settingsHost) {
    settingsHost.innerHTML = emptyState('Бот выключен', 'Запусти бота — настройки появятся после подключения.');
  }
}

async function sendControlSay(form) {
  const text = form.text.value.trim();
  const chat = form.chat.checked;
  const voice = form.voice.checked;
  if (!text) { toast('Введи текст', true); return; }
  if (!chat && !voice) { toast('Выбери «в чат» или «в войс»', true); return; }

  const button = document.getElementById('control-say-btn');
  if (button) button.disabled = true;
  try {
    const result = await apiPost('/api/control', { action: 'say', text, chat, voice });
    const where = [result.chat ? 'чат' : null, result.voice ? 'войс' : null].filter(Boolean).join(' + ');
    toast(`Сказано в ${where || 'никуда'}`);
    form.text.value = '';
    renderControl(true);
  } catch (error) {
    toast(error.message, true);
  } finally {
    if (button) button.disabled = false;
  }
}

async function toggleControlSetting(key, value, input) {
  input.disabled = true;
  try {
    const result = await apiPost('/api/control', { action: 'set', key, value });
    toast(`${labelForSetting(key)}: ${value ? 'вкл' : 'выкл'}`);
    if (result.state) applyControlState(result.state);
  } catch (error) {
    input.checked = !value;
    toast(error.message, true);
  } finally {
    input.disabled = false;
  }
}

async function saveControlNumber(key, raw, input) {
  const value = Number(raw);
  input.disabled = true;
  try {
    const result = await apiPost('/api/control', { action: 'set', key, value });
    toast(`${labelForSetting(key)}: ${result.settings?.[key] ?? value} с`);
    if (result.state) applyControlState(result.state);
    else renderControl(true);
  } catch (error) {
    toast(error.message, true);
    renderControl(true);
  } finally {
    input.disabled = false;
  }
}

function labelForSetting(key) {
  const meta = [...SETTING_META, ...NUMBER_SETTING_META].find((item) => item.key === key);
  return meta ? meta.title : key;
}

async function reconnectControlVoice() {
  const button = document.getElementById('control-reconnect');
  if (button) button.disabled = true;
  try {
    const result = await apiPost('/api/control', { action: 'reconnectVoice' });
    if (result.ok) toast(`Войс переподключён: #${result.channelName || result.channelId || '—'}`);
    else toast(result.error || 'Не удалось переподключить', true);
    renderControl(true);
  } catch (error) {
    toast(error.message, true);
  } finally {
    if (button) button.disabled = false;
  }
}

// ---------- Роутер ----------

function currentTab() {
  const tab = location.hash.replace(/^#/, '');
  return TABS.has(tab) ? tab : 'overview';
}

function setActiveRail(tab) {
  document.querySelectorAll('.rail-link').forEach((link) => {
    link.classList.toggle('is-active', link.dataset.tab === tab);
  });
}

async function route() {
  const tab = currentTab();
  const changed = state.tab !== tab;
  const seq = state.routeSeq + 1;
  state.routeSeq = seq;
  state.tab = tab;
  setActiveRail(tab);
  state.refresh = null;
  try {
    if (tab === 'overview') await renderOverview(false, seq);
    else if (tab === 'messages') await renderMessages(seq);
    else if (tab === 'logs') await renderLogs(false, seq);
    else if (tab === 'whisper') await renderLogs(false, seq, true);
    else if (tab === 'errors') await renderLogs(true, seq);
    else if (tab === 'voices') await renderVoices(seq);
    else if (tab === 'people') await renderPeople(seq);
    else if (tab === 'memes') await renderMemes(seq);
    else if (tab === 'control') {
      await renderControl(true, seq);
      if (seq === state.routeSeq) state.refresh = () => renderControl(true);
    }
  } catch (error) {
    if (seq !== state.routeSeq) return;
    view.innerHTML = pageHead('Сбой', '') + emptyState('Не удалось загрузить раздел', error.message);
    toast(error.message, true);
  }
  if (seq !== state.routeSeq) return;
  view.focus({ preventScroll: true });
  if (changed) window.scrollTo({ top: 0, left: 0 });
}

async function refreshAll() {
  if (state.loading) {
    state.refreshQueued = true;
    return;
  }
  state.loading = true;
  try {
    await refreshHealth();
    if (state.refresh) await state.refresh();
    else await route();
  } finally {
    state.loading = false;
    if (state.refreshQueued) {
      state.refreshQueued = false;
      refreshAll();
    }
  }
}

function setupAutoRefresh() {
  clearInterval(state.autoTimer);
  state.autoTimer = null;
  if (!autoRefreshEl.checked) return;
  state.autoTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    refreshAll();
  }, 10_000);
}

document.getElementById('refresh').addEventListener('click', () => {
  refreshAll().then(() => toast('Обновил'));
});

autoRefreshEl.addEventListener('change', () => {
  try {
    localStorage.setItem(AUTO_KEY, autoRefreshEl.checked ? '1' : '0');
  } catch {
    // приватный режим — просто не запоминаем
  }
  setupAutoRefresh();
  if (autoRefreshEl.checked) refreshAll();
  toast(autoRefreshEl.checked ? 'Автообновление включено' : 'Автообновление выключено');
});

// Вернулись на вкладку браузера — сразу показываем свежие данные,
// не дожидаясь следующего тика таймера.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && autoRefreshEl.checked) refreshAll();
});

window.addEventListener('hashchange', route);

// Если ссылка на вложение уже протухла, картинка или плеер заменяются понятной пометкой.
document.addEventListener('error', (event) => {
  const node = event.target;
  const name = node?.dataset?.name || 'вложение';

  if (node instanceof HTMLImageElement && node.classList.contains('media-img')) {
    const link = node.closest('.media');
    if (link) link.outerHTML = `<span class="chip file">изображение недоступно · ${escapeHtml(name)}</span>`;
    return;
  }

  if (node instanceof HTMLAudioElement) {
    node.outerHTML = `<span class="chip file">аудио недоступно · ссылка истекла</span>`;
  }
}, true);

window.addEventListener('keydown', (event) => {
  if (event.key === 'r' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const active = document.activeElement;
    if (active && ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName)) return;
    refreshAll();
  }
});

tickClock();
setInterval(tickClock, 1000);
setupAutoRefresh();
refreshHealth();
route();
