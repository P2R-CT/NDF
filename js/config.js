/*
 * Paramètres publics de l'application (versionnés dans GitHub).
 * Aucune donnée client ici : les données saisies restent dans le navigateur de l'utilisateur
 * (localStorage + IndexedDB) et dans ses fichiers de sauvegarde, jamais dans le dépôt.
 * Les taux des barèmes kilométriques sont dans data/baremes.json (voir BAREMES.md).
 */

export const APP = {
  name: "Note de frais & IK",
  contact: {
    text: "Nous contacter : P2R Audit et Expertise Comptable - Lyon.",
    email: "clement.tournier@p2r-audit.com"
  }
};

// Catégories de véhicules du barème fiscal (clés utilisées dans data/baremes.json)
export const VEHICLES = [
  {k: "a3", f: "auto", l: "Auto – 3 CV et moins", s: "3 CV et moins"}, {k: "a4", f: "auto", l: "Auto – 4 CV", s: "4 CV"},
  {k: "a5", f: "auto", l: "Auto – 5 CV", s: "5 CV"}, {k: "a6", f: "auto", l: "Auto – 6 CV", s: "6 CV"},
  {k: "a7", f: "auto", l: "Auto – 7 CV et plus", s: "7 CV et plus"},
  {k: "m12", f: "moto", l: "Moto – 1 ou 2 CV", s: "1 ou 2 CV"}, {k: "m345", f: "moto", l: "Moto – 3, 4 ou 5 CV", s: "3, 4 ou 5 CV"},
  {k: "m5p", f: "moto", l: "Moto – plus de 5 CV", s: "Plus de 5 CV"},
  {k: "cy", f: "cyclo", l: "Scooter (≤ 50 cm³)", s: "≤ 50 cm³"}
];
// Seuils des tranches (km par an)
export const FAMILIES = {
  auto: {l: "Automobiles", g: "Automobile", t: [5000, 20000]},
  moto: {l: "Motocyclettes", g: "Motocyclette (> 50 cm³)", t: [3000, 6000]},
  cyclo: {l: "Cyclomoteurs / scooters", g: "Cyclomoteur", t: [3000, 6000]}
};

// Valeurs proposées à la création d'un profil (modifiables ensuite dans Paramètres, propres à chaque profil)
export const DEFAULT_COLOR = "#1f6b52";
export const DEFAULT_NATURES = ["Divers", "Fournitures de bureau", "Hébergement", "Petits équipements", "Péage", "Restaurant", "Stationnement", "Téléphonie", "Transport"];

// Compression des justificatifs (par page) : côté le plus long au départ (px), plancher de lisibilité (px), taille maximale visée (ko).
// Plancher : ~1 400 px ≈ 120 dpi sur une page A4, ~1 750 px ≈ 150 dpi.
export const ATT_Q = {
  m: {l: "Moyenne (~100 ko max par page)", max: 2000, min: 1400, kb: 100},
  f: {l: "Faible (~200 ko max par page)", max: 2600, min: 1750, kb: 200}
};
export const ATT_Q_DEFAULT = "m";
export const ATT_Q_LEGACY = {s: "m", h: "f"};   // anciennes valeurs (Forte, Légère) des versions précédentes

export const LIM = {
  upload: 30 * 1024 * 1024,      // fichier ajouté : 30 Mo maximum
  mpx: 60e6,                     // image ajoutée : 60 mégapixels maximum (protection contre les « bombes » de décompression)
  pdfPages: 15,                  // pages converties par PDF
  perLine: 20,                   // justificatifs par ligne
  restoreFile: 300 * 1024 * 1024,// fichier de sauvegarde : 300 Mo maximum
  restorePage: 3 * 1024 * 1024,  // page de justificatif restaurée : 3 Mo maximum
  restoreDim: 4096,              // dimensions maximales d'une image restaurée (px)
  restoreFiles: 3000, restoreMonths: 600
};
