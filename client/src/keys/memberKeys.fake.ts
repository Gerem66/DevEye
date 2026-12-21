import type { CommandOutput } from '@deveye/types';
import { sealedKid, toBase64Url, type AesKey, type CryptoProvider, type X25519KeyPair } from '@deveye/types/crypto';

import { refusal } from './account.fake';
import type { MemberKeyConnection } from './memberKeys';
import type { PinsConnection } from './pins';
import type { Keyring, WorkspaceKeyring } from './ring';

/**
 * Un espace partagé de papier pour les tests des clés que ses membres se
 * transmettent : il range les exemplaires qu'on lui remet et refuse comme le
 * serveur. Il n'en ouvre aucun.
 */

interface Member {
    /** Le rôle du membre ouvre la fonctionnalité, en lecture ou en écriture ; `null` : il n'y a pas droit. */
    access: 'read' | 'write' | null;
    pair: X25519KeyPair | null;
    /** Le serveur tient la session de ce membre pour verrouillée. */
    locked: boolean;
}

interface Copy {
    sealed: string;
    senderKey: string;
    sealedBy: number;
}

export interface FakeCell {
    ref: string;
    label: string;
    /** Le texte resté sous un étage du serveur, qu'il ouvre une dernière fois. */
    legacy: string | null;
    sealed: string | null;
}

export interface FakeSpace {
    workspaceId: number;
    feature: string;
    /** La clé que le serveur garde pour l'espace, au rang 1. */
    escrow: WorkspaceKeyring;
    sealed: {
        kid: number;
        copies: Map<number, Copy>;
        /** Les clés d'avant, par leur rang, tant qu'il reste des cellules dessous. */
        retiring: Map<number, Map<number, Copy>>;
        /** Depuis quand la clé est à renouveler, en secondes. */
        renewalDue: number | null;
        /** Le coffre repasse sous la clé de l'espace : celle des membres ne fait plus que relire. */
        unsealing: boolean;
    } | null;
    /** Ce que chaque compte retient des clés des autres, tel que son appareil l'a scellé. */
    pins: Map<number, { sealed: string; revision: number }>;
    /** Le membre dont l'appareil travaille sur la clé, et jusqu'à quand. */
    lease: { userId: number; until: number } | null;
    cells: FakeCell[];
    /** Chaque commande reçue, avec son auteur. */
    sent: [number, string][];
    /** Ajoute un membre ; `pair: false` pour un compte sans chiffrement par mot de passe. */
    join(userId: number, access: Member['access'], pair?: boolean): Promise<void>;
    /** Retire à un membre le droit d'ouvrir la fonctionnalité : la clé qu'il détenait est à renouveler. */
    leave(userId: number): void;
    /** Le compte a perdu son mot de passe : une paire neuve, et plus rien de ce qui était scellé pour l'ancienne. */
    rekey(userId: number): Promise<void>;
    member(userId: number): Member;
    /** La socket d'un membre. */
    conn(userId: number): MemberKeyConnection & PinsConnection;
    /** Le trousseau d'un membre dont l'onglet a ouvert la paire de clés. */
    ring(userId: number): Keyring;
}

export async function fakeSpace(provider: CryptoProvider, feature = 'password'): Promise<FakeSpace> {
    const members = new Map<number, Member>();
    const escrowKey = await provider.importAesKey(provider.randomBytes(32));
    const accountKey = await provider.importAesKey(provider.randomBytes(32));
    const publicKeyOf = (userId: number): string | null => {
        const pair = members.get(userId)?.pair;
        return pair ? toBase64Url(pair.publicKey) : null;
    };
    const member = (userId: number): Member => {
        const found = members.get(userId);
        if (!found) throw refusal('forbidden');
        return found;
    };

    const lost = new Set<number>();
    const space: FakeSpace = {
        workspaceId: 9,
        feature,
        escrow: { current: 1, keys: new Map<number, AesKey>([[1, escrowKey]]), lost },
        sealed: null,
        pins: new Map(),
        lease: null,
        cells: [],
        sent: [],
        async join(userId, access, pair = true) {
            members.set(userId, { access, pair: pair ? await provider.x25519KeyPair() : null, locked: false });
        },
        leave(userId) {
            member(userId).access = null;
            if (!space.sealed?.copies.has(userId)) return;
            space.sealed.renewalDue ??= 1_700_000_100;
            // Le dernier détenteur garde son exemplaire : sans lui, plus rien n'ouvrirait le coffre.
            if (holders().length === 0) return;
            space.sealed.copies.delete(userId);
            for (const copies of space.sealed.retiring.values()) copies.delete(userId);
        },
        async rekey(userId) {
            member(userId).pair = await provider.x25519KeyPair();
            space.pins.delete(userId);
            space.sealed?.copies.delete(userId);
            for (const copies of space.sealed?.retiring.values() ?? []) copies.delete(userId);
        },
        member,
        conn: (userId) =>
            ({
                send: (command: string, input: unknown) => answer(userId, command, input as Record<string, unknown>)
            }) as MemberKeyConnection & PinsConnection,
        ring(userId) {
            const pair = member(userId).pair;
            return {
                userId,
                current: 1,
                keys: new Map([[1, accountKey]]),
                held: false,
                uncovered: false,
                identity: pair && {
                    publicKey: toBase64Url(pair.publicKey),
                    fingerprint: 'AAAA-AAAA-AAAA-AAAA-AAAA',
                    // Une copie à chaque ouverture : l'appelant efface la moitié privée.
                    open: async () => ({ publicKey: pair.publicKey.slice(), privateKey: pair.privateKey.slice() })
                },
                identityUnreadable: false,
                lost: new Set(),
                retiring: [],
                draining: false
            };
        }
    };

    /** Ceux qui tiennent la clé courante et ont encore le droit d'ouvrir le coffre. */
    const holders = (): number[] =>
        [...(space.sealed?.copies.keys() ?? [])].filter((userId) => members.get(userId)?.access);
    const current = (): number => (space.sealed && !space.sealed.unsealing ? space.sealed.kid : space.escrow.current);
    const nextKid = (): number =>
        Math.max(space.escrow.current, space.sealed?.kid ?? 0, ...(space.sealed?.retiring.keys() ?? []), ...lost) + 1;
    const stale = (): FakeCell[] =>
        space.cells.filter((c) => c.legacy !== null || sealedKid(c.sealed ?? '') !== current());
    const under = (kid: number): number =>
        space.cells.filter((c) => c.legacy === null && sealedKid(c.sealed ?? '') === kid).length;
    const canRenew = (userId: number): boolean =>
        members.get(userId)?.access === 'write' && space.sealed?.copies.has(userId) === true;
    /** Ceux qui ouvrent le coffre et ont une paire de clés, servis ou non. */
    const keyed = (): { userId: number; publicKey: string }[] =>
        [...members].flatMap(([userId, m]) => {
            const publicKey = publicKeyOf(userId);
            return m.access && publicKey ? [{ userId, publicKey }] : [];
        });
    const waiting = (): { userId: number; publicKey: string }[] =>
        keyed().filter((m) => !space.sealed?.copies.has(m.userId));

    /** Le détenteur qui écrit, sinon le refus du serveur. */
    function holder(userId: number, writes: boolean): NonNullable<FakeSpace['sealed']> {
        const m = member(userId);
        if (!m.access || (writes && m.access !== 'write')) throw refusal('forbidden');
        if (!space.sealed) throw refusal('conflict');
        if (!space.sealed.copies.has(userId)) throw refusal('forbidden');
        return space.sealed;
    }

    /** Le détenteur qui écrit et tient le bail sur la clé, sinon le refus du serveur. */
    function leased(userId: number): NonNullable<FakeSpace['sealed']> {
        const sealed = holder(userId, true);
        if (space.lease?.userId !== userId) throw refusal('conflict');
        return sealed;
    }

    async function answer(userId: number, command: string, input: Record<string, unknown>): Promise<unknown> {
        space.sent.push([userId, command]);
        const m = member(userId);
        if (command === 'identity.mine') {
            const out: CommandOutput<'identity.mine'> = {
                userId,
                identity: null,
                pins: space.pins.get(userId) ?? { sealed: null, revision: 0 }
            };
            return out;
        }
        if (command === 'identity.pinsSet') {
            if (m.locked) throw refusal('locked');
            if (!m.pair || (space.pins.get(userId)?.revision ?? 0) !== input.revision) throw refusal('conflict');
            const revision = (input.revision as number) + 1;
            space.pins.set(userId, { sealed: input.sealed as string, revision });
            return { revision };
        }
        if (command === 'memberKeys.mine') {
            const mine = space.sealed?.copies.get(userId);
            const out: CommandOutput<'memberKeys.mine'> = {
                userId,
                identity: m.pair !== null,
                features:
                    space.sealed && m.access
                        ? [
                              {
                                  feature,
                                  current: space.sealed.kid,
                                  copies: [
                                      ...[...space.sealed.retiring].flatMap(([kid, copies]) => {
                                          const old = copies.get(userId);
                                          return old ? [{ kid, state: 'retiring' as const, ...old }] : [];
                                      }),
                                      ...(mine
                                          ? [
                                                {
                                                    kid: space.sealed.kid,
                                                    state: space.sealed.unsealing
                                                        ? ('retiring' as const)
                                                        : ('current' as const),
                                                    ...mine
                                                }
                                            ]
                                          : [])
                                  ],
                                  holders: holders(),
                                  since: mine ? null : 1_700_000_000,
                                  stale: stale().length,
                                  escrowed: space.cells.filter(
                                      (c) => c.legacy !== null || space.escrow.keys.has(sealedKid(c.sealed ?? '') ?? 0)
                                  ).length,
                                  renewalDue: space.sealed.renewalDue,
                                  renewing: space.lease,
                                  canRenew: canRenew(userId),
                                  unsealing: space.sealed.unsealing
                              }
                          ]
                        : []
            };
            return out;
        }
        if (command === 'memberKeys.enable') {
            const senderKey = publicKeyOf(userId);
            if (m.access !== 'write') throw refusal('forbidden');
            if (!senderKey || space.sealed || input.kid !== nextKid()) throw refusal('conflict');
            if (m.locked) throw refusal('locked');
            space.sealed = {
                kid: input.kid as number,
                copies: new Map([[userId, { sealed: input.sealed as string, senderKey, sealedBy: userId }]]),
                retiring: new Map(),
                renewalDue: null,
                unsealing: false
            };
            return { kid: input.kid };
        }
        if (command === 'memberKeys.disable') {
            if (m.locked) throw refusal('locked');
            const sealed = holder(userId, true);
            if (sealed.unsealing) throw refusal('conflict');
            sealed.unsealing = true;
            space.lease = null;
            return { unsealing: 1_700_000_300 };
        }
        if (command === 'memberKeys.forget') {
            if (m.access !== 'write') throw refusal('forbidden');
            if (!space.sealed || holders().length > 0) throw refusal('conflict');
            const kids = [space.sealed.kid, ...space.sealed.retiring.keys()];
            for (const kid of kids) lost.add(kid);
            space.sealed = null;
            space.lease = null;
            return { lost: kids.reduce((n, kid) => n + under(kid), 0) };
        }
        if (command === 'memberKeys.pending') {
            const mine = space.sealed?.copies.get(userId);
            const out: CommandOutput<'memberKeys.pending'> = {
                userId,
                pending:
                    space.sealed && mine && waiting().length > 0
                        ? [
                              {
                                  workspaceId: space.workspaceId,
                                  feature,
                                  kid: space.sealed.kid,
                                  copy: { sealed: mine.sealed, senderKey: mine.senderKey },
                                  waiting: waiting()
                              }
                          ]
                        : [],
                renewals:
                    space.sealed &&
                    canRenew(userId) &&
                    (space.sealed.unsealing ||
                        space.sealed.renewalDue !== null ||
                        stale().length > 0 ||
                        space.sealed.retiring.size > 0)
                        ? [
                              {
                                  workspaceId: space.workspaceId,
                                  feature,
                                  stale: stale().length,
                                  renewalDue: space.sealed.renewalDue,
                                  renewing: space.lease
                              }
                          ]
                        : [],
                members: space.sealed && mine ? keyed().filter((other) => other.userId !== userId) : []
            };
            return out;
        }
        if (command === 'memberKeys.rotateBegin') {
            if (m.access !== 'write') throw refusal('forbidden');
            if (m.locked) throw refusal('locked');
            const sealed = holder(userId, true);
            if (space.lease && space.lease.userId !== userId) return { step: 'busy', lease: space.lease };
            const due = !sealed.unsealing && sealed.renewalDue !== null;
            if (!due && !sealed.unsealing && sealed.retiring.size === 0 && stale().length === 0) {
                space.lease = null;
                return { step: 'idle' };
            }
            space.lease = { userId, until: 1_700_000_400 };
            if (!due) return { step: 'cells', lease: space.lease };
            return {
                step: 'key',
                kid: nextKid(),
                recipients: [...members].flatMap(([id, other]) => {
                    const publicKey = publicKeyOf(id);
                    return id !== userId && other.access && publicKey ? [{ userId: id, publicKey }] : [];
                }),
                lease: space.lease
            };
        }
        if (command === 'memberKeys.rotatePut') {
            if (m.locked) throw refusal('locked');
            const sealed = leased(userId);
            const senderKey = publicKeyOf(userId);
            const copies = input.copies as { userId: number; sealed: string }[];
            if (sealed.unsealing || input.kid !== nextKid() || !senderKey) throw refusal('conflict');
            if (!copies.some((copy) => copy.userId === userId)) throw refusal('validation');
            sealed.retiring.set(sealed.kid, sealed.copies);
            sealed.kid = input.kid as number;
            sealed.copies = new Map(
                copies.flatMap((copy) =>
                    members.get(copy.userId)?.access && publicKeyOf(copy.userId)
                        ? [[copy.userId, { sealed: copy.sealed, senderKey, sealedBy: userId }]]
                        : []
                )
            );
            sealed.renewalDue = null;
            return { kid: sealed.kid, holders: sealed.copies.size };
        }
        if (command === 'memberKeys.rotateFinish') {
            const sealed = leased(userId);
            for (const kid of [...sealed.retiring.keys()]) if (under(kid) === 0) sealed.retiring.delete(kid);
            space.lease = null;
            if (sealed.unsealing) {
                if (sealed.retiring.size > 0 || under(sealed.kid) > 0) return { done: false, stale: stale().length };
                space.sealed = null;
                return { done: stale().length === 0, stale: stale().length };
            }
            return { done: stale().length === 0 && sealed.retiring.size === 0, stale: stale().length };
        }
        if (command === 'memberKeys.grant') {
            if (m.locked) throw refusal('locked');
            const sealed = holder(userId, false);
            const senderKey = publicKeyOf(userId);
            if (input.kid !== sealed.kid || !senderKey) throw refusal('conflict');
            const allowed = new Set(waiting().map((w) => w.userId));
            let granted = 0;
            for (const copy of input.copies as { userId: number; sealed: string }[]) {
                if (!allowed.has(copy.userId)) continue;
                sealed.copies.set(copy.userId, { sealed: copy.sealed, senderKey, sealedBy: userId });
                granted += 1;
            }
            return { granted };
        }
        if (command === 'memberKeys.stale') {
            if (m.access !== 'write') throw refusal('forbidden');
            if (m.locked) throw refusal('locked');
            leased(userId);
            const out: CommandOutput<'memberKeys.stale'> = {
                ticket: 'ticket-de-papier',
                cells: stale().map((c) => ({
                    ref: c.ref,
                    feature,
                    label: c.label,
                    plain: c.legacy,
                    sealed: c.legacy === null ? c.sealed : null
                })),
                next: null
            };
            return out;
        }
        if (command === 'memberKeys.reseal') {
            leased(userId);
            let written = 0;
            for (const sent of input.cells as { ref: string; sealed: string }[]) {
                const cell = space.cells.find((c) => c.ref === sent.ref);
                if (!cell || sealedKid(sent.sealed) !== current()) throw refusal('conflict');
                cell.legacy = null;
                cell.sealed = sent.sealed;
                written += 1;
            }
            return { written };
        }
        throw new Error(`commande inattendue : ${command}`);
    }

    return space;
}
