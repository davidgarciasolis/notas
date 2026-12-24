const API_BASE = 'https://api3.mueblesavenida.com';
const COLLECTION = 'notas';
const STORAGE_KEY = 'notas.api.session';
const THEME_STORAGE_KEY = 'notas.ui.theme';
// Espera antes de persistir una edición. Da tiempo a corregir o deshacer
// cambios accidentales sin alterar la fecha de modificación de la nota.
const SAVE_DEBOUNCE_MS = 3000;
const SEARCH_DEBOUNCE_MS = 350;
const MAX_TITLE_LENGTH = 80;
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
  newNote: document.getElementById('new-note'),
  emptyNewNote: document.getElementById('empty-new-note'),
  emptyBackNotes: document.getElementById('empty-back-notes'),
  logout: document.getElementById('logout'),
  editorPane: document.querySelector('.editor-pane'),
  noteTitle: document.getElementById('note-title'),
  noteMeta: document.getElementById('note-meta'),
  saveStatus: document.getElementById('save-status'),
  restoreNote: document.getElementById('restore-note'),
  deleteNote: document.getElementById('delete-note'),
  trashBanner: document.getElementById('trash-banner'),
  restoreBannerBtn: document.getElementById('restore-banner-btn'),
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
  draft: '',
  lastSavedDraft: '',
  loadingNotes: false,
  authLoading: false,
  creatingNote: false,
  restoringIds: new Set(),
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
  state.notesLoadToken += 1;
  state.removedNoteIds.clear();
  state.restoringIds.clear();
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

function normalizeNote(note) {
  if (!note) return null;
  const content = note.nota ?? '';
  const eliminada = note.eliminada === true || note.eliminada === 1 || note.eliminada === '1';
  return {
    ...note,
    eliminada,
    nota: content,
    titulo: (typeof note.titulo === 'string' && note.titulo.trim()) || noteTitleFromBody(content)
  };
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
    fields: 'id,titulo,date_updated,eliminada',
    sort: '-date_updated,-date_created',
    limit: String(MAX_PAGE_SIZE),
    page: String(page),
    'filter[eliminada][_eq]': view === 'trash' ? 'true' : 'false'
  });

  const normalizedSearch = search.trim();
  if (normalizedSearch) {
    query.set('filter[_or][0][titulo][_icontains]', normalizedSearch);
    query.set('filter[_or][1][nota][_icontains]', normalizedSearch);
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
  return [...state.notes].sort((a, b) => {
    const diff = effectiveDate(b) - effectiveDate(a);
    if (diff !== 0) return diff;
    return Number(b.id) - Number(a.id);
  });
}

function renderNotesList() {
  const items = state.notes;
  const scrollTop = els.noteList.scrollTop;
  const loading = state.loadingNotes;
  const isTrash = state.view === 'trash';
  const loadingLabel = state.searchQuery.trim()
    ? 'Buscando...'
    : isTrash
      ? 'Cargando papelera...'
      : 'Cargando notas...';
  els.notesCount.textContent = isTrash
    ? `${items.length} en papelera`
    : `${items.length} nota${items.length === 1 ? '' : 's'}`;
  els.notesCount.classList.toggle('is-loading', loading);
  els.noteList.classList.toggle('is-loading', loading);
  els.noteList.setAttribute('aria-busy', String(loading));
  els.noteList.dataset.loadingLabel = loading ? loadingLabel : '';

  if (loading && !items.length) {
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

  if (loading && items.length) {
    return;
  }

  els.noteList.innerHTML = '';

  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'note-list-empty';
    if (isTrash) {
      empty.textContent = state.searchQuery.trim()
        ? 'No hay coincidencias en la papelera.'
        : 'La papelera está vacía.';
    } else {
      empty.textContent = state.searchQuery.trim()
        ? 'No hay coincidencias para esa búsqueda.'
        : 'Todavía no hay notas.';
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

    const title = document.createElement('div');
    title.className = 'note-title';
    title.textContent = displayNoteTitle(note);

    const metaRow = document.createElement('div');
    metaRow.className = 'note-meta-row';

    const date = document.createElement('span');
    date.className = 'note-date';
    date.textContent = formatListDate(note.date_updated || note.date_created);

    metaRow.appendChild(date);
    button.append(title, metaRow);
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

function renderEditor() {
  const note = selectedNote();
  const hasNote = Boolean(note);
  const isTrash = state.view === 'trash';
  const isRestoring = hasNote && state.restoringIds.has(note.id);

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

  els.deleteNote.classList.toggle('hidden', isTrash);
  els.deleteNote.disabled = !hasNote || isTrash;

  if (els.restoreNote) {
    els.restoreNote.classList.toggle('hidden', !isTrash);
    els.restoreNote.disabled = !hasNote || !isTrash || isRestoring;
  }
  if (els.restoreBannerBtn) {
    els.restoreBannerBtn.disabled = !hasNote || !isTrash || isRestoring;
  }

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
    const response = await apiRequest(`/items/${COLLECTION}`, {
      method: 'POST',
      body: JSON.stringify({
        nota: '',
        titulo: storedNoteTitleFromBody('Sin contenido'),
        date_created: now,
        date_updated: now
      })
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
  state.notes = [...state.notes].sort((a, b) => {
    const diff = effectiveDate(b) - effectiveDate(a);
    if (diff !== 0) return diff;
    return Number(b.id) - Number(a.id);
  });

  if (state.currentNote?.id === saved.id) {
    state.currentNote = saved;
  }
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
