import { defineSdkFeature, FeatureError, type SdkFeatureContext } from '@deveye/types/sdk/server';

import { sealedKid } from '@deveye/types/crypto';

import {
    pdfPrefs,
    pdfPrefsSet,
    pdfSignatureCount,
    pdfSignatureRemove,
    pdfSignatures,
    pdfSignatureSave
} from '../contracts/commands';
import { DEFAULT_PREFS, prefsSchema } from '../contracts/prefs';
import { SIGNATURES_MAX } from '../contracts/signatures';
import type { PdfRepo } from './repo';

type Ctx = SdkFeatureContext<PdfRepo>;

/** Les commandes du compte : l'espace est le personnel, quoi que le client ait envoyé. */
const ACCOUNT = { scope: 'account' } as const;

const now = (): number => Math.floor(Date.now() / 1000);

/** La clé des réglages dans le magasin de l'espace personnel. */
const PREFS_KEY = 'prefs';

/** Chaque signature est une cellule que le navigateur a scellée : rien ici ne l'ouvre, ni n'en juge le contenu. */
export const pdfHandlers = [
    defineSdkFeature({
        ...pdfSignatures,
        access: ACCOUNT,
        handler: async (ctx: Ctx) => ({
            signatures: (await ctx.repo.signatures(ctx.userId)).map((row) => ({
                id: row.id,
                role: row.role,
                sealed: sealedKid(row.data_enc) === null ? null : row.data_enc,
                createdAt: Number(row.created)
            }))
        })
    }),
    defineSdkFeature({
        ...pdfSignatureCount,
        access: ACCOUNT,
        handler: async (ctx: Ctx) => ({ count: await ctx.repo.countSignatures(ctx.userId) })
    }),
    defineSdkFeature({
        ...pdfSignatureSave,
        access: ACCOUNT,
        mutates: true,
        handler: async (ctx: Ctx, input) => {
            if ((await ctx.repo.countSignatures(ctx.userId)) >= SIGNATURES_MAX) {
                throw new FeatureError(
                    'conflict',
                    `Vous gardez déjà ${SIGNATURES_MAX} signatures : retirez-en une pour en garder une nouvelle.`
                );
            }
            await ctx.clientTier.assertFresh(input.sealed);
            const at = now();
            const id = await ctx.repo.insertSignature({
                workspaceId: ctx.workspaceId,
                userId: ctx.userId,
                role: input.role,
                dataEnc: input.sealed,
                at
            });
            return { signature: { id, role: input.role, sealed: input.sealed, createdAt: at } };
        }
    }),
    defineSdkFeature({
        ...pdfSignatureRemove,
        access: ACCOUNT,
        mutates: true,
        handler: async (ctx: Ctx, input) => ({ removed: await ctx.repo.removeSignature(input.id, ctx.userId) })
    }),
    defineSdkFeature({
        ...pdfPrefs,
        access: ACCOUNT,
        handler: async (ctx: Ctx) => ({ prefs: (await ctx.store.getJson(PREFS_KEY, prefsSchema)) ?? DEFAULT_PREFS })
    }),
    defineSdkFeature({
        ...pdfPrefsSet,
        access: ACCOUNT,
        mutates: true,
        handler: async (ctx: Ctx, input) => {
            await ctx.store.putJson(PREFS_KEY, prefsSchema, input.prefs);
            return { prefs: input.prefs };
        }
    })
];
