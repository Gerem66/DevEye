import type { ClientCipher } from '@deveye/types/sdk/client';

import {
    digestNote,
    NOTE_CELL,
    notePayloadSchema,
    type ListedNote,
    type Note,
    type NoteMask,
    type NotePayload,
    type NoteRecord,
    type NoteSummary
} from '../contracts/domain';

/**
 * Les notes privées telles que ce navigateur les lit et les écrit. Le serveur
 * n'en rend que la cellule : c'est ici que se tirent le titre, l'aperçu et le
 * compte des cases, et qu'une note se scelle avant de partir.
 */

type Opener = Pick<ClientCipher, 'tryOpen'>;
type Sealer = Pick<ClientCipher, 'seal'>;

/** Le contenu d'une cellule ; `null` quand ce navigateur ne l'ouvre pas, ou qu'elle ne porte pas une note. */
export async function openPayload(cipher: Opener, sealed: string): Promise<NotePayload | null> {
    const plain = await cipher.tryOpen(sealed, NOTE_CELL);
    if (plain === null) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(plain);
    } catch {
        return null;
    }
    const payload = notePayloadSchema.safeParse(parsed);
    return payload.success ? payload.data : null;
}

export async function sealPayload(cipher: Sealer, payload: NotePayload): Promise<string> {
    const { title, blocks } = notePayloadSchema.parse(payload);
    return cipher.seal(JSON.stringify({ title, blocks }), NOTE_CELL);
}

/** Le résumé d'une note dont l'écran connaît le contenu. */
export function summaryOf(
    meta: Pick<Note, 'id' | 'folderId' | 'sortOrder' | 'foreign' | 'updated' | 'created'> & {
        private: boolean;
        archivedAt: number | null;
    },
    payload: NotePayload
): NoteSummary {
    return {
        id: meta.id,
        folderId: meta.folderId,
        sortOrder: meta.sortOrder,
        private: meta.private,
        masked: false,
        foreign: meta.foreign,
        archivedAt: meta.archivedAt,
        updated: meta.updated,
        created: meta.created,
        ...digestNote(payload)
    };
}

function masked(note: ListedNote, mask: NoteMask): NoteSummary {
    return {
        id: note.id,
        title: '',
        folderId: note.folderId,
        sortOrder: note.sortOrder,
        checkTotal: 0,
        checkDone: 0,
        private: true,
        masked: true,
        mask,
        foreign: false,
        archivedAt: note.archivedAt,
        updated: note.updated,
        created: note.created
    };
}

/**
 * La liste que le serveur rend, telle que l'écran la tient. `cipher` est
 * `null` quand l'onglet n'a pas ses clés : les notes privées restent alors
 * masquées, comme celles que la session verrouillée n'a pas rendues.
 */
export async function openList(cipher: Opener | null, listed: readonly ListedNote[]): Promise<NoteSummary[]> {
    return Promise.all(
        listed.map(async (note) => {
            if (!note.private) return { ...note, masked: false };
            if (note.sealed === null) return masked(note, note.locked ? 'locked' : 'waiting');
            if (!cipher) return masked(note, 'locked');
            const payload = await openPayload(cipher, note.sealed);
            return payload ? summaryOf(note, payload) : masked(note, 'lost');
        })
    );
}

/** Y a-t-il, dans cette liste, une note privée que le navigateur doit encore chiffrer ? */
export const hasWaiting = (listed: readonly ListedNote[]): boolean =>
    listed.some((note) => note.private && note.sealed === null && !note.locked);

/** Pourquoi une note privée rendue par le serveur ne s'ouvre pas ici. */
export class SealedNoteError extends Error {
    /** Un refus que l'écran dit tel quel. */
    readonly code = 'conflict';

    constructor(readonly mask: Exclude<NoteMask, 'locked'>) {
        super(
            mask === 'waiting'
                ? 'Cette note attend encore d’être chiffrée par ce navigateur : reconnectez-vous, puis rouvrez les notes.'
                : 'Cette note ne s’ouvre pas avec les clés de ce navigateur : sa clé s’est perdue avec un mot de passe oublié.'
        );
        this.name = 'SealedNoteError';
    }
}

/**
 * Une note rendue par le serveur, ouverte. Le chiffre n'est demandé que pour
 * une note privée. Lève {@link SealedNoteError} quand sa cellule ne s'ouvre
 * pas ici.
 */
export async function openRecord(record: NoteRecord, cipher: () => Promise<Opener>): Promise<Note> {
    if (!record.private) return record;
    if (record.sealed === null) throw new SealedNoteError('waiting');
    const payload = await openPayload(await cipher(), record.sealed);
    if (!payload) throw new SealedNoteError('lost');
    const { sealed: _sealed, ...meta } = record;
    void _sealed;
    return { ...meta, ...payload };
}
