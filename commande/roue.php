<?php
// Roue des avis Google (page /jeu) : tirage, état d'un ticket, validation au comptoir avec le code PIN.
// Ouvert sans mot de passe (les clients y accèdent depuis leur téléphone) ; la validation exige le PIN.
declare(strict_types=1);
require __DIR__ . '/lib.php';
header('X-Robots-Tag: noindex, nofollow');
header('Cache-Control: no-store');

if (($_SERVER['HTTP_X_REQUESTED_WITH'] ?? '') !== 'vnp-roue') json_sortie(['erreur' => 'Requête refusée.'], 400);
$action = (string)($_GET['a'] ?? '');
$d = json_decode((string)file_get_contents('php://input'), true) ?: [];
$post = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';

try {
    switch ($action) {
        case 'lots':    // pour dessiner la roue (sans les pourcentages)
            json_sortie(['lots' => roue_lots_publics(), 'tour' => roue_tour()]);
        case 'tirer':
            if (!$post) json_sortie(['erreur' => 'POST attendu.'], 405);
            json_sortie(['ticket' => roue_tirer((string)($d['appareil'] ?? '')), 'lots' => roue_lots_publics()]);
        case 'ticket':
            $t = roue_ticket($d['code'] ?? ($_GET['code'] ?? ''));
            if (!$t) json_sortie(['erreur' => 'Ticket inconnu.', 'inconnu' => true], 404);
            json_sortie(['ticket' => $t]);
        case 'valider':
            if (!$post) json_sortie(['erreur' => 'POST attendu.'], 405);
            if (reglage('roue_pin') === null) json_sortie(['erreur' => 'Code PIN pas encore choisi : validez depuis l\'appli de commande (onglet 🎁).'], 400);
            if (trop_d_essais()) json_sortie(['erreur' => 'Trop d\'essais. Réessayez dans 15 minutes.'], 429);
            if (!roue_pin_ok((string)($d['pin'] ?? ''))) json_sortie(['erreur' => 'Code PIN incorrect.'], 403);
            json_sortie(['ticket' => roue_valider($d['code'] ?? '', 'pin')]);
    }
    json_sortie(['erreur' => 'Action inconnue.'], 404);
} catch (InvalidArgumentException $e) {
    json_sortie(['erreur' => $e->getMessage()], 400);
}
