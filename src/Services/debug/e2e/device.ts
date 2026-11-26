import type { AuthParamsResponse } from '@deveye/types';
import { authKey, newKdf, secretKeys, webCryptoProvider, type Argon2id } from '@deveye/types/crypto';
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
