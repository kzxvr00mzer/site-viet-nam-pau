<?php
// Point d'accès des imprimantes Epson (fonction « Server Direct Print »).
// L'imprimante, branchée au réseau du restaurant, interroge cette adresse toutes les
// quelques secondes : on lui renvoie les tickets en attente, puis elle confirme l'impression.
// Elle s'identifie avec l'« ID » affiché dans les Réglages de l'appli.
declare(strict_types=1);
require __DIR__ . '/lib.php';
en_tetes_prives();

if (!imprimante_autorisee((string)($_POST['ID'] ?? ''))) { http_response_code(403); exit; }
set_reglage('imprimante_vue', (string)time());
set_reglage('imprimante_vue_modele', 'epson');
$type = (string)($_POST['ConnectionType'] ?? '');

if ($type === 'GetRequest') {
    $blocs = '';
    foreach (prendre_tickets(5) as $j) {
        $blocs .= '<ePOSPrint><Parameter><devid>local_printer</devid><timeout>10000</timeout>'
                . '<printjobid>t' . (int)$j['ticket']['id'] . '</printjobid></Parameter><PrintData>'
                . ticket_xml($j['commande'], $j['ticket']['type']) . '</PrintData></ePOSPrint>';
    }
    header('Content-Type: text/xml; charset=utf-8');
    if ($blocs !== '') echo '<?xml version="1.0" encoding="utf-8"?><PrintRequestInfo Version="2.00">' . $blocs . '</PrintRequestInfo>';
    exit;
}

if ($type === 'SetResponse') {
    $xml = (string)($_POST['ResponseFile'] ?? '');
    $prev = libxml_use_internal_errors(true);
    $doc = $xml !== '' ? simplexml_load_string($xml, 'SimpleXMLElement', LIBXML_NONET) : false;
    libxml_use_internal_errors($prev);
    if ($doc) {
        foreach ($doc->xpath('//*[local-name()="ePOSPrint"]') ?: [] as $bloc) {
            $job = (string)($bloc->xpath('.//*[local-name()="printjobid"]')[0] ?? '');
            $rep = $bloc->xpath('.//*[local-name()="response"]')[0] ?? null;
            if (!preg_match('/^t(\d+)$/', $job, $m) || !$rep) continue;
            $ok = in_array(strtolower((string)$rep['success']), ['true', '1'], true);
            marquer_ticket((int)$m[1], $ok, (string)$rep['code']);
            noter_papier((string)$rep['status'], (string)$rep['code'], $ok);
        }
    }
    header('Content-Type: text/plain');
    exit;
}
// « Status Notification » (facultatif) : l'imprimante envoie son état à intervalles réguliers, même sans ticket.
if ($type === 'SetStatus' || $type === 'Status') {
    $xml = (string)($_POST['Status'] ?? $_POST['ResponseFile'] ?? '');
    $prev = libxml_use_internal_errors(true);
    $doc = $xml !== '' ? simplexml_load_string($xml, 'SimpleXMLElement', LIBXML_NONET) : false;
    libxml_use_internal_errors($prev);
    foreach ($doc ? ($doc->xpath('//*[local-name()="printerstatus"]') ?: []) : [] as $p) {
        if (in_array((string)$p['devicename'], ['', 'local_printer'], true)) noter_papier((string)$p['asbstatus']);
    }
    header('Content-Type: text/xml; charset=utf-8');
    exit;
}
http_response_code(400);
