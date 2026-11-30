import { getActiveInstanceId } from '@/stores/workspace';

/**
 * Ce que ce navigateur a retenu de la clé de chaque machine : la première qu'il
 * a vue, et si quelqu'un l'a comparée sur la machine. Le serveur n'en sait
 * rien, et ne doit pas : c'est de lui que la comparaison protège. Dans
 * `localStorage` seul, donc à refaire depuis un autre navigateur.
 */

const KEY = 'deveye.device-keys';

export interface DevicePin {
    /** La clé publique retenue, telle que le serveur la rend (base64). */
    key: string;
    /** Son empreinte a été comparée avec celle que la machine affiche. */
    verified: boolean;
}

/** Ce que la clé rendue vaut face à ce que ce navigateur a retenu. */
export type DeviceKeyStatus = 'none' | 'unverified' | 'verified' | 'changed';

function read(): Map<string, DevicePin> {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
        if (typeof parsed !== 'object' || parsed === null) return new Map();
        return new Map(
            Object.entries(parsed).flatMap(([id, pin]): [string, DevicePin][] =>
                typeof pin?.key === 'string' && typeof pin?.verified === 'boolean'
                    ? [[id, { key: pin.key, verified: pin.verified }]]
                    : []
            )
        );
    } catch {
        return new Map();
    }
}

let pins = read();
const listeners = new Set<() => void>();

function emit(): void {
    for (const fn of listeners) fn();
}

function write(next: Map<string, DevicePin>): void {
    pins = next;
    try {
        localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(next)));
    } catch {
        // Stockage plein ou refusé : la mémoire de l'onglet tient jusqu'à son rechargement.
    }
    emit();
}

// Un autre onglet vient de retenir ou de confirmer une clé.
if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
        if (event.key !== KEY) return;
        pins = read();
        emit();
    });
}

/** Deux instances tirent leurs identifiants chacune de son côté : la mémoire est rangée par instance. */
const slot = (deviceId: string): string => `${getActiveInstanceId() ?? 'here'}:${deviceId}`;

export function pinOf(deviceId: string): DevicePin | null {
    return pins.get(slot(deviceId)) ?? null;
}

/** La première clé vue pour une machine, retenue sans rien affirmer. Sans effet si une clé l'est déjà. */
export function rememberDeviceKey(deviceId: string, key: string): void {
    if (pins.has(slot(deviceId))) return;
    write(new Map(pins).set(slot(deviceId), { key, verified: false }));
}

/** « J'ai comparé sur la machine » : cette clé remplace celle qui était retenue. */
export function confirmDeviceKey(deviceId: string, key: string): void {
    write(new Map(pins).set(slot(deviceId), { key, verified: true }));
}

export function subscribePins(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** `key` : celle que le serveur vient de rendre, `null` si l'agent n'en a pas annoncé. */
export function judgeDeviceKey(pin: DevicePin | null, key: string | null): DeviceKeyStatus {
    if (key === null) return 'none';
    if (pin === null) return 'unverified';
    if (pin.key !== key) return 'changed';
    return pin.verified ? 'verified' : 'unverified';
}

/** Vide la mémoire : pour les tests. */
export function resetPins(): void {
    write(new Map());
}
