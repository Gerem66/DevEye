import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { inMiddleHalf } from './dragReorder';

describe('inMiddleHalf', () => {
    it('tient la moitié centrale, bords compris', () => {
        assert.equal(inMiddleHalf(100, 140, 110), true);
        assert.equal(inMiddleHalf(100, 140, 120), true);
        assert.equal(inMiddleHalf(100, 140, 130), true);
    });

    it('laisse le quart du haut et le quart du bas aux interstices', () => {
        assert.equal(inMiddleHalf(100, 140, 100), false);
        assert.equal(inMiddleHalf(100, 140, 109), false);
        assert.equal(inMiddleHalf(100, 140, 131), false);
        assert.equal(inMiddleHalf(100, 140, 140), false);
    });

    it('ne désigne rien hors de la boîte', () => {
        assert.equal(inMiddleHalf(100, 140, 60), false);
        assert.equal(inMiddleHalf(100, 140, 200), false);
    });
});
