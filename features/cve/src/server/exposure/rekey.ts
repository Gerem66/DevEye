import type { FeatureDataStepContext } from '@deveye/types/sdk/server';

import type { ExposureComponent } from '../../contracts/exposure';
import { findingKey, openJson, productKeysOf } from './shared';

/** Un SHA-256 en hexadécimal : la forme des clés d'avant, deux fois plus longue que celle de `keys.ref`. */
const BARE = 64;

/**
 * Passe sous clé ce que la veille gardait en SHA-256 nu : les produits qu'un
 * élément emploie et le sujet de chaque constat. Ne touche que les lignes
 * encore à l'ancienne forme, donc se rejoue sans risque.
 */
export async function rekeyExposure({
    q,
    cipherFor,
    keys
}: Pick<FeatureDataStepContext, 'q' | 'cipherFor' | 'keys'>): Promise<{ assets: number; findings: number }> {
    // Les produits se relisent dans l'inventaire scellé de l'élément : l'ancienne empreinte ne dit pas de quel produit elle vient.
    const assets = await q.query<{ id: number; workspace_id: number; inventory_enc: string | null }>(
        `SELECT a.id, a.workspace_id, a.inventory_enc
           FROM ft_cve_assets a
          WHERE EXISTS (SELECT 1 FROM ft_cve_asset_keys k WHERE k.asset_id = a.id AND CHAR_LENGTH(k.key_hash) = ?)`,
        [BARE]
    );
    for (const asset of assets) {
        const components = await openJson<ExposureComponent[]>(cipherFor(asset.workspace_id), asset.inventory_enc, []);
        const fresh = productKeysOf(keys, components);
        if (fresh.length > 0) {
            await q.execute('INSERT IGNORE INTO ft_cve_asset_keys (asset_id, key_hash) VALUES ?', [
                fresh.map((key) => [asset.id, key])
            ]);
        }
        await q.execute('DELETE FROM ft_cve_asset_keys WHERE asset_id = ? AND CHAR_LENGTH(key_hash) = ?', [
            asset.id,
            BARE
        ]);
    }

    const findings = await q.query<{ id: number; workspace_id: number; subject_key: string }>(
        'SELECT id, workspace_id, subject_key FROM ft_cve_findings WHERE CHAR_LENGTH(subject_key) = ?',
        [BARE]
    );
    for (const finding of findings) {
        await q.execute('UPDATE IGNORE ft_cve_findings SET subject_key = ? WHERE id = ?', [
            findingKey(keys, finding.workspace_id, finding.subject_key),
            finding.id
        ]);
    }
    // Ce qui reste à l'ancienne forme double un constat déjà passé sous clé, qui porte l'historique.
    await q.execute('DELETE FROM ft_cve_findings WHERE CHAR_LENGTH(subject_key) = ?', [BARE]);

    return { assets: assets.length, findings: findings.length };
}
