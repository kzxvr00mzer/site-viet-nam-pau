<?php
// Le Vietnam Lescar — gestion des gains de la roue (page des clients : /jeu-lescar).
declare(strict_types=1);
const ETAB = 'lescar';
require __DIR__ . '/../commande/lib.php';
en_tetes_prives();
header("Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");

$erreur = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $mdp = (string)($_POST['mdp'] ?? '');
    if (!est_installe()) {
        if (mb_strlen($mdp) < 8) $erreur = 'Choisissez un mot de passe d\'au moins 8 caractères.';
        elseif ($mdp !== (string)($_POST['mdp2'] ?? '')) $erreur = 'Les deux mots de passe ne sont pas identiques.';
        else { installer($mdp); connecter($mdp); header('Location: ' . chemin_appli()); exit; }
    } elseif (trop_d_essais()) {
        $erreur = 'Trop d\'essais. Réessayez dans 15 minutes.';
    } elseif (connecter($mdp)) {
        header('Location: ' . chemin_appli()); exit;
    } else {
        $erreur = 'Mot de passe incorrect.';
    }
}
$v = (string)filemtime(__DIR__ . '/app.js') . filemtime(__DIR__ . '/../commande/app.css');
$connecte = est_connecte();
?><!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#9e1b1b">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Cadeaux Lescar">
<link rel="manifest" href="manifest.json">
<link rel="icon" href="../images/favicon.svg">
<title>Cadeaux de la roue · Le Vietnam Lescar</title>
<link rel="stylesheet" href="../commande/app.css?v=<?= $v ?>">
</head>
<body>
<?php if (!$connecte): ?>
<main class="porte">
  <img src="../images/favicon.svg" alt="" width="64" height="64">
  <h1>Cadeaux de la roue<br><small>Le Vietnam Lescar</small></h1>
  <?php if (!est_installe()): ?>
    <p>Première ouverture : choisissez le mot de passe que l'équipe utilisera sur ses téléphones.</p>
  <?php endif; ?>
  <form method="post" autocomplete="on">
    <label>Mot de passe<input type="password" name="mdp" required autofocus autocomplete="<?= est_installe() ? 'current-password' : 'new-password' ?>"></label>
    <?php if (!est_installe()): ?>
      <label>Encore une fois<input type="password" name="mdp2" required autocomplete="new-password"></label>
    <?php endif; ?>
    <?php if ($erreur): ?><p class="erreur"><?= htmlspecialchars($erreur) ?></p><?php endif; ?>
    <button class="btn principal" type="submit"><?= est_installe() ? 'Entrer' : 'Créer le mot de passe' ?></button>
  </form>
</main>
<?php else: ?>
<div id="appli"></div>
<script src="app.js?v=<?= $v ?>"></script>
<?php endif; ?>
</body>
</html>
