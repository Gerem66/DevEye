import type { DeviceRow } from '@deveye/types';

import { verifyDeviceToken, verifyLapsedDeviceToken, type DeviceClaims } from '@/auth/jwt';
import type { Database } from '@/db';
import { sha256hex } from '@/Utils/hash';

import { TOKEN_ROTATE_BELOW_SECONDS } from './tokenRotation';

export interface AuthenticatedDevice {
    device: DeviceRow;
    claims: DeviceClaims;
    /**
     * Quel jeton a été présenté : le courant, ou celui qu'une rotation est en
     * train de remplacer (l'agent n'a pas encore reçu, ou pas encore enregistré,
     * le nouveau).
     */
    presented: 'current' | 'previous';
}

/**
 * Un jeton expiré se rattrape tant que son appareil a été vu plus récemment
 * que cela. Jamais plus que la marge de rotation : une machine qui disparaît
 * tient un jeton qui vaut encore cette marge, le rattrapage n'ajoute donc à la
 * copie de ce jeton qu'une revue au plus (`TOKEN_REVIEW_MS`).
 */
export const LAPSED_TOKEN_SEEN_WITHIN_SECONDS = TOKEN_ROTATE_BELOW_SECONDS;

/**
 * L'authentification d'un appareil par son jeton, pour la socket `/agent` et
 * pour le téléchargement de sa mise à jour. `null` pour toute cause (jeton
 * invalide ou expiré, appareil inconnu, condensé qui ne correspond à rien) :
 * l'appelant répond de la même façon, une sonde n'apprend rien. Le statut
 * (révoqué, archivé) reste à l'appelant, qui n'en fait pas la même chose.
 *
 * `renewsLapsed` : l'appelant remplace aussitôt le jeton qu'il admet. Lui seul
 * voit passer un jeton expiré, quand il est encore le jeton courant d'un
 * appareil vu récemment ({@link LAPSED_TOKEN_SEEN_WITHIN_SECONDS}).
 */
export async function authenticateDevice(
    db: Database,
    token: string,
    { renewsLapsed = false }: { renewsLapsed?: boolean } = {}
): Promise<AuthenticatedDevice | null> {
    const valid = await verifyDeviceToken(token);
    const claims = valid ?? (renewsLapsed ? await verifyLapsedDeviceToken(token) : null);
    if (!claims) return null;
    const device = await db.devices.findById(claims.sub);
    if (!device || !device.token_hash) return null;
    const hash = sha256hex(token);
    if (!valid) {
        const seen = device.last_seen;
        const lately = seen !== null && Math.floor(Date.now() / 1000) - seen < LAPSED_TOKEN_SEEN_WITHIN_SECONDS;
        return lately && device.token_hash === hash ? { device, claims, presented: 'current' } : null;
    }
    if (device.token_hash === hash) return { device, claims, presented: 'current' };
    if (device.token_hash_prev && device.token_hash_prev === hash) return { device, claims, presented: 'previous' };
    return null;
}

/**
 * Le jeton que porte la requête. L'en-tête d'abord : c'est ce qu'envoie un agent
 * à jour, et une URL finit dans les journaux de chaque proxy traversé. La forme
 * `?token=` reste lue parce qu'un agent plus ancien n'en connaît pas d'autre et
 * ne peut recevoir l'ordre de se mettre à jour que par cette même socket.
 */
export function deviceTokenOf(req: { headers: Record<string, unknown>; query: unknown }): {
    token: string;
    fromQuery: boolean;
} | null {
    const auth = req.headers['authorization'];
    if (typeof auth === 'string' && auth.startsWith('Bearer ')) return { token: auth.slice(7), fromQuery: false };
    const q = req.query as { token?: unknown } | undefined;
    if (q && typeof q.token === 'string') return { token: q.token, fromQuery: true };
    return null;
}
