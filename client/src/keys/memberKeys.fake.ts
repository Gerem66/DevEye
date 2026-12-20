import type { CommandOutput } from '@deveye/types';
import { sealedKid, toBase64Url, type AesKey, type CryptoProvider, type X25519KeyPair } from '@deveye/types/crypto';

import { refusal } from './account.fake';
import type { MemberKeyConnection } from './memberKeys';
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
    sealed: { kid: number; copies: Map<number, Copy> } | null;
    cells: FakeCell[];
    /** Chaque commande reçue, avec son auteur. */
    sent: [number, string][];
    /** Ajoute un membre ; `pair: false` pour un compte sans chiffrement par mot de passe. */
    join(userId: number, access: Member['access'], pair?: boolean): Promise<void>;
    member(userId: number): Member;
    /** La socket d'un membre. */
    conn(userId: number): MemberKeyConnection;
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

    const space: FakeSpace = {
        workspaceId: 9,
        feature,
        escrow: { current: 1, keys: new Map<number, AesKey>([[1, escrowKey]]) },
        sealed: null,
        cells: [],
        sent: [],
        async join(userId, access, pair = true) {
            members.set(userId, { access, pair: pair ? await provider.x25519KeyPair() : null, locked: false });
        },
        member,
        conn: (userId) => ({ send: (command, input) => answer(userId, command, input as never) as never }),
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
                retiring: [],
                draining: false
            };
        }
    };

    const current = (): number => space.sealed?.kid ?? space.escrow.current;
    const stale = (): FakeCell[] =>
        space.cells.filter((c) => c.legacy !== null || sealedKid(c.sealed ?? '') !== current());
    const waiting = (): { userId: number; publicKey: string }[] =>
        [...members].flatMap(([userId, m]) => {
            const publicKey = publicKeyOf(userId);
            return m.access && publicKey && !space.sealed?.copies.has(userId) ? [{ userId, publicKey }] : [];
        });

    /** Le détenteur qui écrit, sinon le refus du serveur. */
    function holder(userId: number, writes: boolean): { kid: number; copies: Map<number, Copy> } {
        const m = member(userId);
        if (!m.access || (writes && m.access !== 'write')) throw refusal('forbidden');
        if (!space.sealed) throw refusal('conflict');
        if (!space.sealed.copies.has(userId)) throw refusal('forbidden');
        return space.sealed;
    }

    async function answer(userId: number, command: string, input: Record<string, unknown>): Promise<unknown> {
        space.sent.push([userId, command]);
        const m = member(userId);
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
                                  copies: mine ? [{ kid: space.sealed.kid, state: 'current', ...mine }] : [],
                                  holders: [...space.sealed.copies.keys()],
                                  since: mine ? null : 1_700_000_000,
                                  stale: stale().length
                              }
                          ]
                        : []
            };
            return out;
        }
        if (command === 'memberKeys.enable') {
            const senderKey = publicKeyOf(userId);
            if (m.access !== 'write') throw refusal('forbidden');
            if (!senderKey || space.sealed || input.kid !== space.escrow.current + 1) throw refusal('conflict');
            if (m.locked) throw refusal('locked');
            space.sealed = {
                kid: input.kid as number,
                copies: new Map([[userId, { sealed: input.sealed as string, senderKey, sealedBy: userId }]])
            };
            return { kid: input.kid };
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
                        : []
            };
            return out;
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
            holder(userId, true);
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
            const sealed = holder(userId, true);
            let written = 0;
            for (const sent of input.cells as { ref: string; sealed: string }[]) {
                const cell = space.cells.find((c) => c.ref === sent.ref);
                if (!cell || sealedKid(sent.sealed) !== sealed.kid) throw refusal('conflict');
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
