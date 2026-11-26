import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { PasswordProof } from '@deveye/types';

import { authKeyFor, withPasswordProof, type ProofDeps } from './proof';

const KDF = { salt: 'AAECAwQFBgcICQoLDA0ODw', memoryKiB: 65_536, iterations: 3, parallelism: 1 };
const deps: ProofDeps = {
    params: async () => ({ kdf: KDF, passwordFallback: false }),
    derive: async (password, kdf) => {
        assert.deepEqual(kdf, KDF, 'la clé se tire sous ce que l’instance visée annonce');
        return `cle-de:${password}`;
    }
};
const refusal = (code: string, details?: unknown): Error => Object.assign(new Error(code), { code, details });

describe('prouver le mot de passe du compte', () => {
    it('envoie la clé de connexion, et rien d’autre', async () => {
        const sent: PasswordProof[] = [];
        const result = await withPasswordProof(
            'le bon',
            async (proof) => {
                sent.push(proof);
                return 'fait';
            },
            deps
        );
        assert.equal(result, 'fait');
        assert.deepEqual(sent, [{ authKey: 'cle-de:le bon' }]);
        assert.equal(await authKeyFor('le bon', deps), 'cle-de:le bon');
    });

    it('renvoie le mot de passe quand le serveur dit que ce compte le prouve encore ainsi', async () => {
        const sent: PasswordProof[] = [];
        const result = await withPasswordProof(
            'le bon',
            async (proof) => {
                sent.push(proof);
                if ('authKey' in proof) throw refusal('conflict', { authScheme: 'password' });
                return 'fait';
            },
            deps
        );
        assert.equal(result, 'fait');
        assert.deepEqual(sent, [{ authKey: 'cle-de:le bon' }, { password: 'le bon' }]);
    });

    it('aucun autre refus ne fait partir le mot de passe', async () => {
        const refusals = [
            refusal('auth_invalid'),
            refusal('rate_limited'),
            // Un vrai conflit (une clé du navigateur qui a changé) n'est pas une question de forme.
            refusal('conflict'),
            refusal('conflict', { authScheme: 'key' })
        ];
        for (const error of refusals) {
            const sent: PasswordProof[] = [];
            await assert.rejects(
                withPasswordProof(
                    'le bon',
                    async (proof) => {
                        sent.push(proof);
                        throw error;
                    },
                    deps
                ),
                (e) => e === error
            );
            assert.deepEqual(sent, [{ authKey: 'cle-de:le bon' }]);
        }
    });
});
