import { sealedKid } from '@deveye/types/crypto';
import {
    digestNote,
    NOTE_CONTENT_MAX_CHARS,
    noteFolderSchema,
    noteRecordSchema,
    type ListedNote,
    type NoteFolder,
    type NoteFolderRow,
    type NotePayload,
    type NoteRecord,
    type NoteRow
} from '../contracts/domain';
import { FeatureError, type SdkCipher, type SdkFeatureContext, type SdkShareScope } from '@deveye/types/sdk/server';

import type { NotesRepo } from './repo';

export type Ctx = SdkFeatureContext<NotesRepo>;

/** La lecture est le défaut du SDK : seules les écritures déclarent leur niveau. */
export const WRITE = { level: 'write' } as const;

/**
 * Le codec du corps d'une note ordinaire existante. Elle peut être projetée
 * depuis un autre espace : elle reste chiffrée sous la clé ouverte de cet
 * espace-là, que `scope.cipherFor` rend ; la déchiffrer avec la clé d'ici
 * donnerait une ligne illisible, prise pour corrompue. Une note privée n'a pas
 * de codec ici : le navigateur seul l'ouvre.
 */
export function bodyCipher(scope: SdkShareScope, row: NoteRow): Promise<SdkCipher> {
    return scope.cipherFor(String(row.id));
}

/** Vrai quand la note vient d'un autre espace, qui la projette ici. */
export function isForeign(ctx: Ctx, row: NoteRow): boolean {
    return row.workspace_id !== ctx.workspaceId;
}

/** Throws `not_found` for a folder of another workspace: a note only lives in a folder of its own. */
export async function resolveFolderId(ctx: Ctx, folderId: number | null): Promise<number | null> {
    if (folderId === null) return null;
    const folder = await ctx.repo.findFolder(folderId, ctx.workspaceId);
    if (!folder) throw new FeatureError('not_found', 'Folder not found');
    return folderId;
}

/**
 * Une note visible depuis cet espace : la sienne, ou une projetée ici.
 * `ctx.items.assert` refuse en plus celles qu'une restriction de rôle masque
 * ou passe en lecture seule.
 */
export async function loadNote(ctx: Ctx, noteId: number, level: 'read' | 'write' = 'read'): Promise<NoteRow> {
    const row = await ctx.repo.findVisible(noteId, ctx.workspaceId);
    if (!row) throw new FeatureError('not_found', 'Note not found');
    await ctx.items.assert(String(noteId), level);
    return row;
}

/**
 * Dans un espace partagé les deux étages utilisent la clé de l'espace, lisible
 * par tout membre : une note « privée » y serait lisible par tous, trompeuse
 * pour son auteur. Refus explicite plutôt que retombée silencieuse sur
 * « publique ».
 */
export function assertPrivateAllowed(ctx: Ctx, isPrivate: boolean): void {
    if (!isPrivate || ctx.workspace.kind === 'personal') return;
    throw new FeatureError(
        'validation',
        'Une note privée n’existe que dans votre espace personnel : dans un espace partagé, ' +
            'elle serait lisible par tous les membres.'
    );
}

const LOCKED = 'Password encryption is locked; unlock with your password';

/**
 * Le serveur ne lit pas une note privée, mais il en garde la porte : une
 * session verrouillée n'en écrit pas. Lève `locked`, et le client rouvre
 * l'invite. Sans effet pour un compte sans chiffrement par mot de passe.
 */
export async function assertUnlocked(ctx: Ctx): Promise<void> {
    if (!(await ctx.secrecy.isUnlocked())) throw new FeatureError('locked', LOCKED);
}

/**
 * Modifier, archiver ou détruire ne demande jamais de lire le corps : sans
 * cette porte, une session verrouillée écraserait ou détruirait une note
 * privée qu'elle ne peut pas voir.
 */
export async function assertPrivateUnlocked(ctx: Ctx, row: NoteRow): Promise<void> {
    if (row.is_private === 1) await assertUnlocked(ctx);
}

/** Chiffre le contenu d'une note ordinaire, et refuse ce que la ligne ne rangerait pas. */
export async function encryptPayload(cipher: SdkCipher, payload: NotePayload): Promise<string> {
    return assertFits(await cipher.encrypt(JSON.stringify({ title: payload.title, blocks: payload.blocks })));
}

export function assertFits(content: string): string {
    if (content.length > NOTE_CONTENT_MAX_CHARS) {
        throw new FeatureError('validation', 'Cette note est trop longue pour être enregistrée.');
    }
    return content;
}

function parsePayload(plain: string): NotePayload | null {
    try {
        const parsed = JSON.parse(plain) as Partial<NotePayload>;
        return {
            title: typeof parsed.title === 'string' ? parsed.title : '',
            blocks: Array.isArray(parsed.blocks) ? parsed.blocks : []
        };
    } catch {
        return null;
    }
}

export async function decryptPayload(cipher: SdkCipher, content: string): Promise<NotePayload | null> {
    return parsePayload(await cipher.decrypt(content));
}

/** Non-throwing variant for list paths, where one bad row must not fail all. */
export async function tryDecryptPayload(cipher: SdkCipher, content: string): Promise<NotePayload | null> {
    const plain = await cipher.tryDecrypt(content);
    return plain === null ? null : parsePayload(plain);
}

/** La cellule d'une note privée ; `null` tant que son contenu est resté sous l'étage d'où il vient. */
export const cellOf = (row: NoteRow): string | null => (sealedKid(row.content) === null ? null : row.content);

/** `foreign` neutralise le dossier : il désigne un dossier de l'espace d'origine, inconnu ici. */
const metaOf = (row: NoteRow, foreign: boolean) => ({
    id: row.id,
    folderId: foreign ? null : row.folder_id,
    sortOrder: row.sort_order,
    foreign,
    updated: row.updated,
    created: row.created
});

export function toRecord(row: NoteRow, payload: NotePayload, foreign: boolean): NoteRecord {
    return noteRecordSchema.parse({
        ...metaOf(row, foreign),
        private: false,
        title: payload.title,
        blocks: payload.blocks
    });
}

/** Une note privée n'est jamais projetée : elle n'est visible que chez elle. */
export function toSealedRecord(row: NoteRow): NoteRecord {
    return { ...metaOf(row, false), private: true, sealed: cellOf(row) };
}

export function toListed(row: NoteRow, payload: NotePayload, foreign: boolean): ListedNote {
    return { ...metaOf(row, foreign), archivedAt: row.archived_at, private: false, ...digestNote(payload) };
}

/**
 * Une note privée dans la liste : sa cellule session déverrouillée, rien
 * sinon. `folderId` est une colonne claire, elle reste donc dans son dossier.
 */
export function toSealedListed(row: NoteRow, unlocked: boolean): ListedNote {
    return {
        ...metaOf(row, false),
        archivedAt: row.archived_at,
        private: true,
        sealed: unlocked ? cellOf(row) : null,
        locked: !unlocked
    };
}

/** Folder name payload (encrypted as `note_folders.content`, open tier). */
export interface FolderPayload {
    name: string;
}

export async function encryptFolder(cipher: SdkCipher, payload: FolderPayload): Promise<string> {
    return cipher.encrypt(JSON.stringify(payload));
}

/**
 * An unreadable blob yields an empty name rather than dropping the folder:
 * a nameless bucket the user can rename beats notes silently losing their section.
 */
export async function decryptFolder(cipher: SdkCipher, content: string): Promise<FolderPayload> {
    const plain = await cipher.tryDecrypt(content);
    if (plain === null) return { name: '' };
    try {
        const parsed = JSON.parse(plain) as Partial<FolderPayload>;
        return { name: typeof parsed.name === 'string' ? parsed.name : '' };
    } catch {
        return { name: '' };
    }
}

export function toFolder(row: NoteFolderRow, payload: FolderPayload): NoteFolder {
    return noteFolderSchema.parse({ id: row.id, name: payload.name, sortOrder: row.sort_order });
}
