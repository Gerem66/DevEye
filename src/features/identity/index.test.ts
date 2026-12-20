import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { UserSecretKeyRow } from '@deveye/types';
import { identityCreate, identityMembers, identityMine } from '@deveye/types';
import { newIdentity, openIdentity } from '@deveye/types/crypto';

import type { Database } from '@/db';
import { memoryIdentityKeys } from '@/db/repos/identityKeys.fake';
import { deviceCrypto, deviceKeys, freshKdf } from '@/Services/debug/e2e/device';
import { FeatureError, type FeatureContext } from '../_define';
import { identityCreateFeature, identityMembersFeature, identityMineFeature } from './index';

const USER = 31;
const WORKSPACE = 9;

/** Un compte, chiffré par mot de passe ou non, membre de l'espace 9 avec le compte 32. */
function account(options: { wrapped: boolean; unlocked?: boolean }) {
    const identities = memoryIdentityKeys(new Map([[WORKSPACE, [USER, 32]]]));
    const audits: string[] = [];
    const ctx = {
        userId: USER,
        workspaceId: WORKSPACE,
        db: { userIdentityKeys: identities.userIdentityKeys } as unknown as Database,
        secretKeys: {
            ensureRow: async () => ({ wrap_mode: options.wrapped ? 'password' : 'server' }) as UserSecretKeyRow,
            isPasswordWrapped: (row: UserSecretKeyRow) => row.wrap_mode === 'password'
        },
        secure: { isUnlockedPassive: async () => options.unlocked ?? true },
        audit: (entry: { action: string }) => void audits.push(entry.action)
    } as unknown as FeatureContext;
    return { ctx, identities, audits };
}

const refused = (code: string) => (error: unknown) => error instanceof FeatureError && error.code === code;

/** La paire qu'un appareil tire, sous la clé d'un mot de passe. */
async function drawn() {
    const device = await deviceKeys('correct horse battery staple', freshKdf());
    return { device, pair: await newIdentity(deviceCrypto, USER, device.kek) };
}

describe('identity.create', () => {
    it('range la paire qu’un appareil a tirée, telle quelle, et la lui rend', async () => {
        const { ctx, identities, audits } = account({ wrapped: true });
        assert.deepEqual(await identityMineFeature.handler(ctx, {}), { userId: USER, identity: null });

        const { device, pair } = await drawn();
        const input = identityCreate.input.parse(pair);
        const { identity } = identityCreate.output.parse(await identityCreateFeature.handler(ctx, input));
        assert.deepEqual(identity, { publicKey: pair.publicKey, wrapped: pair.wrapped, recoveryCopy: false });
        assert.deepEqual(audits, ['identity.create']);
        assert.equal(identities.rows.length, 1);

        // Un autre appareil du compte la relit, et ouvre la même par la clé du mot de passe.
        const mine = identityMine.output.parse(await identityMineFeature.handler(ctx, {}));
        assert.ok(mine.identity);
        const opened = await openIdentity(
            deviceCrypto,
            mine.userId,
            { kek: device.kek, copy: 'password' },
            mine.identity
        );
        assert.equal(Buffer.from(opened.publicKey).toString('base64url'), pair.publicKey);
    });

    it('n’en prend qu’une par compte : le second appareil reçoit un conflit et relit', async () => {
        const { ctx, identities } = account({ wrapped: true });
        const first = (await drawn()).pair;
        await identityCreateFeature.handler(ctx, first);
        await assert.rejects(identityCreateFeature.handler(ctx, (await drawn()).pair), refused('conflict'));
        assert.equal(identities.rows[0].public_key, first.publicKey);
    });

    it('refuse un compte sans chiffrement par mot de passe, et une session verrouillée', async () => {
        const { pair } = await drawn();
        const held = account({ wrapped: false });
        await assert.rejects(identityCreateFeature.handler(held.ctx, pair), refused('conflict'));
        const locked = account({ wrapped: true, unlocked: false });
        await assert.rejects(identityCreateFeature.handler(locked.ctx, pair), refused('locked'));
        assert.deepEqual([...held.identities.rows, ...locked.identities.rows], []);
    });

    it('ne prend qu’une clé publique et des emballages bien formés', async () => {
        const { pair } = await drawn();
        for (const bad of [
            { ...pair, publicKey: `${pair.publicKey}A` },
            { ...pair, wrapped: pair.wrapped.replace('I1.', 'K1.') },
            { ...pair, recoveryWrapped: 'I1.court' }
        ]) {
            assert.equal(identityCreate.input.safeParse(bad).success, false);
        }
    });
});

describe('identity.members', () => {
    it('rend les clés publiques des membres de l’espace qui en ont une, et rien d’autre', async () => {
        const { ctx, identities } = account({ wrapped: true });
        const { pair } = await drawn();
        await identityCreateFeature.handler(ctx, pair);
        await identities.userIdentityKeys.insert(40, 'B'.repeat(43), 'I1.x', null);

        const out = identityMembers.output.parse(await identityMembersFeature.handler(ctx, {}));
        assert.deepEqual(out, { members: [{ userId: USER, publicKey: pair.publicKey }] });
        assert.ok(!JSON.stringify(out).includes('I1.'));
    });
});
