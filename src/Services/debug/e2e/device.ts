import { newKdf, secretKeys, webCryptoProvider, type Argon2id } from '@deveye/types/crypto';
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

/** Une dérivation neuve, pour un secret qu'on s'apprête à poser. */
export const freshKdf = (): KdfSpec => newKdf(deviceCrypto);
