import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { KeptSignature, StoredSignature } from '../contracts/signatures';
import { openAll, openSignature, sealSignature } from './signatureCells';

/** Un chiffre de papier : la cellule porte son nom et son texte. */
const cipher = {
    seal: async (plain: string, label: string) => `${label}|${plain}`,
    tryOpen: async (blob: string, label: string) => (blob.startsWith(`${label}|`) ? blob.slice(label.length + 1) : null)
};

const DRAWN: StoredSignature = { kind: 'path', path: 'M 0 0 L 10 10', width: 10, height: 10, stroke: 2 };
const kept = (id: number, sealed: string | null): KeptSignature => ({ id, role: 'signature', sealed, createdAt: 5 });

describe('les signatures gardées, scellées par le navigateur', () => {
    it('une signature scellée se rouvre telle qu’elle était', async () => {
        const sealed = await sealSignature(cipher, DRAWN);
        assert.deepEqual(await openSignature(cipher, kept(3, sealed)), {
            id: 3,
            role: 'signature',
            data: DRAWN,
            createdAt: 5
        });
    });

    it('refuse de sceller ce qui n’est pas une signature : le serveur ne le vérifie plus', async () => {
        await assert.rejects(sealSignature(cipher, { kind: 'text', text: '   ' }));
        await assert.rejects(sealSignature(cipher, { ...DRAWN, stroke: 400 }));
    });

    it('ne rend rien d’une cellule qui ne s’ouvre pas, qui porte autre chose, ou pas encore convertie', async () => {
        assert.equal(await openSignature(cipher, kept(1, 'autre|x')), null);
        assert.equal(await openSignature(cipher, kept(1, 'signature|pas du JSON')), null);
        assert.equal(await openSignature(cipher, kept(1, 'signature|{"kind":"inconnu"}')), null);
        assert.equal(await openSignature(cipher, kept(1, null)), null);
    });

    it('ouvre la liste en gardant son ordre, sans ce qui ne s’ouvre pas', async () => {
        const sealed = await sealSignature(cipher, DRAWN);
        const opened = await openAll(cipher, [kept(2, sealed), kept(1, 'autre|x'), kept(7, sealed)]);
        assert.deepEqual(
            opened.map((s) => s.id),
            [2, 7]
        );
    });
});
