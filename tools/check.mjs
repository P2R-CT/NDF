#!/usr/bin/env node
/*
 * Contrôle avant publication (lancé par le workflow GitHub, ou à la main : node tools/check.mjs)
 *  1. data/baremes.json : format, dates, toutes les catégories de véhicules, valeurs plausibles ;
 *  2. aucune donnée client dans le dépôt : sauvegardes de profil (.json « ndf-ik »), brouillons .eml, PDF de notes de frais.
 */
import {readFileSync, readdirSync, statSync} from "node:fs";
import {join, relative} from "node:path";
import {fileURLToPath} from "node:url";
import {parseBaremes} from "../js/baremes.js";

const root = fileURLToPath(new URL("..", import.meta.url));
let failed = false;
const fail = m => { console.error("✗ " + m); failed = true; };

// 1. Barèmes
let doc = null;
try { doc = JSON.parse(readFileSync(join(root, "data/baremes.json"), "utf8")); } catch (e) { fail("data/baremes.json illisible : " + e.message); }
if (doc) {
  const {baremes, errors} = parseBaremes(doc);
  errors.forEach(fail);
  if (!errors.length) {
    console.log("✓ data/baremes.json : " + baremes.length + " barème(s)");
    baremes.forEach((b, i) => {
      const next = baremes[i + 1];
      console.log("   " + b.start + (next ? " → veille du " + next.start : " → en cours") + " · " + b.label + " · auto 4 CV : " + b.rows.a4.join(" / "));
      if (!b.sources.length) console.warn("   ⚠ aucune source citée pour " + b.id);
    });
  }
}

// 2. Données client : interdites dans le dépôt
const SKIP = new Set([".git", "node_modules", "vendor", "fonts"]);
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name), rel = relative(root, p), st = statSync(p);
    if (st.isDirectory()) { walk(p); continue; }
    if (/\.(eml|pdf)$/i.test(name)) fail(rel + " : fichier .eml / .pdf (note de frais ?) interdit dans le dépôt");
    if (/^NDF_.*\.json$/i.test(name)) fail(rel + " : sauvegarde de profil interdite dans le dépôt");
    if (/\.json$/i.test(name) && st.size < 400 * 1024 * 1024) {
      const t = readFileSync(p, "utf8");
      if (/"app"\s*:\s*"ndf-ik"/.test(t)) fail(rel + " : contient une sauvegarde de profil (données client) : à retirer du dépôt");
    }
  }
}
walk(root);
if (failed) { console.error("\nContrôle en échec : rien n'est publié."); process.exit(1); }
console.log("✓ aucune donnée client détectée dans le dépôt");
