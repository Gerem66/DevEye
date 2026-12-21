import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { UserSecretKeyRow } from '@deveye/types';
import { importHeldKey, newClientKey, openSealed, seal } from '@deveye/types/crypto';

import type { Database } from '@/db';
import { memoryClientKeys } from '@/db/repos/clientKeys.fake';
import { memoryMemberKeys } from '@/db/repos/memberKeys.fake';
import Encryption from '@/Services/Encryption';
import { deviceCrypto, deviceKeys, freshKdf } from '@/Services/debug/e2e/device';
import { FeatureError, type FeatureContext } from '../_define';
import { clientKeysCreateFeature, clientKeysMineFeature, clientKeysWorkspaceFeature } from './index';

const crypt = new Encryption('a'.repeat(32), 'b'.repeat(32));
const USER = 31;

/** Un compte, chiffré par mot de passe ou non, dans un espace personnel ou partagé. */
function account(options: { wrapped: boolean; unlocked?: boolean; shared?: boolean }) {
    const keys = memoryClientKeys();
    const sealed = memoryMemberKeys();
    const audits: string[] = [];
    const state = { wrapped: options.wrapped, unlocked: options.unlocked ?? true };
    const db = {
        userClientKeys: keys.userClientKeys,
        workspaceClientKeys: keys.workspaceClientKeys,
        memberKeys: sealed.memberKeys,
        transaction: <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(db)
    } as unknown as Database;
    const ctx = {
        userId: USER,
        workspaceId: 9,
        workspace: { id: 9, kind: options.shared ? 'shared' : 'personal' },
        db,
        crypt,
        secretKeys: {
            ensureRow: async () => ({ wrap_mode: state.wrapped ? 'password' : 'server' }) as UserSecretKeyRow,
            isPasswordWrapped: (row: UserSecretKeyRow) => row.wrap_mode === 'password'
        },
        secure: { isUnlockedPassive: async () => state.unlocked },
        audit: (entry: { action: string }) => void audits.push(entry.action)
    } as unknown as FeatureContext;
    return { ctx, keys, sealed, audits, state };
}

const refused = (code: string) => (error: unknown) => error instanceof FeatureError && error.code === code;

/** Une clé que l'appareil vient de tirer pour ce rang, sous la clé d'un mot de passe. */
async function drawn(kid: number) {
    const device = await deviceKeys('correct horse battery staple', freshKdf());
    return { device, ...(await newClientKey(deviceCrypto, { userId: USER, kid }, device.kek)) };
}

describe('clientKeys.mine', () => {
    it('tire et garde la première clé d’un compte sans chiffrement par mot de passe, une fois', async () => {
        const { ctx, keys } = account({ wrapped: false });
        const first = await clientKeysMineFeature.handler(ctx, {});
        const again = await clientKeysMineFeature.handler(ctx, {});

        assert.equal(first.userId, USER);
        assert.deepEqual(
            first.keys.map((k) => [k.kid, k.state, k.wrapped, k.recoveryCopy]),
            [[1, 'current', null, false]]
        );
        assert.deepEqual(again, first);
        // En base, la clé n'est pas en clair : elle est scellée sous la clé du serveur, liée à sa ligne.
        assert.ok(!keys.users[0].escrow?.includes(first.keys[0].held ?? '?'));
        const key = await importHeldKey(deviceCrypto, first.keys[0].held ?? '');
        assert.equal(await openSealed(deviceCrypto, () => key, await seal(deviceCrypto, key, 1, 'lisible')), 'lisible');
    });

    it('ne tire rien pour un compte chiffré par mot de passe : c’est à son appareil de le faire', async () => {
        const { ctx, keys } = account({ wrapped: true });
        assert.deepEqual((await clientKeysMineFeature.handler(ctx, {})).keys, []);
        assert.equal(keys.users.length, 0);
    });

    it('dit les rangs des clés perdues avec un mot de passe oublié, sans les remettre', async () => {
        const { ctx, keys } = account({ wrapped: true });
        const first = await drawn(1);
        await clientKeysCreateFeature.handler(ctx, { kid: 1, wrapped: first.wrapped });
        await keys.userClientKeys.lose(USER, 1);
        const out = await clientKeysMineFeature.handler(ctx, {});
        assert.deepEqual([out.keys, out.lost], [[], [1]]);
    });
});

describe('clientKeys.create', () => {
    it('range la clé emballée telle quelle, et met les précédentes en retrait', async () => {
        const { ctx, keys, audits } = account({ wrapped: true });
        const first = await drawn(1);
        await clientKeysCreateFeature.handler(ctx, { kid: 1, wrapped: first.wrapped });
        const second = await drawn(2);
        const { keys: listed } = await clientKeysCreateFeature.handler(ctx, { kid: 2, wrapped: second.wrapped });

        assert.deepEqual(
            listed.map((k) => [k.kid, k.state, k.wrapped, k.held, k.recoveryCopy]),
            [
                [1, 'retiring', first.wrapped, null, false],
                [2, 'current', second.wrapped, null, false]
            ]
        );
        assert.ok(keys.users.every((row) => row.escrow === null));
        assert.deepEqual(audits, ['clientKeys.create', 'clientKeys.create']);
    });

    it('refuse une clé hors de son rang, sans rien écrire', async () => {
        const { ctx, keys } = account({ wrapped: true });
        const key = await drawn(3);
        await assert.rejects(
            clientKeysCreateFeature.handler(ctx, { kid: 3, wrapped: key.wrapped }),
            refused('conflict')
        );
        assert.equal(keys.users.length, 0);
    });

    it('refuse de garder une clé qu’il ne doit pas connaître, pour un compte sans chiffrement par mot de passe', async () => {
        const { ctx } = account({ wrapped: false });
        const key = await drawn(1);
        await assert.rejects(
            clientKeysCreateFeature.handler(ctx, { kid: 1, wrapped: key.wrapped }),
            refused('conflict')
        );
    });

    it('demande une session déverrouillée : une clé neuve met la précédente en retrait', async () => {
        const { ctx, keys } = account({ wrapped: true, unlocked: false });
        const key = await drawn(1);
        await assert.rejects(clientKeysCreateFeature.handler(ctx, { kid: 1, wrapped: key.wrapped }), refused('locked'));
        assert.equal(keys.users.length, 0);
    });
});

describe('clientKeys.workspace', () => {
    it('tire et garde la clé d’un espace partagé, la même pour chaque membre', async () => {
        const { ctx } = account({ wrapped: true, shared: true });
        const first = await clientKeysWorkspaceFeature.handler(ctx, {});
        const again = await clientKeysWorkspaceFeature.handler({ ...ctx, userId: USER + 1 } as FeatureContext, {});

        assert.deepEqual(
            first.keys.map((k) => [k.kid, k.state, k.held.length]),
            [[1, 'current', 43]]
        );
        assert.deepEqual(again, first);
    });

    it('dit les rangs des clés de fonctionnalité abandonnées, pas ceux des clés retirées une fois vidées', async () => {
        const { ctx, sealed } = account({ wrapped: true, shared: true });
        for (const [feature, kid, lost] of [
            ['password', 1, true],
            ['notes', 2, false]
        ] as const) {
            await sealed.memberKeys.seal(9, feature, USER);
            await sealed.memberKeys.insertKey(9, feature, kid, USER);
            await sealed.memberKeys.unseal(9, feature, lost);
        }
        const out = await clientKeysWorkspaceFeature.handler(ctx, {});
        assert.deepEqual(out.lost, [1]);
        // La clé de l'espace prend le rang suivant : aucun des deux ne se redonne.
        assert.deepEqual(
            out.keys.map((k) => k.kid),
            [3]
        );
    });

    it('ne rend rien dans un espace personnel, qui est sous les clés de son propriétaire', async () => {
        const { ctx, keys } = account({ wrapped: false });
        assert.deepEqual(await clientKeysWorkspaceFeature.handler(ctx, {}), { keys: [], lost: [] });
        assert.equal(keys.workspaces.length, 0);
    });
});
