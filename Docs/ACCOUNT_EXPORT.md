# L'export des données d'un compte

Profil → « Vos données » → « Exporter mes données » : tout ce que le compte
possède sur ce serveur, dans un `.zip` (portabilité et droit d'accès du RGPD).
La même carte porte la suppression du compte, dont la popup propose d'exporter
d'abord. Un compte chiffré par mot de passe reçoit deux fichiers : l'archive,
écrite par le serveur, et un fichier compagnon que son navigateur écrit
lui-même, pour ce que le serveur ne sait pas lire.

## Deux temps, rien sur disque

1. **`user.exportPreview`** (sans mot de passe) mesure les parties lourdes que
   les modules déclarent (`files`), pour que la popup dise ce que pèsera
   l'archive. Une partie `optional` (les fichiers CloudSync) peut être laissée
   de côté ; à 0 octet, le choix n'est même pas proposé.
2. **`user.exportPrepare({ proof, sessionKey, leaveOut })`** vérifie la preuve
   du mot de passe (sa clé de connexion ; même compteur d'essais que la
   suppression), refuse si un module qui exporte est en maintenance complète
   (l'archive le manquerait), puis **prête la DEK** du compte à cet export seul
   et rend un lien valable 5 minutes, à usage unique. Un compte au chiffrement
   par mot de passe joint `sessionKey`, la clé de session que sa fenêtre tire
   du mot de passe : c'est elle qui ouvre la DEK.
3. **`GET /api/account/export?token=`** (`src/Services/accountExport/route.ts`)
   écrit l'archive pendant qu'elle part. Rien ne passe par un fichier
   temporaire : ni le disque du serveur ni un proxy (`X-Accel-Buffering: no`)
   ne voient le clair.

Le lien ne vaut que **par le cookie de la session qui l'a demandé** : ni un
jeton porteur, ni une autre session du même compte. Il est consommé à la
première requête, même refusée. Pas de `HEAD` (il brûlerait le jeton sans rien
servir), pas de journal de requête (le jeton est dans l'URL). Un export à la
fois par compte, trois sur tout le serveur. Un navigateur qui ne lit plus rien
pendant 10 minutes arrête l'export ; un compte supprimé ou une session révoquée
aussi, entre deux fonctionnalités.

À la fin : l'audit `user.exportDone` (ou `user.exportAborted`) et un e-mail au
compte, « vos données ont été exportées » : l'archive porte ce que le mot de
passe protège, son titulaire doit savoir qu'elle existe.

La clé prêtée est décrite dans [SECURITY_MODEL.md](./SECURITY_MODEL.md#la-dek-prêtée-à-une-exportation).

## L'archive

```
Compte/compte.json          profil, réglages, numéro de téléphone, sessions, navigateurs de confiance, connexions, espaces dont il n'est que membre
Compte/avatar.<ext>
Compte/journal.json         son journal d'activité
Compte/retours.json         ses retours envoyés
Compte/<Feature>/           ce qu'un module garde par compte (scope: 'account')
Espaces/<Nom>/espace.json   réglages, rôles, membres, canaux (sans adresse), domaines
Espaces/<Nom>/logo.<ext>
Espaces/<Nom>/<Feature>/    preferences.json, puis les tables et fichiers du module
LISEZMOI.txt                pour qui l'ouvre sans connaître DevEye
export.json                 le même rapport, pour un programme
```

JSON en UTF-8, dates ISO 8601, une longue table en tableau écrit ligne à ligne.
Le courrier hébergé est en `.eml`, les fichiers (CloudSync, sauvegardes
« sur le serveur », images) tels quels, relus du magasin d'objets de l'hôte, son
disque ou son bucket S3 (`deps.objects`). **Tout est en clair**, étage de session compris : le
titulaire a donné son mot de passe pour ça, et la popup le prévient. Deux
exceptions, que le serveur ne sait pas ouvrir : un partage CloudSync chiffré de
bout en bout ne laisse dans l'archive qu'un `LISEZMOI.txt` à la place de ses
fichiers, et ce que le navigateur scelle sous une clé que le serveur ne garde
pas (l'étage navigateur d'un compte chiffré par mot de passe, une
fonctionnalité d'un espace partagé chiffrée de bout en bout) y est laissé
vide, puis écrit dans le fichier compagnon.

## Le fichier compagnon

L'étage navigateur ([SECURITY_MODEL.md](./SECURITY_MODEL.md#létage-navigateur))
tient ce que le navigateur scelle lui-même : le coffre de mots de passe, les
notes privées, les projets confidentiels et les signatures gardées de l'atelier
PDF. Une table peut n'y avoir que certaines de ses lignes : dans `notes.json`,
une note ordinaire est écrite par le serveur, et seule une note privée a son
contenu laissé vide ; de même pour les six fichiers de Projets, où seules les
lignes d'un projet confidentiel sont laissées au navigateur.

- Là où le serveur garde la clé (un espace partagé, un compte sans chiffrement
  par mot de passe), il ouvre ces cellules comme les autres : tout est dans
  l'archive, et il n'y a pas de second fichier.
- Pour un compte chiffré par mot de passe, il ne le peut pas. La cellule est
  écrite `null` dans l'archive, comptée (`browserOnly` dans `export.json`, une
  ligne dans `LISEZMOI.txt`), et le navigateur prend le relais : il demande ces
  cellules (`clientKeys.export`), les ouvre avec les clés tirées du mot de
  passe qui vient d'être saisi, et enregistre
  `deveye-<pseudo>-<jour>-navigateur.json` à côté de l'archive
  (`client/src/Features/Profile/exportCompanion.ts`). Le serveur ne voit jamais
  ce fichier.
- Une fonctionnalité d'un espace partagé passée de bout en bout
  ([SECURITY_MODEL.md](./SECURITY_MODEL.md#les-clés-des-membres)) n'est sous
  aucune clé que le serveur garde. Ses cellules sont écrites `null` dans
  l'archive du propriétaire de l'espace, et son navigateur les demande à leur
  tour (`memberKeys.export`) : une page par fonctionnalité scellée d'un espace
  qu'il possède, avec ses exemplaires de la clé, toutes générations comprises.
  Il les ouvre avec la paire de clés de son compte, puis les cellules, et les
  range dans le même fichier, sous le dossier de cet espace. Le chemin est
  celui de l'archive : les deux le tirent de `ownedWorkspaces`
  (`src/Services/accountExport/folders.ts`), qui départage deux espaces du
  même nom.
- Le propriétaire peut ne pas détenir cette clé : son compte n'est pas chiffré
  par mot de passe, il l'attend encore, ou il a remplacé sa paire et aucun
  détenteur ne l'a resservi. Ces cellules ne sortent alors nulle part.
  L'archive les compte parmi les illisibles (`unreadable`), pas parmi celles
  qu'elle laisse au navigateur, et le fichier compagnon, s'il est écrit, les
  ajoute à `illisibles`.

```
{
  "format": "deveye-account-export-companion/1",
  "generatedAt": "2026-11-26T21:17:02.000Z",
  "aLire": "…",
  "fichiers": {
    "Espaces/<Nom>/Mots de passe/mots-de-passe.json": [
      { "id": 12, "content": { "service": "…", "password": "…" } }
    ]
  },
  "illisibles": 0
}
```

Chaque entrée de `fichiers` porte le chemin d'un fichier de l'archive, et les
lignes de ce fichier dont une valeur y est vide : la clé de la ligne, puis la
valeur ouverte. `illisibles` compte ce que le navigateur n'a pas su ouvrir : une
clé perdue avec un mot de passe oublié, une clé abandonnée, ou celle d'un
espace partagé que ce compte ne détient pas. Si l'écriture échoue, la popup le
dit et l'archive reste valable pour tout le reste.

Portée : l'espace personnel et les espaces partagés que le compte **possède**.
Ceux dont il n'est que membre sont nommés dans `compte.json`, pas exportés :
leurs données sont à leur propriétaire. Le fichier compagnon suit la même
règle : un membre qui détient la clé d'un coffre partagé ne le reçoit pas dans
son export, `memberKeys.export` ne lui rend rien.

Une fonctionnalité qui échoue est notée dans le rapport et les autres
continuent ; une cellule qu'aucune clé n'ouvre est laissée vide et comptée, à
part de celles qui attendent le fichier compagnon.
Seuls une erreur d'écriture, un téléchargement interrompu ou une clé retirée
arrêtent tout.

## Ce qui ne sort jamais

Ce qui ouvre un service ou protège le compte : hachés de mot de passe, secret
2FA et codes de secours, clés enveloppées, jetons de session et d'appareil,
identifiants d'intégration (clés d'API, mots de passe d'un service tiers, clés
DKIM), jetons de page publique et de domaine, adresses secrètes (webhook,
calendrier privé). Ni ce qui se reconstruit (un cache, un historique importé),
ni un corpus commun à tous les comptes (CVE, taux de change). Chaque exclusion
porte sa raison, lue par le titulaire dans `LISEZMOI.txt`.

## Chaque table a un sort

- Les tables du cœur : `CORE_EXPORT_TABLES` (`src/Services/accountExport/coverage.ts`),
  écrites par l'hôte (`run.ts`) ou tues avec leur raison.
- Celles d'un module : `server.accountExport.tables`, la déclaration du module
  (le contrat est dans `src/sdk/accountExport.ts` de `@deveye/types` ; le guide
  du développeur tiers est
  [`docs/13-account-export.md`](https://github.com/Gerem66/DevEye-Feature-Template/blob/main/docs/13-account-export.md)
  du template).
  Écrite par l'hôte (`where`, clé de pagination, colonnes `sealed`, `json`,
  `dates`, `omit`), par les crochets du module (`'custom'`), ou tue
  (`{ skip: raison }`). Une colonne de l'étage navigateur se liste dans
  `sealed` comme une autre, et se déclare en plus dans
  `server.clientTier.cells` : c'est ce qui dit à l'hôte sous quel nom l'ouvrir,
  ou la confier au navigateur.

**Au boot**, après les migrations, `assertExportCoverage` confronte les
déclarations au schéma réel. Une table ou une colonne inconnue, une table
déclarée deux fois, une colonne `*_enc` ni ouverte ni tue, une colonne à allure
de secret (`secret`, `token`, `passw`, `_hash`, `private_key`, `credential`,
`wrapped`) ni tue ni gardée par `keep` : le serveur ne démarre pas. Une table
**sans sort** ne fait qu'avertir au journal : ce peut être celle d'un module
désinstallé sans son `uninstall.sql`. Le smoke de la CI (`npm run ci:smoke`),
sur une base neuve, la refuse : une migration qui crée une table sans lui
donner de sort ne passe pas.

Seule exception, `DORMANT_MODULE_TABLES` : les tables que des migrations du
socle créent pour un module hors de ce dépôt (les `sync_*` de CloudSync). Elles
existent sur toute base ; le module installé déclare leur sort, absent (la CI
publique), elles dorment vides et ne comptent pas.

`npx tsx scripts/export-coverage.ts` fait le même relevé contre la base du
`.env` (ou `DB_DATABASE`).

## Ajouter une table

Dans la même livraison que sa migration : son sort dans la déclaration du
module (ou dans `CORE_EXPORT_TABLES` pour une table du cœur). En cas de doute,
la règle : ce que le compte a créé sort ; ce qui ouvre un accès ne sort pas.
