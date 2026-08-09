# Organiseur

Un organiseur personnel façon Trello, **100 % local**. Tableaux → listes → cartes, avec glisser-déposer. Aucune dépendance externe : PHP pour servir et stocker, HTML/CSS/JS natif côté navigateur. Les données vivent dans un simple fichier `data/board.json` sur votre disque.

## Prérequis
- **PHP 8+** accessible en ligne de commande (`php --version`).

## Démarrer
Double-cliquez sur **`start.bat`** (Windows). L'application s'ouvre sur http://localhost:8000.

Ou en ligne de commande :
```bash
php -S localhost:8000 -t public
```
puis ouvrez http://localhost:8000 dans votre navigateur.

## Utilisation
- **Accueil** : la liste de vos tableaux.
  - Cliquez sur un tableau pour l'ouvrir.
  - « + Nouveau tableau » pour en créer un.
  - Survolez une vignette pour la **renommer** (✎) ou la **supprimer** (🗑).
- **Tableau** :
  - « + Ajouter une liste » pour créer une colonne.
  - « + Ajouter une carte » en bas d'une colonne.
  - **Glisser-déposer** une carte pour la déplacer ou la réordonner (dans une liste ou entre listes).
  - Glissez l'**en-tête** d'une liste pour réordonner les colonnes.
  - **Double-clic** sur une carte pour l'éditer, sur le titre d'une liste pour la renommer.
  - Survolez une carte pour la **supprimer** (✕).
- **Enregistrement automatique** à chaque modification.
- **Exporter** (en haut à droite) : télécharge une sauvegarde JSON datée.
- **Importer** : restaure une sauvegarde. Le contenu du fichier **remplace**
  l'intégralité des tableaux, après confirmation.

## Où vivent les données

L'application choisit son stockage d'après l'adresse qui la sert :

| Adresse | Stockage | Fichier |
|---|---|---|
| `localhost` (via `start.bat`) | API PHP locale | `data/board.json` |
| GitHub Pages, téléphone | Google Drive | `organiseur-board.json` |

Les deux copies sont **indépendantes** : ce qui est modifié en local ne remonte
pas dans le Drive, et inversement. Le pont entre les deux, ce sont les boutons
Exporter et Importer.

## Sauvegarde
Cliquez sur **Exporter** : le fichier daté part dans vos téléchargements.
Pour le restaurer, ou pour transférer un tableau d'un stockage à l'autre,
cliquez sur **Importer** et choisissez ce fichier.

## Structure
```
Organiseur/
├── public/          # index.html, style.css, app.js, api.php
│   └── api.php      # mini-API JSON (load / save, écriture atomique)
├── data/            # board.json — vos données (local, non versionné)
├── start.bat        # lance le serveur PHP + ouvre le navigateur
└── README.md
```

## Pile technique
- **Backend** : PHP nu (serveur intégré `php -S`), une mini-API JSON.
- **Frontend** : HTML/CSS/JavaScript natif, glisser-déposer via l'API Drag & Drop du navigateur.
- **Stockage** : fichier JSON local.
