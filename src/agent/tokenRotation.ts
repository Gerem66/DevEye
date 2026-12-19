import type { DeviceRow } from '@deveye/types';

import { DEVICE_TOKEN_TTL_SECONDS, signDeviceToken, type DeviceClaims } from '@/auth/jwt';
import type { DevicesRepo } from '@/db/repos/devices';
import { sha256hex } from '@/Utils/hash';

/** En dessous de ce reste de vie, le jeton d'un appareil est remplacé. */
export const TOKEN_ROTATE_BELOW_SECONDS = 7 * 24 * 3600;

/**
 * Cadence de la revue du jeton sur une session ouverte. Un agent qui ne se
 * reconnecte jamais (un serveur, devant une instance qui ne redémarre pas) ne
 * repasse par aucune connexion : sans cette revue, son jeton expirerait sur la
 * session ouverte, et la reconnexion suivante serait refusée.
 */
export const TOKEN_REVIEW_MS = 60 * 60 * 1000;

/** Un jeton à remplacer : proche de sa fin, ou sans échéance. */
export function isTokenDue(exp: number | undefined, nowSeconds: number): boolean {
    return exp === undefined || exp - nowSeconds < TOKEN_ROTATE_BELOW_SECONDS;
}

export interface SessionTokenDeps {
    devices: Pick<DevicesRepo, 'rotateTokenHash' | 'clearPreviousTokenHash'>;
    /** Remet le nouveau jeton à l'agent, sur sa session. */
    send(token: string): void;
    log: { warn(obj: unknown, msg: string): void; info(msg: string): void };
}

/**
 * Le jeton d'un appareil le long d'une session. L'ancien condensé reste
 * accepté jusqu'à ce que l'agent s'authentifie avec le nouveau : une rotation
 * ne peut pas couper une machine. Un échec ne ferme pas la session, la revue
 * ou la connexion suivante réessaie.
 */
export interface SessionToken {
    /**
     * À la connexion : remplace le jeton proche de sa fin, sans échéance, ou
     * que l'agent présente encore à la place du courant (la trame précédente
     * s'est perdue, ou n'a pas pu être enregistrée).
     */
    settle(): Promise<void>;
    /** Sur la session ouverte : remplace le jeton quand il approche de sa fin. */
    review(): Promise<void>;
}

export function sessionToken(
    deps: SessionTokenDeps,
    device: Pick<DeviceRow, 'id' | 'token_hash' | 'token_hash_prev'>,
    claims: DeviceClaims,
    presented: 'current' | 'previous'
): SessionToken {
    /** Le condensé courant de la ligne, vu d'ici ; `null` quand un autre l'a changé. */
    let current: string | null = device.token_hash;
    let held = { hash: presented === 'current' ? device.token_hash : device.token_hash_prev, exp: claims.exp };
    let busy = false;

    const rotate = async (): Promise<void> => {
        if (current === null) return;
        const exp = Math.floor(Date.now() / 1000) + DEVICE_TOKEN_TTL_SECONDS;
        const token = await signDeviceToken(device.id, claims.oid);
        const hash = sha256hex(token);
        if (!(await deps.devices.rotateTokenHash(device.id, current, hash, held.hash))) {
            current = null;
            deps.log.info('Device token changed since this session opened: rotation left to the next connection');
            return;
        }
        // La ligne a changé même si l'envoi échoue : l'agent tient alors
        // toujours l'ancien, que la ligne garde accepté.
        current = hash;
        deps.send(token);
        held = { hash, exp };
        deps.log.info('Device token rotated');
    };

    const guarded = async (work: () => Promise<void>): Promise<void> => {
        if (busy) return;
        busy = true;
        try {
            await work();
        } catch (err) {
            deps.log.warn({ err }, 'Device token rotation failed (socket kept open)');
        } finally {
            busy = false;
        }
    };

    return {
        settle: () =>
            guarded(async () => {
                if (presented === 'current' && !isTokenDue(claims.exp, Math.floor(Date.now() / 1000))) {
                    if (device.token_hash_prev) await deps.devices.clearPreviousTokenHash(device.id);
                    return;
                }
                await rotate();
            }),
        review: () =>
            guarded(async () => {
                if (isTokenDue(held.exp, Math.floor(Date.now() / 1000))) await rotate();
            })
    };
}

/** La part d'une socket d'agent que la revue regarde. */
export interface ReviewedSocket {
    readonly readyState: number;
    readonly OPEN: number;
    on(event: 'close', listener: () => void): unknown;
}

/**
 * Revoit le jeton tant que la session reste ouverte. Une session fermée ou
 * remplacée ne remplace plus rien : son jeton écraserait celui de la session
 * qui lui a succédé.
 */
export function reviewWhileOpen(socket: ReviewedSocket, token: SessionToken): void {
    const timer = setInterval(() => {
        if (socket.readyState !== socket.OPEN) {
            clearInterval(timer);
            return;
        }
        void token.review();
    }, TOKEN_REVIEW_MS);
    timer.unref();
    socket.on('close', () => clearInterval(timer));
}
