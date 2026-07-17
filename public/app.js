'use strict';

/* ============================================================
   Organiseur — logique côté navigateur (sans dépendance)
   ============================================================ */

const API = 'api.php';

let state = { version: 1, boards: [] };
let currentBoardId = null;
let saveTimer = null;

let draggingCardEl = null;
let draggingListEl = null;

/* ---------- Utilitaires ---------- */
const $  = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function uid(prefix) {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function currentBoard() {
  return state.boards.find(b => b.id === currentBoardId) || null;
}

function findCard(board, cardId) {
  for (const list of board.lists) {
    const c = list.cards.find(card => card.id === cardId);
    if (c) return c;
  }
  return null;
}

/* ---------- API / sauvegarde ---------- */
async function apiLoad() {
  const res = await fetch(`${API}?action=load`);
  if (!res.ok) throw new Error('Chargement impossible');
  return res.json();
}

async function apiSave(data) {
  const res = await fetch(`${API}?action=save`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw new Error('Sauvegarde impossible');
  return res.json();
}

function setSaveState(text, cls = '') {
  const el = $('#save-state');
  el.textContent = text;
  el.className = 'save-state ' + cls;
}

function scheduleSave() {
  setSaveState('Modifications non enregistrées…', 'pending');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(doSave, 500);
}

async function doSave() {
  try {
    setSaveState('Enregistrement…', 'pending');
    await apiSave(state);
    setSaveState('Enregistré ✓', 'ok');
    setTimeout(() => {
      if ($('#save-state').textContent === 'Enregistré ✓') setSaveState('');
    }, 1500);
  } catch (e) {
    setSaveState("Erreur d'enregistrement", 'error');
    console.error(e);
  }
}

/* ---------- Navigation entre vues ---------- */
function showHome() {
  currentBoardId = null;
  $('#view-board').hidden = true;
  $('#view-home').hidden = false;
  $('#btn-home').hidden = true;
  $('#app-title').textContent = 'Organiseur';
  renderHome();
}

function openBoard(id) {
  const board = state.boards.find(b => b.id === id);
  if (!board) return;
  currentBoardId = id;
  $('#view-home').hidden = true;
  $('#view-board').hidden = false;
  $('#btn-home').hidden = false;
  $('#app-title').textContent = board.title;
  renderBoard();
}

/* ---------- Rendu : accueil ---------- */
function renderHome() {
  const grid = $('#board-grid');
  grid.innerHTML = '';

  for (const board of state.boards) {
    const nCards = board.lists.reduce((s, l) => s + l.cards.length, 0);

    const card = document.createElement('div');
    card.className = 'board-card';
    card.innerHTML = `
      <button class="board-card__open" data-id="${board.id}">
        <span class="board-card__title"></span>
        <span class="board-card__meta"></span>
      </button>
      <div class="board-card__actions">
        <button class="icon-btn" data-act="rename" data-id="${board.id}" title="Renommer">✎</button>
        <button class="icon-btn" data-act="delete" data-id="${board.id}" title="Supprimer">🗑</button>
      </div>`;
    $('.board-card__title', card).textContent = board.title;
    $('.board-card__meta', card).textContent =
      `${board.lists.length} liste(s) · ${nCards} carte(s)`;
    grid.appendChild(card);
  }

  const add = document.createElement('button');
  add.className = 'board-card board-card--add';
  add.id = 'btn-new-board';
  add.textContent = '+ Nouveau tableau';
  grid.appendChild(add);
}

/* ---------- Rendu : tableau ---------- */
function renderBoard() {
  const board = currentBoard();
  const el = $('#board');
  el.innerHTML = '';
  if (!board) return;

  for (const list of board.lists) {
    el.appendChild(renderList(list));
  }

  const addList = document.createElement('div');
  addList.className = 'list list--add';
  addList.innerHTML = `<button class="add-list-btn">+ Ajouter une liste</button>`;
  el.appendChild(addList);
}

function renderList(list) {
  const listEl = document.createElement('section');
  listEl.className = 'list';
  listEl.dataset.id = list.id;
  listEl.draggable = true; // réordonnable en saisissant l'en-tête

  const header = document.createElement('div');
  header.className = 'list__header';
  header.innerHTML = `
    <span class="list__title" title="Double-cliquez pour renommer"></span>
    <button class="icon-btn list__del" title="Supprimer la liste">🗑</button>`;
  $('.list__title', header).textContent = list.title;

  const cards = document.createElement('div');
  cards.className = 'list__cards';
  cards.dataset.listId = list.id;
  for (const card of list.cards) {
    cards.appendChild(renderCard(card));
  }

  const footer = document.createElement('div');
  footer.className = 'list__footer';
  footer.innerHTML = `<button class="add-card-btn">+ Ajouter une carte</button>`;

  listEl.append(header, cards, footer);
  return listEl;
}

function renderCard(card) {
  const el = document.createElement('div');
  el.className = 'card';
  el.dataset.id = card.id;
  el.draggable = true;

  const txt = document.createElement('div');
  txt.className = 'card__text';
  txt.textContent = card.text;

  const del = document.createElement('button');
  del.className = 'card__del icon-btn';
  del.textContent = '✕';
  del.title = 'Supprimer la carte';

  el.append(txt, del);
  return el;
}

/* ---------- Actions : tableaux (accueil) ---------- */
function onNewBoard() {
  const title = prompt('Nom du nouveau tableau :', 'Nouveau tableau');
  if (title == null) return;
  const t = title.trim();
  if (!t) return;

  const board = {
    id: uid('b'),
    title: t,
    lists: [
      { id: uid('l'), title: 'À faire',  cards: [] },
      { id: uid('l'), title: 'En cours', cards: [] },
      { id: uid('l'), title: 'Terminé',  cards: [] },
    ],
  };
  state.boards.push(board);
  scheduleSave();
  openBoard(board.id);
}

function onRenameBoard(id) {
  const b = state.boards.find(x => x.id === id);
  if (!b) return;
  const name = prompt('Renommer le tableau :', b.title);
  if (name == null) return;
  const t = name.trim();
  if (!t) return;
  b.title = t;
  renderHome();
  scheduleSave();
}

function onDeleteBoard(id) {
  const b = state.boards.find(x => x.id === id);
  if (!b) return;
  if (!confirm(`Supprimer le tableau « ${b.title} » et tout son contenu ?`)) return;
  state.boards = state.boards.filter(x => x.id !== id);
  renderHome();
  scheduleSave();
}

/* ---------- Actions : listes ---------- */
function onAddList() {
  const board = currentBoard();
  if (!board) return;
  const title = prompt('Nom de la nouvelle liste :', 'Nouvelle liste');
  if (title == null) return;
  const t = title.trim();
  if (!t) return;
  board.lists.push({ id: uid('l'), title: t, cards: [] });
  renderBoard();
  scheduleSave();
}

function onRenameList(listEl) {
  const board = currentBoard();
  const list = board.lists.find(l => l.id === listEl.dataset.id);
  if (!list) return;
  const name = prompt('Renommer la liste :', list.title);
  if (name == null) return;
  const t = name.trim();
  if (!t) return;
  list.title = t;
  renderBoard();
  scheduleSave();
}

function onDeleteList(listEl) {
  const board = currentBoard();
  const list = board.lists.find(l => l.id === listEl.dataset.id);
  if (!list) return;
  if (!confirm(`Supprimer la liste « ${list.title} » et ses ${list.cards.length} carte(s) ?`)) return;
  board.lists = board.lists.filter(l => l.id !== list.id);
  renderBoard();
  scheduleSave();
}

/* ---------- Actions : cartes ---------- */
function onAddCard(listEl) {
  const board = currentBoard();
  const list = board.lists.find(l => l.id === listEl.dataset.id);
  if (!list) return;
  const text = prompt('Contenu de la carte :', '');
  if (text == null) return;
  const t = text.trim();
  if (!t) return;
  list.cards.push({ id: uid('c'), text: t });
  renderBoard();
  scheduleSave();
}

function onEditCard(cardEl) {
  const board = currentBoard();
  const card = findCard(board, cardEl.dataset.id);
  if (!card) return;
  const text = prompt('Modifier la carte :', card.text);
  if (text == null) return;
  const t = text.trim();
  if (!t) return;
  card.text = t;
  renderBoard();
  scheduleSave();
}

function onDeleteCard(cardEl) {
  const board = currentBoard();
  const id = cardEl.dataset.id;
  for (const list of board.lists) {
    const i = list.cards.findIndex(c => c.id === id);
    if (i >= 0) { list.cards.splice(i, 1); break; }
  }
  renderBoard();
  scheduleSave();
}

/* ---------- Glisser-déposer ---------- */
function getDragAfterElement(container, y) {
  const els = $$('.card:not(.dragging)', container);
  return els.reduce((closest, child) => {
    const box = child.getBoundingClientRect();
    const offset = y - box.top - box.height / 2;
    if (offset < 0 && offset > closest.offset) return { offset, element: child };
    return closest;
  }, { offset: Number.NEGATIVE_INFINITY, element: null }).element;
}

function getDragAfterListElement(container, x) {
  const els = $$('.list:not(.dragging-list):not(.list--add)', container);
  return els.reduce((closest, child) => {
    const box = child.getBoundingClientRect();
    const offset = x - box.left - box.width / 2;
    if (offset < 0 && offset > closest.offset) return { offset, element: child };
    return closest;
  }, { offset: Number.NEGATIVE_INFINITY, element: null }).element;
}

function onDragStart(e) {
  const cardEl = e.target.closest('.card');
  if (cardEl) {
    draggingCardEl = cardEl;
    cardEl.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', cardEl.dataset.id);
    return;
  }
  const listEl = e.target.closest('.list');
  if (listEl && !listEl.classList.contains('list--add')) {
    draggingListEl = listEl;
    listEl.classList.add('dragging-list');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', listEl.dataset.id);
  }
}

function onDragOver(e) {
  const boardEl = e.currentTarget;

  if (draggingCardEl) {
    const container = e.target.closest('.list__cards');
    if (!container) return;
    e.preventDefault();
    const after = getDragAfterElement(container, e.clientY);
    if (after == null) container.appendChild(draggingCardEl);
    else container.insertBefore(draggingCardEl, after);
    return;
  }

  if (draggingListEl) {
    e.preventDefault();
    const after = getDragAfterListElement(boardEl, e.clientX);
    const addCol = $('.list--add', boardEl);
    if (after == null) boardEl.insertBefore(draggingListEl, addCol);
    else boardEl.insertBefore(draggingListEl, after);
  }
}

function onDragEnd() {
  let changed = false;
  if (draggingCardEl) {
    draggingCardEl.classList.remove('dragging');
    draggingCardEl = null;
    changed = true;
  }
  if (draggingListEl) {
    draggingListEl.classList.remove('dragging-list');
    draggingListEl = null;
    changed = true;
  }
  if (changed) syncModelFromDom();
}

/** Reconstruit l'ordre des listes et des cartes à partir du DOM. */
function syncModelFromDom() {
  const board = currentBoard();
  if (!board) return;

  const listEls = $$('#board .list:not(.list--add)');
  board.lists = listEls.map(listEl => {
    const list = board.lists.find(l => l.id === listEl.dataset.id);
    const cards = $$('.card', listEl)
      .map(cardEl => findCard(board, cardEl.dataset.id))
      .filter(Boolean);
    return Object.assign({}, list, { cards });
  });
  scheduleSave();
}

/* ---------- Export ---------- */
function onExport() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const a = document.createElement('a');
  a.href = url;
  a.download = `organiseur-sauvegarde-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ---------- Câblage des événements ---------- */
function setupEvents() {
  const boardEl = $('#board');
  const gridEl = $('#board-grid');

  $('#btn-home').addEventListener('click', showHome);
  $('#btn-export').addEventListener('click', onExport);

  // Accueil (délégation)
  gridEl.addEventListener('click', (e) => {
    const open = e.target.closest('.board-card__open');
    if (open) return openBoard(open.dataset.id);
    const act = e.target.closest('[data-act]');
    if (act) {
      if (act.dataset.act === 'rename') return onRenameBoard(act.dataset.id);
      if (act.dataset.act === 'delete') return onDeleteBoard(act.dataset.id);
    }
    if (e.target.closest('#btn-new-board')) return onNewBoard();
  });

  // Tableau : clics
  boardEl.addEventListener('click', (e) => {
    if (e.target.closest('.add-list-btn')) return onAddList();
    if (e.target.closest('.add-card-btn')) return onAddCard(e.target.closest('.list'));
    if (e.target.closest('.list__del'))    return onDeleteList(e.target.closest('.list'));
    if (e.target.closest('.card__del'))     return onDeleteCard(e.target.closest('.card'));
  });

  // Tableau : double-clic (édition)
  boardEl.addEventListener('dblclick', (e) => {
    const cardEl = e.target.closest('.card');
    if (cardEl && !e.target.closest('.card__del')) return onEditCard(cardEl);
    if (e.target.closest('.list__title')) return onRenameList(e.target.closest('.list'));
  });

  // Tableau : glisser-déposer
  boardEl.addEventListener('dragstart', onDragStart);
  boardEl.addEventListener('dragover', onDragOver);
  boardEl.addEventListener('dragend', onDragEnd);
}

/* ---------- Démarrage ---------- */
async function init() {
  setupEvents();
  try {
    const loaded = await apiLoad();
    state = (loaded && Array.isArray(loaded.boards)) ? loaded : { version: 1, boards: [] };
  } catch (e) {
    setSaveState('Erreur de chargement', 'error');
    console.error(e);
    state = { version: 1, boards: [] };
  }
  showHome();
}

document.addEventListener('DOMContentLoaded', init);
