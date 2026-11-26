/*
 * Note de frais & IK — application web progressive (PWA), sans serveur : aucune donnée envoyée sur Internet.
 *
 * Deux familles de données, strictement séparées :
 *   - PUBLIQUES, versionnées dans GitHub : le code, js/config.js (véhicules, natures et couleur proposées par défaut,
 *     niveaux de compression) et data/baremes.json (barèmes kilométriques, en lecture seule dans l'outil) ;
 *   - CLIENT, jamais dans GitHub : profils, réglages du profil (couleur, logo, natures, e-mail, compression), mois saisis,
 *     justificatifs. Conservées dans le navigateur (localStorage + IndexedDB) jusqu'à « Réinitialiser » ; exportées et
 *     réimportées par « Sauvegarder le profil » / « Restaurer un profil » (fichier .json chez l'utilisateur).
 *
 * Organisation du script :
 *   1. Utilitaires (format, saisie, dates)       6. Rendu de la page
 *   2. Référentiel (importé de config.js)        7. Saisie dans les tableaux
 *   3. Stockage navigateur (+ copie mémoire)     8. Actions (vider, réinitialiser, sauvegarde, restauration)
 *   4. Normalisation et reprise des anciennes    9. Paramètres (couleur, logo, natures, compression ; barèmes en consultation)
 *      versions des données                     10. PDF (jsPDF, servi localement)
 *   5. État et calculs                          11. PWA et démarrage
 *
 * Données (localStorage, préfixe « ndfik: ») — v5 : réglages rattachés au profil :
 *   ndfik:pub:baremes          copie de data/baremes.json (donnée publique, pour l'usage hors ligne)
 *   ndfik:profiles             {list:[{id,nom,prenom,tag}], current:id}
 *   ndfik:p:<id>:profile       {societe,nom,prenom,modele,veh,ev,tranche,email,updatedAt}
 *   ndfik:p:<id>:settings      {natures:[…], color:"#rrggbb", logo:null|{data,w,h,fmt}, attQ:"m"|"f", v:5}
 *   ndfik:p:<id>:lastMonth     "AAAA-MM"
 *   ndfik:p:<id>:m:AAAA-MM     {v:3, trips:[{id,date,client,objet,km,att:[fileId…]}], expenses:[{id,date,desc,nature,ttc,tva,att:[…]}], nbMois, vehicle:{veh,ev,modele}, updatedAt}
 *   (ndfik:settings, réglages communs des versions précédentes, est recopié dans chaque profil au premier démarrage puis supprimé)
 * Justificatifs (IndexedDB « ndfik », magasin « files ») : {id, pid, name, kind:"image"|"pdf", pages:[{data:"data:image/jpeg;base64,…", w, h}], bytes, orig, addedAt}
 *   Images et PDF sont convertis en JPEG compressés (un par page) au moment de l'ajout : aucun PDF ni SVG d'origine n'est conservé.
 * Fichiers : sauvegarde de profil {app:"ndf-ik",version:6,type:"profil",exportedAt,profile,settings:{natures,color,logo,attQ},months:{"AAAA-MM":…},files:{id:{name,kind,addedAt,pages}}}
 *   (les sauvegardes version 4 et 5 restent lisibles ; les barèmes qu'elles contiennent sont ignorés : seuls les barèmes publics s'appliquent).
 * Restauration : tout contenu est traité comme hostile (schéma vérifié, tailles bornées, images contrôlées octet par octet puis réencodées, jamais insérées en HTML).
 */
import {APP, VEHICLES, FAMILIES, DEFAULT_COLOR, DEFAULT_NATURES as NATURES_CFG, ATT_Q, ATT_Q_DEFAULT, ATT_Q_LEGACY, LIM} from "./config.js";
import {parseBaremes, isISO} from "./baremes.js";
import {VERSION} from "./version.js";

(function () {
"use strict";

/* ========== 1. Utilitaires ========== */
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
const ESC = {"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"};
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ESC[c]);
const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
const clone = o => JSON.parse(JSON.stringify(o));
const ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789";
const randId = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, b => ALNUM[b % 36]).join(""); };
const uid = () => randId(8);
const pad2 = n => String(n).padStart(2, "0");
const capitalize = s => s.charAt(0).toUpperCase() + s.slice(1);
const frSort = a => a.slice().sort((x, y) => x.localeCompare(y, "fr", {sensitivity: "base"}));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const withTimeout = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(what || "Délai dépassé"); })]);
const cleanText = s => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ");   // caractères de contrôle retirés
const cap = (s, n) => cleanText(s).slice(0, n);
const ID_RE = /^[A-Za-z0-9][\w-]{0,39}$/;                      // identifiants acceptés (exclut « __proto__ » ; les collections utilisent Map ou des objets sans prototype)
const bytesFmt = n => n < 1024 ? n + " o" : n < 1024 * 1000 ? Math.round(n / 1024) + " ko" : (n / 1048576).toFixed(1).replace(".", ",") + " Mo";
const dataUrlBytes = d => Math.floor((d.length - d.indexOf(",") - 1) * 3 / 4);

// Nombres. Arrondi décimal exact (corrige l'erreur binaire : 145 km × 0,407 = 59,015 → 59,02 €).
function roundTo(n, decimals) {
  if (!isFinite(n)) return n;
  const f = Math.pow(10, decimals);
  return (Math.sign(n) * Math.round(Math.abs(n) * f * (1 + Number.EPSILON)) / f) || 0;
}
const r2 = n => roundTo(n, 2);
const r3 = x => Math.round(x * 1000 + 1e-9) / 1000;          // taux majorés (VE) : arrondi au millième
const NF = new Intl.NumberFormat("fr-FR");
const NF2 = new Intl.NumberFormat("fr-FR", {minimumFractionDigits: 2, maximumFractionDigits: 2});
const plainSpaces = s => s.replace(/[\u202f\u00a0]/g, " ");     // espaces insécables → espace (polices standard du PDF)
const fmt = n => plainSpaces(NF2.format(r2(n)));
const eur = n => fmt(n) + " €";
const fmtKm = n => plainSpaces(NF.format(roundTo(n, 1)));
const fmtInt = n => plainSpaces(NF.format(n));
const dec = n => String(n).replace(".", ",");
function parseNum(v) {                                          // « 1 234,5 » → 1234.5 ; vide → 0 ; illisible → NaN
  const t = String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".");
  if (t === "") return 0;
  return /^-?\d*\.?\d+$/.test(t) || /^-?\d+\.$/.test(t) ? parseFloat(t) : NaN;
}
const num = v => { const n = parseNum(v); return isFinite(n) ? n : 0; };
const badNum = v => String(v == null ? "" : v).trim() !== "" && !isFinite(parseNum(v));
const clampMonths = v => Math.min(12, Math.max(1, Math.round(num(v)) || 1));

// Couleurs
const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mix = (c, w, t) => c.map((v, i) => Math.round(v * (1 - t) + w[i] * t));
const rgbHex = c => "#" + c.map(v => v.toString(16).padStart(2, "0")).join("");
const lum = c => { const f = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
const isHex = c => /^#[0-9a-f]{6}$/i.test(c || "");

// Dates
const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const isYM = m => /^\d{4}-(0[1-9]|1[0-2])$/.test(m || "");
const isoFr = d => d ? d.split("-").reverse().join("/") : "";
function isoMinus1(d) {
  const x = new Date(d + "T12:00:00"); x.setDate(x.getDate() - 1);
  return String(x.getFullYear()).padStart(4, "0") + "-" + pad2(x.getMonth() + 1) + "-" + pad2(x.getDate());
}
const nowMonth = () => { const d = new Date(); return d.getFullYear() + "-" + pad2(d.getMonth() + 1); };
const monthLabel = m => { const [y, mo] = m.split("-"); return MOIS[+mo - 1] + " " + y; };
function dateValid(s) {                                         // jj/mm/aaaa correspondant à une date réelle
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s || ""); if (!m) return false;
  const d = new Date(+m[3], +m[2] - 1, +m[1]);
  return d.getFullYear() === +m[3] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[1];
}
const dateKey = s => dateValid(s) ? s.slice(6) + s.slice(3, 5) + s.slice(0, 2) : "99999999";
function completeDate(s, month) {                               // « 5 » → 05/mm/aaaa du mois choisi, « 5/3 » → 05/03/aaaa…
  const t = (s || "").trim(); if (!t) return "";
  const [y, mo] = month.split("-");
  let m = /^(\d{1,2})$/.exec(t); if (m) return m[1].padStart(2, "0") + "/" + mo + "/" + y;
  m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-]?$/.exec(t); if (m) return m[1].padStart(2, "0") + "/" + m[2].padStart(2, "0") + "/" + y;
  m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})$/.exec(t); if (m) return m[1].padStart(2, "0") + "/" + m[2].padStart(2, "0") + "/" + (m[3].length === 2 ? "20" + m[3] : m[3]);
  m = /^(\d{2})(\d{2})(\d{4})$/.exec(t); if (m) return m[1] + "/" + m[2] + "/" + m[3];
  return t;
}
function maskDate(v) {                                          // insère les « / » pendant la frappe
  const s = v.replace(/[.\-]/g, "/")
    .replace(/^(\d)\//, "0$1/")                                 // séparateur après un jour à un chiffre : 5/ → 05/
    .replace(/^(\d{2}\/)(\d)\//, (_, a, b) => a + "0" + b + "/"); // idem pour le mois : 05/3/ → 05/03/
  const d = s.replace(/\D/g, "").slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return d.slice(0, 2) + "/" + d.slice(2);
  return d.slice(0, 2) + "/" + d.slice(2, 4) + "/" + d.slice(4);
}

/* ========== 2. Référentiel (public : js/config.js et data/baremes.json) ========== */
const vehOf = k => VEHICLES.find(v => v.k === k) || VEHICLES[1];
const DEFAULT_NATURES = frSort(NATURES_CFG);
const DEFAULT_PROFILE = {societe: "", nom: "", prenom: "", modele: "", veh: "a4", ev: false, tranche: 3, email: "", updatedAt: 0};
const LISTS = {
  trips: {noun: "Trajet", fields: [{k: "date", t: "date"}, {k: "client", t: "text", ph: "Client, ville"}, {k: "objet", t: "text", ph: "Rendez-vous, livraison…"}, {k: "km", t: "km"}]},
  expenses: {noun: "Dépense", calc: true, fields: [{k: "date", t: "date"}, {k: "desc", t: "text", ph: "ex. Déjeuner client M. Durand"}, {k: "nature", t: "select"}, {k: "ttc", t: "money"}, {k: "tva", t: "money"}]}
};
const FIELD_LABELS = {date: "Date", client: "Client (lieu)", objet: "Objet de la dépense", km: "Km", desc: "Description, invitation", nature: "Nature", ttc: "Montant TTC", tva: "Dont TVA*"};
const ICON = {
  trash: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>',
  dup: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>',
  clip: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>'
};
const MSG = {
  saved: "Enregistré dans ce navigateur",
  storageKo: "Stockage du navigateur indisponible : utilisez « Sauvegarder le profil »",
  badBackup: "Fichier non reconnu : choisissez une sauvegarde créée par cet outil.",
  noBar: "Barèmes kilométriques introuvables : ouvrez l'outil une fois avec une connexion internet.",
  idbKo: "Stockage des justificatifs indisponible dans ce navigateur : ils ne seront conservés que jusqu'à la fermeture de la page (utilisez « Sauvegarder le profil »).",
};
function blankLine(list) { const l = {id: uid()}; LISTS[list].fields.forEach(f => { l[f.k] = ""; }); l.att = []; return l; }
function trLabels(fam, pdf) {
  const [a, b] = FAMILIES[fam].t;
  return pdf ? ["", "jusqu'à " + fmtInt(a) + " km", fmtInt(a + 1) + " – " + fmtInt(b) + " km", "plus de " + fmtInt(b) + " km"]
             : ["", "≤ " + fmtInt(a) + " km", fmtInt(a + 1) + " – " + fmtInt(b) + " km", "> " + fmtInt(b) + " km"];
}

/* ========== 3. Stockage navigateur ========== */
const PREFIX = "ndfik:";
const store = {
  get(k) { try { const v = localStorage.getItem(PREFIX + k); return v ? JSON.parse(v) : null; } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(PREFIX + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  keys() {
    const out = [];
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith(PREFIX)) out.push(k.slice(PREFIX.length)); } } catch (e) { /* stockage bloqué */ }
    return out;
  },
  remove(k) { try { localStorage.removeItem(PREFIX + k); } catch (e) { /* stockage bloqué */ } },
  clear() { this.keys().forEach(k => { if (!k.startsWith("pub:")) this.remove(k); }); }   // données client seulement
};
// Clés propres au profil affiché
const pk = (k, pid) => "p:" + (pid || state.pid) + ":" + k;
// Mois dont l'écriture a échoué (stockage plein ou bloqué) : gardés en mémoire pour la navigation et « Sauvegarder ». Clé : profil|mois
const unsaved = new Map();
function readMonth(m, pid) { pid = pid || state.pid; const u = pid + "|" + m; return unsaved.has(u) ? unsaved.get(u) : store.get(pk("m:" + m, pid)); }
function writeMonth(m, data, pid) {
  pid = pid || state.pid;
  if (pid === state.pid) state.savedMonths.add(m);
  const u = pid + "|" + m;
  if (store.set(pk("m:" + m, pid), data)) { unsaved.delete(u); return true; }
  unsaved.set(u, data); return false;
}
function monthsOf(pid) {
  const pre = "p:" + pid + ":m:", out = new Set();
  store.keys().forEach(k => { if (k.startsWith(pre) && isYM(k.slice(pre.length))) out.add(k.slice(pre.length)); });
  unsaved.forEach((v, u) => { const [p, m] = u.split("|"); if (p === pid) out.add(m); });
  return out;
}

// Justificatifs : IndexedDB (quota bien supérieur à localStorage). Repli en mémoire si IndexedDB est indisponible.
const files = {
  db: null, mem: new Map(),
  open() {
    return withTimeout(new Promise((res, rej) => {
      const r = indexedDB.open("ndfik", 1);
      r.onupgradeneeded = () => { const os = r.result.createObjectStore("files", {keyPath: "id"}); os.createIndex("pid", "pid"); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error("IndexedDB bloqué"));
    }), 5000, "IndexedDB").then(db => { this.db = db; return true; }).catch(() => { this.db = null; return false; });
  },
  tx(mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction("files", mode); let out;
      const r = fn(t.objectStore("files")); if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out); t.onerror = t.onabort = () => rej(t.error || new Error("IndexedDB"));
    });
  },
  async get(id) {
    if (this.mem.has(id)) return this.mem.get(id);
    if (!this.db) return null;
    try { return (await this.tx("readonly", os => os.get(id))) || null; } catch (e) { return null; }
  },
  async put(rec) {                                              // true : conservé dans le navigateur ; false : en mémoire seulement
    if (this.db) { try { await this.tx("readwrite", os => os.put(rec)); this.mem.delete(rec.id); return true; } catch (e) { /* quota ? */ } }
    this.mem.set(rec.id, rec); return false;
  },
  async del(ids) {
    ids.forEach(id => { this.mem.delete(id); fileCache.delete(id); });
    if (!this.db || !ids.length) return;
    try { await this.tx("readwrite", os => { ids.forEach(id => os.delete(id)); }); } catch (e) { /* sans effet */ }
  },
  async index() {                                               // id → profil, sans charger les images
    const out = new Map(); this.mem.forEach((r, id) => out.set(id, r.pid));
    if (!this.db) return out;
    try { await this.tx("readonly", os => { const c = os.index("pid").openKeyCursor(); c.onsuccess = () => { const k = c.result; if (k) { out.set(k.primaryKey, k.key); k.continue(); } }; }); } catch (e) { /* idem */ }
    return out;
  },
  async clear() { this.mem.clear(); fileCache.clear(); if (this.db) { try { await this.tx("readwrite", os => os.clear()); } catch (e) { /* idem */ } } }
};
const fileCache = new Map();                                    // derniers justificatifs lus (affichage, PDF)
async function getFile(id) {
  if (fileCache.has(id)) return fileCache.get(id);
  const r = await files.get(id);
  if (r) { if (fileCache.size > 60) fileCache.delete(fileCache.keys().next().value); fileCache.set(id, r); }
  return r;
}

/* ========== 4. Normalisation (données stockées, fichiers importés, anciennes versions) ========== */
function defaultSettings() { return {natures: DEFAULT_NATURES.slice(), color: DEFAULT_COLOR, logo: null, attQ: ATT_Q_DEFAULT, v: 5}; }
const normAttQ = q => ATT_Q[q] ? q : ATT_Q[ATT_Q_LEGACY[q]] ? ATT_Q_LEGACY[q] : ATT_Q_DEFAULT;
function normLogo(l) {
  if (!isObj(l) || typeof l.data !== "string" || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(l.data)) return null;
  const w = +l.w, h = +l.h;
  return w > 0 && h > 0 ? {data: l.data, w, h, fmt: l.fmt === "JPEG" ? "JPEG" : "PNG"} : null;
}
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const normEmail = v => typeof v === "string" ? v.split(/[,;]/).map(x => x.trim()).filter(Boolean).join(", ") : "";
const emailValid = v => normEmail(v).split(", ").every(x => !x || EMAIL_RE.test(x));
function normalizeSettings(st) {                               // réglages d'un profil
  st = isObj(st) ? st : {};
  let natures = Array.isArray(st.natures) ? Array.from(new Set(st.natures.filter(n => typeof n === "string" && n.trim()).map(n => cap(n.trim(), 40)))).slice(0, 200) : DEFAULT_NATURES.slice();
  if (!natures.length) natures = DEFAULT_NATURES.slice();
  return {natures: frSort(natures), color: isHex(st.color) ? st.color.toLowerCase() : DEFAULT_COLOR, logo: normLogo(st.logo), attQ: normAttQ(st.attQ), v: 5};
}
function normProfile(p) {
  p = isObj(p) ? p : {};
  const str = (k, n) => p[k] == null ? DEFAULT_PROFILE[k] : cap(p[k], n);
  const veh = p.veh ? String(p.veh) : p.cv ? "a" + Math.min(7, Math.max(3, +p.cv)) : DEFAULT_PROFILE.veh;   // ancienne version : puissance en CV
  return {societe: str("societe", 120), nom: str("nom", 60), prenom: str("prenom", 60), modele: str("modele", 80), veh: vehOf(veh).k, ev: !!p.ev,
          tranche: [1, 2, 3].indexOf(+p.tranche) >= 0 ? +p.tranche : 3, email: emailValid(p.email) ? normEmail(p.email).slice(0, 500) : "", updatedAt: +p.updatedAt || 0};
}
const normVehicle = v => isObj(v) ? {veh: vehOf(String(v.veh || "")).k, ev: !!v.ev, modele: cap(v.modele || "", 80)} : null;
function normLines(list, arr) {
  const seen = new Set();
  return (Array.isArray(arr) ? arr : []).slice(0, 2000).filter(isObj).map(x => {
    const l = blankLine(list);
    LISTS[list].fields.forEach(f => { if (x[f.k] != null) l[f.k] = cap(x[f.k], f.t === "text" ? 300 : 40); });
    if (typeof x.id === "string" && ID_RE.test(x.id) && !seen.has(x.id)) l.id = x.id;   // identifiant sûr et unique, sinon nouveau
    seen.add(l.id);
    if (Array.isArray(x.att)) l.att = Array.from(new Set(x.att.filter(id => typeof id === "string" && ID_RE.test(id)))).slice(0, LIM.perLine);
    return l;
  });
}
const LEGACY_NATURES = {transport: "Hébergement", repas: "Restaurant", equip: "Petits équipements", fourn: "Fournitures de bureau", recep: "Restaurant", comm: "Téléphonie", postal: "Téléphonie", divers: "Divers"};
function normalizeMonth(d) {
  if (!isObj(d)) return {trips: [], expenses: [], nbMois: 1};
  if (d.trips || d.expenses) return {trips: normLines("trips", d.trips), expenses: normLines("expenses", d.expenses), nbMois: clampMonths(d.nbMois)};
  // Ancien format : une ligne = un trajet + des colonnes de montants par catégorie
  const trips = [], expenses = [];
  (Array.isArray(d.lines) ? d.lines : []).filter(isObj).forEach(l => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(l.date || "") ? l.date.split("-").reverse().join("/") : String(l.date || "");
    if (num(l.km)) trips.push(Object.assign(blankLine("trips"), {date, client: String(l.client || ""), objet: String(l.objet || ""), km: String(l.km)}));
    const cats = Object.keys(LEGACY_NATURES).filter(k => num(l[k]));
    const ttc = cats.reduce((s, k) => s + num(l[k]), 0), tva = num(l.tva);
    const desc = [l.objet, l.client, l.nature].filter(Boolean).join(" – ");
    cats.forEach(k => expenses.push(Object.assign(blankLine("expenses"), {
      date, desc, nature: LEGACY_NATURES[k], ttc: fmt(num(l[k])), tva: tva ? fmt(r2(tva * num(l[k]) / ttc)) : ""   // TVA répartie au prorata
    })));
  });
  return {trips, expenses, nbMois: clampMonths(d.nbMois)};
}

/* ========== 5. État et calculs ========== */
const state = {
  baremes: [],                                                  // barèmes publics (data/baremes.json), triés par date de début
  baremesOk: false,
  settings: defaultSettings(),                                  // réglages du profil affiché
  profiles: [],                                                 // [{id, nom, prenom, tag}]
  pid: "",
  profile: Object.assign({}, DEFAULT_PROFILE),
  month: nowMonth(),
  sheet: {trips: [], expenses: [], nbMois: 1, updatedAt: 0, vehicle: null},
  savedMonths: new Set()
};
const lineEmpty = (list, l) => LISTS[list].fields.every(f => !String(l[f.k] || "").trim()) && !(l.att && l.att.length);
const filled = (list, lines) => lines.filter(l => !lineEmpty(list, l));
const hasLines = d => !!d && ["trips", "expenses"].some(k => (d[k] || []).some(l => !lineEmpty(k, l)));
const vehSnap = () => ({veh: state.profile.veh, ev: !!state.profile.ev, modele: state.profile.modele || ""});   // véhicule propre à chaque mois
function sheetData() {
  const s = state.sheet;
  return {v: 3, trips: filled("trips", s.trips), expenses: filled("expenses", s.expenses), nbMois: s.nbMois, vehicle: s.vehicle || vehSnap(), updatedAt: Date.now()};
}
function endOf(b, list) { const n = list[list.indexOf(b) + 1]; return n && isISO(n.start) ? isoMinus1(n.start) : ""; }
function baremeFor(m, list) {                                   // barème en vigueur le 1er jour du mois
  list = list || state.baremes;
  const d = m + "-01"; let found = null;
  list.forEach(b => { if (isISO(b.start) && b.start <= d) found = b; });
  return {b: found || list[0], early: !found};
}
function rateRow(ev, veh, bar) {                                // VE : chaque coefficient est majoré puis arrondi (millième, forfait à l'euro)
  const b = bar.rows[veh];
  if (!ev) return b;
  const k = 1 + (+bar.evBonus || 0) / 100;
  return [r3(b[0] * k), r3(b[1] * k), Math.round(b[2] * k + 1e-9), r3(b[3] * k)];
}
function calc() {
  const {profile, sheet, settings, month} = state;
  const V = vehOf(profile.veh), BF = baremeFor(month), bar = BF.b;
  const rates = rateRow(profile.ev, V.k, bar), tr = +profile.tranche;
  const taux = tr === 1 ? rates[0] : tr === 2 ? rates[1] : rates[3];
  const forfaitAnnuel = tr === 2 ? rates[2] : 0, nbMois = clampMonths(sheet.nbMois);
  const forfait = tr === 2 ? r2(forfaitAnnuel / 12 * nbMois) : 0;
  const trips = filled("trips", sheet.trips), exps = filled("expenses", sheet.expenses);
  const km = trips.reduce((s, l) => s + num(l.km), 0), ik = r2(km * taux);
  const byNat = new Map(), extra = [];
  exps.forEach(l => {
    const k = l.nature || "";
    if (!byNat.has(k)) { byNat.set(k, {ttc: 0, tva: 0, ht: 0, n: 0}); if (k && settings.natures.indexOf(k) < 0) extra.push(k); }
    const g = byNat.get(k), t = num(l.ttc), v = num(l.tva);
    g.ttc += t; g.tva += v; g.ht += t - v; g.n++;
  });
  const groups = settings.natures.filter(n => byNat.has(n)).concat(extra, byNat.has("") ? [""] : []);
  const ttc = exps.reduce((s, l) => s + num(l.ttc), 0), tva = exps.reduce((s, l) => s + num(l.tva), 0);
  return {V, bar, early: BF.early, barEnd: endOf(bar, state.baremes), taux, tr, forfaitAnnuel, nbMois, forfait, trips, exps, km, ik, byNat, groups, ttc, tva, ht: ttc - tva, total: r2(ik + forfait + ttc)};
}

/* ========== 6. Rendu ========== */
function setStatus(kind, text) { const s = $("#status"); s.className = "status " + kind; $("span", s).textContent = text; }
function applyTheme() {
  const c = hexRgb(state.settings.color), W = [255, 255, 255], D = [17, 23, 21];
  const fg = lum(c) > 0.4 ? "#111715" : "#ffffff";
  let el = document.getElementById("themeOverride");
  if (!el) { el = document.createElement("style"); el.id = "themeOverride"; document.head.appendChild(el); }
  const L = `--accent:${state.settings.color};--accent-soft:${rgbHex(mix(c, W, 0.84))};--accent-fg:${fg}`;
  const Dk = `--accent:${rgbHex(mix(c, W, 0.4))};--accent-soft:${rgbHex(mix(c, D, 0.7))};--accent-fg:#0d1512`;
  const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute("content", state.settings.color);
  el.textContent = `:root{${L}}@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${Dk}}}:root[data-theme="dark"]{${Dk}}`;
}
function setSettings(s) { state.settings = s; applyTheme(); }
function buildVehicleSelect() {
  $("#f-veh").innerHTML = Object.keys(FAMILIES).map(f => `<optgroup label="${esc(FAMILIES[f].g)}">${VEHICLES.filter(v => v.f === f).map(v => `<option value="${v.k}">${esc(v.l)}</option>`).join("")}</optgroup>`).join("");
}
function fillMonthPicker(m) {                                   // deux listes déroulantes, identiques dans tous les navigateurs
  const moSel = $("#f-mo"), yrSel = $("#f-yr");
  if (!moSel.options.length) moSel.innerHTML = MOIS.map((n, i) => `<option value="${pad2(i + 1)}">${capitalize(n)}</option>`).join("");
  const cur = new Date().getFullYear(), ys = [cur + 1, +m.slice(0, 4)];
  state.savedMonths.forEach(x => ys.push(+x.slice(0, 4)));
  state.baremes.forEach(b => { if (isISO(b.start)) ys.push(+b.start.slice(0, 4)); });
  const lo = Math.min(cur - 5, ...ys), hi = Math.max(...ys), want = [];
  for (let y = hi; y >= lo; y--) want.push(String(y));
  if (Array.from(yrSel.options, o => o.value).join() !== want.join()) yrSel.innerHTML = want.map(y => `<option value="${y}">${y}</option>`).join("");
  moSel.value = m.slice(5, 7); yrSel.value = m.slice(0, 4);
}
const tbodyOf = list => $(`tbody[data-list="${list}"]`);
function cellHTML(l, f, i) {                                     // data-label : intitulé affiché au-dessus du champ dans les fiches (mobile)
  const v = esc(l[f.k]), id = `c-${esc(l.id)}-${f.k}`, al = `aria-label="${FIELD_LABELS[f.k]}, ligne ${i + 1}" enterkeyhint="next"`;
  return `<td data-label="${FIELD_LABELS[f.k]}">` + fieldHTML(l, f, v, id, al) + "</td>";
}
function fieldHTML(l, f, v, id, al) {
  if (f.t === "select") {
    const nats = state.settings.natures, cur = l.nature;
    const opts = nats.map(n => `<option value="${esc(n)}"${cur === n ? " selected" : ""}>${esc(n)}</option>`).join("");
    const orphan = cur && nats.indexOf(cur) < 0 ? `<option selected value="${esc(cur)}">${esc(cur)} (retirée de la liste)</option>` : "";
    return `<select id="${id}" data-f="${f.k}" ${al}><option value="">— choisir —</option>${opts}${orphan}</select>`;
  }
  if (f.t === "date") return `<input id="${id}" data-f="date" ${al} value="${v}" placeholder="jj/mm/aaaa" inputmode="numeric" maxlength="10" autocomplete="off"${l.date && !dateValid(l.date) ? ' class="bad"' : ""}>`;
  if (f.t === "money" || f.t === "km") return `<input id="${id}" data-f="${f.k}" ${al} value="${v}" inputmode="decimal" autocomplete="off" placeholder="${f.t === "money" ? "0,00" : "0"}" class="num${badNum(l[f.k]) ? " bad" : ""}">`;
  return `<input id="${id}" data-f="${f.k}" ${al} value="${v}" placeholder="${esc(f.ph || "")}" autocomplete="off">`;
}
function clipHTML(l, i) {
  const n = (l.att || []).length, s = n > 1 ? "s" : "";
  return `<button type="button" class="icon clip${n ? " has" : ""}" data-att="${esc(l.id)}" title="${n ? n + " justificatif" + s + " joint" + s : "Joindre un justificatif (image ou PDF)"}" aria-label="Justificatifs de la ligne ${i + 1} : ${n}">${ICON.clip}${n ? "<b>" + n + "</b>" : ""}</button>`;
}
function updateClip(list, l) {                                  // met à jour le seul bouton trombone (la saisie en cours n'est pas perturbée)
  const tr = tbodyOf(list).querySelector(`tr[data-id="${CSS.escape(l.id)}"]`); if (!tr) return;
  const old = tr.querySelector("[data-att]"); if (old) old.outerHTML = clipHTML(l, state.sheet[list].indexOf(l));
}
function rowHTML(list, l, i) {
  const L = LISTS[list], id = esc(l.id);
  return `<tr data-id="${id}"><td class="idx">${i + 1}</td>${L.fields.map(f => cellHTML(l, f, i)).join("")}${L.calc ? '<td class="calc" data-ht data-label="HT"></td>' : ""}` +
    `<td class="ops">${clipHTML(l, i)}<button type="button" class="icon dup" data-dup="${id}" title="Dupliquer la ligne (sans ses justificatifs)" aria-label="Dupliquer la ligne ${i + 1}">${ICON.dup}</button>` +
    `<button type="button" class="icon" data-del="${id}" title="Supprimer la ligne" aria-label="Supprimer la ligne ${i + 1}">${ICON.trash}</button></td></tr>`;
}
function renderList(list) { tbodyOf(list).innerHTML = state.sheet[list].map((l, i) => rowHTML(list, l, i)).join(""); }
function appendRow(list, l) {
  const t = document.createElement("tbody"); t.innerHTML = rowHTML(list, l, state.sheet[list].length - 1);
  return tbodyOf(list).appendChild(t.firstElementChild);
}
function ensureTrailing(list) { const a = state.sheet[list]; if (!a.length || !lineEmpty(list, a[a.length - 1])) a.push(blankLine(list)); }
function renderLists() { renderList("trips"); renderList("expenses"); }

function syncHeader() {
  const {profile, sheet} = state, V = vehOf(profile.veh), tl = trLabels(V.f);
  $("#f-societe").value = profile.societe; $("#h-soc").textContent = profile.societe || "Note de frais mensuelle";
  $("#f-nom").value = profile.nom; $("#f-prenom").value = profile.prenom; $("#f-modele").value = profile.modele;
  $("#f-veh").value = V.k;
  $$("[data-ev]").forEach(b => b.setAttribute("aria-pressed", String((b.dataset.ev === "1") === !!profile.ev)));
  $$("[data-tr]").forEach(b => { b.textContent = tl[+b.dataset.tr]; b.setAttribute("aria-pressed", String(+b.dataset.tr === +profile.tranche)); });
  $("#w-nbmois").hidden = +profile.tranche !== 2; $("#f-nbmois").value = sheet.nbMois || 1;
}
// Totaux : recalculés à chaque frappe
function renderTotals(R) {
  const byId = new Map(state.sheet.expenses.map(l => [l.id, l]));
  $$('tbody[data-list="expenses"] tr').forEach(tr => {             // contrôles par ligne
    const l = byId.get(tr.dataset.id); if (!l) return;
    const t = num(l.ttc), v = num(l.tva), has = String(l.ttc).trim() !== "" || String(l.tva).trim() !== "", over = v > t + 0.001;
    $("[data-ht]", tr).textContent = has ? fmt(t - v) : "";
    const tvaIn = $('[data-f="tva"]', tr);
    tvaIn.classList.toggle("bad", badNum(l.tva) || over); tvaIn.title = over ? "La TVA dépasse le montant TTC" : "";
    $('[data-f="nature"]', tr).classList.toggle("bad", !l.nature && !lineEmpty("expenses", l));
  });
  const plural = n => n > 1 ? "s" : "";
  $("#foot-trips").innerHTML = `<tr><td colspan="4" class="lbl">Total · ${R.trips.length} trajet${plural(R.trips.length)}</td><td>${fmtKm(R.km)} km</td><td></td></tr>`;
  $("#foot-exp").innerHTML = `<tr><td colspan="4" class="lbl">Total · ${R.exps.length} dépense${plural(R.exps.length)}</td>` +
    `<td data-label="TTC">${fmt(R.ttc)}</td><td data-label="TVA">${fmt(R.tva)}</td><td data-label="HT">${fmt(R.ht)}</td><td></td></tr>`;
  $("#pillIk").textContent = eur(R.ik + R.forfait); $("#pillExp").textContent = eur(R.ttc) + " TTC";
  const g = n => R.byNat.get(n);
  $("#recapNat").innerHTML = `<thead><tr><th>Nature</th><th>HT</th><th>TVA</th><th>TTC</th></tr></thead><tbody>` +
    (R.groups.length ? R.groups.map(n => `<tr><td>${n ? esc(n) : "<em>Nature non renseignée</em>"}</td><td>${fmt(g(n).ht)}</td><td>${fmt(g(n).tva)}</td><td>${fmt(g(n).ttc)}</td></tr>`).join("")
                     : `<tr><td colspan="4" class="empty">Aucune autre dépense saisie ce mois-ci.</td></tr>`) +
    `</tbody><tfoot><tr><td>Total autres dépenses</td><td>${fmt(R.ht)}</td><td>${fmt(R.tva)}</td><td>${fmt(R.ttc)}</td></tr></tfoot>`;
  $("#recap").innerHTML = `<dt>Indemnités kilométriques (${fmtKm(R.km)} km × ${dec(R.taux)})</dt><dd>${eur(R.ik)}</dd>` +
    (R.tr === 2 ? `<dt>Forfait ${trLabels(R.V.f)[2]} (${R.nbMois} mois)</dt><dd>${eur(R.forfait)}</dd>` : "") +
    `<dt>Autres dépenses TTC</dt><dd>${eur(R.ttc)}</dd>`;
  $("#grand").textContent = eur(R.total);
}
// Taux et barème : recalculés quand le mois, le véhicule, la tranche ou les paramètres changent
function renderRates(R) {
  const {profile} = state, bar = R.bar, label = bar.label || "sans libellé";
  const per = "du " + isoFr(bar.start) + (R.barEnd ? " au " + isoFr(R.barEnd) : " (en cours)");
  $("#rate").innerHTML = `<span>${esc(bar.label || "Barème sans libellé")}, ${per}${R.early ? ' <b class="warn">· aucun barème ne couvre ce mois, le plus ancien est utilisé</b>' : ""}</span>` +
    `<span>${esc(R.V.l)}${profile.ev ? " électrique (+" + dec(bar.evBonus) + " %)" : ""}, ${trLabels(R.V.f)[R.tr]} : <b>${dec(R.taux)} €/km</b></span>` +
    (R.tr === 2 ? `<span>Forfait annuel : <b>${eur(R.forfaitAnnuel)}</b>, soit <b>${eur(R.forfaitAnnuel / 12)}</b> par mois</span>` : "");
  let fam = "";
  $("#bareme").innerHTML = `<tr><th>${profile.ev ? "Électrique (+" + dec(bar.evBonus) + " %)" : "Thermique / hybride"}</th><th>Tranche 1</th><th>Tranche 2</th><th>Tranche 3</th></tr>` +
    VEHICLES.map(v => {
      const b = rateRow(profile.ev, v.k, bar); let h = "";
      if (v.f !== fam) { fam = v.f; const t = trLabels(fam); h = `<tr class="fam"><td colspan="4">${FAMILIES[fam].l} <span>(${t[1]} · ${t[2]} · ${t[3]})</span></td></tr>`; }
      return h + `<tr class="${v.k === R.V.k ? "on" : ""}"><td>${v.s}</td><td>d × ${dec(b[0])}</td><td>(d × ${dec(b[1])}) + ${fmtKm(b[2])}</td><td>d × ${dec(b[3])}</td></tr>`;
    }).join("");
  const note = $("#barNote"); note.textContent = bar.note ? bar.note + " " : "";
  if (bar.sources.length) {
    note.appendChild(document.createTextNode("Sources : "));
    bar.sources.forEach((s, i) => {
      if (i) note.appendChild(document.createTextNode(" · "));
      note.appendChild(el("a", {href: s.url, target: "_blank", rel: "noopener noreferrer"}, s.label));
    });
    note.appendChild(document.createTextNode("."));
  }
  $("#barApplied").textContent = "Barème appliqué à " + monthLabel(state.month) + " : " + label + ", valable " + per + ".";
}
function refresh(full) { const R = calc(); renderTotals(R); if (full) renderRates(R); return R; }
function renderMonths() {
  const list = Array.from(state.savedMonths).sort().reverse();
  $("#months").innerHTML = list.length ? list.map(m => `<button type="button" data-goto="${m}">${monthLabel(m)}</button>`).join("") : "Aucun mois enregistré pour l'instant.";
}

/* ---------- Enregistrement ---------- */
let saveTimer = 0;
function saveProfile() {
  state.profile.updatedAt = Date.now();
  const ok = store.set(pk("profile"), state.profile);
  setStatus(ok ? "ok" : "err", ok ? MSG.saved : MSG.storageKo);
}
function scheduleSave() {                                       // enregistrement du mois différé de 300 ms
  setStatus("pending", "Modifications en cours…");
  clearTimeout(saveTimer); saveTimer = setTimeout(flushSave, 300);
}
function flushSave() {                                          // écrit immédiatement la saisie en attente, s'il y en a une
  if (!saveTimer) return;
  clearTimeout(saveTimer); saveTimer = 0;
  const ok = writeMonth(state.month, sheetData());
  renderMonths(); setStatus(ok ? "ok" : "err", ok ? MSG.saved : MSG.storageKo);
}
function cancelPendingSave() { clearTimeout(saveTimer); saveTimer = 0; }
window.addEventListener("beforeunload", flushSave);
window.addEventListener("pagehide", flushSave);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushSave(); });

// Mois déjà remplis sans véhicule mémorisé (versions précédentes) : on fige le véhicule actuel
function stampVehicles(months) {
  months.forEach(m => { const d = readMonth(m); if (isObj(d) && !d.vehicle && hasLines(normalizeMonth(d))) { d.vehicle = vehSnap(); writeMonth(m, d); } });
}
function loadMonth(m) {
  flushSave();
  if (m !== state.month) dismissUndo();
  state.month = m; fillMonthPicker(m); store.set(pk("lastMonth"), m);
  const d = readMonth(m), s = normalizeMonth(d);
  state.sheet = Object.assign(s, {updatedAt: (isObj(d) && d.updatedAt) || 0});
  // Mois déjà rempli : on reprend strictement son véhicule. Mois vierge : on garde le véhicule affiché.
  const vd = isObj(d) ? d.vehicle : null;
  if (isObj(vd) && hasLines(s)) {
    Object.assign(state.profile, {veh: vehOf(vd.veh || state.profile.veh).k, ev: !!vd.ev, modele: vd.modele ? cap(vd.modele, 80) : ""});
    store.set(pk("profile"), state.profile);
  }
  state.sheet.vehicle = vehSnap();
  ensureTrailing("trips"); ensureTrailing("expenses");
  renderLists(); syncHeader(); refresh(true);
}

/* ---------- Message temporaire ---------- */
let undoFn = null, toastTimer = 0;
function hideToast() { $("#toast").hidden = true; undoFn = null; }
function toast(msg, onUndo, label, ms) {                        // onUndo : action du bouton (« Annuler » par défaut)
  $("#toastMsg").textContent = msg; $("#toast").hidden = false; $("#toastBtn").hidden = !onUndo; undoFn = onUndo || null;
  $("#toastBtn").textContent = label || "Annuler";
  clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, ms || 7000);
}
function dismissUndo() { if (undoFn) { clearTimeout(toastTimer); hideToast(); } }   // un « Annuler » ne survit pas à un changement de mois
$("#toastBtn").addEventListener("click", () => { const f = undoFn; hideToast(); if (f) f(); });

/* ========== 7. Saisie dans les tableaux ========== */
function lineOf(el) {
  const body = el.closest("tbody[data-list]"), tr = el.closest("tr");
  if (!body || !tr) return null;
  const list = body.dataset.list, l = state.sheet[list].find(x => x.id === tr.dataset.id);
  return l ? {list, l, tr} : null;
}
function onEdit(inp, e) {
  const f = inp.dataset.f, ctx = f && lineOf(inp); if (!ctx) return;
  const {list, l} = ctx;
  // Masque de date : seulement en frappe/collage en fin de champ (une correction au milieu reste libre)
  if (f === "date" && !(e.inputType || "").startsWith("delete") && inp.selectionStart === inp.value.length && inp.selectionEnd === inp.value.length) {
    const m = maskDate(inp.value); if (m !== inp.value) inp.value = m;
  }
  l[f] = inp.value;
  if (f === "date") inp.classList.remove("bad");
  else if (inp.classList.contains("num")) inp.classList.toggle("bad", badNum(inp.value));
  const a = state.sheet[list];
  if (a[a.length - 1] === l && !lineEmpty(list, l)) { const nl = blankLine(list); a.push(nl); appendRow(list, nl); }   // toujours une ligne vide en bas
  refresh(); scheduleSave();
}
document.addEventListener("input", e => { if (e.target.tagName !== "SELECT" && e.target.closest("tbody[data-list]")) onEdit(e.target, e); });
document.addEventListener("change", e => { if (e.target.tagName === "SELECT" && e.target.closest("tbody[data-list]")) onEdit(e.target, e); });
document.addEventListener("focusout", e => {                    // mise en forme à la sortie du champ
  const inp = e.target, f = inp.dataset && inp.dataset.f; if (!f || inp.tagName !== "INPUT") return;
  const ctx = lineOf(inp); if (!ctx) return;
  let v = inp.value;
  if (f === "date") {
    v = completeDate(v, state.month);
    const bad = v !== "" && !dateValid(v);
    inp.classList.toggle("bad", bad); inp.title = bad ? "Date attendue au format jj/mm/aaaa" : "";
  } else if (f === "ttc" || f === "tva") { if (v.trim() !== "" && !badNum(v)) v = fmt(parseNum(v)); }
  else if (f === "km") { if (v.trim() !== "" && !badNum(v)) v = fmtKm(parseNum(v)).replace(/\s/g, ""); }
  if (v !== inp.value) { inp.value = v; ctx.l[f] = v; refresh(); scheduleSave(); }
});
// Entrée : sur PC, même colonne de la ligne suivante ; en fiches (mobile), champ suivant de la fiche puis fiche suivante
const cardLayout = window.matchMedia("screen and (max-width: 820px)");
document.addEventListener("keydown", e => {
  if (e.key !== "Enter" || e.isComposing || !e.target.dataset || !e.target.dataset.f) return;
  const body = e.target.closest("tbody[data-list]"); if (!body) return;
  const list = body.dataset.list, f = e.target.dataset.f, tr = e.target.closest("tr");
  const fields = $$("[data-f]", tr), i = fields.indexOf(e.target);
  e.preventDefault(); e.target.blur();
  let t = cardLayout.matches && i < fields.length - 1 ? fields[i + 1] : null;
  if (!t) {
    let next = tr.nextElementSibling;
    if (!next) { const nl = blankLine(list); state.sheet[list].push(nl); next = appendRow(list, nl); }
    t = $(cardLayout.matches ? "[data-f]" : `[data-f="${f}"]`, next);
  }
  if (t) { t.focus(); if (t.select) t.select(); }
});
document.addEventListener("click", e => {
  const clip = e.target.closest("[data-att]");
  if (clip) { const ctx = lineOf(clip); if (ctx) openAtt(ctx.list, ctx.l.id); return; }
  const btn = e.target.closest("[data-del],[data-dup]");
  if (btn) {
    const body = btn.closest("tbody[data-list]"); if (!body) return;
    const list = body.dataset.list, a = state.sheet[list], isDel = btn.hasAttribute("data-del");
    const i = a.findIndex(x => x.id === (isDel ? btn.dataset.del : btn.dataset.dup)); if (i < 0) return;
    if (isDel) {
      const [rm] = a.splice(i, 1);
      ensureTrailing(list); renderList(list); refresh(); scheduleSave();
      if (!lineEmpty(list, rm)) {
        const m = state.month;
        toast(`${LISTS[list].noun} ${i + 1} supprimé${list === "expenses" ? "e" : ""}`, () => {
          if (state.month !== m) return;
          state.sheet[list].splice(i, 0, rm); renderList(list); refresh(); scheduleSave();
        });
      }
    } else {
      const c = Object.assign({}, a[i], {id: uid(), att: []});   // un justificatif n'appartient qu'à sa ligne
      a.splice(i + 1, 0, c); ensureTrailing(list); renderList(list); refresh(); scheduleSave();
      const d = document.getElementById(`c-${c.id}-date`); if (d) d.focus();
    }
    return;
  }
  const add = e.target.closest("[data-add]");
  if (add) {
    const list = add.dataset.add, a = state.sheet[list];
    let last = a[a.length - 1];
    if (!last || !lineEmpty(list, last)) { last = blankLine(list); a.push(last); renderList(list); refresh(); }
    document.getElementById(`c-${last.id}-date`).focus();
  }
});
// Glisser-déposer un fichier sur une ligne = l'ajouter comme justificatif. Ailleurs, le dépôt est neutralisé
// (sinon le navigateur quitterait l'outil pour afficher le fichier).
const hasFiles = e => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf("Files") >= 0);
let dropTr = null;
const markDrop = tr => { if (dropTr === tr) return; if (dropTr) dropTr.classList.remove("drop"); dropTr = tr; if (tr) tr.classList.add("drop"); };
document.addEventListener("dragover", e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  const tr = e.target.closest && e.target.closest("tbody[data-list] tr");
  e.dataTransfer.dropEffect = tr || e.target.closest("#attDrop") ? "copy" : "none";
  markDrop(tr || null);
});
document.addEventListener("dragleave", e => { if (!e.relatedTarget) markDrop(null); });
document.addEventListener("drop", e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); markDrop(null);
  const tr = e.target.closest && e.target.closest("tbody[data-list] tr");
  const ctx = tr && lineOf(tr);
  if (ctx) addFiles(ctx.list, ctx.l.id, e.dataTransfer.files);
});

/* ---------- En-tête ---------- */
["#f-mo", "#f-yr"].forEach(id => $(id).addEventListener("change", () => { const v = $("#f-yr").value + "-" + $("#f-mo").value; if (isYM(v) && v !== state.month) loadMonth(v); }));
$("#months").addEventListener("click", e => { const b = e.target.closest("[data-goto]"); if (b) loadMonth(b.dataset.goto); });
function vehChanged() { state.sheet.vehicle = vehSnap(); if (hasLines(state.sheet)) scheduleSave(); }   // enregistré pour le mois affiché uniquement
["societe", "nom", "prenom", "modele"].forEach(k => $("#f-" + k).addEventListener("input", e => {
  state.profile[k] = e.target.value;
  if (k === "societe") $("#h-soc").textContent = e.target.value || "Note de frais mensuelle";
  if (k === "nom" || k === "prenom") { const r = regEntry(state.pid); if (r) { r[k] = e.target.value; saveRegistry(); renderProfileSelect(); } }
  saveProfile();
  if (k === "modele") vehChanged();
}));
$("#f-veh").addEventListener("change", e => { state.profile.veh = e.target.value; syncHeader(); refresh(true); saveProfile(); vehChanged(); });
$$("[data-ev]").forEach(b => b.addEventListener("click", () => { state.profile.ev = b.dataset.ev === "1"; syncHeader(); refresh(true); saveProfile(); vehChanged(); }));
$$("[data-tr]").forEach(b => b.addEventListener("click", () => { state.profile.tranche = +b.dataset.tr; syncHeader(); refresh(true); saveProfile(); }));
$("#f-nbmois").addEventListener("input", e => { state.sheet.nbMois = clampMonths(e.target.value); refresh(); scheduleSave(); });
$("#f-nbmois").addEventListener("change", e => { e.target.value = state.sheet.nbMois; });   // affiche la valeur retenue (1 à 12)

/* ========== 8. Actions ========== */
// Bouton à double clic de confirmation
function armButton(btn, o) {
  const label = o.textEl || btn; let timer = 0;
  const disarm = () => { clearTimeout(timer); btn.classList.remove("armed"); label.textContent = o.idle; };
  btn.addEventListener("click", () => {
    if (o.canArm && !o.canArm()) return;
    if (!btn.classList.contains("armed")) {
      btn.classList.add("armed"); label.textContent = o.armed; if (o.onArm) o.onArm();
      clearTimeout(timer); timer = setTimeout(() => { disarm(); if (o.onTimeout) o.onTimeout(); }, o.ms);
      return;
    }
    disarm(); o.onConfirm();
  });
  return disarm;
}
armButton($("#btnClear"), {textEl: $("#btnClear span"), idle: "Vider ce mois", armed: "Confirmer : vider le mois", ms: 4000, onConfirm() {
  const backup = {trips: state.sheet.trips.slice(), expenses: state.sheet.expenses.slice()}, m = state.month;
  state.sheet.trips = [blankLine("trips")]; state.sheet.expenses = [blankLine("expenses")];
  renderLists(); refresh(); scheduleSave();
  toast(`${monthLabel(m)} vidé`, () => {
    if (state.month !== m) return;
    state.sheet.trips = backup.trips; state.sheet.expenses = backup.expenses; renderLists(); refresh(); scheduleSave();
  });
}});
armButton($("#btnReset"), {textEl: $("#btnReset span"), idle: "Réinitialiser", armed: "Confirmer : tout effacer", ms: 5000,
  onArm: () => toast("Tous les profils, leurs réglages (couleur, logo, natures…), tous les mois et tous les justificatifs seront effacés de ce navigateur. Pensez à « Sauvegarder le profil » avant. Cliquez à nouveau pour confirmer."),
  async onConfirm() {
    cancelPendingSave(); dismissUndo(); store.clear(); unsaved.clear(); await files.clear();   // les barèmes publics (pub:) sont conservés
    state.profiles = []; state.pid = ""; state.month = nowMonth();
    const id = createProfile({});
    state.pid = "";                                             // aucun mois en attente à enregistrer pour l'ancien profil
    switchProfile(id, nowMonth());
    setStatus("ok", "Données effacées"); toast("Outil réinitialisé : couleur et natures par défaut.");
  }});

function downloadJson(obj, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 1)], {type: "application/json"}));
  a.download = filename; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
// Nom : NDF_Prénom_Nom_AAAA_MM.json (dernier mois renseigné du profil ; à défaut, le mois affiché)
function backupName() {
  const used = Array.from(state.savedMonths).filter(m => m === state.month ? hasLines(state.sheet) : hasLines(normalizeMonth(readMonth(m)))).sort();
  const last = used.length ? used[used.length - 1] : state.month;
  const part = (s, dflt) => cleanText(s).trim().replace(/[\\/:*?"<>|]+/g, "").replace(/\s+/g, "-") || dflt;
  return ["NDF", part(state.profile.prenom, "sans-prenom"), part(state.profile.nom, "sans-nom"), last.slice(0, 4), last.slice(5, 7)].join("_") + ".json";
}
const lineIds = d => { const s = new Set(); ["trips", "expenses"].forEach(k => d[k].forEach(l => l.att.forEach(id => s.add(id)))); return s; };
$("#btnBackup").addEventListener("click", async () => {
  flushSave();
  const months = Object.create(null), ids = new Set();
  state.savedMonths.forEach(m => { const d = readMonth(m); if (!isObj(d)) return; months[m] = d; lineIds(normalizeMonth(d)).forEach(id => ids.add(id)); });
  const out = Object.create(null); let missing = 0;
  for (const id of ids) {
    const r = await files.get(id);
    if (r && Array.isArray(r.pages)) out[id] = {name: r.name, kind: r.kind, addedAt: r.addedAt, pages: r.pages.map(p => ({data: p.data, w: p.w, h: p.h}))};
    else missing++;
  }
  const st = state.settings;
  const backup = {app: "ndf-ik", version: 6, type: "profil", exportedAt: new Date().toISOString(), appVersion: VERSION, profile: state.profile,
                  settings: {natures: st.natures, color: st.color, logo: st.logo, attQ: st.attQ}, months, files: out};
  const name = backupName();
  downloadJson(backup, name);
  toast("Sauvegarde téléchargée : " + name + (ids.size ? " (" + (ids.size - missing) + " justificatif" + (ids.size - missing > 1 ? "s" : "") + ")" : "") + (missing ? " · " + missing + " justificatif(s) introuvable(s)" : ""));
});
$("#btnRestore").addEventListener("click", () => $("#fileRestore").click());
$("#fileRestore").addEventListener("change", async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try { await restoreBackup(f); }
  catch (err) { console.error(err); toast(MSG.badBackup); }
});

/* ========== 8 bis. Profils ========== */
const profName = p => ([p.prenom, p.nom].map(s => String(s || "").trim()).filter(Boolean).join(" ") || "Profil sans nom") + (p.tag ? " (" + p.tag + ")" : "");
const idKey = p => [p.prenom, p.nom].map(s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().replace(/\s+/g, " ").toLowerCase()).join("|");
const regEntry = pid => state.profiles.find(p => p.id === pid);
function saveRegistry() { store.set("profiles", {list: state.profiles, current: state.pid}); }
function renderProfileSelect() {
  const list = state.profiles.slice().sort((a, b) => profName(a).localeCompare(profName(b), "fr", {sensitivity: "base"}));
  $("#f-prof").innerHTML = list.map(p => `<option value="${esc(p.id)}"${p.id === state.pid ? " selected" : ""}>${esc(profName(p))}</option>`).join("");
}
function createProfile(data, tag, settings) {                   // settings : réglages du profil (par défaut : couleur neutre, natures proposées)
  let id; do { id = "p" + randId(9); } while (regEntry(id));
  const prof = normProfile(data || {}); prof.updatedAt = Date.now();
  store.set(pk("profile", id), prof);
  if (!store.set(pk("settings", id), normalizeSettings(settings)) && settings && settings.logo) store.set(pk("settings", id), normalizeSettings(Object.assign({}, settings, {logo: null})));
  state.profiles.push({id, nom: prof.nom, prenom: prof.prenom, tag: cap(tag || "", 20)});
  saveRegistry();
  return id;
}
function switchProfile(pid, month) {
  flushSave(); dismissUndo();
  state.pid = pid;
  state.profile = normProfile(store.get(pk("profile")) || {});
  const st = store.get(pk("settings"));
  setSettings(normalizeSettings(st));
  if (!isObj(st)) store.set(pk("settings"), state.settings);
  const r = regEntry(pid); if (r) { r.nom = state.profile.nom; r.prenom = state.profile.prenom; }
  saveRegistry();
  state.savedMonths = monthsOf(pid);
  stampVehicles(Array.from(state.savedMonths));
  const lm = store.get(pk("lastMonth"));
  state.month = "";                                             // force le rechargement du mois
  renderProfileSelect(); renderMonths();
  loadMonth(month || (isYM(lm) ? lm : nowMonth()));
}
// Données v3 (profil unique, clés « m:AAAA-MM ») : rattachées au profil indiqué
function adoptLegacy(pid) {
  store.keys().forEach(k => {
    if (!(k.startsWith("m:") && isYM(k.slice(2)))) return;
    const v = store.get(k);
    if (v == null) store.remove(k);
    else if (store.get(pk(k, pid)) == null && store.set(pk(k, pid), v)) store.remove(k);
  });
}
function initProfiles() {
  const r = store.get("profiles"), seen = new Set();
  const list = isObj(r) && Array.isArray(r.list) ? r.list : [];
  state.profiles = list.filter(p => isObj(p) && typeof p.id === "string" && /^p[a-z0-9]{4,20}$/.test(p.id) && !seen.has(p.id) && seen.add(p.id))
    .map(p => ({id: p.id, nom: cap(p.nom || "", 60), prenom: cap(p.prenom || "", 60), tag: cap(p.tag || "", 20)}));
  if (!state.profiles.length) {                                 // premier démarrage, ou migration depuis la version à profil unique
    const legacy = store.get("profile"), st = store.get("settings");
    const prof = normProfile(legacy || {});
    if (isObj(st) && emailValid(st.email)) prof.email = normEmail(st.email);   // l'e-mail passe des paramètres au profil
    state.pid = createProfile(prof, "", isObj(st) ? st : null);
    const lm = store.get("lastMonth"); if (isYM(lm)) store.set(pk("lastMonth"), lm);
  } else state.pid = regEntry(r.current) ? r.current : state.profiles[0].id;
  adoptLegacy(state.pid);
  // Réglages communs des versions précédentes (ndfik:settings) : recopiés dans chaque profil qui n'en a pas encore, puis supprimés
  const legacySt = store.get("settings");
  if (isObj(legacySt)) {
    const ns = normalizeSettings(legacySt);
    state.profiles.forEach(p => { if (store.get(pk("settings", p.id)) == null) store.set(pk("settings", p.id), ns); });
  }
  store.remove("settings"); store.remove("profile"); store.remove("lastMonth");
  saveRegistry();
}
$("#f-prof").addEventListener("change", e => { if (regEntry(e.target.value) && e.target.value !== state.pid) switchProfile(e.target.value); });
$("#btnProfNew").addEventListener("click", () => {
  const id = createProfile({}); switchProfile(id, nowMonth());
  $("#f-prenom").focus(); toast("Nouveau profil : renseignez le prénom et le nom.");
});
armButton($("#btnProfDel"), {textEl: $("#btnProfDel span"), idle: "Supprimer ce profil", armed: "Confirmer la suppression", ms: 5000,
  onArm: () => toast("« " + profName(regEntry(state.pid) || {}) + " » : profil, mois et justificatifs seront supprimés de ce navigateur. Pensez à « Sauvegarder le profil » avant. Cliquez à nouveau pour confirmer."),
  async onConfirm() {
    const pid = state.pid, name = profName(regEntry(pid) || {});
    cancelPendingSave(); dismissUndo();
    store.keys().forEach(k => { if (k.startsWith("p:" + pid + ":")) store.remove(k); });
    Array.from(unsaved.keys()).forEach(u => { if (u.startsWith(pid + "|")) unsaved.delete(u); });
    state.profiles = state.profiles.filter(p => p.id !== pid); state.pid = "";
    switchProfile(state.profiles.length ? state.profiles[0].id : createProfile({}));
    await gcFiles();
    toast("Profil « " + name + " » supprimé.");
  }});

// Justificatifs qui ne sont plus référencés par aucune ligne d'aucun profil : supprimés (au démarrage et après suppression d'un profil)
const pendingFiles = new Set();                                 // en cours d'ajout : jamais supprimés
const lineIdsOf = d => { const s = new Set(); ["trips", "expenses"].forEach(k => (d[k] || []).forEach(l => (l.att || []).forEach(id => s.add(id)))); return s; };
async function gcFiles() {
  const used = new Set(pendingFiles);
  state.profiles.forEach(p => monthsOf(p.id).forEach(m => lineIdsOf(normalizeMonth(readMonth(m, p.id))).forEach(id => used.add(id))));
  lineIdsOf(state.sheet).forEach(id => used.add(id));
  const idx = await files.index(), dead = [];
  idx.forEach((pid, id) => { if (!used.has(id)) dead.push(id); });
  if (dead.length) await files.del(dead);
  return dead.length;
}
function isReferenced(id) {                                     // dans le profil affiché (un justificatif n'appartient qu'à un profil)
  if (lineIdsOf(state.sheet).has(id)) return true;
  for (const m of state.savedMonths) if (m !== state.month && lineIdsOf(normalizeMonth(readMonth(m))).has(id)) return true;
  return false;
}

/* ========== 8 ter. Justificatifs : ajout et compression ========== */
function el(tag, attrs, text) {                                 // création d'élément sans HTML (aucune injection possible)
  const e = document.createElement(tag);
  if (attrs) Object.keys(attrs).forEach(k => e.setAttribute(k, attrs[k]));
  if (text != null) e.textContent = text;
  return e;
}
function mkCanvas(w, h, white) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  if (white) { const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); }
  return c;
}
function loadImg(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img); img.onerror = () => rej(new Error("image illisible ou format non pris en charge par ce navigateur"));
    img.src = src;
  });
}
// Réduction progressive (moitié par moitié) : meilleure netteté du texte qu'une réduction en une fois
function scaleTo(src, w0, h0, max) {
  const k = Math.min(1, max / Math.max(w0, h0)), W = Math.max(1, Math.round(w0 * k)), H = Math.max(1, Math.round(h0 * k));
  let cur = src, cw = w0, ch = h0;
  while (cw / 2 >= W * 1.2 && ch / 2 >= H * 1.2) {
    const nw = Math.round(cw / 2), nh = Math.round(ch / 2), c = mkCanvas(nw, nh, false);
    const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(cur, 0, 0, nw, nh);
    cur = c; cw = nw; ch = nh;
  }
  const out = mkCanvas(W, H, true), x = out.getContext("2d");
  x.imageSmoothingQuality = "high"; x.drawImage(cur, 0, 0, W, H);
  return out;
}
// JPEG : qualité décroissante (0,86 → 0,56), puis réduction progressive des dimensions jusqu'au plancher de lisibilité (P.min),
// enfin deux qualités plus basses au plancher. Renvoie la première version sous la cible (la meilleure qualité qui tient dans la taille visée),
// sinon la plus légère obtenue : la lisibilité prime sur la taille.
async function encodeJpeg(base, P, target) {
  const ladder = [0.86, 0.8, 0.72, 0.64, 0.56];
  let cur = base, best = null;
  const attempt = async q => {
    const data = cur.toDataURL("image/jpeg", q), bytes = dataUrlBytes(data), r = {data, w: cur.width, h: cur.height, bytes};
    if (!best || bytes < best.bytes) best = r;
    await sleep(0);                                             // laisse la page réactive
    return bytes <= target ? r : null;
  };
  for (let round = 0; round < 10; round++) {
    for (const q of ladder) { const r = await attempt(q); if (r) return r; }
    const m = Math.max(cur.width, cur.height);
    if (!(m > P.min)) break;
    cur = scaleTo(base, base.width, base.height, Math.max(P.min, Math.round(m * 0.85)));
  }
  if (isFinite(P.min)) for (const q of [0.5, 0.45]) { const r = await attempt(q); if (r) return r; }
  return best;
}
// Type réel du fichier, lu dans ses premiers octets (l'extension et le type annoncé ne sont pas fiables)
function sniff(b) {
  const at = (i, s) => s.split("").every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return "image";
  if (b[0] === 0x89 && at(1, "PNG")) return "image";
  if (at(0, "GIF8") || at(0, "BM") || (at(0, "RIFF") && at(8, "WEBP")) || at(4, "ftyp")) return "image";
  const head = String.fromCharCode.apply(null, Array.from(b.subarray(0, 1024)));
  if (head.indexOf("%PDF-") >= 0) return "pdf";
  if (/^(\ufeff|\xef\xbb\xbf)?\s*</.test(head)) return "text";        // SVG, HTML, XML : refusés
  return "image";                                               // autre format d'image éventuellement lisible par le navigateur
}
const PDFJS = new URL("../vendor/pdfjs/", import.meta.url).href;   // lecteur PDF de Mozilla, servi avec l'application (fonctionne hors ligne)
let pdfjsP = null;
function loadPdfJs() {                                          // chargé seulement au premier PDF
  if (!pdfjsP) pdfjsP = import(PDFJS + "pdf.min.mjs")
    .then(lib => { lib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.mjs"; return lib; })
    .catch(e => { pdfjsP = null; throw e; });
  return pdfjsP;
}
async function renderPdf(buf, P, target, onPage) {
  let lib;
  try { lib = await withTimeout(loadPdfJs(), 20000); }
  catch (e) { console.error(e); throw new Error("lecteur PDF indisponible dans ce navigateur"); }
  // isEvalSupported:false : ferme la voie d'exécution de code des polices (CVE-2024-4367) ; aucun script PDF n'est exécuté (seul le rendu des pages est utilisé)
  const task = lib.getDocument({data: new Uint8Array(buf), isEvalSupported: false, enableXfa: false, enableScripting: false, stopAtErrors: false,
    standardFontDataUrl: PDFJS + "standard_fonts/", wasmUrl: PDFJS + "wasm/", iccUrl: PDFJS + "iccs/"});
  let pdf;
  try { pdf = await withTimeout(task.promise, 30000); }
  catch (e) { try { task.destroy(); } catch (x) { /* déjà fermé */ } throw new Error(e && e.name === "PasswordException" ? "PDF protégé par mot de passe : retirez la protection puis réessayez" : "PDF illisible"); }
  try {
    const n = Math.min(pdf.numPages, LIM.pdfPages), pages = [];
    for (let i = 1; i <= n; i++) {
      if (onPage) onPage(i, n);
      const page = await pdf.getPage(i), v1 = page.getViewport({scale: 1});
      const vp = page.getViewport({scale: Math.min(4, P.max / Math.max(v1.width, v1.height))});
      const cv = mkCanvas(Math.max(1, Math.round(vp.width)), Math.max(1, Math.round(vp.height)), true);
      await withTimeout(page.render({canvas: cv, viewport: vp, background: "#ffffff"}).promise, 45000, "page trop complexe");
      pages.push(await encodeJpeg(cv, P, target));
      page.cleanup();
    }
    return {kind: "pdf", pages, total: pdf.numPages};
  } finally { try { await pdf.destroy(); } catch (e) { /* idem */ } }
}
async function processUpload(file, q, onPage) {
  const P = ATT_Q[normAttQ(q)], target = P.kb * 1024;
  if (!file.size) throw new Error("fichier vide");
  if (file.size > LIM.upload) throw new Error("fichier trop volumineux (" + bytesFmt(file.size) + ", " + bytesFmt(LIM.upload) + " maximum)");
  const kind = sniff(new Uint8Array(await file.slice(0, 1024).arrayBuffer()));
  if (kind === "text") throw new Error("format refusé : seuls les images et les PDF sont acceptés");
  if (kind === "pdf") return renderPdf(await file.arrayBuffer(), P, target, onPage);
  const url = URL.createObjectURL(file);
  try {
    const img = await withTimeout(loadImg(url), 30000, "délai de lecture dépassé");
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) throw new Error("image illisible");
    if (w * h > LIM.mpx) throw new Error("image trop grande (" + Math.round(w * h / 1e6) + " mégapixels, " + LIM.mpx / 1e6 + " maximum)");
    return {kind: "image", pages: [await encodeJpeg(scaleTo(img, w, h, P.max), P, target)], total: 1};
  } finally { URL.revokeObjectURL(url); }
}
// Ajoute une référence de justificatif à la ligne, même si l'utilisateur a changé de mois entre-temps
function attachRef(ctx, id) {
  if (ctx.pid === state.pid && ctx.month === state.month) {
    const a = state.sheet[ctx.list], l = a.find(x => x.id === ctx.id); if (!l) return false;
    l.att = l.att.concat(id);
    if (a[a.length - 1] === l) { const nl = blankLine(ctx.list); a.push(nl); appendRow(ctx.list, nl); }   // toujours une ligne vide en bas
    updateClip(ctx.list, l); refresh(); scheduleSave(); return true;
  }
  const d = readMonth(ctx.month, ctx.pid); if (!isObj(d) || !Array.isArray(d[ctx.list])) return false;
  const l = d[ctx.list].find(x => isObj(x) && x.id === ctx.id); if (!l) return false;
  l.att = (Array.isArray(l.att) ? l.att : []).concat(id); writeMonth(ctx.month, d, ctx.pid); return true;
}
let attBusy = 0;
async function addFiles(list, lineId, fileList) {
  const arr = Array.from(fileList || []); if (!arr.length) return;
  const ctx = {pid: state.pid, month: state.month, list, id: lineId};
  const l0 = state.sheet[list].find(x => x.id === lineId); if (!l0) return;
  const room = LIM.perLine - l0.att.length, errs = [];
  const inDlg = () => dlgAtt.open && attCtx && attCtx.id === ctx.id && attCtx.pid === ctx.pid && attCtx.month === ctx.month;
  const say = m => { if (inDlg()) $("#attProg").textContent = m; else setStatus("pending", m); };
  if (arr.length > room) errs.push((arr.length - Math.max(0, room)) + " fichier(s) ignoré(s) : " + LIM.perLine + " justificatifs maximum par ligne");
  let added = 0, trunc = 0, memOnly = false;
  attBusy++;
  for (let i = 0; i < Math.min(arr.length, Math.max(0, room)); i++) {
    const f = arr[i], nm = cap(f.name, 60), tot = Math.min(arr.length, room);
    say("Compression de « " + nm + " » (" + (i + 1) + "/" + tot + ")…");
    try {
      const r = await processUpload(f, state.settings.attQ, (p, n) => say("Conversion de « " + nm + " » : page " + p + "/" + n + "…"));
      const rec = {id: "f" + randId(11), pid: ctx.pid, name: cap(f.name, 120) || "justificatif", kind: r.kind, pages: r.pages,
                   bytes: r.pages.reduce((s, p) => s + p.bytes, 0), orig: f.size, addedAt: Date.now()};
      pendingFiles.add(rec.id);
      if (!(await files.put(rec))) memOnly = true;
      fileCache.set(rec.id, rec);
      attachRef(ctx, rec.id); pendingFiles.delete(rec.id);
      added++; if (r.total > r.pages.length) trunc++;
    } catch (e) { errs.push("« " + nm + " » : " + ((e && e.message) || "erreur")); }
  }
  attBusy--;
  const msg = [added ? added + " justificatif" + (added > 1 ? "s ajoutés" : " ajouté") : "Aucun justificatif ajouté"]
    .concat(trunc ? ["PDF limité aux " + LIM.pdfPages + " premières pages"] : [], memOnly ? ["non conservé dans ce navigateur : utilisez « Sauvegarder le profil »"] : [], errs).join(" · ");
  if (inDlg()) { $("#attProg").textContent = msg; renderAttList(); } else toast(msg);
  if (!attBusy) setStatus("ok", MSG.saved);
}

/* ---------- Dialogue des justificatifs d'une ligne ---------- */
const dlgAtt = $("#dlgAtt");
let attCtx = null, view = null;
const attLineObj = () => attCtx && attCtx.pid === state.pid && attCtx.month === state.month ? state.sheet[attCtx.list].find(x => x.id === attCtx.id) || null : null;
function lineSummary(list, l) {
  const parts = list === "trips" ? [l.date, l.client, l.objet, String(l.km).trim() ? fmtKm(num(l.km)) + " km" : ""]
                                 : [l.date, l.nature, l.desc, String(l.ttc).trim() ? fmt(num(l.ttc)) + " € TTC" : ""];
  return parts.map(s => String(s || "").trim()).filter(Boolean).join(" · ");
}
function openAtt(list, id) {
  attCtx = {list, id, pid: state.pid, month: state.month};
  const l = attLineObj(); if (!l) return;
  $("#attTitle").textContent = "Justificatifs — " + LISTS[list].noun + " " + (state.sheet[list].indexOf(l) + 1);
  $("#attLine").textContent = lineSummary(list, l) || "Ligne encore vide : le justificatif peut être joint avant la saisie.";
  $("#attProg").textContent = attBusy ? "Compression en cours…" : "";
  closeView(); renderAttList();
  if (dlgAtt.showModal) dlgAtt.showModal(); else dlgAtt.setAttribute("open", "");
}
function armInline(btn, armedText, fn) {                        // double clic de confirmation
  const idle = btn.textContent; let t = 0;
  btn.addEventListener("click", () => {
    if (!btn.classList.contains("armed")) { btn.classList.add("armed"); btn.textContent = armedText; t = setTimeout(() => { btn.classList.remove("armed"); btn.textContent = idle; }, 4000); return; }
    clearTimeout(t); fn();
  });
}
let attTok = 0;
async function renderAttList() {
  const l = attLineObj(), ul = $("#attList"); if (!l) return;
  const tok = ++attTok, ids = l.att.slice();
  const recs = await Promise.all(ids.map(getFile));
  if (tok !== attTok) return;
  ul.textContent = "";
  if (!ids.length) { ul.appendChild(el("li", {class: "empty"}, "Aucun justificatif pour cette ligne.")); return; }
  ids.forEach((id, k) => {
    const r = recs[k], li = el("li");
    if (r && Array.isArray(r.pages) && r.pages.length) {
      const th = el("button", {type: "button", class: "thumb", title: "Agrandir", "aria-label": "Agrandir " + r.name});
      const img = new Image(); img.alt = ""; img.src = r.pages[0].data; th.appendChild(img);
      th.addEventListener("click", () => openView(r, 0));
      const np = r.pages.length;
      li.append(th, el("span", {class: "nm"}, r.name),
        el("span", {class: "meta"}, (r.kind === "pdf" ? "PDF" : "Image") + " · " + np + " page" + (np > 1 ? "s" : "") + " · " + bytesFmt(r.bytes || 0) + (r.orig ? " (fichier d'origine : " + bytesFmt(r.orig) + ")" : "")));
    } else li.append(el("span", {class: "nm"}, "Justificatif introuvable"), el("span", {class: "meta"}, "Absent de ce navigateur : restaurez une sauvegarde ou retirez-le."));
    const row = el("span", {class: "row"}), del = el("button", {type: "button", class: "danger"}, "Retirer");
    armInline(del, "Confirmer le retrait", () => removeAtt(id));
    row.appendChild(del); li.appendChild(row); ul.appendChild(li);
  });
}
async function removeAtt(id) {
  const l = attLineObj(); if (!l) return;
  l.att = l.att.filter(x => x !== id);
  updateClip(attCtx.list, l); refresh(); scheduleSave();
  if (!isReferenced(id)) await files.del([id]);                 // supprimé du navigateur s'il ne sert à aucune autre ligne
  if (view && view.r.id === id) closeView();
  $("#attProg").textContent = "Justificatif retiré."; renderAttList();
}
function openView(r, k) { view = {r, k}; showView(); }
function showView() {
  const {r, k} = view;
  $("#attView").hidden = false; $("#attViewName").textContent = r.name; $("#attViewImg").src = r.pages[k].data;
  $("#attViewPage").textContent = "Page " + (k + 1) + " / " + r.pages.length;
  $("#attViewPrev").disabled = k <= 0; $("#attViewNext").disabled = k >= r.pages.length - 1;
  $("#attView").scrollIntoView({block: "nearest"});
}
function closeView() { view = null; $("#attView").hidden = true; $("#attViewImg").removeAttribute("src"); }
$("#attViewPrev").addEventListener("click", () => { if (view && view.k > 0) { view.k--; showView(); } });
$("#attViewNext").addEventListener("click", () => { if (view && view.k < view.r.pages.length - 1) { view.k++; showView(); } });
$("#attViewClose").addEventListener("click", closeView);
$("#attPick").addEventListener("click", () => $("#attFile").click());
$("#attFile").addEventListener("change", e => { const fl = Array.from(e.target.files || []); e.target.value = ""; if (attCtx) addFiles(attCtx.list, attCtx.id, fl); });
const closeAtt = () => { if (dlgAtt.close) dlgAtt.close(); else dlgAtt.removeAttribute("open"); };
$("#attClose").addEventListener("click", closeAtt);
$("#attDone").addEventListener("click", closeAtt);
dlgAtt.addEventListener("close", () => {
  closeView();
  const b = attCtx && document.querySelector(`[data-att="${CSS.escape(attCtx.id)}"]`); if (b) b.focus();
});
$("#attDrop").addEventListener("dragenter", () => $("#attDrop").classList.add("over"));
$("#attDrop").addEventListener("dragleave", e => { if (!$("#attDrop").contains(e.relatedTarget)) $("#attDrop").classList.remove("over"); });
$("#attDrop").addEventListener("drop", e => {
  $("#attDrop").classList.remove("over");
  if (!hasFiles(e) || !attCtx) return;
  e.preventDefault(); e.stopPropagation(); markDrop(null);
  addFiles(attCtx.list, attCtx.id, e.dataTransfer.files);
});

/* ========== 8 quater. Restauration sécurisée ==========
 * Une sauvegarde peut avoir été modifiée ou fabriquée. Règles appliquées :
 *  - taille du fichier bornée, JSON lu par JSON.parse (jamais évalué), champs connus seulement, longueurs et nombres bornés ;
 *  - seuls les justificatifs référencés par une ligne sont lus ; chacun doit être une image JPEG en « data:image/jpeg;base64 »
 *    (aucun PDF, SVG ou HTML n'est accepté), dont les octets sont contrôlés (signature, fin de fichier, dimensions lues dans
 *    l'en-tête avant tout décodage, pour écarter les « bombes » de décompression) ;
 *  - chaque image est ensuite décodée par le navigateur puis réencodée sur un canevas : ce qui est conservé est un JPEG neuf,
 *    sans métadonnées ni données cachées ; le logo suit le même chemin (PNG ou JPEG) ;
 *  - les noms de fichiers et textes ne sont affichés que par textContent ou échappés : rien n'est interprété comme du HTML ;
 *  - les justificatifs restaurés reçoivent de nouveaux identifiants : un fichier ne peut pas en écraser un autre.
 */
const JPEG_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
const DATA_RE = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/;
function jpegSize(b) {                                          // dimensions lues dans le segment SOF, sans décoder l'image
  if (b.length < 4 || b[0] !== 0xFF || b[1] !== 0xD8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xFF) return null;
    const mk = b[i + 1];
    if (mk === 0xFF) { i++; continue; }
    if ((mk >= 0xD0 && mk <= 0xD7) || mk === 0x01) { i += 2; continue; }
    if (mk === 0xD9 || mk === 0xDA) return null;               // fin ou données d'image avant l'en-tête : invalide
    const len = (b[i + 2] << 8) | b[i + 3]; if (len < 2) return null;
    if (mk >= 0xC0 && mk <= 0xCF && mk !== 0xC4 && mk !== 0xC8 && mk !== 0xCC) return {h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8]};
    i += 2 + len;
  }
  return null;
}
function pngSize(b) {
  const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
  if (b.length < 33 || !sig.every((x, i) => b[i] === x) || String.fromCharCode(b[12], b[13], b[14], b[15]) !== "IHDR") return null;
  const u32 = i => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  return {w: u32(16), h: u32(20)};
}
async function sanitizeImage(data, types, maxDim) {
  if (typeof data !== "string" || data.length > Math.ceil(LIM.restorePage * 4 / 3) + 40) return null;
  const m = DATA_RE.exec(data); if (!m || types.indexOf(m[1]) < 0) return null;
  let bin; try { bin = atob(m[2]); } catch (e) { return null; }
  const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  let dim;
  if (m[1] === "jpeg") { if (b[b.length - 2] !== 0xFF || b[b.length - 1] !== 0xD9) return null; dim = jpegSize(b); }   // rien après la fin d'image
  else dim = pngSize(b);
  if (!dim || !dim.w || !dim.h || dim.w > maxDim || dim.h > maxDim) return null;
  const url = URL.createObjectURL(new Blob([b], {type: "image/" + m[1]}));
  try {
    const img = await withTimeout(loadImg(url), 15000);
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!((w === dim.w && h === dim.h) || (w === dim.h && h === dim.w))) return null;   // l'en-tête doit dire vrai (rotation EXIF tolérée)
    const cv = mkCanvas(w, h, m[1] === "jpeg"); cv.getContext("2d").drawImage(img, 0, 0);
    if (m[1] === "png") { const d = cv.toDataURL("image/png"); return {data: d, w, h, bytes: dataUrlBytes(d), fmt: "PNG"}; }
    return Object.assign(await encodeJpeg(cv, {min: Infinity}, b.length * 1.15), {fmt: "JPEG"});
  } catch (e) { return null; }
  finally { URL.revokeObjectURL(url); }
}
async function sanitizeFileRec(r) {                             // un justificatif dont une page est invalide est entièrement écarté
  if (!isObj(r) || !Array.isArray(r.pages) || !r.pages.length || r.pages.length > 40) return null;
  const pages = [];
  for (const p of r.pages) {
    const c = isObj(p) ? await sanitizeImage(p.data, ["jpeg"], LIM.restoreDim) : null;
    if (!c) return null;
    pages.push({data: c.data, w: c.w, h: c.h, bytes: c.bytes});
  }
  return {name: cap(r.name || "", 120) || "justificatif", kind: r.kind === "pdf" ? "pdf" : "image", pages,
          bytes: pages.reduce((s, p) => s + p.bytes, 0), orig: 0, addedAt: Number.isFinite(+r.addedAt) ? +r.addedAt : Date.now()};
}
function askConflict(matches, prof) {                           // « Fusionner », « Dupliquer » ou annuler
  return new Promise(res => {
    const d = $("#dlgConf"), sel = $("#confTarget");
    $("#confMsg").textContent = "La sauvegarde concerne « " + profName(prof) + " », profil déjà présent dans ce navigateur. Que voulez-vous faire ?";
    sel.innerHTML = matches.map(p => `<option value="${esc(p.id)}">${esc(profName(p))}</option>`).join("");
    sel.value = matches.some(p => p.id === state.pid) ? state.pid : matches[0].id;
    $("#confTargetW").hidden = matches.length < 2;
    d.returnValue = "";
    d.addEventListener("close", () => { const v = d.returnValue; res(v === "merge" ? {mode: "merge", target: sel.value} : v === "dup" ? {mode: "dup"} : null); }, {once: true});
    d.showModal();
  });
}
const sameLine = (list, a, b) => LISTS[list].fields.every(f => String(a[f.k] || "").trim() === String(b[f.k] || "").trim());
async function restoreBackup(f) {
  if (f.size > LIM.restoreFile) { toast("Sauvegarde trop volumineuse (" + bytesFmt(f.size) + ", " + bytesFmt(LIM.restoreFile) + " maximum)."); return; }
  let all = null;
  try { all = JSON.parse(await f.text()); } catch (e) { /* fichier illisible */ }
  if (!isObj(all) || all.app !== "ndf-ik" || !isObj(all.months)) { toast(MSG.badBackup); return; }
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const prof = normProfile(all.profile);
  if (!prof.email && isObj(all.settings) && typeof all.settings.email === "string" && emailValid(all.settings.email)) prof.email = normEmail(all.settings.email);   // sauvegardes version 4
  // 1. Mois (normalisés : seuls les champs connus sont repris)
  const months = new Map();
  Object.keys(all.months).filter(m => isYM(m) && isObj(all.months[m])).sort().slice(-LIM.restoreMonths).forEach(m => {
    const raw = all.months[m], s = normalizeMonth(raw);
    if (hasLines(s)) months.set(m, {v: 3, trips: s.trips, expenses: s.expenses, nbMois: s.nbMois, vehicle: normVehicle(raw.vehicle), updatedAt: Number.isFinite(+raw.updatedAt) ? +raw.updatedAt : Date.now()});
  });
  // 2. Justificatifs référencés : contrôlés puis réencodés
  const src = isObj(all.files) ? all.files : {}, ids = new Set(), clean = new Map();
  months.forEach(d => lineIdsOf(d).forEach(id => ids.add(id)));
  const idList = Array.from(ids).slice(0, LIM.restoreFiles);
  let rejected = ids.size - idList.length, k = 0;
  for (const id of idList) {
    if (k++ % 4 === 0) toast("Vérification des justificatifs : " + k + " / " + idList.length + "…");
    const c = own(src, id) ? await sanitizeFileRec(src[id]) : null;
    if (c) clean.set(id, c); else rejected++;
  }
  months.forEach(d => ["trips", "expenses"].forEach(t => d[t].forEach(l => { l.att = l.att.filter(id => clean.has(id)); })));
  // 3. Réglages du profil sauvegardé (le logo est contrôlé puis réencodé ; les barèmes éventuels sont ignorés : seuls les barèmes publics s'appliquent)
  const S = isObj(all.settings) ? all.settings : null;
  const inSet = normalizeSettings(S ? Object.assign({}, S, {logo: null}) : null);
  let logoBad = false, barIgnored = false;
  if (S && S.logo) {
    const L = isObj(S.logo) ? await sanitizeImage(S.logo.data, ["png", "jpeg"], 2000) : null;
    if (L) inSet.logo = {data: L.data, w: L.w, h: L.h, fmt: L.fmt}; else logoBad = true;
  }
  if (S && Array.isArray(S.baremes)) barIgnored = S.baremes.some(b => {
    if (!isObj(b) || !isObj(b.rows)) return false;
    const pub = state.baremes.find(x => x.start === b.start);
    return !pub || JSON.stringify(pub.rows) !== JSON.stringify(b.rows) || (b.evBonus != null && +b.evBonus !== pub.evBonus);
  });
  // 4. Profil déjà présent ? Fusionner ou dupliquer
  const matches = state.profiles.filter(p => idKey(p) === idKey(prof));
  let mode = "new", target = null;
  if (matches.length) {
    const ans = await askConflict(matches, prof);
    if (!ans || !regEntry(ans.target || matches[0].id)) { toast("Restauration annulée : aucune donnée modifiée."); return; }
    mode = ans.mode; target = ans.target;
  }
  // 6. Profil cible et justificatifs (nouveaux identifiants, sauf fichier déjà présent dans le même profil)
  const remap = new Map(), idx = await files.index();
  let pid;
  if (mode === "merge") {
    pid = target;
    const cur = normProfile(store.get(pk("profile", pid)) || {});
    ["societe", "modele", "email"].forEach(key => { if (!cur[key] && prof[key]) cur[key] = prof[key]; });
    cur.updatedAt = Date.now(); store.set(pk("profile", pid), cur);
    // Réglages : natures absentes ajoutées ; couleur et logo repris seulement si le profil a encore ceux par défaut
    const st = normalizeSettings(store.get(pk("settings", pid)));
    inSet.natures.forEach(n => { if (!st.natures.some(x => x.toLowerCase() === n.toLowerCase())) st.natures.push(n); });
    st.natures = frSort(st.natures);
    if (st.color === DEFAULT_COLOR && inSet.color !== DEFAULT_COLOR) st.color = inSet.color;
    if (!st.logo && inSet.logo) st.logo = inSet.logo;
    if (!store.set(pk("settings", pid), st) && st.logo) { st.logo = null; store.set(pk("settings", pid), st); logoBad = true; }
    clean.forEach((rec, id) => remap.set(id, idx.get(id) === pid ? null : "f" + randId(11)));
  } else {
    let tag = "";
    if (mode === "dup") { tag = "copie"; let n = 2; while (state.profiles.some(p => idKey(p) === idKey(prof) && p.tag === tag)) tag = "copie " + n++; }
    pid = createProfile(prof, tag, inSet);
    if (inSet.logo && !(store.get(pk("settings", pid)) || {}).logo) logoBad = true;   // logo trop lourd pour le stockage
    clean.forEach((rec, id) => remap.set(id, "f" + randId(11)));
  }
  let stored = 0, memOnly = false;
  for (const [id, rec] of clean) {
    const nid = remap.get(id); if (nid === null) continue;
    if (!(await files.put(Object.assign({id: nid, pid}, rec)))) memOnly = true;
    stored++;
  }
  const mapId = id => remap.get(id) || id;
  months.forEach(d => ["trips", "expenses"].forEach(t => d[t].forEach(l => { l.att = l.att.map(mapId); })));
  // 7. Mois : écriture (fusion ligne à ligne si le mois existe déjà). Bloc synchrone : aucune saisie ne peut s'intercaler.
  flushSave();
  let nMonths = 0, nAdded = 0;
  months.forEach((d, m) => {
    const ex = mode === "merge" ? readMonth(m, pid) : null, loc = isObj(ex) ? normalizeMonth(ex) : null;
    if (loc && hasLines(loc)) {
      ["trips", "expenses"].forEach(t => d[t].forEach(l => {
        const o = loc[t].find(x => x.id === l.id) || loc[t].find(x => sameLine(t, x, l));
        if (o) o.att = Array.from(new Set(o.att.concat(l.att))).slice(0, LIM.perLine);
        else { loc[t].push(l); nAdded++; }
      }));
      writeMonth(m, {v: 3, trips: filled("trips", loc.trips), expenses: filled("expenses", loc.expenses), nbMois: loc.nbMois, vehicle: normVehicle(ex.vehicle) || d.vehicle, updatedAt: Date.now()}, pid);
    } else { writeMonth(m, d, pid); nAdded += d.trips.length + d.expenses.length; }
    nMonths++;
  });
  // Profil vierge affiché jusque-là (outil neuf) : retiré, il ne contenait rien
  const P0 = state.profile, blank = mode !== "merge" && !P0.nom.trim() && !P0.prenom.trim() && !P0.societe.trim() && !P0.email
    && !hasLines(state.sheet) && !Array.from(monthsOf(state.pid)).some(m => hasLines(normalizeMonth(readMonth(m)))) ? state.pid : null;
  const lastM = Array.from(months.keys()).sort().pop();         // ouvre le dernier mois restauré (ou le mois affiché en cas de fusion)
  switchProfile(pid, mode === "merge" && pid === state.pid ? state.month : lastM);
  if (blank && blank !== pid) {
    store.keys().forEach(key => { if (key.startsWith("p:" + blank + ":")) store.remove(key); });
    state.profiles = state.profiles.filter(p => p.id !== blank); saveRegistry(); renderProfileSelect();
  }
  const s = n => n > 1 ? "s" : "";
  toast([(mode === "merge" ? "Fusion terminée" : mode === "dup" ? "Profil dupliqué" : "Profil restauré") + " : " + nMonths + " mois, " + nAdded + " ligne" + s(nAdded) + " ajoutée" + s(nAdded) + ", " + stored + " justificatif" + s(stored)]
    .concat(rejected ? [rejected + " justificatif" + s(rejected) + " absent" + s(rejected) + " ou invalide" + s(rejected) + " écarté" + s(rejected)] : [],
            logoBad ? ["logo de la sauvegarde écarté"] : [], barIgnored ? ["barèmes personnalisés de la sauvegarde ignorés (barèmes publics appliqués)"] : [],
            memOnly ? ["justificatifs non conservés dans ce navigateur"] : []).join(" · "));
}

/* ========== 9. Paramètres ==========
 * Couleur, logo, natures, e-mail et compression : propres au profil affiché (données client).
 * Barèmes : publics (data/baremes.json), affichés en consultation seule.
 */
const dlg = $("#dlgSettings");
let draft = null, bi = 0;
function showErr(m) { const e = $("#setErr"); e.hidden = !m; e.textContent = m || ""; }
function renderBarNav() {
  const L = state.baremes;
  $("#barSel").innerHTML = L.map((b, i) => `<option value="${i}"${i === bi ? " selected" : ""}>${isoFr(b.start)} · ${esc(b.label)}</option>`).join("");
  $("#barPrev").disabled = bi <= 0; $("#barNext").disabled = bi >= L.length - 1;
}
const BAR_COLS = ["T1 taux", "T2 taux", "T2 forfait (€)", "T3 taux"];
function renderBarAll() {
  const b = state.baremes[bi]; if (!b) { $("#barEdit").innerHTML = ""; $("#barPeriod").textContent = MSG.noBar; return; }
  renderBarNav();
  const end = endOf(b, state.baremes);
  $("#barPeriod").textContent = "Valable du " + isoFr(b.start) + (end ? " au " + isoFr(end) : " (barème le plus récent, sans date de fin)") + ".";
  let fam = "";
  $("#barEdit").innerHTML = `<thead><tr><th>Véhicule</th><th>Tranche 1<br>taux</th><th>Tranche 2<br>taux</th><th>Tranche 2<br>forfait (€)</th><th>Tranche 3<br>taux</th></tr></thead><tbody>` +
    VEHICLES.map(v => {
      let h = "";
      if (v.f !== fam) { fam = v.f; const t = trLabels(fam); h = `<tr class="grp"><td colspan="5">${FAMILIES[fam].l} · ${t[1]} / ${t[2]} / ${t[3]}</td></tr>`; }
      return h + `<tr><td>${v.s}</td>${b.rows[v.k].map((x, j) => `<td data-label="${BAR_COLS[j]}">${j === 2 ? fmtInt(x) : dec(x)}</td>`).join("")}</tr>`;
    }).join("") + `</tbody>`;
  const ex = rateRow(true, "a4", b);
  $("#evNote").textContent = `Véhicule 100 % électrique : barème ci-dessus majoré de ${dec(b.evBonus)} % (taux arrondis au millième, forfait à l'euro). Exemple auto 4 CV : ${dec(ex[0])} · ${dec(ex[1])} + ${ex[2]} € · ${dec(ex[3])} €/km.`;
  const src = $("#barSrc"); src.textContent = b.note ? b.note + " " : "";
  b.sources.forEach((x, i) => { src.appendChild(document.createTextNode(i ? " · " : "Sources : ")); src.appendChild(el("a", {href: x.url, target: "_blank", rel: "noopener noreferrer"}, x.label)); });
}
function renderLogo() {
  const L = draft.logo, box = $("#logoPrev");
  box.textContent = "";
  if (L && L.data) { const img = new Image(); img.alt = "Logo"; img.src = L.data; box.appendChild(img); }
  else box.appendChild(el("span", null, "Aucun logo"));
  $("#logoDel").hidden = !(L && L.data);
}
function syncColor(c) { $("#s-color").value = c; $("#s-colorhex").value = c; $("#s-colorhex").classList.remove("bad"); }
function natureUsage() {                                        // nombre de dépenses par nature, tous les mois du profil affiché
  const counts = new Map(), add = lines => lines.forEach(l => { if (l.nature) counts.set(l.nature, (counts.get(l.nature) || 0) + 1); });
  monthsOf(state.pid).forEach(m => { if (m !== state.month) add(normalizeMonth(readMonth(m)).expenses); });
  add(state.sheet.expenses);
  return counts;
}
async function renderUsage() {
  const n = (await files.index()).size;
  let txt = n + " justificatif" + (n > 1 ? "s" : "") + " enregistré" + (n > 1 ? "s" : "") + " dans ce navigateur (tous profils)";
  try { if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); if (e && e.usage != null) txt += " ; espace utilisé par l'outil : " + bytesFmt(e.usage); } } catch (e) { /* non disponible */ }
  $("#attUsage").textContent = txt + (files.db ? "." : ". Stockage IndexedDB indisponible : justificatifs conservés jusqu'à la fermeture de la page seulement.");
}
function renderNatList() {
  const use = natureUsage();
  $("#natList").innerHTML = draft.natures.map((n, i) => {
    const u = use.get(n) || 0, s = u > 1 ? "s" : "";
    const count = u ? ` <small title="Utilisée dans ${u} dépense${s} enregistrée${s}">(${u})</small>` : "";
    return `<li>${esc(n)}${count}<button type="button" class="icon" data-natdel="${i}" title="Retirer « ${esc(n)} » de la liste" aria-label="Retirer ${esc(n)}">${ICON.trash}</button></li>`;
  }).join("") || '<li class="empty">Liste vide : ajoutez au moins une nature.</li>';
}
async function renderAppInfo() {
  let persisted = null;
  try { if (navigator.storage && navigator.storage.persisted) persisted = await navigator.storage.persisted(); } catch (e) { /* non disponible */ }
  $("#appInfo").textContent = "Version " + VERSION + (installedMode() ? " · application installée" : "") +
    (persisted === true ? " · stockage persistant accordé (le navigateur ne l'effacera pas de lui-même)" : persisted === false ? " · stockage non persistant : le navigateur peut l'effacer s'il manque de place, sauvegardez régulièrement" : "") + ".";
  $("#btnInstall2").hidden = !installEvt;
}
$("#btnSettings").addEventListener("click", () => {
  flushSave();
  draft = clone(state.settings);
  bi = Math.max(0, state.baremes.indexOf(baremeFor(state.month).b));
  $("#natNew").value = ""; $("#s-email").value = state.profile.email || ""; $("#s-email").classList.remove("bad"); showErr("");
  $("#dlgProf").textContent = "Profil « " + profName(regEntry(state.pid) || state.profile) + " »";
  $("#s-attq").innerHTML = Object.keys(ATT_Q).map(k => `<option value="${k}"${k === draft.attQ ? " selected" : ""}>${esc(ATT_Q[k].l)}</option>`).join("");
  renderUsage(); renderAppInfo();
  syncColor(draft.color); renderLogo(); renderNatList(); renderBarAll();
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", "");
});
const closeDlg = () => { if (dlg.close) dlg.close(); else dlg.removeAttribute("open"); };
$("#dlgClose").addEventListener("click", closeDlg);
$("#dlgCancel").addEventListener("click", closeDlg);

// ⓘ Nous contacter : bulle au survol (souris), au focus (clavier) ou au toucher (mobile)
(function initInfo() {
  const info = $("#infoBtn"), mail = $("#infoMail");
  $("#infoText").textContent = APP.contact.text;
  mail.textContent = APP.contact.email; mail.href = "mailto:" + APP.contact.email;
  info.addEventListener("click", e => { if (e.target.closest("a")) return; const open = !info.classList.contains("open"); info.classList.toggle("open", open); if (!open) info.blur(); });
  info.addEventListener("keydown", e => { if (e.key === "Escape") { info.classList.remove("open"); info.blur(); e.stopPropagation(); } });
  document.addEventListener("click", e => { if (!info.contains(e.target)) { info.classList.remove("open"); if (info.contains(document.activeElement)) document.activeElement.blur(); } });
  dlg.addEventListener("close", () => info.classList.remove("open"));
})();

// Couleur et logo
$("#s-color").addEventListener("input", e => { draft.color = e.target.value; $("#s-colorhex").value = e.target.value; $("#s-colorhex").classList.remove("bad"); });
$("#s-colorhex").addEventListener("input", e => {
  let v = e.target.value.trim(); if (v && v[0] !== "#") v = "#" + v;
  const ok = isHex(v); e.target.classList.toggle("bad", !ok);
  if (ok) { draft.color = v.toLowerCase(); $("#s-color").value = draft.color; }
});
$("#colorReset").addEventListener("click", () => { draft.color = DEFAULT_COLOR; syncColor(DEFAULT_COLOR); });
$("#logoPick").addEventListener("click", () => $("#logoFile").click());
$("#logoDel").addEventListener("click", () => { draft.logo = null; renderLogo(); });
$("#logoFile").addEventListener("change", e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(f.type)) { showErr("Format non pris en charge : choisissez une image PNG, JPG, WebP ou SVG."); return; }
  const url = URL.createObjectURL(f), img = new Image();
  const done = () => URL.revokeObjectURL(url);
  img.onerror = () => { done(); showErr("Impossible de lire cette image."); };
  img.onload = () => {                                          // réduit à 900 × 360 px maximum, réencodé en PNG ou JPEG
    let w = img.naturalWidth || 600, h = img.naturalHeight || 240; const k = Math.min(1, 900 / w, 360 / h);
    w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
    const cv = mkCanvas(w, h, false), cx = cv.getContext("2d"), jpg = f.type === "image/jpeg";
    if (jpg) { cx.fillStyle = "#fff"; cx.fillRect(0, 0, w, h); }
    cx.drawImage(img, 0, 0, w, h); done();
    draft.logo = {data: cv.toDataURL(jpg ? "image/jpeg" : "image/png", 0.92), w, h, fmt: jpg ? "JPEG" : "PNG"};
    showErr(""); renderLogo();
  };
  img.src = url;
});

// Natures
$("#natList").addEventListener("click", e => { const b = e.target.closest("[data-natdel]"); if (!b) return; draft.natures.splice(+b.dataset.natdel, 1); renderNatList(); });
function addNature() {
  const v = $("#natNew").value.trim().replace(/\s+/g, " "); if (!v) return true;
  if (draft.natures.some(n => n.toLowerCase() === v.toLowerCase())) { showErr("« " + v + " » existe déjà dans la liste."); return false; }
  draft.natures = frSort(draft.natures.concat(cap(v, 40))); $("#natNew").value = ""; showErr(""); renderNatList(); $("#natNew").focus();
  return true;
}
$("#natAdd").addEventListener("click", addNature);
$("#natNew").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); addNature(); } });

// Barèmes : consultation
const goBar = i => { bi = Math.min(Math.max(0, i), state.baremes.length - 1); renderBarAll(); };
$("#barPrev").addEventListener("click", () => goBar(bi - 1));
$("#barNext").addEventListener("click", () => goBar(bi + 1));
$("#barSel").addEventListener("change", e => goBar(+e.target.value));

// Enregistrer (réglages du profil affiché)
function afterSettingsChange() { renderList("expenses"); syncHeader(); refresh(true); }
$("#formSettings").addEventListener("submit", e => {
  e.preventDefault();
  if ($("#s-colorhex").classList.contains("bad")) { showErr("Code couleur invalide : format attendu #RRGGBB, par exemple #1f6b52."); return; }
  if ($("#natNew").value.trim() && !addNature()) return;
  if (!emailValid($("#s-email").value)) { $("#s-email").classList.add("bad"); showErr("Adresse mail invalide : format attendu nom@domaine.fr (plusieurs adresses séparées par une virgule)."); $("#s-email").focus(); return; }
  if (!draft.natures.length) { showErr("La liste des natures doit contenir au moins un élément."); return; }
  draft.attQ = normAttQ($("#s-attq").value);
  const em = normEmail($("#s-email").value);
  if (em !== state.profile.email) { state.profile.email = em; saveProfile(); }
  setSettings(normalizeSettings(draft));
  if (!store.set(pk("settings"), state.settings)) {
    if (state.settings.logo) {                                  // quota dépassé : on enregistre le reste, sans le logo
      state.settings.logo = null; draft.logo = null; renderLogo();
      if (!store.set(pk("settings"), state.settings)) setStatus("err", MSG.storageKo);
      afterSettingsChange();
      showErr("Le logo est trop lourd pour être conservé dans le navigateur : choisissez une image plus légère.");
      return;
    }
    setStatus("err", MSG.storageKo);
    closeDlg(); afterSettingsChange(); toast("Paramètres appliqués mais non conservés : utilisez « Sauvegarder le profil »");
    return;
  }
  closeDlg(); afterSettingsChange(); toast("Paramètres du profil enregistrés");
});

/* ========== 10. PDF ========== */
const PDF_LIBS = ["vendor/jspdf.umd.min.js", "vendor/jspdf.plugin.autotable.min.js"];   // servis avec l'application (hors ligne)
let pdfLibLoading = null;
const pdfLibReady = () => !!(window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API.autoTable);
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script"); s.src = src; s.async = false;   // téléchargés en parallèle, exécutés dans l'ordre
    s.onload = resolve; s.onerror = () => { s.remove(); reject(new Error(src)); };
    document.head.appendChild(s);
  });
}
function loadPdfLib() {                                         // chargé en arrière-plan après l'affichage
  if (pdfLibReady()) return Promise.resolve();
  if (!pdfLibLoading) pdfLibLoading = Promise.all(PDF_LIBS.map(loadScript))
    .then(() => { if (!pdfLibReady()) throw new Error("jsPDF"); })
    .catch(err => { pdfLibLoading = null; throw err; });            // nouvel essai au clic suivant
  return pdfLibLoading;
}
// Justificatifs du mois, dans l'ordre d'impression (trajets par date, puis dépenses par nature et par date) : J1, J2…
const byDate = (a, b) => dateKey(a.date).localeCompare(dateKey(b.date));
async function collectAtt(R) {
  const items = [], byLine = new Map(); let missing = 0;
  const order = R.trips.slice().sort(byDate).map(l => ["trips", l]);
  R.groups.forEach(g => R.exps.filter(l => (l.nature || "") === g).sort(byDate).forEach(l => order.push(["expenses", l])));
  for (const [list, l] of order) for (const id of l.att || []) {
    const r = await getFile(id);
    const pages = r && Array.isArray(r.pages) ? r.pages.filter(p => isObj(p) && JPEG_RE.test(p.data) && p.w > 0 && p.h > 0) : [];   // revérifié avant jsPDF
    if (!pages.length) { missing++; continue; }
    const ref = "J" + (items.length + 1);
    items.push({ref, list, l, name: r.name, pages});
    if (!byLine.has(l.id)) byLine.set(l.id, []);
    byLine.get(l.id).push(ref);
  }
  return {items, byLine, missing};
}
function buildPdf(R, A) {
  const {jsPDF} = window.jspdf, {profile, settings} = state;
  const doc = new jsPDF({orientation: "portrait", unit: "mm", format: "a4"});
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 14;
  const PJ = A.items.length > 0, pj = l => (A.byLine.get(l.id) || []).join(", ");
  const WHITE = [255, 255, 255], GREEN = hexRgb(settings.color);
  const LIGHT = mix(GREEN, WHITE, 0.88), PALE = mix(GREEN, WHITE, 0.94), TOTF = mix(GREEN, WHITE, 0.8), HEADTXT = lum(GREEN) > 0.4 ? 20 : 255;
  const logo = settings.logo;
  if (logo && logo.data) {                                       // cadre de 45 × 18 mm en haut à droite
    try { const k = Math.min(45 / logo.w, 18 / logo.h), w = logo.w * k, h = logo.h * k; doc.addImage(logo.data, logo.fmt || "PNG", W - M - w, 7 + (18 - h) / 2, w, h); }
    catch (e) { /* logo illisible : PDF sans logo */ }
  }
  const pdfTr = trLabels(R.V.f, true)[R.tr], taux = dec(R.taux);
  // En-tête
  doc.setFont("helvetica", "bold"); doc.setFontSize(12); doc.setTextColor(...GREEN);
  doc.text(profile.societe ? profile.societe.toUpperCase() : "Société : ____________________", M, 14); doc.setTextColor(0);
  const [hy, hm] = state.month.split("-").map(Number);
  doc.setFontSize(16); doc.text("Note de frais – " + new Date(hy, hm, 0).getDate() + " " + capitalize(MOIS[hm - 1]) + " " + hy, M, 22);   // dernier jour du mois (date comptable)
  doc.setFont("helvetica", "normal"); doc.setFontSize(9);
  doc.text("Nom et prénom : " + ([profile.nom.toUpperCase(), profile.prenom].filter(Boolean).join(" ") || "—"), M, 29);
  doc.text("Véhicule : " + (profile.modele || "—") + " · " + R.V.l.replace("≤", "jusqu'à") + (profile.ev ? " · 100 % électrique" : ""), M, 34);
  doc.text("Barème IK : " + pdfTr + " / an · " + taux + " €/km", W - M, 29, {align: "right"});
  doc.text("Édité le " + new Date().toLocaleDateString("fr-FR"), W - M, 34, {align: "right"});
  let y = 42;
  const title = t => {
    if (y > H - 40) { doc.addPage(); y = 18; }
    doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.setTextColor(...GREEN); doc.text(t, M, y);
    doc.setTextColor(0); doc.setFont("helvetica", "normal"); y += 3;
  };
  const base = {theme: "grid", margin: {left: M, right: M},
    styles: {font: "helvetica", fontSize: 8, cellPadding: 1.6, lineColor: [190, 200, 195], lineWidth: .15, overflow: "linebreak"},
    headStyles: {fillColor: GREEN, textColor: HEADTXT, fontStyle: "bold"}, footStyles: {fillColor: LIGHT, textColor: 20, fontStyle: "bold"}};
  const alignFoot = from => d => { if (d.section === "foot" && d.column.index >= from) d.cell.styles.halign = "right"; };
  const right = t => ({content: t, styles: {halign: "right"}});
  const bold = t => ({content: t, styles: {fontStyle: "bold"}});
  const pjCol = PJ ? {cellWidth: 16, halign: "center", fontSize: 7} : null;

  // 1. Indemnités kilométriques
  title("1. Indemnités kilométriques");
  const trips = R.trips.slice().sort(byDate);
  doc.autoTable(Object.assign({}, base, {startY: y,
    head: [["Date", "Client (lieu)", "Objet de la dépense", right("Km")].concat(PJ ? [{content: "PJ", styles: {halign: "center"}}] : [])],
    body: trips.length ? trips.map(l => [l.date, l.client, l.objet, fmtKm(num(l.km))].concat(PJ ? [pj(l)] : [])) : [[{content: "Aucun trajet ce mois-ci", colSpan: PJ ? 5 : 4, styles: {textColor: 120}}]],
    foot: [[{content: "Total kilomètres", colSpan: 3}, fmtKm(R.km)].concat(PJ ? [""] : [])],
    columnStyles: Object.assign({0: {cellWidth: 22}, 3: {cellWidth: 22, halign: "right"}}, PJ ? {4: pjCol} : {}), showFoot: "lastPage", didParseCell: alignFoot(3)}));
  const ikRows = [[fmtKm(R.km) + " km × " + taux + " €/km", eur(R.ik)]];
  if (R.tr === 2) ikRows.push(["Forfait " + pdfTr + " : " + fmt(R.forfaitAnnuel) + " € / 12 × " + R.nbMois + " mois", eur(R.forfait)]);
  doc.autoTable(Object.assign({}, base, {theme: "plain", startY: doc.lastAutoTable.finalY + 1, body: ikRows, foot: [["Total indemnités kilométriques", eur(R.ik + R.forfait)]],
    tableWidth: 120, margin: {left: W - M - 120}, columnStyles: {1: {halign: "right", cellWidth: 32}}, didParseCell: alignFoot(1)}));
  y = doc.lastAutoTable.finalY + 9;

  // 2. Autres dépenses par nature, puis par date
  title("2. Autres dépenses par nature");
  const body = [];
  const nc = PJ ? 6 : 5;
  R.groups.forEach(n => {
    body.push([{content: n || "Nature non renseignée", colSpan: nc, styles: {fontStyle: "bold", fillColor: PALE}}]);
    R.exps.filter(l => (l.nature || "") === n).sort(byDate).forEach(l => { const t = num(l.ttc), v = num(l.tva); body.push([l.date, l.desc, fmt(t), fmt(v), fmt(t - v)].concat(PJ ? [pj(l)] : [])); });
    const g = R.byNat.get(n);
    body.push([{content: "Sous-total " + (n || "non renseignée"), colSpan: 2, styles: {fontStyle: "bold", halign: "right"}}, bold(fmt(g.ttc)), bold(fmt(g.tva)), bold(fmt(g.ht))].concat(PJ ? [""] : []));
  });
  doc.autoTable(Object.assign({}, base, {startY: y,
    head: [["Date", "Description, invitation", right("TTC"), right("Dont TVA"), right("HT")].concat(PJ ? [{content: "PJ", styles: {halign: "center"}}] : [])],
    body: body.length ? body : [[{content: "Aucune autre dépense ce mois-ci", colSpan: nc, styles: {textColor: 120}}]],
    columnStyles: Object.assign({0: {cellWidth: 22}, 2: {cellWidth: 24, halign: "right"}, 3: {cellWidth: 24, halign: "right"}, 4: {cellWidth: 24, halign: "right"}}, PJ ? {5: pjCol} : {})}));
  y = doc.lastAutoTable.finalY + 9;

  // 3. Récapitulatif par nature
  title("3. Récapitulatif par nature");
  doc.autoTable(Object.assign({}, base, {startY: y,
    head: [["Nature", right("HT"), right("TVA"), right("TTC")]],
    body: R.groups.length ? R.groups.map(n => { const g = R.byNat.get(n); return [n || "Nature non renseignée", fmt(g.ht), fmt(g.tva), fmt(g.ttc)]; }) : [[{content: "Aucune autre dépense", colSpan: 4, styles: {textColor: 120}}]],
    foot: [["Total autres dépenses", fmt(R.ht), fmt(R.tva), fmt(R.ttc)]],
    columnStyles: {1: {cellWidth: 30, halign: "right"}, 2: {cellWidth: 30, halign: "right"}, 3: {cellWidth: 30, halign: "right"}}, didParseCell: alignFoot(1)}));
  y = doc.lastAutoTable.finalY + 7;

  // Total à rembourser, mentions, signatures
  if (y > H - 60) { doc.addPage(); y = 20; }
  const tot = [["Indemnités kilométriques", eur(R.ik)]];
  if (R.tr === 2) tot.push(["Forfait kilométrique", eur(R.forfait)]);
  tot.push(["Autres dépenses TTC", eur(R.ttc)]);
  doc.autoTable({startY: y, body: tot, foot: [["TOTAL À REMBOURSER", eur(R.total)]], theme: "plain", tableWidth: 100, margin: {left: W - M - 100},
    styles: {fontSize: 9.5, cellPadding: 1.6}, columnStyles: {1: {halign: "right", fontStyle: "bold"}},
    footStyles: {fillColor: TOTF, textColor: 20, fontStyle: "bold", fontSize: 11}, didParseCell: alignFoot(1)});
  const mention = "* TVA récupérable uniquement lors d'invitation client et figurant sur la note. HT = TTC – TVA.\n" +
    "IK calculées selon : " + (R.bar.label || "barème paramétré") + ", valable du " + isoFr(R.bar.start) + (R.barEnd ? " au " + isoFr(R.barEnd) : "") +
    (profile.ev ? " (majoration électrique " + dec(R.bar.evBonus) + " %)" : "") +
    ". Par défaut, tranche la plus haute (la moins avantageuse) ; régularisation possible en fin d'exercice." +
    (PJ ? "\nJustificatifs : " + A.items.length + " joint" + (A.items.length > 1 ? "s" : "") + " en annexe (renvois J1… dans la colonne PJ)." : "");
  doc.setFontSize(7.5); doc.setTextColor(90);
  doc.text(doc.splitTextToSize(mention, W - 2 * M - 106), M, y + 3);
  doc.setTextColor(0);
  let sy = doc.lastAutoTable.finalY + 10;
  if (sy > H - 30) { doc.addPage(); sy = 20; }
  doc.setFontSize(9); doc.text("Signature du salarié", M, sy); doc.text("Visa du responsable", W / 2 + 4, sy);
  doc.setDrawColor(170); doc.rect(M, sy + 2, W / 2 - M - 6, 20); doc.rect(W / 2 + 4, sy + 2, W / 2 - M - 4, 20);

  // Annexe : une page par page de justificatif
  const [ay, am] = state.month.split("-").map(Number), annexTitle = "Annexe – Justificatifs · " + capitalize(MOIS[am - 1]) + " " + ay;
  A.items.forEach(it => it.pages.forEach((p, k) => {
    doc.addPage();
    doc.setFont("helvetica", "bold"); doc.setFontSize(8.5); doc.setTextColor(...GREEN); doc.text(annexTitle, M, 11);
    doc.setFontSize(12); doc.setTextColor(0);
    doc.text("Justificatif " + it.ref + (it.pages.length > 1 ? " – page " + (k + 1) + "/" + it.pages.length : ""), M, 18);
    doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
    const info = doc.splitTextToSize((it.list === "trips" ? "Trajet" : "Dépense") + " : " + (lineSummary(it.list, it.l) || "ligne sans détail"), W - 2 * M).slice(0, 2);
    doc.text(info, M, 23.5);
    let top = 23.5 + info.length * 3.8;
    doc.setTextColor(110); doc.text(doc.splitTextToSize("Fichier : " + it.name, W - 2 * M)[0], M, top); doc.setTextColor(0);
    top += 4;
    const bw = W - 2 * M, bh = H - top - 12, kk = Math.min(bw / p.w, bh / p.h), w = p.w * kk, h = p.h * kk, x = M + (bw - w) / 2;
    try { doc.addImage(p.data, "JPEG", x, top, w, h); doc.setDrawColor(200); doc.rect(x, top, w, h); }
    catch (e) { doc.text("Image illisible", M, top + 6); }
  }));

  // Numéro sur chaque page (y compris celles ajoutées pour le total et les signatures)
  for (let p = 1, n = doc.internal.getNumberOfPages(); p <= n; p++) {
    doc.setPage(p); doc.setFont("helvetica", "normal"); doc.setFontSize(7); doc.setTextColor(120);
    doc.text("Page " + p, W - M, H - 7, {align: "right"});
  }
  doc.setTextColor(0);
  return doc;
}
// Génère le PDF du mois affiché ; null si le module est indisponible ou en cas d'erreur (message déjà affiché)
async function makePdf() {
  flushSave();
  if (!pdfLibReady()) toast("Préparation du PDF…");
  try { await Promise.race([loadPdfLib(), sleep(15000).then(() => { throw new Error("délai"); })]); }
  catch (e) { toast("Module PDF indisponible : ouverture de l'impression du navigateur (sans les justificatifs)."); setTimeout(() => window.print(), 300); return null; }
  if (!state.baremesOk) { toast(MSG.noBar); return null; }
  try {
    const p = state.profile, R = calc(), A = await collectAtt(R);
    const name = ("NDF_" + (p.societe ? p.societe + "_" : "") + state.month + "_" + p.nom + "_" + p.prenom).replace(/[^\w\-À-ÿ]+/g, "_").replace(/_+$/, "") + ".pdf";
    const noNat = R.exps.filter(l => !l.nature).length, noAtt = A.items.length ? R.exps.filter(l => !A.byLine.has(l.id)).length : 0;
    const warn = (noNat ? ` · ${noNat} dépense(s) sans nature` : "") + (noAtt ? ` · ${noAtt} dépense(s) sans justificatif` : "") +
                 (A.missing ? ` · ${A.missing} justificatif(s) introuvable(s), non joint(s)` : "");
    return {doc: buildPdf(R, A), name, warn};
  } catch (e) { console.error(e); toast("Impossible de générer le PDF."); return null; }
}
$("#btnPdf").addEventListener("click", async () => {
  const r = await makePdf(); if (!r) return;
  r.doc.save(r.name); toast("PDF téléchargé : " + r.name + r.warn);
});
// Envoi par mail. Un lien mailto: ne peut pas joindre de fichier (limite de la norme, valable pour tous les navigateurs et logiciels de messagerie) :
// sur téléphone ou tablette, le menu de partage du système joint le PDF ; sur PC, on télécharge un brouillon .eml
// (destinataire, objet, texte et PDF joint) qu'Outlook ouvre comme un nouveau message prêt à envoyer (en-tête X-Unsent).
const touchDevice = window.matchMedia("(pointer: coarse)");
// Message au format .eml (MIME) : texte + PDF en pièce jointe, encodés en base64
function buildEml(to, subject, body, fileName, pdfBinary) {
  const b64utf8 = t => btoa(Array.from(new TextEncoder().encode(t), c => String.fromCharCode(c)).join(""));
  const wrap = t => t.replace(/.{1,76}/g, "$&\r\n");
  const ascii = fileName.normalize("NFD").replace(/[^\x20-\x7e]/g, "");
  const bd = "ndf-" + uid();
  return ["To: " + to, "Subject: =?UTF-8?B?" + b64utf8(subject) + "?=", "X-Unsent: 1", "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${bd}"`, "", "--" + bd,
    "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(b64utf8(body)), "--" + bd,
    `Content-Type: application/pdf; name="${ascii}"`,
    `Content-Disposition: attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "Content-Transfer-Encoding: base64", "", wrap(btoa(pdfBinary)), "--" + bd + "--", ""].join("\r\n");
}
$("#btnMail").addEventListener("click", async () => {
  const to = state.profile.email;
  if (!to) { toast("Renseignez d'abord l'adresse mail de ce profil dans Paramètres."); $("#btnSettings").click(); $("#s-email").focus(); return; }
  const r = await makePdf(); if (!r) return;
  const subject = r.name.replace(/\.pdf$/, "");
  const body = "Bonjour,\n\nVeuillez trouver ci-joint ma note de frais de " + monthLabel(state.month) + " (" + r.name + ").\n\nCordialement,\n" + [state.profile.prenom, state.profile.nom].filter(Boolean).join(" ");
  const file = new File([r.doc.output("blob")], r.name, {type: "application/pdf"});
  if (touchDevice.matches && navigator.canShare && navigator.canShare({files: [file]})) {
    try { await navigator.share({files: [file], title: subject, text: body}); toast("Choisissez votre messagerie : le PDF est joint. Destinataire à saisir : " + to); return; }
    catch (e) { if (e && e.name === "AbortError") return; }      // partage annulé par l'utilisateur
  }
  const emlName = r.name.normalize("NFD").replace(/[^\x20-\x7e]/g, "").replace(/\.pdf$/, ".eml");   // nom sans accents : téléchargement fiable
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([buildEml(to, subject, body, r.name, r.doc.output())], {type: "application/octet-stream"}));
  a.download = emlName; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  toast("Brouillon téléchargé : ouvrez « " + emlName + " » (Téléchargements), le message s'ouvre avec le PDF joint." + r.warn);
});

/* ========== 11. PWA et démarrage ========== */
// Barèmes publics : data/baremes.json (réseau d'abord, via le service worker), copie locale pour l'usage hors ligne
async function loadBaremes() {
  let doc = null;
  try { const r = await withTimeout(fetch("data/baremes.json", {cache: "no-cache"}), 8000); if (r.ok) doc = await r.json(); } catch (e) { /* hors ligne */ }
  if (doc) {
    const p = parseBaremes(doc);
    if (!p.errors.length) { store.set("pub:baremes", doc); return p.baremes; }
    console.error("data/baremes.json invalide :", p.errors);
  }
  const c = store.get("pub:baremes"), q = c ? parseBaremes(c) : null;
  return q && !q.errors.length ? q.baremes : null;
}
const installedMode = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
let installEvt = null;
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; $("#btnInstall").hidden = false; $("#btnInstall2").hidden = false; });
window.addEventListener("appinstalled", () => { installEvt = null; $("#btnInstall").hidden = true; $("#btnInstall2").hidden = true; toast("Application installée."); });
async function doInstall() {
  if (!installEvt) return;
  const e = installEvt; installEvt = null; $("#btnInstall").hidden = true; $("#btnInstall2").hidden = true;
  try { await e.prompt(); } catch (x) { /* refusé */ }
}
$("#btnInstall").addEventListener("click", doInstall);
$("#btnInstall2").addEventListener("click", doInstall);
// Service worker : fonctionnement hors ligne et mises à jour (une nouvelle version publiée sur GitHub est proposée au rechargement)
let swReg = null;
let updateAsked = false;
function offerUpdate(w) {
  toast("Nouvelle version de l'outil disponible.", () => { updateAsked = true; flushSave(); w.postMessage("skipWaiting"); }, "Mettre à jour", 60000);
}
function initSW() {
  if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
  let reloading = false;
  // Rechargement seulement quand l'utilisateur a demandé la mise à jour (pas lors de la toute première installation)
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (reloading || !updateAsked) return; reloading = true; flushSave(); location.reload(); });
  navigator.serviceWorker.register("sw.js").then(reg => {
    swReg = reg;
    if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing; if (!w) return;
      w.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) offerUpdate(w); });
    });
    setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);   // vérification horaire si l'outil reste ouvert
  }).catch(e => console.warn("Service worker non enregistré", e));
}
$("#btnUpdate").addEventListener("click", async () => {
  if (!swReg) { toast("Mises à jour automatiques indisponibles ici (page ouverte hors serveur)."); return; }
  try { await swReg.update(); } catch (e) { toast("Vérification impossible (hors ligne ?)."); return; }
  setTimeout(() => { if (!swReg.installing && !swReg.waiting) toast("L'outil est à jour (version " + VERSION + ")."); }, 1500);
});

(async () => {
  initSW();
  const [idbOk, bars] = await Promise.all([files.open(), loadBaremes()]);   // quelques millisecondes ; 5 s au plus si IndexedDB est bloqué
  state.baremes = bars || [{id: "indisponible", label: "Barème indisponible", start: "2000-01-01", evBonus: 0, note: MSG.noBar, sources: [],
                            rows: Object.fromEntries(VEHICLES.map(v => [v.k, [0, 0, 0, 0]]))}];
  state.baremesOk = !!bars;
  try {
    buildVehicleSelect();
    initProfiles();                                             // registre des profils ; migre les données des versions précédentes
    switchProfile(state.pid);
    setStatus(bars ? "ok" : "err", bars ? "Prêt" : "Barèmes indisponibles");
  } catch (e) {
    console.error(e);
    setStatus("err", "Données illisibles : utilisez « Restaurer un profil » ou « Réinitialiser »");
  }
  if (!bars) toast(MSG.noBar);
  if (!idbOk) { setStatus("err", "Justificatifs : stockage indisponible"); toast(MSG.idbKo); }
  else gcFiles().catch(() => {});                               // justificatifs orphelins (lignes supprimées lors d'une session précédente)
  // Demande au navigateur de ne pas effacer les données de l'outil en cas de manque de place (accordé d'office aux applications installées sur la plupart des navigateurs)
  try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (e) { /* non disponible */ }
})();
// Module PDF préchargé une fois la page affichée (hors connexion : repli sur l'impression du navigateur)
const preloadPdf = () => loadPdfLib().catch(() => {});
if (document.readyState === "complete") preloadPdf(); else window.addEventListener("load", preloadPdf, {once: true});
})();
