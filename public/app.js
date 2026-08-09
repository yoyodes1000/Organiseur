'use strict';

/* ============================================================
   Organiseur — logique côté navigateur (sans dépendance)
   ============================================================ */

/** Palette d'étiquettes disponible sur chaque tableau (noms personnalisables). */
const LABEL_PALETTE = [
  { id: 'lb_green',  color: 'green',  defaultName: 'Verte'    },
  { id: 'lb_yellow', color: 'yellow', defaultName: 'Jaune'    },
  { id: 'lb_orange', color: 'orange', defaultName: 'Orange'   },
  { id: 'lb_red',    color: 'red',    defaultName: 'Rouge'    },
  { id: 'lb_purple', color: 'purple', defaultName: 'Violette' },
  { id: 'lb_blue',   color: 'blue',   defaultName: 'Bleue'    },
];

const PRIORITIES = [
  { value: 'haute',   label: 'haute'   },
  { value: 'moyenne', label: 'moyenne' },
  { value: 'basse',   label: 'basse'   },
];

const DIFFICULTIES = [
  { value: 'facile',    label: 'facile'    },
  { value: 'moyen',     label: 'moyen'     },
  { value: 'difficile', label: 'difficile' },
];

const UNTITLED_CARD = 'Sans titre';

/** Inactivité attendue avant d'écrire sur le disque : évite une écriture à chaque frappe. */
const SAVE_DEBOUNCE_MS = 500;

/** Durée d'affichage du message de confirmation avant effacement. */
const SAVED_MESSAGE_MS = 1500;

/** Délai avant nouvelle tentative quand une sauvegarde échoue (serveur arrêté, etc.). */
const RETRY_DELAY_MS = 5000;

/** Fréquence de surveillance des modifications faites en dehors de cette page. */
const POLL_INTERVAL_MS = 4000;

/** Code HTTP renvoyé par le serveur quand le fichier a changé entre-temps. */
const CONFLICT_STATUS = 409;

let state = { version: 1, boards: [] };
let currentBoardId = null;

/**
 * Empreinte du fichier telle que connue par cette page. Sert à détecter qu'une
 * modification est arrivée ailleurs, et à refuser d'écraser une version plus récente.
 */
let knownVersion = null;
let saveTimer = null;
let retryTimer = null;

/** Vrai tant que des modifications n'ont pas été écrites sur le disque. */
let hasUnsavedChanges = false;

let draggingCardEl = null;
let draggingListEl = null;

let modalCardId = null;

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
    const found = list.cards.find(card => card.id === cardId);
    if (found) return found;
  }
  return null;
}

/* ---------- Accès sûr aux champs optionnels d'une carte ---------- */
function cardLabels(card)    { return Array.isArray(card.labels) ? card.labels : []; }
function cardChecklist(card) { return Array.isArray(card.checklist) ? card.checklist : []; }

function checklistProgress(card) {
  const items = cardChecklist(card);
  return { done: items.filter(item => item.done).length, total: items.length };
}

function boardLabelNames(board) {
  // PHP renvoie un objet vide {} sous la forme d'un tableau []. Sans cette
  // normalisation, les noms d'étiquettes écrits sur un tableau seraient
  // silencieusement supprimés par JSON.stringify.
  if (!board.labels || typeof board.labels !== 'object' || Array.isArray(board.labels)) {
    board.labels = {};
  }
  return board.labels;
}

function labelName(board, labelId) {
  const definition = LABEL_PALETTE.find(l => l.id === labelId);
  const custom = boardLabelNames(board)[labelId];
  if (custom && custom.trim()) return custom.trim();
  return definition ? definition.defaultName : 'Étiquette';
}

function priorityLabel(value) {
  const found = PRIORITIES.find(p => p.value === value);
  return found ? found.label : '';
}

function difficultyLabel(value) {
  const found = DIFFICULTIES.find(d => d.value === value);
  return found ? found.label : '';
}

/* ---------- Couche de stockage ---------- */
/**
 * Interface de stockage : découple l'application de sa source de données.
 * Chaque implémentation expose trois opérations —
 *   load()                   -> { version, data }
 *   version()                -> { version }            (requête légère : le fichier a-t-il bougé ?)
 *   save(data, knownVersion) -> { version }            (rejet si `knownVersion` est périmé)
 * Une sauvegarde refusée pour cause de version dépassée lève une erreur `isConflict`.
 *
 * `phpStorage` parle à l'API PHP locale (api.php). Une future implémentation
 * `driveStorage` (Google Drive) exposera la même interface : seule la ligne
 * `const storage = …` en dessous changera, sans toucher au reste de l'app.
 */
const phpStorage = {
  endpoint: 'api.php',

  /** Renvoie { version, data }. */
  async load() {
    const res = await fetch(`${this.endpoint}?action=load`);
    if (!res.ok) throw new Error('Chargement impossible');
    return res.json();
  },

  /** Requête légère : sert uniquement à savoir si le fichier a bougé. */
  async version() {
    const res = await fetch(`${this.endpoint}?action=version`);
    if (!res.ok) throw new Error('Version indisponible');
    return res.json();
  },

  /**
   * Envoie l'état accompagné de la version connue. Le serveur refuse l'écriture
   * si le fichier a changé depuis : l'erreur porte alors `isConflict`.
   */
  async save(data, knownVersion) {
    const res = await fetch(`${this.endpoint}?action=save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: knownVersion, data }),
    });

    if (res.status === CONFLICT_STATUS) {
      const conflict = new Error('Le fichier a été modifié ailleurs');
      conflict.isConflict = true;
      throw conflict;
    }
    if (!res.ok) throw new Error('Sauvegarde impossible');
    return res.json();
  },
};

/* ---------- Configuration Google Drive ---------- */
/**
 * Identifiants publics de l'application Google Cloud « Organiseur Familial ».
 * Ce ne sont PAS des secrets : un Client ID OAuth et une clé API destinés au
 * navigateur sont conçus pour être visibles côté front. Leur usage est verrouillé
 * côté Google par la liste des origines JavaScript autorisées (et le référent HTTP
 * pour la clé) — un tiers ne peut pas s'en servir depuis un autre domaine.
 */
const DRIVE_CLIENT_ID = '506223302039-4atirr5hdmfh0kl3bgaf6otbg0512u6h.apps.googleusercontent.com';
const DRIVE_API_KEY   = 'AIzaSyBiDlvxefvbf2PJ_wcWYEtGGSoZwS44MNc';
const DRIVE_APP_ID    = '506223302039';
const DRIVE_SCOPE     = 'https://www.googleapis.com/auth/drive.file';

/** Nom donné au fichier créé sur le Drive pour un nouveau tableau. */
const DRIVE_FILE_NAME = 'organiseur-board.json';

/** Clé localStorage où l'on retient le fichier choisi (mémorisé par appareil). */
const DRIVE_FILE_ID_KEY = 'organiseur.driveFileId';

/** Marge avant expiration en-deçà de laquelle on renouvelle le jeton (60 s). */
const TOKEN_REFRESH_MARGIN_MS = 60_000;

/**
 * `driveStorage` — même interface que `phpStorage` (load / version / save), mais
 * les données vivent dans un fichier JSON du Google Drive de l'utilisateur.
 *
 * Deux mécanismes propres à Drive s'ajoutent :
 *  - l'authentification (jeton OAuth obtenu via Google Identity Services) ;
 *  - le choix du fichier (Google Picker) ou sa création la première fois.
 * Comme un jeton et le Picker ouvrent des fenêtres, ils exigent un geste de
 * l'utilisateur : d'où l'écran de connexion, branché dans `init()`.
 */
const driveStorage = {
  // Signale à init() qu'un écran de connexion doit précéder le chargement.
  needsConnection: true,

  filesUrl:  'https://www.googleapis.com/drive/v3/files',
  uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files',

  tokenClient: null,
  accessToken: null,
  tokenExpiresAt: 0,
  fileId: localStorage.getItem(DRIVE_FILE_ID_KEY) || null,
  pickerReady: null,
  _tokenResolve: null,
  _tokenReject: null,

  /** Prêt à lire/écrire : un jeton valable et un fichier désigné. */
  connected() {
    return Boolean(this.accessToken && this.fileId);
  },

  setFileId(id) {
    this.fileId = id;
    localStorage.setItem(DRIVE_FILE_ID_KEY, id);
  },

  /* --- Authentification (Google Identity Services) --- */

  /** Dénoue la promesse de jeton en cours, dans un sens ou dans l'autre. */
  _settleToken(ok, value) {
    const resolve = this._tokenResolve;
    const reject = this._tokenReject;
    this._tokenResolve = this._tokenReject = null;
    if (ok) { if (resolve) resolve(value); }
    else if (reject) reject(value);
  },

  _initTokenClient() {
    if (this.tokenClient) return;
    if (!window.google || !google.accounts || !google.accounts.oauth2) {
      throw new Error('Google Identity Services non chargé.');
    }
    this.tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: DRIVE_CLIENT_ID,
      scope: DRIVE_SCOPE,
      callback: (resp) => {
        if (resp && resp.access_token) {
          this.accessToken = resp.access_token;
          this.tokenExpiresAt = Date.now() + Number(resp.expires_in) * 1000;
          this._settleToken(true, this.accessToken);
        } else {
          this._settleToken(false, new Error(resp && resp.error ? resp.error : 'Jeton refusé.'));
        }
      },
      error_callback: (err) => {
        this._settleToken(false, new Error(err && err.type ? err.type : 'Connexion interrompue.'));
      },
    });
  },

  /**
   * Renvoie un jeton d'accès valable. `interactive` autorise l'affichage d'une
   * fenêtre Google (choix du compte / consentement) : à réserver aux actions
   * déclenchées par un clic. En arrière-plan on tente un renouvellement silencieux.
   */
  async ensureToken(interactive = false) {
    if (this.accessToken && Date.now() < this.tokenExpiresAt - TOKEN_REFRESH_MARGIN_MS) {
      return this.accessToken;
    }
    this._initTokenClient();
    return new Promise((resolve, reject) => {
      this._tokenResolve = resolve;
      this._tokenReject = reject;
      this.tokenClient.requestAccessToken({ prompt: interactive ? '' : 'none' });
    });
  },

  /** Requête Drive authentifiée : ajoute l'en-tête Bearer au jeton courant. */
  async authFetch(url, options = {}) {
    const token = await this.ensureToken();
    const headers = Object.assign({}, options.headers, { Authorization: `Bearer ${token}` });
    return fetch(url, Object.assign({}, options, { headers }));
  },

  /* --- Sélection / création du fichier --- */

  /** Charge le module Picker (une seule fois) au-dessus de gapi. */
  async loadPicker() {
    if (this.pickerReady) return this.pickerReady;
    this.pickerReady = new Promise((resolve, reject) => {
      if (!window.gapi) { reject(new Error('API Google (gapi) non chargée.')); return; }
      gapi.load('picker', {
        callback: resolve,
        onerror: () => reject(new Error('Chargement du sélecteur impossible.')),
      });
    });
    return this.pickerReady;
  },

  /**
   * Ouvre le Google Picker pour choisir un board.json existant. Deux onglets :
   * « Mon Drive » (pour le propriétaire du fichier) et « Partagés avec moi »
   * — ce dernier est indispensable à la famille, à qui le fichier est partagé
   * sans qu'elle le possède.
   */
  async pickFile() {
    const token = await this.ensureToken(true);
    await this.loadPicker();
    return new Promise((resolve, reject) => {
      const myDrive = new google.picker.DocsView(google.picker.ViewId.DOCS)
        .setMimeTypes('application/json')
        .setMode(google.picker.DocsViewMode.LIST);
      const sharedWithMe = new google.picker.DocsView(google.picker.ViewId.DOCS)
        .setMimeTypes('application/json')
        .setOwnedByMe(false)
        .setMode(google.picker.DocsViewMode.LIST);
      const picker = new google.picker.PickerBuilder()
        .setAppId(DRIVE_APP_ID)
        .setOAuthToken(token)
        .setDeveloperKey(DRIVE_API_KEY)
        .addView(myDrive)
        .addView(sharedWithMe)
        .setCallback((data) => {
          const action = data[google.picker.Response.ACTION];
          if (action === google.picker.Action.PICKED) {
            const id = data[google.picker.Response.DOCUMENTS][0][google.picker.Document.ID];
            this.setFileId(id);
            resolve(id);
          } else if (action === google.picker.Action.CANCEL) {
            reject(new Error('Sélection annulée.'));
          }
        })
        .build();
      picker.setVisible(true);
    });
  },

  /** Crée un board.json vide sur le Drive et le retient comme fichier actif. */
  async createFile() {
    const token = await this.ensureToken(true);
    const metadata = { name: DRIVE_FILE_NAME, mimeType: 'application/json' };
    const body = new FormData();
    body.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    body.append('file', new Blob([JSON.stringify({ version: 1, boards: [] })], { type: 'application/json' }));

    const res = await fetch(`${this.uploadUrl}?uploadType=multipart&fields=id`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body,
    });
    if (!res.ok) throw new Error('Création du fichier impossible.');
    const { id } = await res.json();
    this.setFileId(id);
    return id;
  },

  /**
   * Auth + désignation d'un fichier.
   *
   * Le Picker s'ouvre dans deux cas : aucun fichier n'est encore mémorisé, ou
   * l'utilisateur demande explicitement d'en changer. Sans cette seconde porte,
   * un appareil ayant retenu un fichier n'aurait plus aucun moyen d'en désigner
   * un autre — ni de se rattraper après avoir choisi le mauvais.
   */
  async connect({ choisirFichier = false } = {}) {
    await this.ensureToken(true);
    if (choisirFichier || !this.fileId) await this.pickFile();
  },

  /* --- Interface de stockage --- */

  /**
   * Requête légère : le fichier a-t-il bougé ? Renvoie { version }.
   *
   * On s'appuie sur `md5Checksum` (empreinte du CONTENU du fichier), et non sur
   * le champ `version` de Drive : ce dernier s'incrémente aussi sur des
   * changements internes/de métadonnées, ce qui déclencherait de faux conflits
   * après chaque écriture. `md5Checksum` ne change que si le contenu change —
   * exactement la sémantique du `md5_file` de l'API PHP.
   */
  async version() {
    if (!this.fileId) return { version: null };
    const res = await this.authFetch(`${this.filesUrl}/${this.fileId}?fields=md5Checksum`);
    if (!res.ok) throw new Error('Version indisponible');
    const { md5Checksum } = await res.json();
    return { version: md5Checksum };
  },

  /** Renvoie { version, data }. */
  async load() {
    if (!this.fileId) return { version: null, data: { version: 1, boards: [] } };
    // Empreinte du contenu (métadonnée) et contenu (média) en parallèle.
    const [metaRes, mediaRes] = await Promise.all([
      this.authFetch(`${this.filesUrl}/${this.fileId}?fields=md5Checksum`),
      this.authFetch(`${this.filesUrl}/${this.fileId}?alt=media`),
    ]);
    if (!metaRes.ok || !mediaRes.ok) throw new Error('Chargement impossible');
    const { md5Checksum } = await metaRes.json();
    const data = await mediaRes.json();
    return { version: md5Checksum, data };
  },

  /**
   * Écrit l'état si l'empreinte connue est toujours d'actualité. Drive n'a pas
   * d'écriture conditionnelle : on relit l'empreinte, on compare, puis on écrit
   * — même sémantique que l'API PHP. Une empreinte périmée lève `isConflict`.
   * Après l'écriture, on renvoie l'empreinte du contenu écrit : c'est elle que
   * la surveillance relira, donc pas de faux conflit au tour suivant.
   * (Fenêtre de concurrence résiduelle assumée : le modèle « dernier arrivé
   * recharge » et la surveillance périodique rattrapent les rares collisions.)
   */
  async save(data, knownVersion) {
    const { version: current } = await this.version();
    if (current !== knownVersion) {
      const conflict = new Error('Le fichier a été modifié ailleurs');
      conflict.isConflict = true;
      throw conflict;
    }
    const res = await this.authFetch(
      `${this.uploadUrl}/${this.fileId}?uploadType=media&fields=md5Checksum`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      },
    );
    if (!res.ok) throw new Error('Sauvegarde impossible');
    const body = await res.json();
    // Filet : si la réponse d'upload n'inclut pas l'empreinte, on la relit.
    const version = body.md5Checksum || (await this.version()).version;
    return { version };
  },
};

/**
 * Implémentation de stockage active, choisie d'après l'origine qui sert la page.
 *
 * En local (`start.bat`), on travaille sur `data/board.json` via l'API PHP :
 * pas de connexion Google à faire à chaque démarrage, et le fichier est
 * consultable et modifiable directement sur le disque. Partout ailleurs
 * (GitHub Pages, téléphone), c'est Google Drive.
 *
 * Conséquence à garder en tête : les deux copies sont indépendantes. Le pont
 * entre elles, ce sont les boutons Exporter et Importer.
 */
const storage = location.hostname === 'localhost' || location.hostname === '127.0.0.1'
  ? phpStorage
  : driveStorage;

/* ---------- Indicateur de sauvegarde ---------- */

function setSaveState(text, cls = '') {
  const el = $('#save-state');
  el.textContent = text;
  el.className = 'save-state ' + cls;
}

function scheduleSave() {
  hasUnsavedChanges = true;
  setSaveState('Modifications non enregistrées…', 'pending');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(doSave, SAVE_DEBOUNCE_MS);
}

async function doSave() {
  clearTimeout(retryTimer);
  try {
    setSaveState('Enregistrement…', 'pending');
    const { version } = await storage.save(state, knownVersion);
    knownVersion = version;
    hasUnsavedChanges = false;
    $('#save-error').hidden = true;
    setSaveState('Enregistré ✓', 'ok');
    setTimeout(() => {
      if ($('#save-state').textContent === 'Enregistré ✓') setSaveState('');
    }, SAVED_MESSAGE_MS);
  } catch (e) {
    console.error(e);

    // Conflit : le fichier a été modifié ailleurs. Surtout pas de nouvelle
    // tentative — ce serait écraser ce travail. On demande l'arbitrage.
    if (e.isConflict) {
      setSaveState('CONFLIT', 'error');
      showConflict();
      return;
    }

    // Échec réseau : alerte bien visible + nouvelle tentative. Une perte de
    // données ne doit jamais passer inaperçue.
    setSaveState('NON ENREGISTRÉ', 'error');
    $('#save-error').hidden = false;
    retryTimer = setTimeout(doSave, RETRY_DELAY_MS);
  }
}

/* ---------- Surveillance des modifications extérieures ---------- */
function showConflict() { $('#conflict-banner').hidden = false; }
function hideConflict() { $('#conflict-banner').hidden = true; }

/** Vrai si l'utilisateur est en pleine action : on ne recharge pas sous ses doigts. */
function isBusy() {
  return !$('#card-modal').hidden || draggingCardEl !== null || draggingListEl !== null;
}

/** Recharge l'état depuis le disque, en abandonnant les modifications locales. */
async function reloadFromServer() {
  try {
    const { version, data } = await storage.load();
    knownVersion = version;
    state = (data && Array.isArray(data.boards)) ? data : { version: 1, boards: [] };
    hasUnsavedChanges = false;
    hideConflict();
    $('#save-error').hidden = true;
    setSaveState('');

    // Rester sur la vue courante si le tableau ouvert existe toujours.
    if (currentBoardId && state.boards.some(b => b.id === currentBoardId)) {
      openBoard(currentBoardId);
    } else {
      showHome();
    }
  } catch (e) {
    console.error(e);
  }
}

async function checkForExternalChanges() {
  if (document.hidden) return; // onglet en arrière-plan : rien à rafraîchir
  try {
    const { version } = await storage.version();
    if (version === knownVersion) return;

    // Le fichier a changé ailleurs : on ne recharge d'office que si rien
    // ne risque d'être perdu ni interrompu.
    if (hasUnsavedChanges || isBusy()) {
      showConflict();
      return;
    }
    await reloadFromServer();
  } catch (e) {
    // Serveur injoignable : doSave affiche déjà l'alerte, inutile d'en ajouter une.
  }
}

function startWatching() {
  setInterval(checkForExternalChanges, POLL_INTERVAL_MS);
}

/* ---------- Navigation entre vues ---------- */
function showHome() {
  currentBoardId = null;
  $('#view-connect').hidden = true;
  $('#view-board').hidden = true;
  $('#view-home').hidden = false;
  $('#btn-home').hidden = true;
  $('#btn-export').hidden = false;
  $('#btn-import').hidden = false;
  $('#app-title').textContent = 'Organiseur';
  renderHome();
}

function openBoard(id) {
  const board = state.boards.find(b => b.id === id);
  if (!board) return;
  currentBoardId = id;
  $('#view-connect').hidden = true;
  $('#view-home').hidden = true;
  $('#view-board').hidden = false;
  $('#btn-home').hidden = false;
  $('#btn-export').hidden = false;
  $('#btn-import').hidden = false;
  $('#app-title').textContent = board.title;
  renderBoard();
}

/* ---------- Rendu : accueil ---------- */
function renderHome() {
  const grid = $('#board-grid');
  grid.innerHTML = '';

  for (const board of state.boards) {
    const cardCount = board.lists.reduce((sum, list) => sum + list.cards.length, 0);

    const tile = document.createElement('div');
    tile.className = 'board-card';
    tile.innerHTML = `
      <button class="board-card__open" data-id="${board.id}">
        <span class="board-card__title"></span>
        <span class="board-card__meta"></span>
      </button>
      <div class="board-card__actions">
        <button class="icon-btn" data-act="rename" data-id="${board.id}" title="Renommer">✎</button>
        <button class="icon-btn" data-act="delete" data-id="${board.id}" title="Supprimer">🗑</button>
      </div>`;
    $('.board-card__title', tile).textContent = board.title;
    $('.board-card__meta', tile).textContent =
      `${board.lists.length} liste(s) · ${cardCount} carte(s)`;
    grid.appendChild(tile);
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
  const container = $('#board');
  container.innerHTML = '';
  if (!board) return;

  for (const list of board.lists) {
    container.appendChild(renderList(list));
  }

  const addList = document.createElement('div');
  addList.className = 'list list--add';
  addList.innerHTML = `<button class="add-list-btn">+ Ajouter une liste</button>`;
  container.appendChild(addList);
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
  const board = currentBoard();
  const el = document.createElement('div');
  el.className = 'card';
  el.dataset.id = card.id;
  el.draggable = true;
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.setAttribute('aria-label', cardAriaLabel(board, card));

  const labels = cardLabels(card);
  if (labels.length) {
    const chips = document.createElement('div');
    chips.className = 'card__labels';
    for (const labelId of labels) {
      const definition = LABEL_PALETTE.find(l => l.id === labelId);
      if (!definition) continue;
      const chip = document.createElement('span');
      chip.className = `label-chip label-chip--${definition.color}`;
      chip.textContent = labelName(board, labelId);
      chips.appendChild(chip);
    }
    el.appendChild(chips);
  }

  const text = document.createElement('div');
  text.className = 'card__text';
  text.textContent = card.text;
  el.appendChild(text);

  if (card.description && card.description.trim()) {
    const description = document.createElement('div');
    description.className = 'card__desc';
    description.textContent = card.description.trim();
    el.appendChild(description);
  }

  const badges = renderBadges(card);
  if (badges) el.appendChild(badges);

  return el;
}

/** Badges compacts. Chaque badge porte du texte : jamais d'information par la seule couleur. */
function renderBadges(card) {
  const items = [];

  if (card.priority) {
    items.push({
      className: `badge badge--priority-${card.priority}`,
      text: `Priorité ${priorityLabel(card.priority)}`,
    });
  }
  if (card.difficulty) {
    items.push({ className: 'badge', text: `Difficulté ${difficultyLabel(card.difficulty)}` });
  }

  const { done, total } = checklistProgress(card);
  if (total > 0) {
    items.push({
      className: 'badge' + (done === total ? ' badge--complete' : ''),
      text: `Checklist ${done}/${total}`,
    });
  }
  // Pas de badge « Description » : le texte est affiché directement sur la carte.

  if (!items.length) return null;

  const wrap = document.createElement('div');
  wrap.className = 'card__badges';
  for (const item of items) {
    const badge = document.createElement('span');
    badge.className = item.className;
    badge.textContent = item.text;
    wrap.appendChild(badge);
  }
  return wrap;
}

/** Description vocale complète de la carte pour les lecteurs d'écran. */
function cardAriaLabel(board, card) {
  const parts = [`Ouvrir la carte : ${card.text}`];

  // aria-label remplace le contenu lu : la description doit y figurer en toutes lettres.
  if (card.description && card.description.trim()) {
    parts.push(`description : ${card.description.trim()}`);
  }

  const labels = cardLabels(card).map(id => labelName(board, id));
  if (labels.length) parts.push(`étiquettes : ${labels.join(', ')}`);
  if (card.priority) parts.push(`priorité ${priorityLabel(card.priority)}`);
  if (card.difficulty) parts.push(`difficulté ${difficultyLabel(card.difficulty)}`);

  const { done, total } = checklistProgress(card);
  if (total) parts.push(`checklist ${done} sur ${total}`);

  return parts.join(', ');
}

/* ---------- Actions : tableaux (accueil) ---------- */
function onNewBoard() {
  const title = prompt('Nom du nouveau tableau :', 'Nouveau tableau');
  if (title == null) return;
  const trimmed = title.trim();
  if (!trimmed) return;

  const board = {
    id: uid('b'),
    title: trimmed,
    labels: {},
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
  const board = state.boards.find(b => b.id === id);
  if (!board) return;
  const name = prompt('Renommer le tableau :', board.title);
  if (name == null) return;
  const trimmed = name.trim();
  if (!trimmed) return;
  board.title = trimmed;
  renderHome();
  scheduleSave();
}

function onDeleteBoard(id) {
  const board = state.boards.find(b => b.id === id);
  if (!board) return;
  if (!confirm(`Supprimer le tableau « ${board.title} » et tout son contenu ?`)) return;
  state.boards = state.boards.filter(b => b.id !== id);
  renderHome();
  scheduleSave();
}

/* ---------- Actions : listes ---------- */
function onAddList() {
  const board = currentBoard();
  if (!board) return;
  const title = prompt('Nom de la nouvelle liste :', 'Nouvelle liste');
  if (title == null) return;
  const trimmed = title.trim();
  if (!trimmed) return;
  board.lists.push({ id: uid('l'), title: trimmed, cards: [] });
  renderBoard();
  scheduleSave();
}

function onRenameList(listEl) {
  const board = currentBoard();
  const list = board.lists.find(l => l.id === listEl.dataset.id);
  if (!list) return;
  const name = prompt('Renommer la liste :', list.title);
  if (name == null) return;
  const trimmed = name.trim();
  if (!trimmed) return;
  list.title = trimmed;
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
  const text = prompt('Titre de la carte :', '');
  if (text == null) return;
  const trimmed = text.trim();
  if (!trimmed) return;
  list.cards.push({ id: uid('c'), text: trimmed });
  renderBoard();
  scheduleSave();
}

/* ---------- Modale de détail d'une carte ---------- */
function modalCard() {
  const board = currentBoard();
  if (!board || !modalCardId) return null;
  return findCard(board, modalCardId);
}

function openCardModal(cardId) {
  const board = currentBoard();
  const card = board ? findCard(board, cardId) : null;
  if (!card) return;

  modalCardId = cardId;

  $('#f-title').value = card.text || '';
  $('#f-desc').value = card.description || '';
  $('#f-priority').value = card.priority || '';
  $('#f-difficulty').value = card.difficulty || '';
  renderLabelsEditor(board, card);
  renderChecklist(card);

  $('#card-modal').hidden = false;
  document.body.classList.add('modal-open');
  document.addEventListener('keydown', onModalKeydown, true);

  const titleField = $('#f-title');
  titleField.focus();
  titleField.select();
}

function closeCardModal() {
  const card = modalCard();
  if (card && !String(card.text || '').trim()) {
    card.text = UNTITLED_CARD;
    scheduleSave();
  }

  const cardId = modalCardId;
  modalCardId = null;

  $('#card-modal').hidden = true;
  document.body.classList.remove('modal-open');
  document.removeEventListener('keydown', onModalKeydown, true);

  renderBoard();

  if (cardId) {
    const cardEl = $(`#board .card[data-id="${cardId}"]`);
    if (cardEl) cardEl.focus();
  }
}

/** Échap ferme la modale ; Tab reste piégé à l'intérieur (exigence d'accessibilité). */
function onModalKeydown(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    closeCardModal();
    return;
  }
  if (e.key !== 'Tab') return;

  const focusables = $$(
    'button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])',
    $('.modal__dialog')
  ).filter(el => !el.disabled && el.offsetParent !== null);

  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];

  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

function renderLabelsEditor(board, card) {
  const container = $('#f-labels');
  container.innerHTML = '';
  const names = boardLabelNames(board);
  const applied = new Set(cardLabels(card));

  for (const definition of LABEL_PALETTE) {
    const row = document.createElement('div');
    row.className = 'label-row';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = applied.has(definition.id);
    checkbox.setAttribute('aria-label', `Appliquer l'étiquette ${labelName(board, definition.id)}`);
    checkbox.addEventListener('change', () => toggleCardLabel(definition.id, checkbox.checked));

    const swatch = document.createElement('span');
    swatch.className = `label-swatch label-swatch--${definition.color}`;
    swatch.setAttribute('aria-hidden', 'true');

    const nameField = document.createElement('input');
    nameField.type = 'text';
    nameField.value = names[definition.id] || '';
    nameField.placeholder = definition.defaultName;
    nameField.setAttribute('aria-label', `Nom de l'étiquette ${definition.defaultName}`);
    nameField.addEventListener('input', () => {
      names[definition.id] = nameField.value;
      checkbox.setAttribute('aria-label', `Appliquer l'étiquette ${labelName(board, definition.id)}`);
      scheduleSave();
    });

    row.append(checkbox, swatch, nameField);
    container.appendChild(row);
  }
}

function toggleCardLabel(labelId, isApplied) {
  const card = modalCard();
  if (!card) return;
  const labels = new Set(cardLabels(card));
  if (isApplied) labels.add(labelId);
  else labels.delete(labelId);
  card.labels = [...labels];
  scheduleSave();
}

function renderChecklist(card) {
  const container = $('#f-checklist');
  container.innerHTML = '';

  for (const item of cardChecklist(card)) {
    const row = document.createElement('div');
    row.className = 'checklist__item' + (item.done ? ' is-done' : '');

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = `ck-${item.id}`;
    checkbox.checked = Boolean(item.done);
    checkbox.addEventListener('change', () => {
      item.done = checkbox.checked;
      scheduleSave();
      renderChecklist(card);
    });

    const label = document.createElement('label');
    label.className = 'checklist__label';
    label.htmlFor = checkbox.id;
    label.textContent = item.text;

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'icon-btn';
    remove.textContent = '✕';
    remove.setAttribute('aria-label', `Supprimer la sous-tâche « ${item.text} »`);
    remove.addEventListener('click', () => {
      card.checklist = cardChecklist(card).filter(i => i.id !== item.id);
      scheduleSave();
      renderChecklist(card);
    });

    row.append(checkbox, label, remove);
    container.appendChild(row);
  }

  const { done, total } = checklistProgress(card);
  $('#f-checklist-progress').textContent = total ? `${done}/${total} terminé(s)` : '';
}

function onAddChecklistItem(e) {
  e.preventDefault();
  const card = modalCard();
  if (!card) return;

  const field = $('#f-checklist-new');
  const text = field.value.trim();
  if (!text) return;

  if (!Array.isArray(card.checklist)) card.checklist = [];
  card.checklist.push({ id: uid('ck'), text, done: false });

  field.value = '';
  scheduleSave();
  renderChecklist(card);
  field.focus();
}

function onDeleteCardFromModal() {
  const card = modalCard();
  if (!card) return;
  if (!confirm(`Supprimer la carte « ${card.text} » ?`)) return;

  const board = currentBoard();
  for (const list of board.lists) {
    const index = list.cards.findIndex(c => c.id === card.id);
    if (index >= 0) {
      list.cards.splice(index, 1);
      break;
    }
  }
  scheduleSave();
  modalCardId = null;
  closeCardModal();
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
    const addColumn = $('.list--add', boardEl);
    if (after == null) boardEl.insertBefore(draggingListEl, addColumn);
    else boardEl.insertBefore(draggingListEl, after);
  }
}

function onDragEnd() {
  let moved = false;
  if (draggingCardEl) {
    draggingCardEl.classList.remove('dragging');
    draggingCardEl = null;
    moved = true;
  }
  if (draggingListEl) {
    draggingListEl.classList.remove('dragging-list');
    draggingListEl = null;
    moved = true;
  }
  if (moved) syncModelFromDom();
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
  const link = document.createElement('a');
  link.href = url;
  link.download = `organiseur-sauvegarde-${stamp}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/* ---------- Import ---------- */
/**
 * Pendant d'Exporter : réinjecte une sauvegarde dans le stockage actif. C'est
 * aussi le seul pont entre les deux stockages — exporter depuis le poste local
 * puis importer en mode Drive (ou l'inverse) fait passer le travail de l'un à
 * l'autre.
 */

/**
 * Un fichier importé remplace TOUT le contenu, et la sauvegarde automatique le
 * grave aussitôt : on refuse donc tout ce qui n'a pas la forme attendue plutôt
 * que de risquer d'écraser les tableaux par du vide.
 */
function estUneSauvegardeValide(data) {
  return Boolean(data)
    && typeof data === 'object'
    && Array.isArray(data.boards)
    && data.boards.every(b => b && typeof b.id === 'string' && Array.isArray(b.lists));
}

/** « 3 tableau(x), 14 carte(s) » — de quoi confirmer en connaissance de cause. */
function resumeSauvegarde(data) {
  const cartes = data.boards.reduce(
    (total, b) => total + b.lists.reduce((n, l) => n + (l.cards ? l.cards.length : 0), 0), 0);
  return `${data.boards.length} tableau(x), ${cartes} carte(s)`;
}

async function onImport(e) {
  const fichier = e.target.files[0];
  // Vider le champ tout de suite : sans ça, réimporter deux fois de suite le
  // même fichier ne déclencherait pas de second événement `change`.
  e.target.value = '';
  if (!fichier) return;

  let data;
  try {
    data = JSON.parse(await fichier.text());
  } catch {
    alert("Ce fichier n'est pas un JSON lisible.");
    return;
  }

  if (!estUneSauvegardeValide(data)) {
    alert("Ce fichier n'est pas une sauvegarde d'Organiseur.");
    return;
  }

  const remplace = state.boards.length
    ? `Vos ${resumeSauvegarde(state)} en place seront remplacés.\n\n`
    : '';
  if (!confirm(`Importer ${resumeSauvegarde(data)} ?\n\n${remplace}Cette action est irréversible.`)) {
    return;
  }

  // La sauvegarde différée éventuellement en attente porte sur l'ancien état :
  // on l'annule avant de la remplacer par une écriture immédiate.
  clearTimeout(saveTimer);
  state = data;
  hasUnsavedChanges = true;
  showHome();
  await doSave();
}

/* ---------- Câblage des événements ---------- */
function setupEvents() {
  const boardEl = $('#board');
  const gridEl = $('#board-grid');

  $('#btn-home').addEventListener('click', showHome);
  $('#btn-export').addEventListener('click', onExport);
  $('#btn-import').addEventListener('click', () => $('#file-import').click());
  $('#file-import').addEventListener('change', onImport);

  // Écran de connexion Google Drive (présent uniquement en mode Drive)
  const btnConnect = $('#btn-connect');
  if (btnConnect) btnConnect.addEventListener('click', () => onConnect('reprendre'));
  const btnConnectNew = $('#btn-connect-new');
  if (btnConnectNew) btnConnectNew.addEventListener('click', () => onConnect('creer'));
  const btnConnectPick = $('#btn-connect-pick');
  if (btnConnectPick) btnConnectPick.addEventListener('click', () => onConnect('choisir'));

  // Accueil (délégation)
  gridEl.addEventListener('click', (e) => {
    const open = e.target.closest('.board-card__open');
    if (open) return openBoard(open.dataset.id);
    const action = e.target.closest('[data-act]');
    if (action) {
      if (action.dataset.act === 'rename') return onRenameBoard(action.dataset.id);
      if (action.dataset.act === 'delete') return onDeleteBoard(action.dataset.id);
    }
    if (e.target.closest('#btn-new-board')) return onNewBoard();
  });

  // Tableau : clics
  boardEl.addEventListener('click', (e) => {
    if (e.target.closest('.add-list-btn')) return onAddList();
    if (e.target.closest('.add-card-btn')) return onAddCard(e.target.closest('.list'));
    if (e.target.closest('.list__del'))    return onDeleteList(e.target.closest('.list'));
    const cardEl = e.target.closest('.card');
    if (cardEl) return openCardModal(cardEl.dataset.id);
  });

  // Tableau : clavier — ouvrir une carte avec Entrée ou Espace
  boardEl.addEventListener('keydown', (e) => {
    const cardEl = e.target.closest('.card');
    if (!cardEl) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openCardModal(cardEl.dataset.id);
    }
  });

  // Tableau : renommer une liste au double-clic
  boardEl.addEventListener('dblclick', (e) => {
    if (e.target.closest('.list__title')) return onRenameList(e.target.closest('.list'));
  });

  // Tableau : glisser-déposer
  boardEl.addEventListener('dragstart', onDragStart);
  boardEl.addEventListener('dragover', onDragOver);
  boardEl.addEventListener('dragend', onDragEnd);

  // Modale
  $$('[data-modal-close]').forEach(el => el.addEventListener('click', closeCardModal));
  $('#f-checklist-add').addEventListener('submit', onAddChecklistItem);
  $('#f-delete').addEventListener('click', onDeleteCardFromModal);

  $('#f-title').addEventListener('input', () => {
    const card = modalCard();
    if (!card) return;
    card.text = $('#f-title').value;
    scheduleSave();
  });
  $('#f-desc').addEventListener('input', () => {
    const card = modalCard();
    if (!card) return;
    card.description = $('#f-desc').value;
    scheduleSave();
  });
  $('#f-priority').addEventListener('change', () => {
    const card = modalCard();
    if (!card) return;
    card.priority = $('#f-priority').value || null;
    scheduleSave();
  });
  $('#f-difficulty').addEventListener('change', () => {
    const card = modalCard();
    if (!card) return;
    card.difficulty = $('#f-difficulty').value || null;
    scheduleSave();
  });

  // Fiabilité de la sauvegarde
  $('#btn-retry-save').addEventListener('click', doSave);
  $('#btn-reload').addEventListener('click', reloadFromServer);

  // Dernier rempart : empêcher de quitter/rafraîchir avec du travail non enregistré.
  window.addEventListener('beforeunload', (e) => {
    if (!hasUnsavedChanges) return;
    e.preventDefault();
    e.returnValue = '';
  });
}

/* ---------- Écran de connexion (mode Drive) ---------- */
function showConnect() {
  $('#view-home').hidden = true;
  $('#view-board').hidden = true;
  $('#view-connect').hidden = false;
  $('#btn-home').hidden = true;
  // Rien à exporter tant qu'aucun tableau n'est chargé — et rien où importer
  // tant qu'aucun fichier Drive n'est désigné : l'écriture échouerait.
  $('#btn-export').hidden = true;
  $('#btn-import').hidden = true;
  // Les deux boutons secondaires s'excluent : au tout premier usage on propose
  // de créer un tableau ; une fois un fichier mémorisé, on masque « Créer »
  // (un clic de trop ferait pointer l'app vers un fichier vide neuf) et l'on
  // propose « Changer », seul chemin restant vers le Picker.
  const fichierMemorise = Boolean(storage.fileId);
  $('#btn-connect-new').hidden = fichierMemorise;
  $('#btn-connect-pick').hidden = !fichierMemorise;
  $('#btn-connect').focus();
}

/** Message d'erreur lisible pour l'écran de connexion. */
function connectErrorMessage(e) {
  if (e && e.message === 'Sélection annulée.') return 'Aucun fichier sélectionné.';
  return 'La connexion à Google Drive a échoué. Vérifiez votre connexion, puis réessayez.';
}

/** Garde-fou : ne jamais abandonner un fichier existant sans accord explicite. */
function creationAcceptee() {
  if (!storage.fileId) return true;
  return confirm('Un tableau est déjà enregistré sur ce Drive. En créer un nouveau ' +
                 'fera pointer l\'application vers un fichier vide (l\'ancien n\'est pas ' +
                 'supprimé). Continuer ?');
}

/**
 * Suite de l'écran de connexion. Trois entrées possibles, désignées par leur
 * nom plutôt que par un drapeau : reprendre le tableau connu de cet appareil
 * (`reprendre`), en désigner un autre via le Picker (`choisir`), ou en créer
 * un vide (`creer`).
 */
async function onConnect(action) {
  const errEl = $('#connect-error');
  const buttons = $$('#view-connect button');
  errEl.hidden = true;
  buttons.forEach(b => { b.disabled = true; });
  try {
    if (action === 'creer') {
      if (!creationAcceptee()) return;
      await storage.createFile();
    } else {
      await storage.connect({ choisirFichier: action === 'choisir' });
    }
    await loadAndShow();
  } catch (e) {
    console.error(e);
    errEl.textContent = connectErrorMessage(e);
    errEl.hidden = false;
  } finally {
    buttons.forEach(b => { b.disabled = false; });
  }
}

/* ---------- Démarrage ---------- */
async function loadAndShow() {
  try {
    const { version, data } = await storage.load();
    knownVersion = version;
    state = (data && Array.isArray(data.boards)) ? data : { version: 1, boards: [] };
  } catch (e) {
    setSaveState('Erreur de chargement', 'error');
    console.error(e);
    state = { version: 1, boards: [] };
  }
  showHome();
  startWatching();
}

async function init() {
  setupEvents();
  // En mode Drive, l'auth et le choix du fichier exigent un geste : on passe
  // d'abord par l'écran de connexion. phpStorage n'a pas `needsConnection` et
  // charge donc directement, comme avant.
  if (storage.needsConnection && !storage.connected()) {
    showConnect();
    return;
  }
  await loadAndShow();
}

document.addEventListener('DOMContentLoaded', init);

/* ---------- Service worker (PWA installable) ---------- */
// Enregistré après le chargement pour ne pas concurrencer le démarrage de l'app.
// Un échec (ex. contexte non sécurisé) n'empêche pas l'app de fonctionner.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((e) => console.error('Service worker :', e));
  });
}
