import type { ClientCipher } from '@deveye/types/sdk/client';

import {
    parseStoredCard,
    parseStoredColumn,
    parseStoredEvent,
    parseStoredMessage,
    parseStoredMilestone,
    parseStoredProject,
    PROJECT_CELL,
    requiredOpenCount,
    stampChecklist,
    type Project,
    type ProjectCard,
    type ProjectCardDraft,
    type ProjectChecklistItem,
    type ProjectColumn,
    type ProjectDraft,
    type ProjectEvent,
    type ProjectEventText,
    type ProjectMessage,
    type ProjectMilestone,
    type ProjectMilestoneDraft,
    type ProjectSummary,
    type SealedCardDraft,
    type SealedColumnDraft,
    type SealedEvent,
    type SealedMilestoneDraft,
    type SealedProjectDraft,
    type StoredCard,
    type StoredProject
} from '../contracts/domain';

/**
 * Un projet confidentiel tel que ce navigateur le lit et l'écrit. Le serveur
 * n'en rend que des cellules, et n'en reçoit pas d'autre : c'est ici qu'elles
 * s'ouvrent pour remplir ce que l'écran affiche, et qu'un brouillon se scelle
 * avant de partir, avec ce que le serveur calcule lui-même pour un projet
 * ouvert (les horodatages des sous-tâches, le compte de celles qui restent).
 *
 * Un objet d'un projet ouvert n'a pas de cellule : il traverse tel quel.
 */

type Opener = Pick<ClientCipher, 'tryOpen'>;
type Sealer = Pick<ClientCipher, 'seal'>;
type Sealed = { sealed?: string | null };

/**
 * Remplit un objet depuis sa cellule. Ouvert, il perd sa cellule ; sinon il la
 * garde et reste vide : `isSealed` le dit, et l'écran le montre sans contenu
 * plutôt que de le faire disparaître.
 */
async function fill<D extends Sealed, P>(
    cipher: Opener | null,
    dto: D,
    label: string,
    parse: (plain: string) => P | null,
    merge: (payload: P) => Partial<D>
): Promise<D> {
    if (dto.sealed === undefined || dto.sealed === null || !cipher) return dto;
    const plain = await cipher.tryOpen(dto.sealed, label);
    const payload = plain === null ? null : parse(plain);
    if (payload === null) return dto;
    const { sealed: _sealed, ...rest } = dto;
    void _sealed;
    return { ...rest, ...merge(payload) } as D;
}

/** Rien de cet objet n'a été ouvert : sa cellule attend ses clés, ou n'existe pas encore. */
export const isSealed = (dto: Sealed): boolean => dto.sealed !== undefined;

export const openProject = (cipher: Opener | null, project: Project): Promise<Project> =>
    fill(cipher, project, PROJECT_CELL.project, parseStoredProject, (p) => p);

/** Le portefeuille : un projet dont la cellule ne s'est pas ouverte y figure masqué. */
export async function openSummaries(
    cipher: Opener | null,
    summaries: readonly ProjectSummary[]
): Promise<ProjectSummary[]> {
    return Promise.all(
        summaries.map(async (summary) => {
            const project = await openProject(cipher, summary.project);
            return { ...summary, project, masked: summary.masked || isSealed(project) };
        })
    );
}

/** Y a-t-il un projet que le navigateur doit encore chiffrer : une cellule absente d'une session déverrouillée ? */
export const hasWaiting = (summaries: readonly ProjectSummary[]): boolean =>
    summaries.some((s) => !s.masked && s.project.sealed === null);

/** Pourquoi un projet rendu par le serveur ne s'ouvre pas ici, en une phrase. */
export function whySealed(project: Project): string {
    return project.sealed === null
        ? 'Ce projet attend encore d’être chiffré par ce navigateur : reconnectez-vous, puis rouvrez les projets.'
        : 'Ce projet ne s’ouvre pas avec les clés de ce navigateur : sa clé s’est perdue avec un mot de passe oublié.';
}

export const openColumn = (cipher: Opener | null, column: ProjectColumn): Promise<ProjectColumn> =>
    fill(cipher, column, PROJECT_CELL.column, parseStoredColumn, (p) => p);

export const openCard = (cipher: Opener | null, card: ProjectCard): Promise<ProjectCard> =>
    fill(cipher, card, PROJECT_CELL.card, parseStoredCard, (p) => p);

export const openMilestone = (cipher: Opener | null, milestone: ProjectMilestone): Promise<ProjectMilestone> =>
    fill(cipher, milestone, PROJECT_CELL.milestone, parseStoredMilestone, (p) => p);

export const openMessage = (cipher: Opener | null, message: ProjectMessage): Promise<ProjectMessage> =>
    fill(cipher, message, PROJECT_CELL.message, parseStoredMessage, (p) => p);

export const openEvent = (cipher: Opener | null, event: ProjectEvent): Promise<ProjectEvent> =>
    fill(cipher, event, PROJECT_CELL.event, parseStoredEvent, (p) => p);

const seal = (cipher: Sealer, value: unknown, label: string): Promise<string> =>
    cipher.seal(JSON.stringify(value), label);

/** Le profil scellé en entier, version comprise : le brouillon ne la porte pas, le navigateur la tient. */
export async function sealProjectDraft(
    cipher: Sealer,
    draft: ProjectDraft,
    version: string
): Promise<SealedProjectDraft> {
    const stored: StoredProject = {
        title: draft.title,
        icon: draft.icon,
        description: draft.description,
        tags: draft.tags,
        version,
        timelineZoom: draft.timelineZoom
    };
    return {
        sealed: await seal(cipher, stored, PROJECT_CELL.project),
        status: draft.status,
        showOverview: draft.showOverview,
        showTimeline: draft.showTimeline,
        startDate: draft.startDate,
        dueDate: draft.dueDate
    };
}

export async function sealColumnDraft(
    cipher: Sealer,
    draft: { name: string; countsAsDone: boolean; wipLimit: number | null }
): Promise<SealedColumnDraft> {
    return {
        sealed: await seal(cipher, { name: draft.name }, PROJECT_CELL.column),
        countsAsDone: draft.countsAsDone,
        wipLimit: draft.wipLimit
    };
}

/**
 * Une carte scellée. Les horodatages de ses sous-tâches sont recalculés contre
 * la liste enregistrée, et les obligatoires encore ouvertes comptées : ce que
 * le serveur fait pour un projet ouvert.
 */
export async function sealCardDraft(
    cipher: Sealer,
    draft: ProjectCardDraft,
    saved: readonly ProjectChecklistItem[],
    userId: number,
    now: number
): Promise<{ draft: SealedCardDraft; stored: StoredCard }> {
    const stored: StoredCard = {
        title: draft.title,
        description: draft.description,
        checklist: stampChecklist(draft.checklist, saved, userId, now)
    };
    return {
        stored,
        draft: {
            sealed: await seal(cipher, stored, PROJECT_CELL.card),
            priority: draft.priority,
            assigneeUserId: draft.assigneeUserId,
            startDate: draft.startDate,
            dueDate: draft.dueDate,
            estimateMinutes: draft.estimateMinutes,
            requiredOpenCount: requiredOpenCount(stored.checklist)
        }
    };
}

export async function sealMilestoneDraft(cipher: Sealer, draft: ProjectMilestoneDraft): Promise<SealedMilestoneDraft> {
    const { dueDate, ...stored } = draft;
    return { sealed: await seal(cipher, stored, PROJECT_CELL.milestone), dueDate };
}

export const sealMessage = (cipher: Sealer, text: string): Promise<string> =>
    seal(cipher, { text }, PROJECT_CELL.message);

/** Les faits d'un geste, scellés pour l'histoire du projet. */
export function sealEvents(cipher: Sealer, events: readonly ProjectEventText[]): Promise<SealedEvent[]> {
    return Promise.all(
        events.map(async ({ kind, ...text }) => ({ kind, sealed: await seal(cipher, text, PROJECT_CELL.event) }))
    );
}
