<?php
// Point d'accès des imprimantes Star (Star CloudPRNT, ex. TSP143IV, mC-Print3).
// URL à saisir dans l'imprimante : https://viet-nam-pau.fr/commande/star.php?cle=<ID des Réglages>
//  - POST : l'imprimante demande s'il y a un ticket ; on répond jobReady + jobToken.
//  - GET (type=…) : elle télécharge le ticket, rendu en image PNG.
//  - GET avec « delete », ou DELETE : elle confirme l'impression (code=200 OK…).
declare(strict_types=1);
require __DIR__ . '/lib.php';
en_tetes_prives();

// Certaines imprimantes ajoutent « ?mac=… » derrière une URL qui contient déjà « ?cle=… ».
$cle = (string)($_GET['cle'] ?? '');
if (strpos($cle, '?') !== false) {
    [$cle, $reste] = explode('?', $cle, 2);
    parse_str($reste, $extra);
    $_GET += $extra;
}
if (!imprimante_autorisee($cle)) { http_response_code(403); exit; }
set_reglage('imprimante_vue', (string)time());
set_reglage('imprimante_vue_modele', 'star');

$methode = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$token = (string)($_GET['token'] ?? '');
$id = preg_match('/^t(\d+)$/', $token, $m) ? (int)$m[1] : 0;

/** Sans jeton (vieux firmware) : le plus ancien ticket envoyé et pas encore confirmé. */
function ticket_en_cours(int $id): ?array {
    if ($id) return ticket_par_id($id);
    $t = db()->query('SELECT id FROM tickets WHERE etat = "envoye" ORDER BY id LIMIT 1')->fetchColumn();
    return $t ? ticket_par_id((int)$t) : null;
}

if ($methode === 'POST') {
    header('Content-Type: application/json');
    $j = prendre_tickets(1);
    if (!$j) { echo json_encode(['jobReady' => false]); exit; }
    echo json_encode(['jobReady' => true, 'mediaTypes' => ['image/png'],
                      'jobToken' => 't' . (int)$j[0]['ticket']['id'], 'deleteMethod' => 'GET']);
    exit;
}

if ($methode === 'DELETE' || isset($_GET['delete'])) {
    $j = ticket_en_cours($id);
    if ($j) {
        $code = trim((string)($_GET['code'] ?? ''));
        $ok = $code === '' || strcasecmp($code, 'OK') === 0 || substr($code, 0, 1) === '2';
        marquer_ticket((int)$j['ticket']['id'], $ok, $code);
    }
    exit;
}

if ($methode === 'GET') {
    $j = ticket_en_cours($id);
    if (!$j) { http_response_code(404); exit; }
    header('Content-Type: image/png');
    echo ticket_png($j['commande'], $j['ticket']['type']);
    exit;
}
http_response_code(405);
