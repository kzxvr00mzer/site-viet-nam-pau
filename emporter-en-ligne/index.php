<?php
// Le Vietnam Pau — commande à emporter en ligne : PROTOTYPE caché, mot de passe, paiement fictif.
declare(strict_types=1);
require __DIR__ . '/web.php';
en_tetes_prives();
header("Content-Security-Policy: default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; frame-ancestors 'none'");

$erreur = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST' && isset($_POST['mdp'])) {
    if (web_connecter((string)$_POST['mdp'])) { header('Location: ' . chemin_appli(), true, 303); exit; }
    $erreur = trop_d_essais() ? 'Trop d’essais, réessayez dans 15 minutes.' : 'Mot de passe incorrect.';
}
if (isset($_GET['sortir'])) {
    web_cookie('', time() - 3600);
    header('Location: ' . chemin_appli(), true, 303); exit;
}
$ok = web_connecte();
$v = (string)@filemtime(__DIR__ . '/app.js') . (string)@filemtime(__DIR__ . '/app.css');
?><!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<title>Commander à emporter · Le Vietnam Pau</title>
<meta name="theme-color" content="#1e0508">
<link rel="icon" href="/images/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;500;600;700&family=Fraunces:opsz,wght,SOFT@9..144,400..800,50..100&display=swap" rel="stylesheet">
<link rel="stylesheet" href="app.css?v=<?= htmlspecialchars($v) ?>">
</head>
<body class="<?= $ok ? 'appli' : 'porte' ?>">
<?php if (!$ok): ?>
<main class="connexion">
  <img src="/images/favicon.svg" alt="" width="72" height="72">
  <p class="sur-titre">Le Vietnam Pau</p>
  <h1>Commande en ligne</h1>
  <p class="discret">Espace de test privé. Entrez le mot de passe.</p>
  <form method="post" autocomplete="off">
    <input type="password" name="mdp" placeholder="Mot de passe" required autofocus aria-label="Mot de passe">
    <?php if ($erreur): ?><p class="erreur"><?= htmlspecialchars($erreur) ?></p><?php endif; ?>
    <button type="submit" class="btn principal">Entrer</button>
  </form>
</main>
<?php else: ?>
<div id="app"><p class="chargement">Chargement de la carte…</p></div>
<script src="app.js?v=<?= htmlspecialchars($v) ?>"></script>
<?php endif; ?>
</body>
</html>
