<?php
// API JSON de la commande en ligne (prototype caché, paiement fictif).
declare(strict_types=1);
require __DIR__ . '/web.php';
en_tetes_prives();

if (($_SERVER['HTTP_X_REQUESTED_WITH'] ?? '') !== 'vnp-web') json_sortie(['erreur' => 'Requête refusée.'], 400);
if (!web_connecte()) json_sortie(['erreur' => 'Session expirée, rechargez la page.', 'deconnecte' => true], 401);

$action = (string)($_GET['a'] ?? '');
$d = json_decode((string)file_get_contents('php://input'), true) ?: [];

try {
    switch ($action) {
        case 'carte':
            json_sortie(['carte' => web_carte(), 'epuises' => epuises(), 'jours' => web_creneaux(), 'test' => web_creneau_test(), 'fenetres' => WEB_FENETRES_FORMULES, 'maintenant' => time()]);
        case 'payer':
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_sortie(['erreur' => 'POST attendu.'], 405);
            $r = web_commander($d);
            json_sortie($r, isset($r['erreur']) ? 400 : 200);
        case 'suivi':
            $c = web_suivi((string)($_GET['cle'] ?? ''));
            json_sortie($c ? ['commande' => $c] : ['erreur' => 'Commande introuvable.'], $c ? 200 : 404);
        default:
            json_sortie(['erreur' => 'Action inconnue.'], 400);
    }
} catch (InvalidArgumentException $e) {
    json_sortie(['erreur' => $e->getMessage()], 400);
} catch (Throwable $e) {
    error_log('emporter-en-ligne: ' . $e->getMessage());
    json_sortie(['erreur' => 'Erreur du serveur, réessayez.'], 500);
}
