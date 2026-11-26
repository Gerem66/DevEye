import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { z, ZodType } from 'zod';

import { passwordAdd, passwordCount, passwordDelete, passwordEdit, passwordList } from '../contracts/commands';
import type { PasswordRow } from '../contracts/domain';
import { FeatureError, type SdkFeatureContext } from '@deveye/types/sdk/server';
import { createTestContext, paperCell, readPaperCell } from '@deveye/types/sdk/testing';

import { passwordHandlers } from './handlers';
import type { PasswordRepo } from './repo';

/**
 * Ce qui se vérifie ici ne lève nulle part ailleurs : le serveur range la
 * cellule que le navigateur a scellée et n'en accepte aucune autre forme, une
 * session scellée ne liste ni n'écrit, et le compte de la carte d'accueil
 * répond même verrouillé.
 */

/** Le handler d'un contrat, typé par ce contrat (le registre est hétérogène). */
function handlerFor<C extends { command: string; input: ZodType; output: ZodType }>(contract: C) {
    const def = passwordHandlers.find((h) => h.command === contract.command);
    assert.ok(def, `handler ${contract.command} manquant`);
    return def.handler as (
        ctx: SdkFeatureContext<PasswordRepo>,
        input: z.output<C['input']>
    ) => Promise<z.input<C['output']>>;
}

interface FakeRepo extends PasswordRepo {
    rows: PasswordRow[];
}

/** Un dépôt en mémoire, même contrat que le vrai. Le tableau est muté en
 *  place, jamais réassigné : les tests lisent `repo.rows` après coup. */
function fakeRepo(): FakeRepo {
    let seq = 0;
    return {
        rows: [],
        async listByWorkspace(workspaceId) {
            return this.rows.filter((r) => r.workspace_id === workspaceId);
        },
        async countByWorkspace(workspaceId) {
            return this.rows.filter((r) => r.workspace_id === workspaceId).length;
        },
        async findById(id, workspaceId) {
            return this.rows.find((r) => r.id === id && r.workspace_id === workspaceId) ?? null;
        },
        async create({ userId, workspaceId, content }) {
            const row: PasswordRow = {
                id: ++seq,
                user_id: userId,
                workspace_id: workspaceId,
                content,
                date: Date.now()
            };
            this.rows.push(row);
            return row;
        },
        async update(id, workspaceId, content) {
            const row = await this.findById(id, workspaceId);
            if (!row) return null;
            row.content = content;
            return row;
        },
        async delete(id, workspaceId) {
            const i = this.rows.findIndex((r) => r.id === id && r.workspace_id === workspaceId);
            if (i === -1) return false;
            this.rows.splice(i, 1);
            return true;
        }
    };
}

const ENTRY = JSON.stringify({
    category: 'Web',
    service: 'GitHub',
    email: 'gerem@example.com',
    password: 's3cret',
    status: 'active'
});

const refused = (code: string) => (e: unknown) => e instanceof FeatureError && e.code === code;

describe('password.add / password.list', () => {
    it('range la cellule telle qu’elle arrive, et la rend telle quelle', async () => {
        const repo = fakeRepo();
        const ctx = createTestContext({ repo });
        const sealed = paperCell(ENTRY);

        const added = await handlerFor(passwordAdd)(ctx, { sealed });
        assert.equal(added.passwordId, 1);
        assert.equal(repo.rows[0].content, sealed);
        assert.equal(ctx.recorded.audits[0].action, 'password.create');

        const listed = await handlerFor(passwordList)(ctx, {});
        assert.deepEqual(listed.entries, [{ id: 1, sealed }]);
        assert.equal(readPaperCell(listed.entries[0].sealed ?? ''), ENTRY);
    });

    it('refuse ce qui n’est pas une cellule, et une cellule d’une clé qui n’est plus la courante', async () => {
        const repo = fakeRepo();
        const ctx = createTestContext({ repo, clientKid: 2 });

        await assert.rejects(handlerFor(passwordAdd)(ctx, { sealed: ENTRY }), refused('validation'));
        await assert.rejects(handlerFor(passwordAdd)(ctx, { sealed: paperCell(ENTRY, 1) }), refused('conflict'));
        assert.equal(repo.rows.length, 0);

        await handlerFor(passwordAdd)(ctx, { sealed: paperCell(ENTRY, 2) });
        assert.equal(repo.rows.length, 1);
    });

    it('rend sans contenu une entrée restée sous l’étage de session, que l’hôte n’a pas encore convertie', async () => {
        const repo = fakeRepo();
        const ctx = createTestContext({ repo });
        await repo.create({ userId: 1, workspaceId: ctx.workspaceId, content: 'blob-de-l-etage-de-session' });

        const listed = await handlerFor(passwordList)(ctx, {});
        assert.deepEqual(listed.entries, [{ id: 1, sealed: null }]);
    });
});

describe('le verrou', () => {
    it('refuse la liste et les écritures sur une session scellée, avec le code que l’invite attend', async () => {
        const repo = fakeRepo();
        const added = await handlerFor(passwordAdd)(createTestContext({ repo }), { sealed: paperCell(ENTRY) });

        const locked = createTestContext({ repo, unlocked: false });
        await assert.rejects(handlerFor(passwordList)(locked, {}), refused('locked'));
        await assert.rejects(handlerFor(passwordAdd)(locked, { sealed: paperCell(ENTRY) }), refused('locked'));
        await assert.rejects(
            handlerFor(passwordEdit)(locked, { passwordId: added.passwordId, sealed: paperCell('autre') }),
            refused('locked')
        );
        assert.equal(repo.rows.length, 1);
        assert.equal(readPaperCell(repo.rows[0].content), ENTRY);
    });

    it('compte quand même : la carte d’accueil ne dépend pas du mot de passe', async () => {
        const repo = fakeRepo();
        await handlerFor(passwordAdd)(createTestContext({ repo }), { sealed: paperCell(ENTRY) });

        const locked = createTestContext({ repo, unlocked: false });
        assert.deepEqual(await handlerFor(passwordCount)(locked, {}), { count: 1 });
        // Borné à l'espace : un autre espace ne voit rien.
        assert.deepEqual(await handlerFor(passwordCount)(createTestContext({ repo, workspaceId: 7 }), {}), {
            count: 0
        });
    });
});

describe('password.edit', () => {
    it('remplace la cellule, dans son espace seulement', async () => {
        const repo = fakeRepo();
        const ctx = createTestContext({ repo });
        const added = await handlerFor(passwordAdd)(ctx, { sealed: paperCell(ENTRY) });

        const next = paperCell('{"password":"n3w"}');
        const edited = await handlerFor(passwordEdit)(ctx, { passwordId: added.passwordId, sealed: next });
        assert.equal(edited.passwordId, added.passwordId);
        assert.equal(repo.rows[0].content, next);
        assert.equal(ctx.recorded.audits.at(-1)?.action, 'password.edit');

        await assert.rejects(handlerFor(passwordEdit)(ctx, { passwordId: 99, sealed: next }), /not found/i);
        await assert.rejects(
            handlerFor(passwordEdit)(createTestContext({ repo, workspaceId: 7 }), {
                passwordId: added.passwordId,
                sealed: paperCell('ailleurs')
            }),
            /not found/i
        );
        assert.equal(repo.rows[0].content, next);
    });
});

describe('password.delete', () => {
    it("retire la ligne, et le compte suit ; une seconde suppression n'a plus rien à retirer", async () => {
        const repo = fakeRepo();
        const ctx = createTestContext({ repo });
        const added = await handlerFor(passwordAdd)(ctx, { sealed: paperCell(ENTRY) });

        const removed = await handlerFor(passwordDelete)(ctx, { passwordId: added.passwordId });
        assert.equal(removed.passwordId, added.passwordId);
        assert.equal(repo.rows.length, 0);
        assert.deepEqual(await handlerFor(passwordCount)(ctx, {}), { count: 0 });
        assert.equal(ctx.recorded.audits.at(-1)?.action, 'password.delete');

        await assert.rejects(handlerFor(passwordDelete)(ctx, { passwordId: added.passwordId }), /not found/i);
    });
});
