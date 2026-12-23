# Tests et limites

## Tests automatiques

`npm test` : 101 tests, sans navigateur.

| Domaine | Vérifié |
| --- | --- |
| Format | Sérialisation indépendante de l'ordre, aller-retour stable, une ligne par note |
| Validation | Clés inconnues, `__proto__`, extensions, caractères invisibles, chemins de pointeur |
| Fusion | Changements indépendants, prises en conflit, notes, suppressions, boucles de bus, convergence de deux pairs |
| Audio | Justesse et déclin des cordes, en-tête WAV, CRC et pages Ogg, plafond du limiteur, notes programmées une seule fois |
| GitLab | Envoi, clone, éditions concurrentes, Merge Request réécrite, média altéré, jeton bloqué, PKCE (RFC 7636) |
| Brouillons | Transfert, delta, reprise après coupure, corruption, contenu non proposé |
| Salon | Convergence de trois personnes qui modifient en même temps, sons relayés, limites, curseurs, changement d'hôte, deux hôtes, hôte isolé, raccord au retour |
| Copies | Taille bornée par musique, sons communs comptés une fois |

`npm run test:e2e` : 55 essais dans Edge, sur la version de production servie dans un sous-dossier. Écran « Mes projets », image d'un projet (recadrage, archive, fichier refusé), effacement, export et réimport. Paroles. Chacun des 37 effets rendu seul, rack, presets. MP3 et M4A relus. Lecture et boucle, montage à la souris, dépôt de fichiers audio, menus, instruments joués à l'écran et au clavier, prise sans MIDI, export WAV et Ogg relu, valeurs mesurées des fondus et de l'automation, enregistrement avec un micro simulé, rechargement, nom demandé à la première visite, écran de chargement, balises de l'aperçu de lien, commentaire hostile, liaison WebRTC entre deux profils, écran de 390 px. Un salon de trois personnes, avec un relais MQTT local : création, code, modifications croisées, liste des participants, curseurs, son partagé, coupure, copie, comparaison, départ de l'hôte, rechargement, lien.

Essayé une fois avec les vrais relais publics, deux navigateurs sur la même machine : salon créé en 0,9 s, rejoint en 1,4 s.

Essayé une fois à la main dans Firefox 162 : démarrage, lecture, export WAV. Lecture anonyme de l'API de GitLab.com : réponse reçue, sans blocage CORS ni CSP.

## À vérifier à la main

Ces points n'ont pas été essayés avec un vrai compte ou un vrai appareil.

| Essai | Attendu |
| --- | --- |
| Créer un dépôt, synchroniser, ouvrir sur un second appareil | Même projet, médias présents |
| Média de plus de 2 Mo | Pointeur dans Git, fichier dans le registre de paquets |
| Deux personnes modifient, puis synchronisent | La seconde récupère, fusionne, puis envoie |
| Fork, Merge Request, « Fusionner la musique » | Branche `backup/…` créée, Merge Request sans conflit |
| Connexion OAuth, puis attente de plus de deux heures | Jeton renouvelé sans nouvelle connexion |
| Salon entre deux connexions Internet différentes | Connexion en moins de 15 s |
| Salon par le dépôt GitLab, sur deux réseaux différents | Connexion en moins de 30 s |
| Salon de six personnes avec un son de 50 Mo | Le son arrive chez tous, les modifications restent fluides |
| Wi-Fi coupé pendant deux minutes dans un salon, travail des deux côtés | Copie dans Projets, puis comparaison |
| Réseau d'entreprise ou 4G | Message clair, puis connexion avec un serveur TURN |
| Couper le réseau pendant un transfert de 50 Mo, reconnecter | Le transfert reprend |
| Enregistrer un clic en jouant le métronome au casque | Écart inférieur à 10 ms après réglage |
| Clavier MIDI branché puis débranché pendant une prise | Aucune note bloquée |
| Safari sur iPhone et Chrome sur Android | Lecture, enregistrement, export WAV |

### Régler la latence

1. Créez un projet, activez le métronome, branchez un casque et approchez-le du micro.
2. Enregistrez quatre mesures.
3. Zoomez : mesurez l'écart entre un clic enregistré et la grille.
4. Entrez cet écart dans Réglages, Correction de latence. Positif si la prise est en retard.

## Limites connues

### Salon et échange direct

- Les deux relais publics par défaut sont gratuits et sans garantie. S'ils tombent tous les deux, on ne peut plus entrer dans un salon ; ceux qui y sont restent reliés. Mettez votre propre relais dans Réglages pour vous en passer.
- Rien n'est stocké en ligne : un salon n'existe que tant qu'une personne y est.
- L'hôte envoie chaque son à tous. Avec six personnes et une connexion lente, un gros fichier prend du temps.
- Si deux personnes changent le même réglage au même instant, la dernière reçue par l'hôte gagne.
- La liste des participants repose sur le nom que chacun se donne : ce n'est pas une preuve d'identité. La même personne sur deux navigateurs y figure deux fois.
- Tous les membres d'un salon doivent avoir la même version de FreeBand : sinon, un message demande de recharger la page.
- Le salon synchronise le projet, pas le son en direct : on n'entend pas les autres jouer.
- Sans serveur TURN, la connexion échoue derrière un NAT symétrique ou un pare-feu qui bloque UDP. Un serveur TURN se loue ou s'installe, puis s'ajoute dans les réglages.
- Chaque pair voit l'adresse IP de l'autre.
- Les deux pages doivent rester ouvertes. Un téléphone qui met l'onglet en veille coupe la liaison.
- Un média est chargé entier en mémoire. Limite : 512 Mo.

### GitLab

Chiffres de la documentation de GitLab.com en décembre 2026 :

- 10 Gio par projet gratuit, LFS compris.
- 300 Mo par requête de commit. Au-delà de 20 Mo, trois requêtes par 30 secondes. FreeBand envoie des lots de 14 Mo.
- 5 Go par fichier dans le registre de paquets. Une instance privée peut fixer une autre valeur.

Limites propres à FreeBand :

- Le registre de paquets doit être actif sur le projet, avec un rôle Developer au minimum.
- Un pointeur créé dans un fork vise le registre de ce fork. Si le fork est supprimé après la fusion, le média lourd disparaît. Gardez le fork, ou réglez la limite pour garder ces médias dans Git.
- Les médias inutilisés ne sont jamais retirés du dépôt : une autre branche peut en avoir besoin.
- La réécriture d'une branche ne vérifie pas une écriture faite dans la dernière seconde. La branche `backup/…` contient l'état lu.

### Audio

- Sur mobile, la latence de sortie dépasse souvent 40 ms, et bien plus en Bluetooth. Enregistrez avec un casque filaire, et sans retour direct.
- Safari n'annonce pas toujours la latence de sortie. La correction manuelle est alors nécessaire.
- Les médias décodés occupent environ 23 Mo par minute stéréo à 48 kHz. Un téléphone peut fermer l'onglet au-delà de quelques dizaines de minutes de son.
- Le compresseur est celui du navigateur : il ajoute un gain automatique et environ 6 ms de retard, non compensé entre les pistes.
- Correction de justesse, hauteur, octaveur et doubleur retardent le son de 6 à 30 ms, non compensés. Ils suivent une voix ou un instrument qui joue une note à la fois ; un accord sort moins net.
- Un MP3 commence par environ 25 ms de silence, propre au format. Pour une boucle, exportez en WAV, OGG ou M4A.
- L'export M4A demande un encodeur AAC, fourni par Edge et Chrome sous Windows et macOS. Sinon, un message propose le MP3.
- Deux navigateurs différents ne donnent pas un rendu identique au bit près. Deux exports dans le même navigateur ne diffèrent que par l'arrondi, sous -120 dBFS.
- L'export OGG exige WebCodecs avec Opus. Sinon, exportez en WAV.
- L'édition d'un clip pendant la lecture relance sa piste, avec une courte coupure.
- La fréquence des médias n'est pas conservée au rendu : tout sort en 48 kHz.

### Stockage local

- Le navigateur peut effacer les données d'un site peu utilisé, surtout Safari après sept jours sans visite. Synchronisez ou exportez le projet.
- La page n'a pas de service worker : il faut le réseau pour l'ouvrir, pas pour travailler ensuite.
- Deux onglets sur le même projet s'écrasent : un avis s'affiche, et le dernier enregistré gagne.
