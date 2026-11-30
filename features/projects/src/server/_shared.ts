import { sealedKid } from '@deveye/types/crypto';
import type {
    Project,
    ProjectCard,
    ProjectCardRow,
    ProjectColumn,
    ProjectColumnRow,
    ProjectEventKind,
    ProjectLinkLabel,
    ProjectMilestone,
    ProjectMilestoneRow,
    ProjectPriority,
    ProjectRow,
    ProjectSecurityTier,
    ProjectSummary,
    SealedEvent,
    StoredCard,
    StoredColumn,
    StoredEvent,
    StoredMilestone,
    StoredProject
} from '../contracts/domain';
import {
    EMPTY_PROJECT,
    parseStoredCard,
    parseStoredColumn,
    parseStoredMilestone,
    parseStoredProject,
    PROJECT_PRIORITIES,
    projectCardSchema,
    projectColumnSchema,
    projectMilestoneSchema,
    projectSchema
} from '../contracts/domain';
import { FeatureError, type SdkCipher, type SdkFeatureContext, type SdkShareScope } from '@deveye/types/sdk/server';

import type { ProjectsRepo, ProjectStats } from './repo';

export type Ctx = SdkFeatureContext<ProjectsRepo>;

/**
 * Le projet d'une colonne, d'une carte, d'un jalon ou d'un message, pour
 * `access.item` : le dispatcheur éprouve le droit sur ce projet avant le handler.
 */
export const projectOfColumn = async (ctx: Ctx, input: { columnId: number }) =>
    (await ctx.repo.board.findColumn(input.columnId))?.project_id;
export const projectOfCard = async (ctx: Ctx, input: { cardId: number }) =>
    (await ctx.repo.board.findCard(input.cardId))?.project_id;
export const projectOfMilestone = async (ctx: Ctx, input: { milestoneId: number }) =>
    (await ctx.repo.plan.findMilestone(input.milestoneId))?.project_id;
export const projectOfMessage = async (ctx: Ctx, input: { messageId: number }) =>
    (await ctx.repo.chat.findById(input.messageId))?.project_id;

/** La lecture est le défaut du SDK : seules les écritures déclarent leur niveau. */
export const WRITE = { level: 'write' } as const;
/**
 * La seule permission propre qui garde une lecture, et donc la seule sans
 * `level` : la lecture est le niveau par défaut.
 */
export const HISTORY = { extras: ['history'] } as const;

/**
 * Les cinq surfaces que `write` ne suffit plus à ouvrir (voir le manifest).
 * Déclarées ici et non éprouvées dans les handlers : le dispatcheur les
 * applique, et `ctx.items.assert` les rapporte ensuite au projet visé, si bien
 * qu'un droit peut se confier sur un seul projet.
 */
export const MANAGE = { level: 'write', extras: ['manageProjects'] } as const;
export const TASKS = { level: 'write', extras: ['tasks'] } as const;
export const PLAN = { level: 'write', extras: ['plan'] } as const;
export const LINKS = { level: 'write', extras: ['links'] } as const;
export const CHAT = { level: 'write', extras: ['chat'] } as const;

/** Le niveau qu'une commande exige sur le projet qu'elle vise. */
export type ItemLevel = 'read' | 'write';

/** Vrai quand le projet vient d'un autre espace, qui le projette ici. */
export function isForeign(ctx: Ctx, row: ProjectRow): boolean {
    return row.workspace_id !== ctx.workspaceId;
}

/**
 * Un projet confidentiel : son arbre est fait de cellules que le navigateur
 * scelle, et que le serveur range sans les ouvrir. Toujours chez lui, un projet
 * projeté étant ouvert.
 */
export function isSealed(ctx: Ctx, row: ProjectRow): boolean {
    return row.security_tier === 'guarded' && !isForeign(ctx, row);
}

/**
 * Le codec sous lequel l'arbre d'un projet OUVERT est écrit : chez lui la clé de
 * l'espace, projeté d'ailleurs le codec ouvert de son espace d'origine, que seul
 * `ctx.sharing.scope()` sait rendre. Le déchiffrer avec celui d'ici rendrait des
 * lignes que les listes prendraient pour corrompues. `scope` évite de recharger
 * les projections dans un listage qui les a déjà. Un projet confidentiel n'a pas
 * de codec ici : y arriver est une faute du handler.
 */
export async function projectCipher(ctx: Ctx, row: ProjectRow, scope?: SdkShareScope): Promise<SdkCipher> {
    if (isSealed(ctx, row)) throw new Error(`projects: le projet ${row.id} est scellé par le navigateur`);
    if (!isForeign(ctx, row)) return ctx.cipher();
    return (scope ?? (await ctx.sharing.scope())).cipherFor(String(row.id));
}

/** La cellule rangée dans une ligne ; `null` tant que son contenu est resté sous l'étage d'où il vient. */
export const cellOf = (content: string): string | null => (sealedKid(content) === null ? null : content);

/**
 * Refuse la forme qui n'est pas celle du projet : un contenu en clair pour un
 * projet confidentiel, que le serveur ne saurait pas sceller, ou une cellule
 * pour un projet ouvert, que personne d'autre ne saurait lire.
 */
export function assertForm(ctx: Ctx, row: ProjectRow, sealed: boolean): void {
    if (isSealed(ctx, row) === sealed) return;
    throw new FeatureError(
        'validation',
        sealed
            ? 'Ce projet n’est pas confidentiel : son contenu s’envoie en clair.'
            : 'Ce projet est confidentiel : son contenu s’envoie chiffré par le navigateur.'
    );
}

/** Une cellule reçue du navigateur, bonne à ranger : scellée sous la clé courante. */
export async function acceptCell(ctx: Ctx, blob: string): Promise<string> {
    await ctx.clientTier.assertFresh(blob);
    return blob;
}

/**
 * Refuse un geste réservé au domicile sur un projet projeté. Une fenêtre lit et
 * agit, le domicile configure (`Docs/SHARING.md` §2) : un geste reste chez lui dès
 * qu'il référence d'autres objets de l'espace d'origine, que la fenêtre ne voit pas
 * et auxquels elle substituerait les siens.
 */
export function assertAtHome(ctx: Ctx, row: ProjectRow, gesture: string): void {
    if (!isForeign(ctx, row)) return;
    throw new FeatureError(
        'validation',
        `Ce projet appartient à un autre espace, qui le partage ici : ${gesture} se règle dans son espace d’origine.`
    );
}

export async function encryptProject(cipher: SdkCipher, payload: StoredProject): Promise<string> {
    return cipher.encrypt(JSON.stringify(payload));
}

export async function decryptProject(cipher: SdkCipher, content: string): Promise<StoredProject | null> {
    return parseStoredProject(await cipher.decrypt(content));
}

/** Variante non levante, pour les listes où une ligne fautive ne doit pas tout casser. */
export async function tryDecryptProject(cipher: SdkCipher, content: string): Promise<StoredProject | null> {
    const plain = await cipher.tryDecrypt(content);
    return plain === null ? null : parseStoredProject(plain);
}

/**
 * Le DTO d'un projet. Les identifiants d'utilisateurs voyagent tels quels : c'est le
 * client qui nomme, parmi les membres de l'espace actif, et masque le reste.
 * `sealed` est la cellule d'un projet confidentiel, dont le corps part vide.
 */
export function toProject(row: ProjectRow, payload: StoredProject, foreign: boolean, sealed?: string | null): Project {
    return projectSchema.parse({
        ...(sealed === undefined ? {} : { sealed }),
        id: row.id,
        title: payload.title,
        icon: payload.icon,
        description: payload.description,
        tags: payload.tags,
        version: payload.version,
        versionSource: row.version_source,
        showOverview: row.show_overview === 1,
        showTimeline: row.show_timeline === 1,
        timelineZoom: payload.timelineZoom,
        status: row.status,
        securityTier: row.security_tier,
        startDate: row.start_date,
        dueDate: row.due_date,
        sortOrder: row.sort_order,
        authorUserId: row.user_id,
        archived: row.archived_at !== null,
        foreign,
        created: row.created,
        updated: row.updated
    });
}

/** Un projet confidentiel tel que le serveur le rend : sa cellule, et un corps vide. */
export function toSealedProject(row: ProjectRow): Project {
    return toProject(row, EMPTY_PROJECT, false, cellOf(row.content));
}

/**
 * La ligne de portefeuille d'un projet confidentiel : ses compteurs, et sa cellule
 * quand la session est déverrouillée. Verrouillée, rien n'en part, pas même la
 * cellule : la ligne est `masked`. La liste doit dire qu'un projet existe même
 * verrouillée, le faire disparaître laisserait croire à une perte.
 */
export function toSealedSummary(row: ProjectRow, stats: ProjectStats | undefined, unlocked: boolean): ProjectSummary {
    return unlocked
        ? withStats(toSealedProject(row), false, stats, false)
        : withStats(toProject(row, EMPTY_PROJECT, false), true, stats, false);
}

export function toSummary(
    row: ProjectRow,
    payload: StoredProject,
    stats: ProjectStats | undefined,
    foreign: boolean
): ProjectSummary {
    return withStats(toProject(row, payload, foreign), false, stats, foreign);
}

function withStats(
    project: Project,
    masked: boolean,
    stats: ProjectStats | undefined,
    foreign: boolean
): ProjectSummary {
    return {
        project,
        masked,
        foreign,
        cardTotal: stats?.card_total ?? 0,
        cardDone: stats?.card_done ?? 0,
        cardOverdue: stats?.card_overdue ?? 0,
        nextDueDate: stats?.next_due_date ?? null,
        unread: stats?.unread ?? 0
    };
}

/**
 * Un projet visible depuis cet espace : le sien, ou un qu'un autre espace y projette.
 * Lève `not_found` sinon, sans trahir l'existence d'un projet invisible d'ici.
 * `ctx.items.assert` refuse en plus, au niveau demandé, les projets qu'une
 * restriction de rôle masque ou passe en lecture seule. Tout l'arbre suit le
 * domicile du projet : c'est `row.workspace_id`, jamais l'espace actif, que les
 * écritures prennent.
 */
export async function loadProject(ctx: Ctx, projectId: number, level: ItemLevel = 'read'): Promise<ProjectRow> {
    const row = await ctx.repo.projects.findVisible(projectId, ctx.workspaceId);
    if (!row) throw new FeatureError('not_found', 'Projet introuvable');
    await ctx.items.assert(String(projectId), level);
    return row;
}

/**
 * Le palier `guarded` n'a de sens que dans un espace personnel : ce qui protège un
 * projet confidentiel n'est pas un contrôle d'accès mais les clés du navigateur de
 * son titulaire, et celles d'un espace partagé sont remises à tous ses membres.
 * Le projet y serait lisible par tous tout en s'annonçant confidentiel, ce qui est
 * pire que le refus. Corollaire : un projet confidentiel ne connaît aucune
 * restriction de rôle.
 */
export function assertGuardedAllowed(ctx: Ctx, tier: ProjectSecurityTier): void {
    if (tier !== 'guarded' || ctx.workspace.kind === 'personal') return;
    throw new FeatureError(
        'validation',
        'Un projet confidentiel n’existe que dans votre espace personnel : dans un espace partagé, ' +
            'il serait lisible par tous les membres tout en s’annonçant confidentiel.'
    );
}

/**
 * La porte d'un projet confidentiel. Le serveur ne le lit pas, mais il ne le rend
 * ni ne l'écrit sur une session verrouillée : sans cette garde, elle écraserait ou
 * archiverait un projet qu'elle ne peut pas voir. Lève `locked`, que le client
 * transforme en invite.
 */
export async function assertProjectUnlocked(ctx: Ctx, row: ProjectRow): Promise<void> {
    if (row.security_tier !== 'guarded') return;
    if (!(await ctx.secrecy.isUnlocked())) {
        throw new FeatureError(
            'locked',
            'Le chiffrement par mot de passe est verrouillé ; saisissez-le pour continuer'
        );
    }
}

/**
 * Un membre de l'espace actif, propriétaire compris. Les assignés d'une carte et les
 * mentions d'un message ne peuvent viser que des membres d'ici, même sur un projet
 * projeté : c'est parmi les gens qu'on voit qu'on assigne, et un identifiant que
 * l'espace d'origine ne connaît pas s'y affiche masqué.
 */
export async function isMember(ctx: Ctx, userId: number): Promise<boolean> {
    const members = await ctx.deveye.members.list();
    return members.some((m) => m.userId === userId);
}

// ---------------------------------------------------------------- liaisons

/** Ce que Projets lit d'un contrat d'éléments pour nommer une liaison. */
interface ItemLabeller {
    labelOf(itemId: number, workspaceId: number): Promise<string | null>;
}

/**
 * Les intitulés d'objets d'espace reliés, une entrée par identifiant, toujours
 * remplie. `homeWorkspaceId` est le domicile du projet, jamais l'espace actif : les
 * liaisons y vivent, et un dépôt de là-bas ne se nomme que sous le codec ouvert de
 * là-bas. Module absent ou élément disparu valent `null`.
 */
export async function linkLabels(
    provider: ItemLabeller | undefined,
    ids: number[],
    homeWorkspaceId: number
): Promise<ProjectLinkLabel[]> {
    return Promise.all(
        ids.map(async (id) => ({ id, label: provider ? await provider.labelOf(id, homeWorkspaceId) : null }))
    );
}

// ------------------------------------------------------------------ tableau

export async function encryptColumn(cipher: SdkCipher, payload: StoredColumn): Promise<string> {
    return cipher.encrypt(JSON.stringify(payload));
}

export async function encryptCard(cipher: SdkCipher, payload: StoredCard): Promise<string> {
    return cipher.encrypt(JSON.stringify(payload));
}

/**
 * Déchiffre une colonne sans jamais lever : une colonne dont le nom résiste doit
 * rester affichable, et ses cartes déplaçables, plutôt que de faire disparaître le
 * tableau entier.
 */
export async function decryptColumn(cipher: SdkCipher, content: string): Promise<StoredColumn> {
    const plain = await cipher.tryDecrypt(content);
    return plain === null ? { name: '' } : parseStoredColumn(plain);
}

const EMPTY_CARD: StoredCard = { title: '', description: '', checklist: [] };

export async function decryptCard(cipher: SdkCipher, content: string): Promise<StoredCard> {
    const plain = await cipher.tryDecrypt(content);
    return plain === null ? EMPTY_CARD : parseStoredCard(plain);
}

export function toColumn(row: ProjectColumnRow, payload: StoredColumn, sealed?: string | null): ProjectColumn {
    return projectColumnSchema.parse({
        ...(sealed === undefined ? {} : { sealed }),
        id: row.id,
        projectId: row.project_id,
        name: payload.name,
        sortOrder: row.sort_order,
        countsAsDone: row.counts_as_done === 1,
        wipLimit: row.wip_limit
    });
}

/** L'indice dans `PROJECT_PRIORITIES` est la valeur stockée (TINYINT). */
export function priorityFromDb(value: number): ProjectPriority {
    return PROJECT_PRIORITIES[value] ?? 'none';
}

export function priorityToDb(priority: ProjectPriority): number {
    const index = PROJECT_PRIORITIES.indexOf(priority);
    return index < 0 ? 0 : index;
}

/** La colonne d'un projet confidentiel : sa cellule, et un nom vide. */
export const toSealedColumn = (row: ProjectColumnRow): ProjectColumn =>
    toColumn(row, { name: '' }, cellOf(row.content));

export function toCard(row: ProjectCardRow, payload: StoredCard, unread: number, sealed?: string | null): ProjectCard {
    return projectCardSchema.parse({
        ...(sealed === undefined ? {} : { sealed }),
        id: row.id,
        projectId: row.project_id,
        columnId: row.column_id,
        title: payload.title,
        description: payload.description,
        checklist: payload.checklist,
        sortOrder: row.sort_order,
        priority: priorityFromDb(row.priority),
        authorUserId: row.author_user_id,
        assigneeUserId: row.assignee_user_id,
        startDate: row.start_date,
        dueDate: row.due_date,
        estimateMinutes: row.estimate_minutes,
        milestoneId: row.milestone_id,
        archived: row.archived_at !== null,
        archivedAt: row.archived_at,
        messageCount: row.message_count,
        unread,
        created: row.created,
        updated: row.updated
    });
}

/** La carte d'un projet confidentiel : sa cellule, et un corps vide. */
export const toSealedCard = (row: ProjectCardRow, unread: number): ProjectCard =>
    toCard(row, EMPTY_CARD, unread, cellOf(row.content));

// -------------------------------------------------------------------- jalons

export async function encryptMilestone(cipher: SdkCipher, payload: StoredMilestone): Promise<string> {
    return cipher.encrypt(JSON.stringify(payload));
}

/** Ne lève jamais : un jalon illisible reste sur la frise, sans son nom. */
export async function decryptMilestone(cipher: SdkCipher, content: string): Promise<StoredMilestone> {
    const plain = await cipher.tryDecrypt(content);
    return plain === null ? EMPTY_MILESTONE : parseStoredMilestone(plain);
}

const EMPTY_MILESTONE: StoredMilestone = { name: '', description: '', color: null };

export function toMilestone(
    row: ProjectMilestoneRow,
    payload: StoredMilestone,
    sealed?: string | null
): ProjectMilestone {
    return projectMilestoneSchema.parse({
        ...(sealed === undefined ? {} : { sealed }),
        id: row.id,
        projectId: row.project_id,
        name: payload.name,
        description: payload.description,
        dueDate: row.due_date,
        color: payload.color,
        reachedAt: row.reached_at,
        sortOrder: row.sort_order
    });
}

/** Le jalon d'un projet confidentiel : sa cellule, et un corps vide. */
export const toSealedMilestone = (row: ProjectMilestoneRow): ProjectMilestone =>
    toMilestone(row, EMPTY_MILESTONE, cellOf(row.content));

// --------------------------------------------------------------- historique

/** Ce à quoi un fait de l'histoire renvoie, pour que la frise sache quoi ouvrir. */
export interface EventRef {
    refType: 'card' | 'milestone';
    refId: number;
}

/**
 * Inscrit un fait dans l'histoire d'un projet OUVERT, chez lui : la ligne porte le
 * domicile du projet et son codec, même quand le geste vient d'une fenêtre.
 * L'acteur reste l'appelant, que l'espace d'origine nommera s'il le connaît. Ne
 * lève jamais, la mutation qui l'appelle a déjà eu lieu et perdre une ligne de
 * frise ne doit pas transformer un succès en erreur. Sans effet sur un projet
 * confidentiel, dont l'histoire s'écrit par {@link recordSealedEvents}.
 */
export async function recordEvent(
    ctx: Ctx,
    project: ProjectRow,
    event: {
        kind: ProjectEventKind;
        refType?: 'card' | 'milestone' | null;
        refId?: number | null;
        label: string;
        from?: string | null;
        to?: string | null;
    }
): Promise<void> {
    if (isSealed(ctx, project)) return;
    try {
        const payload: StoredEvent = {
            label: event.label,
            from: event.from ?? null,
            to: event.to ?? null
        };
        const cipher = await projectCipher(ctx, project);
        await ctx.repo.history.record({
            projectId: project.id,
            workspaceId: project.workspace_id,
            actorUserId: ctx.userId,
            kind: event.kind,
            refType: event.refType ?? null,
            refId: event.refId ?? null,
            content: await cipher.encrypt(JSON.stringify(payload))
        });
    } catch (e) {
        ctx.logger.warn({ err: e, projectId: project.id, kind: event.kind }, 'projects: événement non enregistré');
    }
}

/**
 * Les faits qu'un geste a le droit d'inscrire dans l'histoire d'un projet
 * confidentiel, contrôlés AVANT qu'il n'écrive : une cellule sous une clé périmée
 * doit refuser le geste, pas se perdre après lui. Sans objet sur un projet ouvert,
 * dont le serveur écrit l'histoire.
 */
export async function acceptEvents(
    ctx: Ctx,
    project: ProjectRow,
    events: readonly SealedEvent[] | undefined,
    allowed: readonly ProjectEventKind[]
): Promise<readonly SealedEvent[]> {
    const sent = events ?? [];
    if (!isSealed(ctx, project)) {
        if (sent.length > 0) assertForm(ctx, project, true);
        return [];
    }
    for (const event of sent) {
        if (!allowed.includes(event.kind)) {
            throw new FeatureError('validation', 'Ce geste n’inscrit pas ce fait dans l’histoire du projet.');
        }
        await ctx.clientTier.assertFresh(event.sealed);
    }
    return sent;
}

/** Range les faits d'un projet confidentiel, tels que le navigateur les a scellés. Ne lève jamais. */
export async function recordSealedEvents(
    ctx: Ctx,
    project: ProjectRow,
    events: readonly SealedEvent[],
    ref?: EventRef
): Promise<void> {
    for (const event of events) {
        try {
            await ctx.repo.history.record({
                projectId: project.id,
                workspaceId: project.workspace_id,
                actorUserId: ctx.userId,
                kind: event.kind,
                refType: ref?.refType ?? null,
                refId: ref?.refId ?? null,
                content: event.sealed
            });
        } catch (e) {
            ctx.logger.warn({ err: e, projectId: project.id, kind: event.kind }, 'projects: événement non enregistré');
        }
    }
}
