import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeRecoveryCode, openSealed, seal, type AesKey } from '@deveye/types/crypto';

import { unlockSession } from '@/crypto/deviceKeys';
import { cryptoProvider } from '@/crypto/provider';
import {
    changeAccountPassword,
    disablePasswordEncryption,
    enablePasswordEncryption,
    passwordResetMaterial,
    prepareRecoveryCode,
    type AccountConnection
} from './account';
import { authKeyOf, derive, fakeAccount, proofs, type FakeAccount } from './account.fake';
import { loadKeyring, replaceIdentity, StaleKekError, type KeyConnection } from './ring';

const conn = (account: FakeAccount): AccountConnection & KeyConnection =>
    account as unknown as AccountConnection & KeyConnection;

const WITNESS = 'ce que seul l’appareil sait lire';

/** Scelle un témoin sous la clé courante du compte : il dira si la même clé a survécu à chaque geste. */
async function witnessUnder(key: AesKey, kid: number): Promise<string> {
    return seal(await cryptoProvider(), key, kid, WITNESS);
}

async function reads(witness: string, key: AesKey | undefined): Promise<boolean> {
    if (!key) return false;
    return openSealed(await cryptoProvider(), () => key, witness).then(
        (text) => text === WITNESS,
        () => false
    );
}

/** Le trousseau que ce mot de passe ouvre aujourd'hui, comme un onglet qui vient de le recevoir. */
async function ringOf(account: FakeAccount, password: string) {
    const keys = await unlockSession(conn(account), password, derive);
    assert.ok(keys, 'le compte n’est pas chiffré par mot de passe');
    const ring = await loadKeyring(await cryptoProvider(), conn(account), keys.kek);
    assert.ok(ring);
    return { keys, ring };
}

/** Un compte chiffré, avec son code, et un témoin scellé sous sa clé du navigateur. */
async function encrypted(withRecovery = true) {
    const account = fakeAccount();
    const enabled = await enablePasswordEncryption(conn(account), account.password, withRecovery, derive, proofs);
    const { ring } = await ringOf(account, account.password);
    const witness = await witnessUnder(ring.keys.get(ring.current)!, ring.current);
    return { account, witness, code: enabled.recoveryCode, kid: ring.current };
}

describe('allumer le chiffrement par mot de passe', () => {
    it('tire une clé neuve hors de portée du serveur, et met en retrait celle qu’il gardait', async () => {
        const account = fakeAccount();
        const before = await loadKeyring(await cryptoProvider(), conn(account), null);
        assert.equal(before?.held, true);

        const { status, keys, recoveryCode } = await enablePasswordEncryption(
            conn(account),
            account.password,
            true,
            derive,
            proofs
        );
        assert.equal(status.enabled, true);
        assert.match(recoveryCode ?? '', /^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
        assert.deepEqual(
            account.keys.map((k) => [k.kid, k.state, k.held !== null, k.wrapped !== null, k.recoveryWrapped !== null]),
            [
                [1, 'retiring', true, false, false],
                [2, 'current', false, true, true]
            ]
        );
        // Le mot de passe part pour ce geste-là, mais ni le code ni rien qui en ouvre la clé.
        const sent = JSON.stringify(account.sent);
        assert.ok(!sent.includes(recoveryCode ?? '?') && !sent.includes(normalizeRecoveryCode(recoveryCode ?? '?')));

        const ring = await loadKeyring(await cryptoProvider(), conn(account), keys.kek);
        assert.deepEqual([ring?.current, ring?.held, ring?.uncovered, ring?.keys.size], [2, false, false, 2]);
    });

    it('sans code, la clé n’a pas de copie', async () => {
        const { account, code } = await encrypted(false);
        assert.equal(code, null);
        assert.equal(account.recovery, null);
        assert.equal((await ringOf(account, account.password)).ring.uncovered, true);
    });

    it('refait la clé à son rang quand un autre onglet vient d’en prendre un', async () => {
        const account = fakeAccount();
        account.refuseNext.set('secrecy.enable', 'conflict');
        await enablePasswordEncryption(conn(account), account.password, false, derive, proofs);
        assert.equal(account.sent.filter(([command]) => command === 'clientKeys.mine').length, 2);
        assert.equal(account.wrap !== null, true);
    });

    it('laisse remonter un mot de passe faux', async () => {
        const account = fakeAccount();
        await assert.rejects(enablePasswordEncryption(conn(account), 'faux', true, derive, proofs), {
            code: 'auth_invalid'
        });
        assert.equal(account.wrap, null);
    });

    it('prouve le mot de passe par sa clé, et le mot de passe ne part que pour un compte d’avant', async () => {
        const account = fakeAccount();
        await enablePasswordEncryption(conn(account), account.password, false, derive, proofs);
        const sent = account.sent.filter(([command]) => command === 'secrecy.enable').map(([, input]) => input);
        assert.deepEqual(
            sent.map((input) => (input as { proof: object }).proof),
            [{ authKey: authKeyOf(account.password) }]
        );

        const before = fakeAccount();
        before.authScheme = 'password';
        await enablePasswordEncryption(conn(before), before.password, false, derive, proofs);
        assert.deepEqual(
            before.sent
                .filter(([command]) => command === 'secrecy.enable')
                .map(([, input]) => Object.keys((input as { proof: object }).proof)),
            [['authKey'], ['password']]
        );
        // La mauvaise forme n'est pas un conflit de clés : rien n'est relu ni refait.
        assert.equal(before.sent.filter(([command]) => command === 'clientKeys.mine').length, 1);
        assert.equal(before.authScheme, 'key');
        assert.notEqual(before.wrap, null);
    });
});

describe('éteindre le chiffrement par mot de passe', () => {
    it('rend la même clé au serveur, sans envoyer le mot de passe', async () => {
        const { account, witness, kid } = await encrypted();
        account.sent.length = 0;
        const status = await disablePasswordEncryption(conn(account), account.password, derive);

        assert.equal(status.enabled, false);
        assert.ok(!JSON.stringify(account.sent).includes(account.password));
        const ring = await loadKeyring(await cryptoProvider(), conn(account), null);
        assert.deepEqual([ring?.current, ring?.held], [kid, true]);
        assert.equal(await reads(witness, ring?.keys.get(kid)), true);
    });

    it('refuse un mot de passe faux avant de rien rendre', async () => {
        const { account } = await encrypted();
        await assert.rejects(disablePasswordEncryption(conn(account), 'faux', derive), { code: 'auth_invalid' });
        assert.ok(account.wrap !== null);
        assert.ok(!account.sent.some(([command]) => command === 'secrecy.disable'));
    });
});

describe('refaire le code de récupération', () => {
    it('ne pose rien avant la confirmation, puis couvre chaque clé', async () => {
        const { account, code } = await encrypted(false);
        const { keys } = await ringOf(account, account.password);
        const renewal = await prepareRecoveryCode(conn(account), keys, derive);
        assert.equal(account.recovery, null);
        assert.equal(code, null);

        const status = await renewal.commit();
        assert.equal(status.recovery?.scheme, 'session');
        assert.equal((await ringOf(account, account.password)).ring.uncovered, false);
        assert.ok(!JSON.stringify(account.sent).includes(normalizeRecoveryCode(renewal.code)));
    });

    it('relit les clés quand elles ont changé entre le tirage et la confirmation', async () => {
        const { account } = await encrypted();
        const { keys } = await ringOf(account, account.password);
        const renewal = await prepareRecoveryCode(conn(account), keys, derive);
        account.refuseNext.set('secrecy.regenerateRecovery', 'conflict');
        await renewal.commit();
        assert.equal(account.sent.filter(([command]) => command === 'secrecy.regenerateRecovery').length, 2);
    });
});

describe('changer de mot de passe', () => {
    it('ré-emballe la clé sous le nouveau, dans la même requête', async () => {
        const { account, witness, kid } = await encrypted();
        const next = 'un autre mot de passe';
        const { keys } = await changeAccountPassword(
            conn(account),
            { current: account.password, next },
            (request) => account.changePassword(request),
            derive,
            proofs
        );
        assert.equal(account.password, next);
        const ring = await loadKeyring(await cryptoProvider(), conn(account), keys!.kek);
        assert.equal(await reads(witness, ring?.keys.get(kid)), true);
        // L'ancien mot de passe n'ouvre plus rien, le nouveau ouvre tout, d'un onglet neuf aussi.
        await assert.rejects(unlockSession(conn(account), 'correct horse battery staple', derive), {
            code: 'auth_invalid'
        });
        assert.equal(await reads(witness, (await ringOf(account, next)).ring.keys.get(kid)), true);
    });

    it('n’ajoute rien pour un compte sans chiffrement par mot de passe', async () => {
        const account = fakeAccount();
        const { keys } = await changeAccountPassword(
            conn(account),
            { current: account.password, next: 'nouveau mot de passe' },
            (request) => {
                // Ni l'un ni l'autre mot de passe : la preuve de l'actuel, la clé du nouveau.
                assert.deepEqual(request, {
                    current: { authKey: authKeyOf(account.password) },
                    newAuthKey: authKeyOf('nouveau mot de passe')
                });
                return account.changePassword(request);
            },
            derive,
            proofs
        );
        assert.equal(keys, null);
        assert.equal(account.password, 'nouveau mot de passe');
    });

    it('refuse un mot de passe actuel faux avant d’envoyer la requête', async () => {
        const { account } = await encrypted();
        let sent = false;
        await assert.rejects(
            changeAccountPassword(
                conn(account),
                { current: 'faux', next: 'peu importe' },
                () => {
                    sent = true;
                    return Promise.resolve();
                },
                derive,
                proofs
            ),
            { code: 'auth_invalid' }
        );
        assert.equal(sent, false);
    });

    it('un compte d’avant envoie son mot de passe actuel une dernière fois, jamais le nouveau', async () => {
        const account = fakeAccount();
        account.authScheme = 'password';
        const current = account.password;
        await changeAccountPassword(
            conn(account),
            { current, next: 'le suivant' },
            (request) => account.changePassword(request),
            derive,
            proofs
        );
        const sent = account.sent.filter(([command]) => command === 'change-password').map(([, body]) => body);
        assert.deepEqual(sent, [
            { current: { authKey: authKeyOf(current) }, newAuthKey: authKeyOf('le suivant') },
            { current: { password: current }, newAuthKey: authKeyOf('le suivant') }
        ]);
        assert.deepEqual([account.password, account.authScheme], ['le suivant', 'key']);
    });

    it('refait les emballages quand le serveur dit que les clés ont changé', async () => {
        const { account } = await encrypted();
        account.refuseNext.set('change-password', 'conflict');
        const next = 'encore un autre';
        await changeAccountPassword(
            conn(account),
            { current: account.password, next },
            (request) => account.changePassword(request),
            derive,
            proofs
        );
        assert.equal(account.password, next);
    });
});

describe('mot de passe oublié', () => {
    it('le code rend la clé, sous le nouveau mot de passe et sous un code neuf', async () => {
        const { account, witness, kid, code } = await encrypted();
        const opened = account.resetOpen();
        const password = 'mot de passe retrouvé';
        const material = await passwordResetMaterial(opened, code!.toLowerCase().replace(/-/g, ' '), password, derive);
        await account.resetComplete({ authKey: authKeyOf(password), ...material.request });

        assert.notEqual(material.recoveryCode, code);
        assert.equal(material.request.recoveryCode, undefined);
        assert.equal(await reads(witness, (await ringOf(account, password)).ring.keys.get(kid)), true);

        // Le code neuf vaut à son tour, l'ancien plus du tout.
        const again = account.resetOpen();
        const stale = await passwordResetMaterial(again, code!, 'x'.repeat(12), derive);
        await assert.rejects(account.resetComplete({ authKey: authKeyOf('x'.repeat(12)), ...stale.request }), {
            code: 'auth_invalid'
        });
        const last = await passwordResetMaterial(again, material.recoveryCode!, 'le dernier en date', derive);
        await account.resetComplete({ authKey: authKeyOf('le dernier en date'), ...last.request });
        assert.equal(await reads(witness, (await ringOf(account, 'le dernier en date')).ring.keys.get(kid)), true);
    });

    it('un code faux part sans clé : le serveur le refuse, rien n’est écrit', async () => {
        const { account } = await encrypted();
        const before = JSON.stringify(account.keys);
        const material = await passwordResetMaterial(account.resetOpen(), 'AAAA-AAAA-AAAA-AAAA', 'peu importe', derive);
        assert.deepEqual(material.request.clientKeys, []);
        await assert.rejects(account.resetComplete({ authKey: authKeyOf('peu importe'), ...material.request }), {
            code: 'auth_invalid'
        });
        assert.equal(JSON.stringify(account.keys), before);
    });

    it('un code que le serveur avait tiré part en clair, et se remplace par un code de l’appareil', async () => {
        const { account } = await encrypted(false);
        account.recovery = 'legacy';
        account.legacyCode = 'ABCD-EFGH-IJKL-MNOP';
        const opened = account.resetOpen();
        assert.deepEqual([opened.recovery, opened.clientKeys], [{ scheme: 'legacy' }, []]);

        const material = await passwordResetMaterial(opened, 'ABCD-EFGH-IJKL-MNOP', 'nouveau mot de passe', derive);
        assert.equal(material.request.recoveryCode, 'ABCD-EFGH-IJKL-MNOP');
        assert.equal(material.request.recoverySessionKey, undefined);
        await account.resetComplete({ authKey: authKeyOf('nouveau mot de passe'), ...material.request });
        assert.notEqual(account.recovery, 'legacy');
        // La clé n'avait pas de copie sous ce code : elle est perdue, et l'appareil en tire une autre.
        const { ring } = await ringOf(account, 'nouveau mot de passe');
        assert.deepEqual([ring.keys.size, ring.uncovered], [2, true]);
    });

    it('n’ajoute rien pour un compte sans chiffrement par mot de passe', async () => {
        const material = await passwordResetMaterial(fakeAccount().resetOpen(), '', 'nouveau mot de passe', derive);
        assert.deepEqual(material, { request: {}, recoveryCode: null });
    });
});

describe('le trousseau', () => {
    it('ne s’ouvre pas sans le mot de passe quand le serveur ne garde pas la clé', async () => {
        const { account } = await encrypted();
        assert.equal(await loadKeyring(await cryptoProvider(), conn(account), null), null);
    });

    it('refuse la clé d’un autre mot de passe', async () => {
        const { account } = await encrypted();
        const other = await derive('un autre', {
            salt: 'AAAAAAAAAAAAAAAAAAAAAA',
            memoryKiB: 8,
            iterations: 1,
            parallelism: 1
        });
        await assert.rejects(loadKeyring(await cryptoProvider(), conn(account), other.kek), StaleKekError);
    });

    it('tire la première clé d’un compte chiffré avant qu’elles existent, une seule même à deux onglets', async () => {
        const account = fakeAccount();
        account.wrap = 'legacy';
        const keys = await unlockSession(conn(account), account.password, derive);
        assert.ok(keys);
        // Le mot de passe est parti une fois, pour faire monter le compte ; la clé de session ensuite.
        assert.deepEqual(
            account.sent
                .filter(([command]) => command === 'secrecy.unlock')
                .map(([, input]) => Object.keys(input as object)),
            [['password'], ['sessionKey']]
        );

        account.refuseNext.set('clientKeys.create', 'conflict');
        const ring = await loadKeyring(await cryptoProvider(), conn(account), keys.kek);
        assert.deepEqual([ring?.current, ring?.held, ring?.uncovered, account.keys.length], [1, false, true, 1]);
    });

    it('tire la clé suivante au-dessus du rang d’une clé perdue avec un mot de passe oublié', async () => {
        const { account } = await encrypted();
        const { keys } = await ringOf(account, account.password);
        account.lost = account.keys.map((k) => k.kid);
        account.keys = [];
        const ring = await loadKeyring(await cryptoProvider(), conn(account), keys.kek);
        assert.deepEqual([ring?.current, [...(ring?.lost ?? [])]], [3, [1, 2]]);
    });
});

describe('la paire de clés du compte', () => {
    const fingerprintOf = async (account: FakeAccount, password: string): Promise<string | undefined> =>
        (await ringOf(account, password)).ring.identity?.fingerprint;
    /** Relue par une fonction : le compilateur tient pour `null` ce qu'un test vient d'y poser. */
    const storedIn = (account: FakeAccount): FakeAccount['identity'] => account.identity;

    it('naît avec le chiffrement, sous le mot de passe et sous le code, et se relit pareil d’un autre onglet', async () => {
        const { account } = await encrypted();
        assert.match(account.identity?.wrapped ?? '', /^I1\./);
        assert.match(account.identity?.recoveryWrapped ?? '', /^I1\./);

        const first = await fingerprintOf(account, account.password);
        assert.match(first ?? '', /^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){4}$/);
        assert.equal(await fingerprintOf(account, account.password), first);
        // Lue une seule fois à l'ouverture, jamais refaite.
        assert.ok(account.sent.every(([command]) => command !== 'identity.create'));
    });

    it('n’existe pas pour un compte sans chiffrement par mot de passe', async () => {
        const account = fakeAccount();
        const ring = await loadKeyring(await cryptoProvider(), conn(account), null);
        assert.equal(ring?.identity, null);
        assert.ok(account.sent.every(([command]) => command !== 'identity.mine'));
    });

    it('garde son empreinte au changement de mot de passe, au code refait, et au mot de passe oublié', async () => {
        const { account, code } = await encrypted();
        const before = await fingerprintOf(account, account.password);

        const next = 'un autre mot de passe';
        await changeAccountPassword(
            conn(account),
            { current: account.password, next },
            (request) => account.changePassword(request),
            derive,
            proofs
        );
        assert.equal(await fingerprintOf(account, next), before);

        const { keys } = await ringOf(account, next);
        const renewal = await prepareRecoveryCode(conn(account), keys, derive);
        await renewal.commit();
        assert.notEqual(renewal.code, code);
        assert.equal(await fingerprintOf(account, next), before);

        const found = 'mot de passe retrouvé';
        const material = await passwordResetMaterial(account.resetOpen(), renewal.code, found, derive);
        await account.resetComplete({ authKey: authKeyOf(found), ...material.request });
        const { ring } = await ringOf(account, found);
        assert.deepEqual([ring.identity?.fingerprint, ring.uncovered], [before, false]);
    });

    it('se perd avec un code qui ne la couvrait pas : l’appareil en tire une autre', async () => {
        const { account } = await encrypted(false);
        const before = await fingerprintOf(account, account.password);
        account.recovery = 'legacy';
        account.legacyCode = 'ABCD-EFGH-IJKL-MNOP';

        const password = 'nouveau mot de passe';
        const material = await passwordResetMaterial(account.resetOpen(), 'ABCD-EFGH-IJKL-MNOP', password, derive);
        assert.equal(material.request.identity, undefined);
        await account.resetComplete({ authKey: authKeyOf(password), ...material.request });
        assert.equal(account.identity, null);

        const after = await fingerprintOf(account, password);
        assert.ok(after && after !== before);
    });

    it('se tire au premier déverrouillage d’un compte chiffré avant elle, sans copie sous le code', async () => {
        const { account } = await encrypted();
        account.identity = null;
        const { ring } = await ringOf(account, account.password);
        assert.ok(ring.identity);
        assert.equal(ring.uncovered, true);
        assert.equal(storedIn(account)?.recoveryWrapped, null);
        assert.equal(storedIn(account)?.publicKey, ring.identity.publicKey);
    });

    it('attend le prochain déverrouillage quand le serveur tient la session pour verrouillée', async () => {
        const { account } = await encrypted();
        const { keys } = await ringOf(account, account.password);
        account.identity = null;
        account.unlocked = false;
        const ring = await loadKeyring(await cryptoProvider(), conn(account), keys.kek);
        assert.deepEqual([ring?.identity, ring?.uncovered, account.identity], [null, false, null]);
        // Rien à remplacer : la paire manque, elle n'est pas illisible.
        assert.equal(ring?.identityUnreadable, false);
    });

    it('relit celle qu’un autre onglet vient de tirer', async () => {
        const { account } = await encrypted();
        const { keys, ring: first } = await ringOf(account, account.password);
        const theirs = account.identity;
        account.identity = null;
        const send = account.send;
        account.send = async (command, input) => {
            if (command !== 'identity.create') return send(command, input);
            account.sent.push([command, input]);
            account.identity = theirs;
            throw Object.assign(new Error('conflict'), { code: 'conflict' });
        };
        const ring = await loadKeyring(await cryptoProvider(), conn(account), keys.kek);
        assert.equal(ring?.identity?.fingerprint, first.identity?.fingerprint);
        assert.equal(account.sent.filter(([command]) => command === 'identity.create').length, 1);
    });

    it('ne se lit pas quand le serveur annonce une autre clé publique que la sienne', async () => {
        const { account } = await encrypted();
        const { keys } = await ringOf(account, account.password);
        const other = fakeAccount(8);
        await enablePasswordEncryption(conn(other), other.password, false, derive, proofs);
        account.identity = { ...account.identity!, publicKey: other.identity!.publicKey };
        const ring = await loadKeyring(await cryptoProvider(), conn(account), keys.kek);
        assert.deepEqual([ring?.identity, ring?.identityUnreadable], [null, true]);
        // Rien n'est tiré à sa place : la paire en place reste celle du compte.
        assert.ok(account.sent.every(([command]) => command !== 'identity.create'));
    });

    it('se remplace par une neuve quand le mot de passe ne l’ouvre plus', async () => {
        const { account } = await encrypted();
        const { keys, ring: first } = await ringOf(account, account.password);
        const other = fakeAccount(8);
        await enablePasswordEncryption(conn(other), other.password, false, derive, proofs);
        account.identity = { ...account.identity!, wrapped: other.identity!.wrapped };
        const broken = await loadKeyring(await cryptoProvider(), conn(account), keys.kek);
        assert.deepEqual([broken?.identity, broken?.identityUnreadable], [null, true]);

        await replaceIdentity(await cryptoProvider(), conn(account), account.userId, keys.kek);
        const ring = await loadKeyring(await cryptoProvider(), conn(account), keys.kek);
        assert.ok(ring?.identity);
        assert.equal(ring.identityUnreadable, false);
        assert.notEqual(ring.identity.fingerprint, first.identity?.fingerprint);
        // Tirée sans le code de récupération : il est à refaire pour la couvrir.
        assert.equal(ring.uncovered, true);
        const pair = await ring.identity.open();
        assert.equal(pair.privateKey.length, 32);
    });

    it('ne se remplace pas session verrouillée', async () => {
        const { account } = await encrypted();
        const { keys } = await ringOf(account, account.password);
        const before = account.identity;
        account.unlocked = false;
        await assert.rejects(
            replaceIdentity(await cryptoProvider(), conn(account), account.userId, keys.kek),
            (e: unknown) => (e as { code?: unknown }).code === 'locked'
        );
        assert.equal(account.identity, before);
    });
});
