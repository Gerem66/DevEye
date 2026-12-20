import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toBase64Url } from '@deveye/types/crypto';

import { cryptoProvider } from '@/crypto/provider';
import { memberFingerprints } from './memberKeys';

test('chaque clé publique annoncée donne son empreinte, calculée dans le navigateur', async () => {
    const provider = await cryptoProvider();
    const fingerprints = await memberFingerprints(provider, [
        { userId: 4, publicKey: 'EyxEK-AQ-9V-cmAzKKp25x_MwVA6riGTJ9FNnJmT9HI' },
        { userId: 9, publicKey: toBase64Url(new Uint8Array(32)) }
    ]);
    assert.deepEqual(
        [...fingerprints],
        [
            [4, '248B-2LWR-4BMA-6UEM-RJ3L'],
            [9, '3TJW-KUUD-UZU3-PAFD-ESGT']
        ]
    );
});

test('une clé mal formée ne donne rien, sans faire tomber les autres', async () => {
    const provider = await cryptoProvider();
    const fingerprints = await memberFingerprints(provider, [
        { userId: 4, publicKey: 'trop-courte' },
        { userId: 5, publicKey: `${'A'.repeat(42)}=` },
        { userId: 9, publicKey: toBase64Url(new Uint8Array(32)) }
    ]);
    assert.deepEqual([...fingerprints.keys()], [9]);
});
