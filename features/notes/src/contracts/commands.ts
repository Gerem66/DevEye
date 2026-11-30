import { z } from 'zod';
import {
    listedNoteSchema,
    NOTE_FOLDER_MAX_LENGTH,
    noteFolderSchema,
    notePayloadSchema,
    noteRecordSchema,
    sealedNoteSchema
} from './domain';

const folderId = z.number().int().positive();

/**
 * Commandes des notes et de leurs dossiers.
 *
 * L'espace visé n'apparaît dans aucune entrée : il voyage sur l'enveloppe WS
 * (voir `protocol/envelope`) et le dispatcheur le résout avant le handler.
 * Un seul préfixe, `notes.`, celui de l'id de la feature ; les dossiers
 * passent en verbes camelCase derrière lui (`notes.folderAdd`).
 */

/**
 * Ce que le client écrit d'une note. Ordinaire, son contenu part en clair et le
 * serveur le chiffre sous la clé de l'espace ; privée, il part déjà scellé par
 * le navigateur, et le serveur ne voit ni titre ni corps.
 */
export const noteDraftSchema = z.discriminatedUnion('private', [
    z.object({ private: z.literal(false), folderId: folderId.nullable(), ...notePayloadSchema.shape }),
    z.object({ private: z.literal(true), folderId: folderId.nullable(), sealed: sealedNoteSchema })
]);
export type NoteDraftInput = z.infer<typeof noteDraftSchema>;

/**
 * Jamais verrouillée : une note ordinaire arrive résumée, une note privée par
 * sa cellule, ou sans rien tant que la session est verrouillée. `archived`
 * échange les deux ensembles disjoints : les notes actives (le défaut) ou les
 * archives, la plus récemment archivée d'abord.
 */
export const notesList = {
    command: 'notes.list' as const,
    input: z.object({ archived: z.boolean().optional() }),
    output: z.object({ notes: z.array(listedNoteSchema) })
};

/**
 * Count the **active** notes. Clear metadata only (private notes included,
 * nothing decrypted), so the widget always shows a number even when locked.
 */
export const notesCount = {
    command: 'notes.count' as const,
    input: z.object({}),
    output: z.object({ count: z.number().int().nonnegative() })
};

/**
 * Une note entière. Privée, elle demande la session déverrouillée : sinon le
 * serveur répond `locked`, et le client rouvre l'invite avant de réessayer.
 */
export const notesGet = {
    command: 'notes.get' as const,
    input: z.object({ noteId: z.number().int().positive() }),
    output: z.object({ note: noteRecordSchema })
};

export const notesAdd = {
    command: 'notes.add' as const,
    input: z.object({ note: noteDraftSchema }),
    output: z.object({ note: noteRecordSchema })
};

/**
 * Modifie une note. Toucher une note qui est privée, ou le devient, demande la
 * session déverrouillée. Le brouillon dit sous quelle forme le contenu
 * s'écrit : changer `private` fait passer la note d'un chiffrement à l'autre.
 */
export const notesEdit = {
    command: 'notes.edit' as const,
    input: z.object({
        noteId: z.number().int().positive(),
        note: noteDraftSchema
    }),
    output: z.object({ note: noteRecordSchema })
};

/**
 * Archive a note: it leaves the main list but nothing is destroyed. This is what
 * "supprimer" does in the UI; {@link notesDelete} is the deliberate second step.
 */
export const notesArchive = {
    command: 'notes.archive' as const,
    input: z.object({ noteId: z.number().int().positive() }),
    output: z.object({ noteId: z.number().int().positive() })
};

/** Bring an archived note back into the active list. */
export const notesRestore = {
    command: 'notes.restore' as const,
    input: z.object({ noteId: z.number().int().positive() }),
    output: z.object({ noteId: z.number().int().positive() })
};

/**
 * Destroy a note for good. Only ever accepted on an **archived** note (`conflict`
 * otherwise), so nothing can be lost in one click. Like archiving, it requires
 * the session to be unlocked when the note is private.
 */
export const notesDelete = {
    command: 'notes.delete' as const,
    input: z.object({ noteId: z.number().int().positive() }),
    output: z.object({ noteId: z.number().int().positive() })
};

/**
 * Lay out one folder: `noteIds` is its **complete** content in its final order
 * (lower index first), and every listed note is filed into `folderId` on the
 * way, so one command covers both reordering and moving across folders.
 * Never touches the encrypted body, so it works on masked private notes too.
 */
export const notesReorder = {
    command: 'notes.reorder' as const,
    input: z.object({
        folderId: folderId.nullable(),
        noteIds: z.array(z.number().int().positive()).min(1)
    }),
    output: z.object({
        folderId: folderId.nullable(),
        noteIds: z.array(z.number().int().positive())
    })
};

/** List the active workspace's folders (names decrypted server-side). */
export const notesFolderList = {
    command: 'notes.folderList' as const,
    input: z.object({}),
    output: z.object({ folders: z.array(noteFolderSchema) })
};

export const notesFolderAdd = {
    command: 'notes.folderAdd' as const,
    input: z.object({ name: z.string().min(1).max(NOTE_FOLDER_MAX_LENGTH) }),
    output: z.object({ folder: noteFolderSchema })
};

export const notesFolderRename = {
    command: 'notes.folderRename' as const,
    input: z.object({ folderId, name: z.string().min(1).max(NOTE_FOLDER_MAX_LENGTH) }),
    output: z.object({ folder: noteFolderSchema })
};

/** `folderIds` is the new full order (lower index = listed first). */
export const notesFolderReorder = {
    command: 'notes.folderReorder' as const,
    input: z.object({ folderIds: z.array(folderId).min(1) }),
    output: z.object({ folders: z.array(noteFolderSchema) })
};

/** Delete a folder; its notes are un-filed (folderId → null), not destroyed. */
export const notesFolderDelete = {
    command: 'notes.folderDelete' as const,
    input: z.object({ folderId }),
    output: z.object({ folderId })
};

export const notesCommands = [
    notesList,
    notesCount,
    notesGet,
    notesAdd,
    notesEdit,
    notesArchive,
    notesRestore,
    notesDelete,
    notesReorder,
    notesFolderList,
    notesFolderAdd,
    notesFolderRename,
    notesFolderReorder,
    notesFolderDelete
] as const;
