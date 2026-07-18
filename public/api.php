<?php
declare(strict_types=1);

/**
 * Mini-API JSON de l'Organiseur — usage local uniquement.
 *   GET  api.php?action=load   -> renvoie l'état complet (data/board.json)
 *   POST api.php?action=save   -> enregistre l'état (corps = JSON), écriture atomique
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

$dataDir  = __DIR__ . '/../data';
$dataFile = $dataDir . '/board.json';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = $_GET['action'] ?? '';

/** Envoie une réponse JSON et termine. */
function send($data, int $code = 200): void {
    http_response_code($code);
    echo json_encode(
        $data,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT
    );
    exit;
}

/** État vide par défaut. */
function defaultState(): array {
    return ['version' => 1, 'boards' => []];
}

if ($method === 'GET' && $action === 'load') {
    if (!is_file($dataFile)) {
        send(defaultState());
    }
    $raw  = file_get_contents($dataFile);
    $data = json_decode($raw, true);
    if (!is_array($data)) {
        send(['error' => 'Fichier de données illisible ou corrompu.'], 500);
    }
    send($data);
}

if ($method === 'POST' && $action === 'save') {
    $raw  = file_get_contents('php://input');
    $data = json_decode($raw, true);
    if (!is_array($data) || !isset($data['boards']) || !is_array($data['boards'])) {
        send(['error' => 'Données invalides.'], 400);
    }

    if (!is_dir($dataDir) && !@mkdir($dataDir, 0777, true) && !is_dir($dataDir)) {
        send(['error' => 'Impossible de créer le dossier de données.'], 500);
    }

    $json = json_encode(
        $data,
        JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT
    );
    if ($json === false) {
        send(['error' => 'Encodage JSON impossible.'], 500);
    }

    // Écriture atomique : fichier temporaire puis renommage.
    // Le nom du temporaire est unique par requête, sinon deux sauvegardes
    // simultanées écriraient dans le même fichier et se corrompraient.
    $tmp = $dataFile . '.' . bin2hex(random_bytes(6)) . '.tmp';
    if (file_put_contents($tmp, $json, LOCK_EX) === false) {
        send(['error' => 'Écriture impossible.'], 500);
    }
    // Sous Windows, rename() peut échouer si la cible existe : on réessaie après suppression.
    if (!@rename($tmp, $dataFile)) {
        if (is_file($dataFile)) {
            @unlink($dataFile);
        }
        if (!@rename($tmp, $dataFile)) {
            @unlink($tmp);
            send(['error' => 'Écriture finale impossible.'], 500);
        }
    }
    send(['ok' => true]);
}

send(['error' => 'Route inconnue.'], 404);
