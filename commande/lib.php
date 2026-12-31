<?php
// Le Vietnam Pau — appli de commandes vers la cuisine : fonctions communes.
// Aucune donnée secrète ici : le mot de passe (haché) et l'identifiant de
// l'imprimante sont créés au premier lancement et rangés dans le dossier de données.

declare(strict_types=1);
date_default_timezone_set('Europe/Paris');
mb_internal_encoding('UTF-8');

/* Deux restaurants partagent ces fonctions : Pau (par défaut) et Lescar (dossier /cadeaux-lescar/, roue seulement),
   qui définit ETAB avant d'inclure ce fichier. Chacun a sa base, son mot de passe, son PIN, ses lots et ses codes. */
if (!defined('ETAB')) define('ETAB', 'pau');
define('BASE_FICHIER', ETAB === 'pau' ? 'commandes.sqlite' : ETAB . '.sqlite');
define('COOKIE_NAME', ETAB === 'pau' ? 'vnp_commande' : 'vnp_' . ETAB);
define('ROUE_PREFIXE', ETAB === 'lescar' ? 'VL-' : 'VN-');  // un code de Lescar ne peut pas être confondu avec un code de Pau
const COOKIE_DAYS = 90;
const NB_TABLES = 45;              // nombre de boutons « Table » affichés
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
    $pdo = new PDO('sqlite:' . data_dir() . '/' . BASE_FICHIER);
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    $pdo->exec('PRAGMA busy_timeout = 5000');
    $pdo->exec('CREATE TABLE IF NOT EXISTS reglages (cle TEXT PRIMARY KEY, valeur TEXT)');
    $pdo->exec('CREATE TABLE IF NOT EXISTS jetons (hash TEXT PRIMARY KEY, expire INTEGER)');
    // Prénom du serveur gardé aussi côté serveur, pour chaque téléphone connecté (si le téléphone efface sa mémoire).
    if (!in_array('serveur', array_column($pdo->query('PRAGMA table_info(jetons)')->fetchAll(), 'name'), true)) $pdo->exec('ALTER TABLE jetons ADD COLUMN serveur TEXT DEFAULT ""');
    $pdo->exec('CREATE TABLE IF NOT EXISTS essais (ip TEXT, t INTEGER)');
    $pdo->exec('CREATE TABLE IF NOT EXISTS commandes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, jour TEXT, numero INTEGER, cree INTEGER,
        table_nom TEXT, couverts INTEGER, serveur TEXT, note TEXT, lignes TEXT,
        suite INTEGER DEFAULT 0, etat TEXT DEFAULT "en_cours")');
    // Colonnes ajoutées en version 2 (sur place / à emporter).
    $cols = array_column($pdo->query('PRAGMA table_info(commandes)')->fetchAll(), 'name');
    if (!in_array('mode', $cols, true)) $pdo->exec('ALTER TABLE commandes ADD COLUMN mode TEXT DEFAULT "place"');
    if (!in_array('retrait', $cols, true)) $pdo->exec('ALTER TABLE commandes ADD COLUMN retrait TEXT DEFAULT ""');
    // Canal d'une commande à emporter : "" (comptoir / téléphone) ou "uber" (Uber Eats).
    if (!in_array('canal', $cols, true)) $pdo->exec('ALTER TABLE commandes ADD COLUMN canal TEXT DEFAULT ""');
    // Version 3 : service (midi / soir) et table « libérée » (fin de l'addition).
    if (!in_array('service', $cols, true)) {
        $pdo->exec('ALTER TABLE commandes ADD COLUMN service TEXT DEFAULT ""');
        $maj = $pdo->prepare('UPDATE commandes SET service = ? WHERE id = ?');
        foreach ($pdo->query('SELECT id, cree FROM commandes')->fetchAll() as $r) $maj->execute([service_de((int)$r['cree']), $r['id']]);
    }
    if (!in_array('seance', $cols, true)) {  // une « séance » = une table, de son installation à sa libération
        $pdo->exec('ALTER TABLE commandes ADD COLUMN seance INTEGER DEFAULT 0');
        $pdo->exec('UPDATE commandes SET seance = (SELECT MIN(c2.id) FROM commandes c2 WHERE c2.jour = commandes.jour
                    AND c2.table_nom = commandes.table_nom AND c2.mode = commandes.mode AND c2.service = commandes.service)
                    WHERE mode = "place"');
        $pdo->exec('UPDATE commandes SET seance = id WHERE seance = 0 OR seance IS NULL');
    }
    // Version 4 : une commande uniquement de boissons ne part pas en cuisine.
    if (!in_array('cuisine', $cols, true)) $pdo->exec('ALTER TABLE commandes ADD COLUMN cuisine INTEGER DEFAULT 1');
    // Version 5 : plats cochés un par un en cuisine, heure « prête », envoi sans réseau (clé anti-doublon).
    if (!in_array('faits', $cols, true)) $pdo->exec('ALTER TABLE commandes ADD COLUMN faits TEXT DEFAULT "[]"');
    if (!in_array('prete_a', $cols, true)) $pdo->exec('ALTER TABLE commandes ADD COLUMN prete_a INTEGER DEFAULT 0');
    if (!in_array('cle', $cols, true)) $pdo->exec('ALTER TABLE commandes ADD COLUMN cle TEXT DEFAULT ""');
    if (!in_array('liberee', $cols, true)) {
        $pdo->exec('ALTER TABLE commandes ADD COLUMN liberee INTEGER DEFAULT 0');
        $pdo->exec('UPDATE commandes SET liberee = 1 WHERE etat IN ("servie", "annulee")');
    }
    $pdo->exec('CREATE TABLE IF NOT EXISTS tickets (
        id INTEGER PRIMARY KEY AUTOINCREMENT, commande_id INTEGER, type TEXT, cree INTEGER,
        etat TEXT DEFAULT "attente", envoye INTEGER, fini INTEGER, erreur TEXT)');
    $tcols = array_column($pdo->query('PRAGMA table_info(tickets)')->fetchAll(), 'name');
    if (!in_array('contenu', $tcols, true)) $pdo->exec('ALTER TABLE tickets ADD COLUMN contenu TEXT');  // copie du ticket tel qu'envoyé à l'imprimante
    return $pdo;
}

/** Service du midi avant 17 h, service du soir ensuite (comme la carte de l'appli). */
function service_de(int $ts): string { return (int)date('G', $ts) < 17 ? 'midi' : 'soir'; }

function reglage(string $cle, ?string $defaut = null): ?string {
    $st = db()->prepare('SELECT valeur FROM reglages WHERE cle = ?');
    $st->execute([$cle]);
    $v = $st->fetchColumn();
    return $v === false ? $defaut : $v;
}
function set_reglage(string $cle, string $valeur): void {
    db()->prepare('INSERT OR REPLACE INTO reglages (cle, valeur) VALUES (?, ?)')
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
    // Écrit à la main : PHP 7.2 (hébergement OVH) ne connaît pas l'option SameSite de setcookie().
    header('Set-Cookie: ' . COOKIE_NAME . '=' . rawurlencode($valeur)
        . '; Expires=' . gmdate('D, d M Y H:i:s', $expire) . ' GMT; Max-Age=' . max(0, $expire - time())
        . '; Path=' . chemin_appli() . (https() ? '; Secure' : '') . '; HttpOnly; SameSite=Strict', false);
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

/** Prénom du serveur de ce téléphone (lié à sa connexion). */
function serveur_appareil(?string $nouveau = null): string {
    $h = hash('sha256', $_COOKIE[COOKIE_NAME] ?? '');
    if ($nouveau !== null) db()->prepare('UPDATE jetons SET serveur = ? WHERE hash = ?')->execute([texte_court($nouveau, 20), $h]);
    $st = db()->prepare('SELECT serveur FROM jetons WHERE hash = ?');
    $st->execute([$h]);
    return (string)$st->fetchColumn();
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

function carte_brute(): array {
    static $c = null;
    if ($c === null) $c = json_decode((string)file_get_contents(__DIR__ . '/menu.json'), true);
    return $c;
}

/* ---------- Carte modifiée dans Réglages : articles ajoutés, supprimés, en pause (sur place, à emporter, Uber Eats) ---------- */
const CARTES_PERSO = ['place', 'emporter', 'uber'];

/** Noms des soupes changés le 26/12/2026 : met à jour un ancien nom déjà enregistré (carte modifiée, statistiques, lots de la roue). */
function nom_actuel(string $nom): string {
    static $soupes = ['Vermicelles et poulet', 'Nouilles et raviolis', 'Asperges et crabe'];
    if (in_array($nom, $soupes, true)) return 'Soupe ' . mb_strtolower($nom);
    return str_replace(["ph\u{1EDF}", "Ph\u{1EDF}"], ['pho', 'Pho'], $nom);
}

function carte_perso(): array {
    $p = json_decode((string)reglage('carte_perso', '{}'), true);
    $p = is_array($p) ? $p : [];
    if (reglage('maj_decafeine') === null) {  // une seule fois : un menu du midi déjà modifié dans « Gérer la carte » reçoit aussi le décaféiné
        foreach ($p['place']['modifs']['menu-midi']['choix'] ?? [] as $i => $ch) {
            if (($ch['label'] ?? '') !== 'Dessert' || preg_grep('/^déca/iu', array_column($ch['options'], 'n'))) continue;
            $p['place']['modifs']['menu-midi']['choix'][$i]['options'][] = ['n' => 'Décaféiné', 'hc' => true];
            set_reglage('carte_perso', json_encode($p, JSON_UNESCAPED_UNICODE));
        }
        set_reglage('maj_decafeine', '1');
    }
    foreach (CARTES_PERSO as $k) $p[$k] = ($p[$k] ?? []) + ['ajouts' => [], 'supprimes' => [], 'pauses' => [], 'modifs' => []];
    foreach (CARTES_PERSO as $k) foreach (['ajouts', 'modifs'] as $t) foreach ($p[$k][$t] as $i => $x) {
        if (isset($x['nom'])) $p[$k][$t][$i]['nom'] = nom_actuel((string)$x['nom']);
    }
    return $p;
}

/** Applique les changements : « supprime » et « pause » marqués (pas retirés, les indices restent stables), ajouts en fin de catégorie. */
function appliquer_perso(array $c, array $perso): array {
    foreach ($c['categories'] as &$cat) {
        foreach ($cat['plats'] as &$p) {
            if (isset($perso['modifs'][$p['id']])) $p = modif_plat($p, $perso['modifs'][$p['id']]);
            if (in_array($p['id'], $perso['supprimes'], true)) $p['supprime'] = true;
            if (in_array($p['id'], $perso['pauses'], true)) $p['pause'] = true;
        }
        unset($p);
        $modele = $cat['plats'][0] ?? [];
        foreach ($perso['ajouts'] as $a) {
            if (($a['cat'] ?? '') !== $cat['id']) continue;
            $n = ['id' => $a['id'], 'nom' => $a['nom'], 'prix' => $a['prix'], 'desc' => $a['desc'] ?? '', 'ajout' => true];
            if (!empty($modele['boisson'])) $n['boisson'] = true;
            if (!empty($modele['hors_cuisine'])) $n['hors_cuisine'] = true;
            if (isset($perso['modifs'][$a['id']])) $n = modif_plat($n, $perso['modifs'][$a['id']]);
            if (!empty($modele['menu']) && !empty($n['choix'])) $n['menu'] = true;
            if (in_array($a['id'], $perso['pauses'], true)) $n['pause'] = true;
            $cat['plats'][] = $n;
        }
    }
    unset($cat);
    return $c;
}

/** Applique une modification (nom, prix, description, étapes et choix) ; les choix gardent les réglages d'origine (servi en salle, choix plus tard…). */
function modif_plat(array $p, array $m): array {
    $orig = $p['choix'] ?? [];
    foreach (['nom', 'prix', 'desc'] as $k) if (array_key_exists($k, $m)) $p[$k] = $m[$k];
    if (isset($m['choix'])) {
        $choix = [];
        foreach ($m['choix'] as $ch) {
            $o0 = isset($ch['o']) && isset($orig[$ch['o']]) ? $orig[$ch['o']] : null;
            $nv = $o0 ? $o0 : [];
            unset($nv['_o']);
            if ($o0) $nv['_o'] = (int)$ch['o'];  // index d'origine, renvoyé par l'appli à la prochaine modification
            $nv['label'] = $ch['label'];
            $modele = null;  // un choix ajouté prend le réglage « servi en salle » des autres choix de l'étape
            if ($o0) foreach ($o0['options'] as $x) if (empty($x['libre']) && empty($x['plus_tard'])) { $modele = $x; break; }
            $nv['options'] = [];
            foreach ($ch['options'] as $o) {
                $base = isset($o['o']) && $o0 && isset($o0['options'][$o['o']]) ? $o0['options'][$o['o']] : (($modele && !empty($modele['hc'])) ? ['hc' => true] : []);
                unset($base['_o']);
                if (isset($o['o']) && $o0 && isset($o0['options'][$o['o']])) $base['_o'] = (int)$o['o'];
                $base['n'] = $o['n'];
                if (!empty($o['p'])) $base['p'] = $o['p']; else unset($base['p']);
                if (array_key_exists('hc', $o)) { if ($o['hc']) $base['hc'] = true; else unset($base['hc']); }  // « servi en salle » coché dans Réglages
                $nv['options'][] = $base;
            }
            if ($nv['options']) $choix[] = $nv;
        }
        if ($choix) $p['choix'] = $choix; else unset($p['choix'], $p['menu']);
    }
    $p['modif'] = true;
    return $p;
}

/** Cartes de l'appli : sur place, à emporter, et Uber Eats (la carte à emporter avec ses propres changements). */
function carte(): array {
    static $c = null;
    if ($c !== null) return $c;
    $b = carte_brute(); $perso = carte_perso();
    $c = $b;
    $c['place'] = appliquer_perso($b['place'], $perso['place']);
    $c['emporter'] = appliquer_perso($b['emporter'], $perso['emporter']);
    $c['uber'] = appliquer_perso($b['uber'] ?? $b['emporter'], $perso['uber']);  // carte Uber Eats à part (menu.json « uber »)
    $c['uber']['nom'] = 'Uber Eats';
    foreach (CARTES_PERSO as $k) $c[$k] = supplements_categorie(plats_speciaux($c[$k], $k));
    $c['place'] = supplements_menus($c['place']);
    return $c;
}

/** Suppléments facultatifs d'une catégorie (menu.json « supplements », ex. les glaces) proposés sur chacun de ses articles (demande de Kevin).
 *  Un article peut aussi avoir les siens (flambage des beignets) ; « g » : un seul choix possible dans ce groupe. */
function supplements_categorie(array $c): array {
    foreach ($c['categories'] as &$cat) {
        if (empty($cat['supplements'])) continue;
        foreach ($cat['plats'] as &$p) $p['supplements'] = $cat['supplements'];
        unset($p);
    }
    unset($cat);
    return $c;
}

/** Desserts des menus sur place : mêmes suppléments que les glaces et les beignets de la carte (demande de Kevin), selon le nom du dessert. */
function supplements_menus(array $c): array {
    $glaces = $beignets = $parfums = [];
    foreach ($c['categories'] as $cat) {
        if ($cat['id'] === 'glaces') $glaces = $cat['supplements'] ?? [];
        foreach ($cat['plats'] as $p) {
            if ($p['id'] === 'des-beignets-ananas') $beignets = $p['supplements'] ?? [];
            if ($p['id'] === 'gla-coupe-de-glace-2-boules') $parfums = array_column($p['choix'][0]['options'] ?? [], 'n');
        }
    }
    foreach ($c['categories'] as &$cat) foreach ($cat['plats'] as &$p) {
        if (empty($p['menu']) || empty($p['choix'])) continue;
        foreach ($p['choix'] as &$ch) {
            if ($ch['label'] !== 'Dessert') continue;
            foreach ($ch['options'] as &$o) {
                $nom = ($o['prefixe'] ?? '') . $o['n'];  // « Autre parfum » : une glace
                if (preg_match('/beignet/iu', $nom)) $s = $beignets;
                elseif (preg_match('/\bglaces?\b|nougat glacé|mochi|profiterole/iu', $nom)) $s = $glaces;
                else $s = [];
                if ($s) $o['supplements'] = $s;
                // « Glace 2 boules » : le serveur choisit le parfum de chaque boule (demande de Kevin).
                if ($parfums && preg_match('/\bglace\D*([1-4])\s*boules?\b/iu', $nom, $b)) { $o['boules'] = (int)$b[1]; $o['parfums'] = $parfums; }
            }
            unset($o);
        }
        unset($ch);
    }
    unset($cat, $p);
    return $c;
}

/** Parfums choisis pour un dessert « Glace 2 boules » (vide pour les autres, ou depuis un téléphone resté sur l'ancienne version). */
function parfums_boules(array $o, $parfums): array {
    if (empty($o['boules'])) return [];
    $noms = [];
    foreach (array_slice((array)$parfums, 0, (int)$o['boules']) as $n) if (is_string($n) && ($n = texte_court($n, 40)) !== '') $noms[] = $n;
    return $noms;
}

/** Suppléments cochés parmi ceux proposés => [['+ Chantilly', …], total en €]. « g » : un seul par groupe (flambage). */
function supplements_coches(array $dispo, $coches): array {
    $noms = []; $total = 0.0; $groupes = [];
    foreach ($dispo as $s) {
        if (!in_array($s['n'], (array)$coches, true)) continue;
        if (isset($s['g'])) { if (isset($groupes[$s['g']])) continue; $groupes[$s['g']] = true; }
        $noms[] = '+ ' . $s['n'];
        $total += (float)$s['p'];
    }
    return [$noms, $total];
}

/** Menus (menus, formules, plateau) : chaque étape propose « ✎ Plat spécial » (ou Entrée / Dessert spécial, Autre garniture, Autre boisson…) à taper, pour un plat qui
 *  n'est pas encore sur la carte (demande de Kevin). Ajouté en dernier : les indices des autres choix ne bougent pas. */
const CATS_MENUS = ['menus', 'formules', 'plateau'];
function plats_speciaux(array $c, string $k = ''): array {
    $memo = plats_memo();
    foreach ($c['categories'] as &$cat) {
        foreach ($cat['plats'] as &$p) {
            if (empty($p['choix'])) continue;
            if (empty($p['menu']) && !in_array($cat['id'], CATS_MENUS, true)) {
                // Plat avec accompagnement au choix : options « Sans accompagnement » et « Autre accompagnement » en plus (demande de Kevin).
                // Marquée special : pas montrée dans « Gérer la carte », ajoutée à chaque fois ici.
                foreach ($p['choix'] as &$ch) {
                    // Jus de fruits et sodas à emporter : une boisson hors liste, tapée par le serveur (demande de Kevin)
                    if (in_array($p['id'], ['des-sodas', 'des-jus-de-fruits'], true)) {
                        if (!array_filter(array_column($ch['options'], 'libre'))) $ch['options'][] = ['n' => 'Autre', 'libre' => true, 'special' => true, 'aide' => 'Quelle boisson ? (ex. : Sprite, jus de goyave…)'];
                        continue;
                    }
                    if (!preg_match('/accompagnement|garniture/iu', (string)$ch['label'])) continue;
                    $noms = array_map('mb_strtolower', array_column($ch['options'], 'n'));
                    if (!in_array('sans accompagnement', $noms, true)) $ch['options'][] = ['n' => 'Sans accompagnement', 'special' => true, 'sans' => true];
                    // … et un accompagnement tapé par le serveur, imprimé tel quel sur le ticket (demande de Kevin)
                    if (!in_array('autre accompagnement', $noms, true)) $ch['options'][] = ['n' => 'Autre accompagnement', 'libre' => true, 'special' => true, 'aide' => 'Quel accompagnement ? (ex. : salade, riz sauté…)'];
                }
                unset($ch);
                continue;
            }
            foreach ($p['choix'] as $i => &$ch) {
                $lab = mb_strtolower((string)$ch['label']);
                // Un choix à taper dans toutes les étapes (demande de Kevin), sauf si l'étape en a déjà un (« Autre entrée »).
                // « Autre parfum » ne sert que pour les glaces : un « Autre dessert » est proposé en plus.
                $libre = false; foreach ($ch['options'] as $o) if (!empty($o['libre']) && empty($o['prefixe'])) $libre = true;
                $parfum = (bool)array_filter(array_column($ch['options'], 'prefixe'));
                if (!$libre) {
                    if (strpos($lab, 'boisson') !== false) $x = ['Autre boisson', 'Quelle boisson ? (ex. : Sprite, jus de litchi…)'];
                    elseif (strpos($lab, 'garniture') !== false) $x = ['Autre garniture', 'Quelle garniture ? (ex. : frites, nouilles…)'];
                    elseif (strpos($lab, 'accompagnement') !== false) $x = ['Autre accompagnement', 'Quel accompagnement ? (ex. : salade, riz sauté…)'];
                    elseif (strpos($lab, 'dessert') !== false) $x = $parfum ? ['Autre dessert', 'Quel dessert ? (ex. : perles de coco)'] : ['Dessert spécial', ''];
                    else $x = [strpos($lab, 'entrée') !== false ? 'Entrée spéciale' : 'Plat spécial', ''];
                    $ch['options'][] = ['n' => $x[0], 'libre' => true, 'special' => true] + ($x[1] !== '' ? ['aide' => $x[1]] : []);
                }
                // Plats spéciaux déjà tapés dans cette étape : ensuite proposés comme des choix normaux (demande de Kevin).
                // Ajoutés après « Plat spécial » : les indices des autres choix ne bougent pas quand la liste s'allonge.
                $deja = array_map('mb_strtolower', array_column($ch['options'], 'n'));
                foreach (($memo[$k][$p['id']][$i] ?? []) as $m) {
                    if (in_array(mb_strtolower($m['n']), $deja, true)) continue;
                    $deja[] = mb_strtolower($m['n']);
                    $ch['options'][] = ['n' => $m['n'], 'memo' => true] + (!empty($m['hc']) ? ['hc' => true] : []);
                }
            }
            unset($ch);
        }
        unset($p);
    }
    unset($cat);
    return $c;
}

/** Réglages : ajouter / supprimer / remettre / mettre en pause / reprendre un article d'une carte. */
function modifier_carte(array $d): array {
    $k = in_array($d['carte'] ?? '', CARTES_PERSO, true) ? (string)$d['carte'] : '';
    if ($k === '') throw new InvalidArgumentException('Carte inconnue.');
    $perso = carte_perso(); $p = &$perso[$k];
    $id = (string)($d['id'] ?? '');
    $base = carte_brute()[$k === 'uber' && !isset(carte_brute()['uber']) ? 'emporter' : $k];
    $connu = false;
    foreach ($base['categories'] as $cat) foreach ($cat['plats'] as $x) if ($x['id'] === $id) $connu = true;
    foreach ($p['ajouts'] as $a) if ($a['id'] === $id) $connu = true;
    $sans = function (array $l) use ($id) { return array_values(array_diff($l, [$id])); };
    switch ($d['action'] ?? '') {
        case 'pause':     if ($connu && !in_array($id, $p['pauses'], true)) $p['pauses'][] = $id; break;
        case 'reprendre': $p['pauses'] = $sans($p['pauses']); break;
        case 'supprimer':
            $ajout = false;
            foreach ($p['ajouts'] as $a) if ($a['id'] === $id) $ajout = true;
            if ($ajout) { $p['ajouts'] = array_values(array_filter($p['ajouts'], function ($a) use ($id) { return $a['id'] !== $id; })); $p['pauses'] = $sans($p['pauses']); }
            elseif ($connu && !in_array($id, $p['supprimes'], true)) $p['supprimes'][] = $id;
            break;
        case 'restaurer': $p['supprimes'] = $sans($p['supprimes']); break;
        case 'modifier':
            if (!$connu) throw new InvalidArgumentException('Article introuvable.');
            $nom = texte_court((string)($d['nom'] ?? ''), 60);
            if ($nom === '') throw new InvalidArgumentException('Indiquez le nom de l\'article.');
            $prix = str_replace(',', '.', trim((string)($d['prix'] ?? '')));
            if ($prix !== '' && !is_numeric($prix)) throw new InvalidArgumentException('Prix invalide (ex. 9,50).');
            $m = ['nom' => $nom, 'prix' => $prix === '' ? null : max(0, min(500, round((float)$prix, 2))), 'desc' => texte_court((string)($d['desc'] ?? ''), 160)];
            if (isset($d['choix']) && is_array($d['choix'])) {
                $m['choix'] = [];
                foreach (array_slice($d['choix'], 0, 12) as $ch) {
                    if (!is_array($ch)) continue;
                    $label = texte_court((string)($ch['label'] ?? ''), 40);
                    $opts = [];
                    foreach (array_slice((array)($ch['options'] ?? []), 0, 40) as $o) {
                        $n = texte_court((string)($o['n'] ?? ''), 60);
                        if ($n === '') continue;
                        $sup = str_replace(',', '.', trim((string)($o['p'] ?? '')));
                        $opts[] = ['n' => $n, 'p' => is_numeric($sup) ? max(0, min(100, round((float)$sup, 2))) : 0, 'o' => isset($o['o']) && is_numeric($o['o']) ? (int)$o['o'] : null, 'hc' => !empty($o['hc'])];
                    }
                    if ($label === '' || !$opts) continue;
                    $m['choix'][] = ['label' => $label, 'options' => $opts, 'o' => isset($ch['o']) && is_numeric($ch['o']) ? (int)$ch['o'] : null];
                }
            }
            $p['modifs'][$id] = $m;
            // Les plats spéciaux gardés en mémoire sont dans la liste enregistrée (ou ont été retirés) : mémoire de ce menu vidée.
            $mm = plats_memo(); unset($mm[$k][$id]); set_reglage('plats_memo', json_encode($mm, JSON_UNESCAPED_UNICODE));
            break;
        case 'annuler_modif': unset($p['modifs'][$id]); break;
        case 'ajouter':
            $nom = texte_court((string)($d['nom'] ?? ''), 60);
            if ($nom === '') throw new InvalidArgumentException('Indiquez le nom de l\'article.');
            if (!is_numeric(str_replace(',', '.', (string)($d['prix'] ?? '')))) throw new InvalidArgumentException('Indiquez le prix (ex. 9,50).');
            $prix = max(0, min(500, round((float)str_replace(',', '.', (string)$d['prix']), 2)));
            $cat = (string)($d['cat'] ?? ''); $ok = false;
            foreach ($base['categories'] as $c) if ($c['id'] === $cat) $ok = true;
            if (!$ok) throw new InvalidArgumentException('Catégorie inconnue.');
            if (count($p['ajouts']) >= 200) throw new InvalidArgumentException('Trop d\'articles ajoutés.');
            $p['ajouts'][] = ['id' => 'aj-' . $k . '-' . bin2hex(random_bytes(4)), 'nom' => $nom, 'prix' => $prix, 'cat' => $cat, 'desc' => texte_court((string)($d['desc'] ?? ''), 160)];
            break;
        default: throw new InvalidArgumentException('Action inconnue.');
    }
    unset($p);
    set_reglage('carte_perso', json_encode($perso, JSON_UNESCAPED_UNICODE));
    return $perso;
}

function mode_valide($m): string { return $m === 'emporter' ? 'emporter' : 'place'; }

/** Index des plats d'une carte (place | emporter | uber) : id => [plat, rang de la catégorie, id catégorie]. Articles supprimés exclus. */
function plats_index(string $mode): array {
    static $idx = [];
    if (isset($idx[$mode])) return $idx[$mode];
    $idx[$mode] = [];
    foreach (carte()[$mode]['categories'] as $rang => $cat)
        foreach ($cat['plats'] as $p) if (empty($p['supprime'])) $idx[$mode][$p['id']] = [$p, $rang, $cat['id']];
    return $idx[$mode];
}

/** Plats spéciaux tapés dans les menus, gardés en mémoire : [carte][id du menu][n° d'étape] => [['n' => nom, 'hc' => bool], …]. */
function plats_memo(): array {
    $m = json_decode((string)reglage('plats_memo', '{}'), true);
    return is_array($m) ? $m : [];
}
function memoriser_special(string $k, string $id, int $i, string $nom, bool $hc): void {
    $m = plats_memo();
    $liste = $m[$k][$id][$i] ?? [];
    foreach ($liste as $x) if (mb_strtolower($x['n']) === mb_strtolower($nom)) return;
    $liste[] = ['n' => $nom, 'hc' => $hc];
    $m[$k][$id][$i] = array_slice($liste, -12);  // 12 au plus par étape : les plus anciens sortent
    set_reglage('plats_memo', json_encode($m, JSON_UNESCAPED_UNICODE));
}

/** Vérifie les lignes envoyées par le téléphone et les reconstruit d'après la carte. */
function lignes_valides(array $brutes, string $mode, string $canal = ''): array {
    $idx = plats_index($mode === 'emporter' && $canal === 'uber' ? 'uber' : $mode);
    $lignes = [];
    foreach ($brutes as $b) {
        if (!is_array($b)) continue;
        $id = (string)($b['id'] ?? '');
        if ($id === '__perso' || $id === '__boisson') {  // plat (ou boisson, jamais en cuisine) créé à la demande du client
            $nom = texte_court((string)($b['nom'] ?? ''), 60);
            if ($nom === '') continue;
            $prix = is_numeric($b['prix'] ?? null) ? max(0, min(500, round((float)$b['prix'], 2))) : null;
            $plat = ['nom' => $nom, 'prix' => $prix, 'choix' => []]; $rang = 50; $cat = 'perso';
            if ($id === '__boisson') { $plat['boisson'] = true; $cat = 'boissons'; }
        } elseif (isset($idx[$id])) {
            [$plat, $rang, $cat] = $idx[$id];
            if (!empty($plat['pause'])) throw new InvalidArgumentException($plat['nom'] . ' est en pause : retirez-le de la commande.');
        } else continue;
        $qte = max(1, min(99, (int)($b['qte'] ?? 1)));
        foreach (($plat['choix'] ?? []) as $i => $ch) {  // plat spécial tapé dans un menu : gardé en mémoire pour la suite
            $o = $ch['options'][(int)($b['choix'][$i] ?? -1)] ?? null;
            if (!$o || empty($o['libre']) || (empty($plat['menu']) && !in_array($cat, CATS_MENUS, true))) continue;
            $t = texte_court((string)($b['libres'][$i] ?? ''), 60);
            if ($t !== '') memoriser_special($mode === 'emporter' && $canal === 'uber' ? 'uber' : $mode, $id, (int)$i, ($o['prefixe'] ?? '') . $t, !empty($o['hc']));
        }
        if ($mode === 'place' && !empty($plat['menu']) && isset($b['part'])) {  // menu éclaté : une ligne par plat
            $l = ligne_de_menu($plat, $b, (int)$b['part'], $qte, $rang, $cat);
            if ($l) $lignes[] = $l;
            continue;
        }
        $options = []; $sup = 0.0; $opts_boisson = []; $opts_accomp = [];
        foreach (($plat['choix'] ?? []) as $i => $ch) {
            $k = $b['choix'][$i] ?? null;
            if ($k === null || !isset($ch['options'][(int)$k])) continue;
            $o = $ch['options'][(int)$k];
            if (preg_match('/boisson/iu', (string)($ch['label'] ?? ''))) $opts_boisson[] = count($options);  // la boisson du menu reste en petit sur le ticket
            $opts_accomp[] = count($options);  // choix du plat (accompagnement, « Lequel ? »…) : en grand sur le ticket (demande de Kevin)
            $libre = !empty($o['libre']) ? texte_court((string)($b['libres'][$i] ?? ''), 60) : '';
        if ($libre !== '' && !empty($o['prefixe'])) $libre = $o['prefixe'] . $libre;  // « Glace » + parfum tapé
            $options[] = $libre !== '' ? $libre : $o['n'];  // « Autre entrée » : le texte tapé par le serveur
            $sup += (float)($o['p'] ?? 0);
        }
        [$noms_supps, $prix_supps] = supplements_coches($plat['supplements'] ?? [], $b['supps'] ?? []);  // glaces, beignets : « + Chantilly »
        foreach ($noms_supps as $s) { $opts_accomp[] = count($options); $options[] = $s; }
        $sup += $prix_supps;
        if (($id === '__perso' || $id === '__boisson') && ($detail = texte_court((string)($b['detail'] ?? ''), 160)) !== '') $options[] = $detail;
        $lignes[] = [
            'id' => $id, 'nom' => $plat['nom'], 'qte' => $qte, 'options' => $options,
            'note' => texte_court((string)($b['note'] ?? ''), 120),
            'prix' => $plat['prix'] === null ? null : round((float)$plat['prix'] + $sup, 2),
            'rang' => $rang, 'cat' => $cat, 'boisson' => !empty($plat['boisson']),
            'hors_cuisine' => !empty($plat['hors_cuisine']),
        ];
        if (!empty($plat['menu']) || in_array($cat, CATS_MENUS, true)) $lignes[count($lignes) - 1]['opts_boisson'] = $opts_boisson;
        elseif ($opts_accomp) $lignes[count($lignes) - 1]['opts_accomp'] = $opts_accomp;
        // Envoi par étapes : plat « à suivre », lancé plus tard avec « Envoyer la suite » (boissons exclues).
        if ($mode === 'place' && !empty($b['suivre'])) $lignes[count($lignes) - 1]['suivre'] = true;
    }
    foreach ($lignes as $n => &$l) $l['_n'] = $n;  // tri stable (PHP 7.2) : même rang => ordre d'envoi
    unset($l);
    usort($lignes, function ($a, $b) { return [$a['rang'], $a['_n']] <=> [$b['rang'], $b['_n']]; });
    foreach ($lignes as &$l) unset($l['_n']);
    unset($l);
    return separer_menus($lignes);
}

/** « 2 × Menu du midi » : deux menus distincts, chacun son bloc et son numéro, même identiques (demande de Kevin : pas de « N°1+3 »). */
function separer_menus(array $lignes): array {
    $res = [];
    foreach ($lignes as $l) {
        $n = empty($l['menu']) ? 1 : max(1, (int)$l['qte']);
        for ($i = 1; $i <= $n; $i++) $res[] = $n === 1 ? $l : array_merge($l, ['qte' => 1, 'groupe' => ($l['groupe'] ?? '') . ($i > 1 ? '-' . $i : '')]);
    }
    return $res;
}

/** Étapes d'un menu : entrée, plat (+ accompagnement / garniture), dessert, boisson… => [[indices des choix], …]. */
function parts_menu(array $plat): array {
    $parts = [];
    foreach (($plat['choix'] ?? []) as $i => $ch) {
        if ($parts && empty($ch['seul']) && in_array($ch['label'], ['Accompagnement', 'Garniture'], true)) $parts[count($parts) - 1][] = $i;
        else $parts[] = [$i];
    }
    return $parts;
}

/** Une ligne par plat du menu ; le prix du menu est porté par la 1re ligne (les autres à 0 €). */
function ligne_de_menu(array $plat, array $b, int $k, int $qte, int $rang, string $cat): ?array {
    $parts = parts_menu($plat);
    if (!isset($parts[$k])) return null;
    $noms = []; $sup = 0.0;
    foreach (($plat['choix'] ?? []) as $i => $ch) {
        $c = $b['choix'][$i] ?? null;
        if ($c === null || !isset($ch['options'][(int)$c])) return null;
        $o = $ch['options'][(int)$c];
        $libre = !empty($o['libre']) ? texte_court((string)($b['libres'][$i] ?? ''), 60) : '';
        if ($libre !== '' && !empty($o['prefixe'])) $libre = $o['prefixe'] . $libre;  // « Glace » + parfum tapé
        $noms[$i] = $libre !== '' ? $libre : $o['n'];
        $sup += (float)($o['p'] ?? 0);
    }
    $idx = $parts[$k];
    $options = [];
    foreach (array_slice($idx, 1) as $i) $options[] = $noms[$i];
    $label = $plat['choix'][$idx[0]]['label'];
    $o0 = $plat['choix'][$idx[0]]['options'][(int)$b['choix'][$idx[0]]];
    [$noms_supps, $prix_supps] = supplements_coches($o0['supplements'] ?? [], $b['supps'] ?? []);  // dessert du menu : prix porté par sa ligne
    $options = array_merge($options, parfums_boules($o0, $b['parfums'] ?? []), $noms_supps);
    $plus_tard = !empty($o0['plus_tard']);  // « Choix plus tard » : rappel « dessert à demander », rien en cuisine
    return [
        'id' => $plat['id'], 'nom' => $plus_tard ? 'Dessert à demander' : $noms[$idx[0]], 'qte' => $qte, 'options' => $options,
        'note' => texte_court((string)($b['note'] ?? ''), 120),
        'prix' => $k === 0 && $plat['prix'] !== null ? round((float)$plat['prix'] + $sup + $prix_supps, 2) : $prix_supps,
        'rang' => $rang, 'cat' => $cat, 'boisson' => $label === 'Boisson', 'hors_cuisine' => !empty($o0['hc']) || $plus_tard, 'a_demander' => $plus_tard,
        'menu' => $plat['court'] ?? $plat['nom'], 'etape' => $label, 'part' => $k, 'groupe' => texte_court((string)($b['groupe'] ?? ''), 24),
        'suivre' => !empty($b['suivre']) && !$plus_tard,
    ];
}

/** Plat gardé « à suivre » : la cuisine le voit en attente mais ne le lance pas. */
function est_a_suivre(array $l): bool { return !empty($l['suivre']) && empty($l['retire']); }

/** Boissons et vins : enregistrés dans l'appli, jamais envoyés en cuisine. */
// Boissons et plats servis en salle (glaces, nougat) : jamais envoyés en cuisine.
// Un article retiré par le serveur reste dans la commande (barré) mais sort du ticket et du travail cuisine.
function est_retire(array $l): bool { return !empty($l['retire']); }
function est_boisson(array $l): bool { return est_retire($l) || !empty($l['boisson']) || !empty($l['hors_cuisine']) || ($l['cat'] ?? '') === 'boissons'; }

function texte_court(string $s, int $max): string {
    $s = trim(preg_replace('/\s+/u', ' ', $s) ?? '');
    return mb_substr($s, 0, $max);
}

/** $opts (commande en ligne uniquement, jamais depuis le téléphone) : jour, cree, service, canal. */
function creer_commande(array $d, array $opts = []): array {
    $mode = mode_valide($d['mode'] ?? '');
    $cle = preg_match('/^[a-z0-9-]{8,40}$/', (string)($d['cle'] ?? '')) ? (string)$d['cle'] : '';
    if ($cle !== '') {  // renvoi d'une commande déjà reçue (réseau coupé pendant la réponse) : pas de doublon
        $st = db()->prepare('SELECT id FROM commandes WHERE cle = ? AND jour >= ?');
        $st->execute([$cle, date('Y-m-d', time() - 86400)]);
        if ($deja = (int)$st->fetchColumn()) return commande($deja);
    }
    $lignes = lignes_valides((array)($d['lignes'] ?? []), $mode, (string)($opts['canal'] ?? ($d['canal'] ?? '')));
    if (!$lignes) throw new InvalidArgumentException('La commande est vide.');
    $ep = epuises();
    foreach ($lignes as $l) if (in_array($l['id'], $ep, true)) throw new InvalidArgumentException($l['nom'] . ' est épuisé : retirez-le de la commande.');
    $table = texte_court((string)($d['table'] ?? ''), 20);
    if ($mode === 'emporter' && $table === '') throw new InvalidArgumentException('Indiquez le nom du client.');
    if ($table === '') throw new InvalidArgumentException('Choisissez une table.');
    $retrait = preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', (string)($d['retrait'] ?? '')) ? (string)$d['retrait'] : '';
    $jour = $opts['jour'] ?? date('Y-m-d');
    $cree = (int)($opts['cree'] ?? time());
    $pdo = db();
    $apercu = !empty($opts['apercu']);  // transaction ouverte puis annulée par apercu_commande()
    if (!$apercu) $pdo->beginTransaction();
    $st = $pdo->prepare('SELECT COALESCE(MAX(numero), 0) + 1 FROM commandes WHERE jour = ?');
    $st->execute([$jour]);
    $numero = (int)$st->fetchColumn();
    $service = $opts['service'] ?? service_de(time());
    $suite = 0; $seance = 0;
    if ($mode === 'place') {  // la table a déjà commandé pendant ce service et n'est pas libérée : c'est une suite
        $st = $pdo->prepare('SELECT seance FROM commandes WHERE jour = ? AND service = ? AND table_nom = ? AND mode = "place" AND liberee = 0 AND etat != "annulee" ORDER BY id LIMIT 1');
        $st->execute([$jour, $service, $table]);
        $seance = (int)$st->fetchColumn();
        $suite = 0;  // « SUITE » seulement si la cuisine a déjà reçu quelque chose pour cette table
        if ($seance > 0) {
            $st = $pdo->prepare('SELECT COUNT(*) FROM commandes WHERE seance = ? AND cuisine = 1 AND etat != "annulee"');
            $st->execute([$seance]);
            $suite = (int)$st->fetchColumn() > 0 ? 1 : 0;
        }
    }
    $cuisine = 0;
    foreach ($lignes as $l) if (!est_boisson($l)) $cuisine = 1;
    $canal = $mode === 'emporter' && ($d['canal'] ?? '') === 'uber' ? 'uber' : '';
    if ($mode === 'emporter' && isset($opts['canal'])) $canal = (string)$opts['canal'];  // "web" : commandée et payée en ligne
    $pdo->prepare('INSERT INTO commandes (jour, numero, cree, table_nom, couverts, serveur, note, lignes, suite, mode, retrait, service, cuisine, etat, cle, canal)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        ->execute([$jour, $numero, $cree, $table, $mode === 'place' ? max(0, min(99, (int)($d['couverts'] ?? 0))) : 0,
                   texte_court((string)($d['serveur'] ?? ''), 20), texte_court((string)($d['note'] ?? ''), 200),
                   json_encode($lignes, JSON_UNESCAPED_UNICODE), $suite, $mode, $retrait, $service,
                   $cuisine, $cuisine ? 'en_cours' : 'servie', $cle, $canal]);
    $id = (int)$pdo->lastInsertId();
    $pdo->prepare('UPDATE commandes SET seance = ? WHERE id = ?')->execute([$seance ?: $id, $id]);
    if (!$apercu && $cuisine && $jour === date('Y-m-d')) ticket_a_imprimer($id);
    if (!$apercu) $pdo->commit();
    return commande($id);
}

/**
 * Ticket cuisine d'une commande pas encore envoyée : la commande est vraiment créée (mêmes règles, même ticket),
 * dans une transaction toujours annulée. Rien n'est gardé, rien n'est imprimé. [] : rien pour la cuisine.
 */
function apercu_commande(array $d): array {
    unset($d['cle']);
    if (mode_valide($d['mode'] ?? '') === 'emporter' && trim((string)($d['table'] ?? '')) === '') $d['table'] = '(nom du client)';  // nom demandé à la fin
    $pdo = db();
    $pdo->beginTransaction();
    try {
        $c = creer_commande($d, ['apercu' => true]);
        return $c['cuisine'] ? ticket_blocs($c, 'commande') : [];
    } finally {
        $pdo->rollBack();
    }
}

function commande(int $id): ?array {
    $st = db()->prepare('SELECT * FROM commandes WHERE id = ?');
    $st->execute([$id]);
    $c = $st->fetch();
    return $c ? formater_commande($c) : null;
}

function formater_commande(array $c): array {
    $c['lignes'] = json_decode($c['lignes'], true) ?: [];
    $c['faits'] = array_values(array_map('intval', json_decode((string)($c['faits'] ?? '[]'), true) ?: []));
    unset($c['cle']);
    $st = db()->prepare('SELECT etat, erreur, cree, envoye, fini FROM tickets WHERE commande_id = ? ORDER BY id DESC LIMIT 1');
    $st->execute([$c['id']]);
    $c['ticket'] = $st->fetch() ?: null;
    $c['heure'] = date('H:i', (int)$c['cree']);
    $c['mode'] = $c['mode'] ?? 'place';
    $c['retrait'] = (string)($c['retrait'] ?? '');
    $c['canal'] = (string)($c['canal'] ?? '');
    $c['service'] = $c['service'] ?? service_de((int)$c['cree']);
    foreach (['id', 'numero', 'cree', 'couverts', 'suite', 'liberee', 'seance', 'cuisine', 'prete_a'] as $k) $c[$k] = (int)$c[$k];
    return $c;
}

function commandes_du_jour(): array {
    $st = db()->prepare('SELECT * FROM commandes WHERE jour = ? ORDER BY id DESC');
    $st->execute([date('Y-m-d')]);
    return array_map('formater_commande', $st->fetchAll());
}

/** Commandes de la table en cours (ce service, pas encore libérée), de la plus ancienne à la plus récente. */
function commandes_table(string $table): array {
    $st = db()->prepare('SELECT * FROM commandes WHERE jour = ? AND service = ? AND table_nom = ? AND mode = "place" AND liberee = 0 ORDER BY id');
    $st->execute([date('Y-m-d'), service_de(time()), $table]);
    return array_map('formater_commande', $st->fetchAll());
}

/** Libérer la table : l'addition est close, la prochaine commande repart de zéro. */
function liberer_table(string $table): void {
    db()->prepare('UPDATE commandes SET liberee = 1, etat = CASE WHEN etat IN ("en_cours", "prete") THEN "servie" ELSE etat END
                   WHERE jour = ? AND table_nom = ? AND mode = "place" AND liberee = 0')->execute([date('Y-m-d'), $table]);
}

/** Jours archivés (les plus récents d'abord) avec le nombre de commandes par service. */
function jours_archives(int $max = 120): array {
    $st = db()->query('SELECT jour, service, COUNT(*) n FROM commandes WHERE etat != "annulee" GROUP BY jour, service ORDER BY jour DESC LIMIT ' . (2 * $max));
    $jours = [];
    foreach ($st->fetchAll() as $r) {
        if (!isset($jours[$r['jour']])) $jours[$r['jour']] = ['jour' => $r['jour'], 'midi' => 0, 'soir' => 0];
        $jours[$r['jour']][$r['service'] === 'soir' ? 'soir' : 'midi'] += (int)$r['n'];
    }
    return array_values($jours);
}

function commandes_jour(string $jour): array {
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $jour)) return [];
    $st = db()->prepare('SELECT * FROM commandes WHERE jour = ? ORDER BY id');
    $st->execute([$jour]);
    return array_map('formater_commande', $st->fetchAll());
}

/**
 * Statistiques des plats sur une période (jours inclus) : quantités, CA indicatif,
 * midi / soir et sur place / à emporter. Les plats d'un menu éclaté comptent chacun,
 * le menu lui-même porte le prix (1re ligne).
 */
function stats_plats(string $du, string $au): array {
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $du) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $au)) throw new InvalidArgumentException('Dates invalides.');
    if ($du > $au) { $t = $du; $du = $au; $au = $t; }
    $st = db()->prepare('SELECT jour, service, mode, canal, couverts, lignes, suite FROM commandes WHERE jour BETWEEN ? AND ? AND etat != "annulee" AND cree >= ?');
    $depuis = (int)reglage('stats_depuis', '0');
    $st->execute([$du, $au, $depuis]);
    $zero = ['midi_place' => 0, 'midi_emporter' => 0, 'midi_uber' => 0, 'soir_place' => 0, 'soir_emporter' => 0, 'soir_uber' => 0];
    $plats = [];
    $tot = ['commandes' => $zero, 'couverts' => $zero, 'ca' => $zero, 'jours' => []];
    $ajoute = function (string $nom, string $type, int $q, float $ca, string $k) use (&$plats, $zero) {
        $nom = nom_actuel($nom);
        $cle = mb_strtolower($nom) . '|' . $type;
        if (!isset($plats[$cle])) $plats[$cle] = ['nom' => $nom, 'type' => $type, 'q' => $zero, 'ca' => $zero];
        $plats[$cle]['q'][$k] += $q;
        $plats[$cle]['ca'][$k] += $ca;
    };
    foreach ($st->fetchAll() as $c) {
        $k = ($c['service'] === 'soir' ? 'soir' : 'midi') . '_' . ($c['mode'] !== 'emporter' ? 'place' : (($c['canal'] ?? '') === 'uber' ? 'uber' : 'emporter'));
        if (!(int)$c['suite']) { $tot['commandes'][$k]++; $tot['couverts'][$k] += (int)$c['couverts']; }
        $tot['jours'][$c['jour']] = true;
        foreach (json_decode($c['lignes'], true) ?: [] as $l) {
            if (!empty($l['retire'])) continue;
            $q = max(0, (int)($l['qte'] ?? 0));
            $ca = (float)($l['prix'] ?? 0) * $q;
            $tot['ca'][$k] += $ca;
            if (!empty($l['a_demander'])) continue;
            $type = est_boisson($l) ? 'boisson' : 'plat';
            if (!empty($l['menu'])) {
                $ajoute((string)$l['nom'], $type, $q, (int)($l['part'] ?? 0) === 0 ? 0.0 : $ca, $k);  // suppléments du dessert
                if ((int)($l['part'] ?? 0) === 0) $ajoute((string)$l['menu'], 'menu', $q, $ca, $k);
            } else {
                $ajoute((string)$l['nom'], ($l['cat'] ?? '') === 'menus' ? 'menu' : $type, $q, $ca, $k);
            }
        }
    }
    $tot['jours'] = count($tot['jours']);
    return ['du' => $du, 'au' => $au, 'total' => $tot, 'plats' => array_values($plats), 'depuis' => $depuis, 'pin' => reglage('stats_pin') !== null];
}

/** Commandes à emporter d'un client (recherche sur le nom, tous les jours). */
function commandes_client(string $q): array {
    $q = texte_court($q, 20);
    if (mb_strlen($q) < 2) return [];
    $st = db()->prepare('SELECT * FROM commandes WHERE mode = "emporter" AND etat != "annulee" AND table_nom LIKE ? ESCAPE "!" ORDER BY id DESC LIMIT 300');
    $st->execute(['%' . str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $q) . '%']);
    return array_map('formater_commande', $st->fetchAll());
}

/* ---------- Fonctions « pro » : épuisés, plats cochés, déplacement de table ---------- */

/** Plats épuisés (ids de la carte), remis à zéro chaque jour. */
function epuises(): array {
    $e = json_decode((string)reglage('epuises', '{}'), true) ?: [];
    return ($e['jour'] ?? '') === date('Y-m-d') ? array_values($e['ids'] ?? []) : [];
}
function set_epuise(array $quels, bool $oui): array {
    $quels = array_values(array_filter(array_map(function ($x) { return texte_court((string)$x, 80); }, $quels)));
    $ids = array_values(array_diff(epuises(), $quels));
    if ($oui) $ids = array_values(array_unique(array_merge($ids, $quels)));
    set_reglage('epuises', json_encode(['jour' => date('Y-m-d'), 'ids' => $ids]));
    return $ids;
}

/** Change l'état d'une commande ; « prête » note l'heure (temps de préparation dans les archives). */
function changer_etat(int $id, string $etat): void {
    db()->prepare('UPDATE commandes SET etat = ?, prete_a = CASE WHEN ? = "prete" AND prete_a = 0 THEN ? ELSE prete_a END WHERE id = ?')
        ->execute([$etat, $etat, time(), $id]);
}

/** Coche / décoche un plat en cuisine. Quand tous les plats sont faits, la commande passe « prête ». */
function basculer_fait(int $id, int $i): array {
    $c = commande($id);
    if (!$c || !isset($c['lignes'][$i])) throw new InvalidArgumentException('Plat introuvable.');
    $f = $c['faits'];
    if (in_array($i, $f, true)) $f = array_values(array_diff($f, [$i])); else $f[] = $i;
    sort($f);
    db()->prepare('UPDATE commandes SET faits = ? WHERE id = ?')->execute([json_encode($f), $id]);
    $a_faire = [];
    foreach ($c['lignes'] as $k => $l) if (!est_boisson($l) && !est_a_suivre($l)) $a_faire[] = $k;
    if ($c['etat'] === 'en_cours' && $a_faire && !array_diff($a_faire, $f)) changer_etat($id, 'prete');
    return commande($id);
}

/** Le serveur retire un article déjà envoyé : il reste affiché, barré, « retiré par … ». */
function retirer_ligne(int $id, int $i, string $serveur = '', bool $annuler = false): array {
    $c = commande($id);
    if (!$c || !isset($c['lignes'][$i])) throw new InvalidArgumentException('Article introuvable.');
    $lignes = $c['lignes'];
    if ($annuler) {   // « Remettre » : l'article retiré par erreur revient
        if (empty($lignes[$i]['retire'])) return $c;
        unset($lignes[$i]['retire'], $lignes[$i]['retire_par'], $lignes[$i]['retire_a']);
        $cuisine = 0;
        foreach ($lignes as $l) if (!est_boisson($l)) $cuisine = 1;
        db()->prepare('UPDATE commandes SET lignes = ?, cuisine = ? WHERE id = ?')
            ->execute([json_encode($lignes, JSON_UNESCAPED_UNICODE), max($cuisine, (int)$c['cuisine']), $id]);
        return commande($id);
    }
    if (!empty($lignes[$i]['retire'])) return $c;
    $lignes[$i]['retire'] = 1;
    $lignes[$i]['retire_par'] = texte_court($serveur, 20);
    $lignes[$i]['retire_a'] = date('H:i');
    unset($lignes[$i]['suivre']);
    $cuisine = 0;
    foreach ($lignes as $l) if (!est_boisson($l)) $cuisine = 1;
    db()->prepare('UPDATE commandes SET lignes = ?, cuisine = ? WHERE id = ?')
        ->execute([json_encode($lignes, JSON_UNESCAPED_UNICODE), (int)$c['cuisine'] ? max($cuisine, 0) : 0, $id]);
    $a_faire = [];
    foreach ($lignes as $k => $l) if (!est_boisson($l) && !est_a_suivre($l)) $a_faire[] = $k;
    if ($c['etat'] === 'en_cours' && $a_faire && !array_diff($a_faire, $c['faits'])) changer_etat($id, 'prete');
    return commande($id);
}

/** « Envoyer la suite » : les plats gardés de la table partent en cuisine, dans une nouvelle commande SUITE. */
function envoyer_suite(string $table, string $serveur = ''): array {
    $cmds = commandes_table($table);
    $pdo = db();
    $pdo->beginTransaction();
    $lancees = [];
    foreach ($cmds as $c) {
        if ($c['etat'] === 'annulee') continue;
        $garde = []; $carte = []; $faits = [];
        foreach ($c['lignes'] as $k => $l) {
            // « annonce » : le plat figure déjà, sous le trait plein, sur un ticket imprimé plus tôt.
            if (est_a_suivre($l)) { unset($l['suivre']); $l['annonce'] = 1; $lancees[] = $l; continue; }
            if (in_array($k, $c['faits'], true)) $faits[] = count($garde);
            $garde[] = $l;
        }
        if (count($garde) === count($c['lignes'])) continue;
        $cuisine = 0;
        foreach ($garde as $l) if (!est_boisson($l)) $cuisine = 1;
        $pdo->prepare('UPDATE commandes SET lignes = ?, faits = ?, cuisine = ? WHERE id = ?')
            ->execute([json_encode($garde, JSON_UNESCAPED_UNICODE), json_encode($faits), $cuisine, $c['id']]);
    }
    if (!$lancees) { $pdo->rollBack(); throw new InvalidArgumentException('Rien à envoyer : pas de plat en attente pour cette table.'); }
    $id = inserer_suite($cmds[0], $table, $lancees, $serveur);
    $pdo->commit();
    return commande($id);
}

/** Nouvelle commande SUITE pour une table (dans une transaction ouverte). */
function inserer_suite(array $c0, string $table, array $lancees, string $serveur): int {
    $pdo = db();
    $jour = date('Y-m-d');
    $st = $pdo->prepare('SELECT COALESCE(MAX(numero), 0) + 1 FROM commandes WHERE jour = ?');
    $st->execute([$jour]);
    $pdo->prepare('INSERT INTO commandes (jour, numero, cree, table_nom, couverts, serveur, note, lignes, suite, mode, retrait, service, cuisine, etat, seance, cle)
                   VALUES (?, ?, ?, ?, ?, ?, "", ?, 1, "place", "", ?, 1, "en_cours", ?, "")')
        ->execute([$jour, (int)$st->fetchColumn(), time(), $table, 0, texte_court($serveur, 20),
                   json_encode($lancees, JSON_UNESCAPED_UNICODE), $c0['service'], $c0['seance']]);
    $id = (int)$pdo->lastInsertId();
    ticket_a_imprimer($id);
    return $id;
}

/**
 * Menus pris avec « Choix plus tard » : le serveur choisit enfin le dessert, un par menu.
 * $demandes : [['id' => commande, 'i' => ligne, 'choix' => [['k' => option, 'libre' => texte, 'supps' => [...], 'qte' => 1], …]], …], pour une même table.
 * S'il y a moins de choix que de menus, le reste est encore à demander.
 * Glace, café, thé : la ligne est simplement remplacée (rien en cuisine).
 * Desserts cuisinés : ils quittent leur commande et partent en cuisine ensemble, dans une seule SUITE.
 * Rend l'id de cette SUITE, ou 0 si rien ne part en cuisine.
 */
function choisir_desserts(array $demandes, string $serveur = ''): int {
    $options = [];
    foreach (carte()['place']['categories'] as $cat) foreach ($cat['plats'] as $p)
        foreach (($p['choix'] ?? []) as $ch) if ($ch['label'] === 'Dessert') $options[$p['id']] = $ch['options'];
    $par_cmd = [];
    foreach ($demandes as $d) $par_cmd[(int)($d['id'] ?? 0)][(int)($d['i'] ?? -1)] = array_slice(array_values((array)($d['choix'] ?? [])), 0, 99);
    if (!$par_cmd) throw new InvalidArgumentException('Choisissez un dessert.');
    ksort($par_cmd);
    $pdo = db();
    $pdo->beginTransaction();
    try {
        $c0 = null; $cuisine = [];
        foreach ($par_cmd as $id => $choix) {
            $c = commande($id);
            if (!$c || ($c0 && $c['table_nom'] !== $c0['table_nom'])) throw new InvalidArgumentException('Commande introuvable.');
            $c0 = $c0 ?? $c;
            $lignes = []; $faits = [];
            foreach ($c['lignes'] as $n => $l) {
                if (!isset($choix[$n])) {
                    if (in_array($n, $c['faits'], true)) $faits[] = count($lignes);
                    $lignes[] = $l;
                    continue;
                }
                if (empty($l['a_demander'])) throw new InvalidArgumentException('Ce dessert a déjà été choisi.');
                [$salle, $chaud, $reste] = desserts_de_ligne($l, $options[$l['id']] ?? [], $choix[$n]);
                foreach ($salle as $d) $lignes[] = $d;
                foreach ($chaud as $d) $cuisine[] = $d;
                if ($reste > 0) { $l['qte'] = $reste; $lignes[] = $l; }
            }
            if (array_diff_key($choix, $c['lignes'])) throw new InvalidArgumentException('Ce dessert a déjà été choisi.');
            $pdo->prepare('UPDATE commandes SET lignes = ?, faits = ? WHERE id = ?')
                ->execute([json_encode($lignes, JSON_UNESCAPED_UNICODE), json_encode($faits), $id]);
        }
        $suite = $cuisine ? inserer_suite($c0, $c0['table_nom'], $cuisine, $serveur) : 0;
        $pdo->commit();
        return $suite;
    } catch (Throwable $e) { $pdo->rollBack(); throw $e; }
}

/** Les desserts choisis pour une ligne « Dessert à demander » : [servis en salle, à préparer en cuisine, nombre de menus encore sans dessert]. */
function desserts_de_ligne(array $l, array $options, array $choix): array {
    $reste = (int)$l['qte'];
    $salle = []; $cuisine = [];
    foreach ($choix as $x) {
        $x = (array)$x;
        $o = $options[(int)($x['k'] ?? -1)] ?? null;
        if (!$o || !empty($o['plus_tard'])) throw new InvalidArgumentException('Choisissez un dessert.');
        $libre = texte_court((string)($x['libre'] ?? ''), 60);
        if (!empty($o['libre']) && $libre === '') throw new InvalidArgumentException('Précisez le dessert.');
        $n = max(1, (int)($x['qte'] ?? 1));
        $reste -= $n;
        $d = $l;
        unset($d['a_demander']);
        $d['qte'] = $n;
        $d['nom'] = !empty($o['libre']) ? ($o['prefixe'] ?? '') . $libre : $o['n'];
        $d['hors_cuisine'] = !empty($o['hc']);
        [$noms_supps, $prix_supps] = supplements_coches($o['supplements'] ?? [], $x['supps'] ?? []);
        $d['options'] = array_merge($d['options'], parfums_boules($o, $x['parfums'] ?? []), $noms_supps);
        $d['prix'] = round((float)$d['prix'] + $prix_supps, 2);
        $cle = json_encode([$d['nom'], $d['options'], $d['prix']], JSON_UNESCAPED_UNICODE);  // même dessert pour deux menus : une ligne « 2× »
        if ($d['hors_cuisine']) { if (isset($salle[$cle])) $salle[$cle]['qte'] += $n; else $salle[$cle] = $d; }
        else { if (isset($cuisine[$cle])) $cuisine[$cle]['qte'] += $n; else $cuisine[$cle] = $d; }
    }
    if (!$salle && !$cuisine) throw new InvalidArgumentException('Choisissez un dessert.');
    if ($reste < 0) throw new InvalidArgumentException('Un de ces desserts a déjà été choisi.');
    return [array_values($salle), array_values($cuisine), $reste];
}

/** Déplace une table vers une autre ; si l'autre est déjà installée, les deux additions sont regroupées. */
function deplacer_table(string $de, string $vers): void {
    if ($de === '' || $vers === '' || $de === $vers) throw new InvalidArgumentException('Choisissez une autre table.');
    $jour = date('Y-m-d'); $sv = service_de(time());
    $pdo = db();
    $pdo->beginTransaction();
    $q = $pdo->prepare('SELECT seance FROM commandes WHERE jour = ? AND service = ? AND table_nom = ? AND mode = "place" AND liberee = 0 AND etat != "annulee" ORDER BY id LIMIT 1');
    $q->execute([$jour, $sv, $de]); $s1 = (int)$q->fetchColumn();
    if (!$s1) { $pdo->rollBack(); throw new InvalidArgumentException('Cette table n\'a pas de commande en cours.'); }
    $q->execute([$jour, $sv, $vers]); $s2 = (int)$q->fetchColumn();
    $pdo->prepare('UPDATE commandes SET table_nom = ?, seance = ? WHERE jour = ? AND service = ? AND table_nom = ? AND mode = "place" AND liberee = 0')
        ->execute([$vers, $s2 ?: $s1, $jour, $sv, $de]);
    $pdo->commit();
}

function etat_imprimante(): array {
    $vu = (int)reglage('imprimante_vue', '0');
    return [
        'derniere_visite' => $vu ?: null,
        'en_ligne' => $vu > 0 && time() - $vu < IMPRIMANTE_HORS_LIGNE,
        'jamais_vue' => $vu === 0,
        'papier' => (string)reglage('imprimante_papier', 'ok'),  // ok | bientot | vide | capot
        'a_relancer' => count(tickets_a_relancer()),
    ];
}

/** Papier et capot, d'après l'état que l'Epson joint à chaque ticket (ou envoie seule) : bits ASB, en décimal ou en 0x…. */
function noter_papier(string $statut, string $code = '', bool $imprime = false): void {
    $statut = trim($statut);
    $bits = stripos($statut, '0x') === 0 ? (int)hexdec(substr($statut, 2)) : (int)$statut;
    if ($code === 'EPTR_REC_EMPTY' || ($bits & 0x00080000)) $etat = 'vide';
    elseif ($code === 'EPTR_COVER_OPEN' || ($bits & 0x00000020)) $etat = 'capot';
    elseif ($bits & 0x00020000) $etat = 'bientot';
    elseif ($imprime || ($bits !== 0 && !($bits & 0x00000001) && $code === '')) $etat = 'ok';
    else return;  // imprimante muette ou autre panne : on ne sait rien du papier
    if (reglage('imprimante_papier', 'ok') !== $etat) set_reglage('imprimante_papier', $etat);
}

/** Tickets ratés (papier, capot…) encore utiles en cuisine : moins de 3 h, commande ni servie ni annulée, pas déjà réimprimés. */
function tickets_a_relancer(): array {
    $st = db()->prepare("SELECT t.id, t.commande_id, t.type, t.contenu FROM tickets t LEFT JOIN commandes c ON c.id = t.commande_id
        WHERE t.etat = 'erreur' AND t.cree >= ? AND COALESCE(t.erreur, '') NOT IN ('relancé', 'commande introuvable')
        AND (t.type = 'cadeau' OR (t.type != 'test' AND c.etat NOT IN ('servie', 'annulee') AND c.liberee = 0
             AND NOT EXISTS (SELECT 1 FROM tickets t2 WHERE t2.commande_id = t.commande_id AND t2.id > t.id)))
        ORDER BY t.id");
    $st->execute([time() - 10800]);
    return $st->fetchAll();
}

/** Bouton « Papier remis » : l'alerte s'efface et les tickets ratés repartent. Renvoie leur nombre. */
function papier_remis(): int {
    $pdo = db();
    $pdo->exec('BEGIN IMMEDIATE');  // deux téléphones en même temps : un seul relance
    set_reglage('imprimante_papier', 'ok');
    $liste = impression_reelle() ? tickets_a_relancer() : [];
    foreach ($liste as $t) {
        if ($t['type'] === 'cadeau') ticket_cadeau(json_decode((string)$t['contenu'], true) ?: [], true);
        else $pdo->prepare('INSERT INTO tickets (commande_id, type, cree) VALUES (?, "reimpression", ?)')->execute([$t['commande_id'], time()]);
        $pdo->prepare("UPDATE tickets SET erreur = 'relancé' WHERE id = ?")->execute([$t['id']]);
    }
    $pdo->exec('COMMIT');
    return count($liste);
}

/* ---------- Ticket cuisine ---------- */
/* Le contenu du ticket est décrit une seule fois (ticket_blocs), puis rendu soit en
   ePOS-Print XML pour les Epson, soit en image PNG pour les Star (CloudPRNT). */

/** Accompagnement ou garniture d'un menu éclaté, à imprimer avec son plat. L'étape est cherchée dans la carte pour les commandes d'avant « etape ». */
function est_accompagnement(array $l): bool {
    $etape = $l['etape'] ?? null;
    if ($etape === null) {
        $p = plats_index('place')[$l['id'] ?? ''][0] ?? [];
        $i = parts_menu($p)[(int)($l['part'] ?? 0)][0] ?? null;
        $etape = $i === null ? '' : $p['choix'][$i]['label'];
    }
    return (bool)preg_match('/accompagnement|garniture/iu', (string)$etape);
}

/**
 * Bas du ticket (plats à envoyer après), demande de Kevin : pas de nom de menu, juste les plats ;
 * l'accompagnement est écrit sous son plat (« > FRITES ») et le tout est marqué « lie », pour être séparé des autres par des traits.
 * Exception : « Plats » du menu 50, qui ne veut rien dire sans son menu.
 */
function plats_sans_menu(array $lignes): array {
    $res = []; $accomps = [];
    foreach ($lignes as $l) {
        if (empty($l['menu'])) {
            if (in_array($l['cat'] ?? '', CATS_MENUS, true) && !$l['options']) $l['cat'] = '';  // article ajouté à la main dans « Menus »
            $res[] = $l; continue;
        }
        if (nom_generique($l['nom'])) { $res[] = $l; continue; }
        if (est_accompagnement($l)) { $accomps[] = $l; continue; }
        $l['cle'] = cle_menu($l);
        $res[] = $l;
    }
    foreach ($accomps as $a) {  // rattaché au plat du même menu qui le précède dans les étapes ; sans plat ici, il reste seul
        $i = null;
        foreach ($res as $n => $l) if (($l['cle'] ?? '') === cle_menu($a) && $l['part'] < $a['part'] && ($i === null || $l['part'] > $res[$i]['part'])) $i = $n;
        if ($i === null) { $a['cle'] = cle_menu($a); $res[] = $a; continue; }
        $res[$i]['lie'][] = $a['nom'] . ($a['options'] ? ' ' . implode(' ', $a['options']) : '') . ($a['note'] !== '' ? ' ! ' . $a['note'] : '');
    }
    foreach ($res as &$l) {
        if (!isset($l['cle'])) continue;
        $l['menu'] = ''; $l['cat'] = '';
        $l['opts_accomp'] = array_keys(array_filter($l['options'], function ($o) { return strpos($o, '+ ') === 0; }));  // suppléments en grand
        foreach ($l['lie'] ?? [] as $o) { $l['opts_accomp'][] = count($l['options']); $l['options'][] = $o; }
    }
    unset($l);
    return $res;
}

/** « Entrée », « Plats » (menu 50) : le nom de l'étape, pas celui d'un plat ; il faut dire de quel menu il vient. Même règle dans app.js. */
function nom_generique(string $nom): bool { return (bool)preg_match('/^(entr[ée]e|plat|dessert|accompagnement|garniture)s?$/iu', trim($nom)); }

/** Un menu éclaté sur place : ses lignes ont le même nom de menu et le même groupe. */
function cle_menu(array $l): string { return $l['menu'] . '§' . ($l['groupe'] ?? ''); }

/** Tous les noms de la carte (plats, choix, suppléments), en minuscules ; pas les textes tapés par les serveurs. */
function noms_carte(): array {
    static $noms = null;
    if ($noms !== null) return $noms;
    $noms = [];
    foreach ([carte_brute(), carte()] as $carte) foreach (['place', 'emporter', 'uber'] as $k) foreach ($carte[$k]['categories'] ?? [] as $cat) foreach ($cat['plats'] as $p) {
        $noms[mb_strtolower($p['nom'])] = true;
        foreach ($p['choix'] ?? [] as $ch) foreach ($ch['options'] as $o) if (empty($o['libre']) && empty($o['memo'])) $noms[mb_strtolower($o['n'])] = true;
    }
    return $noms;
}

/**
 * Nom d'un plat de la carte raccourci pour le ticket cuisine : sans « au », « aux », « de » (demande de Kevin). « Nems au porc » => « Nems porc ».
 * Gardés, sinon le nom se lit mal : « fruits de mer », « nouilles de riz », « vermicelles de riz ».
 */
function nom_court(string $nom): string {
    if (!isset(noms_carte()[mb_strtolower($nom)])) return $nom;  // texte tapé par le serveur : jamais modifié
    if (preg_match('/^soupe (aux )?nouilles (aux|et|avec) raviolis( au porc)?$/iu', $nom)) return 'Soupe nouille ravioli';  // sans S, pour tenir sur une ligne (demande de Kevin)
    if (preg_match('/^ha kao .*\+ *xiu mai/iu', $nom)) return 'Ha kao + xiu mai';  // sans les « (3 pcs) »
    if (preg_match('/^nouilles (de )?porc (aux )?légumes$/iu', $nom)) return 'Nouille porc légume';  // sans S, pour tenir sur une ligne en grand (demande de Kevin)
    if (preg_match('/^assortiment (de )?brochettes$/iu', $nom)) return 'Assortiment brochette';  // idem
    if (preg_match('/^nems porc et crabe\b/iu', $nom)) return preg_replace('/ et /iu', ' & ', $nom, 1);  // idem
    if (preg_match('/^brochettes (de )?poulet caramélisée?s?$/iu', $nom)) return 'Brochette poulet caramel';  // idem
    if (preg_match('/^bœuf à la citronnelle$/iu', $nom)) return 'Bœuf citronnelle';  // idem
    if (preg_match('/^nouilles (de riz )?(au )?poulet caramélisé$/iu', $nom)) return 'Nouille poulet caram.';  // idem
    if (preg_match('/^poulet à la citronnelle$/iu', $nom)) return 'Poulet citronnelle';  // idem
    if (preg_match('/^riz à la thaïlandaise$/iu', $nom)) return 'Riz thaï';  // demande de Kevin
    if (preg_match('/^soupe (aux |d.)?asperges?,? (et |au |et au )?crabe$/iu', $nom)) return 'Soupe asperge crabe';  // idem
    if (preg_match('/^saint-jacques (aux )?champignons noirs$/iu', $nom)) return 'St Jacques champi n';  // idem
    if (preg_match('/^porc (au )?caramel classique$/iu', $nom)) return 'Porc caramel classiq';  // idem
    if (preg_match('/^saint-jacques (au )?curry rouge$/iu', $nom)) return 'StJacques curry rouge';  // collé, pour tenir sur une ligne (demande de Kevin)
    foreach ([  // noms courts choisis par Kevin sur ses tickets d'exemple
        '/^cuisses de grenouilles à l.ail$/iu' => "Grenouilles à l'ail",
        '/^crevettes sauce piquante$/iu' => 'Crevettes piquantes',
        '/^fruits de mer sautés à l.ail$/iu' => "Fruits de mer à l'ail",
        '/^raviolis (aux )?crevettes frits\b/iu' => 'Ravioli crevette',
        '/^beignets (de )?calamars$/iu' => 'Beig calamar',  // menu enfant ; « Beignets de calamars (6 pcs) » de la carte tient déjà
        '/^sauce chocolat, caramel ou café$/iu' => 'Sauce choc caram café',
        '/^soupe vermicelles et poulet$/iu' => 'Soupe vermicel poulet',
        '/^nouilles (de riz )?(au |de )?bœuf (et |aux )?légumes$/iu' => 'Nouille bœuf légume',
        '/^nouilles de riz (au )?poulet (et |aux )?légumes$/iu' => 'Nouille poulet légume',
        '/^brochettes yakitori poulet\b/iu' => 'Brochette yakitori poulet',  // « brochette » gardé, même sur deux lignes (demande de Kevin)
        '/^lard de porc au caramel traditionnel$/iu' => 'Lard porc caram tradi',
        '/^canard laqué sauce traditionnelle$/iu' => 'Canard laqué tradi',
        '/^calamars sautés aux germes de soja$/iu' => 'Calamars germes soja',
    ] as $long => $court) if (preg_match($long, $nom)) return preg_replace($long, $court, $nom);
    $nom = preg_replace('/^saint-jacques\b/iu', 'St Jacques', $nom) ?? $nom;  // idem : « ST JACQUES CURRY THAI »
    return preg_replace('/(?<!\bfruits)(?<!\bnouilles)(?<!\bvermicelles) (au|aux|de)(?= )|(?<=\bnouilles|\bvermicelles) (au|aux|de)(?= (?!riz\b))/iu', '', $nom) ?? $nom;
}

/** Titre du menu du midi sur le ticket à emporter : « Menu Du Midi 12e », écrit tel quel (demande de Kevin) ; le prix suit celui de « Gérer la carte ». */
function titre_menu_midi(): string {
    foreach (carte()['emporter']['categories'] ?? [] as $cat) foreach ($cat['plats'] as $p) {
        if ($p['id'] === 'f-menu-du-midi' && isset($p['prix'])) return 'Menu Du Midi ' . str_replace(',00', '', number_format((float)$p['prix'], 2, ',', '')) . 'e';
    }
    return '';  // menu retiré de la carte : titre habituel
}

/** Liste de blocs : [texte, taille (1 normal, 2 haut, 3 grand), gras, centré, inversé, retrait]. */
function ticket_blocs(array $c, string $type): array {
    $b = [];
    $ajoute = function (string $t, int $taille = 1, bool $gras = false, bool $centre = false, bool $inverse = false, int $retrait = 0) use (&$b) {
        $t = preg_replace('/\((\d+)\s*(?:pcs?\.?|pi[eè]ces?)\)/iu', '$1P', $t) ?? $t;  // « (4 pcs) » → « 4P » : ticket plus court, sans parenthèses (demande de Kevin)
        $b[] = compact('t', 'taille', 'gras', 'centre', 'inverse', 'retrait');
    };
    $trait = function () use ($ajoute) { $ajoute('---'); };
    if ($type === 'cadeau' && isset($c['blocs'])) return $c['blocs'];  // ticket déjà composé, voir ticket_cadeau()
    // Ligne de plat : en gras, en MAJUSCULES et en grand, au-dessus comme en dessous du trait plein (demande de Kevin).
    // Majuscules sans accents : « RIZ A LA THAILANDAISE » (les capitales accentuées ne sont pas sûres sur toutes les imprimantes).
    $plat = function (string $t, bool $gras, int $retrait = 0) use ($ajoute, &$b) {
        $t = strtr(mb_strtoupper($t), ['À'=>'A','Â'=>'A','Ä'=>'A','É'=>'E','È'=>'E','Ê'=>'E','Ë'=>'E','Î'=>'I','Ï'=>'I','Ô'=>'O','Ö'=>'O','Ù'=>'U','Û'=>'U','Ü'=>'U','Ç'=>'C','Œ'=>'OE','Æ'=>'AE']);
        $t = preg_replace('/^(\d+) X /u', '$1 x ', $t) ?? $t;  // « 2 x » reste en minuscules
        $ajoute($t, 2, true, false, false, $retrait); $b[count($b) - 1]['plat'] = true;
        // Trop long pour la ligne (24 caractères) : « 1 x » collé (« 1x ASSORTIMENT BROCHETTE »), puis pour les « … 4P » sans les S (« RAVIOLI FRIT PORC 4P ») ;
        // si ça ne suffit pas, le nom reste entier et passe à la ligne (demande de Kevin).
        $t = $b[count($b) - 1]['t']; $essais = [$t, preg_replace('/^(\d+) x /', '$1x ', $t)];
        if (preg_match('/^\d+ x .* \d+P$/', $t)) foreach ([0, 1] as $i) $essais[] = preg_replace('/(?<=[A-Z]{3})S\b/', '', $essais[$i]);
        foreach ($essais as $e) if (2 * $retrait + mb_strlen($e) <= intdiv(EPSON_COLS, 2)) { $b[count($b) - 1]['t'] = $e; break; }
    };
    if ($type === 'cadeau') {  // cadeau de la roue validé dans l'appli : la cuisine doit voir que c'est un cadeau (demande de Kevin)
        $nom = mb_strtoupper($c['client']);
        // « SUR PLACE » puis « CADEAU » en blanc sur noir à sa droite, même ligne et même taille (demande de Kevin)
        $lieu = $c['mode'] === 'emporter' ? 'EMPORTER' : 'SUR PLACE';
        $cote = $nom !== '' && mb_strlen($lieu . ' - ' . $nom) + 9 <= intdiv(EPSON_COLS, 2);  // numéro de table : tient sur la même ligne ; nom : en dessous
        $plat($lieu . ($cote ? ' - ' . $nom : ''), true); $b[count($b) - 1]['apres'] = 'CADEAU';
        if ($nom !== '' && !$cote) $plat($nom, true);
        $ajoute(implode(' - ', array_filter([$c['heure'], $c['serveur'], $c['code']])));
        $trait();
        $plat($c['lot'], true);
        $trait();
        return $b;
    }
    if ($type === 'test') {
        $ajoute('TEST OK', 3, true, true);
        $ajoute('Le Vietnam Pau - appli commandes', 1, false, true);
        $ajoute(date('d/m/Y H:i'), 1, false, true);
        return $b;
    }
    $nom_table = mb_strtoupper($c['table_nom']);  // sur place : juste le numéro, sans « TABLE » (demande de Kevin)
    if ($c['suite']) {  // « Envoyer la suite » : la cuisine a déjà les plats sur le premier ticket, on imprime juste le numéro de la table (demande de Kevin)
        $cuis = array_filter($c['lignes'], function ($l) { return !est_boisson($l); });
        $deja = $cuis && !array_filter($cuis, function ($l) { return empty($l['annonce']); });
        if ($deja) {
            if ($type === 'reimpression') $ajoute(' RÉIMPRESSION ', 1, true, true, true);
            // Juste le numéro de la table, en gras et très grand, sans « TABLE » ni « SUITE » (demande de Kevin)
            if (preg_match('/^\d+$/', $c['table_nom'])) { $ajoute($c['table_nom'], 3, true, true); $b[count($b) - 1]['enorme'] = true; }
            else $ajoute($nom_table, 3, true, true);  // à emporter : le nom du client
            return $b;
        }
    }
    if ($c['suite']) $ajoute(' SUITE ', 2, true, true, true);
    if ($type === 'reimpression') $ajoute(' RÉIMPRESSION ', 1, true, true, true);
    // En-tête compact (demande de Kevin) : la table à gauche, heure, couverts et serveur à droite sur la même ligne ; pas de numéro.
    // À emporter / Uber Eats / en ligne, aussi compact : « UBER » en blanc sur noir puis le nom à gauche, « pour 15h50 » à droite (sans le serveur : la ligne tient sur 80 mm).
    $heure = str_replace(':', 'h', (string)($c['heure'] ?? ''));
    if ($c['mode'] === 'emporter') {
        $ajoute($nom_table, 3, false);  // nom du client aussi grand que « Emporter » / « UBER », sans gras (demande de Kevin) ; trop long, il passe sous le badge
        $b[count($b) - 1]['badge'] = $c['canal'] === 'uber' ? 'UBER' : ($c['canal'] === 'web' ? 'En ligne' : 'Emporter');
        $droite = [' '];  // rien à droite ; gardé pour les téléphones encore sur l'ancienne version de l'appli, qui n'y dessine le badge qu'avec « droite »
        // heure de retrait sur sa propre ligne, en gras et en grand (demande de Kevin)
        $heure_retrait = $c['retrait'] !== '' ? 'POUR ' . str_replace(':', 'H', $c['retrait']) : 'DES QUE PRET';
    } else {
        $ajoute($nom_table, 2, true);
        if (preg_match('/^\d+$/', $c['table_nom'])) $b[count($b) - 1]['plat'] = true;  // numéro de la table aussi grand que les plats (demande de Kevin)
        $droite = array_filter([$heure, $c['couverts'] ? $c['couverts'] . ' couv.' : '', $c['serveur']]);
    }
    if ($droite) $b[count($b) - 1]['droite'] = implode(' - ', $droite);
    if (isset($heure_retrait)) $ajoute($heure_retrait, 3, true);
    $trait();
    $c['lignes'] = separer_menus($c['lignes']);  // commandes enregistrées avec « 2 × » le même menu
    $titre_midi = $c['mode'] === 'emporter' && $c['canal'] !== 'uber' ? titre_menu_midi() : '';
    foreach ($c['lignes'] as &$l) {  // noms courts, sur le ticket seulement (demande de Kevin)
        if ($titre_midi !== '' && preg_match('/^menu du midi$/iu', trim($l['nom']))) $l['titre'] = $titre_midi;
        $l['nom'] = nom_court($l['nom']);
        $l['options'] = array_map('nom_court', $l['options']);
    }
    unset($l);
    // Lignes identiques (même plat, même menu, mêmes options et remarque) regroupées : « 2 x Nems au porc » (demande de Kevin).
    $cumul = function (array $lignes, bool $par_menu = false): array {  // « par_menu » : sans mélanger les plats de deux menus
        $res = [];
        foreach ($lignes as $l) {
            $k = json_encode([$l['nom'], $l['menu'] ?? '', $par_menu && !empty($l['menu']) ? cle_menu($l) : '', $l['options'], $l['note']], JSON_UNESCAPED_UNICODE);
            if (isset($res[$k])) $res[$k]['qte'] += $l['qte']; else $res[$k] = $l;
        }
        return array_values($res);
    };
    $attente = []; $lancer = [];
    foreach ($c['lignes'] as $l) {
        if (est_boisson($l)) continue;  // les boissons ne vont pas en cuisine
        if (est_a_suivre($l)) $attente[] = $l; else $lancer[] = $l;
    }
    // Plats d'un menu (demande de Kevin) : pas de « (Menu enfant) » sous chaque plat, mais un titre « MENU ENFANT » en blanc sur noir
    // au-dessus des plats du menu, décalés vers la droite, puis un trait pour finir le menu.
    // Pas de numéro de menu ; les menus au contenu identique sont additionnés : « ENFANT 2 x NEMS PORC » (demande de Kevin).
    $a_gauche = $c['mode'] === 'emporter';  // à emporter, Uber, en ligne : plats des menus collés à gauche, sans décalage (demande de Kevin)
    $sortir = function (array $lignes) use ($cumul, $plat, $ajoute, $trait, &$b, $a_gauche) {
        $un_menu = function (array $l) { return empty($l['menu']) && $l['options'] && (isset($l['opts_boisson']) || in_array($l['cat'] ?? '', CATS_MENUS, true)); };
        // Le nom du menu est toujours écrit, même pour un seul plat (demande de Kevin). Menu 50 (« Entrée », « Plats ») : tous sous un seul titre.
        $nb = array_count_values(array_map('cle_menu', array_filter($lignes, function ($l) { return !empty($l['menu']); })));
        foreach ($lignes as &$l) if (!empty($l['menu']) && $nb[cle_menu($l)] === 1 && nom_generique($l['nom'])) $l['generique'] = true;
        unset($l);
        $contenu = [];  // même menu, mêmes plats, options et remarques : même bloc
        foreach ($lignes as $l) if (!empty($l['menu'])) $contenu[cle_menu($l)][] = [(int)($l['part'] ?? 0), $l['nom'], $l['options'], $l['note'], (int)$l['qte']];
        $premier = [];
        foreach ($lignes as $i => $l) if (!empty($l['menu'])) {
            $t = $contenu[cle_menu($l)]; sort($t);
            if (count($t) === 1 && !preg_match('/^menu\s+enfant/iu', $l['menu'])) $t = [];  // un seul plat par menu : tous sous un seul titre « MENU DU MIDI » ; menu enfant : une ligne « ENFANT » par plat
            $k = json_encode([$l['menu'], $t], JSON_UNESCAPED_UNICODE);
            if (!isset($premier[$k])) $premier[$k] = $l['groupe'] ?? '';
            $lignes[$i]['groupe'] = $premier[$k];
        }
        // Article ajouté à la main dans la catégorie Menus (« Gérer la carte »), sans étapes : sa ligne n'a ni menu ni options (demande de Kevin).
        $ajoute_menu = function (array $l) { return empty($l['menu']) && !$l['options'] && in_array($l['cat'] ?? '', CATS_MENUS, true); };
        $elements = []; $menus = [];
        foreach ($cumul($lignes, true) as $l) {
            if ($un_menu($l)) { $elements[] = ['un' => $l]; continue; }  // menu sur une ligne (à emporter, Uber, formules) : ses plats sont dans les options
            if ($ajoute_menu($l)) { $elements[] = ['ajoute' => $l]; continue; }
            if (empty($l['menu'])) { $elements[] = ['plat' => $l]; continue; }
            $m = !empty($l['generique']) ? $l['menu'] . '§*' : cle_menu($l);  // « 2 x MENU 50 », « 2 x ENTREE » : un seul titre ; sinon menu éclaté sur place : une ligne par plat
            if (!isset($menus[$m])) { $menus[$m] = ['l' => [], 'nom' => $l['menu']]; $elements[] = ['menu' => $m]; }
            $menus[$m]['l'][] = $l;
        }
        $titre = function (int $nb, string $nom, int $n, string $exact = '') use ($ajoute, $trait, &$b) {
            if ($n > 0 && $b[count($b) - 1]['t'] !== '---') $trait();
            $ajoute(' ' . ($nb > 1 ? $nb . ' x ' : '') . ($exact !== '' ? $exact : trim(mb_strtoupper(str_replace('€', '', $nom)))) . ' ', 2, true, false, true);  // « MENU 50 » (pas « 50EUR »)
        };
        $boisson = function (array $l, int $i, string $o) {
            if (isset($l['opts_boisson'])) return in_array($i, $l['opts_boisson'], true);
            return (bool)preg_match('/\b(coca|ice ?tea|orangina|perrier|evian|vittel|eau|jus|sprite|fanta|limonade|bi[eè]re|soda|oasis|schweppes|7 ?up|th[eé]|caf[eé])\b/iu', $o);  // anciennes commandes
        };
        foreach ($elements as $n => $e) {
            if (isset($e['plat'])) {
                $l = $e['plat'];
                if (!empty($l['lie']) && $n > 0 && $b[count($b) - 1]['t'] !== '---') $trait();  // plat + accompagnement d'un menu : un trait avant et après
                $plat($l['qte'] . ' x ' . $l['nom'], true);
                if (!empty($l['lie']) && $l['note'] !== '') { $plat('! ' . $l['note'], true, 1); $l['note'] = ''; }  // remarque du plat avant son accompagnement
                // l'accompagnement choisi, même taille et police que le plat (demande de Kevin) ; anciennes commandes : choix des plats Mer / Terre
                $accomp = $l['opts_accomp'] ?? (in_array($l['cat'] ?? '', ['mer', 'terre'], true) ? array_keys($l['options']) : []);
                foreach ($l['options'] as $i => $o) {
                    if (in_array($i, $accomp, true)) $plat((strpos($o, '+ ') === 0 ? '' : '> ') . $o, true, 1);
                    else $plat('> ' . $o, true, 1);  // en grand aussi (demande de Kevin : la cuisine doit pouvoir lire)
                }
                if ($l['note'] !== '') $plat('! ' . $l['note'], true, 1);
                if (!empty($l['lie']) && $n < count($elements) - 1) $trait();
                continue;
            }
            if (isset($e['ajoute'])) {  // « MENU » au-dessus du plat, ou son nom seul en titre s'il dit déjà que c'est un menu (« Menu nouilles »)
                $l = $e['ajoute'];
                $deja_menu = (bool)preg_match('/^(menu|formule|plateau)\b/iu', $l['nom']);
                $titre($deja_menu ? (int)$l['qte'] : 1, $deja_menu ? $l['nom'] : 'Menu', $n);
                $dec = $a_gauche ? 0 : 1;
                if (!$deja_menu) $plat($l['qte'] . ' x ' . $l['nom'], true, $dec);
                if ($l['note'] !== '') $plat('! ' . $l['note'], true, 2 * $dec);
            } elseif (isset($e['un'])) {  // titre du menu, puis ses plats en grand ; la boisson en petit
                $l = $e['un'];
                $titre((int)$l['qte'], $l['nom'], $n, $l['titre'] ?? '');
                $dec = $a_gauche ? 0 : 1;
                foreach ($l['options'] as $i => $o) {
                    if ($boisson($l, $i, $o)) {
                        if ($a_gauche) { $ajoute('> ' . $o, 2, true); $b[count($b) - 1]['boisson'] = true; }  // un peu plus grosse, mais moins que les plats (demande de Kevin)
                        else $ajoute('> ' . $o, 1, false, false, false, 2);
                    }
                    else $plat($l['qte'] . ' x ' . $o, true, $dec);
                }
                if ($l['note'] !== '') $plat('! ' . $l['note'], true, 2 * $dec);
            } else {
                $m = $menus[$e['menu']];
                // Menu 50 et menu enfant (« ENFANT ») : le titre et le premier plat sur la même ligne (demande de Kevin).
                $enfant = (bool)preg_match('/^menu\s+enfant/iu', $m['nom']);
                $meme_ligne = $enfant || strpos($e['menu'], '§*') !== false;
                if (!$meme_ligne) $titre(1, $m['nom'], $n);
                elseif ($n > 0 && $b[count($b) - 1]['t'] !== '---') $trait();
                usort($m['l'], function ($a, $b) { return ($a['part'] ?? 0) <=> ($b['part'] ?? 0); });
                foreach ($cumul($m['l']) as $rang => $l) {
                    $plat($l['qte'] . ' x ' . $l['nom'], true, $meme_ligne && !$rang ? 0 : 1);
                    if ($meme_ligne && !$rang) $b[count($b) - 1]['badge'] = trim(mb_strtoupper(str_replace('€', '', $enfant ? preg_replace('/^menu\s+/iu', '', $m['nom']) : $m['nom'])));
                    foreach ($l['options'] as $o) {
                        if (strpos($o, '+ ') === 0) $plat($o, true, 2);  // supplément d'un dessert, en grand comme sur la carte
                        else $plat('> ' . $o, true, 2);
                    }
                    if ($l['note'] !== '') $plat('! ' . $l['note'], true, 2);
                }
            }
            if ($n < count($elements) - 1) $trait();  // fin du menu
        }
    };
    $sortir($lancer);
    if ($attente) {  // pour prévoir, sans lancer : un ticket « SUITE » sortira quand le serveur l'enverra
        if ($b[count($b) - 1]['t'] === '---') array_pop($b);
        $ajoute('===');  // trait plein en gras (demande de Kevin) : en dessous, plats à suivre, à ne pas lancer
        $sortir(plats_sans_menu($attente));  // avec options et notes : le ticket « SUITE » ne les redonnera pas
    }
    if ($c['note'] !== '') { $trait(); $plat('NOTE : ' . $c['note'], true); }
    $trait();
    return $b;
}

function x(string $s): string {
    return htmlspecialchars(texte_imprimable($s), ENT_XML1 | ENT_QUOTES, 'UTF-8');
}

/** Garde les lettres accentuées usuelles en français, remplace le reste par de l'ASCII (Epson). */
function texte_imprimable(string $s): string {
    $s = strtr($s, ['œ' => 'oe', 'Œ' => 'OE', 'æ' => 'ae', '’' => "'", '‘' => "'", '“' => '"', '”' => '"',
                    '…' => '...', '–' => '-', '—' => '-', '€' => 'EUR', 'ơ' => 'o', 'ở' => 'o', '·' => '-']);
    if (reglage('ticket_sans_accents') === '1') {
        $s = strtr($s, ['é'=>'e','è'=>'e','ê'=>'e','ë'=>'e','à'=>'a','â'=>'a','ä'=>'a','î'=>'i','ï'=>'i','ô'=>'o','ö'=>'o',
                        'ù'=>'u','û'=>'u','ü'=>'u','ç'=>'c','É'=>'E','È'=>'E','Ê'=>'E','À'=>'A','Ç'=>'C','«'=>'"','»'=>'"']);
    }
    return preg_replace('/[^\x{0020}-\x{00FF}\n]/u', '?', $s) ?? $s;
}

/** Epson TM-m30III : ePOS-Print XML (papier 80 mm : 48 caractères par ligne en police A, 64 en police B). */
const EPSON_COLS = 48;
const BADGE_PT = 30;  // taille du badge « Emporter » / « UBER » et du nom du client sur le ticket PNG (Star)
/** Coupe un texte en lignes de $cols caractères au plus, entre les mots ; les lignes suivantes commencent après $retrait espaces. */
function couper_mots(string $t, int $cols, int $retrait = 0): array {
    $lignes = []; $ligne = '';
    $debut = str_repeat(' ', strspn($t, ' '));  // retrait de la première ligne gardé
    foreach (preg_split('/ +/u', trim($t)) as $i => $m) {
        if ($i === 0) $m = $debut . $m;
        while (mb_strlen($m) > $cols - $retrait) {  // mot trop long : coupé
            if ($ligne !== '') { $lignes[] = $ligne; $ligne = ''; }
            $place = $cols - ($lignes ? $retrait : 0);
            $lignes[] = ($lignes ? str_repeat(' ', $retrait) : '') . mb_substr($m, 0, $place); $m = mb_substr($m, $place);
        }
        if ($ligne === '') $ligne = ($lignes ? str_repeat(' ', $retrait) : '') . $m;
        elseif (mb_strlen($ligne) + 1 + mb_strlen($m) <= $cols) $ligne .= ' ' . $m;
        else { $lignes[] = $ligne; $ligne = str_repeat(' ', $retrait) . $m; }
    }
    if ($ligne !== '') $lignes[] = $ligne;
    return $lignes;
}
function ticket_xml(array $c, string $type): string {
    $x = '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print"><text lang="en" smooth="true"/>';
    foreach (ticket_blocs($c, $type) as $b) {
        if ($b['t'] === '---') { $x .= '<text align="left" dw="false" dh="false" em="false" reverse="false">' . str_repeat('-', EPSON_COLS) . '&#10;</text>'; continue; }
        if ($b['t'] === '===') {  // trait plein en gras (demande de Kevin) : image noire de 576 × 6 points (les « = » sortaient en double pointillé)
            $x .= '<feed unit="8"/><image width="576" height="6" color="color_1" mode="mono">' . base64_encode(str_repeat("\xFF", 72 * 6)) . '</image><feed unit="10"/>';
            continue;
        }
        if (!empty($b['badge']) && !empty($b['plat'])) {  // « MENU 50 » / « ENFANT » en blanc sur noir, aussi grand que le plat qui suit sur la même ligne (demande de Kevin)
            $cols = intdiv(EPSON_COLS, 2);
            $badge = ' ' . $b['badge'] . ' ';
            if (mb_strlen($badge) + 1 + mb_strlen($b['t']) > $cols && mb_strlen($b['badge'] . $b['t']) < $cols) $badge = $b['badge'];  // sans marges noires, pour gagner deux caractères
            $pris = mb_strlen($badge) + 1;
            $x .= '<text align="left" dw="true" dh="true" em="true" reverse="true">' . x($badge) . '</text><text reverse="false">';
            if ($pris > $cols - 8) { $x .= '&#10;'; $lignes = couper_mots($b['t'], $cols, 4); }  // nom de menu très long : seul sur sa ligne
            else {
                $x .= ' ';
                $lignes = couper_mots(str_repeat('#', $pris) . $b['t'], $cols, 4);
                $lignes[0] = mb_substr($lignes[0], $pris);
            }
            $x .= '</text>';
            foreach ($lignes as $l) $x .= '<text dw="true" dh="true" em="true">' . x($l) . '&#10;</text>';
            $x .= '<text dw="false" dh="false" em="false"/>';
            continue;
        }
        if (!empty($b['badge'])) {  // « Emporter » / « UBER » en blanc sur noir puis le nom du client, tous deux en double largeur et double hauteur (demande de Kevin)
            $badge = ' ' . $b['badge'] . ' ';
            $cote = mb_strlen($badge) * 2 + 1 + mb_strlen($b['t']) * 2 <= EPSON_COLS;  // le nom tient à côté du badge, sinon il commence à la ligne
            $x .= '<text align="left" dw="true" dh="true" em="true" reverse="true">' . x($badge) . '</text><text dw="false" dh="false" em="false" reverse="false">' . ($cote ? ' ' : '&#10;') . '</text>';
            foreach (couper_mots($b['t'], intdiv(EPSON_COLS, 2)) as $l) $x .= '<text dw="true" dh="true">' . x($l) . '&#10;</text>';
            $x .= '<text dw="false" dh="false"/>';
            continue;
        }
        if (!empty($b['apres'])) {  // « SUR PLACE » puis « CADEAU » en blanc sur noir, aussi grand que les plats
            $x .= '<text align="left" dw="true" dh="true" em="true" reverse="false">' . x($b['t']) . ' </text><text reverse="true">' . x(' ' . $b['apres'] . ' ') . '</text><text dw="false" dh="false" em="false" reverse="false">&#10;</text>';
            continue;
        }
        if (!empty($b['droite'])) {  // texte à gauche, petit texte calé à droite sur la même ligne
            $g = str_repeat('    ', $b['retrait']) . $b['t'];
            $large = $b['taille'] === 3 || !empty($b['plat']);
            $pad = max(1, EPSON_COLS - mb_strlen($g) * ($large ? 2 : 1) - mb_strlen($b['droite']));
            $x .= sprintf('<text align="left" dw="%s" dh="%s" em="%s" reverse="false">%s</text><text dw="false" dh="false" em="false">%s&#10;</text>',
                $large ? 'true' : 'false', $b['taille'] >= 2 ? 'true' : 'false', $b['gras'] ? 'true' : 'false', x($g), x(str_repeat(' ', $pad) . $b['droite']));
            continue;
        }
        if (!empty($b['enorme'])) {  // numéro de table du ticket « suite » : 6 fois plus grand (Kevin : plus grand, une fois imprimé), au milieu de la feuille (demande de Kevin)
            // centré en largeur, et ~12 mm de papier en plus au-dessus pour équilibrer le blanc laissé en dessous par l'avance avant la coupe
            $x .= '<feed unit="100"/><text align="center" width="6" height="6" em="true" reverse="false">' . x($b['t']) . '&#10;</text><text width="1" height="1" em="false"/>';
            continue;
        }
        if (!empty($b['plat'])) {  // plat en double largeur et double hauteur (24 caractères par ligne ; toutes les lignes à la même taille, demande de Kevin), coupé entre les mots, suite alignée après « 2 x »
            $dec = str_repeat('  ', $b['retrait']);  // 2 caractères doubles = 4 normaux, comme les autres retraits
            $retrait = mb_strlen($dec) + (preg_match('/^\d+ x /', $b['t'], $m) ? mb_strlen($m[0]) : 0);
            foreach (couper_mots($dec . $b['t'], intdiv(EPSON_COLS, 2), $retrait) as $l)
                $x .= '<text align="left" dw="true" dh="true" em="true" reverse="false">' . x($l) . '&#10;</text>';
            $x .= '<text dw="false" dh="false" em="false"/>';
            continue;
        }
        if ($b['inverse'] && !$b['centre']) {  // titre « MENU DU MIDI » en blanc sur noir, aussi grand que les plats
            foreach (couper_mots(trim($b['t']), intdiv(EPSON_COLS, 2) - 2) as $l) $x .= '<text align="left" dw="true" dh="true" em="true" reverse="true">' . x(' ' . $l . ' ') . '</text><text reverse="false">&#10;</text>';
            $x .= '<text dw="false" dh="false" em="false"/>';
            continue;
        }
        $ligne = str_repeat('    ', $b['retrait']) . $b['t'];
        $x .= sprintf('<text align="%s" dw="%s" dh="%s" em="%s" reverse="%s">%s&#10;</text>',
            $b['centre'] ? 'center' : 'left', $b['taille'] === 3 ? 'true' : 'false', $b['taille'] >= 2 ? 'true' : 'false',
            $b['gras'] ? 'true' : 'false', $b['inverse'] ? 'true' : 'false', x($ligne));
    }
    return $x . '<feed line="3"/><cut type="feed"/></epos-print>';
}

/** Star : image PNG noir et blanc de 576 points de large (72 mm à 203 dpi, TSP143IV). */
function ticket_png(array $c, string $type, int $largeur = 576): string {
    $police = [false => __DIR__ . '/polices/DejaVuSans.ttf', true => __DIR__ . '/polices/DejaVuSans-Bold.ttf'];
    $tailles = [1 => 22, 2 => 30, 3 => 46];
    $marge = 8;
    // 1. Découpe en lignes qui tiennent dans la largeur.
    $rangs = [];
    foreach (ticket_blocs($c, $type) as $b) {
        if ($b['t'] === '---') { $rangs[] = ['trait' => true, 'h' => 22]; continue; }
        if ($b['t'] === '===') { $rangs[] = ['trait' => true, 'plein' => true, 'h' => 26]; continue; }
        $pt = !empty($b['enorme']) ? 140 : (!empty($b['plat']) ? 30 : (!empty($b['boisson']) ? 26 : (!empty($b['badge']) ? BADGE_PT : $tailles[$b['taille']]))); $f = $police[$b['gras']];
        $dispo = $largeur - 2 * $marge - $b['retrait'] * 36;
        if (!empty($b['badge'])) {  // nom du client aussi grand que le badge : à côté s'il tient, sinon en dessous
            unset($b['droite']);
            $bd = imagettfbbox(BADGE_PT, 0, $police[true], $b['badge']); $bt = imagettfbbox($pt, 0, $f, $b['t']);
            if ($bt[2] - $bt[0] > $dispo - ($bd[2] - $bd[0]) - 34) {
                $rangs[] = ['l' => '', 'pt' => $pt, 'f' => $f, 'h' => (int)round((BADGE_PT + 4) * 1.55) + 8] + $b;
                unset($b['badge']);
            }
        }
        if (!empty($b['droite'])) { $bd = imagettfbbox($tailles[1], 0, $police[false], $b['droite']); $dispo -= ($bd[2] - $bd[0]) + 16; }
        $decoupe = function (int $dispo) use ($b, &$pt, $f) {
            $mots = preg_split('/ (?=\S)/u', $b['t']); $ligne = ''; $lignes = [];
            foreach ($mots as $m) {
                // mot plus large que la ligne (ex. « JEAN-CHRISTOPHE ») : coupé en morceaux qui tiennent
                while (mb_strlen($m) > 1 && ($bm = imagettfbbox($pt, 0, $f, $m))[2] - $bm[0] > $dispo) {
                    $k = mb_strlen($m) - 1;
                    while ($k > 1 && ($bk = imagettfbbox($pt, 0, $f, mb_substr($m, 0, $k)))[2] - $bk[0] > $dispo) $k--;
                    if ($ligne !== '') { $lignes[] = $ligne; $ligne = ''; }
                    $lignes[] = mb_substr($m, 0, $k); $m = mb_substr($m, $k);
                }
                $essai = $ligne === '' ? $m : $ligne . ' ' . $m;
                $bb = imagettfbbox($pt, 0, $f, $essai);
                if ($ligne !== '' && $bb[2] - $bb[0] > $dispo) { $lignes[] = $ligne; $ligne = $m; } else $ligne = $essai;
            }
            $lignes[] = $ligne;
            return $lignes;
        };
        $lignes = $decoupe($dispo);
        $bb = imagettfbbox($pt, 0, $f, $lignes[0]);
        $seule = null;  // le texte de droite ne tient pas à côté (nom long) : il passe sur sa propre ligne, calé à droite
        if (!empty($b['droite']) && (count($lignes) > 1 || $bb[2] - $bb[0] > $dispo)) {
            $seule = $b['droite']; unset($b['droite']);
            $lignes = $decoupe($dispo + ($bd0 = imagettfbbox($tailles[1], 0, $police[false], $seule))[2] - $bd0[0] + 16);
        }
        foreach ($lignes as $n => $l) $rangs[] = ($n ? array_diff_key($b, ['droite' => 1]) : $b) + ['l' => $l, 'pt' => $pt, 'f' => $f, 'h' => (int)round((!$n && !empty($b['badge']) ? max($pt, BADGE_PT + 4) : $pt) * 1.55)];
        if ($seule !== null) $rangs[] = ['l' => '', 'droite' => $seule, 'pt' => $tailles[1], 'f' => $police[false], 'h' => 30, 'centre' => false, 'retrait' => 0, 'inverse' => false];
    }
    // 2. Dessin.
    $hauteur = array_sum(array_column($rangs, 'h')) + 40;
    $im = imagecreate($largeur, $hauteur);
    $blanc = imagecolorallocate($im, 255, 255, 255);
    $noir = imagecolorallocate($im, 0, 0, 0);
    $y = 10;
    foreach ($rangs as $r) {
        if (!empty($r['trait'])) {
            if (!empty($r['plein'])) imagefilledrectangle($im, $marge, $y + 10, $largeur - $marge, $y + 15, $noir);
            else for ($xx = $marge; $xx < $largeur - $marge; $xx += 12) imagefilledrectangle($im, $xx, $y + 10, $xx + 6, $y + 11, $noir);
            $y += $r['h']; continue;
        }
        $bb = imagettfbbox($r['pt'], 0, $r['f'], $r['l']);
        $w = $bb[2] - $bb[0];
        $x = $r['centre'] ? (int)(($largeur - $w) / 2) : $marge + $r['retrait'] * 36;
        $base = $y + (int)round((!empty($r['badge']) ? max($r['pt'], BADGE_PT + 4) : $r['pt']) * 1.2);
        if (!empty($r['badge'])) {  // « UBER » / « Emporter » en grand, blanc sur noir, puis le texte
            $bd = imagettfbbox(BADGE_PT, 0, $police[true], $r['badge']); $wb = $bd[2] - $bd[0];
            imagefilledrectangle($im, $x, $base - BADGE_PT - 9, $x + $wb + 20, $base + 9, $noir);
            imagettftext($im, BADGE_PT, 0, $x + 10, $base, $blanc, $police[true], $r['badge']);
            $x += $wb + 34;
        }
        if (!empty($r['apres'])) {
            $bd = imagettfbbox($r['pt'], 0, $r['f'], $r['apres']); $xa = $x + $w + 24;
            imagefilledrectangle($im, $xa, $base - $r['pt'] - 7, $xa + $bd[2] - $bd[0] + 20, $base + 7, $noir);
            imagettftext($im, $r['pt'], 0, $xa + 10, $base, $blanc, $r['f'], $r['apres']);
        }
        $encre = $noir;
        if ($r['inverse']) { imagefilledrectangle($im, $x - 10, $y + 2, $x + $w + 10, $y + $r['h'] - 2, $noir); $encre = $blanc; }
        imagettftext($im, $r['pt'], 0, $x, $base, $encre, $r['f'], $r['l']);
        if (!empty($r['droite'])) {
            $bd = imagettfbbox($tailles[1], 0, $police[false], $r['droite']);
            imagettftext($im, $tailles[1], 0, $largeur - $marge - ($bd[2] - $bd[0]), $base, $noir, $police[false], $r['droite']);
        }
        $y += $r['h'];
    }
    ob_start();
    imagepng($im, null, 9);
    imagedestroy($im);
    return (string)ob_get_clean();
}

/* ---------- File d'attente des tickets (commune aux imprimantes Epson et Star) ---------- */

/** La commande d'un ticket ; pour un cadeau de la roue (sans commande), ce qu'il faut pour l'imprimer et l'afficher. */
function commande_du_ticket(array $t): ?array {
    if ($t['type'] === 'test') return ['suite' => 0];
    if ($t['type'] !== 'cadeau') return commande((int)$t['commande_id']);
    $blocs = json_decode((string)$t['contenu'], true);
    return is_array($blocs) ? ['suite' => 0, 'blocs' => $blocs, 'table_nom' => 'Cadeau de la roue', 'mode' => 'cadeau', 'canal' => '', 'serveur' => ''] : null;
}

/** Ticket cuisine d'un cadeau de la roue : hors commandes, donc ni tables, ni archives, ni statistiques. Renvoie son id. */
function ticket_cadeau(array $blocs, bool $reimpression = false): int {
    if ($reimpression && trim($blocs[0]['t'] ?? '') !== 'RÉIMPRESSION') array_unshift($blocs, ['t' => ' RÉIMPRESSION ', 'taille' => 1, 'gras' => true, 'centre' => true, 'inverse' => true, 'retrait' => 0]);
    db()->prepare('INSERT INTO tickets (commande_id, type, cree, etat, contenu) VALUES (0, "cadeau", ?, ?, ?)')
        ->execute([time(), impression_reelle() ? 'attente' : 'fictif', json_encode($blocs, JSON_UNESCAPED_UNICODE)]);
    return (int)db()->lastInsertId();
}

/** Prend jusqu'à $max tickets à imprimer et les marque « envoyé ». */
function prendre_tickets(int $max): array {
    $pdo = db();
    $pdo->beginTransaction();
    // Imprimante éteinte longtemps : on ne sort pas d'un coup les vieux tickets en cuisine.
    $pdo->prepare('UPDATE tickets SET etat = "expire" WHERE etat IN ("attente", "envoye") AND cree < ?')->execute([time() - 1800]);
    $st = $pdo->prepare('SELECT * FROM tickets WHERE etat = "attente" OR (etat = "envoye" AND envoye < ?) ORDER BY id LIMIT ' . (int)$max);
    $st->execute([time() - RENVOI_SECONDES]);
    $tickets = [];
    foreach ($st->fetchAll() as $t) {
        $c = commande_du_ticket($t);
        if (!$c) { $pdo->prepare('UPDATE tickets SET etat = "erreur", erreur = "commande introuvable" WHERE id = ?')->execute([$t['id']]); continue; }
        $pdo->prepare('UPDATE tickets SET etat = "envoye", envoye = ? WHERE id = ?')->execute([time(), $t['id']]);
        if (empty($t['contenu']) && $t['type'] !== 'test')
            $pdo->prepare('UPDATE tickets SET contenu = ? WHERE id = ?')->execute([json_encode(ticket_blocs($c, $t['type']), JSON_UNESCAPED_UNICODE), $t['id']]);
        $tickets[] = ['ticket' => $t, 'commande' => $c];
    }
    $pdo->commit();
    return $tickets;
}

/** Ticket cuisine d'une commande : à imprimer si l'imprimante est activée, sinon « fictif » (gardé pour l'historique, jamais imprimé). */
/** Vrai si les tickets partent vraiment à l'imprimante (imprimante activée et mode test coupé). */
function impression_reelle(): bool { return reglage('imprimante_active') === '1' && reglage('mode_test') !== '1'; }

function ticket_a_imprimer(int $id): void {
    if (impression_reelle()) {
        db()->prepare('INSERT INTO tickets (commande_id, type, cree) VALUES (?, "commande", ?)')->execute([$id, time()]);
        return;
    }
    $c = commande($id);
    db()->prepare('INSERT INTO tickets (commande_id, type, cree, etat, contenu) VALUES (?, "commande", ?, "fictif", ?)')
        ->execute([$id, time(), $c ? json_encode(ticket_blocs($c, 'commande'), JSON_UNESCAPED_UNICODE) : null]);
}

/** Tickets cuisine du jour (les plus récents d'abord), avec leur contenu tel qu'imprimé. */
function tickets_du_jour(?array $ids = null): array {
    $filtre = '';
    if ($ids !== null) {  // fiche d'une table : seulement ses commandes
        $ids = array_slice(array_values(array_unique(array_map('intval', $ids))), 0, 100);
        if (!$ids) return [];
        $filtre = ' AND t.commande_id IN (' . implode(',', $ids) . ')';
    }
    $st = db()->prepare('SELECT t.id, t.commande_id, t.type, t.cree, t.etat, t.fini, t.erreur, t.contenu FROM tickets t WHERE t.cree >= ? AND t.type != "test"' . $filtre . ' ORDER BY t.id DESC LIMIT 150');
    $st->execute([strtotime('today')]);
    $res = [];
    foreach ($st->fetchAll() as $t) {
        $c = commande_du_ticket($t);
        if (!$c) continue;
        $blocs = $t['contenu'] ? json_decode($t['contenu'], true) : null;
        $res[] = ['id' => (int)$t['id'], 'commande' => (int)$t['commande_id'], 'type' => $t['type'], 'heure' => date('H:i', (int)$t['cree']),
                  'etat' => $t['etat'], 'erreur' => (string)$t['erreur'], 'imprime_a' => $t['fini'] ? date('H:i', (int)$t['fini']) : '',
                  'table' => $c['table_nom'], 'mode' => $c['mode'], 'canal' => $c['canal'], 'serveur' => $c['serveur'],
                  'copie' => is_array($blocs), 'blocs' => is_array($blocs) ? $blocs : ticket_blocs($c, $t['type']), 't' => (int)$t['cree']];
    }
    // Commandes cuisine du jour sans aucun ticket (imprimante pas encore installée) : ticket fictif, tel qu'il serait imprimé.
    $avec = array_flip(array_column($res, 'commande'));
    $st = db()->prepare('SELECT id FROM commandes WHERE jour = ? AND cuisine = 1 AND etat != "annulee"' . str_replace('t.commande_id', 'id', $filtre) . ' ORDER BY id DESC LIMIT 150');
    $st->execute([date('Y-m-d')]);
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $cid) {
        if (isset($avec[(int)$cid]) || !($c = commande((int)$cid))) continue;
        $res[] = ['id' => 0, 'commande' => (int)$cid, 'type' => 'commande', 'heure' => $c['heure'], 'etat' => 'fictif', 'erreur' => '', 'imprime_a' => '',
                  'table' => $c['table_nom'], 'mode' => $c['mode'], 'canal' => $c['canal'], 'serveur' => $c['serveur'],
                  'copie' => false, 'blocs' => ticket_blocs($c, 'commande'), 't' => (int)$c['cree']];
    }
    usort($res, function ($a, $b) { return [$b['t'], $b['id']] <=> [$a['t'], $a['id']]; });
    return $res;
}

function ticket_par_id(int $id): ?array {
    $st = db()->prepare('SELECT * FROM tickets WHERE id = ?');
    $st->execute([$id]);
    $t = $st->fetch();
    if (!$t) return null;
    $c = commande_du_ticket($t);
    return $c ? ['ticket' => $t, 'commande' => $c] : null;
}

function marquer_ticket(int $id, bool $ok, ?string $erreur = null): void {
    db()->prepare('UPDATE tickets SET etat = ?, fini = ?, erreur = ? WHERE id = ?')
        ->execute([$ok ? 'imprime' : 'erreur', time(), $ok ? null : ($erreur ?: 'erreur'), $id]);
}

function imprimante_autorisee(string $cle): bool {
    $attendu = reglage('imprimante_id');
    return est_installe() && $attendu !== null && $cle !== '' && hash_equals($attendu, $cle);
}

/* ---------- Roue des avis Google (page /jeu) ---------- */
/* Le tirage se fait ici, sur le serveur : le client ne peut ni choisir son lot ni inventer un code.
   Les lots et leurs pourcentages se règlent dans l'appli (onglet 🎁) ; sinon, ceux-ci par défaut. */

/** [nom sur le ticket, précision, texte sur la roue (ligne 1), ligne 2, pourcentage] */
const ROUE_LOTS = [
    ['4 Nems offerts', 'Au porc ou aux légumes (prochaine visite)', '4 Nems', 'offerts', 30],
    ['Perles de coco ou Café/Thé', 'Offert tout de suite ou prochaine visite', 'Perles coco', 'ou café / thé', 25],
    ['1 Boisson offerte', 'Soda, jus exotique ou bière asiatique', '1 Boisson', 'offerte', 20],
    ['4 Ha kao vapeur offerts', 'Bouchées crevettes (prochaine visite)', '4 Ha kao', 'vapeur', 12],
    ['-15 % sur votre commande', 'À emporter en direct dès 20 € d\'achat', '-15 %', 'à emporter', 10],
    ['JACKPOT : 1 Bo Bun ou Pho', 'Offert dès 20 € d\'achat', 'JACKPOT', 'Bo Bun / Pho', 3],
];
const ROUE_MIN_LOTS = 2;
const ROUE_MAX_LOTS = 10;
const ROUE_JOURS = 30;           // validité d'un gain
const ROUE_TOUR_DEFAUT = 1797614100;  // 18/12/2026 18h15 : remise à zéro demandée par Kevin, chaque téléphone peut rejouer une fois
const ROUE_MAX_PAR_IP = 15;      // tirages par adresse internet et par 24 h (Wi-Fi du restaurant partagé)

function roue_db(): PDO {
    static $ok = false;
    $pdo = db();
    if (!$ok) {
        $pdo->exec('CREATE TABLE IF NOT EXISTS roue (
            code TEXT PRIMARY KEY, lot INTEGER, cree INTEGER, appareil TEXT, ip TEXT,
            utilise INTEGER DEFAULT 0, valide_par TEXT DEFAULT "")');
        $pdo->exec('CREATE INDEX IF NOT EXISTS roue_appareil ON roue (appareil)');
        // Le nom du lot est gardé avec le ticket : il reste juste même si la roue change ensuite.
        $cols = array_column($pdo->query('PRAGMA table_info(roue)')->fetchAll(), 'name');
        if (!in_array('nom', $cols, true)) {
            $pdo->exec('ALTER TABLE roue ADD COLUMN nom TEXT DEFAULT ""');
            $pdo->exec('ALTER TABLE roue ADD COLUMN detail TEXT DEFAULT ""');
            $maj = $pdo->prepare('UPDATE roue SET nom = ?, detail = ? WHERE lot = ? AND nom = ""');
            foreach (ROUE_LOTS as $i => $l) $maj->execute([$l[0], $l[1], $i]);
        }
        // Validé depuis l'accueil de l'appli : sur place / à emporter, nom facultatif, ticket cuisine.
        if (!in_array('remis_mode', $cols, true)) {
            $pdo->exec('ALTER TABLE roue ADD COLUMN remis_mode TEXT DEFAULT ""');
            $pdo->exec('ALTER TABLE roue ADD COLUMN remis_nom TEXT DEFAULT ""');
            $pdo->exec('ALTER TABLE roue ADD COLUMN remis_ticket INTEGER DEFAULT 0');
        }
        $ok = true;
    }
    return $pdo;
}

/** Les lots de la roue, dans l'ordre où ils sont dessinés. */
function roue_lots(): array {
    $l = json_decode((string)reglage('roue_lots', ''), true);
    if (is_array($l) && count($l) >= ROUE_MIN_LOTS) {
        return array_map(function ($x) { foreach (['nom', 'roue2', 'roue1'] as $k) if (isset($x[$k])) $x[$k] = nom_actuel((string)$x[$k]); return $x; }, $l);
    }
    if (ETAB !== 'pau' && ($l = roue_lots_de_pau())) {  // premier lancement : on part des lots de Pau, ensuite chacun les siens
        set_reglage('roue_lots', json_encode($l, JSON_UNESCAPED_UNICODE));
        return $l;
    }
    return array_map(function ($x) { return ['nom' => $x[0], 'detail' => $x[1], 'roue1' => $x[2], 'roue2' => $x[3], 'pct' => $x[4]]; }, ROUE_LOTS);
}

/** Lots réglés à Pau (lecture seule), ou [] s'il n'y en a pas. */
function roue_lots_de_pau(): array {
    $f = data_dir() . '/commandes.sqlite';
    if (!is_file($f)) return [];
    try {
        $pdo = new PDO('sqlite:' . $f);
        $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $pdo->exec('PRAGMA busy_timeout = 5000');
        $l = json_decode((string)$pdo->query("SELECT valeur FROM reglages WHERE cle = 'roue_lots'")->fetchColumn(), true);
    } catch (PDOException $e) { return []; }
    return is_array($l) && count($l) >= ROUE_MIN_LOTS ? $l : [];
}

/** Enregistre les lots réglés dans l'appli (2 à 10 lots, total 100 %). */
function roue_set_lots(array $brut): array {
    $lots = [];
    foreach ($brut as $b) {
        if (!is_array($b)) continue;
        $nom = texte_court((string)($b['nom'] ?? ''), 60);
        if ($nom === '') throw new InvalidArgumentException('Chaque lot doit avoir un nom.');
        $pct = round((float)str_replace(',', '.', (string)($b['pct'] ?? '0')), 1);
        if ($pct <= 0) throw new InvalidArgumentException('« ' . $nom . ' » : le pourcentage doit être supérieur à 0.');
        $r1 = texte_court((string)($b['roue1'] ?? ''), 16);
        $lots[] = ['nom' => $nom, 'detail' => texte_court((string)($b['detail'] ?? ''), 90),
                   'roue1' => $r1 !== '' ? $r1 : mb_substr($nom, 0, 16), 'roue2' => texte_court((string)($b['roue2'] ?? ''), 18), 'pct' => $pct];
    }
    if (count($lots) < ROUE_MIN_LOTS || count($lots) > ROUE_MAX_LOTS) throw new InvalidArgumentException('La roue doit avoir entre ' . ROUE_MIN_LOTS . ' et ' . ROUE_MAX_LOTS . ' lots.');
    $total = array_sum(array_column($lots, 'pct'));
    if (abs($total - 100) > 0.05) throw new InvalidArgumentException('Le total fait ' . str_replace('.', ',', (string)round($total, 1)) . ' % : il doit faire exactement 100 %.');
    set_reglage('roue_lots', json_encode($lots, JSON_UNESCAPED_UNICODE));
    return $lots;
}

/** Ce que voit le client : les lots sans les pourcentages. */
function roue_lots_publics(): array {
    $lots = roue_lots();
    $pcts = array_column($lots, 'pct');
    $min = min($pcts);  // le lot le plus rare (s'il est seul à ce niveau) est dessiné en or, comme un jackpot
    $rare = count($lots) >= 3 && count(array_keys($pcts, $min)) === 1;
    return array_map(function ($l) use ($min, $rare) {
        return ['nom' => $l['nom'], 'detail' => $l['detail'], 'roue1' => $l['roue1'], 'roue2' => $l['roue2'], 'rare' => $rare && $l['pct'] == $min];
    }, $lots);
}

function roue_formater(array $r): array {
    $cree = (int)$r['cree']; $utilise = (int)$r['utilise'];
    $expire = $cree + ROUE_JOURS * 86400;
    $lot = (int)$r['lot'];
    return [
        'code' => $r['code'], 'lot' => $lot, 'nom' => (string)($r['nom'] ?? '') !== '' ? nom_actuel((string)$r['nom']) : (ROUE_LOTS[$lot][0] ?? '?'),
        'detail' => (string)($r['detail'] ?? ''),
        'cree' => $cree, 'expire' => $expire, 'utilise' => $utilise, 'valide_par' => (string)$r['valide_par'],
        'statut' => $utilise ? 'utilise' : (time() > $expire ? 'expire' : 'valide'),
    ];
}

function roue_code_valide($code): string {
    $c = strtoupper(trim((string)$code));
    return preg_match('/^' . ROUE_PREFIXE . '\d{4,5}$/', $c) ? $c : '';
}

/** Pour l'appli seulement : avec le nom du client et sur place / à emporter (roue.php est ouvert à tous, il ne doit pas les donner). */
function roue_formater_appli(array $r): array {
    return roue_formater($r) + ['remis_mode' => (string)$r['remis_mode'], 'remis_nom' => (string)$r['remis_nom']];
}

function roue_ticket($code): ?array {
    $code = roue_code_valide($code);
    if ($code === '') return null;
    $st = roue_db()->prepare('SELECT * FROM roue WHERE code = ?');
    $st->execute([$code]);
    $r = $st->fetch();
    return $r ? roue_formater($r) : null;
}

/** Un tour de roue : un seul par téléphone (identifiant gardé dans le navigateur), quelques-uns par réseau. */
function roue_tirer(string $appareil): array {
    if (!preg_match('/^[a-f0-9]{16,64}$/', $appareil)) throw new InvalidArgumentException('Rechargez la page puis réessayez.');
    $pdo = roue_db();
    $tour = roue_tour();
    $st = $pdo->prepare('SELECT * FROM roue WHERE appareil = ? AND cree >= ? ORDER BY cree DESC LIMIT 1');
    $st->execute([$appareil, $tour]);
    if ($r = $st->fetch()) return roue_formater($r);
    $st = $pdo->prepare('SELECT COUNT(*) FROM roue WHERE ip = ? AND cree > ?');
    $st->execute([ip(), max(time() - 86400, $tour - 1)]);
    if ((int)$st->fetchColumn() >= ROUE_MAX_PAR_IP) throw new InvalidArgumentException('Trop de participations depuis ce réseau aujourd\'hui. Demandez au restaurant.');
    $lots = roue_lots();
    $poids = array_map(function ($l) { return (int)round((float)$l['pct'] * 10); }, $lots);  // au dixième de pourcent
    $x = random_int(1, max(1, array_sum($poids)));
    $lot = 0;
    foreach ($poids as $i => $w) { $x -= $w; if ($x <= 0) { $lot = $i; break; } }
    $existe = $pdo->prepare('SELECT 1 FROM roue WHERE code = ?');
    $n = (int)$pdo->query('SELECT COUNT(*) FROM roue')->fetchColumn();
    for ($essai = 0; ; $essai++) {  // code libre : 4 chiffres, 5 quand les codes à 4 chiffres se font rares
        $code = $n < 6000 && $essai < 50 ? ROUE_PREFIXE . random_int(1000, 9999) : ROUE_PREFIXE . random_int(10000, 99999);
        $existe->execute([$code]);
        if (!$existe->fetchColumn()) break;
    }
    $pdo->prepare('INSERT INTO roue (code, lot, cree, appareil, ip, nom, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
        ->execute([$code, $lot, time(), $appareil, ip(), $lots[$lot]['nom'], $lots[$lot]['detail']]);
    return roue_ticket($code);
}

/** Début de la manche en cours : un téléphone qui a joué avant peut rejouer une fois (bouton de l'onglet 🎁). */
function roue_tour(): int {
    return max(ROUE_TOUR_DEFAUT, (int)reglage('roue_tour', '0'));
}

/** Le restaurant remet le lot : le ticket passe « utilisé » (une seule fois). */
function roue_valider($code, string $par, string $mode = '', string $nom = '', string $serveur = ''): array {
    $t = roue_ticket($code);
    if (!$t) throw new InvalidArgumentException('Code inconnu : ce ticket n\'a pas été tiré sur notre roue.');
    if ($t['statut'] === 'utilise') throw new InvalidArgumentException('Déjà utilisé le ' . date('d/m/Y à H\hi', $t['utilise']) . '.');
    if ($t['statut'] === 'expire') throw new InvalidArgumentException('Ticket expiré depuis le ' . date('d/m/Y', $t['expire']) . '.');
    $nom = $mode !== '' ? texte_court($nom, 20) : '';
    $st = roue_db()->prepare('UPDATE roue SET utilise = ?, valide_par = ?, remis_mode = ?, remis_nom = ?, remis_ticket = 0 WHERE code = ? AND utilise = 0');
    $st->execute([time(), $par, $mode, $nom, $t['code']]);
    if (!$st->rowCount()) throw new InvalidArgumentException('Déjà utilisé.');  // validé au même instant sur un autre téléphone : un seul ticket
    if ($mode !== '') {  // depuis l'appli de Pau : ticket « CADEAU » en cuisine (demande de Kevin)
        $id = ticket_cadeau(ticket_blocs(['mode' => $mode, 'client' => $nom, 'heure' => date('H\hi'), 'serveur' => texte_court($serveur, 20), 'code' => $t['code'], 'lot' => $t['nom']], 'cadeau'));
        roue_db()->prepare('UPDATE roue SET remis_ticket = ? WHERE code = ?')->execute([$id, $t['code']]);
    }
    return roue_ticket($t['code']);
}

/** Validation faite par erreur : le ticket redevient « à remettre » (ou « expiré » si sa date est passée). Demande de Kevin. */
function roue_annuler($code): array {
    $t = roue_ticket($code);
    if (!$t) throw new InvalidArgumentException('Code inconnu.');
    if ($t['statut'] !== 'utilise') throw new InvalidArgumentException('Ce ticket n\'est pas validé.');
    // Ticket cuisine pas encore pris par l'imprimante : il ne sortira pas.
    roue_db()->prepare('DELETE FROM tickets WHERE type = "cadeau" AND etat IN ("attente", "fictif") AND id = (SELECT remis_ticket FROM roue WHERE code = ?)')->execute([$t['code']]);
    roue_db()->prepare('UPDATE roue SET utilise = 0, valide_par = \'\', remis_mode = \'\', remis_nom = \'\', remis_ticket = 0 WHERE code = ?')->execute([$t['code']]);
    return roue_ticket($t['code']);
}

/** Refuse l'action si le code PIN du personnel n'est pas le bon. */
function roue_exiger_pin(string $pin): void {
    if (reglage('roue_pin') === null) throw new InvalidArgumentException('Choisissez d\'abord le code PIN du personnel dans Réglages.');
    if (trop_d_essais()) throw new InvalidArgumentException('Trop d\'essais. Réessayez dans 15 minutes.');
    if (!roue_pin_ok($pin)) throw new InvalidArgumentException('Code PIN incorrect.');
}

/** Remise à zéro : chaque téléphone peut rejouer une fois. Code PIN exigé pour éviter les erreurs. Demande de Kevin. */
function roue_nouveau_tour(string $pin): void {
    roue_exiger_pin($pin);
    set_reglage('roue_tour', (string)time());
}

/** Supprime définitivement un ticket (essai, erreur) : code PIN du personnel exigé. Demande de Kevin. */
function roue_supprimer($code, string $pin): void {
    roue_exiger_pin($pin);
    $t = roue_ticket($code);
    if (!$t) throw new InvalidArgumentException('Ce ticket n\'existe plus.');
    roue_db()->prepare('DELETE FROM roue WHERE code = ?')->execute([$t['code']]);
}

/** Liste pour l'appli : les 200 derniers tickets (ou ceux qui correspondent au code cherché), les totaux et les lots. */
function roue_liste(string $q = ''): array {
    $pdo = roue_db();
    $q = preg_replace('/\D/', '', $q) ?? '';
    if ($q !== '') {
        $st = $pdo->prepare('SELECT * FROM roue WHERE code LIKE ? ORDER BY cree DESC LIMIT 200');
        $st->execute(['%' . $q . '%']);
    } else $st = $pdo->query('SELECT * FROM roue ORDER BY cree DESC LIMIT 200');
    $tickets = array_map('roue_formater_appli', $st->fetchAll());
    $stats = ['total' => 0, 'utilises' => 0, 'aujourdhui' => 0, 'parlot' => []];
    $minuit = strtotime('today');
    foreach ($pdo->query('SELECT lot, nom, cree, utilise FROM roue')->fetchAll() as $r) {
        $stats['total']++;
        if ((int)$r['utilise']) $stats['utilises']++;
        if ((int)$r['cree'] >= $minuit) $stats['aujourdhui']++;
        $nom = (string)$r['nom'] !== '' ? nom_actuel((string)$r['nom']) : (ROUE_LOTS[(int)$r['lot']][0] ?? '?');
        $stats['parlot'][$nom] = ($stats['parlot'][$nom] ?? 0) + 1;
    }
    arsort($stats['parlot']);
    return ['tickets' => $tickets, 'stats' => $stats, 'lots' => roue_lots(), 'pin' => reglage('roue_pin') !== null, 'tour' => roue_tour(),
            'min' => ROUE_MIN_LOTS, 'max' => ROUE_MAX_LOTS];
}

/** Remise à zéro des statistiques, protégée par un code (choisi à la première remise à zéro).
 *  Les commandes et archives ne sont pas effacées : les statistiques comptent seulement à partir de maintenant. */
/** Code de sécurité (statistiques, suppression d'archives) : choisi à la première utilisation, stocké haché. Exception si faux. */
function code_securite(string $pin): void {
    if (!preg_match('/^\d{4,8}$/', $pin)) throw new InvalidArgumentException('Le code doit faire 4 à 8 chiffres.');
    if (trop_d_essais()) throw new InvalidArgumentException('Trop d\'essais, réessayez dans quelques minutes.');
    $h = reglage('stats_pin');
    if ($h === null) {
        set_reglage('stats_pin', password_hash($pin, PASSWORD_DEFAULT));
    } elseif (!password_verify($pin, $h)) {
        db()->prepare('INSERT INTO essais (ip, t) VALUES (?, ?)')->execute([ip(), time()]);
        usleep(400000);
        throw new InvalidArgumentException('Code incorrect.');
    }
}
function stats_remise_a_zero(string $pin): array {
    code_securite($pin);
    set_reglage('stats_depuis', (string)time());
    return ['ok' => true, 'depuis' => time()];
}

/** Annule une table en cours (erreur, test, clients partis) : tous ses envois du service sont effacés pour de bon, avec leurs tickets. Ni archives ni statistiques (demande de Kevin). */
function annuler_table(string $pin, string $table): array {
    $ids = array_map(function ($c) { return (int)$c['id']; }, commandes_table($table));
    if (!$ids) throw new InvalidArgumentException('Aucune commande en cours pour cette table.');
    return supprimer_archives($pin, $ids, '');
}

/** Supprime définitivement des commandes archivées (par ids) ou toute une journée, avec leurs tickets. Code de sécurité exigé. */
function supprimer_archives(string $pin, array $ids, string $jour, bool $tout = false): array {
    code_securite($pin);
    $pdo = db();
    if ($tout) {  // toutes les archives, sauf les tables et commandes à emporter encore en cours aujourd'hui
        $st = $pdo->prepare('SELECT id FROM commandes WHERE NOT (jour = ? AND ((mode != "emporter" AND liberee = 0 AND etat != "annulee") OR (mode = "emporter" AND etat IN ("en_cours", "prete"))))');
        $st->execute([date('Y-m-d')]);
        $ids = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
    } elseif ($jour !== '') {
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $jour)) throw new InvalidArgumentException('Jour invalide.');
        $st = $pdo->prepare('SELECT id FROM commandes WHERE jour = ?'); $st->execute([$jour]);
        $ids = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
    } else {
        $ids = array_slice(array_values(array_unique(array_filter(array_map('intval', $ids)))), 0, 500);
    }
    if (!$ids) throw new InvalidArgumentException('Rien à supprimer.');
    $in = implode(',', $ids);
    $pdo->beginTransaction();
    $pdo->exec('DELETE FROM tickets WHERE commande_id IN (' . $in . ')');
    $n = $pdo->exec('DELETE FROM commandes WHERE id IN (' . $in . ')');
    $pdo->commit();
    return ['ok' => true, 'supprimees' => (int)$n];
}

/** Code PIN que le personnel tape sur le téléphone du client pour valider un gain. */
function roue_pin_ok(string $pin): bool {
    if (trop_d_essais()) return false;
    $h = reglage('roue_pin');
    if ($h && password_verify($pin, $h)) return true;
    db()->prepare('INSERT INTO essais (ip, t) VALUES (?, ?)')->execute([ip(), time()]);
    usleep(400000);
    return false;
}

function json_sortie($data, int $code = 200): void {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}
