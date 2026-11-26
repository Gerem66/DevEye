import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { z, ZodType } from 'zod';

import { FeatureError, type SdkFeatureContext } from '@deveye/types/sdk/server';
import { createTestContext, paperCell, readPaperCell, type TestContextOverrides } from '@deveye/types/sdk/testing';

import {
    pdfPrefs,
    pdfPrefsSet,
    pdfSignatureCount,
    pdfSignatureRemove,
    pdfSignatures,
    pdfSignatureSave
} from '../contracts/commands';
import { DEFAULT_PREFS, type Prefs } from '../contracts/prefs';
import { SIGNATURES_MAX } from '../contracts/signatures';
import { pdfHandlers } from './handlers';
import type { PdfRepo } from './repo';
import { memoryRepo } from './testing';

function handlerFor<C extends { command: string; input: ZodType; output: ZodType }>(contract: C) {
    const def = pdfHandlers.find((h) => h.command === contract.command);
    assert.ok(def, `handler ${contract.command} manquant`);
    return def.handler as (
        ctx: SdkFeatureContext<PdfRepo>,
        input: z.output<C['input']>
    ) => Promise<z.input<C['output']>>;
}

const context = (repo: PdfRepo, over: TestContextOverrides<PdfRepo> = {}) => createTestContext({ repo, ...over });

describe('signatures gardées', () => {
    const DRAWN = JSON.stringify({ kind: 'path', path: 'M 0 0 L 10 10', width: 10, height: 10, stroke: 2 });
    const drawn = { role: 'signature' as const, sealed: paperCell(DRAWN) };

    it('range la cellule telle quelle, la rend telle quelle, et ne montre à un compte que les siennes', async () => {
        const repo = memoryRepo();
        const mine = context(repo);
        const { signature } = await handlerFor(pdfSignatureSave)(mine, drawn);
        assert.equal(repo.rows[0].data_enc, drawn.sealed);
        const listed = await handlerFor(pdfSignatures)(mine, {});
        assert.deepEqual(
            listed.signatures.map((s) => [s.id, s.role, s.sealed]),
            [[signature.id, 'signature', drawn.sealed]]
        );
        assert.equal(readPaperCell(listed.signatures[0].sealed ?? ''), DRAWN);
        assert.deepEqual(await handlerFor(pdfSignatureCount)(mine, {}), { count: 1 });

        const other = context(repo, { userId: 2 });
        assert.equal((await handlerFor(pdfSignatures)(other, {})).signatures.length, 0);
        assert.deepEqual(await handlerFor(pdfSignatureCount)(other, {}), { count: 0 });
        assert.deepEqual(await handlerFor(pdfSignatureRemove)(other, { id: signature.id }), { removed: false });
        assert.deepEqual(await handlerFor(pdfSignatureRemove)(mine, { id: signature.id }), { removed: true });
    });

    it('refuse ce qui n’est pas une cellule, et une cellule d’une clé qui n’est plus la courante', async () => {
        const repo = memoryRepo();
        const ctx = context(repo, { clientKid: 2 });
        const refused = (code: string) => (e: unknown) => e instanceof FeatureError && e.code === code;
        await assert.rejects(
            handlerFor(pdfSignatureSave)(ctx, { role: 'signature', sealed: DRAWN }),
            refused('validation')
        );
        await assert.rejects(handlerFor(pdfSignatureSave)(ctx, drawn), refused('conflict'));
        assert.equal(repo.rows.length, 0);
    });

    it('rend sans contenu une signature restée sous l’étage ouvert, que l’hôte n’a pas encore convertie', async () => {
        const repo = memoryRepo();
        const ctx = context(repo);
        await repo.insertSignature({ workspaceId: 1, userId: 1, role: 'initials', dataEnc: 'blob-d-avant', at: 5 });
        assert.deepEqual((await handlerFor(pdfSignatures)(ctx, {})).signatures, [
            { id: 1, role: 'initials', sealed: null, createdAt: 5 }
        ]);
    });

    it('en garde six au plus', async () => {
        const repo = memoryRepo();
        const ctx = context(repo);
        for (let i = 0; i < SIGNATURES_MAX; i++) await handlerFor(pdfSignatureSave)(ctx, drawn);
        await assert.rejects(
            handlerFor(pdfSignatureSave)(ctx, drawn),
            (e: unknown) => e instanceof FeatureError && e.code === 'conflict'
        );
    });
});

describe('réglages du compte', () => {
    it('vaut les défauts tant que rien n’est écrit, puis ce qui a été écrit', async () => {
        const ctx = context(memoryRepo());
        assert.deepEqual(await handlerFor(pdfPrefs)(ctx, {}), { prefs: DEFAULT_PREFS });
        const prefs: Prefs = { inks: ['#ff8000', null, '#123456'], signature: 4, initials: null, thumbs: 'large' };
        await handlerFor(pdfPrefsSet)(ctx, { prefs });
        assert.deepEqual(await handlerFor(pdfPrefs)(ctx, {}), { prefs });
    });
});
