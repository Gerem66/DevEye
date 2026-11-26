import type {
    ClientKey,
    PasswordResetCompleteRequest,
    PasswordResetVerifyResponse,
    SecrecyKdf,
    SecrecyStatus
} from '@deveye/types';
import { ARGON2_STANDARD, toBase64Url, utf8, type Argon2id } from '@deveye/types/crypto';

import { deviceKeysOf, type DeriveKeys } from '@/crypto/deviceKeys';
import { cryptoProvider } from '@/crypto/provider';
import type { PasswordChangeMaterial } from './account';

/**
 * Un compte de papier pour les tests des clés du navigateur : il range ce que
 * l'appareil lui remet et refuse comme le serveur (`conflict` pour une clé hors
 * de son rang ou un geste qui en oublie une, `auth_invalid` pour une preuve
 * fausse). Il n'ouvre aucune clé emballée : c'est aux tests de le faire, avec
 * ce que l'appareil sait.
 */

/** Argon2id remplacé par une dérivation sans coût : les tests ne le mesurent pas, et en tirent des dizaines. */
const quick: Argon2id = async (secret, salt, params) =>
    (await cryptoProvider()).hkdfSha256(utf8(secret), salt, utf8('test'), params.hashLength);

export const derive: DeriveKeys = (secret, kdf) => deviceKeysOf(secret, kdf, quick);

const COSTS = {
    memoryKiB: ARGON2_STANDARD.memoryKiB,
    iterations: ARGON2_STANDARD.iterations,
    parallelism: ARGON2_STANDARD.parallelism
};
const kdfOf = (salt: string): Extract<SecrecyKdf, { scheme: 'session' }> => ({ scheme: 'session', salt, ...COSTS });
const randomB64 = (bytes: number): string => toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));

export const refusal = (code: string): Error => Object.assign(new Error(code), { code });

/** La clé de connexion d'un mot de passe, pour ce compte de papier : il sait la relire. */
export const authKeyOf = (password: string): string => `cle-de:${password}`;

interface StoredKey {
    kid: number;
    state: 'current' | 'retiring';
    wrapped: string | null;
    held: string | null;
    recoveryWrapped: string | null;
}

/** Un secret tel que le serveur le connaît : `legacy`, ou le sel et la clé de session qui en sort. */
type Stored = 'legacy' | { salt: string; sessionKey: string };

export interface FakeAccount {
    readonly userId: number;
    password: string;
    /** `null` : sans chiffrement par mot de passe. */
    wrap: Stored | null;
    recovery: Stored | null;
    /** Le code qu'un `legacy` attend en clair. */
    legacyCode: string | null;
    reAuthInterval: number | null;
    unlocked: boolean;
    keys: StoredKey[];
    /** Ce que la socket a reçu, dans l'ordre. */
    sent: [string, unknown][];
    /** Le prochain envoi de cette commande est refusé ainsi, une fois. */
    refuseNext: Map<string, string>;
    send(command: string, input: unknown): Promise<unknown>;
    changePassword(body: { currentPassword: string; newPassword: string } & PasswordChangeMaterial): Promise<void>;
    resetOpen(): PasswordResetVerifyResponse;
    resetComplete(body: Omit<PasswordResetCompleteRequest, 'token'>): Promise<void>;
}

export function fakeAccount(userId = 7, password = 'correct horse battery staple'): FakeAccount {
    const nextKid = (): number => account.keys.reduce((max, k) => Math.max(max, k.kid), 0) + 1;
    const wrappedKeys = (): StoredKey[] => account.keys.filter((k) => k.wrapped !== null);
    const covers = (expected: StoredKey[], sent: { kid: number }[]): void => {
        const kids = new Set(sent.map((k) => k.kid));
        if (kids.size !== sent.length || kids.size !== expected.length || !expected.every((k) => kids.has(k.kid))) {
            throw refusal('conflict');
        }
    };
    const stored = async (secret: string, salt: string): Promise<Stored> => ({
        salt,
        sessionKey: (await derive(secret, kdfOf(salt))).sessionKey
    });
    const proven = (sessionKey: string): void => {
        if (account.wrap === 'legacy') throw refusal('conflict');
        if (!account.wrap || account.wrap.sessionKey !== sessionKey) throw refusal('auth_invalid');
    };
    const schemeOf = (secret: Stored | null): SecrecyKdf | null =>
        secret === null ? null : secret === 'legacy' ? { scheme: 'legacy' } : kdfOf(secret.salt);
    const status = (): SecrecyStatus => ({
        enabled: account.wrap !== null,
        unlocked: account.wrap === null ? false : account.unlocked,
        recoveryEnabled: account.recovery !== null,
        kdf: schemeOf(account.wrap),
        recovery: account.wrap === null ? null : schemeOf(account.recovery),
        reAuthInterval: account.reAuthInterval,
        unlockedUntil: null
    });
    const mine = (): { userId: number; keys: ClientKey[] } => {
        if (account.wrap === null && !account.keys.some((k) => k.state === 'current')) {
            account.keys.push({
                kid: nextKid(),
                state: 'current',
                wrapped: null,
                held: randomB64(32),
                recoveryWrapped: null
            });
        }
        return {
            userId,
            keys: account.keys.map(({ recoveryWrapped, ...key }) => ({
                ...key,
                recoveryCopy: recoveryWrapped !== null
            }))
        };
    };
    const add = (key: { kid: number; wrapped: string; recoveryWrapped?: string }): void => {
        if (key.kid !== nextKid()) throw refusal('conflict');
        for (const other of account.keys) other.state = 'retiring';
        account.keys.push({
            kid: key.kid,
            state: 'current',
            wrapped: key.wrapped,
            held: null,
            recoveryWrapped: key.recoveryWrapped ?? null
        });
    };

    const handlers: Record<string, (input: never) => unknown> = {
        'secrecy.status': () => ({ status: status() }),
        'secrecy.unlock': async (input: { sessionKey?: string; password?: string }) => {
            if (account.wrap === null) return { status: status() };
            if ((account.wrap === 'legacy') !== (input.password !== undefined)) throw refusal('conflict');
            if (input.password !== undefined) {
                if (input.password !== account.password) throw refusal('auth_invalid');
                account.wrap = await stored(input.password, randomB64(16));
            } else proven(input.sessionKey ?? '');
            account.unlocked = true;
            return { status: status() };
        },
        'secrecy.enable': async (input: {
            password: string;
            kdfSalt: string;
            clientKey: { kid: number; wrapped: string; recoveryWrapped?: string };
            recovery?: { salt: string; sessionKey: string };
        }) => {
            if (input.password !== account.password) throw refusal('auth_invalid');
            if (account.wrap !== null) throw refusal('conflict');
            if (Boolean(input.recovery) !== Boolean(input.clientKey.recoveryWrapped)) throw refusal('validation');
            add(input.clientKey);
            account.wrap = await stored(input.password, input.kdfSalt);
            account.recovery = input.recovery ?? null;
            account.unlocked = true;
            return { status: status() };
        },
        'secrecy.disable': (input: { sessionKey: string; clientKeys: { kid: number; key: string }[] }) => {
            if (account.wrap === null) throw refusal('conflict');
            proven(input.sessionKey);
            covers(wrappedKeys(), input.clientKeys);
            for (const key of wrappedKeys()) {
                key.held = input.clientKeys.find((k) => k.kid === key.kid)?.key ?? null;
                key.wrapped = null;
                key.recoveryWrapped = null;
            }
            account.wrap = null;
            account.recovery = null;
            return { status: status() };
        },
        'secrecy.regenerateRecovery': (input: {
            sessionKey: string;
            recovery: { salt: string; sessionKey: string };
            clientKeys: { kid: number; recoveryWrapped: string }[];
        }) => {
            if (account.wrap === null) throw refusal('conflict');
            proven(input.sessionKey);
            covers(wrappedKeys(), input.clientKeys);
            for (const sent of input.clientKeys) {
                account.keys.find((k) => k.kid === sent.kid)!.recoveryWrapped = sent.recoveryWrapped;
            }
            account.recovery = input.recovery;
            account.legacyCode = null;
            return { status: status() };
        },
        'clientKeys.mine': () => mine(),
        'clientKeys.create': (input: { kid: number; wrapped: string; recoveryWrapped?: string }) => {
            if (account.wrap === null) throw refusal('conflict');
            if (!account.unlocked) throw refusal('locked');
            add(input);
            return { keys: mine().keys };
        }
    };

    const account: FakeAccount = {
        userId,
        password,
        wrap: null,
        recovery: null,
        legacyCode: null,
        reAuthInterval: null,
        unlocked: false,
        keys: [],
        sent: [],
        refuseNext: new Map(),
        async send(command, input) {
            account.sent.push([command, input]);
            const refused = account.refuseNext.get(command);
            if (refused) {
                account.refuseNext.delete(command);
                throw refusal(refused);
            }
            const handler = handlers[command];
            if (!handler) throw new Error(`commande inattendue : ${command}`);
            return handler(input as never);
        },
        async changePassword(body) {
            account.sent.push(['change-password', body]);
            const refused = account.refuseNext.get('change-password');
            if (refused) {
                account.refuseNext.delete('change-password');
                throw refusal(refused);
            }
            if (body.currentPassword !== account.password) throw refusal('auth_invalid');
            if (account.wrap !== null) {
                if (!body.kdfSalt || !body.clientKeys) throw refusal('validation');
                covers(wrappedKeys(), body.clientKeys);
                for (const sent of body.clientKeys) {
                    account.keys.find((k) => k.kid === sent.kid)!.wrapped = sent.wrapped;
                }
                account.wrap = await stored(body.newPassword, body.kdfSalt);
            }
            account.password = body.newPassword;
        },
        resetOpen() {
            const recovery = account.wrap === null ? null : schemeOf(account.recovery);
            return {
                username: 'camille',
                recoveryRequired: account.wrap !== null,
                recovery,
                userId,
                clientKeys:
                    recovery?.scheme === 'session'
                        ? account.keys.flatMap((k) =>
                              k.wrapped !== null && k.recoveryWrapped !== null
                                  ? [{ kid: k.kid, recoveryWrapped: k.recoveryWrapped }]
                                  : []
                          )
                        : []
            };
        },
        async resetComplete(body) {
            account.sent.push(['reset', body]);
            if (account.wrap !== null) {
                if (!account.recovery || !body.kdfSalt || !body.sessionKey || !body.newRecovery) {
                    throw refusal('validation');
                }
                const proof =
                    account.recovery === 'legacy'
                        ? body.recoveryCode === account.legacyCode
                        : body.recoverySessionKey === account.recovery.sessionKey;
                if (!proof) throw refusal('auth_invalid');
                const recoverable = wrappedKeys().filter((k) => k.recoveryWrapped !== null);
                covers(recoverable, body.clientKeys ?? []);
                for (const sent of body.clientKeys ?? []) {
                    const key = account.keys.find((k) => k.kid === sent.kid)!;
                    key.wrapped = sent.wrapped;
                    key.recoveryWrapped = sent.recoveryWrapped;
                }
                // Une clé sans copie sous le code n'a plus rien qui l'ouvre.
                account.keys = account.keys.filter((k) => k.wrapped === null || k.recoveryWrapped !== null);
                account.wrap = { salt: body.kdfSalt, sessionKey: body.sessionKey };
                account.recovery = body.newRecovery;
                account.legacyCode = null;
                account.unlocked = false;
            }
            account.password = body.authKey.slice(authKeyOf('').length);
        }
    };
    return account;
}
