const API_BASE = 'https://api3.mueblesavenida.com';
const COLLECTION = 'notas';
const STORAGE_KEY = 'notas.api.session';
const THEME_STORAGE_KEY = 'notas.ui.theme';
// Espera antes de persistir una edición. Da tiempo a corregir o deshacer
// cambios accidentales sin alterar la fecha de modificación de la nota.
const SAVE_DEBOUNCE_MS = 3000;
const SEARCH_DEBOUNCE_MS = 350;
const MAX_TITLE_LENGTH = 80;
const MAX_FOLDER_LENGTH = 80;
const MAX_TAG_LENGTH = 32;
const MAX_TAGS_COLUMN_LENGTH = 500;
const RETRY_DELAY_MS = 5000;
const MAX_PAGE_SIZE = 200;
const EDITOR_TAB = '\t';

const els = {
  themeColorMeta: document.getElementById('theme-color-meta'),
  themeToggles: Array.from(document.querySelectorAll('.theme-toggle')),
  loginView: document.getElementById('login-view'),
  loginForm: document.getElementById('login-form'),
  usuario: document.getElementById('usuario'),
  password: document.getElementById('password'),
  togglePassword: document.getElementById('toggle-password'),
  loginError: document.getElementById('login-error'),
  appView: document.getElementById('app-view'),
  tabActive: document.getElementById('tab-active'),
  tabTrash: document.getElementById('tab-trash'),
  noteList: document.getElementById('note-list'),
  notesCount: document.getElementById('notes-count'),
  search: document.getElementById('search'),
  clearSearch: document.getElementById('clear-search'),
  sidebarFilters: document.getElementById('sidebar-filters'),
  folderFilter: document.getElementById('folder-filter'),
  filterPinned: document.getElementById('filter-pinned'),
  tagFilterStrip: document.getElementById('tag-filter-strip'),
  newNote: document.getElementById('new-note'),
  emptyNewNote: document.getElementById('empty-new-note'),
  emptyBackNotes: document.getElementById('empty-back-notes'),
  logout: document.getElementById('logout'),
  editorPane: document.querySelector('.editor-pane'),
  noteTitle: document.getElementById('note-title'),
  noteMeta: document.getElementById('note-meta'),
  saveStatus: document.getElementById('save-status'),
  pinNote: document.getElementById('pin-note'),
  restoreNote: document.getElementById('restore-note'),
  deleteNote: document.getElementById('delete-note'),
  trashBanner: document.getElementById('trash-banner'),
  restoreBannerBtn: document.getElementById('restore-banner-btn'),
  noteOrgBar: document.getElementById('note-org-bar'),
  noteFolderInput: document.getElementById('note-folder-input'),
  clearNoteFolder: document.getElementById('clear-note-folder'),
  noteTagsList: document.getElementById('note-tags-list'),
  noteTagInput: document.getElementById('note-tag-input'),
  folderSuggestions: document.getElementById('folder-suggestions'),
  tagSuggestions: document.getElementById('tag-suggestions'),
  emptyState: document.getElementById('empty-state'),
  emptyTitle: document.getElementById('empty-title'),
  emptyDescription: document.getElementById('empty-description'),
  editorWrap: document.getElementById('editor-wrap'),
  editor: document.getElementById('editor'),
  confirmModal: document.getElementById('confirm-modal'),
  confirmModalTitle: document.getElementById('confirm-modal-title'),
  confirmModalBody: document.getElementById('confirm-modal-body'),
  confirmCancel: document.getElementById('confirm-cancel'),
  confirmAccept: document.getElementById('confirm-accept'),
  toastRegion: document.getElementById('toast-region')
};

const state = {
  token: null,
  tokenExpiresAt: 0,
  view: 'active',
  notes: [],
  currentNote: null,
  selectedId: null,
  searchQuery: '',
  pinnedOnly: false,
  activeFolder: '',
  activeTag: '',
  draft: '',
  lastSavedDraft: '',
  loadingNotes: false,
  authLoading: false,
  creatingNote: false,
  restoringIds: new Set(),
  metaSavingByNote: new Set(),
  savingByNote: new Map(),
  saveTimers: new Map(),
  originalSnapshots: new Map(),
  removedNoteIds: new Set(),
  searchTimer: null,
  notesLoadToken: 0,
  selectionToken: 0
};

let modalResolver = null;
let modalPreviousFocus = null;
const activeToasts = [];

const noteListDateFormatter = new Intl.DateTimeFormat('es-ES', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric'
});

const editorDateFormatter = new Intl.DateTimeFormat('es-ES', {
  dateStyle: 'medium',
  timeStyle: 'short'
});

function getStoredTheme() {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'dark' || stored === 'light' ? stored : null;
  } catch {
    return null;
  }
}

function resolveInitialTheme() {
  return (
    getStoredTheme() ||
    (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  );
}

function applyTheme(theme, { persist = false } = {}) {
  const next = theme === 'dark' ? 'dark' : 'light';
  const isDark = next === 'dark';
  document.documentElement.dataset.theme = next;
  if (els.themeColorMeta) {
    els.themeColorMeta.setAttribute('content', isDark ? '#151716' : '#f3efe6');
  }
  const label = isDark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro';
  for (const button of els.themeToggles) {
    button.setAttribute('aria-pressed', String(isDark));
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
    button.querySelector('.icon-sun')?.classList.toggle('hidden', !isDark);
    button.querySelector('.icon-moon')?.classList.toggle('hidden', isDark);
  }
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignorar si el almacenamiento no está disponible
    }
  }
}

function toggleTheme() {
  const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  applyTheme(current === 'dark' ? 'light' : 'dark', { persist: true });
}

function initTheme() {
  applyTheme(resolveInitialTheme());
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = (event) => {
    if (!getStoredTheme()) {
      applyTheme(event.matches ? 'dark' : 'light');
    }
  };
  if (typeof media.addEventListener === 'function') {
    media.addEventListener('change', onChange);
  }
}

function syncSearchClearButton() {
  if (!els.clearSearch) return;
  els.clearSearch.classList.toggle('hidden', !els.search.value);
}

function syncViewTabs() {
  const isTrash = state.view === 'trash';
  if (els.tabActive) {
    els.tabActive.classList.toggle('active', !isTrash);
    els.tabActive.setAttribute('aria-selected', String(!isTrash));
  }
  if (els.tabTrash) {
    els.tabTrash.classList.toggle('active', isTrash);
    els.tabTrash.setAttribute('aria-selected', String(isTrash));
  }
  if (els.search) {
    els.search.placeholder = isTrash
      ? 'Buscar en la papelera...'
      : 'Buscar en todas las notas...';
  }
  if (els.editorPane) {
    els.editorPane.classList.toggle('is-trash', isTrash);
  }
}

function closeConfirmModal(result = false) {
  if (!modalResolver) return;
  const resolve = modalResolver;
  modalResolver = null;
  document.removeEventListener('keydown', handleModalKeydown);
  els.confirmModal?.classList.add('hidden');
  const prev = modalPreviousFocus;
  modalPreviousFocus = null;
  if (prev && prev.isConnected && typeof prev.focus === 'function') {
    prev.focus();
  }
  resolve(result);
}

function handleModalKeydown(event) {
  if (!modalResolver) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeConfirmModal(false);
    return;
  }
  if (event.key === 'Tab') {
    const focusables = [els.confirmCancel, els.confirmAccept].filter(Boolean);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
}

function confirmAction({
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar'
}) {
  if (!els.confirmModal) {
    return Promise.resolve(false);
  }
  if (modalResolver) {
    closeConfirmModal(false);
  }
  modalPreviousFocus = document.activeElement;
  els.confirmModalTitle.textContent = title;
  els.confirmModalBody.textContent = message;
  els.confirmAccept.textContent = confirmLabel;
  els.confirmCancel.textContent = cancelLabel;
  els.confirmModal.classList.remove('hidden');
  document.addEventListener('keydown', handleModalKeydown);

  return new Promise((resolve) => {
    modalResolver = resolve;
    requestAnimationFrame(() => els.confirmAccept?.focus());
  });
}

function dismissToast(entry) {
  if (!entry || entry.closed) return;
  entry.closed = true;
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  const index = activeToasts.indexOf(entry);
  if (index !== -1) activeToasts.splice(index, 1);
  entry.element.classList.add('is-leaving');
  setTimeout(() => {
    entry.element.remove();
  }, 180);
}

function dismissToastsByKey(key) {
  if (!key) return;
  for (const entry of [...activeToasts]) {
    if (entry.key === key) {
      dismissToast(entry);
    }
  }
}

function clearToasts() {
  for (const entry of [...activeToasts]) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.closed = true;
    entry.element.remove();
  }
  activeToasts.length = 0;
}

function showToast({
  message,
  tone = 'neutral',
  actionLabel = '',
  onAction = null,
  duration = 4500,
  key = ''
}) {
  if (!els.toastRegion) return null;

  if (key) {
    dismissToastsByKey(key);
  }

  while (activeToasts.length >= 3) {
    dismissToast(activeToasts[0]);
  }

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.dataset.tone = tone;
  toast.setAttribute('role', tone === 'error' ? 'alert' : 'status');

  const dot = document.createElement('span');
  dot.className = 'toast-dot';
  dot.setAttribute('aria-hidden', 'true');

  const text = document.createElement('span');
  text.className = 'toast-message';
  text.textContent = message;

  toast.append(dot, text);

  const entry = {
    key,
    element: toast,
    timer: null,
    remaining: duration,
    startedAt: 0,
    closed: false
  };

  const pauseTimer = () => {
    if (entry.closed || !entry.timer) return;
    clearTimeout(entry.timer);
    entry.timer = null;
    entry.remaining = Math.max(0, entry.remaining - (Date.now() - entry.startedAt));
  };

  const startTimer = () => {
    if (entry.closed || entry.timer || entry.remaining <= 0) return;
    entry.startedAt = Date.now();
    entry.timer = setTimeout(() => {
      entry.timer = null;
      dismissToast(entry);
    }, entry.remaining);
  };

  if (actionLabel && typeof onAction === 'function') {
    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.className = 'toast-action';
    actionBtn.textContent = actionLabel;
    actionBtn.addEventListener('click', async () => {
      actionBtn.disabled = true;
      pauseTimer();
      try {
        await onAction();
      } catch (error) {
        console.error(error);
      } finally {
        dismissToast(entry);
      }
    });
    toast.appendChild(actionBtn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'toast-close';
  closeBtn.setAttribute('aria-label', 'Cerrar aviso');
  closeBtn.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
  closeBtn.addEventListener('click', () => dismissToast(entry));
  toast.appendChild(closeBtn);

  toast.addEventListener('mouseenter', pauseTimer);
  toast.addEventListener('focusin', pauseTimer);
  toast.addEventListener('mouseleave', startTimer);
  toast.addEventListener('focusout', startTimer);

  els.toastRegion.appendChild(toast);
  activeToasts.push(entry);
  startTimer();
  return entry;
}

function saveSession() {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      token: state.token,
      tokenExpiresAt: state.tokenExpiresAt
    })
  );
}

function loadSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.token) return null;
    return parsed;
  } catch {
    return null;
  }
}

function clearSession() {
  state.token = null;
  state.tokenExpiresAt = 0;
  state.view = 'active';
  state.pinnedOnly = false;
  state.activeFolder = '';
  state.activeTag = '';
  state.notesLoadToken += 1;
  state.removedNoteIds.clear();
  state.restoringIds.clear();
  state.metaSavingByNote.clear();
  state.originalSnapshots.clear();
  state.currentNote = null;
  closeConfirmModal(false);
  clearToasts();
  localStorage.removeItem(STORAGE_KEY);
  if (state.searchTimer) {
    clearTimeout(state.searchTimer);
    state.searchTimer = null;
  }
  syncViewTabs();
}

function setStatus(message, tone = 'neutral') {
  els.saveStatus.textContent = message;
  els.saveStatus.dataset.tone = tone;
  els.saveStatus.dataset.busy = String(message.endsWith('...'));
}

function setLoginError(message = '') {
  els.loginError.textContent = message;
}

function setAuthLoading(active) {
  state.authLoading = active;
  els.loginView.classList.toggle('is-loading', active);
  els.loginForm.classList.toggle('is-loading', active);
  els.loginForm.setAttribute('aria-busy', String(active));
  els.loginForm.querySelectorAll('input, button[type="submit"]').forEach((element) => {
    element.disabled = active;
  });
}

function showLogin() {
  els.loginView.classList.remove('is-loading');
  els.loginForm.classList.remove('is-loading');
  els.loginForm.setAttribute('aria-busy', 'false');
  els.appView.classList.remove('revealed');
  els.loginView.classList.remove('hidden');
  els.appView.classList.add('hidden');
}

function showApp() {
  els.loginView.classList.add('hidden');
  els.appView.classList.remove('hidden');
  els.appView.classList.add('revealed');
}

function parseExpiresAt(expiresAt) {
  if (!expiresAt) return 0;
  const normalized = String(expiresAt).replace(' ', 'T');
  const time = new Date(normalized).getTime();
  return Number.isFinite(time) ? time : 0;
}

function nowSqlDateTime() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function parseDateValue(raw) {
  if (!raw) return null;
  const normalized = typeof raw === 'string' ? raw.replace(' ', 'T') : raw;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function effectiveDate(note) {
  const date = parseDateValue(note.date_updated || note.date_created);
  return date ? date.getTime() : 0;
}

function formatDate(value) {
  const date = parseDateValue(value);
  if (!date) return 'Sin fecha';
  return editorDateFormatter.format(date);
}

function formatListDate(value) {
  const date = parseDateValue(value);
  if (!date) return 'Sin fecha';
  return noteListDateFormatter.format(date);
}

function selectedNote() {
  if (state.currentNote?.id === state.selectedId) {
    return state.currentNote;
  }
  return state.notes.find((note) => note.id === state.selectedId) || null;
}

function noteTitleFromBody(value = '') {
  return String(value || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0) || 'Sin contenido';
}

function storedNoteTitleFromBody(value = '') {
  return noteTitleFromBody(value).slice(0, MAX_TITLE_LENGTH);
}

function normalizePinned(raw) {
  return raw === true || raw === 1 || raw === '1';
}

function normalizeFolder(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER_LENGTH);
  return cleaned || null;
}

function normalizeTag(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/,/g, ' ')
    .replace(/^#+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TAG_LENGTH);
}

function parseTags(raw) {
  if (Array.isArray(raw)) {
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      const cleaned = normalizeTag(String(item ?? ''));
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleaned);
    }
    return out;
  }
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const out = [];
  const seen = new Set();
  for (const part of raw.split(',')) {
    const cleaned = normalizeTag(part);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function serializeTags(tags) {
  const cleaned = parseTags(tags);
  if (!cleaned.length) return null;
  return `,${cleaned.join(',')},`;
}

function normalizeNote(note) {
  if (!note) return null;
  const content = note.nota ?? '';
  const eliminada = normalizePinned(note.eliminada);
  const fijada = normalizePinned(note.fijada);
  const carpeta = normalizeFolder(note.carpeta);
  const etiquetas = parseTags(note.etiquetas);
  return {
    ...note,
    eliminada,
    fijada,
    carpeta,
    etiquetas,
    etiquetasRaw: serializeTags(etiquetas),
    nota: content,
    titulo: (typeof note.titulo === 'string' && note.titulo.trim()) || noteTitleFromBody(content)
  };
}

function compareNotes(a, b, view = state.view) {
  if (view === 'active') {
    const pinDiff = Number(Boolean(b.fijada)) - Number(Boolean(a.fijada));
    if (pinDiff !== 0) return pinDiff;
  }
  const diff = effectiveDate(b) - effectiveDate(a);
  if (diff !== 0) return diff;
  return Number(b.id) - Number(a.id);
}

function displayNoteTitle(note) {
  if (!note) return 'Sin contenido';
  if (note.id === state.selectedId) {
    return noteTitleFromBody(state.draft);
  }
  return note.titulo || noteTitleFromBody(note.nota);
}

function buildNotesQuery({ page = 1, search = '', view = state.view } = {}) {
  const query = new URLSearchParams({
    fields: 'id,titulo,date_updated,eliminada,fijada,carpeta,etiquetas',
    sort: view === 'trash' ? '-date_updated,-date_created' : '-fijada,-date_updated,-date_created',
    limit: String(MAX_PAGE_SIZE),
    page: String(page),
    'filter[eliminada][_eq]': view === 'trash' ? 'true' : 'false'
  });

  const normalizedSearch = search.trim();
  if (normalizedSearch) {
    query.set('filter[_or][0][titulo][_icontains]', normalizedSearch);
    query.set('filter[_or][1][nota][_icontains]', normalizedSearch);
    query.set('filter[_or][2][carpeta][_icontains]', normalizedSearch);
    query.set('filter[_or][3][etiquetas][_icontains]', normalizedSearch);
  }

  return query;
}

async function fetchNotesPage({ page = 1, search = '', view = state.view } = {}) {
  const response = await apiRequest(`/items/${COLLECTION}?${buildNotesQuery({ page, search, view }).toString()}`);
  return Array.isArray(response?.data)
    ? response.data
        .map(normalizeNote)
        .filter((note) => (view === 'trash' ? note?.eliminada === true : note?.eliminada !== true))
    : [];
}

async function fetchAllNotes({ search = '', view = state.view } = {}) {
  let page = 1;
  const items = [];

  while (true) {
    const pageItems = await fetchNotesPage({ page, search, view });
    items.push(...pageItems);
    if (pageItems.length < MAX_PAGE_SIZE) break;
    page += 1;
  }

  return items;
}

async function fetchNoteById(noteId, { allowDeleted = false } = {}) {
  const response = await apiRequest(`/items/${COLLECTION}/${noteId}`);
  const note = normalizeNote(response?.data || response);
  if (!allowDeleted && note?.eliminada) {
    throw new Error('La nota fue eliminada');
  }
  return note;
}

async function loadNotesList({ selectFirst = false } = {}) {
  const loadToken = ++state.notesLoadToken;
  const viewAtStart = state.view;
  state.loadingNotes = true;
  render();
  const search = state.searchQuery.trim();
  const searching = Boolean(search);

  try {
    const notes = search
      ? await fetchNotesPage({ page: 1, search, view: viewAtStart })
      : await fetchAllNotes({ view: viewAtStart });
    if (!state.token) return;
    if (loadToken !== state.notesLoadToken || viewAtStart !== state.view) return;

    state.notes = notes;

    if (selectFirst && !searching && !state.selectedId && state.notes.length) {
      if (loadToken !== state.notesLoadToken || viewAtStart !== state.view) return;
      await selectNote(state.notes[0].id, { focus: false, skipStatus: true });
      if (loadToken !== state.notesLoadToken || viewAtStart !== state.view) return;
    }

    if (loadToken !== state.notesLoadToken || viewAtStart !== state.view) return;

    const isTrash = viewAtStart === 'trash';
    if (!state.notes.length && !state.selectedId) {
      state.currentNote = null;
      state.draft = '';
      state.lastSavedDraft = '';
      setStatus(
        searching ? 'Sin coincidencias' : isTrash ? 'Papelera vacía' : 'Sin notas',
        'neutral'
      );
    } else if (!state.notes.length && searching) {
      setStatus('Sin coincidencias', 'neutral');
    } else if (searching) {
      setStatus(`${state.notes.length} resultado${state.notes.length === 1 ? '' : 's'}`, 'neutral');
    } else if (isTrash && state.selectedId) {
      setStatus('En papelera', 'pending');
    } else {
      setStatus('Sin cambios', 'neutral');
    }

    render();
  } finally {
    if (loadToken === state.notesLoadToken && viewAtStart === state.view) {
      state.loadingNotes = false;
      render();
    }
  }
}

function updateNotesAfterRemoval(noteId) {
  state.notes = state.notes.filter((item) => item.id !== noteId);
  if (state.currentNote?.id === noteId) {
    state.currentNote = null;
  }
}

function sortedNoteSummaries() {
  return [...state.notes].sort((a, b) => compareNotes(a, b, state.view));
}

function hasActiveOrgFilters() {
  return (
    state.view === 'active' &&
    (state.pinnedOnly || Boolean(state.activeFolder) || Boolean(state.activeTag))
  );
}

function collectFolderStats(notes = state.notes) {
  const counts = new Map();
  let withoutFolder = 0;
  for (const note of notes) {
    if (note.carpeta) {
      counts.set(note.carpeta, (counts.get(note.carpeta) || 0) + 1);
    } else {
      withoutFolder += 1;
    }
  }
  const folders = Array.from(counts.entries()).sort((a, b) =>
    a[0].localeCompare(b[0], 'es', { sensitivity: 'base' })
  );
  return { folders, withoutFolder };
}

function collectTagStats(notes = state.notes) {
  const map = new Map();
  for (const note of notes) {
    for (const tag of note.etiquetas || []) {
      const key = tag.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, { key, label: tag, count: 1 });
      }
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label, 'es', { sensitivity: 'base' })
  );
}

function getFilteredNotes() {
  if (state.view === 'trash') {
    return state.notes;
  }
  return state.notes.filter((note) => {
    if (state.pinnedOnly && !note.fijada) return false;
    if (state.activeFolder === '__none__' && note.carpeta) return false;
    if (state.activeFolder && state.activeFolder !== '__none__' && note.carpeta !== state.activeFolder) {
      return false;
    }
    if (
      state.activeTag &&
      !(note.etiquetas || []).some((tag) => tag.toLowerCase() === state.activeTag)
    ) {
      return false;
    }
    return true;
  });
}

function clearSidebarFilters() {
  state.pinnedOnly = false;
  state.activeFolder = '';
  state.activeTag = '';
  renderNotesList();
}

function renderSidebarFilters() {
  if (!els.sidebarFilters) return;
  const isTrash = state.view === 'trash';
  els.sidebarFilters.classList.toggle('hidden', isTrash);
  if (isTrash) return;

  const { folders, withoutFolder } = collectFolderStats();
  if (els.folderFilter) {
    const previousValue = state.activeFolder;
    els.folderFilter.innerHTML = '';

    const allOption = document.createElement('option');
    allOption.value = '';
    allOption.textContent = `Todas las carpetas (${state.notes.length})`;
    els.folderFilter.appendChild(allOption);

    let hasSelected = previousValue === '';
    for (const [folder, count] of folders) {
      const opt = document.createElement('option');
      opt.value = folder;
      opt.textContent = `${folder} (${count})`;
      els.folderFilter.appendChild(opt);
      if (folder === previousValue) hasSelected = true;
    }

    if (withoutFolder > 0 || previousValue === '__none__') {
      const noneOpt = document.createElement('option');
      noneOpt.value = '__none__';
      noneOpt.textContent = `Sin carpeta (${withoutFolder})`;
      els.folderFilter.appendChild(noneOpt);
      if (previousValue === '__none__') hasSelected = true;
    }

    if (!hasSelected && previousValue && previousValue !== '__none__') {
      const staleOpt = document.createElement('option');
      staleOpt.value = previousValue;
      staleOpt.textContent = `${previousValue} (0)`;
      els.folderFilter.appendChild(staleOpt);
    }

    els.folderFilter.value = previousValue;
  }

  if (els.filterPinned) {
    els.filterPinned.classList.toggle('active', state.pinnedOnly);
    els.filterPinned.setAttribute('aria-pressed', String(state.pinnedOnly));
  }

  if (els.tagFilterStrip) {
    const tags = collectTagStats();
    const shouldShow = tags.length > 0 || Boolean(state.activeTag);
    els.tagFilterStrip.classList.toggle('hidden', !shouldShow);
    els.tagFilterStrip.innerHTML = '';
    if (shouldShow) {
      const fragment = document.createDocumentFragment();
      let foundActive = !state.activeTag;
      for (const tag of tags) {
        const chip = document.createElement('button');
        chip.type = 'button';
        const isActive = tag.key === state.activeTag;
        if (isActive) foundActive = true;
        chip.className = `tag-filter-chip${isActive ? ' active' : ''}`;
        chip.dataset.tag = tag.key;
        chip.setAttribute('aria-pressed', String(isActive));
        chip.textContent = `#${tag.label}`;
        fragment.appendChild(chip);
      }
      if (!foundActive && state.activeTag) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'tag-filter-chip active';
        chip.dataset.tag = state.activeTag;
        chip.setAttribute('aria-pressed', 'true');
        chip.textContent = `#${state.activeTag}`;
        fragment.appendChild(chip);
      }
      els.tagFilterStrip.appendChild(fragment);
    }
  }
}

function renderSuggestions() {
  if (els.folderSuggestions) {
    const { folders } = collectFolderStats();
    els.folderSuggestions.innerHTML = '';
    const fragment = document.createDocumentFragment();
    for (const [folder] of folders) {
      const opt = document.createElement('option');
      opt.value = folder;
      fragment.appendChild(opt);
    }
    els.folderSuggestions.appendChild(fragment);
  }

  if (els.tagSuggestions) {
    const note = selectedNote();
    const currentKeys = new Set((note?.etiquetas || []).map((t) => t.toLowerCase()));
    const tags = collectTagStats();
    els.tagSuggestions.innerHTML = '';
    const fragment = document.createDocumentFragment();
    for (const tag of tags) {
      if (currentKeys.has(tag.key)) continue;
      const opt = document.createElement('option');
      opt.value = tag.label;
      fragment.appendChild(opt);
    }
    els.tagSuggestions.appendChild(fragment);
  }
}

function renderNotesList() {
  renderSidebarFilters();
  renderSuggestions();

  const items = getFilteredNotes();
  const scrollTop = els.noteList.scrollTop;
  const loading = state.loadingNotes;
  const isTrash = state.view === 'trash';
  const filtered = hasActiveOrgFilters();
  const loadingLabel = state.searchQuery.trim()
    ? 'Buscando...'
    : isTrash
      ? 'Cargando papelera...'
      : 'Cargando notas...';
  els.notesCount.textContent = isTrash
    ? `${items.length} en papelera`
    : filtered
      ? `${items.length} de ${state.notes.length} notas`
      : `${items.length} nota${items.length === 1 ? '' : 's'}`;
  els.notesCount.classList.toggle('is-loading', loading);
  els.noteList.classList.toggle('is-loading', loading);
  els.noteList.setAttribute('aria-busy', String(loading));
  els.noteList.dataset.loadingLabel = loading ? loadingLabel : '';

  if (loading && !state.notes.length) {
    els.noteList.innerHTML = '';
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < 5; index += 1) {
      const skeleton = document.createElement('div');
      skeleton.className = 'note-item note-item-skeleton';
      skeleton.setAttribute('aria-hidden', 'true');

      const title = document.createElement('div');
      title.className = 'note-title note-skeleton-line note-skeleton-line--title';

      const metaRow = document.createElement('div');
      metaRow.className = 'note-meta-row';

      const date = document.createElement('span');
      date.className = 'note-date note-skeleton-line note-skeleton-line--date';

      metaRow.appendChild(date);
      skeleton.append(title, metaRow);
      fragment.appendChild(skeleton);
    }

    els.noteList.appendChild(fragment);
    return;
  }

  if (loading && state.notes.length) {
    return;
  }

  els.noteList.innerHTML = '';

  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'note-list-empty';
    const msg = document.createElement('p');
    if (isTrash) {
      msg.textContent = state.searchQuery.trim()
        ? 'No hay coincidencias en la papelera.'
        : 'La papelera está vacía.';
      empty.appendChild(msg);
    } else if (filtered) {
      msg.textContent = 'No hay notas con este filtro.';
      empty.appendChild(msg);
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'note-list-empty-btn';
      resetBtn.textContent = 'Limpiar filtros';
      resetBtn.addEventListener('click', clearSidebarFilters);
      empty.appendChild(resetBtn);
    } else {
      msg.textContent = state.searchQuery.trim()
        ? 'No hay coincidencias para esa búsqueda.'
        : 'Todavía no hay notas.';
      empty.appendChild(msg);
    }
    els.noteList.appendChild(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const note of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `note-item${note.id === state.selectedId ? ' active' : ''}`;
    button.dataset.id = String(note.id);
    button.setAttribute('aria-pressed', note.id === state.selectedId ? 'true' : 'false');
    if (note.id === state.selectedId) {
      button.setAttribute('aria-current', 'true');
    }

    const topRow = document.createElement('div');
    topRow.className = 'note-item-top';

    const title = document.createElement('div');
    title.className = 'note-title';
    title.textContent = displayNoteTitle(note);
    topRow.appendChild(title);

    if (note.fijada && !isTrash) {
      const pinIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      pinIcon.setAttribute('class', 'note-pin-icon');
      pinIcon.setAttribute('width', '13');
      pinIcon.setAttribute('height', '13');
      pinIcon.setAttribute('viewBox', '0 0 24 24');
      pinIcon.setAttribute('fill', 'none');
      pinIcon.setAttribute('stroke', 'currentColor');
      pinIcon.setAttribute('stroke-width', '2');
      pinIcon.setAttribute('stroke-linecap', 'round');
      pinIcon.setAttribute('stroke-linejoin', 'round');
      pinIcon.setAttribute('aria-label', 'Fijada');
      const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p1.setAttribute('d', 'M12 17v5');
      const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p2.setAttribute(
        'd',
        'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z'
      );
      pinIcon.append(p1, p2);
      topRow.appendChild(pinIcon);
    }

    const metaRow = document.createElement('div');
    metaRow.className = 'note-meta-row';

    const date = document.createElement('span');
    date.className = 'note-date';
    date.textContent = formatListDate(note.date_updated || note.date_created);
    metaRow.appendChild(date);

    if (note.carpeta) {
      const folderBadge = document.createElement('span');
      folderBadge.className = 'note-folder-badge';
      folderBadge.textContent = note.carpeta;
      folderBadge.title = note.carpeta;
      metaRow.appendChild(folderBadge);
    }

    button.append(topRow, metaRow);

    if (note.etiquetas?.length) {
      const tagsRow = document.createElement('div');
      tagsRow.className = 'note-tags-row';
      const visibleTags = note.etiquetas.slice(0, 3);
      for (const tag of visibleTags) {
        const chip = document.createElement('span');
        chip.className = 'note-tag-chip';
        chip.textContent = `#${tag}`;
        tagsRow.appendChild(chip);
      }
      if (note.etiquetas.length > 3) {
        const extra = document.createElement('span');
        extra.className = 'note-tag-chip';
        extra.textContent = `+${note.etiquetas.length - 3}`;
        tagsRow.appendChild(extra);
      }
      button.appendChild(tagsRow);
    }

    fragment.appendChild(button);
  }

  els.noteList.appendChild(fragment);
  els.noteList.scrollTop = scrollTop;
}

function syncSelectedNotePreview() {
  const note = selectedNote();
  if (!note) return;

  const title = displayNoteTitle(note);
  els.noteTitle.textContent = title;
  els.noteMeta.textContent = `Modificada ${formatDate(note.date_updated || note.date_created)}`;

  const activeTitle = els.noteList.querySelector('.note-item.active .note-title');
  if (activeTitle) {
    activeTitle.textContent = title;
  }
}

function renderNoteOrgBar(note, isTrash) {
  if (!els.noteOrgBar) return;
  const hasNote = Boolean(note);
  const hasFolder = Boolean(note?.carpeta);
  const tags = note?.etiquetas || [];
  const hasTags = tags.length > 0;
  const showBar = hasNote && (!isTrash || hasFolder || hasTags);
  els.noteOrgBar.classList.toggle('hidden', !showBar);
  if (!showBar) return;

  const folderSection = els.noteOrgBar.querySelector('.org-folder');
  const tagsSection = els.noteOrgBar.querySelector('.org-tags');
  const divider = els.noteOrgBar.querySelector('.org-divider');

  const showFolder = !isTrash || hasFolder;
  const showTags = !isTrash || hasTags;

  folderSection?.classList.toggle('hidden', !showFolder);
  tagsSection?.classList.toggle('hidden', !showTags);
  divider?.classList.toggle('hidden', !(showFolder && showTags));

  if (els.noteFolderInput) {
    els.noteFolderInput.readOnly = isTrash;
    if (document.activeElement !== els.noteFolderInput) {
      els.noteFolderInput.value = note.carpeta || '';
    }
  }
  if (els.clearNoteFolder) {
    els.clearNoteFolder.classList.toggle('hidden', isTrash || !hasFolder);
  }

  if (els.noteTagsList) {
    els.noteTagsList.innerHTML = '';
    const fragment = document.createDocumentFragment();
    for (const tag of tags) {
      const pill = document.createElement('span');
      pill.className = `org-tag-pill${isTrash ? ' org-tag-pill--readonly' : ''}`;
      const label = document.createElement('span');
      label.textContent = `#${tag}`;
      pill.appendChild(label);

      if (!isTrash) {
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'org-tag-remove';
        removeBtn.dataset.tag = tag;
        removeBtn.setAttribute('aria-label', `Quitar etiqueta ${tag}`);
        removeBtn.title = `Quitar #${tag}`;
        removeBtn.innerHTML =
          '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
        pill.appendChild(removeBtn);
      }

      fragment.appendChild(pill);
    }
    els.noteTagsList.appendChild(fragment);
  }

  if (els.noteTagInput) {
    els.noteTagInput.classList.toggle('hidden', isTrash);
  }
}

function renderEditor() {
  const note = selectedNote();
  const hasNote = Boolean(note);
  const isTrash = state.view === 'trash';
  const isRestoring = hasNote && state.restoringIds.has(note.id);
  const isPinned = Boolean(note?.fijada);

  if (hasNote) {
    syncSelectedNotePreview();
  } else if (isTrash) {
    els.noteTitle.textContent = 'Papelera';
    els.noteMeta.textContent = 'Selecciona una nota eliminada para revisarla o restaurarla.';
    if (els.emptyTitle) {
      els.emptyTitle.textContent = state.notes.length
        ? 'Sin nota seleccionada'
        : 'La papelera está vacía';
    }
    if (els.emptyDescription) {
      els.emptyDescription.textContent =
        'Las notas que elimines aparecerán aquí para que puedas recuperarlas cuando quieras.';
    }
  } else {
    els.noteTitle.textContent = 'Selecciona una nota';
    els.noteMeta.textContent = 'Crea una nueva nota desde la barra lateral.';
    if (els.emptyTitle) {
      els.emptyTitle.textContent = 'Sin notas abiertas';
    }
    if (els.emptyDescription) {
      els.emptyDescription.textContent =
        'Crea una nota nueva o selecciona una de la barra lateral para empezar a escribir.';
    }
  }

  els.emptyState.classList.toggle('hidden', hasNote);
  els.emptyNewNote?.classList.toggle('hidden', isTrash);
  els.emptyBackNotes?.classList.toggle('hidden', !isTrash);
  els.editorWrap.classList.toggle('hidden', !hasNote);
  els.trashBanner?.classList.toggle('hidden', !(isTrash && hasNote));
  els.editor.readOnly = isTrash;

  if (els.pinNote) {
    els.pinNote.classList.toggle('hidden', isTrash);
    els.pinNote.disabled = !hasNote || isTrash || state.metaSavingByNote.has(note?.id);
    els.pinNote.classList.toggle('is-pinned', hasNote && isPinned);
    els.pinNote.setAttribute('aria-pressed', String(hasNote && isPinned));
    const pinLabel = isPinned ? 'Desfijar nota' : 'Fijar nota';
    els.pinNote.setAttribute('aria-label', pinLabel);
    els.pinNote.setAttribute('title', pinLabel);
  }

  els.deleteNote.classList.toggle('hidden', isTrash);
  els.deleteNote.disabled = !hasNote || isTrash;

  if (els.restoreNote) {
    els.restoreNote.classList.toggle('hidden', !isTrash);
    els.restoreNote.disabled = !hasNote || !isTrash || isRestoring;
  }
  if (els.restoreBannerBtn) {
    els.restoreBannerBtn.disabled = !hasNote || !isTrash || isRestoring;
  }

  renderNoteOrgBar(note, isTrash);

  if (hasNote && els.editor.value !== state.draft) {
    els.editor.value = state.draft;
  }
}

function renderAuthState() {
  if (state.token && !state.authLoading) {
    showApp();
  } else {
    showLogin();
  }
}

function render() {
  renderNotesList();
  renderEditor();
}

async function apiRequest(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) headers.set('Authorization', `Bearer ${state.token}`);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers
  });

  if (response.status === 401) {
    clearSession();
    renderAuthState();
    setLoginError('La sesión expiró. Vuelve a entrar.');
    throw new Error('Sesión expirada');
  }

  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json() : await response.text();

  if (!response.ok) {
    const message =
      payload?.errors?.[0]?.message ||
      payload?.message ||
      (typeof payload === 'string' ? payload : 'Error de API');
    throw new Error(message);
  }

  return payload;
}

async function login(nombre, password) {
  const response = await fetch(`${API_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nombre, password })
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.errors?.[0]?.message || 'No se pudo iniciar sesión');
  }

  state.token = data.token;
  state.tokenExpiresAt = parseExpiresAt(data.expires_at);
  saveSession();
}

async function logoutRemote(token) {
  if (!token) return;
  try {
    await fetch(`${API_BASE}/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
  } catch {
    // Ignorar error de red al cerrar sesión
  }
}

function cancelQueuedSave(noteId) {
  if (state.saveTimers.has(noteId)) {
    clearTimeout(state.saveTimers.get(noteId));
    state.saveTimers.delete(noteId);
  }
}

function removePendingSave(noteId) {
  cancelQueuedSave(noteId);
  state.savingByNote.delete(noteId);
}

async function createNote() {
  if (state.creatingNote) return;
  state.creatingNote = true;
  setStatus('Creando nota...', 'neutral');

  try {
    const now = nowSqlDateTime();
    const payload = {
      nota: '',
      titulo: storedNoteTitleFromBody('Sin contenido'),
      fijada: false,
      date_created: now,
      date_updated: now
    };
    if (state.activeFolder && state.activeFolder !== '__none__') {
      payload.carpeta = state.activeFolder;
    }
    if (state.activeTag) {
      const existingTag = collectTagStats().find((t) => t.key === state.activeTag);
      payload.etiquetas = serializeTags([existingTag ? existingTag.label : state.activeTag]);
    }
    if (state.pinnedOnly) {
      state.pinnedOnly = false;
    }
    const response = await apiRequest(`/items/${COLLECTION}`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    const note = normalizeNote(response.data);
    upsertNote(note);
    await selectNote(note.id, { focus: true, preserveDraft: false, skipStatus: true });
    setStatus('Sin cambios', 'neutral');
  } catch (error) {
    setStatus('No se pudo crear la nota', 'error');
    showToast({
      message: error.message || 'No se pudo crear la nota',
      tone: 'error',
      duration: 6000
    });
  } finally {
    state.creatingNote = false;
    render();
  }
}

function queueSave(noteId, content) {
  if (!noteId) return;

  if (state.saveTimers.has(noteId)) {
    clearTimeout(state.saveTimers.get(noteId));
  }

  const timer = setTimeout(() => {
    state.saveTimers.delete(noteId);
    persistNote(noteId, content).catch((error) => {
      console.error(error);
    });
  }, SAVE_DEBOUNCE_MS);

  state.saveTimers.set(noteId, timer);
}

function immediateSave(noteId, content) {
  if (!noteId) return;
  removePendingSave(noteId);
  persistNote(noteId, content).catch((error) => {
    console.error(error);
  });
}

async function persistNote(noteId, content) {
  const note = state.notes.find((item) => item.id === noteId);
  const current = state.currentNote?.id === noteId ? state.currentNote : note;
  if (!current) return;

  const nextTitle = storedNoteTitleFromBody(content);

  if (current.nota === content && current.titulo === nextTitle && current.date_updated) {
    if (state.selectedId === noteId) {
      state.lastSavedDraft = content;
      setStatus('Sin cambios', 'neutral');
    }
    return;
  }

  const currentGeneration = (state.savingByNote.get(noteId) || 0) + 1;
  state.savingByNote.set(noteId, currentGeneration);
  if (state.selectedId === noteId) {
    setStatus('Guardando...', 'neutral');
  }

  try {
    const original = state.originalSnapshots.get(noteId);
    const revertedToOriginal =
      Boolean(original) &&
      content === original.nota &&
      nextTitle === original.titulo &&
      Boolean(original.date_updated);
    const nextDateUpdated = revertedToOriginal ? original.date_updated : nowSqlDateTime();

    const response = await apiRequest(`/items/${COLLECTION}/${noteId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        nota: content,
        titulo: nextTitle,
        date_updated: nextDateUpdated
      })
    });

    if (state.savingByNote.get(noteId) !== currentGeneration) {
      return;
    }

    if (state.removedNoteIds.has(noteId)) {
      return;
    }

    const saved = normalizeNote(response.data);
    upsertNote(saved);

    if (state.selectedId === noteId) {
      state.lastSavedDraft = content;
      renderEditor();

      // El usuario pudo seguir editando (o deshacer) mientras la petición
      // estaba en curso. Conservamos su borrador y programamos su guardado.
      if (state.draft !== content) {
        setStatus('Cambios pendientes', 'pending');
        queueSave(noteId, state.draft);
      }
    }
    if (state.searchQuery.trim()) {
      await loadNotesList();
    } else {
      renderNotesList();
    }
    if (state.selectedId === noteId && state.draft === content) {
      setStatus('Guardado', 'success');
    }
  } catch (error) {
    if (state.savingByNote.get(noteId) !== currentGeneration) {
      return;
    }

    if (state.selectedId === noteId) {
      setStatus('Error al guardar', 'error');
    }

    console.error(error);
    const retryContent = content;
    if (noteId === state.selectedId && els.editor.value === retryContent) {
      if (state.saveTimers.has(noteId)) {
        clearTimeout(state.saveTimers.get(noteId));
      }
      const retryTimer = setTimeout(() => {
        state.saveTimers.delete(noteId);
        persistNote(noteId, retryContent).catch((retryError) => console.error(retryError));
      }, RETRY_DELAY_MS);
      state.saveTimers.set(noteId, retryTimer);
    }
  }
}

function upsertNote(saved) {
  if (!saved) return;
  const existingIndex = state.notes.findIndex((note) => note.id === saved.id);
  if (existingIndex === -1) {
    state.notes.push(saved);
  } else {
    state.notes.splice(existingIndex, 1, saved);
  }
  state.notes = [...state.notes].sort((a, b) => compareNotes(a, b, state.view));

  if (state.currentNote?.id === saved.id) {
    state.currentNote = saved;
  }
}

async function patchNoteMeta(noteId, patch, { statusLabel = '' } = {}) {
  if (!noteId || state.view !== 'active') return false;
  const existing =
    state.currentNote?.id === noteId
      ? state.currentNote
      : state.notes.find((item) => item.id === noteId);
  if (!existing) return false;

  state.metaSavingByNote.add(noteId);
  renderEditor();

  try {
    const response = await apiRequest(`/items/${COLLECTION}/${noteId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch)
    });

    const updated = response?.data
      ? normalizeNote({ ...existing, ...response.data })
      : normalizeNote({ ...existing, ...patch });

    if (!state.removedNoteIds.has(noteId)) {
      upsertNote(updated);
      if (state.selectedId === noteId && statusLabel && state.draft === state.lastSavedDraft) {
        setStatus(statusLabel, 'success');
      }
    }
    return true;
  } catch (error) {
    console.error(error);
    showToast({
      message: error.message || 'No se pudieron guardar los cambios de organización',
      tone: 'error',
      duration: 6000
    });
    return false;
  } finally {
    state.metaSavingByNote.delete(noteId);
    render();
  }
}

function togglePinCurrentNote() {
  if (state.view !== 'active') return;
  const note = selectedNote();
  if (!note || state.metaSavingByNote.has(note.id)) return;
  const nextPinned = !note.fijada;
  patchNoteMeta(note.id, { fijada: nextPinned }, { statusLabel: nextPinned ? 'Nota fijada' : 'Nota desfijada' });
}

function commitFolderChange(rawValue) {
  if (state.view !== 'active') return;
  const note = selectedNote();
  if (!note || state.metaSavingByNote.has(note.id)) return;
  const nextFolder = normalizeFolder(rawValue);
  if (nextFolder === (note.carpeta || null)) {
    if (els.noteFolderInput) els.noteFolderInput.value = note.carpeta || '';
    return;
  }
  patchNoteMeta(note.id, { carpeta: nextFolder }, { statusLabel: nextFolder ? 'Carpeta actualizada' : 'Carpeta quitada' });
}

function addTagToCurrentNote(rawValue) {
  if (state.view !== 'active') return;
  const note = selectedNote();
  if (!note) return;
  const cleaned = normalizeTag(rawValue);
  if (els.noteTagInput) els.noteTagInput.value = '';
  if (!cleaned) return;

  const currentTags = note.etiquetas || [];
  if (currentTags.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
    return;
  }

  const nextTags = [...currentTags, cleaned];
  const serialized = serializeTags(nextTags);
  if (serialized && serialized.length > MAX_TAGS_COLUMN_LENGTH) {
    showToast({
      message: 'Has alcanzado el límite máximo de etiquetas para esta nota',
      tone: 'warm',
      duration: 4500
    });
    return;
  }

  patchNoteMeta(note.id, { etiquetas: serialized }, { statusLabel: 'Etiqueta añadida' });
}

function removeTagFromCurrentNote(tagToRemove) {
  if (state.view !== 'active') return;
  const note = selectedNote();
  if (!note || !tagToRemove) return;
  const targetKey = tagToRemove.toLowerCase();
  const nextTags = (note.etiquetas || []).filter((t) => t.toLowerCase() !== targetKey);
  if (nextTags.length === (note.etiquetas || []).length) return;
  patchNoteMeta(note.id, { etiquetas: serializeTags(nextTags) }, { statusLabel: 'Etiqueta quitada' });
}

async function selectNote(id, options = {}) {
  const { focus = true, skipStatus = false } = options;
  if (!state.notes.some((item) => item.id === id) && state.currentNote?.id !== id) return;

  const viewAtStart = state.view;
  const isTrash = viewAtStart === 'trash';
  const current = selectedNote();
  if (!isTrash && current && current.id !== id && current.id && state.draft !== state.lastSavedDraft) {
    immediateSave(current.id, state.draft);
  }

  const token = ++state.selectionToken;
  if (!skipStatus) {
    setStatus('Cargando nota...', 'neutral');
  }

  let note;
  try {
    note =
      state.currentNote?.id === id
        ? state.currentNote
        : await fetchNoteById(id, { allowDeleted: isTrash });
  } catch (error) {
    console.error(error);
    if (token === state.selectionToken && viewAtStart === state.view) {
      setStatus('No se pudo cargar', 'error');
      showToast({
        message: error.message || 'No se pudo cargar la nota',
        tone: 'error',
        duration: 6000
      });
    }
    return;
  }

  if (!state.token) return;
  if (token !== state.selectionToken || viewAtStart !== state.view) return;

  state.selectedId = id;
  state.currentNote = note;
  if (!isTrash && !state.originalSnapshots.has(id)) {
    state.originalSnapshots.set(id, {
      nota: note.nota || '',
      titulo: storedNoteTitleFromBody(note.nota || ''),
      date_updated: note.date_updated || null
    });
  }
  state.draft = note.nota || '';
  state.lastSavedDraft = state.draft;
  els.editor.value = state.draft;
  setStatus(isTrash ? 'En papelera' : 'Sin cambios', isTrash ? 'pending' : 'neutral');
  render();

  if (focus && !isTrash) {
    requestAnimationFrame(() => els.editor.focus());
  }
}

async function switchView(nextView, { selectFirst = true } = {}) {
  const target = nextView === 'trash' ? 'trash' : 'active';
  if (target === state.view) return;

  if (state.view === 'active' && state.selectedId && state.draft !== state.lastSavedDraft) {
    immediateSave(state.selectedId, state.draft);
  }

  if (state.searchTimer) {
    clearTimeout(state.searchTimer);
    state.searchTimer = null;
  }

  state.view = target;
  state.pinnedOnly = false;
  state.activeFolder = '';
  state.activeTag = '';
  state.selectedId = null;
  state.currentNote = null;
  state.draft = '';
  state.lastSavedDraft = '';
  state.notes = [];
  els.editor.value = '';
  els.search.value = '';
  state.searchQuery = '';
  syncSearchClearButton();
  syncViewTabs();

  try {
    await loadNotesList({ selectFirst });
  } catch (error) {
    console.error(error);
    setStatus('No se pudo cargar el listado', 'error');
    showToast({
      message: error.message || 'No se pudo cargar el listado',
      tone: 'error',
      duration: 6000
    });
  }
}

async function openRestoredNote(noteId) {
  await switchView('active', { selectFirst: false });
  if (!state.token) return;
  if (state.notes.some((item) => item.id === noteId)) {
    await selectNote(noteId, { focus: true, skipStatus: true });
    setStatus('Sin cambios', 'neutral');
  }
}

async function restoreNote(noteId, { fromUndo = false } = {}) {
  if (!noteId || state.restoringIds.has(noteId)) return;
  state.restoringIds.add(noteId);
  state.removedNoteIds.delete(noteId);
  renderEditor();

  const wasSelectedInTrash = state.view === 'trash' && state.selectedId === noteId;
  if (wasSelectedInTrash) {
    setStatus('Restaurando nota...', 'neutral');
  }

  try {
    const response = await apiRequest(`/items/${COLLECTION}/${noteId}`, {
      method: 'PATCH',
      body: JSON.stringify({ eliminada: false })
    });

    const restored = normalizeNote(response?.data || response);
    dismissToastsByKey(`trash-undo-${noteId}`);

    if (fromUndo && state.view === 'active') {
      if (state.searchQuery.trim()) {
        await loadNotesList();
        if (state.notes.some((item) => item.id === restored.id)) {
          await selectNote(restored.id, { focus: false, skipStatus: true });
        }
      } else {
        upsertNote(restored);
        state.currentNote = restored;
        await selectNote(restored.id, { focus: false, skipStatus: true });
      }
      setStatus('Nota restaurada', 'success');
      showToast({
        message: 'Nota restaurada',
        tone: 'success',
        duration: 3500
      });
      return;
    }

    if (state.view === 'trash') {
      updateNotesAfterRemoval(noteId);
      const remaining = sortedNoteSummaries();
      if (wasSelectedInTrash) {
        if (remaining.length) {
          state.selectedId = null;
          state.draft = '';
          state.lastSavedDraft = '';
          await selectNote(remaining[0].id, { focus: false, skipStatus: true });
          setStatus('En papelera', 'pending');
        } else {
          state.selectedId = null;
          state.draft = '';
          state.lastSavedDraft = '';
          els.editor.value = '';
          setStatus('Papelera vacía', 'neutral');
          render();
        }
      } else {
        renderNotesList();
      }
      showToast({
        message: 'Nota restaurada',
        tone: 'success',
        duration: 5500,
        actionLabel: 'Abrir',
        onAction: () => openRestoredNote(noteId)
      });
      return;
    }

    if (state.view === 'active') {
      if (state.searchQuery.trim()) {
        await loadNotesList();
      } else {
        upsertNote(restored);
        renderNotesList();
      }
      showToast({
        message: 'Nota restaurada',
        tone: 'success',
        duration: 3500
      });
    }
  } catch (error) {
    console.error(error);
    if (fromUndo) {
      state.removedNoteIds.add(noteId);
    }
    if (wasSelectedInTrash) {
      setStatus('No se pudo restaurar', 'error');
    }
    showToast({
      message: error.message || 'No se pudo restaurar la nota',
      tone: 'error',
      duration: 6000
    });
  } finally {
    state.restoringIds.delete(noteId);
    renderEditor();
  }
}

async function deleteSelectedNote() {
  if (state.view !== 'active') return;
  const note = selectedNote();
  if (!note) return;

  const label = displayNoteTitle(note);
  const confirmed = await confirmAction({
    title: 'Mover a la papelera',
    message: `La nota «${label}» se moverá a la papelera. Podrás recuperarla cuando quieras.`,
    confirmLabel: 'Mover a la papelera',
    cancelLabel: 'Cancelar'
  });
  if (!confirmed) return;

  const noteId = note.id;
  setStatus('Eliminando nota...', 'neutral');
  state.removedNoteIds.add(noteId);
  state.originalSnapshots.delete(noteId);
  removePendingSave(noteId);

  try {
    await apiRequest(`/items/${COLLECTION}/${noteId}`, {
      method: 'PATCH',
      body: JSON.stringify({ eliminada: true })
    });

    updateNotesAfterRemoval(noteId);
    const remaining = sortedNoteSummaries();

    if (remaining.length) {
      const next = remaining[0];
      state.selectedId = null;
      state.draft = '';
      state.lastSavedDraft = '';
      await selectNote(next.id, { focus: false, skipStatus: true });
      setStatus('Nota eliminada', 'success');
    } else {
      state.selectedId = null;
      state.draft = '';
      state.lastSavedDraft = '';
      els.editor.value = '';
      setStatus('Nota eliminada', 'success');
      render();
    }

    showToast({
      key: `trash-undo-${noteId}`,
      message: 'Nota movida a la papelera',
      tone: 'neutral',
      actionLabel: 'Deshacer',
      duration: 7000,
      onAction: () => restoreNote(noteId, { fromUndo: true })
    });
  } catch (error) {
    console.error(error);
    state.removedNoteIds.delete(noteId);
    setStatus('No se pudo eliminar', 'error');
    showToast({
      message: error.message || 'No se pudo eliminar la nota',
      tone: 'error',
      duration: 6000
    });
  }
}

function handleEditorInput() {
  if (state.view === 'trash' || !state.selectedId) return;
  state.draft = els.editor.value;
  syncSelectedNotePreview();

  // Si se ha deshecho una edición y el texto vuelve exactamente a la versión
  // guardada, no hay nada que enviar. Esto también cancela el autoguardado
  // que hubiera quedado programado para el cambio accidental.
  if (state.draft === state.lastSavedDraft) {
    cancelQueuedSave(state.selectedId);
    setStatus('Sin cambios', 'neutral');
    return;
  }

  setStatus('Cambios pendientes', 'pending');
  queueSave(state.selectedId, state.draft);
}

function replaceEditorSelection(value, selectionStart, selectionEnd) {
  els.editor.setRangeText(value, selectionStart, selectionEnd, 'end');
  handleEditorInput();
}

function indentEditorSelection() {
  const { value, selectionStart, selectionEnd } = els.editor;
  const lineStart = value.lastIndexOf('\n', selectionStart - 1) + 1;

  if (selectionStart === selectionEnd) {
    replaceEditorSelection(EDITOR_TAB, selectionStart, selectionEnd);
    return;
  }

  const selectedText = value.slice(lineStart, selectionEnd);
  const indentedText = selectedText.replace(/^/gm, EDITOR_TAB);
  replaceEditorSelection(indentedText, lineStart, selectionEnd);
  els.editor.setSelectionRange(selectionStart + EDITOR_TAB.length, lineStart + indentedText.length);
}

function outdentEditorSelection() {
  const { value, selectionStart, selectionEnd } = els.editor;
  const lineStart = value.lastIndexOf('\n', selectionStart - 1) + 1;
  const selectedText = value.slice(lineStart, selectionEnd);
  let removedBeforeSelection = 0;
  let removedTotal = 0;

  const outdentedText = selectedText.replace(/^\t|^ {1,4}/gm, (match, offset) => {
    if (lineStart + offset < selectionStart) {
      removedBeforeSelection += match.length;
    }
    removedTotal += match.length;
    return '';
  });

  if (!removedTotal) return;

  replaceEditorSelection(outdentedText, lineStart, selectionEnd);
  els.editor.setSelectionRange(
    Math.max(lineStart, selectionStart - removedBeforeSelection),
    Math.max(lineStart, selectionEnd - removedTotal)
  );
}

function handleEditorKeydown(event) {
  if (state.view === 'trash') return;
  if (event.key !== 'Tab') return;
  event.preventDefault();

  if (event.shiftKey) {
    outdentEditorSelection();
  } else {
    indentEditorSelection();
  }
}

function scheduleSearchReload() {
  if (state.searchTimer) {
    clearTimeout(state.searchTimer);
  }

  state.searchTimer = setTimeout(() => {
    state.searchTimer = null;
    loadNotesList().catch((error) => {
      console.error(error);
      setStatus('No se pudo buscar', 'error');
    });
  }, SEARCH_DEBOUNCE_MS);
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  setLoginError('');
  setAuthLoading(true);
  const usuario = els.usuario.value.trim();
  const password = els.password.value;

  if (!usuario || !password) {
    setAuthLoading(false);
    setLoginError('Rellena el usuario y la contraseña.');
    return;
  }

  try {
    await login(usuario, password);
  } catch (error) {
    console.error(error);
    clearSession();
    setAuthLoading(false);
    renderAuthState();
    setLoginError(error.message);
    return;
  }

  try {
    await loadNotesList({ selectFirst: true });
  } catch (error) {
    console.error(error);
    setStatus('No se pudo cargar el listado', 'error');
  } finally {
    setAuthLoading(false);
    renderAuthState();
  }
}

function wireEvents() {
  for (const button of els.themeToggles) {
    button.addEventListener('click', toggleTheme);
  }
  els.loginForm.addEventListener('submit', handleLoginSubmit);
  if (els.togglePassword) {
    els.togglePassword.addEventListener('click', () => {
      const show = els.password.type === 'password';
      els.password.type = show ? 'text' : 'password';
      els.togglePassword.setAttribute('aria-pressed', String(show));
      els.togglePassword.setAttribute('aria-label', show ? 'Ocultar contraseña' : 'Mostrar contraseña');
      els.togglePassword.querySelector('.icon-eye')?.classList.toggle('hidden', show);
      els.togglePassword.querySelector('.icon-eye-off')?.classList.toggle('hidden', !show);
    });
  }
  els.tabActive?.addEventListener('click', () => {
    switchView('active');
  });
  els.tabTrash?.addEventListener('click', () => {
    switchView('trash');
  });
  els.folderFilter?.addEventListener('change', () => {
    state.activeFolder = els.folderFilter.value;
    renderNotesList();
  });
  els.filterPinned?.addEventListener('click', () => {
    state.pinnedOnly = !state.pinnedOnly;
    renderNotesList();
  });
  els.tagFilterStrip?.addEventListener('click', (event) => {
    const chip = event.target.closest('.tag-filter-chip');
    if (!chip || !chip.dataset.tag) return;
    const clicked = chip.dataset.tag;
    state.activeTag = state.activeTag === clicked ? '' : clicked;
    renderNotesList();
  });
  els.pinNote?.addEventListener('click', togglePinCurrentNote);
  els.noteFolderInput?.addEventListener('change', () => {
    commitFolderChange(els.noteFolderInput.value);
  });
  els.noteFolderInput?.addEventListener('blur', () => {
    commitFolderChange(els.noteFolderInput.value);
  });
  els.noteFolderInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      els.noteFolderInput.blur();
    } else if (event.key === 'Escape') {
      const note = selectedNote();
      els.noteFolderInput.value = note?.carpeta || '';
      els.noteFolderInput.blur();
    }
  });
  els.clearNoteFolder?.addEventListener('click', () => {
    commitFolderChange('');
  });
  els.noteTagInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      addTagToCurrentNote(els.noteTagInput.value);
    } else if (event.key === 'Backspace' && !els.noteTagInput.value) {
      const note = selectedNote();
      const tags = note?.etiquetas || [];
      if (tags.length) {
        removeTagFromCurrentNote(tags[tags.length - 1]);
      }
    }
  });
  els.noteTagInput?.addEventListener('change', () => {
    if (els.noteTagInput.value.trim()) {
      addTagToCurrentNote(els.noteTagInput.value);
    }
  });
  els.noteTagInput?.addEventListener('blur', () => {
    if (els.noteTagInput.value.trim()) {
      addTagToCurrentNote(els.noteTagInput.value);
    }
  });
  els.noteTagsList?.addEventListener('click', (event) => {
    const removeBtn = event.target.closest('.org-tag-remove');
    if (!removeBtn || !removeBtn.dataset.tag) return;
    removeTagFromCurrentNote(removeBtn.dataset.tag);
  });
  els.noteList.addEventListener('click', (event) => {
    const item = event.target.closest('.note-item');
    if (!item || !item.dataset.id) return;
    selectNote(Number(item.dataset.id));
  });
  els.search.addEventListener('input', () => {
    state.searchQuery = els.search.value;
    syncSearchClearButton();
    scheduleSearchReload();
  });
  if (els.clearSearch) {
    els.clearSearch.addEventListener('click', () => {
      els.search.value = '';
      state.searchQuery = '';
      syncSearchClearButton();
      if (state.searchTimer) {
        clearTimeout(state.searchTimer);
        state.searchTimer = null;
      }
      loadNotesList().catch((error) => {
        console.error(error);
        setStatus('No se pudo buscar', 'error');
      });
      els.search.focus();
    });
  }
  els.newNote.addEventListener('click', async () => {
    if (state.view === 'trash') {
      await switchView('active', { selectFirst: false });
      if (!state.token) return;
    } else if (state.selectedId && state.draft !== state.lastSavedDraft) {
      immediateSave(state.selectedId, state.draft);
    }
    createNote();
  });
  els.emptyNewNote.addEventListener('click', createNote);
  els.emptyBackNotes?.addEventListener('click', () => {
    switchView('active');
  });
  els.restoreNote?.addEventListener('click', () => {
    if (state.selectedId) restoreNote(state.selectedId);
  });
  els.restoreBannerBtn?.addEventListener('click', () => {
    if (state.selectedId) restoreNote(state.selectedId);
  });
  els.deleteNote.addEventListener('click', deleteSelectedNote);
  els.confirmCancel?.addEventListener('click', () => closeConfirmModal(false));
  els.confirmAccept?.addEventListener('click', () => closeConfirmModal(true));
  els.confirmModal?.addEventListener('click', (event) => {
    if (event.target === els.confirmModal) {
      closeConfirmModal(false);
    }
  });
  els.logout.addEventListener('click', () => {
    const token = state.token;
    clearSession();
    logoutRemote(token);
    state.authLoading = false;
    state.notes = [];
    state.currentNote = null;
    state.selectedId = null;
    state.searchQuery = '';
    els.search.value = '';
    syncSearchClearButton();
    state.draft = '';
    state.lastSavedDraft = '';
    els.editor.value = '';
    els.appView.classList.remove('revealed');
    renderAuthState();
    render();
  });
  els.editor.addEventListener('input', handleEditorInput);
  els.editor.addEventListener('keydown', handleEditorKeydown);
}

async function bootstrap() {
  initTheme();
  wireEvents();
  syncViewTabs();
  syncSearchClearButton();
  renderAuthState();
  render();

  const stored = loadSession();
  if (!stored || (stored.tokenExpiresAt && Date.now() >= stored.tokenExpiresAt)) {
    if (stored) clearSession();
    showLogin();
    return;
  }

  setAuthLoading(true);
  state.token = stored.token;
  state.tokenExpiresAt = stored.tokenExpiresAt || 0;
  renderAuthState();

  try {
    await apiRequest('/auth/me');
  } catch (error) {
    console.error(error);
    clearSession();
    setAuthLoading(false);
    renderAuthState();
    setLoginError('La sesión anterior ya no es válida. Vuelve a entrar.');
    showLogin();
    return;
  }

  try {
    await loadNotesList({ selectFirst: true });
  } catch (error) {
    console.error(error);
    setStatus('No se pudo cargar el listado', 'error');
  } finally {
    setAuthLoading(false);
    renderAuthState();
  }
}

bootstrap().catch((error) => {
  console.error(error);
  setLoginError(error.message);
  showLogin();
});
