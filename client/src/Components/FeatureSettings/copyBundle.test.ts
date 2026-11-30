import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ITEM_COPY_CHUNK_CHARS } from '@deveye/types';

import { chunksOf, rebundle } from './copyBundle';

/** Un chiffre de papier : la cellule porte sa clé, son nom et son texte. */
const paper = (key: string) => ({
    seal: async (plain: string, label: string) => `${key}|${label}|${plain}`,
    tryOpen: async (blob: string, label: string) => {
        const head = `${key}|${label}|`;
        return blob.startsWith(head) ? blob.slice(head.length) : null;
    }
});

const CELLS = [{ table: 'notes', column: 'content', label: 'note' }];
const bundle = (content: string): string =>
    JSON.stringify({
        format: 3,
        feature: 'notes',
        appVersion: '1.2.3',
        tier: 'client',
        rows: { notes: [{ id: 4, content, archived_at: null }] }
    });

describe('le paquet d’un élément chiffré par le navigateur', () => {
    it('rescelle chaque cellule sous les clés de l’arrivée, et ne touche à rien d’autre', async () => {
        const out = await rebundle(bundle('ici|note|Journal'), CELLS, paper('ici'), paper('là-bas'), 'client');
        assert.deepEqual(JSON.parse(out ?? 'null'), {
            format: 3,
            feature: 'notes',
            appVersion: '1.2.3',
            tier: 'client',
            rows: { notes: [{ id: 4, content: 'là-bas|note|Journal', archived_at: null }] }
        });
    });

    it('remet la cellule en clair là où l’arrivée n’a pas ce niveau, et le dit par le palier', async () => {
        const out = JSON.parse(
            (await rebundle(bundle('ici|note|Journal'), CELLS, paper('ici'), null, 'open')) ?? 'null'
        );
        assert.equal(out.tier, 'open');
        assert.equal(out.rows.notes[0].content, 'Journal');
    });

    it('ne rend rien quand une cellule ne s’ouvre pas avec les clés de ce navigateur', async () => {
        assert.equal(await rebundle(bundle('autre|note|x'), CELLS, paper('ici'), paper('là-bas'), 'client'), null);
        assert.equal(await rebundle(bundle('ici|autre|x'), CELLS, paper('ici'), null, 'open'), null);
    });

    it('laisse une cellule vide comme elle est', async () => {
        const out = JSON.parse((await rebundle(bundle(''), CELLS, paper('ici'), paper('là-bas'), 'client')) ?? 'null');
        assert.equal(out.rows.notes[0].content, '');
    });

    it('se découpe en tranches qui, remises bout à bout, le redonnent', () => {
        const json = 'é'.repeat(ITEM_COPY_CHUNK_CHARS + 10);
        const chunks = chunksOf(json);
        assert.deepEqual(
            chunks.map((c) => c.length),
            [ITEM_COPY_CHUNK_CHARS, 10]
        );
        assert.equal(chunks.join(''), json);
        assert.deepEqual(chunksOf(''), ['']);
    });
});
