# Les demandes de mot de passe du client

Répertoire des invites et des gardes d'authentification de l'app, pour réutiliser
celle qui existe au lieu d'en écrire une.

## 1. `SecrecyGate` : déverrouillage du coffre (chiffrement par mot de passe)

- Fichier : `client/src/Components/SecrecyGate/SecrecyGate.tsx`, monté une fois
  au niveau de l'app.
- Commande WS : `secrecy.unlock`, entrée `{ sessionKey }` : la clé de session
  que le navigateur tire du mot de passe saisi (`unlockSession`,
  `client/src/crypto/deviceKeys.ts`, d'après le `kdf` de `secrecy.status`). Le
  mot de passe ne part pas. Seul un compte dont l'emballage date d'avant
  (`kdf.scheme === 'legacy'`) envoie `{ password }`, une fois : le serveur le
  fait alors monter. L'espace visé voyage sur l'enveloppe, comme pour toute
  commande.
- Du même calcul sort la clé qui ouvre les clés du navigateur : l'invite la
  remet à l'agent de clés de l'onglet (`keepDeviceKeys`,
  `client/src/keys/agent.ts`). C'est aussi cette invite qui s'ouvre, session
  déjà déverrouillée, pour un onglet à qui ces clés manquent
  (`promptPassword()` du store, appelé par l'agent).
- L'étage navigateur passe par la même invite, sans commande à lui : un module
  demande son chiffre avant chaque geste (`featureApi(manifest).clientCipher()`,
  `client/src/keys/cipher.ts`), et c'est cette demande qui ouvre l'invite quand
  l'onglet n'a pas les clés. Le coffre l'appelle pour lister, puis de nouveau
  pour afficher un mot de passe, le copier, ouvrir une entrée et l'enregistrer :
  aucune de ces lectures ne repasse par le serveur, et un compte réglé « à
  chaque action » redonne son mot de passe à chacune. Ce qui se relit sur le
  geste de quelqu'un d'autre prend `peekClientCipher()`, qui ne demande jamais
  rien.
- Rôle : déverrouille la **DEK de session** quand « Chiffrement par
  mot de passe » est actif (le `SecureStore` est verrouillé).
- Portée : la session (DEK en cache côté serveur, fenêtre de grâce glissante ;
  voir `client/src/stores/secrecy.ts` et
  [SECURITY_MODEL.md](./SECURITY_MODEL.md)).
- Helpers : `ensureUnlocked()` du store, enrobé par `withSecrecy()` : sur un
  refus `locked`, le store passe verrouillé, l'invite s'ouvre et la requête est
  rejouée une fois ; chaque action réussie fait glisser la fenêtre de grâce. Le
  barrel `deveye-sdk-client` les réexporte pour les modules
  (`ensureSecrecyUnlocked`, `withSecrecy`, `useSecrecy`,
  `UnlockCancelledError`).
- Annulation : `ensureUnlocked()` rejette une `UnlockCancelledError` (exportée
  par le barrel ; `e.name === 'UnlockCancelledError'` reste un test stable) ;
  une feature qui n'a rien à montrer sans le mot de passe se referme dessus
  (Mots de passe).
- État : le store suit les avis `secrecy.state` du serveur et relit le statut à
  chaque connexion ; une feature qui affiche du contenu déchiffré lit
  `useSecrecy()` et se vide quand `unlocked` retombe (Notes, Mots de passe).
- Mécanique : le store passe `prompting` à vrai, le dialogue s'ouvre, puis
  `resolveUnlock()` / `cancelUnlock()` libèrent les appelants en attente
  (plusieurs appels concurrents partagent la même invite).

Il n'y a pas de mot de passe par espace : la protection réelle est le
chiffrement de l'étage de session et de l'étage navigateur, dans l'espace
personnel d'un compte qui a activé le chiffrement par mot de passe. Un espace
partagé se lit sans invite.

## 1 bis. `RemoteLogin` : connexion à une instance distante

- Fichier : `client/src/Components/RemoteLogin/index.tsx`, monté une fois par
  l'accueil.
- Appels : `GET /api/auth/params`, `POST /api/auth/login` puis, pour chaque
  étape demandée (code par mail, application, SMS),
  `POST /api/auth/login/verify` sur l'**instance distante**, en transport
  porteur (`client/src/stores/remoteInstances.ts`, `loginRemote` /
  `submitRemoteCode`). Le mot de passe ne part pas : le navigateur en tire la
  clé de connexion sous le sel de cette instance-là, par le même
  `signInWith` (`client/src/auth/signIn.ts`) que la page de connexion d'ici.
  Le serveur d'ici ne voit rien. La
  confiance accordée à ce navigateur là-bas se garde dans le même coffre du
  navigateur que le jeton de rafraîchissement.
- Rôle : ouvrir la session du compte qu'on a là-bas. Ce n'est ni le mot de
  passe du compte d'ici, ni celui du coffre : le coffre de l'instance distante
  se déverrouille ensuite par l'invite n°1, qui parle alors à cette instance.
- « Retenir sur cet appareil » garde le jeton de rafraîchissement dans le
  navigateur, jamais le mot de passe. Voir [FEDERATION.md](./FEDERATION.md).

## 1 ter. La preuve du mot de passe, pour un geste sensible

Une fenêtre qui redemande le mot de passe du compte ne l'envoie pas : elle
passe par `withPasswordProof(motDePasse, (proof) => ...)`
(`client/src/auth/proof.ts`), qui en tire la clé de connexion sous le sel de
l'instance visée et la remet à la commande, dans son champ `proof`. Côté
serveur, une seule garde : `assertAccountPassword`
(`src/features/_password.ts`), compteur d'essais et audit compris.

- Qui s'en sert : `twofa.setup`, les quatre `loginChecks.*` qui baissent ou
  déplacent une garde, `user.deleteAccount`, `user.exportPrepare`,
  `secrecy.enable`, et `POST /api/auth/change-password` (son champ `current`).
- Un compte d'avant dont la session est restée ouverte : le serveur refuse sa
  clé (`conflict`, `details.authScheme === 'password'`), l'aide renvoie le mot
  de passe une fois, et le compte passe à la clé. Aucun autre refus ne fait
  partir le mot de passe.
- Une fenêtre nouvelle qui confirme par le mot de passe prend ce chemin, et
  aucun autre.

## 1 ter a. Suppression du compte et export de ses données

- Fichiers : `client/src/Features/Profile/DeleteAccountDialog.tsx` et
  `ExportDataDialog.tsx`, dans la carte « Vos données » du Profil.
- Commandes WS : `user.deleteAccount` et `user.exportPrepare`, par la preuve
  ci-dessus (`on: 'here'`), envoyées sur `ws.connectionFor(null)` : le compte
  visé est toujours celui de cette instance, même quand un espace distant est
  ouvert.
- Ce n'est pas un déverrouillage : l'export d'un compte chiffré reçoit en plus
  la clé de session que la fenêtre tire du mot de passe (`deviceKeysFor`,
  `client/src/crypto/deviceKeys.ts`), et en fait une DEK prêtée à lui seul
  (voir [SECURITY_MODEL.md](./SECURITY_MODEL.md#la-dek-prêtée-à-une-exportation)),
  la session reste verrouillée. Du même mot de passe, la fenêtre tire les clés
  du navigateur et ouvre la paire de clés du compte pour écrire la seconde
  archive
  ([ACCOUNT_EXPORT.md](./ACCOUNT_EXPORT.md#larchive-du-navigateur)), sans les
  garder.
- Le client d'un module qui écrit dans cette seconde archive peut avoir besoin
  d'une session ouverte (un tableau blanc chiffré de bout en bout se lit par
  ses commandes ordinaires). Une commande refusée `locked` fait alors partir
  `secrecy.unlock` avec la même clé de session, sans seconde invite, et
  `secrecy.lock` suit le dernier module : la session n'est ouverte que le
  temps de l'écriture, et seulement si elle était verrouillée
  (`reopening`, `client/src/Features/Profile/browserArchive.ts`).

## 1 ter bis. Les gestes sur le chiffrement du compte

- Fichiers : `client/src/Features/Security/SecurityDialog.tsx` (allumer,
  éteindre, refaire le code) et `client/src/Features/Profile/PasswordDialog.tsx`
  (changer de mot de passe), sur `client/src/keys/account.ts`.
- Le mot de passe saisi ne sert que dans le navigateur : il en tire les clés
  qui ré-emballent celles du navigateur. Ce qui part : pour allumer
  (`secrecy.enable`), la preuve du mot de passe et sa clé de session ; pour
  le changer (`POST /api/auth/change-password`), la preuve de l'actuel, la clé
  de connexion du nouveau et la clé de session de chacun ; pour éteindre
  (`secrecy.disable`) et refaire le code (`secrecy.regenerateRecovery`), la
  seule clé de session.
- Un code de récupération se montre dans `RecoveryCodeDialog`
  (`client/src/Components/RecoveryCodeDialog`, monté une fois dans l'app,
  store `client/src/stores/recoveryCode.ts`). La fenêtre ne se ferme que par
  ses boutons ; un code pas encore posé l'est à « J'ai noté mon code ». Elle
  s'ouvre d'elle-même, après un déverrouillage, pour un compte dont le code ne
  couvre pas toutes ses clés. Tant qu'il ne les couvre pas, rien ne se chiffre
  dans le navigateur : un geste qui demande un chiffre (`clientCipher()`)
  attend cette fenêtre, et la rouvre s'il le faut. L'onglet n'ayant pas gardé
  la preuve du mot de passe, il le redemande d'abord par `SecrecyGate`, même
  session ouverte. « Plus tard », offert quand le code n'a pas pu être
  enregistré, fait échouer le geste avec une phrase qui dit de noter le code
  (`RecoveryCodePendingError`, `client/src/keys/recoveryCover.ts`). Une
  fenêtre restée ouverte dans un onglet se referme seule, au retour sur cet
  onglet, si un code a été posé ailleurs entre-temps.

## 1 quater. `StepUpGate` : le code avant de piloter une machine

- Fichier : `client/src/Components/StepUpGate/StepUpGate.tsx`, monté une fois
  au niveau de l'app, store `client/src/stores/stepUp.ts`.
- Déclencheur : un refus `stepup_required` sur n'importe quelle commande,
  intercepté par `DevEyeWs.send` (`client/src/api/ws.ts`) : aucun site d'appel
  ne l'enrobe, les modules compris. Le code confirmé (`stepup.confirm`, sur la
  connexion qui l'a demandé), la commande repart une seule fois ; l'invite
  fermée, elle rend le refus d'origine.
- Saisie : le code à six chiffres de l'application, ou un code de secours
  (`AuthenticatorCodeField` de `client/src/Components/CodeInput`, le champ de
  toute saisie de code de la 2FA). Sans application, l'invite l'explique et
  ouvre Sécurité.
- Ce n'est pas un mot de passe et ne déverrouille aucune donnée : voir
  [SECURITY_MODEL.md](./SECURITY_MODEL.md#lagent).

## 1 quinquies. Mot de passe oublié : hors session

- Fichiers : `client/src/Pages/PasswordReset/` (`Start.tsx` demande le lien par
  l'adresse, `Reset.tsx` l'ouvre), routées par `App.tsx` sur `/forgot-password`
  et `/reset-password#<jeton>` ; le lien « Mot de passe oublié ? » est sur la
  page de connexion, hors maintenance.
- Appels : `POST /api/auth/password-reset`, `/verify` puis `/complete`, sans
  session. Voir [SECURITY_MODEL.md](./SECURITY_MODEL.md#authentification).
- Le nouveau mot de passe reste dans la page : elle en tire la clé de
  connexion (`deviceAuthKey`), et pour un compte chiffré la clé de session,
  et n'envoie qu'elles.
- Un compte chiffré y donne son code de récupération (`XXXX-XXXX-XXXX-XXXX`) en
  plus du nouveau mot de passe. Le code reste dans la page, qui en tire la
  preuve envoyée au serveur, rouvre les clés du navigateur et tire le code qui
  le remplace, affiché une fois (`passwordResetMaterial`,
  `client/src/keys/account.ts`). Ce n'est pas `SecrecyGate` : rien n'est
  déverrouillé, la connexion qui suit ouvre la session, que le navigateur
  déverrouille aussitôt.

## 2. Notes privées : aucune invite dédiée

Une note marquée « privée » est une cellule que le navigateur scelle (voir
[SECURITY_MODEL.md](./SECURITY_MODEL.md)). Lister les notes ne demande rien :
un onglet qui n'a pas ses clés montre un cadenas. Les clés viennent de
**l'invite n°1**, que `api.clientCipher()` n'ouvre qu'à un onglet qui ne les a
pas : par le bouton « Déchiffrer » de la liste (puis re-listage), à l'ouverture
d'une note privée et à son enregistrement. La même invite revient par
`withSecrecy()` quand le serveur répond `locked` à `notes.get`, `notes.add`,
`notes.edit`, `notes.archive`, `notes.restore` ou `notes.delete`.

## 3. Projets confidentiels : aucune invite dédiée

Un projet confidentiel est fait de cellules que le navigateur scelle (voir
[SECURITY_MODEL.md](./SECURITY_MODEL.md)). Le portefeuille ne demande rien :
un onglet qui n'a pas ses clés montre le projet masqué. Les clés viennent de
**l'invite n°1**, à l'ouverture d'un projet masqué : elle révèle le
portefeuille et charge le projet, son tableau et sa frise ensemble
(`openSheet`, `features/projects/src/client/gestures.ts`), si bien qu'un compte
réglé « à chaque action » ne donne son mot de passe qu'une fois pour l'ouvrir.
Chaque écriture demande ensuite son chiffre avant de partir, et ce compte-là
redonne son mot de passe pour la modification, puis pour la relecture du
tableau qui la suit.

## Composant sous-jacent

L'invite n°1 est un `Dialog` piloté par le store `client/src/stores/secrecy.ts`,
pas un `Popup` : c'est le store qui l'ouvre, et personne n'a d'identifiant à
connaître. Les formulaires des features (ajout d'un mot de passe, d'un compte
mail) suivent eux le contrat du composant `client/src/Components/Popup` :
`OpenPopup(id, input)` (résout à la fermeture) / `ClosePopup(id, result)`.

Même réutilisation partout ailleurs : une boîte mail à l'étage de session passe
par `withSecrecy()`, une note privée ou un projet confidentiel par
`clientCipher()`, et donc tous par l'invite n°1. Il n'existe aucune autre invite de mot de passe dans l'app,
hors des gestes de compte (n° 1 ter, mise en place de la 2FA dans Sécurité).

## Modèle de sécurité global

Voir [SECURITY_MODEL.md](./SECURITY_MODEL.md) (chiffrement par enveloppe, DEK,
« Chiffrement par mot de passe »).
