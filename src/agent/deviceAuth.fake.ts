import type { DeviceRow } from '@deveye/types';
import { SignJWT } from 'jose';

import type { Database } from '@/db';
import { env } from '@/Utils/Env';

/** Ce que l'authentification lit d'un appareil. */
export type FakeDeviceRow = Pick<DeviceRow, 'id' | 'token_hash' | 'token_hash_prev' | 'last_seen'>;

/** Une base réduite à un appareil, rendu quel que soit l'identifiant demandé. */
export function fakeDeviceDb(row: FakeDeviceRow): Database {
    return { devices: { findById: async () => row } } as unknown as Database;
}

/**
 * Un jeton d'appareil dont l'échéance tombe dans `expiresIn` secondes (négatif :
 * déjà expiré). `key` et `audience` fabriquent ceux qu'un autre aurait signés.
 */
export function fakeDeviceToken(
    deviceId: string,
    expiresIn: number,
    opts: { key?: string; audience?: string } = {}
): Promise<string> {
    return new SignJWT({ oid: 1, typ: 'device' })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(deviceId)
        .setIssuer('deveye')
        .setAudience(opts.audience ?? 'deveye-agent')
        .setExpirationTime(Math.floor(Date.now() / 1000) + expiresIn)
        .sign(new TextEncoder().encode(opts.key ?? env.DEVICE_TOKEN_SECRET));
}
