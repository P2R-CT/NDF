# Icônes – Note de frais & IK

Couleur de fond commune : #1C3052

## Fichiers
- favicon.ico (16/32/48) -> racine du site
- icons/icon-192.png, icons/icon-512.png -> manifest (purpose "any")
- icons/icon-maskable-192.png, icons/icon-maskable-512.png -> manifest (purpose "maskable")
- icons/apple-touch-icon.png (180x180) -> iOS
- icons/favicon-16.png, icons/favicon-32.png -> onglet navigateur

## Bloc à mettre dans manifest.json (remplace "icons")
```json
"icons": [
  {
    "src": "icons/icon-192.png",
    "sizes": "192x192",
    "type": "image/png",
    "purpose": "any"
  },
  {
    "src": "icons/icon-512.png",
    "sizes": "512x512",
    "type": "image/png",
    "purpose": "any"
  },
  {
    "src": "icons/icon-maskable-192.png",
    "sizes": "192x192",
    "type": "image/png",
    "purpose": "maskable"
  },
  {
    "src": "icons/icon-maskable-512.png",
    "sizes": "512x512",
    "type": "image/png",
    "purpose": "maskable"
  }
],
"theme_color": "#1C3052",
"background_color": "#1C3052"
```

## Balises à mettre dans le <head> de index.html
```html
<link rel="icon" href="favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="32x32" href="icons/favicon-32.png">
<link rel="icon" type="image/png" sizes="16x16" href="icons/favicon-16.png">
<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
<meta name="theme-color" content="#1C3052">
```

Les chemins sont relatifs à la racine de l'app : adaptez-les si vos icônes sont rangées ailleurs.
Après le push, les appareils où l'app est déjà installée peuvent mettre un certain temps à afficher la nouvelle icône
(sur iOS, il faut en général supprimer l'app de l'écran d'accueil puis la réinstaller).
