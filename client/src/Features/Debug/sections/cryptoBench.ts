import {
    fromHex,
    selfTest,
    toHex,
    type Argon2id,
    type CryptoProvider,
    type SelfTestResult
} from '@deveye/types/crypto';

import { ARGON2_PASSWORD, ARGON2_SALT_HEX, ARGON2_VECTORS } from '@/crypto/argon2Vectors';

/** Ce qu'une clé devient en passant à un autre onglet. `none` : ce navigateur n'a pas de canal entre onglets. */
export type TabHandOff = 'usable' | 'unusable' | 'refused' | 'silent' | 'none';

export interface CryptoBenchReport {
    provider: CryptoProvider['kind'];
    checks: SelfTestResult[];
    /** Par profil : le temps d'une dérivation, et si elle égale celle du serveur. `ms` nul quand elle a échoué. */
    argon2: { id: 'standard' | 'light'; ms: number | null; matches: boolean; error?: string }[];
    timings: { id: 'seal' | 'open' | 'hkdf' | 'x25519'; ms: number }[];
    tabs: TabHandOff;
}

export interface CryptoBenchDeps {
    provider: CryptoProvider;
    argon2id: Argon2id;
    now(): number;
}

const MEGABYTE = 1024 * 1024;
const HKDF_ROUNDS = 200;
const X25519_ROUNDS = 20;

const rounded = (ms: number): number => Math.round(ms * 10) / 10;

interface TabChannel {
    postMessage(message: unknown): void;
    close(): void;
    onmessage: ((event: { data: unknown }) => void) | null;
}

/**
 * Une clé confiée à un second canal du même nom, comme un autre onglet la
 * recevrait : elle doit y arriver encore capable d'ouvrir ce qu'elle a scellé.
 */
async function handOff(provider: CryptoProvider): Promise<TabHandOff> {
    const Channel = (globalThis as { BroadcastChannel?: new (name: string) => TabChannel }).BroadcastChannel;
    if (!Channel) return 'none';
    const key = await provider.importAesKey(provider.randomBytes(32));
    const iv = provider.randomBytes(12);
    const sealed = await provider.aesGcmEncrypt(key, iv, new Uint8Array([1, 2, 3]));
    const name = `deveye-crypto-bench-${toHex(provider.randomBytes(4))}`;
    const [sender, receiver] = [new Channel(name), new Channel(name)];
    try {
        return await new Promise<TabHandOff>((resolve) => {
            const timer = setTimeout(() => resolve('silent'), 2000);
            receiver.onmessage = (event) => {
                clearTimeout(timer);
                provider.aesGcmDecrypt(event.data as typeof key, iv, sealed).then(
                    () => resolve('usable'),
                    () => resolve('unusable')
                );
            };
            try {
                sender.postMessage(key);
            } catch {
                clearTimeout(timer);
                resolve('refused');
            }
        });
    } finally {
        sender.close();
        receiver.close();
    }
}

/** Mesure ce navigateur : ses réponses connues, puis le temps de chaque opération que l'app lui demandera. */
export async function runCryptoBench({ provider, argon2id, now }: CryptoBenchDeps): Promise<CryptoBenchReport> {
    const checks = await selfTest(provider);

    const salt = fromHex(ARGON2_SALT_HEX);
    if (!salt) throw new Error('Sel de référence illisible');
    const argon2: CryptoBenchReport['argon2'] = [];
    for (const vector of ARGON2_VECTORS) {
        const started = now();
        try {
            const hash = await argon2id(ARGON2_PASSWORD, salt, vector.params);
            argon2.push({ id: vector.id, ms: rounded(now() - started), matches: toHex(hash) === vector.hashHex });
        } catch (e) {
            argon2.push({ id: vector.id, ms: null, matches: false, error: e instanceof Error ? e.message : String(e) });
        }
    }

    const key = await provider.importAesKey(provider.randomBytes(32));
    const iv = provider.randomBytes(12);
    const megabyte = new Uint8Array(MEGABYTE);
    let at = now();
    const sealed = await provider.aesGcmEncrypt(key, iv, megabyte);
    const seal = now() - at;
    at = now();
    await provider.aesGcmDecrypt(key, iv, sealed);
    const open = now() - at;

    const ikm = provider.randomBytes(32);
    const info = new Uint8Array([1]);
    at = now();
    for (let round = 0; round < HKDF_ROUNDS; round += 1) await provider.hkdfSha256(ikm, iv, info, 32);
    const hkdf = (now() - at) / HKDF_ROUNDS;

    const peer = await provider.x25519KeyPair();
    at = now();
    for (let round = 0; round < X25519_ROUNDS; round += 1) {
        const mine = await provider.x25519KeyPair();
        await provider.x25519Shared(mine.privateKey, peer.publicKey);
    }
    const x25519 = (now() - at) / X25519_ROUNDS;

    return {
        provider: provider.kind,
        checks,
        argon2,
        timings: [
            { id: 'seal', ms: rounded(seal) },
            { id: 'open', ms: rounded(open) },
            { id: 'hkdf', ms: rounded(hkdf) },
            { id: 'x25519', ms: rounded(x25519) }
        ],
        tabs: await handOff(provider)
    };
}
