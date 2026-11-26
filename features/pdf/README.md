# PDF

Fusionner, trier, faire pivoter, signer, annoter, remplir, caviarder et
protéger des PDF, sans les confier à un site inconnu : tout se fait dans le
navigateur, les fichiers ne montent pas, et rien ne coûte au serveur, donc
aucun quota. pdf.js affiche les pages, lit le texte et les champs ; pdf-lib (le
fork maintenu de Cantoo) assemble le document dans un worker ; le résultat se
télécharge depuis une adresse `blob:`. Le serveur ne garde que les signatures
du compte, que le navigateur a scellées. Ce que le navigateur ne sait pas faire, reconnaître le texte d'un
scan (ocrmypdf), est confié au Convertisseur, qui a l'outil et les quotas.

## La carte

| Où                                       | Quoi                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `src/contracts/signatures.ts`            | La forme d'une signature gardée, son plafond de taille et de nombre                                    |
| `src/contracts/prefs.ts`                 | Les réglages du compte : trois encres personnalisées, signature et paraphe choisis, taille des aperçus |
| `src/server/handlers.ts`                 | Les commandes `pdf.*` du compte : signatures (lister, garder, retirer), réglages (lire, écrire)        |
| `src/server/repo.ts`                     | La table `ft_pdf_signatures`                                                                           |
| `src/server/accountExport.ts`            | L'export du compte                                                                                     |
| `src/server/e2e.ts`                      | Le scénario « Signature gardée » de la page Tests et débogage                                          |
| `src/client/Pdf.tsx`                     | L'accueil : le dépôt, les gestes, puis l'atelier                                                       |
| `src/client/PdfWorkshop.tsx`             | L'atelier : en-tête, onglets, bandeau d'export, dialogues                                              |
| `model.ts`                               | Le plan des pages (fichiers, images, pages blanches), ses opérations, calcul pur                       |
| `usePdfWorkshop.ts`                      | L'état : plan, éléments posés, champs, finitions, sélection, annuler et rétablir                       |
| `elements.ts`                            | Ce qu'on pose sur une page (signature, texte, coche, image, surlignage, trait, caviardage)             |
| `geometry.ts`                            | Du cadre affiché au repère du fichier, rotation et origine de la boîte comprises                       |
| `build.ts`, `build.worker`               | L'assemblage par pdf-lib : pages, formulaire, éléments, finitions, mot de passe                        |
| `buildRunner.ts`                         | Un assemblage dans son worker, hors de tout composant : réduit, il va au bout même atelier quitté      |
| `finishing.ts`                           | Numéros de page, filigrane, propriétés, mot de passe                                                   |
| `fields.ts`, `text.ts`                   | Les champs d'un formulaire et le texte d'une page, lus dans ce que pdf.js livre                        |
| `documents.ts`                           | Les fichiers ouverts, hors de React : octets, document pdf.js, images posées                           |
| `pdfjs.ts`, `thumbnails.ts`, `raster.ts` | pdf.js chargé à la demande, les vignettes en file, la page caviardée en image                          |
| `savedSignatures.ts`, `prefs.ts`         | Les signatures gardées sur le compte, avec leur image en base64 ; les réglages du compte               |
| `signatureCells.ts`                      | Sceller une signature avant de la garder, la rouvrir et en contrôler la forme                          |
| `InkPicker.tsx`, `SignatureLibrary.tsx`  | Les encres (quatre du document, trois du compte) et les signatures gardées, à choisir                  |
| `*Tab.tsx`, `Stage.tsx`                  | Les cinq onglets : Pages, Signer et annoter, Formulaire, Finitions, puis Texte                         |

## Les invariants

- **Rien ne quitte le poste.** Ce que l'atelier assemble, dessine ou lit se fait
  dans le navigateur ; le serveur ne voit un document que si l'on demande la
  reconnaissance du texte d'un scan, et c'est alors le Convertisseur qui le
  reçoit (`handFileTo('convert', …)`, cible `pdf-ocr`), comme toute conversion.
  Dans l'autre sens, un PDF déposé dans le Convertisseur arrive ici par
  `useHandedFile('pdf', …)` et ouvre l'atelier.
- **Le document produit est toujours neuf.** Les pages sont copiées dans un PDF
  vierge (pdf-lib ne sait pas réordonner les pages d'un fichier ouvert) ; un
  fichier protégé en sort libre, et seul le mot de passe des finitions le
  referme. `copyPages` laisse le formulaire derrière : `build.ts` copie le
  dictionnaire du formulaire avec le même copieur que les pages, pour que les
  champs d'un seul fichier restent remplissables ; venus de plusieurs fichiers,
  ils sont figés, deux formulaires ne se fondant pas en un.
- **Ce qu'on pose se place dans le cadre affiché**, origine en haut à gauche de
  la page tournée comme à l'écran ; `geometry.ts` le ramène dans le repère du
  fichier comme pdf.js, rotation et origine de la boîte comprises. Un élément
  « sur toutes les pages » se reproduit à la même distance des bords les plus
  proches, pour qu'un paraphe reste dans son coin sur une page paysage.
- **Un caviardage efface pour de bon.** La page devient une image (150 points
  par pouce), rectangles noirs peints dedans : un rectangle posé par-dessus
  laisserait le texte lisible dessous. Ce qui est posé sur cette page se
  redessine par-dessus l'image, et son texte d'origine ne se copie plus.
- **La signature est visuelle.** Un tracé, un nom en police manuscrite ou une
  image posée sur la page, comme la plupart des éditeurs gratuits ; aucun
  certificat, aucune signature cryptographique.
- **Les polices que l'atelier écrit** sont celles qu'il montre : Liberation Sans
  (celle que pdf.js embarque pour les PDF sans police) pour les textes, numéros
  et filigranes, Caveat pour une signature écrite. Helvetica, sans l'Unicode,
  n'intervient que si elles manquent.
- **Une signature gardée sur le compte** est une cellule de l'étage
  navigateur : le navigateur la scelle sous les clés du compte, le serveur la
  range sans voir ni le tracé ni l'image, et n'en compte que six au plus. Une
  signature dit qui l'on est. Le serveur ne juge plus sa forme : c'est le
  navigateur qui la contrôle avant de sceller et après avoir rouvert
  (`signatureCells.ts`). L'atelier s'ouvre sans rien demander : un onglet qui
  n'a pas ses clés voit sa bibliothèque verrouillée, et le mot de passe n'est
  demandé qu'à « Déverrouiller » ou au moment de garder une signature neuve.
  Les commandes sont en `scope: 'account'` : le rôle dans un espace
  partagé ne décide pas. La dernière signature et le dernier paraphe choisis,
  et les trois encres personnalisées, sont des réglages du compte (`pdf.prefs`,
  dans le magasin de l'espace personnel), relus sur chaque appareil.

## L'exploitation

Aucune variable, aucun outil. Les fichiers de pdf.js (polices standard, tables
CMap, décodeurs d'images) sont servis par l'app sous `/assets/pdfjs-<version>/`,
émis au build du client par `client/vite/plugins/pdfjsAssets.ts`. La reconnaissance de texte
dépend d'un outil du Convertisseur (ocrmypdf), qui dit lui-même ce qui lui
manque.

## Tests

```bash
npm run test:features
```

Les calculs purs (`model`, `geometry`, `text`, `fields`, `finishing`,
`elements`) et l'assemblage (`build`, sur des PDF fabriqués par pdf-lib)
tournent sous Node ; les handlers des signatures contre le dépôt en mémoire.
