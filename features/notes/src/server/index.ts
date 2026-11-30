import type { FeatureServer } from '@deveye/types/sdk/server';

import { notesHandlers } from './handlers';
import { createRepo, type NotesRepo } from './repo';
import { notesCopy } from './copy';
import { notesMove } from './move';
import { tryDecryptPayload } from './_shared';
import { notesE2e } from './e2e';
import { notesAccountExport } from './accountExport';
import { NOTE_CELL } from '../contracts/domain';

/**
 * Pas de `migrationsDir` : les tables des Notes datent du socle de l'app.
 * Pas de `createService` : rien ne tourne en fond.
 *
 * `items` est ce que le partage sait des notes sans ouvrir la feature :
 * le domicile d'une note visible d'ici, son titre, et si elle peut être
 * projetée. `shareTier: 'perItem'` l'exige.
 */
export const serverEntry: FeatureServer<NotesRepo> = {
    createRepo,
    e2e: notesE2e,
    accountExport: notesAccountExport,
    // Seules les notes privées sont des cellules du navigateur : la même
    // colonne porte, pour les autres, un contenu sous la clé de l'espace.
    clientTier: {
        cells: [
            {
                table: 'notes',
                column: 'content',
                label: NOTE_CELL,
                key: ['id'],
                from: 'session',
                where: 'is_private = 1'
            }
        ]
    },
    features: notesHandlers,
    items: {
        homeOf: async (repo, itemId, workspaceId) =>
            (await repo.findVisible(Number(itemId), workspaceId))?.workspace_id ?? null,
        // Le titre vit dans le contenu chiffré : une note privée (que seul le
        // navigateur ouvre), un contenu illisible ou une note disparue valent `null`.
        labelOf: async (repo, cipher, itemId, workspaceId) => {
            const row = await repo.findNote(Number(itemId), workspaceId);
            if (!row || row.is_private === 1) return null;
            const payload = await tryDecryptPayload(cipher, row.content);
            if (!payload) return null;
            return payload.title.length > 0 ? payload.title : 'Sans titre';
        },
        // Une note privée est chiffrée par le navigateur de son auteur, sous
        // des clés qu'aucun autre espace ne détient : la projeter ouvrirait
        // une fenêtre sur rien.
        shareable: async (repo, itemId, workspaceId) => {
            const row = await repo.findNote(Number(itemId), workspaceId);
            return row !== null && row.is_private === 0;
        },
        move: notesMove,
        copy: notesCopy
    }
};
