<?php
// API JSON de la gestion des gains de Lescar (réservée aux appareils connectés avec le mot de passe).
declare(strict_types=1);
const ETAB = 'lescar';
require __DIR__ . '/../commande/lib.php';
en_tetes_prives();

if (($_SERVER['HTTP_X_REQUESTED_WITH'] ?? '') !== 'vnp') json_sortie(['erreur' => 'Requête refusée.'], 400);
if (!est_connecte()) json_sortie(['erreur' => 'Session expirée, reconnectez-vous.', 'deconnecte' => true], 401);

$action = (string)($_GET['a'] ?? '');
$d = json_decode((string)file_get_contents('php://input'), true) ?: [];

try {
    switch ($action) {
        case 'mot_de_passe':
            $ancien = (string)($d['ancien'] ?? ''); $nouveau = (string)($d['nouveau'] ?? '');
            if (!password_verify($ancien, (string)reglage('mot_de_passe'))) json_sortie(['erreur' => 'Mot de passe actuel incorrect.'], 400);
            if (mb_strlen($nouveau) < 8) json_sortie(['erreur' => 'Le nouveau mot de passe doit faire au moins 8 caractères.'], 400);
            set_reglage('mot_de_passe', password_hash($nouveau, PASSWORD_DEFAULT));
            deconnecter(true);
            json_sortie(['ok' => true, 'deconnecte' => true]);
        case 'roue':          // gains de la roue : liste, recherche, totaux
            json_sortie(roue_liste((string)($d['q'] ?? '')));
        case 'roue_lots':     // nouveaux lots et pourcentages de la roue
            json_sortie(['lots' => roue_set_lots(array_values((array)($d['lots'] ?? [])))]);
        case 'roue_nouveau_tour':   // tout le monde peut rejouer une fois (les gains déjà tirés restent valables)
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_sortie(['erreur' => 'POST attendu.'], 405);
            roue_nouveau_tour((string)($d['pin'] ?? ''));
            json_sortie(['ok' => true, 'tour' => roue_tour()]);
        case 'roue_ticket':   // un code tapé dans l'onglet « Valider » : quel cadeau, encore valable ?
            json_sortie(['ticket' => roue_ticket($d['code'] ?? '')]);
        case 'roue_valider':
            json_sortie(['ticket' => roue_valider($d['code'] ?? '', 'appli')]);
        case 'roue_annuler':  // annuler une validation faite par erreur
            json_sortie(['ticket' => roue_annuler($d['code'] ?? '')]);
        case 'roue_supprimer':  // ticket effacé pour de bon, code PIN demandé
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_sortie(['erreur' => 'POST attendu.'], 405);
            roue_supprimer($d['code'] ?? '', (string)($d['pin'] ?? ''));
            json_sortie(['ok' => true]);
        case 'roue_pin':
            $pin = (string)($d['pin'] ?? '');
            if (!preg_match('/^\d{4,8}$/', $pin)) json_sortie(['erreur' => 'Le code PIN doit faire 4 à 8 chiffres.'], 400);
            set_reglage('roue_pin', password_hash($pin, PASSWORD_DEFAULT));
            json_sortie(['ok' => true]);
        case 'deconnexion':
            deconnecter(!empty($d['partout']));
            json_sortie(['ok' => true, 'deconnecte' => true]);
    }
    json_sortie(['erreur' => 'Action inconnue.'], 404);
} catch (InvalidArgumentException $e) {
    json_sortie(['erreur' => $e->getMessage()], 400);
}
