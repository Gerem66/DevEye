import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { ListedNote, NotePayload, NoteRecord } from '../contracts/domain';
import { hasWaiting, openList, openPayload, openRecord, SealedNoteError, sealPayload } from './cells';

/** Un chiffre de papier : la cellule porte son nom et son texte. */
const cipher = {
    seal: async (plain: string, label: string) => `${label}|${plain}`,
    tryOpen: async (blob: string, label: string) => (blob.startsWith(`${label}|`) ? blob.slice(label.length + 1) : null)
};

const JOURNAL: NotePayload = {
    title: 'Journal',
    blocks: [
        { type: 'text', text: 'Premier jet.' },
        { type: 'check', text: 'Relire', done: true },
        { type: 'check', text: 'Envoyer', done: false }
    ]
};

const META = { id: 3, folderId: 2, sortOrder: 1, foreign: false, updated: 20, created: 10 };
const LISTED = { ...META, archivedAt: null };

describe('les notes privées dans le navigateur', () => {
    it('une note scellée se rouvre telle qu’elle était', async () => {
        assert.deepEqual(await openPayload(cipher, await sealPayload(cipher, JOURNAL)), JOURNAL);
    });

    it('refuse de sceller ce qui n’est pas une note, et ne scelle que son titre et ses blocs', async () => {
        await assert.rejects(sealPayload(cipher, { title: 'x', blocks: 'rien' } as unknown as NotePayload));
        const sealed = await sealPayload(cipher, { ...JOURNAL, folderId: 9 } as NotePayload);
        assert.deepEqual(Object.keys(JSON.parse(sealed.slice('note|'.length))), ['title', 'blocks']);
    });

    it('une cellule qui ne s’ouvre pas, ou qui porte autre chose, ne rend rien', async () => {
        assert.equal(await openPayload(cipher, 'autre|x'), null);
        assert.equal(await openPayload(cipher, 'note|pas du JSON'), null);
        assert.equal(await openPayload(cipher, 'note|{"title":"seul"}'), null);
    });

    it('tire d’une cellule le titre, l’aperçu et le compte des cases', async () => {
        const sealed = await sealPayload(cipher, JOURNAL);
        const [note] = await openList(cipher, [{ ...LISTED, private: true, sealed, locked: false }]);
        assert.deepEqual(note, {
            ...LISTED,
            private: true,
            masked: false,
            title: 'Journal',
            preview: 'Premier jet.',
            checkTotal: 2,
            checkDone: 1
        });
    });

    it('laisse une note ordinaire comme le serveur l’a résumée', async () => {
        const listed: ListedNote = {
            ...LISTED,
            private: false,
            title: 'Courses',
            preview: 'Lait',
            checkTotal: 0,
            checkDone: 0
        };
        assert.deepEqual(await openList(null, [listed]), [{ ...listed, masked: false }]);
    });

    it('masque ce qui ne s’ouvre pas, en disant pourquoi', async () => {
        const sealed = await sealPayload(cipher, JOURNAL);
        const of = (patch: { sealed: string | null; locked: boolean }): ListedNote => ({
            ...LISTED,
            private: true,
            ...patch
        });
        const masks = async (keys: typeof cipher | null, note: ListedNote) => {
            const [opened] = await openList(keys, [note]);
            return [opened.masked, opened.mask, opened.title, opened.preview];
        };
        // La session verrouillée n'a rien rendu, ou l'onglet n'a pas ses clés.
        assert.deepEqual(await masks(cipher, of({ sealed: null, locked: true })), [true, 'locked', '', undefined]);
        assert.deepEqual(await masks(null, of({ sealed, locked: false })), [true, 'locked', '', undefined]);
        // Pas encore chiffrée par le navigateur.
        assert.deepEqual(await masks(cipher, of({ sealed: null, locked: false })), [true, 'waiting', '', undefined]);
        // Scellée sous une clé que ce navigateur n'a pas.
        assert.deepEqual(await masks(cipher, of({ sealed: 'autre|x', locked: false })), [
            true,
            'unreadable',
            '',
            undefined
        ]);

        assert.equal(hasWaiting([of({ sealed: null, locked: false })]), true);
        assert.equal(hasWaiting([of({ sealed: null, locked: true }), of({ sealed, locked: false })]), false);
    });

    it('ouvre une note rendue par le serveur, sans demander de chiffre pour une ordinaire', async () => {
        const never = (): Promise<typeof cipher> => Promise.reject(new Error('chiffre demandé'));
        const plain: NoteRecord = { ...META, private: false, ...JOURNAL };
        assert.deepEqual(await openRecord(plain, never), plain);

        const sealed = await sealPayload(cipher, JOURNAL);
        assert.deepEqual(await openRecord({ ...META, private: true, sealed }, async () => cipher), {
            ...META,
            private: true,
            ...JOURNAL
        });
    });

    it('dit pourquoi une note privée ne s’ouvre pas', async () => {
        const keys = async () => cipher;
        await assert.rejects(
            openRecord({ ...META, private: true, sealed: null }, keys),
            (e: unknown) => e instanceof SealedNoteError && e.mask === 'waiting' && e.code === 'conflict'
        );
        await assert.rejects(
            openRecord({ ...META, private: true, sealed: 'autre|x' }, keys),
            (e: unknown) => e instanceof SealedNoteError && e.mask === 'unreadable'
        );
    });
});
