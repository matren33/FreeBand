# Architecture

## Principe

Trois couches, avec des dépendances dans un seul sens. Le modèle ne connaît ni le son, ni le réseau, ni l'interface.

```
            ui/  (Preact + canvas)
             |
          state/studio.ts        seul point de contact de l'interface
      _______|________________________________
     |            |            |              |
  audio/       storage/     gitlab/         p2p/
  Web Audio    IndexedDB    API REST        WebRTC
     |          OPFS           |              |
     |____________|____________|______________|
                        |
                     model/      format, validation, fusion, delta
```

## Arborescence

```
public/worklets/
  limiter.js          limiteur à anticipation (AudioWorklet, direct et hors ligne)
  effects.js          porte, dé-esseur, bitcrusher, transitoires, hauteur, justesse
  recorder.js         capture PCM datée à l'échantillon
  ticker.js           réveil du planificateur (Worker)
src/model/
  schema.ts           types de project.json, annotations, pointeurs
  params.ts           bornes et unités des effets et instruments
  validate.ts         liste blanche appliquée à toute donnée externe
  canonical.ts        sérialisation déterministe
  merge.ts            fusion à trois voies par entité
  people.ts           participants : qui a modifié quelles pistes
  delta.ts            différence et application entre deux états
  commands.ts         opérations d'édition pures
  sounds.ts           sons prêts à jouer (piano, guitare, basse…)
  routing.ts          bus, solo, boucles de routage
src/audio/
  engine.ts           transport, boucle, métronome, jeu en direct
  scheduler.ts        notes, clips, fondus et automation dans une fenêtre de temps
  graph.ts            pistes, bus, master
  effects.ts          les 37 effets, par nœuds standard ou par effects.js
  instruments.ts      synthé, clavier FM, corde pincée, batterie
  pluck.ts            modèle de corde de Karplus-Strong
  recorder.ts         micro et ligne
  render.ts           rendu hors ligne, pistes séparées
  wav.ts  ogg.ts  mp3.ts  m4a.ts   encodeurs
src/gitlab/
  provider.ts         contrat RepositoryProvider
  api.ts              implémentation GitLab REST v4
  auth.ts             PAT, OAuth PKCE, coffre chiffré
  files.ts            arborescence du dépôt, identifiants de blob
  sync.ts             lecture, fusion, commit, MR, versions
src/p2p/
  protocol.ts         messages et trames
  session.ts          poignée de main, transfert, reprise, brouillons
  webrtc.ts           connexion, codes à copier
  live.ts             salon en direct : hôte, invités, présence, reprise
  room.ts             code, chiffrement et boîtes aux lettres du rendez-vous
  mqtt.ts             rendez-vous par des relais MQTT publics
  transfer.ts         transfert de médias par morceaux, avec reprise
  partials.ts         réceptions partielles
src/storage/          projets, médias, copies de sécurité, archive zip
src/state/            magasin observable et contrôleur
src/ui/               écrans
```

## Format de projet

Le dépôt Git et l'archive zip ont la même forme :

```
project.json                      document canonique
annotations/<id>.json             un fichier par commentaire
assets/<sha256>.<ext>             média de petite taille
assets/<sha256>.<ext>.ptr.json    pointeur vers un média lourd
.gitattributes
```

Les types complets sont dans [schema.ts](../src/model/schema.ts). Extrait réel :

```json
{
  "id": "trk_4m1x8c0vq2ne",
  "kind": "instrument",
  "clips": [
    {
      "duration": 15360,
      "id": "clp_9r3t5w7y1a2b",
      "kind": "midi",
      "notes": [
        {"duration":480,"id":"n_0a1b2c3d4e5f","pitch":60,"tick":0,"velocity":100}
      ]
    }
  ]
}
```

Choix qui rendent le fichier stable :

| Choix | Raison |
| --- | --- |
| Temps musical en ticks entiers, 960 par noire | Aucun flottant qui varie d'une machine à l'autre |
| Durée des clips audio en secondes | Changer le tempo ne coupe pas une prise |
| Clés triées, entités triées par `id` | Déplacer un clip ne déplace pas son bloc dans le fichier |
| Une note ou un point par ligne | Un changement donne une ligne de diff |
| Ordre d'affichage dans un champ `order` fractionnaire | Déplacer une piste ne modifie que cette piste |
| Image du projet dans `cover`, en `data:` (JPEG, PNG ou WebP, 150 000 caractères au plus) | Elle suit le projet par tous les chemins, sans fichier à part |
| Ni date, ni état d'interface | Deux projets égaux donnent deux fichiers identiques |

## Fusion

Git fusionne des lignes. FreeBand fusionne des entités, avec l'ancêtre commun comme référence. Le même code sert pour GitLab et pour le P2P.

| Situation | Résultat |
| --- | --- |
| Un seul côté a changé | Ce changement est pris |
| Champs différents d'un même clip | Les deux changements sont pris |
| Même réglage changé des deux côtés | Le réglage local reste, un avis s'affiche |
| Même clip audio déplacé, rogné ou remplacé des deux côtés | Les deux prises sont gardées. L'autre va sur une piste parallèle muette, avec un marqueur `conflict` |
| Notes différentes d'un même clip MIDI | Réunies note par note |
| Même note changée des deux côtés | Les deux clips sont gardés |
| Supprimé d'un côté, modifié de l'autre | La version modifiée reste |
| Boucle de bus créée par la fusion | La piste concernée est renvoyée au master |
| Commentaires | La date la plus récente gagne, les réponses sont réunies |

`.gitattributes` marque `project.json` avec `-merge` : une fusion textuelle peut réussir et donner un projet musicalement faux.

L'annulation est vidée après une fusion. Sans cela, annuler puis synchroniser effacerait le travail des autres.

## Moteur audio

```
clip audio ─ gain et fondus ─┐
notes ─ voix ────────────────┴─ entrée ─ effets ─ fader ─ panoramique ─ mute ─┬─ bus ─┐
                                                                              └───────┴─ master
master ─ effets ─ fader ─ limiteur ─ sortie
métronome ─ retard égal au limiteur ─ sortie (absent des exports)
```

- **Horloge.** `AudioContext.currentTime` seulement. Un Worker réveille le planificateur toutes les 25 ms, qui programme 200 ms d'avance.
- **Boucle.** Chaque tour est un segment programmé avant la fin du précédent.
- **Export.** `OfflineAudioContext` avec le même graphe et le même planificateur que la lecture.
- **Limiteur.** Anticipation de 5 ms, plafond garanti à l'échantillon. L'export retire ce retard.
- **Enregistrement.** AudioWorklet, WAV 24 bits. `MediaRecorder` est écarté : il compresse avec perte et ne date pas le premier échantillon.
- **Latence.** Compensation = latence de sortie + limiteur + latence d'entrée annoncée + correction manuelle. Elle est écrite dans `offsetSec`, donc rien n'est coupé dans le fichier.
- **OGG.** Opus par WebCodecs, conteneur Ogg écrit en TypeScript.

## Synchronisation GitLab

### Pourquoi l'API Commits et pas Git

Vérifié sur GitLab.com le 23 décembre 2026, depuis une autre origine :

| Service | CORS | Conséquence |
| --- | --- | --- |
| `/api/v4/*` | autorisé | Utilisé pour tout |
| `/oauth/token` | autorisé | PKCE possible sans serveur |
| Téléchargement de paquets génériques | autorisé | Utilisé pour les médias lourds |
| Git HTTP (`*.git/info/refs`) | absent | Un Git en WASM exigerait un proxy |
| Git LFS (`info/lfs/objects/batch`) | absent | Envoi LFS impossible depuis une page |

### Médias lourds

Jusqu'à 2 Mo (réglable), le média entre dans Git. Au-delà, il part dans le registre de paquets du projet et Git garde un pointeur. Les médias placés sous Git LFS par un ordinateur sont lus par `?lfs=true`, mais ce chemin n'a pas été essayé avec un vrai dépôt LFS.

### Envoi

1. Lire la tête de la branche. Si elle a avancé, fusionner d'abord.
2. Comparer les identifiants de blob calculés localement avec l'arbre distant : seuls les fichiers changés partent.
3. Envoyer les médias, par lots de 14 Mo au plus.
4. Envoyer le document, avec `last_commit_id` comme verrou sur `project.json`.
5. Relire la branche. Si quelqu'un a écrit pendant l'envoi, la prochaine synchronisation relit tout.

### Merge Request en conflit

L'API Commits ne crée pas de commit à deux parents. « Fusionner la musique » procède ainsi :

1. Fusion par entité de la cible, de la source et de leur ancêtre, dans le navigateur.
2. Copie de l'ancienne tête dans `backup/<branche>-<sha>`.
3. **Réécriture de la branche source** : tête de la cible, plus un commit au contenu fusionné.

La Merge Request devient fusionnable. Rien n'est écrit avant la confirmation. L'opération échoue si la branche source est protégée contre la réécriture.

## Salon en direct

### Se trouver

Le code a 12 caractères tirés au hasard, soit 59 bits. PBKDF2 (300 000 tours) en tire une clé AES-GCM et un nom de sujet. Les navigateurs s'échangent leurs offres WebRTC sur ce sujet, chiffrées, par des relais MQTT publics en WebSocket : `broker.emqx.io` et `broker.hivemq.com`, utilisés en même temps. Un relais voit une adresse IP, un nom de sujet et du texte chiffré. La liste se change dans Réglages.

Ensuite tout passe par WebRTC, sans relais.

### Rester d'accord

Les connexions forment une étoile. L'hôte, d'abord la personne qui a créé le salon, donne un ordre unique aux modifications.

```
invité                          hôte                        autres invités
|-- join {nom} ----------------->|
|<-- welcome {état, limites} ----|
|-- edit {n, ops} -------------->|  range, applique
|<-- ops {auteur, n, ops} -------|-- ops {auteur, n, ops} ---->|
|-- have {sha256} -------------->|-- want ... puis have ------>|
|<-- check {hash} ---------------|-- check {hash} ------------>|
|-- agree, ou resync ----------->|
```

- Chacun garde l'état ordonné par l'hôte, et par-dessus ses modifications sans réponse. L'écran réagit donc tout de suite, et tous arrivent au même état. Voir `Replica` dans [live.ts](../src/model/live.ts).
- Une modification reçue vise un état qui a pu changer. Une cible supprimée est sautée, un clip déplacé à deux endroits n'existe qu'une fois, et le résultat repasse par la validation complète.
- Toutes les cinq secondes s'il y a eu un changement, l'hôte envoie une empreinte. Un invité qui ne la retrouve pas redemande l'état entier.
- Les limites de personnes et de taille sont appliquées par l'hôte. Un son refusé reste dans une copie locale de son auteur.
- Un geste à la souris n'envoie que ses écarts. L'annulation applique l'inverse de son propre changement sur l'état actuel.

### Perdre et retrouver le salon

- L'hôte qui part désigne son successeur. S'il disparaît sans prévenir, les invités le constatent après 12 secondes et le plus ancien prend sa place, avec le même code.
- Si deux hôtes tiennent le même code, celui qui a le moins de membres rejoint l'autre.
- La base de comparaison est le dernier état dont les deux côtés ont confirmé l'empreinte. Un hôte isolé ne la fait jamais avancer seul : sinon son travail passerait pour déjà partagé, et serait perdu au retour.
- Au retour : un seul côté a changé, le raccord est automatique. Les deux ont changé, la [comparaison](../src/model/compare.ts) s'affiche. Après une coupure de moins de 30 secondes sans conflit, la réunion se fait sans question.
- Une copie est prise à chaque coupure, à chaque départ et avant tout raccord.

## Échange de brouillons

Un seul canal WebRTC fiable et ordonné. Tout contenu est désigné par son SHA-256.

```
A                                   B
|-- hello {projet, instantanés} --->|
|<-- hello --------------------------|
|-- draft {blob, base, hash} ------>|
|<-- want {sha256, offset} ---------|   offset > 0 : reprise
|== morceaux de 16 Kio ============>|
|-- sent -------------------------->|   SHA-256 complet vérifié
|<-- want (médias manquants) -------|
|                                    |   pré-écoute, puis fusion
|<-- ack {hash} ---------------------|   hash devient une base commune
```

- **Delta.** Si les deux pairs ont un instantané commun, seul le delta circule. Après application, l'empreinte de l'état complet doit être égale à celle de l'expéditeur, sinon l'état entier est redemandé.
- **Reprise.** Chaque mébioctet complet est écrit sur disque. La reprise marche après une coupure ou un rechargement.
- **Débit.** L'envoi attend quand le tampon dépasse 1 Mio.
- **Accès.** Un pair ne peut demander que les contenus proposés dans un brouillon.

Connexion par copier-coller d'une invitation et d'une réponse : aucun service de rendez-vous. Un salon en direct peut aussi se trouver par un dépôt GitLab lié, avec les notes chiffrées d'un ticket confidentiel, effacées à la fermeture.

L'interface `Mailbox` de [room.ts](../src/p2p/room.ts) permet d'ajouter un autre rendez-vous. Les serveurs ICE sont réglables. Par défaut, deux serveurs STUN publics (Google et Cloudflare) voient votre adresse IP.

## Sécurité

| Risque | Protection |
| --- | --- |
| Script injecté par un nom ou un commentaire | Texte rendu comme nœud texte, aucun `innerHTML`, liens limités à `https:`, CSP `script-src 'self'` |
| Projet piégé | Reconstruction champ par champ, bornes, refus de `__proto__` |
| Archive piégée | Liste blanche des chemins, taille maximale |
| Média altéré | SHA-256 vérifié à chaque réception |
| Jeton dans un commit | Le jeton n'est pas dans l'état versionné. Un motif de jeton dans un texte bloque l'envoi |
| Jeton envoyé ailleurs | Lié à l'instance qui l'a émis, en-tête `Authorization` retiré par le navigateur lors d'une redirection vers un autre domaine |
| Jeton lu sur le disque | `sessionStorage` par défaut. Sur demande : AES-GCM, clé dérivée par PBKDF2 (600 000 tours) |
| Lien de partage hostile | Aucune requête avant votre accord |
| Interception d'un brouillon | DTLS, plus un code de sûreté à comparer de vive voix |
| Intrus ou relais malveillant dans un salon | Offres WebRTC chiffrées et authentifiées avec le code. Sans le code, impossible d'en proposer une |
| Membre malveillant | Chaque modification est validée comme un projet importé. Mais un membre peut tout modifier ou effacer : les copies locales servent à revenir en arrière |

Un script malveillant sur la même origine reste capable de lire un jeton déverrouillé. Aucune application sans serveur ne peut l'empêcher.

**Permissions.** Le micro et le MIDI sont demandés au premier usage, jamais au chargement. Le micro est coupé à la fin de chaque prise.

**COOP et COEP.** Inutiles ici : les blocs audio sont transférés par `postMessage`, sans `SharedArrayBuffer`. C'est ce qui permet GitHub Pages, où les en-têtes ne sont pas réglables. Un module WASM à plusieurs fils les exigerait.
