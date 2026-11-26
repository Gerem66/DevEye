import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CommandInput, CommandOutput } from '@deveye/types';
import { cellCipher, type AesKey, type CellKeys } from '@deveye/types/crypto';

import { cryptoProvider } from '@/crypto/provider';
import { buildExportCompanion, companionFileName, type CompanionConnection } from './exportCompanion';

const provider = await cryptoProvider();
const key: AesKey = await provider.importAesKey(provider.randomBytes(32));
const keys: CellKeys = { current: 2, keys: new Map([[2, key]]) };

const vault = cellCipher(provider, 'password', keys);
const pdf = cellCipher(provider, 'pdf', keys);

type Cell = CommandOutput<'clientKeys.export'>['cells'][number];

/** Le serveur de papier : ses pages, dans l'ordre, et ce qu'on lui a demandé. */
function server(pages: Cell[][]) {
    const asked: (string | undefined)[] = [];
    const send = async (
        _command: 'clientKeys.export',
        input: CommandInput<'clientKeys.export'>
    ): Promise<CommandOutput<'clientKeys.export'>> => {
        asked.push(input.after);
        const at = input.after === undefined ? 0 : Number(input.after);
        return { cells: pages[at] ?? [], next: at + 1 < pages.length ? String(at + 1) : null };
    };
    return { conn: { send } as CompanionConnection, asked };
}

const NOW = new Date('2026-11-26T10:00:00Z');

describe('le fichier compagnon de l’export', () => {
    it('ouvre chaque cellule et la range sous le fichier de l’archive qu’elle complète', async () => {
        const entry = { service: 'GitHub', password: 's3cret' };
        const { conn, asked } = server([
            [
                {
                    path: 'Espaces/Perso/Mots de passe/mots-de-passe.json',
                    key: { id: 4 },
                    column: 'content',
                    json: true,
                    feature: 'password',
                    label: 'entry',
                    sealed: await vault.seal(JSON.stringify(entry), 'entry')
                }
            ],
            [
                {
                    path: 'Espaces/Perso/PDF/signatures.json',
                    key: { id: 9 },
                    column: 'data_enc',
                    json: false,
                    feature: 'pdf',
                    label: 'signature',
                    sealed: await pdf.seal('un tracé', 'signature')
                }
            ]
        ]);

        const companion = await buildExportCompanion(provider, conn, async () => keys, NOW);
        assert.deepEqual(asked, [undefined, '1']);
        assert.deepEqual(companion?.fichiers, {
            'Espaces/Perso/Mots de passe/mots-de-passe.json': [{ id: 4, content: entry }],
            'Espaces/Perso/PDF/signatures.json': [{ id: 9, data: 'un tracé' }]
        });
        assert.deepEqual(
            [companion?.format, companion?.generatedAt, companion?.illisibles],
            ['deveye-account-export-companion/1', '2026-11-26T10:00:00.000Z', 0]
        );
    });

    it('compte ce qu’il n’ouvre pas, sans rien en écrire', async () => {
        const { conn } = server([
            [
                {
                    path: 'Espaces/Perso/Mots de passe/mots-de-passe.json',
                    key: { id: 1 },
                    column: 'content',
                    json: true,
                    feature: 'password',
                    label: 'entry',
                    // Scellée pour une autre fonctionnalité : elle ne s'ouvre pas sous ce nom.
                    sealed: await pdf.seal('x', 'signature')
                }
            ]
        ]);
        const companion = await buildExportCompanion(provider, conn, async () => keys, NOW);
        assert.deepEqual([companion?.fichiers, companion?.illisibles], [{}, 1]);
    });

    it('n’écrit rien, et ne demande aucune clé, quand le serveur sait tout lire', async () => {
        const { conn } = server([[]]);
        const companion = await buildExportCompanion(
            provider,
            conn,
            () => Promise.reject(new Error('clés demandées')),
            NOW
        );
        assert.equal(companion, null);
    });

    it('porte le nom de l’archive du jour', () => {
        assert.equal(companionFileName('camille', NOW), 'deveye-camille-2026-11-26-navigateur.json');
    });
});
