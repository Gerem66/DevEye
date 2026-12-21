import { sealedCellSchema } from '@deveye/types';
import { z } from 'zod';

/**
 * A note's body is a list of typed blocks. A `number` block's visible index is
 * derived from its position in the run of consecutive `number` blocks (not
 * stored). Inline emphasis (bold `**`, italic `*`, underline `__`,
 * strikethrough `~~`) and text colour (`{c:name}…{/c}`) stay as markers inside
 * a block's `text`, not as separate blocks.
 */

/**
 * Named colour palette for inline text colour and the block-level `color` of
 * a marker (bullet dot, ordinal, checkbox, divider rule). Named rather than a
 * free hex so the stored value stays tied to a palette token (`--note-<name>`,
 * declared by the module's stylesheet). Widen this enum to add a colour.
 */
export const noteColorSchema = z.enum(['red', 'orange', 'yellow', 'green', 'blue', 'purple']);

export type NoteColor = z.infer<typeof noteColorSchema>;

export const noteTextBlockSchema = z.object({
    type: z.literal('text'),
    text: z.string()
});

export const noteCheckBlockSchema = z.object({
    type: z.literal('check'),
    text: z.string(),
    done: z.boolean(),
    color: noteColorSchema.optional()
});

export const noteBulletBlockSchema = z.object({
    type: z.literal('bullet'),
    text: z.string(),
    color: noteColorSchema.optional()
});

export const noteNumberBlockSchema = z.object({
    type: z.literal('number'),
    text: z.string(),
    color: noteColorSchema.optional()
});

export const noteHeadingBlockSchema = z.object({
    type: z.literal('heading'),
    text: z.string(),
    level: z.number().int().min(1).max(5)
});

export const noteDividerBlockSchema = z.object({
    type: z.literal('divider'),
    color: noteColorSchema.optional()
});

export const noteBlockSchema = z.discriminatedUnion('type', [
    noteTextBlockSchema,
    noteCheckBlockSchema,
    noteBulletBlockSchema,
    noteNumberBlockSchema,
    noteHeadingBlockSchema,
    noteDividerBlockSchema
]);

export type NoteTextBlock = z.infer<typeof noteTextBlockSchema>;
export type NoteCheckBlock = z.infer<typeof noteCheckBlockSchema>;
export type NoteBulletBlock = z.infer<typeof noteBulletBlockSchema>;
export type NoteNumberBlock = z.infer<typeof noteNumberBlockSchema>;
export type NoteHeadingBlock = z.infer<typeof noteHeadingBlockSchema>;
export type NoteDividerBlock = z.infer<typeof noteDividerBlockSchema>;
export type NoteBlock = z.infer<typeof noteBlockSchema>;

/** Upper bounds, enforced both client- and server-side, to keep rows sane. */
export const NOTE_TITLE_MAX_LENGTH = 200;
export const NOTE_FOLDER_MAX_LENGTH = 80;
export const NOTE_BLOCK_TEXT_MAX_LENGTH = 5_000;
export const NOTE_MAX_BLOCKS = 500;

/**
 * `name` is stored encrypted with the open key, so the folder tree is readable
 * without a password; only the linkage (`folderId` on notes) is in clear.
 */
export const noteFolderSchema = z.object({
    id: z.number().int().positive(),
    name: z.string().max(NOTE_FOLDER_MAX_LENGTH),
    /** Lower comes first. */
    sortOrder: z.number().int().nonnegative()
});

export type NoteFolder = z.infer<typeof noteFolderSchema>;

/**
 * Vrai pour une note projetée depuis un autre espace : elle se lit et s'édite
 * comme les autres (réécrite chez elle, sous sa clé), mais n'a ni dossier ni
 * rang ici (`folderId: null`, rangée à la racine après les locales), et ne
 * peut être ni détruite ni passée en privé depuis cette fenêtre.
 */
const foreign = z.boolean();

/**
 * Ce qu'une note garde chiffré : son titre et son corps. Le reste (dossier,
 * rang, drapeau, dates) vit en clair sur la ligne, pour que le serveur liste,
 * groupe et range sans rien ouvrir.
 */
export const notePayloadSchema = z.object({
    title: z.string().max(NOTE_TITLE_MAX_LENGTH),
    blocks: z.array(noteBlockSchema).max(NOTE_MAX_BLOCKS)
});
export type NotePayload = z.infer<typeof notePayloadSchema>;

/** Le nom de la cellule d'une note privée : ce que le client passe à `cipher.seal` et `cipher.open`. */
export const NOTE_CELL = 'note';

/** La taille du contenu rangé d'une note, chiffré : la même borne pour une note ordinaire et pour une privée. */
export const NOTE_CONTENT_MAX_CHARS = 70_000;

/** Une note privée telle que le navigateur la scelle. */
export const sealedNoteSchema = sealedCellSchema.max(NOTE_CONTENT_MAX_CHARS);

/**
 * Une note ouverte, telle que l'écran la tient. Une note ordinaire est chiffrée
 * sous la clé de l'espace, que le serveur sait ouvrir seul : c'est ce qui laisse
 * la fonctionnalité s'afficher sans rien demander, et une note ordinaire se
 * projeter dans un autre espace. Une note **privée** est une cellule que le
 * navigateur scelle et rouvre : le serveur la range sans la lire.
 */
export const noteSchema = z.object({
    id: z.number().int().nonnegative(),
    title: z.string().max(NOTE_TITLE_MAX_LENGTH),
    folderId: z.number().int().positive().nullable(),
    blocks: z.array(noteBlockSchema).max(NOTE_MAX_BLOCKS),
    /** Rank within its folder; lower comes first. Only drag & drop changes it. */
    sortOrder: z.number().int().nonnegative(),
    private: z.boolean(),
    foreign,
    /** Epoch seconds. */
    updated: z.number().int().nonnegative(),
    created: z.number().int().nonnegative()
});

export type Note = z.infer<typeof noteSchema>;

/** Ce que le serveur sait d'une note sans l'ouvrir. */
const noteMeta = {
    id: z.number().int().nonnegative(),
    folderId: z.number().int().positive().nullable(),
    sortOrder: z.number().int().nonnegative(),
    foreign,
    /** Epoch seconds. */
    updated: z.number().int().nonnegative(),
    created: z.number().int().nonnegative()
};

/**
 * Une note telle que le serveur la rend : ouverte quand elle est ordinaire, et
 * sa cellule quand elle est privée. `sealed: null` : elle n'a pas encore été
 * chiffrée par le navigateur de son auteur.
 */
export const noteRecordSchema = z.discriminatedUnion('private', [
    z.object({ ...noteMeta, private: z.literal(false), ...notePayloadSchema.shape }),
    z.object({ ...noteMeta, private: z.literal(true), sealed: sealedNoteSchema.nullable() })
]);
export type NoteRecord = z.infer<typeof noteRecordSchema>;

/** Ce qu'une carte montre du contenu d'une note. */
export const noteDigestSchema = z.object({
    title: z.string(),
    preview: z.string(),
    checkTotal: z.number().int().nonnegative(),
    checkDone: z.number().int().nonnegative()
});
export type NoteDigest = z.infer<typeof noteDigestSchema>;

const NOTE_PREVIEW_MAX = 140;

/** Le premier texte non vide d'une note, coupé. */
export function notePreview(blocks: readonly NoteBlock[]): string {
    for (const block of blocks) {
        const text = 'text' in block ? block.text.trim() : '';
        if (text) return text.length > NOTE_PREVIEW_MAX ? `${text.slice(0, NOTE_PREVIEW_MAX)}…` : text;
    }
    return '';
}

/**
 * Le résumé d'un contenu ouvert : le serveur le calcule pour une note
 * ordinaire, le navigateur pour une note privée, par ce même code.
 */
export function digestNote(payload: NotePayload): NoteDigest {
    const checks = payload.blocks.filter((b): b is NoteCheckBlock => b.type === 'check');
    return {
        title: payload.title,
        preview: notePreview(payload.blocks),
        checkTotal: checks.length,
        checkDone: checks.filter((b) => b.done).length
    };
}

const listedMeta = {
    ...noteMeta,
    /** Epoch seconds, or `null` while the note is active. */
    archivedAt: z.number().int().nonnegative().nullable()
};

/**
 * Une note dans la liste que le serveur rend. Une note ordinaire arrive
 * résumée. Une note privée arrive par sa cellule, que le navigateur ouvre et
 * résume ; sans cellule, `locked` dit que la session est verrouillée, et son
 * absence que la note attend encore d'être chiffrée par le navigateur.
 */
export const listedNoteSchema = z.discriminatedUnion('private', [
    z.object({ ...listedMeta, private: z.literal(false), ...noteDigestSchema.shape }),
    z.object({ ...listedMeta, private: z.literal(true), sealed: sealedNoteSchema.nullable(), locked: z.boolean() })
]);
export type ListedNote = z.infer<typeof listedNoteSchema>;

/** Pourquoi une carte ne montre rien d'une note privée. */
export type NoteMask =
    /** La session est verrouillée, ou cet onglet n'a pas ses clés : le mot de passe l'ouvre. */
    | 'locked'
    /** Elle n'a pas encore été chiffrée par le navigateur de son auteur. */
    | 'waiting'
    /** Sa cellule ne s'ouvre avec aucune des clés que ce navigateur tient. */
    | 'unreadable';

/** Une note dans la liste, telle que l'écran la tient. */
export interface NoteSummary {
    id: number;
    title: string;
    folderId: number | null;
    sortOrder: number;
    /** Absent d'une note masquée. */
    preview?: string;
    checkTotal: number;
    checkDone: number;
    private: boolean;
    /** Rien de son contenu n'a été ouvert ici : `mask` dit pourquoi. */
    masked: boolean;
    mask?: NoteMask;
    foreign: boolean;
    /** Epoch seconds, or `null` while the note is active. */
    archivedAt: number | null;
    updated: number;
    created: number;
}

export interface NoteRow {
    id: number;
    user_id: number;
    /** L'espace qui détient la note : celui dont la clé la déchiffre. */
    workspace_id: number;
    folder_id: number | null;
    /** Le contenu chiffré (titre et blocs) : une cellule du navigateur quand `is_private`, sous la clé ouverte de l'espace sinon. */
    content: string;
    sort_order: number;
    is_private: number;
    /** `NULL` while active. Only an archived note can be destroyed for good. */
    archived_at: number | null;
    updated: number;
    created: number;
}

export interface NoteFolderRow {
    id: number;
    user_id: number;
    workspace_id: number;
    /** Encrypted JSON payload (`{ name }`). */
    content: string;
    sort_order: number;
    created: number;
}
