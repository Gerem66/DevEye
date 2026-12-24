# Modèle de sécurité de DevEye

Référence des mécanismes de chiffrement et d'authentification de l'app : ce que
chaque étage garantit, et ce qu'il ne garantit pas.

## Ce que le serveur peut lire, en une phrase

Les contenus sont chiffrés au repos, sous une clé par utilisateur. Par défaut,
le serveur détient de quoi déballer cette clé : il lit. Quand l'utilisateur
active le **chiffrement par mot de passe**, l'étage de session de son espace
personnel ne s'ouvre plus qu'avec son mot de passe : la base de données et la
clé du serveur ne suffisent plus, et un serveur dont la session est verrouillée
ne lit pas. Un serveur en marche reçoit pourtant, à chaque déverrouillage, la
clé de session que le navigateur tire de ce mot de passe : il ouvre avec elle
la clé des données et la garde en mémoire tant que la session est
déverrouillée. Pendant ce temps-là, il lit. Le mot de passe lui-même ne part
plus : à la connexion comme pour un geste fait dans la session, le navigateur
n'envoie que des clés qu'il en tire (voir « Authentification », qui dit aussi
la seule exception, un compte d'avant). L'étage
ouvert (ce qu'une tâche de fond doit servir sans personne devant l'écran :
relevés, identifiants d'infrastructure, CloudSync) reste lisible par un serveur
vivant, quoi qu'il arrive, comme tout ce que contient un espace partagé. Trois
exceptions : un partage CloudSync **chiffré de bout en bout**, dont seuls les
appareils ont la clé (voir la section CloudSync), l'**étage navigateur**, ce
que le navigateur scelle lui-même sous une clé que le serveur ne reçoit pas
(le coffre de mots de passe, les notes privées, les projets confidentiels et
les signatures gardées de l'atelier PDF, voir
[L'étage navigateur](#létage-navigateur)), et, dans un espace partagé, une
fonctionnalité que ses membres ont **passée de bout en bout** : sa clé ne va
que d'un navigateur à l'autre (le coffre de mots de passe, voir
[Les clés des membres](#les-clés-des-membres)).

L'étage de session n'est donc pas du « zero knowledge » : le mot promet un
serveur qui ne reçoit jamais de quoi lire, et celui-ci reçoit la clé qui ouvre
cet étage. Ce qu'il garantit se dit autrement : illisible dans la base de
données, et tant que la session est verrouillée. L'étage navigateur, lui, tient
la promesse dans un espace personnel dont le compte a activé le chiffrement par
mot de passe, et dans un espace partagé pour une fonctionnalité passée de bout
en bout. Nulle part ailleurs : dans un espace partagé sans cela, et pour un
compte sans chiffrement par mot de passe, le serveur garde une copie de la clé.
Un partage CloudSync créé de
bout en bout la tient aussi pour ses contenus : sa clé ne quitte pas
les appareils et ne dérive pas du mot de passe du compte. Le détail de ce que
le serveur lit toujours est dans
[Ce que le serveur peut toujours lire](#ce-que-le-serveur-peut-toujours-lire),
celui de ce qui n'est pas chiffré dans [Ce qui reste en clair](#ce-qui-reste-en-clair).

## Chiffrement par enveloppe ("envelope encryption")

Système central de chiffrement de ce que le serveur chiffre lui-même (notes,
messages, identifiants…). Ce que le navigateur scelle a ses propres clés (voir
[Les clés du navigateur](#les-clés-du-navigateur)). Implémenté par `src/Services/SecretKeyService.ts` + `src/Services/SecureStore.ts`,
décrit côté types dans `src/domain/secrecy.ts` de `@deveye/types`.

- Chaque utilisateur possède une **DEK** (Data Encryption Key) aléatoire de 32
  octets, unique par user, créée à la première écriture chiffrée (`ensureRow`).
- La DEK chiffre les données de features du serveur en **AES-256-GCM**.
- La DEK n'est **jamais** stockée en clair. Elle est _emballée_ (wrapped) selon
  le `wrap_mode` de la ligne `user_secret_keys` :
    - **`server`** → emballée par la clé serveur (dérivée de l'env). C'est le cas
      quand la feature **"Chiffrement par mot de passe" est OFF**. Le serveur peut
      déballer seul → aucune saisie de mot de passe n'est requise pour lire/écrire.
    - **`password`** → emballée par la **clé de session** du compte :
      `HKDF(Argon2id(mot de passe, sel), "deveye/session/v1")`. Le navigateur
      la tire seul (`secrecy.status` lui donne le sel et les coûts ; Argon2id
      tourne dans un worker, `client/src/crypto/`), et c'est elle que
      `secrecy.unlock` reçoit : l'invite de déverrouillage n'envoie pas le mot
      de passe. Désactiver le chiffrement et refaire le code de récupération
      se prouvent par cette même clé. Activer le chiffrement, changer de
      mot de passe, le réinitialiser et exporter ses données la lui
      remettent aussi (et celle du nouveau mot de passe, avec le sel que
      l'appareil lui a tiré) : le serveur ne la tire jamais lui-même, sauf
      du dernier mot de passe d'un compte d'avant. Le profil est versionné par ligne
      (`KDF_VERSIONS`) : une ligne d'avant la clé de session (profils 1 et 2,
      où la clé d'emballage est la sortie d'Argon2id, que seul le serveur sait
      employer) est ré-emballée par le serveur la dernière fois qu'il a le
      mot de passe en main : à la première connexion du compte d'avant (voir
      « Authentification »), ou à son premier déverrouillage si sa session
      est restée ouverte.
      Limite à connaître : activer le chiffrement ne fait pas
      tourner la DEK. Une sauvegarde de la base antérieure à l'activation contient
      encore `dek_wrapped` sous la clé serveur, et cette DEK est toujours celle
      du contenu : qui détient ce dump **et** `CRYPT_KEY_A/B` lit tout ce qui
      sera écrit après. Choix assumé (faire tourner la DEK voudrait dire
      re-chiffrer tout le contenu) ; qui veut ce cran de plus active la feature
      avant d'écrire quoi que ce soit de sensible, ou fait tourner la clé serveur
      ensuite (`KEY_ROTATION.md`).
- Activer/désactiver la feature ou changer de mot de passe **ne réécrit jamais**
  le contenu chiffré : on ré-emballe seulement la DEK.
- Un **code de récupération** optionnel peut aussi déballer la DEK (filet de
  sécurité), par `recovery_wrapped`. C'est l'appareil qui le tire (80 bits,
  `XXXX-XXXX-XXXX-XXXX`, sans 0, O, 1 ni I) et l'affiche une fois : le serveur
  n'en reçoit que le sel et la clé de session qui en sort, comme pour le mot de
  passe, et ne peut pas le retrouver. La page Sécurité le crée ou le refait
  (`secrecy.regenerateRecovery`) : le code neuf se montre d'abord, et ne
  remplace l'actuel qu'à « J'ai noté mon code ». Un code que le serveur avait
  tiré lui-même (`recovery.scheme === 'legacy'` dans `secrecy.status`) reste
  accepté à une réinitialisation, où il voyage en clair ; le compte en reçoit
  un de l'appareil à son premier déverrouillage (voir
  [Les clés du navigateur](#les-clés-du-navigateur)).

**Conséquence :** ce qu'une feature chiffre n'est jamais stocké en clair en
BDD. Même feature OFF, ces contenus sont chiffrés (DEK distincte par user) ;
seul le niveau d'emballage de la DEK change. Tout n'est pas chiffré pour
autant : les nombres, les dates, les états, et ce que le serveur traite sans
session (mesures des machines, chemins des fichiers synchronisés, comptes et
espaces) ne le sont pas. Voir [Ce qui reste en clair](#ce-qui-reste-en-clair).

**Une primitive, deux formats de blob** (`src/Services/Encryption.ts`), tous
deux AES-256-GCM. Sous une DEK ou une WDK (le contenu, et l'emballage d'une DEK
par une clé dérivée du mot de passe) : base64 de `iv(12) | tag(16) | chiffré`.
Sous la clé serveur (`crypt.sealFor` : l'emballage des DEK, le secret TOTP, le
matériel de clé des modules) : base64 de `0x02 | iv | tag | chiffré`, sous une
**sous-clé par usage** (HKDF de la racine, l'étiquette en `info`) et avec la
**ligne en contexte** (AAD). Un blob scellé pour un usage ne s'ouvre pas pour un
autre, et recopié sur la ligne d'un autre compte il ne s'ouvre pas non plus :
une écriture partielle en base ne permet plus de substituer une clé à une autre.
Détail et procédure de passage dans [KEY_ROTATION.md](./KEY_ROTATION.md).

### Les deux étages du serveur : DEK de session et DEK ouverte

Chaque contexte expose **deux** codecs (`Cipher`), chacun adossé à une clé
différente : c'est le choix du codec qui fait le contrôle d'accès. Un troisième
étage ne passe par aucun codec du serveur : ce que le navigateur scelle, et que
le serveur ne fait que ranger (voir [L'étage navigateur](#létage-navigateur)).

| Étage      | Côté module (SDK)       | Contexte natif    | Clé                | Emballage                  | Lisible sans mot de passe ?                           |
| ---------- | ----------------------- | ----------------- | ------------------ | -------------------------- | ----------------------------------------------------- |
| de session | `ctx.cipher('session')` | `ctx.secure`      | `dek_wrapped`      | `server` **ou** `password` | non quand la feature est ON, dans un espace personnel |
| ouvert     | `ctx.cipher()` (défaut) | `ctx.secure.open` | `open_dek_wrapped` | **toujours** `server`      | oui, toujours                                         |

Dans un **espace partagé**, les deux étages utilisent la clé de l'espace (WDK),
toujours emballée par la clé serveur : l'étage de session y est lisible par le
serveur et par tout membre, feature ON ou non (`SecureStore.resolveDek`). C'est
pourquoi une boîte mail protégée y est refusée. Une note privée et un projet
confidentiel le sont aussi : l'étage navigateur d'un espace partagé est sous
une clé que tous ses membres reçoivent. Le coffre, lui, y existe : c'est le
coffre de l'espace, à l'étage navigateur sous une clé que le serveur garde,
donc lisible par lui, et son écran le dit.

Un module écrit par le SDK : `ctx.cipher()` et `ctx.cipher('session')` pour les
codecs, `ctx.secrecy.isUnlocked()` pour l'état de verrou. `ctx.secure` est le
contexte natif du cœur, que `src/features/_sdk/context.ts` projette sur le SDK.
Tout autre nom d'étage lève (`cipherOfTier`, `SecureStore.ts`) : un module écrit
pour un autre SDK ne reçoit jamais l'étage ouvert à la place de celui qu'il
demande.

La DEK ouverte est une seconde clé aléatoire par utilisateur, créée
paresseusement à la première écriture ouverte et **jamais** ré-emballée par les
handlers `secrecy` : activer le chiffrement par mot de passe ne doit pas
verrouiller cet étage. Elle sert aux données qu'une feature doit pouvoir servir
sans le moindre prompt tout en restant chiffrées au repos, au prix assumé que
le serveur vivant peut les lire (même garantie que la BMK CloudSync).

En natif, `ctx.secure` écrit dans l'étage de session et `ctx.secure.open` est un
choix explicite. Dans un module c'est l'inverse : `ctx.cipher()` est l'étage
ouvert, et l'étage de session se demande (`ctx.cipher('session')`).

## "Chiffrement par mot de passe" (la feature UI)

Nom côté interface du fait de passer `wrap_mode` de `server` à `password`.
Handlers dans `src/features/secrecy/index.ts`. Quand elle est **ON** :

- Le déverrouillage de session (saisie du mot de passe → DEK déballée en mémoire)
  passe par le **`SecureStore`** : `ctx.secure.isUnlocked()` /
  `isUnlockedPassive()` en natif, `ctx.secrecy.isUnlocked()` dans un module.
- La DEK déverrouillée est cachée par `sessionId` dans une Map en mémoire
  (`sessionDeks`), jamais persistée, effacée à la déconnexion.
- **Fenêtre de grâce glissante** (`reAuthInterval`, en secondes ; défaut
  `DEFAULT_DEK_GRACE_MS` = 60 s). Chaque accès réarme le minuteur. Passé ce délai
  d'inactivité, la DEK est effacée et la prochaine action chiffrée redemande le
  mot de passe. Deux plafonds que rien ne prolonge : un `secrecy.hold` (popup
  ouverte) ne retient la DEK que 2 h d'affilée, et un déverrouillage ne dure
  jamais plus de 24 h, quel que soit le glissement. Un balayeur efface les
  entrées expirées que plus aucune socket ne lit (une DEK pré-cachée au login
  sans WebSocket derrière, par exemple).
- **`reAuthInterval = 0` = validation à chaque action**, au sens « au plus
  30 s » : la DEK n'est pas mise en cache d'une action à l'autre, mais l'unlock
  et l'action déclenchée sont deux commandes WS distinctes : la DEK déballée est
  donc gardée en **usage unique** (`singleUse`, non glissante) le temps de
  servir cette ou ces commandes, puis effacée dès que la rafale se vide. Le
  dispatcher compte les commandes en vol
  (`enterSessionCommand`/`exitSessionCommand`) : la DEK part quand le dernier
  consommateur termine, ce qui couvre les rafales concurrentes (deux commandes
  lancées ensemble à l'ouverture d'une feature, par exemple). Un court pont
  (`SINGLE_USE_BRIDGE_MS` = 30 s) borne un unlock jamais consommé. **Côté
  client**, le store secrecy passe en mode `singleUse` : la session n'est jamais
  tenue pour « déverrouillée », chaque action chiffrée redemande le mot de
  passe.
- Un handler verrouillé renvoie `FeatureError('locked')` → le client affiche le
  prompt de mot de passe habituel, même s'il se croyait encore déverrouillé.
- **Le client suit le serveur.** Chaque mise en cache et chaque effacement de la
  DEK (déverrouillage, verrouillage, expiration trouvée par le balayeur ou une
  lecture, socket fermée, sessions révoquées) est poussé en `secrecy.state` à
  toutes les sockets ouvertes de la session (`onSessionDekChange`, câblé au
  boot sur `LiveHub.toSession`). Les glissements ne sont pas poussés : à
  l'échéance de son compte à rebours, le client relit `secrecy.status` plutôt
  que de se verrouiller d'office, et le store relit aussi l'état à chaque
  (re)connexion, ce qui couvre ce qu'une socket fermée n'a pas entendu. Toute
  fermeture de socket efface la DEK de la session, donc de ses autres onglets.

## Le déverrouillage à la connexion

Une session s'ouvre **verrouillée** : la connexion ne déballe rien. C'est le
navigateur qui la déverrouille, aussitôt la socket ouverte, avec le mot de
passe qu'on vient de lui donner : il en tire la clé de session et l'envoie
(`unlockAtLogin`, `client/src/crypto/deviceKeys.ts`). D'où une connexion sans
seconde saisie, sans que le serveur ait eu à garder une clé entre deux étapes.
Du même calcul sort la clé qui ouvre les clés du navigateur, que l'onglet garde.

- Le mot de passe reste en mémoire de l'onglet le temps des étapes (code par
  mail, application, SMS), puis s'oublie : à l'ouverture de la session, à
  l'annulation, ou quand la connexion en cours expire
  (`client/src/auth/AuthProvider.tsx`).
- Tant que ce déverrouillage court, ce qui demande l'étage de session l'attend au
  lieu d'ouvrir l'invite (`holdForLoginUnlock`, `client/src/stores/secrecy.ts`).
  S'il échoue, l'invite reprend la main à la première action qui en a besoin.
- Rien ne se passe pour un compte sans chiffrement par mot de passe, ni pour
  celui qui a réglé « à chaque action » (`reAuthInterval` à 0).
- Au F5 et à la reprise d'une session, il n'y a pas de mot de passe : la
  session garde l'état que le serveur lui connaît, et l'invite s'ouvre quand
  la fenêtre de grâce est passée. Les clés du navigateur, elles, sont parties
  avec la page : un autre onglet les repasse, sinon ce qui en a besoin
  redemande le mot de passe.
- Une instance distante se déverrouille de même, sur sa propre socket, après
  qu'on s'y est connecté (`client/src/stores/remoteInstances.ts`).

## Les clés du navigateur

Une seconde famille de clés, que le serveur range sans pouvoir s'en servir
quand le chiffrement par mot de passe est actif. Elles scellent ce que le
navigateur chiffre lui-même (format `S1.<kid>.<…>`, `@deveye/types/crypto`) :
l'étage navigateur, décrit à la section suivante.

```
masterKey   = Argon2id(mot de passe, sel du compte)      dans le navigateur
sessionKey  = HKDF(masterKey, "deveye/session/v1")       envoyée au déverrouillage
clientKek   = HKDF(masterKey, "deveye/client-kek/v1")    ne quitte pas le navigateur
clé         = 32 octets tirés dans le navigateur, emballés par clientKek (`K1.<…>`)
```

- **Où elles sont** : `user_client_keys`, une ligne par clé d'un compte, avec
  son rang (`kid`) et son état. `current` : celle sous laquelle on scelle.
  `retiring` : encore nécessaire pour lire, le temps de tout resceller.
- **Chiffrement par mot de passe actif** : la ligne porte la clé emballée par
  `clientKek` (`wrapped`) et, si le compte a un code de récupération, une
  seconde fois par la clé tirée de ce code (`recovery_wrapped`). Le serveur n'a
  ni l'une ni l'autre de ces clés d'emballage. Chaque emballage est lié à son
  compte, à son rang et à son usage : recopié ailleurs, il ne s'ouvre pas.
- **Sans chiffrement par mot de passe**, et pour un **espace partagé**
  (`workspace_client_keys`) : le serveur tire la clé, la garde scellée sous sa
  propre clé (`escrow`, usage `client-key`) et la remet à qui y a droit
  (`clientKeys.mine`, `clientKeys.workspace`). Le navigateur fait le même
  travail, la promesse n'est pas la même : le serveur saurait lire. Une
  fonctionnalité d'un espace partagé peut quitter cette clé pour une clé que
  le serveur ne garde pas : voir [Les clés des membres](#les-clés-des-membres).
- **Activer** le chiffrement par mot de passe tire une clé neuve dans le
  navigateur ; celle que le serveur gardait passe en retrait. **Désactiver**
  remet les clés au serveur, qui les garde désormais.
- **Aucun geste ne laisse une clé derrière lui.** Changer de mot de passe,
  refaire le code, réinitialiser, désactiver : l'appareil ré-emballe chaque clé
  et l'envoie avec le geste, écrit dans la même transaction que la DEK
  (`src/Services/clientKeys.ts`). Le serveur refuse (`conflict`) un envoi qui
  ne couvre pas exactement les clés du compte, et l'appareil relit puis
  recommence (`client/src/keys/account.ts`).
- **Mot de passe oublié** : le code de récupération rouvre les clés qui avaient
  leur copie sous lui, dans la page du lien, qui les remet sous le nouveau mot
  de passe et sous le code neuf. Une clé sans copie n'a plus rien qui l'ouvre :
  elle est perdue. Elle n'a rien scellé (voir le point suivant). Sa ligne
  reste, vidée (`lost`), pour que son rang ne soit jamais redonné à une autre
  clé. Sans code, un mot de passe oublié perd cet étage.
- **Le code qui ne couvre pas tout** : un code tiré par le serveur, une clé
  sans copie sous le code, ou la paire de clés du compte sans la sienne, et le
  prochain déverrouillage par le mot de passe ouvre une fenêtre avec un code
  neuf, qui ne se ferme que par « J'ai noté mon code »
  (`client/src/stores/recoveryCode.ts`). L'ancien vaut jusque-là.
- **Rien ne se scelle sous une clé que le code ne couvre pas.** Tant que le
  compte a un code de récupération qui ne couvre pas toutes ses clés, l'onglet
  ne rend aucun chiffre : ni celui du compte, ni celui d'une fonctionnalité
  scellée de bout en bout, qui passe par sa paire de clés. Qui le demande se
  voit proposer la fenêtre du code neuf, après son mot de passe si l'onglet
  n'en a plus la preuve, et reçoit le chiffre une fois le code noté
  (`client/src/keys/recoveryCover.ts`) ; qui ne fait que regarder trouve
  l'étage verrouillé. Le serveur tient la même règle de son côté : il refuse
  une cellule scellée sous la clé courante d'un compte tant qu'elle n'a pas sa
  copie sous le code (`assertFresh`, `src/Services/clientTier.ts`), y compris
  celles de la conversion. Une clé qu'un mot de passe oublié emporte n'a donc
  jamais rien porté. Un compte sans code de récupération n'est pas concerné :
  il n'a rien qui le relèverait d'un mot de passe oublié.
- **Dans l'onglet** (`client/src/keys/`) : les clés ne vivent qu'en mémoire,
  jamais dans `localStorage` ni IndexedDB, et ne sont pas extractibles quand le
  navigateur fournit WebCrypto. Elles sont lâchées dès que le serveur dit la
  session verrouillée, et à la déconnexion. Un onglet qui n'en a pas les
  demande aux autres onglets de la même origine (`BroadcastChannel`) ; une clé
  reçue ainsi n'est gardée que si elle ouvre les clés du compte. Sans réponse,
  l'invite redemande le mot de passe. Un compte réglé « à chaque action » ne
  garde rien : les clés ne servent qu'à l'action qui les a demandées.

Limites à connaître :

- Une page servie en http n'a pas WebCrypto : le repli en JavaScript tient les
  clés en octets ordinaires, lisibles par un script de la page. L'écran du
  coffre le dit, et conseille le https (`PlainHttpNotice`).
- Le serveur sert le code du navigateur. Un serveur qui le modifierait pourrait
  lui faire remettre ses clés : cet étage protège d'une base volée, d'une
  sauvegarde et d'un serveur honnête mais curieux, pas d'un serveur qui
  attaque activement ses utilisateurs.
- Un compte d'avant la connexion par clé a envoyé son mot de passe au serveur
  à chaque connexion et à chaque déverrouillage, puis une dernière fois quand
  il est passé à la clé (voir « Authentification »). Le serveur ne l'a jamais
  gardé, mais un serveur compromis à ce moment-là aurait pu le lire : qui veut
  la garantie entière change de mot de passe une fois son compte passé à la
  clé.

## La paire de clés d'un compte

Ce pour quoi un autre compte chiffre : une paire X25519 par compte. Seul un
compte chiffré par mot de passe en a une, le serveur n'ayant pas à garder la
moitié privée de quelqu'un. Elle sert à recevoir et à transmettre la clé d'une
fonctionnalité passée de bout en bout dans un espace partagé
([Les clés des membres](#les-clés-des-membres)).

```
paire       = X25519, tirée dans le navigateur
clé privée  = emballée par clientKek (`I1.<…>`), et par la clé du code de récupération
empreinte   = 100 premiers bits de SHA-256("deveye/identity-key/v1" ‖ clé publique)
```

- **Où elle est** : `user_identity_keys`, une ligne par compte, avec la clé
  publique, la clé privée emballée (`wrapped`) et sa copie sous le code de
  récupération (`recovery_wrapped`). Le serveur n'a aucune des deux clés
  d'emballage. Un emballage est lié à son compte et à son emplacement (mot de
  passe ou code) : recopié ailleurs, il ne s'ouvre pas.
- **Sa vie** : elle naît à l'activation du chiffrement par mot de passe, dans
  la transaction qui change la garde de la DEK. Un compte chiffré avant elle
  la tire à son premier déverrouillage (`identity.create`, refusé à une
  session verrouillée, et à qui en a déjà une). Changer de mot de passe,
  refaire le code, réinitialiser : elle suit les clés du navigateur,
  ré-emballée dans le même envoi, que le serveur refuse s'il l'oublie
  (`src/Services/identityKeys.ts`). Désactiver le chiffrement par mot de passe
  la retire. Un mot de passe oublié dont le code ne la couvrait pas la retire
  aussi : l'appareil en tire une autre, et l'empreinte change.
- **La remplacer** (`identity.replace`, « Remplacer la clé » dans
  « Sécurité ») : pour une paire que le mot de passe n'ouvre plus. Le
  navigateur en tire une autre, sous une session déverrouillée ; le serveur
  retire l'ancienne, la liste des clés connues qu'elle scellait, et les
  exemplaires des clés des membres scellés pour elle. L'empreinte change, et
  les autres membres le voient.
- **Qui reçoit la clé publique** : le compte (`identity.mine`) et les membres
  de ses espaces partagés (`identity.members`). Une invitation qui n'est pas
  acceptée ne la donne pas.
- **L'empreinte** : vingt caractères, au format de celle d'une machine, sous
  une autre étiquette (les mêmes octets ne donnent pas la même). Le compte lit
  la sienne dans « Sécurité », calculée sur la moitié privée que son navigateur
  vient d'ouvrir et non sur la clé publique que le serveur annonce ; une clé
  publique annoncée qui n'est pas celle de la clé privée est refusée
  (`openIdentity`, `@deveye/types/crypto`). Les membres d'un espace partagé
  lisent celle des autres sous leur nom, dans les réglages de l'espace,
  calculée dans leur navigateur sur la clé reçue. Une paire qui naît ou qui
  part se relit chez eux sans recharger.
- **Dans l'onglet** : la clé privée est effacée dès l'empreinte relue ;
  l'onglet ne garde que la clé publique et l'empreinte. Il la rouvre par la clé
  tirée du mot de passe chaque fois qu'il ouvre ou scelle un exemplaire d'une
  clé des membres, et l'efface aussitôt.

### Les clés connues

Un compte retient la clé publique qu'il a vue pour chaque membre de ses
espaces partagés. Une clé qui n'est plus celle retenue ne reçoit rien de lui
avant qu'il l'ait confirmée : elle a changé parce que son propriétaire a perdu
son mot de passe, ou parce que quelqu'un a pris son compte, et lui seul peut
dire lequel.

```
liste        = `P1.<nonce | JSON scellé | tag>`, une par compte
clé du sceau = HKDF(moitié privée de la paire du compte, "deveye/identity-pins/v1")
liée à       = le compte
contenu      = pour chaque compte connu : sa clé publique, et si l'empreinte a été comparée
```

- **Où elle est** : `user_identity_pins`, une ligne par compte, qui part avec
  la paire qui la scelle. Le serveur n'en lit rien, pas même qui y figure. Il
  la remet avec la paire (`identity.mine`) et la range sous une session
  déverrouillée (`identity.pinsSet`), contre la révision que l'appareil a lue :
  un autre onglet qui a écrit entre-temps fait relire, fusionner et réessayer
  (`client/src/keys/pins.ts`).
- **Ce qu'un appareil en fait** (`admitKeys`, `@deveye/types/crypto`). Avant
  de sceller une clé pour des membres, il trie leurs clés publiques : jamais
  vue, elle est retenue et servie ; celle retenue, elle est servie ; une autre
  que celle retenue, rien n'est scellé pour ce membre. Une liste qui n'a pas
  pu être rangée (session reverrouillée, panne) ne sert que ceux qu'elle
  retenait déjà.
- **À l'écran** (`MemberKeyTrust`) : sous le nom de chaque membre, dans les
  réglages de l'espace et dans l'onglet « Chiffrement », son empreinte, et ce
  que le compte en sait. « J'ai comparé avec … » la note comparée hors de
  DevEye. Une clé qui a changé s'annonce (« Clé changée »), avec le geste
  « J'ai vérifié avec … » : la nouvelle clé est retenue comme comparée, et la
  transmission retenue part aussitôt.

Limites à connaître :

- Le serveur distribue les clés publiques, et une clé vue pour la première
  fois est retenue telle quelle. Il peut donc annoncer à un membre une clé à
  lui à la place de celle d'un autre **au premier contact** : seule la
  comparaison des empreintes par un autre canal que DevEye le révèle. Une
  substitution après ce premier contact s'annonce comme une clé changée.
- La liste protège ce qu'un compte **transmet**. Ce qu'il reçoit n'est pas
  trié : un exemplaire qui s'ouvre est accepté quel que soit le membre qui l'a
  scellé.
- Une liste que la paire du compte n'ouvre pas est lue comme vide : tout
  redevient un premier contact. C'est le cas après un remplacement de paire.
- Rien n'empêche le serveur de rendre une version plus ancienne de la liste :
  une clé confirmée depuis y redevient « changée », une clé retenue depuis y
  redevient un premier contact.

## L'étage navigateur

Ce que le navigateur scelle sous une clé du navigateur, et que le serveur range
sans l'ouvrir. Le coffre de mots de passe y est en entier : une entrée
(catégorie, service, identifiant, mot de passe, statut) est une seule cellule,
et le serveur n'en sait que le rang, l'espace et la date. Les signatures
gardées de l'atelier PDF y sont aussi, sous les clés du compte quel que soit
l'espace d'où l'atelier est ouvert : le serveur sait qu'une cellule est une
signature ou un paraphe, pas ce qu'elle dessine. L'atelier s'ouvre sans rien
demander ; c'est la bibliothèque de signatures qui demande le mot de passe, à
un onglet qui n'a pas ses clés. Les notes privées y sont, une cellule par
note (voir [Notes privées](#notes-privées)). Les projets confidentiels y sont
enfin, une cellule par projet, colonne, carte, jalon, message et fait
d'historique (voir [Projets](#projets--létage-choisi-par-lutilisateur)).

- **Qui lit.** Dans un espace personnel dont le compte a activé le chiffrement
  par mot de passe : le navigateur seul. La clé n'existe qu'emballée par une
  clé tirée du mot de passe, que le serveur ne reçoit pas. Dans un espace
  partagé, et pour un compte sans chiffrement par mot de passe : le serveur
  garde une copie de la clé, donc il saurait lire. Dans un espace partagé dont
  la fonctionnalité est passée de bout en bout : les membres qui en détiennent
  la clé, et eux seuls ([Les clés des membres](#les-clés-des-membres)). L'écran
  du coffre dit lequel de ces cas s'applique.
- **Une cellule** est liée à la fonctionnalité qui la possède et à ce qu'elle y
  porte (`<module>/<nom>`, authentifié avec le contenu) : recopiée dans la
  colonne d'un autre module, elle ne s'ouvre pas. Rien ne la lie à sa ligne.
- **Côté module** : le client demande son chiffre à chaque geste
  (`featureApi(manifest).clientCipher()`), scelle et ouvre ; le serveur vérifie
  seulement qu'il reçoit une cellule scellée sous la clé courante
  (`ctx.clientTier.assertFresh`) et la range. Le module déclare ses colonnes
  (`FeatureServer.clientTier`), et l'hôte fait le reste d'après cette seule
  déclaration (`src/Services/clientTier.ts`).
- **Le verrou reste au serveur.** Le coffre ne se liste ni ne s'écrit sur une
  session verrouillée (`locked`), et l'onglet lâche ses clés en même temps :
  le serveur garde la porte, le navigateur garde la clé.
- **Le mode change sur tous les appareils.** Allumer ou éteindre le
  chiffrement par mot de passe bat le sujet `account` : chaque onglet assis du
  compte relit l'état du chiffrement, puis ses clés (`onSecrecyModeChange`),
  et lâche celles que le nouveau mode n'ouvre plus. Un onglet resté ouvert
  ailleurs ne dit donc pas « de bout en bout » d'une clé que le serveur garde
  de nouveau. Le changement périme les droits de toutes les connexions :
  celles du compte les retrouvent aussitôt (`resync`), sans quoi les annonces
  qui suivent leur échapperaient.
- **Ce qui existait avant.** Une cellule restée sous l'étage de session passe
  à l'étage navigateur de deux façons. Là où le serveur garde la clé, il le
  fait seul au démarrage, une fois par colonne (`convertHeldCells`, noté dans
  `_data_steps`) ; une clé d'espace qui ne s'ouvre pas arrête le démarrage.
  Pour un compte chiffré par mot de passe, c'est son navigateur qui le fait,
  au premier déverrouillage : le serveur ouvre chaque cellule une dernière fois
  (`clientKeys.stale`), le navigateur la scelle et la renvoie
  (`clientKeys.reseal`). Le droit de réécrire ne vaut que pour les cellules
  d'une page lue session déverrouillée, et expire au bout de cinq minutes.
  Chaque page écrite bat le sujet des fonctionnalités réécrites : un autre
  onglet du compte tient encore les cellules d'avant, que ses clés n'ouvriront
  plus une fois l'ancienne oubliée.
- **Le code de récupération d'abord.** Cette conversion attend, comme toute
  écriture de l'étage, que le code de récupération du compte couvre la clé du
  navigateur : tant qu'un code neuf n'est pas noté, les données restent sous
  l'étage de session, que l'ancien code sait encore relever.
- **Une clé en retrait** (celle que le serveur gardait avant l'activation du
  chiffrement par mot de passe) : le navigateur rescelle sous la clé courante
  ce qu'elle scellait, dès qu'il reçoit ses clés, puis le serveur oublie
  l'ancienne (`clientKeys.drop`, refusé tant qu'une cellule reste dessous).
  L'écran ne dit « le serveur ne peut pas lire » qu'après cet oubli.
- **Export du compte** : le serveur ouvre ce dont il garde la clé ; le reste
  part dans un second fichier que le navigateur écrit lui-même (voir
  [ACCOUNT_EXPORT.md](./ACCOUNT_EXPORT.md)).
- **Une colonne peut porter deux étages.** Le contenu d'une note est une
  cellule du navigateur quand elle est privée, un blob de l'étage ouvert sinon.
  Le module le dit dans sa déclaration (`where`), et la conversion, le
  rescellement et l'export ne regardent que les lignes qu'elle retient.
- **Copier un élément vers un autre espace** : le serveur de départ ne sait pas
  ouvrir ses cellules, il les rend scellées. Le navigateur de qui copie les
  ouvre avec ses clés, puis les rescelle sous celles du compte d'arrivée quand
  l'élément y reste à l'étage navigateur, ou les remet en clair au serveur
  d'arrivée quand l'espace n'a pas cet étage (un espace partagé), après une
  confirmation qui le dit (voir [SHARING.md](./SHARING.md), « Copier »).

Limites à connaître, en plus de celles des clés du navigateur :

- Le serveur voit toujours combien de lignes existent, leur date et leur
  taille.
- Une sauvegarde de la base antérieure à l'activation du chiffrement par mot
  de passe contient les mêmes données sous une clé que le serveur gardait.
- Une cellule dont la clé est perdue reste en base, illisible pour tout le
  monde : l'écran en donne le nombre.
- Le serveur ne vérifie plus ce qu'une cellule contient : la forme d'une entrée
  est contrôlée par le navigateur qui l'ouvre. Il ne vérifie pas non plus ce
  que le navigateur calcule à sa place, comme l'horodatage des sous-tâches et
  les lignes d'historique d'un projet confidentiel : un navigateur modifié n'y
  trompe que son propre compte.

## Les clés des membres

Dans un espace partagé, l'étage navigateur d'une fonctionnalité est sous une
clé de l'espace, que le serveur garde. Un membre peut la passer **de bout en
bout** : sa clé est alors tirée par un navigateur, et le serveur n'en range que
des exemplaires scellés, un par membre, qu'il ne sait pas ouvrir. Un module
l'accepte par son manifeste (`clientTier.memberKeys`) ; le coffre de mots de
passe le fait, et le tableau blanc pour ses seuls tableaux chiffrés
(`clientTier.covers` dit alors la partie que ce chiffrement protège, et
l'écran la nomme à la place de la fonctionnalité).

```
clé           = 32 octets tirés dans le navigateur, par espace, fonctionnalité et génération (`kid`)
exemplaire    = `M1.<clé publique éphémère | nonce | clé scellée | tag>`, pour un membre
clé du sceau  = HKDF(X25519(éphémère, destinataire) ‖ X25519(expéditeur, destinataire))
lié à         = espace, fonctionnalité, génération, destinataire, et les trois clés publiques
```

- **Où elles sont** : `workspace_sealed_features` (la fonctionnalité scellée,
  par qui, depuis quand), `workspace_feature_keys` (les générations de la
  clé : la courante, et celles d'avant tant qu'il reste des cellules dessous ;
  leur rang `kid` est pris dans la même suite que les clés de l'espace, un rang
  n'y désigne jamais deux clés), `workspace_member_keys` (l'exemplaire de
  chaque membre, avec la clé publique de qui l'a scellé),
  `workspace_key_departures` (qui a perdu le droit en tenant la clé courante,
  et quand elle a été renouvelée ensuite) et `workspace_spent_keys` (les rangs
  des clés retirées avec le chiffrement, qui ne se redonnent pas, et lesquelles
  ont été abandonnées). Aucune de ces tables ne porte la clé.
- **Le sceau est authentifié.** Sa clé vient de deux échanges avec la clé
  publique du destinataire : l'un avec une clé tirée pour ce sceau, l'autre
  avec la paire de l'expéditeur. Un exemplaire qui s'ouvre a donc été scellé
  par qui tient la moitié privée de la clé d'expéditeur rangée avec lui : le
  serveur n'en tient aucune, et ne peut pas glisser une clé de son choix au
  nom d'un membre. Déplacé vers un autre espace, une autre fonctionnalité, une
  autre génération ou un autre membre, un exemplaire ne s'ouvre pas
  (`@deveye/types/crypto`, `memberKeys.ts`).
- **Activer** (`memberKeys.enable`, onglet « Chiffrement » des réglages de la
  fonctionnalité) demande de gérer l'espace, d'écrire dans la fonctionnalité,
  d'avoir un compte chiffré par mot de passe et une session déverrouillée. Le
  navigateur tire la clé et la scelle pour lui seul. Dès cet instant le serveur
  refuse (`conflict`) toute cellule de la fonctionnalité scellée sous une autre
  clé (`ctx.clientTier.assertFresh`, `featureTierKeysOf`).
- **Convertir.** Ce qui était sous la clé de l'espace y reste jusqu'à ce que
  le navigateur d'un détenteur qui peut écrire le rescelle (`memberKeys.stale`,
  `memberKeys.reseal` : par pages, sous un droit de réécrire qui expire au bout
  de cinq minutes, et sous le bail décrit plus bas). Il le fait à l'activation,
  et tout détenteur qui peut écrire reprend une conversion interrompue dès que
  son navigateur a ses clés. D'ici là le serveur sait encore ouvrir les
  cellules qui restent : l'écran ne dit « de bout en bout » qu'une fois leur
  nombre à zéro.
- **Transmettre.** Un membre qui a le droit d'ouvrir la fonctionnalité et une
  paire de clés **attend** ; sans paire de clés, donc sans chiffrement par mot
  de passe, il est **bloqué** : rien ne peut être scellé pour lui. Le
  navigateur de tout détenteur transmet la clé à ceux qui attendent
  (`memberKeys.pending`, `memberKeys.grant`) dès qu'il ouvre ses propres clés :
  au déverrouillage, à la reconnexion, au changement d'espace, et quand le
  serveur lui annonce qu'un membre attend (une paire de clés qui naît, un rôle
  qui ouvre la fonctionnalité, une invitation acceptée), où qu'il soit assis.
  Il ne scelle que pour une clé publique qu'il admet
  ([Les clés connues](#les-clés-connues)) : un membre dont la clé a changé
  attend que le détenteur l'ait confirmée. Il en va de même des destinataires
  d'un renouvellement.
  Pour un détenteur réglé « à chaque action », la transmission part avec le
  geste qui lui fait saisir son mot de passe ; si la session s'est déjà
  reverrouillée, elle attend le geste suivant, ou un autre détenteur. Celui qui
  reçoit l'apprend sans recharger s'il a la fonctionnalité sous les yeux.
- **Perdre le droit** (rôle changé, membre retiré, espace quitté, compte
  supprimé) : le serveur retire les exemplaires du membre et, s'il tenait la
  clé courante, note son départ (`src/Services/memberKeys.ts`). La clé est
  alors « à renouveler », et les détenteurs l'apprennent où qu'ils soient
  assis. Le droit rendu avant le renouvellement efface la note : le membre
  attend de nouveau la même clé. Une exception : quand plus aucun membre qui a
  le droit ne détiendrait la clé, l'exemplaire de celui qui part est gardé. Le
  serveur ne lui remet rien tant qu'il n'a pas le droit, mais le droit rendu,
  il redevient détenteur : c'est le seul moyen de rouvrir ce que la clé
  scelle.
- **Renouveler** (`memberKeys.rotateBegin`, `rotatePut`, `rotateFinish`). Le
  serveur ne peut pas le faire : c'est le navigateur d'un détenteur qui peut
  écrire qui s'en charge, dès qu'il a ses clés en main. Celui de qui vient de
  retirer le membre, s'il détient la clé ; sinon le premier détenteur qui
  déverrouille sa session, à qui `memberKeys.pending` annonce les clés à
  renouveler avec celles à transmettre. Il prend un **bail** de cinq minutes
  sur la clé (en mémoire du serveur, lié à sa session, prolongé à chaque
  étape), tire la clé suivante, la scelle pour lui et pour chaque membre qui a
  encore le droit et une paire de clés, puis passe dessous ce que l'ancienne
  scellait. Quand plus rien n'est sous l'ancienne, le serveur la retire avec
  ses exemplaires. Un seul appareil y travaille à la fois, et aucun sous une
  session verrouillée. Un onglet fermé au milieu laisse courir son bail ;
  passé ce délai, le navigateur d'un autre détenteur reprend où il s'était
  arrêté.
- **La clé périmée.** Dès la clé suivante posée, le serveur refuse toute
  cellule scellée sous une autre : `conflict`, avec le détail `staleKey`. Une
  page ouverte avant le renouvellement relit alors ses clés et scelle de
  nouveau, une fois (`withClientKey` du SDK client). L'ancienne clé ne sert
  plus qu'à relire ce qui attend d'être rescellé.
- **Perdre sa paire de clés** (chiffrement par mot de passe désactivé, mot de
  passe oublié sans code qui la couvre, paire remplacée) : les exemplaires du
  compte sont retirés. Il attend de nouveau avec sa paire suivante, ou reste
  bloqué sans elle. Désactiver le chiffrement par mot de passe est refusé à qui
  est seul à détenir la clé d'une fonctionnalité : plus personne ne pourrait
  l'ouvrir. Remplacer sa paire ne l'est pas : une paire que le mot de passe
  n'ouvre plus ne tenait déjà plus rien.
- **Retirer le chiffrement** (`memberKeys.disable`, onglet « Chiffrement »)
  demande de gérer l'espace, d'écrire dans la fonctionnalité, de détenir la clé
  et une session déverrouillée. La clé de l'espace redevient aussitôt celle
  sous laquelle sceller, et celle des membres ne sert plus qu'à relire. Le
  navigateur d'un détenteur qui peut écrire repasse ensuite le contenu sous la
  clé de l'espace, par les mêmes pages et le même bail que le renouvellement ;
  quand plus rien n'est sous une clé des membres, le serveur les retire
  (`memberKeys.rotateFinish`) et note leurs rangs. Tant que le retrait est en
  cours, ceux qui ne détiennent pas la clé restent devant la porte, et le
  contenu déjà repassé est lisible par le serveur.
- **Abandonner une clé perdue** (`memberKeys.forget`). Quand plus aucun membre
  qui a le droit ne détient la clé, ce qu'elle scelle ne s'ouvre plus pour
  personne. Qui gère l'espace et écrit dans la fonctionnalité peut alors
  l'abandonner, sans rien déverrouiller ; le serveur le refuse (`conflict`)
  tant qu'un membre la détient. La fonctionnalité revient sous la clé de
  l'espace, et les rangs des clés abandonnées sont notés perdus. Le serveur
  les annonce avec les clés de l'espace (`clientKeys.workspace`, `lost`) ; le
  navigateur reconnaît par eux une cellule qui ne s'ouvrira plus
  (`cipher.isLost`), et le coffre propose de retirer ces entrées.
- **L'export du propriétaire** (`memberKeys.export`). L'archive d'un compte
  porte les espaces qu'il possède, et le serveur n'ouvre pas ces cellules.
  Il les rend donc scellées au navigateur du propriétaire, avec ses
  exemplaires de la clé, sans exiger de session déverrouillée : rien de ce
  qu'il envoie n'est lisible sans la paire du compte. Un membre qui détient
  la clé sans posséder l'espace ne reçoit rien.
- **À l'écran** : un membre qui attend, ou qui est bloqué, voit à la place de
  la fonctionnalité ce qui lui manque et qui détient la clé (`ClientKeyGate`) ;
  quand plus personne ne la détient, la porte ouvre les réglages.
  L'onglet « Chiffrement » nomme, pour qui lit la fonctionnalité, les membres
  qui détiennent la clé, ceux qui l'attendent et ceux qui ne peuvent pas la
  recevoir. Il dit aussi la clé à renouveler, pour le départ de qui, et quel
  appareil s'en charge ; qui peut la renouveler y trouve le geste. Une fois la
  clé renouvelée, il rappelle que ce que l'ancien membre a lu lui reste connu,
  avec le conseil du module (`clientTier.renewalAdvice` : « changez les mots
  de passe qui comptent » pour le coffre). Il porte aussi le retrait du
  chiffrement, sa reprise quand il s'est interrompu, et l'abandon d'une clé
  que plus personne ne détient, avec le nom de ceux qui la tenaient avant de
  perdre le droit. Pour un module qui déclare `clientTier.covers`, chaque
  phrase parle de cette partie (« les tableaux chiffrés ») : le reste de la
  fonctionnalité ne change pas, et le module ne ferme sa porte que sur elle.

Limites à connaître, en plus de celles de l'étage navigateur :

- Le serveur distribue les clés publiques. Il peut en substituer une au premier
  contact et se faire transmettre la clé à la place d'un membre : seules les
  empreintes comparées hors de DevEye le révèlent
  ([Les clés connues](#les-clés-connues)).
- Lire et écrire restent tranchés par le serveur. Un lecteur tient la même clé
  qu'un rédacteur : c'est son rôle, vérifié par le serveur, qui lui refuse
  d'écrire.
- Un ancien membre garde ce qu'il a lu, et le renouvellement ne le lui
  reprend pas. Il met hors de sa portée ce qui est écrit ensuite, et ce qu'une
  copie de la base prise après le rescellement lui livrerait. Une sauvegarde
  d'avant garde les cellules sous l'ancienne clé, qu'il ouvre s'il l'a gardée.
  Le serveur, lui, ne lui remet plus rien dès que le droit est perdu.
- Le renouvellement attend un détenteur qui peut écrire. Tant qu'aucun ne
  déverrouille sa session, la clé reste celle que l'ancien membre a tenue ;
  s'il ne reste que des lecteurs, elle ne se renouvelle pas.
- Le bail vit dans la mémoire du serveur : un redémarrage le rend. Deux
  appareils ne posent pas deux clés pour autant, le rang attendu les
  départage (`conflict`).
- Si tous les détenteurs perdent leur mot de passe et leur code de
  récupération, le contenu est perdu pour tout le monde. Qui est seul à détenir
  une clé le lit dans l'onglet « Chiffrement ». Abandonner la clé rend la
  fonctionnalité utilisable, pas son contenu.
- Le serveur ne sait pas qu'un détenteur a perdu son mot de passe : son
  exemplaire est toujours là, et la clé ne s'abandonne pas tant qu'il compte.
  Il faut d'abord lui retirer le droit d'ouvrir la fonctionnalité (le retirer
  de l'espace, changer son rôle). Le propriétaire de l'espace garde toujours
  ce droit : s'il est le seul détenteur et ne peut plus se connecter, la clé
  ne s'abandonne pas.
- Une sauvegarde de la base antérieure à l'activation, ou à la fin de la
  conversion, garde le contenu sous la clé de l'espace, que le serveur ouvre.
- Retirer le chiffrement rend le contenu au serveur : c'est une décision de
  qui gère l'espace et détient la clé, que les autres détenteurs lisent dans
  l'onglet « Chiffrement » et dans le journal d'audit, sans avoir à
  l'approuver.
- Le serveur sait qui détient la clé, qui l'attend, et depuis quand.
- L'export du compte sort ces cellules par le navigateur du propriétaire de
  l'espace, dans un fichier en clair que le serveur ne voit pas
  ([ACCOUNT_EXPORT.md](./ACCOUNT_EXPORT.md#le-fichier-compagnon)). S'il ne
  détient pas la clé, elles ne sortent pas ; un membre ne les exporte jamais.

## La DEK prêtée à une exportation

L'export des données d'un compte ([ACCOUNT_EXPORT.md](./ACCOUNT_EXPORT.md))
écrit l'étage de session en clair : il lui faut la DEK, sans déverrouiller la
session. `user.exportPrepare` la déballe par la clé de session que l'appareil
lui remet avec la preuve du mot de passe (ou par la clé serveur quand le mot
de passe ne la protège pas), et
la **prête** sous un jeton opaque (`lendExportDek`, `src/Services/SecureStore.ts`),
sur le modèle de la DEK en attente du 2FA :

- **jamais posée dans la session** : l'export ne déverrouille rien d'autre, et
  le coffre reste fermé dans l'app ;
- elle n'ouvre que l'étage de session : ce que le navigateur scelle sous une
  clé que le serveur n'a pas ne sort pas par elle ;
- retirée **une seule fois**, par le téléchargement, pour ce compte seul
  (`claimExportCipher`) ; le jeton du prêt ne voyage jamais, seul celui du lien
  est dans l'URL ;
- un prêt non retiré meurt à 5 minutes, et un nouveau lien efface le
  précédent ;
- effacée (octets mis à zéro) à la fin de l'export comme à son abandon ;
- `forgetSessionsOf` (changement de mot de passe, suspension, suppression) la
  révoque même en cours d'export : le codec lève `locked` et l'archive s'arrête.

## Ce que le registre des opérations garde en mémoire

Une opération longue que le serveur suit ([TASKS.md](./TASKS.md)) laisse dans
sa mémoire, jamais en base, deux choses : ses libellés (titre, ce sur quoi elle
porte, étape, phrases de fin), 24 h au plus, et la réponse de sa commande, dix
minutes au plus, pour la page qu'une coupure en a séparée.

- **Jamais à quelqu'un d'autre.** Les libellés ne partent que vers les sockets
  du compte qui a lancé l'opération. La réponse ne se rend qu'à la session qui
  l'a lancée, sur présentation du `requestId` de la requête, qui n'est jamais
  diffusé. Une session révoquée perd les réponses qu'elle attendait.
- **Rien quand le mot de passe garde l'espace.** Dans un espace personnel dont
  l'étage de session attend le mot de passe (`SecureStore.isPasswordGated`), un
  libellé ou une réponse peut citer ce que cet étage protège : le registre ne
  les montre à aucun autre onglet et ne les retient pas au-delà de la commande.
  Il ne sait, tant qu'elle tourne, que la socket à qui répondre. Rien de
  déchiffré ne survit donc à la DEK de la session.
- **L'entrée d'une commande n'est jamais retenue**, et l'échec montré aux
  autres onglets ne porte que le code et la phrase du refus, pas ses `details`.
- **L'opération d'un service vient de l'étage ouvert.** Un service travaille
  sans session : ce qu'il dit de son opération, le serveur le lisait déjà. Elle
  paraît donc dans tout espace, gardé ou non, mais seulement pour un compte
  dont le droit sur la fonctionnalité et l'élément vient d'être relu.

## Notes privées

Une note privée est à l'étage navigateur
(`features/notes/src/server/handlers.ts`, `features/notes/src/client/cells.ts`) :

- la feature Notes **s'ouvre sans mot de passe**. Corps des notes ordinaires et
  noms de dossiers vivent dans l'étage **ouvert** ;
- une note avec le drapeau clair `notes.is_private` a son titre et son corps
  dans **une cellule que le navigateur scelle** sous les clés du compte. Le
  serveur ne l'ouvre pas : il n'en sait que le dossier, le rang et les dates.
  Sans chiffrement par mot de passe, le serveur garde une copie de la clé : la
  note s'ouvre sans saisie et il saurait la lire, si bien que l'éditeur ne
  propose le drapeau qu'aux comptes qui ont activé le chiffrement par mot de
  passe ;
- `notes.list` n'est jamais bloquée. Une note ordinaire arrive résumée par le
  serveur. Une note privée arrive par sa cellule, et **le navigateur en tire le
  titre, l'aperçu et le compte des cases** (`digestNote`, le même code que le
  serveur pour une note ordinaire). Session verrouillée, le serveur ne rend pas
  même la cellule : le client affiche un cadenas et propose « Déchiffrer »,
  qui demande les clés du navigateur, donc le mot de passe, puis relit ;
- basculer le drapeau depuis l'éditeur change la forme sous laquelle le contenu
  part : scellé par le navigateur, ou en clair pour que le serveur le chiffre
  sous la clé de l'espace ;
- le serveur garde la porte : lire (`notes.get`), créer, modifier, archiver,
  restaurer ou détruire une note privée exige une session déverrouillée. Les
  quatre derniers n'ont pas besoin de _lire_ le corps : sans cette garde une
  session verrouillée pourrait écraser, escamoter ou détruire ce qu'elle ne
  voit pas. `notes.reorder` (positionnement pur, n'expose ni ne réécrit le
  corps) reste libre, même sur une note masquée ;
- une note privée ne se projette ni ne se déplace, mais elle se **copie** : le
  navigateur la rouvre et la rescelle en route (voir
  [L'étage navigateur](#létage-navigateur)). Copiée dans un espace partagé,
  elle y arrive ordinaire.

## Authentification

- **Le mot de passe ne part pas à la connexion.** Le navigateur en tire une
  **clé de connexion**, `HKDF(Argon2id(mot de passe, sel de l'instance),
"deveye/auth/v1")`, et n'envoie qu'elle (`signInWith`,
  `client/src/auth/signIn.ts`). L'inscription et « mot de passe oublié »
  posent la clé du mot de passe choisi de la même façon. Le serveur en garde
  un hachage Argon2id sous un sel par compte (`users.password_hash`,
  `src/auth/authKey.ts`) : la clé reçue ne lui donne ni le mot de passe, ni la
  clé de session, ni celle des clés du navigateur, qui sortent d'une autre
  dérivation.
    - **Le sel est celui de l'instance**, le même pour tous les comptes
      (`GET /api/auth/params`, table `server_auth_salt`) : rien n'est lu d'un
      compte avant qu'il ait fait sa preuve, donc aucune réponse ne dit si un
      identifiant existe, ni ne relie un pseudo à une adresse. Il est tiré une
      fois, par la migration, et ne change jamais : le changer fermerait tous
      les comptes, que seul « mot de passe oublié » rouvrirait. Il suit la
      base dans ses sauvegardes.
    - **La règle des huit caractères s'applique dans le navigateur** : le
      serveur reçoit une clé et ne peut pas mesurer le mot de passe dont elle
      vient.
    - **Les comptes d'avant** (`users.auth_scheme = 'password'`) n'ont en
      base que le hachage de leur mot de passe : leur clé ne peut pas être
      vérifiée. Tant qu'il en reste un dans l'instance, `/api/auth/params`
      le dit (`passwordFallback`), et un navigateur dont la clé est refusée
      renvoie le mot de passe, une fois. S'il ouvre un compte d'avant, le
      serveur en tire la clé de connexion pendant qu'il l'a en main, monte
      l'emballage de sa DEK à la clé de session, et le compte passe à `key`
      (`leavePasswordScheme`, `src/auth/passwordScheme.ts`) : son mot de
      passe ne l'ouvre plus et ne part plus. Les deux refus se lisent
      pareil, et chaque forme a son compteur d'essais : la réponse ne dit
      ni si le compte existe, ni sous quel schéma. Conséquence à connaître :
      jusqu'à ce que le dernier compte d'avant se soit connecté, un mot de
      passe mal tapé part lui aussi, comme avant ce changement. Un compte
      qui ne revient jamais garde donc ce repli ouvert pour toute l'instance.
      La page Utilisateurs, réservée aux administrateurs, dit combien de
      comptes il reste et lesquels (`authMigration`,
      `client/src/Features/Users/authMigration.ts`) : à zéro, ce repli ne
      sert plus à personne.
- **Les confirmations par mot de passe**, pour un geste qu'une session volée
  ne doit pas faire seule (poser ou retirer la 2FA et les codes de connexion,
  changer de mot de passe, activer le chiffrement, exporter ou supprimer le
  compte), reçoivent la **preuve** du mot de passe : sa clé de connexion
  (`passwordProofSchema` ; `assertAccountPassword`, `src/features/_password.ts`,
  et `withPasswordProof`, `client/src/auth/proof.ts`, pour toutes). Le
  changement de mot de passe envoie la preuve de l'actuel et la clé du
  nouveau, aucun des deux mots de passe. Dans une session le compte est
  connu : à un compte d'avant dont la session est restée ouverte, le serveur
  répond que sa clé ne prouve rien (`conflict`, `authScheme: 'password'`),
  sans compter d'essai ; le navigateur renvoie alors le mot de passe, une
  fois, et le compte passe à la clé. Tout autre refus laisse le mot de passe
  dans le navigateur.
- Sessions par JWT (access + refresh en cookies), `sessionId` partagée entre le
  monde HTTP (login) et le monde WS (features). C'est sous cette `sessionId` que
  le serveur garde la DEK d'une session déverrouillée.
- **Sessions fédérées** : la page d'une autre instance DevEye listée dans
  `FEDERATION_ORIGINS` ouvre une session « au porteur », jetons dans le corps et
  ticket à usage unique pour la socket, sans jamais un cookie. Éteint par défaut.
  Voir [FEDERATION.md](./FEDERATION.md), qui dit aussi ce que ce montage protège
  et ce qu'il ne protège pas.
- **Les étapes d'une connexion** (`src/auth/loginRoutes.ts`), dans l'ordre :
  la clé de connexion, un code par mail si le navigateur est inconnu, le code de
  l'application si la 2FA est active, un code par SMS si le compte l'a
  demandé et que le navigateur est inconnu. Le mail part dès le mot de passe
  validé : même si la 2FA arrête l'intrus, le titulaire apprend que son mot de
  passe est connu. Le SMS, payant, part en dernier : seul qui a franchi le
  reste peut en déclencher un. Un code envoyé vaut 10 minutes, n'existe côté
  serveur que condensé sous une clé dérivée de la clé serveur, se redemande au
  plus toutes les 60 s et cinq fois ; cinq codes faux annulent la connexion. La
  connexion en cours vit en mémoire, nommée par un jeton signé (cookie `dv_lc`,
  ou le corps pour une origine fédérée) qui ne porte aucun secret.
    - **Code par mail** : actif par défaut pour tout compte, il n'existe que si
      le serveur envoie du mail (`SMTP_HOST`). Le couper demande le mot de
      passe. Un serveur de mail en panne ne ferme pas la porte à tous : l'étape
      est sautée, journalisée en erreur et auditée. C'est un choix assumé
      (l'administrateur aussi se connecte par là), et la limite de cette
      protection.
    - **Code par SMS** : n'existe que si le serveur envoie des SMS
      (`SMS_OVH_*`, l'API d'OVHcloud, `src/Services/sms`). Le numéro se
      vérifie par un code reçu avant de servir ; l'ajouter, le changer, le
      retirer ou couper le code demandent le mot de passe, pour qu'une session
      volée ne déplace pas le code vers son propre téléphone. Il est scellé par
      la clé serveur (`user_phones.phone_sealed`, étiquette `phone`) : la
      connexion le lit avant toute session. Un SMS coûte : dix par compte et
      vingt par adresse IP sur 24 h, au-delà la connexion s'arrête (seul qui a
      franchi les autres étapes en est là) ; un service d'envoi en panne fait
      sauter l'étape, comme pour le mail.
    - **Navigateurs de confiance** : cochée à une étape de code envoyé, la
      confiance pose un jeton aléatoire dans le cookie `dv_tb` (`HttpOnly`,
      `SameSite=Strict`, chemin `/api/auth`, jusqu'à quatre comptes par
      navigateur) ; la base n'en garde que le condensé, le libellé tiré du
      User-Agent et ses dates (`trusted_browsers`). Ce navigateur saute alors
      les codes envoyés, jamais la 2FA, pendant 90 jours après sa dernière
      connexion. Sécurité les liste et les retire ; changer de mot de passe ou
      récupérer le coffre les retire tous.
    - **Historique des connexions** : chaque connexion réussie laisse une ligne
      (`login_history`) avec le navigateur, l'adresse IP, les codes franchis,
      si le navigateur était de confiance et la session ouverte. Sécurité
      montre les 30 derniers jours, en lecture seule : le compte ne l'efface
      pas, un intrus n'y efface donc pas sa trace, et la purge quotidienne
      garde 90 jours. À côté, « Déconnecter les autres appareils » révoque
      toutes les sessions sauf la sienne, comme le fait un changement de mot de
      passe.
- 2FA TOTP optionnel avec codes de secours à usage unique. Un code TOTP accepté
  ne se rejoue pas (`last_used_counter`) ; les codes de secours (16 caractères)
  sont condensés sous une clé dérivée de la clé serveur, pas en SHA-256 nu : un
  dump seul ne permet pas de les tester hors ligne. La mettre en place exige le
  mot de passe du compte, en régénérer les codes de secours exige un code : la
  2FA ouvre les machines (voir [L'agent](#lagent)), une session seule ne doit
  pas se la donner.
- **Verrouillage progressif** sur tout ce qui vérifie un secret : login, 2FA,
  code envoyé par mail ou SMS, déverrouillage du coffre, récupération,
  activation/désactivation de la 2FA.
  Compteur d'échecs par compte (par identifiant pour le login), 5 échecs → 30 s,
  10 → 5 min, 20 → 1 h ; les commandes WS y passent aussi, puisque la limite de
  débit HTTP ne voit que la poignée de main. Chaque échec est audité. La
  connexion accepte le pseudo ou l'adresse du compte, chacun avec son compteur :
  un compteur commun verrouillerait l'adresse après des échecs sur le pseudo, et
  dirait ainsi à un inconnu à quel compte elle appartient.
- **Inscription** (`src/Services/signup`, `src/auth/signupRoutes.ts`) en trois
  étapes : pseudo et adresse, lien reçu par mail, mot de passe.
    - Aucun compte n'existe avant la dernière étape : la demande vit dans
      `pending_signups`, une seule par adresse, et n'y garde que le condensé
      SHA-256 de ses jetons.
    - Le lien vaut 2 h et voyage en fragment d'URL, hors des journaux. Une demande
      expirée est inerte par prédicat, et purgée au démarrage puis toutes les
      10 minutes.
    - L'onglet qui a fait la demande la suit avec un jeton de veille distinct de
      celui du mail : il ne permet que de lire son état.
    - La première étape répond la même chose qu'une adresse ait un compte ou non
      (l'adresse inscrite reçoit un mail qui le lui dit). Seul le pseudo pris est
      révélé. Chaque demande compte aussi contre l'adresse visée (portée `signup`
      du verrouillage progressif), en plus de la limite par IP.
    - Fermée par défaut (page « Accès et maintenance », réglage rangé par
      origine dans `instance_settings`, relu à chaque étape), sauf sur une base
      sans aucun compte : le premier inscrit naît administrateur, le compte
      étant compté sous verrou dans la transaction qui le crée.
    - Sans `SMTP_HOST`, le lien est écrit dans le journal du serveur.
- **Mot de passe oublié** (`src/Services/passwordReset`,
  `src/auth/passwordResetRoutes.ts`) : l'adresse du compte, un lien reçu par
  mail, le nouveau mot de passe.
    - La demande vit dans `password_resets`, une seule par compte, condensé
      SHA-256 du jeton seulement. Le lien vaut 1 h, voyage en fragment d'URL et
      ne sert qu'une fois : la ligne est supprimée dans la transaction qui pose
      le mot de passe. Changer de mot de passe ou récupérer le coffre efface une
      demande en cours.
    - La première étape répond la même chose qu'une adresse ait un compte ou
      non, et le mail part sans être attendu : la durée de la réponse ne trahit
      pas non plus l'existence du compte. Chaque demande compte contre
      l'adresse visée (portée `reset`), en plus de la limite par IP.
    - Un compte en chiffrement par mot de passe ne se réinitialise qu'avec son
      code de récupération. Le code ne quitte pas la page : elle en tire la clé
      de session que le serveur attend comme preuve, et la clé qui rouvre les
      clés du navigateur. La DEK est déballée par cette preuve, ré-emballée par
      le nouveau mot de passe, et le code que la page vient de tirer remplace
      celui qui a servi. Les essais comptent dans la portée `recover`, et un
      mauvais code laisse le lien vivant. Sans code de récupération, aucun lien
      n'est créé : le mail explique que seul le mot de passe actuel ouvre le
      compte. Le serveur ne peut pas déballer cette DEK, et une réinitialisation
      qui la perdrait n'existe pas.
    - Aucune session ne s'ouvre à la fin : la connexion suivante repasse par
      les étapes du compte (2FA, code par mail ou SMS). Un lien reçu par mail ne
      contourne pas un second facteur.
- **Sessions** : changer de mot de passe ou récupérer le coffre révoque toutes
  les autres sessions du compte (jetons de rafraîchissement, DEK en mémoire,
  sockets). Le réinitialiser les révoque toutes, avec les navigateurs de
  confiance. Un `sid` révoqué ne peut plus ouvrir de WebSocket, même avec un
  jeton d'accès encore valide.

## L'agent

Un agent relié sans rien permettre est une sonde : il mesure, rapporte, et ne
prend aucun ordre. Dès que la machine le permet, c'est un démon
d'administration à distance : avec la permission correspondante, un opérateur
obtient un shell, un explorateur de fichiers sans bac à sable, les mises à jour
de paquets et l'extinction, sous le compte de l'agent (root pour un service
système). Le modèle de confiance se dit donc sans détour : **qui contrôle le
serveur contrôle ce que chaque machine lui a permis**, à ceci près.

- **La confirmation pour piloter.** Le serveur signe pour toute session qui a
  les droits : un mot de passe ou un cookie volés suffiraient donc à piloter
  les machines. Faire agir une machine ou en lire le contenu (terminal,
  fichiers, journaux, conteneurs, paquets, alimentation, privilèges, tunnels,
  CloudSync, un appairage) exige en plus la double authentification et un code
  de l'application saisi dans CETTE session depuis moins que le délai choisi
  par le compte (15 min par défaut, de 1 à 480), glissant à chaque action, au
  plus 12 h d'affilée (`src/features/stepup`, `assertStepUp`). Le code qui a
  ouvert la session compte : on ne le redonne pas en arrivant. La règle est par
  personne : un membre sans double authentification voit les machines, il ne
  les pilote pas. Regarder (mesures, état, processus, inventaire Docker) ne
  demande rien, et une tâche de fond (sauvegarde, déploiement) non plus : la
  confirmation a eu lieu quand on l'a réglée. Une session volée ne peut ni poser
  sa propre application (le mot de passe est exigé pour mettre la 2FA en
  place) ni se fabriquer des codes de secours (un code est exigé pour les
  régénérer). Ce que ça ne protège pas : un serveur compromis.
- **La politique locale.** La section `[policy]` de l'`agent.toml` dit ce que la
  machine accepte (douze interrupteurs, listés plus bas), et rien n'y est
  permis par défaut : une machine reliée sans le dire n'est que surveillée.
  Aucune trame ne la modifie, l'explorateur n'atteint jamais le dossier de
  l'agent (ni en écriture, ni en lecture, ni par un de ses parents : une
  recherche ou une analyse lancée plus haut n'y entre pas), et le rapport de
  l'appareil la publie pour que l'interface grise ce qui serait refusé. C'est
  le seul réglage de la machine que le serveur ne décide pas. Limite honnête :
  le terminal root est un interrupteur à part parce qu'une fois permis il rend
  les autres consultatifs, et sur un agent root l'écriture de fichiers ou
  Docker y mènent aussi.
- **Les ordres signés.** Ce qui exécute du code, écrit, déplace, supprime ou
  lit le contenu d'un fichier, change les privilèges de l'agent, sa vie ou son
  jeton, ou commande ce que CloudSync écrit (`SIGNED_AGENT_COMMANDS`) porte une
  signature Ed25519 du serveur (`ORDER_SIGNING_KEY`, `src/agent/orders.ts`) sur
  la commande, l'identifiant de l'appareil, un nonce, un horodatage et les
  octets exacts du payload. Une seule clé signe pour toutes les machines d'un
  serveur : sans l'identifiant, un ordre signé pour l'une vaudrait sur toutes.
  L'agent épingle la clé publique à l'enrôlement, refuse un ordre non signé,
  signé pour une autre machine, rejoué, ou daté à plus de cinq minutes de son
  horloge, et refuse tout sans clé épinglée. Un jeton tourné qui nomme une autre
  machine est refusé aussi : l'agent ne se réenrôle pas sous un autre appareil.
  Les morceaux d'un téléchargement CloudSync ne sont pas signés (un par
  mégaoctet épuiserait la fenêtre des nonces) mais n'atterrissent que dans un
  transfert qu'un `sync.applyStart` signé a annoncé, pour ce partage et ce
  contenu ; la mise à jour de l'agent ne l'est pas non plus, pour qu'un agent
  d'avant ce format puisse encore la recevoir. Les trames d'un canal chiffré
  (`chan.data`) ne le sont pas davantage : elles ne valent que dans un canal
  qu'un ordre signé a ouvert, et l'agent n'y lit que ce que le navigateur a
  scellé.
  Une trame n'est lue qu'une fois, à cette porte : ce qu'elle admet est ce qui
  s'exécute, et une trame qu'elle ne sait pas lire (une signature mal formée,
  un champ inconnu) est ignorée, jamais exécutée. Ce que ça protège : tenir la
  socket ne suffit plus (un proxy qui termine le TLS, un jeton d'appareil volé
  et présenté à un faux serveur). Ce que ça ne protège pas : un serveur
  compromis avec sa clé, d'où la politique locale.
- **L'enrôlement d'un service système.** La config dit à l'agent quel serveur
  croire et quelle clé épingler : un agent root qui la lirait dans un dossier
  qu'un compte ordinaire peut écrire donnerait root à ce compte. Un service
  système range donc son enrôlement dans un dossier à root seul
  (`/var/lib/deveye`, `ProgramData\deveye` sous Windows), et un agent
  privilégié refuse de tourner sur un fichier qu'un autre compte, ou l'un de ses
  dossiers parents, pourrait réécrire. Les compromissions se bornent ainsi à
  leur compte : prendre l'utilisateur d'une machine ne donne pas son agent root.
- **Le transport.** TLS (rustls) sans aucun moyen de désactiver la vérification.
  Le `http://` en clair est refusé hors de la machine elle-même, sauf choix
  explicite à l'enrôlement (`--insecure-plaintext`), que l'interface signale. Le
  jeton voyage dans l'en-tête `Authorization`, jamais dans l'URL ; il expire à 30
  jours et le serveur le remplace dans ses sept derniers jours, à une connexion
  ou sur la session restée ouverte (`token_hash_prev` garde l'ancien valable
  tant que le nouveau n'a pas servi). Un jeton expiré est refusé, sauf s'il est
  encore le jeton courant d'une machine vue depuis moins de sept jours : il est
  alors remplacé aussitôt.
  Tout refus ferme la socket
  du même `1008` : une sonde n'apprend rien. Seul un agent qui présente un jeton
  valide pour un appareil en attente d'approbation reçoit `4001`, qui lui dit de
  réessayer : il connaissait déjà son statut par la réponse d'enrôlement.
- **L'appairage.** Un code de liaison vaut sept jours au plus, sert le nombre
  de machines choisi à l'émission et vise un espace ; tout membre qui y gère
  les appareils le voit et peut l'invalider. Un code long ou à plusieurs usages
  compte 12 caractères ; les échecs verrouillent l'adresse, et un code dont
  l'émetteur ne gère plus les appareils de l'espace ne vaut plus rien. Une
  machine neuve est active dès la liaison, si l'offre du propriétaire le permet
  (vérifié avant de dépenser un usage). Une empreinte déjà connue de l'espace
  reprend la fiche existante, avec un code à usage unique seulement : son
  ancien jeton tombe, sa session aussi, et l'appareil attend qu'on l'approuve,
  refusé à la socket jusque-là, puisque l'empreinte est déclarée par
  l'appelant. Un code à plusieurs usages la refuse, pour que deux clones ne se
  prennent pas leur fiche. Révoquer archive l'appareil et détruit son jeton :
  seul un nouvel appairage le fait revenir.
- **Les droits décidés sur la machine.** `[policy]` (douze interrupteurs :
  terminal, terminal root, lecture de fichiers, écriture de fichiers,
  alimentation, mises à jour de paquets, élévation du service,
  auto-destruction, Docker, déploiements Docker, CloudSync, tunnels) se fixe à
  la liaison (`--allow`, sans quoi rien n'est permis) et ne change que sur la
  machine (`deveye-agent policy`) ; aucun ordre du serveur n'y touche, et la
  rotation du jeton réécrit le fichier tel qu'il est sur disque. Un
  interrupteur absent du fichier vaut un refus. La fenêtre d'appairage propose
  « Surveillance seule » d'abord. La surveillance (mesures, rapports,
  inventaire Docker) n'est jamais refusée.
- **Le terminal root.** Un agent root ouvre un shell root, sauf si la session
  nomme un autre compte, qu'il rejoint par `su -l`. Ce shell exige
  l'interrupteur `terminal-root` en plus de `terminal` : sans lui, l'agent
  refuse une session sans compte, au nom de root ou d'un compte d'uid 0, ou
  dont le compte ne se résout pas, et l'interface demande un compte dans les
  réglages du terminal. Sous Windows, où le shell est toujours celui de
  l'agent, un agent élevé l'exige pour tout terminal. Un fichier qui ne porte
  pas cet interrupteur le refuse, comme tout interrupteur absent :
  `sudo deveye-agent policy --allow terminal-root`, sur la machine, le permet.
- **Le script d'installation** (`/install.sh`, `/install.ps1`) exécute ce que
  le serveur envoie : un serveur compromis servirait un script qui permet plus
  que les `--allow` demandés. Pour une machine où cela compte, le binaire publié et un `link`
  tapé à la main s'en passent. Il ne porte aucun secret ; l'origine y est
  validée avant d'être posée entre apostrophes.
- **L'auto-mise à jour** ne dépend pas du serveur : sha256 du binaire et
  signature Ed25519 de la CI, clé publique gravée à la compilation, échec fermé
  sans clé, et seule la cible de ce binaire se télécharge. Un serveur compromis
  ne pousse pas de binaire, ni une version qui ne soit pas plus récente que
  celle en marche : une plus ancienne ignorerait les interrupteurs ajoutés
  depuis, et une même version se construit plusieurs fois. Le serveur vérifie
  aussi la signature de chaque binaire avant de le garder ou de le pousser
  (`src/agent/signing.ts`) : une release altérée sur GitHub n'arrive pas
  jusqu'aux agents.
- **Les binaires ne portent aucune signature Windows ni Apple** : un
  téléchargement par le navigateur peut buter sur SmartScreen ou Gatekeeper.
  La fenêtre « Télécharger l'agent » donne l'empreinte SHA-256 du binaire
  enregistré, à comparer avant de le lancer.
- **Ce qui remonte.** Tout seul : métriques, programmes (nom, chemin, compte,
  jamais la ligne de commande ni l'environnement), ports et connexions, posture,
  matériel, et pour Sentinelle des empreintes et des issues d'authentification
  (voir [son README](../features/sentinel/README.md), dont ce qu'un compte local
  peut ou non lui faire croire). À la demande : journaux (des sources que l'agent
  découvre lui-même : journal système, quatre fichiers de `/var/log`,
  conteneurs ; jamais un chemin libre), fichiers, terminal. Rien de cela n'est
  persisté. Un terminal, les fichiers et les journaux passent scellés (point
  suivant). L'état de Docker, des paquets et de l'alimentation est partagé
  entre ceux qui tiennent la permission de l'ordre sur cette machine
  (`DEVICE_EVENT_AUDIENCES`, `src/agent/hub.ts`) : la simple lecture
  d'Appareils ne donne que la télémétrie.
- **Le terminal, les fichiers et les journaux, scellés jusqu'à la machine.** Ce qui se tape
  dans un terminal (un mot de passe `sudo` compris), ce que le shell écrit, un
  redimensionnement et la fin de la session ne traversent le serveur que
  chiffrés. De même pour l'explorateur de fichiers : la liste d'un dossier,
  son analyse, le filtre et les résultats d'une recherche, les octets d'un
  fichier téléchargé ou envoyé. De même pour les journaux d'une machine : la
  liste de ses sources, la source lue, le filtre, la fenêtre et les lignes.
  Le navigateur ouvre un canal vers la clé de
  l'appareil (`Noise_NK_25519_AESGCM_SHA256` : `@deveye/types/crypto`,
  `agent/src/channel.rs`). Son message d'ouverture voyage dans l'ordre signé
  (`term.open`, `files.list`, `files.analyze`, `files.search`,
  `files.download`, `files.put`, `log.sources`, `log.query`), la machine y
  répond (`chan.accept`), puis
  tout passe en trames AES-256-GCM numérotées (`chan.data`) que le hub relaie
  sans les lire (`src/agent/channels.ts`). Une trame perdue, rejouée,
  intervertie ou modifiée ferme la session, et un flux coupé se distingue
  d'un flux fini : sa fin est elle-même une trame scellée. Un fichier envoyé
  s'écrit à côté de sa destination et n'est mis en place qu'une fois reçu en
  entier : un envoi coupé laisse la destination intacte. La taille et le
  compte d'un terminal, le chemin d'un ordre de fichier restent en clair,
  parce que la politique de la machine, la garde du dossier de l'agent et le
  journal d'audit les lisent, mais ils sont liés à la poignée de main :
  relayé avec d'autres valeurs, l'ordre n'ouvre rien. Un ordre de journal ne
  porte rien en clair : le journal d'audit note qu'une lecture a eu lieu sur
  la machine, une fois par session et par dix minutes, sans pouvoir dire de
  quelle source. Chaque bout n'envoie
  que ce que l'autre lui a accordé (crédits), et le hub ferme le canal de qui
  dépasse : ni la machine ni la page ne lui font garder plus d'une fenêtre de
  trames. Un canal n'appartient qu'à la connexion qui l'a ouvert, dont le
  droit est revérifié à chaque trame, et il meurt avec elle : un onglet fermé
  ferme le shell. Ce que cela ne couvre pas : c'est toujours le serveur qui
  signe l'ordre, donc un serveur compromis ouvre sa propre session dans ce
  que la politique de la machine permet, et garde deux ordres à lui, en clair,
  dont les sauvegardes se servent : lire un dossier (`files.archive`) et
  écrire un fichier (`files.upload`). Il voit toujours qu'un terminal est
  ouvert, quel chemin est lu ou qu'un journal l'est, sur quelle machine, sous
  quel compte, et le rythme et le volume de ce qui passe ; et sans comparaison
  de l'empreinte
  (voir [la clé des appareils](#de-bout-en-bout--la-clé-des-appareils)), une
  clé substituée fait de lui un relais qui lit. Créer, renommer ou supprimer
  un fichier ne passe pas par un canal : ces ordres ne portent que des
  chemins. Un agent qui ne connaît pas le canal (sondes `termChannel`,
  `filesChannel` et `logsChannel` absentes de son rapport) n'ouvre plus de
  terminal, d'explorateur de fichiers ni de journaux tant qu'il n'est pas mis
  à jour.
- **CloudSync** : la racine d'un partage est choisie côté serveur, sous un droit
  qui n'est pas celui du terminal. L'agent refuse un dossier système (`/root` et
  `/var/spool` compris), la racine, son propre dossier, un chemin qu'un lien
  symbolique ferait sortir du partage, et, si `sync_roots` est renseigné sur la
  machine, tout ce qui n'y figure pas. Dans un partage, il n'installe ce qui
  ouvrirait la machine (`.ssh`, les dossiers de démarrage de session ou de
  services de l'utilisateur, un fichier de démarrage du shell posé dans un
  foyer) que si le partage l'autorise, ce qu'il ne fait pas par défaut. Sans
  cette règle, écrire dans un partage vaudrait un terminal : l'autoriser exige
  donc le droit « Terminal distant » sur chaque appareil du partage et une
  confirmation récente, et un agent dont la politique refuse le terminal (le
  terminal root, pour un agent root) les refuse toujours. L'accord vaut pour quiconque écrit dans le partage.
- **Tunnels** : une connexion TCP que la machine ouvre pour un module (une base
  de données sur sa boucle locale), sous un droit d'Appareils qui n'est pas
  celui du terminal (« Accès au réseau de l'appareil »). L'agent ne joint que sa
  propre boucle locale, plus les hôtes que `tunnel_targets` nomme sur la
  machine, et refuse tout sous `allow_tunnel = false`. Ce que le serveur lit
  est borné par des crédits : un agent qui déborde voit son tunnel fermé.
- **Le service système** ne porte que `RestrictRealtime` et `LockPersonality` :
  tout ce que systemd confinerait de plus s'appliquerait au shell de l'opérateur
  et aux mises à jour de paquets, qui sont les enfants de l'agent.

## CloudSync : clé du serveur, ou chiffrement de bout en bout

Les contenus synchronisés (feature CloudSync) ne passent **pas** par le
chiffrement par enveloppe utilisateur : la synchro tourne en tâche de fond,
que la session soit verrouillée ou non, et des fichiers de plusieurs Go ne
peuvent pas vivre en base. Un partage se crée dans l'un de deux modes, pour
toujours.

### Standard : la clé du serveur

- les contenus vivent dans un **blob store** par partage, sur le disque du
  serveur ou dans le bucket S3 de l'hôte (`<storage_key>/blobs/…`), adressés
  par le SHA-256 de leur clair ; le bucket ne reçoit que des blobs déjà
  chiffrés, jamais la clé ;
- chaque blob est chiffré **AES-256-GCM** par une **BMK** (Blob Master Key,
  32 octets) générée au premier boot, wrappée par la clé serveur
  (`deps.keys.sealBytes`, soit `crypt.seal`, même schéma que le wrap des DEK)
  et rangée dans `sync_meta` : la rotation de `CRYPT_KEY_A/B` ne demande que de
  re-wrapper 32 octets, jamais de re-chiffrer les blobs ;
- l'index (chemins relatifs, hashes, tailles, mtimes, appareil source) est en
  clair dans MySQL, nécessaire au merge, à la navigation et à la volumétrie.

Le format de blob porte un octet de version : `0x01` (flux GCM unique) reste lu
pour toujours, `0x02` scelle par blocs de 1 Mio (nonce dérivé d'un compteur,
AAD = compteur + marqueur de fin contre la troncature) : c'est ce qui rend un
transfert interrompu reprenable sans jamais retransmettre les octets déjà reçus.

Ce que ça protège : le disque au repos (vol, snapshot hors-ligne), et le
bucket seul. Ce que ça ne protège pas : une compromission du serveur vivant,
ou la base et l'env ensemble (qui donnent la BMK). C'est le même niveau que
les secrets liés à l'auth (2FA). Le chiffrement côté fournisseur S3 (SSE)
n'y ajoute rien : les blobs arrivent déjà chiffrés, et le fournisseur
déchiffre pour quiconque présente les identifiants S3, que le serveur détient.

### De bout en bout : la clé des appareils

Le clair existe déjà sur les appareils : ce sont eux qui tiennent la clé.

- Le navigateur tire un secret de 20 octets à la création et l'affiche en
  **code de secours**. Le serveur n'en garde qu'un témoin (HKDF), qui dit si un
  code saisi est le bon et n'ouvre rien.
- Chaque agent tient une paire **X25519**, la clé de l'appareil : créée quand
  la machine est reliée, sa moitié privée reste dans `sync-device.key`, à côté
  de la config de l'agent, lisible de son seul compte. Il annonce la moitié
  publique à l'enrôlement puis à chaque connexion (`agent.hello`), et le
  serveur la range sur l'appareil (`devices.device_key`). Le navigateur y
  **scelle** le secret (X25519 éphémère, HKDF, AES-GCM lié à l'id du partage)
  quand on attache l'appareil ; le serveur range et relaie cet exemplaire sans
  pouvoir l'ouvrir. Rien n'est saisi au démarrage de l'agent.
- Une clé qui en remplace une autre (agent réinstallé, fichier perdu) entre au
  journal d'audit (`device.keyChanged`) et fait tomber ce qui était scellé
  pour l'ancienne. Le serveur ne peut pas vérifier d'où vient une clé : il
  range celle que l'agent authentifié lui annonce, et un serveur malveillant
  pourrait en présenter une autre au navigateur.
- D'où l'**empreinte** : les 100 premiers bits de SHA-256 sur un libellé et la
  clé, en vingt caractères. Le navigateur la calcule sur les octets mêmes dont
  il va se servir (`deviceKeyFingerprint`, `@deveye/types/crypto`), l'agent
  affiche la sienne (`deveye-agent status`, ligne « Device key »), et les deux
  doivent se lire pareil. Le navigateur retient la première clé vue pour
  chaque machine (`client/src/agentChannel/pins.ts` : dans `localStorage`,
  jamais au serveur), et « J'ai comparé sur la machine » la marque vérifiée.
  Une clé qui n'est plus celle retenue s'affiche en alerte, et rien ne se
  scelle pour elle tant que personne ne l'a confirmée (`trustedDeviceKey`).
- Ce que l'empreinte ne couvre pas : la première clé, tant que personne ne
  l'a comparée ; un autre navigateur, qui n'a rien retenu ; et un serveur qui
  servirait un client modifié, à qui il ferait dire ce qu'il veut.
- L'agent **nomme** chaque contenu par HMAC-SHA256 sous une clé dérivée du
  secret (plus de SHA-256 du clair, ni en base ni dans le bucket) et **scelle**
  lui-même chaque blob (DEVB v3 : nonce aléatoire par bloc, AAD liant le bloc
  à son rang, à son blob et au nom du contenu). Le serveur stocke et relaie
  sans déchiffrer.
- Pourquoi pas le **mot de passe du compte** : le serveur reçoit, à chaque
  déverrouillage, une clé qui en dérive, et un compte d'avant le lui envoie
  encore une fois. Ce sont en outre les appareils qui chiffrent, et ils ne
  l'ont pas.

Ce que ça protège : les contenus contre la base, l'env, le bucket et le
disque réunis, et contre un opérateur qui lit. Ce que ça ne protège pas :

- les **métadonnées** : chemins, tailles, dates et rythme des changements
  restent en clair, nécessaires au merge et à la navigation ;
- un **serveur actif** qui modifie le code servi au navigateur : il pourrait
  lire le code de secours au moment où on le tape. C'est la limite de tout
  chiffrement de bout en bout sur le web. L'agent, lui, n'exécute pas de code
  venu du serveur pour ce chiffrement, et aucune clé ne lui parvient sans
  avoir été scellée par un navigateur ;
- un **serveur actif** qui substitue la clé publique d'un appareil avant que
  quelqu'un ait comparé son empreinte sur la machine : le navigateur scelle le
  secret pour la clé que le serveur lui rend.

Ce que l'utilisateur perd : les sauvegardes (le module Sauvegardes ne
propose pas ces partages), l'export de compte (une note à la place des
fichiers), le contrôle d'intégrité complet côté serveur (la forme seulement),
et un téléchargement depuis le navigateur sans le code. Code perdu : les
appareils gardent la clé et les fichiers ; seuls le navigateur et l'ajout
d'un nouvel appareil deviennent impossibles.

**Pourquoi pas la DEK personnelle** : la DEK de session est liée à une session
WebSocket vivante (fenêtre glissante, de 60 s par défaut, effacée à la fermeture de la
socket, jamais persistée) et le code la déclare structurellement inatteignable
sans session. Or une session CloudSync est pilotée par l'agent, sans aucune
session utilisateur. Un partage ainsi chiffré ne se synchroniserait que
pendant qu'un onglet est ouvert et déverrouillé.

## Hébergement, lisible par le serveur par construction

Le module Hébergement sert des fichiers à des visiteurs sans compte : le serveur
doit donc pouvoir les lire, et ils ne passent pas par l'étage de session.

- Les octets vivent dans le magasin d'objets de l'hôte (disque, ou bucket
  `STORAGE_S3_*`), scellés au conteneur `DEVB` v2 par une clé du module.
  Toutes ses clés dérivent d'une racine de 32 octets tirée au sort au premier
  démarrage, scellée par la clé serveur dans `ft_hosting_key` : une rotation de
  la clé serveur la ré-emballe sans toucher aux fichiers
  ([KEY_ROTATION.md](./KEY_ROTATION.md)), et perdre `CRYPT_KEY_A/B` rend tous
  les fichiers hébergés illisibles. Le bucket ne reçoit que du chiffré, et un
  envoi est scellé dans le dossier local des envois avant d'y partir. La clé ne
  dépend d'aucun espace : partager ou déplacer un dossier ne relit pas un octet
  de fichier.
- Les noms des dossiers, sous-dossiers, fichiers et adresses sont chiffrés à l'étage
  ouvert de l'espace. L'unicité d'un nom dans son dossier tient à un condensat
  à clé (HMAC, clé du module), jamais au nom en clair.
- Le mot de passe d'une adresse est haché (scrypt, sel propre). L'accès qu'il
  ouvre est un cookie `HttpOnly`, `SameSite=Lax`, signé par une clé du module, qui
  porte son échéance (une journée) et la version du mot de passe : le changer ou
  le retirer ferme tous les accès ouverts.
- Les pages publiques n'ont aucun script (`default-src 'none'`, formulaires sur
  la même origine, `frame-ancestors 'none'`). Un fichier ne s'affiche dans le
  navigateur que pour les types qui ne peuvent pas exécuter de code (images,
  son, vidéo, texte brut, sous `CSP: sandbox`) et pour le PDF, que le lecteur du
  navigateur isole lui-même (il perd `sandbox`, mais ne s'intègre que dans une
  page de la même origine : `frame-ancestors 'self'` et
  `X-Frame-Options: SAMEORIGIN`), toujours avec `nosniff` ; tout le reste part
  en pièce jointe. Le téléchargement du propriétaire passe par un ticket, sur
  l'origine de l'app, toujours en pièce jointe.
- Les signalements sont scellés par la clé serveur (`keys.sealBytes`, liés à
  leur référence) : ils se lisent sans aucun espace, survivent au dossier, et ne
  sont jamais montrés à qui a publié le contenu signalé. Le module déclare leur
  colonne (`sealed`) : une rotation de la clé serveur les ré-emballe
  ([KEY_ROTATION.md](./KEY_ROTATION.md)).

## Tableau blanc : l'étage ouvert, et les images sous la clé du module

Un tableau se dessine à plusieurs : le serveur fusionne les éléments reçus et
écrit la scène sans session, donc à l'étage ouvert. Un tableau peut aussi
naître scellé par le navigateur (`shareTier: 'perItem'`, voir
[Un tableau scellé](#un-tableau-scellé--une-clé-par-tableau-à-létage-navigateur)).

- Le titre, la scène (compressée avant scellement) et l'aperçu sont scellés à
  l'étage ouvert de l'espace d'origine du tableau, même quand on le dessine
  depuis un espace où il est projeté. Le déplacement les rescelle sous la clé
  de l'espace d'arrivée. Pendant une séance, la scène est en clair dans la
  mémoire du serveur. Le fond et le thème du tableau restent en clair : une
  couleur et un choix clair ou sombre, qui ne disent rien du dessin.
- Les images vivent dans le magasin d'objets, scellées au conteneur `DEVB` v2
  par une clé dérivée d'une racine tirée au sort au premier démarrage, scellée
  par la clé serveur dans `ft_whiteboard_key` (déclarée `sealed` : une rotation
  la ré-emballe, perdre `CRYPT_KEY_A/B` rend toutes les images illisibles). Ce
  niveau vaut l'étage ouvert, lisible sans mot de passe, mais avec deux écarts
  à connaître : les images ne sont pas séparées par la clé d'un espace, seulement
  par l'accès aux lignes qui les nomment (comme Hébergement), et une image
  retirée reste lisible jusqu'au balayage qui l'efface.
- La clé d'objet d'une image est tirée au sort et ne figure que dans sa ligne :
  elle ne se devine pas depuis l'identifiant du tableau, et une copie en reçoit
  une neuve. Copier et déplacer ne rechiffrent jamais une image.
- Les trames d'une séance ne vont qu'aux comptes qui y participent, sous la
  garde du droit de lecture de la salle. Un membre dont l'accès tombe pendant
  une séance peut encore recevoir des traits une vingtaine de secondes, le
  temps que sa présence, refusée, cesse de le tenir pour présent. Les curseurs,
  eux, ne circulent qu'entre les connexions que `whiteboard.join` a assises
  dans le canal du tableau, après les mêmes vérifications ; le hub les en sort
  quand elles quittent l'espace de leur siège ou perdent la lecture de la
  feature (`Docs/LIVE.md`).

### Un tableau scellé : une clé par tableau, à l'étage navigateur

Un tableau créé scellé le reste (`features/whiteboard/src/server/handlers.ts`,
`src/contracts/domain.ts`, et pour le navigateur `src/contracts/sealedBoard.ts`
et `src/client/session.ts`). Le navigateur tire pour lui une clé AES-256 et la
range en **une cellule de l'étage navigateur** (`ft_whiteboard_boards.board_key`,
déclarée dans `clientTier`). Tout ce qui dit le dessin est scellé sous cette
clé, hors de toute colonne déclarée : le titre, chaque élément, l'aperçu, les
octets de chaque image (`@deveye/types/crypto`, `newItemKey` et `openItemKey`,
blobs `I1.<…>`).

- **Pourquoi une clé par tableau.** Une scène est un seul blob et les images
  vivent au magasin d'objets : l'hôte ne saurait pas les resceller une à une
  quand une clé de l'étage est retirée ([L'étage navigateur](#létage-navigateur)).
  Il rescelle la cellule de la clé du tableau, comme toute cellule, et le
  tableau la suit en entier. Deux tableaux n'ont jamais la même clé : un
  élément ou une image recopiés dans un autre ne s'y ouvrent pas.
- **Ce qui lie une partie à sa place.** Chaque blob est authentifié avec ce
  qu'il porte (`title`, `element`, `preview`, `file`), un élément avec son
  identifiant, une image avec le pseudonyme sous lequel elle est rangée : mis
  à la place d'un autre, ils ne s'ouvrent pas. Le clair scellé d'un élément
  est l'élément entier, que le navigateur confronte à tout ce que l'enveloppe
  dit de lui : une enveloppe dont la version, l'ordre ou la suppression ont
  été changés n'est pas dessinée, et l'éditeur le signale.
- **Le pseudonyme d'une image.** L'identifiant d'une image chez Excalidraw est
  le condensé de son contenu : il la confirmerait à qui la possède déjà. Le
  serveur n'en voit qu'un pseudonyme tiré au hasard, jamais dérivé. Le vrai
  identifiant est dans le clair scellé de l'image et dans celui de l'élément
  qui la montre, et le navigateur refuse une image dont l'identifiant scellé
  n'est pas celui que l'élément attend sous ce pseudonyme.
- **La compression.** Un élément long est compressé avant d'être scellé, seul :
  aucun secret ne partage son flux avec un texte choisi par un autre. Sa
  taille scellée, que le serveur voit, dit un peu plus de son contenu que sa
  taille en clair.
- **Ce que le serveur fusionne.** Une enveloppe par élément : `id`, `type:
'sealed'`, `version`, `versionNonce`, `isDeleted`, `index`, `updated`, un
  `fileId` tiré au sort par le navigateur pour une image, et le blob. Le
  schéma est strict : aucun autre champ en clair ne passe. Un tableau scellé
  refuse tout élément, titre, aperçu ou image en clair ; un tableau ordinaire
  refuse toute enveloppe.
- **Ce qu'il range.** Les blobs du navigateur sous ses propres couches, comme
  pour un tableau ordinaire : l'étage ouvert pour la ligne, la clé du module
  pour les images. Une rotation de la clé serveur ou de celle d'un espace ne
  touche pas au sceau du navigateur, qui est dessous.
- **Les images** ne sont plus vérifiées ni soumises à la modération : le
  serveur n'en lit que la taille. Un exploitant qui ne l'accepte pas interdit
  ces tableaux (`WHITEBOARD_SEALED_BOARDS=false`).
- **Les curseurs et la bulle** passent scellés sous la clé du tableau
  (`sealLive`), en blocs de taille fixe que le serveur relaie sans lire :
  pendant un trait à main levée, la trace du curseur est le trait. Le sceau
  est lié à la connexion de l'émetteur, le serveur ne peut donc pas prêter la
  position d'un participant à un autre. Il voit toujours qu'un curseur bouge
  et quand, et peut resservir un ancien bloc : rien ne numérote ces trames.
  L'éditeur d'un tableau scellé coupe les curseurs de la popup tout le temps
  qu'il est ouvert (`useLiveCursorsOff`) : sans la clé (session verrouillée,
  tableau illisible) il n'en part aucun, pas plus que pendant le chargement.
  Détail : `LIVE.md`, « Un canal scellé ».
- **La porte.** Entrer, créer, renommer, supprimer : tout exige une session
  déverrouillée (`locked`), et la liste ne rend alors pas même les enveloppes.
  Sans cette garde, une session verrouillée pourrait écraser ou détruire ce
  qu'elle ne voit pas. Ce que l'éditeur ouvert envoie ensuite (éléments,
  images, aperçu, apparence, retour à son siège) passe pour qui est assis :
  s'asseoir a exigé le déverrouillage, et un compte qui valide chaque action
  ne pourrait pas dessiner autrement. Ce n'est pas le serveur qui ferme la
  porte derrière une session qui se verrouille : le navigateur rend son siège,
  couvre l'éditeur et n'envoie plus rien, et la clé du tableau quitte sa
  mémoire avec celle de l'étage. Le dessin déjà ouvert, lui, reste dans la
  mémoire de l'onglet, sous le voile. Tant qu'un tableau scellé est ouvert, la
  session ne se verrouille pas par inactivité. Dans un espace partagé, aucune
  session n'y est jamais dite verrouillée : la porte du serveur ne s'y
  applique pas, et c'est la clé des membres, que le navigateur n'ouvre que
  session déverrouillée, qui tient lieu de garde.
- **Ce que le serveur ne fait plus.** Il ne projette pas le tableau dans un
  autre espace, et personne d'autre non plus : sa clé ne quitte pas l'espace.
  Il ne le copie, ne le déplace ni ne le duplique : le navigateur s'en charge
  (`features/whiteboard/src/client/carry.ts`). Il rouvre éléments et images
  sous la clé du tableau et les réécrit sous une clé neuve, tirée pour
  l'arrivée, si bien que tenir l'original n'ouvre pas la copie. Vers un espace
  partagé, le tableau arrive ordinaire, lisible par ses membres et par le
  serveur, après une confirmation qui le dit, même quand les tableaux de cet
  espace sont chiffrés de bout en bout : on l'y recrée chiffré. Là où ces tableaux sont interdits, ou vers un compte sans chiffrement
  par mot de passe depuis un compte qui l'a, le navigateur refuse au lieu
  d'affaiblir en silence. Un élément ou une image qui ne s'ouvre pas arrête
  tout : rien n'est copié à moitié. Le titre d'un tableau dupliqué ne passe
  pas par le serveur. Dans l'export des données, l'archive du serveur cite
  le tableau, sans titre ni fichier, et le navigateur du titulaire écrit son
  `.excalidraw` dans une seconde archive que le serveur ne voit pas
  ([ACCOUNT_EXPORT.md](./ACCOUNT_EXPORT.md#larchive-du-navigateur)).
- **Ce qui sort du chiffrement.** Un `.excalidraw` enregistré depuis l'éditeur
  est un fichier en clair sur le poste. Le titre, lui, ne sort pas : ce que le
  module donne aux autres (la liste des Projets) dit « Tableau chiffré ».
- **Qui lit.** Un tableau scellé ne naît que là où le serveur ne garde pas la
  clé de l'étage (`ctx.clientTier.current()`, `held`) : il serait sinon
  lisible par lui, et trompeur pour son auteur. Dans l'espace personnel d'un
  compte chiffré par mot de passe, le navigateur seul le lit. Dans un espace
  partagé dont les tableaux chiffrés sont passés de bout en bout
  ([Les clés des membres](#les-clés-des-membres)), ce sont les membres qui
  détiennent la clé : celui qui l'attend voit la liste, ses tableaux
  ordinaires, et à la place d'un tableau chiffré ce qui lui manque
  (`ClientKeyGate`) ; il y entre seul dès qu'un détenteur la lui a transmise.
  Un compte qui désactive son chiffrement par mot de passe, ou un espace qui
  retire le sien, garde ses tableaux : ils restent des enveloppes, mais le
  serveur garde alors la clé de l'étage et saurait ouvrir celle de chacun.
- **Quand la clé de l'étage change** (un membre a perdu le droit et la clé des
  membres a été renouvelée, un compte a tiré une clé neuve, un chiffrement
  retiré est réactivé). L'hôte rescelle la cellule de la clé du tableau, mais
  cette clé-là reste celle qu'un ancien membre, ou le serveur tant qu'il
  gardait l'étage, a pu tenir. La ligne garde donc le rang de la clé de
  l'étage sous laquelle celle du tableau a été **tirée**
  (`ft_whiteboard_boards.key_kid`). Dès que ce rang n'est plus le courant et
  que le serveur ne garde pas l'étage, le tableau est « à renouveler » : toute
  écriture scellée est refusée (`conflict`, détail `staleBoardKey`), chacune
  disant le rang sous lequel elle scelle. Le serveur ne peut pas tirer la clé
  suivante : le navigateur d'un participant assis qui peut écrire s'en charge
  (`whiteboard.rekeyBegin`, `rekeyFile`, `rekey`,
  `features/whiteboard/src/contracts/rekey.ts`). Il prend le tour de la séance
  (une minute, prolongée à chaque image), tire une clé neuve, rescelle chaque
  élément, le titre, l'aperçu et les images que le dessin montre sous des
  pseudonymes neufs, puis pose le tout d'un seul geste, que la base refuse si
  le tableau a changé entre-temps. Les images scellées sous l'ancienne clé
  sont supprimées aussitôt, et les autres participants relisent le tableau
  (`whiteboard.rekeyed`). Une enveloppe que l'ancienne clé n'ouvrait pas reste
  telle quelle : personne ne la lisait déjà. Un tableau ouvert l'apprend en
  cinq secondes au plus pendant qu'on y dessine ; un tableau fermé garde son
  ancienne clé jusqu'à la première entrée de qui peut écrire, et un lecteur
  continue de le lire d'ici là. Comme pour toute clé des membres, ce que
  l'ancien membre a déjà lu lui reste connu, et une sauvegarde d'avant garde
  le tableau sous la clé qu'il tenait.
- **Ce que le serveur voit encore** : que le tableau existe, son fond et son
  thème, sous quelle clé de l'étage sa clé a été tirée, le nombre de ses
  éléments, leurs identifiants, versions, ordre et
  tailles, lesquels montrent une image, la sélection et le laser de chacun,
  qui dessine et quand. Il peut supprimer un élément, en retenir ou en rejouer
  une version ; il ne peut ni le lire ni en forger un.

## Uptime : l'étage ouvert appliqué à une tâche de fond

La feature Uptime (module `features/uptime/`, `src/server/service.ts` et
`src/server/handlers.ts`)
sonde des services HTTP **en continu, sans session ni mot de passe** : c'est le
serveur seul qui travaille, souvent alors que personne n'est connecté. Elle
utilise donc systématiquement l'**étage ouvert** :

- chiffrés (`ctx.cipher()` côté handlers, `deps.cipherFor()` côté ordonnanceur,
  qui n'expose _que_ cet étage, l'étage de session n'ayant aucun sens sans session) : le nom
  du service, son URL, le mot-clé attendu, la référence et le verdict
  d'intégrité, les messages d'erreur (ligne du service, ligne de chaque ping,
  ligne d'incident) et les canaux de notification
  (libellé, adresse mail, URL de webhook) dans `notification_channels`
  (voir [NOTIFICATIONS.md](./NOTIFICATIONS.md)) ;
- en clair : ce qui pilote la planification (`interval_seconds`,
  `timeout_seconds`, `enabled`, `last_checked_at`, et le rythme de lecture des
  fichiers : `integrity_interval_seconds`, `integrity_checked_at`,
  `integrity_failures`) et ce qu'agrègent les
  graphiques (`status`, `response_ms`, `http_status`, horodatages, agrégat
  journalier). Aucune de ces colonnes ne dit _quoi_ est surveillé.

Même garantie que la BMK CloudSync : protégé au repos, lisible par un serveur
vivant compromis. Le choix est ici structurel : un moniteur qui exigerait le mot
de passe ne pourrait tout simplement pas sonder.

Le client bâti publie aussi `/.well-known/deveye-build.json`, l'empreinte
SHA-256 de chacun de ses fichiers actifs (HTML, scripts, styles, WebAssembly,
SVG ; ni polices ni images). Ce n'est pas une preuve (le serveur qui le
sert pourrait le réécrire) mais la liste de ce qu'un contrôle d'intégrité tenu
par une **autre** instance doit relire ; la référence, elle, est apprise et
gardée là-bas. Voir [le README d'Uptime](../features/uptime/README.md).

## Stores : des clés privées tierces à l'étage ouvert

Stores (module `features/appstores/`) relève les chiffres et les avis des apps
chez Apple et Google **sans session**, toutes les demi-heures. Il tient donc
à l'étage ouvert ce qui est sans doute le secret le plus puissant de l'app : une
clé d'API App Store Connect (le fichier `.p8`, souvent de rôle Admin, seul rôle
qui réponde aux avis) ou la clé privée d'un compte de service Google.

- chiffrés : la clé privée dans sa propre colonne (`secret_enc`), jamais rendue
  au client (qui n'en voit que `hasSecret`), omise de l'export du compte et de
  toute copie ; ce qui l'identifie sans être secret (Issuer ID, Key ID, numéro
  de fournisseur, adresse du compte de service, bucket) ; le nom de chaque app,
  son identifiant au store, ses versions ; le texte des avis, leur auteur et les
  réponses ;
- en clair : ce que les écrans agrègent (téléchargements, notes, taux de
  plantage, revenus par jour et par devise, note de chaque avis) et ce qui pilote
  la synchronisation. `external_ref`, le condensé de l'identifiant d'une app au
  store, ne sert qu'à refuser un doublon dans l'espace.

Les adresses contactées sont écrites en dur (`api.appstoreconnect.apple.com`,
`oauth2.googleapis.com`, `storage.googleapis.com` et les API Google Play) : le
`token_uri` d'un JSON de compte de service est ignoré, sans quoi l'utilisateur
choisirait où le serveur envoie une assertion signée. Le nom du bucket, le nom
de paquet et le numéro de fournisseur sont validés avant d'entrer dans un chemin.

Même garantie que pour Uptime : protégé au repos, lisible par un serveur vivant
compromis. La parade est du côté du store : une clé se révoque chez Apple ou
Google sans passer par DevEye. Voir [le README de Stores](../features/appstores/README.md).

## Projets : l'étage choisi par l'utilisateur

Contrairement à Uptime (toujours ouvert) et au coffre (toujours à l'étage
navigateur), les projets laissent le choix **par projet**, à sa création :
`projects.security_tier` vaut `open` (l'étage ouvert) ou `guarded` (l'étage
navigateur, sous les clés du compte). Le choix ne se change pas ensuite : un
projet se copie, et la copie d'un projet confidentiel dans un espace partagé y
arrive ouverte. Comme pour une note privée, la fenêtre de création ne propose
le palier confidentiel qu'aux comptes qui ont activé le chiffrement par mot de
passe : sans lui, le serveur garderait une copie de la clé et saurait lire le
projet.

Un projet confidentiel est fait de cellules que le navigateur scelle
(`features/projects/src/client/sealed.ts`, `gestures.ts`) : le profil du
projet, le nom d'une colonne, le corps d'une carte, un jalon, un message, un
fait d'historique. Le serveur les range sans les ouvrir
(`features/projects/src/server/_shared.ts`) :

- il rend chaque objet avec sa cellule (`sealed`) et ses champs de contenu
  vides, que le navigateur remplit ;
- une écriture arrive scellée, avec en clair ce dont une requête a besoin
  (voir « Ce qui reste en clair, et pourquoi »). `assertForm` refuse un
  brouillon en clair sur un projet confidentiel, comme un brouillon scellé sur
  un projet ouvert, et `ctx.clientTier.assertFresh` refuse une cellule sous
  une clé retirée ;
- ce que le serveur calculait en lisant, le navigateur le calcule : la date et
  l'auteur d'une sous-tâche cochée, le nombre de sous-tâches obligatoires
  encore ouvertes (`required_open_count`, qui tient la règle « pas de carte
  terminée avec une sous-tâche obligatoire ouverte »), et les faits
  d'historique, scellés et remis avec le geste qui les cause. Le serveur
  vérifie que le genre de chaque fait est de ceux que ce geste inscrit, pas son
  libellé ;
- le serveur garde la porte (`assertProjectUnlocked`) : lire ou modifier un
  projet confidentiel exige une session déverrouillée, pour qu'une session
  verrouillée ne puisse ni emporter les cellules ni écraser ce qu'elle ne voit
  pas. Session verrouillée, `projects.list` ne rend d'un projet confidentiel
  que son existence et ses compteurs : la ligne est masquée, et le client
  propose de l'ouvrir, ce qui demande les clés du navigateur ;
- un projet écrit avant cet étage est converti comme toute cellule héritée
  (voir [L'étage navigateur](#létage-navigateur)) : au démarrage quand le
  serveur en a la clé, par le navigateur du compte sinon.

Le service du module ne connaît que `deps.cipherFor(ws)`, l'étage ouvert : ce
qu'il offre aux autres modules (`PROJECTS_USAGE_PROVIDER`) ne touche jamais un
projet confidentiel.

Ce qui en découle :

- **Tout l'arbre d'un projet suit l'étage de son projet** : colonnes, cartes,
  messages, jalons, événements d'historique. Pas de tier par ligne. Le cache
  git et les cibles de déploiement n'en font pas partie : objets d'espace, ils
  vivent à l'étage ouvert quel que soit le tier des projets qui les relient.
- **`guarded` n'existe qu'en espace personnel.** L'étage navigateur d'un espace
  partagé est sous une clé que tous ses membres reçoivent et que le serveur
  garde : le projet serait lisible par tous tout en s'annonçant confidentiel.
  Refus explicite plutôt que ce mensonge. Un espace partagé reste chiffré, sous
  la clé de l'espace, à l'étage ouvert.
- **Un projet confidentiel n'a pas d'intégrations.** La synchronisation git, le
  suivi de déploiement et les relevés tournent sans session et sans le
  navigateur : ils ne liraient rien. La règle est portée par la liaison
  elle-même : `projects.repoLink` et les autres commandes de liaison refusent
  un projet confidentiel, qui n'a pas non plus d'indicateurs. Les services des
  modules Git et Déploiements n'ont donc jamais un projet confidentiel à lire,
  et les lectures d'usage que Projets leur offre filtrent de toute façon sur
  l'étage ouvert.
- **Seul un projet ouvert se publie.** La page publique d'un projet
  (`features/projects/src/server/publicPage/`) déchiffre son tableau sans
  session, à l'étage ouvert, pour qui a le lien. Un projet confidentiel ne se
  publie pas, et la route revérifie l'étage à chaque calcul. Ce qu'elle garde
  en mémoire (le HTML, trente secondes) est ce que le visiteur lit de toute
  façon.

### Ce qui reste en clair, et pourquoi

Le module en garde plus que les autres, à dessein : ce sont les colonnes sans
lesquelles il faudrait déchiffrer des dizaines de milliers de lignes pour
afficher un écran.

- **`assignee_user_id`** : « toutes mes tâches, tous projets » en une requête.
  Le serveur connaît déjà l'appartenance à l'espace : il n'apprend rien de neuf.
- **`message_count` et le point d'eau haute de lecture** : le badge « des
  messages non lus ici » sans ouvrir un seul message.
- **`committed_at` et `author_ref`** : le graphe des commits est une agrégation
  SQL. `author_ref` est un condensé à clé de l'adresse e-mail, lié au dépôt :
  identité stable et graine de couleur, **sans adresse en clair**, et sans
  rapport avec le condensé de la même adresse dans un autre dépôt.
- **Les dates, `archived_at`, `counts_as_done`** : la frise, les retards et
  l'avancement, tous calculés sans clé.
- **Le statut, la priorité, l'estimation, `required_open_count`, le genre d'un
  fait d'historique** : d'un projet confidentiel, le serveur sait qu'une carte
  a été archivée, quand et par qui, jamais laquelle ni ce qu'elle dit.

Aucune de ces colonnes ne dit _quoi_ est fait, par qui hors de l'espace, ni ce
qui est écrit. Les titres, descriptions, messages, noms de branches et messages
de commit passent tous par le chiffre.

> **Corollaire à ne pas oublier** : le chiffrement est non déterministe, donc ce
> qui doit être **unique** ne peut pas être chiffré. D'où les colonnes `*_ref`
> (`author_ref`, `name_ref`, `tag_ref`), des condensés à clé qui portent
> l'unicité pendant que la valeur lisible vit dans le payload chiffré (voir
> « Les condensés »).

Les secrets d'accès (`ft_git_credentials.secret_enc` pour un jeton GitHub,
`ft_deploy_credentials.secret_enc` pour une clé Dokploy : chaque module possède
les siens) sont **toujours** sous l'étage ouvert, quel que
soit le tier des projets qui s'en servent : le service de fond doit les lire
sans session. Ils ne sont jamais renvoyés au client, qui n'en reçoit qu'un
booléen `hasSecret`.

## Ce que le serveur peut toujours lire

L'étage ouvert et la clé serveur portent tout ce dont un service de fond se
sert sans session. Aucun de ces identifiants n'est protégé par le chiffrement
par mot de passe : un serveur en marche les déchiffre seul, à tout moment. Les
formulaires où se saisissent les identifiants d'infrastructure (base, tunnel,
destination de sauvegarde, jeton, clé d'API, accès bancaire) le disent.

| Identifiant                                                                       | Colonne                                                                                                 | Ce qui s'en sert sans session                                    |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Mot de passe d'une base **ouverte**, mot de passe ou clé privée de son tunnel SSH | `database_connections.secret_enc`, `access_secret_enc`                                                  | le relevé des bases suivies, la source « base » d'une sauvegarde |
| Secret d'une destination de sauvegarde (S3, SFTP, WebDAV)                         | `backup_destinations.secret_enc`                                                                        | le planificateur de sauvegardes                                  |
| Identifiants IMAP et SMTP, jetons OAuth d'une boîte **ouverte**                   | `mail_accounts.credentials_enc`                                                                         | la relève du courrier, l'envoi des alertes par mail              |
| URL de webhook, adresse d'alerte                                                  | `notification_channels.target_enc`                                                                      | tout envoi d'alerte                                              |
| Jeton GitHub                                                                      | `ft_git_credentials.secret_enc`                                                                         | le suivi des dépôts                                              |
| Identifiants Dokploy et GitHub Actions                                            | `ft_deploy_credentials.secret_enc`                                                                      | le suivi et le lancement des déploiements                        |
| Clé `.p8` de l'App Store, clé de compte de service Google                         | `ft_appstores_sources.secret_enc`                                                                       | la synchronisation des stores                                    |
| Accès bancaire (clé Qonto, session Enable Banking)                                | `ft_finance_connections.content`                                                                        | le relevé des comptes                                            |
| Clés de fournisseurs (météo, NVD)                                                 | `weather_provider_keys.key_enc`, `feature_kv`                                                           | les appels à ces services, l'ingestion des CVE                   |
| Secret TOTP, numéro de téléphone                                                  | `user_2fa.secret_enc`, `user_phones.phone_sealed`                                                       | la connexion, avant toute session                                |
| Clés DKIM, clé de boîte, certificat TLS du serveur mail                           | `ft_mailserver_domain_keys.private_key`, `ft_mailserver_mailboxes.blob_key`, `ft_mailserver_tls.sealed` | la réception et l'envoi du courrier hébergé                      |

Ce qui borne le dégât n'est donc pas le chiffrement mais le privilège donné :
un compte de base en lecture seule, un jeton GitHub limité aux dépôts suivis,
une clé S3 limitée à son préfixe. Une machine, elle, n'obéit qu'à la politique
locale de son agent, que le serveur ne peut pas élargir (voir [L'agent](#lagent)).

Deux de ces identifiants peuvent sortir du tableau, au choix de l'utilisateur,
dans un espace personnel dont le compte a activé le chiffrement par mot de
passe : ceux d'une **boîte mail protégée**, et le mot de passe et le secret
d'accès d'une **base protégée par mot de passe**. Ils passent alors sous
l'étage de session, et le serveur ne s'en sert plus que pendant qu'une session est
déverrouillée. Le prix est dit à l'écran : une boîte protégée ne se relève que
consultée et n'envoie aucune alerte ; une base protégée n'a ni relevé
automatique ni alerte, et ne peut être la source ni d'une sauvegarde ni d'un
indicateur de projet. Seuls les deux secrets d'une base changent d'étage : son
nom, son hôte, son compte et son dernier relevé restent à l'étage ouvert. Le
serveur refuse l'étage protégé là où il ne protégerait rien (espace partagé,
chiffrement par mot de passe éteint).

Ce que le serveur ne peut pas déchiffrer, session verrouillée : l'étage de session
d'un espace personnel dont le compte a activé le chiffrement par mot de passe
(boîtes mail protégées, secrets des bases protégées). Ce qu'il ne peut
déchiffrer à aucun moment : l'étage navigateur du même espace (le coffre, les
notes privées, les projets confidentiels, les signatures de l'atelier PDF), et
un partage CloudSync chiffré de bout en bout.

## Ce qui reste en clair

Le chiffrement de DevEye est non déterministe : ce sur quoi une requête trie,
filtre, joint ou agrège ne peut pas le traverser. La règle, dans chaque
module : le **texte libre** (titres, intitulés, noms, notes, adresses,
identifiants) est chiffré ; les **nombres, dates, états et rattachements**
restent en clair. Qui lit la base sans la clé y voit donc la forme de
l'activité, pas son contenu.

- **Finances** : montants, TVA, dates, natures, pointage, rattachements à un
  compte ou à une catégorie, soldes d'ouverture et de clôture d'un relevé. Un
  solde et une répartition sont des `SUM(...) GROUP BY`. Chiffrés : intitulé,
  tiers, note, nom de compte, nom de catégorie, accès bancaires. Le journal
  d'audit ne porte pas les montants.
- **Facturation** : totaux, taux, quantités, prix unitaires, dates, statuts,
  numéros, devise. Chiffrés : identités et adresses de l'émetteur et du client,
  coordonnées bancaires, intitulés de ligne, références de paiement.
- **Projets** et **Git** : voir
  [Ce qui reste en clair, et pourquoi](#ce-qui-reste-en-clair-et-pourquoi).
- **Uptime** et **Stores** : voir leur section.
- **CloudSync** : le nom d'un partage, les chemins, les tailles, les dates, le
  dossier local de chaque appareil et le journal, y compris pour un partage de
  bout en bout. Seul le contenu des fichiers est chiffré.
- **Appareils** et **Sentinelle** : rien n'y est chiffré. Les rapports, les
  mesures, les processus et les constats sont des faits sur des machines, que
  le moteur lit sans session.
- **Météo** : le nom d'une ville et ses coordonnées.
- **Convertisseur** : le fichier envoyé et son résultat sont sur le disque du
  serveur, en clair, le temps de la conversion, puis une heure par défaut pour
  le résultat. Seuls leur nom et l'erreur éventuelle sont chiffrés en base.
- **Comptes et espaces** : nom d'utilisateur, adresse e-mail, avatar, nom d'un
  espace et de ses rôles, membres, adresses invitées, partages et droits.
- **Journaux** : le journal d'audit garde un an la description de chaque geste,
  qui cite des noms (un partage, une ville) et des chemins (un dossier parcouru,
  un fichier téléchargé ou écrit), avec l'adresse IP. D'un journal lu sur une
  machine, il garde le fait et la machine, pas la source. L'historique des connexions garde l'adresse
  IP quatre-vingt-dix jours.
- **Partout** : les identifiants de ligne, l'espace et le compte propriétaires,
  les dates de création et de modification, les tailles.

## Les condensés

Le chiffrement n'est pas déterministe : ce qui doit rester unique, ou se
retrouver sans être déchiffré, est doublé d'un condensé (`name_ref`,
`author_ref`…). Un condensé nu, un SHA-256 de la valeur, se recalcule par qui
devine la valeur : il confirme une hypothèse à quiconque lit la base, et un
membre peut comparer le sien à celui d'un autre espace.

La primitive `keys.ref` (`src/Services/refKeys.ts`) y répond : un HMAC-SHA256
sous une clé que seul le serveur détient, propre au module et à l'usage, et
lié à une portée (l'espace, l'élément) pour que la même valeur donne ailleurs
un condensé sans rapport. Sa racine est tirée au sort au premier démarrage et
scellée par la clé serveur (`server_ref_key`) ; le serveur refuse de démarrer
s'il ne sait pas l'ouvrir, plutôt que d'en tirer une autre.

Aujourd'hui, elle porte le condensé de l'identifiant saisi lors d'une connexion
ratée sur un compte inconnu (`usernameRef` au journal d'audit, où l'on tape
parfois son mot de passe par erreur), le nom d'une base de données
(`database_connections.name_ref`, lié à l'espace) et ceux de Git : le dépôt
(`slug_ref`, lié à l'espace), ses branches, ses tags et ses auteurs (liés au
dépôt), et ceux d'Audience : le nom d'un site (lié à l'espace), celui d'un
entonnoir et d'un formulaire, les libellés mesurés et les réponses comptées
(liés au site), l'empreinte d'un constat du module Audit (liée au dépôt
audité) : celle d'un secret trouvé dans un dépôt ne confirme plus ce secret à
qui le devinerait, ceux des Stores : la fiche d'une app chez un store (liée à
l'espace) et ses avis (liés à l'app), celui des Liens courts : le site d'où
vient une visite (lié à l'espace), et ceux de la veille CVE : le sujet d'un
constat (une faille sur un paquet, la fin de vie d'une version, lié à
l'espace) et les produits qu'un élément emploie (`ft_cve_asset_keys`).

Ce dernier est le seul condensé commun à toute l'instance : une CVE
fraîchement ingérée doit retrouver les espaces qu'elle touche sans rien
déchiffrer. Qui lit la base sans la clé n'y lit plus de nom de produit, mais
voit encore que deux éléments, fussent-ils de deux espaces, emploient un même
produit.

Un condensé lié à un espace ne le quitte pas : une copie arrive avec ceux de
sa destination, un déplacement les recalcule. Les lignes écrites sous l'ancien
format sont reprises par une étape de données, au premier démarrage qui la
porte ; si la clé d'un espace ne s'ouvre pas, le serveur refuse de démarrer
plutôt que de laisser cet espace à l'ancien format.

Un test empêche le motif de revenir (`scripts/lib/bare-digests.ts`) : tout
appel à une fonction de hachage sans clé, dans le serveur, le client, les
modules installés et `@deveye/types`, doit être déclaré par son fichier avec ce
qu'il condense et pourquoi une clé n'y changerait rien (`src/digests.json`
pour le socle, `deveye-digests.json` dans un module). Ce qui reste déclaré
tient en quatre familles : le condensé d'un jeton tiré au sort, dont l'aléa ne
se devine pas ; la somme de contrôle d'un fichier ou d'une archive ; ce qu'un
protocole tiers impose (S3, OpenSSH, OVH) ; et l'unicité d'une valeur trop
longue pour un index, lisible dans la colonne voisine.

## Ce que le serveur ne lit jamais

Au sens strict, celui où ni la clé ni le clair ne lui parviennent :

- **Le contenu d'un partage CloudSync de bout en bout.** La clé est tirée dans
  le navigateur et scellée pour chaque appareil (voir
  [De bout en bout](#de-bout-en-bout--la-clé-des-appareils)). Les métadonnées
  ci-dessus restent lisibles.
- **Un document travaillé dans l'atelier PDF.** Pages, signature, annotations,
  caviardage et mot de passe se font dans le navigateur, qui n'envoie rien.
  Deux exceptions : reconnaître le texte et alléger passent par le
  Convertisseur, donc par le serveur. Les signatures gardées sur le compte
  sont à l'étage navigateur : hors de portée du serveur pour un compte chiffré
  par mot de passe, sous une clé qu'il garde sinon.
- **Ce qui se tape et s'affiche dans un terminal distant, ce que
  l'explorateur de fichiers lit ou écrit sur une machine, et les journaux
  qu'on y lit** (listes, recherches, octets d'un fichier, source, filtre et
  lignes d'un journal), scellés entre le navigateur et l'agent de la machine
  (voir [L'agent](#lagent)). La machine, le genre de demande, le compte, la
  taille de la fenêtre, les chemins, le moment et le volume restent visibles.
  La garantie porte sur la session de l'utilisateur, et tient à la clé de la
  machine, qui se compare sur la machine : un serveur compromis peut toujours
  ouvrir une session à lui, dans ce que la politique de la machine permet.
- **Le moyen de paiement**, saisi chez le prestataire de paiement.
- **Le coffre de mots de passe d'un espace personnel, les notes privées, les
  projets confidentiels et les signatures gardées de l'atelier PDF**, quand le
  compte a activé le chiffrement par mot de passe (voir
  [L'étage navigateur](#létage-navigateur)). Le nombre d'entrées, leur date et
  leur taille restent lisibles, comme le dossier et le rang d'une note, et ce
  qu'un projet garde en clair pour ses écrans (voir
  [Projets](#projets--létage-choisi-par-lutilisateur)). Le coffre d'un espace
  partagé, et ce que garde un compte sans chiffrement par mot de passe, n'en
  font pas partie : le serveur garde leur clé.

Rien d'autre. L'étage de session n'en fait pas partie : le serveur le déchiffre
pendant qu'une session est déverrouillée.

## Ce qui est vérifié, et par qui

À chaque poussée : les tests unitaires du serveur, du client, des modules et de
l'agent ; un test qui confronte chaque requête des dépôts du socle à la garde
qu'elle déclare (espace, compte, appareil) ; un contrôle qui prépare, sur une
base MySQL jetable, chaque requête SQL que le serveur peut envoyer, puis relit
chacune et refuse celle qui cite une table d'espace sans la borner à un espace,
sauf dispense écrite avec sa raison ; un test qui refuse tout condensé sans
clé non déclaré (voir « Les condensés ») ; un
passage qui ouvre chaque module dans un vrai navigateur ; et les parcours de
la page « Tests et débogage », joués par des comptes jetables sur un serveur
démarré pour l'occasion : inscription et suppression d'un compte, espace
partagé à deux, double authentification, code par mail, mot de passe oublié,
et ceux que les modules déclarent. Parmi eux, un parcours de cloisonnement par
module qui a déclaré ses sondes : un second compte y tente chaque commande à
identifiant du module, depuis un autre espace puis comme membre sans droit, et
tout doit lui être refusé sans rien rendre. Les modules du dépôt qui n'ont pas
encore leurs sondes sont nommés dans
`src/features/_sdk/register.isolation.test.ts`. Les avis de sécurité des crates de l'agent
et des paquets npm du serveur sont relus chaque semaine.

Ce qui lit une entrée écrite par quelqu'un d'autre est aussi éprouvé sur des
entrées tirées au hasard, cent par propriété à chaque poussée, cinq mille
chaque semaine sur une graine que personne n'a choisie : les commandes IMAP
d'un client de messagerie, l'arbre MIME d'un message reçu, les trames d'un
agent, un relevé bancaire importé, le corps d'un formulaire public. Les
propriétés sont les mêmes partout : rien ne lève hors de l'erreur prévue, ce
qui est rendu respecte le contrat qui le reçoit, et le coût reste borné par la
taille de l'entrée. Les autres lecteurs (types publics, agent, modules privés)
ne le sont pas encore.

L'interface a ses tests de composants, joués sans navigateur contre un serveur
de théâtre qui ne remplace que la socket : le reste du client tourne pour de
vrai. Une quinzaine de composants en ont aujourd'hui, dont l'invite du mot de
passe (seule la clé de session part, une fois, et le mot de passe s'efface du
champ sur tout échec), la fenêtre
d'appairage d'un appareil (la commande à copier ne donne aucun droit sans un
geste, et porte exactement ceux qui sont cochés), le coffre et les notes. Les
autres sont nommés dans
`client/ui-tests.json`, une liste qui ne peut que raccourcir.

Ces contrôles sont écrits et tenus par le projet lui-même. Aucun tiers n'a
encore audité DevEye ni tenté de s'y introduire : les garanties de ce document
sont celles que le code et ses tests soutiennent, pas des garanties certifiées.
