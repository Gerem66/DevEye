import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { UserSecretKeyRow } from '@deveye/types';
import {
    newClientKey,
    newIdentity,
    openClientKey,
    openIdentity,
    openSealed,
    passwordCopyFromRecovery,
    rewrapIdentity,
    rewrapRecoveryCopy,
    seal,
    type AesKey,
    type KdfSpec,
    type SecretKeys
} from '@deveye/types/crypto';
import argon2 from 'argon2';

import { verifyPassword } from '@/auth/argon';
import type { UserClientKeyRow } from '@/db/repos/clientKeys';
import { memoryIdentityKeys } from '@/db/repos/identityKeys.fake';
import { memoryMemberKeys } from '@/db/repos/memberKeys.fake';
import type { UserIdentityKeyRow } from '@/db/repos/identityKeys';
import type { PasswordResetRow } from '@/db/repos/passwordResets';
import type { WrapState } from '@/db/repos/userSecretKeys';
import { deviceCrypto, deviceKeys, freshKdf } from '@/Services/debug/e2e/device';
import Encryption from '@/Services/Encryption';
import type { MailMessage } from '@/Services/mailer';
import { SecretKeyService } from '@/Services/SecretKeyService';
import { createPasswordResetService, RESET_TTL_SECONDS, type PasswordResetDeps } from './index';
import { passwordResetImpossibleMail, passwordResetMail } from './mails';

const ORIGIN = 'https://deveye.test';
const crypt = new Encryption('a'.repeat(32), 'b'.repeat(32));
const keys = new SecretKeyService({} as never, crypt);

interface FakeUser {
    id: number;
    email: string;
    username: string;
    password_hash: string;
    auth_scheme: 'password' | 'key';
}

function serverRow(userId: number, dek: Buffer): UserSecretKeyRow {
    return {
        user_id: userId,
        dek_wrapped: crypt.sealFor('user-dek', dek, `user_secret_keys:dek:${userId}`),
        open_dek_wrapped: null,
        wrap_mode: 'server',
        kdf_salt: null,
        recovery_wrapped: null,
        recovery_salt: null,
        version: 2,
        recovery_version: 2,
        created: 0,
        updated: 0
    };
}

function rowFrom(userId: number, state: WrapState): UserSecretKeyRow {
    return {
        ...serverRow(userId, Buffer.alloc(32, 1)),
        dek_wrapped: state.dekWrapped,
        wrap_mode: state.wrapMode,
        kdf_salt: state.kdfSalt,
        recovery_wrapped: state.recoveryWrapped,
        recovery_salt: state.recoverySalt,
        version: state.version,
        recovery_version: state.recoveryVersion
    };
}

const OLD_PASSWORD = 'ancien-mot-de-passe';
/** La clé de connexion que l'appareil tire du nouveau mot de passe : le service n'en garde que le hachage. */
const NEW_AUTH_KEY = 'N'.repeat(43);
const OLD_CODE = 'K7H2-9QXM-4ZPT-RW8N';

/** Ce que l'appareil du compte a en main : la dérivation de son mot de passe et de son code, et les clés qui en sortent. */
interface Device {
    passwordKdf: KdfSpec;
    password: SecretKeys;
    recoveryKdf: KdfSpec;
    recovery: SecretKeys;
}

/** Un compte chiffré par son mot de passe, avec ou sans code de récupération tiré par son appareil. */
async function encryptedRow(
    userId: number,
    dek: Buffer,
    withCode: boolean
): Promise<{ row: UserSecretKeyRow; device: Device }> {
    const [passwordKdf, recoveryKdf] = [freshKdf(), freshKdf()];
    const device: Device = {
        passwordKdf,
        password: await deviceKeys(OLD_PASSWORD, passwordKdf),
        recoveryKdf,
        recovery: await deviceKeys(OLD_CODE.replace(/-/g, ''), recoveryKdf)
    };
    const state = await keys.prepareWrapWithPassword(
        dek,
        OLD_PASSWORD,
        withCode
            ? {
                  salt: Buffer.from(recoveryKdf.salt, 'base64url'),
                  sessionKey: Buffer.from(device.recovery.sessionKey, 'base64url')
              }
            : 'none',
        serverRow(userId, dek),
        Buffer.from(passwordKdf.salt, 'base64url')
    );
    return { row: rowFrom(userId, state), device };
}

/** Une clé est celle attendue quand elle ouvre ce que l'autre a scellé. */
async function sameKey(expected: AesKey, actual: AesKey): Promise<void> {
    const blob = await seal(deviceCrypto, expected, 1, 'la même');
    assert.equal(await openSealed(deviceCrypto, () => actual, blob), 'la même');
}

function harness(options: {
    users: FakeUser[];
    keyRows?: UserSecretKeyRow[];
    clientKeys?: UserClientKeyRow[];
    identities?: UserIdentityKeyRow[];
    smtp?: boolean;
}) {
    const users = options.users;
    const keyRows = new Map((options.keyRows ?? []).map((r) => [r.user_id, r]));
    const clientKeys: UserClientKeyRow[] = [...(options.clientKeys ?? [])];
    const identities = memoryIdentityKeys();
    identities.rows.push(...(options.identities ?? []));
    const sealed = memoryMemberKeys();
    const resets: PasswordResetRow[] = [];
    const sent: MailMessage[] = [];
    const warnings: { url?: string }[] = [];
    let clock = 1_000_000;
    let nextId = 1;

    const db = {
        users: {
            findByEmail: async (email: string) => users.find((u) => u.email === email) ?? null,
            findById: async (id: number) => users.find((u) => u.id === id) ?? null,
            setAuthKeyHash: async (id: number, hash: string) => {
                const user = users.find((u) => u.id === id);
                if (user) Object.assign(user, { password_hash: hash, auth_scheme: 'key' });
            }
        },
        userSecretKeys: {
            get: async (userId: number) => keyRows.get(userId) ?? null,
            setWrap: async (userId: number, state: WrapState) => void keyRows.set(userId, rowFrom(userId, state))
        },
        userClientKeys: {
            list: async (userId: number) =>
                clientKeys.filter((k) => k.user_id === userId).sort((a, b) => a.kid - b.kid),
            setWrapped: async (userId: number, kid: number, wrapped: string) => {
                const row = clientKeys.find((k) => k.user_id === userId && k.kid === kid);
                if (row) row.wrapped = wrapped;
            },
            setRecoveryCopy: async (userId: number, kid: number, copy: string | null) => {
                const row = clientKeys.find((k) => k.user_id === userId && k.kid === kid);
                if (row) row.recovery_wrapped = copy;
            },
            lose: async (userId: number, kid: number) => {
                const row = clientKeys.find((k) => k.user_id === userId && k.kid === kid);
                if (row) Object.assign(row, { state: 'lost', wrapped: null, recovery_wrapped: null, escrow: null });
            }
        },
        userIdentityKeys: identities.userIdentityKeys,
        memberKeys: sealed.memberKeys,
        passwordResets: {
            replace: async (userId: number, tokenHash: string, expiresAt: number) => {
                const at = resets.findIndex((r) => r.user_id === userId);
                if (at >= 0) resets.splice(at, 1);
                resets.push({
                    id: nextId++,
                    user_id: userId,
                    token_hash: tokenHash,
                    expires_at: expiresAt,
                    created: clock
                });
            },
            findLive: async (hash: string, now: number) =>
                resets.find((r) => r.token_hash === hash && r.expires_at > now) ?? null,
            consume: async (id: number, now: number) => {
                const at = resets.findIndex((r) => r.id === id && r.expires_at > now);
                if (at < 0) return false;
                resets.splice(at, 1);
                return true;
            },
            removeAllOf: async () => undefined,
            purgeExpired: async () => 0
        },
        // Comme la vraie : ce que `fn` a écrit avant de lever est défait.
        transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
            const before = {
                users: users.map((u) => ({ ...u })),
                keyRows: new Map(keyRows),
                clientKeys: clientKeys.map((k) => ({ ...k })),
                identities: identities.rows.map((r) => ({ ...r })),
                copies: [...sealed.copies],
                resets: [...resets]
            };
            try {
                return await fn(db);
            } catch (e) {
                users.splice(0, users.length, ...before.users);
                keyRows.clear();
                for (const [id, row] of before.keyRows) keyRows.set(id, row);
                clientKeys.splice(0, clientKeys.length, ...before.clientKeys);
                identities.rows.splice(0, identities.rows.length, ...before.identities);
                sealed.copies.splice(0, sealed.copies.length, ...before.copies);
                resets.splice(0, resets.length, ...before.resets);
                throw e;
            }
        }
    };

    const service = createPasswordResetService({
        db: db as unknown as PasswordResetDeps['db'],
        crypt,
        mailer: {
            configured: options.smtp ?? true,
            send: async (message) => void sent.push(message),
            verify: async () => {}
        },
        logger: { warn: (obj) => warnings.push(obj as { url?: string }), error: () => undefined },
        origin: ORIGIN,
        now: () => clock
    });

    const tokenOf = (message: MailMessage): string => /reset-password#([\w-]+)/.exec(message.text)?.[1] ?? '';
    return {
        service,
        users,
        keyRows,
        clientKeys,
        identities: identities.rows,
        sealed,
        resets,
        sent,
        warnings,
        tokenOf,
        advance: (s: number) => (clock += s)
    };
}

const user = (id: number): FakeUser => ({
    id,
    email: `compte${id}@exemple.fr`,
    username: `compte${id}`,
    password_hash: 'ancien',
    auth_scheme: 'password'
});

describe('la réinitialisation du mot de passe', () => {
    it('n’envoie rien à une adresse sans compte', async () => {
        const h = harness({ users: [user(1)] });
        await h.service.request('personne@exemple.fr');
        assert.equal(h.sent.length, 0);
        assert.equal(h.resets.length, 0);
    });

    it('change le mot de passe d’un compte non chiffré, et le lien ne sert qu’une fois', async () => {
        const h = harness({ users: [user(1)] });
        await h.service.request(' Compte1@Exemple.fr ');
        assert.equal(h.sent[0].subject, passwordResetMail('', '', false).subject);
        const token = h.tokenOf(h.sent[0]);
        assert.deepEqual(await h.service.open(token), {
            username: 'compte1',
            recoveryRequired: false,
            recovery: null,
            userId: 1,
            clientKeys: [],
            identity: null
        });

        const done = await h.service.complete({ token, authKey: NEW_AUTH_KEY });
        assert.deepEqual(done, {
            ok: true,
            userId: 1,
            username: 'compte1',
            byRecoveryCode: false,
            lostClientKeys: 0,
            lostIdentity: false
        });
        assert.ok(await verifyPassword(h.users[0].password_hash, NEW_AUTH_KEY));
        assert.equal(h.users[0].auth_scheme, 'key', 'un compte d’avant quitte son schéma');
        assert.equal(await h.service.open(token), null);
        assert.deepEqual(await h.service.complete({ token, authKey: 'A'.repeat(43) }), {
            ok: false,
            reason: 'not_found'
        });
    });

    /** Un compte chiffré, son code, et deux clés du navigateur : l'une a sa copie sous le code, l'autre non. */
    async function encryptedAccount(userId: number) {
        const dek = Buffer.alloc(32, 7);
        const { row, device } = await encryptedRow(userId, dek, true);
        const saved = await newClientKey(deviceCrypto, { userId, kid: 1 }, device.password.kek, device.recovery.kek);
        const unsaved = await newClientKey(deviceCrypto, { userId, kid: 2 }, device.password.kek);
        const clientKeys: UserClientKeyRow[] = [
            {
                id: 1,
                user_id: userId,
                kid: 1,
                state: 'retiring',
                wrapped: saved.wrapped,
                recovery_wrapped: saved.recoveryWrapped ?? null,
                escrow: null
            },
            {
                id: 2,
                user_id: userId,
                kid: 2,
                state: 'current',
                wrapped: unsaved.wrapped,
                recovery_wrapped: null,
                escrow: null
            }
        ];
        const h = harness({ users: [user(userId)], keyRows: [row], clientKeys });
        await h.service.request(`compte${userId}@exemple.fr`);
        return { h, dek, row, device, saved, token: h.tokenOf(h.sent[0]) };
    }

    /** Ce que l'appareil envoie avec le nouveau mot de passe, une fois le code saisi. */
    async function recoveredBy(userId: number, device: Device, copy: string) {
        const [passwordKdf, recoveryKdf] = [freshKdf(), freshKdf()];
        const next = await deviceKeys('nouveau-mot-de-passe', passwordKdf);
        const nextCode = await deviceKeys('NOUVEAUCODE23456', recoveryKdf);
        const ref = { userId, kid: 1 };
        return {
            next,
            nextCode,
            input: {
                authKey: NEW_AUTH_KEY,
                recoverySessionKey: device.recovery.sessionKey,
                kdfSalt: passwordKdf.salt,
                sessionKey: next.sessionKey,
                newRecovery: { salt: recoveryKdf.salt, sessionKey: nextCode.sessionKey },
                clientKeys: [
                    {
                        kid: 1,
                        wrapped: await passwordCopyFromRecovery(deviceCrypto, ref, device.recovery.kek, next.kek, copy),
                        recoveryWrapped: await rewrapRecoveryCopy(
                            deviceCrypto,
                            ref,
                            device.recovery.kek,
                            nextCode.kek,
                            copy
                        )
                    }
                ]
            }
        };
    }

    it('dit à l’appareil d’un compte chiffré comment étirer son code, et quelles clés ce code sauve', async () => {
        const { h, device, saved, token } = await encryptedAccount(2);
        assert.ok(h.sent[0].text.includes('code de récupération'));
        assert.deepEqual(await h.service.open(token), {
            username: 'compte2',
            recoveryRequired: true,
            recovery: { scheme: 'session', ...device.recoveryKdf },
            userId: 2,
            clientKeys: [{ kid: 1, recoveryWrapped: saved.recoveryWrapped }],
            identity: null
        });
    });

    it('exige la preuve du code, et laisse le lien vivant après un code faux', async () => {
        const { h, device, saved, token } = await encryptedAccount(2);
        assert.deepEqual(await h.service.complete({ token, authKey: NEW_AUTH_KEY }), {
            ok: false,
            reason: 'recovery_required'
        });
        const sent = await recoveredBy(2, device, saved.recoveryWrapped ?? '');
        const wrong = (await deviceKeys('AAAAAAAAAAAAAAAA', device.recoveryKdf)).sessionKey;
        assert.deepEqual(await h.service.complete({ token, ...sent.input, recoverySessionKey: wrong }), {
            ok: false,
            reason: 'wrong_code',
            userId: 2,
            username: 'compte2'
        });
        assert.ok(await h.service.open(token), 'un mauvais code laisse le lien vivant');
        assert.equal(h.users[0].password_hash, 'ancien');
    });

    it('rend au nouveau mot de passe la DEK et les clés que le code sauvait, et remplace le code', async () => {
        const { h, dek, device, saved, token } = await encryptedAccount(2);
        const sent = await recoveredBy(2, device, saved.recoveryWrapped ?? '');

        const done = await h.service.complete({ token, ...sent.input });
        assert.deepEqual(done, {
            ok: true,
            userId: 2,
            username: 'compte2',
            byRecoveryCode: true,
            lostClientKeys: 1,
            lostIdentity: false
        });
        assert.ok(await verifyPassword(h.users[0].password_hash, NEW_AUTH_KEY));
        assert.equal(await h.service.open(token), null);

        const rewrapped = h.keyRows.get(2);
        assert.ok(rewrapped);
        assert.deepEqual(keys.unwrapWithSessionKey(rewrapped, Buffer.from(sent.next.sessionKey, 'base64url')), dek);
        assert.deepEqual(
            keys.unwrapWithRecoverySessionKey(rewrapped, Buffer.from(sent.nextCode.sessionKey, 'base64url')),
            dek
        );
        // Le code qui vient de servir ne vaut plus rien.
        assert.throws(() =>
            keys.unwrapWithRecoverySessionKey(rewrapped, Buffer.from(device.recovery.sessionKey, 'base64url'))
        );

        // La clé qui avait sa copie s'ouvre sous le nouveau mot de passe : c'est la même. L'autre est perdue, son rang gardé.
        assert.deepEqual(
            h.clientKeys.map((k) => [k.kid, k.state, k.wrapped !== null]),
            [
                [1, 'retiring', true],
                [2, 'lost', false]
            ]
        );
        const restored = await openClientKey(
            deviceCrypto,
            { userId: 2, kid: 1 },
            sent.next.kek,
            h.clientKeys[0].wrapped ?? ''
        );
        await sameKey(saved.key, restored);
        assert.equal(h.clientKeys[0].recovery_wrapped, sent.input.clientKeys[0].recoveryWrapped);
    });

    it('refuse sans rien écrire quand les clés ne sont plus celles que la page a lues', async () => {
        const { h, device, saved, row, token } = await encryptedAccount(2);
        const sent = await recoveredBy(2, device, saved.recoveryWrapped ?? '');
        const before = JSON.stringify(h.clientKeys);

        assert.deepEqual(await h.service.complete({ token, ...sent.input, clientKeys: [] }), {
            ok: false,
            reason: 'stale_keys'
        });
        assert.equal(h.users[0].password_hash, 'ancien');
        assert.equal(h.keyRows.get(2), row);
        assert.equal(JSON.stringify(h.clientKeys), before);
        assert.ok(await h.service.open(token), 'le lien resservira');
    });

    it('prend encore le code qu’un serveur d’avant avait tiré, sans pouvoir sauver de clé', async () => {
        const dek = Buffer.alloc(32, 8);
        const { row, device } = await encryptedRow(6, dek, false);
        const salt = Buffer.alloc(16, 5);
        const legacyKey = await argon2.hash('K7H29QXM4ZPTRW8N', {
            type: argon2.argon2id,
            raw: true,
            hashLength: 32,
            salt,
            memoryCost: 65_536,
            timeCost: 3,
            parallelism: 1
        });
        const legacy: UserSecretKeyRow = {
            ...row,
            recovery_wrapped: Encryption.encryptWithKey(legacyKey, dek),
            recovery_salt: salt,
            recovery_version: 2
        };
        const orphan = await newClientKey(deviceCrypto, { userId: 6, kid: 1 }, device.password.kek);
        const pair = await newIdentity(deviceCrypto, 6, device.password.kek);
        const h = harness({
            users: [user(6)],
            keyRows: [legacy],
            identities: [{ user_id: 6, public_key: pair.publicKey, wrapped: pair.wrapped, recovery_wrapped: null }],
            clientKeys: [
                {
                    id: 1,
                    user_id: 6,
                    kid: 1,
                    state: 'current',
                    wrapped: orphan.wrapped,
                    recovery_wrapped: null,
                    escrow: null
                }
            ]
        });
        await h.service.request('compte6@exemple.fr');
        const token = h.tokenOf(h.sent[0]);
        const opened = await h.service.open(token);
        assert.deepEqual(opened?.recovery, { scheme: 'legacy' });
        assert.deepEqual(opened?.clientKeys, []);
        assert.equal(opened?.identity, null);

        const [passwordKdf, recoveryKdf] = [freshKdf(), freshKdf()];
        const nextCode = await deviceKeys('NOUVEAUCODE23456', recoveryKdf);
        const next = await deviceKeys('nouveau-mot-de-passe', passwordKdf);
        const input = {
            token,
            authKey: NEW_AUTH_KEY,
            kdfSalt: passwordKdf.salt,
            sessionKey: next.sessionKey,
            newRecovery: { salt: recoveryKdf.salt, sessionKey: nextCode.sessionKey }
        };
        assert.deepEqual(await h.service.complete({ ...input, recoveryCode: 'AAAA-AAAA-AAAA-AAAA' }), {
            ok: false,
            reason: 'wrong_code',
            userId: 6,
            username: 'compte6'
        });
        assert.deepEqual(await h.service.complete({ ...input, recoveryCode: OLD_CODE }), {
            ok: true,
            userId: 6,
            username: 'compte6',
            byRecoveryCode: true,
            lostClientKeys: 1,
            lostIdentity: true
        });
        const rewrapped = h.keyRows.get(6);
        assert.ok(rewrapped);
        assert.deepEqual(keys.unwrapWithSessionKey(rewrapped, Buffer.from(next.sessionKey, 'base64url')), dek);
        // Le compte repart sous un code que son appareil a tiré.
        assert.equal(keys.recoveryKdfOf(rewrapped)?.scheme, 'session');
        assert.deepEqual(
            h.clientKeys.map((k) => [k.state, k.wrapped, k.recovery_wrapped]),
            [['lost', null, null]]
        );
        // La paire de clés n'avait pas de copie non plus : l'appareil en tirera une autre.
        assert.deepEqual(h.identities, []);
    });

    /** Le même compte, avec sa paire de clés : sous le mot de passe, et sous le code si `covered`. */
    async function accountWithIdentity(userId: number, covered: boolean) {
        const account = await encryptedAccount(userId);
        const pair = await newIdentity(
            deviceCrypto,
            userId,
            account.device.password.kek,
            covered ? account.device.recovery.kek : undefined
        );
        account.h.identities.push({
            user_id: userId,
            public_key: pair.publicKey,
            wrapped: pair.wrapped,
            recovery_wrapped: pair.recoveryWrapped ?? null
        });
        // Il détient la clé d'un coffre d'espace partagé, scellée pour cette paire.
        await account.h.sealed.memberKeys.seal(40, 'password', userId);
        const keyId = (await account.h.sealed.memberKeys.insertKey(40, 'password', 2, userId)) ?? 0;
        await account.h.sealed.memberKeys.insertCopy({
            key_id: keyId,
            workspace_id: 40,
            user_id: userId,
            sealed: 'M1',
            sender_key: pair.publicKey,
            sealed_by: userId
        });
        return { ...account, pair };
    }

    it('rend la paire de clés qui avait sa copie sous le code, la même, sous le nouveau mot de passe et le nouveau code', async () => {
        const { h, device, saved, pair, token } = await accountWithIdentity(7, true);
        assert.deepEqual((await h.service.open(token))?.identity, { recoveryWrapped: pair.recoveryWrapped });
        const sent = await recoveredBy(7, device, saved.recoveryWrapped ?? '');
        const under = { kek: device.recovery.kek, copy: 'recovery' } as const;
        const identity = {
            wrapped: await rewrapIdentity(
                deviceCrypto,
                7,
                under,
                { kek: sent.next.kek, copy: 'password' },
                pair.recoveryWrapped ?? ''
            ),
            recoveryWrapped: await rewrapIdentity(
                deviceCrypto,
                7,
                under,
                { kek: sent.nextCode.kek, copy: 'recovery' },
                pair.recoveryWrapped ?? ''
            )
        };

        // Sans elle, rien n'est écrit : le lien resservira.
        assert.deepEqual(await h.service.complete({ token, ...sent.input }), { ok: false, reason: 'stale_keys' });
        assert.equal(h.users[0].password_hash, 'ancien');
        assert.equal(h.clientKeys[1].state, 'current');

        const done = await h.service.complete({ token, ...sent.input, identity });
        assert.equal(done.ok && !done.lostIdentity, true);
        assert.deepEqual(h.identities, [
            {
                user_id: 7,
                public_key: pair.publicKey,
                wrapped: identity.wrapped,
                recovery_wrapped: identity.recoveryWrapped
            }
        ]);
        for (const [kek, copy, wrapped] of [
            [sent.next.kek, 'password', identity.wrapped],
            [sent.nextCode.kek, 'recovery', identity.recoveryWrapped]
        ] as const) {
            const opened = await openIdentity(deviceCrypto, 7, { kek, copy }, { publicKey: pair.publicKey, wrapped });
            assert.equal(Buffer.from(opened.publicKey).toString('base64url'), pair.publicKey);
        }
        // La paire est la même : son exemplaire de la clé du coffre s'ouvre toujours.
        assert.equal(h.sealed.copies.length, 1);
    });

    it('retire la paire de clés que le code ne couvrait pas, et refuse qu’on en envoie une', async () => {
        const { h, device, saved, pair, token } = await accountWithIdentity(8, false);
        assert.equal((await h.service.open(token))?.identity, null);
        const sent = await recoveredBy(8, device, saved.recoveryWrapped ?? '');

        assert.deepEqual(
            await h.service.complete({
                token,
                ...sent.input,
                identity: { wrapped: pair.wrapped, recoveryWrapped: pair.wrapped }
            }),
            { ok: false, reason: 'stale_keys' }
        );
        assert.equal(h.identities.length, 1);

        const done = await h.service.complete({ token, ...sent.input });
        assert.equal(done.ok && done.lostIdentity, true);
        assert.deepEqual(h.identities, []);
        // Scellé pour la paire perdue, son exemplaire de la clé du coffre ne s'ouvrirait plus.
        assert.deepEqual(h.sealed.copies, []);
    });

    it('prévient un compte chiffré sans code qu’il ne peut pas être réinitialisé', async () => {
        const { row } = await encryptedRow(3, Buffer.alloc(32, 9), false);
        const h = harness({ users: [user(3)], keyRows: [row] });
        await h.service.request('compte3@exemple.fr');
        assert.equal(h.sent[0].subject, passwordResetImpossibleMail('', '').subject);
        assert.equal(h.resets.length, 0);
    });

    it('fait mourir le lien remplacé et le lien expiré', async () => {
        const h = harness({ users: [user(4)] });
        await h.service.request('compte4@exemple.fr');
        await h.service.request('compte4@exemple.fr');
        assert.equal(h.resets.length, 1);
        assert.equal(await h.service.open(h.tokenOf(h.sent[0])), null);
        const token = h.tokenOf(h.sent[1]);
        assert.ok(await h.service.open(token));
        h.advance(RESET_TTL_SECONDS);
        assert.equal(await h.service.open(token), null);
    });

    it('écrit le lien dans le journal sans SMTP', async () => {
        const h = harness({ users: [user(5)], smtp: false });
        await h.service.request('compte5@exemple.fr');
        assert.equal(h.sent.length, 0);
        assert.match(h.warnings[0]?.url ?? '', /^https:\/\/deveye\.test\/reset-password#[\w-]+$/);
    });
});
