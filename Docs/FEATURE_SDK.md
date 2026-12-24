# Le SDK des modules de features

Doc de **mainteneur** : le tiers qui développe un module lit la doc anglaise du
[template](https://github.com/Gerem66/DevEye-Feature-Template), celle-ci dit
comment l'app tient sa part du contrat.

## Le modèle

Un module est un **package compilé** : il vit dans son dépôt (créé depuis le
template), l'app le déclare dans `features.config.json`, et
`npm run gen:features` écrit la glue (committée, le serveur n'ayant pas de
build). Rien ne se charge à chaud ; installer = une dépendance npm + une entrée
de config + une génération. Les features de l'app vivent dans `features/*`
(workspaces npm) et passent par le même chemin qu'un module tiers ; les modules
privés s'installent par `features.local.json`, l'overlay gitignoré qui résout
un module par son chemin.

Un module ne s'installe jamais depuis l'interface. Importer un dossier depuis
l'écran reviendrait à téléverser du code qui s'exécute côté serveur avec tous
les droits du serveur (la base entière, les clés, les archives), et aucune
validation de manifest n'y change rien : le manifest peut être honnête et
`handlers.ts` malveillant. L'activation reste un geste d'administrateur au
déploiement, et un import à chaud demanderait un vrai bac à sable (processus
séparé, capacités restreintes), qui n'existe pas.

Une feature est **tout entière** dans son répertoire : ses contrats zod et son
domaine dans `src/contracts/`, son manifest dans `src/manifest.ts`, ses
handlers, son dépôt, ses migrations et ses services dans `src/server/`, ses
écrans dans `src/client/`. `@deveye/types` ne garde que l'identité d'une
feature de l'app (son id dans les enums, son descripteur dans
`src/domain/featureRegistry.ts` : ce que les écrans des autres doivent savoir
sans l'ouvrir) et les points de couplage déclarés (`src/sdk/providers.ts`, le
protocole des agents). Les commandes d'un module s'enregistrent au démarrage
par son manifest ; le registre natif ne les porte pas.

## Les trois étages

1. **`@deveye/types/sdk`** (publié) : le contrat. Ids `x-<slug>` pour les
   modules externes, l'id de l'enum pour une feature de l'app, `FeatureManifest`
   et `validateManifest`, le contexte serveur (`SdkFeatureContext`,
   `FeatureStore`, la façade `DevEyeFacade`), les contrats client
   (`FeatureClient`), les harnais de test (`createTestContext`,
   `createTestServiceDeps`). **C'est la surface publique** : elle se versionne,
   elle ne casse pas.
2. **Le serveur** : `src/features/_sdk/` adapte. `register.ts` projette les
   définitions SDK en `FeatureDefinition` natives (accès de LA feature + extras
   en enveloppe) : le dispatcheur ne sait pas qu'un module existe. `context.ts`
   est la frontière exacte de ce qu'un handler voit ; `store.ts` porte la règle
   de chiffrement du magasin clé-valeur (mode figé sur la ligne, `'session'`
   inexprimable côté services) ; `facade.ts` garde chaque appel aux natives
   derrière `nativeCapabilities` ; `service.ts` construit les
   `FeatureServiceDeps`. Migrations de modules : deuxième passe du runner
   (`src/db/migrate.ts`), après tout le socle, enregistrées `<id>/<fichier>`,
   tables `ft_<slug>_` vérifiées par le générateur ; les tables antérieures au
   préfixe sont listées dans le `deveye-feature.json` du module. Une table de
   module qui référence `devices.id` par une clé étrangère lit la collation de
   cette colonne dans `INFORMATION_SCHEMA` au moment de se créer (`CONCAT` +
   `PREPARE`, `features/deploy/src/server/migrations/002_device.sql`) : ni
   déclarée en dur, ni héritée du défaut de la base, les deux cassent la clé
   sur une base restaurée d'un dump, où `devices` arrive avec sa collation
   épinglée.
3. **Le client** : `client/src/sdk/index.ts` est le barrel servi sous l'alias
   `deveye-sdk-client`, LE seul import d'un module. `sdk/modules.ts` enregistre
   descripteurs et ressources au chargement, `sdk/registry.ts` les sert au
   catalogue, à la coquille de réglages, à `RoleDialog` et à la téléportation.

## La frontière stable / interne

**Un seul package, `@deveye/types`.** Une coupe `@deveye/sdk` séparée est la
cible à terme (audience et rythme de version différents) ; `src/sdk/` est
autonome, et la coupe sera mécanique le jour du premier module tiers.

Est stable : tout ce qu'exportent `@deveye/types/sdk*` et le barrel
`deveye-sdk-client`. Tout le reste est interne et peut bouger. Élargir la
surface = l'ajouter à l'un de ces deux endroits, mettre à jour le portrait typé
du barrel, publié DANS `@deveye/types` (`src/sdk/client-ambient.d.ts`, que le
template tire par une entrée `include` de son tsconfig), et la doc REFERENCE du
template. `npm run check:sdk` (dans `client/`) vérifie mécaniquement que le vrai
barrel honore ce portrait : une dérive casse la CI de l'app, jamais le build
d'un tiers. Jamais d'export « en douce » par un autre chemin.

Un module in-repo a un privilège de plus, commenté à chaque usage : il peut
importer un service RÉELLEMENT partagé de l'app (le garde SSRF de
`Services/netFetch`) là où le barrel ne suffit pas. Un module externe, jamais :
le même garde lui arrive par `ctx.net.fetch`. Côté client, aucun import
`@/…` pour personne. S'il manque quelque chose au SDK, on l'ajoute au SDK.

Un module déclare `@deveye/types` en `peerDependencies` (la seule du template) ;
les modules in-repo y ajoutent `react` et `zod`, résolus depuis l'app.

## Les sentinelles, en trois couches

1. `validateManifest` et les vérifications du générateur (ids, collisions,
   version minimale de `@deveye/types` par `minTypesVersion`, préfixe SQL) : la
   CI du template ET `gen:features`.
2. `gen:features --check` dans le `ci` de l'app : la glue committée ne peut pas
   dériver de la config.
3. Le boot. `registerModules` (`_sdk/register.ts`) refuse : un manifest
   invalide, un id déclaré deux fois, `notify` sans `notifies`, un `shareTier`
   autre que `'never'` sans entrée `items`, un arbre de copie invalide, une spec
   d'environnement mal formée, `manifest.domains` sans `server.domains` (et
   l'inverse), des `server.quotas` qui ne suivent pas le manifest, une commande
   hors `scope: 'account'` dans un module `accountOnly`, des clés de
   `mailSamples` ou d'`e2e` invalides, deux modules qui demandent `signupHint`.
   Puis, sur l'ensemble fusionné : le registre refuse une commande déclarée
   deux fois (module et native), `buildTopicIndex` (`_topics.ts`) exige que le
   préfixe d'un module soit son id et que tout `mutates` nomme un sujet connu,
   `assertAccessDeclared` (`_permissions.ts`) que chaque commande déclare son
   accès. `createModuleServices` refuse deux offreurs du même provider,
   `modulePublicRoutes` une route sans la capacité `'routes.public'` ou montée
   sur `/`, et `assertExportCoverage` (`Services/accountExport/coverage.ts`) une
   table sans sort dans l'export de compte.

## Ce que le SDK offre, et qui s'en sert

Chaque point se lit dans `src/sdk/` de `@deveye/types` (`manifest.ts`,
`server.ts`, `client.ts`, `providers.ts`) et dans au moins un module installé.

### Les hooks de l'agent

`FeatureService.agentHooks` (capacité `'agents'`, réservée aux ids natifs)
reçoit les événements entrants : `onAgentConnect`, `onAgentOffline`, la
télémétrie une fois persistée par l'app et pour les seuls appareils actifs
(`onReport`, `onMetricsBatch`, `onIntegrity`, `onAuthEvents`), le protocole
de synchronisation (`onSyncChanged`, `onSyncIndex`, `onSyncChunk`, `onSyncAck`,
`onSyncBusy`, `onSyncOpResult`), et `onDeviceKeyChanged` quand un appareil
annonce une autre clé que celle que l'hôte tenait (ce qu'un module avait
scellé pour l'ancienne n'y est plus lisible). `moduleAgentHooks()`
(`_sdk/register.ts`) les agrège pour `src/agent/ws.ts`, qui ne connaît aucun
module ; un hook qui lève est isolé et journalisé, et un service arrêté par la
maintenance n'en reçoit plus. Sentinelle lit les quatre hooks de télémétrie et
décide seule de ce qu'elle surveille ; CloudSync lit ceux de synchronisation.

Dans l'autre sens, la façade `agents` (`ctx.deveye.agents`, `deps.agents`)
porte les ordres sortants, aux noms du hub : les requêtes `requestSync*` et le
fan-out `publishSync*` (CloudSync), `requestScan` et `pushConfig` (Sentinelle),
les ordres de fichiers `requestFilesMutate` / `requestFilesUpload` /
`awaitFilesOp` / `cancelFilesOp` et l'archive tirée par crédits
`archiveFolder` (Sauvegardes), `dockerRun` et `dockerInventory`
(Déploiements), `openTcp` vers la boucle locale de la machine ou un hôte de ses
`tunnel_targets` (Sauvegardes), que les helpers `deviceRelay` du SDK
(`relayDeviceOptions`, `authorizeRelayDevice`, `relayForAuthor`,
`openDeviceTunnel`) emballent en choix d'un appareil, revérification du droit
de son auteur et écouteur local, avec le champ `DeviceRelayField` côté client
(Bases de données, Déploiements), et `disconnectAgent`, `requestDestroy`,
`servedManifest`, `metricIntervals`, `buffered` (Appareils). `ctx.transport` est le socket de
l'appelant (`subscribeSync`, `sendSyncChunk`). La configuration poussée à un
agent est recomposée par l'app (`src/agent/config.ts`), qui demande sa part à
Sentinelle par `SENTINEL_AGENT_CONFIG_PROVIDER`. La garde d'un appareil est
unique, `src/agent/authorize.ts`, et la façade `devices.authorize` l'appelle.

### Les providers, dans les deux sens

Un provider est un contrat nommé (`src/sdk/providers.ts` de `@deveye/types`)
qu'un service offre dans `FeatureService.providers` et que n'importe qui lit à
l'exécution : l'app par `moduleProvider(clé)`, un module par
`ctx.providers.get(clé)` ou `deps.providers.get(clé)`. Le lecteur ne sait pas
qui offre la clé, et dégrade proprement quand personne ne l'offre
(`undefined`) ; une clé n'a qu'un offreur, le boot refuse le second.

L'app lit : `ACCOUNT_PLAN_PROVIDER` (l'offre d'un compte : `Services/quota.ts`,
`features/_planPauses.ts`, `features/user/plan.ts`), `MAIL_TRANSPORT_PROVIDER`
(le transport des alertes e-mail, `Services/notifications.ts`, et la façade
`mail.listAccounts`), `SENTINEL_AGENT_CONFIG_PROVIDER` (`src/agent/config.ts`),
`PROJECTS_USAGE_PROVIDER` (quels projets relient un élément,
`features/sharing/_shared.ts`), `AUDIENCE_SELF_PROVIDER` (le suivi d'usage de
DevEye lui-même, `Services/debug/selfTracking`). Les modules se lisent entre
eux : Projets lit les contrats d'éléments (`UPTIME_ITEMS_PROVIDER`,
`DATABASE_ITEMS_PROVIDER`, `DEPLOY_ITEMS_PROVIDER`, `GIT_ITEMS_PROVIDER`,
`AUDIENCE_ITEMS_PROVIDER`, `HOSTING_ITEMS_PROVIDER`, `WHITEBOARD_ITEMS_PROVIDER`,
`APPSTORES_ITEMS_PROVIDER`) avant de relier un élément ; Sauvegardes lit `DATABASE_BACKUP_PROVIDER`,
`MAILSERVER_BACKUP_PROVIDER`, et le contrat d'arborescence commun à
`CLOUDSYNC_BACKUP_PROVIDER` et `HOSTING_BACKUP_PROVIDER` pour ses sources ;
Uptime lit `DEPLOY_ITEMS_PROVIDER`, `GIT_ITEMS_PROVIDER` et
`PROJECTS_USAGE_PROVIDER` pour ses sources de déploiement (`list`,
`authorize`, `activity`, `linkedItems`) ; le module de facturation des
comptes offre `ACCOUNT_PLAN_PROVIDER` ; le module de modération automatique
offre `MODERATION_PROVIDER` (`check` d'un fichier qui arrive, par son SHA-256
et son nom, et `ban` d'empreintes après un retrait), qu'Hébergement consulte à
l'envoi et au renommage, et CloudSync avant chaque transfert
([features/moderation/README.md](../features/moderation/README.md)).

Côté client, `FeatureClient.providers` est le jumeau : les écrans lisent par
`moduleClientProvider(clé)` (`client/src/sdk/registry.ts`). Les onglets d'un
projet composent ainsi les composants d'Uptime, de Bases de données, de
Déploiements, de Git, d'Audience, d'Hébergement, du Tableau blanc et de Stores
(`*_CLIENT_PROVIDER`), et la
tuile d'appareil de l'accueil vient de `DEVICES_CLIENT_PROVIDER`.

### Les tickets de session

Un module ne voit ni identifiant de session ni clé. Ce qu'il tend au
navigateur hors du fil WebSocket (l'URL d'une pièce jointe, le `state` d'un
retour OAuth, l'envoi d'un fichier) passe par
`ctx.secrecy.ticket(payload, { ttlSeconds })` : un jeton signé par l'hôte
(`signModuleTicket`, `src/auth/jwt.ts`), lié à la session de l'appelant, à
l'espace et au module, deux minutes par défaut. Une route publique du service
le rend par `deps.secrecy.redeem(ticket)` en
`{ userId, workspaceId, payload, cipher: { server, session | null } }` :
l'étage de session tant que la session est déverrouillée, `null` sinon, et `null`
pour un ticket périmé, d'un autre module, ou dont la session a pris fin. Mail
(pièces jointes), Convertisseur (envoi et récupération d'un fichier) et
Hébergement s'en servent.

Un ticket est au porteur : qui le présente est servi. Un geste qui doit finir
là où il a commencé (un consentement OAuth : le `state` d'un lien envoyé à un
tiers ne doit jamais ranger le compte de ce tiers dans l'espace de
l'expéditeur) ne se finalise donc pas dans la route de retour. Celle-ci rend
le code et le `state` à la page qui a ouvert la fenêtre, qui les remet à une
commande du module ; celle-ci rend le ticket par `ctx.secrecy.redeem(state)`,
qui ne répond qu'à la session qui l'a émis. Mail (`mail.oauthFinish`) et
Finances (`finance.bankFinish`) font ainsi. Le harnais simule les trois
(`createTestContext().secrecy.ticket` et `.redeem`,
`createTestServiceDeps().secrecy.redeem`).

### Les routes publiques et `postStream`

Capacité `'routes.public'` : `FeatureService.publicRoutes(app: SdkPublicApp)`
déclare des routes sans session, `get` et `post` avec par route un
`rateLimit`, un `bodyLimit` (le défaut de l'hôte vaut un mégaoctet), `rawBody`
(les octets exacts, pour une signature de webhook) et `exposure`
(`'everywhere'` par défaut ; `'app'` pour ce que seul le navigateur connecté
appelle, un téléchargement à ticket, un retour OAuth). La requête porte
`headers`, `body` décodé, `query`, `params`, `host` (normalisé, jamais une
preuve) et `ip` ; la réponse est chaînable (`header`, `code`, `send`). L'hôte
monte ces routes sur chacun de ses écouteurs (`modulePublicRoutes(app, 'app')`
dans `src/app.ts`, `'public'` dans `src/publicApp.ts`), journal silencieux,
garde de maintenance, et retient leurs chemins pour son délégateur CORS
(`isModulePublicPath`, motifs compris pour un chemin paramétré). La racine `/`
est refusée au boot : elle appartient à l'hôte (voir les domaines). Audience
(la balise), Mail (`exposure: 'app'`), Uptime, Projets, Facturation, Serveur
mail, Finances, Convertisseur, Hébergement, Rendez-vous, Liens courts et le
module de facturation des comptes en déclarent.

Une route qui reçoit un fichier se déclare par
`postStream(path, { maxBytes, exposure: 'app', rateLimit? }, handler)` : le
corps n'est ni décodé ni tamponné, l'hôte le rend en flux (`body.bytes()`,
`body.contentLength`) et coupe la connexion au-delà de `maxBytes`, dans un
contexte Fastify à lui où aucun parseur n'est enregistré. `exposure: 'app'`
est obligatoire et littéral, le chemin n'admet pas de paramètre, la route reste
hors des chemins que le délégateur CORS élargit (un envoi venu d'un autre site
s'arrête au prévol), et s'authentifie par un ticket. Convertisseur
(`features/convert/src/server/routes.ts`) et Hébergement s'en servent.

### Les domaines

Un module qui sert quelque chose sous un nom que l'espace possède déclare
`manifest.domains` (`hint`, `service`, `placeholder?`, `removal?`, `web?`) ET
l'entrée serveur `domains` (`records`, `probe`, `useCount?`, `onRemoved?`) ; le
boot refuse l'un sans l'autre. La coquille rend l'onglet Domaines
([SETTINGS.md](./SETTINGS.md)). La vérification a deux étages. La propriété est
l'affaire du socle : un TXT `_deveye.<hôte>` portant `deveye-<slug>=<jeton>`
(`domainOwnershipRecord`, `src/sdk/domains.ts` de `@deveye/types`), relu par
`Services/domains/engine.ts`. Le service est celle du module : sa `probe` n'est
appelée qu'une fois la propriété acquise, et rend une phrase plutôt que de
lever. Un domaine vérifié ne retombe qu'au troisième échec d'affilée
(`FAILURES_BEFORE_DROP`), à l'un ou l'autre étage. La table est
`feature_domains` (hôte unique par fonctionnalité, tous espaces confondus), la
passe de fond `Services/domains/verifier.ts` (env `DOMAIN_PROBE_TICK_SECONDS`,
`DOMAIN_OK_SECONDS`, `DOMAIN_PENDING_SECONDS`), et les crochets reçoivent un
contexte sans session (`FeatureDomainsContext` : `repo`, `origins`,
`cipherFor`, `storeFor`, `keys`, `dns`, `logger`). `onRemoved` passe avant la
suppression : s'il lève, le domaine reste. Le module lit ses domaines par
`ctx.domains` (`list`, `get`, `verified`, dans l'espace actif) et
`deps.domains` (`findByHost`, `get`, `listVerified`, tous espaces : de quoi
router une requête entrante par son nom d'hôte). Rendez-vous, Serveur mail,
Uptime, Projets, Facturation, Hébergement et Liens courts déclarent des
domaines.

Un manifest dont les domaines servent des pages déclare `domains.web: true`
(Uptime, Projets, Facturation, Rendez-vous, Hébergement, Liens courts). Le socle
ajoute alors, entre la propriété et la sonde du module, ses propres contrôles
(`Services/domains/web.ts`) : le nom pointe vers l'origine publique, puis y
répond en HTTPS avec un certificat valable, chacun avec sa phrase. Ces noms sont
ceux que le proxy lit sur `/api/domains/proxy` (`Services/domains/proxy.ts`, env
`DOMAIN_PROXY_TOKEN`, `DOMAIN_PROXY_UPSTREAM`, `DOMAIN_PROXY_ENTRYPOINT`,
`DOMAIN_PROXY_CERT_RESOLVER`) pour obtenir seul leurs certificats ; un
certificat qui arrive laisse le service `pending`, pas `failed`. Ils se comptent
à la limite d'offre `domains.hosts` ([QUOTAS.md](./QUOTAS.md)), et `domain.list`
rend le mode des certificats (`https`) et cette limite (`quota`). La sonde du
module n'a plus qu'à prouver que c'est cette installation qui répond : un jeton
servi sous `/.well-known/deveye-<slug>` (Facturation :
`features/invoicing/src/server/domains.ts`), et chaque route publique ne sert,
sous un domaine client, que l'espace qui le possède.

La racine d'un domaine client (`GET /`) appartient à l'hôte : aucun module n'y
monte de route. Un service qui veut y répondre, pour un nom qui EST la page
(une page de statut d'Uptime), déclare `domainRoot(req, reply, domain)`
(capacité `'routes.public'` et `domains.web` exigés). `modulePublicRoutes`
monte `GET /` sur les deux écouteurs : un hôte qui n'est pas une origine de
DevEye et qu'un module a VÉRIFIÉ (pas seulement pointé : le proxy reçoit aussi
ceux-là) va au premier module installé qui sert sa racine, derrière la garde de
maintenance ; tout le reste retombe sur le repli de l'écouteur, le client sur
l'app et 404 sur la surface publique. Le module route par le `domain` reçu,
jamais par l'en-tête. Uptime, Projets et Hébergement servent une racine.

Un nom dont le module définit tous les chemins (`go.example.com/promo`) se sert
par `hostRequest(req, reply, domain)`, exclusif de `domainRoot` : il reçoit
chaque GET ou HEAD qu'aucune route n'a pris, racine comprise. La requête
(`SdkHostRequest`) ajoute à celle d'une route publique `method` et `path` tel
que reçu (encodé, sans la chaîne de requête) ; l'hôte n'a aucune route pour la
décoder. Le module y répond sur ses domaines VÉRIFIÉS (`domain` est ce domaine)
et sur ses hôtes propres, `ownHosts` : des noms de l'instance que le module sert
en entier, hors de tout client, lus dans sa configuration (le domaine court de
Liens courts, `SHORTLINKS_ORIGIN`), et alors `domain` vaut `null`.
`hostHooksProblem` (`_sdk/register.ts`) arrête le boot sur `hostRequest` à côté
de `domainRoot`, sans `'routes.public'`, ou sous un manifest dont les
`domains` ne sont pas `web` ; sur un `ownHosts` sans `hostRequest`, mal formé
(`DOMAIN_HOST_PATTERN`), égal à l'hôte de l'app ou de la surface publique, ou
revendiqué par deux modules.

`modulePublicRoutes` monte alors, en plus de `GET /`, une route `GET /*` sur les
deux écouteurs, et seulement si un module installé déclare `hostRequest`. Les
routes déclarées gagnent toujours. `serveHost` cherche d'abord le module dont
c'est un hôte propre, puis le premier module installé qui a vérifié ce nom et
répond à ce chemin (`domainRoot` à la racine, `hostRequest` partout), derrière
la garde de maintenance et le même plafond de débit que la racine ; ce qu'aucun
ne prend retombe sur le repli de l'écouteur. La recherche d'un domaine vérifié
reste en cache 30 secondes par module et par nom, absences comprises : une
redirection ne relit pas la base à chaque passage. Les hôtes propres sont
réservés comme ceux de DevEye (`reservedHosts`) : `domain.add` les refuse à tout
espace, et le fournisseur HTTP de Traefik (`/api/domains/proxy`) ne les route
jamais : l'exploitant les fait router lui-même (`SHORTLINKS_ORIGIN` dans
`.env.template`). Liens courts sert ainsi ses redirections.

Un module peut aussi tenir **son propre écouteur** : `ownListener: { port }`,
lu dans son env, exige `ownHosts` et `hostRequest`. `index.ts` ouvre alors un
troisième écouteur (`buildPublicApp(featureId)`, le harnais de la surface
publique réduit à ce module, sans sonde de vivacité) ; `modulePublicRoutes(app,
{ only })` n'y monte que lui, et les écouteurs de l'app et de la surface
publique ne montent plus aucune de ses routes ni ne servent ses noms. Le
fournisseur de Traefik envoie ses domaines vérifiés au même port que l'amont
(`DOMAIN_PROXY_UPSTREAM`), sous un service à part, et `domain.add` refuse un nom
déjà déclaré par une fonctionnalité servie par un autre écouteur : un nom ne va
qu'à un seul. `hostHooksProblem` refuse un écouteur propre sans hôte propre, sur
un port invalide, sur celui de l'app ou de la surface publique, ou revendiqué
deux fois. Un essai de bout en bout qui demande l'un de ses noms
(`headers.host`) part vers son port (`listenerPortForHost`). Liens courts
l'ouvre par `SHORTLINKS_LISTEN_PORT`.

L'hôte sert aussi, sur les deux écouteurs et donc sous tout domaine client,
l'icône de DevEye en 64 pixels à `DEVEYE_ICON_PATH` (`/deveye-icon.png`,
`src/assets/deveye-icon.png`) : l'icône d'onglet d'une page publique qui n'en a
pas à elle. Une adresse et non une URL de données, que les aperçus de lien et
les robots savent suivre.

### Les clés dérivées et le scellement

`keys` (`ctx.keys`, `deps.keys`) emballe du matériel de clé possédé par le
module sous la clé serveur, jamais de la donnée utilisateur :
`sealBytes(plain, context)` / `openBytes(sealed, context)` scellent sous une
sous-clé propre au module (`serverKeysOf`, `_sdk/host.ts`), si bien qu'un blob
scellé par un module ne s'ouvre ni dans un autre ni comme une clé de l'app, et
`context` (`<table>:<colonne>:<id>`) lie le blob à sa ligne.
`derive(salt, info, length)` est une HKDF-SHA256 sur la même clé, jamais
stockée : pour ce qui doit survivre à la base (une clé rangée en table
dormirait dans la sauvegarde qu'elle protège). Sauvegardes en dérive la clé de
ses archives, que `scripts/restore-backup.mjs` refait sans DevEye ; Audience le
sel de ses visiteurs ; Finances et Hébergement s'en servent aussi.

**Les étapes de données.** `dataSteps` (`FeatureServer`) porte les reprises
qu'une migration SQL ne sait pas faire parce qu'il leur faut une clé :
recalculer un condensé, sceller une colonne qui ne l'était pas. L'hôte joue
chaque étape une fois, au démarrage, après les migrations et avant tout
service (`src/db/dataSteps.ts`), et la note dans `_data_steps` sous
`<module>/<id>`. Une étape qui lève arrête le démarrage, comme une migration.
Elle s'écrit pour pouvoir repartir du début (un démarrage coupé la rejoue) ;
quand ce n'est pas possible, `atomic` la joue et la note dans une seule
transaction. Son `cipherFor` lève quand la clé d'un espace ne s'ouvre pas, au
lieu de rendre `null` : une étape ne doit pas prendre une clé absente pour une
cellule illisible.

`ref(purpose, scope, value)` rend un condensé à clé (HMAC-SHA256, 32
caractères hexadécimaux) : de quoi retrouver une ligne par une valeur chiffrée
sans la déchiffrer, un nom qui doit rester unique, un auteur à regrouper. Un
SHA-256 nu se recalcule en devinant la valeur ; celui-ci demande une clé que
seul le serveur détient, propre au module et à `purpose` (un par colonne).
`scope` est ce dans quoi la valeur est unique : l'espace pour le nom d'un
élément, l'élément pour ses lignes filles. La même valeur sous deux portées
donne deux condensés sans rapport : rien ne relie deux espaces, et un membre ne
peut pas éprouver une hypothèse depuis un espace à lui. La clé vient d'une
racine scellée en base (`src/Services/refKeys.ts`), pas d'une dérivation : une
rotation de la clé serveur ne change aucun condensé. Normaliser `value` avant
(casse, espaces) si deux écritures doivent se confondre.

Un condensé sans clé ne passe pas inaperçu : un test de l'app
(`scripts/lib/bare-digests.ts`) relève chaque `createHash(`, `crypto.hash(` et
`subtle.digest(` d'un module installé, tests exclus, et échoue sur celui que
le `deveye-digests.json` du module ne déclare pas. Une entrée par fichier, avec
le nombre d'appels et la raison :

```json
{
    "allow": {
        "src/server/tokens.ts": {
            "count": 1,
            "reason": "Le condensé d'un jeton tiré au sort : son aléa ne se devine pas."
        }
    }
}
```

Ce qui s'y déclare sans gêne : un jeton aléatoire, la somme de contrôle d'un
fichier, un ETag, ce qu'un service tiers impose. Ce qui n'y a pas sa place : le
condensé d'une valeur que le module chiffre par ailleurs (un nom, une adresse,
un identifiant chez un tiers). Celle-là passe par `ref`. Une ligne dont le
fichier ne condense plus rien fait échouer le test, comme un compte qui ne suit
plus.

### L'étage navigateur

Ce qu'un module ne veut pas que le serveur lise se scelle dans le navigateur.
Le serveur du module devient un rangement : il reçoit une cellule
(`S1.<rang>.<…>`), la garde, la rend.

```ts
// Client : un chiffre par geste, jamais gardé. Ce qui scelle puis envoie passe par `withClientKey`.
await withClientKey(manifest, async (cipher) =>
    api.send('password.add', { sealed: await cipher.seal(JSON.stringify(entry), 'entry') })
);
const cipher = await api.clientCipher();
const plain = await cipher.tryOpen(row.sealed, 'entry'); // null : ce navigateur ne l'ouvre pas

// Serveur : la cellule telle qu'elle arrive, après une seule vérification.
await ctx.clientTier.assertFresh(input.sealed);
await ctx.repo.create({ content: input.sealed });

// Déclaration : ce qui laisse l'hôte faire le reste.
clientTier: {
    cells: [{ table: 'passwords', column: 'content', label: 'entry', key: ['id'], from: 'session' }];
}
```

- **Le chiffre** (`ClientCipher`) : `seal`, `open`, `tryOpen`, `isLost` et
  `protection`, qui dit qui d'autre pourrait ouvrir ce qu'il scelle.
  `isLost(blob)` répond vrai pour une cellule scellée sous une clé qui
  n'existe plus (abandonnée par un espace partagé dont plus aucun membre ne
  la détenait) : rien ne l'ouvrira plus, c'est le moment de proposer de
  retirer ce qu'elle portait. Jamais sous les clés d'un compte : celle qu'un
  mot de passe oublié emporte n'a rien scellé. Une
  cellule que `tryOpen` rend `null` sans cela peut s'ouvrir plus tard, ou
  ailleurs.
  `escrowed` : le serveur garde une copie de la clé. `zeroKnowledge` : espace
  personnel, chiffrement par mot de passe activé, plus rien sous une clé en
  retrait. `endToEnd` : espace partagé dont la fonctionnalité est passée de
  bout en bout, plus rien sous la clé de l'espace. Un écran ne dit « le
  serveur ne peut pas lire » que sur les deux derniers, et le plus simple est
  de poser `ClientProtectionNote`, qui écrit la phrase juste dans les trois
  cas. `clientCipher()` ouvre l'invite du mot de passe quand l'onglet n'a
  pas les clés, et lève `UnlockCancelledError` si elle est refermée. Quand le
  code de récupération du compte ne couvre pas encore ses clés, il fait
  d'abord noter un code neuf, et ne rend rien avant : ce qu'on scellerait
  partirait avec un mot de passe oublié. Le module n'a rien à écrire pour
  cela ;
  `peekClientCipher()` ne demande jamais rien et rend `null` à la place : pour
  ce qui se relit sur le geste de quelqu'un d'autre. `{ reread: true }` fait
  d'abord relire ses clés à l'onglet, pour une cellule que le chiffre en main
  n'a pas ouverte et qu'une clé arrivée depuis ouvrirait. `{ scope: 'account' }`
  prend les clés du compte quel que soit l'espace affiché, pour une commande
  `access: { scope: 'account' }`.
- **Le nom** (`label`) lie la cellule à ce qu'elle porte dans le module : une
  cellule scellée sous un nom ne s'ouvre pas sous un autre, ni dans un autre
  module.
- **`assertFresh`** refuse ce qui n'est pas une cellule (`validation`) et une
  cellule scellée sous une clé qui n'est plus la courante, ou que le code de
  récupération du compte ne couvre pas encore (`conflict`, avec le détail
  `staleKey`, que `isStaleKeyRefusal` de `@deveye/types` reconnaît). Le
  module borne lui-même la taille (`sealedCellSchema.max(...)`), et garde le
  verrou s'il en veut un (`ctx.secrecy.isUnlocked()`).
- **`ctx.clientTier.current()`** rend `{ kid, held }` : le rang de la clé sous
  laquelle l'étage scelle dans cet espace (`null` tant qu'aucune n'existe), et
  si le serveur en garde une copie. Pour un module qui tient sous l'étage
  autre chose que des cellules : il refuse de créer ce qui se dirait « de bout
  en bout » là où `held` est vrai, et sait par `kid` qu'une clé à lui, tirée
  sous un rang antérieur, est à tirer de nouveau (le tableau blanc et la clé de
  ses tableaux).
- **`withClientKey(manifest, run, { scope? })`** donne à `run` le chiffre que
  `clientCipher()` rendrait. Une clé peut être renouvelée pendant qu'une page
  est ouverte : quand le serveur refuse la cellule pour cela, l'onglet relit
  ses clés et `run` est rappelé une fois avec le nouveau chiffre. Tout geste
  qui scelle puis envoie s'écrit dedans, le scellement compris ; un autre
  échec, ou un second refus, remonte tel quel. Un `send` fait hors de lui
  remonte ce refus, et l'onglet relit quand même ses clés : le geste refait
  passe.
- **La déclaration** (`FeatureServer.clientTier.cells`) nomme la table, la
  colonne, le nom de la cellule, la clé de la ligne, et l'étage d'où la colonne
  vient (`from`) quand elle existait avant. L'hôte s'en sert pour amener à
  l'étage ce qui était resté sous l'ancien (au démarrage là où il garde la clé,
  par le navigateur du compte sinon), pour faire resceller ce qu'une clé en
  retrait scellait, et pour l'export du compte : l'archive porte ce que le
  serveur ouvre, le fichier compagnon ce que seul le navigateur ouvre, dans
  l'espace personnel comme dans un espace partagé chiffré de bout en bout. Le
  module n'écrit rien de tout cela. Une table déclarée ici figure aussi dans
  `accountExport.tables`, sa colonne parmi les `sealed`.
- **Une colonne qui mêle les étages** le dit par `where` : `'is_private = 1'`
  pour le contenu d'une note, cellule du navigateur quand elle est privée, blob
  de l'étage ouvert sinon. L'hôte ne touche alors qu'aux lignes retenues.
- **Une clé par élément**, pour ce qui est trop gros ou trop dispersé pour des
  colonnes déclarées (une scène rangée en un blob, des fichiers au magasin
  d'objets). `newItemKey(cipher, label)` du SDK client tire une clé dans le
  navigateur et rend sa cellule, que le module range dans une colonne
  déclarée ; `openItemKey(cipher, label, cell)` la rouvre. Un test ou un
  parcours d'essai prend celles de `@deveye/types/crypto`, qui reçoivent le
  fournisseur en premier. Les parties de l'élément se scellent sous cette clé
  (`seal` rend un texte `I1.<…>`, `sealBytes` des octets nus, qu'`itemText` et
  `itemBytes` portent dans un champ JSON quand la partie n'est pas un texte :
  compressée, binaire), chacune liée à ce qu'elle est (`label`) et à son
  identifiant (`bind`) : une partie mise à la place d'une autre, ou dans un
  autre élément, ne s'ouvre pas. L'hôte ne rescelle que la cellule de la clé
  et l'élément la suit en entier. Le serveur du module ne juge que la forme
  (`isItemSealed`) et borne les tailles. La cellule d'une table que le module
  exporte lui-même
  (`'custom'`) n'entre ni dans l'archive ni dans le fichier compagnon : la clé
  d'un élément ne sert à rien sans ses parties. C'est l'export du module qui
  dit ce qu'il en fait : son serveur compte l'élément (`ctx.leftToBrowser`),
  et son client l'ouvre et l'écrit en fichier dans l'archive du navigateur
  (`FeatureClient.accountExport`,
  [ACCOUNT_EXPORT.md](./ACCOUNT_EXPORT.md#les-fichiers-dun-module)). Le
  tableau blanc scelle ainsi un tableau
  ([SECURITY_MODEL.md](./SECURITY_MODEL.md#un-tableau-scellé--une-clé-par-tableau-à-létage-navigateur)).
- **Copier un élément** : l'arbre de copie du module nomme la valeur du palier
  (`tier: { column: 'is_private', open: 0, client: 1 }`), et l'hôte fait voyager
  scellées les colonnes déclarées ici, que le navigateur rouvre et rescelle en
  route ([SHARING.md](./SHARING.md), « Un élément chiffré par le navigateur »).
  Le module n'écrit rien de plus. L'hôte refuse au démarrage un arbre qui
  annonce `tier.client` sans cellule déclarée, et une cellule que l'arbre
  voudrait expurger (`redact`).
- **De bout en bout dans un espace partagé** : `clientTier: { memberKeys: true }`
  dans le manifeste (refusé à un module `accountOnly`, et sans cellule
  déclarée côté serveur). L'hôte ajoute alors un onglet « Chiffrement » aux
  réglages de la fonctionnalité dans un espace partagé, où un membre qui gère
  l'espace la scelle sous une clé que ses membres se transmettent
  ([SECURITY_MODEL.md](./SECURITY_MODEL.md#les-clés-des-membres)). Le module
  n'écrit rien de la cryptographie ; il lui revient trois choses. Sa vue passe
  sous `ClientKeyGate` (`<ClientKeyGate manifest={manifest} what='ce coffre'>`),
  qui prend sa place tant que ce compte ne peut pas ouvrir la clé et dit ce qui
  lui manque. Et `clientCipher()` peut lever `ClientKeyUnavailableError`
  (`status` : `waiting` ou `blocked`) : aucun geste de l'onglet n'ouvrira la
  clé, ce n'est ni une panne ni une invite refermée. `useClientKey(manifest)`
  rend l'état (`ready`, `locked`, `waiting`, `blocked`) tenu à jour, le chiffre
  quand l'onglet le tient déjà, et `ensure()`, qui demande au besoin le mot de
  passe, ou de noter un code de récupération neuf (l'état est `locked` dans
  les deux cas). Enfin, ses écritures passent par `withClientKey` : la clé se
  renouvelle quand un membre qui la détenait perd son droit, dans le
  navigateur d'un autre membre. `clientTier.renewalAdvice` (une proposition
  sans majuscule ni point final, 120 caractères au plus) dit quoi faire de ce
  que l'ancien membre a déjà lu ; l'onglet « Chiffrement » l'écrit après
  « Ce que {pseudo} a déjà lu reste connu de cette personne : ». Le même
  onglet retire ce chiffrement (le contenu repasse sous la clé de l'espace,
  dans le navigateur d'un détenteur) et abandonne une clé que plus aucun membre
  ne détient : la fonctionnalité revient alors sous la clé de l'espace, avec
  des cellules que `isLost` reconnaît. Une suppression qui doit rester
  possible sur ces cellules ne demande donc ni déverrouillage ni chiffre : le
  coffre retire ainsi ses entrées perdues.
  Un module dont seule une partie passe par l'étage le dit par
  `clientTier.covers` (« les tableaux chiffrés » : un groupe nominal au
  pluriel avec son article, sans majuscule ni point final, 60 caractères au
  plus). L'onglet « Chiffrement » parle alors de cette partie et dit que le
  reste ne change pas. Ce module ne met pas toute sa vue sous `ClientKeyGate` :
  il la pose là où l'élément chiffré s'ouvrirait, et laisse le reste utilisable
  à qui attend la clé (`useClientKey` lui donne l'état).
- **Ce que le navigateur calcule** se partage par les contrats : une fonction
  pure du module (`digestNote` des Notes) sert au serveur pour ce qu'il lit et
  au client pour ce qu'il ouvre, et les deux listes se ressemblent.
- **Ce que le serveur ne fait plus** : lire, valider le contenu, chercher
  dedans, l'agréger, le servir sans personne devant l'écran. Ce qui en a besoin
  n'a pas sa place à cet étage.
- **Tests** : `paperCell(plain)` et `readPaperCell(blob)` du harnais serveur
  (`@deveye/types/sdk/testing`) fabriquent une cellule à la forme d'une vraie,
  et `createTestContext({ clientKid })` règle la clé courante. Côté composants,
  `fakeServer().ciphers` remplace le chiffre par un chiffre de papier
  (`paperCell(feature, label, plain)` de `deveye-sdk-client/testing`) ; son
  `renewedTo` joue une clé renouvelée ailleurs, que l'onglet n'apprend qu'en
  relisant ses clés, et son `lost` les rangs des clés perdues (le quatrième
  argument de `paperCell` scelle sous un rang). Dans l'espace du test, le
  compte est propriétaire et a tous les droits sur les modules déclarés par
  `fakeServer().feature(manifest)`. Un
  parcours E2E reçoit `ctx.clientCipher()`, le chiffre que l'appareil du compte
  d'essai tiendrait. Un scénario déclaré `passwordEncrypted` ouvre ce compte
  chiffré par son mot de passe : le serveur ne garde alors pas la clé de
  l'étage de son espace personnel, et `ctx.renewClientKey()` lui en tire une
  neuve, la précédente passant en retrait.

- **À l'écran** : `<Term id='browserEncryption'>` explique « chiffré dans
  votre navigateur » et sa limite, et `<PlainHttpNotice className=… />` se pose
  là où le module montre ces données : il ne rend rien, sauf sur une page
  servie en http, où le navigateur chiffre sans ses protections.

Le coffre (`features/password`) est le module de référence, les signatures de
l'atelier PDF (`features/pdf`) celui d'une donnée du compte
(`scope: 'account'`, et une bibliothèque qui attend qu'on la déverrouille au
lieu d'ouvrir l'invite d'office), les notes (`features/notes`) celui d'un
élément qui choisit son étage, se liste sans rien demander et se copie, les
projets (`features/projects`) celui d'un arbre entier, dont le navigateur
calcule ce que le serveur calculait en lisant ; le détail de ce que l'étage
garantit est dans
[SECURITY_MODEL.md](./SECURITY_MODEL.md#létage-navigateur).

### Le magasin d'objets

Capacité `'objects'` : `deps.objects(localDir)` rend le magasin de l'hôte
(`Services/objectStorage`), pour les fichiers qu'un module garde pour ses
membres. Sur le disque du serveur sous `localDir`, ou dans le bucket S3 que
l'hôte configure (`STORAGE_S3_*`), toutes les clés d'un module sous
`<préfixe>/<module>/`. Une clé est un chemin relatif, et la base ne garde que
la clé, jamais l'endroit où elle se résout : l'hôte peut déplacer l'arbre
entier sans réécrire une ligne. `put`, `putFile`, `get` (par intervalle),
`head`, `list`, `delete`, `deletePrefix` ; `spoolDir()` reste sur le disque
pour ce qui ne s'écrit pas d'un bloc (un envoi repris) ; `ephemeralRoot()` dit
une racine sur aucun volume monté, que le module refuse en nommant sa variable.
Le conteneur `DEVB` du SDK (`@deveye/types/sdk/server`) scelle ce qui y entre
(`sealStream`) et le relit en entier ou par intervalle (`openSealedStream`,
`openSealedRange`) ; `contentDisposition` et `parseByteRange` servent un
fichier en HTTP. Sauvegardes, CloudSync et Hébergement l'utilisent ; le harnais
offre `memoryObjectStore()`. `toCsv` et `csvCell` écrivent un CSV qu'un
tableur ouvre sans rien évaluer : un libellé venu d'un formulaire ou d'une
banque n'y devient pas une formule.

### L'export des données d'un compte

`FeatureServer.accountExport` ([ACCOUNT_EXPORT.md](./ACCOUNT_EXPORT.md)) dit le
sort de chaque table possédée : écrite par l'hôte (`SdkExportTable`, avec
`omit` pour les colonnes secrètes), `'custom'` pour les crochets `account` et
`workspace`, ou `{ skip }` avec la phrase que le titulaire lit. `store.omit`
tait les clés secrètes du `FeatureStore`, que l'hôte exporte sinon, et `files`
mesure les parties lourdes pour la popup. La déclaration est confrontée au
schéma réel au boot (`assertExportCoverage`, les tables de l'app dans
`CORE_EXPORT_TABLES`) ; les crochets reçoivent les deux étages du compte pour
la durée de l'export (`cipher(mode)`, `open(blob)`) et un `signal` qui tombe
quand le téléchargement s'arrête. Chaque module installé en déclare un. Ce
que le serveur ne sait pas lire se compte par `leftToBrowser(n)`, et le client
du module l'écrit par `FeatureClient.accountExport` dans l'archive du
navigateur ([ACCOUNT_EXPORT.md](./ACCOUNT_EXPORT.md#les-fichiers-dun-module)).

### Les variables d'environnement

`FeatureServer.env` est la spec des variables que le module lit
(`defineModuleEnv`, lue par `readModuleEnv` : `int`, `text`, `path`, `url`,
`flag`, `choice`, `secret`). Un module lit ses variables lui-même, jamais par
`Utils/Env`, et chacune a un défaut qui marche. L'hôte relit la même spec au
démarrage (`warnUnsetModuleEnv`, en tête de `main()` dans `index.ts`) et écrit
un avertissement par module qui nomme chaque variable absente ou illisible,
avec la valeur appliquée : un défaut qui devine le monde de l'exploitant
(l'adresse du site, un dossier) se lit au démarrage au lieu de se découvrir en
production. Une variable posée vide compte comme posée ; `optional` fait taire
celles qu'une installation peut ne pas utiliser (clés OAuth, certificat
fourni) ; un secret n'est jamais écrit. Une spec mal formée arrête le
démarrage (`moduleEnvProblem`). Uptime, Sauvegardes, Mail, Appareils,
Sentinelle, Convertisseur, Météo, Finances, Serveur mail, Liens courts et les
modules privés en déclarent.

### Les services externes

`FeatureServer.externalServices({ repo, refresh })` rend les dépendances
externes du module au niveau de l'instance (un fournisseur joint avec la clé de
l'instance, jamais un service qu'un espace règle lui-même) : une carte chacune
(`SdkExternalService` : `state` parmi `ok`, `degraded`, `down`, `inactive`, une
phrase, des faits « clé : valeur », des jauges). La page admin Services externes
les lit par `moduleExternalServices` (`Services/externalServices`), après les
sondes de l'hôte (stockage objet, SMTP, versions de l'agent, proxy des domaines,
page d'état, pays des visiteurs). Appels réseau permis, bornés à 8 s par module
; un module qui lève, tarde ou rend une forme invalide devient une carte en
panne. La page garde sa mesure 5 minutes, `refresh` la demande à nouveau : un
module garde en cache ce qui coûte (un quota d'API, une liste longue). Météo
(Open-Meteo), Mail (Google, Microsoft), Finances (Enable Banking) et la
facturation des comptes (Stripe) en déclarent.

### L'administration d'une fonctionnalité

La popup « Modération » liste, à part et en tête, les modules qui ont un onglet
de modération ; l'administrateur y voit ensuite tous les autres. Pour lui,
chacun s'ouvre sur une vue d'ensemble que l'hôte compte
seul (`admin.featureStats`, gardée 5 minutes, « Actualiser » la refait) : les
espaces dont l'accueil porte la tuile (dossiers compris, `null` pour un module
`accountOnly`), les comptes membres de ces espaces, les tables que
`accountExport.tables` déclare (lignes et taille d'après les statistiques de
MySQL, des estimations), et le total de chaque quota qui se compte, tous
espaces confondus. `FeatureServer.adminFacts({ repo, pauses })` y ajoute les
chiffres propres du module (`{ label, value, unit: 'count' | 'bytes' }`, les
visites et les ouvertures des liens courts), ce que ses tables et ses quotas ne
disent pas déjà ; un module qui lève y laisse un trou, pas une panne.

Après la vue d'ensemble viennent ses onglets : `manifest.adminTabs`
(`{ id, label, moderation? }`, ids au motif des clés de permission, uniques),
dessinés par `FeatureClient.AdminTabs[id]` sous l'en-tête de la popup, sans
titre propre ni prop. Un onglet `moderation` s'ouvre aussi aux modérateurs, et
ses commandes déclarent `access: { moderation: true, scope: 'account' }` ; un
autre est à l'administrateur seul, ses commandes en `access.admin`. Un
modérateur ne voit que les modules qui ont un onglet de modération, et ce que
la maintenance lui ferme reste verrouillé.

`FeatureServer.adminPending({ repo, pauses })` rend, par id d'onglet, ce qui
attend une décision humaine (`{ reports: 3 }`) : les badges de l'onglet, du
module, de l'entrée du menu et du pseudo. Des comptes bon marché : l'hôte les
relit à chaque `live.pendingChanged()`, coalescé ; un onglet absent, à 0 ou
non déclaré n'allume rien, et un module qui lève compte pour rien. Liens
courts et Hébergement comptent leurs signalements ouverts (onglet de
modération), Audit sa file en retard (onglet d'administration).

### Tests et débogage

Pour la page Tests et débogage ([DEBUG.md](./DEBUG.md)) : `mailSamples`, chaque
mail du module construit par son vrai constructeur sur des données d'exemple
(`sender: 'server'` exige `accounts.mail` ; `sender: 'workspace'` passe par une
boîte Mail que l'administrateur choisit), et `e2e`, ses scénarios de bout en
bout (`SdkE2eContext` : `send` par un vrai socket d'un compte jetable, `fetch`
sans session, `waitFor`, `defer`), le `sweep()` de ce qu'ils laisseraient hors
de ses tables, et `isolation`, ce qu'un intrus d'un autre espace tenterait :
l'hôte en bâtit un parcours à deux comptes (DEBUG.md, « Le parcours de
cloisonnement »). `fetch` rend `status`, `body` et `headers` : noms en minuscules,
valeurs répétées jointes par `, `, et une redirection n'est pas suivie (un 302
revient tel quel, sa cible dans `headers.location`). Clés en
`[a-z][a-zA-Z0-9]*`, uniques, vérifiées par `registerModules`. Facturation,
Rendez-vous, Hébergement, Liens courts et le module de facturation des comptes
déclarent des échantillons ; Uptime, Notes, Audience, CloudSync, Hébergement,
Liens courts, Tableau blanc, PDF, Stores et la facturation des comptes des
scénarios.

Un service peut aussi dire `health()` (`up`, `degraded`, `down`, une raison
lisible par le public) : la page d'état l'interroge par `moduleServiceHealth`
(`Services/statusProbe.ts`), borné à 2 s, jamais sur un service qu'une
maintenance tient à l'arrêt ([STATUS_PAGE.md](./STATUS_PAGE.md)). Serveur mail
et la facturation des comptes le déclarent. `onAccountDeleted(userId)` passe
avant la suppression d'un compte (un abonnement à résilier) et peut rendre une
phrase que le mail de confirmation porte.

### Le pays d'un visiteur

Capacité `'geoip'` : `deps.geo.country(ip)` rend le code ISO 3166-1 du pays
d'une adresse (`FR`), `null` pour une adresse privée ou inconnue et tant que la
base n'est pas chargée. La réponse vient de la mémoire, sans appel réseau :
assez bon marché pour une route publique. La base est celle de DB-IP
(`Services/geoip.ts`), que l'hôte télécharge et relit seul, et seulement quand
un module installé déclare la capacité
([EXTERNAL_SERVICES.md](./EXTERNAL_SERVICES.md)). `deps.geo.attribution`
(`text`, `url`) est la mention que sa licence exige partout où un pays
s'affiche. Le module garde le pays, jamais l'adresse. Le harnais répond par
`countries` (adresse → code) de `createTestServiceDeps`. Liens courts la
déclare.

Les règles qui comptent les visiteurs sans les reconnaître sont des fonctions
pures de `@deveye/types/sdk/server` (`src/sdk/visitors.ts`), partagées par
Audience et Liens courts : `parseUserAgent(ua)` rend navigateur, système (`null`
quand ils sont inconnus) et appareil (`desktop`, `mobile`, `tablet`) ;
`looksLikeBot(ua)` écarte les robots qui se déclarent ;
`visitorRef(sel, portée, ip, ua)` est l'empreinte qui compte une personne une
fois, sans garder ni l'adresse ni l'agent, avec un sel qui change chaque jour et
une portée (un site, un lien) qui empêche de croiser deux compteurs ;
`originHost(raw)` ramène une origine à son nom d'hôte ;
`normalizeReferrer(raw, ownHosts, maxLength)` garde du référent son seul nom
d'hôte, `null` quand il vient de l'un des noms du module lui-même.

### Le partage, les éléments, le déplacement et la copie

`shareTier` dit ce que le chiffrement autorise (`'open'`, `'perItem'`,
`'never'`) ; tout autre que `'never'` engage le module : une entrée `items`
(`homeOf`, `labelOf`), `ctx.sharing.scope()` dans ses listages avec le codec
choisi ligne par ligne (`cipherFor`, `homeOf`, `orderOf`),
`ctx.sharing.setOrder` pour ranger un élément projeté dans l'espace actif, et
`ctx.items.restrictions()` sur ce qu'ils rendent ([SHARING.md](./SHARING.md)).
Une commande qui vise un élément le nomme dans `access.item` (le champ de son
entrée, ou une fonction qui le retrouve) : le dispatcheur l'éprouve avant le
handler ([PERMISSIONS.md](./PERMISSIONS.md) §5). `ctx.items.assert(itemId,
level)` garde un élément atteint autrement,
`ctx.items.canExtra(itemId, key)` répond pour une permission propre sur CET
élément (Projets, Sauvegardes), `ctx.items.forget(itemId)` fait le ménage d'un
élément supprimé (projections, restrictions, route de notification). Côté app,
`moduleItems` (`register.ts`) est ce que les commandes transversales de partage
et de routage savent des éléments d'un module ; `isModuleShareWired`,
`isModuleMovable` et `isModuleCopyable` disent ce que le module a branché. Un
module externe partage sous les mêmes règles qu'un module in-repo (Hébergement
est `'open'`).

Les quatre `'perItem'` (Notes, Mail, Projets, Tableau blanc) répondent par
`items.shareable` : un élément sous l'étage de session ou sous l'étage
navigateur ne se projette pas, et le refus le dit. `move`
est l'unique opération qui rechiffre (`plan` puis `apply` dans la transaction
de l'app, `resealCells` du SDK) ; son absence est la réponse sûre, pas un
oubli. `copy` décrit l'élément par un arbre (`ItemTree`, `movableCellsOf` pour
tenir une seule liste de cellules) et l'app lit et écrit (`exportItemTree`,
`importItemTree`), vers cet espace ou une autre instance ; `plan` sur la
source, `admit` et `settle` dans la transaction de destination. Uptime,
Audience, Bases de données, Déploiements, Git, Mail, Notes, Projets, Tableau
blanc et Stores se copient.

Un élément que le serveur ne sait pas lire, scellé par le navigateur sous une
clé à lui (`newItemKey`), le dit dans son plan (`byClient`). L'app ne lit alors
aucune ligne : elle confie la copie, et le changement d'espace, au `carryItem`
de l'entrée client du module, qui reçoit les clés de l'étage navigateur des
deux côtés (`ItemCarryContext`), l'ouvre ici et l'écrit là-bas par ses propres
commandes (`sendTo`). C'est le chemin d'un tableau blanc chiffré de bout en
bout ([SHARING.md](./SHARING.md), « Un élément scellé sous sa propre clé »).

Une colonne qui tient le condensé à clé d'une valeur chiffrée se déclare dans
l'arbre (`digests` : la colonne, l'usage, la portée `'workspace'` ou `'item'`,
la colonne scellée d'où la valeur se tire, et la fonction qui l'en extrait,
qui reçoit aussi la ligne pour ce qu'une colonne en clair y ajoute : le store
d'un identifiant). Le moteur la calcule alors partout où une ligne change de
place : une copie n'emporte aucun condensé et arrive avec les siens,
`itemDigestTaken` dit à un `move.plan` si un condensé `unique` de l'élément est
pris à l'arrivée (son nom sur la racine, la fiche d'une app sur une table
fille), `rekeyItemDigests` les recalcule dans `move.apply` après
`resealCells`, et `rekeyTreeDigests` reprend toute une table. Les handlers
calculent la même valeur par `itemDigest`. Réservé à un arbre que le serveur
lit toujours : pas avec `tier`.

Une reprise ne s'arrête ni sur une cellule illisible ni sur un doublon (deux
lignes que l'ancien condensé distinguait et que le nouveau confond) : la ligne
reçoit un condensé à elle, que rien ne retrouve, et `rekeyTreeDigests` les
compte (`unreadable`, `duplicates`) pour que l'étape les journalise. Un
déplacement, lui, s'arrête sur le refus de la base.

### Les quotas et les pauses

`manifest.quotas` déclare ce que l'offre d'un compte peut borner (stock, flux
ou par opération, en nombre ou en octets), `server.quotas` dit comment le
compter, `ctx.quota` (`limit`, `assert`, `usage`, `assertActive`, `paid`,
`isPaused`, `paused`) et `deps.quotaFor(workspaceId)` l'appliquent,
`deps.pauses` donne les éléments en pause et `onPlanPause` prévient de ce qui
vient de l'être. Le détail, les règles et les limites du cœur sont dans
[QUOTAS.md](./QUOTAS.md).

### Le direct

`mutates` sur une commande bat le sujet du module (`true`) ou une liste de
sujets : les siens, un secondaire déclaré par `manifest.topics` (la discussion
d'un projet), celui d'une autre feature dont les écrans reflètent la donnée.
`alsoInvalidatedBy` fait relire des clés quand le sujet d'une autre feature bat
(Rendez-vous relit ses types quand un domaine change). Côté service,
`deps.live.changed(workspaceId, topics?)`. La voie de poussée, capacité
`'live.publish'` : `ctx.live.publish` et `deps.live.publish` envoient une trame
nommée sous le préfixe du module aux connexions qui ont `read` sur la feature,
que le client lit par `onServerEvent` (Convertisseur, Mail, Jeu de la vie).
`deps.live.publishTo(workspaceId, userIds, …)` restreint la trame aux comptes
nommés : les participants d'un élément que le rôle d'un autre membre lui
masque (les séances du Tableau blanc). `ctx.live.joinCursors(clé)` assied
l'appelant dans le canal de curseurs du module, celui d'une vue qui a sa propre
surface, et `leaveCursors(clé)` l'en sort ; `{ sealed: true }` en fait un canal
que le serveur relaie sans lire, pour un élément que le navigateur chiffre
(`LIVE.md`, « Un canal scellé »).
`accountChanged(userId)` fait relire l'offre d'un compte et réappliquer ses
pauses ; `pendingChanged()` (commande ou service) fait recompter
`adminPending` et rallume les badges des comptes qui modèrent.
[LIVE.md](./LIVE.md) dit le reste.

### Les notifications

Capacité `'notify'` (qui exige `notifies: true` et `notifications.hint`) :
`hasRoute(itemId?)`, `send(alert, { itemId | itemIds, except })` (`itemIds`
pour une nouvelle qui concerne plusieurs éléments à la fois, dite une fois :
Déploiements), et le suivi vivant `liveChannels({ itemId })` /
`postLive(channelId, message, messageId?)`, un message riche publié puis
modifié jusqu'à sa conclusion (Déploiements). L'alerte porte `subject`, `body`,
`payload` et des `embeds` Discord facultatifs. Les routes et les canaux sont
ceux que l'espace a réglés pour LA feature
([NOTIFICATIONS.md](./NOTIFICATIONS.md)).

### La flotte, les comptes, les membres

`devices.read` : `devices.authorize(id, { extras })` est LA garde de l'app ;
elle refuse une machine que le rôle de l'appelant masque, et avec
`level: 'write'` celle qu'il n'a qu'en lecture. Elle éprouve, avec `extras`,
les permissions d'Appareils de l'appelant sur CET appareil, qu'un module ne
peut pas nommer dans son `access` ; avec
`control: true`, là où la machine va agir (un dossier qu'elle archive, un
service qu'elle redéploie, un tunnel qu'elle ouvre), elle exige aussi un code
d'application récent (`stepup_required`, que le client transforme en invite
puis en un seul nouvel essai), et `devices.assertControl()` exige ce code seul,
sans appareil (un code d'appairage) ; `devices.list()`
rend ceux de l'espace et ceux qui y sont projetés ; côté service,
`devicesFor(ws)` et `deps.devices.find(id)`, et `deps.access.feature` /
`deps.access.device` relisent le droit d'un auteur sans session (Sauvegardes).
`telemetry.read` (ids natifs) : `snapshot`, `pinInstant` (Sentinelle).
`workspaces.read` : `workspaces.list()`, tous les espaces, administrateur
global seulement. `members.read` : `members.list()` avec la couleur de chaque
compte (Git, Projets, Sauvegardes, Jeu de la vie). `accounts.read` :
`ctx.deveye.accounts.me()` et, côté service, `deps.accounts` (`find`,
`findByEmail`, `list`, `search`, `all` ; `e2e` dit un compte jetable,
`suspended` un compte suspendu). `accounts.usage` : `usage.of`,
`usage.ofMany`. `accounts.mail` : `deps.accountMail.send(userId, message)`
écrit à l'adresse du compte par l'expéditeur du serveur, `sendToModerators` à
chaque modérateur et administrateur actif (un signalement : sans l'adresse IP
ni l'e-mail de son auteur, qu'un modérateur ne voit pas), `configured` est
faux sans SMTP. Le module de
facturation des comptes déclare les trois capacités de compte, Hébergement et
Liens courts `accounts.mail`.

### Le manifest, au-delà des commandes

`topbarWidget` + `TopbarWidget` dans l'entrée client : un mini-widget de la
barre du haut, rendu SANS prop (tout ce qu'il affiche passe par les commandes de
SA feature, autorisées côté serveur) et seulement pour les membres dont le rôle
accorde la feature ; l'hôte l'enveloppe dans un bouton qui ouvre la feature,
rien d'interactif dedans (Appareils, Uptime, Rendez-vous). `accountEntry` ouvre
`AccountView` depuis le menu du compte, `accountOnly` retire carte et ligne de
rôle et impose `access.scope: 'account'` à toutes les commandes (facturation des
comptes) ; sans `accountEntry`, un module `accountOnly` n'existe que par ses
`adminTabs`, dans la popup « Modération » (modération automatique) ; [QUOTAS.md](./QUOTAS.md) les détaille. `adminTabs` ajoute des
onglets à la popup « Modération » (§ L'administration
d'une fonctionnalité). `extraPermissions` (dix au plus) et `access.extras` :
[PERMISSIONS.md](./PERMISSIONS.md). `settings` et `settingsPanels` :
[SETTINGS.md](./SETTINGS.md). `sources` : [SOURCES.md](./SOURCES.md). `links`
(huit au plus) dessine les liaisons de la fiche « À propos ». `commandPrefix`
n'existe que pour un id natif dont la casse des commandes diffère de l'id
(CloudSync : `cloudSync.*`). `Art` est la vignette de la carte au marché d'ajout
et sur sa fiche « À propos » : des enfants SVG colorés aux jetons du thème.

### Le client

`featureApi(manifest)` rend `send(name, input, { timeoutMs, onProgress,
workspaceId })` et `useResource` typés sur les commandes du module, et
`post(name, input)` pour ce qui part plusieurs fois par seconde sans réponse
attendue (un pointeur) : ni délai, ni trace, perdu en silence sur une socket
fermée ou en retard, mais validé et autorisé par le serveur comme `send` ;
`timeoutMs` borne le silence de la commande, que chaque avancement rapporté par
le handler (`ctx.progress`, reçu par `onProgress`) relance ; `workspaceId` fait exécuter la
commande dans un autre des espaces de l'appelant (`useWorkspaces()`), sous ses
droits là-bas : c'est le navigateur qui porte une donnée d'un espace à l'autre,
comme pour la copie d'un élément ; `commandsApi(commands)` fait de même pour
les commandes de transport `agent.*`. Le chiffrement par mot de passe se lit
par `useSecrecy()`, `ensureSecrecyUnlocked()` et `withSecrecy(run)` (réessaie
une fois après l'invite). `useSecrecyHold(active)` garde la session
déverrouillée tant qu'un écran de la vue en a besoin (un élément scellé par le
navigateur, ouvert en édition), comme `holdSecrecy` le fait pour la vue
entière. Un module qui laisse choisir l'étage d'un élément
(une boîte mail, une base) le propose par `SecurityTierChoice` : deux cartes,
« Ouverte » et « Protégée », dont le module écrit les deux descriptions, ce
que chaque étage permet et coûte pour cet élément. La carte protégée
s'explique au lieu de s'offrir quand le compte n'a pas le chiffrement par mot
de passe, ou pour la raison que le module donne (`unavailable` : un espace
partagé). Le serveur du module refuse de son côté ce que la carte n'offre
pas, par `ctx.secrecy.isPasswordProtected()`. `humanizeError` traduit les codes, `locked` et
`timeout` compris. Tout échec montré passe par `ErrorNote`, qui prend une note
`{ message, code }` : `useResource` rend la sienne dans `error`, `errorNote(e,
repli)` la construit dans un `catch`. Le code décide du bouton « Signaler » :
absent sur un refus qui se suffit (saisie, droit, quota, verrou, session,
connexion coupée), présent sur une panne que l'utilisateur ne peut pas réparer
(`internal`, `timeout`, pas de code). Un serveur qui lève `internal` pour une
panne du côté de l'utilisateur (son hôte, son jeton, son agent) fait donc
proposer un signalement à tort : il lève `conflict` ou `validation`. Le bandeau
se range de lui-même en haut de son cadre, sur toute sa largeur : sous le
`StickyHeader` de la vue, sous le titre du dialogue (`ErrorNote/slot.tsx`) ;
`inline` le garde dans sa rangée.
Un geste qui dure passe par `runTask(options, run)` : un dialogue qui se
réduit, puis la zone des opérations de la barre, qui porte l'avancement et le
résultat quand l'écran n'est plus là. `useTaskRunner()` rend le même `runTask`
pour une attente que l'écran dessine lui-même : rien ne paraît tant qu'il est
monté, et la zone prend le relais s'il se ferme. Le serveur suit la commande de
l'opération : elle survit à une coupure comme à un rechargement, et les autres
onglets du compte la voient. `useTasks` dit à un écran ce qui tourne chez lui,
`TaskProgress` y dessine l'avancement en place, et quand le serveur ne garde
plus trace de l'opération la promesse rejette une `TaskError` dont `errorNote`
garde la phrase ([TASKS.md](./TASKS.md)).
`invalidate(clé)` et `useResourceVersion` relient une
mutation aux widgets qui la lisent, `onServerEvent` écoute la voie de poussée,
`openFeature` ouvre une autre feature sur un élément, `handFileTo(feature,
file, purpose?)` lui confie un fichier en l'ouvrant et `useHandedFile(feature,
cb)` le ramasse chez elle (le PDF assemblé dont le Convertisseur doit
reconnaître le texte, le PDF déposé dans le Convertisseur qu'on veut signer :
les deux modules ne s'importent jamais), `useDomains(feature)` lit
les domaines, `useLiveCursorSurface(surface)` place les curseurs de DevEye sur
la surface d'une vue (un canevas qu'on déplace et qu'on zoome), dont le `codec`
scelle les positions et la bulle d'un canal scellé,
`onLiveCursors(canal, cb)` en livre les positions brutes et
`useLiveCursorsOff(active)` coupe ceux de la popup pour la vue, là où la trace
du pointeur dit un contenu que le serveur ne doit pas voir : il ne reste que
ceux de sa surface scellée. Le reste du barrel (composants, dialogues,
`FeatureSettingsButton`, `SaveButton`, `ReadOnlyNotice`, `useLiveSegment`,
`DeviceRelayField`...) est décrit par le portrait `client-ambient.d.ts` et la
REFERENCE du template.

### Tests et smoke

`npm run test:features` couvre `features/*/src/**/*.test.ts` sur les harnais de
`@deveye/types/sdk/testing` : `createTestContext` (surcharges `unlocked`,
`itemRestrictions`, `itemExtras`, `shares`, `quotaLimits`, `paid`,
`pausedItems`, `liveChannels`, `devices`, `domains`, `providers`,
`origins`...) enregistre ce que le handler a fait (`recorded`, dont
`liveMessages`) ; `createTestServiceDeps` fait de même pour un service, `redeem`
et verrou compris ; `createTestDomainsContext`, `memoryObjectStore`,
`testDevice`, `testDomain` complètent. Un cipher `'session'` scellé
(`unlocked: false`) lève `locked` comme le vrai.

**Propriétés.** Ce qui lit une entrée écrite par quelqu'un d'autre (un fichier
importé, un flux réseau, le corps d'un formulaire public) s'éprouve sur des
entrées tirées au hasard, avec `fast-check`, dans un fichier
`*.property.test.ts` posé à côté du lecteur. Ces fichiers tournent avec les
autres tests, cent tirages par propriété et la même graine à chaque passe
(`scripts/property-setup.mjs`), pour qu'un échec se rejoue ; `fast-check`
l'accompagne de l'exemple réduit qui le déclenche. `npm run test:properties`
les lance seuls, `FUZZ_RUNS=5000` allonge la passe, `FUZZ_SEED=random` tire une
graine et l'affiche, `FUZZ_SEED=<graine>` la rejoue. Chaque semaine,
`.github/workflows/fuzz.yml` fait cinq mille tirages sur une graine tirée.
Celles du client (`client/src`) tournent avec `npm test` dans `client/` et,
depuis la racine, avec `test:properties`, où l'alias `@/` n'est pas le sien :
un tel fichier et ce qu'il éprouve s'importent en relatif.

Quatre propriétés valent pour tout lecteur :

- il ne lève rien d'autre que son erreur à lui, quelle que soit l'entrée ;
- ce qu'il rend est accepté par le contrat qui le reçoit (le schéma de la
  commande est l'arbitre : une ligne lue que le serveur refuserait fait échouer
  l'envoi entier) ;
- ce qu'on écrit se relit (aller-retour), dans chaque écriture admise ;
- son coût suit la taille de l'entrée : un plafond se vérifie par un compte, un
  temps se mesure contre une entrée témoin de même taille, jamais contre une
  durée fixe.

Un générateur fait de bruit seul n'atteint presque jamais le cas qui compte :
partir d'entrées bien formées, puis les abîmer. Pour un schéma zod,
`scripts/lib/zod-arbitrary.ts` tire des valeurs qu'il accepte (les trames d'un
agent, `src/agent/frame.property.test.ts`), et lève devant une contrainte qu'il
ne sait pas lire au lieu de tirer à côté.

**Composants.** Un composant se teste dans un `X.test.tsx` posé à côté de
`X.tsx`, avec `node:test` et `@testing-library/react`, sans navigateur :
`npm run test:ui` dans `client/` les lance, ceux du client comme ceux des
modules du dépôt (`features/*/src/client`). Le préchargement (`client/test/`)
donne un DOM (jsdom), rend les modules CSS en noms de classe (`styles.title`
vaut `'title'`), coupe les animations, et ferme le réseau : une requête HTTP
échoue comme hors ligne, et une socket ne s'ouvre que par le serveur des tests.
Ce qui n'est pas un composant mais a besoin du même harnais (un magasin, la
séance d'un module, un hook) se teste de même, dans un `X.test.tsx` à côté de
son `X.ts`.

Ce serveur, `fakeServer()`, ne remplace que la socket : `ws.send`, les
magasins et les invites tournent pour de vrai, et aucun module n'est simulé.
Un module l'importe de `deveye-sdk-client/testing`, le client de
`@/test/fakeServer`.

```tsx
const server = fakeServer(); // en tête de fichier

test('la commande affichée suit le code reçu', async () => {
    server.feature(manifest).on('devices.linkCodeList', () => ({ codes: [CODE], server: ORIGIN, quota: null }));
    await server.connect();
    const user = userEvent.setup();
    render(<Pairing />);
    await user.click(await screen.findByRole('radio', { name: 'Contrôle complet' }));
    assert.ok(document.querySelector('pre')?.textContent?.includes('--allow all'));
});
```

- Une réponse passe par le schéma de sortie de sa commande : un test ne fait
  pas dire au serveur ce que le vrai ne dirait pas. Lever `new Refusal(code)`
  refuse la commande.
- Une commande partie sans réponse déclarée fait échouer le test, sauf celles
  que le client envoie de lui-même (son état à chaque ouverture, sa présence
  dans un espace), qui reçoivent la réponse d'un compte ordinaire, seul dans
  son espace. `server.calls(commande)` rend ce qui a été reçu.
- `server.feature(manifest, clientEntry)`, avec l'entrée client du module,
  l'installe pour l'app entière : la coquille de réglages
  (`FeatureSettingsButton`) et les portes de clé lisent alors son manifest.
  Sans l'entrée, seuls ses contrats sont connus, et la coquille ne lui montre
  aucun onglet.
- `server.workspace('personal' | 'shared')` assoit le test dans un espace dont
  l'appelant est propriétaire ; sans cet appel, aucun espace n'est actif et
  `useActiveWorkspace()` rend `null`.
- `server.account('user' | 'moderator' | 'admin')` donne au test un compte, à
  ce rôle sur l'instance ; sans cet appel, aucun compte n'est connu et
  `useCurrentUser()` rend `null`.
- `server.ciphers` règle l'étage navigateur du test, qui n'a pas de vraie
  cryptographie : `protection` (ce que le chiffre dit du serveur), `held`
  (l'onglet tient-il ses clés), `unavailable` (l'état `waiting` ou `blocked`
  d'une clé que ce compte n'ouvre pas, `null` sinon), et `asked`, le nombre de
  chiffres demandés avec invite.
- Les éléments se cherchent comme une personne les trouve : par rôle et par
  nom (`getByRole('button', { name: 'Copier la commande' })`), pas par classe.
- Jamais un élément du DOM dans `assert.equal` ou `deepEqual` : à l'échec, Node
  inspecte l'élément et, par React, l'application entière, jusqu'à saturer la
  mémoire. Comparer un texte ou un booléen, ou passer par `assert.ok`.
- Un fichier de test est un processus : les magasins du client repartent de
  zéro d'un fichier à l'autre, pas d'un test à l'autre.
- Ce qui tient à la vue ouverte (une surface de curseurs, leur coupure) se
  monte sous `<ViewScope id='x-mafeature'>` ; `liveCursorsOff(id)` dit si la
  vue a coupé les curseurs.

`npm run check:ui-tests` tient le cliquet (`client/ui-tests.json`) : tout
`.tsx` a son test, ou figure dans `untested`, dont `ceiling` plafonne la taille
et ne fait que baisser. Un composant nouveau arrive donc avec son test, et un
fichier renommé change de ligne sans en ajouter. `strict` nomme les dossiers
où aucune entrée n'est admise. Après avoir écrit un test,
`node scripts/check-ui-tests.mjs --prune` retire sa ligne et abaisse le
plafond. Les modules privés et le modèle de module tiers n'ont pas encore ce
harnais.

L'IDE : `features/tsconfig.json` est le projet CLIENT des modules in-repo (étend
celui du client : alias `deveye-sdk-client`, JSX) ; leur part serveur et leurs
contrats sont inclus par le tsconfig racine, et
`features/tsconfig.server.json` les compile en CI
(`npm run typecheck:features`, avec les déclarations ambiantes de `src/types`
qu'un import de privilège atteint). Pas de `references` : elles exigeraient
`composite`.

Le smoke E2E : `npm run smoke:feature -- <id> <label>` démarre un serveur sur
le bundle construit et vérifie ce qu'aucune autre sentinelle ne voit : la
feature au marché d'ajout, la tuile posée, un aller-retour de commande sur le
fil, zéro exception JS. Un module de compte (`--account`) s'ouvre par son
entrée du menu du profil ; un module de la seule popup « Modération »
(`--moderation=<onglet>`, posé par `ci:smoke` d'après le manifest) par cette
popup et son premier onglet. `npm run ci:smoke` (`scripts/smoke-all.ts`) construit
le client dans `.smoke/client`, démarre un serveur à lui (`SMOKE_PORT`, 3999
par défaut), sonde chaque module de `features.config.json` et de
`features.local.json`, joue les parcours de bout en bout que le socle et les
modules déclarent (`e2e`, voir `Docs/DEBUG.md`), et éteint tout. `npm run e2e
-- <module>.<parcours>` rejoue un parcours seul, sans construire le client.

### L'installation privée

`features.local.json` (gitignorée, entrées par `path`) installe un module hors
de l'image publique. Trois fichiers locaux sont toujours présents, réparés par
`gen:features --ensure-local` (en `prestart` et en tête du `ci`) :
`src/features/_generated/installed.local.ts`,
`client/src/generated/features.local.ts` et
`client/src/Styles/icons.local.css` ; `--check` vérifie les committés et répare
les locaux. La CI publique ne voit jamais un module privé.

## La désinstallation d'un module

Le geste inverse de l'installation, conçu pour emporter TOUTES les traces :
`npm run uninstall:feature -- <package>` (dry-run avec les comptes réels ;
`--yes` pour écrire, serveur arrêté, AVANT de retirer l'entrée de config : le
module doit rester résoluble ; `--id=x-<slug>` pour un module déjà disparu,
dont seule la part app est alors couverte).

- **Côté module** : `src/server/uninstall.sql`, le miroir destructif de ses
  migrations (`DROP TABLE IF EXISTS ft_<slug>_...`, idempotent : un échec au
  milieu se répare en relançant). Sentinelle des deux côtés (`gen:features` ET
  le script) : il ne peut toucher QUE le préfixe du module ; l'allowlist des
  tables antérieures au préfixe (`deveye-feature.json`) ne s'applique pas ici,
  ces tables sont des données de l'app.
- **Côté app**, le script nettoie ce qu'aucun module ne voit : `feature_kv`,
  `feature_domains`, les enregistrements `_migrations` (`<id>/...`),
  `notification_channels` et `notification_routes` (liaisons par cascade),
  `item_shares` et `item_role_grants`, les grants dans le JSON
  `workspace_roles.features` (droit + extras + canaux), et la feature dans
  chaque `workspaces.home_layout` (tuiles, dossiers, mini-widget de topbar). Le
  journal d'audit reste : c'est de l'histoire, pas une dépendance.
- La part pure (nettoyages JSON, sentinelle SQL) vit dans
  `scripts/lib/uninstall.ts`, testée par `npm test`.
- **Conséquence assumée** : les tables en allowlist survivent à la
  désinstallation, même quand elles ne servent qu'au module. C'est le prix de
  la règle « un module ne détruit jamais une table du schéma public » ; les
  retirer vraiment demande une migration du socle.

## Ce que le contexte serveur expose, en une liste

Par requête (`SdkFeatureContext`, construit dans `_sdk/context.ts`) :

- l'identité de l'appel : `userId`, `workspaceId`, `workspace`, `isOwner`,
  `isAdmin`, `canWrite`, `canExtra(key)` et `extraValue(key)` (par
  `resolveExtras`, la même règle que le harnais). Une commande qui exige
  l'administrateur global le déclare par `access: { admin: true }`, celle d'un
  onglet de modération par `access: { moderation: true }` (un modérateur ou un
  administrateur), une qui agit sur le compte plutôt que sur un espace par
  `access: { scope: 'account' }` ; le dispatcheur applique les trois ;
- `repo`, `store` (magasin clé-valeur chiffrable,
  `'server' | 'session' | 'none'`), `cipher(mode)`, et
  `clientTier.assertFresh(blob)` pour ce que le navigateur scelle ;
- `deveye`, la façade gardée par `nativeCapabilities` : `notify` (`hasRoute`,
  `send`, `liveChannels`, `postLive`), `mail.listAccounts`, `members.list`,
  `devices` (`authorize`, `list`, `isOnline`), `workspaces.list`,
  `accounts.me`, `usage` (`of`, `ofMany`), `telemetry` (`snapshot`,
  `pinInstant`), `agents` (la façade de la flotte, décrite plus haut) ;
- `transport` (le socket appelant, `agents`) ;
- `live.publish(event, payload)`, `live.joinCursors(key, opts?)` et
  `live.leaveCursors(key)` (capacité `live.publish`),
  `live.accountChanged(userId)` et `live.pendingChanged()` ;
- `progress({ done, total, step })` : l'avancement de la commande, vers son
  seul appelant, quatre trames par seconde au plus. Chaque trame relance le
  délai de l'appelant, et alimente son opération longue quand il en a ouvert
  une, que les autres onglets de son compte suivent alors aussi
  ([TASKS.md](./TASKS.md)) ;
- `secrecy.isUnlocked()`, `secrecy.isPasswordProtected()` (l'étage de session
  est-il vraiment sous le mot de passe du compte : espace personnel,
  chiffrement par mot de passe activé ; à demander avant de laisser dire un
  élément « protégé ») et `secrecy.ticket(payload, { ttlSeconds })` ;
- `items` (`restrictions`, `assert`, `canExtra`, `forget`) ;
- `quota` (`limit`, `assert`, `usage`, `assertActive`, `paid`, `isPaused`,
  `paused`) ;
- `sharing` (`scope`, `setOrder` ; refusé sous `shareTier: 'never'`) ;
- `domains` (`list`, `get`, `verified` ; refusé sans `domains` au manifest) ;
- `providers.get(key)` ;
- `keys` (`sealBytes`, `openBytes`, `derive`, `ref`) ;
- `audit`, `logger`, `requestId`, `origins { app, public, site }` (où vit
  DevEye, sans barre finale : l'origine des membres, celle de l'écouteur
  public, et le site vitrine où vivent les pages légales, `null` sans site).

Une erreur se signale par `FeatureError(code, message, details?)` ;
`logFailure(logger, userSide, fields, msg)` journalise un échec au niveau que
sa cause appelle (`info` tagué `cause: 'user'` quand le côté de l'utilisateur
l'explique).

Par service (`FeatureServiceDeps`, `_sdk/service.ts`) :

- `repo`, `listWorkspaceIds()`, `storeFor(ws)`, `cipherFor(ws)` (étage ouvert
  seul), `deveyeFor(ws)` (`notify`), `devicesFor(ws)`, `membersFor(ws)` ;
- `devices` (`find`, `isOnline`), `telemetry`, `agents`, `accounts`, `usage`,
  `accountMail`, `domains` (`findByHost`, `get`, `listVerified`), `geo`
  (`country`, `attribution`) ;
- `access.feature(ws, userId, { level, extras, itemId })` et
  `access.device(ws, userId, deviceId, extras)` : un verdict `{ ok }` ou
  `{ ok: false, reason }`, relu à chaque appel ;
- `quotaFor(ws)`, `pauses` (`isPaused`, `paused`) ;
- `live.changed(ws, topics?)`, `live.publish(ws, event, payload)`,
  `live.accountChanged(userId)`, `live.pendingChanged()` ;
- `tasks.open({ userId, workspaceId, title, subject?, itemId?, key?, cancel? })` :
  le travail qu'un membre a lancé et que le service mène, montré dans la zone
  des opérations de ce compte ([TASKS.md](./TASKS.md)) ;
- `keys`, `objects(localDir)`, `secrecy.redeem(ticket)`, `origins`,
  `providers` ;
- `audit` (source système, `userId` facultatif), `createTicker({ intervalMs,
tick })` (boucle avec garde de réentrance, `stop()` attend le tick en cours),
  `logger`.

Par entrée serveur (`FeatureServer`) : `createRepo`, `features`,
`migrationsDir`, `dataSteps`, `createService`, `items` (`homeOf`, `labelOf`,
`shareable?`, `move?`, `copy?`), `domains`, `accountExport`, `quotas`, `env`,
`externalServices`, `mailSamples`, `e2e`, `adminPending`, `adminFacts`.

Par service créé (`FeatureService`) : `start`, `stop`, `agentHooks`,
`providers`, `publicRoutes`, `domainRoot`, `ownHosts`, `hostRequest`,
`onPlanPause`, `onAccountDeleted`, `health`.

Par entrée client (`FeatureClient`) : `Widget`, `Full`, `AccountView`,
`AdminTabs`, `Art`, `settingsPanels`, `TopbarWidget`, `cacheDurationMinutes`,
`preload`, `holdSecrecy`, `carryItem`, `accountExport`, `providers`.
