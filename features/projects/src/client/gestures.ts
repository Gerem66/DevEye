import { withSecrecy } from 'deveye-sdk-client';
import type { ClientCipher } from '@deveye/types/sdk/client';

import {
    PROJECT_DEFAULT_COLUMNS,
    projectEventText,
    type MyTask,
    type Project,
    type ProjectCard,
    type ProjectCardDep,
    type ProjectCardDraft,
    type ProjectColumn,
    type ProjectDraft,
    type ProjectEvent,
    type ProjectEventText,
    type ProjectMessage,
    type ProjectMilestone,
    type ProjectMilestoneDraft,
    type ProjectSecurityTier,
    type ProjectSummary
} from '../contracts/domain';

import { api } from './api';
import {
    hasWaiting,
    isSealed,
    openCard,
    openColumn,
    openEvent,
    openMessage,
    openMilestone,
    openProject,
    openSummaries,
    sealCardDraft,
    sealColumnDraft,
    sealEvents,
    sealMessage,
    sealMilestoneDraft,
    sealProjectDraft,
    whySealed
} from './sealed';

/**
 * Les gestes des écrans sur un projet, ouvert ou confidentiel. Un projet ouvert
 * parle au serveur en clair. Un projet confidentiel passe par les clés de ce
 * navigateur : ce qui part est scellé ici, ce qui revient s'ouvre ici, et
 * l'écran ne voit jamais la différence.
 *
 * Le chiffre est demandé pour chaque geste, avant l'envoi : c'est lui qui
 * redemande le mot de passe à un onglet sans clés, et son invite ouvre aussi la
 * session, si bien qu'un compte qui le redonne à chaque action ne le donne
 * qu'une fois.
 */

/**
 * Ce qu'un geste a besoin de savoir du projet qu'il vise. Une écriture doit
 * savoir s'il est confidentiel, pour choisir la forme de ce qu'elle envoie.
 * Une lecture peut l'ignorer (un panneau qui ne tient que l'identifiant) : ce
 * qui revient le dit.
 */
export interface ProjectRef {
    id: number;
    securityTier?: ProjectSecurityTier;
}

const confidential = (project: { securityTier?: ProjectSecurityTier }): boolean => project.securityTier === 'guarded';

/** Un projet confidentiel vit dans l'espace personnel : sous les clés du compte. */
const keys = (): Promise<ClientCipher> => api.clientCipher({ scope: 'account' });
const heldKeys = (): Promise<ClientCipher | null> => api.peekClientCipher({ scope: 'account' });

/** Un refus que l'écran dit tel quel. */
class SealedProjectError extends Error {
    readonly code = 'conflict';
}

const now = (): number => Math.floor(Date.now() / 1000);

/**
 * Les clés d'une lecture : celles que le geste tient déjà (`held`), sinon
 * demandées d'avance quand on sait le projet confidentiel, ce qui ne fait
 * qu'une invite, sinon seulement si ce qui revient porte des cellules.
 */
async function readerKeys(
    ref: { securityTier?: ProjectSecurityTier },
    held?: ClientCipher
): Promise<(items: readonly { sealed?: string | null }[]) => Promise<ClientCipher | null>> {
    const ahead = held ?? (confidential(ref) ? await keys() : null);
    return async (items) => ahead ?? (items.some(isSealed) ? keys() : null);
}

// ------------------------------------------------------------- portefeuille

/**
 * Le portefeuille. Sans `cipher`, rien n'est demandé : les projets
 * confidentiels d'un onglet sans clés y figurent masqués. Avec les clés en
 * main, un projet qui attend encore d'être chiffré par ce navigateur laisse
 * d'abord finir cette conversion.
 */
export async function listProjects(archived: boolean, cipher?: ClientCipher): Promise<ProjectSummary[]> {
    const held = cipher ?? (await heldKeys());
    let { projects } = await api.send('projects.list', { archived });
    if (!cipher && held && hasWaiting(projects)) {
        await keys();
        ({ projects } = await api.send('projects.list', { archived }));
    }
    return openSummaries(held, projects);
}

/** Les clés de ce navigateur, demandées pour révéler les projets masqués. */
export const projectKeys = keys;

/**
 * Un projet en entier. Lève, avec sa raison, quand il ne s'ouvre pas ici. Qui
 * sait déjà le projet confidentiel le dit (`securityTier`) : ses clés sont
 * alors demandées avant la lecture, en une seule invite.
 */
export async function getProject(ref: ProjectRef, held?: ClientCipher): Promise<Project> {
    const cipherFor = await readerKeys(ref, held);
    const { project } = await withSecrecy(() => api.send('projects.get', { projectId: ref.id }));
    const opened = await openProject(await cipherFor([project]), project);
    if (isSealed(opened)) throw new SealedProjectError(whySealed(opened));
    return opened;
}

export async function addProject(draft: ProjectDraft, securityTier: ProjectSecurityTier): Promise<void> {
    if (securityTier === 'open') {
        await api.send('projects.add', { securityTier, project: draft });
        return;
    }
    const cipher = await keys();
    const input = {
        securityTier,
        project: await sealProjectDraft(cipher, draft, ''),
        columns: await Promise.all(
            PROJECT_DEFAULT_COLUMNS.map((column) => sealColumnDraft(cipher, { ...column, wipLimit: null }))
        ),
        events: await sealEvents(cipher, [projectEventText.created(draft.title)])
    };
    await withSecrecy(() => api.send('projects.add', input));
}

export async function updateProject(previous: Project, draft: ProjectDraft): Promise<Project> {
    if (!confidential(previous)) {
        return (await api.send('projects.update', { projectId: previous.id, project: draft })).project;
    }
    const cipher = await keys();
    const facts: ProjectEventText[] = [];
    if (previous.title !== draft.title) facts.push(projectEventText.renamed(previous.title, draft.title));
    if (previous.status !== draft.status) facts.push(projectEventText.status(previous.status, draft.status));
    const input = {
        projectId: previous.id,
        project: await sealProjectDraft(cipher, draft, previous.version),
        events: await sealEvents(cipher, facts)
    };
    const { project } = await withSecrecy(() => api.send('projects.update', input));
    return openProject(cipher, project);
}

export async function setProjectArchived(ref: ProjectRef, archived: boolean): Promise<void> {
    const fact = archived ? projectEventText.archived() : projectEventText.restored();
    const events = confidential(ref) ? await sealEvents(await keys(), [fact]) : undefined;
    await withSecrecy(() =>
        api.send(archived ? 'projects.archive' : 'projects.restore', { projectId: ref.id, events })
    );
}

// ------------------------------------------------------------------ tableau

/** `confidential` : ce tableau est fait de cellules, donc son projet est confidentiel. */
export async function loadBoard(
    ref: ProjectRef,
    archived = false,
    held?: ClientCipher
): Promise<{ columns: ProjectColumn[]; cards: ProjectCard[]; confidential: boolean }> {
    const cipherFor = await readerKeys(ref, held);
    const board = await withSecrecy(() => api.send('projects.board', { projectId: ref.id, archived }));
    const cells = [...board.columns, ...board.cards];
    const cipher = await cipherFor(cells);
    return {
        columns: await Promise.all(board.columns.map((column) => openColumn(cipher, column))),
        cards: await Promise.all(board.cards.map((card) => openCard(cipher, card))),
        confidential: confidential(ref) || cells.some(isSealed)
    };
}

export async function loadPlan(
    ref: ProjectRef,
    held?: ClientCipher
): Promise<{ milestones: ProjectMilestone[]; deps: ProjectCardDep[] }> {
    const cipherFor = await readerKeys(ref, held);
    const plan = await withSecrecy(() => api.send('projects.plan', { projectId: ref.id }));
    const cipher = await cipherFor(plan.milestones);
    return {
        milestones: await Promise.all(plan.milestones.map((milestone) => openMilestone(cipher, milestone))),
        deps: plan.deps
    };
}

/** Ce que la fiche d'un projet affiche : son tableau et sa frise. */
export interface ProjectSheet {
    columns: ProjectColumn[];
    cards: ProjectCard[];
    milestones: ProjectMilestone[];
    deps: ProjectCardDep[];
}

export async function loadSheet(ref: ProjectRef, held?: ClientCipher): Promise<ProjectSheet> {
    const [board, plan] = await Promise.all([loadBoard(ref, false, held), loadPlan(ref, held)]);
    return { columns: board.columns, cards: board.cards, milestones: plan.milestones, deps: plan.deps };
}

/**
 * Un projet qu'on ouvre. Confidentiel, sa fiche arrive avec lui : tout part
 * ensemble sous les mêmes clés, et un compte qui redonne son mot de passe à
 * chaque action ne le donne qu'une fois pour l'ouvrir. `held` : les clés que
 * le geste a déjà demandées.
 */
export async function openSheet(
    ref: ProjectRef,
    held?: ClientCipher
): Promise<{ project: Project; sheet: ProjectSheet | null }> {
    if (!confidential(ref)) return { project: await getProject(ref), sheet: null };
    const cipher = held ?? (await keys());
    const [project, sheet] = await Promise.all([getProject(ref, cipher), loadSheet(ref, cipher)]);
    return { project, sheet };
}

/** `column` : celle qu'on modifie, ou `null` pour en ajouter une. */
export async function saveColumn(
    ref: ProjectRef,
    column: ProjectColumn | null,
    draft: { name: string; countsAsDone: boolean; wipLimit: number | null }
): Promise<void> {
    const cipher = confidential(ref) ? await keys() : null;
    const body = cipher ? await sealColumnDraft(cipher, draft) : draft;
    await withSecrecy(() =>
        column
            ? api.send('projects.columnUpdate', { columnId: column.id, ...body })
            : api.send('projects.columnAdd', { projectId: ref.id, ...body })
    );
}

/** Vide une colonne dans l'archive. `held` : les cartes qu'elle porte, pour l'histoire. */
export async function purgeColumn(ref: ProjectRef, column: ProjectColumn, held: number): Promise<void> {
    const events = confidential(ref)
        ? await sealEvents(await keys(), [projectEventText.columnPurged(column.name, held)])
        : undefined;
    await withSecrecy(() => api.send('projects.columnPurge', { columnId: column.id, events }));
}

/** `target` : la carte qu'on modifie, ou la colonne où en poser une. Rend l'identifiant de la carte. */
export async function saveCard(
    ref: ProjectRef,
    target: ProjectCard | number,
    draft: ProjectCardDraft,
    userId: number
): Promise<number> {
    const previous = typeof target === 'number' ? null : target;
    const card = confidential(ref)
        ? (await sealCardDraft(await keys(), draft, previous?.checklist ?? [], userId, now())).draft
        : draft;
    const res = await withSecrecy(() =>
        previous
            ? api.send('projects.cardUpdate', { cardId: previous.id, card })
            : api.send('projects.cardAdd', { projectId: ref.id, columnId: target as number, card })
    );
    return res.card.id;
}

export async function setCardArchived(ref: ProjectRef, card: ProjectCard, archived: boolean): Promise<void> {
    const fact = archived ? projectEventText.cardArchived(card.title) : projectEventText.cardRestored(card.title);
    const events = confidential(ref) ? await sealEvents(await keys(), [fact]) : undefined;
    await withSecrecy(() =>
        api.send(archived ? 'projects.cardArchive' : 'projects.cardRestore', { cardId: card.id, events })
    );
}

// -------------------------------------------------------------------- frise

/** `milestone` : celui qu'on modifie, ou `null` pour en poser un. */
export async function saveMilestone(
    ref: ProjectRef,
    milestone: ProjectMilestone | null,
    draft: ProjectMilestoneDraft
): Promise<void> {
    const body = confidential(ref) ? await sealMilestoneDraft(await keys(), draft) : draft;
    await withSecrecy(() =>
        milestone
            ? api.send('projects.milestoneUpdate', { milestoneId: milestone.id, milestone: body })
            : api.send('projects.milestoneAdd', { projectId: ref.id, milestone: body })
    );
}

export async function setMilestoneReached(
    ref: ProjectRef,
    milestone: ProjectMilestone,
    reached: boolean
): Promise<ProjectMilestone> {
    const cipher = confidential(ref) ? await keys() : null;
    const events =
        cipher && reached ? await sealEvents(cipher, [projectEventText.milestoneReached(milestone.name)]) : undefined;
    const res = await withSecrecy(() =>
        api.send('projects.milestoneSetReached', { milestoneId: milestone.id, reached, events })
    );
    return openMilestone(cipher, res.milestone);
}

// --------------------------------------------------------------- discussion

/** `sealed` : la carte est celle d'un projet confidentiel. */
export async function listMessages(
    sealed: boolean,
    cardId: number,
    before?: number
): Promise<{ messages: ProjectMessage[]; hasMore: boolean }> {
    const cipher = sealed ? await keys() : null;
    const page = await withSecrecy(() =>
        api.send('projects.messageList', before === undefined ? { cardId } : { cardId, before })
    );
    return {
        messages: await Promise.all(page.messages.map((message) => openMessage(cipher, message))),
        hasMore: page.hasMore
    };
}

export async function sendMessage(
    sealed: boolean,
    cardId: number,
    text: string,
    mentions: number[]
): Promise<ProjectMessage> {
    const cipher = sealed ? await keys() : null;
    const input = cipher ? { cardId, sealed: await sealMessage(cipher, text), mentions } : { cardId, text, mentions };
    const { message } = await withSecrecy(() => api.send('projects.messageSend', input));
    return openMessage(cipher, message);
}

// --------------------------------------------------------------- historique

export async function listEvents(
    ref: ProjectRef,
    before?: number
): Promise<{ events: ProjectEvent[]; hasMore: boolean }> {
    const cipherFor = await readerKeys(ref);
    const page = await withSecrecy(() =>
        api.send('projects.eventList', before === undefined ? { projectId: ref.id } : { projectId: ref.id, before })
    );
    const cipher = await cipherFor(page.events);
    return {
        events: await Promise.all(page.events.map((event) => openEvent(cipher, event))),
        hasMore: page.hasMore
    };
}

// --------------------------------------------------------------- mes tâches

/**
 * Mes tâches, tous projets confondus, sans rien demander : la tâche d'un
 * projet confidentiel dont l'onglet n'a pas les clés reste masquée.
 */
export async function listMyTasks(): Promise<MyTask[]> {
    const { tasks } = await api.send('projects.myTasks', {});
    if (!tasks.some((task) => isSealed(task.card))) return tasks;
    const cipher = await heldKeys();
    return Promise.all(
        tasks.map(async (task): Promise<MyTask> => {
            if (!isSealed(task.card)) return task;
            const card = await openCard(cipher, task.card);
            const { projectSealed, ...rest } = task;
            const profile = await openProject(cipher, { sealed: projectSealed ?? null, title: '' } as Project);
            return { ...rest, card, projectTitle: profile.title, masked: task.masked || isSealed(card) };
        })
    );
}
