# Tests et débogage

Une page d'administration (menu du compte, réservée à l'administrateur du
site) pour vérifier ce serveur tel qu'il tourne, production comprise, sans rien
y laisser. Sept sections : les parcours complets (essais de bout en bout), les
mesures, le chiffrement dans le navigateur, la montée en charge, le testeur de
mails, le suivi d'usage de DevEye dans Audience, et la galerie des composants.

Le code : les commandes `debug.*` dans `src/features/debug/` ne font que
valider, déléguer et auditer ; tout vit dans `src/Services/debug/`, un
sous-dossier par section (`e2e`, `bench`, `load`, `mail`, `selfTracking`), qui
ne s'importent pas entre eux, sauf `load`, bâti sur le harnais des parcours
(comptes jetables, client, porte, balayage). `runs.ts` est partagé : un essai à
la fois sur ce serveur, toutes sortes confondues, lancé hors de la commande
(qui rend son identifiant aussitôt) et relu chaque seconde par la page. Le
client est dans `client/src/Features/Debug/`.

## 1. Les parcours complets

Un parcours ouvre des comptes jetables, les fait passer par les vrais chemins
(HTTP et socket vers ce serveur même, dispatcheur compris), puis les supprime
avec tout ce qu'ils ont créé. Le socle en déclare cinq (cycle de compte,
espace partagé, double authentification, code par mail, mot de passe oublié),
les modules les leurs (`FeatureServer.e2e`).

### Zéro résidu, même après un plantage

C'est l'exigence qui dessine tout le reste.

| Ce qui resterait                                | Ce qui le retire                                                                                                 |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| comptes, espaces, éléments, sessions            | `deleteUserEverywhere` (cascade), et le `defer` d'un module pour ce qu'il tient en mémoire                       |
| journaux et inscriptions en attente d'un compte | `removeTestAccount`, et le balayage (un compte supprimé par lui-même est rattrapé par son nom dans ses journaux) |
| mails                                           | jamais envoyés : la boîte des essais retient tout mail vers `e2e.deveye.invalid`                                 |
| ce qu'un module laisse ailleurs (client Stripe) | son `sweep()`, appelé au démarrage, avant et après chaque essai                                                  |
| un essai interrompu (arrêt, plantage)           | au démarrage, l'essai passe en « arrêté », puis le balayage supprime ses comptes 30 s plus tard                  |

Trois décisions à connaître :

- **Un compte d'essai se reconnaît à `users.e2e_run`**, posé une fois, à sa
  création (`openAccount`, le seul chemin qui crée un compte), d'après son
  adresse. Jamais par l'adresse ensuite : le jour où un compte pourra changer
  d'adresse, une personne ne doit pas pouvoir devenir un compte d'essai (et, par
  exemple, obtenir Pro avec une carte de test). Côté SDK : `SdkAccount.e2e`.
- **Le domaine `.invalid` est réservé** (RFC 2606) : rien n'y est jamais
  remis. La boîte des essais (`e2e/mailbox.ts`) enveloppe l'expéditeur du
  serveur et retient tout mail vers ce domaine, attendu ou non. C'est aussi ce
  qui le ferme à un inconnu : le lien d'inscription ne lui arrive jamais.
- **Plusieurs serveurs peuvent partager une base** (un serveur de développement
  sur la base d'une instance, par exemple). Chaque compte d'essai porte
  l'étiquette de son serveur (`sha256(PUBLIC_ORIGIN)`, 6 caractères) : un
  serveur ne balaie que les siens, sous le verrou des essais, plus ceux de
  n'importe quel serveur créés il y a plus d'une heure (un essai ne dure jamais
  autant).

Les plafonds de débit : un essai relancé atteindrait vite ceux de
l'inscription. Le jeton de l'essai (`e2e/gate.ts`), tiré à chaque essai et
gardé en mémoire le temps qu'il dure, les lève, mais seulement depuis ce
serveur même : l'adresse TCP réelle, qu'aucun en-tête transmis ne change.

### Ajouter un scénario

Dans un module : une entrée `e2e` de son `FeatureServer`, un scénario
(`id`, `label`, `skip?`, `external?`, `moderator?`, `passwordEncrypted?`,
`steps`), des étapes qui
lèvent pour échouer. `external` nomme le tiers sans lequel il ne peut pas
réussir (GitHub, Stripe) : la page l'affiche, la CI le laisse de côté.
`moderator` ouvre le compte jetable en modérateur de l'instance, ce qu'il faut
pour envoyer une commande déclarée `moderation: true`. `passwordEncrypted`
l'ouvre chiffré par son mot de passe, pour ce qui n'existe que sous une clé
que le serveur ne garde pas. Une étape est arrêtée
au bout de 20 s, ou de son `timeoutMs` ; un parcours au bout de deux minutes,
allongées de ce que ses étapes demandent au-delà de ces 20 s. Le
contexte (`SdkE2eContext`) donne un compte jetable connecté, `send` par sa
socket, `fetch` vers une route publique, `waitFor`, et `defer`, à appeler
juste après avoir créé quelque chose, avant ce qui peut échouer.
`clientCipher()` rend le chiffre de l'étage navigateur que l'appareil du
compte tiendrait, et `renewClientKey()` tire une clé neuve à un compte
`passwordEncrypted`. `fetch` rend
`status`, `body` et `headers`, aux noms en minuscules et aux valeurs répétées
jointes par `, ` ; il ne suit pas les redirections : un 302 revient tel quel,
sa cible dans `headers.location`. Ce qui vit
dans les tables du module part avec le compte ; seul ce qui vit ailleurs
(un planificateur en mémoire, un objet chez un tiers) demande un `defer`, et un
`sweep` s'il peut survivre à un plantage. Exemples : `features/notes`,
`features/uptime`, `features/audience`, `features/shortlinks` (une redirection
lue par `headers.location`), `features/whiteboard` (des images dans le magasin
d'objets, que le `defer` retire avec leur tableau, y compris après un
déplacement vers un second espace), `features/appstores` (une app sans store,
sa liaison à un projet, le refus d'une clé mal formée : la vraie
synchronisation demande les clés d'un vrai compte de store, elle se vérifie à
la main) ; pour un objet chez un tiers (un client Stripe), le module de
facturation des comptes déclare un `sweep`.

Dans le socle : `src/Services/debug/e2e/scenarios/`, même forme, avec
`accounts: 0 | 1 | 2` pour les comptes ouverts avant la première étape.

### Le parcours de cloisonnement

Un module déclare, dans son entrée `e2e`, ce qu'un intrus tenterait
(`isolation`, type `FeatureIsolation` du SDK) : ce qu'il sème chez une victime
(`seed`, qui rend les identifiants créés), ce que la victime relit (`reads`) et
ce que l'intrus envoie avec ces identifiants (`probes`). L'hôte en bâtit le
parcours `<module>.isolation`, à deux comptes (`e2e/isolation.ts`) :

| Étape                                                             | Ce qui doit tenir                                                                  |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| La victime sème dans un espace partagé, puis relit ses données    | chaque lecture réussit et porte la marque que `seed` a posée                       |
| L'intrus, depuis son espace                                       | chaque sonde est refusée, aucune réponse ne porte la marque                        |
| L'intrus, en nommant l'espace de la victime                       | même exigence                                                                      |
| L'intrus, membre de l'espace sans aucun droit                     | même exigence                                                                      |
| Avec le droit d'écrire il voit, puis chaque élément lui est fermé | il lit les données ; une fois l'élément fermé à son rôle, plus rien de lui ne sort |
| Les données de la victime n'ont pas bougé                         | chaque lecture rend exactement ce qu'elle rendait                                  |

Un refus ne compte que s'il est `forbidden` ou `not_found` : une sonde refusée
pour `validation` ne prouve rien, c'est une faute du bloc. Deux marques sont
remises à `seed` : `canary`, à mettre partout, et `itemCanary`, réservée à ce
que montre un élément partageable (son titre), que plus aucune réponse ne doit
porter une fois l'élément fermé.

Ce que le bloc n'a pas à écrire :

- une commande dont les seuls champs requis sont des identifiants semés
  (`{ noteId }`) est sondée d'office ;
- une commande qui ignore un identifiant étranger au lieu de le refuser (un
  réordonnancement) se dit `lenient`, avec sa raison : sa réponse et les
  données de la victime sont alors seules jugées ;
- une commande à identifiant qui ne se sonde pas se dit `exempt`, avec sa
  raison.

`isolationProblems` (SDK) vérifie le bloc sans serveur : chaque commande dont
l'entrée porte un champ `id`, `ids`, `…Id` ou `…Ids`, ou qui déclare
`access.item`, a une sonde ou une dispense, et chaque sonde est acceptée par le
schéma de sa commande. `src/features/_sdk/register.isolation.test.ts` l'affirme
pour tout module installé qui déclare son bloc, et tient la liste des modules
du dépôt qui ne l'ont pas encore : elle ne peut que rétrécir. Exemple :
`features/notes/src/server/e2e.ts`.

### Hors de la page : `npm run e2e`

Les mêmes parcours, lancés sans navigateur (`scripts/e2e-all.ts`) : le compte
de développement semé se connecte, lit le catalogue, lance les parcours par
lots et suit chaque essai par `debug.runGet`, comme la page.

| Commande                         | Ce qu'elle lance                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| `npm run e2e`                    | un serveur à lui (l'API seule), puis tous les parcours qui ne dépendent que de lui |
| `npm run e2e -- notes.lifecycle` | ceux qu'on nomme, tels quels                                                       |
| `npm run e2e -- --external`      | aussi ceux qui dépendent d'un tiers                                                |
| `npm run ci:smoke`               | le smoke de chaque module, puis ce même tour sur le serveur du smoke               |

Le tour échoue sur une étape ratée, un ménage incomplet, un compte d'essai
resté en base, ou un parcours qui se dit ignoré (`scripts/lib/e2e-report.ts`).
Un parcours qui ne peut vraiment pas tourner quelque part s'y nomme dans
`E2E_EXPECTED_SKIPS` (identifiants séparés par des virgules ; celle de la CI
est dans `.github/workflows/ci.yml`). Un nom que le serveur ne connaît plus
le fait échouer aussi : la liste ne vieillit pas en silence.

Le serveur du tour (`scripts/lib/test-server.ts`) part de l'environnement du
poste et y impose ce qui le rend reproductible :

- un expéditeur de mails déclaré sur un port où rien n'écoute : les parcours à
  mail tournent, la boîte des essais retient leurs mails, et aucun autre ne
  quitte le poste ;
- pas de second écouteur (`PUBLIC_LISTEN_PORT` vide) ni de stockage objet
  (`STORAGE_S3_ENDPOINT` vide) ;
- `OUTBOUND_ALLOW_PRIVATE`, pour qu'une surveillance d'Uptime joigne ce serveur
  à son adresse locale ;
- les inscriptions ouvertes, sans quoi le cycle de vie d'un compte s'ignore.
  Le réglage est rangé par origine : il ne vaut que pour ce serveur d'essai.

La base reste celle des variables `DB_*` : une base jetable, ou toute base où
un essai a le droit de tourner.

## 2. Les mesures

Ce que coûte chaque opération à cet instant, pour comparer d'une charge à
l'autre : base, écriture annulée, scellement, hachage de mot de passe, HTTP en
local et par l'adresse publique, poignée de main SMTP, et deux sondes
mesurées par le navigateur (commande par la socket, requête HTTP). Chaque
mesure enregistre aussi ce que faisait le serveur (retard de la boucle, CPU,
mémoire, charge, connexions) : c'est ce qui permet de lire un écart.

Sans danger en production : une sonde après l'autre, jamais en parallèle,
quelques itérations, un plafond par sonde et 30 s pour le tout. Le hachage
Argon2 occupe le pool de threads : une ou trois fois seulement.

Ajouter une sonde : une entrée de `PROBES` (`bench/probes.ts`). Elle doit être
bornée, et ne rien laisser (l'écriture se fait dans une transaction annulée).

## 3. La montée en charge

Combien d'utilisateurs simultanés ce serveur tient, en ordre de grandeur : des
utilisateurs simulés arrivent petit à petit jusqu'au nombre visé (10 à 500), sur
la durée choisie (1 à 30 min), puis tiennent 30 s de palier. La page en tire le
moment où les temps de réponse se dégradent, celui où le serveur sature, et ce
qui l'occupe à chaque instant.

### Un utilisateur simulé

Un compte jetable, ouvert comme ceux des parcours (`users.e2e_run`, domaine
`.invalid`), qui fait ce que fait une page : la vraie route de connexion,
`/api/auth/me`, la socket, puis l'accueil (les lectures de session et la tuile
de chaque fonctionnalité). Ensuite, toutes les 2 à 8 s, il ouvre une vue au
hasard, ou une fois sur cinq écrit une note (ajout, modification, archive,
suppression, comme le scénario de Notes). Sans Notes, il ne fait que lire.

Les lectures se trouvent seules dans le registre des commandes
(`load/actions.ts`) : un `*.count` (une tuile) ou un `*.list` (une vue), sans
`mutates`, hors administration, dont l'entrée accepte `{}`. Un module nouveau
est couvert sans rien déclarer.

Un seul hachage Argon2 pour tous les comptes de l'essai : la connexion vérifie
toujours le mot de passe, mais un hachage par compte pèserait sur la mesure sans
rien représenter. Quatre arrivées en vol au plus, pour la même raison.

### Ce qui se mesure

Par seau de 5 s (10 s au-delà de 5 min de montée) : utilisateurs connectés,
sockets du serveur, commandes, refus, erreurs, médiane et p95 des temps de
réponse vus par les utilisateurs, arrivées, et le relevé du serveur des mesures
(`systemWatch` : CPU, boucle, mémoire).

Le temps par fonctionnalité vient de `Services/featureLoad.ts`, inerte tant que
la montée ne l'écoute pas. Il est branché à deux endroits : autour du handler
dans le dispatcheur (la fonctionnalité de la commande, sinon son préfixe) et
autour de chaque tour d'un `createTicker` (les tâches de fond des modules). Il
compte tout le serveur, vrais utilisateurs compris. C'est du temps écoulé,
attente de la base comprise, pas du CPU : il dit ce qui occupe le serveur, pas
ce qui chauffe le processeur.

- **Référence** : la médiane des p95 des trois premiers seaux mesurés.
- **Dégradation** : le premier de deux seaux de suite où le p95 dépasse le
  double de la référence, et 100 ms de plus au moins.
- **Saturation** : deux seaux de suite au-delà d'un p95 de 3 s, de 5 %
  d'erreurs ou d'1 s de retard de boucle. La montée s'arrête là : c'est un
  résultat, l'essai ne passe pas en échec pour autant.

Limite à connaître : les utilisateurs simulés tournent dans le processus du
serveur. Leur coût est faible devant celui des commandes, mais le vrai seuil
est un peu plus haut que celui mesuré.

### Rien ne reste

Comme pour les parcours : la montée balaie avant de commencer, ferme les
sockets à la fin, puis `sweepTestResidue` supprime chaque compte par le vrai
chemin (notes et espaces compris), ses journaux et ce que les modules gardent
ailleurs. `residueAfter` doit valoir zéro, sinon l'essai est en échec. Un arrêt
en pleine montée laisse le balayage du démarrage finir le travail. Les bornes
viennent de là : 500 comptes au plus (le motif des adresses d'essai a trois
chiffres) et 30 min de montée au plus (un compte d'essai de plus d'une heure
est balayé par tout serveur de la base).

## 4. Le testeur de mails

Tous les mails que ce serveur sait envoyer, construits par la même fonction
qu'en vrai sur des données d'exemple, envoyés à une adresse saisie depuis leur
vrai expéditeur : celui du serveur (`SMTP_*`) pour l'inscription, la
suppression du compte et les abonnements ; une boîte d'un espace dont
l'administrateur est propriétaire pour ceux qui partent d'un espace
(Rendez-vous, Facturation, alertes). Dix envois par dix minutes et par
administrateur : l'expéditeur du serveur ne doit pas devenir un canon à spam.

Un module déclare ses mails dans `FeatureServer.mailSamples`. Un échantillon
qui ne passe pas par le vrai constructeur ne prouve rien : c'est la seule
règle. Un mail du serveur rend un `SdkAccountMailMessage` (la mise en page est
celle de `accountMail.send`, `renderAccountMail`), un mail d'espace le message
du transport Mail.

## 5. Le suivi d'usage

L'usage de DevEye lui-même, dans un site Audience de l'instance : les pages
ouvertes, les actions faites (chaque commande qui écrit, depuis le
dispatcheur), les refus rencontrés (avec leur code : un quota atteint se lit
autant qu'une panne), et les routes d'authentification. Anonyme comme tout
site suivi : ni cookie, ni nom de compte, un visiteur ne se reconnaît pas d'un
jour à l'autre.

- **La clé ne quitte jamais le serveur.** Le navigateur envoie ses pages à
  `/api/tracking`, qui les dépose dans Audience par `AUDIENCE_SELF_PROVIDER`,
  sans passer par la route publique : un tiers ne peut rien écrire dans le site,
  seules les pages de l'app (par leur `Origin`) y déposent des chemins statiques.
- **Le réglage vaut pour un serveur** (`instance_settings`, rangé par
  `PUBLIC_ORIGIN`) : un serveur de dev sur la base de la prod n'écrit rien dans
  le site de la prod.
- **Qui ne compte jamais** : le trafic des essais et les comptes d'essai ; les
  administrateurs sont écartés par défaut (un interrupteur les compte).
- **Une page se nomme par un chemin statique**, jamais un identifiant : la vue
  ouverte (`/uptime`), la sous-vue qu'un module déclare par `useSubView`
  (`/audience/site/traffic`), ou la coquille de réglages
  (`/settings/uptime/notifications`). Le même chemin nourrit le rapport de bug.
- **Une même action d'une même connexion ne compte qu'une fois par 10 s** : un
  texte enregistré à la frappe n'est pas cent actions.

« Créer l'audience » déclare le site dans l'espace personnel de
l'administrateur et s'y branche ; « Utiliser un site existant » n'accepte
qu'un site d'un de ses espaces, sans quoi l'usage de DevEye irait à un tiers.

### Les pages publiques

La page d'état (`STATUS_PAGE_URL`) et le site vitrine (`SITE_URL`) ont chacun
leur site Audience à côté de celui de l'app, dans le même espace, mesuré par
la balise publique comme un site tiers : une vue par page, les clics nommés,
le plafond par adresse d'un site neuf. « Créer l'audience » les déclare avec
celui de l'app ; « Créer les sites manquants » rattrape une adresse réglée
après coup. Le réglage les garde sous `status` et `site`, et « Débrancher »
les oublie avec le reste.

- **La page d'état lit sa clé chez DevEye** (`GET /api/statuspage/tracking`,
  sous le jeton de la sonde), au même rythme que les destinations des alertes :
  rien à régler chez elle, et la pause du suivi lui retire sa balise.
- **Le site vitrine, statique, la reçoit à sa construction** : la section donne
  les deux arguments à coller (`PUBLIC_AUDIENCE_ORIGIN`, `PUBLIC_AUDIENCE_KEY`).
  Son site porte aussi le formulaire `contact` (sujet, nom, e-mail, message,
  tous requis), déclaré strict : c'est ce que sa fenêtre « Écris-moi » envoie,
  et les messages se lisent dans les retours du site, dans Audience.

## 6. La galerie

Tous les composants de l'interface, en vrai et manipulables, dans chaque mode
de rendu et désactivés. Les jetons du thème et les icônes sont lus dans les
feuilles chargées, à l'exécution : rien à tenir à jour. Un composant nouveau
s'y ajoute dans la section de sa famille (`Features/Debug/Gallery/sections/`).

## 7. Le chiffrement dans le navigateur

Ce que le navigateur de l'administrateur sait faire du chiffrement que l'app
lui demande, et en combien de temps. Tout se mesure sur l'appareil : aucune
commande ne part au serveur, et rien n'est gardé d'une mesure à l'autre.

| Ligne                              | Ce qu'elle dit                                                                                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Réponses connues                   | `selfTest` de `@deveye/types/crypto` : les vecteurs publiés de chaque primitive, la cellule scellée et la clé emballée, refus d'octets modifiés compris |
| Clé tirée du mot de passe          | Argon2id dans son worker, sous chacun des deux profils, et si le résultat est celui que le serveur tire du même mot de passe et du même sel             |
| Sceller, ouvrir, dériver, échanger | le temps d'une opération : AES-256-GCM sur 1 Mio, HKDF, un échange X25519                                                                               |
| Une clé confiée à un autre onglet  | une clé non extractible passée par `BroadcastChannel` doit arriver capable d'ouvrir ce qu'elle a scellé                                                 |

Deux jeux de fonctions se mesurent : celles du navigateur (WebCrypto), et leur
repli en JavaScript (`@deveye/types/crypto/pure`). Un navigateur ne donne les
siennes qu'à une page servie en https ou depuis `localhost` : sur une instance
ouverte en http par une adresse du réseau, l'app n'a que le repli, la page le
dit et ne propose que lui. Mêmes octets des deux côtés, mais une clé du repli
est un tableau d'octets ordinaire, qu'un script de la page peut lire, quand
celle du navigateur ne se relit pas.

Argon2id est compilé en WebAssembly (`hash-wasm`), ce que la politique de
contenu permet par `'wasm-unsafe-eval'` dans `script-src` (`src/app.ts`) : ni
`eval`, ni script en ligne. Le worker ne sert qu'à un calcul et meurt avec lui
(`client/src/crypto/argon2.ts`).

Le code : `client/src/Features/Debug/sections/CryptoSection.tsx` pour l'écran,
`cryptoBench.ts` pour la mesure, `client/src/crypto/argon2Vectors.ts` pour ce
que le serveur tire des deux profils.
