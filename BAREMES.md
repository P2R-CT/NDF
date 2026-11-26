# Barèmes kilométriques : procédure de revalorisation

Les barèmes sont des **données publiques** versionnées dans `data/baremes.json`. Ils s'appliquent à tous
les utilisateurs et ne sont pas modifiables dans l'outil (consultation dans Paramètres).

## Règle d'application

Le barème appliqué à une note de frais est celui dont la date `start` est la plus récente **au 1er jour du mois**
de la note. Un barème reste valable jusqu'à la veille du `start` suivant (calculé automatiquement).
Les notes déjà saisies sont recalculées avec le barème en vigueur pour leur mois.

## Ajouter une revalorisation

1. Récupérer les taux officiels (brochure pratique de l'impôt sur le revenu, publiée au printemps sur
   impots.gouv.fr, ou arrêté publié au Journal officiel sur legifrance.gouv.fr).
2. Ajouter **à la fin** de la liste `baremes` de `data/baremes.json` un bloc :

```json
{
  "id": "arrete-2027-xx-xx",
  "label": "Barème fiscal (arrêté du xx/xx/2027, revenus 2026)",
  "start": "2026-01-01",
  "evBonus": 20,
  "note": "Texte court affiché sous le barème.",
  "sources": [
    {"label": "Légifrance, arrêté du xx/xx/2027", "url": "https://www.legifrance.gouv.fr/..."}
  ],
  "rows": {
    "a3":   {"t1": 0.000, "t2": 0.000, "forfait2": 0, "t3": 0.000},
    "a4":   {"t1": 0.000, "t2": 0.000, "forfait2": 0, "t3": 0.000},
    "a5":   {"t1": 0.000, "t2": 0.000, "forfait2": 0, "t3": 0.000},
    "a6":   {"t1": 0.000, "t2": 0.000, "forfait2": 0, "t3": 0.000},
    "a7":   {"t1": 0.000, "t2": 0.000, "forfait2": 0, "t3": 0.000},
    "m12":  {"t1": 0.000, "t2": 0.000, "forfait2": 0, "t3": 0.000},
    "m345": {"t1": 0.000, "t2": 0.000, "forfait2": 0, "t3": 0.000},
    "m5p":  {"t1": 0.000, "t2": 0.000, "forfait2": 0, "t3": 0.000},
    "cy":   {"t1": 0.000, "t2": 0.000, "forfait2": 0, "t3": 0.000}
  }
}
```

| Champ | Sens |
|---|---|
| `start` | 1er jour d'application (le barème « revenus N » s'applique en général à partir du `N-01-01`) |
| `evBonus` | majoration (%) des véhicules 100 % électriques (taux arrondis au millième, forfait à l'euro) |
| `t1` | tranche 1 : d × t1 (auto ≤ 5 000 km ; moto/scooter ≤ 3 000 km) |
| `t2` + `forfait2` | tranche 2 : (d × t2) + forfait annuel (auto 5 001–20 000 km ; moto/scooter 3 001–6 000 km) |
| `t3` | tranche 3 : d × t3 (au-delà) |
| `a3`…`a7` | automobiles 3 CV et moins … 7 CV et plus ; `m12`, `m345`, `m5p` motos ; `cy` cyclomoteurs ≤ 50 cm³ |

3. Pour un barème **reconduit** sans changement : inutile d'ajouter un bloc ; mettre seulement à jour
   `label`, `note` et `sources` du bloc existant.
4. Contrôler puis publier :

```bash
node tools/check.mjs          # format, dates, 9 catégories, valeurs plausibles, absence de données client
git add data/baremes.json
git commit -m "Barème IK : revenus 2026"
git push
```

Le workflow refuse de publier si le contrôle échoue. Les utilisateurs reçoivent le nouveau barème à
l'ouverture suivante de l'outil (le fichier est toujours relu sur le réseau avant le cache).
