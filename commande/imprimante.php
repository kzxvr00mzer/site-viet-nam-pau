<?php
// Point d'accès de l'imprimante Epson (fonction « Server Direct Print »).
// L'imprimante, branchée au Wi-Fi du restaurant, interroge cette adresse toutes les
// quelques secondes : on lui renvoie les tickets en attente, puis elle confirme l'impression.
// Elle s'identifie avec l'« ID » affiché dans les Réglages de l'appli.
declare(strict_types=1);
require __DIR__ . '/lib.php';
en_tetes_prives();

$id = (string)($_POST['ID'] ?? '');
$attendu = reglage('imprimante_id');
if (!est_installe() || $attendu === null || !hash_equals($attendu, $id)) {
    http_response_code(403);
    exit;
}
set_reglage('imprimante_vue', (string)time());
$type = (string)($_POST['ConnectionType'] ?? '');

if ($type === 'GetRequest') {
    $pdo = db();
    $pdo->beginTransaction();
    // Tickets trop vieux (imprimante éteinte longtemps) : on ne les sort pas d'un coup en cuisine.
    $pdo->prepare('UPDATE tickets SET etat = "expire" WHERE etat IN ("attente", "envoye") AND cree < ?')->execute([time() - 1800]);
    $st = $pdo->prepare('SELECT * FROM tickets WHERE etat = "attente" OR (etat = "envoye" AND envoye < ?) ORDER BY id LIMIT 5');
    $st->execute([time() - RENVOI_SECONDES]);
    $tickets = $st->fetchAll();
    $blocs = '';
    foreach ($tickets as $t) {
        $c = $t['type'] === 'test' ? ['suite' => 0] : commande((int)$t['commande_id']);
        if (!$c) { $pdo->prepare('UPDATE tickets SET etat = "erreur", erreur = "commande introuvable" WHERE id = ?')->execute([$t['id']]); continue; }
        $blocs .= '<ePOSPrint><Parameter><devid>local_printer</devid><timeout>10000</timeout>'
                . '<printjobid>t' . (int)$t['id'] . '</printjobid></Parameter><PrintData>'
                . ticket_xml($c, $t['type']) . '</PrintData></ePOSPrint>';
        $pdo->prepare('UPDATE tickets SET etat = "envoye", envoye = ? WHERE id = ?')->execute([time(), $t['id']]);
    }
    $pdo->commit();
    header('Content-Type: text/xml; charset=utf-8');
    if ($blocs !== '') echo '<?xml version="1.0" encoding="utf-8"?><PrintRequestInfo Version="2.00">' . $blocs . '</PrintRequestInfo>';
    exit;
}

if ($type === 'SetResponse') {
    $xml = (string)($_POST['ResponseFile'] ?? '');
    if ($xml !== '') {
        $prev = libxml_use_internal_errors(true);
        $doc = simplexml_load_string($xml, 'SimpleXMLElement', LIBXML_NONET);
        libxml_use_internal_errors($prev);
        if ($doc) {
            foreach ($doc->xpath('//*[local-name()="ePOSPrint"]') ?: [] as $bloc) {
                $job = (string)($bloc->xpath('.//*[local-name()="printjobid"]')[0] ?? '');
                $rep = $bloc->xpath('.//*[local-name()="response"]')[0] ?? null;
                if (!preg_match('/^t(\d+)$/', $job, $m) || !$rep) continue;
                $ok = strtolower((string)$rep['success']) === 'true';
                db()->prepare('UPDATE tickets SET etat = ?, fini = ?, erreur = ? WHERE id = ?')
                    ->execute([$ok ? 'imprime' : 'erreur', time(), $ok ? null : ((string)$rep['code'] ?: 'erreur'), (int)$m[1]]);
            }
        }
    }
    header('Content-Type: text/plain');
    exit;
}
http_response_code(400);
