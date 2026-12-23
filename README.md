# FreeBand

Studio multipiste dans le navigateur. Le son est traité sur votre machine, l'historique vit dans un dépôt GitLab, et les brouillons passent directement d'un navigateur à l'autre. Aucun serveur FreeBand n'existe.

Site : <https://matren33.github.io/FreeBand/>

## Démarrer

```bash
npm install
npm run dev        # http://localhost:5173
```

| Commande | Effet |
| --- | --- |
| `npm run build` | Vérifie les types et construit `dist/` |
| `npm test` | Tests unitaires (modèle, fusion, audio, GitLab, P2P) |
| `npm run test:e2e` | Essais dans Edge. `FREEBAND_BROWSER=chrome` pour Chrome |

Node 22 ou plus récent est nécessaire pour le développement.

## Publier

`dist/` ne contient que des fichiers statiques, avec des chemins relatifs : le même dossier marche à la racine d'un domaine ou dans un sous-dossier. HTTPS est obligatoire pour le micro, le MIDI et le chiffrement.

- **GitHub Pages** : [.github/workflows/pages.yml](.github/workflows/pages.yml). Dans les réglages du dépôt, choisissez « GitHub Actions » comme source de Pages. Avec « Deploy from a branch », GitHub sert le code source au lieu de `dist/`, et la page reste vide.
- **GitLab Pages** : [.gitlab-ci.yml](.gitlab-ci.yml).

Préférez un domaine dédié. Sur `compte.github.io`, tous vos sites partagent la même origine, donc le même stockage : un autre de vos sites pourrait lire les projets et le jeton de FreeBand.

### Connexion à GitLab

Deux moyens, au choix de la personne qui utilise le studio :

1. **Jeton d'accès personnel**, portée `api`.
2. **OAuth avec PKCE.** Créez une application dans GitLab (Préférences, Applications), décochez « Confidential », cochez `api`, et donnez l'adresse exacte du site comme redirection. Pour préremplir l'identifiant, construisez avec `VITE_GITLAB_CLIENT_ID`. Cet identifiant est public.

## Raccourcis

| Touche | Action |
| --- | --- |
| Espace | Lire, arrêter |
| R | Enregistrer sur la piste choisie |
| S | Couper à la tête de lecture |
| L, C | Boucle, métronome |
| Ctrl+Z, Ctrl+Maj+Z | Annuler, rétablir |
| Ctrl+D, Ctrl+C, Ctrl+V, Suppr | Dupliquer, copier, coller, supprimer |
| Ctrl + molette | Zoomer |
| Alt en glissant | Ignorer la grille |

Sur une courbe d'automation : clic pour poser un point, Alt + clic pour l'effacer, Maj + clic pour passer de rampe à palier. Dans la règle, glissez dans la bande du haut pour définir la boucle.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) : modules, format de projet, fusion, protocoles, sécurité.
- [Tests et limites](docs/TESTS-ET-LIMITES.md) : ce qui est vérifié, ce qui ne l'est pas, limites connues.
