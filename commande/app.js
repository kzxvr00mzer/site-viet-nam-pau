/* Le Vietnam Pau — appli de commandes vers la cuisine (téléphones des serveurs + tablette en cuisine). */
'use strict';

const $app = document.getElementById('appli');
const LS = {
  get(k, d) { try { const v = localStorage.getItem('vnp_' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('vnp_' + k, JSON.stringify(v)); } catch (e) { /* plein */ } },
};

const S = {
  vue: LS.get('vue', LS.get('mode_cuisine', false) ? 'cuisine' : 'nouvelle'),
  carte: null, tables: 20,
  brouillon: Object.assign({ mode: '', table: '', client: '', retrait: '', couverts: 0, lignes: [], note: '' }, LS.get('brouillon', {})),
  cat: null, feuille: null, recherche: '', focus: null, filtre: LS.get('filtre', ''),
  commandes: [], imprimante: null, connu: null, reglages: null, epuises: [], boite: LS.get('boite', []), horsLigne: false,
  envoi: false, terminees: false, toast: null, archives: { jours: null, jour: '', commandes: null, q: '', clients: null },
  roue: { q: '', data: null },
  gestion: { ouvert: false, carte: 'place', cats: [] },
  stats: { ouvert: false, periode: '7', du: '', au: '', service: '', mode: '', type: 'plat', data: null, charge: false },
};
if (S.brouillon.table && !S.brouillon.mode) S.brouillon.mode = 'place'; // brouillon de la version 1

/* ---------- utilitaires ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const euro = n => n == null ? '' : n.toFixed(2).replace('.', ',') + ' €';
const sauver = () => LS.set('brouillon', S.brouillon);
const nomTable = t => /^\d+$/.test(t) ? 'Table ' + t : t;

async function api(a, corps) {
  let r;
  try { r = await fetch('api.php?a=' + a, {
    method: corps ? 'POST' : 'GET', credentials: 'same-origin',
    headers: { 'X-Requested-With': 'vnp', 'Content-Type': 'application/json' },
    body: corps ? JSON.stringify(corps) : undefined,
  }); } catch (e) { const err = new Error('Pas de réseau.'); err.reseau = true; throw err; }
  let j = {};
  try { j = await r.json(); } catch (e) { throw new Error('Réponse illisible du serveur.'); }
  if (j.deconnecte) { location.reload(); const err = new Error('Déconnecté'); err.reseau = true; throw err; }
  if (!r.ok) throw new Error(j.erreur || 'Erreur ' + r.status);
  return j;
}

function toast(msg, type = '') {
  S.toast = { msg, type };
  rendreToast();
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { S.toast = null; rendreToast(); }, type === 'alerte' ? 8000 : 3000);
}

/* Son : un petit « ding » joué sans fichier (le navigateur exige un premier appui à l'écran). */
let audio = null;
function bip(fois = 2) {
  if (!LS.get('son', true)) return;
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    for (let i = 0; i < fois; i++) {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * 0.35;
      o.frequency.value = i % 2 ? 660 : 880; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.6, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.32);
    }
  } catch (e) { /* pas de son possible */ }
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
}
document.addEventListener('pointerdown', () => { if (!audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} } }, { once: true });

/* Garde l'écran allumé sur la tablette de la cuisine. */
let verrou = null;
async function ecranAllume() {
  if (!LS.get('mode_cuisine', false) || !('wakeLock' in navigator) || verrou) return;
  try { verrou = await navigator.wakeLock.request('screen'); verrou.addEventListener('release', () => { verrou = null; }); } catch (e) {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { ecranAllume(); rafraichir(); } });


/* ---------- rendu général ---------- */
function rendre() {
  const nbCuisine = S.commandes.filter(c => c.etat === 'en_cours' && pourCuisine(c)).length;
  const large = S.vue === 'nouvelle' && enCommande();
  const ancienne = $app.querySelector('.feuille'), defil = ancienne ? ancienne.scrollTop : 0;
  const lat = $app.querySelector('.panier-lateral'), defilLat = lat ? lat.scrollTop : 0;
  $app.innerHTML = `
    <header class="barre">
      <nav class="onglets">
        <button data-a="vue" data-v="nouvelle" class="${S.vue === 'nouvelle' ? 'actif' : ''}">Commande</button>
        ${ecranCuisine() ? `<button data-a="vue" data-v="cuisine" class="${S.vue === 'cuisine' ? 'actif' : ''}">Cuisine${nbCuisine ? ` <b class="pastille">${nbCuisine}</b>` : ''}</button>` : ''}
        <button data-a="vue" data-v="tables" class="${S.vue === 'tables' || (S.vue === 'cuisine' && !ecranCuisine()) ? 'actif' : ''}">Tables${nbTablesOuvertes() ? ` <b class="pastille">${nbTablesOuvertes()}</b>` : ''}</button>
        <button data-a="menu-plus" class="icone ${['roue', 'archives', 'reglages'].includes(S.vue) ? 'actif' : ''}" aria-label="Menu : cadeaux, archives, réglages">☰</button>
      </nav>
    </header>
    ${alerteImprimante()}${alerteBoite()}
    <main class="vue-${S.vue}${large ? ' caisse' : ''}">${({ nouvelle: vueNouvelle, cuisine: () => (ecranCuisine() ? vueCuisine() : vueTables()), tables: vueTables, archives: vueArchives, roue: vueRoue }[S.vue] || vueReglages)()}</main>
    ${large ? barrePanier() : ''}
    ${S.feuille ? feuille() : ''}
    <div id="toast"></div>`;
  rendreToast();
  const f = $app.querySelector('.feuille');
  if (f) { if (S.feuille.vu) { f.classList.add('sans-anim'); f.scrollTop = defil; } S.feuille.vu = true; }
  const l2 = $app.querySelector('.panier-lateral'); if (l2) l2.scrollTop = defilLat;
  if (large && S.cat) {
    const chip = $app.querySelector(`.cats [data-c="${S.cat}"]`);
    if (chip) chip.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  if (S.focus) { const el = $app.querySelector(S.focus); if (el) { el.focus(); const v = el.value; el.value = ''; el.value = v; } S.focus = null; }
}
function rendreToast() {
  const el = document.getElementById('toast');
  if (!el) return;
  el.className = S.toast ? 'toast visible ' + S.toast.type : 'toast';
  el.textContent = S.toast ? S.toast.msg : '';
}

function alerteBoite() {
  const n = S.boite.length;
  if (n) return `<p class="alerte reseau">📶 ${n} commande${n > 1 ? 's' : ''} en attente d'envoi : pas de réseau. Elle${n > 1 ? 's partiront' : ' partira'} toute${n > 1 ? 's' : ''} seule${n > 1 ? 's' : ''} dès le retour du réseau.</p>`;
  if (S.horsLigne) return `<p class="alerte reseau">📶 Pas de réseau : l'écran n'est plus mis à jour.</p>`;
  return '';
}

function alerteImprimante() {
  const i = S.imprimante;
  if (i && i.test) return `<button class="alerte alerte-test" data-a="menu-plus">🧪 Mode test : aucun ticket n'est imprimé, tickets virtuels seulement. <u>Désactiver</u></button>`;
  if (!i || !i.active) return '';
  const erreurs = S.commandes.filter(c => c.ticket && c.ticket.etat === 'erreur');
  if (i.jamais_vue) return `<p class="alerte">L'imprimante ne s'est encore jamais connectée. Voir Réglages ⚙.</p>`;
  const n = i.a_relancer || 0, tickets = n > 1 ? `les ${n} tickets non imprimés` : 'le ticket non imprimé';
  const bouton = (fait) => `<button class="btn petit" data-a="papier-remis">${fait}${n ? ` : ressortir ${tickets}` : ''}</button>`;
  if (i.papier === 'vide') return `<div class="alerte alerte-papier" role="alert"><b>🧻 Plus de papier dans l'imprimante !</b> Les tickets ne sortent plus en cuisine. ${bouton('Papier remis')}</div>`;
  if (i.papier === 'capot') return `<div class="alerte alerte-papier" role="alert"><b>🖨 Capot de l'imprimante ouvert !</b> Les tickets ne sortent plus en cuisine. ${bouton('Capot refermé')}</div>`;
  if (!i.en_ligne) return `<p class="alerte">Imprimante hors ligne : les tickets ne sortent pas. Vérifiez qu'elle est allumée et branchée${i.papier === 'bientot' ? ', et qu\'il reste du papier' : ''}.</p>`;
  if (erreurs.length) return `<p class="alerte">Ticket non imprimé (${esc(erreurs.map(nomCmd).join(', '))}). ${n ? `<button class="btn petit" data-a="papier-remis">Ressortir ${tickets}</button>` : 'Réimprimez depuis l\'onglet Tables, bouton 🧾 Tickets.'}</p>`;
  if (i.papier === 'bientot') return `<div class="alerte">🧻 Bientôt plus de papier dans l'imprimante : préparez un rouleau. ${bouton('Rouleau changé')}</div>`;
  return '';
}

/* ---------- prise de commande ---------- */
const NOTES_RAPIDES = ['Sans piment', 'Pimenté', 'Sans oignons', 'Sans coriandre', 'Sans cacahuètes', 'Sans gluten', 'Bien cuit', 'Sauce à part'];
const vide = () => ({ mode: '', canal: '', table: '', client: '', retrait: '', couverts: 0, lignes: [], note: '' });
const enCommande = () => S.carte && S.brouillon.mode && (S.brouillon.mode === 'emporter' || S.brouillon.table);
/* Carte du moment : jusqu'à 17 h, les formules du midi ; ensuite celles du soir, puis celles du midi
   avec la mention « Pas servi le soir » (toujours commandables, demande de Kevin). */
function carteActive() {
  const sv = new Date().getHours() < 17 ? 'midi' : 'soir';
  const cle = S.brouillon.mode === 'emporter' && S.brouillon.canal === 'uber' && S.carte.uber ? 'uber' : S.brouillon.mode;
  if (carteActive.memo && carteActive.memo.cle === cle && carteActive.memo.sv === sv) return carteActive.memo.carte;
  const brute = S.carte[cle];
  const carte = { nom: brute.nom, categories: brute.categories.map(c0 => {
    const c = Object.assign({}, c0, { plats: c0.plats.filter(p => !p.supprime) });  // supprimés dans Réglages
    // À emporter : tous les menus (midi et soir) à toute heure, pour commander à l'avance.
    if (S.brouillon.mode === 'emporter') return c;
    const plats = c.plats.filter(p => !p.service || p.service === sv);
    if (sv === 'soir') c.plats.filter(p => p.service === 'midi').forEach(p => plats.push(Object.assign({}, p, { pasServi: 'Pas servi le soir' })));
    const formules = c.plats.some(p => p.service);
    return Object.assign({}, c, { plats, nom: formules && sv === 'midi' ? c.nom + ' du midi' : c.nom });
  }).filter(c => c.plats.length) };
  carteActive.memo = { cle, sv, carte };
  return carte;
}
const nomCmd = c => c.mode === 'emporter' ? (c.canal === 'uber' ? 'Uber Eats · ' : c.canal === 'web' ? 'En ligne · ' : 'Emporter · ') + c.table_nom : nomTable(c.table_nom);
/* Étiquette d'une commande : sur place, à emporter (comptoir / téléphone) ou Uber Eats. */
const genre = o => o.mode !== 'emporter' ? 'place' : o.canal === 'uber' ? 'uber' : o.canal === 'web' ? 'web' : 'emporter';
const libGenre = o => ({ place: 'Sur place', emporter: 'À emporter', uber: 'Uber Eats', web: 'En ligne · payée' }[genre(o)]);
const etiquette = (o, court) => `<span class="etiquette ${genre(o)}">${court && genre(o) === 'emporter' ? 'Emporter' : libGenre(o)}</span>`;
function plat(id) {
  for (const c of carteActive().categories) for (const p of c.plats) if (p.id === id) return p;
  return null;
}
const estEpuise = id => S.epuises.includes(id);
function nbEpuises() {
  const noms = new Set();
  ['place', 'emporter', 'uber'].filter(m => S.carte[m]).forEach(m => S.carte[m].categories.forEach(c => c.plats.forEach(p => { if (estEpuise(p.id)) noms.add(p.nom); })));
  return noms.size;
}
/* Tous les plats des deux cartes portant ce nom (un plat épuisé l'est sur place comme à emporter). */
function idsMemeNom(nom) {
  const ids = [];
  ['place', 'emporter', 'uber'].filter(m => S.carte[m]).forEach(m => S.carte[m].categories.forEach(c => c.plats.forEach(p => { if (p.nom === nom) ids.push(p.id); })));
  return ids;
}

/* Uber Eats : nom demandé avant la carte. À emporter : nom demandé à la fin, au moment d'envoyer (demande de Kevin). */
const nomAuDebut = b => b.mode === 'emporter' && b.canal === 'uber';
const nomALaFin = b => b.mode === 'emporter' && b.canal !== 'uber';

function vueNouvelle() {
  if (!S.carte) return '<p class="vide">Chargement de la carte…</p>';
  const b = S.brouillon;
  if (!b.mode) {
    const enCours = S.commandes.filter(c => c.etat === 'en_cours' || c.etat === 'prete').length;
    return `<section class="accueil">
      <button class="grand-choix place" data-a="mode" data-m="place"><span class="ico">🍽</span><b>Sur place</b><small>Choisir la table</small></button>
      <button class="grand-choix emporter" data-a="mode" data-m="emporter"><span class="ico">🥡</span><b>À emporter</b><small>Carte à emporter</small></button>
      <button class="grand-choix uber" data-a="mode" data-m="uber"><span class="ico">🛵</span><b>Uber Eats</b><small>Carte à emporter</small></button>
      <button class="petit-choix" data-a="cadeau"><span class="ico">🎁</span>Cadeau de la roue</button>
      ${S.derniere ? `<button class="btn" data-a="apercu" data-id="${S.derniere}">🧾 Voir le ticket de la dernière commande</button>` : ''}
      ${enCours ? `<button class="btn lien" data-a="vue" data-v="tables">${enCours} commande${enCours > 1 ? 's' : ''} en cours en cuisine</button>` : ''}
    </section>`;
  }
  if (b.mode === 'place' && !b.table) {
    let boutons = '';
    const etats = etatsTables();
    for (let t = 1; t <= S.tables; t++) {
      const e = etats.get(String(t));
      boutons += `<button data-a="table" data-t="${t}" class="${e ? 'occupee ' + e.classe : ''}">${t}${e ? `<small>${e.attente ? '⏸ ' : ''}${e.min}′</small>` : ''}</button>`;
    }
    return `<section class="tables">
      <div class="titre-etape"><button class="retour" data-a="mode" data-m="" aria-label="Retour">‹</button><h2>Sur place · quelle table ?</h2></div>
      <div class="grille">${boutons}</div>
      <div class="autres"><button data-a="table" data-t="Comptoir">Comptoir</button><button data-a="table-libre">Autre…</button></div>
      <p class="legende"><span class="l-prep">en préparation</span><span class="l-prete">prête à servir</span><span class="l-servie">servie</span><span>′ = minutes depuis l'installation · ⏸ = suite en attente</span></p>
      <p class="aide">Une table colorée est déjà installée : la nouvelle commande s'ajoute à son addition (« SUITE »).</p></section>`;
  }
  if (nomAuDebut(b) && !b.clientOk) {
    return `<section class="tables">
      <div class="titre-etape"><button class="retour" data-a="mode" data-m="" aria-label="Retour">‹</button><h2>${libGenre(b)} · nom du client</h2></div>
      <input type="text" class="nom-client" data-champ="client" maxlength="20" value="${esc(b.client)}" placeholder="nom affiché sur Uber Eats" autocomplete="off" enterkeyhint="go">
      <button class="btn principal large" data-a="client-ok">Continuer</button>
      <p class="aide">Le nom est imprimé sur le ticket et sert à retrouver les commandes du client dans les archives 🗂.</p></section>`;
  }
  const cats = carteActive().categories;
  if (!S.cat || (S.cat !== '__recherche' && !cats.some(c => c.id === S.cat))) S.cat = cats[0].id;
  const qtes = {};
  b.lignes.forEach(l => { if (!l.part) qtes[l.id] = (qtes[l.id] || 0) + l.qte; });
  let plats;
  const q = S.recherche.trim().toLowerCase();
  if (q) {
    const norm = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const nq = norm(q);
    plats = [];
    cats.forEach(c => c.plats.forEach(p => { if (norm(p.nom + ' ' + (p.desc || '')).includes(nq)) plats.push(p); }));
  } else plats = (cats.find(c => c.id === S.cat) || cats[0]).plats;
  const tuiles = plats.map(p => `
      <div class="tuile ${qtes[p.id] ? 'choisie' : ''} ${estEpuise(p.id) || p.pause ? 'epuise' : ''}">
        <button class="tuile-btn" data-a="ajouter" data-id="${p.id}">
          ${p.pause ? '<span class="ruban pause">En pause</span>' : estEpuise(p.id) ? '<span class="ruban">Épuisé</span>' : p.pasServi ? `<span class="ruban info">${p.pasServi}</span>` : ''}
          <span class="nom">${esc(p.nom)}</span>
          ${p.desc ? `<span class="desc">${esc(p.desc)}</span>` : ''}
          <span class="prix">${p.prix != null ? euro(p.prix) : ''}${p.choix && p.choix.some(ch => ch.options.filter(o => !o.special).length > 1) ? ' <em>· au choix</em>' : ''}</span>
        </button>
        ${qtes[p.id] ? `<b class="badge">${qtes[p.id]}</b><button class="moins" data-a="retirer" data-id="${p.id}" aria-label="Retirer un">−</button>` : ''}
      </div>`).join('');
  return `
    <section class="entete-cmd">
      <button class="retour" data-a="changer" aria-label="Changer">‹</button>
      <div class="qui">
        ${etiquette(b)}
        <b>${b.mode === 'place' ? esc(nomTable(b.table)) : esc(b.client || (nomAuDebut(b) ? 'Client' : ''))}</b>
      </div>
      ${b.mode === 'place' ? rappelDessert(b.table) : ''}
      ${b.mode === 'place' ? `<div class="couverts" aria-label="Couverts"><button data-a="couverts" data-d="-1" aria-label="Moins">−</button><span><b>${b.couverts || '–'}</b> couv.</span><button data-a="couverts" data-d="1" aria-label="Plus">+</button></div>` : ''}
    </section>
    <div class="recherche"><input type="search" data-champ="recherche" placeholder="Rechercher un plat…" value="${esc(S.recherche)}" enterkeyhint="search"><button class="btn petit" data-a="voir-epuises" aria-label="Plats épuisés">⛔${S.epuises.length ? ' ' + nbEpuises() : ''}</button></div>
    <nav class="cats">${cats.map(c => `<button data-a="cat" data-c="${c.id}" class="${!q && c.id === S.cat ? 'actif' : ''}">${esc(c.nom)}</button>`).join('')}</nav>
    <div class="tuiles">${tuiles || '<p class="vide">Aucun plat trouvé.</p>'}
      ${q || plats.some(p => p.boisson) ? `<div class="tuile perso"><button class="tuile-btn" data-a="perso" data-boisson="1"><span class="nom">＋ Boisson personnalisée</span><span class="desc">Pas envoyée en cuisine</span></button></div>` : ''}
      <div class="tuile perso"><button class="tuile-btn" data-a="perso"><span class="nom">＋ Créer un plat</span><span class="desc">Demande spéciale du client</span></button></div>
    </div>
    ${panierLateral()}`;
}

function total() { return S.brouillon.lignes.reduce((s, l) => s + (l.prix || 0) * l.qte, 0); }
const nbArticles = () => S.brouillon.lignes.reduce((s, l) => s + l.qte, 0);

/* Téléphone : barre en bas. Grand écran : panier toujours visible à droite (comme une caisse). */
function barrePanier() {
  const n = nbArticles();
  if (!n || grandEcran.matches) return '';
  return `<footer class="panier"><button data-a="voir" class="btn principal large">Voir la commande · ${n} article${n > 1 ? 's' : ''} <span>${euro(total())}</span></button></footer>`;
}
const grandEcran = window.matchMedia('(min-width: 900px)');
grandEcran.addEventListener('change', () => { if (S.feuille && S.feuille.type === 'panier') S.feuille = null; rendre(); });
function panierLateral() {
  if (!grandEcran.matches) return '';
  return `<aside class="panier-lateral cmd-compact">${contenuPanier(false)}</aside>`;
}

/* Envoi par étapes : catégories servies après les entrées (proposées « à suivre »). */
const CATS_SUITE = ['mer', 'terre', 'accompagnements', 'desserts'];
function catDe(id) {
  for (const c of S.carte.place.categories) if (c.plats.some(p => p.id === id)) return c.id;
  return '';
}
/** Catégorie d'une ligne : les plats issus d'un menu suivent l'étape du menu (entrée, plat, dessert). */
const ETAPE_CAT = { 'Entrée': 'entrees', 'Plat': 'terre', 'Dessert': 'desserts' };
function catLigne(l) { return l.menu ? (ETAPE_CAT[l.etape] || 'terre') : catDe(l.id); }
function horsLigne(l) { return l.menu ? !!l.hc : horsCuisinePlat(plat(l.id)); }
/** Sur place, un menu est éclaté en une ligne par plat (même « groupe »), pour pouvoir envoyer chaque plat à son moment. */
function partsMenu(p) {
  const parts = [];
  p.choix.forEach((ch, i) => { if (parts.length && !ch.seul && ['Accompagnement', 'Garniture'].includes(ch.label)) parts[parts.length - 1].push(i); else parts.push([i]); });
  return parts;
}
/** Menus du midi pris avec « Choix plus tard » : desserts encore à demander pour une table. */
function dessertsADemander(table) {
  const r = [];
  S.commandes.filter(c => c.mode !== 'emporter' && c.table_nom === table && !c.liberee && c.etat !== 'annulee' && c.service === serviceActuel())
    .forEach(c => c.lignes.forEach((l, i) => { if (l.a_demander && !l.retire) r.push({ c, i, l }); }));
  r.sort((a, b) => a.c.id - b.c.id || a.i - b.i);  // même ordre que sur la carte de la table
  return r;
}
function rappelDessert(table) {
  const n = dessertsADemander(table).reduce((s, x) => s + x.l.qte, 0);
  return n ? `<button class="rappel-dessert" data-a="desserts-table" data-t="${esc(table)}">🍨 <b>${n} dessert${n > 1 ? 's' : ''} de menu à demander</b> au client · choisir</button>` : '';
}
/* Menus éclatés (demande de Kevin) : chaque menu forme un bloc, son entrée avec son plat et son accompagnement.
   Plusieurs menus du même nom à une table : « Menu enfant n° 1 », « n° 2 »… À l'écran seulement : le ticket cuisine n'a pas de numéros, il additionne les menus identiques (ticket_blocs() dans lib.php). */
const cleMenu = l => l.menu + '§' + (l.groupe || '');
/** Numéros de chaque menu : clé => [1] (ou [1, 2] pour un menu en 2 exemplaires dans le panier : sans numéro, le serveur en fait deux menus à l'envoi) ; « totaux » : nombre de menus de ce nom. */
function numerosMenus(cmds) {
  const parts = new Map(), nums = new Map(), totaux = {};
  [...cmds].sort((a, b) => a.id - b.id).forEach(c => c.lignes.forEach(l => {
    if (!l.menu) return;
    const k = cleMenu(l), x = parts.get(k) || { menu: l.menu, q: {} };
    x.q[l.part || 0] = (x.q[l.part || 0] || 0) + l.qte; parts.set(k, x);
  }));
  parts.forEach((x, k) => {
    const n = Math.max(...Object.values(x.q)), t = totaux[x.menu] || 0;
    nums.set(k, Array.from({ length: n }, (_, j) => t + j + 1)); totaux[x.menu] = t + n;
  });
  return { nums, totaux };
}
/** Commandes de la même table (même installation) que c. */
const cmdsSeance = c => c.mode === 'emporter' || !c.seance ? [c] : [c, ...S.commandes.filter(x => x.id !== c.id && x.mode !== 'emporter' && x.seance === c.seance && x.etat !== 'annulee')];
function nomMenuNums(menu, nums, N) { return menu + (nums.length === 1 && N.totaux[menu] > 1 ? ` n° ${nums[0]}` : ''); }
const nomMenu = (l, N) => l.menu ? nomMenuNums(l.menu, N.nums.get(cleMenu(l)) || [], N) : '';
/** « Entrée », « Plats » (menu 50) : le nom de l'étape, pas celui d'un plat ; il faut dire de quel menu il vient. Même règle dans lib.php. */
const nomGenerique = n => /^(entr[ée]e|plat|dessert|accompagnement|garniture)s?$/i.test((n || '').trim());
/** Regroupe les plats d'un même menu sous son nom. « items » : [{ l, html }], html sans le nom du menu.
    « seulSansTitre » : un menu qui n'a qu'un plat ici est affiché sans cadre ni nom, juste le plat. */
function blocsMenus(items, N, seulSansTitre = false) {
  const sortie = [], blocs = new Map();
  items.forEach(x => {
    if (!x.l.menu) { sortie.push(x); return; }
    const k = cleMenu(x.l);
    if (!blocs.has(k)) { blocs.set(k, { l: x.l, items: [] }); sortie.push(blocs.get(k)); }
    blocs.get(k).items.push(x);
  });
  return sortie.map(x => {
    if (!x.items) return x.html;
    if (seulSansTitre && x.items.length === 1 && !nomGenerique(x.l.nom)) return x.items[0].html;
    const n = (N.nums.get(cleMenu(x.l)) || []).length;
    return `<li class="bloc-menu"><b class="titre-menu">${n > 1 ? n + '× ' : ''}${esc(nomMenu(x.l, N))}</b><ul>${x.items.sort((a, b) => (a.l.part || 0) - (b.l.part || 0)).map(y => y.html).join('')}</ul></li>`;
  });
}
/** « menu » : nom du menu rappelé sous le plat ('' quand le plat est déjà dans le bloc de son menu). */
function libelleLigne(l, menu = l.menu) {
  if (l.retire) return `<s class="barre-retire"><b>${l.qte}×</b> ${esc(l.nom)}</s> <span class="tag-retire">${txtRetire(l)}</span>`;
  return `${l.suivre ? '<span class="tag-suivre">⏸ à suivre</span> ' : ''}<b>${l.qte}×</b> ${l.a_demander ? `<span class="tag-dessert">🍨 ${esc(l.nom)}</span>` : esc(l.nom)}${menu ? `<small class="menu-de">${esc(menu)}</small>` : ''}${l.options.length ? `<small>${esc(l.options.join(' · '))}</small>` : ''}${l.note ? `<small class="note">! ${esc(l.note)}</small>` : ''}`;
}

const hhmm = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const heureDans = min => hhmm(new Date(Date.now() + min * 60000));

/** « Envoyer en cuisine » et, en mode test seulement, l'aperçu du ticket à côté (demande de Kevin). */
function boutonsEnvoi(b) {
  const envoyer = `<button class="btn principal large envoyer" data-a="envoyer" ${S.envoi ? 'disabled' : ''}>${S.envoi ? 'Envoi…' : b.lignes.length && b.lignes.every(horsLigne) ? 'Enregistrer (pas en cuisine)' : 'Envoyer en cuisine'}</button>`;
  if (!(S.imprimante && S.imprimante.test)) return envoyer;
  return `<div class="envoi-test"><button class="btn large" data-a="apercu-panier" ${S.envoi ? 'disabled' : ''}>🧾 Aperçu du ticket</button>${envoyer}</div>`;
}

/** La commande en cours, telle qu'elle est envoyée au serveur. */
function corpsCommande(b) {
  return { mode: b.mode, canal: b.mode === 'emporter' ? b.canal || '' : '', table: b.mode === 'place' ? b.table : b.client.trim(), retrait: b.retrait, couverts: b.couverts, note: b.note, serveur: LS.get('serveur', ''),
    lignes: b.lignes.map(l => ({ id: l.id, nom: l.nom, detail: l.detail || '', prix: l.prix, qte: l.qte, choix: l.choix, libres: l.libres || [], supps: l.supps || [], parfums: l.parfums || [], note: l.note, suivre: b.mode === 'place' && !!l.suivre, ...(l.groupe ? { part: l.part, groupe: l.groupe } : {}) })) };
}

function contenuPanier(dansFeuille) {
  const b = S.brouillon;
  const titre = b.mode === 'place' ? `${esc(nomTable(b.table))}${b.couverts ? ` · ${b.couverts} couverts` : ''}` : libGenre(b);
  if (!b.lignes.length) return `<h3>${titre}</h3><p class="vide petit">Touchez un plat pour l'ajouter.</p>`;
  const uber = b.mode === 'emporter' && b.canal === 'uber';
  if (uber && !b.retrait) { b.retrait = heureDans(30); sauver(); }  // Uber Eats : 30 min après maintenant, réglable (demande de Kevin)
  // Heure précise (demande de Kevin) : même réglage pour l'à emporter et Uber Eats : −5 / heure modifiable à la minute / +5
  const reglageHeure = `<div class="heure-retrait">
          <button class="pas" data-a="retrait-pas" data-d="-5" aria-label="5 minutes plus tôt">−5<small>min</small></button>
          <input type="time" data-champ="retrait" value="${esc(b.retrait)}" aria-label="Heure de retrait">
          <button class="pas" data-a="retrait-pas" data-d="5" aria-label="5 minutes plus tard">+5<small>min</small></button>
        </div>
        <div class="puces dans">${[15, 30, 45].map(m => `<button class="puce ${b.retrait === heureDans(m) ? 'active' : ''}" data-a="retrait" data-h="${heureDans(m)}">dans ${m} min</button>`).join('')}</div>`;
  return `<h3>${titre}</h3>
    ${b.mode === 'place' ? zonesPanier() : `<ul class="lignes">${b.lignes.map((l, i) => lignePanier(l, i, false)).join('')}</ul>`}
    ${b.mode === 'emporter' ? `
      ${uber ? `<label class="champ">Nom du client (obligatoire)<input type="text" maxlength="20" data-champ="client" value="${esc(b.client)}" placeholder="nom affiché sur Uber Eats" autocomplete="off"></label>
      <div class="champ"><span>Heure de retrait</span>
        ${reglageHeure}
      </div>` : `<div class="champ"><span>Retrait</span><div class="puces">
        <button class="puce ${!b.retrait ? 'active' : ''}" data-a="retrait" data-h="">Dès que prêt</button>
        <button class="puce ${b.retrait ? 'active' : ''}" data-a="retrait" data-h="${b.retrait || heureDans(30)}">À une heure précise</button>
      </div>${b.retrait ? reglageHeure : ''}</div>`}` : ''}
    <label class="champ">Note pour la cuisine<input type="text" maxlength="200" data-champ="note-cmd" value="${esc(b.note)}" placeholder="allergie, enfant, servir les entrées d'abord…"></label>
    <p class="total">Total indicatif <b>${euro(total())}</b></p>
    ${boutonsEnvoi(b)}
    <button class="btn lien" data-a="vider">Vider la commande</button>`;
}

/** Lignes du même article que l : un menu éclaté compte tous ses plats. */
const blocLigne = l => l.groupe ? S.brouillon.lignes.filter(x => x.groupe === l.groupe) : [l];
/** Deux articles se rassemblent s'ils ont les mêmes choix, la même remarque et sont du même côté de la barre « À envoyer après ». */
const signLigne = x => [x.id, x.nom, x.detail || '', x.prix, x.choix, x.libres || [], x.options, x.note, !!x.suivre, x.menu || '', x.part || 0];
const signature = l => JSON.stringify(blocLigne(l).sort((a, b) => (a.part || 0) - (b.part || 0))
  .map(signLigne));
/** Articles identiques à l, dans l'ordre du panier (un seul représentant par menu). */
const identiques = l => { const s = signature(l); return S.brouillon.lignes.filter(x => !x.part && signature(x) === s); };
function boutonRassembler(l, i) {
  if (l.part) return '';
  const m = identiques(l);
  return m.length > 1 && m[0] === l ? `<button class="diviser" data-a="lrassembler" data-i="${i}">Rassembler les ${m.reduce((s, x) => s + x.qte, 0)}</button>` : '';
}

/** Une ligne du panier. Sur place, la poignée ⠿ permet de la glisser au-dessus ou en dessous de la barre. */
function lignePanier(l, i, deplacable, menu) {
  return `<li class="${l.suivre ? 'suivre' : ''} ${horsLigne(l) ? 'hors' : ''}" data-ligne="${i}">
      ${deplacable && !l.a_demander ? `<span class="poignee" data-poignee="${i}" aria-hidden="true">⠿</span>` : ''}
      <div class="ligne-txt"><button class="lib" data-a="lnote" data-i="${i}">${libelleLigne(l, menu)}</button>${l.qte > 1 && !l.part ? `<button class="diviser" data-a="ldiviser" data-i="${i}">Diviser en ${l.qte}</button>` : ''}${boutonRassembler(l, i)}</div>
      <span class="actions">${deplacable && !l.a_demander ? `<button data-a="lsuivre" data-i="${i}" class="fleche" aria-label="${l.suivre ? 'Remonter : envoyer tout de suite' : 'Descendre : envoyer après'}">${l.suivre ? '↑' : '↓'}</button>` : ''}<button data-a="lqte" data-i="${i}" data-d="-1" aria-label="Moins">−</button><button data-a="lqte" data-i="${i}" data-d="1" aria-label="Plus">+</button></span>
    </li>`;
}

/** Sur place : au-dessus de la barre, envoyé tout de suite ; en dessous, gardé jusqu'à « Envoyer la suite ». */
function zonesPanier() {
  const b = S.brouillon;
  const haut = [], bas = [], boissons = [], aDemander = [];
  // Les boissons (et ce qui est servi en salle) se rangent juste au-dessus de la barre, sauf si le serveur les a déplacées.
  // Les desserts « plus tard » vont tout en bas (demande de Kevin) : rien à envoyer tant qu'ils ne sont pas choisis.
  const table = S.commandes.filter(c => c.mode !== 'emporter' && c.table_nom === b.table && !c.liberee && c.etat !== 'annulee' && c.service === serviceActuel());
  const N = numerosMenus([...table, { id: Infinity, lignes: b.lignes }]);  // à la suite des menus déjà commandés par la table
  b.lignes.forEach((l, i) => {
    if (l.a_demander) aDemander.push(lignePanier(l, i, true, nomMenu(l, N)));
    else if (!l.suivre && horsLigne(l) && !l.bouge) boissons.push(lignePanier(l, i, true, nomMenu(l, N)));
    else (l.suivre ? bas : haut).push({ l, html: lignePanier(l, i, true, '') });
  });
  const auto = !bas.length && b.lignes.some(l => CATS_SUITE.includes(catLigne(l))) && b.lignes.some(l => { const c = catLigne(l); return c && !CATS_SUITE.includes(c) && !horsLigne(l); });
  // Sous « À envoyer après » : le nom du menu seulement s'il y a plusieurs plats à garder ensemble, comme plat + accompagnement (demande de Kevin).
  return `<p class="zone-titre">🔥 Envoyé tout de suite</p>
    <ul class="lignes zone" data-zone="haut">${blocsMenus(haut, N).concat(boissons).join('') || '<li class="zone-vide">Aucun plat : tout est à envoyer après.</li>'}</ul>
    <div class="barre-suite" data-zone-barre>
      <span>⏸ À envoyer après</span>
      ${auto ? '<button class="btn petit" data-a="etapes" data-v="1">Plats et desserts en dessous</button>' : bas.length ? '<button class="btn petit" data-a="etapes" data-v="0">Tout remonter</button>' : ''}
    </div>
    <ul class="lignes zone zone-bas" data-zone="bas">${blocsMenus(bas, N, true).join('') || '<li class="zone-vide">Glissez ici (⠿ ou ↓) les plats à envoyer plus tard.</li>'}</ul>
    ${bas.length ? '<p class="aide">Ils partiront en cuisine avec « 🔥 Envoyer la suite » dans l\'onglet Tables.</p>' : ''}
    ${aDemander.length ? `<p class="zone-titre zone-desserts">🍨 Desserts à demander plus tard</p><ul class="lignes">${aDemander.join('')}</ul>` : ''}`;
}

/* Glisser-déposer des lignes du panier (doigt ou souris), sans bibliothèque. */
let glisse = null;
$app.addEventListener('pointerdown', e => {
  const h = e.target.closest('[data-poignee]');
  if (!h) return;
  e.preventDefault();
  const li = h.closest('li'), r = li.getBoundingClientRect();
  const fantome = li.cloneNode(true);
  fantome.classList.add('fantome');
  Object.assign(fantome.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px' });
  document.body.appendChild(fantome);
  li.classList.add('en-glisse');
  glisse = { i: +h.dataset.poignee, dy: e.clientY - r.top, fantome, li };
  S.drag = true;
  try { h.setPointerCapture(e.pointerId); } catch (err) { /* ancien navigateur */ }
});
document.addEventListener('pointermove', e => {
  if (!glisse) return;
  e.preventDefault();
  glisse.fantome.style.top = (e.clientY - glisse.dy) + 'px';
  const barre = $app.querySelector('[data-zone-barre]');
  if (barre) barre.classList.toggle('vise', e.clientY > barre.getBoundingClientRect().top + barre.offsetHeight / 2);
  const conteneur = glisse.li.closest('.feuille, .panier-lateral');  // défilement auto près des bords
  if (conteneur) { const c = conteneur.getBoundingClientRect(); if (e.clientY < c.top + 40) conteneur.scrollTop -= 12; else if (e.clientY > c.bottom - 40) conteneur.scrollTop += 12; }
}, { passive: false });
function finGlisse(e) {
  if (!glisse) return;
  const g = glisse; glisse = null; S.drag = false;
  g.fantome.remove();
  const barre = $app.querySelector('[data-zone-barre]');
  const lignes = S.brouillon.lignes, l = lignes[g.i];
  if (barre && l && e.type === 'pointerup') {
    const r = barre.getBoundingClientRect();
    l.suivre = e.clientY > r.top + r.height / 2; l.bouge = true;
    // place dans la zone : avant la ligne visée sous le doigt
    const cibles = [...$app.querySelectorAll(`[data-zone="${l.suivre ? 'bas' : 'haut'}"] li[data-ligne]`)].filter(x => +x.dataset.ligne !== g.i);
    const avant = cibles.find(x => { const rr = x.getBoundingClientRect(); return e.clientY < rr.top + rr.height / 2; });
    const objAvant = avant ? lignes[+avant.dataset.ligne] : null;
    const objDernier = !avant && cibles.length ? lignes[+cibles[cibles.length - 1].dataset.ligne] : null;
    lignes.splice(g.i, 1);
    const k = objAvant ? lignes.indexOf(objAvant) : objDernier ? lignes.indexOf(objDernier) + 1 : lignes.length;
    lignes.splice(k, 0, l);
    sauver();
    if (navigator.vibrate) navigator.vibrate(10);
  }
  rendre();
}
document.addEventListener('pointerup', finGlisse);
document.addEventListener('pointercancel', finGlisse);

function puces(note) {
  const actives = (note || '').split(',').map(s => s.trim());
  return `<div class="puces">${NOTES_RAPIDES.map(n => `<button class="puce ${actives.includes(n) ? 'active' : ''}" data-a="puce" data-n="${esc(n)}">${esc(n)}</button>`).join('')}</div>`;
}
function qteGrande(q) {
  return `<div class="qte-grande"><button data-a="fqte" data-d="-1" aria-label="Moins">−</button><b>${q}</b><button data-a="fqte" data-d="1" aria-label="Plus">+</button></div>`;
}

/** Emoji devant un dessert ou un parfum (demande de Kevin) : seulement sur les boutons de l'appli, jamais dans la commande ni sur le ticket. */
const EMOJIS_DESSERT = [[/menthe/i, '🌿'], [/rhum|raisin/i, '🍇'], [/profiterole/i, '🧁'], [/chocolat/i, '🍫'], [/caf[ée]/i, '☕'], [/^thé/i, '🍵'], [/caramel/i, '🍮'], [/vanille/i, '🌼'], [/mangue/i, '🥭'],
  [/passion/i, '🟣'], [/fraise/i, '🍓'], [/citron/i, '🍋'], [/perles? de coco/i, '⚪'], [/coco$/i, '🥥'], [/banane/i, '🍌'], [/glace|mochi/i, '🍨']];
function emojiDessert(n) {
  const e = /bananes? /i.test(n) ? [0, '🍌'] : EMOJIS_DESSERT.find(x => x[0].test(n));
  return e ? e[1] + ' ' : '';
}
/** Ordre des boutons : les choix, puis « Choix plus tard », puis les choix à taper. */
const rangChoix = o => o.libre ? 2 : o.plus_tard ? 1 : 0;

/** « Glace 2 boules » dans un menu : le parfum de chaque boule (demande de Kevin), parmi ceux de la « Coupe de glace 2 boules » de la carte. */
function champBoules(o, parfums, m) {
  if (!o || !o.boules) return '';
  const dm = m === undefined ? '' : ` data-m="${m}"`;
  return Array.from({ length: o.boules }, (_, b) => {
    const pris = (parfums || [])[b] || '', autre = pris && !o.parfums.includes(pris);
    return `<fieldset><legend>Boule ${b + 1} · parfum</legend><div class="choix-grille">
        ${o.parfums.map(n => `<button class="choix ${pris === n ? 'actif' : ''}" data-a="boule" data-b="${b}" data-n="${esc(n)}"${dm}>${emojiDessert(n)}${esc(n)}</button>`).join('')}
        <button class="choix libre ${autre ? 'actif' : ''}" data-a="boule" data-b="${b}"${dm}>✎ ${autre ? esc(pris) : 'Autre parfum'}</button></div></fieldset>`;
  }).join('');
}
/** Numéro de la première boule sans parfum (0 : tout est choisi). */
const bouleSansParfum = (o, parfums) => o && o.boules ? Array.from({ length: o.boules }, (_, b) => !(parfums || [])[b]).indexOf(true) + 1 : 0;

/** Une étape à choisir (entrée, plat, dessert…). « m » : numéro du menu, quand chaque menu a son propre dessert. */
function champChoix(p, ch, i, choisi, libre, titre, m) {
  const dm = m === undefined ? '' : ` data-m="${m}"`, o0 = ch.options[choisi];
  return `<fieldset><legend>${titre}</legend><div class="choix-grille">
        ${ch.options.map((o, k) => [o, k]).sort((a, b) => rangChoix(a[0]) - rangChoix(b[0]) || a[1] - b[1]).map(([o, k]) => `<button class="choix ${choisi === k ? 'actif' : ''} ${o.libre ? 'libre' : ''}" data-a="opt" data-i="${i}" data-k="${k}"${dm}>${o.libre ? '✎ ' : ''}${o.memo ? '★ ' : ''}${/^(dessert|boule)/i.test(ch.label) && !o.libre ? emojiDessert(o.n) : ''}${esc(o.n)}${o.d ? `<small>${esc(o.d)}</small>` : ''}${ch.tailles && p.prix != null ? `<small>${euro(p.prix + (+o.p || 0))}</small>` : o.p ? `<small>+${euro(o.p)}</small>` : ''}</button>`).join('')}</div>
        ${o0 && o0.libre ? `<input type="text" class="note-libre" maxlength="60" data-champ="libre" data-i="${i}"${dm} value="${esc(libre || '')}" placeholder="${o0.aide ? esc(o0.aide) : o0.special ? `${esc(o0.n)} : lequel ? (pas encore sur la carte)` : ch.label === 'Dessert' ? 'Quel parfum ? (ex. : pistache)' : 'Quelle entrée ? (ex. : salade de crevettes)'}">` : ''}</fieldset>`;
}

/* Dessert des menus sur place (demande de Kevin) : noté « plus tard » à la commande, car les clients le choisissent à la fin du repas ;
   s'il est choisi tout de suite, chaque menu a le sien (f.desserts : un par menu). */
const etapeDessertDe = p => p.menu && !p.supplements ? (p.choix || []).findIndex(ch => ch.label === 'Dessert') : -1;
const optionPlusTard = ch => ch.options.findIndex(o => o.plus_tard);
function dessertsDesMenus(p, f) {
  const defaut = optionPlusTard(p.choix[etapeDessertDe(p)]);
  const d = f.desserts || [];
  return f.desserts = Array.from({ length: f.qte }, (_, m) => d[m] || { k: defaut, libre: '', supps: [], parfums: [] });
}
function etapeDesserts(p, f, ch, i) {
  const d = dessertsDesMenus(p, f), plusTard = optionPlusTard(ch) >= 0;
  if (plusTard && !f.dessertMaintenant) return `<fieldset><legend>Dessert</legend><div class="dessert-plus-tard"><span>🍨 <b>Plus tard</b> · à demander en fin de repas</span><button class="btn petit" data-a="dessert-maintenant" data-v="1">Choisir maintenant</button></div></fieldset>`;
  return d.map((x, m) => champChoix(p, ch, i, x.k, x.libre, f.qte > 1 ? `Dessert · menu ${m + 1} sur ${f.qte}` : 'Dessert', m) + champBoules(ch.options[x.k], x.parfums, m) + champSupps((ch.options[x.k] || {}).supplements || [], x.supps, m)).join('')
    + (plusTard ? '<button class="btn lien" data-a="dessert-maintenant" data-v="">Finalement, dessert plus tard</button>' : '');
}
/** Les menus ajoutés, regroupés par dessert : [{ choix, libres, supps, qte }]. Un seul élément quand le plat n'a pas d'étape Dessert. */
function menusParDessert(p, f) {
  const i = etapeDessertDe(p), base = { choix: f.choix.slice(), libres: (f.libres || []).slice(), supps: f.supps || [], qte: f.qte };
  if (i < 0) return [base];
  const r = new Map();
  dessertsDesMenus(p, f).forEach(x => {
    const cle = JSON.stringify([x.k, x.libre.trim(), x.supps, x.parfums]), deja = r.get(cle);
    if (deja) { deja.qte++; return; }
    const m = { ...base, choix: base.choix.slice(), libres: base.libres.slice(), supps: x.supps, parfums: x.parfums, qte: 1 };
    m.choix[i] = x.k; m.libres[i] = x.libre; r.set(cle, m);
  });
  return [...r.values()];
}

function feuille() {
  const f = S.feuille;
  let contenu = '';
  if (f.type === 'choix') {
    const p = plat(f.id);
    const iD = etapeDessertDe(p);
    const prix = p.prix == null ? null : menusParDessert(p, f).reduce((s, m) => s + prixAvecChoix(p, m.choix, m.supps) * m.qte, 0);
    contenu = `<h3>${esc(p.nom)}</h3>
      ${(p.choix || []).map((ch, i) => i === iD ? etapeDesserts(p, f, ch, i) : champChoix(p, ch, i, f.choix[i], (f.libres || [])[i], esc(ch.label))).join('')}
      ${iD >= 0 ? '' : champSupps(suppsDispo(p, f.choix), f.supps)}
      <fieldset><legend>Remarque</legend>${puces(f.note)}
      <input type="text" class="note-libre" maxlength="120" data-champ="note" value="${esc(f.note)}" placeholder="Autre remarque…"></fieldset>
      ${qteGrande(f.qte)}
      <button class="btn principal large" data-a="valider-choix">Ajouter${prix != null ? ' · ' + euro(prix) : ''}</button>`;
  } else if (f.type === 'perso') {
    contenu = (f.boisson ? `<h3>Boisson personnalisée</h3>
      <p class="aide">Une boisson qui n'est pas sur la carte. Elle n'est jamais envoyée en cuisine.</p>
      <label class="champ">Nom de la boisson<input type="text" maxlength="60" data-champ="nom" value="${esc(f.nom)}" placeholder="ex. : Bouteille de champagne, Schweppes"></label>
      <label class="champ">Détail (facultatif)<input type="text" maxlength="160" data-champ="detail" value="${esc(f.detail)}" placeholder="ex. : 75 cl, avec glaçons"></label>` : `<h3>Créer un plat</h3>
      <p class="aide">Pour une demande spéciale : il apparaîtra en cuisine avec son détail.</p>
      <label class="champ">Nom du plat<input type="text" maxlength="60" data-champ="nom" value="${esc(f.nom)}" placeholder="ex. : Poulet curry sans riz, avec légumes"></label>
      <label class="champ">Détail pour la cuisine<input type="text" maxlength="160" data-champ="detail" value="${esc(f.detail)}" placeholder="ex. : sauce à part, double portion de légumes"></label>`) + `
      <label class="champ">Prix (facultatif)<input type="text" inputmode="decimal" maxlength="7" data-champ="prix" value="${esc(f.prix)}" placeholder="ex. : 14,50"></label>
      ${qteGrande(f.qte)}
      <button class="btn principal large" data-a="valider-perso">Ajouter à la commande</button>`;
  } else if (f.type === 'panier') {
    contenu = contenuPanier(true);
  } else if (f.type === 'nom') {
    const b = S.brouillon;
    contenu = `<h3>À emporter · nom du client</h3>
      <input type="text" class="nom-client" data-champ="client" maxlength="20" value="${esc(b.client)}" placeholder="ex. : M. Martin" aria-label="Nom du client" autocomplete="off" enterkeyhint="send">
      <p class="aide">${nbArticles()} article${nbArticles() > 1 ? 's' : ''} · ${euro(total())} · ${b.retrait ? 'retrait à ' + esc(b.retrait.replace(':', 'h')) : 'dès que prêt'}</p>
      ${boutonsEnvoi(b)}
      <button class="btn lien" data-a="fermer">Revenir à la commande</button>`;
  } else if (f.type === 'cadeau') {
    contenu = `<h3>🎁 Cadeau de la roue</h3>
      <label class="champ">Code du ticket du client<span class="code-cadeau"><b>VN-</b><input type="text" inputmode="numeric" maxlength="8" data-champ="code-cadeau" value="${esc(f.code)}" placeholder="1234" autocomplete="off"></span></label>
      <div id="cadeau-suite">${suiteCadeau()}</div>`;
  } else if (f.type === 'menu') {
    contenu = `<h3>Menu</h3>
      <div class="menu-plus">
        <button class="btn large" data-a="vue" data-v="roue">🎁 Cadeaux de la roue<small>Valider un gain d'un client</small></button>
        <button class="btn large" data-a="vue" data-v="archives">🗂 Archives<small>Commandes des jours passés, clients</small></button>
        <button class="btn large" data-a="vue" data-v="reglages">⚙ Réglages<small>Prénom, imprimante, carte, statistiques</small></button>
        <button class="btn large ${S.imprimante && S.imprimante.test ? 'test-on' : ''}" data-a="mode-test-bascule"><span>🧪 Mode test : ${S.imprimante && S.imprimante.test ? '<b>ACTIVÉ</b>' : 'désactivé'}</span><small>${S.imprimante && S.imprimante.test ? 'Rien ne s\'imprime. Toucher pour imprimer à nouveau.' : 'Toucher pour ne plus imprimer (tickets virtuels seulement).'}</small></button>
      </div>`;
  } else if (f.type === 'suppr-archive') {
    contenu = `<h3>Supprimer ${f.jour || f.tout ? "" : "la commande "}${esc(f.nom)} ?</h3>
      <p class="aide">Suppression <b>définitive</b>${f.tout ? ' de toutes les commandes de tous les jours' : f.jour ? ' de toutes les commandes de ce jour (midi et soir)' : ' de cette commande (tous ses envois)'}, avec leurs tickets. Elles disparaissent aussi des statistiques${f.tout ? ', qui repartent donc de zéro' : ''}.</p>
      ${f.tout ? '<p class="aide">Les tables et les commandes à emporter <b>en cours</b> aujourd\'hui sont gardées.</p>' : ''}
      ${!f.tout && (f.jour || S.archives.jour) === isoJour(new Date()) ? '<p class="aide"><b>Attention :</b> c\'est aujourd\'hui, les tables en cours de ce jour disparaissent aussi.</p>' : ''}
      <label class="champ">Code de sécurité<input type="password" class="pin-suppr" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off"></label>
      <button class="btn danger large" data-a="suppr-archive-ok">🗑 Supprimer définitivement</button>
      <button class="btn large" data-a="fermer">Annuler</button>`;
  } else if (f.type === 'annuler-table') {
    contenu = `<h3>Annuler ${esc(nomTable(f.table))} ?</h3>
      <p class="aide">Toute la commande de la table est effacée <b>définitivement</b>. Elle ne sera ni dans les archives, ni dans les statistiques.</p>
      <p class="aide">Si un ticket est déjà sorti en cuisine, prévenez la cuisine.</p>
      <label class="champ">Code de sécurité<input type="password" class="pin-annul" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off"></label>
      <button class="btn danger large" data-a="annuler-table-ok">🗑 Annuler la table</button>
      <button class="btn large" data-a="fermer">Garder la table</button>`;
  } else if (f.type === 'suppr-emporter') {
    contenu = `<h3>Supprimer la commande de ${esc(f.nom)} ?</h3>
      <p class="aide">La commande à emporter est effacée <b>définitivement</b>. Elle ne sera ni dans les archives, ni dans les statistiques.</p>
      <p class="aide">Si un ticket est déjà sorti en cuisine, prévenez la cuisine.</p>
      <label class="champ">Code de sécurité<input type="password" class="pin-emp" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off"></label>
      <button class="btn danger large" data-a="suppr-emporter-ok">🗑 Supprimer la commande</button>
      <button class="btn large" data-a="fermer">Garder la commande</button>`;
  } else if (f.type === 'stats-raz') {
    const pin = S.stats.data && S.stats.data.pin;
    contenu = `<h3>Remettre les statistiques à zéro ?</h3>
      <p class="aide">Les statistiques repartiront de zéro à partir de maintenant. Les commandes, les tables et les archives ne sont pas effacées.</p>
      ${pin ? '' : '<p class="aide"><b>Premier usage :</b> le code que vous tapez devient le code de remise à zéro.</p>'}
      <label class="champ">Code de sécurité<input type="password" class="pin-stats" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off"></label>
      <button class="btn danger large" data-a="stats-raz-ok">Remettre à zéro</button>
      <button class="btn large" data-a="fermer">Annuler</button>`;
  } else if (f.type === 'prenom') {
    contenu = `<h3>👤 Qui utilise ce téléphone ?</h3>
      <p class="aide">Votre prénom est gardé en mémoire sur ce téléphone. Il apparaît sur les tickets et à côté de vos tables. Modifiable dans Réglages.</p>
      <label class="champ">Prénom du serveur<input type="text" class="prenom-serveur" maxlength="20" data-champ="serveur" value="${esc(LS.get('serveur', ''))}" autocomplete="given-name" enterkeyhint="done"></label>
      <button class="btn principal large" data-a="fermer">OK</button>`;
  } else if (f.type === 'note') {
    const l = S.brouillon.lignes[f.i];
    contenu = `<h3>${esc(l.nom)}</h3>
      <fieldset><legend>Remarque</legend>${puces(f.note)}
      <input type="text" class="note-libre" maxlength="120" data-champ="note" value="${esc(f.note)}" placeholder="Autre remarque…"></fieldset>
      <button class="btn principal large" data-a="valider-note">OK</button>
      <button class="btn lien" data-a="supprimer-ligne">${l.groupe ? 'Retirer tout le menu' : 'Retirer ce plat'}</button>`;
  } else if (f.type === 'tickets') {
    contenu = `<h3>${f.table ? 'Tickets · ' + esc(nomTable(f.table)) : 'Tickets cuisine d\'aujourd\'hui'}</h3>
      <p class="aide">Les tickets de la cuisine, les plus récents en haut, tels qu'ils sont (ou seraient) imprimés.${S.imprimante && S.imprimante.active ? '' : ' Pas encore d\'imprimante : ce sont des tickets fictifs.'}</p>
      ${!f.tickets ? '<p class="vide petit">Chargement…</p>' : !f.tickets.length ? `<p class="vide petit">Aucun ticket aujourd'hui.</p>`
        : f.tickets.map(ticketJourHtml).join('')}`;
  } else if (f.type === 'apercu') {
    const cmdA = S.commandes.find(x => x.id === f.id);
    contenu = cmdA && cmdA.cuisine === 0 ? `<h3>Ticket cuisine</h3><p class="aide">Rien pour la cuisine (boissons, glaces) : rien n'est envoyé ni imprimé.</p>` : `<h3>Ticket cuisine</h3><p class="aide">Ce que l'imprimante sortirait pour cette commande (sans les boissons ni les glaces).</p>
      ${f.blocs ? ticketHtml(f.blocs) : '<p class="vide petit">Chargement…</p>'}
      <button class="btn principal large" data-a="reimprimer" data-id="${f.id}">🖨 Réimprimer le ticket</button>
      ${S.imprimante && S.imprimante.test ? '<p class="aide">Mode test : rien ne sortira de l\'imprimante.</p>' : S.imprimante && !S.imprimante.active ? '<p class="aide">Imprimante désactivée dans Réglages : rien ne sortira.</p>' : ''}`;
  } else if (f.type === 'apercu-panier') {
    contenu = `<h3>Aperçu du ticket</h3>
      ${!f.blocs ? '<p class="vide petit">Chargement…</p>' : !f.blocs.length ? '<p class="aide">Rien pour la cuisine (boissons, glaces) : aucun ticket ne serait imprimé.</p>'
        : `<p class="aide">Ce que l'imprimante sortirait en cuisine. La commande n'est pas encore envoyée.</p>${ticketHtml(f.blocs)}`}
      <button class="btn principal large" data-a="fermer">Revenir à la commande</button>`;
  } else if (f.type === 'table') {
    const cmds = (f.commandes || []).filter(c => c.etat !== 'annulee');
    const couv = Math.max(0, ...cmds.map(c => c.couverts || 0));
    contenu = `<h3>${esc(nomTable(f.table))}${couv ? ` · ${couv} couverts` : ''} ${tagServeur(cmds)}</h3>
      ${!f.commandes ? '<p class="vide petit">Chargement…</p>' : !cmds.length ? '<p class="vide petit">Aucune commande en cours pour cette table.</p>' : `
      <p class="aide">Installée à ${cmds[0].heure} · ${cmds.length} envoi${cmds.length > 1 ? 's' : ''} en cuisine · service du ${cmds[0].service}</p>
      ${recap(cmds)}
      <details class="envois" ${f.ouvert ? 'open' : ''}><summary>Détail des envois · retirer un article</summary>${cmds.map(c => `<div class="envoi"><b>n° ${c.numero} · ${c.heure}</b>${c.suite ? ' <span class="suite">SUITE</span>' : ''} <small>${etatTxt(c)}</small>
        <ul>${c.lignes.map((l, i) => `<li class="ligne-envoi"><span>${libelleLigne(l, nomMenu(l, numerosMenus(cmds)))}</span>${l.a_demander ? '' : l.retire ? `<button class="btn petit" data-a="remettre-ligne" data-id="${c.id}" data-i="${i}">↺ Remettre</button>` : `<button class="btn petit retirer" data-a="retirer-ligne" data-id="${c.id}" data-i="${i}" aria-label="Retirer">✕ Retirer</button>`}</li>`).join('')}</ul>${c.note ? `<p class="rq">Note : ${esc(c.note)}</p>` : ''}</div>`).join('')}</details>
      <details class="envois tickets-table" ${f.ticketsOuvert ? 'open' : ''} data-a-toggle="tickets"><summary>🧾 Tickets imprimés pour cette table${f.tickets ? ` (${f.tickets.length})` : ''}</summary>${!f.tickets ? '<p class="vide petit">Chargement…</p>' : !f.tickets.length ? '<p class="aide">Aucun ticket pour cette table.</p>' : f.tickets.map(ticketJourHtml).join('')}</details>`}
      ${(() => { const d = []; cmds.forEach(c => c.lignes.forEach((l, i) => { if (l.a_demander) d.push(`<li><span>🍨 <b>${l.qte}×</b> dessert du ${esc(l.menu || 'menu')}</span><button class="btn petit" data-a="dessert-choix" data-id="${c.id}" data-i="${i}">Choisir</button></li>`); }));
        return d.length ? `<div class="bloc-dessert"><b>À demander au client</b><ul>${d.join('')}</ul>${d.length > 1 ? `<button class="btn large demander-desserts" data-a="desserts-table" data-t="${esc(f.table)}" data-fiche="1">🍨 Choisir tous les desserts</button>` : ''}</div>` : ''; })()}
      ${(() => { const n = cmds.reduce((s, c) => s + c.lignes.filter(l => l.suivre).reduce((t, l) => t + l.qte, 0), 0);
        return n ? `<button class="btn large feu" data-a="envoyer-suite" data-t="${esc(f.table)}">🔥 Envoyer la suite en cuisine (${n} plat${n > 1 ? 's' : ''})</button>` : ''; })()}
      <button class="btn principal large" data-a="ajouter-table" data-t="${esc(f.table)}">＋ Ajouter des plats</button>
      ${cmds.length ? `<button class="btn large" data-a="deplacer" data-t="${esc(f.table)}">⇄ Changer de table / regrouper</button>
      <button class="btn large" data-a="liberer" data-t="${esc(f.table)}">Libérer la table (client parti)</button>
      <button class="btn large danger" data-a="annuler-table" data-t="${esc(f.table)}">🗑 Annuler la table (sans archiver)</button>` : ''}`;
  } else if (f.type === 'dessert') {
    let p = null; S.carte.place.categories.forEach(c => c.plats.forEach(x => { if (x.id === f.menus[f.choisis.length].plat) p = x; }));
    const ch = p && p.choix.find(x => x.label === 'Dessert');
    const choisi = optionDessert(f);
    const n = f.choisis.length, total = f.menus.length, pris = f.choisis.filter(Boolean).length;
    const rang = total > 1 ? `Dessert ${n + 1} sur ${total}` : 'Dessert';
    const deja = n ? `<ul class="desserts-choisis">${f.choisis.map((x, m) => `<li>${x ? '✓' : '⏳'} ${m + 1}. ${esc(f.menus[m].menu)} : <b>${x ? esc(x.nom) : 'plus tard'}</b></li>`).join('')}</ul>` : '';
    const suite = n + 1 < total ? 'Menu suivant' : 'Valider';
    contenu = choisi ? `<h3>${total > 1 ? rang + ' · ' : ''}${esc(nomDessert(choisi, f.libre))} · ${esc(nomTable(f.table))}</h3>
      ${deja}
      ${champBoules(choisi, f.parfums)}
      ${champSupps(choisi.supplements || [], f.supps)}
      <button class="btn principal large" data-a="dessert-valider">${suite}${(f.supps || []).length ? ' · +' + euro(prixSupps(choisi.supplements || [], f.supps)) : ' sans supplément'}</button>
      <button class="btn lien" data-a="dessert-retour">Autre dessert</button>` : `<h3>${rang} · ${esc(f.menus[n].menu)} · ${esc(nomTable(f.table))}</h3>
      ${deja}
      ${pris ? `<button class="btn large" data-a="dessert-envoyer">Valider ${pris > 1 ? `ces ${pris} desserts` : 'ce dessert'}, le reste plus tard</button>` : ''}
      <div class="choix-dessert">${ch ? ch.options.map((o, k) => o.plus_tard ? '' : `<button class="btn large" data-a="dessert-ok" data-k="${k}"${o.libre ? ` data-libre="${o.special ? 'special' : '1'}"` : ''}>${o.libre ? '' : emojiDessert(o.n)}${esc(o.n)}${o.libre ? '…' : ''}</button>`).join('') : ''}</div>
      ${total > 1 ? '<button class="btn large" data-a="dessert-passer">Ce menu : plus tard</button>' : ''}
      ${n ? '<button class="btn lien" data-a="dessert-retour">Changer le dessert précédent</button>' : `<button class="btn lien" ${f.fiche ? `data-a="voir-table" data-t="${esc(f.table)}"` : 'data-a="fermer"'}>Retour</button>`}`;
  } else if (f.type === 'deplacer') {
    const etats = etatsTables();
    let boutons = '';
    for (let t = 1; t <= S.tables; t++) {
      if (String(t) === f.table) continue;
      const e = etats.get(String(t));
      boutons += `<button data-a="deplacer-vers" data-t="${t}" class="${e ? 'occupee ' + e.classe : ''}">${t}</button>`;
    }
    contenu = `<h3>${esc(nomTable(f.table))} : vers quelle table ?</h3>
      <p class="aide">Table libre : les clients changent de table. Table colorée : les deux additions sont regroupées.</p>
      <div class="tables"><div class="grille">${boutons}</div></div>`;
  } else if (f.type === 'modif-article') {
    const e = f.edit, prixTxt = v => v == null || v === '' ? '' : String(v).replace('.', ',');
    contenu = `<h3>Modifier l'article</h3>
      <p class="aide">Carte <b>${NOMS_CARTES[f.carte]}</b>${f.modif ? ' · déjà modifié' : ''}</p>
      <label class="champ">Nom<input class="me" data-k="nom" maxlength="60" value="${esc(e.nom)}" autocomplete="off"></label>
      <label class="champ">Prix (€)<input class="me" data-k="prix" inputmode="decimal" value="${esc(prixTxt(e.prix))}" autocomplete="off"></label>
      <label class="champ">Description<input class="me" data-k="desc" maxlength="160" value="${esc(e.desc || '')}" autocomplete="off"></label>
      <h4 class="me-titre">${e.choix.length ? 'Contenu : étapes et choix' : 'Choix proposés'}</h4>
      ${e.choix.length ? '<p class="aide">Une étape à un seul choix est ajoutée sans question. « Accompagnement » / « Garniture » restent avec le plat d\'avant, « Dessert » part après. Supplément en € (facultatif). « salle » : servi en salle, jamais envoyé en cuisine.</p>' : '<p class="aide">Aucun choix : ajoutez une étape pour proposer des choix (ex. Accompagnement, Parfum).</p>'}
      ${e.choix.map((ch, c) => `<div class="me-etape"><div class="me-tete"><input class="me me-label" data-k="c.${c}.label" maxlength="40" value="${esc(ch.label)}" placeholder="Nom de l'étape (ex. Entrée)"><button class="btn petit danger-doux" data-a="me-etape-moins" data-c="${c}" aria-label="Supprimer l'étape">🗑</button></div>
        ${ch.options.map((o, i) => `<div class="me-opt"><input class="me" data-k="c.${c}.o.${i}.n" maxlength="60" value="${esc(o.n)}" placeholder="Choix">${o.libre ? '<small>texte libre</small>' : o.plus_tard ? '<small>plus tard</small>' : `<label class="me-hc" title="Servi en salle : jamais envoyé en cuisine"><input type="checkbox" class="me" data-k="c.${c}.o.${i}.hc" ${o.hc ? 'checked' : ''}>salle</label>`}<input class="me me-sup" data-k="c.${c}.o.${i}.p" inputmode="decimal" value="${esc(prixTxt(o.p || ''))}" placeholder="+ €"><button class="btn petit danger-doux" data-a="me-opt-moins" data-c="${c}" data-i="${i}" aria-label="Retirer ce choix">✕</button></div>`).join('')}
        <button class="btn petit" data-a="me-opt-plus" data-c="${c}">＋ Ajouter un choix</button></div>`).join('')}
      <button class="btn petit" data-a="me-etape-plus">＋ Ajouter une étape</button>
      <button class="btn principal large" data-a="me-ok">Enregistrer</button>
      ${f.modif ? '<button class="btn lien" data-a="me-original">Revenir à l\'article d\'origine</button>' : ''}`;
  } else if (f.type === 'ajout-article') {
    contenu = `<h3>Ajouter un article</h3>
      <p class="aide">Carte <b>${NOMS_CARTES[f.carte]}</b> · catégorie <b>${esc(f.nomcat)}</b></p>
      <label class="champ">Nom<input class="aj-nom" maxlength="60" placeholder="ex. Bò bún spécial" autocomplete="off"></label>
      <label class="champ">Prix (€)<input class="aj-prix" inputmode="decimal" placeholder="ex. 12,50" autocomplete="off"></label>
      <label class="champ">Description (facultatif)<input class="aj-desc" maxlength="160" placeholder="ex. bœuf, vermicelles, cacahuètes" autocomplete="off"></label>
      <button class="btn principal large" data-a="gc-ajout-ok">Ajouter à la carte</button>`;
  } else if (f.type === 'epuises') {
    const q = (f.q || '').trim().toLowerCase();
    const noms = new Map();
    ['place', 'emporter', 'uber'].filter(m => S.carte[m]).forEach(m => S.carte[m].categories.forEach(c => c.plats.forEach(p => {
      if (!noms.has(p.nom)) noms.set(p.nom, p.id);
    })));
    const liste = [...noms.entries()].filter(([n]) => q ? n.toLowerCase().includes(q) : idsMemeNom(n).some(estEpuise));
    contenu = `<h3>Plats épuisés aujourd'hui</h3>
      <p class="aide">Un plat épuisé est grisé sur les téléphones et ne peut plus être commandé. Tout redevient disponible demain.</p>
      <div class="recherche"><input type="search" data-champ="q-epuise" placeholder="Chercher un plat à marquer épuisé…" value="${esc(f.q || '')}"></div>
      ${liste.length ? `<ul class="liste-epuises">${liste.map(([n, id]) => { const ep = idsMemeNom(n).some(estEpuise); return `<li><span>${esc(n)}</span>
        <button class="btn petit ${ep ? 'principal' : ''}" data-a="epuise" data-nom="${esc(n)}">${ep ? 'Remettre disponible' : 'Épuisé'}</button></li>`; }).join('')}</ul>`
        : `<p class="vide petit">${q ? 'Aucun plat trouvé.' : 'Aucun plat épuisé.'}</p>`}`;
  } else if (f.type === 'actions') {
    const c = S.commandes.find(x => x.id === f.id);
    if (!c) return '';
    contenu = `<h3>${esc(nomCmd(c))} · n° ${c.numero}</h3>
      ${c.etat !== 'en_cours' ? `<button class="btn large" data-a="statut" data-id="${c.id}" data-e="en_cours">Remettre en préparation</button>` : ''}
      ${c.etat !== 'servie' ? `<button class="btn large" data-a="statut" data-id="${c.id}" data-e="servie">${c.mode === 'emporter' ? (c.canal === 'uber' ? 'Marquer remise au livreur' : 'Marquer remise au client') : 'Marquer servie'}</button>` : ''}
      ${S.imprimante && S.imprimante.active ? `<button class="btn large" data-a="reimprimer" data-id="${c.id}">Réimprimer le ticket</button>` : ''}
      <button class="btn large" data-a="imprimer-ecran" data-id="${c.id}">Imprimer depuis cet appareil</button>
      ${c.etat !== 'annulee' ? `<button class="btn large danger" data-a="statut" data-id="${c.id}" data-e="annulee">Annuler la commande</button>` : ''}`;
  }
  return `<div class="voile" data-a="fermer"></div><section class="feuille ${f.type === 'choix' || f.type === 'panier' ? "cmd-compact" : ""}" role="dialog" aria-modal="true">
    <button class="fermer" data-a="fermer" aria-label="Fermer">×</button>${contenu}</section>`;
}

/* Aperçu fidèle du ticket : mêmes lignes que celles envoyées à l'imprimante (80 mm). */
/** Un ticket de la liste « Tickets cuisine » (du jour ou d'une table) : en-tête, état, rendu et Réimprimer. */
const etatTicket = t => ({ imprime: `✓ imprimé${t.imprime_a ? ' à ' + t.imprime_a.replace(':', 'h') : ''}`, envoye: 'envoyé, en cours', attente: 'en attente d\'impression', erreur: '⚠ non imprimé' + (t.erreur ? ' (' + ({ EPTR_REC_EMPTY: 'plus de papier', EPTR_COVER_OPEN: 'capot ouvert' }[t.erreur] || t.erreur) + ')' : ''), expire: '⚠ non imprimé (imprimante hors ligne)', fictif: 'ticket fictif (pas d\'imprimante)' }[t.etat] || t.etat);
function ticketJourHtml(t) {
  return `<div class="ticket-jour etat-${t.etat}">
    <p class="ticket-entete"><b>${t.type === 'cadeau' ? '🎁 ' : ''}${esc(t.mode === 'emporter' ? t.table : nomTable(t.table))}</b> · ${t.heure.replace(':', 'h')}${t.type === 'reimpression' ? ' · réimpression' : ''}${t.serveur ? ' · ' + esc(t.serveur) : ''}<span class="tk tk-${t.etat}">${etatTicket(t)}</span></p>
    ${ticketHtml(t.blocs)}
    ${S.imprimante && S.imprimante.active ? `<button class="btn petit" data-a="${t.type === 'cadeau' ? 'reimprimer-cadeau' : 'reimprimer'}" data-id="${t.type === 'cadeau' ? t.id : t.commande}">Réimprimer</button>` : ''}</div>`;
}
/** Aperçu des tickets : tous les plats à la même taille, un nom trop long passe à la ligne (demande de Kevin : jamais rétréci). */
// Les blocs arrivent tout prêts de ticket_blocs() (lib.php), noms courts compris : « NEMS PORC », « RIZ THAI », « NOUILLE PORC LEGUME », « BROCHETTE YAKITORI POULET », menus à emporter collés à gauche, voir nom_court().
function ticketHtml(blocs) {
  return `<div class="rouleau"><div class="ticket">${blocs.map(b => b.t === '---' ? '<hr>' : b.t === '===' ? '<hr class="plein">' :
    b.badge && b.plat ? `<p class="t2 tplat g"><span class="inv tmenu">${esc(b.badge)}</span> ${esc(b.t)}</p>` :
    b.badge ? `<p class="tnom"><span class="inv tbadge">${esc(b.badge)}</span><span>${esc(b.t)}</span></p>` :
    b.apres ? `<p class="t2 tplat g">${esc(b.t)} <span class="inv">${esc(b.apres)}</span></p>` :
    (b.droite ? `<p class="t${b.taille}${b.gras ? ' g' : ''} avec-droite"><span>${esc(b.t)}</span><span class="droite">${esc(b.droite)}</span></p>` : `<p class="t${b.enorme ? 4 : b.taille}${b.plat ? ' tplat' : ''}${b.boisson ? ' tboisson' : ''}${b.gras ? ' g' : ''}${b.centre ? ' c' : ''}${b.retrait ? ' r' : ''}">${b.inverse ? `<span class="inv">${esc(b.t.trim())}</span>` : esc(b.t)}</p>`)).join('')}
    </div></div>`;
}

/* ---------- tables et archives ---------- */
const serviceActuel = () => new Date().getHours() < 17 ? 'midi' : 'soir';  // carte du soir à partir de 17 h
/** État de chaque table installée : couleur (prep / prete / servie) et minutes depuis l'installation. */
function etatsTables() {
  const sv = serviceActuel(), m = new Map();
  S.commandes.filter(c => c.mode !== 'emporter' && !c.liberee && c.etat !== 'annulee' && c.service === sv).forEach(c => {
    const e = m.get(c.table_nom) || { cmds: [], debut: c.cree };
    e.cmds.push(c); e.debut = Math.min(e.debut, c.cree); m.set(c.table_nom, e);
  });
  m.forEach(e => {
    e.classe = e.cmds.some(c => c.etat === 'prete') ? 'prete' : e.cmds.some(c => c.etat === 'en_cours') ? 'prep' : 'servie';
    e.min = Math.max(0, Math.floor((Date.now() / 1000 - e.debut) / 60));
    e.attente = e.cmds.some(c => c.lignes.some(l => l.suivre));
  });
  return m;
}
const tableOccupee = t => S.commandes.some(c => c.mode !== 'emporter' && c.table_nom === t && !c.liberee && c.etat !== 'annulee' && c.service === serviceActuel());
const etatTxt = c => ({ en_cours: 'en préparation', prete: 'prête', servie: c.mode === 'emporter' ? (c.canal === 'uber' ? 'remise au livreur' : 'remise') : 'servie', annulee: 'annulée' }[c.etat] || '');
const totalCmds = cmds => cmds.reduce((s, c) => s + c.lignes.reduce((t, l) => t + (l.retire ? 0 : (l.prix || 0) * l.qte), 0), 0);

/** Regroupe les plats de plusieurs envois : « 3× Nems au porc » au lieu de 3 lignes ; les menus, chacun dans son bloc.
    « parMenu » faux : tous les plats du jour confondus (archives), sans blocs. */
function recap(cmds, avecTotal = true, parMenu = true) {
  const m = new Map(), menus = new Map(), blocs = new Map(), N = numerosMenus(cmds);
  const cle = l => [l.nom, l.menu || '', l.options.join('|'), l.note, l.suivre ? 1 : 0, l.retire ? 'r' + (l.retire_par || '') + (l.retire_a || '') : ''].join('§');
  const ajoute = (dans, l) => { const k = cle(l), x = dans.get(k) || Object.assign({}, l, { qte: 0 }); x.qte += l.qte; dans.set(k, x); };
  [...cmds].sort((a, b) => a.id - b.id).forEach(c => c.lignes.forEach(l => {
    if (!l.menu || !parMenu) { ajoute(m, l); return; }
    const k = cleMenu(l);
    if (!menus.has(k)) menus.set(k, []);
    menus.get(k).push(l);
  }));
  menus.forEach((lignes, k) => {
    lignes.sort((a, b) => (a.part || 0) - (b.part || 0));
    const nums = N.nums.get(k), x = { menu: lignes[0].menu, rang: lignes[0].rang, nums: [], lignes: new Map(), prix: 0 };
    x.nums.push(...nums); lignes.forEach(l => { ajoute(x.lignes, l); if (!l.retire) x.prix += (l.prix || 0) * l.qte; }); blocs.set(k, x);
  });
  return `<ul class="lignes recap">${[...m.values(), ...blocs.values()].sort((a, b) => a.rang - b.rang).map(l => l.nums
    ? `<li class="bloc-menu"><b class="titre-menu">${l.nums.length > 1 ? l.nums.length + '× ' : ''}${esc(nomMenuNums(l.menu, l.nums, N))}${l.prix ? `<small class="px">${euro(l.prix)}</small>` : ''}</b><ul>${[...l.lignes.values()].map(x => `<li><span class="lib">${libelleLigne(x, '')}</span></li>`).join('')}</ul></li>`
    : `<li><span class="lib">${libelleLigne(l)}</span>${l.prix != null && !l.retire && !(l.menu && l.part && !l.prix) ? `<small class="px">${euro(l.prix * l.qte)}</small>` : ''}</li>`).join('')}</ul>
    ${avecTotal ? `<p class="total">Total indicatif <b>${euro(totalCmds(cmds))}</b></p>` : ''}`;
}

/** Onglet Tables : les chiffres du service puis une carte par table (plats donnés, suite, ajouter, tickets) et par commande à emporter. */
function nbTablesOuvertes() {
  const sv = serviceActuel();
  return new Set(S.commandes.filter(c => c.mode !== 'emporter' && !c.liberee && c.etat !== 'annulee' && c.service === sv).map(c => c.table_nom)).size
    + S.commandes.filter(c => c.mode === 'emporter' && (c.etat === 'en_cours' || c.etat === 'prete')).length;
}
function vueTables() {
  const sv = serviceActuel();
  const tables = new Set(S.commandes.filter(c => c.mode !== 'emporter' && !c.liberee && c.etat !== 'annulee' && c.service === sv).map(c => c.table_nom));
  const ouvertes = S.commandes.filter(c => c.mode !== 'emporter' && !c.liberee && c.etat !== 'annulee' && c.service === sv);
  const couv = [...tables].reduce((s, t) => s + Math.max(0, ...ouvertes.filter(c => c.table_nom === t).map(c => c.couverts || 0)), 0);
  const emp = S.commandes.filter(c => c.mode === 'emporter' && (c.etat === 'en_cours' || c.etat === 'prete')).length;
  const duService = S.commandes.filter(c => c.etat !== 'annulee' && c.service === sv);
  return `<p class="chiffres"><span>Service du ${sv}</span><span><b>${tables.size}</b> / ${S.tables} tables</span><span><b>${couv}</b> couverts</span><span><b>${emp}</b> à emporter</span><span><b>${euro(totalCmds(duService))}</b></span></p>
    ${vueService()}`;
}
function vueArchives() {
  const a = S.archives;
  if (!a.jours) return '<p class="vide">Chargement des archives…</p>';
  if (!a.jour) {
    const recherche = `<div class="recherche"><input type="search" data-champ="client-archive" placeholder="Rechercher un client à emporter…" value="${esc(a.q)}" enterkeyhint="search"></div>`;
    if (a.q.trim().length >= 2) return `<h2>Archives</h2>${recherche}${vueClients()}`;
    if (!a.jours.length) return `<h2>Archives</h2>${recherche}<p class="vide">Pas encore de commandes archivées.</p>`;
    return `<h2>Archives</h2>${recherche}<ul class="jours">${a.jours.map(j => `<li><button data-a="jour" data-j="${j.jour}">
      <b>${dateLongue(j.jour)}</b><span>${j.midi ? `Midi : ${j.midi} cde${j.midi > 1 ? 's' : ''}` : ''}${j.midi && j.soir ? ' · ' : ''}${j.soir ? `Soir : ${j.soir} cde${j.soir > 1 ? 's' : ''}` : ''}</span></button></li>`).join('')}</ul>
      <button class="btn danger" data-a="suppr-archive" data-tout="1" data-nom="toutes les archives">🗑 Supprimer toutes les archives</button>`;
  }
  if (!a.commandes) return '<p class="vide">Chargement…</p>';
  const valides = a.commandes.filter(c => c.etat !== 'annulee');
  const bloc = sv => {
    const cmds = valides.filter(c => c.service === sv);
    if (!cmds.length) return `<section class="service"><h3>Service du ${sv}</h3><p class="aide">Aucune commande.</p></section>`;
    const groupes = new Map();
    cmds.forEach(c => { const k = c.mode === 'emporter' ? 'e:' + c.id : 's:' + (c.seance || c.id); if (!groupes.has(k)) groupes.set(k, []); groupes.get(k).push(c); });
    const couverts = [...groupes.values()].reduce((s, g) => s + Math.max(0, ...g.map(c => c.couverts || 0)), 0);
    const nbEmp = cmds.filter(c => c.mode === 'emporter').length;
    const prep = cmds.filter(c => c.cuisine !== 0 && c.prete_a > c.cree).map(c => (c.prete_a - c.cree) / 60);
    const moy = prep.length ? Math.round(prep.reduce((a, b) => a + b, 0) / prep.length) : null;
    return `<section class="service"><h3>Service du ${sv}</h3>
      <p class="chiffres"><span><b>${groupes.size - nbEmp}</b> table${groupes.size - nbEmp > 1 ? 's' : ''}</span><span><b>${couverts}</b> couverts</span><span><b>${nbEmp}</b> à emporter${cmds.some(c => c.canal === 'uber') ? ` (dont ${cmds.filter(c => c.canal === 'uber').length} Uber Eats)` : ''}</span><span><b>${euro(totalCmds(cmds))}</b> indicatif</span>${couverts ? `<span><b>${euro(totalCmds(cmds.filter(c => c.mode !== 'emporter')) / couverts)}</b> par couvert</span>` : ''}${moy !== null ? `<span>⏱ <b>${moy} min</b> en cuisine en moyenne</span>` : ''}</p>
      ${meilleuresVentes(cmds)}
      <details><summary>Plats commandés</summary>${recap(cmds, false, false)}</details>
      ${[...groupes.values()].map(g => `<details class="groupe"><summary>${etiquette(g[0], true)}
        <b>${esc(g[0].mode === 'emporter' ? g[0].table_nom : nomTable(g[0].table_nom))}</b> <small>${g[0].heure}${g.length > 1 ? ` · ${g.length} envois` : ''} · ${euro(totalCmds(g))}</small></summary>
        ${recap(g, false)}${g.filter(c => c.note).map(c => `<p class="rq">Note : ${esc(c.note)}</p>`).join('')}
        <button class="btn petit danger" data-a="suppr-archive" data-ids="${g.map(c => c.id).join(',')}" data-nom="${esc(g[0].mode === 'emporter' ? g[0].table_nom : nomTable(g[0].table_nom))} (${g[0].heure})">🗑 Supprimer</button></details>`).join('')}
    </section>`;
  };
  return `<div class="titre-etape"><button class="retour" data-a="jour" data-j="" aria-label="Retour">‹</button><h2>${dateLongue(a.jour)}</h2></div>
    ${bloc('midi')}${bloc('soir')}
    ${a.commandes.length - valides.length ? `<p class="aide">${a.commandes.length - valides.length} commande(s) annulée(s) non comptée(s).</p>` : ''}
    ${a.commandes.length ? `<button class="btn danger" data-a="suppr-archive" data-jour="${a.jour}" data-nom="toute la journée du ${dateLongue(a.jour)}">🗑 Supprimer toute la journée</button>` : ''}`;
}
/** Les 8 plats les plus vendus (hors boissons) et les boissons du service. */
function meilleuresVentes(cmds) {
  const plats = new Map(), boissons = new Map();
  cmds.forEach(c => c.lignes.forEach(l => { const m = estBoisson(l) ? boissons : plats; m.set(l.nom, (m.get(l.nom) || 0) + l.qte); }));
  const top = m => [...m.entries()].sort((a, b) => b[1] - a[1]);
  const tp = top(plats).slice(0, 8), max = tp.length ? tp[0][1] : 1;
  if (!tp.length) return '';
  const nbB = [...boissons.values()].reduce((a, b) => a + b, 0);
  return `<div class="top"><h4>Meilleures ventes</h4>${tp.map(([n, q]) => `<div class="barre-top"><span style="width:${Math.round(q / max * 100)}%"></span><b>${q}×</b> ${esc(n)}</div>`).join('')}
    ${nbB ? `<p class="aide">Boissons : ${nbB} (${top(boissons).slice(0, 3).map(([n, q]) => `${q}× ${esc(n)}`).join(', ')}${boissons.size > 3 ? '…' : ''})</p>` : ''}</div>`;
}
function vueClients() {
  const r = S.archives.clients;
  if (!r) return '<p class="vide petit">Recherche…</p>';
  if (!r.length) return '<p class="vide petit">Aucune commande à emporter à ce nom.</p>';
  const parNom = new Map();
  r.forEach(c => { const k = c.table_nom.trim().toLowerCase(); if (!parNom.has(k)) parNom.set(k, []); parNom.get(k).push(c); });
  return [...parNom.values()].map(cmds => `<section class="service"><h3>${esc(cmds[0].table_nom)}</h3>
    <p class="chiffres"><span><b>${cmds.length}</b> commande${cmds.length > 1 ? 's' : ''}</span><span><b>${euro(totalCmds(cmds))}</b> indicatif</span><span>dernière : ${dateLongue(cmds[0].jour)}</span></p>
    ${cmds.map(c => `<details class="groupe"><summary><b>${dateCourte(c.jour)}</b> <small>${c.heure} · service du ${c.service} · ${euro(totalCmds([c]))}</small></summary>${recap([c], false)}${c.note ? `<p class="rq">Note : ${esc(c.note)}</p>` : ''}</details>`).join('')}
  </section>`).join('');
}
const dateCourte = j => new Date(j + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
function dateLongue(j) {
  const d = new Date(j + 'T12:00:00');
  const s = d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* ---------- gains de la roue des avis Google (page /jeu) ---------- */
function vueRoue() {
  const r = S.roue, d = r.data;
  const recherche = `<div class="recherche"><input type="search" inputmode="numeric" data-champ="q-roue" placeholder="Chercher un code : VN-…" value="${esc(r.q)}" enterkeyhint="search"></div>`;
  if (!d) return `<h2>Gains de la roue</h2>${recherche}<p class="vide">Chargement…</p>`;
  if (r.edit) return vueRoueLots();
  const st = d.stats;
  const statut = t => t.statut === 'utilise' ? `<span class="etiquette gain-utilise">Utilisé</span>`
    : t.statut === 'expire' ? `<span class="etiquette gain-expire">Expiré</span>` : `<span class="etiquette gain-valide">À remettre</span>`;
  const quand = s => new Date(s * 1000).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const ligne = t => `<li class="gain ${t.statut}">
      <div><b class="code">${esc(t.code)}</b> ${statut(t)}<br><span class="lot">${esc(t.nom)}</span>
      <small>Tiré le ${quand(t.cree)}${t.utilise ? ` · remis le ${quand(t.utilise)}${t.valide_par === 'pin' ? ' (PIN)' : ''}${t.remis_mode ? ` · ${t.remis_mode === 'place' ? 'sur place' : 'à emporter'}` : ''}${t.remis_nom ? ` · ${esc(t.remis_nom)}` : ''}` : t.statut === 'valide' ? ` · valable jusqu'au ${new Date((t.expire - 86400) * 1000).toLocaleDateString('fr-FR')}` : ''}</small></div>
      <div class="gain-actions">${t.statut === 'valide' ? `<button class="btn petit principal" data-a="roue-valider" data-code="${esc(t.code)}">Remis ✓</button>` : t.statut === 'utilise' ? `<button class="btn petit" data-a="roue-devalider" data-code="${esc(t.code)}">↺ Annuler</button>` : ''}
        ${r.suppr === t.code ? '' : `<button class="btn petit danger" data-a="roue-suppr" data-code="${esc(t.code)}" aria-label="Supprimer le ticket ${esc(t.code)}">🗑 Supprimer</button>`}</div>
      ${r.suppr === t.code ? `<div class="gain-suppr"><label>Code PIN du personnel, pour supprimer ce ticket (le client pourra rejouer)<input class="pin-roue" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off"></label>
        <button class="btn petit" data-a="roue-suppr-non">Annuler</button><button class="btn petit principal" data-a="roue-suppr-ok" data-code="${esc(t.code)}">Supprimer</button></div>` : ''}</li>`;
  return `<h2>Gains de la roue</h2>
    ${d.pin ? '' : `<p class="alerte">Choisissez le code PIN du personnel (Réglages ⚙) pour valider aussi les gains sur le téléphone du client.</p>`}
    <p class="chiffres"><span><b>${st.aujourdhui}</b> aujourd'hui</span><span><b>${st.total}</b> au total</span><span><b>${st.utilises}</b> remis</span></p>
    <details class="roue-voir"${r.voir ? ' open' : ''}><summary>La roue : ${d.lots.length} lots</summary>${apercuRoue()}<ul class="lots-roue">${d.lots.map(l => `<li><b>${String(l.pct).replace('.', ',')} %</b> ${esc(l.nom)}</li>`).join('')}</ul>
      <button class="btn" data-a="roue-modifier">✏️ Modifier les lots et les pourcentages</button></details>
    ${st.total ? `<details><summary>Lots tirés</summary><ul class="lots-roue">${Object.entries(st.parlot).map(([n, k]) => `<li><b>${k}</b> ${esc(n)}</li>`).join('')}</ul></details>` : ''}
    ${recherche}
    ${d.tickets.length ? `<ul class="gains">${d.tickets.map(ligne).join('')}</ul>` : `<p class="vide petit">${r.q ? 'Aucun ticket avec ce code : il n\'a pas été tiré sur notre roue.' : 'Aucun tour de roue pour l\'instant.'}</p>`}
    <p class="aide">Le client montre son ticket : vérifiez que le code est ici « À remettre », puis touchez « Remis ✓ » : le ticket « CADEAU » sort en cuisine. (Avec le PIN tapé sur son téléphone, rien ne s'imprime.)</p>`;
}
/* Valider un cadeau (bouton de l'accueil) : code, sur place ou à emporter, nom facultatif, puis ticket « CADEAU » en cuisine (demande de Kevin). */
function suiteCadeau() {
  const f = S.feuille, t = f.ticket;
  if (f.code.length < 4) return `<p class="aide">Tapez les chiffres du code affiché sur le téléphone du client.</p>`;
  if (t === undefined) return `<p class="aide">Recherche…</p>`;
  if (!t) return `<p class="alerte">Code inconnu : ce ticket n'a pas été tiré sur notre roue.</p>`;
  const date = s => new Date(s * 1000).toLocaleDateString('fr-FR');
  const lot = `<div class="lot-cadeau"><b>${esc(t.nom)}</b>${t.detail ? `<small>${esc(t.detail)}</small>` : ''}</div>`;
  if (t.statut === 'utilise') return `${lot}<p class="alerte">Déjà utilisé le ${date(t.utilise)}.</p>`;
  if (t.statut === 'expire') return `${lot}<p class="alerte">Ticket expiré depuis le ${date(t.expire)}.</p>`;
  return `${lot}
      <div class="choix-grille">${[['place', '🍽 Sur place'], ['emporter', '🥡 À emporter']].map(([m, n]) => `<button class="choix ${f.mode === m ? 'actif' : ''}" data-a="cadeau-mode" data-m="${m}" aria-pressed="${f.mode === m}">${n}</button>`).join('')}</div>
      <label class="champ">${f.mode === 'place' ? 'Nom ou numéro de table' : 'Nom du client'} (facultatif)<input type="text" maxlength="20" data-champ="nom-cadeau" value="${esc(f.nom)}" autocomplete="off" enterkeyhint="done"></label>
      <button class="btn principal large" data-a="cadeau-ok" ${f.envoi ? 'disabled' : ''}>${f.envoi ? 'Envoi…' : 'Valider et imprimer en cuisine'}</button>`;
}
function majCadeau() { const z = $app.querySelector('#cadeau-suite'); if (z) z.innerHTML = suiteCadeau(); }
async function chercherCadeau() {
  const f = S.feuille, code = f.code;
  let t;
  try { t = (await api('roue_ticket', { code: 'VN-' + code })).ticket; } catch (e) { toast(e.message, 'alerte'); return; }
  if (S.feuille === f && f.code === code) { f.ticket = t; majCadeau(); }  // seule la suite est redessinée : le clavier reste ouvert
}

/* Réglage des lots de la roue : nom, précision, texte sur la roue, pourcentage (total 100 %). */
const totalRoue = () => Math.round(S.roue.edit.reduce((t, l) => t + (parseFloat(String(l.pct).replace(',', '.')) || 0), 0) * 10) / 10;
function vueRoueLots() {
  const e = S.roue.edit, d = S.roue.data, t = totalRoue();
  const champ = (i, k, label, max, extra = '') => `<label class="champ">${label}<input data-champ="lot" data-i="${i}" data-k="${k}" maxlength="${max}" value="${esc(e[i][k])}" ${extra}></label>`;
  return `<div class="titre-etape"><button class="retour" data-a="roue-annuler" aria-label="Retour">‹</button><h2>Lots de la roue</h2></div>
    ${apercuRoue()}
    <p class="aide">Les flèches ↑ ↓ changent l'ordre des lots : sur la roue, ils se suivent dans le sens des aiguilles d'une montre à partir du haut.</p>
    <p class="aide">Chaque lot occupe une part égale de la roue ; c'est le pourcentage qui décide de sa chance de tomber. Le total doit faire 100 %. Les tickets déjà gagnés ne changent pas.</p>
    ${e.map((l, i) => `<section class="lot-edit">
      <div class="lot-tete"><b>Lot ${i + 1}</b>
        <span class="ordre"><button class="btn petit" data-a="roue-deplacer" data-i="${i}" data-d="-1" ${i === 0 ? 'disabled' : ''} aria-label="Monter ce lot">↑</button><button class="btn petit" data-a="roue-deplacer" data-i="${i}" data-d="1" ${i === e.length - 1 ? 'disabled' : ''} aria-label="Descendre ce lot">↓</button></span>
        <label class="pct" aria-label="Chance de tomber"><input data-champ="lot" data-i="${i}" data-k="pct" inputmode="decimal" maxlength="5" value="${esc(String(l.pct).replace('.', ','))}"> %</label>
        ${e.length > d.min ? `<button class="btn petit danger" data-a="roue-retirer" data-i="${i}" aria-label="Retirer ce lot">✕</button>` : ''}</div>
      ${champ(i, 'nom', 'Nom du gain (sur le ticket)', 60)}
      ${champ(i, 'detail', 'Précision (petit texte sous le nom)', 90)}
      <div class="deux">${champ(i, 'roue1', 'Sur la roue, ligne 1', 16)}${champ(i, 'roue2', 'ligne 2', 18)}</div>
    </section>`).join('')}
    ${e.length < d.max ? `<button class="btn large" data-a="roue-ajouter">+ Ajouter un lot</button>` : ''}
    <div class="total-roue ${Math.abs(t - 100) < 0.05 ? 'ok' : 'ko'}" id="total-roue">Total : <b>${String(t).replace('.', ',')} %</b>${Math.abs(t - 100) < 0.05 ? ' ✓' : ` (il faut 100 %)`}</div>
    <button class="btn large principal" data-a="roue-enregistrer">Enregistrer la roue</button>
    <button class="btn lien" data-a="roue-annuler">Annuler</button>`;
}
/* Aperçu : la vraie page /jeu, en mode « roue seule », dans un cadre ; on lui envoie les lots affichés. */
const apercuRoue = () => `<div class="apercu-roue"><iframe src="/jeu/?apercu=1" title="Aperçu de la roue" loading="lazy"></iframe>
  <p class="aide">Aperçu de la roue telle que les clients la verront${S.roue.edit ? ' (mis à jour pendant la saisie, avant d\'enregistrer)' : ''}. Touchez-la pour un tour d'essai.</p></div>`;
function lotsApercu() {
  const lots = (S.roue.edit || (S.roue.data && S.roue.data.lots) || []).map(l => ({ nom: l.nom, detail: l.detail,
    roue1: l.roue1 || String(l.nom || '').slice(0, 16), roue2: l.roue2 || '', pct: parseFloat(String(l.pct).replace(',', '.')) || 0 }));
  const pcts = lots.map(l => l.pct), min = Math.min(...pcts);
  const rare = lots.length >= 3 && pcts.filter(p => p === min).length === 1;  // même règle que le serveur : le plus rare en or
  return lots.map(l => Object.assign(l, { rare: rare && l.pct === min }));
}
function envoyerApercu() {
  const f = $app.querySelector('.apercu-roue iframe');
  if (f && f.contentWindow) f.contentWindow.postMessage({ type: 'vnp-roue-lots', lots: lotsApercu() }, location.origin);
}
$app.addEventListener('toggle', e => { if (e.target.classList && e.target.classList.contains('roue-voir')) S.roue.voir = e.target.open; }, true);
window.addEventListener('message', e => { if (e.origin === location.origin && e.data && e.data.type === 'vnp-apercu-pret') envoyerApercu(); });
function majTotalRoue() {
  const el = $app.querySelector('#total-roue'); if (!el) return;
  const t = totalRoue(), ok = Math.abs(t - 100) < 0.05;
  el.className = 'total-roue ' + (ok ? 'ok' : 'ko');
  el.innerHTML = `Total : <b>${String(t).replace('.', ',')} %</b>${ok ? ' ✓' : ' (il faut 100 %)'}`;
}
async function chargerRoue() {
  const q = S.roue.q.trim();
  try {
    const j = await api('roue', { q });
    if (S.roue.q.trim() !== q) return;
    const pareil = JSON.stringify(j) === JSON.stringify(S.roue.data);  // rien de neuf : on ne redessine pas (l'aperçu ne clignote pas)
    S.roue.data = j;
    if (pareil || S.roue.edit || (S.roue.suppr && saisieEnCours())) return;  // on n'efface pas le PIN en cours de saisie
    if (S.vue === 'roue' && !saisieEnCours()) rendre(); else majRoue();
  } catch (e) { toast(e.message, 'alerte'); }
}
/* Met à jour la liste sans faire perdre le curseur du champ de recherche. */
function majRoue() {
  const champ = $app.querySelector('[data-champ="q-roue"]');
  if (!champ || S.vue !== 'roue' || S.roue.edit) return;
  const zone = document.createElement('div'); zone.innerHTML = vueRoue();
  const liste = zone.querySelector('.gains, .vide'), ancienne = $app.querySelector('main .gains, main .vide');
  if (liste && ancienne) ancienne.replaceWith(liste);
}

/* ---------- écran cuisine ---------- */
/* Boissons, cocktails, vins, café, thé : la cuisine ne les prépare pas, ils restent sur l'appli (table, archives). */
const estBoisson = l => !!l.boisson || l.cat === 'boissons';
/** Ne part pas en cuisine : boissons, glaces, nougat (servis en salle). */
const horsCuisine = l => estBoisson(l) || !!l.hors_cuisine || !!l.retire;
const txtRetire = l => `✕ retiré${l.retire_par ? ' par ' + esc(l.retire_par) : ' par le serveur'}${l.retire_a ? ' à ' + esc(l.retire_a.replace(':', 'h')) : ''}`;
const ligneRetiree = (l, c, i) => `<li class="retire"><span class="txt"><s><b>${l.qte}×</b> ${esc(l.nom)}</s> <span class="tag-retire">${txtRetire(l)}</span></span>${c ? `<button class="mini remettre" data-a="remettre-ligne" data-id="${c.id}" data-i="${i}" aria-label="Remettre">↺ Remettre</button>` : ''}</li>`;
const horsCuisinePlat = p => !!p && (!!p.boisson || !!p.hors_cuisine);
const pourCuisine = c => c.cuisine !== 0;
const lignesCuisine = c => c.lignes.filter(l => !horsCuisine(l) && !l.suivre);

function minutes(c) { return Math.max(0, Math.floor((Date.now() / 1000 - c.cree) / 60)); }

function carteCommande(c) {
  const m = minutes(c);
  const tk = c.ticket ? { attente: 'ticket en attente', envoye: 'ticket envoyé', imprime: 'ticket imprimé ✓', erreur: 'ticket NON imprimé', expire: 'ticket non imprimé' }[c.ticket.etat] : '';
  const emp = c.mode === 'emporter', N = numerosMenus(cmdsSeance(c));
  return `<article class="cmd etat-${c.etat} ${emp ? 'emp' : ''} ${c.etat === 'en_cours' ? (m >= 20 ? 'retard' : m >= 10 ? 'tiede' : '') : ''}">
    <header>
      ${etiquette(c)}
      <h3>${emp ? esc(c.table_nom) : `<button class="lien-table" data-a="voir-table" data-t="${esc(c.table_nom)}">${esc(nomTable(c.table_nom))}</button>`}${c.suite ? ' <span class="suite">SUITE</span>' : ''}</h3>
      <span class="meta">n° ${c.numero} · ${c.heure}${c.couverts ? ` · ${c.couverts} couv.` : ''}${c.serveur ? ` · ${esc(c.serveur)}` : ''}</span>
      <span class="depuis">${c.etat === 'en_cours' ? (m ? m + ' min' : 'à l\'instant') : c.etat === 'prete' ? 'prête' : c.etat === 'servie' ? (emp ? 'remise' : 'servie') : 'annulée'}</span>
    </header>
    ${emp && c.retrait ? `<p class="retrait">Retrait à ${c.retrait.replace(':', 'h')}</p>` : ''}
    <ul>${blocsMenus(c.lignes.map((l, i) => ({ l, html: l.retire && !estBoisson(l) && !estDessert(l) && !l.hors_cuisine ? ligneRetiree(l, c, i) : horsCuisine(l) || estDessert(l) ? '' : ligneCuisine(c, l, i, false, '') })).filter(x => x.html), N).join('')}</ul>
    ${blocSalle(c, N)}
    ${c.note ? `<p class="rq">Note : ${esc(c.note)}</p>` : ''}
    <footer>
      ${c.etat === 'en_cours' ? `<button class="btn principal" data-a="statut" data-id="${c.id}" data-e="prete">Prête</button>` : ''}
      ${c.etat === 'prete' ? `<button class="btn" data-a="statut" data-id="${c.id}" data-e="servie">${emp ? 'Remise' : 'Servie'}</button>` : ''}
      <button class="btn" data-a="apercu" data-id="${c.id}">🧾 Ticket</button>
      <button class="btn" data-a="actions" data-id="${c.id}" aria-label="Plus d'actions">⋯</button>
      ${tk ? `<small class="tk tk-${c.ticket.etat}">${tk}</small>` : ''}
    </footer>
  </article>`;
}

/** Menu d'origine, options et remarque d'un plat, sous son nom (plats à suivre compris). */
const detailLigne = (l, menu = l.menu) => `${menu ? `<span class="opt menu-de">${esc(menu)}</span>` : ''}${l.options && l.options.length ? `<span class="opt">${esc(l.options.join(' · '))}</span>` : ''}${l.note ? `<span class="rq">! ${esc(l.note)}</span>` : ''}`;
/** Ligne de la carte cuisine : case « donné » à cocher/décocher + ✕ pour retirer l'article. */
const ligneCuisine = (c, l, i, salle, menu) => {
  if (l.suivre) return `<li class="attente"><span class="tag-suivre">⏸ à suivre</span> <b>${l.qte}×</b> ${esc(l.nom)}${detailLigne(l, menu)}</li>`;
  const fait = (c.faits || []).includes(i);
  return `<li class="coch ${l.id === '__perso' ? 'perso' : ''} ${fait ? 'fait' : ''} ${salle ? 'salle' : ''}" data-a="fait" data-id="${c.id}" data-i="${i}" role="checkbox" aria-checked="${fait}"><span class="case" aria-hidden="true">${fait ? '✓' : ''}</span><span class="txt">${salle ? '<span class="tag-salle">salle</span> ' : ''}<b>${l.qte}×</b> ${esc(l.nom)}${detailLigne(l, menu)}${fait ? '<span class="tag-donne">donné</span>' : ''}</span>${l.a_demander ? '' : `<button class="mini x" data-a="retirer-ligne" data-id="${c.id}" data-i="${i}" aria-label="Retirer ${esc(l.nom)}">✕</button>`}</li>`;
};
/** Dessert : catégories glaces / desserts, ou étape « Dessert » d'un menu éclaté. */
function estDessert(l) {
  if (['desserts', 'glaces'].includes(l.cat)) return true;
  if (!l.menu) return false;
  let p = null; S.carte && S.carte.place.categories.forEach(k => k.plats.forEach(x => { if (x.id === l.id) p = x; }));
  const part = p && p.choix && partsMenu(p)[l.part || 0];
  return !!part && p.choix[part[0]].label === 'Dessert';
}
/** Boissons puis desserts servis en salle : regroupés sous les plats, pour info (jamais imprimés). */
function blocSalle(c, N) {
  const bois = [], desserts = [], salle = [];
  c.lignes.forEach((l, i) => {
    if (l.retire) { const r = ligneRetiree(l, c, i); if (estBoisson(l)) bois.push(r); else if (estDessert(l)) desserts.push(r); else if (l.hors_cuisine) salle.push(r); return; }
    if (horsCuisine(l) && estBoisson(l)) bois.push(ligneCuisine(c, l, i, false, nomMenu(l, N)));
    else if (estDessert(l)) desserts.push(ligneCuisine(c, l, i, horsCuisine(l), nomMenu(l, N)));
    else if (horsCuisine(l)) salle.push(ligneCuisine(c, l, i, false, nomMenu(l, N)));
  });
  return (desserts.length ? `<div class="bloc-salle bloc-desserts"><b>🍮 Desserts</b><ul>${desserts.join('')}</ul></div>` : '')
    + (bois.length ? `<div class="bloc-salle"><b>🍷 Boissons</b><ul>${bois.join('')}</ul></div>` : '')
    + (salle.length ? `<div class="bloc-salle"><b>🍨 Servi en salle</b><ul>${salle.join('')}</ul></div>` : '');
}

/** Écran cuisine (tablette) seulement si cet appareil est déclaré « tablette de la cuisine » ; sinon vue Service pour le serveur. */
const ecranCuisine = () => LS.get('mode_cuisine', false);
const toutDonne = c => c.lignes.every((l, i) => horsCuisine(l) || l.suivre || (c.faits || []).includes(i));

/** Vue Service (téléphone du serveur) : une carte compacte par table installée, tous les envois réunis. */
function vueService() {
  const filtre = S.filtre, sv = serviceActuel();
  const tables = new Map();
  if (filtre !== 'emporter') S.commandes.filter(c => c.mode !== 'emporter' && !c.liberee && c.etat !== 'annulee' && c.service === sv)
    .forEach(c => { if (!tables.has(c.table_nom)) tables.set(c.table_nom, []); tables.get(c.table_nom).push(c); });
  const emp = filtre === 'place' ? [] : S.commandes.filter(c => c.mode === 'emporter' && (c.etat === 'en_cours' || c.etat === 'prete'));
  // La table dont on vient de prendre la commande en premier (ajouts compris) ; « Envoyer la suite » ne fait pas bouger les cartes.
  const prise = cmds => Math.max(0, ...cmds.filter(c => !c.lignes.length || !c.lignes.every(l => l.annonce)).map(c => c.id));
  const tri = [...tables.entries()].sort((a, b) => prise(b[1]) - prise(a[1]));
  const cartes = tri.map(([t, cmds]) => carteService(cmds, t)).concat(emp.map(c => carteService([c])));
  return `
    <div class="outils">
      <div class="filtres">
        <button class="puce ${!filtre ? 'active' : ''}" data-a="filtre" data-f="">Tout</button>
        <button class="puce ${filtre === 'place' ? 'active' : ''}" data-a="filtre" data-f="place">Sur place</button>
        <button class="puce ${filtre === 'emporter' ? 'active' : ''}" data-a="filtre" data-f="emporter">À emporter</button>
      </div>
      <button class="btn petit" data-a="voir-tickets">🧾 Tickets cuisine</button>
      <button class="btn petit" data-a="voir-epuises">⛔ Épuisés${S.epuises.length ? ` (${nbEpuises()})` : ''}</button>
    </div>
    ${cartes.length ? `<div class="mur mur-service">${cartes.join('')}</div>` : '<p class="vide">Aucune table en cours.</p>'}`;
}
const serveursDe = cmds => [...new Set(cmds.map(c => (c.serveur || '').trim()).filter(Boolean))];
const tagServeur = cmds => { const n = serveursDe(cmds); return n.length ? `<span class="tag-serveur">👤 ${esc(n.join(', '))}</span>` : ''; };
function carteService(cmds, t) {
  cmds = [...cmds].sort((a, b) => a.id - b.id);
  const c0 = cmds[0], emp = c0.mode === 'emporter';
  const debut = Math.min(...cmds.map(c => c.cree)), m = Math.max(0, Math.floor((Date.now() / 1000 - debut) / 60));
  const plats = [], desserts = [], bois = [], salle = [];
  let total = 0, donnes = 0, attente = 0;
  const N = numerosMenus(cmds);
  cmds.forEach(c => c.lignes.forEach((l, i) => {
    const dansBloc = !(estBoisson(l) && !l.a_demander) && !estDessert(l) && !l.hors_cuisine;  // plats : dans le bloc de leur menu ; desserts et boissons : le nom du menu en dessous
    const r = l.retire ? ligneRetiree(l, c, i) : ligneCuisine(c, l, i, estDessert(l) && horsCuisine(l), dansBloc ? '' : nomMenu(l, N));
    if (!l.retire && !l.a_demander) { if (l.suivre) attente++; else { total++; if ((c.faits || []).includes(i)) donnes++; } }
    if (estBoisson(l) && !l.a_demander) bois.push(r); else if (estDessert(l)) desserts.push(r); else if (l.hors_cuisine) salle.push(r); else plats.push({ l, html: r });
  }));
  const bloc = (titre, cls, lignes) => lignes.length ? `<div class="bloc-salle ${cls}"><b>${titre}</b><ul>${lignes.join('')}</ul></div>` : '';
  const couv = Math.max(0, ...cmds.map(c => c.couverts || 0));
  const dem = emp ? 0 : dessertsADemander(t).reduce((s, x) => s + x.l.qte, 0);
  return `<article class="cmd service ${total && donnes === total ? 'tout-donne' : ''} ${emp ? 'emp' : ''}">
    <header>
      ${emp ? etiquette(c0) : ''}
      <h3>${emp ? esc(c0.table_nom) : `<button class="lien-table" data-a="voir-table" data-t="${esc(t)}">${esc(nomTable(t))}</button>`} ${tagServeur(cmds)}</h3>
      <span class="meta">${emp ? (c0.retrait ? 'retrait ' + c0.retrait.replace(':', 'h') : 'dès que prêt') : `${couv ? couv + ' couv. · ' : ''}${cmds.length} envoi${cmds.length > 1 ? 's' : ''}`} · ${m} min</span>
      <span class="depuis compteur">${total ? `${donnes}/${total} donné${donnes > 1 ? 's' : ''}` : ''}</span>
    </header>
    ${dem ? `<button class="btn large demander-desserts" data-a="desserts-table" data-t="${esc(t)}">🍨 Choisir ${dem > 1 ? `les desserts (${dem})` : 'le dessert'}</button>` : ''}
    ${plats.length ? `<ul>${blocsMenus(plats, N).join('')}</ul>` : ''}
    ${bloc('🍮 Desserts', 'bloc-desserts', desserts)}${bloc('🍷 Boissons', '', bois)}${bloc('🍨 Servi en salle', '', salle)}
    ${cmds.filter(c => c.note).map(c => `<p class="rq">Note : ${esc(c.note)}</p>`).join('')}
    <footer>
      ${attente ? `<button class="btn feu" data-a="envoyer-suite" data-t="${esc(t)}">🔥 Envoyer la suite (${attente})</button>` : ''}
      ${emp ? `<button class="btn principal" data-a="statut" data-id="${c0.id}" data-e="servie">${c0.canal === 'uber' ? 'Remise au livreur' : 'Remise'}</button><button class="btn" data-a="apercu" data-id="${c0.id}" aria-label="Voir le ticket">🧾</button><button class="btn danger" data-a="suppr-emporter" data-id="${c0.id}" data-nom="${esc(c0.table_nom)}" aria-label="Supprimer la commande de ${esc(c0.table_nom)}">🗑</button>`
        : `<button class="btn" data-a="ajouter-table" data-t="${esc(t)}">＋ Ajouter</button><button class="btn" data-a="voir-tickets" data-t="${esc(t)}" data-ids="${cmds.map(c => c.id).join(',')}">🧾 Tickets</button><button class="btn" data-a="voir-table" data-t="${esc(t)}" aria-label="Fiche de la table">⋯</button><button class="btn danger" data-a="annuler-table" data-t="${esc(t)}" aria-label="Annuler ${esc(nomTable(t))} sans archiver">🗑</button>`}
    </footer>
  </article>`;
}

function vueCuisine() {
  const filtre = S.filtre;
  const garde = c => (!filtre || (c.mode || 'place') === filtre);
  const actives = S.commandes.filter(c => (c.etat === 'en_cours' || c.etat === 'prete') && garde(c)).sort((a, b) => a.id - b.id);
  const finies = S.commandes.filter(c => (c.etat === 'servie' || c.etat === 'annulee') && garde(c));
  const son = LS.get('son', true);
  return `
    <div class="outils">
      <div class="filtres">
        <button class="puce ${!filtre ? 'active' : ''}" data-a="filtre" data-f="">Tout</button>
        <button class="puce ${filtre === 'place' ? 'active' : ''}" data-a="filtre" data-f="place">Sur place</button>
        <button class="puce ${filtre === 'emporter' ? 'active' : ''}" data-a="filtre" data-f="emporter">À emporter</button>
      </div>
      <button class="btn petit" data-a="voir-epuises">⛔ Épuisés${S.epuises.length ? ` (${nbEpuises()})` : ''}</button>
      <button class="btn petit" data-a="son">${son ? '🔔 Son activé' : '🔕 Son coupé'}</button>
    </div>
    ${aPreparer(actives)}
    ${actives.length ? `<div class="mur">${actives.map(carteCommande).join('')}</div>` : '<p class="vide">Aucune commande en cours.</p>'}
    ${finies.length ? `<button class="btn lien" data-a="terminees">${S.terminees ? 'Masquer' : 'Voir'} les ${finies.length} commande${finies.length > 1 ? 's' : ''} terminée${finies.length > 1 ? 's' : ''} aujourd'hui</button>
      ${S.terminees ? `<div class="mur finies">${finies.map(carteCommande).join('')}</div>` : ''}` : ''}`;
}

/** Bandeau « à préparer » : total de chaque plat encore à faire, toutes commandes confondues. */
function aPreparer(cmds) {
  const m = new Map();
  cmds.filter(c => c.etat === 'en_cours').forEach(c => c.lignes.forEach((l, i) => {
    if (horsCuisine(l) || l.suivre || (c.faits || []).includes(i)) return;
    m.set(l.nom, (m.get(l.nom) || 0) + l.qte);
  }));
  if (m.size < 2) return '';
  return `<p class="a-preparer"><b>À préparer :</b> ${[...m.entries()].sort((a, b) => b[1] - a[1]).map(([n, q]) => `<span>${q}× ${esc(n)}</span>`).join('')}</p>`;
}

/* Impression navigateur (tablette reliée à une imprimante, ou PDF) : un ticket simple. */
function imprimerEcran(c) {
  const w = window.open('', '_blank', 'width=400,height=600');
  if (!w) { toast('Autorisez les fenêtres pour imprimer.', 'alerte'); return; }
  w.document.write(`<!doctype html><meta charset="utf-8"><title>Ticket</title><style>
    body{font:14px/1.35 monospace;width:72mm;margin:0 auto}h1{font-size:26px;text-align:center;margin:.2em 0}
    p{text-align:center;margin:0 0 .5em}li{font-size:17px;font-weight:bold;margin:.3em 0}small{display:block;font-weight:normal;font-size:13px;padding-left:1.5em}ul{list-style:none;padding:0;border-top:1px dashed;border-bottom:1px dashed}</style>
    ${c.mode === 'emporter' ? `<p><b>${libGenre(c).toUpperCase()}</b></p>` : ''}
    <h1>${c.suite ? 'SUITE · ' : ''}${esc(c.mode === 'emporter' ? c.table_nom : nomTable(c.table_nom)).toUpperCase()}</h1>
    <p>n° ${c.numero} · ${c.heure}${c.couverts ? ' · ' + c.couverts + ' couv.' : ''}${c.retrait ? ' · retrait ' + c.retrait.replace(':', 'h') : ''}</p>
    <ul>${lignesCuisine(c).map(l => `<li>${l.qte} × ${esc(l.nom)}${l.options.map(o => `<small>&gt; ${esc(o)}</small>`).join('')}${l.note ? `<small>! ${esc(l.note)}</small>` : ''}</li>`).join('')}</ul>
    ${c.note ? `<p><b>NOTE : ${esc(c.note)}</b></p>` : ''}`);
  w.document.close(); w.focus(); w.print();
}

/* ---------- réglages ---------- */
/* ---------- statistiques des plats (Réglages) ---------- */
const isoJour = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function bornesStats() {
  const st = S.stats, auj = new Date(), d = new Date();
  if (st.periode === 'perso') return [st.du || isoJour(auj), st.au || isoJour(auj)];
  if (st.periode === 'mois') return [isoJour(new Date(auj.getFullYear(), auj.getMonth(), 1)), isoJour(auj)];
  if (st.periode === 'moisp') return [isoJour(new Date(auj.getFullYear(), auj.getMonth() - 1, 1)), isoJour(new Date(auj.getFullYear(), auj.getMonth(), 0))];
  d.setDate(d.getDate() - (+st.periode - 1));
  return [isoJour(d), isoJour(auj)];
}
async function chargerStats() {
  const [du, au] = bornesStats();
  S.stats.charge = true; if (S.vue === 'reglages') rendre();
  try { S.stats.data = await api('stats', { du, au }); } catch (e) { toast(e.message, 'alerte'); }
  S.stats.charge = false; if (S.vue === 'reglages') rendre();
}
function vueStats() {
  const st = S.stats, d = st.data;
  const cles = ['midi_place', 'midi_emporter', 'midi_uber', 'soir_place', 'soir_emporter', 'soir_uber'].filter(k => (!st.service || k.startsWith(st.service)) && (!st.mode || k.endsWith(st.mode)));
  const somme = o => cles.reduce((a, k) => a + (o[k] || 0), 0);
  const puce = (champ, v, txt) => `<button class="puce ${st[champ] === v ? 'active' : ''}" data-a="stats-f" data-f="${champ}" data-v="${v}">${txt}</button>`;
  let corps = '<p class="vide petit">Chargement…</p>';
  if (d) {
    const lignes = d.plats.filter(p => p.type === st.type).map(p => ({ nom: p.nom, q: somme(p.q), ca: somme(p.ca), midi: (p.q.midi_place || 0) + (p.q.midi_emporter || 0) + (p.q.midi_uber || 0), soir: (p.q.soir_place || 0) + (p.q.soir_emporter || 0) + (p.q.soir_uber || 0), place: (p.q.midi_place || 0) + (p.q.soir_place || 0), emp: (p.q.midi_emporter || 0) + (p.q.soir_emporter || 0), uber: (p.q.midi_uber || 0) + (p.q.soir_uber || 0) }))
      .filter(p => p.q > 0).sort((a, b) => b.q - a.q || b.ca - a.ca);
    const max = lignes.length ? lignes[0].q : 1, totQ = lignes.reduce((a, p) => a + p.q, 0);
    const ca = somme(d.total.ca), nbC = somme(d.total.commandes), couv = cles.filter(k => k.endsWith('place')).reduce((a, k) => a + (d.total.couverts[k] || 0), 0);
    corps = `<p class="chiffres"><span><b>${nbC}</b> commande${nbC > 1 ? 's' : ''}</span><span><b>${euro(ca)}</b> indicatif</span>${couv ? `<span><b>${couv}</b> couverts · ${euro(ca / Math.max(1, couv))} / couvert</span>` : ''}<span>${d.total.jours} jour${d.total.jours > 1 ? 's' : ''} d'ouverture</span></p>
      ${!lignes.length ? '<p class="vide petit">Aucune vente sur cette période.</p>' : `<ol class="stats-liste">${lignes.map((p, i) => `<li class="barre-top"><span style="width:${Math.round(p.q / max * 100)}%"></span>
        <i>${i + 1}.</i> <b>${p.q}×</b> ${esc(p.nom)}<small>${Math.round(p.q / totQ * 100)} %${p.ca ? ' · ' + euro(p.ca) : ''}${!st.service ? ` · midi ${p.midi} / soir ${p.soir}` : ''}${!st.mode ? ` · sur place ${p.place} / emporter ${p.emp}${p.uber ? ` / Uber ${p.uber}` : ''}` : ''}</small></li>`).join('')}</ol>`}
      ${st.type === 'plat' ? '<p class="aide">Les plats pris dans un menu sont comptés ici ; le prix du menu est dans l\'onglet « Menus ».</p>' : ''}`;
  }
  const [du, au] = bornesStats();
  return `
    <div class="puces">${puce('periode', '1', "Aujourd'hui")}${puce('periode', '7', '7 jours')}${puce('periode', '30', '30 jours')}${puce('periode', 'mois', 'Ce mois-ci')}${puce('periode', 'moisp', 'Mois dernier')}${puce('periode', 'perso', 'Dates…')}</div>
    ${st.periode === 'perso' ? `<div class="puces stats-dates"><label>Du <input type="date" class="puce" data-a="stats-du" value="${du}"></label><label>au <input type="date" class="puce" data-a="stats-au" value="${au}"></label></div>` : `<p class="aide">Du ${dateCourte(du)} au ${dateCourte(au)}</p>`}
    <div class="puces">${puce('service', '', 'Midi + soir')}${puce('service', 'midi', 'Midi')}${puce('service', 'soir', 'Soir')}</div>
    <div class="puces">${puce('mode', '', 'Tout')}${puce('mode', 'place', 'Sur place')}${puce('mode', 'emporter', 'À emporter')}${puce('mode', 'uber', 'Uber Eats')}</div>
    <div class="puces">${puce('type', 'plat', 'Plats')}${puce('type', 'menu', 'Menus')}${puce('type', 'boisson', 'Boissons')}</div>
    ${st.charge && d ? '<p class="aide">Mise à jour…</p>' : ''}${corps}
    ${d && d.depuis ? `<p class="aide">Statistiques comptées depuis la remise à zéro du ${new Date(d.depuis * 1000).toLocaleString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}.</p>` : ''}
    <button class="btn danger" data-a="stats-raz">Remettre les statistiques à zéro…</button>`;
}

/** Réglages › Gérer la carte : une carte par onglet (sur place, à emporter, Uber Eats). */
const NOMS_CARTES = { place: 'Sur place', emporter: 'À emporter', uber: 'Uber Eats' };
function vueGestionCarte() {
  const k = S.gestion.carte, c = S.carte[k];
  if (!c) return '<p class="aide">Carte indisponible.</p>';
  const nb = f => c.categories.reduce((n, cat) => n + cat.plats.filter(f).length, 0);
  return `<div class="filtres onglets-carte">${Object.keys(NOMS_CARTES).map(x => `<button class="puce ${x === k ? 'active' : ''}" data-a="gc-carte" data-k="${x}">${NOMS_CARTES[x]}</button>`).join('')}</div>
    <p class="aide">${k === 'uber' ? 'Carte Uber Eats : la carte à emporter, avec ses propres changements. ' : ''}<b>⏸ Pause</b> : l'article reste affiché mais grisé et ne peut plus être commandé, jusqu'à « Reprendre ». <b>🗑 Supprimer</b> : il disparaît de la prise de commande (↺ pour le remettre).${k === 'emporter' ? ' Valable aussi pour la commande en ligne.' : ''}</p>
    <p class="chiffres"><span><b>${nb(p => p.ajout && !p.supprime)}</b> ajouté(s)</span><span><b>${nb(p => p.pause && !p.supprime)}</b> en pause</span><span><b>${nb(p => p.supprime)}</b> supprimé(s)</span></p>
    ${c.categories.map(cat => `<details class="gc-cat" data-gc="${esc(cat.id)}" ${S.gestion.cats.includes(cat.id) ? 'open' : ''}><summary><b>${esc(cat.nom)}</b> <small>${cat.plats.filter(p => !p.supprime).length} article(s)${cat.plats.some(p => p.pause && !p.supprime) ? ' · ⏸ ' + cat.plats.filter(p => p.pause && !p.supprime).length : ''}</small></summary>
      <ul class="gc-liste">${cat.plats.map(p => `<li class="${p.supprime ? 'supprime' : p.pause ? 'pause' : ''}">
        <span class="gc-nom">${esc(p.nom)}${p.ajout ? ' <span class="tag-ajout">ajouté</span>' : ''}${p.modif && !p.ajout ? ' <span class="tag-ajout">modifié</span>' : ''}${p.pause && !p.supprime ? ' <span class="tag-pause">en pause</span>' : ''}${p.supprime ? ' <span class="tag-retire">supprimé</span>' : ''}<small>${p.prix != null ? euro(p.prix) : ''}${p.choix ? ` · ${p.choix.length} étape${p.choix.length > 1 ? 's' : ''} au choix` : ''}</small></span>
        <span class="gc-actions">${p.supprime ? `<button class="btn petit" data-a="gc" data-act="restaurer" data-id="${p.id}">↺ Remettre</button>`
          : `<button class="btn petit" data-a="gc-modifier" data-id="${p.id}" aria-label="Modifier ${esc(p.nom)}">✎</button><button class="btn petit" data-a="gc" data-act="${p.pause ? 'reprendre' : 'pause'}" data-id="${p.id}">${p.pause ? '▶ Reprendre' : '⏸ Pause'}</button><button class="btn petit danger-doux" data-a="gc" data-act="supprimer" data-id="${p.id}" data-nom="${esc(p.nom)}" data-ajout="${p.ajout ? 1 : ''}" aria-label="Supprimer ${esc(p.nom)}">🗑</button>`}</span></li>`).join('')}</ul>
      <button class="btn petit" data-a="gc-ajouter" data-cat="${esc(cat.id)}" data-nomcat="${esc(cat.nom)}">＋ Ajouter un article dans « ${esc(cat.nom)} »</button></details>`).join('')}`;
}
// Garder ouvertes les catégories dépliées dans « Gérer la carte » malgré les rafraîchissements.
document.addEventListener('toggle', e => {
  const d = e.target; if (!d.matches || !d.matches('.gc-cat')) return;
  const k = d.dataset.gc, l = S.gestion.cats.filter(x => x !== k);
  S.gestion.cats = d.open ? [...l, k] : l;
}, true);
/** Recopie les champs de la feuille « Modifier l'article » dans S.feuille.edit (avant un nouveau rendu). */
function lireEdit() {
  const e = S.feuille && S.feuille.edit; if (!e) return;
  $app.querySelectorAll('.feuille .me').forEach(inp => {
    const k = inp.dataset.k.split('.');
    if (k.length === 1) e[k[0]] = inp.value;
    else if (k.length === 3) e.choix[+k[1]].label = inp.value;
    else e.choix[+k[1]].options[+k[3]][k[4]] = inp.type === 'checkbox' ? inp.checked : inp.value;
  });
}
document.addEventListener('toggle', e => {
  if (e.target.matches && e.target.matches('.tickets-table') && S.feuille) S.feuille.ticketsOuvert = e.target.open;
}, true);
async function rechargerCarte() {
  const c = await api('carte'); S.carte = c; S.tables = c.tables || S.tables; carteActive.memo = null;
}

function vueReglages() {
  const r = S.reglages;
  const cuisine = LS.get('mode_cuisine', false);
  const imp = r && r.imprimante;
  return `<section class="reglages">

    <h2>Cet appareil</h2>
    <label class="interrupteur"><input type="checkbox" data-a="mode-cuisine" ${cuisine ? 'checked' : ''}><span>Tablette de la cuisine</span>
      <small>S'ouvre sur l'écran Cuisine, sonne à chaque nouvelle commande et garde l'écran allumé.</small></label>
    <label class="interrupteur"><input type="checkbox" data-a="son-case" ${LS.get('son', true) ? 'checked' : ''}><span>Son</span>
      <small>Cuisine : sonnerie à chaque commande. Serveur : sonnerie quand une de ses commandes est prête.</small></label>
    <label class="champ">Prénom du serveur (imprimé sur le ticket)<input type="text" maxlength="20" data-champ="serveur" value="${esc(LS.get('serveur', ''))}"></label>
    <p class="aide">Astuce : dans le navigateur, « Ajouter à l'écran d'accueil » pour ouvrir l'appli comme une application.</p>

    <h2>Imprimante en cuisine <small>(facultatif)</small></h2>
    ${!r ? '<p>Chargement…</p>' : `
    <label class="interrupteur"><input type="checkbox" data-a="mode-test" ${r.mode_test ? 'checked' : ''}><span>🧪 Mode test : ne rien imprimer</span>
      <small>Les tickets sont seulement affichés (tickets virtuels, bouton 🧾). Ceux créés pendant le test ne s'imprimeront jamais, même après l'arrêt du mode test.</small></label>
    <label class="interrupteur"><input type="checkbox" data-a="imprimante-active" ${r.imprimante_active ? 'checked' : ''}><span>Imprimer un ticket pour chaque commande</span>
      <small>L'imprimante, reliée au réseau du restaurant, vient chercher les tickets sur le site toute seule.</small></label>
    <div class="bloc">
      <p><b>Epson TM-m30III</b>, une seule fois :</p>
      <ol class="etapes-imp">
        <li>Wi-Fi : installez l'appli <em>Epson TM Utility</em> sur un téléphone et reliez l'imprimante au Wi-Fi du restaurant (papier 80 mm, réglage d'origine).</li>
        <li>Une fois reliée, elle imprime une feuille avec son adresse IP (sinon : imprimante éteinte, maintenez <em>Feed</em> en l'allumant).</li>
        <li>Tapez cette adresse dans le navigateur d'un ordinateur ou téléphone du même Wi-Fi, puis <em>Administrator Login</em> (mot de passe : étiquette au dos de l'imprimante).</li>
        <li><em>TM-i Settings › Services › Server Direct Print</em> : cochez <em>Enable</em> et recopiez :</li>
      </ol>
      <dl><dt>URL</dt><dd><code>${esc(r.imprimante_url)}</code></dd><dt>ID</dt><dd><code>${esc(r.imprimante_id)}</code></dd><dt>Intervalle</dt><dd>3 secondes</dd></dl>
      <p class="aide">Puis <em>Apply</em> et redémarrage de l'imprimante. Si un écran demande le « Device ID », il doit rester <code>local_printer</code>. Quand l'état passe à « en ligne », touchez « Imprimer un ticket de test ».</p>
      <p class="aide"><b>Alerte papier :</b> l'appli prévient à chaque ticket. Pour être prévenu aussi entre deux tickets, activez au même endroit <em>Status Notification</em> avec la même URL, le même ID et un intervalle de 30 secondes.</p>
      <p>État : ${imp.jamais_vue ? 'jamais connectée' : imp.en_ligne ? '<b class="ok">en ligne</b>' : '<b class="ko">hors ligne</b>'}${imp.derniere_visite ? ` (dernier contact ${new Date(imp.derniere_visite * 1000).toLocaleString('fr-FR')})` : ''}</p>
      <button class="btn" data-a="test">Imprimer un ticket de test</button>
      <label class="interrupteur"><input type="checkbox" data-a="sans-accents" ${r.sans_accents ? 'checked' : ''}><span>Tickets sans accents</span><small>À cocher seulement si les accents s'impriment mal.</small></label>
    </div>`}

    <h2>Roue des avis Google</h2>
    <p class="aide">Code PIN que le personnel tape sur le téléphone du client pour valider un gain (4 à 8 chiffres). Ne le donnez pas aux clients.
      ${r ? (r.roue_pin ? '<b class="ok">PIN choisi.</b>' : '<b class="ko">Pas encore de PIN.</b>') : ''}</p>
    <label class="champ">${r && r.roue_pin ? 'Nouveau code PIN' : 'Code PIN'}<input type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" data-champ="roue-pin" autocomplete="off"></label>
    <button class="btn" data-a="roue-pin">Enregistrer le PIN</button>
    <p class="aide">Pour vos essais : la roue retient chaque téléphone. Ce bouton efface le ticket de <b>ce</b> téléphone pour pouvoir rejouer (les clients n'y ont pas accès).</p>
    <button class="btn" data-a="roue-rejouer">Rejouer à la roue sur ce téléphone</button>
    <p class="aide">Remise à zéro : chaque téléphone qui a déjà joué peut rejouer <b>une</b> fois. Les gains déjà gagnés restent valables.
      ${S.roue && S.roue.data && S.roue.data.tour ? `Dernière remise à zéro : ${new Date(S.roue.data.tour * 1000).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}.` : ''}</p>
    ${S.roue.tourPin ? `<div class="gain-suppr"><label>Code PIN du personnel, pour que tout le monde puisse rejouer une fois<input class="pin-roue" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off"></label>
      <button class="btn petit" data-a="roue-nouveau-tour-non">Annuler</button><button class="btn petit principal" data-a="roue-nouveau-tour-ok">Confirmer</button></div>`
      : '<button class="btn" data-a="roue-nouveau-tour">Tout le monde peut rejouer une fois</button>'}

    <h2>Sécurité</h2>
    <details><summary>Changer le mot de passe</summary>
      <label class="champ">Mot de passe actuel<input type="password" data-champ="ancien" autocomplete="current-password"></label>
      <label class="champ">Nouveau mot de passe (8 caractères minimum)<input type="password" data-champ="nouveau" autocomplete="new-password"></label>
      <button class="btn" data-a="mdp">Changer (déconnecte tous les appareils)</button>
    </details>
    <button class="btn" data-a="deconnexion">Se déconnecter de cet appareil</button>
    <button class="btn danger" data-a="deconnexion-partout">Déconnecter tous les appareils</button>
    <h2>Carte</h2>
    <button class="btn ouvrir-stats" data-a="gc-ouvrir" aria-expanded="${S.gestion.ouvert}">🍽 Gérer la carte : modifier, ajouter, supprimer, pause <span>${S.gestion.ouvert ? '▾' : '›'}</span></button>
    ${S.gestion.ouvert ? `<div class="bloc-stats gestion">${vueGestionCarte()}</div>` : ''}
    <h2>Autres</h2>
    <button class="btn ouvrir-stats" data-a="stats-ouvrir" aria-expanded="${S.stats.ouvert}">📊 Statistiques des plats <span>${S.stats.ouvert ? '▾' : '›'}</span></button>
    ${S.stats.ouvert ? `<div class="bloc-stats">${vueStats()}</div>` : ''}
    ${r ? `<p class="aide">Données enregistrées ${esc(r.donnees)}.</p>` : ''}
  </section>`;
}


/* ---------- actions ---------- */
/** « enAttente » : le panier avait déjà des plats « à envoyer après » (calculé une seule fois quand on ajoute plusieurs menus ensemble). */
function ajouterLigne(l, enAttente = S.brouillon.lignes.some(x => x.suivre)) {
  const b = S.brouillon;
  if (b.mode === 'place' && enAttente && CATS_SUITE.includes(catLigne(l)) && !horsLigne(l)) l.suivre = true;
  if (l.groupe) { b.lignes.push(l); sauver(); return; }
  const meme = b.lignes.find(x => !!x.suivre === !!l.suivre && x.id === l.id && x.nom === l.nom && x.note === l.note && x.prix === l.prix
    && JSON.stringify(x.choix) === JSON.stringify(l.choix) && JSON.stringify(x.libres || []) === JSON.stringify(l.libres || []) && (x.detail || '') === (l.detail || '')
    && JSON.stringify(x.supps || []) === JSON.stringify(l.supps || []));
  if (meme) meme.qte += l.qte; else b.lignes.push(l);
  sauver();
}

const nouveauGroupe = () => 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** Quantité d'un menu éclaté : toutes ses lignes bougent ensemble (et disparaissent ensemble à 0). */
function changerGroupe(g, d) {
  const b = S.brouillon;
  b.lignes.forEach(x => { if (x.groupe === g) x.qte += d; });
  b.lignes = b.lignes.filter(x => x.groupe !== g || x.qte > 0);
  sauver();
}

/** « + » sur un menu du panier : si son dessert est déjà choisi, le menu ajouté a le sien, « plus tard » (jamais le même d'office). */
function unMenuDePlus(l) {
  const b = S.brouillon, p = plat(l.id), i = p ? etapeDessertDe(p) : -1, tard = i >= 0 ? optionPlusTard(p.choix[i]) : -1;
  if (tard < 0 || l.choix[i] === tard) { changerGroupe(l.groupe, 1); return; }
  const bloc = b.lignes.filter(x => x.groupe === l.groupe), groupe = nouveauGroupe(), libres = (l.libres || []).slice(), choix = l.choix.slice();
  choix[i] = tard; libres[i] = '';
  const copies = bloc.map(x => {
    const y = { ...x, choix, libres, supps: [], parfums: [], groupe, qte: 1, ...(x.part ? {} : { prix: prixAvecChoix(p, choix) }) };
    if (x.etape === 'Dessert') Object.assign(y, { nom: 'Dessert à demander', options: [], prix: 0, hc: true, a_demander: true, suivre: false, bouge: false });
    return y;
  });
  const deja = b.lignes.find(x => !x.part && x.groupe !== l.groupe && signature(x) === JSON.stringify(copies.slice().sort((a, c) => (a.part || 0) - (c.part || 0)).map(signLigne)));
  if (deja) { changerGroupe(deja.groupe, 1); return; }
  b.lignes.splice(b.lignes.indexOf(bloc[bloc.length - 1]) + 1, 0, ...copies);
  sauver();
}

/** Suppléments proposés : ceux de l'article (glaces, beignets) et ceux du dessert choisi dans un menu. */
function suppsDispo(p, choix) {
  return [].concat(p.supplements || [], ...(p.choix || []).map((ch, i) => (ch.options[(choix || [])[i]] || {}).supplements || []));
}
const prixSupps = (dispo, supps) => dispo.reduce((s, x) => s + ((supps || []).includes(x.n) ? x.p : 0), 0);
/** Supplément coché / décoché, gardé dans l'ordre de la carte. « g » : un seul choix dans ce groupe (flambage : alcool de riz ou saké). */
function basculerSupp(dispo, avant, k) {
  const { n, g } = dispo[k];
  return dispo.filter(s => s.n === n ? !avant.includes(n) : avant.includes(s.n) && !(g && s.g === g)).map(s => s.n);
}
function champSupps(dispo, supps, m) {
  return dispo.length ? `<fieldset><legend>Suppléments (facultatif)</legend><div class="choix-grille">
        ${dispo.map((s, k) => { const on = (supps || []).includes(s.n); return `<button class="choix ${on ? 'actif' : ''}" data-a="supp" data-k="${k}"${m === undefined ? '' : ` data-m="${m}"`} aria-pressed="${on}">${on ? '✓ ' : ''}${esc(s.n)}<small>+${euro(s.p)}</small></button>`; }).join('')}</div></fieldset>` : '';
}
/** Choix du dessert de chaque menu. « fiche » : ouvert depuis la fiche de la table, on y revient ensuite. */
function ouvrirDesserts(table, lignes, fiche) {
  const N = lignes.length ? numerosMenus(cmdsSeance(lignes[0].c)) : null;
  const menus = [].concat(...lignes.map(({ c, l, i }) => {
    const nums = l.menu ? (N.nums.get(cleMenu(l)) || []).slice(-l.qte) : [];
    return Array.from({ length: l.qte }, (_, j) => ({ id: c.id, i, plat: l.id, menu: l.menu ? nomMenuNums(l.menu, nums.slice(j, j + 1), N) : 'Menu' }));
  }));
  S.feuille = { type: 'dessert', table, menus, choisis: [], fiche }; rendre();
}
const nomDessert = (o, libre) => libre ? (o.prefixe || '') + libre : o.n;
/** Dessert d'un menu choisi plus tard : l'option touchée. */
function optionDessert(f) {
  const m = f.menus[f.choisis.length];
  let p = null; S.carte.place.categories.forEach(c => c.plats.forEach(x => { if (m && x.id === m.plat) p = x; }));
  return p && f.k !== undefined ? p.choix.find(x => x.label === 'Dessert').options[f.k] : null;
}

function prixAvecChoix(p, choix, supps) {
  if (p.prix == null) return null;
  let s = p.prix;
  (p.choix || []).forEach((ch, i) => { const o = ch.options[choix[i]]; if (o && o.p) s += o.p; });
  return s + prixSupps(suppsDispo(p, choix), supps);
}

function basculerPuce(note, n) {
  const parts = (note || '').split(',').map(s => s.trim()).filter(Boolean);
  const i = parts.indexOf(n);
  if (i >= 0) parts.splice(i, 1); else parts.push(n);
  return parts.join(', ');
}

const actions = {
  async 'retirer-ligne'(el, annuler) {
    const id = +el.dataset.id, i = +el.dataset.i, dsTable = S.feuille && S.feuille.commandes;
    const c = (dsTable && dsTable.find(x => x.id === id)) || S.commandes.find(x => x.id === id), l = c && c.lignes[i];
    if (!l) return;
    if (!annuler && !confirm(`Retirer ${l.qte}× ${l.nom} ? Il restera affiché, barré, comme retiré.`)) return;
    const t = dsTable ? S.feuille.table : null;
    try {
      const j = await api('retirer_ligne', { id, i, annuler: annuler ? 1 : 0, serveur: LS.get('serveur', '') || (S.vue === 'cuisine' && ecranCuisine() ? 'la cuisine' : '') });
      const k = S.commandes.find(x => x.id === id); if (k && j.commande) Object.assign(k, j.commande);
      toast(annuler ? 'Article remis' : 'Article retiré', 'ok');
    } catch (e) { toast(e.message, 'alerte'); }
    await rafraichir();
    if (t) { await actions['voir-table']({ dataset: { t } }); if (S.feuille) S.feuille.ouvert = true; }
    rendre();
  },
  'remettre-ligne'(el) { return actions['retirer-ligne'](el, true); },
  'dessert-choix'(el) {
    const c = S.commandes.find(x => x.id === +el.dataset.id), l = c && c.lignes[+el.dataset.i];
    if (l) ouvrirDesserts(c.table_nom, [{ c, l, i: +el.dataset.i }], true);
  },
  /** « Choisir les desserts » : tous les menus de la table, l'un après l'autre. */
  'desserts-table'(el) {
    const d = dessertsADemander(el.dataset.t);
    if (d.length) ouvrirDesserts(el.dataset.t, d, !!el.dataset.fiche); else { toast('Les desserts ont déjà été choisis.', 'ok'); S.feuille = null; rendre(); }
  },
  'dessert-ok'(el) {
    const f = S.feuille;
    let libre = '';
    if (el.dataset.libre) { libre = (prompt(el.dataset.libre === 'special' ? 'Quel dessert spécial ?' : 'Quel parfum ?') || '').trim(); if (!libre) return; }
    f.k = +el.dataset.k; f.libre = libre; f.supps = []; f.parfums = [];
    const o = optionDessert(f);
    if ((o.supplements || []).length || o.boules) { rendre(); const x = $app.querySelector('.feuille'); if (x) x.scrollTop = 0; return; }  // glace, profiteroles : parfums et suppléments, puis « Valider »
    return actions['dessert-valider']();
  },
  /** Un dessert par menu : on passe au menu suivant, puis tout part ensemble (un seul ticket en cuisine). */
  'dessert-valider'() {
    const f = S.feuille;
    const o = optionDessert(f), sans = bouleSansParfum(o, f.parfums);
    if (sans) { toast(`Choisissez le parfum de la boule ${sans}`, 'alerte'); return; }
    f.choisis.push({ k: f.k, libre: f.libre, supps: f.supps, parfums: f.parfums, nom: [nomDessert(o, f.libre) + (f.parfums.length ? ` (${f.parfums.join(', ')})` : ''), ...f.supps].join(' + ') });
    return actions['dessert-suivant']();
  },
  'dessert-passer'() { S.feuille.choisis.push(null); return actions['dessert-suivant'](); },
  'dessert-suivant'() {
    const f = S.feuille;
    f.k = undefined; f.libre = ''; f.supps = []; f.parfums = [];
    if (f.choisis.length < f.menus.length) {  // menu suivant : la feuille repart du haut, pour voir « Dessert 2 sur 5 »
      rendre(); const x = $app.querySelector('.feuille'); if (x) x.scrollTop = 0; return;
    }
    return actions['dessert-envoyer']();
  },
  'dessert-retour'() {
    const f = S.feuille;
    if (f.k === undefined) f.choisis.pop();
    f.k = undefined; f.libre = ''; f.supps = []; f.parfums = []; rendre();
  },
  async 'dessert-envoyer'() {
    const f = S.feuille, demandes = [];
    if (f.envoi) return;
    f.envoi = true;
    f.choisis.forEach((x, m) => {
      if (!x) return;  // ce menu : plus tard
      const { id, i } = f.menus[m];
      let d = demandes.find(y => y.id === id && y.i === i);
      if (!d) demandes.push(d = { id, i, choix: [] });
      d.choix.push({ k: x.k, libre: x.libre, supps: x.supps, parfums: x.parfums });
    });
    const pl = f.choisis.filter(Boolean).length > 1;
    if (demandes.length) {
      try {
        const j = await api('desserts', { demandes, serveur: LS.get('serveur', '') });
        toast(j.cuisine ? `Dessert${pl ? 's' : ''} envoyé${pl ? 's' : ''} en cuisine` : `Dessert${pl ? 's' : ''} noté${pl ? 's' : ''} (servi${pl ? 's' : ''} en salle)`, 'ok');
      } catch (e) { toast(e.message, 'alerte'); }
      await rafraichir();
    }
    if (f.fiche) actions['voir-table']({ dataset: { t: f.table } }); else { S.feuille = null; rendre(); }
  },
  'gc-ouvrir'() { S.gestion.ouvert = !S.gestion.ouvert; rendre(); },
  'gc-carte'(el) { S.gestion.carte = el.dataset.k; rendre(); },
  async gc(el) {
    const act = el.dataset.act;
    if (act === 'supprimer' && !confirm(el.dataset.ajout ? `Supprimer définitivement « ${el.dataset.nom} » ?` : `Supprimer « ${el.dataset.nom} » de la carte ${NOMS_CARTES[S.gestion.carte]} ? (↺ pour le remettre)`)) return;
    try { await api('carte_modif', { carte: S.gestion.carte, action: act, id: el.dataset.id }); await rechargerCarte(); toast({ pause: 'Mis en pause', reprendre: 'De nouveau disponible', supprimer: 'Supprimé de la carte', restaurer: 'Remis à la carte' }[act], 'ok'); }
    catch (e) { toast(e.message, 'alerte'); }
    rendre();
  },
  'gc-modifier'(el) {
    let p = null; S.carte[S.gestion.carte].categories.forEach(c => c.plats.forEach(x => { if (x.id === el.dataset.id) p = x; }));
    if (!p) return;
    const edit = { nom: p.nom, prix: p.prix, desc: p.desc || '', choix: (p.choix || []).map((ch, c) => ({
      label: ch.label, o: ch._o !== undefined ? ch._o : (p.modif ? null : c),
      options: ch.options.filter(o => !o.special).map((o, i) => ({ n: o.n, p: o.p || '', o: o.memo ? null : o._o !== undefined ? o._o : (p.modif ? null : i), libre: o.libre, plus_tard: o.plus_tard, hc: o.hc })) })) };
    S.feuille = { type: 'modif-article', carte: S.gestion.carte, id: p.id, modif: !!p.modif && !p.ajout, edit }; rendre();
  },
  'me-opt-plus'(el) { lireEdit(); S.feuille.edit.choix[+el.dataset.c].options.push({ n: '', p: '', o: null }); S.focus = `[data-k="c.${el.dataset.c}.o.${S.feuille.edit.choix[+el.dataset.c].options.length - 1}.n"]`; rendre(); },
  'me-opt-moins'(el) { lireEdit(); S.feuille.edit.choix[+el.dataset.c].options.splice(+el.dataset.i, 1); rendre(); },
  'me-etape-plus'() { lireEdit(); S.feuille.edit.choix.push({ label: '', o: null, options: [{ n: '', p: '', o: null }] }); S.focus = `[data-k="c.${S.feuille.edit.choix.length - 1}.label"]`; rendre(); },
  'me-etape-moins'(el) { lireEdit(); if (!confirm('Supprimer cette étape et ses choix ?')) return; S.feuille.edit.choix.splice(+el.dataset.c, 1); rendre(); },
  async 'me-ok'() {
    lireEdit(); const f = S.feuille, e = f.edit;
    try {
      await api('carte_modif', { carte: f.carte, action: 'modifier', id: f.id, nom: e.nom, prix: e.prix == null ? '' : String(e.prix), desc: e.desc,
        choix: e.choix.map(ch => ({ label: ch.label, o: ch.o, options: ch.options.map(o => ({ n: o.n, p: String(o.p || ''), o: o.o, hc: !!o.hc })) })) });
      await rechargerCarte(); S.feuille = null; toast('Article modifié', 'ok'); rendre();
    } catch (err) { toast(err.message, 'alerte'); }
  },
  async 'me-original'() {
    const f = S.feuille; if (!confirm('Annuler toutes les modifications de cet article ?')) return;
    try { await api('carte_modif', { carte: f.carte, action: 'annuler_modif', id: f.id }); await rechargerCarte(); S.feuille = null; toast('Article d\'origine remis', 'ok'); rendre(); }
    catch (err) { toast(err.message, 'alerte'); }
  },
  'gc-ajouter'(el) { S.feuille = { type: 'ajout-article', carte: S.gestion.carte, cat: el.dataset.cat, nomcat: el.dataset.nomcat }; S.focus = '.aj-nom'; rendre(); },
  async 'gc-ajout-ok'() {
    const f = S.feuille, v = c => ($app.querySelector(c) || {}).value || '';
    try {
      await api('carte_modif', { carte: f.carte, action: 'ajouter', cat: f.cat, nom: v('.aj-nom'), prix: v('.aj-prix'), desc: v('.aj-desc') });
      await rechargerCarte(); S.feuille = null; toast('Article ajouté', 'ok'); rendre();
    } catch (e) { toast(e.message, 'alerte'); }
  },
  'suppr-archive'(el) { S.feuille = { type: 'suppr-archive', ids: (el.dataset.ids || '').split(',').filter(Boolean).map(Number), jour: el.dataset.jour || '', tout: !!el.dataset.tout, nom: el.dataset.nom || '' }; S.focus = '.pin-suppr'; rendre(); },
  async 'suppr-archive-ok'() {
    const f = S.feuille, i = document.querySelector('.pin-suppr'), pin = i ? i.value.trim() : '';
    if (!/^\d{4,8}$/.test(pin)) { toast('Tapez le code (4 à 8 chiffres).', 'alerte'); return; }
    try {
      const j = await api('supprimer_archives', { pin, ids: f.ids, jour: f.jour, tout: f.tout ? 1 : 0 });
      S.feuille = null; toast(`${j.supprimees} commande${j.supprimees > 1 ? 's' : ''} supprimée${j.supprimees > 1 ? 's' : ''}.`, 'ok');
      if (f.jour) S.archives.jour = '';
      await actions.jour({ dataset: { j: S.archives.jour } }); chargerJours(); rafraichir();
    } catch (e) { toast(e.message, 'alerte'); if (i) { i.value = ''; i.focus(); } }
  },
  'annuler-table'(el) { S.feuille = { type: 'annuler-table', table: el.dataset.t }; S.focus = '.pin-annul'; rendre(); },
  async 'annuler-table-ok'() {
    const f = S.feuille, i = document.querySelector('.pin-annul'), pin = i ? i.value.trim() : '';
    if (!/^\d{4,8}$/.test(pin)) { toast('Tapez le code (4 à 8 chiffres).', 'alerte'); return; }
    try { await api('annuler_table', { pin, table: f.table }); S.feuille = null; toast(nomTable(f.table) + ' annulée', 'ok'); rendre(); rafraichir(); }
    catch (e) { toast(e.message, 'alerte'); if (i) { i.value = ''; i.focus(); } }
  },
  'suppr-emporter'(el) { S.feuille = { type: 'suppr-emporter', id: +el.dataset.id, nom: el.dataset.nom }; S.focus = '.pin-emp'; rendre(); },
  async 'suppr-emporter-ok'() {
    const f = S.feuille, i = document.querySelector('.pin-emp'), pin = i ? i.value.trim() : '';
    if (!/^\d{4,8}$/.test(pin)) { toast('Tapez le code (4 à 8 chiffres).', 'alerte'); return; }
    try { await api('supprimer_archives', { pin, ids: [f.id] }); S.feuille = null; toast(`Commande de ${f.nom} supprimée`, 'ok'); rendre(); rafraichir(); }
    catch (e) { toast(e.message, 'alerte'); if (i) { i.value = ''; i.focus(); } }
  },
  'stats-raz'() { S.feuille = { type: 'stats-raz' }; S.focus = '.pin-stats'; rendre(); },
  async 'stats-raz-ok'() {
    const i = document.querySelector('.pin-stats'), pin = i ? i.value.trim() : '';
    if (!/^\d{4,8}$/.test(pin)) { toast('Tapez le code (4 à 8 chiffres).', 'alerte'); return; }
    try { await api('stats_raz', { pin }); S.feuille = null; toast('Statistiques remises à zéro.'); chargerStats(); }
    catch (e) { toast(e.message, 'alerte'); if (i) { i.value = ''; i.focus(); } }
  },
  'stats-ouvrir'() { S.stats.ouvert = !S.stats.ouvert; if (S.stats.ouvert) chargerStats(); else rendre(); },
  'stats-f'(el) { S.stats[el.dataset.f] = el.dataset.v; if (el.dataset.f === 'periode') chargerStats(); else rendre(); },
  'stats-du'(el) { S.stats.du = el.value; chargerStats(); },
  'stats-au'(el) { S.stats.au = el.value; chargerStats(); },
  'menu-plus'() { S.feuille = { type: 'menu' }; rendre(); },
  vue(el) {
    S.vue = el.dataset.v; S.feuille = null; S.roue.suppr = S.roue.tourPin = null; LS.set('vue', S.vue);
    if (S.vue === 'reglages') chargerReglages();
    if (S.vue === 'archives') chargerJours();
    if (S.vue === 'roue') chargerRoue();
    rendre(); window.scrollTo(0, 0);
  },
  async 'voir-table'(el) {
    const t = el.dataset.t;
    S.feuille = { type: 'table', table: t, commandes: null }; rendre();
    try {
      const j = await api('table', { table: t }); if (S.feuille && S.feuille.table === t) { S.feuille.commandes = j.commandes; rendre(); }
      const k = await api('tickets_jour', { ids: j.commandes.map(c => c.id) }); if (S.feuille && S.feuille.table === t) { S.feuille.tickets = k.tickets; rendre(); }
    }
    catch (e) { toast(e.message, 'alerte'); }
  },
  'ajouter-table'(el) {
    const b = S.brouillon, t = el.dataset.t;
    if (b.lignes.length && (b.mode !== 'place' || b.table !== t) && !confirm('Une autre commande est en cours de saisie. La remplacer ?')) return;
    if (b.mode !== 'place' || b.table !== t) { S.brouillon = vide(); S.brouillon.mode = 'place'; S.brouillon.table = t; sauver(); }
    S.feuille = null; S.vue = 'nouvelle'; S.cat = null; LS.set('vue', 'nouvelle'); rendre(); window.scrollTo(0, 0);
  },
  async liberer(el) {
    const t = el.dataset.t;
    if (!confirm(`${dessertsADemander(t).length ? 'Attention : un dessert de menu n\'a pas été demandé. ' : ''}Libérer ${nomTable(t)} ? Sa commande sera archivée et la prochaine repartira de zéro.`)) return;
    try { await api('liberer', { table: t }); toast(nomTable(t) + ' libérée', 'ok'); } catch (e) { toast(e.message, 'alerte'); }
    S.feuille = null; rafraichir(); rendre();
  },
  async jour(el) {
    S.archives.jour = el.dataset.j; S.archives.commandes = null; rendre(); window.scrollTo(0, 0);
    if (!S.archives.jour) { chargerJours(); return; }
    try { const j = await api('archive', { jour: S.archives.jour }); S.archives.commandes = j.commandes; rendre(); } catch (e) { toast(e.message, 'alerte'); }
  },
  mode(el) {
    const m = el.dataset.m;
    if (!m) { if (S.brouillon.lignes.length && !confirm('Abandonner la commande en cours ?')) return; S.brouillon = vide(); }
    else { S.brouillon.mode = m === 'uber' ? 'emporter' : m; S.brouillon.canal = m === 'uber' ? 'uber' : ''; S.brouillon.retrait = m === 'uber' ? heureDans(30) : ''; S.cat = null; S.recherche = ''; if (m === 'uber') S.focus = '.nom-client'; }
    sauver(); rendre(); window.scrollTo(0, 0);
  },
  changer() {
    const b = S.brouillon;
    if (nomALaFin(b)) { actions.mode({ dataset: { m: '' } }); return; }  // pas d'étape avant la carte : retour à l'accueil
    if (b.mode === 'place') { b.table = ''; } else { b.clientOk = false; S.focus = '.nom-client'; }
    sauver(); rendre();
  },
  'client-ok'() {
    const b = S.brouillon;
    if (!b.client.trim()) { toast('Indiquez le nom du client.', 'alerte'); S.focus = '.nom-client'; rendre(); return; }
    b.client = b.client.trim(); b.clientOk = true; S.cat = null; sauver(); rendre(); window.scrollTo(0, 0);
  },
  table(el) { S.brouillon.table = el.dataset.t; S.cat = null; sauver(); rendre(); },
  'table-libre'() { const t = prompt('Nom de la table :'); if (t && t.trim()) { S.brouillon.table = t.trim().slice(0, 20); sauver(); rendre(); } },
  couverts(el) { const b = S.brouillon; b.couverts = Math.max(0, Math.min(99, (b.couverts || 0) + +el.dataset.d)); sauver(); rendre(); },
  cat(el) { S.cat = el.dataset.c; S.recherche = ''; rendre(); },
  ajouter(el) {
    const p = plat(el.dataset.id);
    if (!p) return;
    if (p.pause) { toast(p.nom + ' est en pause (Réglages › Gérer la carte).', 'alerte'); return; }
    if (estEpuise(p.id)) { toast(p.nom + ' est épuisé aujourd\'hui.', 'alerte'); return; }
    if (p.choix) {
      const fixe = ch => ch.options.filter(o => !o.special && !o.memo).length === 1;  // un seul plat prévu (+ « Plat spécial ») : déjà choisi
      S.feuille = { type: 'choix', id: p.id, choix: p.choix.map(ch => fixe(ch) ? 0 : -1), libres: [], note: '', qte: 1 };
      if (p.choix.every(fixe) && !p.supplements) { actions['valider-choix'](); if (navigator.vibrate) navigator.vibrate(15); return; }  // rien à choisir (plateau)
      rendre(); return;
    }
    if (p.supplements) { S.feuille = { type: 'choix', id: p.id, choix: [], libres: [], supps: [], note: '', qte: 1 }; rendre(); return; }  // glaces, beignets : suppléments au choix
    ajouterLigne({ id: p.id, nom: p.nom, qte: 1, choix: [], options: [], note: '', prix: p.prix });
    if (navigator.vibrate) navigator.vibrate(15);
    rendre();
  },
  retirer(el) {
    const b = S.brouillon;
    for (let i = b.lignes.length - 1; i >= 0; i--) if (b.lignes[i].id === el.dataset.id) {
      const g = b.lignes[i].groupe;
      if (g) changerGroupe(g, -1); else if (--b.lignes[i].qte <= 0) b.lignes.splice(i, 1);
      break;
    }
    sauver(); rendre();
  },
  opt(el) {
    const f = S.feuille;
    if (el.dataset.m) { f.desserts[+el.dataset.m] = { k: +el.dataset.k, libre: '', supps: [], parfums: [] }; rendre(); return; }  // dessert d'un seul menu
    f.choix[+el.dataset.i] = +el.dataset.k;
    const dispo = suppsDispo(plat(f.id), f.choix).map(s => s.n);  // autre dessert : les suppléments qu'il n'a pas sont retirés
    f.supps = (f.supps || []).filter(n => dispo.includes(n)); rendre();
  },
  supp(el) {
    const f = S.feuille;
    if (el.dataset.m) {
      const x = f.desserts[+el.dataset.m], p = plat(f.id);
      x.supps = basculerSupp(p.choix[etapeDessertDe(p)].options[x.k].supplements, x.supps, +el.dataset.k); rendre(); return;
    }
    const dispo = f.type === 'dessert' ? optionDessert(f).supplements : suppsDispo(plat(f.id), f.choix);
    f.supps = basculerSupp(dispo, f.supps || [], +el.dataset.k); rendre();
  },
  boule(el) {
    const f = S.feuille, x = el.dataset.m ? f.desserts[+el.dataset.m] : f, b = +el.dataset.b;
    const n = el.dataset.n || (prompt('Quel parfum ?') || '').trim().slice(0, 40);
    if (!n) return;
    x.parfums = Array.from({ length: Math.max(b + 1, (x.parfums || []).length) }, (_, i) => i === b ? n : (x.parfums || [])[i] || ''); rendre();
  },
  'dessert-maintenant'(el) { S.feuille.dessertMaintenant = !!el.dataset.v; S.feuille.desserts = []; rendre(); },
  puce(el) { S.feuille.note = basculerPuce(S.feuille.note, el.dataset.n); rendre(); },
  fqte(el) { S.feuille.qte = Math.max(1, Math.min(99, S.feuille.qte + +el.dataset.d)); rendre(); },
  'valider-choix'() {
    const f = S.feuille, p = plat(f.id);
    const etapes = p.choix || [], iD = etapeDessertDe(p);
    const quel = m => f.qte > 1 ? ` du menu ${m + 1}` : '';
    const manque = etapes.findIndex((ch, i) => i !== iD && f.choix[i] < 0);
    if (manque >= 0) { toast('Choisissez : ' + p.choix[manque].label, 'alerte'); return; }
    if (iD >= 0) {
      const d = dessertsDesMenus(p, f), sans = d.findIndex(x => x.k < 0), vide = d.findIndex(x => x.k >= 0 && etapes[iD].options[x.k].libre && !x.libre.trim());
      if (sans >= 0) { toast('Choisissez : Dessert' + quel(sans), 'alerte'); return; }
      const boule = d.findIndex(x => bouleSansParfum(etapes[iD].options[x.k], x.parfums));
      if (boule >= 0) { toast(`Choisissez le parfum de la boule ${bouleSansParfum(etapes[iD].options[d[boule].k], d[boule].parfums)}${quel(boule)}`, 'alerte'); return; }
      if (vide >= 0) { toast('Précisez : dessert' + quel(vide), 'alerte'); S.focus = `[data-champ="libre"][data-m="${vide}"]`; rendre(); return; }
    }
    const texteLibre = (choix, libres) => etapes.map((ch, i) => (ch.options[choix[i]] || {}).libre ? ((libres || [])[i] || '').trim() : '');
    const tapes = texteLibre(f.choix, f.libres);
    const sansTexte = etapes.findIndex((ch, i) => i !== iD && ch.options[f.choix[i]].libre && !tapes[i]);
    if (sansTexte >= 0) { toast('Précisez : ' + p.choix[sansTexte].label.toLowerCase(), 'alerte'); S.focus = `[data-champ="libre"][data-i="${sansTexte}"]`; rendre(); return; }
    const enAttente = S.brouillon.lignes.some(x => x.suivre);
    menusParDessert(p, f).forEach(m => {
      const choix = m.choix, supps = m.supps, libres = texteLibre(choix, m.libres);
      const noms = etapes.map((ch, i) => libres[i] ? (ch.options[choix[i]].prefixe || '') + libres[i] : ch.options[choix[i]].n);
      if (p.menu && S.brouillon.mode === 'place') {
        const groupe = nouveauGroupe();
        partsMenu(p).forEach((idx, k) => { const o = p.choix[idx[0]].options[choix[idx[0]]];
          const sup = (o.supplements || []).map(s => s.n).filter(n => supps.includes(n)), parfums = o.boules ? m.parfums || [] : [];  // sur la ligne du dessert
          // Le dessert d'un menu attend toujours sous la barre « À envoyer après » (déplaçable).
          // Tous les menus avec une entrée (demande de Kevin) : l'entrée part tout de suite, le plat et son accompagnement attendent aussi.
          const avecEntree = p.choix.some(ch => ch.label === 'Entrée');
          const apres = (p.choix[idx[0]].label === 'Dessert' || (avecEntree && ['Plat', 'Accompagnement'].includes(p.choix[idx[0]].label))) && !o.hc && !o.plus_tard;
          ajouterLigne({ ...(apres ? { suivre: true } : {}), id: p.id, nom: noms[idx[0]], qte: m.qte, choix: choix.slice(), libres, supps: sup, parfums, options: [...idx.slice(1).map(i => noms[i]), ...parfums, ...sup.map(n => '+ ' + n)],
          note: k === 0 ? f.note.trim() : '', prix: (k === 0 ? prixAvecChoix(p, choix) : 0) + prixSupps(o.supplements || [], sup), menu: p.court || p.nom, part: k, groupe, etape: p.choix[idx[0]].label,
          hc: !!p.choix[idx[0]].options[choix[idx[0]]].hc || !!p.choix[idx[0]].options[choix[idx[0]]].plus_tard,
          ...(p.choix[idx[0]].options[choix[idx[0]]].plus_tard ? { nom: 'Dessert à demander', a_demander: true } : {}) }, enAttente); });
      } else ajouterLigne({ id: p.id, nom: p.nom, qte: m.qte, choix: choix.slice(), libres, supps, options: [...noms, ...supps.map(s => '+ ' + s)], note: f.note.trim(), prix: prixAvecChoix(p, choix, supps) });
    });
    S.feuille = null; rendre(); toast(p.nom + ' ajouté', 'ok');
  },
  perso(el) { S.feuille = { type: 'perso', boisson: !!(el && el.dataset.boisson), nom: S.recherche.trim(), detail: '', prix: '', qte: 1 }; S.focus = '[data-champ="nom"]'; rendre(); },
  'valider-perso'() {
    const f = S.feuille;
    if (!f.nom.trim()) { toast(f.boisson ? 'Donnez un nom à la boisson.' : 'Donnez un nom au plat.', 'alerte'); return; }
    const prix = f.prix.trim() === '' ? null : parseFloat(f.prix.replace(',', '.'));
    if (prix !== null && (isNaN(prix) || prix < 0 || prix > 500)) { toast('Prix invalide.', 'alerte'); return; }
    ajouterLigne({ id: f.boisson ? '__boisson' : '__perso', nom: f.nom.trim(), detail: f.detail.trim(), qte: f.qte, choix: [], options: f.detail.trim() ? [f.detail.trim()] : [], note: '', prix: prix === null ? null : Math.round(prix * 100) / 100, ...(f.boisson ? { boisson: true, cat: 'boissons' } : {}) });
    S.feuille = null; S.recherche = ''; rendre(); toast(f.boisson ? 'Boisson ajoutée' : 'Plat ajouté', 'ok');
  },
  voir() { S.feuille = { type: 'panier' }; rendre(); },
  lqte(el) {
    const b = S.brouillon, l = b.lignes[+el.dataset.i];
    if (l.groupe) { if (+el.dataset.d > 0) unMenuDePlus(l); else changerGroupe(l.groupe, -1); }
    else { l.qte += +el.dataset.d; if (l.qte <= 0) b.lignes.splice(+el.dataset.i, 1); }
    sauver(); if (!b.lignes.length) S.feuille = null; rendre();
  },
  /** « 4× Nems » → 4 lignes « 1× Nems » (demande de Kevin), pour en garder certains « à envoyer après ». Un menu éclaté se divise en menus entiers. */
  ldiviser(el) {
    const b = S.brouillon, l = b.lignes[+el.dataset.i], g = l.groupe, n = l.qte;
    const bloc = g ? b.lignes.filter(x => x.groupe === g) : [l];
    const copies = [];
    for (let k = 0; k < n; k++) {
      const groupe = g ? { groupe: nouveauGroupe() } : {};  // chaque menu divisé a son propre groupe
      bloc.forEach(x => copies.push({ ...x, ...groupe, qte: 1 }));
    }
    const debut = b.lignes.indexOf(bloc[0]);
    b.lignes = [...b.lignes.slice(0, debut), ...copies, ...b.lignes.slice(debut).filter(x => !bloc.includes(x))];
    sauver(); rendre();
  },
  /** L'inverse de « Diviser » : les lignes identiques redeviennent une seule ligne. */
  lrassembler(el) {
    const b = S.brouillon, l = b.lignes[+el.dataset.i];
    const autres = identiques(l).filter(x => x !== l), plus = autres.reduce((s, x) => s + x.qte, 0);
    const enlever = new Set([].concat(...autres.map(blocLigne)));
    blocLigne(l).forEach(x => { x.qte += plus; });
    b.lignes = b.lignes.filter(x => !enlever.has(x));
    sauver(); rendre();
  },
  lnote(el) { const i = +el.dataset.i; S.feuille = { type: 'note', i, note: S.brouillon.lignes[i].note, retour: S.feuille && S.feuille.type === 'panier' }; rendre(); },
  'valider-note'() { S.brouillon.lignes[S.feuille.i].note = S.feuille.note.trim(); sauver(); S.feuille = S.feuille.retour ? { type: 'panier' } : null; rendre(); },
  'supprimer-ligne'() { const g = S.brouillon.lignes[S.feuille.i].groupe; if (g) S.brouillon.lignes = S.brouillon.lignes.filter(x => x.groupe !== g); else S.brouillon.lignes.splice(S.feuille.i, 1); sauver(); S.feuille = S.feuille.retour && S.brouillon.lignes.length ? { type: 'panier' } : null; rendre(); },
  retrait(el) { S.brouillon.retrait = el.dataset.h; sauver(); rendre(); },
  'retrait-pas'(el) {
    const [h, m] = (S.brouillon.retrait || heureDans(30)).split(':').map(Number);
    const d = new Date(); d.setHours(h, m + +el.dataset.d, 0, 0);
    S.brouillon.retrait = hhmm(d); sauver(); rendre();
  },
  vider() { if (confirm('Vider cette commande ?')) { const m = S.brouillon.mode, t = S.brouillon.table, ca = S.brouillon.canal; S.brouillon = vide(); S.brouillon.mode = m; S.brouillon.table = t; S.brouillon.canal = ca; sauver(); S.feuille = null; rendre(); } },
  async envoyer() {
    if (S.envoi) return;
    const b = S.brouillon;
    if (nomALaFin(b) && !(S.feuille && S.feuille.type === 'nom')) { S.feuille = { type: 'nom', retour: !!S.feuille }; S.focus = '.nom-client'; rendre(); return; }
    if (b.mode === 'emporter' && !b.client.trim()) { toast('Indiquez le nom du client.', 'alerte'); S.focus = '[data-champ="client"]'; rendre(); return; }
    S.envoi = true; rendre();
    const corps = { cle: 'c' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10), ...corpsCommande(b) };
    const vider = () => { S.brouillon = vide(); sauver(); S.feuille = null; S.cat = null; S.recherche = ''; };
    try {
      const j = await api('commander', corps);
      commandeRecue(j.commande);
      vider();
      toast(j.commande.cuisine === 0 ? `Boissons enregistrées : ${nomCmd(j.commande)} (pas envoyées en cuisine)` : `Envoyée en cuisine : ${nomCmd(j.commande)} (n° ${j.commande.numero})`, 'ok');
      rafraichir();
    } catch (e) {
      if (e.reseau) {  // pas de réseau : la commande attend sur le téléphone et part toute seule au retour du réseau
        S.boite.push(corps); LS.set('boite', S.boite); vider();
        toast('Pas de réseau : la commande partira dès le retour du réseau.', 'alerte');
      } else toast(e.message + ' La commande est gardée.', 'alerte');
    }
    S.envoi = false; rendre(); window.scrollTo(0, 0);
  },
  lsuivre(el) { const l = S.brouillon.lignes[+el.dataset.i]; l.suivre = !l.suivre; if (horsLigne(l)) l.bouge = l.suivre; sauver(); rendre(); },
  etapes(el) {
    const oui = el.dataset.v === '1';
    S.brouillon.lignes.forEach(l => { l.suivre = oui && CATS_SUITE.includes(catLigne(l)) && !horsLigne(l); });
    sauver(); rendre();
  },
  async 'envoyer-suite'(el) {
    const t = el.dataset.t;
    try {
      const j = await api('envoyer_suite', { table: t, serveur: LS.get('serveur', '') });
      commandeRecue(j.commande); toast(`🔥 Suite envoyée en cuisine : ${nomTable(t)}`, 'ok');
    } catch (e) { toast(e.message, 'alerte'); }
    S.feuille = null; await rafraichir(); rendre();
  },
  async fait(el) {
    const id = +el.dataset.id, i = +el.dataset.i, c = S.commandes.find(x => x.id === id);
    if (!c) return;
    c.faits = (c.faits || []).includes(i) ? c.faits.filter(x => x !== i) : [...(c.faits || []), i];
    rendre();
    try { const j = await api('fait', { id, i }); Object.assign(c, j.commande); } catch (e) { toast(e.message, 'alerte'); }
    rafraichir();
  },
  'voir-epuises'() { S.feuille = { type: 'epuises', q: '' }; S.focus = '[data-champ="q-epuise"]'; rendre(); },
  async epuise(el) {
    const ids = idsMemeNom(el.dataset.nom), oui = !ids.some(estEpuise);
    try { const j = await api('epuise', { ids, epuise: oui }); S.epuises = j.epuises; carteActive.memo = null; toast(el.dataset.nom + (oui ? ' : épuisé' : ' : de nouveau disponible'), 'ok'); }
    catch (e) { toast(e.message, 'alerte'); }
    rendre();
  },
  deplacer(el) { S.feuille = { type: 'deplacer', table: el.dataset.t }; rendre(); },
  async 'deplacer-vers'(el) {
    const de = S.feuille.table, vers = el.dataset.t, occupee = tableOccupee(vers);
    if (occupee && !confirm(`Regrouper ${nomTable(de)} avec ${nomTable(vers)} (une seule addition) ?`)) return;
    try { await api('deplacer', { de, vers }); toast(occupee ? `${nomTable(de)} regroupée avec ${nomTable(vers)}` : `${nomTable(de)} → ${nomTable(vers)}`, 'ok'); }
    catch (e) { toast(e.message, 'alerte'); }
    S.feuille = null; await rafraichir(); rendre();
  },
  /** Mode test : le ticket de la commande en cours, sans l'envoyer ni l'enregistrer. */
  async 'apercu-panier'() {
    const f = { type: 'apercu-panier', blocs: null, avant: S.feuille };
    S.feuille = f; rendre();
    try { const j = await api('ticket_apercu', corpsCommande(S.brouillon)); f.blocs = j.blocs; }
    catch (e) { if (S.feuille === f) S.feuille = f.avant; toast(e.message, 'alerte'); }
    if (S.feuille === f || S.feuille === f.avant) rendre();
  },
  fermer() { if (S.feuille && S.feuille.type === 'apercu-panier') { S.feuille = S.feuille.avant; rendre(); return; } S.feuille = (S.feuille && ['note', 'nom'].includes(S.feuille.type) && S.feuille.retour) ? { type: 'panier' } : null; rendre(); },
  async statut(el) {
    const id = +el.dataset.id, e = el.dataset.e;
    if (e === 'annulee' && !confirm('Annuler cette commande ?')) return;
    const c = S.commandes.find(x => x.id === id); if (c) c.etat = e;
    S.feuille = null; rendre();
    try { await api('statut', { id, etat: e }); } catch (err) { toast(err.message, 'alerte'); }
    rafraichir();
  },
  async apercu(el) {
    const id = +el.dataset.id;
    S.feuille = { type: 'apercu', id, blocs: null }; rendre();
    try { const j = await api('ticket', { id }); if (S.feuille && S.feuille.id === id) { S.feuille.blocs = j.blocs; rendre(); } }
    catch (e) { toast(e.message, 'alerte'); }
  },
  actions(el) { S.feuille = { type: 'actions', id: +el.dataset.id }; rendre(); },
  async 'voir-tickets'(el) {
    const ids = el && el.dataset.ids ? el.dataset.ids.split(',').map(Number) : null;  // carte d'une table : ses tickets seulement
    S.feuille = { type: 'tickets', tickets: null, table: ids ? el.dataset.t : null }; rendre();
    try { const j = await api('tickets_jour', ids ? { ids } : {}); if (S.feuille && S.feuille.type === 'tickets') { S.feuille.tickets = j.tickets; rendre(); } }
    catch (e) { toast(e.message, 'alerte'); }
  },
  'reimprimer-cadeau'(el) { return actions.reimprimer(el, 'reimprimer_cadeau'); },
  async reimprimer(el, a = 'reimprimer') { try { const j = await api(a, { id: +el.dataset.id }); toast(j.virtuel ? 'Mode test ou imprimante coupée : rien n\'est imprimé.' : 'Ticket renvoyé à l\'imprimante.'); } catch (e) { toast(e.message, 'alerte'); } S.feuille = null; rafraichir(); },
  'imprimer-ecran'(el) { const c = S.commandes.find(x => x.id === +el.dataset.id); S.feuille = null; rendre(); if (c) imprimerEcran(c); },
  terminees() { S.terminees = !S.terminees; rendre(); },
  filtre(el) { S.filtre = el.dataset.f; LS.set('filtre', S.filtre); rendre(); },
  son() { LS.set('son', !LS.get('son', true)); if (LS.get('son', true)) bip(1); rendre(); },
  'son-case'(el) { LS.set('son', el.checked); if (el.checked) bip(1); },
  'mode-cuisine'(el) { LS.set('mode_cuisine', el.checked); if (el.checked) { ecranAllume(); bip(1); toast('Cet appareil est la tablette de la cuisine.'); } },
  async 'mode-test'(el) { await option('mode_test', el.checked); toast(el.checked ? 'Mode test : rien ne s\'imprime.' : 'Mode test arrêté : les tickets s\'impriment à nouveau.', 'ok'); },
  async 'mode-test-bascule'() { const on = !(S.imprimante && S.imprimante.test); S.feuille = null; await option('mode_test', on); toast(on ? 'Mode test : rien ne s\'imprime.' : 'Mode test arrêté : les tickets s\'impriment à nouveau.', 'ok'); },
  async 'imprimante-active'(el) { await option('imprimante_active', el.checked); },
  async modele(el) { await option('imprimante_modele', el.value); },
  async 'sans-accents'(el) { await option('ticket_sans_accents', el.checked); },
  async 'papier-remis'(el) {
    el.disabled = true;
    try { const j = await api('papier_remis', {}); toast(j.relances ? `${j.relances} ticket${j.relances > 1 ? 's renvoyés' : ' renvoyé'} à l'imprimante` : 'C\'est noté', 'ok'); }
    catch (e) { toast(e.message, 'alerte'); el.disabled = false; }
    rafraichir();
  },
  async test() { try { await api('test', {}); toast('Ticket de test envoyé : il sort dans quelques secondes si l\'imprimante est en ligne.'); } catch (e) { toast(e.message, 'alerte'); } },
  cadeau() { S.feuille = { type: 'cadeau', code: '', ticket: undefined, mode: '', nom: '' }; S.focus = '[data-champ="code-cadeau"]'; rendre(); },
  'cadeau-mode'(el) { S.feuille.mode = el.dataset.m; majCadeau(); },
  async 'cadeau-ok'() {
    const f = S.feuille;
    if (f.envoi) return;
    if (!f.mode) { toast('Choisissez « Sur place » ou « À emporter ».', 'alerte'); return; }
    f.envoi = true; majCadeau();
    try {
      const j = await api('roue_valider', { code: f.ticket.code, mode: f.mode, nom: f.nom, serveur: LS.get('serveur', '') });
      if (S.feuille === f) S.feuille = null;
      toast('Cadeau validé : ' + j.ticket.nom + (j.virtuel ? ' (mode test ou imprimante coupée : rien n\'est imprimé)' : ', ticket envoyé en cuisine'), 'ok');
      rendre();
    } catch (e) { f.envoi = false; toast(e.message, 'alerte'); if (S.feuille === f) { majCadeau(); if (!e.reseau) chercherCadeau(); } }
    if (S.vue === 'roue') chargerRoue();
  },
  'roue-valider'(el) {  // même fenêtre que depuis l'accueil, code déjà rempli
    S.feuille = { type: 'cadeau', code: el.dataset.code.replace(/\D/g, ''), ticket: S.roue.data.tickets.find(t => t.code === el.dataset.code), mode: '', nom: '' }; rendre();
  },
  async 'roue-devalider'(el) {
    const code = el.dataset.code;
    if (!confirm(`Annuler la validation de ${code} ? Le ticket redeviendra « à remettre ». Si le ticket est déjà sorti en cuisine, prévenez la cuisine.`)) return;
    try { await api('roue_annuler', { code }); toast(code + ' : validation annulée', 'ok'); } catch (e) { toast(e.message, 'alerte'); }
    chargerRoue();
  },
  'roue-suppr'(el) {
    if (!S.roue.data.pin) { toast('Choisissez d\'abord le code PIN du personnel dans Réglages.', 'alerte'); return; }
    S.roue.suppr = el.dataset.code; rendre(); $app.querySelector('.pin-roue').focus();
  },
  'roue-suppr-non'() { S.roue.suppr = null; rendre(); },
  async 'roue-suppr-ok'(el) {
    const code = el.dataset.code, i = $app.querySelector('.pin-roue'), pin = i.value.trim();
    if (!/^\d{4,8}$/.test(pin)) { toast('Tapez le code PIN (4 à 8 chiffres).', 'alerte'); i.focus(); return; }
    try { await api('roue_supprimer', { code, pin }); } catch (e) { toast(e.message, 'alerte'); i.value = ''; i.focus(); return; }
    S.roue.suppr = null; toast(code + ' : ticket supprimé', 'ok'); await chargerRoue(); rendre();
  },
  'roue-modifier'() { S.roue.edit = S.roue.data.lots.map(l => Object.assign({}, l)); rendre(); window.scrollTo(0, 0); },
  'roue-annuler'() { S.roue.edit = null; rendre(); window.scrollTo(0, 0); },
  'roue-ajouter'() { S.roue.edit.push({ nom: '', detail: '', roue1: '', roue2: '', pct: '' }); rendre(); },
  'roue-deplacer'(el) {  // change l'ordre des lots (= l'ordre des parts sur la roue, dans le sens des aiguilles d'une montre)
    const e = S.roue.edit, i = +el.dataset.i, j = i + +el.dataset.d;
    if (j < 0 || j >= e.length) return;
    [e[i], e[j]] = [e[j], e[i]]; rendre();
  },
  'roue-retirer'(el) { S.roue.edit.splice(+el.dataset.i, 1); rendre(); },
  async 'roue-enregistrer'() {
    try { await api('roue_lots', { lots: S.roue.edit }); S.roue.edit = null; toast('Roue enregistrée : les clients voient les nouveaux lots.', 'ok'); await chargerRoue(); rendre(); window.scrollTo(0, 0); }
    catch (e) { toast(e.message, 'alerte'); }
  },
  'roue-nouveau-tour'() {
    if (!(S.reglages && S.reglages.roue_pin)) { toast('Choisissez d\'abord le code PIN du personnel, juste au-dessus.', 'alerte'); return; }
    S.roue.tourPin = true; rendre(); $app.querySelector('.pin-roue').focus();
  },
  'roue-nouveau-tour-non'() { S.roue.tourPin = false; rendre(); },
  async 'roue-nouveau-tour-ok'() {
    const i = $app.querySelector('.pin-roue'), pin = i.value.trim();
    if (!/^\d{4,8}$/.test(pin)) { toast('Tapez le code PIN (4 à 8 chiffres).', 'alerte'); i.focus(); return; }
    try { await api('roue_nouveau_tour', { pin }); } catch (e) { toast(e.message, 'alerte'); i.value = ''; i.focus(); return; }
    S.roue.tourPin = false;
    try { toast('C\'est fait : chaque téléphone peut rejouer une fois.', 'ok'); await chargerRoue(); rendre(); }
    catch (e) { toast(e.message, 'alerte'); }
  },
  'roue-rejouer'() {
    if (!confirm('Effacer le ticket de la roue enregistré sur ce téléphone pour pouvoir rejouer ?')) return;
    ['vnp-roue-v1', 'vnp-roue-appareil', 'vnp-roue-avis'].forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
    toast('C\'est fait : ouvrez viet-nam-pau.fr/jeu pour rejouer.', 'ok');
  },
  async 'roue-pin'() {
    const pin = $app.querySelector('[data-champ="roue-pin"]').value.trim();
    try { await api('roue_pin', { pin }); toast('Code PIN enregistré', 'ok'); S.roue.data = null; chargerReglages(); } catch (e) { toast(e.message, 'alerte'); }
  },
  async mdp() {
    const a = $app.querySelector('[data-champ="ancien"]').value, n = $app.querySelector('[data-champ="nouveau"]').value;
    try { await api('mot_de_passe', { ancien: a, nouveau: n }); } catch (e) { toast(e.message, 'alerte'); }
  },
  async deconnexion() { if (confirm('Se déconnecter de cet appareil ?')) await api('deconnexion', {}).catch(() => location.reload()); },
  async 'deconnexion-partout'() { if (confirm('Déconnecter tous les téléphones et la tablette ? Il faudra ressaisir le mot de passe partout.')) await api('deconnexion', { partout: true }).catch(() => location.reload()); },
};

async function option(cle, valeur) {
  try { await api('option', { cle, valeur }); await chargerReglages(); rafraichir(); } catch (e) { toast(e.message, 'alerte'); }
}

$app.addEventListener('click', e => {
  const el = e.target.closest('[data-a]');
  if (!el || el.tagName === 'INPUT') return;
  const f = actions[el.dataset.a];
  if (f) { e.preventDefault(); f(el); }
});
$app.addEventListener('change', e => {
  const el = e.target;
  if (el.tagName === 'INPUT' && el.dataset.a && actions[el.dataset.a]) actions[el.dataset.a](el);
  if (el.dataset.champ === 'retrait') { S.brouillon.retrait = el.value; sauver(); rendre(); }
});
$app.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.classList.contains('pin-roue')) { e.preventDefault(); e.target.closest('.gain-suppr').querySelector('.principal').click(); }
  if (e.key === 'Enter' && e.target.classList.contains('nom-client')) { e.preventDefault(); actions[S.feuille && S.feuille.type === 'nom' ? 'envoyer' : 'client-ok'](); }
});
$app.addEventListener('input', e => {
  const el = e.target, c = el.dataset.champ;
  if (!c) return;
  if (c === 'note-cmd') { S.brouillon.note = el.value; sauver(); }
  else if (c === 'client') { S.brouillon.client = el.value; sauver(); }
  else if (c === 'serveur') { LS.set('serveur', el.value.trim()); clearTimeout(S.tServeur); S.tServeur = setTimeout(() => api('serveur', { serveur: LS.get('serveur', '') }).catch(() => {}), 600); }
  else if (c === 'client-archive') {
    S.archives.q = el.value; S.archives.clients = null; S.focus = '[data-champ="client-archive"]'; rendre();
    clearTimeout(chercherClient.t); chercherClient.t = setTimeout(chercherClient, 300);
  }
  else if (c === 'lot' && S.roue.edit) { S.roue.edit[+el.dataset.i][el.dataset.k] = el.value; if (el.dataset.k === 'pct') majTotalRoue(); clearTimeout(envoyerApercu.t); envoyerApercu.t = setTimeout(envoyerApercu, 250); }
  else if (c === 'code-cadeau') {
    const f = S.feuille, code = el.value.replace(/\D/g, '').slice(0, 5);
    if (el.value !== code) el.value = code;
    if (code === f.code) return;
    f.code = code; f.ticket = undefined; majCadeau();
    clearTimeout(chercherCadeau.t); if (code.length >= 4) chercherCadeau.t = setTimeout(() => { if (S.feuille === f) chercherCadeau(); }, 250);
  }
  else if (c === 'nom-cadeau') S.feuille.nom = el.value;
  else if (c === 'q-roue') { S.roue.q = el.value; clearTimeout(chargerRoue.t); chargerRoue.t = setTimeout(chargerRoue, 300); }
  else if (c === 'recherche') { S.recherche = el.value; S.focus = '[data-champ="recherche"]'; rendre(); }
  else if (c === 'q-epuise') { S.feuille.q = el.value; S.focus = '[data-champ="q-epuise"]'; rendre(); }
  else if (c === 'libre' && S.feuille && el.dataset.m) S.feuille.desserts[+el.dataset.m].libre = el.value;
  else if (c === 'libre' && S.feuille) { (S.feuille.libres = S.feuille.libres || [])[+el.dataset.i] = el.value; }
  else if (S.feuille && ['note', 'nom', 'detail', 'prix'].includes(c)) S.feuille[c] = el.value;
});

/* ---------- données ---------- */
async function chercherClient() {
  const q = S.archives.q.trim();
  if (q.length < 2) return;
  try { const j = await api('clients', { q }); if (S.archives.q.trim() === q) { S.archives.clients = j.commandes; if (S.vue === 'archives' && !saisieEnCours()) rendre(); else majClients(); } } catch (e) { toast(e.message, 'alerte'); }
}
/* Met à jour les résultats sans faire perdre le curseur du champ de recherche. */
function majClients() {
  const champ = $app.querySelector('[data-champ="client-archive"]');
  if (!champ) return;
  const zone = document.createElement('div'); zone.innerHTML = vueClients();
  let n = champ.parentElement.nextSibling;
  while (n) { const s = n.nextSibling; n.remove(); n = s; }
  champ.parentElement.after(...zone.childNodes);
}
async function chargerJours() {
  try { const j = await api('jours'); S.archives.jours = j.jours; } catch (e) { toast(e.message, 'alerte'); }
  if (S.vue === 'archives') rendre();
}

async function chargerReglages() {
  try { S.reglages = await api('reglages'); } catch (e) { toast(e.message, 'alerte'); }
  if (S.vue === 'reglages') rendre();
}

function saisieEnCours() {
  const a = document.activeElement;
  return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && a.type !== 'checkbox';
}

function commandeRecue(c) {
  const mes = LS.get('mes_commandes', []); mes.push(c.id); LS.set('mes_commandes', mes.slice(-200));
  S.derniere = c.id;
}
/* Envoie les commandes restées sur le téléphone faute de réseau (la clé évite tout doublon). */
async function viderBoite() {
  while (S.boite.length) {
    try { const j = await api('commander', S.boite[0]); commandeRecue(j.commande); toast(`Commande envoyée (réseau revenu) : ${nomCmd(j.commande)}`, 'ok'); }
    catch (e) { if (e.reseau) return; toast('Commande non envoyée : ' + e.message, 'alerte'); }
    S.boite.shift(); LS.set('boite', S.boite); rendre();
  }
}

async function rafraichir() {
  let j;
  try { j = await api('etat'); } catch (e) { if (e.reseau && !S.horsLigne) { S.horsLigne = true; rendre(); } return; }
  if (S.horsLigne) { S.horsLigne = false; rendre(); }
  if (S.boite.length) await viderBoite();
  const avant = S.connu;
  const papierAvant = S.imprimante && S.imprimante.papier, imp = j.imprimante;
  S.commandes = j.commandes; S.imprimante = imp;
  if (imp.active && !imp.test && papierAvant && papierAvant !== imp.papier) {  // sonne une fois sur chaque téléphone, même en pleine commande
    if (imp.papier === 'vide') { bip(4); toast('Plus de papier dans l\'imprimante !', 'alerte'); }
    else if (imp.papier === 'capot') { bip(2); toast('Capot de l\'imprimante ouvert !', 'alerte'); }
    else if (imp.papier === 'bientot' && papierAvant === 'ok') toast('Bientôt plus de papier dans l\'imprimante');
  }
  if (j.carte_v && S.carteV && j.carte_v !== S.carteV) { try { await rechargerCarte(); } catch (e) { /* au prochain passage */ } }  // carte changée sur un autre téléphone
  if (j.carte_v) S.carteV = j.carte_v;
  // Prénom du serveur : gardé sur le téléphone et sur le serveur (si le téléphone l'a oublié, on le reprend)
  if (j.serveur && !LS.get('serveur', '')) LS.set('serveur', j.serveur);
  else if (!j.serveur && LS.get('serveur', '') && !S.serveurEnvoye) { S.serveurEnvoye = true; api('serveur', { serveur: LS.get('serveur', '') }).catch(() => {}); }
  if (!LS.get('serveur', '') && !S.feuille && !S.prenomDemande) { S.prenomDemande = true; S.feuille = { type: 'prenom' }; S.focus = '.prenom-serveur'; rendre(); }
  if (JSON.stringify(j.epuises || []) !== JSON.stringify(S.epuises)) { S.epuises = j.epuises || []; carteActive.memo = null; }
  const ids = new Set(j.commandes.map(c => c.id));
  if (avant) {
    const nouvelles = j.commandes.filter(c => !avant.ids.has(c.id) && pourCuisine(c));
    if (nouvelles.length && LS.get('mode_cuisine', false)) { bip(3); toast('Nouvelle commande : ' + nouvelles.map(nomCmd).join(', '), 'ok'); }
    const mes = new Set(LS.get('mes_commandes', []));
    const pretes = j.commandes.filter(c => c.etat === 'prete' && avant.etats[c.id] === 'en_cours' && mes.has(c.id) && !toutDonne(c));
    if (pretes.length && !LS.get('mode_cuisine', false)) { bip(2); toast('Prête : ' + pretes.map(nomCmd).join(', '), 'ok'); }
  }
  S.connu = { ids, etats: Object.fromEntries(j.commandes.map(c => [c.id, c.etat])) };
  const empreinte = JSON.stringify([j.commandes, j.imprimante, j.carte_v]);
  if (S.vue === 'roue' && !S.roue.edit && !saisieEnCours()) chargerRoue();
  if ((empreinte === rafraichir.derniere && S.vue !== 'cuisine' && S.vue !== 'tables') || S.vue === 'archives' || S.vue === 'roue') { rafraichir.derniere = empreinte; return; }
  rafraichir.derniere = empreinte;
  if (!saisieEnCours() && !S.feuille && !S.drag) rendre();
}

(async function demarrer() {
  try { const c = await api('carte'); S.carte = c; S.tables = c.tables || 20; } catch (e) { $app.innerHTML = `<p class="vide">${esc(e.message)}</p>`; return; }
  if (S.vue === 'reglages') chargerReglages();
  if (S.vue === 'archives') chargerJours();
  if (S.vue === 'roue') chargerRoue();
  rendre();
  await rafraichir();
  ecranAllume();
  setInterval(rafraichir, 4000);
  setInterval(() => { if (S.vue !== 'archives' && S.vue !== 'reglages' && S.vue !== 'roue' && !S.feuille && !S.drag && !saisieEnCours()) rendre(); }, 30000); // minutes écoulées
})();
