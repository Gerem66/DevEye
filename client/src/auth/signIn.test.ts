import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AuthParamsResponse, LoginRequest, LoginResponse } from '@deveye/types';

import { signInWith, type DeriveAuthKey } from './signIn';

const KDF = { salt: 'AAECAwQFBgcICQoLDA0ODw', memoryKiB: 65_536, iterations: 3, parallelism: 1 };
const KEY = 'k'.repeat(43);
const derive: DeriveAuthKey = async (password, kdf) => {
    assert.deepEqual(kdf, KDF, 'la clé se tire sous ce que l’instance annonce');
    return password === 'le bon' ? KEY : 'x'.repeat(43);
};
const refused = (code: string): Error => Object.assign(new Error(code), { code });
const pending = { status: 'pending', step: 'totp' } as LoginResponse;

/** Une instance qui ouvre à la clé de `le bon`, ou à son mot de passe pour un compte d'avant. */
function instance(opts: { passwordFallback: boolean; legacy?: boolean; failure?: string }) {
    const sent: LoginRequest[] = [];
    return {
        sent,
        transport: {
            params: async (): Promise<AuthParamsResponse> => ({ kdf: KDF, passwordFallback: opts.passwordFallback }),
            login: async (body: LoginRequest): Promise<LoginResponse> => {
                sent.push(body);
                if (opts.failure) throw refused(opts.failure);
                const ok = opts.legacy
                    ? 'password' in body && body.password === 'le bon'
                    : 'authKey' in body && body.authKey === KEY;
                if (!ok) throw refused('auth_invalid');
                return pending;
            }
        }
    };
}

describe('se connecter', () => {
    it('n’envoie que la clé tirée du mot de passe, et le jeton de confiance d’une page fédérée', async () => {
        const { sent, transport } = instance({ passwordFallback: true });
        const res = await signInWith(transport, { username: 'moi', password: 'le bon', trustToken: 't' }, derive);
        assert.equal(res, pending);
        assert.deepEqual(sent, [{ username: 'moi', authKey: KEY, trustToken: 't' }]);
    });

    it('un compte d’avant passe par son mot de passe, une fois la clé refusée', async () => {
        const { sent, transport } = instance({ passwordFallback: true, legacy: true });
        assert.equal(await signInWith(transport, { username: 'moi', password: 'le bon' }, derive), pending);
        assert.deepEqual(sent, [
            { username: 'moi', authKey: KEY },
            { username: 'moi', password: 'le bon' }
        ]);
    });

    it('sans compte d’avant sur l’instance, un refus ne fait jamais partir le mot de passe', async () => {
        const { sent, transport } = instance({ passwordFallback: false });
        await assert.rejects(signInWith(transport, { username: 'moi', password: 'faux' }, derive), {
            code: 'auth_invalid'
        });
        assert.deepEqual(sent, [{ username: 'moi', authKey: 'x'.repeat(43) }]);
    });

    it('seul un refus de la preuve est retenté : ni un verrou, ni une panne', async () => {
        for (const failure of ['rate_limited', 'maintenance', 'network']) {
            const { sent, transport } = instance({ passwordFallback: true, failure });
            await assert.rejects(signInWith(transport, { username: 'moi', password: 'le bon' }, derive), {
                code: failure
            });
            assert.equal(sent.length, 1, failure);
        }
    });

    it('un mot de passe faux échoue deux fois tant qu’un compte d’avant demeure, et le dit comme toujours', async () => {
        const { sent, transport } = instance({ passwordFallback: true });
        await assert.rejects(signInWith(transport, { username: 'moi', password: 'faux' }, derive), {
            code: 'auth_invalid'
        });
        assert.equal(sent.length, 2);
    });
});
