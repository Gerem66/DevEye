import type { MailFolderRow, MailRuleRow } from '../contracts/domain';
import { parseMailQuery, type MailQuery } from '../contracts/query';
import { logFailure, type SdkCipher, type SdkLogger } from '@deveye/types/sdk/server';

import type { MailSession, RemoteEnvelope } from './client';
import type { MailRepo } from './repo';
import { isEnvelopeExact, matchesLocally, toImapSearches, type EnvelopeFacts } from './search';
import { refreshFolderCounts, syncOneFolder, type SyncFolderOutcome } from './sync';
import { isOwnerSideMailError } from './_shared';

/**
 * Le rangement : ce qui fait partir des messages d'un dossier vers un autre,
 * à la main ou par une règle de tri, et tient le cache d'accord avec le
 * serveur de mail.
 */

/**
 * Un lot de rangement : assez court pour que la commande IMAP qui en liste les
 * UID tienne sur une ligne, et pour que l'avancement bouge.
 */
export const FILING_BATCH_SIZE = 200;

/**
 * Fait suivre au cache un déplacement que le serveur de mail vient de faire.
 * Un message dont le serveur a dit l'UID d'arrivée garde sa ligne, donc son
 * corps en cache, sous son nouveau dossier. Les autres quittent le dossier de
 * départ : la relève du dossier d'arrivée les ramène. Rend le nombre de ces
 * derniers, pour que l'appelant sache s'il doit relever.
 */
export async function moveCached(
    repo: MailRepo,
    from: MailFolderRow,
    to: MailFolderRow,
    uids: readonly number[],
    uidMap: ReadonlyMap<number, number> | null
): Promise<number> {
    const rows = await repo.messages.listByFolderUids(from.id, [...uids]);
    const followed = rows.flatMap((row) => {
        const uid = uidMap?.get(row.uid);
        return uid === undefined ? [] : [{ id: row.id, uid }];
    });
    // Une relève du dossier d'arrivée a pu passer entre le déplacement et ici,
    // et poser ces UID : sa ligne cède la place à celle qui porte le corps.
    await repo.messages.deleteByFolderUids(
        to.id,
        followed.map((row) => row.uid)
    );
    for (const row of followed) await repo.messages.moveFolder(row.id, to.id, row.uid);
    const kept = new Set(followed.map((row) => row.id));
    const left = rows.filter((row) => !kept.has(row.id)).map((row) => row.uid);
    await repo.messages.deleteByFolderUids(from.id, left);
    return left.length;
}

function batchesOf(uids: readonly number[]): number[][] {
    const batches: number[][] = [];
    for (let i = 0; i < uids.length; i += FILING_BATCH_SIZE) batches.push(uids.slice(i, i + FILING_BATCH_SIZE));
    return batches;
}

/** Une règle prête à ranger : sa recherche lue, son dossier retrouvé. */
export interface FilingRule {
    query: MailQuery;
    target: MailFolderRow;
    markRead: boolean;
}

/**
 * La règle telle que le rangement s'en sert, ou `null` quand elle ne peut rien
 * ranger : son dossier a quitté la boîte, ou sa recherche ne se lit pas (sous
 * ce codec, ou pour l'analyseur).
 */
export async function readRule(
    cipher: SdkCipher,
    rule: MailRuleRow,
    folders: ReadonlyMap<number, MailFolderRow>
): Promise<FilingRule | null> {
    const target = rule.folder_id === null ? undefined : folders.get(rule.folder_id);
    if (!target) return null;
    const text = await cipher.tryDecrypt(rule.query_enc);
    if (text === null) return null;
    const { query, issues, empty } = parseMailQuery(text);
    if (issues.length > 0 || empty) return null;
    return { query, target, markRead: rule.mark_read === 1 };
}

function factsOf(message: RemoteEnvelope): EnvelopeFacts {
    return {
        subject: message.subject,
        from: message.from,
        to: message.to,
        date: message.date,
        flags: { seen: message.seen, flagged: message.flagged, answered: message.answered, draft: false },
        hasAttachments: message.hasAttachments,
        snippet: ''
    };
}

/**
 * Les UID de `folder` qui répondent à la recherche, d'après le serveur de mail,
 * dans la plage `within` si elle est donnée. `avec:pj`, qu'IMAP ne sait pas
 * chercher, se tranche sur les enveloppes : celles du cache, et celles qu'on
 * va lire pour les messages jamais relevés.
 */
async function matchOnServer(
    session: MailSession,
    repo: MailRepo,
    folder: MailFolderRow,
    query: MailQuery,
    within?: { fromUid: number; toUid: number }
): Promise<number[]> {
    const hits = await session.searchUids(folder.imap_path, toImapSearches(query, within));
    if (query.hasAttachment === null) return hits;
    const kept: number[] = [];
    for (const batch of batchesOf(hits)) {
        const attached = new Map(
            (await repo.messages.listByFolderUids(folder.id, batch)).map((row) => [row.uid, row.has_attachments === 1])
        );
        const unknown = batch.filter((uid) => !attached.has(uid));
        for (const envelope of await session.fetchEnvelopes(folder.imap_path, unknown)) {
            attached.set(envelope.uid, envelope.hasAttachments);
        }
        kept.push(...batch.filter((uid) => attached.get(uid) === query.hasAttachment));
    }
    return kept;
}

/**
 * Fait partir `uids` de `from` vers `to`, par lots, sur le serveur puis dans le
 * cache. `onBatch` reçoit chaque lot parti, avec le nombre de ses lignes que le
 * cache n'a pas su faire suivre : un lot qui échoue laisse les précédents
 * faits, et l'appelant sait lesquels.
 */
async function fileMessages(
    session: MailSession,
    repo: MailRepo,
    from: MailFolderRow,
    to: MailFolderRow,
    uids: readonly number[],
    markRead: boolean,
    onBatch: (batch: readonly number[], left: number) => void
): Promise<void> {
    for (const batch of batchesOf(uids)) {
        if (markRead) {
            await session.markSeen(from.imap_path, batch);
            await repo.messages.setFlagsMany(from.id, batch, { seen: true });
        }
        const uidMap = await session.moveMessages(from.imap_path, batch, to.imap_path);
        onBatch(batch, await moveCached(repo, from, to, batch, uidMap));
    }
}

/**
 * Passe les règles actives de la boîte sur ce qui vient d'arriver dans sa boîte
 * de réception, dans l'ordre où elles ont été créées : la première qui
 * correspond prend le message. Une règle faite de seuls champs d'enveloppe se
 * juge sur place, les autres par une recherche du serveur bornée aux arrivées.
 *
 * Une règle qui échoue est journalisée et laisse la main aux suivantes : la
 * relève ne s'arrête pas pour elle. Rend le nombre de messages rangés.
 */
export async function fileArrivals(
    session: MailSession,
    repo: MailRepo,
    cipher: SdkCipher,
    logger: SdkLogger,
    inbox: MailFolderRow,
    arrivals: readonly RemoteEnvelope[]
): Promise<number> {
    if (arrivals.length === 0) return 0;
    const accountId = inbox.account_id;
    const rules = (await repo.rules.listByAccount(accountId)).filter(
        (rule) => rule.enabled === 1 && rule.folder_id !== null && rule.folder_id !== inbox.id
    );
    if (rules.length === 0) return 0;
    // Relus après la relève, qui vient de déplacer les repères de la boîte de
    // réception : recompter sur la ligne d'avant les ferait reculer.
    const folders = new Map((await repo.folders.listByAccount(accountId)).map((folder) => [folder.id, folder]));
    const from = folders.get(inbox.id);
    if (!from) return 0;

    const waiting = new Map(arrivals.map((message) => [message.uid, message]));
    const uids = [...waiting.keys()];
    const within = { fromUid: Math.min(...uids), toUid: Math.max(...uids) };
    // Par dossier d'arrivée, les lignes que seule sa relève ramènera.
    const touched = new Map<MailFolderRow, number>();
    let filed = 0;
    for (const row of rules) {
        if (waiting.size === 0) break;
        try {
            const rule = await readRule(cipher, row, folders);
            if (!rule) continue;
            const matching = isEnvelopeExact(rule.query)
                ? [...waiting.values()]
                      .filter((message) => matchesLocally(rule.query, factsOf(message)))
                      .map((message) => message.uid)
                : (await matchOnServer(session, repo, from, rule.query, within)).filter((uid) => waiting.has(uid));
            await fileMessages(session, repo, from, rule.target, matching, rule.markRead, (batch, left) => {
                for (const uid of batch) waiting.delete(uid);
                filed += batch.length;
                touched.set(rule.target, (touched.get(rule.target) ?? 0) + left);
            });
        } catch (e) {
            logFailure(logger, isOwnerSideMailError(e), { accountId, ruleId: row.id, err: e }, 'Mail rule failed');
        }
    }
    if (touched.size === 0) return 0;

    await refreshFolderCounts(repo, from);
    for (const [target, left] of touched) {
        if (left === 0) {
            await refreshFolderCounts(repo, target);
            continue;
        }
        try {
            await syncOneFolder(session, repo, cipher, target);
        } catch (e) {
            logFailure(
                logger,
                isOwnerSideMailError(e),
                { accountId, folderId: target.id, err: e },
                'Mail rule: target folder sync failed'
            );
        }
    }
    return filed;
}

/**
 * La relève d'un dossier, et pour la boîte de réception le tri de ce qui vient
 * d'y arriver. La relève de fond et celle à la demande passent toutes deux par
 * ici : une règle s'applique à chaque relève, d'où qu'elle parte.
 */
export async function syncAndFile(
    session: MailSession,
    repo: MailRepo,
    cipher: SdkCipher,
    logger: SdkLogger,
    folder: MailFolderRow,
    onProgress?: (done: number, estimatedTotal: number) => void
): Promise<SyncFolderOutcome> {
    const { arrivals, ...outcome } = await syncOneFolder(session, repo, cipher, folder, onProgress);
    if (folder.special_use === 'inbox') await fileArrivals(session, repo, cipher, logger, folder, arrivals);
    return outcome;
}

/**
 * Range dans le dossier de la règle tout ce qui lui correspond dans `source`,
 * d'après le serveur de mail : les messages jamais relevés partent aussi. Rend
 * le nombre de messages partis.
 */
export async function fileFolder(
    session: MailSession,
    repo: MailRepo,
    cipher: SdkCipher,
    source: MailFolderRow,
    rule: FilingRule,
    onProgress?: (done: number, total: number) => void
): Promise<number> {
    const uids = await matchOnServer(session, repo, source, rule.query);
    if (uids.length === 0) return 0;
    let done = 0;
    onProgress?.(done, uids.length);
    await fileMessages(session, repo, source, rule.target, uids, rule.markRead, (batch) => {
        done += batch.length;
        onProgress?.(done, uids.length);
    });
    await refreshFolderCounts(repo, source);
    // Un message jamais relevé n'avait pas de ligne à faire suivre : seule la
    // relève du dossier d'arrivée l'y pose.
    await syncOneFolder(session, repo, cipher, rule.target);
    return uids.length;
}
