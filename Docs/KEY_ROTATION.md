# Changer la clé serveur (`CRYPT_KEY_A` / `CRYPT_KEY_B`)

> À lire avant de toucher à ces deux variables : les changer sans la procédure
> ci-dessous rend illisible tout ce qu'elles emballent, et il n'y a aucun chemin
> de retour.

## Ce qu'est la clé serveur

Sa racine est `sha256("CRYPT_KEY_A:CRYPT_KEY_B")`, 32 octets dérivés au boot
(`src/Services/Encryption.ts`). Son premier usage est d'**emballer des clés**
(chiffrement par enveloppe, voir [SECURITY_MODEL.md](./SECURITY_MODEL.md)) :
c'est ce qui rend une rotation faisable en quelques secondes, il n'y a que des
lignes de 32 octets à ré-emballer, pas des Go de contenu à re-chiffrer. Un
usage fait exception et chiffre des octets lui-même, sous une clé dérivée : les
archives de sauvegarde (voir « Ce qu'elle dérive »).

La racine ne scelle rien elle-même. Chaque usage a sa **sous-clé**
(`HKDF-SHA256(racine, sel 'deveye-seal', info = étiquette)`), et chaque blob
porte sa ligne en **contexte** (AAD de GCM, authentifié, pas stocké) : un blob
recopié dans une autre colonne, ou sur la ligne d'un autre compte, ne s'ouvre
pas. Format d'un blob scellé : base64 de `0x02 | iv(12) | tag(16) | chiffré`.
Les deux variables font au moins 32 caractères et diffèrent : le serveur
refuse de démarrer sinon.

## Ce qu'elle emballe

La liste fait foi dans le code : celle du socle, `CORE_SEAL_TARGETS`
(`src/Services/sealTargets.ts`), puis les colonnes que chaque module installé
déclare (voir « Un module et sa clé »). La rotation, le re-scellement et le
contrôle au boot lisent les deux. Un test vérifie que chaque cible du socle
figure dans le tableau ci-dessous.

| Où                                                             | Étiquette         | Contexte                            | Quoi                                                                                                  |
| -------------------------------------------------------------- | ----------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `user_secret_keys.dek_wrapped` (lignes `wrap_mode = 'server'`) | `user-dek`        | `user_secret_keys:dek:<id>`         | la DEK de session d'un compte dont le chiffrement par mot de passe est OFF                            |
| `user_secret_keys.open_dek_wrapped`                            | `user-open-dek`   | `user_secret_keys:open_dek:<id>`    | la DEK ouverte de chaque compte                                                                       |
| `workspace_secret_keys.dek_wrapped`                            | `workspace-dek`   | `workspace_secret_keys:dek:<id>`    | la WDK de chaque espace partagé                                                                       |
| `user_client_keys.escrow`                                      | `client-key`      | `user_client_keys:escrow:<id>`      | la clé du navigateur d'un compte dont le chiffrement par mot de passe est OFF                         |
| `workspace_client_keys.escrow`                                 | `client-key`      | `workspace_client_keys:escrow:<id>` | la clé du navigateur d'un espace partagé                                                              |
| `user_2fa.secret_enc`                                          | `totp`            | `user_2fa:secret:<id>`              | le secret TOTP, scellé (pas une clé, mais lisible avant toute session)                                |
| `user_phones.phone_sealed`                                     | `phone`           | `user_phones:phone:<id>`            | le numéro du code par SMS, lisible à la connexion avant toute session                                 |
| `server_ref_key.sealed`                                        | `ref-root`        | `server_ref_key:sealed`             | la racine des condensés à clé (`keys.ref`) : ré-emballée, elle laisse chaque condensé tel qu'il était |
| chaque colonne qu'un module déclare                            | `module:<son id>` | celui qu'il passe, vide sinon       | son matériel de clé, là où il le range                                                                |

Parmi les modules : la BMK de CloudSync, les clés du Serveur mail (corps des
boîtes, DKIM, certificat), la racine des clés et les signalements de
l'Hébergement ; la doc de chacun les nomme. Une colonne scellée par
`keys.sealBytes` mais que son module ne déclare pas n'est pas ré-emballée par
la rotation, et devient illisible.

## Ce qu'elle dérive, sans stockage

`keys.derive(sel, info)` donne à un module une clé
`HKDF-SHA256(racine, sel, info)`, jamais stockée. Rien n'est à ré-emballer : la
clé change avec la racine, et ce qu'elle a chiffré ou condensé ne se relit plus.

| Quoi                                        | Comment                                                                                                                                                                                         | Après une rotation                                                                                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `BAK`, la clé des archives de sauvegarde    | `HKDF(racine, 'deveye-backup', 'v1')`, `features/backup/src/server/crypto.ts` ; refaite sans DevEye par `scripts/restore-backup.mjs`                                                            | les archives écrites avant restent sous l'ancienne `BAK` : elles se restaurent avec les anciennes clés (étape 7)                            |
| la clé des codes de secours 2FA             | `HKDF(racine, 'deveye-backup-codes', 'v1')`, `src/Services/Totp.ts` : les codes sont rangés en HMAC sous cette clé                                                                              | tous les codes sont invalides ; chaque compte régénère les siens (la 2FA reste active, son secret est re-scellé)                            |
| le sel des visiteurs d'Audience             | `HKDF(racine, 'audience', 'visitor-salt')`, `features/audience/src/server/service.ts` : entre dans chaque condensé de visiteur (`visitor_ref`)                                                  | les condensés changent une fois : un visiteur persistant est compté « nouveau » une fois (les condensés anonymes tournent déjà chaque jour) |
| le sel des visiteurs des Liens courts       | `HKDF(racine, 'shortlinks', 'visitor-salt')`, `features/shortlinks/src/server/counters.ts` : entre dans l'empreinte du jour d'un visiteur (`visitor_ref`)                                       | une personne déjà comptée ce jour-là sur un lien l'est une seconde fois ; les empreintes tournent déjà chaque nuit                          |
| l'identité des lignes de relevé de Finances | `HKDF(racine, 'finance.statement', 'line-identity')`, `features/finance/src/server/reconcile.ts` : une ligne importée sans identifiant bancaire (CSV) porte pour identité un HMAC de ses champs | la même ligne réimportée reçoit une autre identité : elle n'est plus reconnue comme déjà présente                                           |

Les condensés de `keys.ref` ne sont pas de cette famille : leur clé vient
d'une racine tirée au sort et scellée (`server_ref_key`, ci-dessus), pas d'une
dérivation. Une rotation la ré-emballe, et aucun condensé ne change.

**Ce qui n'en dépend pas** : tout le contenu des features (sous DEK ou WDK),
les blobs CloudSync (sous BMK, ou scellés par les appareils pour un partage
chiffré de bout en bout), les fichiers de l'Hébergement (sous la racine de ses
clés), les DEK emballées par mot de passe (`wrap_mode = 'password'`, ces
lignes-là ne bougent pas), la connexion des comptes (le sel de l'instance,
`server_auth_salt`, n'est scellé sous aucune clé, et le hachage d'une clé de
connexion n'en emploie aucune), les secrets JWT, le `DEVICE_TOKEN_SECRET`, les
jetons OAuth : autant de variables à part, sans lien.

## Ce qui se passe si on change les variables sans rien faire

Au boot suivant, chaque `openFor` échoue : plus aucune DEK serveur ni DEK
ouverte ne se déballe (tout le contenu ouvert devient illisible, le coffre des
comptes sans mot de passe aussi), plus aucune WDK (tous les espaces partagés),
le TOTP ne se vérifie plus, CloudSync refuse de démarrer (sa BMK ne se déballe
plus), les clés des boîtes, des domaines et du certificat du Serveur mail ne
s'ouvrent plus, l'Hébergement refuse de démarrer (la racine de ses clés ne se
déballe plus) et ses signalements ne se lisent plus, les codes de secours 2FA
ne passent plus, et les archives de sauvegarde existantes ne se restaurent plus
qu'avec les anciennes valeurs. Rien n'est détruit en base, mais rien ne se lit.

## La procédure

Un outil fait le travail : `npm run rotate:server-key`
(`scripts/rotate-server-key.ts`). Il lit les anciennes clés dans
l'environnement courant (`CRYPT_KEY_A/B`), les nouvelles dans `NEW_CRYPT_KEY_A`
/ `NEW_CRYPT_KEY_B`, ré-emballe chaque colonne scellée, du socle et des modules
installés, dans **une seule transaction**, et relit chaque blob sous la nouvelle clé avant de valider.
Dry-run par défaut : il compte, vérifie que tout s'ouvre sous l'ancienne clé,
et n'écrit rien. Il ne touche à rien de ce que la clé **dérive** : relire ce
tableau avant de commencer.

1. **Générer les nouvelles clés** (deux chaînes aléatoires, comme à
   l'installation : `openssl rand -hex 32` chacune). Les ranger là où vivent
   les actuelles, **sans effacer les anciennes** : voir l'étape 7.
2. **Sauvegarde de la base** avant tout (la feature Sauvegardes, ou un dump).
   Cette archive est scellée sous l'ancienne `BAK` : elle se restaure avec les
   anciennes clés, c'est normal.
3. **Arrêter le serveur.** Les ré-emballages ont lieu à l'écriture (première
   utilisation d'une DEK, création d'un espace, configuration de la 2FA) : un
   serveur vivant pourrait écrire sous l'ancienne clé pendant la conversion.
4. **Dry-run** avec l'environnement de production (voir « Lancer un script
   contre la base ») :
    ```bash
    NEW_CRYPT_KEY_A=… NEW_CRYPT_KEY_B=… npm run rotate:server-key
    ```
    Attendu : chaque ligne « à ré-emballer », zéro « ILLISIBLE ». Un blob
    illisible sous l'ancienne clé signifie que l'environnement courant n'est pas
    celui qui a écrit la base : on s'arrête là.
5. **Exécution** : la même commande avec `-- --yes`. Tout ou rien : une seule
   ligne qui ne se relit pas sous la nouvelle clé annule la transaction.
6. **Basculer l'environnement** (celui du conteneur, ou `.env`) sur les
   nouvelles valeurs, puis redémarrer. Vérifier : un login (avec 2FA si elle
   est active), le coffre d'un compte sans mot de passe, un espace partagé,
   la tuile CloudSync, un fichier et un signalement de l'Hébergement, et
   **une sauvegarde puis sa restauration à blanc**
   (`scripts/restore-backup.mjs`).
7. **Les archives d'avant** restent sous l'ancienne `BAK` pour toujours.
   Garder les anciennes clés, datées, à côté des nouvelles, tant qu'une de ces
   archives a de la valeur ; `restore-backup.mjs --env <ancien .env>` les lit.
   Les re-sceller sous la nouvelle clé (restaurer puis re-sauvegarder) est
   possible mais rarement utile : une archive vieillit, une clé se garde.

## Lancer un script contre la base

Sur une installation en conteneur, celui de l'app est arrêté (étape 3) et la
base n'est souvent joignable que sur le réseau Docker. Les scripts tournent
alors dans un conteneur **jetable** de la même image, avec le même
environnement et sur le même réseau, la commande seule changeant :

```bash
docker run --rm --env-file .env -e NEW_CRYPT_KEY_A=… -e NEW_CRYPT_KEY_B=… \
    --network <réseau de la base> <image de DevEye> \
    npm run rotate:server-key              # dry-run ; ajouter `-- --yes` pour exécuter
```

## Le format des blobs scellés

Au boot, le serveur vérifie que chaque blob scellé, du socle et des modules,
porte l'octet de version `0x02` (`src/Services/sealFormat.ts`) et **refuse de démarrer** sinon,
en nommant les colonnes concernées : il ne saurait pas les ouvrir, et l'échec
surgirait au premier déverrouillage. Une base dont des blobs sont à un autre
format se convertit par un script, pas par une migration de boot, parce qu'il
lui faut la clé serveur et une transaction annulable : `npm run
reseal:server-key` en dry-run (attendu : chaque ligne « à re-sceller » ou
« déjà au format 2 », zéro « illisible »), puis `npm run reseal:server-key --
--yes`. Une seule transaction, chaque blob relu avant validation, rejouable
sans risque. Base sauvegardée avant, serveur arrêté (il l'est déjà), même façon
de lancer que ci-dessus. Une installation neuve n'a rien à convertir.

## Quand la faire

Quand les clés ont fuité, ou changent de main. Pas de rotation périodique :
elle n'apporte rien tant que les clés sont sûres, et chaque rotation ajoute
une génération d'archives à garder lisible.

## Ce que ça n'est pas

Pas une rotation « à chaud » : il n'y a pas d'identifiant de clé sur les blobs
emballés, donc pas de période où deux clés seraient acceptées. Le serveur
arrêté et la transaction unique rendent cela inutile : la bascule dure le temps
d'un redémarrage.

Pas non plus une rotation des DEK ou des WDK : celles-ci ne changent jamais
(les changer voudrait dire re-chiffrer le contenu), et c'est le principe de
l'enveloppe. La clé serveur est la seule couche prévue pour tourner.

## Un module et sa clé

Un module qui scelle du matériel par `deps.keys.sealBytes` le range où il veut
(CloudSync : `sync_meta`). Il est scellé sous la sous-clé du module
(`module:<id>`) : le blob d'un module ne s'ouvre ni chez un autre ni comme une
clé de l'app. Le module déclare chaque colonne où il le range dans `sealed`, à
côté de `accountExport` dans son entrée serveur : la table, la colonne, celle
qui identifie une ligne, au besoin les lignes concernées (`match`), et le
contexte qu'il passe à `sealBytes`. L'étiquette, l'hôte la pose. Le serveur
refuse de démarrer sur une table que le module ne liste pas dans
`accountExport.tables`, ou sur un nom qui n'est pas un identifiant. Il n'y a
pas de découverte automatique : une colonne non déclarée deviendrait illisible
à la première rotation. Seuls les modules installés au moment de la rotation
sont ré-emballés : les tables d'un module désinstallé et laissées en place ne
se rouvriraient plus.

Un module qui dérive une clé par `keys.derive` pour chiffrer ou condenser
lui-même n'a rien à déclarer dans `sealed`, et la rotation ne re-chiffre rien
pour lui : il ajoute sa ligne au tableau des dérivations, avec ce qu'une
rotation lui fait.

## Une autre clé : la signature des mises à jour de l'agent

Sans rapport avec la clé serveur, mais elle se change aussi avec méthode. Sa
moitié privée est le secret `AGENT_UPDATE_SIGNING_KEY` du dépôt GitHub, qui
signe l'empreinte de chaque binaire publié (`agent-build.yml`, `deveye-sign`).
Sa moitié publique est `agent/update-signing.pub` : l'agent grave sa première
ligne à la compilation (`agent/build.rs`) et n'accepte de mise à jour que
signée par elle ; le serveur lit toutes ses lignes et refuse de garder ou de
pousser un binaire qu'aucune ne valide (`src/agent/signing.ts`).

Un agent ne connaît que la clé de sa propre compilation : la rotation passe
donc par une version de transition.

1. `cargo run --features signer --bin deveye-sign -- keygen` dans `agent/`.
2. Mettre la nouvelle clé publique en première ligne de
   `agent/update-signing.pub`, l'ancienne en seconde, sans toucher au secret :
   cette version, signée par l'ancienne clé, est acceptée par les agents en
   place et grave la nouvelle.
3. Une fois les agents passés à cette version, remplacer le secret par la
   nouvelle clé privée ; les versions suivantes sont signées par elle.
4. Retirer l'ancienne ligne du fichier quand plus aucun agent ne l'attend.

Une clé privée qui a fuité ne se rattrape pas ainsi : les agents en place font
confiance à quiconque la détient, y compris pour la version de transition.
Chaque machine se réinstalle alors à la main, depuis un binaire vérifié.
