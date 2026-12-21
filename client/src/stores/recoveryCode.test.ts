import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { SecrecyStatus } from '@deveye/types';
import type { AesKey, SecretKeys } from '@deveye/types/crypto';

import type { AccountConnection, RecoveryRenewal } from '@/keys/account';
import type { Keyring } from '@/keys/ring';
import { closeRecoveryCode, offerRecoveryRenewal, showRecoveryCode } from './recoveryCode';

const OWN: SecretKeys = { sessionKey: 'A'.repeat(43), kek: { provider: 'pure' } as AesKey };
const SESSION = {
    scheme: 'session' as const,
    salt: 'AAECAwQFBgcICQoLDA0ODw',
    memoryKiB: 8,
    iterations: 1,
    parallelism: 1
};

const ring = (uncovered: boolean): Keyring => ({
    userId: 1,
    current: 1,
    keys: new Map(),
    held: false,
    uncovered,
    identity: null,
    identityUnreadable: false,
    lost: new Set(),
    retiring: [],
    draining: false
});

const account = (recovery: SecrecyStatus['recovery']): AccountConnection =>
    ({ send: () => Promise.resolve({ status: { enabled: true, recovery } }) }) as unknown as AccountConnection;

/** Le tirage, de papier : il compte ses appels, et rend un code qui dit lequel. */
function drawer() {
    let draws = 0;
    const prepare = (): Promise<RecoveryRenewal> => {
        draws += 1;
        return Promise.resolve({ code: `CODE-${draws}`, commit: () => Promise.reject(new Error('non posé')) });
    };
    return { prepare, draws: () => draws };
}

afterEach(closeRecoveryCode);

describe('le code de récupération à refaire', () => {
    it('n’est proposé ni sans code, ni pour un code de l’appareil qui couvre toutes les clés', async () => {
        const { prepare, draws } = drawer();
        await offerRecoveryRenewal(account(null), ring(true), OWN, undefined, prepare);
        await offerRecoveryRenewal(account(SESSION), ring(false), OWN, undefined, prepare);
        assert.equal(draws(), 0);
    });

    it('l’est pour un code que le serveur avait tiré, et pour une clé sans copie', async () => {
        const first = drawer();
        await offerRecoveryRenewal(account({ scheme: 'legacy' }), ring(false), OWN, undefined, first.prepare);
        assert.equal(first.draws(), 1);
        closeRecoveryCode();

        const second = drawer();
        await offerRecoveryRenewal(account(SESSION), ring(true), OWN, undefined, second.prepare);
        assert.equal(second.draws(), 1);
    });

    it('ne tire pas un second code tant que le premier est à l’écran', async () => {
        const { prepare, draws } = drawer();
        await offerRecoveryRenewal(account({ scheme: 'legacy' }), ring(true), OWN, undefined, prepare);
        await offerRecoveryRenewal(account({ scheme: 'legacy' }), ring(true), OWN, undefined, prepare);
        assert.equal(draws(), 1);
    });

    it('ne passe pas devant un code que le compte regarde déjà', async () => {
        const { prepare, draws } = drawer();
        showRecoveryCode({ reason: 'enabled', code: 'AAAA-BBBB-CCCC-DDDD', replaces: false });
        await offerRecoveryRenewal(account({ scheme: 'legacy' }), ring(true), OWN, undefined, prepare);
        assert.equal(draws(), 0);
    });
});
