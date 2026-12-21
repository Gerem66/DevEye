import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CommandInput, CommandOutput } from '@deveye/types';
import { cellCipher, newMemberKey, toBase64Url, type AesKey } from '@deveye/types/crypto';

import { cryptoProvider } from '@/crypto/provider';
import {
    buildExportCompanion,
    companionFileName,
    type CompanionConnection,
    type CompanionKeys
} from './exportCompanion';

const provider = await cryptoProvider();
const key: AesKey = await provider.importAesKey(provider.randomBytes(32));
const USER = 7;
const pair = await provider.x25519KeyPair();
const keys: CompanionKeys = {
    userId: USER,
    current: 2,
    keys: new Map([[2, key]]),
    identity: {
        publicKey: toBase64Url(pair.publicKey),
        fingerprint: '',
        open: async () => ({ publicKey: pair.publicKey.slice(), privateKey: pair.privateKey.slice() })
    }
};

const vault = cellCipher(provider, 'password', keys);
const pdf = cellCipher(provider, 'pdf', keys);

type Cell = CommandOutput<'clientKeys.export'>['cells'][number];
type SharedPage = Pick<CommandOutput<'memberKeys.export'>, 'sealed' | 'cells'>;

/** Le serveur de papier : ses pages, dans l'ordre, et ce qu'on lui a demandé. */
function server(pages: Cell[][], shared: SharedPage[] = []) {
    const asked: (string | undefined)[] = [];
    const askedShared: (string | undefined)[] = [];
    const send = async (
        command: 'clientKeys.export' | 'memberKeys.export',
        input: CommandInput<'clientKeys.export'>
    ): Promise<CommandOutput<'clientKeys.export'> | CommandOutput<'memberKeys.export'>> => {
        const at = input.after === undefined ? 0 : Number(input.after);
        if (command === 'memberKeys.export') {
            askedShared.push(input.after);
            const page = shared[at] ?? { sealed: null, cells: [] };
            return { ...page, next: at + 1 < shared.length ? String(at + 1) : null };
        }
        asked.push(input.after);
        return { cells: pages[at] ?? [], next: at + 1 < pages.length ? String(at + 1) : null };
    };
    return { conn: { send } as CompanionConnection, asked, askedShared };
}

/** Une fonctionnalité scellée d'un espace partagé : sa clé, l'exemplaire de ce compte, et son chiffre. */
async function sealedFeature(workspaceId: number, feature: string, kid: number) {
    const self = { userId: USER, publicKey: pair.publicKey, privateKey: pair.privateKey };
    const made = await newMemberKey(provider, { workspaceId, feature, kid }, self);
    return {
        cipher: cellCipher(provider, feature, { current: kid, keys: new Map([[kid, made.key]]) }),
        place: {
            workspaceId,
            feature,
            copies: [
                {
                    kid,
                    state: 'current' as const,
                    sealed: made.sealed,
                    senderKey: toBase64Url(pair.publicKey),
                    sealedBy: USER
                }
            ]
        }
    };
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

    it('ouvre le coffre d’un espace partagé chiffré de bout en bout, par l’exemplaire de ce compte', async () => {
        const team = await sealedFeature(4, 'password', 3);
        const entry = { service: 'Banque', password: 'p4ss' };
        const path = 'Espaces/Équipe/Mots de passe/mots-de-passe.json';
        const cell = async (id: number, value: unknown): Promise<Cell> => ({
            path,
            key: { id },
            column: 'content',
            json: true,
            feature: 'password',
            label: 'entry',
            sealed: await team.cipher.seal(JSON.stringify(value), 'entry')
        });
        const { conn, asked, askedShared } = server(
            [[]],
            [
                { sealed: team.place, cells: [await cell(1, entry)] },
                { sealed: team.place, cells: [await cell(2, 'seconde page')] }
            ]
        );

        const companion = await buildExportCompanion(provider, conn, async () => keys, NOW);
        assert.deepEqual([asked, askedShared], [[undefined], [undefined, '1']]);
        assert.deepEqual(companion?.fichiers, {
            [path]: [
                { id: 1, content: entry },
                { id: 2, content: 'seconde page' }
            ]
        });
        assert.equal(companion?.illisibles, 0);
    });

    it('compte comme illisible la clé d’un espace partagé que ce compte ne détient pas', async () => {
        const team = await sealedFeature(4, 'password', 3);
        const other = await sealedFeature(5, 'password', 6);
        const cells: Cell[] = [
            {
                path: 'Espaces/Équipe/Mots de passe/mots-de-passe.json',
                key: { id: 1 },
                column: 'content',
                json: true,
                feature: 'password',
                label: 'entry',
                sealed: await team.cipher.seal('"x"', 'entry')
            }
        ];
        const cases: SharedPage['sealed'][] = [
            // Aucun exemplaire : ce compte attend encore la clé.
            { ...team.place, copies: [] },
            // Un exemplaire d'un autre espace ne s'ouvre pas pour celui-ci.
            { ...team.place, copies: other.place.copies },
            // Un exemplaire scellé pour la paire d'avant un remplacement.
            { ...team.place, copies: [{ ...team.place.copies[0], senderKey: toBase64Url(provider.randomBytes(32)) }] }
        ];
        for (const sealed of cases) {
            const { conn } = server([[]], [{ sealed, cells }]);
            const companion = await buildExportCompanion(provider, conn, async () => keys, NOW);
            assert.deepEqual([companion?.fichiers, companion?.illisibles], [{}, 1]);
        }
        const { conn } = server([[]], [{ sealed: team.place, cells }]);
        const blind = await buildExportCompanion(provider, conn, async () => ({ ...keys, identity: null }), NOW);
        assert.deepEqual([blind?.fichiers, blind?.illisibles], [{}, 1]);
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
