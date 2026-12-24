import type { AuthParamsResponse, ClientKey, SecrecyStatus, WorkspaceClientKey } from '@deveye/types';
import {
    authKey,
    cellCipher,
    identityFingerprint,
    importHeldKey,
    newClientKey,
    newIdentity,
    newKdf,
    openClientKey,
    openIdentity,
    secretKeys,
    webCryptoProvider,
    type AesKey,
    type Argon2id,
    type CellCipher
} from '@deveye/types/crypto';
import type { KdfSpec, SecretKeys } from '@deveye/types/crypto';
import argon2 from 'argon2';

/**
 * Un appareil, joué en Node : le protocole des clés est celui du navigateur
 * (`@deveye/types/crypto`), seul Argon2id change de mise en oeuvre. C'est ce
 * qui permet à un parcours de faire, sans navigateur, ce que le client fait de
 * son mot de passe et de son code de récupération.
 */
export const deviceCrypto = webCryptoProvider();

export const deviceArgon2id: Argon2id = async (secret, salt, params) =>
    new Uint8Array(
        await argon2.hash(secret, {
            type: argon2.argon2id,
            raw: true,
            salt: Buffer.from(salt),
            hashLength: params.hashLength,
            memoryCost: params.memoryKiB,
            timeCost: params.iterations,
            parallelism: params.parallelism
        })
    );

/** Les deux clés qu'un secret donne sous cette dérivation : celle que le serveur reçoit, celle qui reste. */
export const deviceKeys = (secret: string, kdf: KdfSpec): Promise<SecretKeys> =>
    secretKeys(deviceCrypto, deviceArgon2id, secret, kdf);

const authKeys = new Map<string, Promise<string>>();

/**
 * La clé de connexion qu'un appareil tire d'un mot de passe, sous ce que le
 * serveur annonce. Retenue par mot de passe : les comptes d'une montée en
 * charge partagent le leur, et un Argon2id par connexion pèserait sur la mesure.
 */
export function deviceAuthKey(client: { api<T>(path: string): Promise<T> }, password: string): Promise<string> {
    return client.api<AuthParamsResponse>('/api/auth/params').then(({ kdf }) => {
        const id = `${kdf.salt}\n${password}`;
        let key = authKeys.get(id);
        if (!key) {
            key = authKey(deviceCrypto, deviceArgon2id, password, kdf);
            authKeys.set(id, key);
            key.catch(() => authKeys.delete(id));
        }
        return key;
    });
}

/** Une dérivation neuve, pour un secret qu'on s'apprête à poser. */
export const freshKdf = (): KdfSpec => newKdf(deviceCrypto);

/**
 * L'empreinte de la paire de clés d'un compte, telle que son appareil la lit :
 * sur la moitié privée qu'il vient d'ouvrir par la clé du mot de passe, pas
 * sur la clé publique que le serveur annonce.
 */
export async function deviceIdentityFingerprint(
    userId: number,
    kek: AesKey,
    identity: { publicKey: string; wrapped: string }
): Promise<string> {
    const pair = await openIdentity(deviceCrypto, userId, { kek, copy: 'password' }, identity);
    pair.privateKey.fill(0);
    return identityFingerprint(deviceCrypto, pair.publicKey);
}

type Send = <T>(command: string, input: unknown, opts?: { workspaceId?: number }) => Promise<T>;

type Mine = { userId: number; keys: ClientKey[] };

/** Une clé du navigateur neuve, posée sous la clé du mot de passe : la précédente passe en retrait. */
async function drawClientKey(send: Send, mine: Mine, kek: AesKey): Promise<{ kid: number; key: AesKey }> {
    const kid = mine.keys.reduce((max, k) => Math.max(max, k.kid), 0) + 1;
    const made = await newClientKey(deviceCrypto, { userId: mine.userId, kid }, kek);
    await send('clientKeys.create', { kid, wrapped: made.wrapped });
    return { kid, key: made.key };
}

/**
 * Chiffre le compte par son mot de passe, comme son appareil le fait : une
 * dérivation neuve, sa première clé du navigateur et sa paire de clés, sans
 * code de récupération.
 */
export async function deviceEncryptAccount(
    client: { api<T>(path: string): Promise<T>; send: Send },
    password: string
): Promise<{ kid: number; kek: AesKey; sessionKey: string }> {
    const before = await client.send<Mine>('clientKeys.mine', {});
    const kdf = freshKdf();
    const keys = await deviceKeys(password, kdf);
    const kid = before.keys.reduce((max, k) => Math.max(max, k.kid), 0) + 1;
    const made = await newClientKey(deviceCrypto, { userId: before.userId, kid }, keys.kek);
    const { status } = await client.send<{ status: SecrecyStatus }>('secrecy.enable', {
        proof: { authKey: await deviceAuthKey(client, password) },
        kdfSalt: kdf.salt,
        sessionKey: keys.sessionKey,
        clientKey: { kid, wrapped: made.wrapped },
        identity: await newIdentity(deviceCrypto, before.userId, keys.kek)
    });
    if (!status.enabled) throw new Error('Le chiffrement par mot de passe n’est pas actif');
    return { kid, kek: keys.kek, sessionKey: keys.sessionKey };
}

/** Renouvelle la clé du navigateur d'un compte chiffré par son mot de passe ; rend le rang de la neuve. */
export async function deviceRenewClientKey(send: Send, password: string): Promise<number> {
    const mine = await send<Mine>('clientKeys.mine', {});
    const { status } = await send<{ status: SecrecyStatus }>('secrecy.status', {});
    if (status.kdf?.scheme !== 'session') {
        throw new Error('Ce compte n’est pas chiffré par son mot de passe : son appareil ne tire pas ses clés');
    }
    const { kek } = await deviceKeys(password, status.kdf);
    return (await drawClientKey(send, mine, kek)).kid;
}

/**
 * Le chiffre de l'étage navigateur d'une fonctionnalité, tel que l'appareil du
 * compte le tient : sous les clés de l'espace partagé nommé, sinon sous celles
 * du compte. Un compte chiffré par mot de passe ouvre les siennes par la clé
 * qu'il en tire, et tire la première s'il n'en a pas.
 */
export async function deviceCellCipher(
    send: Send,
    password: string,
    feature: string,
    workspaceId?: number
): Promise<CellCipher> {
    const keys = new Map<number, AesKey>();
    if (workspaceId !== undefined) {
        const shared = await send<{ keys: WorkspaceClientKey[] }>('clientKeys.workspace', {}, { workspaceId });
        for (const key of shared.keys) keys.set(key.kid, await importHeldKey(deviceCrypto, key.held));
        const current = shared.keys.find((k) => k.state === 'current');
        if (current) return cellCipher(deviceCrypto, feature, { current: current.kid, keys });
    }
    const mine = await send<Mine>('clientKeys.mine', {});
    const { status } = await send<{ status: SecrecyStatus }>('secrecy.status', {});
    const kek = status.kdf?.scheme === 'session' ? (await deviceKeys(password, status.kdf)).kek : null;
    for (const key of mine.keys) {
        if (key.held !== null) keys.set(key.kid, await importHeldKey(deviceCrypto, key.held));
        else if (key.wrapped !== null && kek) {
            keys.set(
                key.kid,
                await openClientKey(deviceCrypto, { userId: mine.userId, kid: key.kid }, kek, key.wrapped)
            );
        }
    }
    let current = mine.keys.find((k) => k.state === 'current')?.kid;
    if (current === undefined) {
        if (!kek) throw new Error('Ce compte n’a pas de clé du navigateur, et rien pour en tirer une');
        const drawn = await drawClientKey(send, mine, kek);
        current = drawn.kid;
        keys.set(current, drawn.key);
    }
    return cellCipher(deviceCrypto, feature, { current, keys });
}
