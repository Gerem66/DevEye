import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SERVER_ORIGIN, WHITEBOARD_REKEYED_EVENT, type SceneElement } from '../../contracts/domain';
import {
    KEY_RECHECK_MS,
    REKEY_LEASE_MS,
    Sessions,
    type BoardKeyState,
    type BoardRekey,
    type SaveResult,
    type SceneStore,
    type StoredScene
} from './sessions';

const el = (id: string, over: Partial<SceneElement> = {}): SceneElement => ({
    id,
    type: 'rectangle',
    version: 1,
    versionNonce: 10,
    isDeleted: false,
    index: 'a0',
    updated: 0,
    ...over
});

function harness(initial: StoredScene | null = { workspaceId: 1, version: 1, sealed: false, kid: null, elements: [] }) {
    let clock = 1_000_000;
    let stored = initial;
    let loads = 0;
    let overQuota = false;
    let followBroken = false;
    const revoked = new Set<string>();
    const saves: { baseVersion: number; elements: readonly SceneElement[] }[] = [];
    const rekeys: BoardRekey[] = [];
    const frames: { workspaceId: number; userIds: readonly number[]; event: string; payload: unknown }[] = [];
    const changed: number[] = [];
    const store: SceneStore = {
        async load() {
            loads++;
            await Promise.resolve();
            return stored && { ...stored, elements: [...stored.elements] };
        },
        async save({ baseVersion, elements }): Promise<SaveResult> {
            saves.push({ baseVersion, elements });
            if (stored === null) return { ok: false, reason: 'gone' };
            if (stored.version !== baseVersion) return { ok: false, reason: 'stale' };
            stored = { ...stored, version: baseVersion + 1, elements: [...elements] };
            return { ok: true, version: baseVersion + 1 };
        },
        async rekey({ baseVersion, elements, seal }): Promise<SaveResult> {
            if (stored === null) return { ok: false, reason: 'gone' };
            if (stored.version !== baseVersion) return { ok: false, reason: 'stale' };
            rekeys.push(seal);
            stored = { ...stored, version: baseVersion + 1, kid: seal.kid, elements: [...elements] };
            return { ok: true, version: baseVersion + 1 };
        },
        ownerOverQuota: () => Promise.resolve(overQuota)
    };
    const sessions = new Sessions({
        store,
        publishTo: (workspaceId, userIds, event, payload) => frames.push({ workspaceId, userIds, event, payload }),
        changed: (ws) => changed.push(ws),
        mayFollow: (_boardId, workspaceId, userId) => {
            if (followBroken) return Promise.reject(new Error('base indisponible'));
            return Promise.resolve(!revoked.has(`${workspaceId}:${userId}`));
        },
        logger: { info() {}, warn() {}, error() {}, debug() {} } as never,
        now: () => clock
    });
    /** `key` : par défaut, celle d'un tableau scellé tirée sous la clé d'étage 1, toujours la courante. */
    const join = (
        clientId: string,
        userId: number,
        workspaceId = 1,
        canWrite = true,
        key: BoardKeyState | null = stored?.sealed ? { kid: 1, stale: false } : null
    ) =>
        sessions.join({
            boardId: 7,
            home: 1,
            clientId,
            connId: null,
            userId,
            workspaceId,
            name: `u${userId}`,
            color: 'blue',
            canWrite,
            key
        });
    return {
        sessions,
        join,
        /** Ce compte perd le droit de suivre le tableau depuis cet espace. */
        revoke: (workspaceId: number, userId: number) => void revoked.add(`${workspaceId}:${userId}`),
        breakFollow: () => void (followBroken = true),
        frames,
        saves,
        rekeys,
        changed,
        get loads() {
            return loads;
        },
        get stored() {
            return stored;
        },
        setStored(next: StoredScene) {
            stored = next;
        },
        setOverQuota(v: boolean) {
            overQuota = v;
        },
        advance(ms: number) {
            clock += ms;
        }
    };
}

/** Ce qu'un tableau scellé garde d'un élément : son contenu, scellé par le navigateur. */
const envelope = (id: string, over: Partial<SceneElement> = {}): SceneElement => ({
    ...el(id, over),
    type: 'sealed',
    sealed: `I1.${'A'.repeat(40)}`
});

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('Sessions', () => {
    it('deux entrées simultanées ne lisent la base qu’une fois', async () => {
        const h = harness();
        await Promise.all([h.join(A, 1), h.join(B, 2)]);
        assert.equal(h.loads, 1);
        assert.equal(h.sessions.participants(7), 2);
    });

    it('numérote ce qui est accepté et le rediffuse à chaque salle, auteur compris', async () => {
        const h = harness();
        await h.join(A, 1, 1);
        await h.join(B, 2, 5);
        h.frames.length = 0;
        const res = h.sessions.push(7, A, 1, [el('x')]);
        assert.deepEqual(res, { seq: 1, accepted: 1, refused: null });
        const elementsFrames = h.frames.filter((f) => f.event === 'whiteboard.elements');
        assert.deepEqual(
            elementsFrames.map((f) => [f.workspaceId, f.userIds]),
            [
                [1, [1]],
                [5, [2]]
            ]
        );
        const again = h.sessions.push(7, B, 2, [el('x')]);
        assert.deepEqual(again, { seq: 1, accepted: 0, refused: null });
    });

    it('relaie une sélection sans écrire, et refuse un participant inconnu', async () => {
        const h = harness();
        await h.join(A, 1);
        await h.join(B, 2);
        h.frames.length = 0;
        h.sessions.presence(7, A, 1, { selectedIds: ['x'], laser: false });
        assert.equal(h.frames.filter((f) => f.event === 'whiteboard.presence').length, 1);
        assert.throws(() => h.sessions.push(7, A, 99, [el('x')]), { code: 'conflict' });
    });

    it('écrit au départ du dernier, après un silence, et à l’arrêt', async () => {
        const h = harness();
        await h.join(A, 1);
        h.sessions.push(7, A, 1, [el('x')]);
        await h.sessions.tick();
        assert.equal(h.saves.length, 0);
        h.advance(2_500);
        await h.sessions.tick();
        assert.equal(h.saves.length, 1);
        assert.equal(h.stored?.version, 2);

        h.sessions.push(7, A, 1, [el('y')]);
        await h.sessions.leave(7, A, 1);
        assert.equal(h.saves.length, 2);
        assert.deepEqual(
            h.stored?.elements.map((e) => e.id),
            ['x', 'y']
        );
        // Une fois par minute au plus, et toujours quand la séance se vide.
        assert.deepEqual(h.changed, [1, 1]);
    });

    it('une version écrite ailleurs se fusionne puis s’écrit par-dessus', async () => {
        const h = harness();
        await h.join(A, 1);
        h.sessions.push(7, A, 1, [el('mine')]);
        h.setStored({ workspaceId: 1, version: 5, sealed: false, kid: null, elements: [el('theirs')] });
        h.advance(3_000);
        await h.sessions.tick();
        h.advance(3_000);
        await h.sessions.tick();
        assert.equal(h.stored?.version, 6);
        assert.deepEqual(h.stored?.elements.map((e) => e.id).sort(), ['mine', 'theirs']);
    });

    it('au-delà de l’offre, seules les poussées qui n’agrandissent pas passent', async () => {
        const h = harness({
            workspaceId: 1,
            version: 1,
            sealed: false,
            kid: null,
            elements: [el('x', { width: 100 })]
        });
        h.setOverQuota(true);
        const joined = await h.join(A, 1);
        assert.equal(joined.overQuota, true);
        assert.equal(h.sessions.push(7, A, 1, [el('big', { text: 'x'.repeat(200) })]).refused, 'quota');
        assert.equal(h.sessions.push(7, A, 1, [el('x', { version: 2, isDeleted: true })]).accepted, 1);
    });

    it('stop écrit ce qui reste', async () => {
        const h = harness();
        await h.join(A, 1);
        h.sessions.push(7, A, 1, [el('x')]);
        await h.sessions.stop();
        assert.equal(h.stored?.version, 2);
    });

    it('un tableau supprimé ferme la séance et le dit aux participants', async () => {
        const h = harness();
        await h.join(A, 1);
        await h.sessions.close(7, 'removed', { discard: true });
        assert.equal(h.sessions.participants(7), 0);
        assert.equal(h.frames.at(-1)?.event, 'whiteboard.closed');
        assert.equal(h.saves.length, 0);
    });

    it('ferme la place de qui perd le droit de suivre, au plus cinq secondes après, et le dit à lui seul', async () => {
        const h = harness();
        await h.join(A, 1);
        await h.join(B, 2, 9);
        h.revoke(9, 2);
        h.advance(4_000);
        await h.sessions.tick();
        assert.equal(h.sessions.participants(7), 2);
        h.advance(2_000);
        await h.sessions.tick();
        assert.equal(h.sessions.participants(7), 1);
        const closed = h.frames.filter((f) => f.event === 'whiteboard.closed');
        assert.deepEqual(closed, [
            { workspaceId: 9, userIds: [2], event: 'whiteboard.closed', payload: { boardId: 7, reason: 'revoked' } }
        ]);
        assert.throws(() => h.sessions.push(7, B, 2, [el('x')]), { code: 'conflict' });
        assert.equal(h.sessions.push(7, A, 1, [el('x')]).accepted, 1);
    });

    it('relit sur demande le droit d’un pair venu d’un autre espace', async () => {
        const h = harness();
        await h.join(A, 1);
        await h.join(B, 2, 9);
        assert.equal(h.sessions.foreign(7, A), false);
        assert.equal(h.sessions.foreign(7, B), true);
        assert.equal(await h.sessions.recheck(7, B), true);
        h.revoke(9, 2);
        assert.equal(await h.sessions.recheck(7, B), false);
        assert.equal(h.sessions.participants(7), 1);
        assert.equal(h.sessions.foreign(7, B), false);
    });

    it('ne ferme aucune place quand le droit ne se lit pas', async () => {
        const h = harness();
        await h.join(A, 1);
        h.breakFollow();
        h.advance(6_000);
        await h.sessions.tick();
        assert.equal(h.sessions.participants(7), 1);
        assert.equal(
            h.frames.some((f) => f.event === 'whiteboard.closed'),
            false
        );
    });
});

describe('Sessions, tableau scellé', () => {
    const sealedBoard = (elements: SceneElement[] = []): StoredScene => ({
        workspaceId: 1,
        version: 1,
        sealed: true,
        kid: 1,
        elements
    });

    it('fusionne et rediffuse des enveloppes comme des éléments, sans rien y lire', async () => {
        const h = harness(sealedBoard([envelope('x')]));
        await h.join(A, 1);
        await h.join(B, 2);
        h.frames.length = 0;
        assert.equal(h.sessions.push(7, A, 1, [envelope('x')], 1).accepted, 0);
        assert.deepEqual(h.sessions.push(7, A, 1, [envelope('x', { version: 2 }), envelope('y')], 1), {
            seq: 1,
            accepted: 2,
            refused: null
        });
        assert.equal(h.sessions.push(7, B, 2, [envelope('x', { version: 2, versionNonce: 99 })], 1).accepted, 0);
        const sent = h.frames.filter((f) => f.event === 'whiteboard.elements');
        assert.equal(sent.length, 1);
        const { elements } = sent[0].payload as { elements: SceneElement[] };
        assert.deepEqual(
            elements.map((e) => [e.id, e.type, e.version]),
            [
                ['x', 'sealed', 2],
                ['y', 'sealed', 1]
            ]
        );
        await h.sessions.stop();
        assert.deepEqual(
            h.stored?.elements.map((e) => e.type),
            ['sealed', 'sealed']
        );
    });

    it('refuse du clair, en entier : rien n’est fusionné ni rediffusé', async () => {
        const h = harness(sealedBoard());
        await h.join(A, 1);
        h.frames.length = 0;
        assert.throws(() => h.sessions.push(7, A, 1, [envelope('ok'), el('clair')], 1), { code: 'validation' });
        assert.throws(() => h.sessions.push(7, A, 1, [envelope('x', { text: 'en clair' })], 1), {
            code: 'validation'
        });
        assert.equal(h.frames.length, 0);
        await h.sessions.stop();
        assert.equal(h.saves.length, 0);
    });

    it('un tableau ordinaire refuse une enveloppe', async () => {
        const h = harness();
        await h.join(A, 1);
        assert.throws(() => h.sessions.push(7, A, 1, [envelope('x')]), { code: 'validation' });
        assert.equal(h.sessions.push(7, A, 1, [el('x')]).accepted, 1);
    });
});

describe('Sessions, clé d’un tableau scellé', () => {
    const sealedBoard = (elements: SceneElement[] = []): StoredScene => ({
        workspaceId: 1,
        version: 1,
        sealed: true,
        kid: 1,
        elements
    });
    const STALE = { kid: 1, stale: true };
    const staleKey = { code: 'conflict', details: { staleBoardKey: true } };
    /** La même enveloppe sous une clé neuve : un autre sceau, et un autre pseudonyme pour une image. */
    const resealed = (e: SceneElement): SceneElement => ({
        ...e,
        sealed: `I1.${'B'.repeat(40)}`,
        ...(typeof e.fileId === 'string' ? { fileId: `${e.fileId}2` } : {})
    });
    const SEAL: BoardRekey = { key: 'S1.2.neuve', kid: 2, title: 'I1.titre', preview: null };
    const scene = [
        envelope('x'),
        envelope('img', { fileId: 'alias', index: 'a1' }),
        envelope('gone', { isDeleted: true })
    ];

    it('refuse une poussée qui ne dit pas le rang de la clé du tableau, ou en dit un autre', async () => {
        const h = harness(sealedBoard());
        await h.join(A, 1);
        assert.throws(() => h.sessions.push(7, A, 1, [envelope('x')]), staleKey);
        assert.throws(() => h.sessions.push(7, A, 1, [envelope('x')], 2), staleKey);
        assert.equal(h.sessions.push(7, A, 1, [envelope('x')], 1).accepted, 1);
    });

    it('ne reçoit plus rien sous une clé à renouveler, de personne', async () => {
        const h = harness(sealedBoard());
        await h.join(A, 1);
        assert.equal(h.sessions.push(7, A, 1, [envelope('x')], 1).accepted, 1);
        // Un second participant entre après le départ d'un membre : le serveur relit la clé à ce moment-là.
        await h.join(B, 2, 1, true, STALE);
        assert.throws(() => h.sessions.push(7, A, 1, [envelope('y')], 1), staleKey);
        assert.throws(() => h.sessions.push(7, B, 2, [envelope('y')], 1), staleKey);
        // Relue encore bonne (l'étage est revenu sous une clé que le serveur garde), elle sert de nouveau.
        h.sessions.keyed(7, { kid: 1, stale: false });
        assert.equal(h.sessions.push(7, B, 2, [envelope('y')], 1).accepted, 1);
    });

    it('demande à relire la clé de l’étage toutes les cinq secondes, une fois, et n’en croit que ce qui vaut pour sa clé', async () => {
        const h = harness(sealedBoard());
        await h.join(A, 1);
        assert.equal(h.sessions.keyDue(7), null);
        h.advance(KEY_RECHECK_MS);
        assert.equal(h.sessions.keyDue(7), 1);
        assert.equal(h.sessions.keyDue(7), null);

        // Une relecture partie avant qu'une clé neuve soit posée ne dit rien de celle-ci.
        h.sessions.keyChecked(7, 9, true);
        assert.equal(h.sessions.push(7, A, 1, [envelope('x')], 1).accepted, 1);
        h.sessions.keyChecked(7, 1, true);
        assert.throws(() => h.sessions.push(7, A, 1, [envelope('y')], 1), staleKey);
    });

    it('ne demande rien pour un tableau ordinaire', async () => {
        const h = harness();
        await h.join(A, 1);
        h.advance(KEY_RECHECK_MS);
        assert.equal(h.sessions.keyDue(7), null);
    });

    it('prend le tour, pose les mêmes éléments sous leur enveloppe neuve, et l’annonce', async () => {
        const h = harness(sealedBoard(scene));
        await h.join(A, 1, 1, true, STALE);
        await h.join(B, 2, 1, true, STALE);
        const turn = await h.sessions.rekeyBegin(7, A, 1);
        assert.ok('elements' in turn);
        assert.deepEqual(
            turn.elements.map((e) => e.id),
            ['x', 'gone', 'img']
        );
        const other = await h.sessions.rekeyBegin(7, B, 2);
        assert.deepEqual(other, { busy: 1_000_000 + REKEY_LEASE_MS });

        h.frames.length = 0;
        await h.sessions.rekey(7, A, 1, turn.elements.map(resealed), SEAL);
        assert.deepEqual(h.rekeys, [SEAL]);
        assert.equal(h.stored?.version, 2);
        assert.deepEqual(
            h.stored?.elements.map((e) => [e.id, e.sealed, e.fileId ?? null]),
            [
                ['x', `I1.${'B'.repeat(40)}`, null],
                ['gone', `I1.${'B'.repeat(40)}`, null],
                ['img', `I1.${'B'.repeat(40)}`, 'alias2']
            ]
        );
        assert.deepEqual(
            h.frames.filter((f) => f.event === 'whiteboard.rekeyed').map((f) => f.payload),
            [{ boardId: 7, by: A }]
        );
        assert.deepEqual(h.changed, [1]);

        // La séance tient la scène neuve : l'écriture suivante part d'elle, sous le rang neuf seulement.
        assert.throws(() => h.sessions.push(7, B, 2, [envelope('x', { version: 2 })], 1), staleKey);
        assert.equal(h.sessions.push(7, B, 2, [resealed(envelope('x', { version: 2 }))], 2).accepted, 1);
        await h.sessions.stop();
        assert.equal(h.stored?.version, 3);
        assert.equal(h.stored?.elements.find((e) => e.id === 'img')?.fileId, 'alias2');
    });

    it('écrit ce qui attendait avant de rendre la scène à resceller', async () => {
        const h = harness(sealedBoard());
        await h.join(A, 1);
        h.sessions.push(7, A, 1, [envelope('x')], 1);
        h.sessions.keyed(7, STALE);
        const turn = await h.sessions.rekeyBegin(7, A, 1);
        assert.equal(h.saves.length, 1);
        assert.ok('elements' in turn && turn.elements.length === 1);
    });

    it('refuse une scène rescellée qui n’est pas celle qu’il a rendue', async () => {
        const h = harness(sealedBoard(scene));
        await h.join(A, 1, 1, true, STALE);
        const turn = await h.sessions.rekeyBegin(7, A, 1);
        assert.ok('elements' in turn);
        const fresh = turn.elements.map(resealed);
        const conflict = { code: 'conflict' };
        const attempts: SceneElement[][] = [
            fresh.slice(1),
            [...fresh, resealed(envelope('de-trop'))],
            [...fresh.slice(1), fresh[1]],
            fresh.map((e) => (e.id === 'x' ? { ...e, version: 2 } : e)),
            fresh.map((e) => (e.id === 'x' ? { ...e, versionNonce: 11 } : e)),
            fresh.map((e) => (e.id === 'gone' ? { ...e, isDeleted: false } : e)),
            fresh.map((e) => (e.id === 'x' ? { ...e, index: 'zz' } : e)),
            fresh.map((e) => (e.id === 'x' ? { ...e, updated: 5 } : e)),
            fresh.map((e) => (e.id === 'x' ? { ...e, fileId: 'image-venue-de-nulle-part' } : e)),
            fresh.map(({ fileId: _dropped, ...e }) => e)
        ];
        for (const attempt of attempts) await assert.rejects(h.sessions.rekey(7, A, 1, attempt, SEAL), conflict);
        await assert.rejects(h.sessions.rekey(7, A, 1, [...fresh.slice(1), el('x')], SEAL), { code: 'validation' });
        assert.deepEqual(h.rekeys, []);
        assert.equal(h.stored?.version, 1);
        await h.sessions.rekey(7, A, 1, fresh, SEAL);
        assert.equal(h.stored?.version, 2);
    });

    it('rend le tour après une minute sans nouvelles, ou quand son siège part', async () => {
        const h = harness(sealedBoard(scene));
        await h.join(A, 1, 1, true, STALE);
        await h.join(B, 2, 1, true, STALE);
        const first = await h.sessions.rekeyBegin(7, A, 1);
        assert.ok('elements' in first);
        h.advance(REKEY_LEASE_MS - 1);
        assert.ok('busy' in (await h.sessions.rekeyBegin(7, B, 2)));
        // Une image envoyée prolonge le tour.
        h.sessions.rekeyTouch(7, A, 1);
        h.advance(REKEY_LEASE_MS - 1);
        assert.ok('busy' in (await h.sessions.rekeyBegin(7, B, 2)));
        h.advance(1);
        assert.ok('elements' in (await h.sessions.rekeyBegin(7, B, 2)));
        assert.throws(() => h.sessions.rekeyTouch(7, A, 1), { code: 'conflict' });
        await assert.rejects(h.sessions.rekey(7, A, 1, first.elements.map(resealed), SEAL), { code: 'conflict' });

        await h.sessions.leave(7, B, 2);
        assert.ok('elements' in (await h.sessions.rekeyBegin(7, A, 1)));
    });

    it('ne donne le tour ni à un lecteur, ni à qui n’est pas assis', async () => {
        const h = harness(sealedBoard(scene));
        await h.join(A, 1, 1, false, STALE);
        await assert.rejects(h.sessions.rekeyBegin(7, A, 1), { code: 'forbidden' });
        await assert.rejects(h.sessions.rekeyBegin(7, B, 2), { code: 'conflict' });
        await assert.rejects(h.sessions.rekeyBegin(7, A, 2), { code: 'conflict' });
    });

    it('lâche le tour quand la base a bougé sous lui : la clé neuve n’est pas posée', async () => {
        const h = harness(sealedBoard(scene));
        await h.join(A, 1, 1, true, STALE);
        const turn = await h.sessions.rekeyBegin(7, A, 1);
        assert.ok('elements' in turn);
        h.setStored({ ...sealedBoard([...scene, envelope('ailleurs', { index: 'a2' })]), version: 9 });
        await assert.rejects(h.sessions.rekey(7, A, 1, turn.elements.map(resealed), SEAL), { code: 'conflict' });
        assert.deepEqual(h.rekeys, []);
        assert.throws(() => h.sessions.rekeyTouch(7, A, 1), { code: 'conflict' });

        // Le tour suivant repart de ce que la base tient : il aboutit.
        const again = await h.sessions.rekeyBegin(7, A, 1);
        assert.ok('elements' in again);
        assert.deepEqual(
            again.elements.map((e) => e.id),
            ['x', 'gone', 'img', 'ailleurs']
        );
        await h.sessions.rekey(7, A, 1, again.elements.map(resealed), SEAL);
        assert.equal(h.stored?.version, 10);
        assert.equal(h.stored?.kid, 2);
    });

    it('une scène rescellée par un autre serveur remplace la sienne, que cette clé n’ouvre plus', async () => {
        const h = harness(sealedBoard([envelope('x')]));
        await h.join(A, 1);
        assert.equal(h.sessions.push(7, A, 1, [envelope('y', { index: 'a1' })], 1).accepted, 1);
        h.setStored({ workspaceId: 1, version: 5, sealed: true, kid: 2, elements: [resealed(envelope('x'))] });

        h.advance(3_000);
        await h.sessions.tick();
        // Rien de l'ancienne clé n'est récrit par-dessus, et chaque participant est rappelé.
        assert.deepEqual(h.stored?.elements, [resealed(envelope('x'))]);
        assert.deepEqual(h.frames.at(-1)?.payload, { boardId: 7, by: SERVER_ORIGIN });
        assert.equal(h.frames.at(-1)?.event, WHITEBOARD_REKEYED_EVENT);
        assert.throws(() => h.sessions.push(7, A, 1, [envelope('y', { index: 'a1' })], 1), staleKey);

        // Ce qu'il avait dessiné de plus repart sous la clé neuve, et s'écrit sur la scène rescellée.
        const joined = await h.join(A, 1, 1, true, { kid: 2, stale: false });
        assert.deepEqual(joined.elements, [resealed(envelope('x'))]);
        assert.equal(joined.kid, 2);
        assert.equal(h.sessions.push(7, A, 1, [resealed(envelope('y', { index: 'a1' }))], 2).accepted, 1);
        h.advance(3_000);
        await h.sessions.tick();
        assert.equal(h.stored?.version, 6);
        assert.deepEqual(
            h.stored?.elements.map((e) => [e.id, e.sealed]),
            [
                ['x', `I1.${'B'.repeat(40)}`],
                ['y', `I1.${'B'.repeat(40)}`]
            ]
        );
    });

    it('une entrée qui a lu une ligne plus récente que la séance la fait relire la base', async () => {
        const h = harness(sealedBoard([envelope('x')]));
        await h.join(A, 1);
        h.setStored({ workspaceId: 1, version: 5, sealed: true, kid: 2, elements: [resealed(envelope('x'))] });
        const joined = await h.join(B, 2, 1, true, { kid: 2, stale: false });
        assert.equal(joined.kid, 2);
        assert.deepEqual(joined.elements, [resealed(envelope('x'))]);
        assert.equal(h.sessions.push(7, B, 2, [resealed(envelope('y', { index: 'a1' }))], 2).accepted, 1);
    });

    it('une entrée qui a lu la ligne juste avant le renouvellement apprend le rang de la scène rendue', async () => {
        const h = harness(sealedBoard(scene));
        await h.join(A, 1, 1, true, STALE);
        const turn = await h.sessions.rekeyBegin(7, A, 1);
        assert.ok('elements' in turn);
        await h.sessions.rekey(7, A, 1, turn.elements.map(resealed), SEAL);

        const late = await h.join(B, 2, 1, true, STALE);
        assert.equal(late.kid, 2);
        assert.deepEqual(late.elements, turn.elements.map(resealed));
        // La clé neuve vaut toujours : cette entrée ne l'a pas remise à renouveler.
        assert.equal(h.sessions.push(7, A, 1, [resealed(envelope('y', { index: 'a3' }))], 2).accepted, 1);
    });
});
