<?php
// Le Vietnam Pau — appli de commandes vers la cuisine : fonctions communes.
// Aucune donnée secrète ici : le mot de passe (haché) et l'identifiant de
// l'imprimante sont créés au premier lancement et rangés dans le dossier de données.

declare(strict_types=1);
date_default_timezone_set('Europe/Paris');
mb_internal_encoding('UTF-8');

const COOKIE_NAME = 'vnp_commande';
const COOKIE_DAYS = 90;
const NB_TABLES = 20;              // nombre de boutons « Table » affichés
const RENVOI_SECONDES = 90;        // ticket envoyé mais non confirmé : renvoyé après ce délai
const IMPRIMANTE_HORS_LIGNE = 45;  // secondes sans nouvelle de l'imprimante avant l'alerte

/** Dossier des données : à côté de www/ (hors du site) si possible, sinon commande/data/. */
function data_dir(): string {
    static $dir = null;
    if ($dir !== null) return $dir;
    $candidats = [];
    $root = $_SERVER['DOCUMENT_ROOT'] ?? '';
    if ($root !== '') $candidats[] = dirname(rtrim($root, '/')) . '/commande-data';
    $candidats[] = __DIR__ . '/data';
    foreach ($candidats as $c) {
        if (is_dir($c) && is_writable($c)) return $dir = $c;
        if (!file_exists($c) && @mkdir($c, 0700, true)) return $dir = $c;
    }
    http_response_code(500);
    exit('Impossible de créer le dossier de données.');
}

function db(): PDO {
    static $pdo = null;
    if ($pdo) return $pdo;
    $pdo = new PDO('sqlite:' . data_dir() . '/commandes.sqlite');
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    $pdo->exec('PRAGMA busy_timeout = 5000');
    $pdo->exec('CREATE TABLE IF NOT EXISTS reglages (cle TEXT PRIMARY KEY, valeur TEXT)');
    $pdo->exec('CREATE TABLE IF NOT EXISTS jetons (hash TEXT PRIMARY KEY, expire INTEGER)');
    $pdo->exec('CREATE TABLE IF NOT EXISTS essais (ip TEXT, t INTEGER)');
    $pdo->exec('CREATE TABLE IF NOT EXISTS commandes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, jour TEXT, numero INTEGER, cree INTEGER,
        table_nom TEXT, couverts INTEGER, serveur TEXT, note TEXT, lignes TEXT,
        suite INTEGER DEFAULT 0, etat TEXT DEFAULT "en_cours")');
    $pdo->exec('CREATE TABLE IF NOT EXISTS tickets (
        id INTEGER PRIMARY KEY AUTOINCREMENT, commande_id INTEGER, type TEXT, cree INTEGER,
        etat TEXT DEFAULT "attente", envoye INTEGER, fini INTEGER, erreur TEXT)');
    return $pdo;
}

function reglage(string $cle, ?string $defaut = null): ?string {
    $st = db()->prepare('SELECT valeur FROM reglages WHERE cle = ?');
    $st->execute([$cle]);
    $v = $st->fetchColumn();
    return $v === false ? $defaut : $v;
}
function set_reglage(string $cle, string $valeur): void {
    db()->prepare('INSERT INTO reglages (cle, valeur) VALUES (?, ?) ON CONFLICT(cle) DO UPDATE SET valeur = excluded.valeur')
        ->execute([$cle, $valeur]);
}

function est_installe(): bool { return reglage('mot_de_passe') !== null; }

function installer(string $mdp): void {
    set_reglage('mot_de_passe', password_hash($mdp, PASSWORD_DEFAULT));
    if (reglage('imprimante_id') === null) set_reglage('imprimante_id', bin2hex(random_bytes(12)));
}

function https(): bool {
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
}

function ip(): string { return $_SERVER['REMOTE_ADDR'] ?? '?'; }

function trop_d_essais(): bool {
    db()->prepare('DELETE FROM essais WHERE t < ?')->execute([time() - 900]);
    $st = db()->prepare('SELECT COUNT(*) FROM essais WHERE ip = ?');
    $st->execute([ip()]);
    return (int)$st->fetchColumn() >= 10;
}

function connecter(string $mdp): bool {
    if (trop_d_essais()) return false;
    $hash = reglage('mot_de_passe');
    if (!$hash || !password_verify($mdp, $hash)) {
        db()->prepare('INSERT INTO essais (ip, t) VALUES (?, ?)')->execute([ip(), time()]);
        usleep(400000);
        return false;
    }
    $jeton = bin2hex(random_bytes(32));
    db()->prepare('INSERT INTO jetons (hash, expire) VALUES (?, ?)')
        ->execute([hash('sha256', $jeton), time() + COOKIE_DAYS * 86400]);
    poser_cookie($jeton, time() + COOKIE_DAYS * 86400);
    return true;
}

function poser_cookie(string $valeur, int $expire): void {
    setcookie(COOKIE_NAME, $valeur, [
        'expires' => $expire, 'path' => chemin_appli(), 'secure' => https(),
        'httponly' => true, 'samesite' => 'Strict',
    ]);
}

function chemin_appli(): string {
    $d = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '/commande/x')), '/');
    return $d . '/';
}

function est_connecte(): bool {
    $j = $_COOKIE[COOKIE_NAME] ?? '';
    if ($j === '' || !est_installe()) return false;
    db()->prepare('DELETE FROM jetons WHERE expire < ?')->execute([time()]);
    $st = db()->prepare('SELECT 1 FROM jetons WHERE hash = ?');
    $st->execute([hash('sha256', $j)]);
    return (bool)$st->fetchColumn();
}

function deconnecter(bool $partout = false): void {
    if ($partout) db()->exec('DELETE FROM jetons');
    else db()->prepare('DELETE FROM jetons WHERE hash = ?')->execute([hash('sha256', $_COOKIE[COOKIE_NAME] ?? '')]);
    poser_cookie('', time() - 3600);
}

function en_tetes_prives(): void {
    header('X-Robots-Tag: noindex, nofollow');
    header('Cache-Control: no-store');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: no-referrer');
}

function carte(): array {
    static $c = null;
    if ($c === null) $c = json_decode((string)file_get_contents(__DIR__ . '/menu.json'), true);
    return $c;
}

/** Index des plats : id => [plat, rang de la catégorie, id catégorie]. */
function plats_index(): array {
    static $idx = null;
    if ($idx !== null) return $idx;
    $idx = [];
    foreach (carte()['categories'] as $rang => $cat)
        foreach ($cat['plats'] as $p) $idx[$p['id']] = [$p, $rang, $cat['id']];
    return $idx;
}

/** Vérifie les lignes envoyées par le téléphone et les reconstruit d'après la carte. */
function lignes_valides(array $brutes): array {
    $idx = plats_index();
    $lignes = [];
    foreach ($brutes as $b) {
        if (!is_array($b)) continue;
        $id = (string)($b['id'] ?? '');
        if ($id === '__libre') {
            $nom = texte_court((string)($b['nom'] ?? ''), 60);
            if ($nom === '') continue;
            $plat = ['nom' => $nom, 'prix' => null, 'choix' => []]; $rang = 98; $cat = 'libre';
        } elseif (isset($idx[$id])) {
            [$plat, $rang, $cat] = $idx[$id];
        } else continue;
        $qte = max(1, min(99, (int)($b['qte'] ?? 1)));
        $options = []; $sup = 0.0;
        foreach (($plat['choix'] ?? []) as $i => $ch) {
            $k = $b['choix'][$i] ?? null;
            if ($k === null || !isset($ch['options'][(int)$k])) continue;
            $o = $ch['options'][(int)$k];
            $options[] = $o['n'];
            $sup += (float)($o['p'] ?? 0);
        }
        $lignes[] = [
            'id' => $id, 'nom' => $plat['nom'], 'qte' => $qte, 'options' => $options,
            'note' => texte_court((string)($b['note'] ?? ''), 120),
            'prix' => $plat['prix'] === null ? null : round((float)$plat['prix'] + $sup, 2),
            'rang' => $rang, 'cat' => $cat,
        ];
    }
    usort($lignes, fn($a, $b) => $a['rang'] <=> $b['rang']);
    return $lignes;
}

function texte_court(string $s, int $max): string {
    $s = trim(preg_replace('/\s+/u', ' ', $s) ?? '');
    return mb_substr($s, 0, $max);
}

function creer_commande(array $d): array {
    $lignes = lignes_valides((array)($d['lignes'] ?? []));
    if (!$lignes) throw new InvalidArgumentException('La commande est vide.');
    $table = texte_court((string)($d['table'] ?? ''), 20);
    if ($table === '') throw new InvalidArgumentException('Choisissez une table.');
    $jour = date('Y-m-d');
    $pdo = db();
    $pdo->beginTransaction();
    $st = $pdo->prepare('SELECT COALESCE(MAX(numero), 0) + 1 FROM commandes WHERE jour = ?');
    $st->execute([$jour]);
    $numero = (int)$st->fetchColumn();
    $st = $pdo->prepare('SELECT COUNT(*) FROM commandes WHERE jour = ? AND table_nom = ? AND etat = "en_cours"');
    $st->execute([$jour, $table]);
    $suite = (int)$st->fetchColumn() > 0 ? 1 : 0;
    $pdo->prepare('INSERT INTO commandes (jour, numero, cree, table_nom, couverts, serveur, note, lignes, suite)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        ->execute([$jour, $numero, time(), $table, max(0, min(99, (int)($d['couverts'] ?? 0))),
                   texte_court((string)($d['serveur'] ?? ''), 20), texte_court((string)($d['note'] ?? ''), 200),
                   json_encode($lignes, JSON_UNESCAPED_UNICODE), $suite]);
    $id = (int)$pdo->lastInsertId();
    if (reglage('imprimante_active') === '1')
        $pdo->prepare('INSERT INTO tickets (commande_id, type, cree) VALUES (?, "commande", ?)')->execute([$id, time()]);
    $pdo->commit();
    return commande($id);
}

function commande(int $id): ?array {
    $st = db()->prepare('SELECT * FROM commandes WHERE id = ?');
    $st->execute([$id]);
    $c = $st->fetch();
    return $c ? formater_commande($c) : null;
}

function formater_commande(array $c): array {
    $c['lignes'] = json_decode($c['lignes'], true) ?: [];
    $st = db()->prepare('SELECT etat, erreur, cree, envoye, fini FROM tickets WHERE commande_id = ? ORDER BY id DESC LIMIT 1');
    $st->execute([$c['id']]);
    $c['ticket'] = $st->fetch() ?: null;
    $c['heure'] = date('H:i', (int)$c['cree']);
    foreach (['id', 'numero', 'cree', 'couverts', 'suite'] as $k) $c[$k] = (int)$c[$k];
    return $c;
}

function commandes_du_jour(): array {
    $st = db()->prepare('SELECT * FROM commandes WHERE jour = ? ORDER BY id DESC');
    $st->execute([date('Y-m-d')]);
    return array_map('formater_commande', $st->fetchAll());
}

function etat_imprimante(): array {
    $vu = (int)reglage('imprimante_vue', '0');
    return [
        'derniere_visite' => $vu ?: null,
        'en_ligne' => $vu > 0 && time() - $vu < IMPRIMANTE_HORS_LIGNE,
        'jamais_vue' => $vu === 0,
    ];
}

/* ---------- Ticket cuisine au format ePOS-Print XML (Epson) ---------- */

function x(string $s): string {
    return htmlspecialchars(texte_imprimable($s), ENT_XML1 | ENT_QUOTES, 'UTF-8');
}

/** Garde les lettres accentuées usuelles en français, remplace le reste par de l'ASCII. */
function texte_imprimable(string $s): string {
    $s = strtr($s, ['œ' => 'oe', 'Œ' => 'OE', 'æ' => 'ae', '’' => "'", '‘' => "'", '“' => '"', '”' => '"',
                    '…' => '...', '–' => '-', '—' => '-', '€' => 'EUR', 'ơ' => 'o', 'ở' => 'o', '·' => '-']);
    if (reglage('ticket_sans_accents') === '1') {
        $s = strtr($s, ['é'=>'e','è'=>'e','ê'=>'e','ë'=>'e','à'=>'a','â'=>'a','ä'=>'a','î'=>'i','ï'=>'i','ô'=>'o','ö'=>'o',
                        'ù'=>'u','û'=>'u','ü'=>'u','ç'=>'c','É'=>'E','È'=>'E','Ê'=>'E','À'=>'A','Ç'=>'C','«'=>'"','»'=>'"']);
    }
    // Tout caractère restant hors Latin-1 devient « ? » plutôt qu'un carré illisible.
    return preg_replace('/[^\x{0020}-\x{00FF}\n]/u', '?', $s) ?? $s;
}

function ticket_xml(array $c, string $type): string {
    $L = str_repeat('-', 42) . '&#10;';
    $x = '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">';
    $x .= '<text lang="en" smooth="true"/><text align="center"/>';
    if ($type === 'test') {
        $x .= '<text dw="true" dh="true" em="true">TEST OK&#10;</text><text dw="false" dh="false" em="false">'
            . x('Le Vietnam Pau - appli commandes') . '&#10;' . date('d/m/Y H:i') . '&#10;</text>';
        return $x . '<feed line="3"/><cut type="feed"/></epos-print>';
    }
    if ($c['suite']) $x .= '<text reverse="true" em="true"> SUITE &#10;</text>';
    if ($type === 'reimpression') $x .= '<text reverse="true"> REIMPRESSION &#10;</text>';
    $x .= '<text dw="true" dh="true" em="true">' . x(preg_match('/^\d+$/', $c['table_nom']) ? 'TABLE ' . $c['table_nom'] : mb_strtoupper($c['table_nom'])) . '&#10;</text>';
    $info = 'N° ' . $c['numero'] . '  -  ' . $c['heure'];
    if ($c['couverts']) $info .= '  -  ' . $c['couverts'] . ' couv.';
    $x .= '<text dw="false" dh="false" em="false">' . x($info) . '&#10;';
    if ($c['serveur'] !== '') $x .= x('Serveur : ' . $c['serveur']) . '&#10;';
    $x .= '</text><text align="left"/>' . '<text>' . $L . '</text>';
    $cat = null;
    foreach ($c['lignes'] as $l) {
        if ($l['cat'] === 'boissons' && $cat !== 'boissons') $x .= '<text em="true">' . x('BOISSONS') . '&#10;</text>';
        $cat = $l['cat'];
        $x .= '<text dh="true" em="true">' . x($l['qte'] . ' x ' . $l['nom']) . '&#10;</text>';
        foreach ($l['options'] as $o) $x .= '<text dh="false" em="false">' . x('     > ' . $o) . '&#10;</text>';
        if ($l['note'] !== '') $x .= '<text dh="false" em="true">' . x('     ! ' . $l['note']) . '&#10;</text>';
        $x .= '<text dh="false" em="false"/>';
    }
    if ($c['note'] !== '') $x .= '<text>' . $L . '</text><text em="true">' . x('NOTE : ' . $c['note']) . '&#10;</text><text em="false"/>';
    $x .= '<text>' . $L . '</text><feed line="3"/><cut type="feed"/></epos-print>';
    return $x;
}

function json_sortie($data, int $code = 200): void {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}
