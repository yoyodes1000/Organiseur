<?php
declare(strict_types=1);

/**
 * Mini-API JSON de l'Organiseur — usage local uniquement.
 *
 *   GET  api.php?action=version -> { version }            (léger : sert à la surveillance)
 *   GET  api.php?action=load    -> { version, data }
 *   POST api.php?action=save    -> corps { version, data }
 *
 * Concurrence optimiste : une sauvegarde n'est acceptée que si le client
 * connaît la version actuelle du fichier. Sinon elle est refusée (409) plutôt
 * que d'écraser une modification faite ailleurs.
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const HTTP_BAD_REQUEST = 400;
const HTTP_CONFLICT    = 409;
const HTTP_NOT_FOUND   = 404;
const HTTP_SERVER_ERROR = 500;

$dataDir  = __DIR__ . '/../data';
$dataFile = $dataDir . '/board.json';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = $_GET['action'] ?? '';

/** Envoie une réponse JSON et termine. */
function send($payload, int $code = 200): void {
    http_response_code($code);
    echo json_encode(
        $payload,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT
    );
    exit;
}

/** État vide par défaut. */
function defaultState(): array {
    return ['version' => 1, 'boards' => []];
}

/**
 * Empreinte du contenu du fichier : change dès qu'un seul caractère change.
 * Sert de numéro de version pour détecter les modifications extérieures.
 */
function fileVersion(string $file): ?string {
    clearstatcache(true, $file);
    return is_file($file) ? md5_file($file) : null;
}

if ($method === 'GET' && $action === 'version') {
    send(['version' => fileVersion($dataFile)]);
}

if ($method === 'GET' && $action === 'load') {
    if (!is_file($dataFile)) {
        send(['version' => null, 'data' => defaultState()]);
    }
    $decoded = json_decode(file_get_contents($dataFile), true);
    if (!is_array($decoded)) {
        send(['error' => 'Fichier de données illisible ou corrompu.'], HTTP_SERVER_ERROR);
    }
    send(['version' => fileVersion($dataFile), 'data' => $decoded]);
}

if ($method === 'POST' && $action === 'save') {
    $payload = json_decode(file_get_contents('php://input'), true);

    if (!is_array($payload) || !array_key_exists('data', $payload)) {
        send(['error' => 'Requête invalide : "version" et "data" sont attendus.'], HTTP_BAD_REQUEST);
    }

    $data = $payload['data'];
    if (!is_array($data) || !isset($data['boards']) || !is_array($data['boards'])) {
        send(['error' => 'Données invalides.'], HTTP_BAD_REQUEST);
    }

    // Le fichier a-t-il changé depuis que le client l'a lu ?
    $currentVersion = fileVersion($dataFile);
    $knownVersion   = $payload['version'] ?? null;
    if ($currentVersion !== $knownVersion) {
        send(['error' => 'conflit', 'version' => $currentVersion], HTTP_CONFLICT);
    }

    if (!is_dir($dataDir) && !@mkdir($dataDir, 0777, true) && !is_dir($dataDir)) {
        send(['error' => 'Impossible de créer le dossier de données.'], HTTP_SERVER_ERROR);
    }

    $json = json_encode(
        $data,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT
    );
    if ($json === false) {
        send(['error' => 'Encodage JSON impossible.'], HTTP_SERVER_ERROR);
    }

    // Écriture atomique : fichier temporaire puis renommage.
    // Le nom du temporaire est unique par requête, sinon deux sauvegardes
    // simultanées écriraient dans le même fichier et se corrompraient.
    $tmp = $dataFile . '.' . bin2hex(random_bytes(6)) . '.tmp';
    if (file_put_contents($tmp, $json, LOCK_EX) === false) {
        send(['error' => 'Écriture impossible.'], HTTP_SERVER_ERROR);
    }
    // Sous Windows, rename() peut échouer si la cible existe : on réessaie après suppression.
    if (!@rename($tmp, $dataFile)) {
        if (is_file($dataFile)) {
            @unlink($dataFile);
        }
        if (!@rename($tmp, $dataFile)) {
            @unlink($tmp);
            send(['error' => 'Écriture finale impossible.'], HTTP_SERVER_ERROR);
        }
    }

    send(['ok' => true, 'version' => fileVersion($dataFile)]);
}

send(['error' => 'Route inconnue.'], HTTP_NOT_FOUND);
