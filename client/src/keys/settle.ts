import type { CommandInput, CommandOutput } from '@deveye/types';
import { cellCipher, resealStaleCells, type CellCipher, type CryptoProvider } from '@deveye/types/crypto';

import type { Keyring } from './ring';

type SettleCommand = 'clientKeys.pending' | 'clientKeys.stale' | 'clientKeys.reseal' | 'clientKeys.drop';

/** Ce qu'il faut d'une socket pour amener l'espace personnel d'un compte sous sa clé courante. */
export interface SettleConnection {
    send<N extends SettleCommand>(command: N, input: CommandInput<N>): Promise<CommandOutput<N>>;
}

const refusedAs = (e: unknown, code: string): boolean => (e as { code?: unknown } | null)?.code === code;

/**
 * Amène sous la clé courante du compte ce qui n'y est pas encore dans son
 * espace personnel : les cellules restées sous un étage du serveur, qu'il
 * ouvre une dernière fois, et celles d'une clé en retrait, que ce navigateur
 * ouvre. Puis fait oublier au serveur les clés en retrait qui ne scellent plus
 * rien.
 *
 * Vrai quand tout ce qui pouvait passer est passé. Faux quand la passe s'est
 * arrêtée en chemin (une session reverrouillée entre deux pages) : elle
 * reprendra au prochain déverrouillage.
 */
export async function settleAccountTier(
    provider: CryptoProvider,
    conn: SettleConnection,
    ring: Keyring
): Promise<{ settled: boolean; dropped: number }> {
    const pending = await conn.send('clientKeys.pending', {});
    let settled = true;
    if (pending.legacy + pending.stale > 0) {
        const ciphers = new Map<string, CellCipher>();
        const cipherOf = (feature: string): CellCipher => {
            let cipher = ciphers.get(feature);
            if (!cipher) {
                cipher = cellCipher(provider, feature, ring);
                ciphers.set(feature, cipher);
            }
            return cipher;
        };
        try {
            await resealStaleCells(
                cipherOf,
                (after) => conn.send('clientKeys.stale', after === undefined ? {} : { after }),
                (ticket, cells) => conn.send('clientKeys.reseal', { ticket, cells })
            );
        } catch (e) {
            if (!refusedAs(e, 'locked') && !refusedAs(e, 'conflict')) throw e;
            settled = false;
        }
    }
    let dropped = 0;
    if (settled) {
        for (const kid of ring.retiring) {
            try {
                await conn.send('clientKeys.drop', { kid });
                dropped += 1;
            } catch (e) {
                // Quelque chose reste sous cette clé, que ce navigateur n'ouvre pas : elle sert encore.
                if (!refusedAs(e, 'conflict')) throw e;
                settled = false;
            }
        }
    }
    return { settled, dropped };
}
