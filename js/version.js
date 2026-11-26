// Version publiée : « __BUILD__ » est remplacé automatiquement lors du déploiement GitHub Pages (.github/workflows/deploy.yml).
export const VERSION = "__BUILD__".startsWith("__") ? "dev" : "__BUILD__";
