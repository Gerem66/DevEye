import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { MailFolderRow } from '../contracts/domain';
import type { SdkCipher } from '@deveye/types/sdk/server';

import type { MailSession, RemoteFolder } from './client';
import type { MailFoldersRepo, MailRepo } from './repo';
import { moveFolder, renameFolder, syncAccountFolders } from './sync';

/**
 * L'arborescence des dossiers dans le cache, face à un serveur de mail en
 * mémoire. Ce qui mérite d'être tenu : un sous-dossier retrouve son parent
 * quel que soit l'ordre de la liste, et un dossier renommé ou rangé garde sa
 * ligne (donc ses messages en cache) ainsi que celles de ses sous-dossiers.
 */

const ACCOUNT = 7;
const DELIMITER = '/';

const cipher: SdkCipher = {
    encrypt: (plaintext) => Promise.resolve(plaintext),
    decrypt: (blob) => Promise.resolve(blob),
    tryDecrypt: (blob) => Promise.resolve(blob)
};

async function unused(): Promise<never> {
    throw new Error('non attendu ici');
}

function remoteFolder(imapPath: string, specialUse: RemoteFolder['specialUse'] = 'other'): RemoteFolder {
    const cut = imapPath.lastIndexOf(DELIMITER);
    return {
        imapPath,
        parentPath: cut < 0 ? null : imapPath.slice(0, cut),
        name: cut < 0 ? imapPath : imapPath.slice(cut + 1),
        specialUse
    };
}

/** Le serveur de mail : une liste de chemins, où déplacer un dossier emporte les siens. */
function fakeServer(paths: string[]): { session: MailSession; paths: () => string[] } {
    let remote = paths.map((path) => remoteFolder(path));
    function repath(from: string, to: string) {
        remote = remote.map((folder) =>
            folder.imapPath === from || folder.imapPath.startsWith(`${from}${DELIMITER}`)
                ? remoteFolder(`${to}${folder.imapPath.slice(from.length)}`)
                : folder
        );
        return { path: to, delimiter: DELIMITER };
    }
    const session: MailSession = {
        listFolders: async () => remote,
        syncFolder: unused,
        fetchOlderMessages: unused,
        fetchBodies: unused,
        createFolder: unused,
        renameFolder: async (imapPath, name) => {
            const parent = remoteFolder(imapPath).parentPath;
            return repath(imapPath, parent === null ? name : `${parent}${DELIMITER}${name}`);
        },
        moveFolder: async (imapPath, parentPath) => {
            const { name } = remoteFolder(imapPath);
            return repath(imapPath, parentPath === null ? name : `${parentPath}${DELIMITER}${name}`);
        },
        moveMessages: unused,
        searchUids: unused,
        fetchEnvelopes: unused,
        markSeen: unused,
        deleteFolder: unused
    };
    return { session, paths: () => remote.map((folder) => folder.imapPath) };
}

interface FakeFolders {
    repo: MailRepo;
    rows: MailFolderRow[];
    /** Les écritures de parent et les lignes retirées par la relecture : ce que les tests comptent. */
    parentWrites: number;
    removed: number;
}

function fakeFolders(): FakeFolders {
    let seq = 0;
    const rows: MailFolderRow[] = [];
    const state: FakeFolders = { repo: undefined as never, rows, parentWrites: 0, removed: 0 };
    const folders: MailFoldersRepo = {
        // Des copies, comme une lecture SQL.
        listByAccount: async (accountId) => rows.filter((f) => f.account_id === accountId).map((f) => ({ ...f })),
        findById: unused,
        findByImapPath: async (accountId, imapPath) =>
            rows.find((f) => f.account_id === accountId && f.imap_path === imapPath) ?? null,
        async upsert(input) {
            const existing = rows.find((f) => f.account_id === input.accountId && f.imap_path === input.imapPath);
            if (existing) {
                existing.name_enc = input.nameEnc;
                return existing;
            }
            const row: MailFolderRow = {
                id: ++seq,
                account_id: input.accountId,
                parent_id: null,
                imap_path: input.imapPath,
                name_enc: input.nameEnc,
                special_use: input.specialUse,
                sort_order: rows.length,
                uid_validity: input.uidValidity,
                last_seen_uid: null,
                first_seen_uid: null,
                unread_count: 0,
                total_count: 0
            };
            rows.push(row);
            return row;
        },
        updateCounts: unused,
        reorder: unused,
        updateNameEnc: unused,
        async setPath(accountId, id, imapPath) {
            const row = rows.find((f) => f.id === id && f.account_id === accountId);
            if (row) row.imap_path = imapPath;
        },
        async setParent(accountId, id, parentId) {
            const row = rows.find((f) => f.id === id && f.account_id === accountId);
            if (row) row.parent_id = parentId;
            state.parentWrites++;
        },
        async deleteMissing(accountId, keptPaths) {
            const gone = rows.filter((f) => f.account_id === accountId && !keptPaths.includes(f.imap_path));
            for (const folder of gone) rows.splice(rows.indexOf(folder), 1);
            state.removed += gone.length;
            return gone.length;
        }
    };
    // Seuls les dossiers sont traversés ici : le reste du dépôt n'a pas à exister.
    state.repo = { folders } as unknown as MailRepo;
    return state;
}

function rowAt(state: FakeFolders, imapPath: string): MailFolderRow {
    const row = state.rows.find((f) => f.imap_path === imapPath);
    assert.ok(row, `aucun dossier « ${imapPath} » dans le cache`);
    return row;
}

describe('la relecture des dossiers', () => {
    it('range un sous-dossier sous le sien, même listé avant lui', async () => {
        const server = fakeServer(['Clients/Dupont', 'Clients', 'INBOX']);
        const state = fakeFolders();

        const rows = await syncAccountFolders(server.session, state.repo, cipher, ACCOUNT);

        assert.equal(rowAt(state, 'Clients/Dupont').parent_id, rowAt(state, 'Clients').id);
        assert.equal(rowAt(state, 'Clients').parent_id, null);
        assert.equal(rowAt(state, 'INBOX').parent_id, null);
        // Ce qui est rendu dit la même chose que ce qui est écrit.
        assert.deepEqual(
            rows.map((row) => [row.imap_path, row.parent_id]),
            state.rows.map((row) => [row.imap_path, row.parent_id])
        );
    });

    it('laisse à la racine l’enfant d’un conteneur que le serveur ne liste pas', async () => {
        const server = fakeServer(['[Gmail]/Corbeille']);
        const state = fakeFolders();

        await syncAccountFolders(server.session, state.repo, cipher, ACCOUNT);

        assert.equal(rowAt(state, '[Gmail]/Corbeille').parent_id, null);
    });

    it('n’écrit un parent que s’il a changé', async () => {
        const server = fakeServer(['Clients', 'Clients/Dupont']);
        const state = fakeFolders();

        await syncAccountFolders(server.session, state.repo, cipher, ACCOUNT);
        assert.equal(state.parentWrites, 1);
        await syncAccountFolders(server.session, state.repo, cipher, ACCOUNT);
        assert.equal(state.parentWrites, 1);
    });
});

describe('le renommage et le rangement d’un dossier', () => {
    it('renomme en gardant la ligne du dossier et celles de ses sous-dossiers', async () => {
        const server = fakeServer(['Clients', 'Clients/Dupont', 'Clients/Dupont/2026', 'Clients2']);
        const state = fakeFolders();
        await syncAccountFolders(server.session, state.repo, cipher, ACCOUNT);
        const ids = Object.fromEntries(state.rows.map((row) => [row.imap_path, row.id]));

        await renameFolder(server.session, state.repo, cipher, rowAt(state, 'Clients'), 'Comptes');

        assert.deepEqual(server.paths(), ['Comptes', 'Comptes/Dupont', 'Comptes/Dupont/2026', 'Clients2']);
        assert.equal(state.removed, 0);
        assert.equal(rowAt(state, 'Comptes').id, ids['Clients']);
        assert.equal(rowAt(state, 'Comptes').name_enc, 'Comptes');
        assert.equal(rowAt(state, 'Comptes/Dupont').id, ids['Clients/Dupont']);
        assert.equal(rowAt(state, 'Comptes/Dupont/2026').id, ids['Clients/Dupont/2026']);
        // Un voisin dont le nom commence pareil n'est pas un sous-dossier.
        assert.equal(rowAt(state, 'Clients2').id, ids['Clients2']);
    });

    it('range un dossier dans un autre : les siens le suivent, son parent change', async () => {
        const server = fakeServer(['Archives', 'Clients', 'Clients/Dupont']);
        const state = fakeFolders();
        await syncAccountFolders(server.session, state.repo, cipher, ACCOUNT);
        const clients = rowAt(state, 'Clients');
        const dupont = rowAt(state, 'Clients/Dupont');

        await moveFolder(server.session, state.repo, cipher, clients, rowAt(state, 'Archives'));

        assert.equal(state.removed, 0);
        assert.equal(rowAt(state, 'Archives/Clients').id, clients.id);
        assert.equal(rowAt(state, 'Archives/Clients').parent_id, rowAt(state, 'Archives').id);
        assert.equal(rowAt(state, 'Archives/Clients/Dupont').id, dupont.id);
        assert.equal(rowAt(state, 'Archives/Clients/Dupont').parent_id, clients.id);
    });

    it('sort un sous-dossier à la racine', async () => {
        const server = fakeServer(['Archives', 'Archives/Clients', 'Archives/Clients/Dupont']);
        const state = fakeFolders();
        await syncAccountFolders(server.session, state.repo, cipher, ACCOUNT);
        const clients = rowAt(state, 'Archives/Clients');

        await moveFolder(server.session, state.repo, cipher, clients, null);

        assert.equal(state.removed, 0);
        assert.equal(rowAt(state, 'Clients').id, clients.id);
        assert.equal(rowAt(state, 'Clients').parent_id, null);
        assert.equal(rowAt(state, 'Clients/Dupont').parent_id, clients.id);
    });
});
