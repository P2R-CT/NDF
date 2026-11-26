# Note de frais & IK — application web installable (PWA)

Outil de note de frais mensuelle et d'indemnités kilométriques (IK), publié sur **GitHub Pages** et installable
sur PC, Android, iPhone et iPad. Fonctionne hors ligne après la première ouverture.

Contact : P2R Audit et Expertise Comptable - Lyon · clement.tournier@p2r-audit.com

## Deux types de données, strictement séparées

| Données | Où | Dans GitHub ? |
|---|---|---|
| Code, polices, icônes, bibliothèques PDF (`vendor/`) | dépôt | oui |
| Barèmes kilométriques (`data/baremes.json`) | dépôt, lecture seule dans l'outil | oui |
| Valeurs proposées par défaut (vert `#1f6b52`, natures) | `js/config.js` | oui |
| Profils (prénom, nom, société, véhicule), couleur, logo, natures, e-mail, compression, historique des mois, justificatifs | navigateur de l'utilisateur (localStorage + IndexedDB), conservés jusqu'à « Réinitialiser » | **jamais** |
| Sauvegardes de profil `NDF_Prénom_Nom_AAAA_MM.json` | fichier chez l'utilisateur (Sauvegarder / Restaurer) | **jamais** |

Garde-fous : rien n'est envoyé sur un serveur (pas d'API, pas de statistiques, CSP `default-src 'self'`) ;
`.gitignore` exclut sauvegardes, PDF et .eml ; `tools/check.mjs` (lancé par le workflow) bloque la publication
si une sauvegarde de profil, un PDF ou un .eml est présent dans le dépôt.

Couleur, logo, natures, e-mail du destinataire et compression sont **propres à chaque profil** et voyagent
avec sa sauvegarde. Un nouveau profil démarre avec le vert neutre et les natures par défaut.

## Mise en ligne (une seule fois)

1. Créer un dépôt GitHub (public ou privé selon votre offre Pages) et y pousser ce dossier :
   ```bash
   git remote add origin https://github.com/<compte>/<depot>.git
   git push -u origin main
   ```
2. Sur GitHub : **Settings › Pages › Build and deployment › Source : « GitHub Actions »**.
3. Le workflow `.github/workflows/deploy.yml` contrôle les barèmes, injecte un numéro de version et publie.
   Adresse : `https://<compte>.github.io/<depot>/`.

Chaque `git push` sur `main` republie l'outil. Les utilisateurs voient « Nouvelle version disponible —
Mettre à jour » à l'ouverture suivante ; leurs données ne sont pas touchées.

> Publier avec « Deploy from a branch » fonctionne aussi, mais sans numéro de version : l'outil passe alors
> en mode « réseau d'abord » (un peu moins rapide, mises à jour toujours prises en compte).

## Revalorisation d'un barème

Voir **[BAREMES.md](BAREMES.md)** : ajouter un bloc dans `data/baremes.json`, `node tools/check.mjs`, `git push`.

## Installer sur un téléphone ou un PC

- **Android / Chrome / Edge (PC)** : bouton « Installer » dans l'outil, ou menu du navigateur › « Installer l'application ».
- **iPhone / iPad** : ouvrir l'adresse dans Safari › Partager › « Sur l'écran d'accueil ».

## Points d'attention

- **Données liées au navigateur et à l'adresse.** Sur un autre appareil, un autre navigateur, ou après une
  migration depuis l'ancien fichier `Note_de_frais_IK_7.html` : « Sauvegarder le profil » dans l'ancien outil,
  puis « Restaurer un profil » dans le nouveau. Les sauvegardes des versions précédentes sont lues
  (leurs barèmes personnalisés éventuels sont ignorés : seuls les barèmes publics s'appliquent).
- **Même adresse `<compte>.github.io`** : tous les dépôts Pages d'un même compte partagent le stockage du
  navigateur. Les clés de l'outil sont préfixées `ndfik:` ; évitez d'héberger une autre application non fiable
  sous le même compte (ou utilisez un domaine personnalisé).
- **Persistance** : l'outil demande au navigateur un stockage persistant ; l'état est affiché dans
  Paramètres › Application. Une sauvegarde régulière reste recommandée (effacement des données du site,
  désinstallation de l'application…).
- **Justificatifs** : images et PDF convertis en JPEG, une image par page. Moyenne ≈ 100 ko max par page
  (défaut), Faible ≈ 200 ko max par page. La résolution ne descend jamais sous le seuil de lisibilité
  (~1 400 px de grand côté en Moyenne, ~1 750 px en Faible) : une page de texte très dense peut donc dépasser
  la taille visée.

## Arborescence

```
index.html              page unique
manifest.webmanifest    installation (nom, icônes, couleur)
sw.js                   service worker : hors ligne + mises à jour
css/                    styles (app.css) et polices (fonts.css)
js/app.js               application
js/config.js            réglages publics : véhicules, défauts, compression, contact
js/baremes.js           lecture et contrôle de data/baremes.json (navigateur + Node)
js/version.js           numéro de version (injecté au déploiement)
data/baremes.json       barèmes kilométriques publics
vendor/                 jsPDF 4.2.1, jsPDF-AutoTable 5.0.9, pdf.js 6.2.108 sans cmaps (licences incluses)
fonts/                  Archivo, Source Sans 3 (SIL OFL)
icons/                  icônes de l'application
tools/check.mjs         contrôle avant publication
.github/workflows/      contrôle + publication GitHub Pages
```

Test local : `python3 -m http.server 8080` dans ce dossier, puis http://localhost:8080
(le service worker exige http(s) : ouvrir `index.html` en double-clic ne suffit pas).
