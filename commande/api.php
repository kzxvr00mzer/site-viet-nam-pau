<?php
// API JSON de l'appli (réservée aux téléphones/tablettes connectés avec le mot de passe).
declare(strict_types=1);
require __DIR__ . '/lib.php';
en_tetes_prives();

if (($_SERVER['HTTP_X_REQUESTED_WITH'] ?? '') !== 'vnp') json_sortie(['erreur' => 'Requête refusée.'], 400);
if (!est_connecte()) json_sortie(['erreur' => 'Session expirée, reconnectez-vous.', 'deconnecte' => true], 401);

$action = (string)($_GET['a'] ?? '');
$d = json_decode((string)file_get_contents('php://input'), true) ?: [];

function cmd_id(array $d): int {
    $id = (int)($d['id'] ?? 0);
    if (!commande($id)) json_sortie(['erreur' => 'Commande introuvable.'], 404);
    return $id;
}

try {
    switch ($action) {
        case 'carte':
            json_sortie(carte() + ['tables' => NB_TABLES]);
        case 'carte_modif':  // Réglages : gérer la carte (sur place, à emporter, Uber Eats)
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_sortie(['erreur' => 'POST attendu.'], 405);
            modifier_carte($d);
            json_sortie(['ok' => true]);
        case 'commander':
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_sortie(['erreur' => 'POST attendu.'], 405);
            json_sortie(['commande' => creer_commande($d)]);
        case 'etat':
            $cmds = commandes_du_jour();
            $imp = etat_imprimante();
            $imp['active'] = reglage('imprimante_active') === '1';
            $imp['test'] = reglage('mode_test') === '1';
            json_sortie(['commandes' => $cmds, 'imprimante' => $imp, 'epuises' => epuises(), 'carte_v' => substr(md5((string)reglage('carte_perso', '') . (string)reglage('plats_memo', '') . filemtime(__DIR__ . '/menu.json') . filemtime(__DIR__ . '/lib.php')), 0, 8), 'serveur' => serveur_appareil(), 'maintenant' => time()]);
        case 'serveur':  // prénom du serveur de ce téléphone, gardé en mémoire
            json_sortie(['serveur' => serveur_appareil((string)($d['serveur'] ?? ''))]);
        case 'statut':  // en_cours | prete | servie | annulee
            $etat = (string)($d['etat'] ?? '');
            if (!in_array($etat, ['en_cours', 'prete', 'servie', 'annulee'], true)) json_sortie(['erreur' => 'État inconnu.'], 400);
            changer_etat(cmd_id($d), $etat);
            json_sortie(['ok' => true]);
        case 'table':   // toute la commande d'une table (ajouts compris) depuis son installation
            json_sortie(['commandes' => commandes_table(texte_court((string)($d['table'] ?? ''), 20))]);
        case 'fait':    // cuisine : un plat coché comme fait
            json_sortie(['commande' => basculer_fait(cmd_id($d), (int)($d['i'] ?? -1))]);
        case 'retirer_ligne':  // serveur : article retiré (reste visible, barré)
            json_sortie(['commande' => retirer_ligne(cmd_id($d), (int)($d['i'] ?? -1), (string)($d['serveur'] ?? ''), !empty($d['annuler']))]);
        case 'epuise':
            json_sortie(['epuises' => set_epuise(array_slice((array)($d['ids'] ?? []), 0, 20), !empty($d['epuise']))]);
        case 'deplacer':
            deplacer_table(texte_court((string)($d['de'] ?? ''), 20), texte_court((string)($d['vers'] ?? ''), 20));
            json_sortie(['ok' => true]);
        case 'envoyer_suite':
            json_sortie(['commande' => envoyer_suite(texte_court((string)($d['table'] ?? ''), 20), (string)($d['serveur'] ?? ''))]);
        case 'dessert':
            $id = cmd_id($d); $i = (int)($d['i'] ?? -1);
            // Téléphone resté sur l'ancienne version de l'appli : action « dessert », une ligne à la fois (sans « choix » : le même dessert pour tous ses menus).
            $choix = isset($d['choix']) ? array_slice(array_values((array)$d['choix']), 0, 99)
                : [['k' => $d['k'] ?? -1, 'libre' => $d['libre'] ?? '', 'supps' => $d['supps'] ?? [], 'qte' => commande($id)['lignes'][$i]['qte'] ?? 1]];
            $suite = choisir_desserts([['id' => $id, 'i' => $i, 'choix' => $choix]], (string)($d['serveur'] ?? ''));
            json_sortie(['commande' => commande($suite ?: $id)]);
        case 'desserts':  // desserts des menus d'une table, choisis en fin de repas (un par menu)
            json_sortie(['cuisine' => choisir_desserts(array_slice((array)($d['demandes'] ?? []), 0, 40), (string)($d['serveur'] ?? '')) > 0]);
        case 'liberer':
            liberer_table(texte_court((string)($d['table'] ?? ''), 20));
            json_sortie(['ok' => true]);
        case 'annuler_table':  // table effacée sans passer par les archives, code de sécurité demandé
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_sortie(['erreur' => 'POST attendu.'], 405);
            json_sortie(annuler_table((string)($d['pin'] ?? ''), texte_court((string)($d['table'] ?? ''), 20)));
        case 'jours':
            json_sortie(['jours' => jours_archives()]);
        case 'archive':
            json_sortie(['commandes' => commandes_jour((string)($d['jour'] ?? ''))]);
        case 'supprimer_archives':  // commandes archivées ou journée entière, code de sécurité demandé
            json_sortie(supprimer_archives((string)($d['pin'] ?? ''), (array)($d['ids'] ?? []), (string)($d['jour'] ?? ''), !empty($d['tout'])));
        case 'stats_raz':     // remise à zéro des statistiques (code demandé)
            json_sortie(stats_remise_a_zero((string)($d['pin'] ?? '')));
        case 'stats':
            json_sortie(stats_plats((string)($d['du'] ?? ''), (string)($d['au'] ?? '')));
        case 'clients':
            json_sortie(['commandes' => commandes_client((string)($d['q'] ?? ''))]);
        case 'ticket':  // aperçu du ticket cuisine, tel que l'imprimante l'imprimerait
            json_sortie(['blocs' => ticket_blocs(commande(cmd_id($d)), 'commande')]);
        case 'ticket_apercu':  // mode test : ticket de la commande en cours, rien n'est envoyé ni enregistré
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_sortie(['erreur' => 'POST attendu.'], 405);
            json_sortie(['blocs' => apercu_commande($d)]);
        case 'tickets_jour':  // tickets envoyés à l'imprimante de la cuisine aujourd'hui
            json_sortie(['tickets' => tickets_du_jour(isset($d['ids']) ? (array)$d['ids'] : null)]);
        case 'reimprimer':
            $cr = commande(cmd_id($d));
            if ($cr && (int)$cr['cuisine'] === 0) json_sortie(['erreur' => 'Boissons uniquement : rien à imprimer en cuisine.'], 400);
            if (!impression_reelle()) json_sortie(['ok' => true, 'virtuel' => true]);  // mode test ou imprimante coupée : rien n'est imprimé
            db()->prepare('INSERT INTO tickets (commande_id, type, cree) VALUES (?, "reimpression", ?)')->execute([cmd_id($d), time()]);
            json_sortie(['ok' => true]);
        case 'papier_remis':  // rouleau changé : efface l'alerte et ressort les tickets ratés
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_sortie(['erreur' => 'POST attendu.'], 405);
            json_sortie(['relances' => papier_remis()]);
        case 'reglages':
            $base = (https() ? 'https://' : 'http://') . ($_SERVER['HTTP_HOST'] ?? 'viet-nam-pau.fr') . chemin_appli();
            json_sortie([
                'imprimante_url' => $base . 'imprimante.php',
                'star_url' => $base . 'star.php?cle=' . reglage('imprimante_id'),
                'modele' => 'epson',  // Kevin a pris une Epson TM-m30III : choix Star retiré de l'appli
                'imprimante_id' => reglage('imprimante_id'),
                'imprimante_active' => reglage('imprimante_active') === '1',
                'sans_accents' => reglage('ticket_sans_accents') === '1',
                'mode_test' => reglage('mode_test') === '1',
                'imprimante' => etat_imprimante(),
                'roue_pin' => reglage('roue_pin') !== null,
                'donnees' => basename(data_dir()) === 'data' ? 'dans le site (commande/data)' : 'hors du site (' . basename(data_dir()) . ')',
            ]);
        case 'option':
            $cle = (string)($d['cle'] ?? '');
            if ($cle === 'imprimante_modele') {
                set_reglage($cle, ($d['valeur'] ?? '') === 'star' ? 'star' : 'epson');
                json_sortie(['ok' => true]);
            }
            if (!in_array($cle, ['imprimante_active', 'ticket_sans_accents', 'mode_test'], true)) json_sortie(['erreur' => 'Option inconnue.'], 400);
            set_reglage($cle, !empty($d['valeur']) ? '1' : '0');
            json_sortie(['ok' => true]);
        case 'test':
            db()->prepare('INSERT INTO tickets (commande_id, type, cree) VALUES (0, "test", ?)')->execute([time()]);
            json_sortie(['ok' => true]);
        case 'mot_de_passe':
            $ancien = (string)($d['ancien'] ?? ''); $nouveau = (string)($d['nouveau'] ?? '');
            if (!password_verify($ancien, (string)reglage('mot_de_passe'))) json_sortie(['erreur' => 'Mot de passe actuel incorrect.'], 400);
            if (mb_strlen($nouveau) < 8) json_sortie(['erreur' => 'Le nouveau mot de passe doit faire au moins 8 caractères.'], 400);
            set_reglage('mot_de_passe', password_hash($nouveau, PASSWORD_DEFAULT));
            deconnecter(true);
            json_sortie(['ok' => true, 'deconnecte' => true]);
        case 'roue':          // gains de la roue des avis : liste, recherche, totaux
            json_sortie(roue_liste((string)($d['q'] ?? '')));
        case 'roue_lots':     // nouveaux lots et pourcentages de la roue
            json_sortie(['lots' => roue_set_lots(array_values((array)($d['lots'] ?? [])))]);
        case 'roue_nouveau_tour':   // tout le monde peut rejouer une fois (les gains déjà tirés restent valables)
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_sortie(['erreur' => 'POST attendu.'], 405);
            roue_nouveau_tour((string)($d['pin'] ?? ''));
            json_sortie(['ok' => true, 'tour' => roue_tour()]);
        case 'roue_valider':
            $mode = (string)($d['mode'] ?? '');
            if (!in_array($mode, ['place', 'emporter'], true)) json_sortie(['erreur' => 'Choisissez « Sur place » ou « À emporter ».'], 400);
            json_sortie(['ticket' => roue_valider($d['code'] ?? '', 'appli', $mode, (string)($d['nom'] ?? ''), (string)($d['serveur'] ?? '')), 'virtuel' => !impression_reelle()]);
        case 'roue_ticket':   // un code tapé à l'accueil : quel cadeau, encore valable ?
            json_sortie(['ticket' => roue_ticket($d['code'] ?? '')]);
        case 'reimprimer_cadeau':
            $j = ticket_par_id((int)($d['id'] ?? 0));
            if (!$j || $j['ticket']['type'] !== 'cadeau') json_sortie(['erreur' => 'Ticket introuvable.'], 404);
            if (!impression_reelle()) json_sortie(['ok' => true, 'virtuel' => true]);
            ticket_cadeau($j['commande']['blocs'], true);
            json_sortie(['ok' => true]);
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
