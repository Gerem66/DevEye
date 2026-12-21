import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { PasswordPayload } from '../contracts/domain';
import { maskEntry, openEntry, openVault, sealEntry } from './entries';

/** Un chiffre de papier : la cellule porte son nom et son texte. */
const cipher = {
    seal: async (plain: string, label: string) => `${label}|${plain}`,
    tryOpen: async (blob: string, label: string) =>
        blob.startsWith(`${label}|`) ? blob.slice(label.length + 1) : null,
    isLost: (blob: string) => blob.startsWith('perdue|')
};

const ENTRY: PasswordPayload = {
    category: 'Web',
    service: 'GitHub',
    email: 'camille@example.test',
    password: 's3cret',
    status: 'active'
};

describe('les entrées du coffre', () => {
    it('une entrée scellée se rouvre telle qu’elle était', async () => {
        const sealed = await sealEntry(cipher, ENTRY);
        assert.deepEqual(await openEntry(cipher, 7, sealed), { id: 7, ...ENTRY });
    });

    it('refuse de sceller ce qui n’est pas une entrée', async () => {
        await assert.rejects(sealEntry(cipher, { ...ENTRY, status: 'ailleurs' } as unknown as PasswordPayload));
    });

    it('une cellule qui ne s’ouvre pas, ou qui porte autre chose, ne rend rien', async () => {
        assert.equal(await openEntry(cipher, 1, 'autre|x'), null);
        assert.equal(await openEntry(cipher, 1, 'entry|pas du JSON'), null);
        assert.equal(await openEntry(cipher, 1, 'entry|{"service":"seul"}'), null);
    });

    it('la liste ouverte masque les mots de passe et garde la cellule de chaque entrée', async () => {
        const sealed = await sealEntry(cipher, ENTRY);
        const empty = await sealEntry(cipher, { ...ENTRY, service: 'Sans secret', password: '' });
        const vault = await openVault(cipher, [
            { id: 1, sealed },
            { id: 2, sealed: empty },
            { id: 3, sealed: 'autre|x' },
            { id: 4, sealed: null },
            { id: 5, sealed: 'perdue|x' }
        ]);
        assert.deepEqual(
            vault.entries.map((e) => [e.id, e.service, e.password, e.hasPassword]),
            [
                [1, 'GitHub', '', true],
                [2, 'Sans secret', '', false]
            ]
        );
        assert.deepEqual(
            [...vault.sealed],
            [
                [1, sealed],
                [2, empty]
            ]
        );
        assert.deepEqual([vault.unreadable, vault.waiting, vault.lost], [1, 1, [5]]);
        assert.ok(!JSON.stringify(vault.entries).includes('s3cret'));
    });

    it('masquer une entrée dit s’il y a un mot de passe sans le garder', () => {
        assert.deepEqual(maskEntry({ id: 1, ...ENTRY }), { id: 1, ...ENTRY, password: '', hasPassword: true });
    });
});
