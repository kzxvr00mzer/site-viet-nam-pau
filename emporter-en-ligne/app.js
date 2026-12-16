/* Le Vietnam Pau — commande à emporter en ligne (PROTOTYPE caché, paiement FICTIF façon Stripe). */
'use strict';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const euro = n => (Math.round(n * 100) / 100).toFixed(2).replace('.', ',') + ' €';
const LS = {
  get(k, d) { try { const v = localStorage.getItem('vnpweb_' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('vnpweb_' + k, JSON.stringify(v)); } catch (e) {} },
};

const S = {
  carte: null, epuises: [], jours: [], test: null, fenetres: {},
  panier: LS.get('panier', []),
  etape: 'carte', cat: null, recherche: '', filtre: '',
  jour: '', retrait: '', nom: LS.get('nom', ''), tel: LS.get('tel', ''), noteCmd: '', noteOuverte: -1,
  feuille: null,       // plat en cours de choix : { plat, choix: [], qte }
  panierOuvert: false,
  carteBancaire: { email: '', numero: '', expiration: '', cvc: '', titulaire: '' },
  paiement: { enCours: false, erreur: '', champ: '' },
  commande: null, suiviTimer: null,
  erreur: '', champ: '',
};

async function api(a, corps, params = '') {
  const r = await fetch('api.php?a=' + a + params, {
    method: corps ? 'POST' : 'GET', credentials: 'same-origin',
    headers: { 'X-Requested-With': 'vnp-web', 'Content-Type': 'application/json' },
    body: corps ? JSON.stringify(corps) : undefined,
  });
  const d = await r.json().catch(() => ({ erreur: 'Réponse illisible du serveur.' }));
  if (d.deconnecte) { location.reload(); throw new Error('déconnecté'); }
  return Object.assign(d, { _ok: r.ok });
}

/* ---------- carte ---------- */
function plat(id) {
  for (const c of S.carte.categories) for (const p of c.plats) if (p.id === id) return p;
  return null;
}
const options = ch => ch.options.map((o, k) => Object.assign({ k }, o)).filter(o => !o.cache);
function prixLigne(l) {
  const p = plat(l.id); if (!p) return 0;
  let s = p.prix;
  (p.choix || []).forEach((ch, i) => { const o = ch.options[l.choix[i]]; if (o && o.p) s += o.p; });
  return s;
}
function texteChoix(l) {
  const p = plat(l.id); if (!p) return [];
  return (p.choix || []).map((ch, i) => ch.options[l.choix[i]]?.n).filter(Boolean);
}
const PUCES = ['Sans oignons', 'Sans légumes', 'Sans coriandre', 'Sans cacahuètes', 'Pas épicé', 'Bien épicé', 'Sauce à part'];
const nbArticles = () => S.panier.reduce((s, l) => s + l.qte, 0);
const total = () => S.panier.reduce((s, l) => s + prixLigne(l) * l.qte, 0);
const sauver = () => { LS.set('panier', S.panier); };

function ajouter(id, choix, qte) {
  const cle = id + '|' + choix.join(',');
  const deja = S.panier.find(l => l.cle === cle);
  if (deja) deja.qte = Math.min(99, deja.qte + qte); else S.panier.push({ cle, id, choix, qte });
  sauver();
  if (!S.panierOuvert) toast(qte + ' × ' + plat(id).nom + ' ajouté');
}

let toastT;
function toast(t) {
  let el = $('#toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = t; el.classList.add('vu');
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('vu'), 1800);
}

/* ---------- créneaux ---------- */
function creneauChoisi() {
  if (S.jour === 'test') return S.test && S.retrait === S.test.h ? Object.assign({}, S.test, { test: true }) : null;
  const j = S.jours.find(x => x.jour === S.jour);
  const c = j && j.creneaux.find(x => x.h === S.retrait);
  return c ? Object.assign({ jour: j.jour, libelle: j.libelle }, c) : null;
}
const hFr = h => h.replace(':', 'h');
/* Menu du midi : retrait 12h–14h ; Menu du soir : 19h–21h30 (fenêtres envoyées par le serveur). */
const fenetreOk = (sv, h) => { const f = S.fenetres[sv]; return !f || (h >= f[0] && h <= f[1]); };
const fenetreTxt = sv => { const f = S.fenetres[sv]; return f ? 'entre ' + f.map(x => x.replace(/:00$/, 'h').replace(':', 'h')).join(' et ') : ''; };
const formulesPanier = () => [...new Set(S.panier.map(l => plat(l.id)).filter(p => p && p.service))];
const creneauOk = h => formulesPanier().every(p => fenetreOk(p.service, h));
function conflitsFormules(cr) {
  if (!cr || cr.test) return [];
  return formulesPanier().filter(p => !fenetreOk(p.service, cr.h));
}

/* ---------- rendu ---------- */
const bandeau = () => `<div class="bandeau-test">🧪 Prototype privé · paiement fictif, aucune somme débitée</div>`;
const entete = (retour) => `<header class="entete">
  ${retour ? `<button class="retour" data-a="${retour}" aria-label="Retour">‹</button>` : `<img src="/images/favicon.svg" alt="" width="40" height="40">`}
  <div><p class="sur-titre">Le Vietnam Pau</p><h1>${S.etape === 'retrait' ? 'Retrait & coordonnées' : 'Commander à emporter'}</h1></div>
</header>`;

/* Mise en valeur de la carte (photos du restaurant, descriptions, plats les plus commandés sur Uber Eats). */
const IMG = '/images/emporter/';
const EXTRA = {
  'ent-nems-au-porc-4-pcs': { img: 'nems.jpg', top: 1 },
  'f-menu-du-midi': { img: 'plateau.jpg', top: 2, desc: 'Entrée, plat, garniture et boisson au choix' },
  'f-menu-du-soir': { img: 'plateau.jpg', top: 2, desc: 'Entrée, plat, garniture et boisson au choix' },
  'sal-rouleau-de-printemps-1-pc': { img: 'rouleau.jpg', top: 3, desc: 'Porc et crevettes' },
  'sal-bo-bun-nem': { img: 'bobun.jpg', top: 4, desc: 'Bœuf citronnelle, nems, vermicelles, soja, carottes, salade' },
  'sal-bun-nem': { img: 'bobun.jpg' },
  'gar-riz-cantonais': { img: 'riz-cantonais.jpg', top: 5 },
  'vap-ha-kao-xiu-mai-6-pcs': { img: 'ha-kao.jpg', top: 6, desc: 'Raviolis vapeur aux crevettes (ha kao) et au porc (xiu mai)' },
  'ent-assiette-maison-12-pcs': { img: 'assiette-maison.jpg', top: 7 },
  'sou-soupe-pho-maison': { img: 'pho.jpg', top: 8, desc: 'Bouillon de bœuf, boulettes et émincé de bœuf, nouilles de riz, basilic, soja, oignons' },
  'ter-canard-laque': { img: 'canard-laque.jpg', top: 9 },
  'sal-salade-thailandaise': { img: 'salade-thai.jpg', desc: 'Bœuf, basilic thaï, carottes, salade' },
  'vap-raviolis-legumes-6-pcs': { img: 'raviolis-vapeur.jpg', veg: true },
  'vap-assiette-vapeur-9-pcs': { img: 'raviolis-vapeur.jpg' },
  'ter-poulet-au-curry': { img: 'poulet-curry.jpg' },
  'ter-lard-de-porc-caramelise': { img: 'lard-porc-caramel.jpg' },
  'ter-buf-a-la-citronnelle': { img: 'boeuf-du-chef.jpg' },
  'gar-nouilles-aux-legumes': { img: 'nouilles-legumes.jpg', veg: true },
  'sou-soupe-thai': { desc: 'Crevettes, raviolis, porc, lait de coco, piment, citron vert, ananas' },
  'sou-vermicelles-et-poulet': { desc: 'Poulet, champignons noirs, poireaux, vermicelles de riz' },
  'sou-nouilles-et-raviolis': { desc: 'Nouilles de blé, raviolis, crevettes, porc, poireaux' },
  'vap-crepes-vapeur-4-pcs': { desc: 'Porc, champignons noirs, crevettes' },
  'des-perles-de-coco': { desc: 'Lait de coco, cacahuètes', veg: true },
  'ent-nems-aux-legumes-4-pcs': { veg: true }, 'gar-riz-nature': { veg: true }, 'gar-vermicelles-de-riz': { veg: true },
  'gar-frites': { veg: true }, 'des-assiette-de-beignets': { veg: true }, 'des-nougat-mou': { veg: true }, 'des-nougat-croquant': { veg: true },
};
const MER = /crevette|calamar|saint-jacques|lotte|gambas|fruits-de-mer|crabe|papillote|bouchons/;
const info = p => EXTRA[p.id] || {};
const estMer = p => MER.test(p.id) && !/porc-et-crabe/.test(p.id);
const sansAccents = t => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const POUBELLE = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const FILTRES = [['', 'Tout'], ['top', '⭐ Les plus commandés'], ['veg', '🌱 Végétarien'], ['mer', '🦐 Poisson & fruits de mer']];

function tuilePlat(p) {
  const x = info(p), ep = S.epuises.includes(p.id);
  const dans = S.panier.filter(l => l.id === p.id).reduce((s, l) => s + l.qte, 0);
  const desc = p.desc || x.desc;
  return `<div class="plat ${ep ? 'epuise' : ''} ${x.img ? 'avec-photo' : ''}" data-a="plat" data-id="${p.id}" role="button" tabindex="${ep ? -1 : 0}" aria-disabled="${ep}">
    <span class="txt"><b>${esc(p.nom)}</b>
      <span class="ligne-prix">${euro(p.prix)}${x.top && x.top <= 5 ? '<span class="badge-pop">❤ Populaire</span>' : ''}${x.veg ? '<span class="badge-veg" title="Végétarien">🌱</span>' : ''}</span>
      ${p.service ? `<span class="pastille">Retrait ${fenetreTxt(p.service)}</span>` : ''}
      ${desc ? `<small>${esc(desc)}</small>` : ''}
      ${p.choix && !desc ? `<small class="choix-txt">${p.choix.map(ch => esc(ch.label === 'Lequel ?' ? 'Au choix' : ch.label)).join(' · ')}</small>` : ''}
      ${ep ? '<small class="ep">Épuisé aujourd’hui</small>' : ''}</span>
    ${x.img ? `<span class="photo"><img src="${IMG + x.img}" alt="" loading="lazy" width="96" height="96"></span>` : ''}
    ${dans ? `<span class="pas" aria-label="${dans} dans le panier"><button data-a="pmoins" data-id="${p.id}" aria-label="${dans === 1 ? 'Retirer du panier' : 'En retirer un'}">${dans === 1 ? POUBELLE : '−'}</button><b>${dans}</b><button data-a="pplus" data-id="${p.id}" aria-label="En ajouter un">+</button></span>`
      : `<span class="plus" aria-hidden="true">+</span>`}
  </div>`;
}

function populaires() {
  const vus = new Set();
  const tous = S.carte.categories.flatMap(c => c.plats).filter(p => info(p).top && !S.epuises.includes(p.id))
    .sort((a, b) => info(a).top - info(b).top)
    .filter(p => { const k = info(p).top; if (vus.has(k)) return false; vus.add(k); return true; }).slice(0, 8);
  return `<section class="populaires"><h2>Les plus commandés</h2><p class="discret">Les préférés de nos clients à emporter</p>
    <div class="carrousel">${tous.map((p, i) => `<button class="carte-pop" data-a="plat" data-id="${p.id}">
      <span class="photo"><img src="${IMG + info(p).img}" alt="" width="150" height="150">${i < 3 ? `<span class="rang">n°${i + 1}</span>` : ''}<span class="plus">+</span></span>
      <b>${esc(p.service ? 'Menu ' + (p.service === 'midi' ? 'midi' : 'soir') + ' (plateau)' : p.nom)}</b><span>${euro(p.prix)}</span></button>`).join('')}</div></section>`;
}

function vueCarte() {
  const cats = S.carte.categories;
  const cat = S.cat || cats[0].id;
  const q = sansAccents(S.recherche || '').trim();
  const f = S.filtre || '';
  const garde = p => (!q || sansAccents(p.nom + ' ' + (p.desc || info(p).desc || '')).includes(q))
    && (f === '' || (f === 'top' && info(p).top) || (f === 'veg' && info(p).veg) || (f === 'mer' && estMer(p)));
  const filtrees = cats.map(c => Object.assign({}, c, { plats: c.plats.filter(garde) })).filter(c => c.plats.length);
  const libre = !q && !f;
  return `${bandeau()}${entete()}
  <p class="intro">Commandez et payez en ligne, puis passez récupérer votre commande à l’heure choisie au <b>168 avenue Jean-Mermoz, Pau</b>. Parking gratuit dans la cour.</p>
  <div class="outils">
    <label class="recherche"><span aria-hidden="true">🔍</span><input type="search" data-champ="recherche" value="${esc(S.recherche || '')}" placeholder="Rechercher un plat (nems, bo bun, curry…)" aria-label="Rechercher un plat"></label>
    <div class="filtres">${FILTRES.map(([k, t]) => `<button class="filtre ${f === k ? 'on' : ''}" data-a="filtre" data-f="${k}">${t}</button>`).join('')}</div>
  </div>
  ${libre ? `<nav class="cats" aria-label="Catégories">${cats.map(c => `<button class="cat ${c.id === cat ? 'on' : ''}" data-a="cat" data-c="${c.id}">${esc(c.nom)}</button>`).join('')}</nav>` : ''}
  ${libre ? populaires() : ''}
  <main class="plats">${filtrees.length ? filtrees.map(c => `<section id="cat-${c.id}" class="bloc-cat" data-cat="${c.id}"><h2>${esc(c.nom)}</h2>
    ${c.plats.map(tuilePlat).join('')}</section>`).join('') : '<p class="vide">Aucun plat ne correspond.</p>'}
  </main>
  ${S.panier.length ? `<div class="barre-bas"><button class="btn principal large" data-a="ouvrir-panier"><span class="nb">${nbArticles()}</span> Voir le panier <span class="tot">${euro(total())}</span></button></div>` : ''}
  ${S.panierOuvert ? vuePanier() : ''}
  ${S.feuille ? vueFeuille() : ''}`;
}

/* Suggestions dans le panier : ce qui manque souvent (entrée, accompagnement, boisson, dessert). */
function suggestions() {
  const cats = new Set(S.panier.map(l => { for (const c of S.carte.categories) if (c.plats.some(p => p.id === l.id)) return c.id; return ''; }));
  const ids = new Set(S.panier.map(l => l.id));
  const aBoisson = S.panier.some(l => plat(l.id)?.boisson) || S.panier.some(l => plat(l.id)?.service);
  const idees = [];
  if (!cats.has('entrees') && !cats.has('formules')) idees.push('ent-nems-au-porc-4-pcs', 'sal-rouleau-de-printemps-1-pc');
  if ((cats.has('terre') || cats.has('mer')) && !cats.has('garnitures')) idees.push('gar-riz-cantonais', 'gar-riz-nature');
  if (!aBoisson) idees.push('des-jus-de-fruits-et-sodas', 'des-biere-asiatique');
  if (!S.panier.some(l => /^des-(perles|nougat|assiette)/.test(l.id))) idees.push('des-perles-de-coco', 'des-assiette-de-beignets');
  return idees.filter(id => !ids.has(id) && plat(id) && !S.epuises.includes(id)).slice(0, 4).map(plat);
}
function vueSuggestions() {
  const sg = suggestions();
  if (!sg.length) return '';
  return `<div class="suggestions"><p><b>Pour compléter votre commande</b></p><div class="carrousel petit">${sg.map(p => `<button class="carte-sug" data-a="plat" data-id="${p.id}">
    ${info(p).img ? `<img src="${IMG + info(p).img}" alt="" width="56" height="56">` : `<span class="ico">${/jus|biere/.test(p.id) ? '🥤' : /des-/.test(p.id) ? '🍮' : /gar-/.test(p.id) ? '🍚' : '🥢'}</span>`}
    <span><b>${esc(p.nom)}</b><small>${euro(p.prix)}</small></span><span class="plus">+</span></button>`).join('')}</div></div>`;
}

/* Les onglets suivent la catégorie affichée à l'écran. */
let observateur = null;
function suivreCategories() {
  if (observateur) observateur.disconnect();
  if (S.etape !== 'carte' || !('IntersectionObserver' in window) || !$('.cats')) return;
  observateur = new IntersectionObserver(entrees => {
    if (Date.now() < (S.clicCat || 0)) return;  // défilement lancé par un clic sur un onglet
    const vis = entrees.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (!vis) return;
    const id = vis.target.dataset.cat;
    if (id === S.cat) return;
    S.cat = id;
    document.querySelectorAll('.cat').forEach(b => {
      const on = b.dataset.c === id; b.classList.toggle('on', on);
      if (on) { const nav = $('.cats'); if (nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: b.offsetLeft - 16, behavior: 'smooth' }); }
    });
  }, { rootMargin: '-140px 0px -55% 0px' });
  document.querySelectorAll('.bloc-cat').forEach(s => observateur.observe(s));
}

function vuePanier() {
  return `<div class="voile" data-a="fermer"></div><aside class="feuille" role="dialog" aria-label="Panier">
    <div class="poignee"></div><h2>Votre panier</h2>
    ${S.panier.length ? `<ul class="lignes">${S.panier.map((l, i) => `<li>
      <div class="qte"><button data-a="moins" data-i="${i}" aria-label="Retirer un">−</button><b>${l.qte}</b><button data-a="plusl" data-i="${i}" aria-label="Ajouter un">+</button></div>
      <div class="txt"><b>${esc(plat(l.id)?.nom)}</b>${texteChoix(l).length ? `<small>${texteChoix(l).map(esc).join(' · ')}</small>` : ''}
        ${S.noteOuverte === i ? '' : `<button class="lien-note" data-a="note" data-i="${i}">${l.note ? `✎ <i>${esc(l.note)}</i>` : '✎ Ajouter une remarque pour la cuisine'}</button>`}</div>
      <span class="prix">${euro(prixLigne(l) * l.qte)}</span>
      ${S.noteOuverte === i ? `<div class="edit-note"><input data-ln="${i}" value="${esc(l.note || '')}" maxlength="80" placeholder="ex. : sans oignons, pas épicé…" enterkeyhint="done">
        <div class="puces">${PUCES.map(t => `<button data-a="puce" data-i="${i}" data-t="${esc(t)}">${esc(t)}</button>`).join('')}</div>
        <button class="btn petit" data-a="note-ok">OK</button></div>` : ''}</li>`).join('')}</ul>
      ${vueSuggestions()}
      <p class="total-ligne"><span>Total</span><b>${euro(total())}</b></p>
      <button class="btn principal large" data-a="vers-retrait">Choisir l’heure de retrait</button>` : '<p class="vide">Votre panier est vide.</p>'}
    <button class="btn lien" data-a="fermer">Continuer mes achats</button>
  </aside>`;
}

function vueFeuille() {
  const f = S.feuille, p = f.plat;
  let prix = p.prix;
  (p.choix || []).forEach((ch, i) => { const o = ch.options[f.choix[i]]; if (o && o.p) prix += o.p; });
  const complet = (p.choix || []).every((ch, i) => f.choix[i] !== undefined && f.choix[i] !== null);
  return `<div class="voile" data-a="fermer"></div><aside class="feuille" role="dialog" aria-label="${esc(p.nom)}">
    <div class="poignee"></div><h2>${esc(p.nom)}</h2>${p.desc ? `<p class="discret">${esc(p.desc)}</p>` : ''}
    ${(p.choix || []).map((ch, i) => `<fieldset><legend>${esc(ch.label === 'Lequel ?' ? 'Votre choix' : ch.label)} <small>obligatoire</small></legend>
      <div class="options">${options(ch).map(o => `<button class="opt ${f.choix[i] === o.k ? 'on' : ''}" data-a="opt" data-i="${i}" data-k="${o.k}">${esc(o.n)}${o.p ? ` <small>+${euro(o.p)}</small>` : ''}</button>`).join('')}</div></fieldset>`).join('')}
    <div class="qte grande"><button data-a="fq" data-d="-1" aria-label="Moins">−</button><b>${f.qte}</b><button data-a="fq" data-d="1" aria-label="Plus">+</button></div>
    <button class="btn principal large" data-a="ajouter" ${complet ? '' : 'disabled'}>${complet ? 'Ajouter · ' + euro(prix * f.qte) : 'Faites vos choix'}</button>
  </aside>`;
}

function vueRetrait() {
  const cr = creneauChoisi();
  const conflits = conflitsFormules(cr);
  const jour = S.jours.find(j => j.jour === S.jour);
  const slots = jour ? jour.creneaux : [];
  const groupe = sv => slots.filter(c => c.service === sv);
  const ok = cr && !conflits.length && S.nom.trim().length >= 2 && /^(\+33|0)[1-9]\d{8}$/.test(S.tel.replace(/[^\d+]/g, ''));
  return `${bandeau()}${entete('vers-carte')}
  <main class="etape">
    <h2>Quand passez-vous ?</h2>
    ${S.jours.length ? `<div class="jours">${S.jours.map(j => `<button class="jour ${S.jour === j.jour ? 'on' : ''}" data-a="jour" data-j="${j.jour}">${esc(j.libelle)}</button>`).join('')}</div>` : '<p class="discret">Aucun créneau dans les 10 prochains jours (fermeture).</p>'}
    ${S.test ? `<button class="jour test ${S.jour === 'test' ? 'on' : ''}" data-a="jour" data-j="test">🧪 Test : aujourd’hui à ${hFr(S.test.h)} <small>hors horaires, pour voir la commande arriver en cuisine</small></button>` : ''}
    ${jour ? ['midi', 'soir'].filter(sv => groupe(sv).length).map(sv => `<h3>${sv === 'midi' ? 'Midi' : 'Soir'}</h3>
      <div class="creneaux">${groupe(sv).map(c => `<button class="creneau ${S.retrait === c.h ? 'on' : ''}" data-a="h" data-h="${c.h}" ${creneauOk(c.h) ? '' : 'disabled'}>${hFr(c.h)}</button>`).join('')}</div>`).join('') : ''}
    ${formulesPanier().length ? `<p class="info">${formulesPanier().map(p => `${esc(p.nom)} : retrait ${fenetreTxt(p.service)}.`).join(' ')}</p>` : ''}
    ${conflits.length ? `<p class="alerte">${conflits.map(p => `Le ${esc(p.nom)} se retire ${fenetreTxt(p.service)}.`).join(' ')} Changez de créneau ou retirez-le du panier.</p>` : ''}
    <h2>Vos coordonnées</h2>
    <label class="champ ${S.champ === 'nom' ? 'faux' : ''}">Nom (pour le retrait)<input type="text" data-champ="nom" value="${esc(S.nom)}" maxlength="20" autocomplete="name" placeholder="ex. : Martin"></label>
    <label class="champ ${S.champ === 'tel' ? 'faux' : ''}">Téléphone<input type="tel" data-champ="tel" value="${esc(S.tel)}" maxlength="16" autocomplete="tel" inputmode="tel" placeholder="06 12 34 56 78"></label>
    <label class="champ">Remarque pour la cuisine <small class="facultatif">(facultatif)</small><input type="text" data-champ="noteCmd" value="${esc(S.noteCmd)}" maxlength="100" placeholder="ex. : allergie aux arachides, couverts…"></label>
    <h2>Récapitulatif</h2>
    <ul class="recap">${S.panier.map(l => `<li><span>${l.qte} × ${esc(plat(l.id)?.nom)}${texteChoix(l).length ? `<small>${texteChoix(l).map(esc).join(' · ')}</small>` : ''}${l.note ? `<small class="note">✎ ${esc(l.note)}</small>` : ''}</span><b>${euro(prixLigne(l) * l.qte)}</b></li>`).join('')}</ul>
    <p class="total-ligne"><span>Total</span><b>${euro(total())}</b></p>
    ${S.erreur ? `<p class="alerte">${esc(S.erreur)}</p>` : ''}
  </main>
  <div class="barre-bas"><button class="btn principal large" data-a="vers-paiement" ${ok ? '' : 'disabled'}>${!cr ? 'Choisissez un créneau' : conflits.length ? 'Créneau incompatible' : !ok ? 'Complétez vos coordonnées' : 'Payer ' + euro(total())}</button></div>`;
}

/* Page de paiement : imitation simple d'un Stripe Checkout en mode test (rien n'est envoyé à Stripe). */
function vuePaiement() {
  const cb = S.carteBancaire, P = S.paiement, cr = creneauChoisi();
  const marque = /^4/.test(cb.numero) ? 'VISA' : /^(5[1-5]|2[2-7])/.test(cb.numero) ? 'MC' : /^3[47]/.test(cb.numero) ? 'AMEX' : '';
  return `<div class="checkout">
  <div class="co-test">MODE TEST · paiement simulé, aucune carte n’est débitée</div>
  <div class="co-grille">
    <section class="co-resume">
      <button class="co-retour" data-a="vers-retrait" ${P.enCours ? 'disabled' : ''}>← <img src="/images/favicon.svg" alt="" width="22" height="22"> Le Vietnam Pau</button>
      <p class="co-payer">Payer Le Vietnam Pau</p>
      <p class="co-montant">${euro(total())}</p>
      <ul class="co-lignes">${S.panier.map(l => `<li><span><b>${esc(plat(l.id)?.nom)}</b><small>Qté ${l.qte}${texteChoix(l).length ? ' · ' + texteChoix(l).map(esc).join(' · ') : ''}</small></span><span>${euro(prixLigne(l) * l.qte)}</span></li>`).join('')}</ul>
      <p class="co-retrait">Retrait ${cr ? (cr.test ? 'aujourd’hui (test)' : esc(cr.libelle).toLowerCase()) + ' à ' + hFr(cr.h) : ''} · ${esc(S.nom)}</p>
    </section>
    <section class="co-form">
      <h2>Payer par carte</h2>
      <label class="co-champ">E-mail <small>(facultatif)</small><input type="email" data-cb="email" value="${esc(cb.email)}" placeholder="email@exemple.fr" autocomplete="email"></label>
      <div class="co-champ">Informations de la carte
        <div class="co-carte ${['numero', 'expiration', 'cvc'].includes(P.champ) ? 'faux' : ''}">
          <div class="co-num"><input data-cb="numero" value="${esc(cb.numero)}" placeholder="1234 1234 1234 1234" inputmode="numeric" autocomplete="cc-number" maxlength="23" aria-label="Numéro de carte"><span class="co-marque">${marque}</span></div>
          <input data-cb="expiration" value="${esc(cb.expiration)}" placeholder="MM / AA" inputmode="numeric" autocomplete="cc-exp" maxlength="7" aria-label="Expiration">
          <input data-cb="cvc" value="${esc(cb.cvc)}" placeholder="CVC" inputmode="numeric" autocomplete="cc-csc" maxlength="4" aria-label="Code CVC">
        </div>
      </div>
      <label class="co-champ">Nom du titulaire de la carte<input data-cb="titulaire" value="${esc(cb.titulaire)}" autocomplete="cc-name" placeholder="Nom complet"></label>
      ${P.erreur ? `<p class="co-erreur" role="alert">${esc(P.erreur)}</p>` : ''}
      <button class="co-btn ${P.enCours ? 'charge' : ''}" data-a="payer" ${P.enCours ? 'disabled' : ''}>${P.enCours ? '<span class="roue"></span>Traitement…' : 'Payer ' + euro(total())}</button>
      <div class="co-cartes-test"><p><b>Cartes de test</b> (date future, n’importe quel CVC)</p>
        <button data-a="carte-test" data-n="4242424242424242">4242 4242 4242 4242 <small>paiement accepté</small></button>
        <button data-a="carte-test" data-n="4000000000000002">4000 0000 0000 0002 <small>carte refusée</small></button>
        <button data-a="carte-test" data-n="4000000000009995">4000 0000 0000 9995 <small>fonds insuffisants</small></button>
      </div>
      <p class="co-pied">Simulation d’un paiement Stripe · Conditions · Confidentialité</p>
    </section>
  </div></div>`;
}

function vueMerci() {
  const c = S.commande;
  const etats = [['en_cours', 'Reçue en cuisine'], ['prete', 'Prête à retirer'], ['servie', 'Remise']];
  const n = c.etat === 'annulee' ? -1 : etats.findIndex(e => e[0] === c.etat);
  return `${bandeau()}<main class="merci">
    <div class="coche" aria-hidden="true">✓</div>
    <p class="sur-titre">Paiement accepté (test)</p>
    <h1>Merci ${esc(c.nom)} !</h1>
    <p class="numero">Commande n° <b>${c.numero}</b></p>
    <p class="quand">Retrait <b>${esc(c.libelle_jour).toLowerCase()} à ${hFr(c.retrait)}</b><br>168 avenue Jean-Mermoz, 64000 Pau</p>
    ${c.etat === 'annulee' ? '<p class="alerte">Commande annulée par le restaurant.</p>' : `<ol class="suivi">${etats.map((e, i) => `<li class="${i <= n ? 'fait' : ''}">${e[1]}</li>`).join('')}</ol>`}
    <ul class="recap">${c.lignes.map(l => `<li><span>${l.qte} × ${esc(l.nom)}${l.options.length ? `<small>${l.options.map(esc).join(' · ')}</small>` : ''}${l.note ? `<small class="note">✎ ${esc(l.note)}</small>` : ''}</span><b>${euro((l.prix || 0) * l.qte)}</b></li>`).join('')}</ul>
    <p class="total-ligne"><span>Payé</span><b>${euro(c.total)}</b></p>
    ${S.recu ? `<p class="discret">${esc(S.recu.marque)} •••• ${esc(S.recu.last4)} · réf. ${esc(S.recu.id)}</p>` : ''}
    <button class="btn principal large" data-a="nouvelle">Nouvelle commande</button>
  </main>`;
}

function rendre() {
  const vues = { carte: vueCarte, retrait: vueRetrait, paiement: vuePaiement, merci: vueMerci };
  const actif = document.activeElement;
  const garde = actif && (actif.dataset.champ || actif.dataset.cb) ? { sel: actif.dataset.champ ? `[data-champ="${actif.dataset.champ}"]` : `[data-cb="${actif.dataset.cb}"]`, pos: actif.selectionStart } : null;
  const defil = $('.feuille') ? $('.feuille').scrollTop : 0;  // garder la position dans la fenêtre ouverte
  const avant = !!$('.feuille');
  $('#app').innerHTML = vues[S.etape]();
  // Animation d'ouverture seulement à l'ouverture, pas à chaque choix (sinon la fenêtre « clignote »).
  const f = $('.feuille');
  if (f) { if (avant) { f.classList.add('fixe'); $('.voile')?.classList.add('fixe'); f.scrollTop = defil; } }
  document.body.classList.toggle('blanc', S.etape === 'paiement');
  suivreCategories();
  if (garde) { const el = $(garde.sel); if (el) { el.focus(); try { el.setSelectionRange(garde.pos, garde.pos); } catch (e) {} } }
}

/* ---------- actions ---------- */
function aller(etape) { $('#toast')?.classList.remove('vu'); S.etape = etape; S.panierOuvert = false; S.feuille = null; S.erreur = ''; rendre(); window.scrollTo(0, 0); }

async function payer() {
  const cr = creneauChoisi();
  if (!cr) { aller('retrait'); return; }
  S.paiement = { enCours: true, erreur: '', champ: '' }; rendre();
  await new Promise(r => setTimeout(r, 1200));  // temps de « traitement » comme une vraie banque
  try {
    const d = await api('payer', {
      nom: S.nom.trim(), tel: S.tel, jour: cr.jour, retrait: cr.h, note: S.noteCmd.trim(),
      lignes: S.panier.map(l => ({ id: l.id, qte: l.qte, choix: l.choix, note: (l.note || '').trim() })),
      carte: { numero: S.carteBancaire.numero, expiration: S.carteBancaire.expiration, cvc: S.carteBancaire.cvc },
    });
    if (!d._ok) {
      if (d.paiement) { S.paiement = { enCours: false, erreur: d.erreur, champ: d.champ || '' }; rendre(); return; }
      S.paiement = { enCours: false, erreur: '', champ: '' };
      S.erreur = d.erreur; S.champ = d.champ || ''; S.etape = 'retrait';
      if (d.champ === 'creneau') await charger();
      rendre(); window.scrollTo(0, 0); return;
    }
    S.commande = d.commande; S.recu = d.paiement;
    LS.set('derniere', { cle: d.commande.cle, recu: d.paiement });
    S.panier = []; sauver(); S.noteCmd = '';
    S.carteBancaire = { email: '', numero: '', expiration: '', cvc: '', titulaire: '' };
    S.paiement = { enCours: false, erreur: '', champ: '' };
    aller('merci'); suivre();
  } catch (e) {
    S.paiement = { enCours: false, erreur: 'Connexion impossible, réessayez.', champ: '' }; rendre();
  }
}

function suivre() {
  clearInterval(S.suiviTimer);
  S.suiviTimer = setInterval(async () => {
    if (S.etape !== 'merci' || !S.commande) { clearInterval(S.suiviTimer); return; }
    try {
      const d = await api('suivi', null, '&cle=' + encodeURIComponent(S.commande.cle));
      if (d.commande && d.commande.etat !== S.commande.etat) { S.commande = d.commande; rendre(); }
      if (d.commande && ['servie', 'annulee'].includes(d.commande.etat)) clearInterval(S.suiviTimer);
    } catch (e) {}
  }, 8000);
}

const formatNumero = v => v.replace(/\D/g, '').slice(0, 19).replace(/(\d{4})(?=\d)/g, '$1 ');
const formatExp = v => { const d = v.replace(/\D/g, '').slice(0, 4); return d.length > 2 ? d.slice(0, 2) + ' / ' + d.slice(2) : d; };

document.addEventListener('click', e => {
  const el = e.target.closest('[data-a]'); if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
  const a = el.dataset.a;
  if (a === 'pmoins') {  // compteur sur la carte : retire un exemplaire (le dernier ajouté)
    let i = -1; S.panier.forEach((l, k) => { if (l.id === el.dataset.id) i = k; });
    if (i >= 0) { S.panier[i].qte--; if (S.panier[i].qte <= 0) S.panier.splice(i, 1); sauver(); }
    rendre(); return;
  }
  if (a === 'pplus') {
    const p = plat(el.dataset.id);
    if (p.choix) S.feuille = { plat: p, choix: p.choix.map(ch => { const o = options(ch); return o.length === 1 ? o[0].k : null; }), qte: 1 };
    else ajouter(p.id, [], 1);
    rendre(); return;
  }
  if (a === 'filtre') { S.filtre = el.dataset.f; rendre(); window.scrollTo({ top: $('.outils').offsetTop - 8 }); return; }
  if (a === 'cat') { S.clicCat = Date.now() + 900; S.cat = el.dataset.c; document.querySelectorAll('.cat').forEach(b => b.classList.toggle('on', b === el)); $('#cat-' + S.cat)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
  if (a === 'plat') {
    const p = plat(el.dataset.id);
    if (!p.choix) { ajouter(p.id, [], 1); rendre(); return; }
    S.feuille = { plat: p, choix: p.choix.map(ch => { const o = options(ch); return o.length === 1 ? o[0].k : null; }), qte: 1 };
  }
  else if (a === 'opt') S.feuille.choix[+el.dataset.i] = +el.dataset.k;
  else if (a === 'fq') S.feuille.qte = Math.max(1, Math.min(20, S.feuille.qte + +el.dataset.d));
  else if (a === 'ajouter') { ajouter(S.feuille.plat.id, S.feuille.choix.slice(), S.feuille.qte); S.feuille = null; }
  else if (a === 'note') { S.noteOuverte = +el.dataset.i; rendre(); $(`[data-ln="${el.dataset.i}"]`)?.focus(); return; }
  else if (a === 'puce') { const l = S.panier[+el.dataset.i], t = el.dataset.t; l.note = l.note ? (l.note.toLowerCase().includes(t.toLowerCase()) ? l.note : l.note + ', ' + t.toLowerCase()) : t; l.note = l.note.slice(0, 80); sauver(); rendre(); return; }
  else if (a === 'note-ok') S.noteOuverte = -1;
  else if (a === 'ouvrir-panier') { S.panierOuvert = true; $('#toast')?.classList.remove('vu'); }
  else if (a === 'fermer') { S.panierOuvert = false; S.feuille = null; S.noteOuverte = -1; }
  else if (a === 'moins') { S.noteOuverte = -1; const l = S.panier[+el.dataset.i]; l.qte--; if (l.qte <= 0) S.panier.splice(+el.dataset.i, 1); sauver(); }
  else if (a === 'plusl') { S.panier[+el.dataset.i].qte = Math.min(99, S.panier[+el.dataset.i].qte + 1); sauver(); }
  else if (a === 'vers-retrait') { if (!S.jour && S.jours.length) S.jour = S.jours[0].jour; aller('retrait'); return; }
  else if (a === 'vers-carte') { aller('carte'); return; }
  else if (a === 'jour') { S.jour = el.dataset.j; S.retrait = S.jour === 'test' ? S.test.h : ''; S.erreur = ''; S.champ = ''; }
  else if (a === 'h') { S.retrait = el.dataset.h; S.erreur = ''; S.champ = ''; }
  else if (a === 'vers-paiement') { LS.set('nom', S.nom); LS.set('tel', S.tel); S.paiement = { enCours: false, erreur: '', champ: '' }; aller('paiement'); return; }
  else if (a === 'carte-test') { S.carteBancaire.numero = formatNumero(el.dataset.n); if (!S.carteBancaire.expiration) S.carteBancaire.expiration = '12 / 34'; if (!S.carteBancaire.cvc) S.carteBancaire.cvc = '123'; if (!S.carteBancaire.titulaire) S.carteBancaire.titulaire = S.nom; S.paiement.erreur = ''; S.paiement.champ = ''; }
  else if (a === 'payer') { payer(); return; }
  else if (a === 'nouvelle') { clearInterval(S.suiviTimer); S.commande = null; LS.set('derniere', null); S.jour = ''; S.retrait = ''; charger().then(() => aller('carte')); return; }
  rendre();
});

document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.champ) {
    S[t.dataset.champ] = t.value; S.champ = '';
    rendre();
  } else if (t.dataset.ln !== undefined) {
    const l = S.panier[+t.dataset.ln]; if (l) { l.note = t.value; sauver(); }
  } else if (t.dataset.cb) {
    let v = t.value;
    if (t.dataset.cb === 'numero') v = formatNumero(v);
    if (t.dataset.cb === 'expiration') v = formatExp(v);
    if (t.dataset.cb === 'cvc') v = v.replace(/\D/g, '').slice(0, 4);
    if (v !== t.value) t.value = v;
    S.carteBancaire[t.dataset.cb] = v;
    if (t.dataset.cb === 'numero') { const m = $('.co-marque'); if (m) m.textContent = /^4/.test(v) ? 'VISA' : /^(5[1-5]|2[2-7])/.test(v) ? 'MC' : /^3[47]/.test(v) ? 'AMEX' : ''; }
  }
});
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('div.plat')) { e.preventDefault(); e.target.click(); return; } if (e.key === 'Enter' && e.target.dataset.ln !== undefined) { S.noteOuverte = -1; rendre(); return; } if (e.key === 'Escape' && (S.feuille || S.panierOuvert)) { S.feuille = null; S.panierOuvert = false; rendre(); } });

async function charger() {
  const d = await api('carte');
  if (!d._ok) throw new Error(d.erreur);
  S.carte = d.carte; S.epuises = d.epuises || []; S.jours = d.jours || []; S.test = d.test; S.fenetres = d.fenetres || {};
  S.panier = S.panier.filter(l => plat(l.id));  // plats retirés de la carte depuis
  if (S.jour && S.jour !== 'test' && !S.jours.some(j => j.jour === S.jour)) { S.jour = ''; S.retrait = ''; }
  if (S.jour === 'test') S.retrait = S.test ? S.test.h : '';
}

(async function demarrer() {
  try {
    await charger();
    const der = LS.get('derniere', null);
    if (der && der.cle) {
      const d = await api('suivi', null, '&cle=' + encodeURIComponent(der.cle));
      if (d.commande && !['servie', 'annulee'].includes(d.commande.etat)) { S.commande = d.commande; S.recu = der.recu; S.etape = 'merci'; suivre(); }
    }
    rendre();
  } catch (e) {
    $('#app').innerHTML = '<p class="chargement">Impossible de charger la carte. <a href="">Réessayer</a></p>';
  }
})();
