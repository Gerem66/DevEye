import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createReadAudit } from './logs';

describe('le journal des lectures de journaux', () => {
    const MINUTE = 60_000;

    it('une lecture se note une fois par clé et par fenêtre', () => {
        const audit = createReadAudit(10 * MINUTE, 100);
        assert.equal(audit.due('session:appareil', 0), true);
        assert.equal(audit.due('session:appareil', 1), false);
        assert.equal(audit.due('session:appareil', 10 * MINUTE - 1), false);
        assert.equal(audit.due('session:appareil', 10 * MINUTE), true);
        // La fenêtre repart de la dernière ligne laissée, pas de la dernière lecture.
        assert.equal(audit.due('session:appareil', 20 * MINUTE - 1), false);
        assert.equal(audit.due('session:appareil', 20 * MINUTE), true);
    });

    it('une autre session ou un autre appareil se note à part', () => {
        const audit = createReadAudit(10 * MINUTE, 100);
        assert.equal(audit.due('a:1', 0), true);
        assert.equal(audit.due('b:1', 0), true);
        assert.equal(audit.due('a:2', 0), true);
        assert.equal(audit.due('a:1', 5), false);
    });

    it('au plafond, ce qui est périmé cède sa place, et rien ne se perd du journal', () => {
        const audit = createReadAudit(10 * MINUTE, 3);
        assert.equal(audit.due('a', 0), true);
        assert.equal(audit.due('b', 0), true);
        assert.equal(audit.due('c', 5 * MINUTE), true);
        // Ce qui est périmé part, ce qui est récent reste retenu.
        assert.equal(audit.due('d', 10 * MINUTE), true);
        assert.equal(audit.due('c', 10 * MINUTE + 1), false);
        // Tout est récent : la table repart de zéro, au prix d'une ligne en double.
        assert.equal(audit.due('e', 10 * MINUTE + 2), true);
        assert.equal(audit.due('f', 10 * MINUTE + 3), true);
        assert.equal(audit.due('d', 10 * MINUTE + 4), true);
    });
});
