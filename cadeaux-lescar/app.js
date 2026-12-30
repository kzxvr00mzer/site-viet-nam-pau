/* Roue des cadeaux du restaurant de Lescar : gains, lots, réglages. Même interface que l'onglet 🎁 de l'appli de Pau. */
'use strict';

const $app = document.getElementById('appli');
const codeVide = () => ({ code: '', ticket: undefined, envoi: false, fait: null });
const S = { vue: 'valider', val: codeVide(), roue: { q: '', data: null, edit: null }, toast: null };

/* ---------- utilitaires ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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

function saisieEnCours() {
  const a = document.activeElement;
  return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA') && a.type !== 'checkbox';
}

/* ---------- rendu ---------- */
function rendre() {
  $app.innerHTML = `
    <header class="barre"><nav class="onglets">
      <button data-a="vue" data-v="valider" class="${S.vue === 'valider' ? 'actif' : ''}">🎁 Valider</button>
      <button data-a="vue" data-v="cadeaux" class="${S.vue === 'cadeaux' ? 'actif' : ''}">Tous les gains</button>
      <button data-a="vue" data-v="reglages" class="icone ${S.vue === 'reglages' ? 'actif' : ''}" aria-label="Réglages">⚙</button>
    </nav></header>
    <main class="vue-roue">${S.vue === 'reglages' ? vueReglages() : S.vue === 'cadeaux' ? vueRoue() : vueValider()}</main>
    <div id="toast"></div>`;
  rendreToast();
}
function rendreToast() {
  const el = document.getElementById('toast');
  if (!el) return;
  el.className = S.toast ? 'toast visible ' + S.toast.type : 'toast';
  el.textContent = S.toast ? S.toast.msg : '';
}

/* ---------- valider un cadeau : l'écran d'ouverture, simplifié comme à Pau mais sans impression (demande de Kevin) ---------- */
function vueValider() {
  return `<section class="valider"><h2>Valider un cadeau<br><small>Le Vietnam Lescar</small></h2>
    <label class="champ">Code du ticket du client<span class="code-cadeau"><b>VL-</b><input type="text" inputmode="numeric" maxlength="8" data-champ="code-cadeau" value="${esc(S.val.code)}" placeholder="1234" autocomplete="off" enterkeyhint="done"></span></label>
    <div id="cadeau-suite" aria-live="polite">${suiteCadeau()}</div></section>`;
}
function suiteCadeau() {
  const f = S.val, t = f.ticket;
  if (f.fait) return `<div class="cadeau-fait">✓ Cadeau validé<b>${esc(f.fait.nom)}</b>${esc(f.fait.code)}</div>
    <button class="btn principal large" data-a="cadeau-suivant">Code suivant</button>
    <button class="btn lien" data-a="cadeau-annuler">Erreur ? Annuler cette validation</button>`;
  if (f.code.length < 4) return `<p class="aide">Tapez les chiffres du code affiché sur le téléphone du client.</p>`;
  if (t === undefined) return `<p class="aide">Recherche…</p>`;
  if (!t) return `<p class="alerte">Code inconnu : ce ticket n'a pas été tiré sur notre roue.</p>`;
  const quand = s => new Date(s * 1000).toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const lot = `<div class="lot-cadeau"><b>${esc(t.nom)}</b>${t.detail ? `<small>${esc(t.detail)}</small>` : ''}</div>`;
  if (t.statut === 'utilise') return `${lot}<p class="alerte">Déjà utilisé le ${quand(t.utilise)}. Ne donnez pas le cadeau.</p>`;
  if (t.statut === 'expire') return `${lot}<p class="alerte">Ticket expiré depuis le ${new Date(t.expire * 1000).toLocaleDateString('fr-FR')}.</p>`;
  return `${lot}<button class="btn principal large" data-a="cadeau-ok" ${f.envoi ? 'disabled' : ''}>${f.envoi ? 'Validation…' : 'Valider le cadeau ✓'}</button>`;
}
const viserCode = () => { const i = $app.querySelector('[data-champ="code-cadeau"]'); if (i) i.focus(); };
function majCadeau() { const z = $app.querySelector('#cadeau-suite'); if (z) z.innerHTML = suiteCadeau(); }  // seule la suite est redessinée : le clavier reste ouvert
async function chercherCadeau() {
  const f = S.val, code = f.code;
  let t;
  try { t = (await api('roue_ticket', { code: 'VL-' + code })).ticket; } catch (e) { toast(e.message, 'alerte'); return; }
  if (S.val === f && f.code === code && !f.fait) { f.ticket = t; majCadeau(); }
}

/* ---------- gains de la roue ---------- */
function vueRoue() {
  const r = S.roue, d = r.data;
  const recherche = `<div class="recherche"><input type="search" inputmode="numeric" data-champ="q-roue" placeholder="Chercher un code : VL-…" value="${esc(r.q)}" enterkeyhint="search"></div>`;
  if (!d) return `<h2>Gains de la roue</h2>${recherche}<p class="vide">Chargement…</p>`;
  if (r.edit) return vueRoueLots();
  const st = d.stats;
  const statut = t => t.statut === 'utilise' ? `<span class="etiquette gain-utilise">Utilisé</span>`
    : t.statut === 'expire' ? `<span class="etiquette gain-expire">Expiré</span>` : `<span class="etiquette gain-valide">À remettre</span>`;
  const quand = s => new Date(s * 1000).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const ligne = t => `<li class="gain ${t.statut}">
      <div><b class="code">${esc(t.code)}</b> ${statut(t)}<br><span class="lot">${esc(t.nom)}</span>
      <small>Tiré le ${quand(t.cree)}${t.utilise ? ` · remis le ${quand(t.utilise)}${t.valide_par === 'pin' ? ' (PIN)' : ''}` : t.statut === 'valide' ? ` · valable jusqu'au ${new Date((t.expire - 86400) * 1000).toLocaleDateString('fr-FR')}` : ''}</small></div>
      <div class="gain-actions">${t.statut === 'valide' ? `<button class="btn petit principal" data-a="roue-valider" data-code="${esc(t.code)}">Remis ✓</button>` : t.statut === 'utilise' ? `<button class="btn petit" data-a="roue-devalider" data-code="${esc(t.code)}">↺ Annuler</button>` : ''}
        ${r.suppr === t.code ? '' : `<button class="btn petit danger" data-a="roue-suppr" data-code="${esc(t.code)}" aria-label="Supprimer le ticket ${esc(t.code)}">🗑 Supprimer</button>`}</div>
      ${r.suppr === t.code ? `<div class="gain-suppr"><label>Code PIN du personnel, pour supprimer ce ticket (le client pourra rejouer)<input class="pin-roue" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off"></label>
        <button class="btn petit" data-a="roue-suppr-non">Annuler</button><button class="btn petit principal" data-a="roue-suppr-ok" data-code="${esc(t.code)}">Supprimer</button></div>` : ''}</li>`;
  return `<h2>Gains de la roue</h2>
    ${d.pin ? '' : `<p class="alerte">Choisissez le code PIN du personnel (onglet Réglages) pour valider aussi les gains sur le téléphone du client.</p>`}
    <p class="chiffres"><span><b>${st.aujourdhui}</b> aujourd'hui</span><span><b>${st.total}</b> au total</span><span><b>${st.utilises}</b> remis</span></p>
    <details class="roue-voir"${r.voir ? ' open' : ''}><summary>La roue : ${d.lots.length} lots</summary>${apercuRoue()}<ul class="lots-roue">${d.lots.map(l => `<li><b>${String(l.pct).replace('.', ',')} %</b> ${esc(l.nom)}</li>`).join('')}</ul>
      <button class="btn" data-a="roue-modifier">✏️ Modifier les lots et les pourcentages</button></details>
    ${st.total ? `<details><summary>Lots tirés</summary><ul class="lots-roue">${Object.entries(st.parlot).map(([n, k]) => `<li><b>${k}</b> ${esc(n)}</li>`).join('')}</ul></details>` : ''}
    ${recherche}
    ${d.tickets.length ? `<ul class="gains">${d.tickets.map(ligne).join('')}</ul>` : `<p class="vide petit">${r.q ? 'Aucun ticket avec ce code : il n\'a pas été tiré sur notre roue.' : 'Aucun tour de roue pour l\'instant.'}</p>`}
    <p class="aide">Le client montre son ticket : vérifiez que le code est ici « À remettre », donnez le lot, puis touchez « Remis ✓ » (ou tapez le PIN sur son téléphone).</p>`;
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
/* Aperçu : la vraie page /jeu-lescar, en mode « roue seule », dans un cadre ; on lui envoie les lots affichés. */
const apercuRoue = () => `<div class="apercu-roue"><iframe src="/jeu-lescar/?apercu=1" title="Aperçu de la roue" loading="lazy"></iframe>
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
    if (S.vue === 'cadeaux' && !saisieEnCours()) rendre(); else majRoue();
  } catch (e) { toast(e.message, 'alerte'); }
}
/* Met à jour la liste sans faire perdre le curseur du champ de recherche. */
function majRoue() {
  const champ = $app.querySelector('[data-champ="q-roue"]');
  if (!champ || S.vue !== 'cadeaux' || S.roue.edit) return;
  const zone = document.createElement('div'); zone.innerHTML = vueRoue();
  const liste = zone.querySelector('.gains, .vide'), ancienne = $app.querySelector('main .gains, main .vide');
  if (liste && ancienne) ancienne.replaceWith(liste);
}

/* ---------- réglages ---------- */
function vueReglages() {
  const d = S.roue.data;
  return `<section class="reglages">
    <h2>Page des clients</h2>
    <p><a href="/jeu-lescar/" target="_blank" rel="noopener">viet-nam-pau.fr/jeu-lescar</a></p>

    <h2>Code PIN du personnel</h2>
    <p class="aide">À taper sur le téléphone du client pour valider un gain (4 à 8 chiffres). Ne le donnez pas aux clients.
      ${d ? (d.pin ? '<b class="ok">PIN choisi.</b>' : '<b class="ko">Pas encore de PIN.</b>') : ''}</p>
    <label class="champ">${d && d.pin ? 'Nouveau code PIN' : 'Code PIN'}<input type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" data-champ="roue-pin" autocomplete="off"></label>
    <button class="btn" data-a="roue-pin">Enregistrer le PIN</button>

    <h2>Rejouer</h2>
    <p class="aide">Pour vos essais : la roue retient chaque téléphone. Ce bouton efface le ticket de <b>ce</b> téléphone pour pouvoir rejouer (les clients n'y ont pas accès).</p>
    <button class="btn" data-a="roue-rejouer">Rejouer à la roue sur ce téléphone</button>
    <p class="aide">Remise à zéro : chaque téléphone qui a déjà joué peut rejouer <b>une</b> fois. Les gains déjà gagnés restent valables.</p>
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
  </section>`;
}

/* ---------- actions ---------- */
const actions = {
  vue(el) { S.vue = el.dataset.v; S.roue.edit = S.roue.suppr = S.roue.tourPin = null; rendre(); window.scrollTo(0, 0); chargerRoue(); },
  async 'cadeau-ok'() {
    const f = S.val;
    if (f.envoi || !f.ticket) return;
    f.envoi = true; majCadeau();
    try { f.fait = (await api('roue_valider', { code: f.ticket.code })).ticket; if (S.val === f) { const i = $app.querySelector('[data-champ="code-cadeau"]'); if (i) i.blur(); majCadeau(); } }
    catch (e) { f.envoi = false; toast(e.message, 'alerte'); if (S.val === f) { majCadeau(); if (!e.reseau) chercherCadeau(); } }
  },
  'cadeau-suivant'() { S.val = codeVide(); rendre(); viserCode(); },
  async 'cadeau-annuler'() {
    const f = S.val;
    if (!f.fait || !confirm(`Annuler la validation de ${f.fait.code} ? Le client pourra encore utiliser son ticket.`)) return;
    try { f.ticket = (await api('roue_annuler', { code: f.fait.code })).ticket; f.fait = null; f.envoi = false; toast('Validation annulée', 'ok'); majCadeau(); }
    catch (e) { toast(e.message, 'alerte'); }
  },
  async 'roue-valider'(el) {
    const code = el.dataset.code;
    if (!confirm(`Le gain ${code} a bien été remis au client ? Le ticket passera « utilisé ».`)) return;
    try { await api('roue_valider', { code }); toast(code + ' : gain remis', 'ok'); } catch (e) { toast(e.message, 'alerte'); }
    chargerRoue();
  },
  async 'roue-devalider'(el) {
    const code = el.dataset.code;
    if (!confirm(`Annuler la validation de ${code} ? Le ticket redeviendra « à remettre ».`)) return;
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
    if (!(S.roue.data && S.roue.data.pin)) { toast('Choisissez d\'abord le code PIN du personnel, juste au-dessus.', 'alerte'); return; }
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
    ['vnl-roue-v1', 'vnl-roue-appareil', 'vnl-roue-avis'].forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
    toast('C\'est fait : ouvrez viet-nam-pau.fr/jeu-lescar pour rejouer.', 'ok');
  },
  async 'roue-pin'() {
    const pin = $app.querySelector('[data-champ="roue-pin"]').value.trim();
    try { await api('roue_pin', { pin }); toast('Code PIN enregistré', 'ok'); await chargerRoue(); rendre(); } catch (e) { toast(e.message, 'alerte'); }
  },
  async mdp() {
    const a = $app.querySelector('[data-champ="ancien"]').value, n = $app.querySelector('[data-champ="nouveau"]').value;
    try { await api('mot_de_passe', { ancien: a, nouveau: n }); } catch (e) { toast(e.message, 'alerte'); }
  },
  async deconnexion() { if (confirm('Se déconnecter de cet appareil ?')) await api('deconnexion', {}).catch(() => location.reload()); },
  async 'deconnexion-partout'() { if (confirm('Déconnecter tous les appareils ? Il faudra ressaisir le mot de passe partout.')) await api('deconnexion', { partout: true }).catch(() => location.reload()); },
};
$app.addEventListener('click', e => {
  const el = e.target.closest('[data-a]'), f = el && actions[el.dataset.a];
  if (f) { e.preventDefault(); f(el); }
});
$app.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.dataset.champ === 'code-cadeau') { e.preventDefault(); e.target.blur(); return; }
  if (e.key === 'Enter' && e.target.classList.contains('pin-roue')) { e.preventDefault(); e.target.closest('.gain-suppr').querySelector('.principal').click(); }
});
$app.addEventListener('input', e => {
  const el = e.target, c = el.dataset.champ;
  if (c === 'lot' && S.roue.edit) { S.roue.edit[+el.dataset.i][el.dataset.k] = el.value; if (el.dataset.k === 'pct') majTotalRoue(); clearTimeout(envoyerApercu.t); envoyerApercu.t = setTimeout(envoyerApercu, 250); }
  else if (c === 'code-cadeau') {
    const code = el.value.replace(/\D/g, '').slice(0, 5);
    if (el.value !== code) el.value = code;
    if (code === S.val.code) return;
    S.val = Object.assign(codeVide(), { code }); majCadeau();
    clearTimeout(chercherCadeau.t); if (code.length >= 4) chercherCadeau.t = setTimeout(chercherCadeau, 250);
  }
  else if (c === 'q-roue') { S.roue.q = el.value; clearTimeout(chargerRoue.t); chargerRoue.t = setTimeout(chargerRoue, 300); }
});

rendre();
viserCode();
chargerRoue();
const actualiser = () => { if (S.vue === 'cadeaux' && !document.hidden && !S.roue.edit && !saisieEnCours()) chargerRoue(); };
setInterval(actualiser, 5000);
document.addEventListener('visibilitychange', actualiser);
