import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STALE_KEY_DETAILS } from '@deveye/types';
import { sealedKid } from '@deveye/types/crypto';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeServer, paperCell, readPaperCell, Refusal } from 'deveye-sdk-client/testing';

import { NOTE_CELL, type ListedNote, type NotePayload } from '../contracts/domain';
import { manifest } from '../manifest';
import Notes from './Notes';

/**
 * L'écran ouvre lui-même les notes privées : le serveur ne lui en rend que la
 * cellule, et n'en reçoit pas d'autre. Une note ordinaire arrive résumée.
 */

const server = fakeServer();
const notes = server.feature(manifest);

const JOURNAL: NotePayload = {
    title: 'Journal de bord',
    blocks: [
        { type: 'text', text: 'Rien à signaler.' },
        { type: 'check', text: 'Relire', done: true }
    ]
};

const cell = (payload: NotePayload): string => paperCell('notes', NOTE_CELL, JSON.stringify(payload));

const META = {
    folderId: null,
    sortOrder: 0,
    foreign: false,
    archivedAt: null,
    updated: 1_700_000_000,
    created: 1_700_000_000
};
const COURSES: ListedNote = {
    ...META,
    id: 1,
    private: false,
    title: 'Courses',
    preview: 'Lait',
    checkTotal: 0,
    checkDone: 0
};
const sealedNote = (sealed: string | null, locked = false): ListedNote => ({
    ...META,
    id: 2,
    sortOrder: 1,
    private: true,
    sealed,
    locked
});

async function mount(listed: ListedNote[]) {
    notes.on('notes.list', () => ({ notes: listed }));
    notes.on('notes.folderList', () => ({ folders: [] }));
    server.workspace('personal');
    await server.connect();
    render(<Notes />);
}

test('ouvre la cellule d’une note privée pour en tirer le titre, l’aperçu et les cases', async () => {
    await mount([COURSES, sealedNote(cell(JOURNAL))]);
    await screen.findByText('Journal de bord');
    assert.ok(screen.getByText('Rien à signaler.'));
    assert.ok(screen.getByText('1/1'));
    assert.ok(screen.getByText('Courses'));
    // Les clés étaient en main : rien n'a été demandé.
    assert.equal(server.ciphers.asked, 0);
});

test('laisse masquée une note privée dont l’onglet n’a pas les clés, et la révèle sur « Déchiffrer »', async () => {
    server.ciphers.held = false;
    await mount([COURSES, sealedNote(cell(JOURNAL))]);
    await screen.findByText('Courses');
    assert.ok(screen.getByText('Note privée'));
    assert.ok(!screen.queryByText('Journal de bord'));

    await userEvent.setup().click(screen.getByRole('button', { name: 'Déchiffrer (1)' }));
    await screen.findByText('Journal de bord');
    assert.equal(server.ciphers.asked, 1);
    assert.equal(notes.calls('notes.list').length, 2);
    assert.ok(!screen.queryByRole('button', { name: /Déchiffrer/ }));
});

test('dit ce qu’un mot de passe n’ouvrira pas : une note que ses clés n’ouvrent pas, une autre pas encore chiffrée par le navigateur', async () => {
    notes.on('notes.list', () => ({
        notes: [
            { ...sealedNote(paperCell('notes', 'autre', 'illisible ici')), id: 2 },
            { ...sealedNote(null), id: 3 }
        ]
    }));
    notes.on('notes.folderList', () => ({ folders: [] }));
    server.workspace('personal');
    await server.connect();
    render(<Notes />);

    await screen.findByText('Note privée illisible');
    assert.ok(screen.getByText(/1 note privée ne s’ouvre pas avec les clés de ce navigateur/));
    assert.ok(screen.getByText(/1 note privée attend encore d’être chiffrée par ce navigateur/));
    // Les clés en main, la conversion a eu sa chance avant d'afficher : un chiffre demandé, la liste relue.
    assert.equal(server.ciphers.asked, 1);
    assert.equal(notes.calls('notes.list').length, 2);
    // Seule celle qui attend se propose encore au déverrouillage.
    assert.ok(screen.getByRole('button', { name: 'Déchiffrer (1)' }));
});

test('enregistre une note privée scellée : le serveur ne reçoit ni son titre ni son corps', async () => {
    await mount([sealedNote(cell(JOURNAL))]);
    const { archivedAt: _archivedAt, ...record } = { ...META, id: 2, sortOrder: 1 };
    void _archivedAt;
    notes.on('notes.get', () => ({ note: { ...record, private: true as const, sealed: cell(JOURNAL) } }));
    notes.on('notes.edit', (input: { note: { private: boolean; sealed?: string } }) => ({
        note: { ...record, private: true as const, sealed: input.note.sealed ?? null }
    }));
    const user = userEvent.setup();
    await user.click(await screen.findByText('Journal de bord'));

    const title = await screen.findByPlaceholderText('Titre de la note');
    await user.clear(title);
    await user.type(title, 'Journal relu');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));

    await waitFor(() => assert.equal(notes.calls('notes.edit').length, 1));
    const [sent] = notes.calls('notes.edit') as { noteId: number; note: Record<string, unknown> }[];
    assert.deepEqual(Object.keys(sent.note).sort(), ['folderId', 'private', 'sealed']);
    assert.deepEqual(JSON.parse(readPaperCell('notes', NOTE_CELL, String(sent.note.sealed)) ?? 'null'), {
        ...JOURNAL,
        title: 'Journal relu'
    });
    await screen.findByText('Journal relu');
});

test('relit les clés de l’onglet quand le serveur refuse la cellule pour sa clé : le second essai passe', async () => {
    await mount([sealedNote(cell(JOURNAL))]);
    const { archivedAt: _archivedAt, ...record } = { ...META, id: 2, sortOrder: 1 };
    void _archivedAt;
    notes.on('notes.get', () => ({ note: { ...record, private: true as const, sealed: cell(JOURNAL) } }));
    // La clé a changé ailleurs : cet onglet scelle encore sous l'ancienne.
    server.ciphers.renewedTo = 2;
    notes.on('notes.edit', (input: { note: { private: boolean; sealed?: string } }) => {
        if (sealedKid(input.note.sealed ?? '') !== 2) {
            throw new Refusal('conflict', 'Les clés de chiffrement ont changé : réessayez', STALE_KEY_DETAILS);
        }
        return { note: { ...record, private: true as const, sealed: input.note.sealed ?? null } };
    });
    const user = userEvent.setup();
    await user.click(await screen.findByText('Journal de bord'));
    const title = await screen.findByPlaceholderText('Titre de la note');
    await user.clear(title);
    await user.type(title, 'Journal relu');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Les clés de chiffrement ont changé : réessayez');

    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Journal relu');
    const sent = notes.calls('notes.edit') as { note: { sealed: string } }[];
    assert.deepEqual(
        sent.map(({ note }) => sealedKid(note.sealed)),
        [1, 2]
    );
});

test('garde l’éditeur ouvert et le texte tapé quand l’enregistrement est refusé, puis enregistre au second essai', async () => {
    await mount([COURSES]);
    const record = { ...META, id: 1 };
    const { archivedAt: _archivedAt, ...meta } = record;
    void _archivedAt;
    const blocks = [{ type: 'text' as const, text: 'Lait' }];
    notes.on('notes.get', () => ({ note: { ...meta, private: false as const, title: 'Courses', blocks } }));
    let refuse = true;
    notes.on('notes.edit', ({ note }) => {
        if (refuse) throw new Refusal('internal', 'boom');
        return { note: { ...meta, private: false as const, title: note.private ? '' : note.title, blocks } };
    });
    const user = userEvent.setup();
    await user.click(await screen.findByText('Courses'));
    const title = await screen.findByPlaceholderText('Titre de la note');
    await user.clear(title);
    await user.type(title, 'Courses du samedi');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));

    // Le refus s'affiche dans l'éditeur, qui garde ce qui a été tapé.
    await screen.findByText('Enregistrement impossible.');
    assert.equal((screen.getByPlaceholderText('Titre de la note') as HTMLInputElement).value, 'Courses du samedi');
    assert.ok(!screen.queryByText('Courses du samedi'));

    refuse = false;
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Courses du samedi');
    assert.ok(!screen.queryByPlaceholderText('Titre de la note'));
    assert.equal(notes.calls('notes.edit').length, 2);
});
