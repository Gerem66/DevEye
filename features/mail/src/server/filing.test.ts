import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { MailFolderRow, MailMessageRow } from '../contracts/domain';

import { moveCached } from './filing';
import type { MailMessagesRepo, MailRepo } from './repo';

/**
 * Le cache après un déplacement fait sur le serveur de mail. Ce qui mérite
 * d'être tenu : un message dont on connaît l'UID d'arrivée garde sa ligne (son
 * corps en cache y est attaché), et aucun ne reste affiché dans le dossier
 * qu'il a quitté.
 */

function folder(id: number, imapPath: string): MailFolderRow {
    return {
        id,
        account_id: 1,
        parent_id: null,
        imap_path: imapPath,
        name_enc: imapPath,
        special_use: 'other',
        sort_order: id,
        uid_validity: 1,
        last_seen_uid: null,
        first_seen_uid: null,
        unread_count: 0,
        total_count: 0
    };
}

const INBOX = folder(1, 'INBOX');
const CLIENTS = folder(2, 'Clients');

function message(id: number, folderId: number, uid: number): MailMessageRow {
    return {
        id,
        folder_id: folderId,
        uid,
        envelope_enc: `enveloppe ${id}`,
        date: 1000 + id,
        seen: 0,
        flagged: 0,
        answered: 0,
        has_attachments: 0
    };
}

/** Les seules lectures et écritures de messages qu'un déplacement traverse. */
function fakeRepo(rows: MailMessageRow[]): MailRepo {
    const messages: Pick<MailMessagesRepo, 'listByFolderUids' | 'moveFolder' | 'deleteByFolderUids'> = {
        listByFolderUids: async (folderId, uids) =>
            rows.filter((m) => m.folder_id === folderId && uids.includes(m.uid)).map((m) => ({ ...m })),
        async moveFolder(id, toFolderId, newUid) {
            const row = rows.find((m) => m.id === id);
            if (!row) return;
            assert.ok(
                !rows.some((m) => m !== row && m.folder_id === toFolderId && m.uid === newUid),
                'deux lignes ne tiennent pas sous le même UID d’un dossier'
            );
            row.folder_id = toFolderId;
            row.uid = newUid;
        },
        async deleteByFolderUids(folderId, uids) {
            const before = rows.length;
            for (let i = rows.length - 1; i >= 0; i--) {
                if (rows[i].folder_id === folderId && uids.includes(rows[i].uid)) rows.splice(i, 1);
            }
            return before - rows.length;
        }
    };
    // Seuls ces trois accès sont traversés : le reste du dépôt n'a pas à exister.
    return { messages } as unknown as MailRepo;
}

const where = (rows: MailMessageRow[]): string[] => rows.map((m) => `${m.id}@${m.folder_id}:${m.uid}`).sort();

describe('le cache après un déplacement', () => {
    it('garde la ligne de chaque message sous son UID d’arrivée', async () => {
        const rows = [message(10, 1, 5), message(11, 1, 6), message(12, 1, 7)];
        const left = await moveCached(
            fakeRepo(rows),
            INBOX,
            CLIENTS,
            [5, 6],
            new Map([
                [5, 40],
                [6, 41]
            ])
        );
        assert.equal(left, 0);
        assert.deepEqual(where(rows), ['10@2:40', '11@2:41', '12@1:7']);
    });

    it('sans UID d’arrivée, retire les messages du dossier de départ et le dit', async () => {
        const rows = [message(10, 1, 5), message(11, 1, 6), message(12, 1, 7)];
        assert.equal(await moveCached(fakeRepo(rows), INBOX, CLIENTS, [5, 6], null), 2);
        assert.deepEqual(where(rows), ['12@1:7']);
    });

    it('une correspondance partielle fait suivre ce qu’elle sait et retire le reste', async () => {
        const rows = [message(10, 1, 5), message(11, 1, 6)];
        assert.equal(await moveCached(fakeRepo(rows), INBOX, CLIENTS, [5, 6], new Map([[5, 40]])), 1);
        assert.deepEqual(where(rows), ['10@2:40']);
    });

    it('prend la place d’une ligne que la relève du dossier d’arrivée a déjà posée', async () => {
        const rows = [message(10, 1, 5), message(90, 2, 40)];
        assert.equal(await moveCached(fakeRepo(rows), INBOX, CLIENTS, [5], new Map([[5, 40]])), 0);
        assert.deepEqual(where(rows), ['10@2:40']);
    });

    it('ignore un UID que le cache ne connaît pas', async () => {
        const rows = [message(10, 1, 5)];
        assert.equal(await moveCached(fakeRepo(rows), INBOX, CLIENTS, [5, 99], new Map([[5, 40]])), 0);
        assert.deepEqual(where(rows), ['10@2:40']);
    });
});
