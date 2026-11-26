/*
 * Lecture et contrôle de data/baremes.json (barèmes publics, versionnés dans GitHub).
 * Module sans dépendance au navigateur : utilisé par l'application et par tools/check.mjs (contrôle avant déploiement).
 */
import {VEHICLES} from "./config.js";

const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
export function isISO(d) {                                      // AAAA-MM-JJ correspondant à une date réelle
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof d === "string" ? d : "");
  if (!m) return false;
  const x = new Date(Date.UTC(2000, 0, 1)); x.setUTCFullYear(+m[1], +m[2] - 1, +m[3]);
  return x.getUTCFullYear() === +m[1] && x.getUTCMonth() === +m[2] - 1 && x.getUTCDate() === +m[3];
}
const num = (x, max) => typeof x === "number" && isFinite(x) && x >= 0 && x <= max;

/**
 * Contrôle le document et le convertit au format interne.
 * Ligne interne par véhicule : [tranche 1 taux, tranche 2 taux, tranche 2 forfait annuel, tranche 3 taux]
 * @returns {{baremes: Array, errors: string[]}}
 */
export function parseBaremes(doc) {
  const errors = [], out = [];
  if (!isObj(doc) || doc.schema !== 1 || !Array.isArray(doc.baremes)) return {baremes: [], errors: ["Format attendu : {\"schema\": 1, \"baremes\": [...]}"]};
  if (!doc.baremes.length) errors.push("Aucun barème.");
  const ids = new Set(), starts = new Set();
  doc.baremes.forEach((b, i) => {
    const at = "Barème n° " + (i + 1) + (isObj(b) && b.id ? " (" + b.id + ")" : "") + " : ";
    if (!isObj(b)) { errors.push(at + "objet attendu."); return; }
    if (typeof b.id !== "string" || !/^[A-Za-z0-9][\w-]{0,39}$/.test(b.id)) errors.push(at + "« id » invalide (lettres, chiffres, tirets).");
    else if (ids.has(b.id)) errors.push(at + "« id » en double."); else ids.add(b.id);
    if (typeof b.label !== "string" || !b.label.trim() || b.label.length > 160) errors.push(at + "« label » manquant ou trop long.");
    if (!isISO(b.start)) errors.push(at + "« start » doit être une date AAAA-MM-JJ.");
    else if (starts.has(b.start)) errors.push(at + "deux barèmes commencent le " + b.start + ".");
    else starts.add(b.start);
    if (!num(b.evBonus, 100)) errors.push(at + "« evBonus » doit être un pourcentage entre 0 et 100.");
    if (b.note != null && (typeof b.note !== "string" || b.note.length > 1000)) errors.push(at + "« note » invalide.");
    const sources = [];
    if (b.sources != null && !Array.isArray(b.sources)) errors.push(at + "« sources » doit être une liste.");
    (Array.isArray(b.sources) ? b.sources : []).forEach((s, k) => {
      if (!isObj(s) || typeof s.label !== "string" || typeof s.url !== "string" || !/^https:\/\/[^\s"<>]+$/.test(s.url)) errors.push(at + "source n° " + (k + 1) + " invalide (label + url https).");
      else sources.push({label: s.label.slice(0, 200), url: s.url});
    });
    const rows = {};
    if (!isObj(b.rows)) errors.push(at + "« rows » manquant.");
    else {
      VEHICLES.forEach(v => {
        const r = b.rows[v.k];
        if (!isObj(r) || !num(r.t1, 5) || !num(r.t2, 5) || !num(r.forfait2, 100000) || !num(r.t3, 5)) errors.push(at + "ligne « " + v.k + " » incomplète ou invalide (t1, t2, forfait2, t3).");
        else rows[v.k] = [r.t1, r.t2, r.forfait2, r.t3];
      });
      Object.keys(b.rows).forEach(k => { if (!VEHICLES.some(v => v.k === k)) errors.push(at + "catégorie inconnue « " + k + " »."); });
    }
    out.push({id: String(b.id), label: String(b.label || ""), start: String(b.start || ""), evBonus: +b.evBonus, note: typeof b.note === "string" ? b.note : "", sources, rows});
  });
  out.sort((a, b) => a.start.localeCompare(b.start));
  return {baremes: errors.length ? [] : out, errors};
}
