import { z } from 'zod';
import {
    PROJECT_VERSION_MAX_LENGTH,
    projectDraftSchema,
    projectSchema,
    projectSummarySchema,
    projectVersionSourceSchema
} from './project';
import { projectStatusSchema } from '@deveye/types';
import {
    PROJECT_COLUMN_NAME_MAX_LENGTH,
    PROJECT_MAX_COLUMNS,
    projectCardDraftSchema,
    projectCardSchema,
    projectColumnSchema
} from './board';
import { sealedLineSchema, sealedProjectSchema } from './cells';
import {
    sealedCardDraftSchema,
    sealedColumnDraftSchema,
    sealedEventsSchema,
    sealedMilestoneDraftSchema,
    sealedProjectDraftSchema
} from './stored';
import { PROJECT_MESSAGE_MAX_LENGTH, PROJECT_MESSAGE_PAGE_SIZE, projectMessageSchema } from './chat';
import { projectCardDepSchema, projectMilestoneDraftSchema, projectMilestoneSchema } from './plan';
import { PROJECT_EVENT_PAGE_SIZE, projectEventSchema } from './history';
import { myTaskSchema, projectLinkCountsSchema, projectLinkLabelSchema } from './link';
import {
    DASHBOARD_KPI_SQL_MAX_LENGTH,
    DASHBOARD_MAX_KPIS,
    DASHBOARD_TILE_KEY_MAX_LENGTH,
    dashboardArrangementSchema,
    dashboardKpiDraftSchema,
    dashboardMeasureSchema,
    dashboardTileSchema
} from './dashboard';
import { projectPublicationBlockSchema, projectPublicationDraftSchema, projectPublicationSchema } from './publication';

/**
 * Commandes des projets. L'espace visé n'apparaît dans aucune entrée : il voyage sur
 * l'enveloppe WS et le dispatcheur le résout, appartenance vérifiée, avant le
 * handler.
 */

const projectId = z.number().int().positive();

/**
 * Le portefeuille : les projets actifs visibles d'ici avec leurs compteurs, ceux de
 * l'espace puis ceux qu'un autre espace y projette (`foreign`, lus sous le codec de
 * leur domicile). Jamais verrouillée : un projet `guarded` dont le corps ne se lit
 * pas revient `masked` plutôt qu'absent, la liste doit dire ce qui existe.
 * `archived: true` bascule sur l'ensemble disjoint des projets archivés.
 */
export const projectList = {
    command: 'projects.list' as const,
    input: z.object({ archived: z.boolean().optional() }),
    output: z.object({ projects: z.array(projectSummarySchema) })
};

/**
 * Compte les projets actifs visibles d'ici, les mêmes lignes que la liste. Aucune
 * ligne n'est déchiffrée : la tuile d'accueil affiche un nombre même verrouillée.
 */
export const projectCount = {
    command: 'projects.count' as const,
    input: z.object({}),
    output: z.object({ count: z.number().int().nonnegative() })
};

/**
 * Un projet en entier. Sur un projet `guarded` verrouillé, le serveur répond
 * `locked` et le client ouvre l'invite habituelle avant de rejouer l'appel.
 */
export const projectGet = {
    command: 'projects.get' as const,
    input: z.object({ projectId }),
    output: z.object({ project: projectSchema })
};

/**
 * Les faits qu'un geste inscrit dans l'histoire d'un projet confidentiel,
 * scellés par le navigateur. Sans objet sur un projet ouvert, dont le serveur
 * écrit l'histoire lui-même.
 */
const events = sealedEventsSchema.optional();

/**
 * Crée un projet. `securityTier` est figé à la création. Un projet confidentiel
 * arrive scellé par le navigateur, avec les colonnes de départ de son tableau,
 * que le serveur ne saurait pas nommer.
 */
export const projectAdd = {
    command: 'projects.add' as const,
    input: z.discriminatedUnion('securityTier', [
        z.object({ securityTier: z.literal('open'), project: projectDraftSchema }),
        z.object({
            securityTier: z.literal('guarded'),
            project: sealedProjectDraftSchema,
            columns: z.array(sealedColumnDraftSchema).min(1).max(PROJECT_MAX_COLUMNS),
            events
        })
    ]),
    output: z.object({ project: projectSchema })
};

/**
 * Modifie le profil d'un projet. Ne touche ni au palier ni à la source de version,
 * deux bascules à effets de bord qui ont leurs propres commandes.
 */
export const projectUpdate = {
    command: 'projects.update' as const,
    input: z.object({ projectId, project: z.union([sealedProjectDraftSchema, projectDraftSchema]), events }),
    output: z.object({ project: projectSchema })
};

/**
 * Pose la version affichée, et d'où elle vient. `github_release` exige un dépôt lié
 * et un projet `open` ; `version` est alors ignorée et recalculée par le service de
 * fond. Suivre les releases référence un dépôt de l'espace d'origine : refusé
 * (`validation`) sur un projet projeté, cela se règle chez lui.
 */
export const projectSetVersion = {
    command: 'projects.setVersion' as const,
    input: z.object({
        projectId,
        source: projectVersionSourceSchema,
        version: z.string().max(PROJECT_VERSION_MAX_LENGTH),
        /** Projet confidentiel : son profil rescellé avec la version neuve, `version` ne servant alors pas. */
        sealed: sealedProjectSchema.optional(),
        events
    }),
    output: z.object({ project: projectSchema })
};

export const projectSetStatus = {
    command: 'projects.setStatus' as const,
    input: z.object({ projectId, status: projectStatusSchema, events }),
    output: z.object({ project: projectSchema })
};

/**
 * Archive un projet : il quitte le portefeuille sans que rien ne soit détruit. C'est
 * ce que « supprimer » fait dans l'interface, il n'existe volontairement aucune
 * commande de suppression dans ce module.
 */
export const projectArchive = {
    command: 'projects.archive' as const,
    input: z.object({ projectId, events }),
    output: z.object({ projectId })
};

export const projectRestore = {
    command: 'projects.restore' as const,
    input: z.object({ projectId, events }),
    output: z.object({ projectId })
};

/**
 * Ordonne le portefeuille : `projectIds` en est le contenu complet, dans son ordre
 * final. Ne touche jamais au corps chiffré, donc fonctionne sur des projets masqués.
 * Les projets d'ici seulement : un identifiant projeté est refusé (`validation`)
 * plutôt qu'ignoré, un projet que le rôle ne peut pas écrire est laissé de côté.
 */
export const projectReorder = {
    command: 'projects.reorder' as const,
    input: z.object({ projectIds: z.array(projectId).min(1) }),
    output: z.object({ projectIds: z.array(projectId) })
};

// ------------------------------------------------------------------ tableau

const columnId = z.number().int().positive();
const cardId = z.number().int().positive();

/**
 * Ce qu'on pose sur une colonne : son `name` pour un projet ouvert, la cellule
 * qui le porte (`sealed`) pour un projet confidentiel. L'un des deux, selon le
 * projet : le serveur refuse l'autre.
 */
const columnDraft = {
    name: z.string().min(1).max(PROJECT_COLUMN_NAME_MAX_LENGTH).optional(),
    sealed: sealedLineSchema.optional(),
    countsAsDone: z.boolean(),
    wipLimit: z.number().int().positive().nullable()
};

/**
 * Le tableau complet d'un projet, colonnes et cartes vivantes, en un aller-retour :
 * le client ne tient aucun cache normalisé, il re-sollicite. Exige une session
 * déverrouillée sur un projet confidentiel. `archived: true` renvoie à la place les
 * cartes archivées sans les colonnes, l'ensemble disjoint que lit l'historique.
 */
export const projectBoard = {
    command: 'projects.board' as const,
    input: z.object({ projectId, archived: z.boolean().optional() }),
    output: z.object({
        columns: z.array(projectColumnSchema),
        cards: z.array(projectCardSchema)
    })
};

export const projectColumnAdd = {
    command: 'projects.columnAdd' as const,
    input: z.object({ projectId, ...columnDraft }),
    output: z.object({ column: projectColumnSchema })
};

export const projectColumnUpdate = {
    command: 'projects.columnUpdate' as const,
    input: z.object({ columnId, ...columnDraft }),
    output: z.object({ column: projectColumnSchema })
};

/**
 * Supprime une colonne, la seule suppression du module : refusée (`conflict`) tant
 * qu'elle porte la moindre carte, archivée comprise. La contrainte SQL est en
 * CASCADE, sans cette garde des cartes disparaîtraient en silence.
 */
export const projectColumnRemove = {
    command: 'projects.columnRemove' as const,
    input: z.object({ columnId }),
    output: z.object({ columnId })
};

export const projectColumnReorder = {
    command: 'projects.columnReorder' as const,
    input: z.object({ projectId, columnIds: z.array(columnId).min(1) }),
    output: z.object({ columnIds: z.array(columnId) })
};

export const projectCardAdd = {
    command: 'projects.cardAdd' as const,
    input: z.object({ projectId, columnId, card: z.union([sealedCardDraftSchema, projectCardDraftSchema]) }),
    output: z.object({ card: projectCardSchema })
};

export const projectCardUpdate = {
    command: 'projects.cardUpdate' as const,
    input: z.object({ cardId, card: z.union([sealedCardDraftSchema, projectCardDraftSchema]) }),
    output: z.object({ card: projectCardSchema })
};

/**
 * Range une colonne : `cardIds` en est le contenu complet dans son ordre final, et
 * chaque carte listée est versée dans `columnId` au passage, tri interne et passage
 * d'une colonne à l'autre d'un seul geste. Ne touche jamais au corps chiffré, un
 * glisser-déposer fonctionne donc sans rien déverrouiller.
 */
export const projectCardMove = {
    command: 'projects.cardMove' as const,
    input: z.object({ columnId, cardIds: z.array(cardId) }),
    output: z.object({ columnId, cardIds: z.array(cardId) })
};

/**
 * Archive une carte : elle quitte le tableau sans que rien ne soit détruit. Il
 * n'existe volontairement aucune commande de suppression de carte.
 */
export const projectCardArchive = {
    command: 'projects.cardArchive' as const,
    input: z.object({ cardId, events }),
    output: z.object({ cardId })
};

/**
 * Archive d'un coup toutes les cartes vivantes d'une colonne. Le geste de la fin
 * d'un cycle : une colonne « terminé » se vide sans qu'on ouvre ses cartes une à
 * une. Rien n'est détruit, l'archive les garde toutes.
 */
export const projectColumnPurge = {
    command: 'projects.columnPurge' as const,
    input: z.object({ columnId, events }),
    output: z.object({ columnId, archived: z.number().int().nonnegative() })
};

export const projectCardRestore = {
    command: 'projects.cardRestore' as const,
    input: z.object({ cardId, events }),
    output: z.object({ cardId })
};

// ------------------------------------------------------------ planification

const milestoneId = z.number().int().positive();

/**
 * Les jalons du projet et le graphe des dépendances entre ses cartes. Séparé de
 * `projects.board` : les fusionner ferait payer les dépendances à chaque ouverture
 * du kanban, qui n'en a que faire.
 */
export const projectPlan = {
    command: 'projects.plan' as const,
    input: z.object({ projectId }),
    output: z.object({
        milestones: z.array(projectMilestoneSchema),
        deps: z.array(projectCardDepSchema)
    })
};

export const projectMilestoneAdd = {
    command: 'projects.milestoneAdd' as const,
    input: z.object({
        projectId,
        milestone: z.union([sealedMilestoneDraftSchema, projectMilestoneDraftSchema])
    }),
    output: z.object({ milestone: projectMilestoneSchema })
};

export const projectMilestoneUpdate = {
    command: 'projects.milestoneUpdate' as const,
    input: z.object({
        milestoneId,
        milestone: z.union([sealedMilestoneDraftSchema, projectMilestoneDraftSchema])
    }),
    output: z.object({ milestone: projectMilestoneSchema })
};

export const projectMilestoneSetReached = {
    command: 'projects.milestoneSetReached' as const,
    input: z.object({ milestoneId, reached: z.boolean(), events }),
    output: z.object({ milestone: projectMilestoneSchema })
};

/**
 * Retire un jalon. Ses cartes se retrouvent simplement sans jalon (`ON DELETE SET
 * NULL`) : un jalon ne porte aucun travail, seulement une date.
 */
export const projectMilestoneRemove = {
    command: 'projects.milestoneRemove' as const,
    input: z.object({ milestoneId }),
    output: z.object({ milestoneId })
};

export const projectCardSetMilestone = {
    command: 'projects.cardSetMilestone' as const,
    input: z.object({ cardId, milestoneId: milestoneId.nullable() }),
    output: z.object({ cardId, milestoneId: milestoneId.nullable() })
};

/**
 * Déclare que `cardId` est bloquée par `blockedByCardId`. Refusée (`validation`) si
 * elle fermerait un cycle, fût-ce par un chemin de dix arêtes ; le contrôle est fait
 * côté serveur, là où le graphe complet est connu.
 */
export const projectDepAdd = {
    command: 'projects.depAdd' as const,
    input: projectCardDepSchema,
    output: z.object({ dep: projectCardDepSchema })
};

export const projectDepRemove = {
    command: 'projects.depRemove' as const,
    input: projectCardDepSchema,
    output: projectCardDepSchema
};

// ----------------------------------------------------------------- git

/**
 * La liaison du projet vers un dépôt de l'espace : le dépôt n'appartient pas au
 * projet, il vit dans la feature Git avec son cache, sa synchronisation et ses
 * jetons. Ce qui suit ne fait que poser et retirer un pointeur.
 */

/**
 * Les dépôts liés au projet, dans l'ordre de la feature Git, et leur nom (`labels`,
 * une entrée par identifiant, `null` sans module ou sans dépôt). Plusieurs est le
 * cas normal : client, serveur et contrats partagés vivent chacun dans le sien.
 */
export const projectRepoList = {
    command: 'projects.repoList' as const,
    input: z.object({ projectId }),
    output: z.object({
        repoIds: z.array(z.number().int().positive()),
        labels: z.array(projectLinkLabelSchema)
    })
};

/**
 * Ajoute un dépôt existant au projet. Idempotente, et rend la liste complète pour
 * que l'appelant n'ait pas à la recomposer. Refusée sur un projet confidentiel : la
 * synchronisation tourne sans session, et relier un projet gardé à une entité
 * d'espace en clair révélerait par la bande ce qu'il contient. Domicile seulement
 * (`validation` depuis une fenêtre), une fenêtre ne voit pas les dépôts de l'espace
 * d'origine.
 */
export const projectRepoLink = {
    command: 'projects.repoLink' as const,
    input: z.object({ projectId, repoId: z.number().int().positive() }),
    output: z.object({ repoIds: z.array(z.number().int().positive()) })
};

/**
 * Retire une liaison, domicile seulement. Le dépôt et son cache survivent : ils
 * appartiennent à l'espace, et d'autres projets peuvent s'en servir.
 */
export const projectRepoUnlink = {
    command: 'projects.repoUnlink' as const,
    input: z.object({ projectId, repoId: z.number().int().positive() }),
    output: z.object({ repoIds: z.array(z.number().int().positive()) })
};

// ------------------------------------------------------------- transverse

/**
 * Toutes mes tâches, tous projets visibles d'ici confondus, chacun lu sous son
 * codec. Une seule requête, que rend possible `assignee_user_id` en clair. Les
 * cartes d'un projet confidentiel verrouillé reviennent masquées plutôt qu'absentes,
 * une liste de tâches incomplète serait pire qu'une liste qui dit ce qu'elle ne peut
 * pas lire.
 */
export const projectMyTasks = {
    command: 'projects.myTasks' as const,
    input: z.object({}),
    output: z.object({ tasks: z.array(myTaskSchema) })
};

/**
 * Combien d'éléments chaque intégration du projet a à montrer. Une seule commande
 * pour les huit : elle sert une seule décision, quels onglets la fiche ouvre, et
 * les demander une par une ferait apparaître la barre d'onglets par morceaux. Ne
 * déchiffre rien et ne demande aucune session, ce sont des liaisons en clair ; un
 * projet confidentiel n'en garde que ses services surveillés.
 */
export const projectLinkCounts = {
    command: 'projects.linkCounts' as const,
    input: z.object({ projectId }),
    output: z.object({ counts: projectLinkCountsSchema })
};

/**
 * Les services surveillés rattachés au projet, dans l'ordre d'Uptime, et leur nom
 * seulement (`labels`, `null` sans module ou sans service) : les états relèvent
 * d'Uptime, que le client lit par `uptime.list` quand son rôle le lui ouvre. Le nom
 * suffit à dire ce qui est relié, et depuis une fenêtre c'est la seule façon de
 * nommer un service d'un autre espace.
 */
export const projectUptimeList = {
    command: 'projects.uptimeList' as const,
    input: z.object({ projectId }),
    output: z.object({
        serviceIds: z.array(z.number().int().positive()),
        labels: z.array(projectLinkLabelSchema)
    })
};

/**
 * Rattache un service surveillé au projet. Idempotente, rend la liste complète, et
 * domicile seulement (`validation` depuis une fenêtre) comme toute liaison.
 */
export const projectUptimeLink = {
    command: 'projects.uptimeLink' as const,
    input: z.object({ projectId, serviceId: z.number().int().positive() }),
    output: z.object({ serviceIds: z.array(z.number().int().positive()) })
};

/** Retire la liaison, domicile seulement. Le service, lui, n'est pas touché. */
export const projectUptimeUnlink = {
    command: 'projects.uptimeUnlink' as const,
    input: z.object({ projectId, serviceId: z.number().int().positive() }),
    output: z.object({ serviceIds: z.array(z.number().int().positive()) })
};

/**
 * Les bases de données rattachées au projet, dans l'ordre de la feature Bases, et
 * leur nom (`labels`, comme {@link projectUptimeList}).
 */
export const projectDatabaseList = {
    command: 'projects.databaseList' as const,
    input: z.object({ projectId }),
    output: z.object({
        databaseIds: z.array(z.number().int().positive()),
        labels: z.array(projectLinkLabelSchema)
    })
};

/**
 * Rattache une base au projet. Idempotente, et refusée sur un projet confidentiel :
 * la liaison est une ligne en clair et la base vit à l'étage ouvert, exactement
 * comme pour un dépôt git. Domicile seulement.
 */
export const projectDatabaseLink = {
    command: 'projects.databaseLink' as const,
    input: z.object({ projectId, databaseId: z.number().int().positive() }),
    output: z.object({ databaseIds: z.array(z.number().int().positive()) })
};

/** Retire la liaison, domicile seulement. La base, elle, n'est pas touchée. */
export const projectDatabaseUnlink = {
    command: 'projects.databaseUnlink' as const,
    input: z.object({ projectId, databaseId: z.number().int().positive() }),
    output: z.object({ databaseIds: z.array(z.number().int().positive()) })
};

/**
 * Les sites suivis rattachés au projet, dans l'ordre de la feature Audience, et leur
 * nom (`labels`, comme {@link projectUptimeList}).
 */
export const projectAudienceList = {
    command: 'projects.audienceList' as const,
    input: z.object({ projectId }),
    output: z.object({
        siteIds: z.array(z.number().int().positive()),
        labels: z.array(projectLinkLabelSchema)
    })
};

/**
 * Rattache un site au projet. Idempotente, et refusée sur un projet confidentiel :
 * la liaison est une ligne en clair et le site vit à l'étage ouvert, exactement
 * comme un dépôt git ou une base. Domicile seulement.
 */
export const projectAudienceLink = {
    command: 'projects.audienceLink' as const,
    input: z.object({ projectId, siteId: z.number().int().positive() }),
    output: z.object({ siteIds: z.array(z.number().int().positive()) })
};

/** Retire la liaison, domicile seulement. Le site, lui, n'est pas touché. */
export const projectAudienceUnlink = {
    command: 'projects.audienceUnlink' as const,
    input: z.object({ projectId, siteId: z.number().int().positive() }),
    output: z.object({ siteIds: z.array(z.number().int().positive()) })
};

// ---------------------------------------------------------- hébergement

/** Les dossiers d'Hébergement rattachés au projet, dans l'ordre des liaisons, et leur nom. */
export const projectHostingList = {
    command: 'projects.hostingList' as const,
    input: z.object({ projectId }),
    output: z.object({
        packIds: z.array(z.number().int().positive()),
        labels: z.array(projectLinkLabelSchema)
    })
};

/** Rattache un dossier au projet. Idempotente, refusée sur un projet confidentiel. Domicile seulement. */
export const projectHostingLink = {
    command: 'projects.hostingLink' as const,
    input: z.object({ projectId, packId: z.number().int().positive() }),
    output: z.object({ packIds: z.array(z.number().int().positive()) })
};

/** Retire la liaison, domicile seulement. Le dossier, lui, n'est pas touché. */
export const projectHostingUnlink = {
    command: 'projects.hostingUnlink' as const,
    input: z.object({ projectId, packId: z.number().int().positive() }),
    output: z.object({ packIds: z.array(z.number().int().positive()) })
};

// ---------------------------------------------------------- tableau blanc

/** Les tableaux blancs rattachés au projet, dans l'ordre des liaisons, et leur titre. */
export const projectWhiteboardList = {
    command: 'projects.whiteboardList' as const,
    input: z.object({ projectId }),
    output: z.object({
        boardIds: z.array(z.number().int().positive()),
        labels: z.array(projectLinkLabelSchema)
    })
};

/** Rattache un tableau au projet. Idempotente, refusée sur un projet confidentiel. Domicile seulement. */
export const projectWhiteboardLink = {
    command: 'projects.whiteboardLink' as const,
    input: z.object({ projectId, boardId: z.number().int().positive() }),
    output: z.object({ boardIds: z.array(z.number().int().positive()) })
};

/** Retire la liaison, domicile seulement. Le tableau, lui, n'est pas touché. */
export const projectWhiteboardUnlink = {
    command: 'projects.whiteboardUnlink' as const,
    input: z.object({ projectId, boardId: z.number().int().positive() }),
    output: z.object({ boardIds: z.array(z.number().int().positive()) })
};

// ---------------------------------------------------------- stores

/** Les apps des Stores rattachées au projet, dans l'ordre des liaisons, et leur nom. */
export const projectAppStoresList = {
    command: 'projects.appstoresList' as const,
    input: z.object({ projectId }),
    output: z.object({
        appIds: z.array(z.number().int().positive()),
        labels: z.array(projectLinkLabelSchema)
    })
};

/** Rattache une app au projet. Idempotente, refusée sur un projet confidentiel. Domicile seulement. */
export const projectAppStoresLink = {
    command: 'projects.appstoresLink' as const,
    input: z.object({ projectId, appId: z.number().int().positive() }),
    output: z.object({ appIds: z.array(z.number().int().positive()) })
};

/** Retire la liaison, domicile seulement. L'app, elle, n'est pas touchée. */
export const projectAppStoresUnlink = {
    command: 'projects.appstoresUnlink' as const,
    input: z.object({ projectId, appId: z.number().int().positive() }),
    output: z.object({ appIds: z.array(z.number().int().positive()) })
};

// ---------------------------------------------------------- déploiement

/**
 * La liaison du projet vers les cibles de déploiement de l'espace : comme un dépôt,
 * la cible n'appartient pas au projet et plusieurs projets peuvent viser la même.
 * Déclencher ne se fait pas ici mais par `deploy.trigger`, qui accepte un `projectId`
 * facultatif pour inscrire le fait dans la frise du projet.
 */
/**
 * Les cibles reliées, dans l'ordre de la feature Déploiement, et leur nom (`labels`,
 * comme {@link projectUptimeList}).
 */
export const projectDeployList = {
    command: 'projects.deployList' as const,
    input: z.object({ projectId }),
    output: z.object({
        targetIds: z.array(z.number().int().positive()),
        labels: z.array(projectLinkLabelSchema)
    })
};

/**
 * Rattache une cible au projet. Idempotente, et refusée sur un projet confidentiel :
 * la liaison est une ligne en clair, la cible vit à l'étage ouvert et son suivi
 * tourne sans session. Domicile seulement.
 */
export const projectDeployLink = {
    command: 'projects.deployLink' as const,
    input: z.object({ projectId, targetId: z.number().int().positive() }),
    output: z.object({ targetIds: z.array(z.number().int().positive()) })
};

/** Retire la liaison, domicile seulement. La cible et son historique survivent. */
export const projectDeployUnlink = {
    command: 'projects.deployUnlink' as const,
    input: z.object({ projectId, targetId: z.number().int().positive() }),
    output: z.object({ targetIds: z.array(z.number().int().positive()) })
};

// -------------------------------------------------------------- historique

/**
 * La frise verticale d'un projet, du plus récent au plus ancien. Pagination par
 * curseur remontant : `before` demande la page qui précède un événement donné, sans
 * lui on obtient le haut de la frise.
 */
export const projectEventList = {
    command: 'projects.eventList' as const,
    input: z.object({
        projectId,
        before: z.number().int().positive().optional(),
        limit: z.number().int().positive().max(PROJECT_EVENT_PAGE_SIZE).optional()
    }),
    output: z.object({
        events: z.array(projectEventSchema),
        hasMore: z.boolean()
    })
};

// -------------------------------------------------------------- discussion

const messageId = z.number().int().positive();
const mentions = z.array(z.number().int().positive()).max(32);

/**
 * Le fil d'une carte, du plus ancien au plus récent. Pagination par curseur
 * remontant : `before` demande la page qui précède un message donné, le seul ordre
 * qui tienne dans un fil où l'on écrit par le bas. Sans lui, la fin du fil.
 */
export const projectMessageList = {
    command: 'projects.messageList' as const,
    input: z.object({
        cardId,
        before: messageId.optional(),
        limit: z.number().int().positive().max(PROJECT_MESSAGE_PAGE_SIZE).optional()
    }),
    output: z.object({
        messages: z.array(projectMessageSchema),
        hasMore: z.boolean()
    })
};

/**
 * Poste un message. Les `mentions` sont des identifiants de membres de l'espace, le
 * serveur refuse tout autre ; elles voyagent à part du texte, que le serveur ne lit
 * jamais pour le comprendre mais seulement pour le stocker chiffré.
 */
export const projectMessageSend = {
    command: 'projects.messageSend' as const,
    input: z.union([
        z.object({ cardId, sealed: sealedLineSchema, mentions }),
        z.object({ cardId, text: z.string().min(1).max(PROJECT_MESSAGE_MAX_LENGTH), mentions })
    ]),
    output: z.object({ message: projectMessageSchema })
};

/** Retouche son propre message. Un autre auteur est refusé (`forbidden`). */
export const projectMessageEdit = {
    command: 'projects.messageEdit' as const,
    input: z.union([
        z.object({ messageId, sealed: sealedLineSchema, mentions }),
        z.object({ messageId, text: z.string().min(1).max(PROJECT_MESSAGE_MAX_LENGTH), mentions })
    ]),
    output: z.object({ message: projectMessageSchema })
};

/**
 * Pose le point d'eau haute de lecture de l'appelant sur une carte : tout message
 * d'identifiant inférieur ou égal cesse d'être compté comme non lu. N'est pas une
 * mutation diffusée, une lecture est personnelle.
 */
export const projectMarkRead = {
    command: 'projects.markRead' as const,
    input: z.object({ cardId, lastMessageId: messageId }),
    output: z.object({ cardId, lastMessageId: messageId })
};

/**
 * La vue d'ensemble : l'agencement des tuiles et les indicateurs sur mesure, plus
 * les liaisons du projet en une fois. Les huit familles ici plutôt que huit
 * commandes : le tableau de bord n'en montre aucune sans les autres, et huit
 * allers-retours le feraient paraître par morceaux.
 *
 * Jamais verrouillée : rangs et masquages sont en clair, et un projet gardé dont
 * le corps ne se lit pas garde ses tuiles de tâches.
 */
export const projectDashboard = {
    command: 'projects.dashboard' as const,
    input: z.object({ projectId }),
    output: z.object({
        tiles: z.array(dashboardTileSchema),
        counts: projectLinkCountsSchema,
        /** Les identifiants reliés, par famille, pour que les tuiles sachent quoi résumer. */
        links: z.object({
            git: z.array(z.number().int().positive()),
            database: z.array(z.number().int().positive()),
            audience: z.array(z.number().int().positive()),
            deploy: z.array(z.number().int().positive()),
            uptime: z.array(z.number().int().positive()),
            'x-hosting': z.array(z.number().int().positive()),
            whiteboard: z.array(z.number().int().positive()),
            appstores: z.array(z.number().int().positive())
        })
    })
};

/** L'ordre complet et les masquages, dans l'ordre voulu. Ne touche à aucune requête. */
export const projectDashboardArrange = {
    command: 'projects.dashboardArrange' as const,
    input: z.object({ projectId, tiles: z.array(dashboardArrangementSchema).max(64) }),
    output: z.object({ tiles: z.array(dashboardTileSchema) })
};

/** Crée ou retouche un indicateur. `tileKey` absent = création. */
export const projectDashboardKpiSave = {
    command: 'projects.dashboardKpiSave' as const,
    input: z.object({
        projectId,
        tileKey: z.string().min(1).max(DASHBOARD_TILE_KEY_MAX_LENGTH).optional(),
        databaseId: z.number().int().positive(),
        kpi: dashboardKpiDraftSchema
    }),
    output: z.object({ tiles: z.array(dashboardTileSchema) })
};

/** La seule suppression du tableau de bord : une tuile automatique se masque. */
export const projectDashboardKpiRemove = {
    command: 'projects.dashboardKpiRemove' as const,
    input: z.object({ projectId, tileKey: z.string().min(1).max(DASHBOARD_TILE_KEY_MAX_LENGTH) }),
    output: z.object({ tiles: z.array(dashboardTileSchema) })
};

/**
 * Remesure les indicateurs, groupés par base : une session par base, jamais une
 * par tuile. `tileKeys` absent = tous ceux du projet.
 */
export const projectDashboardKpiRun = {
    command: 'projects.dashboardKpiRun' as const,
    input: z.object({
        projectId,
        tileKeys: z.array(z.string().min(1).max(DASHBOARD_TILE_KEY_MAX_LENGTH)).max(DASHBOARD_MAX_KPIS).optional()
    }),
    output: z.object({ measures: z.array(dashboardMeasureSchema) })
};

/** Essaie une requête sans rien enregistrer : le « Tester » du formulaire. */
export const projectDashboardKpiTest = {
    command: 'projects.dashboardKpiTest' as const,
    input: z.object({
        projectId,
        databaseId: z.number().int().positive(),
        sql: z.string().min(1).max(DASHBOARD_KPI_SQL_MAX_LENGTH)
    }),
    output: z.object({ value: z.number().nullable(), error: z.string().nullable() })
};

/**
 * La page publique du projet, pour son onglet de réglages. `blocked` dit pourquoi
 * rien ne se publie d'ici (un projet gardé, un projet partagé depuis un autre
 * espace), `limit` ce que l'offre du propriétaire en permet (`null` : sans limite).
 */
export const projectPublicationGet = {
    command: 'projects.publication' as const,
    input: z.object({ projectId }),
    output: z.object({
        publication: projectPublicationSchema.nullable(),
        blocked: projectPublicationBlockSchema.nullable(),
        limit: z.number().int().nonnegative().nullable()
    })
};

/** Ouvre, règle ou referme la page publique ; la première fois tire son lien. */
export const projectPublish = {
    command: 'projects.publish' as const,
    input: z.object({ projectId, publication: projectPublicationDraftSchema }),
    output: z.object({ publication: projectPublicationSchema })
};

/** Tire un nouveau lien sous l'adresse de DevEye : l'ancien cesse aussitôt de répondre. */
export const projectPublicationRelink = {
    command: 'projects.publicationRelink' as const,
    input: z.object({ projectId }),
    output: z.object({ publication: projectPublicationSchema })
};

export const projectCommands = [
    projectList,
    projectCount,
    projectGet,
    projectAdd,
    projectUpdate,
    projectSetVersion,
    projectSetStatus,
    projectArchive,
    projectRestore,
    projectReorder,
    projectBoard,
    projectColumnAdd,
    projectColumnUpdate,
    projectColumnRemove,
    projectColumnReorder,
    projectCardAdd,
    projectCardUpdate,
    projectCardMove,
    projectCardArchive,
    projectColumnPurge,
    projectCardRestore,
    projectMessageList,
    projectMessageSend,
    projectMessageEdit,
    projectMarkRead,
    projectPlan,
    projectMilestoneAdd,
    projectMilestoneUpdate,
    projectMilestoneSetReached,
    projectMilestoneRemove,
    projectCardSetMilestone,
    projectDepAdd,
    projectDepRemove,
    projectEventList,
    projectRepoList,
    projectRepoLink,
    projectRepoUnlink,
    projectDeployList,
    projectDeployLink,
    projectDeployUnlink,
    projectMyTasks,
    projectLinkCounts,
    projectUptimeList,
    projectUptimeLink,
    projectUptimeUnlink,
    projectDatabaseList,
    projectDatabaseLink,
    projectDatabaseUnlink,
    projectAudienceList,
    projectAudienceLink,
    projectAudienceUnlink,
    projectHostingList,
    projectHostingLink,
    projectHostingUnlink,
    projectWhiteboardList,
    projectWhiteboardLink,
    projectWhiteboardUnlink,
    projectAppStoresList,
    projectAppStoresLink,
    projectAppStoresUnlink,
    projectDashboard,
    projectDashboardArrange,
    projectDashboardKpiSave,
    projectDashboardKpiRemove,
    projectDashboardKpiRun,
    projectDashboardKpiTest,
    projectPublicationGet,
    projectPublish,
    projectPublicationRelink
] as const;
