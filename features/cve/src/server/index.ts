import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FeatureServer } from '@deveye/types/sdk/server';

import { cveHandlers } from './handlers';
import { createRepo, type CveRepo } from './repo';
import { createService } from './service';
import { cveAccountExport } from './accountExport';
import { cveExternalServices } from './externalServices';
import { rekeyExposure } from './exposure/rekey';

/**
 * Pas d'entrée `items` : `shareTier: 'never'`, une CVE est publique et n'a rien
 * à projeter d'un espace à l'autre.
 */
export const serverEntry: FeatureServer<CveRepo> = {
    createRepo,
    features: cveHandlers,
    accountExport: cveAccountExport,
    migrationsDir: path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations'),
    dataSteps: [
        {
            // Les produits employés et les sujets des constats passent d'un SHA-256 nu à `keys.ref`.
            id: '001-keyed-refs',
            async run({ q, cipherFor, keys, logger }) {
                const pass = await rekeyExposure({ q, cipherFor, keys });
                if (pass.assets > 0 || pass.findings > 0) logger.info(pass, 'Veille CVE : empreintes passées sous clé');
            }
        }
    ],
    createService: (deps) => createService(deps),
    externalServices: cveExternalServices
};
