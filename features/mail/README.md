# Mail, les boîtes de l'espace

Des boîtes IMAP/SMTP lues et écrites depuis DevEye : des comptes par espace,
leurs dossiers et leurs enveloppes en cache, le corps d'un message lu en
direct, l'envoi, et le transport des alertes e-mail des autres features. Ce
document dit _pourquoi_ ; le code dit comment.

Documents voisins : [Docs/SECURITY_MODEL.md](../../Docs/SECURITY_MODEL.md) (les deux
étages), [Docs/AUTH_PROMPTS.md](../../Docs/AUTH_PROMPTS.md) (l'invite de déverrouillage),
[Docs/NOTIFICATIONS.md](../../Docs/NOTIFICATIONS.md) (le canal e-mail des alertes),
[Docs/SHARING.md](../../Docs/SHARING.md) (le partage inter-espaces),
[Docs/SETTINGS.md](../../Docs/SETTINGS.md) (la coquille de réglages),
[Docs/LIVE.md](../../Docs/LIVE.md), [Docs/QUOTAS.md](../../Docs/QUOTAS.md).

---

## 1. Le principe : deux paliers, choisis par compte

C'est ce qui distingue Mail de tout le reste. Uptime est toujours à l'étage
ouvert, Mots de passe toujours à l'étage navigateur ; une **boîte mail choisit son
palier** (`mail_accounts.security_tier`, une colonne en clair) :

- **`open`** : identifiants, libellé, adresse, noms de dossiers et enveloppes
  sont chiffrés sous la clé de l'espace, que le serveur sait relire seul. La
  boîte se lit sans session, se **synchronise en fond**, et peut **expédier
  des alertes** pour les autres features.
- **`guarded`** : tout cela est chiffré sous la DEK emballée par le mot de
  passe. La boîte ne se lit et ne se relève qu'en **session déverrouillée** ;
  aucun ordonnanceur ne la touche, et aucune alerte ne part d'elle.

Le palier étant une colonne en clair, le serveur choisit le codec **avant** de
lire quoi que ce soit (`cipherFor(ctx, tier)` : `ctx.cipher()` pour une boîte
ouverte, `ctx.cipher('session')` pour une boîte gardée ; et pour une boîte
projetée d'un autre espace, `accountCipher` prend le codec ouvert de son
domicile, voir §6). Changer de palier
(`mail.accountSetProfile`, `mail.accountUpdate`) rechiffre tout l'arbre du
compte, dossiers et enveloppes compris (`reencryptAccountTree`) : une ligne
qui resterait sous l'ancien codec se lirait « (verrouillé) » pour toujours.

## 2. Les invariants

- **Un secret n'est jamais rendu.** Le DTO d'un compte porte ses hôtes et ses
  ports, jamais un mot de passe, un jeton OAuth ni les identifiants d'un proxy ;
  le formulaire d'édition redemande, et un champ vide veut dire « garder ».
- **Une boîte gardée n'existe que là où le mot de passe garde vraiment la
  clé** (`assertTierAllowed`) : pas dans un espace partagé, où les deux étages
  utilisent la clé de l'espace, lisible par tout membre, ni sur un compte sans
  chiffrement par mot de passe, où le serveur ouvre la clé seul
  (`ctx.secrecy.isPasswordProtected()`). Le palier annoncerait une protection
  qu'il ne donne pas. Refus explicite, jamais retombée silencieuse sur `open`.
  Une boîte déjà gardée le reste et se règle encore.
- **Une lecture sur une boîte gardée répond `locked` à une session scellée**
  (`assertMailUnlocked`, avant de lire) ; la liste des comptes, elle, ne lève
  pas : elle masque (« (compte verrouillé) »), pour que le compte se voie et
  se déverrouille. Le compte de la carte d'accueil répond toujours.
- **La relève de fond ne touche que les boîtes ouvertes et actives**
  (`listSyncDue` filtre en SQL, `syncOne` revérifie). Une boîte gardée se
  relève à l'ouverture (`mail.folderList`, `mail.messageList`) et au bouton
  (`mail.folderSync`).
- **Les pièces jointes ne sont jamais persistées, les corps seulement les
  récents.** Les enveloppes (objet, expéditeur, destinataires, date, drapeaux)
  sont en cache ; le corps analysé des 25 messages les plus récents d'un
  dossier (`ft_mail_bodies`, sous le codec du compte, source d'au plus 1 Mio,
  oublié après 7 jours ou dès qu'il sort de la fenêtre) l'est aussi, lu par
  `BODY.PEEK` donc jamais marqué lu par la relève : la boîte de réception par la
  relève de fond, tout dossier à son ouverture (`mail.folderPrefetch`, par
  lots courts que l'écran enchaîne en fond). Un corps
  plus ancien est relu d'IMAP à l'ouverture. Dans les deux cas il est assaini à
  la lecture, avec les réglages du lecteur (`sanitize.ts` : ni script, ni
  gestionnaire, ni style hors mode `raw`, images distantes neutralisées sauf
  permission, domaine approuvé ou boîte qui les autorise toutes), et les liens
  douteux signalés (`linkHeuristics.ts`), sans rien bloquer. Servi par le
  cache, un message n'est pas marqué lu par `mail.messageGet` : l'écran le fait
  par `mail.messageSetFlags`, après l'affichage.
- **L'état d'une boîte s'écrit sur tous les chemins** (`runWithAccountStatus`)
  : qu'on l'ouvre, qu'on la relève à la main ou qu'on la laisse tourner, un
  accès qui tombe se voit tout de suite, et un accès qui revient efface la
  mention. Seules les transitions écrivent et se diffusent.
- **Un renouvellement de jeton qui échoue n'est pas une révocation.** Seul un
  refus définitif du fournisseur (`invalid_grant`, `invalid_client`,
  `unauthorized_client`, `invalid_scope`) passe la boîte en « reconnexion
  requise » ; un délai dépassé, un 5xx, un plafond d'appels ou une passerelle
  qui répond du HTML se lisent « injoignable » et se rattrapent au tour
  suivant. C'est `OAuthTokenError.permanent` qui tranche, sur le code OAuth et
  jamais sur le statut HTTP : Google répond 400 dans les deux cas.

## 3. Les routes à ticket

Deux gestes ne passent pas par le socket : le navigateur **télécharge** une
pièce jointe (un GET nu, pour que `Content-Disposition` fasse son travail), et
la fenêtre de consentement OAuth **revient** de chez Google ou Microsoft. Ce
sont les deux routes à ticket du module (`routes.ts`, capacité
`routes.public`, `exposure: 'app'` : l'origine de l'app seulement, jamais
l'écouteur public) ; une troisième route `GET`, sans ticket, sert le script
qui referme la fenêtre de retour (`/api/mail/oauth/close.js`).

Ce qui les autorise est un **ticket de session** du SDK : la commande le
signe (`ctx.secrecy.ticket(payload, { ttlSeconds })`, deux minutes pour une
pièce jointe, dix pour un consentement), le navigateur le porte (dans l'URL,
ou dans le `state` OAuth), la route le rend (`deps.secrecy.redeem(ticket)`)
contre **les codecs de l'appelant** : l'étage ouvert toujours, l'étage de session
tant que sa session est déverrouillée, `null` sinon. Le module ne voit ni
identifiant de session ni clé ; c'est l'hôte qui relit la session, et
l'audience du jeton porte l'identifiant du module, de sorte qu'un ticket ne se
rend qu'à celui qui l'a émis.

Une pièce jointe d'une boîte gardée dont la session s'est verrouillée entre
l'émission et le clic est **refusée** (`401 locked`), pas tentée ; un retour
OAuth dans la même situation rend la page d'échec sans créer de compte. La
page de retour se referme d'elle-même et poste vers l'origine de l'app
(`deps.origins.app`), la même origine qui figure dans le `redirect_uri`
enregistré chez le fournisseur.

## 4. Le transport des alertes

Les autres features préviennent par e-mail **depuis une boîte ouverte et active
de l'espace** ([Docs/NOTIFICATIONS.md](../../Docs/NOTIFICATIONS.md) §3).
`Services/notifications.ts` lit le contrat que le service du module publie,
`MAIL_TRANSPORT_PROVIDER` (`transport.ts`) : `listSenders(ws)` (les
expéditeurs prêts, libellé et adresse déchiffrés sous le codec ouvert),
`isReady(accountId, ws)` (ce que l'écran des canaux affiche), `send(accountId,
ws, { to, subject, text, html? })` (identifiants déchiffrés sous le codec
ouvert, envoi par le client SMTP, jeton OAuth rafraîchi persisté ; `false` et
une ligne de journal sur échec, jamais de levée : l'appelant est une boucle de
fond). Un compte mis en pause par l'offre n'est pas un expéditeur
(`deps.pauses`), pas plus qu'un compte désactivé.

Sans module Mail installé, **aucun canal e-mail n'est prêt**, et l'écran le
dit ; la façade `deveye.mail.listAccounts` des autres modules lit le même
contrat et rend `[]`.

## 5. La carte du code

Tout vit dans `features/mail/` (package `deveye-feature-mail`, installé par
`features.config.json`).

`src/manifest.ts` : le descripteur du registre (`featureDescriptor('mail')`,
dont `shareTier: 'perItem'`, l'élément est le compte), la catégorie `work`,
six clés de ressources (`mail.accountCount`, `mail.accountList`,
`mail.folderList`, `mail.messageList`, `mail.ruleList`, `mail.getSettings`)
que le sujet `mail` ravive, le sujet secondaire `mailUnread` (ouvrir un message le marque lu :
seuls les compteurs de dossiers sont à relire, `mail.messageGet` le bat),
les capacités `routes.public` et `live.publish` (l'avancement d'une relève,
poussé à la barre de progression), le stock `accounts`, les onglets de
réglages (Contenu à l'échelle de la feature ; Général, Contenu,
Synchronisation, Avancé et Chiffrement à celle d'un compte, Partage et
Permissions venant de la coquille), et les commandes.

`src/contracts/{domain,commands}.ts` : les schémas, et les quarante et une
commandes sous le préfixe `mail.` ; `src/contracts/query.ts` : la syntaxe de
la recherche (§9), lue par l'écran comme par le serveur. `@deveye/types` ne garde que l'identité de
la feature et les deux contrats de couplage (`MAIL_TRANSPORT_PROVIDER`,
`MAIL_CLIENT_PROVIDER`).

Côté serveur (`src/server/`) :

- `index.ts` : l'entrée (`env`, dépôt, handlers, `createService` avec la
  relève, le provider et les routes, l'entrée `items`, le déplacement, la
  copie, le stock de l'offre, l'export du compte) ;
- `env.ts` : `MAIL_SYNC_*`, `OAUTH_*` (§7) ;
- `repo.ts` : les cinq sections du dépôt (comptes, dossiers, messages,
  règles, réglages) en un seul `MailRepo` sur `SdkQueryable` ;
- `_shared.ts` : `cipherFor`, `accountCipher` (le codec du domicile d'un
  compte, projeté ou non), `assertAtHome`, `assertMailUnlocked`,
  `assertTierAllowed`, `runWithAccountStatus`, les identifiants chiffrés,
  `persistRefreshedToken`, `reencryptAccountTree`, les DTO, la chaîne message
  → dossier → compte (`loadAccount` sur `findVisible`, avec
  `ctx.items.assert`), `imapFor` ;
- `accounts.ts`, `folders.ts` (dont créer, renommer, ranger dans un autre et
  supprimer un dossier sur le serveur, et la liste qui retire du cache ce que
  le serveur ne liste plus),
  `messages.ts` (dont `mail.messageSetFlagsMany` : les mêmes drapeaux sur une
  sélection ou sur tout un dossier, en un STORE, et `mail.messageMoveMany` :
  une sélection rangée dans un autre dossier, en un MOVE), `rules.ts` (les
  règles de tri, §10), `settings.ts`, agrégés par
  `handlers.ts` : les quarante et une commandes ;
- `filing.ts` : ce qui range des messages. Le cache après un déplacement fait
  sur le serveur de mail (`moveCached` : un message dont le serveur dit l'UID
  d'arrivée garde sa ligne, donc son corps en cache ; les autres reviennent
  par la relève du dossier d'arrivée), et le moteur des règles (§10) :
  `syncAndFile`, la relève d'un dossier suivie du tri de ce qui vient
  d'arriver en réception (`fileArrivals`), et `fileFolder`, toute la
  correspondance d'un dossier à la demande ;
- `search.ts` : une recherche analysée face à ses deux juges, l'enveloppe en
  cache (`matchesLocally`) et le serveur de mail (`toImapSearches`) ;
- `sync.ts` (la liste des dossiers et leur arborescence, `parent_id` résolu
  par chemin ; le renommage et le rangement d'un dossier, qui récrivent en
  place son chemin et celui de ses sous-dossiers, `repathSubtree` ; la relève
  d'un dossier, la réconciliation de la fenêtre récente,
  le rattrapage vers le passé, la remise à zéro, le cache des corps récents et
  sa purge ; une première relève se borne aux 200 messages les plus récents
  d'un dossier, `INITIAL_SYNC_LIMIT` ; le client IMAP en paramètre,
  `SyncClient`) et `syncStatus.ts` (l'avancement en mémoire, pour la barre) ;
- `service.ts` (`MailSync` : un ticker du SDK, `deps.cipherFor`,
  `deps.live.changed` aux transitions, `deps.live.publish` pour l'avancement,
  l'échéance par compte ; couture de test `{ mailClient, accountTimeoutMs }`) ;
- `transport.ts` (le contrat des alertes), `routes.ts` (les routes à ticket,
  couture `{ client, oauth }`), `client.ts` (IMAP/SMTP), `oauth.ts`
  (`redirect_uri` sur `origins.app`, `OAuthTokenError` qui sépare un refus
  définitif d'un incident passager, renouvellements coalescés par jeton),
  `parse.ts` (`parseMail`, ce que le cache garde, et `sanitizeParsed`, à la
  lecture), `sanitize.ts`, `linkHeuristics.ts` ;
- `copy.ts` : l'arbre d'un compte (`mailTree` : le compte, ses dossiers, ses
  enveloppes, ses règles), que le déplacement rescelle et que la copie
  emporte, sauf les règles : elles visent des dossiers que la copie ne porte
  pas ;
  `move.ts` : le changement d'espace (un canal d'alerte de l'espace quitté qui
  expédiait par ce compte le perd : il faut lui rendre un expéditeur d'ici) ;
- `accountExport.ts` : l'export du compte écrit les comptes (sans
  identifiants), leurs règles de tri et les réglages ; dossiers et messages
  restent sur le serveur de messagerie, d'où la relève les relit ;
- les tests : `handlers.test.ts`, `filing.test.ts` (les règles face à un
  serveur de mail en mémoire), `repo.test.ts`, `service.test.ts`,
  `routes.test.ts`, `oauth.test.ts`, `client.test.ts`, `sanitize.test.ts`,
  `linkHeuristics.test.ts`, `accountExport.test.ts`.

Côté client (`src/client/`) :

- `index.tsx` : l'entrée (`MailWidget`, la vue complète `Mail.tsx`, les cinq
  panneaux de réglages, `cacheDurationMinutes: 0`, `holdSecrecy`, et le
  contrat client `MAIL_CLIENT_PROVIDER` par `provider.tsx` : les expéditeurs
  prêts et le dialogue de compte que le formulaire d'un canal e-mail ou le
  Serveur mail composent) ;
- `api.ts` (`featureApi(manifest)`), `viewState.ts` (l'état de la vue et ce
  qu'on peut y faire, décidé à un seul endroit pour les trois colonnes) et
  `EmptyState.tsx` (ce qu'affiche une colonne vide, et le geste qui en sort) ;
- la liste et la fiche d'un compte : `AccountList`, `AccountCard`,
  `AccountPanel`, `AccountPopup` (l'ajout d'une boîte, par fournisseur ou à la
  main, en étapes : `AccountSteps`), `ProviderCard` (l'état réel d'une boîte
  gérée par un fournisseur, à la place des champs de serveurs),
  `SecurityTierChoice` (le palier, à la création puis dans Chiffrement),
  `SyncProgressBar`, `accountStatus.ts` (comment se dit l'état d'une boîte,
  pastille et bandeau), `oauthWindow.ts` (l'attente de la fenêtre de
  consentement, partagée par l'ajout et la reconnexion) ;
- `mailserverLink.ts` et `MailAccessPanel` : l'onglet Accès d'une boîte que le
  Serveur mail héberge (le panneau du Serveur mail, monté sur sa boîte, par
  son contrat client `MAILSERVER_CLIENT_PROVIDER`), proposé par
  `settingsTabApplies` pour ces seuls comptes, et la section « Serveur mail »
  de l'onglet Général qui y mène ;
- l'arbre des dossiers (`FolderTree` sur `folderTree.ts` : sous-dossiers
  décalés et repliables, glisser-déposer par la poignée, et le menu ⋯ de chaque
  dossier : tout marquer lu, sous-dossier, mettre à la racine, renommer,
  supprimer ; `FolderNamePopup`), la recherche (son champ dans `Mail.tsx`,
  `SearchToolbar` pour les filtres à portée de clic, `searchHelp` pour l'aide
  du bouton « i »), les
  messages (`MessageList`, dont la case de chaque ligne pour un geste en masse :
  marquer, ou déplacer par `MoveToFolderPopup` et son `FolderSelect`, qui
  propose les dossiers par leur chemin et un dossier neuf à nommer sur place ;
  `MessagePane`, `MessagePopup`, `MessageInfoPopup`, `ImageSourcesPopup`,
  `ComposePopup`, `ConfirmPopup`), les règles (`RulePopup`, le formulaire
  d'une règle, qui enregistre lui-même ; `RulesPopup`, celles de la boîte par
  dossier d'arrivée ; `rules.ts`, leur regroupement et la phrase de ce
  qu'une règle va faire ; `queryCaret.ts`, le curseur d'un champ que la barre
  de filtres récrit, pour la recherche comme pour le formulaire) ;
- les panneaux : `MailAccountSettingsPanel` (Général d'un compte : son nom,
  ses serveurs, son proxy, sa suppression), `MailContentPanel` (Contenu, aux
  deux échelles : le mode de rendu des messages et les domaines dont les
  images sont approuvées ; ouvert sur une boîte, l'autorisation de toutes ses
  images, après une confirmation qui nomme le pistage), `MailSyncPanel` (la cadence de relève, de 5 à
  180 minutes, 10 par défaut, et la pause), `MailAdvancedPanel` (reconstruire
  le cache d'une boîte, écriture requise), `MailEncryptionPanel` (le palier
  d'une boîte) ;
- `MailWidget.tsx` (la carte d'accueil), `style.module.css`, et le test
  `viewState.test.ts`.

Les quatre tables `mail_*` datent du socle et sont en allowlist
(`deveye-feature.json`). Le module porte sa propre séquence
(`src/server/migrations/`) pour `ft_mail_bodies`, le cache des corps, et
`ft_mail_rules`, les règles de tri, que `src/server/uninstall.sql` démonte.

## 6. Le partage : un compte, des fenêtres

L'élément que le partage projette est le **compte** (`mail_accounts`) ; ses
dossiers et ses messages en cache le suivent, parce que la chaîne message →
dossier → compte remonte toujours jusqu'à lui (`loadAccount`, sur
`findVisible`). Un compte projeté vers un autre espace y apparaît dans la
liste avec `foreign: true`, après les comptes locaux, et le compte de la carte
d'accueil compte les mêmes lignes (Docs/SHARING.md §8 : une carte qui compte autre
chose que la liste qu'elle ouvre se lit comme un bug). Les restrictions par
élément s'appliquent (`ctx.items.restrictions()` sur la liste,
`ctx.items.assert(id, level)` sur chaque commande qui vise un compte).

**Le palier décide, compte par compte.** Seule une boîte **ouverte** se
projette : ses données sont chiffrées sous la clé de son espace, que le
serveur sait relire seul. Une boîte gardée est chiffrée par le mot de passe
de son auteur, illisible partout ailleurs : `items.shareable` répond `false`,
`share.set` refuse en le disant, et la coquille n'offre pas l'onglet Partage
(`shareable: false` sur la portée du bouton commun). Une boîte projetée qui
passe au palier de session chez elle **perd ses projections** : `rekeyTier`
appelle `ctx.items.forget`, qui retire aussi les restrictions par élément, ce
qui est juste puisqu'une boîte gardée n'existe que dans un espace personnel,
où aucune restriction de rôle n'a de sens. La requête de projection ne
retient de toute façon que les comptes ouverts, en garde de cohérence.

**Le codec est celui du domicile.** Un compte projeté reste chiffré sous la
clé de son espace d'origine ; le lire avec celle d'ici le ferait passer pour
verrouillé. `accountCipher(ctx, row)` choisit : le palier du compte chez lui,
`ctx.sharing.scope().cipherFor(id)` (l'étage ouvert du domicile, le seul que
`_sharing.ts` rende) quand il est projeté. Tout ce qui lit ou écrit un compte
existant passe par là (`credentialsFor`, `imapFor`, les DTO) ; `cipherFor(ctx,
tier)` ne sert qu'à la création et au changement de palier, qui n'ont lieu
qu'au domicile.

**Une fenêtre lit et agit, le domicile configure** (Docs/SHARING.md §2). Depuis
la fenêtre : lister les dossiers, lire, marquer, déplacer, supprimer un
message, envoyer, relever, rattraper, reconstruire un dossier, renommer la
boîte, régler sa cadence, la mettre en pause. Au domicile seulement, refusé
d'ici par `assertAtHome` (`validation`) et non proposé par l'écran : supprimer
la boîte, changer son palier, retoucher ses identifiants ou son proxy
(`mail.accountUpdate` en entier, `mail.accountSetProfile` dès que le palier ou
le proxy bougent), reconnecter par OAuth (supprimer puis reconnecter, donc au
domicile aussi). Le critère est celui de Docs/SHARING.md : ces gestes relient la
boîte à des objets de son espace d'origine, le mot de passe de son auteur au
premier chef.

**La relève tourne au domicile, et une fois.** `listSyncDue` lit les comptes
d'un espace, pas ce qu'on y voit : un compte projeté vers trois espaces n'est
pas relevé quatre fois. La diffusion, elle, traverse la projection : le
`deps.live.changed(domicile)` d'un tour est rejoué par l'hôte dans chaque
espace relié par `item_shares` (Docs/SHARING.md §8), sans que le service ait à
connaître la règle ; une relève faite depuis une fenêtre (`mail.folderSync`)
écrit le cache du domicile et rafraîchit les deux côtés par `mutates`.

**Un expéditeur projeté est un expéditeur.** `MAIL_TRANSPORT_PROVIDER`
résout par `findVisible` / `listVisible` : un compte ouvert et actif projeté
dans un espace y est un expéditeur légitime des canaux e-mail de cet espace,
lu sous `deps.cipherFor(row.workspace_id)`, le codec de son domicile. La
pièce jointe d'un message d'un compte projeté se sert de même (`routes.ts` :
compte visible depuis l'espace du ticket, codec du domicile, jamais l'étage
ouvert du ticket). Le retour OAuth, lui, crée toujours le compte dans l'espace
du ticket : une boîte naît chez elle.

**Déplacer et copier** passent par l'arbre de `copy.ts` : seul un compte ouvert
voyage, et tout son arbre suit l'étage ouvert de son nouvel espace.

## 7. Configuration

Lues par `src/server/env.ts` ; les défauts sont ceux du code.

| Variable                            | Défaut | Rôle                                                                                       |
| ----------------------------------- | ------ | ------------------------------------------------------------------------------------------ |
| `MAIL_SYNC_TICK_SECONDS`            | `120`  | la cadence de la relève de fond, qui ne touche jamais une boîte gardée                     |
| `MAIL_SYNC_CONCURRENCY`             | `8`    | combien de boîtes se relèvent à la fois (quatre fois autant prises par tour)               |
| `MAIL_SYNC_ACCOUNT_TIMEOUT_SECONDS` | `900`  | l'échéance au-delà de laquelle la relève d'un compte est abandonnée                        |
| `OAUTH_GOOGLE_CLIENT_ID`            | vide   | l'app OAuth Google de l'installation ; vide, « Se connecter avec Google » n'est pas offert |
| `OAUTH_GOOGLE_CLIENT_SECRET`        | vide   | idem                                                                                       |
| `OAUTH_MICROSOFT_CLIENT_ID`         | vide   | l'app OAuth Microsoft 365 ; même règle                                                     |
| `OAUTH_MICROSOFT_CLIENT_SECRET`     | vide   | idem                                                                                       |

L'URI de redirection à enregistrer chez le fournisseur est
`<origine de l'app>/api/mail/oauth/callback`. L'authentification par mot de
passe ou mot de passe d'application marche sans aucune de ces variables.

## 8. Quotas et notifications

**L'offre** : `mail.accounts` est un stock qui compte les comptes des espaces
du propriétaire (Gratuite 1, Pro 10, valeurs de
`DevEye-Billing/src/server/plans.ts`). L'excédent se met en pause : un compte
en pause ne se relève plus et n'expédie plus d'alerte. Une installation sans
module de facturation n'a aucune limite.

**Notifications** : Mail ne notifie pas (`notifies: false`) ; il est le
transport des alertes des autres features (§4).

## 9. La recherche

`mail.messageSearch` lit sa `query` dans la syntaxe de
`src/contracts/query.ts`, la même pour l'écran et pour le serveur :

| Écrit                                       | Effet                                                       |
| ------------------------------------------- | ----------------------------------------------------------- |
| `mot`                                       | partout : objet, expéditeur, destinataires, contenu         |
| `"mots exacts"`                             | l'expression, aussi après un mot-clé (`objet:"bon de cde"`) |
| `de:` `à:` `objet:` `contenu:`              | un seul champ (`from:` `to:` `subject:` `body:`)            |
| `-mot`, `-de:lettre`                        | exclure                                                     |
| `est:nonlu` `est:lu` `est:marqué` `avec:pj` | état (`is:unread` `is:read` `is:starred` `has:attachment`)  |
| `après:2026-01-01` `avant:2026-06-30`       | période, `JJ/MM/AAAA` lu aussi (`after:` `before:`)         |

Tous les critères doivent correspondre. Les mots-clés se lisent sans casse ni
accents (`a:`, `apres:`), et un préfixe inconnu (`re:`, `https:`) reste un mot :
rien de ce qu'on tape n'est une erreur de syntaxe. Seule une valeur illisible
derrière un mot-clé connu (`avant:hier`) rend une `issue` : l'écran l'affiche
sous le champ et n'envoie rien, le serveur refuse en `validation`. `après:`
inclut son jour, `avant:` l'exclut, et les deux visent l'en-tête `Date`, celle
que le cache garde et que la liste affiche.

`MAIL_QUERY_OPERATORS` est la seule table des mots-clés : l'analyseur, l'aide
et la barre de filtres la lisent. Le texte du champ est la seule vérité : la
barre ne tient aucun état, elle récrit le texte (`insertQueryPrefix`,
`toggleQueryState`, `setQueryPeriod`) et relit ce qu'il dit.

Côté serveur, `search.ts` sert les deux jambes de la commande. La jambe locale
(`matchesLocally`) ne répond que de ce qu'une enveloppe en cache tranche : le
cache n'a ni le corps ni les destinataires en copie. La jambe distante
(`toImapSearches`) passe une recherche IMAP par critère de texte et les croise,
l'état et la période accompagnant chacune ; les valeurs partent telles que
tapées, accents compris. « Avec une pièce jointe » n'a pas de clé IMAP : il se
filtre sur les enveloppes.

## 10. Les règles

Une règle (`ft_mail_rules`) est une recherche du §9 et un dossier d'arrivée :
elle range dans ce dossier les messages qui arrivent dans la boîte de
réception et qui lui correspondent, en les marquant lus si elle le demande.
Cent au plus par boîte, la recherche scellée sous le codec du compte
(`query_enc`). Elles s'écrivent au niveau `write` du compte, depuis une
fenêtre partagée aussi : une règle ne relie la boîte à rien de son espace.

**À la relève.** `syncOneFolder` rend ses `arrivals` : les enveloppes neuves
d'un dossier déjà relevé, sous la même UIDVALIDITY. Une première relève et une
reconstruction n'en rendent aucune : une règle ne retrie jamais une boîte
entière sans qu'on le lui demande. `syncAndFile`, que la relève de fond et
`mail.folderSync` appellent, passe celles de la boîte de réception à
`fileArrivals` : les règles actives dans l'ordre de création, la première qui
correspond prend le message. Une règle faite de seuls critères d'enveloppe se
juge sur place (`matchesLocally`), les autres par une recherche IMAP bornée à
la plage d'UID arrivés. `\Seen` est posé avant le déplacement. Une règle qui
échoue est journalisée (`logFailure`) et n'arrête ni les suivantes ni la
relève. Une boîte protégée n'a pas de relève de fond : ses règles s'appliquent
quand on ouvre sa boîte de réception, et l'écran le dit.

**À la demande.** `mail.ruleApply({ ruleId, folderId })` range toute la
correspondance d'un dossier, messages jamais relevés compris, par lots de 200
sur une seule connexion, et rapporte son avancement (`ctx.progress`) : à
l'écran c'est une opération ([Docs/TASKS.md](../../Docs/TASKS.md)), qui se
réduit. Créer une règle l'appelle toujours : sur le dossier de la recherche
d'où elle part, sur la boîte de réception quand elle est écrite depuis la
liste. « Appliquer maintenant » l'appelle sur la boîte de réception.

**À l'écran.** « Créer une règle », à côté de la recherche, ouvre le
formulaire sur le texte du champ ; la phrase sous le formulaire dit ce qui
part tout de suite et ce qui sera rangé ensuite. La liste des règles s'ouvre
sous l'arbre des dossiers et par le menu ⋯ d'un dossier, qui ne montre alors
que ce qui range chez lui ; un dossier qui a des règles porte leur marque.

**Le dossier d'une règle.** Supprimer un dossier dans DevEye retire ses règles
(`mail.folderDelete`, la confirmation le dit). Un dossier qui quitte la boîte
autrement, supprimé ou renommé depuis un autre client, laisse la sienne
orpheline (`folder_id` à `NULL`) : elle ne range plus rien, la liste la dit
« Dossier introuvable », et lui rendre un dossier la relève.

## 11. Les tests

```bash
npm run test:features
```

## 12. Les pièges

- **Le codec vient du compte, jamais de la feature ni de l'espace actif.**
  Une commande qui prendrait `ctx.cipher()` par réflexe écrirait une boîte
  gardée sous la clé de l'espace, et une qui prendrait `cipherFor(ctx,
account.security_tier)` sur un compte projeté le lirait sous la clé d'ici,
  qui ne l'ouvre pas. Tout ce qui touche un compte existant passe par
  `accountCipher(ctx, account)`.
- **Un geste réservé au domicile se refuse des deux côtés.** `assertAtHome`
  côté serveur, et l'écran ne le propose pas sur une boîte `foreign` : un
  bouton qui ouvre sur un refus est un écran qui ment.
- **`assertMailUnlocked` avant de lire, pas après.** Une boîte gardée lue à
  travers `tryDecrypt` sur une session scellée rend des dossiers sans nom et
  des enveloppes « (verrouillé) » : une réponse vide qui n'est pas vide.
- **La relève de fond diffuse aux transitions, pas à l'horloge.** Un
  `live.changed` à chaque tour ferait resolliciter la liste de tout client
  toutes les dix minutes par compte. Le débit de l'événement est celui des
  messages, plus celui d'une panne qui apparaît ou disparaît.
- **L'échéance par compte** (`MAIL_SYNC_ACCOUNT_TIMEOUT_SECONDS`) est ce qui
  rend une boîte suspendue à la rotation ; sans elle, `inFlight` la retirait
  pour de bon, sans erreur ni trace. Son message est classé `unreachable`.
- **La jambe locale d'une recherche ne dit jamais oui à tort.** Un mot exclu
  pourrait être dans le corps, un destinataire exclu en copie : là où
  l'enveloppe ne sait pas, `matchesLocally` répond non et laisse le serveur de
  mail trancher. Un faux oui s'afficherait dans les résultats sans que rien ne
  le rattrape.
- **Un dossier renommé ou rangé garde sa ligne.** Le serveur de mail emporte
  les sous-dossiers avec leur parent ; `repathSubtree` récrit donc leurs
  chemins dans le cache AVANT la relecture. Sans cela, `syncAccountFolders`
  les prendrait pour des dossiers neufs et `deleteMissing` jetterait les
  anciens, avec leurs messages en cache.
- **Une règle ne voit que ce qui arrive.** `fileArrivals` ne reçoit que les
  enveloppes neuves d'une relève incrémentale de la boîte de réception. Le
  repère est `last_seen_uid` : `NULL` tant que le dossier n'a jamais été
  relevé, `0` s'il l'a été et était vide. Sans ce `0`, le premier message
  d'une boîte de réception relevée vide passerait pour une première relève et
  échapperait aux règles.
- **Une table de plus dans l'arbre d'un compte se déclare partout.**
  `ft_mail_rules` est dans `mailTree` (`copy.ts`, avec `sealed` : un
  déplacement d'espace rescelle `query_enc`), dans `reencryptAccountTree`
  (un changement de palier aussi), dans `accountExport.ts` (le boot refuse une
  table non déclarée) et dans `uninstall.sql`.
- **Glisser un dossier fait deux choses, que l'écran sépare.** La barre entre
  deux frères ne change que l'ordre d'affichage (`mail.folderReorder`, propre
  à DevEye). Changer de parent, c'est déposer SUR un dossier, ou sur la bande
  « Sortir à la racine » (`mail.folderMove`, un vrai renommage IMAP). Un
  interstice ne change jamais de parent : un geste d'ordre ne doit rien
  déplacer sur le serveur.
- **Un écran de consentement Google en « Testing » donne des jetons de
  rafraîchissement de 7 jours.** La boîte redemande alors une reconnexion
  chaque semaine sans que rien soit cassé. L'écran doit passer « In
  production », et le scope `https://mail.google.com/` étant restreint, sa
  validation par Google conditionne la publication d'une app « External ».
- **Les identifiants d'une passe sont un objet unique et muté.** La relève de
  fond les déchiffre une fois puis passe la même référence à chaque dossier ;
  `persistRefreshedToken` écrit le jeton neuf DANS cet objet, sans quoi chaque
  dossier relirait une échéance périmée et redemanderait un jeton. Les
  commandes, elles, en déchiffrent un frais par appel.
- **Le `redirect_uri` doit être le même à l'autorisation et à l'échange** :
  `origins.app` des deux côtés, et celui enregistré chez le fournisseur. Une
  divergence est un refus opaque du fournisseur, pas une erreur de DevEye.
- **Le rendu d'un ticket lit la session côté hôte.** Un test de route pose un
  ticket du harnais (`ticket:{...}`, `unlocked` compris) ; en production le
  ticket est un JWT signé et l'étage de session n'est tendu que si la session l'est
  encore. Ne jamais faire passer un identifiant de session par la charge.
- **Le cache des corps est un cache : il se jette, il ne se rechiffre pas.**
  Un changement de palier (`rekeyTier`) et un déplacement d'espace (`move.ts`)
  le vident, et la relève le refait sous la bonne clé ; l'arbre de `copy.ts` ne
  le connaît pas. Une colonne de plus dans `ft_mail_bodies` n'a donc jamais à
  entrer dans `mailTree`.
- **Un expéditeur d'alerte est un compte ouvert ET actif.** Mettre une boîte
  en pause la retire des expéditeurs, et le canal e-mail qui la visait se dit
  « non prêt » : c'est voulu, une boîte en pause ne part pas toute seule.
