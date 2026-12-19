import {
    mailAttachmentDownload,
    mailAttachmentScan,
    mailMessageDelete,
    mailMessageGet,
    mailMessageList,
    mailMessageMove,
    mailMessageMoveMany,
    mailMessageSearch,
    mailMessageSetFlags,
    mailMessageSetFlagsMany,
    mailSend
} from '../contracts/commands';
import type { MailAddress, MailMessageSummary } from '../contracts/domain';
import { parseMailQuery } from '../contracts/query';
import { defineSdkFeature, FeatureError, logFailure } from '@deveye/types/sdk/server';

import * as mailClient from './client';
import { parseMail, sanitizeParsed, type ParsedMail } from './parse';
import { imageSourcesFor } from './sanitize';
import type { MailRepo } from './repo';
import { moveCached } from './filing';
import { matchesLocally, toImapSearches } from './search';
import { cacheEnvelopes, refreshFolderCounts, syncOneFolder } from './sync';
import {
    accountCipher,
    accountOfFolder,
    accountOfMessage,
    assertMailUnlocked,
    imapFor,
    isOwnerSideMailError,
    loadAccount,
    loadFolderWithAccount,
    loadMessageChain,
    parseTrustedImageDomains,
    refreshCallback,
    sessionFor,
    toMessageSummaryDTO,
    WRITE
} from './_shared';

/**
 * Les messages : liste paginée d'un dossier, recherche à deux jambes, corps lu
 * en direct, drapeaux, déplacement, suppression, pièce jointe à ticket, envoi.
 *
 * Tout fonctionne sur un compte projeté d'un autre espace, sous le codec de son
 * domicile (`accountCipher`). Les réglages d'affichage (domaines d'images, mode
 * de rendu, analyse externe), eux, sont ceux de l'espace où l'on lit.
 */

export const mailMessageListFeature = defineSdkFeature<
    MailRepo,
    typeof mailMessageList.command,
    typeof mailMessageList.input,
    typeof mailMessageList.output
>({
    ...mailMessageList,
    handler: async (ctx, input) => {
        const { account } = await loadFolderWithAccount(ctx, input.folderId);
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        // Le cache, et rien d'autre : la liste ne touche jamais IMAP, quel que
        // soit le palier. La fraîcheur est le travail de `mail.folderSync`, que
        // l'écran lance derrière et dont il refusionne la tête de liste.
        const rows = await ctx.repo.messages.listByFolder(input.folderId, input.cursor, input.limit);
        const messages = await Promise.all(rows.map((row) => toMessageSummaryDTO(cipher, row, account.id)));
        // A short page is the end of the folder; a full one resumes just past
        // its last row, on the same `(date, id)` key the query is ordered by.
        const last = rows[rows.length - 1];
        const nextCursor = rows.length === input.limit && last ? { date: last.date, id: last.id } : null;
        return { messages, nextCursor };
    }
});

/**
 * Ceiling on how many cached envelopes one search decrypts: everything in
 * `mail_messages` is encrypted, so a search is inherently a linear scan. The
 * response reports `scanned` so the UI can say when it hit this wall.
 */
const SEARCH_SCAN_LIMIT = 5000;

/**
 * Ceiling on envelopes pulled from IMAP for remote hits the cache doesn't hold:
 * a broad query against a large mailbox can match thousands, and the results are
 * capped for display anyway.
 */
const REMOTE_FETCH_LIMIT = 200;

/**
 * Le plafond des UID gardés d'une réponse du serveur de mail, les plus récents
 * d'abord : un critère large (« avec une pièce jointe », un mot courant) en
 * rend autant que la boîte a de messages.
 */
const REMOTE_HIT_LIMIT = 2000;

export const mailMessageSearchFeature = defineSdkFeature<
    MailRepo,
    typeof mailMessageSearch.command,
    typeof mailMessageSearch.input,
    typeof mailMessageSearch.output
>({
    ...mailMessageSearch,
    handler: async (ctx, input) => {
        const { folder, account } = await loadFolderWithAccount(ctx, input.folderId);
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);

        const { query, issues, empty } = parseMailQuery(input.query);
        if (issues.length > 0) throw new FeatureError('validation', issues[0].message);
        // Zod already rejects an empty query, but one that says nothing (blanks,
        // a keyword still waiting for its value) survives it and would otherwise
        // match every single message.
        if (empty) {
            return { messages: [], truncated: false, scanned: 0, remote: false, remoteError: null };
        }

        // Leg 1, the cache. Always runs, always cheap, and is the whole answer
        // if the mailbox turns out to be unreachable. It only vouches for what
        // an envelope can settle: an excluded word that might sit in the body
        // is left to the mail server.
        const rows = await ctx.repo.messages.listForSearch(input.folderId, SEARCH_SCAN_LIMIT);
        const found = new Map<number, MailMessageSummary>();
        for (const row of rows) {
            const summary = await toMessageSummaryDTO(cipher, row, account.id);
            if (matchesLocally(query, summary)) found.set(summary.id, summary);
        }

        // Leg 2, the mail server, which can see bodies and messages that were
        // never synced. Best-effort by design: an unreachable mailbox degrades
        // the search to its cached half rather than failing it.
        let remote = false;
        let remoteError: string | null = null;
        try {
            await imapFor(ctx, account, async (credentials) => {
                const refresh = refreshCallback(ctx, account, credentials, cipher);
                const hits = await mailClient.searchMessageUids(
                    credentials,
                    folder.imap_path,
                    toImapSearches(query),
                    refresh
                );
                const uids = hits.sort((a, b) => b - a).slice(0, REMOTE_HIT_LIMIT);

                const cached = await ctx.repo.messages.listByFolderUids(folder.id, uids);
                const known = new Set(cached.map((r) => r.uid));
                const missing = uids.filter((uid) => !known.has(uid)).slice(0, REMOTE_FETCH_LIMIT);
                if (missing.length > 0) {
                    // Caching them is what makes a remote hit usable: every later
                    // action (open, flag, delete) addresses a message by its row id.
                    const envelopes = await mailClient.fetchEnvelopesByUids(
                        credentials,
                        folder.imap_path,
                        missing,
                        refresh
                    );
                    await cacheEnvelopes(ctx.repo, cipher, folder.id, envelopes);
                    // Those rows are now part of the folder, so its unread badge
                    // and totals have to account for them.
                    await refreshFolderCounts(ctx.repo, folder);
                }
                for (const row of await ctx.repo.messages.listByFolderUids(folder.id, uids)) {
                    const summary = await toMessageSummaryDTO(cipher, row, account.id);
                    // IMAP n'a pas de clé pour « avec une pièce jointe » : l'enveloppe tranche.
                    if (query.hasAttachment !== null && summary.hasAttachments !== query.hasAttachment) continue;
                    found.set(summary.id, summary);
                }
            });
            remote = true;
        } catch (e) {
            remoteError = e instanceof Error ? e.message : String(e);
            logFailure(
                ctx.logger,
                isOwnerSideMailError(e),
                { folderId: folder.id, err: remoteError },
                'mail.messageSearch: IMAP leg failed'
            );
        }

        // Newest first, matching the folder listing's own order.
        const all = [...found.values()].sort((a, b) => b.date - a.date || b.id - a.id);
        return {
            messages: all.slice(0, input.limit),
            truncated: all.length > input.limit,
            scanned: rows.length,
            remote,
            remoteError
        };
    }
});

export const mailMessageGetFeature = defineSdkFeature<
    MailRepo,
    typeof mailMessageGet.command,
    typeof mailMessageGet.input,
    typeof mailMessageGet.output
>({
    ...mailMessageGet,
    mutates: ['mailUnread'],
    handler: async (ctx, input) => {
        const { message, folder, account } = await loadMessageChain(ctx, input.messageId);
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        // Un corps en cache se rend tel quel, sans toucher IMAP ni au drapeau :
        // l'écran, voyant le message rendu encore non lu, le marque par une
        // commande à part. Hors cache, une seule connexion lit le corps et pose
        // \Seen, sur le serveur comme dans le cache.
        const cached = await ctx.repo.bodies.find(message.id);
        const cachedPlain = cached ? await cipher.tryDecrypt(cached.body_enc) : null;
        let parsed: ParsedMail;
        let sizeBytes: number;
        let seen = message.seen === 1;
        if (cached && cachedPlain !== null) {
            parsed = JSON.parse(cachedPlain) as ParsedMail;
            sizeBytes = cached.size_bytes;
        } else {
            const raw = await imapFor(ctx, account, (credentials) =>
                mailClient.fetchMessageRaw(
                    credentials,
                    folder.imap_path,
                    message.uid,
                    { markSeen: !seen },
                    refreshCallback(ctx, account, credentials, cipher)
                )
            );
            if (!seen) {
                await ctx.repo.messages.setFlags(message.id, { seen: true });
                seen = true;
            }
            parsed = await parseMail(raw);
            sizeBytes = raw.length;
        }
        const settings = await ctx.repo.settings.get(ctx.workspaceId);
        const bodyRenderMode = settings?.body_render_mode ?? 'embedded';
        const allowRemoteImages = input.allowRemoteImages || account.allow_remote_images === 1;
        const trustedDomains = parseTrustedImageDomains(settings?.trusted_image_domains ?? null);
        const body = sanitizeParsed(parsed, {
            allowRemoteImages,
            trustedDomains,
            preserveStyling: bodyRenderMode === 'raw'
        });

        const summary = await toMessageSummaryDTO(cipher, { ...message, seen: seen ? 1 : 0 }, account.id);
        return {
            message: {
                ...summary,
                bodyHtml: body.bodyHtml,
                bodyText: body.bodyText,
                attachments: body.attachments,
                remoteImagesBlocked: body.remoteImagesBlocked,
                blockedImageSources: body.blockedImageSources,
                suspiciousLinks: body.suspiciousLinks,
                headers: body.headers,
                sizeBytes,
                folderPath: folder.imap_path,
                bodyRenderMode,
                imageSources: imageSourcesFor(allowRemoteImages, trustedDomains)
            }
        };
    }
});

export const mailMessageSetFlagsFeature = defineSdkFeature<
    MailRepo,
    typeof mailMessageSetFlags.command,
    typeof mailMessageSetFlags.input,
    typeof mailMessageSetFlags.output
>({
    ...mailMessageSetFlags,
    access: { ...WRITE, item: accountOfMessage },
    mutates: true,
    handler: async (ctx, input) => {
        const { message, folder, account } = await loadMessageChain(ctx, input.messageId, 'write');
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        await imapFor(ctx, account, (credentials) =>
            mailClient.setFlags(
                credentials,
                folder.imap_path,
                message.uid,
                input.flags,
                refreshCallback(ctx, account, credentials, cipher)
            )
        );
        const row = await ctx.repo.messages.setFlags(message.id, input.flags);
        if (!row) throw new FeatureError('not_found', 'Message introuvable');
        return { message: await toMessageSummaryDTO(cipher, row, account.id) };
    }
});

export const mailMessageSetFlagsManyFeature = defineSdkFeature<
    MailRepo,
    typeof mailMessageSetFlagsMany.command,
    typeof mailMessageSetFlagsMany.input,
    typeof mailMessageSetFlagsMany.output
>({
    ...mailMessageSetFlagsMany,
    access: { ...WRITE, item: accountOfFolder },
    mutates: true,
    handler: async (ctx, input) => {
        const { folder, account } = await loadFolderWithAccount(ctx, input.folderId, 'write');
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        // Les identifiants d'un autre dossier sont ignorés plutôt que refusés :
        // la sélection de l'écran peut survivre à un message déplacé entre-temps.
        const uids =
            input.messageIds === null ? null : await ctx.repo.messages.listUidsByIds(folder.id, input.messageIds);
        if (uids !== null && uids.length === 0) return { count: 0 };
        await imapFor(ctx, account, (credentials) =>
            mailClient.setFlagsMany(
                credentials,
                folder.imap_path,
                uids,
                input.flags,
                refreshCallback(ctx, account, credentials, cipher)
            )
        );
        const count = await ctx.repo.messages.setFlagsMany(folder.id, uids, input.flags);
        if (input.flags.seen !== undefined) await refreshFolderCounts(ctx.repo, folder);
        return { count };
    }
});

export const mailMessageMoveFeature = defineSdkFeature<
    MailRepo,
    typeof mailMessageMove.command,
    typeof mailMessageMove.input,
    typeof mailMessageMove.output
>({
    ...mailMessageMove,
    access: { ...WRITE, item: accountOfMessage },
    mutates: true,
    handler: async (ctx, input) => {
        const { message, folder, account } = await loadMessageChain(ctx, input.messageId, 'write');
        const target = await ctx.repo.folders.findById(input.toFolderId);
        if (!target || target.account_id !== account.id)
            throw new FeatureError('not_found', 'Dossier cible introuvable');
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        const newUid = await imapFor(ctx, account, (credentials) =>
            mailClient.moveMessage(
                credentials,
                folder.imap_path,
                message.uid,
                target.imap_path,
                refreshCallback(ctx, account, credentials, cipher)
            )
        );
        await ctx.repo.messages.moveFolder(message.id, target.id, newUid);
        return { id: message.id };
    }
});

export const mailMessageMoveManyFeature = defineSdkFeature<
    MailRepo,
    typeof mailMessageMoveMany.command,
    typeof mailMessageMoveMany.input,
    typeof mailMessageMoveMany.output
>({
    ...mailMessageMoveMany,
    access: { ...WRITE, item: accountOfFolder },
    mutates: true,
    handler: async (ctx, input) => {
        const { folder, account } = await loadFolderWithAccount(ctx, input.folderId, 'write');
        const target = await ctx.repo.folders.findById(input.toFolderId);
        if (!target || target.account_id !== account.id) {
            throw new FeatureError('not_found', 'Dossier d’arrivée introuvable');
        }
        if (target.id === folder.id) return { count: 0 };
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        // Comme pour un marquage en masse : la sélection de l'écran peut
        // survivre à un message parti entre-temps, qui est alors ignoré.
        const uids = await ctx.repo.messages.listUidsByIds(folder.id, input.messageIds);
        if (uids.length === 0) return { count: 0 };
        await sessionFor(ctx, account, cipher, async (session) => {
            const uidMap = await session.moveMessages(folder.imap_path, uids, target.imap_path);
            const left = await moveCached(ctx.repo, folder, target, uids, uidMap);
            // Sans les UID d'arrivée, seule une relève du dossier d'arrivée dit
            // où les messages sont : elle se fait sur la connexion déjà ouverte.
            if (left > 0) await syncOneFolder(session, ctx.repo, cipher, target);
            else await refreshFolderCounts(ctx.repo, target);
            await refreshFolderCounts(ctx.repo, folder);
        });
        return { count: uids.length };
    }
});

export const mailMessageDeleteFeature = defineSdkFeature<
    MailRepo,
    typeof mailMessageDelete.command,
    typeof mailMessageDelete.input,
    typeof mailMessageDelete.output
>({
    ...mailMessageDelete,
    access: { ...WRITE, item: accountOfMessage },
    mutates: true,
    handler: async (ctx, input) => {
        const { message, folder, account } = await loadMessageChain(ctx, input.messageId, 'write');
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        const folders = await ctx.repo.folders.listByAccount(account.id);
        const trash = folders.find((f) => f.special_use === 'trash');

        await imapFor(ctx, account, async (credentials) => {
            const refresh = refreshCallback(ctx, account, credentials, cipher);
            if (trash && trash.id !== folder.id) {
                const newUid = await mailClient.moveMessage(
                    credentials,
                    folder.imap_path,
                    message.uid,
                    trash.imap_path,
                    refresh
                );
                await ctx.repo.messages.moveFolder(message.id, trash.id, newUid);
            } else {
                await mailClient.deleteMessage(credentials, folder.imap_path, message.uid, refresh);
                await ctx.repo.messages.delete(message.id);
            }
        });
        return { id: input.messageId };
    }
});

/**
 * L'URL à ticket d'une pièce jointe : un ticket de session de deux minutes (le
 * temps que le navigateur suive le lien) qui porte le message et la pièce, rendu
 * par la route publique du module (`routes.ts`) contre les codecs de l'appelant.
 */
export const mailAttachmentDownloadFeature = defineSdkFeature<
    MailRepo,
    typeof mailAttachmentDownload.command,
    typeof mailAttachmentDownload.input,
    typeof mailAttachmentDownload.output
>({
    ...mailAttachmentDownload,
    handler: async (ctx, input) => {
        const { account } = await loadMessageChain(ctx, input.messageId);
        // La route relit la pièce chez IMAP : le refus se dit ici, où l'écran sait l'expliquer.
        await ctx.quota.assertActive('accounts', String(account.id));
        const token = await ctx.secrecy.ticket(
            { messageId: input.messageId, attachmentId: input.attachmentId },
            { ttlSeconds: 120 }
        );
        return { downloadUrl: `/api/mail/attachment?token=${encodeURIComponent(token)}` };
    }
});

export const mailAttachmentScanFeature = defineSdkFeature<
    MailRepo,
    typeof mailAttachmentScan.command,
    typeof mailAttachmentScan.input,
    typeof mailAttachmentScan.output
>({
    ...mailAttachmentScan,
    handler: async (ctx, input) => {
        await loadMessageChain(ctx, input.messageId);
        const settings = await ctx.repo.settings.get(ctx.workspaceId);
        if (!settings || settings.external_scan_enabled_default !== 1) {
            throw new FeatureError('forbidden', "L'analyse externe n'est pas activée pour ce compte");
        }
        // No scan provider is wired: this never fabricates a verdict.
        return { status: 'unknown' as const, provider: null };
    }
});

function addressLine(a: MailAddress): string {
    return a.name ? `${a.name} <${a.address}>` : a.address;
}

export const mailSendFeature = defineSdkFeature<
    MailRepo,
    typeof mailSend.command,
    typeof mailSend.input,
    typeof mailSend.output
>({
    ...mailSend,
    access: { ...WRITE, item: 'accountId' },
    mutates: true,
    handler: async (ctx, input) => {
        const account = await loadAccount(ctx, input.accountId, 'write');
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        const fromEmail = (await cipher.tryDecrypt(account.email_address_enc)) ?? '';

        const result = await imapFor(ctx, account, (credentials) =>
            mailClient.sendMail(
                credentials,
                {
                    from: fromEmail,
                    to: input.to,
                    cc: input.cc,
                    bcc: input.bcc,
                    subject: input.subject,
                    text: input.bodyText,
                    html: input.bodyHtml,
                    attachments: input.attachments?.map((a) => ({
                        filename: a.filename,
                        contentType: a.mimeType,
                        content: Buffer.from(a.contentBase64, 'base64')
                    })),
                    inReplyTo: input.inReplyTo
                },
                refreshCallback(ctx, account, credentials, cipher)
            )
        );

        ctx.audit({
            action: 'mail.send',
            description: `Mail envoyé à ${input.to.map(addressLine).join(', ')}`,
            metadata: { accountId: account.id, subject: input.subject }
        });
        return { ok: true, messageId: result.messageId };
    }
});
