import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FeatureServer } from '@deveye/types/sdk/server';

import { SIGNATURE_CELL } from '../contracts/signatures';
import { pdfAccountExport } from './accountExport';
import { pdfE2e } from './e2e';
import { pdfHandlers } from './handlers';
import { createRepo, type PdfRepo } from './repo';

/** Aucun service, aucune route : le serveur ne garde que les signatures du compte, scellées par son navigateur. */
export const serverEntry: FeatureServer<PdfRepo> = {
    createRepo,
    features: pdfHandlers,
    accountExport: pdfAccountExport,
    clientTier: {
        cells: [{ table: 'ft_pdf_signatures', column: 'data_enc', label: SIGNATURE_CELL, key: ['id'], from: 'server' }]
    },
    e2e: pdfE2e,
    migrationsDir: path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations')
};
