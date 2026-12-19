import { env } from './env';

const DAY_MS = 86_400_000;

/**
 * Lignes retirées par requête à la purge, et paquets par table et par appel. Le
 * paquet garde chaque suppression brève, ses verrous et son journal de
 * transaction à sa mesure ; ce qu'un appel n'a pas pris, le balayage suivant
 * le prendra.
 */
const PRUNE_BATCH = 5_000;
const PRUNE_BATCHES_MAX = 20;

/** L'instant (ms) avant lequel l'historique d'un appareil a expiré ; `null` : la conservation de l'instance. */
export function retentionCutoff(retentionDays: number | null, now: number): number {
    return now - (retentionDays ?? env.MONITORING_RETENTION_DAYS) * DAY_MS;
}

/** Efface par paquets jusqu'à épuisement, ou jusqu'au plafond de l'appel. */
export async function pruneInBatches(prune: (limit: number) => Promise<number>): Promise<number> {
    let total = 0;
    for (let round = 0; round < PRUNE_BATCHES_MAX; round++) {
        const gone = await prune(PRUNE_BATCH);
        total += gone;
        if (gone < PRUNE_BATCH) break;
    }
    return total;
}
