// Essai de TOUS les moyens de paiement, chaque lundi après la commande par virement.
//
// Pourquoi (23 décembre 2026) : le site refusait des commandes Apple Pay, et
// l'essai par virement ne pouvait pas le voir.
//
//   carte                        vrai formulaire Stripe rempli au clavier (carte d'essai 4242),
//                                commande payée puis annulée
//   Apple Pay, Google Pay, Link  boutons masqués sans point relais et présents avec ; commande
//                                refusée proprement sans relais ; puis commande payée avec une
//                                adresse de livraison SANS téléphone, comme l'envoie Apple Pay
//   Apple Pay et Google Pay à la commande
//                                bouton proposé par Stripe une fois le point relais choisi, puis UN
//                                appui dessus doit mener à la page de confirmation, sans autre clic
//                                (seule la fenêtre d'Apple ou de Google est remplacée par une doublure)
//   PayPal                       en réel : « Continuer sur PayPal » enregistre la commande et mène à la
//                                page de paiement paypal.com ; on s'arrête là, commande annulée
//   comptes                      encaissement Stripe actif, domaine validé pour chaque portefeuille
//
// Rien n'est débité : le site bascule Stripe en mode test pour ces seules
// requêtes, sur présentation du secret du robot (netsolution-commande-robot.php).
// Limite : la fenêtre d'Apple Pay ou de Google Pay sur l'appareil du client ne
// peut pas être ouverte par un robot. Tout ce qui la suit est essayé.

const SITE = 'https://chateausaintlouis.fr';
const PRODUIT = 11253;
const RELAIS = 'mondial_relay_point_relais';
const PORTEFEUILLES = [
  ['stripe_applepay', 'Apple Pay'],
  ['stripe_googlepay', 'Google Pay'],
  ['stripe_link_checkout', 'Link'],
];
const ADRESSE = {
  first_name: 'TEST', last_name: 'Veille ne pas expedier', address_1: '380 chemin du Bois Vieux',
  city: 'Labastide-Saint-Pierre', postcode: '82370', country: 'FR',
};
// Des points placés au hasard : Gmail les ignore (même boîte), mais Stripe voit un
// nouvel acheteur. Sans cela, dès le deuxième passage, l'inscription à Link n'est plus
// affichée et son blocage du téléphone (23/12/2026) ne serait plus contrôlé.
const EMAIL = [...'fcastellani31'].map((l, i) => (i && Math.random() < 0.5 ? '.' : '') + l).join('') + '+testcommande@gmail.com';
const TEL = '0650938825';

const exiger = (vrai, message) => { if (!vrai) throw new Error(message); };

async function api(p, chemin, corps) {
  return p.evaluate(async ([chemin, corps]) => {
    const nonce = (await fetch('/wp-json/wc/store/v1/cart', { cache: 'no-store' })).headers.get('Nonce');
    const r = await fetch('/wp-json/wc/store/v1/' + chemin, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Nonce: nonce }, body: JSON.stringify(corps),
    });
    return { statut: r.status, corps: await r.json().catch(() => ({})) };
  }, [chemin, corps]);
}

const ouvrir = async (p, chemin, pret) => {
  await p.goto(`${SITE}${chemin}?robot=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  if (pret) await p.waitForSelector(pret, { state: 'attached', timeout: 45000 });
};

/** Panier d'un article, adresse sans téléphone de livraison, point relais non choisi. */
async function remplirPanier(p) {
  await ouvrir(p, '/mentions-legales/');
  let r = await api(p, 'cart/add-item', { id: PRODUIT, quantity: 1 });
  exiger(r.statut < 300, `ajout au panier refusé (HTTP ${r.statut} ${r.corps.message || ''})`);
  r = await api(p, 'cart/update-customer', { billing_address: { ...ADRESSE, email: EMAIL, phone: TEL }, shipping_address: ADRESSE });
  const tarif = (r.corps.shipping_rates || []).flatMap((s) => s.shipping_rates).find((t) => t.rate_id.startsWith(RELAIS));
  exiger(tarif, 'Mondial Relay point relais n\'est pas proposé');
  r = await api(p, 'cart/select-shipping-rate', { package_id: 0, rate_id: tarif.rate_id });
  exiger(r.statut < 300, `choix de la livraison refusé (HTTP ${r.statut})`);
}

async function choisirRelais(p) {
  await p.waitForFunction(() => window.WMS && window.jQuery && window.jQuery('#wms_nonce').val(), null, { timeout: 45000 });
  const erreur = await p.evaluate(() => new Promise((ok) => {
    window.jQuery.post(window.WMS.ajaxurl, {
      action: 'wms_select_pickup_point', pickup_id: '000001', pickup_name: 'Relais essai robot', pickup_address: '1 rue du Test',
      pickup_zipcode: '82370', pickup_city: 'Labastide-Saint-Pierre', pickup_country: 'FR', pickup_provider: 'mondial_relay',
      wms_nonce: window.jQuery('#wms_nonce').val(),
    }, (x) => ok(x.error ? 'refus' : ''), 'json').fail((x) => ok('HTTP ' + x.status));
  }));
  exiger(!erreur, `enregistrement du point relais : ${erreur}`);
}

const hauteurs = (p) => p.$$eval('[id^="express-payment-method-stripe_"]', (l) => Object.fromEntries(
  l.map((e) => [e.id.replace('express-payment-method-', '').replace(/_express$/, ''), e.offsetHeight])));

const commander = (p, mode) => api(p, 'checkout', {
  billing_address: { ...ADRESSE, email: EMAIL, phone: TEL },
  shipping_address: ADRESSE, // sans téléphone : c'est ce qu'envoie Apple Pay
  payment_method: mode,
  payment_data: [{ key: `${mode}_payment_method_id`, value: 'pm_card_visa' }],
});

/** Vérifie que la commande est payée (en mode test), puis l'annule. */
async function controlerEtAnnuler(id, cle, mode, secret) {
  const r = await fetch(SITE + '/wp-json/nis/v1/robot-annuler', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Nis-Robot': secret, 'X-Nis-Robot-Paiement': 'fictif' },
    body: JSON.stringify({ commande: id, cle }),
  });
  const j = await r.json().catch(() => ({}));
  exiger(r.ok && j.ok, `annulation refusée : HTTP ${r.status} ${j.raison || ''} (commande n°${id} à annuler à la main)`);
  exiger(j.mode === mode, `commande n°${id} enregistrée avec le mode ${j.mode}`);
  exiger(j.statut === 'cancelled', `commande n°${id} non annulée (statut ${j.statut})`);
  if (mode === 'ppcp-gateway') return `commande n°${id} enregistrée, puis annulée`;
  exiger(j.stripe === 'test', `commande n°${id} hors du mode test de Stripe`);
  exiger(j.paye && j.transaction, `commande n°${id} non payée (statut ${j.statut_avant})`);
  exiger(j.tel_livraison, `commande n°${id} sans téléphone de livraison`);
  return `commande n°${id} payée en fictif (${j.statut_avant}), puis annulée`;
}

async function essaiCarte(p, secret) {
  await remplirPanier(p);
  await ouvrir(p, '/checkout/', '.wc-block-components-checkout-place-order-button');
  await choisirRelais(p);
  if (await p.locator('#shipping-phone').isVisible().catch(() => false)) await p.fill('#shipping-phone', TEL);
  await p.check('input[value="stripe_cc"]', { timeout: 30000 });
  await p.waitForTimeout(5000);
  const champs = [[/^(number|cardnumber|cardNumber)$/, '4242424242424242'], [/^(expiry|exp-date|cardExpiry)$/, '1234'], [/^(cvc|cardCvc)$/, '123']];
  const manquants = new Set(champs.map((_, i) => i));
  const fin = Date.now() + 30000;
  while (manquants.size && Date.now() < fin) {
    for (const cadre of p.frames().filter((f) => /js\.stripe\.com/.test(f.url()))) {
      for (const i of [...manquants]) {
        for (const champ of await cadre.locator('input').all()) {
          const nom = await champ.getAttribute('name', { timeout: 2000 }).catch(() => null);
          if (nom && champs[i][0].test(nom) && await champ.isVisible().catch(() => false)) {
            await champ.pressSequentially(champs[i][1], { delay: 40 });
            manquants.delete(i);
            break;
          }
        }
      }
    }
    if (manquants.size) await p.waitForTimeout(1000);
  }
  exiger(!manquants.size, 'champs de la carte introuvables dans le formulaire Stripe');
  const cgv = p.locator('#terms-and-conditions');
  if (await cgv.count()) await cgv.check();
  await p.waitForTimeout(1500);
  await p.click('.wc-block-components-checkout-place-order-button');
  try {
    await p.waitForURL(/order-received\/(\d+)/, { timeout: 60000, waitUntil: 'domcontentloaded' });
  } catch {
    const avis = await p.locator('.wc-block-components-notice-banner.is-error, .wc-block-components-validation-error').allInnerTexts();
    throw new Error('pas de page de confirmation après « Commander » : ' + (avis.join(' / ').slice(0, 250) || 'aucun message affiché'));
  }
  const u = new URL(p.url());
  return controlerEtAnnuler(Number(u.pathname.match(/order-received\/(\d+)/)[1]), u.searchParams.get('key'), 'stripe_cc', secret);
}

/**
 * Remplace la bibliothèque de Stripe par une doublure : seul ce que fait la
 * fenêtre d'Apple ou de Google est imité (le client valide, une carte d'essai
 * revient). Le bouton, le module et la page de commande restent les vrais.
 */
function doublureStripe() {
  const element = (type) => {
    const suivis = {}; let bouton;
    const dire = (nom, e) => (suivis[nom] || []).forEach((f) => f(e));
    const el = {
      on(n, f) { (suivis[n] ||= []).push(f); return el; },
      once(n, f) { return el.on(n, f); },
      off(n, f) { suivis[n] = (suivis[n] || []).filter((x) => x !== f); return el; },
      update() {}, focus() {}, blur() {}, clear() {}, collapse() {},
      mount(ou) {
        const hote = typeof ou === 'string' ? document.querySelector(ou) : ou;
        if (type === 'expressCheckout' && hote) {
          bouton = document.createElement('button');
          bouton.type = 'button'; bouton.className = 'robot-portefeuille'; bouton.textContent = 'Portefeuille (essai)';
          bouton.onclick = () => dire('click', { resolve: () => setTimeout(() => dire('confirm', { paymentFailed() {} }), 300), reject() {} });
          hote.append(bouton);
        }
        setTimeout(() => dire('ready', { availablePaymentMethods: { applePay: true, googlePay: true, link: false } }), 50);
      },
      unmount() { bouton?.remove(); }, destroy() { bouton?.remove(); },
    };
    return el;
  };
  const refus = async () => ({ error: { message: 'doublure' } });
  window.Stripe = Object.assign(() => ({
    elements: () => { const faits = {}; return { create: (t) => (faits[t] = element(t)), getElement: (t) => faits[t] || null, update() {}, on() {}, off() {}, submit: async () => ({}), fetchUpdates: async () => ({}) }; },
    createPaymentMethod: async () => ({ paymentMethod: { id: 'pm_card_visa', type: 'card', card: { brand: 'visa', display_brand: 'visa', last4: '4242' }, billing_details: {} } }),
    createToken: refus, createSource: refus, confirmCardPayment: refus, confirmPayment: refus, retrievePaymentIntent: refus,
    paymentRequest: () => ({ canMakePayment: async () => null, on() {}, off() {}, update() {} }),
    registerAppInfo() {}, _registerWrapper() {},
  }), { version: 3 });
}

/** À la page de commande : bouton proposé par Stripe, puis appui jusqu'à la page de confirmation. */
async function essaiPortefeuilleCommande(p, mode, secret) {
  await remplirPanier(p);
  await ouvrir(p, '/checkout/', '.wc-block-components-checkout-place-order-button');
  await choisirRelais(p);
  const choix = `input[value="${mode}"]`;
  await p.waitForSelector(choix, { timeout: 30000 }).catch(() => { throw new Error('mode absent de la page de commande alors que le point relais est choisi'); });
  await p.check(choix);
  await p.waitForFunction(() => [...document.querySelectorAll('.wc-stripe-blocks-payment-method-content iframe')].some((e) => e.offsetHeight > 20), null, { timeout: 25000 })
    .catch(() => { throw new Error('bouton absent sous le mode choisi, à la page de commande'); });

  await p.addInitScript(doublureStripe);
  await ouvrir(p, '/checkout/', '.wc-block-components-checkout-place-order-button');
  if (await p.locator('#shipping-phone').isVisible().catch(() => false)) await p.fill('#shipping-phone', TEL);
  await p.check(choix, { timeout: 30000 });
  const cgv = p.locator('#terms-and-conditions');
  if (await cgv.count()) await cgv.check();
  await p.waitForTimeout(1500);
  // Un seul appui, comme le client : la commande doit partir sans « Commander ».
  await p.click('.wc-stripe-blocks-payment-method-content .robot-portefeuille');
  try {
    await p.waitForURL(/order-received\/(\d+)/, { timeout: 45000, waitUntil: 'domcontentloaded' });
  } catch {
    const avis = await p.locator('.wc-block-components-notice-banner.is-error, .wc-block-components-validation-error').allInnerTexts();
    throw new Error('pas de page de confirmation après la validation du paiement : ' + (avis.join(' / ').slice(0, 250) || 'aucun message affiché'));
  }
  const u = new URL(p.url());
  return controlerEtAnnuler(Number(u.pathname.match(/order-received\/(\d+)/)[1]), u.searchParams.get('key'), mode, secret);
}

async function essaiPortefeuille(p, mode, secret) {
  await remplirPanier(p);
  await ouvrir(p, '/panier/', '.wc-block-cart__submit-button');
  await p.waitForSelector(`#express-payment-method-${mode}_express`, { state: 'attached', timeout: 30000 });
  await p.waitForFunction(() => document.body.classList.contains('nis-relais-manquant'), null, { timeout: 15000 })
    .catch(() => { throw new Error('bouton non masqué alors que le point relais manque'); });
  exiger(!(await hauteurs(p))[mode], 'bouton visible alors que le point relais manque');
  let r = await commander(p, mode);
  exiger(r.statut === 400 && /point relais/i.test(r.corps.message || ''), `sans point relais, réponse inattendue : HTTP ${r.statut} ${r.corps.message || ''}`);

  await ouvrir(p, '/checkout/', '.wc-block-components-checkout-place-order-button');
  await choisirRelais(p);
  await ouvrir(p, '/panier/', '.wc-block-cart__submit-button');
  await p.waitForFunction((m) => {
    const e = document.getElementById(`express-payment-method-${m}_express`);
    return e && e.offsetHeight > 20 && e.querySelector('iframe, button');
  }, mode, { timeout: 30000 }).catch(() => { throw new Error('bouton absent du panier alors que le point relais est choisi'); });
  r = await commander(p, mode);
  const res = r.corps.payment_result || {};
  exiger(r.statut === 200 && res.payment_status === 'success', `commande refusée : HTTP ${r.statut} ${r.corps.message || JSON.stringify(res).slice(0, 200)}`);
  return controlerEtAnnuler(r.corps.order_id, r.corps.order_key, mode, secret);
}

async function essaiPaypal(p, secret) {
  await remplirPanier(p);
  await ouvrir(p, '/checkout/', '.wc-block-components-checkout-place-order-button');
  await choisirRelais(p);
  if (await p.locator('#shipping-phone').isVisible().catch(() => false)) await p.fill('#shipping-phone', TEL);
  await p.check('input[value="ppcp-gateway"]', { timeout: 30000 });
  const cgv = p.locator('#terms-and-conditions');
  if (await cgv.count()) await cgv.check();
  await p.waitForTimeout(1500);
  const enregistree = p.waitForResponse((r) => /\/wc\/store\/v1\/(checkout|batch)/.test(r.url()) && r.request().method() === 'POST', { timeout: 60000 })
    .then(async (r) => ({ statut: r.status(), corps: await r.json().catch(() => ({})) }));
  enregistree.catch(() => {});
  const arrivee = p.waitForURL(/paypal\.com\/.*token=/, { timeout: 60000, waitUntil: 'domcontentloaded' });
  arrivee.catch(() => {});
  await p.click('.wc-block-components-checkout-place-order-button');
  const { statut, corps } = await enregistree;
  exiger(statut === 200 && corps.order_id, `commande refusée : HTTP ${statut} ${corps.message || ''}`);
  let panne = '';
  try {
    await arrivee;
    await p.waitForTimeout(4000);
    const page = await p.locator('body').innerText();
    if (!/paypal\.com/.test(new URL(p.url()).hostname) || /genericError|\/webapps\/hermes\/error/i.test(p.url())) panne = 'PayPal affiche une page d\'erreur';
    else if (page.trim().length < 20 && !(await p.locator('input').count())) panne = 'page de paiement PayPal vide';
  } catch {
    panne = 'le client n\'est pas envoyé vers la page de paiement PayPal';
  }
  const fin = await controlerEtAnnuler(corps.order_id, corps.order_key, 'ppcp-gateway', secret);
  exiger(!panne, panne);
  return `page de paiement paypal.com ouverte ; ${fin}`;
}

async function essaiComptes(secret) {
  const r = await fetch(SITE + '/wp-json/nis/v1/robot-paiements', { headers: { 'X-Nis-Robot': secret } });
  const j = await r.json().catch(() => ({}));
  exiger(r.ok, `état des comptes illisible : HTTP ${r.status}`);
  exiger(j.ok, (j.pannes || []).join(' ; '));
  return 'encaissement actif, domaine validé pour Apple Pay, Google Pay et Link';
}

/**
 * Essaie tous les modes, même si l'un échoue.
 * @returns {Promise<{nom:string, ok:boolean, detail:string}[]>}
 */
export async function essayerPaiements(b, telephone, { secret, note, captures, seuls }) {
  const essais = [
    ['Comptes réels', null, () => essaiComptes(secret)],
    ['Carte bancaire', true, (p) => essaiCarte(p, secret)],
    ...PORTEFEUILLES.map(([mode, nom]) => [nom, true, (p) => essaiPortefeuille(p, mode, secret)]),
    ...PORTEFEUILLES.filter(([m]) => m !== 'stripe_link_checkout').map(([mode, nom]) => [`${nom} à la commande`, true, (p) => essaiPortefeuilleCommande(p, mode, secret)]),
    ['PayPal', false, (p) => essaiPaypal(p, secret)],
  ].filter(([nom]) => !seuls || seuls.includes(nom));
  const bilan = [];
  const file = [...essais];
  const ouvrier = async () => {
  while (file.length) {
    const [nom, fictif, essai] = file.shift();
    let c; let p;
    const res = { nom, ok: false, detail: '' };
    try {
      if (fictif !== null) {
        // Profil « ordinateur » pour les portefeuilles : un Chrome de téléphone Android
        // ne propose jamais Apple Pay, son bouton ne pourrait donc pas être contrôlé.
        const portefeuille = PORTEFEUILLES.some(([, n]) => nom.startsWith(n));
        c = await b.newContext({ ...(portefeuille ? {} : telephone), locale: 'fr-FR' });
        // Visiteur qui a déjà répondu « oui » à la question d'âge.
        await c.addCookies([{ name: 'nis_age_ok', value: '1', url: SITE }]);
        await c.route(/googletagmanager|google-analytics|googleadservices|doubleclick/, (r) => r.abort());
        if (fictif) {
          // Le secret ne part que vers les pages de commande du site, jamais vers un tiers.
          await c.route((u) => u.origin === SITE && /^\/(checkout|wp-json|wp-admin\/admin-ajax\.php)/.test(u.pathname),
            (r) => r.continue({ headers: { ...r.request().headers(), 'x-nis-robot': secret, 'x-nis-robot-paiement': 'fictif' } }));
        }
        p = await c.newPage();
        p.on('dialog', (d) => d.accept());
      }
      res.detail = await essai(p);
      res.ok = true;
    } catch (e) {
      res.detail = e.message.split('\n')[0];
      if (p) await p.screenshot({ path: `${captures}/echec-${nom.replace(/\W+/g, '-')}.png`, fullPage: true }).catch(() => {});
    } finally {
      if (c) await c.close().catch(() => {});
    }
    note(`${res.ok ? 'OK   ' : 'ÉCHEC'} ${nom} : ${res.detail}`);
    bilan.push(res);
  }
  };
  // Deux à la fois : plus rapide, sans charger l'hébergement mutualisé.
  await Promise.all([ouvrier(), ouvrier()]);
  return bilan;
}
