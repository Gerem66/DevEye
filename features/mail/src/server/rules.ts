import { mailRuleApply, mailRuleCreate, mailRuleDelete, mailRuleList, mailRuleUpdate } from '../contracts/commands';
import { MAIL_RULES_MAX_PER_ACCOUNT, type MailFolderRow, type MailRule, type MailRuleRow } from '../contracts/domain';
import { parseMailQuery } from '../contracts/query';
import { defineSdkFeature, FeatureError, type SdkCipher } from '@deveye/types/sdk/server';

import { fileFolder, readRule } from './filing';
import type { MailRepo } from './repo';
import {
    accountCipher,
    accountOfRule,
    assertMailUnlocked,
    loadAccount,
    sessionFor,
    WRITE,
    type Ctx,
    type ItemLevel
} from './_shared';

/**
 * Les règles de tri d'une boîte. Elles s'écrivent aussi depuis une fenêtre
 * partagée : une règle ne relie la boîte à rien de l'espace qui la partage.
 * C'est `filing.ts` qui les fait jouer, à chaque relève de la boîte de
 * réception.
 */

async function toRuleDTO(cipher: SdkCipher, row: MailRuleRow): Promise<MailRule> {
    return {
        id: row.id,
        accountId: row.account_id,
        folderId: row.folder_id,
        query: (await cipher.tryDecrypt(row.query_enc)) ?? '',
        markRead: row.mark_read === 1,
        enabled: row.enabled === 1,
        created: row.created
    };
}

async function loadRuleWithAccount(ctx: Ctx, ruleId: number, level: ItemLevel) {
    const rule = await ctx.repo.rules.findById(ruleId);
    if (!rule) throw new FeatureError('not_found', 'Règle introuvable');
    const account = await loadAccount(ctx, rule.account_id, level);
    return { rule, account };
}

/** Une règle sans critère rangerait toute la boîte, et une recherche que l'analyseur reproche ne range rien. */
function assertRuleQuery(text: string): void {
    const { issues, empty } = parseMailQuery(text);
    if (issues.length > 0) throw new FeatureError('validation', issues[0].message);
    if (empty) throw new FeatureError('validation', 'Une règle a besoin d’au moins un critère.');
}

/** Le dossier où une règle range : un dossier de la boîte, jamais celui d'où elle prend. */
async function loadRuleTarget(ctx: Ctx, accountId: number, folderId: number): Promise<MailFolderRow> {
    const folder = await ctx.repo.folders.findById(folderId);
    if (!folder || folder.account_id !== accountId) throw new FeatureError('not_found', 'Dossier introuvable');
    if (folder.special_use === 'inbox') {
        throw new FeatureError(
            'validation',
            'Une règle range hors de la boîte de réception : choisissez un autre dossier.'
        );
    }
    return folder;
}

export const mailRuleListFeature = defineSdkFeature<
    MailRepo,
    typeof mailRuleList.command,
    typeof mailRuleList.input,
    typeof mailRuleList.output
>({
    ...mailRuleList,
    handler: async (ctx, input) => {
        const account = await loadAccount(ctx, input.accountId);
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        const rows = await ctx.repo.rules.listByAccount(account.id);
        return { rules: await Promise.all(rows.map((row) => toRuleDTO(cipher, row))) };
    }
});

export const mailRuleCreateFeature = defineSdkFeature<
    MailRepo,
    typeof mailRuleCreate.command,
    typeof mailRuleCreate.input,
    typeof mailRuleCreate.output
>({
    ...mailRuleCreate,
    access: { ...WRITE, item: 'accountId' },
    mutates: true,
    handler: async (ctx, input) => {
        const account = await loadAccount(ctx, input.accountId, 'write');
        assertRuleQuery(input.query);
        const target = await loadRuleTarget(ctx, account.id, input.folderId);
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        if ((await ctx.repo.rules.listByAccount(account.id)).length >= MAIL_RULES_MAX_PER_ACCOUNT) {
            throw new FeatureError(
                'validation',
                `Cette boîte a déjà ${MAIL_RULES_MAX_PER_ACCOUNT} règles : supprimez-en une avant d’en ajouter.`
            );
        }
        const row = await ctx.repo.rules.create(account.id, {
            folderId: target.id,
            queryEnc: await cipher.encrypt(input.query),
            markRead: input.markRead
        });
        return { rule: await toRuleDTO(cipher, row) };
    }
});

export const mailRuleUpdateFeature = defineSdkFeature<
    MailRepo,
    typeof mailRuleUpdate.command,
    typeof mailRuleUpdate.input,
    typeof mailRuleUpdate.output
>({
    ...mailRuleUpdate,
    access: { ...WRITE, item: accountOfRule },
    mutates: true,
    handler: async (ctx, input) => {
        const { rule, account } = await loadRuleWithAccount(ctx, input.ruleId, 'write');
        assertRuleQuery(input.query);
        const target = await loadRuleTarget(ctx, account.id, input.folderId);
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        const row = await ctx.repo.rules.update(account.id, rule.id, {
            folderId: target.id,
            queryEnc: await cipher.encrypt(input.query),
            markRead: input.markRead,
            enabled: input.enabled
        });
        if (!row) throw new FeatureError('not_found', 'Règle introuvable');
        return { rule: await toRuleDTO(cipher, row) };
    }
});

export const mailRuleDeleteFeature = defineSdkFeature<
    MailRepo,
    typeof mailRuleDelete.command,
    typeof mailRuleDelete.input,
    typeof mailRuleDelete.output
>({
    ...mailRuleDelete,
    access: { ...WRITE, item: accountOfRule },
    mutates: true,
    handler: async (ctx, input) => {
        const { rule, account } = await loadRuleWithAccount(ctx, input.ruleId, 'write');
        await ctx.repo.rules.delete(account.id, rule.id);
        return { id: rule.id };
    }
});

export const mailRuleApplyFeature = defineSdkFeature<
    MailRepo,
    typeof mailRuleApply.command,
    typeof mailRuleApply.input,
    typeof mailRuleApply.output
>({
    ...mailRuleApply,
    access: { ...WRITE, item: accountOfRule },
    mutates: true,
    handler: async (ctx, input) => {
        const { rule, account } = await loadRuleWithAccount(ctx, input.ruleId, 'write');
        const folders = new Map((await ctx.repo.folders.listByAccount(account.id)).map((f) => [f.id, f]));
        const source = folders.get(input.folderId);
        if (!source) throw new FeatureError('not_found', 'Dossier introuvable');
        await assertMailUnlocked(ctx, account.security_tier);
        const cipher = await accountCipher(ctx, account);
        const ready = await readRule(cipher, rule, folders);
        if (!ready) {
            throw new FeatureError(
                'validation',
                rule.folder_id === null || !folders.has(rule.folder_id)
                    ? 'Cette règle n’a plus de dossier : choisissez-en un avant de l’appliquer.'
                    : 'La recherche de cette règle ne se lit plus : corrigez-la avant de l’appliquer.'
            );
        }
        if (ready.target.id === source.id) return { count: 0 };
        const count = await sessionFor(ctx, account, cipher, (session) =>
            fileFolder(session, ctx.repo, cipher, source, ready, (done, total) =>
                ctx.progress({ done, total, step: 'Rangement des messages' })
            )
        );
        return { count };
    }
});
