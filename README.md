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

## Importer vos sons

Glissez des fichiers audio depuis votre ordinateur vers l'arrangement. Un repère montre où le son sera posé.

- **Sur une piste audio** : le son s'y ajoute. Plusieurs fichiers se suivent.
- **Ailleurs** (sous les pistes, sur une piste d'instrument) : chaque fichier reçoit une nouvelle piste.
- **Alt** pendant le glisser : position libre, sans la grille.

Le bouton « Importer un son » et le menu du clic droit font la même chose. Formats admis : WAV, MP3, OGG, Opus, FLAC, M4A, AAC et WebM, selon ce que votre navigateur sait décoder. Limite : 512 Mo par fichier. Rien n'est envoyé sur Internet tant que vous ne synchronisez pas.

## Jouer sans instrument

Le bouton piano de la barre de transport (ou la touche I) ouvre un instrument simulé, sur la piste choisie. Aucun matériel n'est nécessaire.

- **Claviers et synthés** : touches de piano. Sur l'ordinateur, la rangée Q S D F… joue les touches blanches, la rangée Z E T Y U… les noires. W et X changent d'octave. (En QWERTY : A S D F, W E T Y U, Z et X.)
- **Guitares et basse** : un manche. Glissez d'une corde à l'autre pour gratter un accord.
- **Batterie** : douze pads.

« Enregistrer mon jeu » enregistre ce que vous jouez sous forme de notes modifiables. Un vrai clavier MIDI peut s'ajouter, il n'est pas obligatoire. Tant que l'instrument est ouvert, les touches de note passent avant les raccourcis S et L.

Les sons sont calculés dans le navigateur, pas échantillonnés : ils imitent un instrument sans se confondre avec un vrai.

## Clic droit

Le clic droit ouvre un menu propre à l'élément visé : clip, piste, règle, automation, note, réglage. Le menu du navigateur reste disponible dans les champs de texte, les commentaires, les liens et les boîtes de dialogue.

## Raccourcis

| Touche | Action |
| --- | --- |
| Espace | Lire, arrêter |
| R | Enregistrer sur la piste choisie |
| S | Couper à la tête de lecture |
| L, C | Boucle, métronome |
| I | Ouvrir ou fermer l'instrument à jouer |
| Ctrl+Z, Ctrl+Maj+Z | Annuler, rétablir |
| Ctrl+D, Ctrl+C, Ctrl+V, Suppr | Dupliquer, copier, coller, supprimer |
| Ctrl + molette | Zoomer |
| Alt en glissant | Ignorer la grille |

Sur une courbe d'automation : clic pour poser un point, Alt + clic pour l'effacer, Maj + clic pour passer de rampe à palier. Dans la règle, glissez dans la bande du haut pour définir la boucle.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) : modules, format de projet, fusion, protocoles, sécurité.
- [Tests et limites](docs/TESTS-ET-LIMITES.md) : ce qui est vérifié, ce qui ne l'est pas, limites connues.
