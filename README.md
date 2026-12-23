# FreeBand

Studio multipiste dans le navigateur. Le son est traité sur votre machine, l'historique vit dans un dépôt GitLab, et plusieurs personnes peuvent travailler en direct sur la même musique, de navigateur à navigateur. Aucun serveur FreeBand n'existe.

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
| `npm run test:e2e` | Essais dans Edge. `FREEBAND_BROWSER=chrome` pour Chrome, `-- salon` pour un seul groupe |

Node 22 ou plus récent est nécessaire pour le développement.

## Publier

`dist/` ne contient que des fichiers statiques, avec des chemins relatifs : le même dossier marche à la racine d'un domaine ou dans un sous-dossier. HTTPS est obligatoire pour le micro, le MIDI et le chiffrement.

- **GitHub Pages** : [.github/workflows/pages.yml](.github/workflows/pages.yml). Dans les réglages du dépôt, choisissez « GitHub Actions » comme source de Pages. Avec « Deploy from a branch », GitHub sert le code source au lieu de `dist/`, et la page reste vide.
- **GitLab Pages** : [.gitlab-ci.yml](.gitlab-ci.yml).

L'aperçu du lien (Open Graph) exige des adresses absolues. Pour publier ailleurs que sur `matren33.github.io/FreeBand`, construisez avec `SITE_URL=https://votre-site.example npm run build`. L'image est [public/og.png](public/og.png).

Préférez un domaine dédié. Sur `compte.github.io`, tous vos sites partagent la même origine, donc le même stockage : un autre de vos sites pourrait lire les projets et le jeton de FreeBand.

### Connexion à GitLab

Deux moyens, au choix de la personne qui utilise le studio :

1. **Jeton d'accès personnel**, portée `api`.
2. **OAuth avec PKCE.** Créez une application dans GitLab (Préférences, Applications), décochez « Confidential », cochez `api`, et donnez l'adresse exacte du site comme redirection. Pour préremplir l'identifiant, construisez avec `VITE_GITLAB_CLIENT_ID`. Cet identifiant est public.

## Mes projets

Le site s'ouvre sur « Mes projets » : une carte par musique enregistrée dans ce navigateur, la dernière modifiée en premier. Dans le studio, un clic sur « FreeBand » (ou la flèche, sur téléphone) y ramène. Le menu « … » d'une carte exporte ou efface le projet. « Importer » accepte un projet exporté, ou des sons pour en créer un.

**Image du projet.** Le bouton image de la carte, une image glissée sur la carte, ou Menu, Projet, « Ajouter une image au projet ». Elle est recadrée en carré au centre et réduite à 640 pixels. Elle voyage avec la musique : salon, export et dépôt GitLab. Sans image, la carte montre l'arrangement en miniature.

## Participants

Le bouton aux deux silhouettes, en haut à droite, montre qui a modifié la musique et sur quelles pistes. Dans un salon, il montre aussi qui est en ligne et ce que chacun fait. La liste suit le projet : export, salon, dépôt. Elle contient le nom choisi à la première visite et un identifiant tiré au hasard, propre au navigateur. Les changements faits avant cette version n'y figurent pas.

## Effets

Le bouton Fx d'une piste, ou la touche E, ouvre le rack : une carte illustrée par effet, dans l'ordre où le son les traverse. 37 effets, rangés par famille : voix (correction de justesse, hauteur, doubleur), timbre, dynamique, saturation, modulation, espace et stéréo.

- **Boutons** : glissez vers le haut ou le bas, Maj pour plus de finesse, double-clic pour la valeur par défaut. Le clic droit propose d'automatiser le réglage.
- **Presets** : les flèches passent de l'un à l'autre. « Enregistrer » garde les vôtres dans ce navigateur, pour tous vos projets. Ils s'exportent et s'importent en fichier, un par un ou tous ensemble.

## Exporter

| Format | Pour quoi |
| --- | --- |
| MP3 256 kbit/s | Lu partout, 6 fois plus léger qu'un WAV 16 bits |
| M4A 192 kbit/s | 8 fois plus léger, plus fidèle que le MP3 à poids égal. Absent de Firefox |
| OGG 192 kbit/s | Le meilleur son pour son poids, moins bien accepté |
| WAV 16, 24 ou 32 bits | Sans perte, lourd |
| Projet FreeBand | Pistes et réglages, à rouvrir avec « Importer » |

Le MP3 est écrit par [lamejs](https://github.com/zhuker/lamejs) (LGPL-3.0), chargé seulement à l'export.

## Paroles et notes

Le bouton page de la barre du haut (l'onglet crayon sur téléphone) ouvre un texte libre, enregistré avec le projet : 20 000 caractères au plus. Dans un salon, tout le monde le voit. Écrivez-y à tour de rôle : si deux personnes tapent au même instant, le dernier texte reçu gagne.

## Jouer à plusieurs, en direct

1. Menu, Collaboration, Salon en direct, « Créer un salon ». Votre nom est celui donné à la première visite ; il se change au même endroit.
2. Envoyez le code (`abcd-efgh-jkmn`) ou le lien aux autres.
3. Ils collent le code et choisissent « Rejoindre le salon ». La musique du salon s'ouvre chez eux ; leur projet précédent reste dans Projets.

Chaque modification et chaque son arrive chez tous. Le curseur, le nom et l'activité de chacun s'affichent dans l'arrangement et le piano roll. Annuler ne touche que votre propre travail. La lecture et la boucle restent personnelles.

**Limites.** 6 personnes et 200 Mo de sons par défaut. La personne qui crée le salon peut régler de 2 à 8 personnes et de 10 à 1000 Mo.

**Coupure.** Une copie de la musique est enregistrée dans votre navigateur, puis FreeBand cherche le salon. Vous pouvez continuer à travailler. Au retour, si les deux versions ont changé, un tableau montre les écarts piste par piste : réunir, garder la vôtre ou prendre celle du salon. Les copies sont dans Projets : cinq par musique au plus, dans la même limite de taille.

**Vie privée.** Le code donne accès à la musique : ne l'envoyez qu'aux personnes voulues. Les membres et les services de connexion voient votre adresse IP. La musique ne passe par aucun serveur.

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
| E | Ouvrir ou fermer les effets |
| Ctrl+Z, Ctrl+Maj+Z | Annuler, rétablir |
| Ctrl+D, Ctrl+C, Ctrl+V, Suppr | Dupliquer, copier, coller, supprimer |
| Ctrl + molette | Zoomer |
| Alt en glissant | Ignorer la grille |

Sur une courbe d'automation, chaque point affiche sa valeur, et le pointeur celle qu'un clic poserait : clic pour poser un point, Alt + clic pour l'effacer, Maj + clic pour passer de rampe à palier. Dans la règle, glissez dans la bande du haut pour définir la boucle.

## Documentation

- [Architecture](docs/ARCHITECTURE.md) : modules, format de projet, fusion, protocoles, sécurité.
- [Tests et limites](docs/TESTS-ET-LIMITES.md) : ce qui est vérifié, ce qui ne l'est pas, limites connues.
