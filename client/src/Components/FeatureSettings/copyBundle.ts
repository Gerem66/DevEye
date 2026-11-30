import { ITEM_COPY_CHUNK_CHARS, type ItemCopyCell, type ItemCopyTarget } from '@deveye/types';
import type { ClientCipher } from '@deveye/types/sdk/client';

/**
 * Refait le paquet d'un élément chiffré par le navigateur pour le palier que
 * l'arrivée lui donne : chaque cellule est ouverte par `open`, puis rescellée
 * par `seal`, ou laissée en clair (`seal` absent) pour que le serveur d'arrivée
 * la chiffre sous sa clé. `null` : une cellule ne s'ouvre pas, rien ne part.
 */
export async function rebundle(
    json: string,
    cells: readonly ItemCopyCell[],
    open: Pick<ClientCipher, 'tryOpen'>,
    seal: Pick<ClientCipher, 'seal'> | null,
    tier: ItemCopyTarget['tier']
): Promise<string | null> {
    const bundle = JSON.parse(json) as { tier: string; rows: Record<string, Record<string, unknown>[]> };
    for (const cell of cells) {
        for (const row of bundle.rows[cell.table] ?? []) {
            const blob = row[cell.column];
            if (typeof blob !== 'string' || blob === '') continue;
            const plain = await open.tryOpen(blob, cell.label);
            if (plain === null) return null;
            row[cell.column] = seal ? await seal.seal(plain, cell.label) : plain;
        }
    }
    bundle.tier = tier;
    return JSON.stringify(bundle);
}

/** Le paquet en tranches, de la taille que le serveur d'arrivée accepte. */
export function chunksOf(json: string): string[] {
    const chunks: string[] = [];
    for (let at = 0; at < json.length; at += ITEM_COPY_CHUNK_CHARS) {
        chunks.push(json.slice(at, at + ITEM_COPY_CHUNK_CHARS));
    }
    return chunks.length > 0 ? chunks : [''];
}
