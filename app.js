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
  noteList: document.getElementById('note-list'),
  notesCount: document.getElementById('notes-count'),
  search: document.getElementById('search'),
  clearSearch: document.getElementById('clear-search'),
  newNote: document.getElementById('new-note'),
  emptyNewNote: document.getElementById('empty-new-note'),
  logout: document.getElementById('logout'),
  noteTitle: document.getElementById('note-title'),
  noteMeta: document.getElementById('note-meta'),
  saveStatus: document.getElementById('save-status'),
  deleteNote: document.getElementById('delete-note'),
  emptyState: document.getElementById('empty-state'),
  editorWrap: document.getElementById('editor-wrap'),
  editor: document.getElementById('editor')
};

const state = {
  token: null,
  tokenExpiresAt: 0,
  notes: [],
  currentNote: null,
  selectedId: null,
  searchQuery: '',
  draft: '',
  lastSavedDraft: '',
  loadingNotes: false,
  authLoading: false,
  creatingNote: false,
  savingByNote: new Map(),
  saveTimers: new Map(),
  originalSnapshots: new Map(),
  removedNoteIds: new Set(),
  searchTimer: null,
  notesLoadToken: 0,
  selectionToken: 0
};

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
  state.notesLoadToken += 1;
  state.removedNoteIds.clear();
  state.originalSnapshots.clear();
  state.currentNote = null;
  localStorage.removeItem(STORAGE_KEY);
  if (state.searchTimer) {
    clearTimeout(state.searchTimer);
    state.searchTimer = null;
  }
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

function buildNotesQuery({ page = 1, search = '' } = {}) {
  const query = new URLSearchParams({
    fields: 'id,titulo,date_updated,eliminada',
    sort: '-date_updated,-date_created',
    limit: String(MAX_PAGE_SIZE),
    page: String(page),
    'filter[eliminada][_eq]': 'false'
  });

  const normalizedSearch = search.trim();
  if (normalizedSearch) {
    query.set('filter[_or][0][titulo][_icontains]', normalizedSearch);
    query.set('filter[_or][1][nota][_icontains]', normalizedSearch);
  }

  return query;
}

async function fetchNotesPage({ page = 1, search = '' } = {}) {
  const response = await apiRequest(`/items/${COLLECTION}?${buildNotesQuery({ page, search }).toString()}`);
  return Array.isArray(response?.data)
    ? response.data.map(normalizeNote).filter((note) => note?.eliminada !== true)
    : [];
}

async function fetchAllNotes({ search = '' } = {}) {
  let page = 1;
  const items = [];

  while (true) {
    const pageItems = await fetchNotesPage({ page, search });
    items.push(...pageItems);
    if (pageItems.length < MAX_PAGE_SIZE) break;
    page += 1;
  }

  return items;
}

async function fetchNoteById(noteId) {
  const response = await apiRequest(`/items/${COLLECTION}/${noteId}`);
  const note = normalizeNote(response?.data || response);
  if (note?.eliminada) {
    throw new Error('La nota fue eliminada');
  }
  return note;
}

async function loadNotesList({ selectFirst = false } = {}) {
  const loadToken = ++state.notesLoadToken;
  state.loadingNotes = true;
  render();
  const search = state.searchQuery.trim();
  const searching = Boolean(search);

  try {
    const notes = search ? await fetchNotesPage({ page: 1, search }) : await fetchAllNotes();
    if (!state.token) return;
    if (loadToken !== state.notesLoadToken) return;

    state.notes = notes;

    if (selectFirst && !searching && !state.selectedId && state.notes.length) {
      if (loadToken !== state.notesLoadToken) return;
      await selectNote(state.notes[0].id, { focus: false, skipStatus: true });
      if (loadToken !== state.notesLoadToken) return;
    }

    if (loadToken !== state.notesLoadToken) return;

    if (!state.notes.length && !state.selectedId) {
      state.currentNote = null;
      state.draft = '';
      state.lastSavedDraft = '';
      setStatus(searching ? 'Sin coincidencias' : 'Sin notas', 'neutral');
    } else if (!state.notes.length && searching) {
      setStatus('Sin coincidencias', 'neutral');
    } else if (searching) {
      setStatus(`${state.notes.length} resultado${state.notes.length === 1 ? '' : 's'}`, 'neutral');
    } else {
      setStatus('Sin cambios', 'neutral');
    }

    render();
  } finally {
    if (loadToken === state.notesLoadToken) {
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
  const loadingLabel = state.searchQuery.trim() ? 'Buscando...' : 'Cargando notas...';
  els.notesCount.textContent = `${items.length} nota${items.length === 1 ? '' : 's'}`;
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
    empty.textContent = state.searchQuery.trim()
      ? 'No hay coincidencias para esa búsqueda.'
      : 'Todavía no hay notas.';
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
  if (hasNote) {
    syncSelectedNotePreview();
  } else {
    els.noteTitle.textContent = 'Selecciona una nota';
    els.noteMeta.textContent = 'Crea una nueva nota desde la barra lateral.';
  }

  els.emptyState.classList.toggle('hidden', hasNote);
  els.editorWrap.classList.toggle('hidden', !hasNote);
  els.deleteNote.disabled = !hasNote;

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
    alert(error.message);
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

  const current = selectedNote();
  if (current && current.id !== id && current.id && state.draft !== state.lastSavedDraft) {
    immediateSave(current.id, state.draft);
  }

  const token = ++state.selectionToken;
  if (!skipStatus) {
    setStatus('Cargando nota...', 'neutral');
  }

  const note = state.currentNote?.id === id ? state.currentNote : await fetchNoteById(id);
  if (!state.token) return;
  if (token !== state.selectionToken) return;

  state.selectedId = id;
  state.currentNote = note;
  if (!state.originalSnapshots.has(id)) {
    state.originalSnapshots.set(id, {
      nota: note.nota || '',
      titulo: storedNoteTitleFromBody(note.nota || ''),
      date_updated: note.date_updated || null
    });
  }
  state.draft = note.nota || '';
  state.lastSavedDraft = state.draft;
  els.editor.value = state.draft;
  setStatus('Sin cambios', 'neutral');
  render();

  if (focus) {
    requestAnimationFrame(() => els.editor.focus());
  }
}

async function deleteSelectedNote() {
  const note = selectedNote();
  if (!note) return;

  const label = displayNoteTitle(note);
  const confirmed = confirm(`¿Eliminar la nota "${label}"? Dejará de aparecer en la aplicación.`);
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
  } catch (error) {
    console.error(error);
    state.removedNoteIds.delete(noteId);
    setStatus('No se pudo eliminar', 'error');
    alert(error.message);
  }
}

function handleEditorInput() {
  if (!state.selectedId) return;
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
  els.noteList.addEventListener('click', (event) => {
    const item = event.target.closest('.note-item');
    if (!item) return;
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
  els.newNote.addEventListener('click', () => {
    if (state.selectedId && state.draft !== state.lastSavedDraft) {
      immediateSave(state.selectedId, state.draft);
    }
    createNote();
  });
  els.emptyNewNote.addEventListener('click', createNote);
  els.deleteNote.addEventListener('click', deleteSelectedNote);
  els.logout.addEventListener('click', () => {
    const token = state.token;
    clearSession();
    logoutRemote(token);
    state.authLoading = false;
    state.notes = [];
    state.currentNote = null;
    state.selectedId = null;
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
