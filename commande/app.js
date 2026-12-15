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
  brouillon: LS.get('brouillon', { table: '', couverts: 0, lignes: [], note: '' }),
  cat: null, feuille: null, // fenêtre ouverte en bas d'écran
  commandes: [], imprimante: null, connu: null, reglages: null,
  envoi: false, terminees: false, toast: null,
};

/* ---------- utilitaires ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const euro = n => n == null ? '' : n.toFixed(2).replace('.', ',') + ' €';
const plat = id => { for (const c of S.carte.categories) for (const p of c.plats) if (p.id === id) return p; return null; };
const sauver = () => LS.set('brouillon', S.brouillon);
const nomTable = t => /^\d+$/.test(t) ? 'Table ' + t : t;

async function api(a, corps) {
  const r = await fetch('api.php?a=' + a, {
    method: corps ? 'POST' : 'GET', credentials: 'same-origin',
    headers: { 'X-Requested-With': 'vnp', 'Content-Type': 'application/json' },
    body: corps ? JSON.stringify(corps) : undefined,
  });
  let j = {};
  try { j = await r.json(); } catch (e) { throw new Error('Réponse illisible du serveur.'); }
  if (j.deconnecte) { location.reload(); throw new Error('Déconnecté'); }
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
  const nbCuisine = S.commandes.filter(c => c.etat === 'en_cours').length;
  $app.innerHTML = `
    <header class="barre">
      <nav class="onglets">
        <button data-a="vue" data-v="nouvelle" class="${S.vue === 'nouvelle' ? 'actif' : ''}">Nouvelle commande</button>
        <button data-a="vue" data-v="cuisine" class="${S.vue === 'cuisine' ? 'actif' : ''}">Cuisine${nbCuisine ? ` <b class="pastille">${nbCuisine}</b>` : ''}</button>
        <button data-a="vue" data-v="reglages" class="icone ${S.vue === 'reglages' ? 'actif' : ''}" aria-label="Réglages">⚙</button>
      </nav>
    </header>
    ${alerteImprimante()}
    <main class="vue-${S.vue}">${S.vue === 'nouvelle' ? vueNouvelle() : S.vue === 'cuisine' ? vueCuisine() : vueReglages()}</main>
    ${S.vue === 'nouvelle' ? barrePanier() : ''}
    ${S.feuille ? feuille() : ''}
    <div id="toast"></div>`;
  rendreToast();
  if (S.vue === 'nouvelle' && S.cat) {
    const chip = $app.querySelector(`.cats [data-c="${S.cat}"]`);
    if (chip) chip.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
}
function rendreToast() {
  const el = document.getElementById('toast');
  if (!el) return;
  el.className = S.toast ? 'toast visible ' + S.toast.type : 'toast';
  el.textContent = S.toast ? S.toast.msg : '';
}

function alerteImprimante() {
  const i = S.imprimante;
  if (!i || !i.active) return '';
  const erreurs = S.commandes.filter(c => c.ticket && c.ticket.etat === 'erreur');
  if (i.jamais_vue) return `<p class="alerte">L'imprimante ne s'est encore jamais connectée. Voir Réglages ⚙.</p>`;
  if (!i.en_ligne) return `<p class="alerte">Imprimante hors ligne : les tickets ne sortent pas. Vérifiez qu'elle est allumée et sur le Wi-Fi.</p>`;
  if (erreurs.length) return `<p class="alerte">Ticket non imprimé (${esc(erreurs.map(c => nomTable(c.table_nom)).join(', '))}) : papier ou capot ? Réimprimez depuis l'onglet Cuisine.</p>`;
  return '';
}

/* ---------- prise de commande ---------- */
function vueNouvelle() {
  if (!S.carte) return '<p class="vide">Chargement de la carte…</p>';
  const b = S.brouillon;
  if (!b.table) {
    let boutons = '';
    for (let t = 1; t <= S.tables; t++) {
      const occupee = S.commandes.some(c => c.table_nom === String(t) && (c.etat === 'en_cours' || c.etat === 'prete'));
      boutons += `<button data-a="table" data-t="${t}" class="${occupee ? 'occupee' : ''}">${t}</button>`;
    }
    return `<section class="tables"><h2>Quelle table ?</h2><div class="grille">${boutons}</div>
      <div class="autres"><button data-a="table" data-t="Comptoir">Comptoir</button><button data-a="table" data-t="À emporter">À emporter</button><button data-a="table-libre">Autre…</button></div>
      <p class="aide">Les tables en rouge ont déjà une commande en cours : une nouvelle commande y sera imprimée « SUITE ».</p></section>`;
  }
  const cats = S.carte.categories;
  if (!S.cat) S.cat = cats[0].id;
  const cat = cats.find(c => c.id === S.cat) || cats[0];
  const qtes = {};
  b.lignes.forEach(l => { qtes[l.id] = (qtes[l.id] || 0) + l.qte; });
  return `
    <section class="entete-cmd">
      <button data-a="changer-table" class="table-choisie">${esc(nomTable(b.table))} <small>changer</small></button>
      <div class="couverts"><span>Couverts</span>
        <button data-a="couverts" data-d="-1" aria-label="Moins">−</button><b>${b.couverts || '–'}</b><button data-a="couverts" data-d="1" aria-label="Plus">+</button></div>
    </section>
    <nav class="cats">${cats.map(c => `<button data-a="cat" data-c="${c.id}" class="${c.id === cat.id ? 'actif' : ''}">${esc(c.nom)}</button>`).join('')}
      <button data-a="libre">+ Article libre</button></nav>
    <ul class="plats">${cat.plats.map(p => `
      <li class="${qtes[p.id] ? 'choisi' : ''}">
        <button class="plat" data-a="ajouter" data-id="${p.id}">
          <span class="nom">${esc(p.nom)}</span>
          ${p.desc ? `<span class="desc">${esc(p.desc)}</span>` : ''}
          <span class="prix">${euro(p.prix)}${p.choix ? ' · <em>choix</em>' : ''}</span>
        </button>
        ${qtes[p.id] ? `<span class="qte"><button data-a="retirer" data-id="${p.id}" aria-label="Retirer un">−</button><b>${qtes[p.id]}</b></span>` : ''}
      </li>`).join('')}</ul>`;
}

function total() {
  return S.brouillon.lignes.reduce((s, l) => s + (l.prix || 0) * l.qte, 0);
}
function barrePanier() {
  const b = S.brouillon;
  if (!b.table || !b.lignes.length) return '';
  const n = b.lignes.reduce((s, l) => s + l.qte, 0);
  return `<footer class="panier"><button data-a="voir" class="btn principal large">Voir la commande · ${n} article${n > 1 ? 's' : ''} <span>${euro(total())}</span></button></footer>`;
}

function libelleLigne(l) {
  return `${l.qte} × ${esc(l.nom)}${l.options.length ? `<small> — ${esc(l.options.join(', '))}</small>` : ''}${l.note ? `<small class="note">! ${esc(l.note)}</small>` : ''}`;
}

function feuille() {
  const f = S.feuille;
  let contenu = '';
  if (f.type === 'choix') {
    const p = plat(f.id);
    contenu = `<h3>${esc(p.nom)}</h3>
      ${p.choix.map((ch, i) => `<fieldset><legend>${esc(ch.label)}</legend>
        ${ch.options.map((o, k) => `<label class="option"><input type="radio" name="c${i}" value="${k}" ${f.choix[i] === k ? 'checked' : ''} data-a="opt" data-i="${i}" data-k="${k}">
          <span>${esc(o.n)}${o.p ? ` <small>+${euro(o.p)}</small>` : ''}</span></label>`).join('')}</fieldset>`).join('')}
      <label class="champ">Remarque pour la cuisine<input type="text" maxlength="120" data-champ="note" value="${esc(f.note)}" placeholder="sans piment, bien cuit…"></label>
      <div class="qte-grande"><button data-a="fqte" data-d="-1">−</button><b>${f.qte}</b><button data-a="fqte" data-d="1">+</button></div>
      <button class="btn principal large" data-a="valider-choix">Ajouter</button>`;
  } else if (f.type === 'libre') {
    contenu = `<h3>Article libre</h3>
      <label class="champ">Intitulé<input type="text" maxlength="60" data-champ="nom" value="${esc(f.nom)}" placeholder="ex. : assiette de crudités"></label>
      <label class="champ">Remarque<input type="text" maxlength="120" data-champ="note" value="${esc(f.note)}"></label>
      <div class="qte-grande"><button data-a="fqte" data-d="-1">−</button><b>${f.qte}</b><button data-a="fqte" data-d="1">+</button></div>
      <button class="btn principal large" data-a="valider-libre">Ajouter</button>`;
  } else if (f.type === 'panier') {
    const b = S.brouillon;
    contenu = `<h3>${esc(nomTable(b.table))}${b.couverts ? ` · ${b.couverts} couverts` : ''}</h3>
      <ul class="lignes">${b.lignes.map((l, i) => `<li>
        <span class="lib">${libelleLigne(l)}</span>
        <span class="actions"><button data-a="lqte" data-i="${i}" data-d="-1" aria-label="Moins">−</button><button data-a="lqte" data-i="${i}" data-d="1" aria-label="Plus">+</button><button data-a="lnote" data-i="${i}" aria-label="Remarque">✎</button></span>
      </li>`).join('')}</ul>
      <label class="champ">Note pour toute la commande<input type="text" maxlength="200" data-champ="note-cmd" value="${esc(b.note)}" placeholder="allergie, enfant, attendre pour les plats…"></label>
      <p class="total">Total indicatif <b>${euro(total())}</b></p>
      <button class="btn principal large" data-a="envoyer" ${S.envoi ? 'disabled' : ''}>${S.envoi ? 'Envoi…' : 'Envoyer en cuisine'}</button>
      <button class="btn lien" data-a="vider">Vider la commande</button>`;
  } else if (f.type === 'note') {
    const l = S.brouillon.lignes[f.i];
    contenu = `<h3>${esc(l.nom)}</h3><label class="champ">Remarque pour la cuisine<input type="text" maxlength="120" data-champ="note" value="${esc(f.note)}" autofocus></label>
      <button class="btn principal large" data-a="valider-note">OK</button>`;
  } else if (f.type === 'actions') {
    const c = S.commandes.find(x => x.id === f.id);
    if (!c) return '';
    contenu = `<h3>${esc(nomTable(c.table_nom))} · n° ${c.numero}</h3>
      ${c.etat !== 'en_cours' ? `<button class="btn large" data-a="statut" data-id="${c.id}" data-e="en_cours">Remettre en préparation</button>` : ''}
      ${c.etat !== 'servie' ? `<button class="btn large" data-a="statut" data-id="${c.id}" data-e="servie">Marquer servie</button>` : ''}
      ${S.imprimante && S.imprimante.active ? `<button class="btn large" data-a="reimprimer" data-id="${c.id}">Réimprimer le ticket</button>` : ''}
      <button class="btn large" data-a="imprimer-ecran" data-id="${c.id}">Imprimer depuis cet appareil</button>
      ${c.etat !== 'annulee' ? `<button class="btn large danger" data-a="statut" data-id="${c.id}" data-e="annulee">Annuler la commande</button>` : ''}`;
  }
  return `<div class="voile" data-a="fermer"></div><section class="feuille" role="dialog" aria-modal="true">
    <button class="fermer" data-a="fermer" aria-label="Fermer">×</button>${contenu}</section>`;
}

/* ---------- écran cuisine ---------- */
function minutes(c) { return Math.max(0, Math.floor((Date.now() / 1000 - c.cree) / 60)); }

function carteCommande(c) {
  const m = minutes(c);
  const tk = c.ticket ? { attente: 'ticket en attente', envoye: 'ticket envoyé', imprime: 'ticket imprimé ✓', erreur: 'ticket NON imprimé', expire: 'ticket non imprimé' }[c.ticket.etat] : '';
  return `<article class="cmd etat-${c.etat} ${m >= 20 && c.etat === 'en_cours' ? 'retard' : ''}">
    <header>
      <h3>${esc(nomTable(c.table_nom))}${c.suite ? ' <span class="suite">SUITE</span>' : ''}</h3>
      <span class="meta">n° ${c.numero} · ${c.heure}${c.couverts ? ` · ${c.couverts} couv.` : ''}${c.serveur ? ` · ${esc(c.serveur)}` : ''}</span>
      <span class="depuis">${c.etat === 'en_cours' ? (m ? m + ' min' : 'à l\'instant') : c.etat === 'prete' ? 'prête' : c.etat === 'servie' ? 'servie' : 'annulée'}</span>
    </header>
    <ul>${c.lignes.map(l => `<li class="${l.cat === 'boissons' ? 'boisson' : ''}"><b>${l.qte}×</b> ${esc(l.nom)}${l.options.length ? `<span class="opt">${esc(l.options.join(' · '))}</span>` : ''}${l.note ? `<span class="rq">! ${esc(l.note)}</span>` : ''}</li>`).join('')}</ul>
    ${c.note ? `<p class="rq">Note : ${esc(c.note)}</p>` : ''}
    <footer>
      ${c.etat === 'en_cours' ? `<button class="btn principal" data-a="statut" data-id="${c.id}" data-e="prete">Prête</button>` : ''}
      ${c.etat === 'prete' ? `<button class="btn" data-a="statut" data-id="${c.id}" data-e="servie">Servie</button>` : ''}
      <button class="btn" data-a="actions" data-id="${c.id}" aria-label="Plus d'actions">⋯</button>
      ${tk ? `<small class="tk tk-${c.ticket.etat}">${tk}</small>` : ''}
    </footer>
  </article>`;
}

function vueCuisine() {
  const actives = S.commandes.filter(c => c.etat === 'en_cours' || c.etat === 'prete').sort((a, b) => a.id - b.id);
  const finies = S.commandes.filter(c => c.etat === 'servie' || c.etat === 'annulee');
  const son = LS.get('son', true);
  return `
    <div class="outils">
      <button class="btn petit" data-a="son">${son ? '🔔 Son activé' : '🔕 Son coupé'}</button>
      ${LS.get('mode_cuisine', false) ? '<span class="aide">Tablette cuisine : l\'écran reste allumé.</span>' : ''}
    </div>
    ${actives.length ? `<div class="mur">${actives.map(carteCommande).join('')}</div>` : '<p class="vide">Aucune commande en cours.</p>'}
    ${finies.length ? `<button class="btn lien" data-a="terminees">${S.terminees ? 'Masquer' : 'Voir'} les ${finies.length} commande${finies.length > 1 ? 's' : ''} terminée${finies.length > 1 ? 's' : ''} aujourd'hui</button>
      ${S.terminees ? `<div class="mur finies">${finies.map(carteCommande).join('')}</div>` : ''}` : ''}`;
}

/* Impression navigateur (tablette reliée à une imprimante, ou PDF) : un ticket simple. */
function imprimerEcran(c) {
  const w = window.open('', '_blank', 'width=400,height=600');
  if (!w) { toast('Autorisez les fenêtres pour imprimer.', 'alerte'); return; }
  w.document.write(`<!doctype html><meta charset="utf-8"><title>Ticket</title><style>
    body{font:14px/1.35 monospace;width:72mm;margin:0 auto}h1{font-size:26px;text-align:center;margin:.2em 0}
    p{text-align:center;margin:0 0 .5em}li{font-size:17px;font-weight:bold;margin:.3em 0}small{display:block;font-weight:normal;font-size:13px;padding-left:1.5em}ul{list-style:none;padding:0;border-top:1px dashed;border-bottom:1px dashed}</style>
    <h1>${c.suite ? 'SUITE · ' : ''}${esc(nomTable(c.table_nom)).toUpperCase()}</h1><p>n° ${c.numero} · ${c.heure}${c.couverts ? ' · ' + c.couverts + ' couv.' : ''}</p>
    <ul>${c.lignes.map(l => `<li>${l.qte} × ${esc(l.nom)}${l.options.map(o => `<small>&gt; ${esc(o)}</small>`).join('')}${l.note ? `<small>! ${esc(l.note)}</small>` : ''}</li>`).join('')}</ul>
    ${c.note ? `<p><b>NOTE : ${esc(c.note)}</b></p>` : ''}`);
  w.document.close(); w.focus(); w.print();
}

/* ---------- réglages ---------- */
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
    <label class="interrupteur"><input type="checkbox" data-a="imprimante-active" ${r.imprimante_active ? 'checked' : ''}><span>Imprimer un ticket pour chaque commande</span>
      <small>L'imprimante, reliée au réseau du restaurant, vient chercher les tickets sur le site toute seule.</small></label>
    <div class="bloc">
      <div class="modeles">
        <label class="option"><input type="radio" name="modele" value="star" data-a="modele" ${r.modele === 'star' ? 'checked' : ''}><span>Star <small>(TSP143IV, mC-Print3… « CloudPRNT »)</small></span></label>
        <label class="option"><input type="radio" name="modele" value="epson" data-a="modele" ${r.modele === 'epson' ? 'checked' : ''}><span>Epson <small>(TM-m30III… « Server Direct Print »)</small></span></label>
      </div>
      ${r.modele === 'star' ? `
      <p>Dans la page de réglage de l'imprimante (son adresse IP dans un navigateur, ou l'appli Star Quick Setup Utility), rubrique <em>Star CloudPRNT</em> : activer CloudPRNT et saisir</p>
      <dl><dt>URL du serveur</dt><dd><code>${esc(r.star_url)}</code></dd><dt>Intervalle</dt><dd>3 secondes</dd></dl>` : `
      <p>Dans la page de réglage de l'imprimante<br><em>TM-i Settings › Services › Server Direct Print</em> :</p>
      <dl><dt>URL</dt><dd><code>${esc(r.imprimante_url)}</code></dd><dt>ID</dt><dd><code>${esc(r.imprimante_id)}</code></dd><dt>Intervalle</dt><dd>3 secondes</dd></dl>`}
      <p>État : ${imp.jamais_vue ? 'jamais connectée' : imp.en_ligne ? '<b class="ok">en ligne</b>' : '<b class="ko">hors ligne</b>'}${imp.derniere_visite ? ` (dernier contact ${new Date(imp.derniere_visite * 1000).toLocaleString('fr-FR')})` : ''}</p>
      <button class="btn" data-a="test">Imprimer un ticket de test</button>
      ${r.modele === 'epson' ? `<label class="interrupteur"><input type="checkbox" data-a="sans-accents" ${r.sans_accents ? 'checked' : ''}><span>Tickets sans accents</span><small>À cocher seulement si les accents s'impriment mal.</small></label>` : ''}
    </div>`}

    <h2>Sécurité</h2>
    <details><summary>Changer le mot de passe</summary>
      <label class="champ">Mot de passe actuel<input type="password" data-champ="ancien" autocomplete="current-password"></label>
      <label class="champ">Nouveau mot de passe (8 caractères minimum)<input type="password" data-champ="nouveau" autocomplete="new-password"></label>
      <button class="btn" data-a="mdp">Changer (déconnecte tous les appareils)</button>
    </details>
    <button class="btn" data-a="deconnexion">Se déconnecter de cet appareil</button>
    <button class="btn danger" data-a="deconnexion-partout">Déconnecter tous les appareils</button>
    ${r ? `<p class="aide">Données enregistrées ${esc(r.donnees)}.</p>` : ''}
  </section>`;
}

/* ---------- actions ---------- */
function ajouterLigne(l) {
  const b = S.brouillon;
  const meme = b.lignes.find(x => x.id === l.id && x.nom === l.nom && x.note === l.note && JSON.stringify(x.choix) === JSON.stringify(l.choix));
  if (meme) meme.qte += l.qte; else b.lignes.push(l);
  sauver();
}

function prixAvecChoix(p, choix) {
  if (p.prix == null) return null;
  let s = p.prix;
  (p.choix || []).forEach((ch, i) => { const o = ch.options[choix[i]]; if (o && o.p) s += o.p; });
  return s;
}

const actions = {
  vue(el) { S.vue = el.dataset.v; S.feuille = null; LS.set('vue', S.vue); if (S.vue === 'reglages') chargerReglages(); rendre(); window.scrollTo(0, 0); },
  table(el) { S.brouillon.table = el.dataset.t; sauver(); rendre(); },
  'table-libre'() { const t = prompt('Nom de la table ou du client :'); if (t && t.trim()) { S.brouillon.table = t.trim().slice(0, 20); sauver(); rendre(); } },
  'changer-table'() { S.brouillon.table = ''; sauver(); rendre(); },
  couverts(el) { const b = S.brouillon; b.couverts = Math.max(0, Math.min(99, (b.couverts || 0) + +el.dataset.d)); sauver(); rendre(); },
  cat(el) { S.cat = el.dataset.c; rendre(); },
  ajouter(el) {
    const p = plat(el.dataset.id);
    if (p.choix) { S.feuille = { type: 'choix', id: p.id, choix: p.choix.map(() => 0), note: '', qte: 1 }; rendre(); return; }
    ajouterLigne({ id: p.id, nom: p.nom, qte: 1, choix: [], options: [], note: '', prix: p.prix });
    rendre();
  },
  retirer(el) {
    const b = S.brouillon;
    for (let i = b.lignes.length - 1; i >= 0; i--) if (b.lignes[i].id === el.dataset.id) { if (--b.lignes[i].qte <= 0) b.lignes.splice(i, 1); break; }
    sauver(); rendre();
  },
  opt(el) { S.feuille.choix[+el.dataset.i] = +el.dataset.k; },
  fqte(el) { S.feuille.qte = Math.max(1, Math.min(99, S.feuille.qte + +el.dataset.d)); rendre(); },
  'valider-choix'() {
    const f = S.feuille, p = plat(f.id);
    ajouterLigne({ id: p.id, nom: p.nom, qte: f.qte, choix: f.choix.slice(), options: p.choix.map((ch, i) => ch.options[f.choix[i]].n), note: f.note.trim(), prix: prixAvecChoix(p, f.choix) });
    S.feuille = null; rendre(); toast(p.nom + ' ajouté');
  },
  libre() { S.feuille = { type: 'libre', nom: '', note: '', qte: 1 }; rendre(); },
  'valider-libre'() {
    const f = S.feuille; if (!f.nom.trim()) { toast('Indiquez un intitulé.'); return; }
    ajouterLigne({ id: '__libre', nom: f.nom.trim(), qte: f.qte, choix: [], options: [], note: f.note.trim(), prix: null });
    S.feuille = null; rendre();
  },
  voir() { S.feuille = { type: 'panier' }; rendre(); },
  lqte(el) {
    const b = S.brouillon, l = b.lignes[+el.dataset.i];
    l.qte += +el.dataset.d; if (l.qte <= 0) b.lignes.splice(+el.dataset.i, 1);
    sauver(); if (!b.lignes.length) S.feuille = null; rendre();
  },
  lnote(el) { const i = +el.dataset.i; S.feuille = { type: 'note', i, note: S.brouillon.lignes[i].note }; rendre(); },
  'valider-note'() { S.brouillon.lignes[S.feuille.i].note = S.feuille.note.trim(); sauver(); S.feuille = { type: 'panier' }; rendre(); },
  vider() { if (confirm('Vider cette commande ?')) { S.brouillon = { table: '', couverts: 0, lignes: [], note: '' }; sauver(); S.feuille = null; rendre(); } },
  async envoyer() {
    if (S.envoi) return;
    S.envoi = true; rendre();
    const b = S.brouillon;
    try {
      const j = await api('commander', { table: b.table, couverts: b.couverts, note: b.note, serveur: LS.get('serveur', ''),
        lignes: b.lignes.map(l => ({ id: l.id, nom: l.nom, qte: l.qte, choix: l.choix, note: l.note })) });
      const mes = LS.get('mes_commandes', []); mes.push(j.commande.id); LS.set('mes_commandes', mes.slice(-200));
      S.brouillon = { table: '', couverts: 0, lignes: [], note: '' }; sauver();
      S.feuille = null; S.cat = null;
      toast(`Envoyée en cuisine : ${nomTable(j.commande.table_nom)} (n° ${j.commande.numero})`, 'ok');
      rafraichir();
    } catch (e) { toast(e.message + ' La commande est gardée, réessayez.', 'alerte'); }
    S.envoi = false; rendre();
  },
  fermer() { S.feuille = (S.feuille && S.feuille.type === 'note') ? { type: 'panier' } : null; rendre(); },
  async statut(el) {
    const id = +el.dataset.id, e = el.dataset.e;
    if (e === 'annulee' && !confirm('Annuler cette commande ?')) return;
    const c = S.commandes.find(x => x.id === id); if (c) c.etat = e;
    S.feuille = null; rendre();
    try { await api('statut', { id, etat: e }); } catch (err) { toast(err.message, 'alerte'); }
    rafraichir();
  },
  actions(el) { S.feuille = { type: 'actions', id: +el.dataset.id }; rendre(); },
  async reimprimer(el) { try { await api('reimprimer', { id: +el.dataset.id }); toast('Ticket renvoyé à l\'imprimante.'); } catch (e) { toast(e.message, 'alerte'); } S.feuille = null; rafraichir(); },
  'imprimer-ecran'(el) { const c = S.commandes.find(x => x.id === +el.dataset.id); S.feuille = null; rendre(); if (c) imprimerEcran(c); },
  terminees() { S.terminees = !S.terminees; rendre(); },
  son() { LS.set('son', !LS.get('son', true)); if (LS.get('son', true)) bip(1); rendre(); },
  'son-case'(el) { LS.set('son', el.checked); if (el.checked) bip(1); },
  'mode-cuisine'(el) { LS.set('mode_cuisine', el.checked); if (el.checked) { ecranAllume(); bip(1); toast('Cet appareil est la tablette de la cuisine.'); } },
  async 'imprimante-active'(el) { await option('imprimante_active', el.checked); },
  async modele(el) { await option('imprimante_modele', el.value); },
  async 'sans-accents'(el) { await option('ticket_sans_accents', el.checked); },
  async test() { try { await api('test', {}); toast('Ticket de test envoyé : il sort dans quelques secondes si l\'imprimante est en ligne.'); } catch (e) { toast(e.message, 'alerte'); } },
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
});
$app.addEventListener('input', e => {
  const el = e.target, c = el.dataset.champ;
  if (!c) return;
  if (c === 'note-cmd') { S.brouillon.note = el.value; sauver(); }
  else if (c === 'serveur') LS.set('serveur', el.value.trim());
  else if (S.feuille && (c === 'note' || c === 'nom')) S.feuille[c] = el.value;
});

/* ---------- données ---------- */
async function chargerReglages() {
  try { S.reglages = await api('reglages'); } catch (e) { toast(e.message, 'alerte'); }
  if (S.vue === 'reglages') rendre();
}

function saisieEnCours() {
  const a = document.activeElement;
  return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && a.type !== 'checkbox';
}

async function rafraichir() {
  let j;
  try { j = await api('etat'); } catch (e) { return; }
  const avant = S.connu;
  S.commandes = j.commandes; S.imprimante = j.imprimante;
  const ids = new Set(j.commandes.map(c => c.id));
  if (avant) {
    const nouvelles = j.commandes.filter(c => !avant.ids.has(c.id));
    if (nouvelles.length && LS.get('mode_cuisine', false)) { bip(3); toast('Nouvelle commande : ' + nouvelles.map(c => nomTable(c.table_nom)).join(', '), 'ok'); }
    const mes = new Set(LS.get('mes_commandes', []));
    const pretes = j.commandes.filter(c => c.etat === 'prete' && avant.etats[c.id] === 'en_cours' && mes.has(c.id));
    if (pretes.length && !LS.get('mode_cuisine', false)) { bip(2); toast('Prête : ' + pretes.map(c => nomTable(c.table_nom)).join(', '), 'ok'); }
  }
  S.connu = { ids, etats: Object.fromEntries(j.commandes.map(c => [c.id, c.etat])) };
  if (!saisieEnCours() && !S.feuille) rendre();
}

(async function demarrer() {
  try { const c = await api('carte'); S.carte = c; S.tables = c.tables || 20; } catch (e) { $app.innerHTML = `<p class="vide">${esc(e.message)}</p>`; return; }
  if (S.vue === 'reglages') chargerReglages();
  rendre();
  await rafraichir();
  ecranAllume();
  setInterval(rafraichir, 4000);
  setInterval(() => { if (S.vue === 'cuisine' && !S.feuille) rendre(); }, 30000); // minutes écoulées
})();
