'use strict';

/*
 * Service worker de l'Organiseur — rend l'app installable (PWA) et démarre vite.
 *
 * Ne met en cache que la COQUILLE (HTML/CSS/JS/icônes). Les données (Google
 * Drive) et les bibliothèques Google ne sont jamais mises en cache : elles
 * passent toujours au réseau, pour ne jamais servir de version périmée ni
 * casser l'authentification. L'app reste donc dépendante du réseau pour lire
 * et écrire les tableaux — le PWA apporte l'installation, pas l'édition hors-ligne.
 */

// À incrémenter à chaque déploiement : force le remplacement de l'ancienne coquille.
const CACHE = 'organiseur-shell-v2';

const SHELL = [
  './',
  'index.html',
  'app.js',
  'style.css',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-180.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // On n'intercepte que les GET de même origine. Tout le reste — Google, Drive,
  // OAuth, l'API PHP locale, et toutes les écritures — file droit au réseau.
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/api.php')) return;

  // Document : réseau d'abord (mises à jour immédiates en ligne), coquille en secours hors-ligne.
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match('index.html')));
    return;
  }

  // Ressources statiques : servir le cache tout de suite, puis le rafraîchir en tâche de fond.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});
