# Notes, les pense-bêtes de l'espace

Des notes à blocs (paragraphes, cases à cocher, listes, titres, filets)
rangées dans des dossiers, par espace ; une archive à deux temps ; et, pour
l'espace personnel, des notes **privées** chiffrées par le navigateur de leur
auteur, que le serveur range sans les lire. Ce document dit _pourquoi_ ; le
code dit comment.

Documents voisins : [Docs/SECURITY_MODEL.md](../../Docs/SECURITY_MODEL.md) (les deux
étages, section « Notes privées »), [Docs/SHARING.md](../../Docs/SHARING.md) (le
mécanisme de projection), [Docs/PERMISSIONS.md](../../Docs/PERMISSIONS.md) (les
restrictions par élément), [Docs/SETTINGS.md](../../Docs/SETTINGS.md) (la coquille de
réglages), [Docs/LIVE.md](../../Docs/LIVE.md).

---

## 1. Le module

Notes est un module in-repo sur le SDK des features
([Docs/FEATURE_SDK.md](../../Docs/FEATURE_SDK.md)), dans `features/notes/` :

- `src/manifest.ts` : le descripteur du registre (`featureDescriptor('notes')`,
  dont `shareTier: 'perItem'`), la catégorie `daily`, les deux clés de
  ressources (`notes.count`, `notes.list`) que le sujet `notes` ravive, et les
  commandes. Pas de capacité native, pas d'onglet de réglages propre ;
- `src/contracts/{domain,commands}.ts` : les schémas zod (blocs, note,
  résumé, dossier), ce que le serveur et le navigateur calculent du même
  contenu (`digestNote`), et les quatorze commandes sous le seul préfixe
  `notes.` ;
- `src/server/` :
    - `repo.ts` : les deux tables, `notes` et `note_folders`, derrière un seul
      dépôt sur `SdkQueryable` ;
    - `_shared.ts` : le choix du codec (`bodyCipher`), les gardes, les DTO ;
    - `handlers.ts` : les quatorze commandes ;
    - `index.ts` : l'entrée serveur (le dépôt, les handlers, l'entrée `items`
      du partage, le déplacement, la copie, l'export du compte, le scénario de
      bout en bout) ;
    - `copy.ts` : l'arbre d'une note (`notesTree`, la ligne et son corps pour
      seul blob), que le déplacement rescelle et que la copie emporte ;
      `move.ts` : le changement d'espace (le corps est rescellé, le classement
      ne suit pas, un dossier appartenant à l'espace quitté) ;
    - `accountExport.ts` : ce que l'export du compte écrit des notes et des
      dossiers ([Docs/ACCOUNT_EXPORT.md](../../Docs/ACCOUNT_EXPORT.md)) ;
    - `e2e.ts` : les scénarios que la page Tests et débogage rejoue (créer,
      modifier, archiver puis supprimer une note d'essai, sans résidu ; et une
      note privée scellée par l'appareil, relue, copiée ici puis dans un
      espace partagé) ;
    - `handlers.test.ts`, `accountExport.test.ts` : les tests ;
- `src/client/` : la vue (`Notes.tsx`), ce que le navigateur ouvre et scelle
  des notes privées (`cells.ts`), la grille et les cartes (`NoteGrid.tsx`,
  `NoteCard.tsx`), l'éditeur à blocs (`NoteEditor.tsx`, `BlockEditor.tsx`,
  `BlockText.tsx`, et ses primitives pures `blockOps.ts`, `selection.ts`,
  `markdown.ts`), les couleurs (`noteColors.ts`, par jetons du thème),
  l'export PDF dans le navigateur (`exportPdf.ts` : le contenu déchiffré ne
  quitte pas la page), l'archive (`ArchivePopup.tsx`), les dialogues
  (`FolderNamePopup.tsx`, `ConfirmPopup.tsx`), la carte d'accueil
  (`NotesWidget.tsx`), les appels typés (`api.ts`) et l'entrée (`index.tsx` :
  `cacheDurationMinutes: 0`, la vue tenant des titres déchiffrés, et
  `holdSecrecy`, pour qu'une note privée ne redemande pas le mot de passe au
  milieu d'une saisie) ;
- `deveye-feature.json` : l'allowlist des deux tables, nées dans le socle et
  jamais déplacées, dispensées du préfixe `ft_notes_`.

Pas de service de fond, pas de migration propre, pas d'onglet de réglages :
ce qu'une note règle (où elle est visible, ce qu'en voit chaque rôle) vient de
la coquille commune, montée dans son éditeur.

## 2. Les deux étages, choisis par note

Le corps d'une note (titre et blocs) est un blob chiffré ; `folder_id`,
`sort_order`, `is_private`, `archived_at` et les dates restent des colonnes
claires, pour lister, grouper et classer sans rien déchiffrer.

- une note **ordinaire** vit à l'étage **ouvert** : la clé de l'espace, que le
  serveur sait relire seul. La feature s'ouvre sans invite ;
- une note **privée** (`is_private = 1`) a son corps à l'**étage navigateur** :
  une cellule que le navigateur scelle sous les clés du compte, et que le
  serveur range sans l'ouvrir. La même colonne `content` porte donc deux
  étages, que la déclaration `clientTier` du module départage
  (`where: 'is_private = 1'`). Le serveur ne rend la cellule que session
  déverrouillée ; le navigateur l'ouvre et en tire le titre, l'aperçu et le
  compte des cases (`cells.ts`, `digestNote`). Un onglet sans ses clés montre
  la note **masquée**, et ses écritures répondent `locked` à une session
  verrouillée ;
- une note privée d'avant cet étage y passe seule : au démarrage du serveur
  pour un compte sans chiffrement par mot de passe, par le navigateur du compte
  sinon, à son premier déverrouillage. D'ici là, la liste la dit en attente.

Le drapeau n'existe que dans l'**espace personnel** : dans un espace partagé,
tout est sous une clé que tous ses membres reçoivent, et une note « privée » y
serait lisible par tous. Le serveur refuse (`validation`), l'éditeur ne propose pas le
bouton. Le détail dans [Docs/SECURITY_MODEL.md](../../Docs/SECURITY_MODEL.md).

## 3. Le partage inter-espaces

Le registre dit `shareTier: 'perItem'` et le module tient l'engagement
([Docs/SHARING.md](../../Docs/SHARING.md) §2) : l'entrée `items` de son serveur (domicile,
intitulé, `shareable`), `ctx.sharing.scope()` dans ses listages, et
`ctx.items.restrictions()` / `ctx.items.assert()` sur ce qu'ils rendent.

### Ce qui se projette

Une note **ordinaire**, vers un espace dont l'appelant est membre. Elle garde
son **domicile** : la ligne reste dans l'espace d'origine, chiffrée sous sa
clé ouverte, et la fenêtre la lit avec le codec de cet espace-là, choisi
**ligne à ligne** dans `notes.list` et `notes.get` (`bodyCipher`). Rien n'est
re-chiffré.

Depuis la fenêtre, la note se lit, s'**édite**, s'**archive** et se
**restaure** : chaque écriture vise la ligne chez elle
(`existing.workspace_id`), sous son codec (`scope.cipherFor`). Le client la
signale par la pastille « partagée » (`foreign: true` sur le DTO), la même
qu'Uptime.

Elle n'a **ni dossier ni rang ici** : le DTO porte `folderId: null`, elle se
range à la racine, après les notes locales, et son dossier chez elle n'est pas
touché par une édition depuis la fenêtre (le handler conserve
`existing.folder_id`). Une note projetée n'a pas d'ordre propre à chaque
espace : cela demanderait une colonne par projection, ce qu'un réglage
d'affichage ne vaut pas.

### Ce qui reste au domicile

| Depuis la fenêtre                          | Domicile seulement          |
| ------------------------------------------ | --------------------------- |
| lire, éditer le corps, archiver, restaurer | **classer** (dossier, rang) |
|                                            | **passer en privé**         |
|                                            | **détruire**                |

Le critère est celui de Docs/SHARING.md : un geste reste au domicile quand il
référence d'autres objets de l'espace d'origine ou en changerait la clé.

- **classer** : un dossier d'ici n'existe pas chez elle. `notes.edit` avec un
  `folderId` non nul et `notes.reorder` avec son identifiant répondent
  `validation` ; le client ne propose ni le menu « Déplacer vers » ni le
  glisser sur une note projetée, et l'exclut de l'ordre qu'il envoie ;
- **passer en privé** : elle serait chiffrée par le mot de passe d'un membre
  d'ici, donc illisible chez elle et dans toutes ses autres fenêtres.
  `validation`, et le bouton n'est pas affiché ;
- **détruire** : `notes.delete` répond `forbidden` depuis une fenêtre, avec la
  marche à suivre (retirer la projection depuis l'onglet Partage, ou supprimer
  depuis l'espace d'origine). L'archive n'offre pas le geste sur une note
  projetée. Chez elle, la suppression appelle `ctx.items.forget` : projections
  et restrictions partent avec la ligne.

### Une note privée n'est jamais projetable

C'est une impossibilité mécanique, pas une prudence : son corps est chiffré
par le navigateur de son auteur, sous des clés qu'aucun autre espace ne
détient. Elle se **copie**, en revanche : le navigateur la rouvre et la
rescelle en route, et elle arrive ordinaire dans un espace partagé
([Docs/SHARING.md](../../Docs/SHARING.md), « Un élément chiffré par le
navigateur »).
L'invariant est tenu aux deux portes :

- **à l'entrée**, `items.shareable` répond `false` pour `is_private = 1` et
  `share.set` refuse en le disant. Côté client, l'éditeur monte le bouton
  commun avec `shareable: !stored.private` : l'onglet Partage n'est pas proposé
  sur une note privée, plutôt qu'ouvert sur un refus. Les permissions par
  élément, elles, restent réglables ;
- **à la bascule**, quand une note ordinaire déjà projetée **devient privée**
  chez elle (`notes.edit` avec `private: true` sur une note qui ne l'était
  pas), le handler appelle `ctx.items.forget` : ses projections partent, et
  ses restrictions par élément avec. C'est exactement juste : une note privée
  n'existe que dans un espace personnel, où aucune restriction de rôle n'a de
  sens. Ses fenêtres la perdent aussitôt (le hub rejoue le sujet `notes` dans
  les espaces reliés) ; si elle redevient ordinaire, elle repart de zéro,
  sans projection à rallumer.

`listVisible` et `findVisible` n'ont donc rien à filtrer : une projection ne
vise jamais une note privée.

### Les restrictions par élément

La coquille propose l'onglet Permissions sur une note d'un espace partagé, et
les listages font respecter ce qu'il règle : une note masquée pour ce rôle
(`none`) **disparaît** de `notes.list` et de `notes.count` plutôt que d'y
figurer grisée ; en lecture seule (`read`), elle se lit mais `notes.edit`,
`notes.archive`, `notes.restore` et `notes.delete` répondent `forbidden`
(`ctx.items.assert(id, 'write')`), et le classement l'ignore comme un
identifiant étranger.

### Les compteurs et la diffusion

`notes.count` compte les **mêmes lignes** que la liste : les actives visibles,
projetées comprises, restrictions déduites, sur les métadonnées claires (aucune
DEK, aucun verrou, les privées comme les autres). Une carte qui compte autre
chose que la liste qu'elle ouvre se lit comme un bug.

Le sujet `notes`, battu après chaque écriture, est rejoué par le hub dans les
espaces reliés par une projection ([Docs/SHARING.md](../../Docs/SHARING.md) §8) : une note
éditée depuis sa fenêtre rafraîchit son domicile, et inversement.

## 4. Déplacer et copier

Les deux gestes de la coquille ([Docs/SHARING.md](../../Docs/SHARING.md) §9 et §10)
s'appuient sur le même arbre, `notesTree` dans `copy.ts` : une note est une
ligne dont `content` est le seul blob scellé. Le déplacement rescelle ce blob
sous l'étage ouvert du nouvel espace et pose `folder_id` à `NULL`, un dossier
n'ayant de sens que dans l'espace qu'il quitte ; la copie emporte la ligne
sous la clé de la destination. Toute nouvelle colonne chiffrée doit entrer
dans `sealed` de cet arbre : rien ne peut détecter un blob oublié, qui
deviendrait illisible au premier déplacement.

## 5. Quotas et notifications

Notes ne déclare aucun quota (`manifest.quotas` absent) : le nombre de notes,
de dossiers et d'archives n'est borné par aucune offre, avec ou sans module de
facturation. La feature ne notifie pas (`notifies: false` au registre) : pas
d'onglet Notifications.

## 6. Les tests

```bash
npm run test:features
```

`src/server/handlers.test.ts`, sur le harnais du SDK (`@deveye/types/sdk/testing`)
et un dépôt en mémoire qui reproduit `item_shares` (`projections`) : le masque
et le verrou, la règle des espaces, l'archive à deux temps, le rangement des
dossiers, les restrictions par élément, le partage (listage d'une projection,
écriture chez elle, refus depuis la fenêtre, oubli des projections d'une note
qui devient privée) et l'entrée `items` (`homeOf`, `labelOf`, `shareable`).
`src/server/accountExport.test.ts` vérifie que chaque table du module a un sort
dans l'export du compte. `src/client/cells.test.ts` couvre ce que le navigateur
ouvre, scelle et masque, et `src/client/Notes.test.tsx` l'écran (une note
privée ouverte, masquée puis révélée, enregistrée scellée).
