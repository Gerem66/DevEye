# Tableau blanc : dessiner à plusieurs avec Excalidraw

Des schémas à main levée, dans l'éditeur [Excalidraw](https://excalidraw.com)
(MIT), dessinés à plusieurs en même temps : chacun voit les traits et le
curseur des autres au fil du geste. Un tableau appartient à un espace, se
partage vers un autre, se copie, se déplace comme un élément de Notes, et se
relie à des projets. C'est une feature de grille (carte d'accueil + panneau).

Documents voisins : [Docs/LIVE.md](../../Docs/LIVE.md) (la voie de poussée et
ses destinataires), [Docs/SHARING.md](../../Docs/SHARING.md),
[Docs/QUOTAS.md](../../Docs/QUOTAS.md),
[Docs/SECURITY_MODEL.md](../../Docs/SECURITY_MODEL.md),
[Docs/DEBUG.md](../../Docs/DEBUG.md).

## D'où vient l'éditeur

L'éditeur est celui d'[Excalidraw](https://github.com/excalidraw/excalidraw),
un logiciel libre sous licence MIT, installé depuis son paquet npm
`@excalidraw/excalidraw` (0.18.1). Seul son repli vers un CDN de polices est
remplacé au build (voir « Aucune requête vers un tiers »). Le module y ajoute
ce qu'Excalidraw laisse à l'application qui l'intègre : la séance partagée et sa
fusion, l'enregistrement scellé, les images au magasin d'objets, le partage
entre espaces et la liaison aux projets. La grille le dit sous les tableaux, le
menu de l'éditeur porte un lien « À propos d'Excalidraw » vers son dépôt, et
l'onglet Crédits de l'« À propos » de DevEye le cite avec sa licence.

## Le modèle

Un **tableau** porte un titre et une **scène** : la liste des éléments
d'Excalidraw (formes, flèches, textes, traits, images), chacun avec son
identifiant, sa `version` et son `versionNonce`. Les éléments supprimés restent
dans la scène un jour, le temps qu'un participant en retard ne les fasse pas
revenir, puis l'écriture suivante les retire.

Les **images** collées dans un tableau ne vivent pas dans la scène : un élément
image n'y porte que l'identifiant de son fichier (`fileId`), et les octets vont
au magasin d'objets. Une image qu'aucun élément ne montre plus est marquée
orpheline et retirée au bout d'un jour, ce qui laisse à une annulation le temps
de la faire revenir.

Le **fond** et le **thème** d'un tableau sont communs à tous ses
participants. Un membre qui peut écrire les choisit dans le menu d'Excalidraw
ou dans l'onglet Général des réglages du tableau ; ils s'enregistrent et
changent en direct chez les autres. Sans choix, le fond est celui d'Excalidraw
et le thème celui du profil de chacun.

L'onglet **Général** des réglages, en tête de leur navigation, porte aussi le
titre, la copie (« Dupliquer », qui ouvre la copie) et la suppression : l'en-tête
de l'éditeur ne garde que le titre en place et les boutons Exporter et Réglages.

Un **aperçu** (une vignette WebP de quelques dizaines de kilo-octets) est
produit par le navigateur d'un auteur quand il quitte le tableau, et toutes les
deux minutes pendant qu'il dessine. La grille le montre renversé quand le
tableau s'affiche en sombre, comme le canevas d'Excalidraw.

## Dessiner à plusieurs

Le serveur fait autorité, sur le modèle du Jeu de la vie : il tient en mémoire
une **séance** par tableau ouvert, fusionne ce que les participants envoient et
rediffuse ce qui l'a emporté.

- Ouvrir un tableau, c'est entrer dans sa séance (`whiteboard.join`) : la scène
  telle que le serveur la tient, les participants, le droit d'écrire.
- Chaque changement local part en **poussée** (`whiteboard.push`) : les seuls
  éléments dont la version a dépassé celle que le serveur connaît, cent
  millisecondes au plus après le geste.
- La **fusion** suit la règle d'Excalidraw : la version la plus haute
  l'emporte, et à version égale le `versionNonce` le plus petit. Une poussée qui
  n'apporte rien ne change rien.
- Ce qui l'emporte repart vers tous les participants, l'auteur compris, en
  **trame numérotée**. Un numéro qui saute dit qu'une trame s'est perdue (une
  socket en retard en perd sans prévenir) : le client rentre dans la séance et
  refusionne.
- Les **curseurs** sont ceux de DevEye, avec leur cadence, leur glissement,
  leur bulle et le réglage « Curseurs des autres » : la scène leur sert de
  surface (`useLiveCursorSurface`), si bien qu'un point désigne le même dessin
  chez chacun, quel que soit son déplacement ou son zoom. Ils circulent dans le
  canal du tableau, où `whiteboard.join` assied la connexion
  (`ctx.live.joinCursors`) : un participant venu d'un autre espace y voit les
  autres.
- La **sélection** et le **laser** allumé partent en commande postée, sans
  réponse attendue, à chaque changement ; elle vaut aussi signe de vie toutes
  les huit secondes. Un participant muet vingt secondes est retiré de la
  séance. Le cadre de ce qu'un participant a sélectionné et sa traînée laser
  prennent la couleur de son compte, comme son curseur et son avatar dans
  l'en-tête du tableau.
- La scène s'écrit en base deux secondes après la dernière modification, au
  moins toutes les quinze secondes pendant qu'on dessine, au départ du dernier
  participant et à l'arrêt du serveur. L'écriture compare la version en base :
  si quelqu'un a écrit entre-temps (un autre serveur sur la même base), sa
  scène est fusionnée à celle de la séance avant de réécrire.
- Les trames ne vont qu'aux **participants**, salle par salle : un tableau
  partagé ouvert depuis un autre espace reçoit les siennes, et un membre à qui
  son rôle masque le tableau ne reçoit rien.

Un membre en lecture seule entre dans la séance, voit tout en direct et montre
son curseur ; Excalidraw s'ouvre en mode vue, et ses poussées seraient
refusées.

Une place se ferme quand son participant perd le droit de suivre le tableau :
il quitte l'espace, son rôle ne le lit plus, le tableau lui est fermé, ou le
partage vers son espace est retiré. Un trait envoyé depuis un autre espace que
celui du tableau relit ce droit aussitôt ; un participant qui ne fait
qu'écouter le perd au plus cinq secondes après, et son écran le dit.

Les séances vivent dans le processus : deux serveurs sur la même base ne
voient chacun que leurs participants, et ne s'écrasent pas pour autant.

## Les images

Une image arrive par `whiteboard.fileAdd`, une à la fois, en data URL :

1. le base64 est décodé strictement et les premiers octets doivent dire le
   format annoncé (PNG, JPEG, WebP, GIF ou SVG, 4 Mo au plus, la limite
   d'Excalidraw) ;
2. une image déjà reçue sur ce tableau répond `created: false` ;
3. l'offre du propriétaire de l'espace d'origine du tableau est vérifiée, puis
   la modération quand le module est installé (empreinte SHA-256, exposition
   privée) ;
4. la ligne est écrite, puis l'objet scellé ; la ligne s'efface si l'objet ne
   s'écrit pas.

Les autres participants l'apprennent par une trame et la demandent
(`whiteboard.files`, quatre mégaoctets par réponse au plus, une image au
moins). Un SVG est affiché dans une balise image : aucun script ne s'y exécute.

L'image d'un tableau chiffré de bout en bout arrive déjà scellée par le
navigateur (`sealed`, en base64) : ni son format ni son contenu ne se
vérifient, et la modération ne la voit pas. Seuls sa taille et le quota
comptent.

## Aucune requête vers un tiers

Le paquet npm d'Excalidraw n'envoie aucune mesure d'audience. Ce qu'il pourrait
demander ailleurs est coupé :

- les **polices** sont servies par DevEye, sous `/assets/excalidraw-<version>/`,
  copiées du paquet au build ; le repli que le paquet prévoit vers un CDN est
  remplacé par ce même dossier (`client/vite/plugins/excalidrawFonts.ts`, le build échoue si sa
  forme change) ;
- les **intégrations web** (vidéos, pages tierces) sont refusées
  (`validateEmbeddable={false}`), l'IA et ses dialogues ne sont pas rendus ;
- le menu principal est celui du module, sans les liens vers les réseaux
  d'Excalidraw ; le bouton « Parcourir les bibliothèques » et les liens de
  l'aide sont masqués ;
- un lien posé sur un élément s'ouvre dans un nouvel onglet, sans accès à la
  page, et seulement en `http(s)` ;
- la politique de sécurité du contenu de DevEye bloque tout le reste (une image
  distante dans un HTML collé, la publication d'une bibliothèque).

Excalidraw et ses morceaux lourds (mermaid, le sous-ensemble de polices de
l'export SVG) ne se chargent qu'à l'ouverture d'un tableau.

## Partage, copie et déplacement

`shareTier: 'perItem'` : un tableau ordinaire se projette dans un autre espace,
où ses membres le dessinent selon leur rôle. Sa scène reste scellée sous la clé
de son espace d'origine. Un tableau chiffré de bout en bout ne se projette
pas, et le serveur ne sait pas le relire : c'est le navigateur qui le copie, le
déplace et le duplique ([plus bas](#copier-déplacer-dupliquer)).

- **Copier** duplique la ligne et ses images : chaque objet est recopié tel
  quel sous une nouvelle clé, le scellé ne dépendant pas du chemin. La copie
  vers une autre instance refuse un tableau qui a des images (elles sont
  restées sur leur serveur) et renvoie vers l'export `.excalidraw` puis
  l'import ; au-delà de 256 Mo d'images, la copie passe par le même chemin.
- **Déplacer** rescelle la ligne sous la clé de l'espace d'arrivée et ne touche
  à aucune image. La séance en cours se ferme d'abord, écrite : ses
  participants quittent le tableau. Le déplacement est refusé quand l'offre du
  propriétaire d'arrivée n'a plus la place.
- **Dupliquer**, dans la vue, copie le tableau dans l'espace actif.

## Projets

Un tableau se relie à un ou plusieurs projets, comme un dépôt ou un dossier :
Projets tient la liaison (`ft_projects_whiteboard_links`) et le tableau n'en
sait rien. Elle se pose dans les deux sens : depuis l'onglet « Tableaux blancs »
d'un projet (choisir un tableau de l'espace, ou en créer un), ou depuis la
section « Projets » des réglages du tableau, qui liste les projets de chaque
espace où il est visible. Un projet confidentiel n'en relie aucun.

Le module offre à Projets deux contrats : `WHITEBOARD_ITEMS_PROVIDER`
(`exists` avant de relier, `labelOf` pour nommer un tableau relié) et
`WHITEBOARD_CLIENT_PROVIDER` (la liste des tableaux, le bloc d'un tableau relié
avec son aperçu et le chemin vers l'éditeur, la tuile de la vue d'ensemble, le
dialogue de création). Supprimer un tableau, ou le déplacer vers un autre
espace, retire ses liaisons (`ctx.items.forget` et le déplacement de l'app).

## Taille et offre

| Ce qui est borné      | Pour toutes les offres                   |
| --------------------- | ---------------------------------------- |
| La scène d'un tableau | 8 Mio de JSON, 20 000 éléments           |
| Une image             | 4 Mo                                     |
| Une poussée           | 500 éléments, 512 Kio par élément        |
| Une séance            | 32 participants, 200 séances par serveur |

Le quota `whiteboard.storage` (octets, flux) compte les scènes, les aperçus et
les images, orphelines comprises, sur tous les espaces du propriétaire. Il se
vérifie à la création, à l'import, à la duplication, à la copie entrante et à
chaque image ; jamais à chaque trait. La séance relit l'usage à l'ouverture
puis toutes les dix minutes : au-delà de la limite, elle écarte les poussées
qui agrandissent la scène et laisse passer celles qui la réduisent. Rien n'est
jamais supprimé. La grille ne montre l'usage qu'à partir de 80 % de la limite.

## Chiffrement

Le titre, la scène (compressée avant scellement) et l'aperçu sont scellés à
l'étage ouvert de l'espace d'origine, lisibles par la séance sans session.
Le fond et le thème restent en clair : ils ne disent rien du dessin.
Les images sont scellées (conteneur `DEVB`) par une clé du module, tirée au sort
au premier démarrage et scellée par la clé du serveur (`ft_whiteboard_key`) :
elles ne dépendent d'aucun espace, si bien que copie et déplacement ne les
rechiffrent pas. Voir [SECURITY_MODEL.md](../../Docs/SECURITY_MODEL.md).

## Tableaux chiffrés de bout en bout

Un tableau peut naître **scellé** (`whiteboard.add` avec `sealed`), et le
reste. Le navigateur tire une clé pour ce tableau, la garde en cellule de
l'étage navigateur (`ft_whiteboard_boards.board_key`, `NULL` pour un tableau
ordinaire) et scelle sous elle tout ce qui dit le dessin :

| Partie       | Ce que le serveur garde                                                    |
| ------------ | -------------------------------------------------------------------------- |
| Le titre     | Un blob scellé ; `title` est vide dans les réponses                        |
| Un élément   | Une **enveloppe** : ce que la fusion lit, et l'élément entier scellé       |
| L'aperçu     | Un blob scellé, rendu à part (`previews.sealed`)                           |
| Une image    | Les octets scellés, liés au pseudonyme qui la range ; `mime` vaut `sealed` |
| Les curseurs | Rien : positions et bulle traversent le canal scellées, sans y rester      |

`whiteboard.join` assied la connexion dans un canal **scellé**
(`joinCursors(clé, { sealed: true })`), où le serveur n'admet ni position ni
bulle en clair. La scène donne à DevEye, avec sa surface, de quoi les sceller
et les rouvrir (`sealLive`, `openLive`) : sous la clé du tableau, liés à
l'identifiant de connexion de l'émetteur, que la séance lit dans la réponse de
`join`. Sans cet identifiant ou sans la clé (session verrouillée, tableau
illisible), la séance n'a pas de canal. La vue retomberait alors sur les
curseurs de la popup, en clair, qui diraient le trait pendant qu'on le
dessine : l'éditeur d'un tableau scellé les coupe tout le temps qu'il est
ouvert (`useLiveCursorsOff`), et seule la surface de sa scène en porte.

L'enveloppe d'un élément ne porte en clair que `id`, `type: 'sealed'`,
`version`, `versionNonce`, `isDeleted`, `index`, `updated` et, pour une image,
un `fileId` que le navigateur tire au sort (celui d'Excalidraw est le SHA-1 de
l'image). Elle est stricte : un champ de plus est refusé. La séance fusionne,
numérote, rediffuse et écrit ces enveloppes comme des éléments, sans rien y
lire.

Le serveur tient la frontière des deux côtés : un tableau scellé refuse tout ce
qui arrive en clair (titre, élément, aperçu, image), un tableau ordinaire
refuse toute enveloppe. Il garde aussi la porte d'une session verrouillée :
entrer dans un tableau scellé, en créer un, le renommer et le supprimer exigent
la session déverrouillée (`locked`), et la liste le cite alors sans même ses
enveloppes (`sealed: { locked: true }`). Ce que l'éditeur ouvert envoie ensuite
(ses éléments, une image, l'aperçu, le fond, le retour à son siège après une
trame perdue) passe pour qui est assis, sans rien redemander : un compte qui
valide chaque action ne pourrait pas dessiner autrement. Le navigateur rend son
siège quand la session se verrouille. Dans un espace partagé, aucune session
n'est dite verrouillée : cette porte ne s'y applique pas, et c'est la clé des
membres, que le navigateur n'ouvre que session déverrouillée, qui garde le
tableau.

Ce que le serveur range reste sous ses propres couches, comme pour un tableau
ordinaire (l'étage ouvert pour la ligne, la clé du module pour les images) :
le sceau du navigateur est dessous.

Un tableau scellé ne naît que là où le serveur ne garde pas la clé de l'étage
navigateur (`ctx.clientTier.current()`, `held`) : sous une clé qu'il garde, il
saurait ouvrir celle du tableau. Deux endroits donc : l'espace personnel d'un
compte chiffré par mot de passe, et un espace partagé dont les tableaux
chiffrés sont passés de bout en bout (voir plus bas).
`WHITEBOARD_SEALED_BOARDS=false` interdit d'en créer sur une instance.
`whiteboard.list` dit le tout par `sealable`, et rien de cela ne touche aux
tableaux qui existent.

Ce que le serveur voit encore d'un tableau scellé : qu'il existe, son fond et
son thème, le nombre de ses éléments, leurs identifiants, versions, ordre et
tailles, lesquels montrent une image, la sélection et le laser de chacun, qui
dessine et quand. Il peut supprimer, retenir ou rejouer une version d'un
élément ; il ne peut ni la lire ni en forger une.

### Dans un espace partagé

Le manifeste déclare `clientTier: { memberKeys: true, covers: 'les tableaux
chiffrés' }` : qui gère l'espace passe ses tableaux chiffrés de bout en bout
depuis l'onglet « Chiffrement » des réglages, que le bouton « Réglages » de la
liste des tableaux ouvre dans un espace partagé, et la clé de l'étage devient
une clé des membres que le serveur ne garde pas (`Docs/SECURITY_MODEL.md`,
« Les clés des membres »). `covers` fait dire à cet onglet que seuls ces tableaux
sont concernés : les tableaux ordinaires restent lisibles par tous les membres
et par le serveur, et la vue ne se ferme pas devant qui n'a pas la clé.

- Tant que le chiffrement n'est pas activé, aucun tableau chiffré ne se crée
  dans l'espace.
- Un membre qui attend la clé voit la liste et ses tableaux ordinaires. Chaque
  tableau chiffré porte la pastille « Chiffré, en attente de la clé », et
  l'ouvrir montre ce qui manque et qui détient la clé (`ClientKeyGate`). Dès
  qu'un détenteur la lui a transmise, l'éditeur s'ouvre seul.
- Lire et écrire restent les droits du rôle : un lecteur tient la même clé
  qu'un rédacteur, et le serveur lui refuse d'écrire.

### Renouveler la clé d'un tableau

La clé de l'étage change quand un membre perd le droit et que la clé des
membres est renouvelée, quand un compte tire une clé neuve, ou quand un
chiffrement retiré est réactivé. L'hôte rescelle alors la cellule `board_key`,
mais la clé du tableau reste celle que l'ancien membre a pu tenir. La ligne
garde donc à part le rang de la clé de l'étage sous laquelle celle du tableau a
été tirée (`key_kid`) : tant qu'il n'est plus le courant et que le serveur ne
garde pas l'étage, le tableau est **à renouveler** (`stale` dans la réponse de
`join`).

- Toute écriture scellée (`push`, `rename`, `setPreview`, `fileAdd`) dit le
  rang sous lequel elle scelle (`kid`). Sous un autre rang que celui du
  tableau, ou sur un tableau à renouveler, elle est refusée : `conflict`, avec
  le détail `staleBoardKey`. Lire reste possible.
- Le serveur ne peut pas tirer la clé suivante. Le navigateur d'un participant
  assis qui peut écrire le fait (`src/contracts/rekey.ts`, `rekeyBoard`) :
  `whiteboard.rekeyBegin` lui donne le tour de la séance (une minute, prolongée
  à chaque image) avec la scène telle qu'elle est ; il rescelle chaque élément,
  le titre, l'aperçu et les images que le dessin montre, celles-ci sous des
  pseudonymes neufs (`whiteboard.rekeyFile`, posées orphelines et hors quota) ;
  `whiteboard.rekey` pose le tout d'un seul geste, que la base refuse si le
  tableau a changé entre-temps. Les images de l'ancienne clé partent aussitôt.
- Les autres participants reçoivent `whiteboard.rekeyed` et relisent le
  tableau. Un second navigateur qui demande le tour pendant ce temps reçoit
  `busy` et réessaie ; une clé qui vaut répond `fresh`.
- Une enveloppe que l'ancienne clé n'ouvrait pas reste telle quelle : personne
  ne la lisait déjà.
- Une séance où l'on dessine relit la clé de l'étage toutes les cinq secondes
  au plus (`KEY_RECHECK_MS`). Un tableau fermé garde son ancienne clé jusqu'à
  la première entrée de qui peut écrire.
- La séance suit le rang sous lequel la scène est écrite en base : si un autre
  serveur branché sur la même base l'a rescellée, elle remplace sa scène par
  celle de la base au lieu d'y récrire d'anciennes enveloppes.

Ce que l'ancien membre a déjà lu lui reste connu. Hors de l'éditeur, renommer
un tableau à renouveler lui tire d'abord une clé neuve (`src/client/rekey.ts`).

### Copier, déplacer, dupliquer

Le plan de copie d'un tableau scellé dit `byClient` (`src/server/copy.ts`) :
l'app ne lit aucune ligne et confie le tableau à `carryBoard`
(`src/client/carry.ts`, le `carryItem` de l'entrée client). Le navigateur
s'assoit dans le tableau, ouvre sa clé, ses éléments et ses images, puis
l'écrit dans l'espace d'arrivée par `whiteboard.add` et `whiteboard.fileAdd` :

- sous une clé neuve quand l'arrivée a des clés de navigateur (un espace
  personnel), si bien que rien de la copie ne s'ouvre sous la clé de
  l'original ;
- en tableau ordinaire quand elle n'en a pas (un espace partagé, même quand
  ses tableaux chiffrés sont de bout en bout : on l'y recrée chiffré), ce que
  la confirmation dit avant.

Il refuse plutôt que d'affaiblir en silence : là où les tableaux scellés sont
interdits (`sealable`), et vers un compte sans chiffrement par mot de passe
depuis un compte qui l'a. Un élément ou une image qui ne s'ouvre pas arrête
tout. Les éléments supprimés et les images qu'aucun élément ne montre ne sont
pas portés. Un tableau écrit à moitié (une image refusée, une annulation) est
retiré de l'arrivée.

**Déplacer** est la même copie, suivie de la suppression de l'original
(`whiteboard.remove`) : si elle échoue, le tableau est aux deux endroits et
l'écran le dit. **Dupliquer**, dans la vue, refait le tableau dans son espace
sous une clé neuve, et son titre ne passe pas par le serveur. L'import chiffré
d'un `.excalidraw` écrit par le même chemin.

`src/contracts/transfer.ts` tient la routine (`openSealedBoard`, `writeBoard`),
jouée par le client et par le parcours d'essai du serveur.

### Dans le navigateur

`src/contracts/sealedBoard.ts` est le codec d'un tableau scellé, sous la clé de
ce tableau (`newItemKey` et `openItemKey` du SDK client). Le client et le
parcours d'essai du serveur passent par lui.

- **Un élément** part en entier, en JSON, compressé au-delà de 1 Ko (un trait à
  main levée est une longue liste de points), lié à son identifiant. À
  l'ouverture, le clair est confronté à ce que l'enveloppe dit : identifiant,
  version, `versionNonce`, suppression, ordre, date, présence d'une image. Une
  enveloppe qui ne s'ouvre pas ou qui ment n'est pas dessinée, et l'éditeur
  dit combien sont dans ce cas.
- **Une image** part avec son type et son identifiant chez Excalidraw dans le
  clair scellé, sous un pseudonyme tiré au hasard (un condensé de
  l'identifiant confirmerait une image connue). Le pseudonyme voyage dans
  l'enveloppe de l'élément qui la montre : un autre onglet l'apprend en
  l'ouvrant, et le dernier lu gagne. Une image rendue sous le pseudonyme d'une
  autre ne s'ouvre pas.
- **Le titre et l'aperçu** sont scellés tels quels. L'aperçu rouvert n'est
  accepté que s'il est une image PNG ou WebP.
- **Une position de curseur ou une bulle** (`sealLive`) est liée à
  l'identifiant de connexion de qui l'envoie : rouverte au nom d'un autre
  participant, elle ne s'ouvre pas.

La séance (`src/client/session.ts`) n'entre dans un tableau scellé qu'avec sa
clé. Session verrouillée, elle rend son siège et n'envoie plus rien, et
l'éditeur se couvre d'un voile qui propose de déverrouiller ; ce qui n'était
pas encore parti part au déverrouillage. Tant qu'un tableau scellé est ouvert,
la session ne se verrouille pas d'elle-même (`useSecrecyHold`). Une clé que ce
navigateur n'ouvre pas donne l'état `unreadable` : rien ne s'affiche, rien ne
part. Les clés que l'onglet tenait avant l'invite du mot de passe peuvent dater
d'un autre mode du compte : celles qu'il tient après elle ont le dernier mot.
Quand `join` dit la clé à renouveler à qui peut écrire, la séance passe par
l'état `renewing` : elle garde ses traits, tire la clé neuve, puis rentre et
les envoie sous elle. Un échec se reprend seul, de plus en plus espacé, et
l'éditeur le dit à partir du deuxième.

L'écran propose « Nouveau tableau chiffré » et l'import chiffré d'un
`.excalidraw` là où `sealable` le permet, à un compte chiffré par mot de passe
dont l'onglet tient ou peut ouvrir la clé de l'étage. Une pastille dit, sur
chaque tableau scellé, qui en garde la clé, ou qu'elle est attendue. Le titre ne se lit qu'ici : ce que le module donne
aux autres (la liste et le résumé des Projets) dit « Tableau chiffré ». Un
`.excalidraw` enregistré depuis l'éditeur sort du chiffrement : c'est un
fichier en clair sur le poste.

## L'image d'un tableau

Le bouton **Exporter** de l'en-tête ouvre un dialogue qui dessine l'image dans le
navigateur, sans passer par le serveur : PNG, JPEG, WebP ou SVG, tout le tableau
ou la sélection, en clair ou en sombre, avec ou sans fond (le JPEG le garde
toujours), en 1×, 2× ou 3× pour une image en pixels. L'agrandissement se réduit
quand l'image dépasserait ce qu'un navigateur sait dessiner (16 384 pixels de
côté, 100 millions de pixels au total). « Copier » met l'image en PNG dans le
presse-papiers, quand le navigateur le permet.

Le dialogue d'export d'Excalidraw n'est pas rendu (`saveAsImage: false`) : son
entrée de menu, Ctrl+Maj+E et sa palette de commandes ouvrent celui du module.
« Enregistrer sous… » reste celui d'Excalidraw et écrit le fichier
`.excalidraw`. En SVG, la politique de sécurité du contenu empêche Excalidraw de
réduire ses polices aux seuls caractères employés : la police entière y entre.

## Export

L'export des données d'un compte écrit chaque tableau en
`<titre>.excalidraw`, que l'application d'origine rouvre telle quelle, avec son
fond et son thème, images comprises quand le titulaire les garde, plus
`tableaux.json` qui les liste. L'import relit le fond et le thème d'un tel
fichier.

Un tableau chiffré de bout en bout n'a pas de fichier dans l'archive du
serveur : `tableaux.json` le cite sans titre (`endToEnd: true`), et le serveur
le compte parmi ce qu'il laisse au navigateur. C'est le navigateur du
titulaire qui l'ouvre et écrit `<titre> (<id>).excalidraw` dans sa propre
archive, au même dossier (`client/accountExport.ts`), par la même écriture
que le serveur (`contracts/excalidrawFile.ts`). L'id suit toujours le titre,
que `tableaux.json` ne connaît pas. Ses images comptent dans la partie
facultative comme les autres : laissées de côté, elles ne sont pas même lues.
Un tableau qui ne s'ouvre pas avec les clés de ce navigateur est compté, et
la popup de l'export le dit.

## Exploitation

`WHITEBOARD_STORAGE_DIR` (défaut `/data/whiteboard`) est le dossier des images
tant que le serveur les garde sur son disque ; dans un conteneur, un volume
monté (`WHITEBOARD_STORAGE_ROOT` dans les fichiers compose). Un dossier sur
aucun volume est refusé à l'envoi d'une image : le membre lit une phrase qui
nomme la variable à régler, le détail (chemin, erreur du système) reste au
journal du serveur. Avec un stockage S3
(`STORAGE_S3_*`), les images partent sous `<préfixe>/whiteboard/`.

`WHITEBOARD_SEALED_BOARDS` (défaut `true`) : à `false`, plus aucun tableau
chiffré de bout en bout ne se crée sur l'instance. Leurs images échappent à la
modération, que le serveur ne peut pas exercer sur ce qu'il ne lit pas.

Un balayage quotidien retire les images orphelines depuis plus d'un jour et les
objets qu'aucune ligne ne réclame plus (un tableau ou un espace supprimé), ces
derniers au second passage seulement.

À la désinstallation, `uninstall.sql` retire les tables ; les objets restent, à
effacer à la main.

## Commandes

| Commande                   | Rôle                                                |
| -------------------------- | --------------------------------------------------- |
| `whiteboard.list`          | Les tableaux visibles et l'usage de l'offre         |
| `whiteboard.count`         | Leur nombre, pour la carte d'accueil                |
| `whiteboard.add`           | Un tableau neuf, vide ou importé d'un `.excalidraw` |
| `whiteboard.rename`        | Changer son titre                                   |
| `whiteboard.duplicate`     | Le copier dans l'espace actif, images comprises     |
| `whiteboard.remove`        | Le supprimer, depuis son espace d'origine           |
| `whiteboard.previews`      | Les aperçus de la grille                            |
| `whiteboard.setPreview`    | Enregistrer un aperçu                               |
| `whiteboard.setAppearance` | Changer le fond ou le thème, pour tous              |
| `whiteboard.fileAdd`       | Envoyer une image                                   |
| `whiteboard.files`         | Relire des images                                   |
| `whiteboard.join`          | Entrer dans la séance                               |
| `whiteboard.leave`         | La quitter                                          |
| `whiteboard.push`          | Envoyer les éléments changés                        |
| `whiteboard.presence`      | La sélection et le laser (posté, sans réponse)      |
| `whiteboard.rekeyBegin`    | Prendre le tour pour renouveler la clé d'un tableau |
| `whiteboard.rekeyFile`     | Poser une image rescellée sous la clé neuve         |
| `whiteboard.rekey`         | Poser la clé neuve et tout ce qu'elle scelle        |

Trames : `whiteboard.elements`, `whiteboard.presence`, `whiteboard.peers`,
`whiteboard.saved`, `whiteboard.fileAdded`, `whiteboard.appearance`,
`whiteboard.rekeyed`, `whiteboard.closed`.

## Tables

| Table                  | Contenu                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ft_whiteboard_boards` | Le tableau : titre, scène et aperçu scellés, tailles, fond et thème, clé d'un tableau chiffré de bout en bout et rang de la clé de l'étage qui l'a vue naître |
| `ft_whiteboard_files`  | Ses images : clé d'objet tirée au sort, taille, orphelinat                                                                                                    |
| `ft_whiteboard_key`    | La racine des clés du module, scellée par le serveur                                                                                                          |

## Tests

Les tests node couvrent la fusion, la séance (chargement unique, numérotation,
diffusion par salle, écritures, fusion d'une version écrite ailleurs, offre
pleine), la lecture des images et des `.excalidraw`, et les briques de
synchronisation du client ; pour un tableau chiffré de bout en bout, la garde
des enveloppes et le codec du navigateur (avec leurs propriétés tirées au
hasard), les images scellées et les handlers sur le harnais du SDK, session
verrouillée comprise. Deux tests d'écran suivent un tableau scellé dans la
liste (titre ouvert, session verrouillée, clé illisible, création) et dans la
séance (envoi scellé, enveloppe falsifiée, image sous pseudonyme, verrouillage
en cours de dessin). La page Tests
et débogage joue cinq scénarios : créer, coller une image et supprimer ;
dessiner à deux, fond et thème compris ; partager, copier et déplacer ; relier
à un projet, depuis le projet puis depuis les réglages du tableau, et voir la
liaison tomber avec le tableau ; un tableau chiffré de bout en bout, dont
l'appareil tire la clé et dont la base ne garde que des enveloppes, puis dont
la clé est renouvelée quand celle du compte change (le compte du parcours est
chiffré par mot de passe, `passwordEncrypted`).

Le renouvellement a ses tests à chaque étage : la routine du navigateur
(`src/contracts/rekey.test.ts` et ses propriétés), le tour de la séance et la
scène rescellée par un autre serveur (`session/sessions.test.ts`), les
handlers, et côté client la séance (`session.test.tsx`), le renommage hors de
l'éditeur (`rekey.test.tsx`) et l'attente d'une clé (`Whiteboard.test.tsx`).
