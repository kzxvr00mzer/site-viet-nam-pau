<?php
// Le Vietnam Pau — commande à emporter en ligne (PROTOTYPE caché, paiement FICTIF).
// Page non liée depuis le site, protégée par un mot de passe, jamais indexée.
// Une commande « payée » arrive dans l'appli cuisine /commande/ comme une commande
// à emporter, avec l'étiquette « En ligne · payée ». Aucun argent n'est encaissé.

declare(strict_types=1);
require __DIR__ . '/../commande/lib.php';

const WEB_COOKIE = 'vnp_en_ligne';
const WEB_JOURS_SESSION = 30;
// Mot de passe d'accès à la page de test (haché ; le mot de passe n'est pas dans le code).
const WEB_MDP_HASH = '$2y$11$0VOdDxXG10vm2GHeW89EsOFP4rH2VWTNPSiklNXT7VZ3X9EjArsM6';
const WEB_DELAI_MIN = 30;   // minutes minimum entre la commande et le retrait
const WEB_PAS = 15;         // un créneau toutes les 15 minutes
const WEB_JOURS = 10;       // créneaux proposés sur les 10 prochains jours
// Horaires de retrait par jour (1 = lundi … 7 = dimanche) : comme les horaires du site.
const WEB_HORAIRES = [
    2 => [['12:00', '14:00']],
    3 => [['12:00', '14:00']],
    4 => [['12:00', '14:00']],
    5 => [['12:00', '14:00'], ['18:30', '21:30']],
    6 => [['12:00', '14:00'], ['18:30', '21:30']],
];
// Heures de retrait des formules (Kevin) : Menu du midi 12h–14h, Menu du soir 19h–21h30.
const WEB_FENETRES_FORMULES = ['midi' => ['12:00', '14:00'], 'soir' => ['19:00', '21:30']];

function web_fenetre_ok(string $service, string $h): bool {
    $f = WEB_FENETRES_FORMULES[$service] ?? null;
    return !$f || ($h >= $f[0] && $h <= $f[1]);
}
function web_fenetre_txt(string $service): string {
    $f = WEB_FENETRES_FORMULES[$service];
    return 'entre ' . preg_replace('/:00$|:/', 'h', $f[0]) . ' et ' . preg_replace('/:00$|:/', 'h', $f[1]);
}
// Fermetures exceptionnelles (dates incluses).
const WEB_FERMETURES = [['2026-12-15', '2026-12-21']];

function web_db(): PDO {
    $pdo = db();
    $pdo->exec('CREATE TABLE IF NOT EXISTS jetons_web (hash TEXT PRIMARY KEY, expire INTEGER)');
    return $pdo;
}

function web_cookie(string $valeur, int $expire): void {
    header('Set-Cookie: ' . WEB_COOKIE . '=' . rawurlencode($valeur)
        . '; Expires=' . gmdate('D, d M Y H:i:s', $expire) . ' GMT; Max-Age=' . max(0, $expire - time())
        . '; Path=' . chemin_appli() . (https() ? '; Secure' : '') . '; HttpOnly; SameSite=Lax', false);
}

function web_connecter(string $mdp): bool {
    if (trop_d_essais()) return false;
    if (!password_verify($mdp, WEB_MDP_HASH)) {
        db()->prepare('INSERT INTO essais (ip, t) VALUES (?, ?)')->execute([ip(), time()]);
        usleep(400000);
        return false;
    }
    $jeton = bin2hex(random_bytes(32));
    $exp = time() + WEB_JOURS_SESSION * 86400;
    web_db()->prepare('INSERT INTO jetons_web (hash, expire) VALUES (?, ?)')->execute([hash('sha256', $jeton), $exp]);
    web_cookie($jeton, $exp);
    return true;
}

function web_connecte(): bool {
    $j = $_COOKIE[WEB_COOKIE] ?? '';
    if ($j === '') return false;
    web_db()->prepare('DELETE FROM jetons_web WHERE expire < ?')->execute([time()]);
    $st = web_db()->prepare('SELECT 1 FROM jetons_web WHERE hash = ?');
    $st->execute([hash('sha256', $j)]);
    return (bool)$st->fetchColumn();
}

function web_ferme(string $jour): bool {
    foreach (WEB_FERMETURES as $f) if ($jour >= $f[0] && $jour <= $f[1]) return true;
    return false;
}

const WEB_JOURS_NOMS = ['', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const WEB_MOIS = ['', 'janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

function web_libelle_jour(int $ts): string {
    $j = date('Y-m-d', $ts);
    $pre = $j === date('Y-m-d') ? "Aujourd'hui, " : ($j === date('Y-m-d', strtotime('tomorrow')) ? 'Demain, ' : '');
    $txt = WEB_JOURS_NOMS[(int)date('N', $ts)] . ' ' . date('j', $ts) . ' ' . WEB_MOIS[(int)date('n', $ts)];
    return $pre === '' ? ucfirst($txt) : $pre . $txt;
}

/** Créneau « test » : aujourd'hui dans 20 minutes, même restaurant fermé (pour voir la commande arriver en cuisine). */
function web_creneau_test(): ?array {
    $t = (int)(ceil((time() + 20 * 60) / 300) * 300);
    if (date('Y-m-d', $t) !== date('Y-m-d')) return null;
    return ['jour' => date('Y-m-d'), 'h' => date('H:i', $t), 'service' => service_de($t), 'test' => true];
}

/** Jours et créneaux de retrait proposés (fermetures et délai minimum compris). */
function web_creneaux(): array {
    $jours = [];
    $min = time() + WEB_DELAI_MIN * 60;
    for ($n = 0; $n < WEB_JOURS; $n++) {
        $ts = strtotime("today +$n day");
        $jour = date('Y-m-d', $ts);
        $plages = WEB_HORAIRES[(int)date('N', $ts)] ?? [];
        if (!$plages || web_ferme($jour)) continue;
        $cr = [];
        foreach ($plages as $p) {
            for ($t = strtotime("$jour {$p[0]}"); $t <= strtotime("$jour {$p[1]}"); $t += WEB_PAS * 60) {
                if ($t < $min) continue;
                $cr[] = ['h' => date('H:i', $t), 'service' => service_de($t)];
            }
        }
        if ($cr) $jours[] = ['jour' => $jour, 'libelle' => web_libelle_jour($ts), 'creneaux' => $cr];
    }
    return $jours;
}

/** Retrouve un créneau proposé (le client ne peut pas en inventer un). */
function web_creneau(string $jour, string $h): ?array {
    $t = web_creneau_test();
    if ($t && $t['jour'] === $jour && $t['h'] === $h) return $t;
    foreach (web_creneaux() as $j) {
        if ($j['jour'] !== $jour) continue;
        foreach ($j['creneaux'] as $c) if ($c['h'] === $h) return $c + ['jour' => $jour, 'test' => false];
    }
    return null;
}

/** Carte à emporter pour les clients : sans « Autre entrée » à taper ni plats spéciaux gardés en mémoire, avec les plats épuisés du jour. */
function web_carte(): array {
    $c = carte()['emporter'];
    foreach ($c['categories'] as &$cat) foreach ($cat['plats'] as &$p) {
        if (empty($p['choix'])) continue;
        foreach ($p['choix'] as &$ch) $ch['options'] = array_values(array_map(function ($o) { unset($o['libre']); return $o; }, $ch['options']));
        unset($ch);
    }
    unset($cat, $p);
    // Options « libre » retirées : on garde leur position (indices) pour le serveur, mais masquées côté client.
    foreach (carte()['emporter']['categories'] as $ci => $cat) foreach ($cat['plats'] as $pi => $p)
        foreach (($p['choix'] ?? []) as $hi => $ch) foreach ($ch['options'] as $oi => $o)
            if (!empty($o['libre']) || !empty($o['memo'])) $c['categories'][$ci]['plats'][$pi]['choix'][$hi]['options'][$oi]['cache'] = true;
    // Articles supprimés ou en pause dans Réglages : invisibles pour les clients.
    foreach ($c['categories'] as &$cat) $cat['plats'] = array_values(array_filter($cat['plats'], function ($p) { return empty($p['supprime']) && empty($p['pause']); }));
    unset($cat);
    $c['categories'] = array_values(array_filter($c['categories'], function ($cat) { return count($cat['plats']) > 0; }));
    return $c;
}

function web_luhn(string $n): bool {
    $s = 0; $double = false;
    for ($i = strlen($n) - 1; $i >= 0; $i--) {
        $d = (int)$n[$i];
        if ($double) { $d *= 2; if ($d > 9) $d -= 9; }
        $s += $d; $double = !$double;
    }
    return $s % 10 === 0;
}

/** Paiement SIMULÉ « façon Stripe » : cartes de test Stripe, aucun appel extérieur, aucun débit. */
function web_paiement_simule(array $carte): array {
    $num = preg_replace('/\D/', '', (string)($carte['numero'] ?? ''));
    $exp = preg_replace('/\D/', '', (string)($carte['expiration'] ?? ''));
    $cvc = preg_replace('/\D/', '', (string)($carte['cvc'] ?? ''));
    if (strlen($num) < 13 || strlen($num) > 19 || !web_luhn($num)) return ['erreur' => 'Le numéro de carte est invalide.', 'champ' => 'numero'];
    if (strlen($exp) !== 4) return ['erreur' => "La date d'expiration est incomplète.", 'champ' => 'expiration'];
    $mm = (int)substr($exp, 0, 2); $aa = 2000 + (int)substr($exp, 2, 2);
    if ($mm < 1 || $mm > 12) return ['erreur' => "La date d'expiration est invalide.", 'champ' => 'expiration'];
    if ($aa * 100 + $mm < (int)date('Y') * 100 + (int)date('n')) return ['erreur' => "L'année d'expiration de votre carte est passée.", 'champ' => 'expiration'];
    if (strlen($cvc) < 3) return ['erreur' => 'Le code de sécurité de votre carte est incomplet.', 'champ' => 'cvc'];
    $refus = [
        '4000000000000002' => 'Votre carte a été refusée.',
        '4000000000009995' => 'Fonds insuffisants sur votre carte.',
        '4000000000000069' => 'Votre carte a expiré.',
        '4000000000000127' => 'Le code de sécurité de votre carte est incorrect.',
    ];
    if (isset($refus[$num])) return ['erreur' => $refus[$num], 'champ' => 'numero'];
    $marque = $num[0] === '4' ? 'Visa' : (in_array(substr($num, 0, 2), ['51', '52', '53', '54', '55', '22', '23', '24', '25', '26', '27'], true) ? 'Mastercard' : (in_array(substr($num, 0, 2), ['34', '37'], true) ? 'Amex' : 'Carte'));
    return ['id' => 'pi_test_' . bin2hex(random_bytes(10)), 'last4' => substr($num, -4), 'marque' => $marque];
}

function web_total(array $lignes): float {
    $t = 0.0;
    foreach ($lignes as $l) $t += (float)($l['prix'] ?? 0) * (int)$l['qte'];
    return round($t, 2);
}

function web_euro(float $p): string { return number_format($p, 2, ',', ' ') . ' €'; }

/** Commande payée (simulation) : vérifie tout côté serveur puis l'envoie dans l'appli cuisine. */
function web_commander(array $d): array {
    $nom = texte_court((string)($d['nom'] ?? ''), 20);
    $tel = preg_replace('/[^\d+]/', '', (string)($d['tel'] ?? ''));
    if (mb_strlen($nom) < 2) return ['erreur' => 'Indiquez votre nom.', 'champ' => 'nom'];
    if (!preg_match('/^(\+33|0)[1-9]\d{8}$/', $tel)) return ['erreur' => 'Indiquez un numéro de téléphone valide.', 'champ' => 'tel'];
    $cr = web_creneau((string)($d['jour'] ?? ''), (string)($d['retrait'] ?? ''));
    if (!$cr) return ['erreur' => "Ce créneau n'est plus disponible, choisissez-en un autre.", 'champ' => 'creneau'];
    $brutes = [];
    foreach ((array)($d['lignes'] ?? []) as $b) {
        if (!is_array($b) || strpos((string)($b['id'] ?? ''), '__') === 0) continue;
        unset($b['libres'], $b['suivre'], $b['part']);
        $b['note'] = texte_court((string)($b['note'] ?? ''), 80);  // ex. « sans oignons »
        $brutes[] = $b;
    }
    $idx = plats_index('emporter');
    foreach ($brutes as $b) {
        $p = $idx[(string)($b['id'] ?? '')][0] ?? null;
        if (!$p) continue;
        foreach (($p['choix'] ?? []) as $i => $ch) {
            $k = $b['choix'][$i] ?? null;
            if ($k === null || !isset($ch['options'][(int)$k]) || !empty($ch['options'][(int)$k]['libre']))
                return ['erreur' => $p['nom'] . ' : choix « ' . $ch['label'] . ' » manquant.'];
        }
        if (!$cr['test'] && !empty($p['service']) && !web_fenetre_ok($p['service'], $cr['h']))
            return ['erreur' => 'Le ' . $p['nom'] . ' se retire ' . web_fenetre_txt($p['service']) . ' : changez de créneau ou retirez-le.', 'champ' => 'creneau'];
    }
    $lignes = lignes_valides($brutes, 'emporter');
    if (!$lignes) return ['erreur' => 'Votre panier est vide.'];
    if ($cr['jour'] === date('Y-m-d'))
        foreach ($lignes as $l) if (in_array($l['id'], epuises(), true)) return ['erreur' => $l['nom'] . " n'est plus disponible aujourd'hui : retirez-le du panier."];
    $total = web_total($lignes);
    $p = web_paiement_simule((array)($d['carte'] ?? []));
    if (isset($p['erreur'])) return $p + ['paiement' => true];
    $t = strtotime($cr['jour'] . ' ' . $cr['h']);
    $c = creer_commande([
        'mode' => 'emporter', 'table' => $nom, 'retrait' => $cr['h'], 'lignes' => $brutes,
        'cle' => 'web-' . bin2hex(random_bytes(8)),
        'note' => (($nc = texte_court((string)($d['note'] ?? ''), 100)) !== '' ? $nc . ' — ' : '') . 'PAYÉE EN LIGNE (TEST) ' . web_euro($total) . ' · ' . $p['marque'] . ' •••• ' . $p['last4'] . ' · Tél ' . $tel
            . ($cr['jour'] !== date('Y-m-d') ? ' · commandée le ' . date('d/m à H:i') : ''),
    ], [
        'canal' => 'web', 'jour' => $cr['jour'], 'service' => $cr['service'],
        // Commande pour un autre jour : le chrono cuisine démarre 30 min avant le retrait.
        'cree' => $cr['jour'] === date('Y-m-d') ? time() : $t - 1800,
    ]);
    return ['commande' => web_suivi_formater($c), 'paiement' => $p, 'total' => $total];
}

function web_suivi_formater(array $c): array {
    return [
        'cle' => $c['cle'], 'numero' => $c['numero'], 'nom' => $c['table_nom'], 'jour' => $c['jour'],
        'libelle_jour' => web_libelle_jour(strtotime($c['jour'] . ' 12:00')), 'retrait' => $c['retrait'], 'etat' => $c['etat'],
        'lignes' => array_map(function ($l) { return ['nom' => $l['nom'], 'qte' => $l['qte'], 'options' => $l['options'], 'prix' => $l['prix'], 'note' => $l['note'] ?? '']; }, $c['lignes']),
        'total' => web_total($c['lignes']),
    ];
}

function web_suivi(string $cle): ?array {
    if (!preg_match('/^web-[a-f0-9]{16}$/', $cle)) return null;
    $st = db()->prepare('SELECT id FROM commandes WHERE cle = ?');
    $st->execute([$cle]);
    $id = (int)$st->fetchColumn();
    return $id ? web_suivi_formater(commande($id)) : null;
}
