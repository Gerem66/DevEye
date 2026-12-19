import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { SearchObject } from 'imapflow';

import type { MailFolderRow, MailMessageRow, MailRuleRow } from '../contracts/domain';
import type { SdkCipher, SdkLogger } from '@deveye/types/sdk/server';

import type { MailSession, RemoteEnvelope } from './client';
import { fileFolder, FILING_BATCH_SIZE, moveCached, readRule, syncAndFile } from './filing';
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

/**
 * Les règles de tri de bout en bout, face à un serveur de mail en mémoire. Ce
 * qui mérite d'être tenu : une règle ne prend que ce qui vient d'arriver, la
 * première qui correspond l'emporte, celle qui échoue ne retient ni les
 * suivantes ni la relève, et le cache dit la même chose que le serveur après.
 */

const cipher: SdkCipher = {
    encrypt: (plaintext) => Promise.resolve(plaintext),
    decrypt: (blob) => Promise.resolve(blob),
    tryDecrypt: (blob) => Promise.resolve(blob)
};

async function unused(): Promise<never> {
    throw new Error('non attendu ici');
}

interface Letter {
    uid: number;
    from: string;
    subject: string;
    body: string;
    seen: boolean;
    attachment: boolean;
}

function toEnvelope(letter: Letter): RemoteEnvelope {
    return {
        uid: letter.uid,
        subject: letter.subject,
        from: { name: null, address: letter.from },
        to: [],
        date: 1000 + letter.uid,
        seen: letter.seen,
        flagged: false,
        answered: false,
        hasAttachments: letter.attachment
    };
}

/** Les clés IMAP que `search.ts` compose, jugées sur une lettre. */
function answers(letter: Letter, search: SearchObject): boolean {
    const has = (hay: string, needle: string) => hay.toLowerCase().includes(needle.toLowerCase());
    if (search.uid !== undefined) {
        const [fromUid, toUid] = String(search.uid).split(':').map(Number);
        if (letter.uid < fromUid || letter.uid > toUid) return false;
    }
    if (search.seen !== undefined && letter.seen !== search.seen) return false;
    if (search.from !== undefined && !has(letter.from, search.from)) return false;
    if (search.subject !== undefined && !has(letter.subject, search.subject)) return false;
    if (search.body !== undefined && !has(letter.body, search.body)) return false;
    if (search.to !== undefined || search.cc !== undefined) return false;
    if (search.or && !search.or.some((key) => answers(letter, key))) return false;
    if (search.not && answers(letter, search.not)) return false;
    return true;
}

interface World {
    session: MailSession;
    repo: MailRepo;
    logger: SdkLogger;
    /** Les échecs journalisés, par leur message. */
    failures: string[];
    /** Les commandes passées au serveur de mail, dans l'ordre. */
    calls: string[];
    /** Un message de plus sur le serveur, dans la boîte de réception par défaut. */
    deliver(letter: Partial<Letter> & { subject: string }, path?: string): number;
    /** Le serveur recrée la boîte de réception : ses UID ne veulent plus rien dire. */
    recreateInbox(): void;
    rule(query: string, folderId: number | null, over?: Partial<MailRuleRow>): MailRuleRow;
    folder(id: number): MailFolderRow;
    /** Les sujets que le serveur tient dans un dossier. */
    onServer(path: string): string[];
    /** Les lignes du cache d'un dossier : `uid sujet`, un `*` devant un non-lu. */
    cached(folderId: number): string[];
}

const INBOX_ID = 1;
const CLIENTS_ID = 2;
const INVOICES_ID = 3;

/**
 * Une boîte : réception, « Clients » et « Factures ». `uidPlus: false` est un
 * serveur qui ne dit pas l'UID d'arrivée d'un message déplacé ; `refuses` est
 * un dossier où tout déplacement échoue.
 */
function world(options: { uidPlus?: boolean; refuses?: string } = {}): World {
    const uidPlus = options.uidPlus ?? true;
    const server = new Map<string, Letter[]>([
        ['INBOX', []],
        ['Clients', []],
        ['Factures', []]
    ]);
    const nextUid = new Map<string, number>();
    const take = (path: string): number => {
        const uid = nextUid.get(path) ?? 1;
        nextUid.set(path, uid + 1);
        return uid;
    };
    const box = (path: string): Letter[] => {
        const letters = server.get(path);
        if (!letters) throw new Error(`Dossier introuvable : ${path}`);
        return letters;
    };
    const folderRows: MailFolderRow[] = [
        { ...folder(INBOX_ID, 'INBOX'), special_use: 'inbox', uid_validity: null },
        { ...folder(CLIENTS_ID, 'Clients'), uid_validity: null },
        { ...folder(INVOICES_ID, 'Factures'), uid_validity: null }
    ];
    const messageRows: MailMessageRow[] = [];
    const ruleRows: MailRuleRow[] = [];
    const calls: string[] = [];
    const failures: string[] = [];
    let seq = 100;
    let inboxValidity = 1;

    const session: MailSession = {
        listFolders: unused,
        async syncFolder({ imapPath, sinceUid, reconcile }) {
            calls.push(`sync ${imapPath}`);
            const letters = box(imapPath);
            return {
                uidValidity: imapPath === 'INBOX' ? inboxValidity : 1,
                messages: letters.filter((l) => sinceUid === null || l.uid > sinceUid).map(toEnvelope),
                reconciled: reconcile
                    ? letters
                          .filter((l) => l.uid >= reconcile.fromUid && l.uid <= reconcile.toUid)
                          .map((l) => ({ uid: l.uid, seen: l.seen, flagged: false, answered: false }))
                    : null
            };
        },
        fetchOlderMessages: unused,
        fetchBodies: unused,
        createFolder: unused,
        renameFolder: unused,
        moveFolder: unused,
        async moveMessages(fromPath, uids, toPath) {
            calls.push(`move ${fromPath}>${toPath} ${uids.join(',')}`);
            if (toPath === options.refuses) throw new Error('Déplacement refusé');
            const uidMap = new Map<number, number>();
            for (const uid of uids) {
                const index = box(fromPath).findIndex((l) => l.uid === uid);
                if (index < 0) continue;
                const [letter] = box(fromPath).splice(index, 1);
                const arrived = take(toPath);
                box(toPath).push({ ...letter, uid: arrived });
                uidMap.set(uid, arrived);
            }
            return uidPlus ? uidMap : null;
        },
        async searchUids(imapPath, searches) {
            const bounds = new Set(searches.flatMap((search) => (search.uid === undefined ? [] : [search.uid])));
            calls.push(['search', imapPath, ...bounds].join(' '));
            return box(imapPath)
                .filter((letter) => searches.every((search) => answers(letter, search)))
                .map((letter) => letter.uid);
        },
        async fetchEnvelopes(imapPath, uids) {
            calls.push(`envelopes ${imapPath} ${uids.join(',')}`);
            return box(imapPath)
                .filter((l) => uids.includes(l.uid))
                .map(toEnvelope);
        },
        async markSeen(imapPath, uids) {
            calls.push(`seen ${imapPath} ${uids.join(',')}`);
            for (const letter of box(imapPath)) if (uids.includes(letter.uid)) letter.seen = true;
        },
        deleteFolder: unused
    };

    const inFolder = (folderId: number) => messageRows.filter((m) => m.folder_id === folderId);
    const drop = (folderId: number, uids: readonly number[] | null): number => {
        const before = messageRows.length;
        for (let i = messageRows.length - 1; i >= 0; i--) {
            const row = messageRows[i];
            if (row.folder_id === folderId && (uids === null || uids.includes(row.uid))) messageRows.splice(i, 1);
        }
        return before - messageRows.length;
    };
    const repo = {
        folders: {
            listByAccount: async () => folderRows.map((f) => ({ ...f })),
            async updateCounts(id, counts) {
                const row = folderRows.find((f) => f.id === id);
                if (!row) return;
                row.uid_validity = counts.uidValidity;
                row.last_seen_uid = counts.lastSeenUid;
                row.first_seen_uid = counts.firstSeenUid;
                row.unread_count = counts.unreadCount;
                row.total_count = counts.totalCount;
            }
        },
        messages: {
            countByFolder: async (folderId) => ({
                total: inFolder(folderId).length,
                unseen: inFolder(folderId).filter((m) => m.seen === 0).length
            }),
            minUidByFolder: async (folderId) =>
                inFolder(folderId).length === 0 ? null : Math.min(...inFolder(folderId).map((m) => m.uid)),
            listByFolderUids: async (folderId, uids) =>
                inFolder(folderId)
                    .filter((m) => uids.includes(m.uid))
                    .map((m) => ({ ...m })),
            listFlagsWindow: async (folderId, limit) =>
                inFolder(folderId)
                    .sort((a, b) => b.uid - a.uid)
                    .slice(0, limit)
                    .map(({ id, uid, seen, flagged, answered }) => ({ id, uid, seen, flagged, answered })),
            async upsertEnvelope(input) {
                const existing = messageRows.find((m) => m.folder_id === input.folderId && m.uid === input.uid);
                const row: MailMessageRow = {
                    id: existing?.id ?? ++seq,
                    folder_id: input.folderId,
                    uid: input.uid,
                    envelope_enc: input.envelopeEnc,
                    date: input.date,
                    seen: input.seen ? 1 : 0,
                    flagged: input.flagged ? 1 : 0,
                    answered: input.answered ? 1 : 0,
                    has_attachments: input.hasAttachments ? 1 : 0
                };
                if (existing) Object.assign(existing, row);
                else messageRows.push(row);
                return { ...row };
            },
            async setFlagsMany(folderId, uids, flags) {
                const rows = inFolder(folderId).filter((m) => uids === null || uids.includes(m.uid));
                for (const row of rows) if (flags.seen !== undefined) row.seen = flags.seen ? 1 : 0;
                return rows.length;
            },
            async updateFlags(id, flags) {
                const row = messageRows.find((m) => m.id === id);
                if (row) row.seen = flags.seen ? 1 : 0;
            },
            async moveFolder(id, toFolderId, newUid) {
                const row = messageRows.find((m) => m.id === id);
                if (!row) return;
                row.folder_id = toFolderId;
                row.uid = newUid;
            },
            async deleteByFolder(folderId) {
                drop(folderId, null);
            },
            deleteByFolderUids: async (folderId, uids) => drop(folderId, uids)
        },
        rules: {
            listByAccount: async () => ruleRows.map((r) => ({ ...r }))
        }
    } satisfies {
        folders: Pick<MailRepo['folders'], 'listByAccount' | 'updateCounts'>;
        messages: Partial<MailMessagesRepo>;
        rules: Pick<MailRepo['rules'], 'listByAccount'>;
    };

    const record = (fields: unknown, msg?: string) => {
        failures.push(msg ?? String(fields));
    };
    return {
        session,
        // Seuls ces accès sont traversés : le reste du dépôt n'a pas à exister.
        repo: repo as unknown as MailRepo,
        logger: { debug: () => undefined, info: record, warn: record, error: record },
        failures,
        calls,
        deliver(letter, path = 'INBOX') {
            const uid = take(path);
            box(path).push({ uid, from: 'a@exemple.fr', body: '', seen: false, attachment: false, ...letter });
            return uid;
        },
        recreateInbox() {
            inboxValidity++;
        },
        rule(query, folderId, over = {}) {
            const row: MailRuleRow = {
                id: ruleRows.length + 1,
                account_id: 1,
                folder_id: folderId,
                query_enc: query,
                mark_read: 0,
                enabled: 1,
                created: 1,
                ...over
            };
            ruleRows.push(row);
            return row;
        },
        folder(id) {
            const row = folderRows.find((f) => f.id === id);
            assert.ok(row);
            return { ...row };
        },
        onServer: (path) => box(path).map((l) => l.subject),
        cached: (folderId) =>
            inFolder(folderId)
                .sort((a, b) => a.uid - b.uid)
                .map((m) => {
                    const { subject } = JSON.parse(m.envelope_enc) as { subject: string };
                    return `${m.seen === 0 ? '*' : ''}${m.uid} ${subject}`;
                })
    };
}

/** La relève de la boîte de réception, comme le service et `mail.folderSync` la lancent. */
const relieve = (w: World) => syncAndFile(w.session, w.repo, cipher, w.logger, w.folder(INBOX_ID));

describe('les règles à la relève', () => {
    it('ne range que ce qui arrive après la première relève', async () => {
        const w = world();
        w.rule('de:dupont', CLIENTS_ID);
        w.deliver({ subject: 'Ancien devis', from: 'dupont@exemple.fr' });
        await relieve(w);
        assert.deepEqual(w.onServer('INBOX'), ['Ancien devis']);

        w.deliver({ subject: 'Nouveau devis', from: 'dupont@exemple.fr' });
        w.deliver({ subject: 'Autre chose' });
        const outcome = await relieve(w);
        assert.deepEqual(outcome, { newCount: 2, changedCount: 0, removedCount: 0 });
        assert.deepEqual(w.onServer('Clients'), ['Nouveau devis']);
        assert.deepEqual(w.cached(INBOX_ID), ['*1 Ancien devis', '*3 Autre chose']);
        assert.deepEqual(w.cached(CLIENTS_ID), ['*1 Nouveau devis']);
        // Une règle d'enveloppe se juge sur place : le serveur n'a rien eu à chercher.
        assert.ok(!w.calls.some((call) => call.startsWith('search')));
        assert.deepEqual(
            [w.folder(INBOX_ID).total_count, w.folder(INBOX_ID).last_seen_uid, w.folder(CLIENTS_ID).unread_count],
            [2, 3, 1]
        );
    });

    it('range dès le premier message d’une boîte de réception déjà relevée vide', async () => {
        const w = world();
        w.rule('de:dupont', CLIENTS_ID);
        await relieve(w);
        assert.equal(w.folder(INBOX_ID).last_seen_uid, 0);
        w.deliver({ subject: 'Premier devis', from: 'dupont@exemple.fr' });
        await relieve(w);
        assert.deepEqual(w.onServer('Clients'), ['Premier devis']);
        assert.equal(w.folder(INBOX_ID).last_seen_uid, 1);
    });

    it('une boîte de réception recréée sur le serveur se reconstruit sans passer par les règles', async () => {
        const w = world();
        w.deliver({ subject: 'Devis', from: 'dupont@exemple.fr' });
        await relieve(w);
        w.rule('de:dupont', CLIENTS_ID);
        w.recreateInbox();
        await relieve(w);
        assert.deepEqual(w.onServer('INBOX'), ['Devis']);
        assert.deepEqual(w.cached(INBOX_ID), ['*1 Devis']);
    });

    it('la première règle créée qui correspond prend le message', async () => {
        const w = world();
        w.rule('objet:facture', INVOICES_ID);
        w.rule('de:dupont', CLIENTS_ID);
        await relieve(w);
        w.deliver({ subject: 'Facture de mars', from: 'dupont@exemple.fr' });
        w.deliver({ subject: 'Bonjour', from: 'dupont@exemple.fr' });
        await relieve(w);
        assert.deepEqual(w.onServer('Factures'), ['Facture de mars']);
        assert.deepEqual(w.onServer('Clients'), ['Bonjour']);
        // Le message pris par la première règle n'est plus proposé à la seconde.
        assert.deepEqual(
            w.calls.filter((call) => call.startsWith('move')),
            ['move INBOX>Factures 1', 'move INBOX>Clients 2']
        );
    });

    it('demande au serveur ce que l’enveloppe ne dit pas, dans la plage des arrivées', async () => {
        const w = world();
        w.rule('contenu:virement', INVOICES_ID);
        w.deliver({ subject: 'Déjà là', body: 'Votre virement' });
        await relieve(w);
        w.deliver({ subject: 'Reçu', body: 'Votre virement est parti' });
        w.deliver({ subject: 'Rien' });
        await relieve(w);
        assert.deepEqual(w.onServer('Factures'), ['Reçu']);
        assert.deepEqual(w.onServer('INBOX'), ['Déjà là', 'Rien']);
        assert.ok(w.calls.includes('search INBOX 2:3'));
    });

    it('marque comme lu avant de ranger, sur le serveur comme dans le cache', async () => {
        const w = world();
        w.rule('de:lettre', CLIENTS_ID, { mark_read: 1 });
        await relieve(w);
        w.deliver({ subject: 'Lettre du mois', from: 'lettre@exemple.fr' });
        await relieve(w);
        assert.deepEqual(w.calls.slice(-2), ['seen INBOX 1', 'move INBOX>Clients 1']);
        assert.deepEqual(w.cached(CLIENTS_ID), ['1 Lettre du mois']);
        assert.equal(w.folder(CLIENTS_ID).unread_count, 0);
    });

    it('laisse de côté une règle inactive, sans dossier, illisible, ou qui vise la boîte de réception', async () => {
        const w = world();
        w.rule('de:dupont', CLIENTS_ID, { enabled: 0 });
        w.rule('de:dupont', null);
        w.rule('de:dupont avant:hier', CLIENTS_ID);
        w.rule('de:dupont', INBOX_ID);
        await relieve(w);
        w.deliver({ subject: 'Devis', from: 'dupont@exemple.fr' });
        await relieve(w);
        assert.deepEqual(w.onServer('INBOX'), ['Devis']);
        assert.ok(!w.calls.some((call) => call.startsWith('move')));
        assert.deepEqual(w.failures, []);
    });

    it('une règle qui échoue est journalisée, et la suivante range quand même', async () => {
        const w = world({ refuses: 'Factures' });
        w.rule('objet:facture', INVOICES_ID);
        w.rule('de:dupont', CLIENTS_ID);
        await relieve(w);
        w.deliver({ subject: 'Facture', from: 'dupont@exemple.fr' });
        const outcome = await relieve(w);
        assert.equal(outcome.newCount, 1);
        assert.deepEqual(w.failures, ['Mail rule failed']);
        assert.deepEqual(w.onServer('Clients'), ['Facture']);
    });

    it('sans UID d’arrivée, relève le dossier où les messages sont partis', async () => {
        const w = world({ uidPlus: false });
        w.rule('de:dupont', CLIENTS_ID);
        await relieve(w);
        w.deliver({ subject: 'Devis', from: 'dupont@exemple.fr' });
        await relieve(w);
        assert.deepEqual(w.cached(INBOX_ID), []);
        assert.deepEqual(w.cached(CLIENTS_ID), ['*1 Devis']);
        assert.equal(w.calls.at(-1), 'sync Clients');
    });

    it('un autre dossier que la boîte de réception se relève sans règle', async () => {
        const w = world();
        w.rule('de:dupont', INVOICES_ID);
        await syncAndFile(w.session, w.repo, cipher, w.logger, w.folder(CLIENTS_ID));
        w.deliver({ subject: 'Devis', from: 'dupont@exemple.fr' }, 'Clients');
        await syncAndFile(w.session, w.repo, cipher, w.logger, w.folder(CLIENTS_ID));
        assert.deepEqual(w.onServer('Clients'), ['Devis']);
    });
});

describe('appliquer une règle à un dossier', () => {
    async function apply(
        w: World,
        row: MailRuleRow,
        sourceId: number,
        onProgress?: (done: number, total: number) => void
    ) {
        const folders = new Map([INBOX_ID, CLIENTS_ID, INVOICES_ID].map((id) => [id, w.folder(id)]));
        const rule = await readRule(cipher, row, folders);
        assert.ok(rule);
        return fileFolder(w.session, w.repo, cipher, w.folder(sourceId), rule, onProgress);
    }

    it('range tout ce qui correspond, messages jamais relevés compris', async () => {
        const w = world();
        const row = w.rule('de:dupont', CLIENTS_ID);
        w.deliver({ subject: 'Relevé', from: 'dupont@exemple.fr' });
        w.deliver({ subject: 'Autre' });
        await relieve(w);
        // Arrivé depuis, jamais relevé : le cache ne le connaît pas.
        w.deliver({ subject: 'Jamais relevé', from: 'dupont@exemple.fr' });

        assert.equal(await apply(w, row, INBOX_ID), 2);
        assert.deepEqual(w.onServer('Clients'), ['Relevé', 'Jamais relevé']);
        assert.deepEqual(w.cached(CLIENTS_ID), ['*1 Relevé', '*2 Jamais relevé']);
        assert.deepEqual(w.cached(INBOX_ID), ['*2 Autre']);
        assert.equal(w.folder(INBOX_ID).total_count, 1);
    });

    it('ne dérange pas le serveur quand rien ne correspond', async () => {
        const w = world();
        const row = w.rule('de:dupont', CLIENTS_ID);
        w.deliver({ subject: 'Autre' });
        assert.equal(await apply(w, row, INBOX_ID), 0);
        assert.deepEqual(w.calls, ['search INBOX']);
    });

    it('tranche « avec une pièce jointe » sur les enveloppes, lues pour ce que le cache ignore', async () => {
        const w = world();
        const row = w.rule('avec:pj', INVOICES_ID);
        w.deliver({ subject: 'Relevé, avec', attachment: true });
        w.deliver({ subject: 'Relevé, sans' });
        await relieve(w);
        w.deliver({ subject: 'Jamais relevé, avec', attachment: true });
        w.deliver({ subject: 'Jamais relevé, sans' });

        assert.equal(await apply(w, row, INBOX_ID), 2);
        assert.ok(w.calls.includes('envelopes INBOX 3,4'));
        assert.deepEqual(w.onServer('Factures'), ['Relevé, avec', 'Jamais relevé, avec']);
    });

    it('part par lots, et dit où il en est', async () => {
        const w = world();
        const row = w.rule('de:dupont', CLIENTS_ID);
        const total = FILING_BATCH_SIZE + 5;
        for (let i = 0; i < total; i++) w.deliver({ subject: `Devis ${i}`, from: 'dupont@exemple.fr' });
        const steps: string[] = [];
        assert.equal(await apply(w, row, INBOX_ID, (done, of) => steps.push(`${done}/${of}`)), total);
        assert.deepEqual(steps, [`0/${total}`, `${FILING_BATCH_SIZE}/${total}`, `${total}/${total}`]);
        assert.equal(w.calls.filter((call) => call.startsWith('move')).length, 2);
        assert.equal(w.onServer('INBOX').length, 0);
    });
});
