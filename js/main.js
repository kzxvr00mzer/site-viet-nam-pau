/* Le Vietnam Pau — interactions */
(() => {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* Horaires : [jour (0 = dimanche)] -> créneaux en minutes */
  const HOURS = {
    0: [], 1: [],
    2: [[720, 840]], 3: [[720, 840]], 4: [[720, 840]],
    5: [[720, 840], [1110, 1290]], 6: [[720, 840], [1110, 1290]]
  };
  /* Textes affichés par le script, dans la langue de la page (fr, en, es) */
  const LANG = (document.documentElement.lang || 'fr').slice(0, 2);
  const I18N = {
    fr: { days: ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'], open: 'Ouvert maintenant, jusqu\'à {t}', soon: 'Fermé pour le moment, ouverture à {t}', next: 'Fermé, réouverture {d} à {t}', tomorrow: 'demain', menu: 'Menu', close: 'Fermer' },
    en: { days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], open: 'Open now, until {t}', soon: 'Closed right now, opens at {t}', next: 'Closed, reopens {d} at {t}', tomorrow: 'tomorrow', menu: 'Menu', close: 'Close', on: 'on ' },
    es: { days: ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'], open: 'Abierto ahora, hasta las {t}', soon: 'Cerrado en este momento, abre a las {t}', next: 'Cerrado, reabre {d} a las {t}', tomorrow: 'mañana', menu: 'Menú', close: 'Cerrar', on: 'el ' }
  };
  const L = I18N[LANG] || I18N.fr;
  const DAYS = L.days;
  const fmt = LANG === 'fr'
    ? m => `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`
    : m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const say = (k, o) => L[k].replace('{t}', o.t || '').replace('{d}', o.d || '');

  /* Langue : on retient le choix du visiteur (la page française le relit dans <head>) */
  document.querySelectorAll('[data-lang]').forEach(a => a.addEventListener('click', () => {
    try { localStorage.setItem('lang', a.dataset.lang); } catch (_) {}
  }));

  function parisNow() {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
    const get = t => parts.find(p => p.type === t).value;
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
    return { day, min: +get('hour') * 60 + +get('minute') };
  }

  /* Fermeture exceptionnelle : chaque bloc [data-closure] ne s'affiche qu'entre data-from et
     data-until (heure de Paris), puis disparaît tout seul. data-off liste les jours fermés
     (AAAA-MM-JJ, séparés par des virgules) : la pastille d'état les saute. */
  const closures = $$('[data-closure]');
  const OFF = new Set(closures.flatMap(c => (c.dataset.off || '').split(',').map(x => x.trim()).filter(Boolean)));
  const isoDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
  const longDay = new Intl.DateTimeFormat(LANG, { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long' });
  const dayAt = n => new Date(Date.now() + n * 864e5);
  const isOff = n => OFF.has(isoDay.format(dayAt(n)));

  function updateStatus() {
    const { day, min } = parisNow();
    const el = $('[data-status]'), txt = $('[data-status-text]');
    const now = Date.now();
    closures.forEach(c => { c.hidden = !(now >= Date.parse(c.dataset.from) && now < Date.parse(c.dataset.until)); });
    const today = isOff(0) ? [] : HOURS[day];
    const open = today.find(([a, b]) => min >= a && min < b);
    if (open) {
      el.classList.add('is-open');
      txt.textContent = say('open', { t: fmt(open[1]) });
    } else {
      el.classList.remove('is-open');
      const later = today.find(([a]) => a > min);
      if (later) txt.textContent = say('soon', { t: fmt(later[0]) });
      else {
        let n = 1;
        while (n < 60 && (isOff(n) || !HOURS[(day + n) % 7].length)) n++;
        const d = (day + n) % 7;
        const when = n === 1 ? L.tomorrow : n < 7 ? (L.on || '') + DAYS[d] : (L.on || '') + longDay.format(dayAt(n));
        txt.textContent = say('next', { d: when, t: fmt(HOURS[d][0][0]) });
      }
    }
    $$('[data-hours] tr').forEach(tr => tr.classList.toggle('is-today', +tr.dataset.day === day));
  }
  updateStatus();
  setInterval(updateStatus, 60000);

  /* Navigation */
  const nav = $('.nav');
  const toggle = $('.nav-toggle');
  toggle.addEventListener('click', () => {
    const open = nav.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', open);
    toggle.textContent = open ? L.close : L.menu;
    document.body.style.overflow = open ? 'hidden' : '';
  });
  $$('#nav-links a').forEach(a => a.addEventListener('click', () => {
    if (nav.classList.contains('is-open')) toggle.click();
  }));

  const sections = $$('main section[id]');
  const navLinks = $$('#nav-links a');
  const navIO = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (e.isIntersecting) navLinks.forEach(a => a.classList.toggle('is-active', a.getAttribute('href') === '#' + e.target.id));
    });
  }, { rootMargin: '-45% 0px -50% 0px' });
  sections.forEach(s => navIO.observe(s));

  /* Défilement : progression, plateau, bandeau, barre de navigation */
  const bar = $('.progress span');
  const spin = $('[data-spin] svg');
  const ticker = $('[data-ticker]');
  if (ticker) ticker.innerHTML += ticker.innerHTML; // boucle continue
  let lastY = scrollY, tickX = 0, tickDir = -1, ticking = false;
  /* Rotation du plateau : on rattrape la position cible en douceur, image par image */
  let rotTarget = scrollY * 0.12, rotNow = rotTarget, rotRunning = false;
  function spinStep() {
    rotNow += (rotTarget - rotNow) * 0.1;
    if (Math.abs(rotTarget - rotNow) < 0.02) { rotNow = rotTarget; rotRunning = false; }
    spin.style.transform = `rotate(${rotNow.toFixed(3)}deg)`;
    if (rotRunning) requestAnimationFrame(spinStep);
  }
  if (!reduce && spin) spin.style.transform = `rotate(${rotNow}deg)`;

  const fab = document.getElementById('fab');
  if (fab) document.body.classList.add('has-fab');
  function onScroll() {
    const y = scrollY;
    const max = document.documentElement.scrollHeight - innerHeight;
    bar.style.setProperty('--p', max > 0 ? y / max : 0);
    nav.classList.toggle('is-scrolled', y > 40);
    if (fab) fab.classList.toggle('is-on', y > innerHeight * 0.6);
    if (!nav.classList.contains('is-open')) nav.classList.toggle('is-hidden', y > lastY && y > 500);
    if (!reduce && spin) { rotTarget = y * 0.12; if (!rotRunning) { rotRunning = true; requestAnimationFrame(spinStep); } }
    tickDir = y >= lastY ? -1 : 1;
    lastY = y;
    ticking = false;
  }
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
  onScroll();

  /* Le bandeau avance tout seul et change de sens selon le défilement */
  if (ticker && !reduce) {
    let speed = 0.5;
    (function loop() {
      const half = ticker.scrollWidth / 2;
      tickX += tickDir * speed;
      if (tickX <= -half) tickX += half;
      if (tickX > 0) tickX -= half;
      ticker.style.transform = `translateX(${tickX}px)`;
      requestAnimationFrame(loop);
    })();
  }

  /* Apparitions au défilement */
  const revealIO = new IntersectionObserver(entries => {
    entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add('is-in'); revealIO.unobserve(e.target); } });
  }, { threshold: 0.15 });
  $$('.reveal').forEach(el => {
    const sibs = $$(':scope > .reveal', el.parentElement);
    el.style.setProperty('--d', `${sibs.indexOf(el) * 0.08}s`);
    revealIO.observe(el);
  });

  /* Plateau : survol de la légende ou des plats */
  const svg = $('.plateau svg');
  function light(name) {
    svg.classList.toggle('has-lit', !!name);
    $$('.plateau [data-dish]').forEach(el => el.classList.toggle('is-lit', !!name && el.dataset.dish === name));
  }
  $$('.plateau [data-dish]').forEach(el => {
    el.addEventListener('mouseenter', () => light(el.dataset.dish));
    el.addEventListener('mouseleave', () => light(null));
    el.addEventListener('click', () => light(el.classList.contains('is-lit') ? null : el.dataset.dish));
  });

  /* Carte : onglets (un jeu d'onglets par carte) */
  function setupTabs(list) {
    const tabs = $$('.tab', list);
    const ink = $('.tab-ink', list);
    const moveInk = tab => {
      if (!tab || !tab.offsetWidth) return;
      ink.style.width = tab.offsetWidth + 'px';
      ink.style.transform = `translateX(${tab.offsetLeft}px)`;
    };
    function select(tab, focus) {
      tabs.forEach(t => {
        const on = t === tab;
        t.setAttribute('aria-selected', on);
        t.tabIndex = on ? 0 : -1;
        const panel = document.getElementById(t.getAttribute('aria-controls'));
        panel.hidden = !on;
        if (on) $$('.item', panel).forEach((it, i) => { it.classList.remove('enter'); void it.offsetWidth; it.style.setProperty('--i', i); it.classList.add('enter'); });
      });
      moveInk(tab);
      list.scrollTo({ left: tab.offsetLeft - list.clientWidth / 2 + tab.offsetWidth / 2, behavior: reduce ? 'auto' : 'smooth' });
      if (focus) tab.focus();
    }
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(t));
      t.addEventListener('keydown', e => {
        const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (k) { e.preventDefault(); select(tabs[(i + k + tabs.length) % tabs.length], true); }
      });
    });
    const refresh = () => moveInk($('.tab[aria-selected="true"]', list));
    refresh();
    addEventListener('resize', refresh);
    if (document.fonts) document.fonts.ready.then(refresh);
    return refresh;
  }
  const refreshers = $$('.tabs').map(setupTabs);

  /* Carte : bascule « Sur place » / « À emporter » */
  const carte = $('#carte');
  const modeBtns = $$('[data-mode-btn]');
  function setMode(mode) {
    carte.dataset.mode = mode;
    modeBtns.forEach(b => b.setAttribute('aria-pressed', b.dataset.modeBtn === mode));
    $$('[data-mode-panel]').forEach(p => { p.hidden = p.dataset.modePanel !== mode; });
    refreshers.forEach(r => r());
  }
  modeBtns.forEach(b => b.addEventListener('click', () => setMode(b.dataset.modeBtn)));
  function fromHash(scroll) {
    const h = location.hash;
    if (h === '#a-emporter' || h === '#sur-place') {
      setMode(h === '#a-emporter' ? 'emporter' : 'place');
      if (scroll) carte.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
    } else if (!scroll && matchMedia('(max-width: 1024px), (hover: none) and (pointer: coarse)').matches) {
      // Sur mobile et tablette, la carte s'ouvre directement sur « À emporter »
      setMode('emporter');
    }
  }
  $$('a[href="#a-emporter"], a[href="#sur-place"]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault();
    try { history.replaceState(null, '', a.getAttribute('href')); } catch (_) {}
    setMode(a.getAttribute('href') === '#a-emporter' ? 'emporter' : 'place');
    carte.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' });
  }));
  addEventListener('hashchange', () => fromHash(true));
  fromHash(false);

  /* Photos facultatives : affichées seulement si le fichier existe */
  $$('img[data-optional]').forEach(img => {
    const ok = () => img.parentElement.classList.add('has-photo');
    const ko = () => img.remove();
    if (img.complete) (img.naturalWidth ? ok : ko)(); else { img.addEventListener('load', ok); img.addEventListener('error', ko); }
  });

  /* PDF des cartes : boutons masqués si le fichier est absent */
  $$('[data-optional-link]').forEach(a => {
    a.hidden = true;
    fetch(a.getAttribute('href'), { method: 'HEAD' }).then(r => { if (r.ok) a.hidden = false; }).catch(() => {});
  });

  /* Inclinaison des vignettes au survol */
  if (!reduce && matchMedia('(hover: hover)').matches) {
    $$('[data-tilt]').forEach(card => {
      card.addEventListener('mousemove', e => {
        const r = card.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
        card.style.transform = `perspective(900px) rotateY(${x * 6}deg) rotateX(${-y * 6}deg) translateY(-4px)`;
      });
      card.addEventListener('mouseleave', () => { card.style.transform = ''; });
    });
  }

  const yr = $('[data-year]');
  if (yr) yr.textContent = new Date().getFullYear();
})();

/* Mesure des visites (Google Analytics) + bandeau de consentement.
   Règles CNIL : rien n'est chargé chez Google Analytics avant « Accepter », « Refuser » a exactement
   la même présentation, le choix est gardé 6 mois et se change avec « Cookies » en bas de page.
   Tant que GA_ID est vide, ni bandeau ni mesure. */
(() => {
  const GA_ID = 'G-TWF13MXHXH'; // identifiant de mesure, format G-XXXXXXXXXX
  if (!GA_ID) return;

  const KEY = 'mesure-visites';
  const SIX_MONTHS = 182 * 864e5;
  const T = {
    fr: { ask: 'Un cookie pour compter nos visites ?', yes: 'Accepter', no: 'Refuser', more: 'En savoir plus', link: 'Cookies',
      info: 'Avec votre accord, Google Analytics dépose des cookies (13 mois maximum) pour compter les visites et voir ce qui est consulté. Aucune publicité. Responsable : L ET V (Le Vietnam Pau). Les données sont traitées par Google, y compris aux États-Unis. Votre choix est gardé 6 mois ; changez d\'avis quand vous voulez avec « Cookies » en bas de page.' },
    en: { ask: 'A cookie to count our visits?', yes: 'Accept', no: 'Decline', more: 'Learn more', link: 'Cookies',
      info: 'With your consent, Google Analytics stores cookies (13 months at most) to count visits and see what is viewed. No advertising. Controller: L ET V (Le Vietnam Pau). Data is processed by Google, including in the United States. Your choice is kept for 6 months; change your mind any time with “Cookies” at the bottom of the page.' },
    es: { ask: '¿Una cookie para contar las visitas?', yes: 'Aceptar', no: 'Rechazar', more: 'Más información', link: 'Cookies',
      info: 'Con su consentimiento, Google Analytics guarda cookies (13 meses como máximo) para contar las visitas y ver qué se consulta. Sin publicidad. Responsable: L ET V (Le Vietnam Pau). Google trata los datos, también en Estados Unidos. Su elección se conserva 6 meses; puede cambiarla cuando quiera con «Cookies» al final de la página.' }
  };
  const t = T[(document.documentElement.lang || 'fr').slice(0, 2)] || T.fr;

  function readChoice() {
    try {
      const c = JSON.parse(localStorage.getItem(KEY));
      return c && Date.now() - c.at < SIX_MONTHS ? c.ok : null;
    } catch (_) { return null; }
  }
  function saveChoice(ok) {
    try { localStorage.setItem(KEY, JSON.stringify({ ok, at: Date.now() })); } catch (_) {}
  }

  let loaded = false;
  function start() {
    if (loaded) return;
    loaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    gtag('consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
    gtag('js', new Date());
    gtag('config', GA_ID, { allow_google_signals: false, allow_ad_personalization_signals: false, cookie_expires: 390 * 86400, cookie_update: false });
    const s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
    document.head.append(s);
  }
  function eraseCookies() {
    const host = location.hostname.replace(/^www\./, '');
    document.cookie.split(';').map(c => c.split('=')[0].trim()).filter(n => /^_ga/.test(n)).forEach(n => {
      ['', '; domain=' + host, '; domain=.' + host].forEach(d => { document.cookie = `${n}=; path=/; max-age=0${d}`; });
    });
  }

  let box = null;
  function close() { if (box) { box.remove(); box = null; } }
  function choose(ok) {
    saveChoice(ok);
    close();
    if (ok) return start();
    if (loaded) window['ga-disable-' + GA_ID] = true; // retrait de l'accord : arrêt immédiat
    eraseCookies();
    if (loaded) location.reload();
  }
  function ask(focus) {
    if (box) return;
    box = document.createElement('section');
    box.className = 'cookies';
    box.setAttribute('aria-label', t.link);
    box.innerHTML = `<p>${t.ask}</p><div class="cookies-btns"><button type="button" data-ok="0">${t.no}</button><button type="button" data-ok="1">${t.yes}</button></div><details><summary>${t.more}</summary><p>${t.info}</p></details>`;
    box.querySelectorAll('button').forEach(b => b.addEventListener('click', () => choose(b.dataset.ok === '1')));
    document.body.append(box);
    if (focus) box.querySelector('button').focus();
  }

  const foot = document.querySelector('.foot .muted');
  if (foot) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cookies-link';
    b.textContent = t.link;
    b.addEventListener('click', () => ask(true));
    foot.append(' · ', b);
  }

  const choice = readChoice();
  if (choice === true) start();
  else if (choice === null) ask(false);
})();
