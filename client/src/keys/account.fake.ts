import type {
    AccountIdentity,
    ChangePasswordRequest,
    ClientKey,
    PasswordProof,
    PasswordResetCompleteRequest,
    PasswordResetVerifyResponse,
    SecrecyKdf,
    SecrecyStatus
} from '@deveye/types';
import { ARGON2_STANDARD, sealedKid, toBase64Url, utf8, type Argon2id } from '@deveye/types/crypto';

import { deviceKeysOf, type DeriveKeys } from '@/crypto/deviceKeys';
import { cryptoProvider } from '@/crypto/provider';
import { withPasswordProof } from '@/auth/proof';
import type { AccountProofs } from './account';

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

const TICKET = 'ticket-de-papier';

/** La clé de connexion d'un mot de passe, pour ce compte de papier : il sait la relire. */
export const authKeyOf = (password: string): string => `cle-de:${password}`;

/** La vraie preuve, sa dérivation remplacée : la clé d'abord, le mot de passe si le compte le demande. */
export const proofs: AccountProofs = {
    prove: (password, send) =>
        withPasswordProof(password, send, {
            params: async () => ({ kdf: { salt: 'sel-de-l-instance', ...COSTS }, passwordFallback: false }),
            derive: async (secret) => authKeyOf(secret)
        }),
    authKeyFor: async (password) => authKeyOf(password)
};

interface StoredIdentity {
    publicKey: string;
    wrapped: string;
    recoveryWrapped: string | null;
}

interface StoredKey {
    kid: number;
    state: 'current' | 'retiring';
    wrapped: string | null;
    held: string | null;
    recoveryWrapped: string | null;
}

/** Une cellule de l'espace personnel : restée sous un étage du serveur (`legacy`, ce qu'il en lit), ou scellée. */
export interface FakeCell {
    ref: string;
    feature: string;
    label: string;
    legacy: string | null;
    sealed: string | null;
}

/** Un secret tel que le serveur le connaît : `legacy`, ou le sel et la clé de session qui en sort. */
type Stored = 'legacy' | { salt: string; sessionKey: string };

export interface FakeAccount {
    readonly userId: number;
    password: string;
    /** `password` : un compte d'avant, que seule sa preuve en clair fait passer à la clé. */
    authScheme: 'key' | 'password';
    /** `null` : sans chiffrement par mot de passe. */
    wrap: Stored | null;
    recovery: Stored | null;
    /** Le code qu'un `legacy` attend en clair. */
    legacyCode: string | null;
    reAuthInterval: number | null;
    unlocked: boolean;
    keys: StoredKey[];
    /** Les rangs des clés perdues avec un mot de passe oublié. */
    lost: number[];
    /** La paire de clés du compte, `null` sans chiffrement par mot de passe ou pour un compte chiffré avant elle. */
    identity: StoredIdentity | null;
    cells: FakeCell[];
    /** Ce que la socket a reçu, dans l'ordre. */
    sent: [string, unknown][];
    /** Le prochain envoi de cette commande est refusé ainsi, une fois. */
    refuseNext: Map<string, string>;
    send(command: string, input: unknown): Promise<unknown>;
    changePassword(body: ChangePasswordRequest): Promise<void>;
    resetOpen(): PasswordResetVerifyResponse;
    resetComplete(body: Omit<PasswordResetCompleteRequest, 'token'>): Promise<void>;
}

export function fakeAccount(userId = 7, password = 'correct horse battery staple'): FakeAccount {
    const nextKid = (): number => Math.max(0, ...account.keys.map((k) => k.kid), ...account.lost) + 1;
    const wrappedKeys = (): StoredKey[] => account.keys.filter((k) => k.wrapped !== null);
    const covers = (expected: StoredKey[], sent: { kid: number }[]): void => {
        const kids = new Set(sent.map((k) => k.kid));
        if (kids.size !== sent.length || kids.size !== expected.length || !expected.every((k) => kids.has(k.kid))) {
            throw refusal('conflict');
        }
    };
    /** Le geste porte la paire de clés si le compte en a une à couvrir, et seulement alors. */
    const coversIdentity = (expected: boolean, sent: unknown): void => {
        if (expected !== (sent !== undefined)) throw refusal('conflict');
    };
    const myIdentity = (): AccountIdentity | null =>
        account.identity && {
            publicKey: account.identity.publicKey,
            wrapped: account.identity.wrapped,
            recoveryCopy: account.identity.recoveryWrapped !== null
        };
    const stored = async (secret: string, salt: string): Promise<Stored> => ({
        salt,
        sessionKey: (await derive(secret, kdfOf(salt))).sessionKey
    });
    const proven = (sessionKey: string): void => {
        if (account.wrap === 'legacy') throw refusal('conflict');
        if (!account.wrap || account.wrap.sessionKey !== sessionKey) throw refusal('auth_invalid');
    };
    /** La preuve du mot de passe du compte, refusée comme le serveur : la mauvaise forme d'abord, sans rien compter. */
    const accountProven = (proof: PasswordProof): void => {
        if ('authKey' in proof !== (account.authScheme === 'key')) {
            throw Object.assign(refusal('conflict'), { details: { authScheme: account.authScheme } });
        }
        const right =
            'authKey' in proof ? proof.authKey === authKeyOf(account.password) : proof.password === account.password;
        if (!right) throw refusal('auth_invalid');
        account.authScheme = 'key';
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
    const mine = (): { userId: number; keys: ClientKey[]; lost: number[] } => {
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
            })),
            lost: [...account.lost]
        };
    };
    const currentKid = (): number | null => account.keys.find((k) => k.state === 'current')?.kid ?? null;
    /** Scellée sous une clé du compte qui n'est plus la courante. */
    const stale = (cell: FakeCell): boolean => {
        const kid = cell.sealed === null ? null : sealedKid(cell.sealed);
        return cell.legacy === null && kid !== null && kid !== currentKid() && account.keys.some((k) => k.kid === kid);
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
        'secrecy.enable': (input: {
            proof: PasswordProof;
            kdfSalt: string;
            sessionKey: string;
            clientKey: { kid: number; wrapped: string; recoveryWrapped?: string };
            identity: { publicKey: string; wrapped: string; recoveryWrapped?: string };
            recovery?: { salt: string; sessionKey: string };
        }) => {
            accountProven(input.proof);
            if (account.wrap !== null) throw refusal('conflict');
            if (
                Boolean(input.recovery) !== Boolean(input.clientKey.recoveryWrapped) ||
                Boolean(input.recovery) !== Boolean(input.identity.recoveryWrapped)
            ) {
                throw refusal('validation');
            }
            add(input.clientKey);
            account.identity = { ...input.identity, recoveryWrapped: input.identity.recoveryWrapped ?? null };
            account.wrap = { salt: input.kdfSalt, sessionKey: input.sessionKey };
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
            account.identity = null;
            return { status: status() };
        },
        'secrecy.regenerateRecovery': (input: {
            sessionKey: string;
            recovery: { salt: string; sessionKey: string };
            clientKeys: { kid: number; recoveryWrapped: string }[];
            identity?: { recoveryWrapped: string };
        }) => {
            if (account.wrap === null) throw refusal('conflict');
            proven(input.sessionKey);
            covers(wrappedKeys(), input.clientKeys);
            coversIdentity(account.identity !== null, input.identity);
            for (const sent of input.clientKeys) {
                account.keys.find((k) => k.kid === sent.kid)!.recoveryWrapped = sent.recoveryWrapped;
            }
            if (account.identity && input.identity) account.identity.recoveryWrapped = input.identity.recoveryWrapped;
            account.recovery = input.recovery;
            account.legacyCode = null;
            return { status: status() };
        },
        'clientKeys.mine': () => mine(),
        'identity.mine': () => ({ userId, identity: myIdentity(), pins: { sealed: null, revision: 0 } }),
        'identity.replace': (input: { publicKey: string; wrapped: string; recoveryWrapped?: string }) => {
            if (account.wrap === null || !account.identity) throw refusal('conflict');
            if (!account.unlocked) throw refusal('locked');
            account.identity = { ...input, recoveryWrapped: input.recoveryWrapped ?? null };
            return { identity: myIdentity() };
        },
        'identity.create': (input: { publicKey: string; wrapped: string; recoveryWrapped?: string }) => {
            if (account.wrap === null || account.identity) throw refusal('conflict');
            if (!account.unlocked) throw refusal('locked');
            account.identity = { ...input, recoveryWrapped: input.recoveryWrapped ?? null };
            return { identity: myIdentity() };
        },
        'clientKeys.pending': () => ({
            legacy: account.cells.filter((c) => c.legacy !== null).length,
            stale: account.cells.filter(stale).length
        }),
        'clientKeys.stale': () => {
            if (account.wrap !== null && !account.unlocked) throw refusal('locked');
            return {
                ticket: TICKET,
                next: null,
                cells: account.cells
                    .filter((c) => c.legacy !== null || stale(c))
                    .map((c) => ({
                        ref: c.ref,
                        feature: c.feature,
                        label: c.label,
                        plain: c.legacy,
                        sealed: c.legacy === null ? c.sealed : null
                    }))
            };
        },
        'clientKeys.reseal': (input: { ticket: string; cells: { ref: string; sealed: string }[] }) => {
            if (input.ticket !== TICKET) throw refusal('conflict');
            let written = 0;
            for (const sent of input.cells) {
                const cell = account.cells.find((c) => c.ref === sent.ref);
                if (!cell) throw refusal('forbidden');
                if (sealedKid(sent.sealed) !== currentKid()) throw refusal('conflict');
                cell.sealed = sent.sealed;
                cell.legacy = null;
                written += 1;
            }
            return { written };
        },
        'clientKeys.drop': (input: { kid: number }) => {
            const key = account.keys.find((k) => k.kid === input.kid);
            if (!key) return { keys: mine().keys };
            const used = account.cells.some((c) => c.sealed !== null && sealedKid(c.sealed) === input.kid);
            if (key.state !== 'retiring' || used) throw refusal('conflict');
            account.keys = account.keys.filter((k) => k !== key);
            return { keys: mine().keys };
        },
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
        authScheme: 'key',
        wrap: null,
        recovery: null,
        legacyCode: null,
        reAuthInterval: null,
        unlocked: false,
        keys: [],
        lost: [],
        identity: null,
        cells: [],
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
            accountProven(body.current);
            if (body.newAuthKey === authKeyOf(account.password)) throw refusal('validation');
            if (account.wrap !== null) {
                if (!body.sessionKey || !body.kdfSalt || !body.newSessionKey || !body.clientKeys) {
                    throw refusal('validation');
                }
                proven(body.sessionKey);
                covers(wrappedKeys(), body.clientKeys);
                coversIdentity(account.identity !== null, body.identity);
                for (const sent of body.clientKeys) {
                    account.keys.find((k) => k.kid === sent.kid)!.wrapped = sent.wrapped;
                }
                if (account.identity && body.identity) account.identity.wrapped = body.identity.wrapped;
                account.wrap = { salt: body.kdfSalt, sessionKey: body.newSessionKey };
            }
            account.password = body.newAuthKey.slice(authKeyOf('').length);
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
                        : [],
                identity:
                    recovery?.scheme === 'session' && account.identity?.recoveryWrapped
                        ? { recoveryWrapped: account.identity.recoveryWrapped }
                        : null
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
                coversIdentity(Boolean(account.identity?.recoveryWrapped), body.identity);
                for (const sent of body.clientKeys ?? []) {
                    const key = account.keys.find((k) => k.kid === sent.kid)!;
                    key.wrapped = sent.wrapped;
                    key.recoveryWrapped = sent.recoveryWrapped;
                }
                // Une clé sans copie sous le code n'a plus rien qui l'ouvre, la paire de clés non plus.
                account.keys = account.keys.filter((k) => k.wrapped === null || k.recoveryWrapped !== null);
                account.identity = account.identity && body.identity ? { ...account.identity, ...body.identity } : null;
                account.wrap = { salt: body.kdfSalt, sessionKey: body.sessionKey };
                account.recovery = body.newRecovery;
                account.legacyCode = null;
                account.unlocked = false;
            }
            account.password = body.authKey.slice(authKeyOf('').length);
            account.authScheme = 'key';
        }
    };
    return account;
}
