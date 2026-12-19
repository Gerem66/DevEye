import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { sha256hex } from '@/Utils/hash';

import { authenticateDevice, LAPSED_TOKEN_SEEN_WITHIN_SECONDS } from './deviceAuth';
import { fakeDeviceDb, fakeDeviceToken, type FakeDeviceRow } from './deviceAuth.fake';
import { TOKEN_ROTATE_BELOW_SECONDS } from './tokenRotation';

/**
 * Le jeton d'un appareil à la connexion : le courant ou le précédent, jamais
 * un expiré, sauf celui qu'une machine vue récemment tient encore pour courant,
 * devant la session qui le remplace.
 */

const DEVICE = '11111111-1111-4111-8111-111111111111';
const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);

function device(token: string, row: Partial<FakeDeviceRow> = {}) {
    const full: FakeDeviceRow = {
        id: DEVICE,
        token_hash: sha256hex(token),
        token_hash_prev: null,
        last_seen: now(),
        ...row
    };
    return (presented = token, renewsLapsed = true) =>
        authenticateDevice(fakeDeviceDb(full), presented, { renewsLapsed });
}

describe('authenticateDevice', () => {
    it('accepte le jeton courant ou le précédent, et refuse celui que la ligne ne connaît pas', async () => {
        const token = await fakeDeviceToken(DEVICE, 20 * DAY);
        assert.equal((await device(token)())?.presented, 'current');
        const replaced = device(token, { token_hash: 'newer', token_hash_prev: sha256hex(token) });
        assert.equal((await replaced())?.presented, 'previous');
        assert.equal(await device(token, { token_hash: 'newer' })(), null);
    });

    it('rattrape le jeton expiré d’une machine vue récemment : accepté comme courant, échéance passée', async () => {
        const token = await fakeDeviceToken(DEVICE, -10 * DAY);
        const authenticated = await device(token, { last_seen: now() - DAY })();
        assert.equal(authenticated?.presented, 'current');
        assert.ok((authenticated?.claims.exp ?? Infinity) < now());
    });

    it('refuse un jeton expiré, même courant et vu à l’instant, à qui ne le remplace pas', async () => {
        const token = await fakeDeviceToken(DEVICE, -DAY);
        assert.equal(await device(token)(token, false), null);
        const row = { id: DEVICE, token_hash: sha256hex(token), token_hash_prev: null, last_seen: now() };
        assert.equal(await authenticateDevice(fakeDeviceDb(row), token), null);
        const valid = await fakeDeviceToken(DEVICE, 20 * DAY);
        assert.equal((await device(valid)(valid, false))?.presented, 'current');
    });

    it('ne rattrape pas au-delà de la marge de rotation, qui borne ce que vaut le jeton d’une machine disparue', () => {
        assert.ok(LAPSED_TOKEN_SEEN_WITHIN_SECONDS <= TOKEN_ROTATE_BELOW_SECONDS);
    });

    it('refuse un jeton expiré dont la machine n’a plus été vue depuis sept jours, ou jamais', async () => {
        const token = await fakeDeviceToken(DEVICE, -10 * DAY);
        assert.equal(await device(token, { last_seen: now() - 7 * DAY - 60 })(), null);
        assert.equal(await device(token, { last_seen: null })(), null);
    });

    it('ne rattrape pas un jeton expiré qui n’est plus le courant', async () => {
        const token = await fakeDeviceToken(DEVICE, -DAY);
        assert.equal(await device(token, { token_hash: 'newer', token_hash_prev: sha256hex(token) })(), null);
    });

    it('ne rattrape ni un jeton signé d’une autre clé, ni un jeton fait pour une autre audience', async () => {
        const forged = await fakeDeviceToken(DEVICE, -DAY, { key: 'k'.repeat(48) });
        const misaddressed = await fakeDeviceToken(DEVICE, -DAY, { audience: 'deveye-client' });
        assert.equal(await device(forged)(), null);
        assert.equal(await device(misaddressed)(), null);
    });
});
