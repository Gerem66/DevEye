import { projectStatusSchema, type ProjectStatus } from '@deveye/types';
import { z } from 'zod';

import {
    PROJECT_CHECKLIST_LABEL_MAX_LENGTH,
    PROJECT_MAX_CHECKLIST_ITEMS,
    projectPrioritySchema,
    type ProjectChecklistItem
} from './board';
import { sealedCardSchema, sealedLineSchema, sealedProjectSchema } from './cells';
import { projectEventKindSchema, type ProjectEventKind } from './history';
import { projectMilestoneColorSchema, type ProjectMilestoneColor } from './plan';
import { projectTimelineZoomSchema, type ProjectTag, type ProjectTimelineZoom } from './project';

/**
 * Ce qu'un projet garde chiffré, et ce qui s'en tire. Un projet ouvert est
 * chiffré par le serveur ; un projet confidentiel par le navigateur, qui fait
 * alors ce que le serveur ne peut plus faire : relire un contenu enregistré,
 * horodater les sous-tâches, compter celles qui restent, écrire l'histoire du
 * projet. Les deux côtés passent par ce fichier, pour que rien ne diffère
 * entre un projet et l'autre.
 */

/** Le profil d'un projet : n'y vit que ce qui identifie. */
export interface StoredProject {
    title: string;
    /** URL de données de la vignette, ou chaîne vide. */
    icon: string;
    description: string;
    tags: ProjectTag[];
    version: string;
    timelineZoom: ProjectTimelineZoom;
}

export interface StoredColumn {
    name: string;
}

export interface StoredCard {
    title: string;
    description: string;
    checklist: ProjectChecklistItem[];
}

export interface StoredMilestone {
    name: string;
    description: string;
    color: ProjectMilestoneColor | null;
}

export interface StoredMessage {
    text: string;
}

export interface StoredEvent {
    label: string;
    from: string | null;
    to: string | null;
}

/**
 * Les colonnes posées d'office à la création : un tableau sans colonne est une
 * impasse, aucune carte ne peut y naître. La dernière porte `countsAsDone`, ce
 * qui rend l'avancement du projet calculable dès la première carte.
 */
export const PROJECT_DEFAULT_COLUMNS: readonly { name: string; countsAsDone: boolean }[] = [
    { name: 'À faire', countsAsDone: false },
    { name: 'En cours', countsAsDone: false },
    { name: 'Terminé', countsAsDone: true }
];

/** Ce qu'une ligne illisible montre : rien, plutôt que de disparaître. */
export const EMPTY_PROJECT: StoredProject = {
    title: '',
    icon: '',
    description: '',
    tags: [],
    version: '',
    timelineZoom: 'week'
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function parsed(plain: string): Record<string, unknown> | null {
    try {
        const value = JSON.parse(plain) as unknown;
        return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

/** `null` quand le contenu n'est pas lisible : un projet sans corps ne se montre pas vide. */
export function parseStoredProject(plain: string): StoredProject | null {
    const value = parsed(plain);
    if (!value) return null;
    const zoom = projectTimelineZoomSchema.safeParse(value.timelineZoom);
    return {
        title: text(value.title),
        icon: text(value.icon),
        description: text(value.description),
        tags: Array.isArray(value.tags) ? (value.tags as ProjectTag[]) : [],
        version: text(value.version),
        timelineZoom: zoom.success ? zoom.data : 'week'
    };
}

export function parseStoredColumn(plain: string): StoredColumn {
    return { name: text(parsed(plain)?.name) };
}

/** Une entrée non validée : chaque sous-tâche en sort complète, ou n'en sort pas. */
function parseChecklist(value: unknown): ProjectChecklistItem[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((raw): ProjectChecklistItem[] => {
        const item = (raw ?? {}) as Partial<ProjectChecklistItem>;
        if (typeof item.id !== 'string' || typeof item.label !== 'string') return [];
        const stamp = (v: unknown): number | null => (typeof v === 'number' ? v : null);
        return [
            {
                id: item.id,
                label: item.label.slice(0, PROJECT_CHECKLIST_LABEL_MAX_LENGTH),
                done: item.done === true,
                assigneeUserId: stamp(item.assigneeUserId),
                required: item.required === true,
                createdAt: stamp(item.createdAt),
                doneAt: stamp(item.doneAt),
                doneBy: stamp(item.doneBy)
            }
        ];
    });
}

export function parseStoredCard(plain: string): StoredCard {
    const value = parsed(plain);
    return {
        title: text(value?.title),
        description: text(value?.description),
        checklist: parseChecklist(value?.checklist)
    };
}

export function parseStoredMilestone(plain: string): StoredMilestone {
    const value = parsed(plain);
    return {
        name: text(value?.name),
        description: text(value?.description),
        color: projectMilestoneColorSchema
            .nullable()
            .catch(null)
            .parse(value?.color ?? null)
    };
}

export function parseStoredMessage(plain: string): StoredMessage {
    return { text: text(parsed(plain)?.text) };
}

export function parseStoredEvent(plain: string): StoredEvent {
    const value = parsed(plain);
    const side = (v: unknown): string | null => (typeof v === 'string' ? v : null);
    return { label: text(value?.label), from: side(value?.from), to: side(value?.to) };
}

/**
 * Les horodatages d'une liste de sous-tâches, recalculés contre la liste
 * enregistrée : ce que le brouillon en dit ne compte pas.
 */
export function stampChecklist(
    next: readonly ProjectChecklistItem[],
    saved: readonly ProjectChecklistItem[],
    userId: number,
    now: number
): ProjectChecklistItem[] {
    const before = new Map(saved.map((i) => [i.id, i]));
    return next.map((item) => {
        const old = before.get(item.id);
        const createdAt = old ? old.createdAt : now;
        if (!item.done) return { ...item, createdAt, doneAt: null, doneBy: null };
        return old?.done
            ? { ...item, createdAt, doneAt: old.doneAt, doneBy: old.doneBy }
            : { ...item, createdAt, doneAt: now, doneBy: userId };
    });
}

/** Les sous-tâches obligatoires encore ouvertes : ce qui retient une carte hors d'une colonne terminée. */
export function requiredOpenCount(checklist: readonly ProjectChecklistItem[]): number {
    return checklist.filter((i) => i.required && !i.done).length;
}

/** Un fait de l'histoire d'un projet, avant d'être chiffré. */
export interface ProjectEventText extends StoredEvent {
    kind: ProjectEventKind;
}

const fact = (
    kind: ProjectEventKind,
    label: string,
    from: string | null = null,
    to: string | null = null
): ProjectEventText => ({ kind, label, from, to });

/** Ce que chaque geste écrit dans l'histoire, dit une fois pour le serveur et pour le navigateur. */
export const projectEventText = {
    created: (title: string) => fact('projects.created', title),
    renamed: (from: string, to: string) => fact('projects.renamed', 'Projet renommé', from, to),
    status: (from: ProjectStatus, to: ProjectStatus) => fact('projects.status', 'Statut modifié', from, to),
    version: (from: string, to: string) => fact('projects.version', 'Version modifiée', from || null, to || null),
    archived: () => fact('projects.archived', 'Projet archivé'),
    restored: () => fact('projects.restored', 'Projet restauré'),
    cardArchived: (title: string) => fact('card.archived', title),
    cardRestored: (title: string) => fact('card.restored', title),
    columnPurged: (name: string, archived: number) => fact('column.purged', name, null, String(archived)),
    milestoneReached: (name: string) => fact('milestone.reached', name)
};

/**
 * Un fait que le navigateur inscrit dans l'histoire d'un projet confidentiel,
 * avec le geste qui le cause : le serveur ne saurait pas l'écrire, il ne lit
 * ni le titre renommé ni la carte archivée.
 */
export const sealedEventSchema = z.object({ kind: projectEventKindSchema, sealed: sealedLineSchema });
export type SealedEvent = z.infer<typeof sealedEventSchema>;
export const sealedEventsSchema = z.array(sealedEventSchema).max(4);

/** Le profil d'un projet confidentiel, tel que le navigateur l'envoie : sa cellule, et ce qui reste en clair. */
export const sealedProjectDraftSchema = z.object({
    sealed: sealedProjectSchema,
    status: projectStatusSchema,
    showOverview: z.boolean(),
    showTimeline: z.boolean(),
    startDate: z.number().int().nullable(),
    dueDate: z.number().int().nullable()
});
export type SealedProjectDraft = z.infer<typeof sealedProjectDraftSchema>;

export const sealedColumnDraftSchema = z.object({
    sealed: sealedLineSchema,
    countsAsDone: z.boolean(),
    wipLimit: z.number().int().positive().nullable()
});
export type SealedColumnDraft = z.infer<typeof sealedColumnDraftSchema>;

/**
 * `requiredOpenCount` est compté par le navigateur ({@link requiredOpenCount}) :
 * le serveur s'en sert pour retenir la carte hors d'une colonne terminée, sans
 * pouvoir le vérifier.
 */
export const sealedCardDraftSchema = z.object({
    sealed: sealedCardSchema,
    priority: projectPrioritySchema,
    assigneeUserId: z.number().int().positive().nullable(),
    startDate: z.number().int().nullable(),
    dueDate: z.number().int().nullable(),
    estimateMinutes: z.number().int().nonnegative().nullable(),
    requiredOpenCount: z.number().int().nonnegative().max(PROJECT_MAX_CHECKLIST_ITEMS)
});
export type SealedCardDraft = z.infer<typeof sealedCardDraftSchema>;

export const sealedMilestoneDraftSchema = z.object({
    sealed: sealedLineSchema,
    dueDate: z.number().int()
});
export type SealedMilestoneDraft = z.infer<typeof sealedMilestoneDraftSchema>;
