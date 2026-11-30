import { useEffect, useState, useSyncExternalStore } from 'react';
import { deviceKeyFingerprint, deviceKeyFromBase64 } from '@deveye/types/crypto';

import { ws, WsError } from '@/api/ws';
import { cryptoProvider } from '@/crypto/provider';
import { useResourceVersion } from '@/stores/invalidation';
import {
    confirmDeviceKey,
    judgeDeviceKey,
    pinOf,
    rememberDeviceKey,
    subscribePins,
    type DeviceKeyStatus
} from './pins';

/**
 * La clé d'une machine, vue de ce navigateur : celle que le serveur rend, son
 * empreinte calculée ici sur les octets mêmes dont on se servira, et ce qu'elle
 * vaut face à celle que ce navigateur a retenue.
 */

export interface DeviceKey {
    /** La clé publique, en base64 ; `null` si l'agent n'en a jamais annoncé. */
    key: string | null;
    fingerprint: string | null;
}

export interface DeviceKeyView extends DeviceKey {
    /** `loading` le temps de la lire, `error` quand elle n'a pas pu l'être. */
    status: DeviceKeyStatus | 'loading' | 'error';
    /** « J'ai comparé sur la machine » : retient cette clé comme vérifiée. */
    confirm(): void;
}

export async function readDeviceKey(deviceId: string): Promise<DeviceKey> {
    const { publicKey } = await ws.send('agent.deviceKey', { deviceId });
    const bytes = publicKey === null ? null : deviceKeyFromBase64(publicKey);
    // Une clé que ce navigateur ne sait pas lire ne servira à rien sceller.
    if (publicKey === null || bytes === null) return { key: null, fingerprint: null };
    return { key: publicKey, fingerprint: await deviceKeyFingerprint(await cryptoProvider(), bytes) };
}

/**
 * La clé pour laquelle sceller quelque chose à cette machine, `null` si son
 * agent n'en a pas annoncé. La première vue est retenue. Lève `conflict` quand
 * elle n'est plus celle que ce navigateur connaissait, tant que personne n'a
 * dit l'avoir comparée : sceller pour une clé substituée, c'est donner le
 * secret à qui l'a substituée.
 */
export async function trustedDeviceKey(deviceId: string): Promise<string | null> {
    const { key } = await readDeviceKey(deviceId);
    if (key === null) return null;
    if (judgeDeviceKey(pinOf(deviceId), key) === 'changed') {
        throw new WsError(
            'conflict',
            'La clé de cette machine a changé. Comparez-la sur la machine, puis confirmez-le ici avant de continuer.'
        );
    }
    rememberDeviceKey(deviceId, key);
    return key;
}

export function useDeviceKey(deviceId: string | null): DeviceKeyView {
    // Une machine qui se reconnecte peut annoncer une autre clé.
    const version = useResourceVersion('devices.list');
    const [read, setRead] = useState<(DeviceKey & { deviceId: string }) | 'error' | null>(null);
    useEffect(() => {
        if (deviceId === null) {
            setRead(null);
            return;
        }
        let live = true;
        readDeviceKey(deviceId).then(
            (found) => {
                if (!live) return;
                if (found.key !== null) rememberDeviceKey(deviceId, found.key);
                setRead({ deviceId, ...found });
            },
            () => {
                if (live) setRead('error');
            }
        );
        return () => {
            live = false;
        };
    }, [deviceId, version]);
    const pin = useSyncExternalStore(subscribePins, () => (deviceId === null ? null : pinOf(deviceId)));

    if (read === 'error') return { status: 'error', key: null, fingerprint: null, confirm: () => undefined };
    if (read === null || read.deviceId !== deviceId) {
        return { status: 'loading', key: null, fingerprint: null, confirm: () => undefined };
    }
    const { key, fingerprint } = read;
    return {
        status: judgeDeviceKey(pin, key),
        key,
        fingerprint,
        confirm: () => {
            if (key !== null) confirmDeviceKey(read.deviceId, key);
        }
    };
}
