import { defaultUserColor } from '@deveye/types';
import { sealedKid } from '@deveye/types/crypto';
import { defineSdkFeature, FeatureError } from '@deveye/types/sdk/server';

import {
    whiteboardAdd,
    whiteboardCount,
    whiteboardDuplicate,
    whiteboardFileAdd,
    whiteboardFiles,
    whiteboardJoin,
    whiteboardLeave,
    whiteboardList,
    whiteboardPresence,
    whiteboardPreviews,
    whiteboardPush,
    whiteboardRekey,
    whiteboardRekeyBegin,
    whiteboardRekeyFile,
    whiteboardRemove,
    whiteboardRename,
    whiteboardSetAppearance,
    whiteboardSetPreview
} from '../contracts/commands';
import { SCENE_MAX_BYTES, STALE_BOARD_KEY, type SceneElement } from '../contracts/domain';
import {
    appearanceOf,
    fileIdsOf,
    keyKidOf,
    now,
    openScene,
    openTitle,
    sceneJson,
    sealScene,
    sealTitle,
    summaryOf,
    untitled,
    whiteboard,
    type Ctx
} from './_shared';
import { env } from './env';
import { addFile, copyObject, readFiles } from './files';
import type { BoardRow } from './repo';
import { assertFits } from './session/merge';
import type { BoardKeyState } from './session/sessions';

/** Ceux que ce rôle voit : une restriction qui masque fait disparaître, plutôt que griser. */
async function visibleBoards(ctx: Ctx): Promise<BoardRow[]> {
    const [rows, hidden] = await Promise.all([ctx.repo.boards.listVisible(ctx.workspaceId), ctx.items.restrictions()]);
    return rows.filter((row) => hidden.get(String(row.id)) !== 'none');
}

async function loadBoard(ctx: Ctx, boardId: number): Promise<BoardRow> {
    const row = await ctx.repo.boards.findVisible(boardId, ctx.workspaceId);
    if (row === null) throw new FeatureError('not_found', 'Ce tableau n’existe plus.');
    return row;
}

/** Le résumé d'un tableau que l'appelant vient de créer ou de modifier : sa session, si elle compte, est ouverte. */
async function summaryFor(ctx: Ctx, boardId: number) {
    const row = await loadBoard(ctx, boardId);
    const cipher = await (await ctx.sharing.scope()).cipherFor(String(row.id));
    return summaryOf(row, await openTitle(cipher, row.content), row.workspace_id !== ctx.workspaceId, true);
}

const LOCKED = 'Password encryption is locked; unlock with your password';

/**
 * Le serveur ne lit pas un tableau scellé, mais il en garde la porte : une
 * session verrouillée n'y entre pas, ne le renomme pas et ne le supprime pas.
 * Lève `locked`, et le client rouvre l'invite. Sans effet pour un compte sans
 * chiffrement par mot de passe.
 */
async function assertUnlocked(ctx: Ctx, sealed: boolean): Promise<void> {
    if (sealed && !(await ctx.secrecy.isUnlocked())) throw new FeatureError('locked', LOCKED);
}

/**
 * Ce que l'éditeur ouvert envoie de lui-même (une image, l'aperçu, le fond, le
 * retour à son siège après une trame perdue) ne redemande rien à qui est
 * assis : s'asseoir a exigé la session déverrouillée, et un compte qui valide
 * chaque action ne pourrait pas dessiner autrement.
 */
async function assertSeatedOrUnlocked(ctx: Ctx, row: BoardRow, clientId?: string): Promise<void> {
    if (row.board_key === null || whiteboard().sessions.seats(row.id, ctx.userId, clientId)) return;
    await assertUnlocked(ctx, true);
}

/** Les éléments d'un import, sans ce qui est déjà supprimé : rien à garder d'un autre outil. */
function importable(elements: readonly SceneElement[] | undefined): SceneElement[] {
    return (elements ?? []).filter((el) => !el.isDeleted);
}

/**
 * Un tableau « chiffré de bout en bout » sous une clé que le serveur garde
 * serait lisible par lui, et trompeur pour son auteur : il ne naît que là où
 * l'étage scelle sous une clé qu'il n'a pas. Un compte chiffré par mot de
 * passe dans son espace, un espace partagé dont les tableaux sont de bout en
 * bout.
 */
const sealableIn = async (ctx: Ctx): Promise<boolean> =>
    env.WHITEBOARD_SEALED_BOARDS && !(await ctx.clientTier.current()).held;

/**
 * Où en est la clé d'un tableau scellé ; `null` pour un tableau ordinaire.
 * `stale` : l'étage scelle sous une autre clé que celle qui a vu naître celle
 * du tableau, et le serveur ne la garde pas. Un membre parti, ou le serveur
 * tant qu'il gardait la clé de l'étage, a pu tenir celle du tableau : plus
 * rien ne s'y écrit avant qu'un navigateur lui en ait tiré une neuve.
 */
async function keyStateOf(ctx: Ctx, row: BoardRow): Promise<BoardKeyState | null> {
    if (row.board_key === null) return null;
    const kid = keyKidOf(row);
    return { kid, stale: await staleUnder(ctx, kid) };
}

async function staleUnder(ctx: Ctx, kid: number): Promise<boolean> {
    const tier = await ctx.clientTier.current();
    return !tier.held && tier.kid !== null && tier.kid !== kid;
}

/** Une séance où l'on dessine apprend d'elle-même que la clé de l'étage a changé, sans attendre une entrée. */
async function recheckBoardKey(ctx: Ctx, boardId: number): Promise<void> {
    const { sessions } = whiteboard();
    const kid = sessions.keyDue(boardId);
    if (kid !== null) sessions.keyChecked(boardId, kid, await staleUnder(ctx, kid));
}

const STALE = 'La clé de ce tableau a changé : il se recharge.';

/** Ce qui arrive scellé hors de la séance (un titre, un aperçu, une image) l'est-il sous la clé qui vaut ? */
async function assertBoardKey(ctx: Ctx, row: BoardRow, kid: number | undefined): Promise<void> {
    const key = await keyStateOf(ctx, row);
    if (key === null) return;
    whiteboard().sessions.keyed(row.id, key);
    if (key.stale || kid !== key.kid) throw new FeatureError('conflict', STALE, STALE_BOARD_KEY);
}

/** Le titre tel que la ligne le garde : celui d'un tableau ordinaire, ou l'enveloppe de celui d'un tableau scellé. */
function storedTitle(row: BoardRow, input: { title: string; sealedTitle?: string }): string {
    if (row.board_key === null) {
        if (input.sealedTitle !== undefined) {
            throw new FeatureError(
                'validation',
                'Ce tableau n’est pas chiffré de bout en bout : son titre s’envoie en clair.'
            );
        }
        return input.title;
    }
    if (input.sealedTitle === undefined || input.title !== '') {
        throw new FeatureError(
            'validation',
            'Ce tableau est chiffré de bout en bout : son titre arrive scellé par le navigateur.'
        );
    }
    return input.sealedTitle;
}

const canWriteItem = (ctx: Ctx, boardId: number): Promise<boolean> =>
    ctx.items.assert(String(boardId), 'write').then(
        () => true,
        () => false
    );

/**
 * Un pair qui suit le tableau depuis un autre espace : son partage tient-il
 * encore ? Le contrôle d'accès de la commande ne le dit pas, il ne lit que le
 * rôle. Sinon sa place se ferme, et la séance lui répond qu'elle a expiré.
 */
async function assertStillFollows(boardId: number, clientId: string): Promise<void> {
    const { sessions } = whiteboard();
    if (sessions.foreign(boardId, clientId)) await sessions.recheck(boardId, clientId);
}

export const whiteboardHandlers = [
    defineSdkFeature({
        ...whiteboardList,
        handler: async (ctx: Ctx) => {
            const [rows, scope, usage] = await Promise.all([
                visibleBoards(ctx),
                ctx.sharing.scope(),
                ctx.quota.usage('storage')
            ]);
            // Le verrou ne se demande que pour un tableau scellé : le demander compte comme une activité.
            const unlocked = rows.some((row) => row.board_key !== null) ? await ctx.secrecy.isUnlocked() : true;
            const boards = await Promise.all(
                rows.map(async (row) =>
                    summaryOf(
                        row,
                        await openTitle(await scope.cipherFor(String(row.id)), row.content),
                        row.workspace_id !== ctx.workspaceId,
                        unlocked
                    )
                )
            );
            return { boards, usage, sealable: await sealableIn(ctx) };
        }
    }),

    defineSdkFeature({
        ...whiteboardCount,
        handler: async (ctx: Ctx) => ({ count: (await visibleBoards(ctx)).length })
    }),

    defineSdkFeature({
        ...whiteboardAdd,
        access: { level: 'write' },
        mutates: true,
        handler: async (ctx: Ctx, input) => {
            const sealed = input.sealed ?? null;
            if (sealed !== null) {
                if (!env.WHITEBOARD_SEALED_BOARDS) {
                    throw new FeatureError(
                        'forbidden',
                        'Les tableaux chiffrés de bout en bout sont désactivés sur ce serveur.'
                    );
                }
                if ((await ctx.clientTier.current()).held) {
                    throw new FeatureError(
                        'validation',
                        'Le serveur garde la clé de chiffrement de cet espace : un tableau n’y serait pas chiffré de bout en bout.'
                    );
                }
                if (input.title !== '') {
                    throw new FeatureError(
                        'validation',
                        'Le titre d’un tableau chiffré de bout en bout arrive scellé par le navigateur.'
                    );
                }
                await assertUnlocked(ctx, true);
                await ctx.clientTier.assertFresh(sealed.key);
            }
            const elements = importable(input.elements);
            assertFits(elements, sealed !== null);
            const json = sceneJson(elements);
            const sceneBytes = Buffer.byteLength(json, 'utf8');
            if (sceneBytes > SCENE_MAX_BYTES) {
                throw new FeatureError('validation', 'Ce dessin est trop volumineux : 8 Mo au plus, images à part.');
            }
            await ctx.quota.assert(
                'storage',
                async (owned) => (await ctx.repo.boards.storedBytesIn(owned)) + sceneBytes + (input.filesBytes ?? 0)
            );
            const cipher = ctx.cipher();
            const scene = await sealScene(cipher, json);
            const id = await ctx.repo.boards.create({
                workspaceId: ctx.workspaceId,
                userId: ctx.userId,
                content: await sealTitle(cipher, sealed?.title ?? input.title),
                scene: scene.sealed,
                sceneBytes: scene.bytes,
                appearance: input.appearance ?? { background: null, theme: null },
                boardKey: sealed?.key ?? null,
                keyKid: sealed === null ? null : sealedKid(sealed.key),
                at: now()
            });
            ctx.audit({
                action: 'whiteboard.add',
                description: sealed === null ? 'Tableau blanc créé' : 'Tableau blanc chiffré de bout en bout créé',
                metadata: { boardId: id, sealed: sealed !== null }
            });
            return { board: await summaryFor(ctx, id) };
        }
    }),

    defineSdkFeature({
        ...whiteboardRename,
        access: { level: 'write', item: 'boardId' },
        mutates: true,
        handler: async (ctx: Ctx, input) => {
            const row = await loadBoard(ctx, input.boardId);
            await assertUnlocked(ctx, row.board_key !== null);
            await assertBoardKey(ctx, row, input.kid);
            const cipher = await (await ctx.sharing.scope()).cipherFor(String(row.id));
            await ctx.repo.boards.rename(
                row.id,
                row.workspace_id,
                await sealTitle(cipher, storedTitle(row, input)),
                ctx.userId,
                now()
            );
            return { board: await summaryFor(ctx, row.id) };
        }
    }),

    defineSdkFeature({
        ...whiteboardDuplicate,
        access: { level: 'write' },
        mutates: true,
        handler: async (ctx: Ctx, input) => {
            await ctx.items.assert(String(input.boardId), 'read');
            const source = await loadBoard(ctx, input.boardId);
            if (source.board_key !== null) {
                throw new FeatureError(
                    'validation',
                    'Ce tableau est chiffré de bout en bout : le serveur ne peut pas le relire pour le copier.'
                );
            }
            const runtime = whiteboard();
            await runtime.sessions.flushNow(source.id);

            const sourceCipher = runtime.cipherFor(source.workspace_id);
            const stored = await ctx.repo.boards.loadScene(source.id);
            if (stored === null) throw new FeatureError('not_found', 'Ce tableau n’existe plus.');
            const elements = await openScene(sourceCipher, stored.scene);
            if (elements === null) throw new FeatureError('internal', 'Ce tableau est illisible : copie annulée.');
            const json = sceneJson(elements.filter((el) => !el.isDeleted));
            const keep = new Set(fileIdsOf(elements));
            const files = (await ctx.repo.files.listOf(source.id)).filter((f) => keep.has(f.file_id));
            const filesBytes = files.reduce((sum, f) => sum + Number(f.bytes), 0);

            await ctx.quota.assert(
                'storage',
                async (owned) =>
                    (await ctx.repo.boards.storedBytesIn(owned)) + Buffer.byteLength(json, 'utf8') + filesBytes
            );
            const cipher = ctx.cipher();
            const title = await openTitle(sourceCipher, source.content);
            const scene = await sealScene(cipher, json);
            const at = now();
            const id = await ctx.repo.boards.create({
                workspaceId: ctx.workspaceId,
                userId: ctx.userId,
                content: await sealTitle(cipher, `${untitled(title)} (copie)`),
                scene: scene.sealed,
                sceneBytes: scene.bytes,
                appearance: appearanceOf(source),
                boardKey: null,
                keyKid: null,
                at
            });
            const copied: string[] = [];
            try {
                for (const file of files) {
                    const objectKey = await copyObject(file.object_key);
                    copied.push(objectKey);
                    await ctx.repo.files.insert({
                        boardId: id,
                        fileId: file.file_id,
                        mime: file.mime,
                        bytes: Number(file.bytes),
                        objectKey,
                        at
                    });
                }
            } catch (error) {
                // Une copie à moitié faite n'a pas lieu d'être : ni ligne, ni objet.
                await ctx.repo.boards.remove(id, ctx.workspaceId);
                await Promise.allSettled(copied.map((key) => runtime.objects.delete(key)));
                throw error;
            }
            return { board: await summaryFor(ctx, id) };
        }
    }),

    defineSdkFeature({
        ...whiteboardRemove,
        access: { level: 'write', item: 'boardId' },
        mutates: true,
        handler: async (ctx: Ctx, input) => {
            const row = await loadBoard(ctx, input.boardId);
            // Supprimer depuis un espace qui ne fait que le voir détruirait le tableau d'un autre.
            if (row.workspace_id !== ctx.workspaceId) {
                throw new FeatureError(
                    'forbidden',
                    'Ce tableau appartient à un autre espace. Retirez-le d’ici depuis ses réglages de partage, ou supprimez-le depuis son espace d’origine.'
                );
            }
            await assertUnlocked(ctx, row.board_key !== null);
            const runtime = whiteboard();
            await runtime.sessions.close(row.id, 'removed', { discard: true });
            const objectKeys = await ctx.repo.files.objectKeysOf(row.id);
            await ctx.repo.boards.remove(row.id, row.workspace_id);
            await ctx.items.forget(String(row.id));
            // Au mieux : un objet resté là est retiré par le balayage, qui ne lui trouve plus de ligne.
            await Promise.allSettled(objectKeys.map((key) => runtime.objects.delete(key)));
            ctx.audit({
                action: 'whiteboard.remove',
                description: 'Tableau blanc supprimé',
                metadata: { boardId: row.id }
            });
            return { boardId: row.id };
        }
    }),

    defineSdkFeature({
        ...whiteboardPreviews,
        handler: async (ctx: Ctx, input) => {
            const visible = new Set((await visibleBoards(ctx)).map((row) => row.id));
            const wanted = input.boardIds.filter((id) => visible.has(id));
            const [rows, scope] = await Promise.all([ctx.repo.boards.previews(wanted), ctx.sharing.scope()]);
            const unlocked = rows.some((row) => Number(row.sealed) === 1) ? await ctx.secrecy.isUnlocked() : true;
            const previews = [];
            const sealed = [];
            for (const row of rows) {
                if (Number(row.sealed) === 1 && !unlocked) continue;
                const stored = await (await scope.cipherFor(String(row.id))).tryDecrypt(row.preview);
                if (stored === null) continue;
                if (Number(row.sealed) === 1) sealed.push({ boardId: row.id, preview: stored });
                else previews.push({ boardId: row.id, dataURL: stored });
            }
            return { previews, sealed };
        }
    }),

    defineSdkFeature({
        ...whiteboardSetPreview,
        access: { level: 'write', item: 'boardId' },
        mutates: true,
        handler: async (ctx: Ctx, input) => {
            const row = await loadBoard(ctx, input.boardId);
            await assertSeatedOrUnlocked(ctx, row);
            await assertBoardKey(ctx, row, input.kid);
            const preview = row.board_key === null ? input.dataURL : input.sealed;
            if (preview === undefined || (input.dataURL !== undefined && input.sealed !== undefined)) {
                throw new FeatureError(
                    'validation',
                    row.board_key === null
                        ? 'Ce tableau n’est pas chiffré de bout en bout : son aperçu s’envoie en clair.'
                        : 'Ce tableau est chiffré de bout en bout : son aperçu arrive scellé par le navigateur.'
                );
            }
            const cipher = await (await ctx.sharing.scope()).cipherFor(String(row.id));
            await ctx.repo.boards.setPreview(row.id, row.workspace_id, await cipher.encrypt(preview), preview.length);
            return { boardId: row.id };
        }
    }),

    defineSdkFeature({
        ...whiteboardSetAppearance,
        access: { level: 'write', item: 'boardId' },
        mutates: true,
        handler: async (ctx: Ctx, { boardId, ...appearance }) => {
            const row = await loadBoard(ctx, boardId);
            await assertSeatedOrUnlocked(ctx, row);
            await ctx.repo.boards.setAppearance(row.id, row.workspace_id, appearance, ctx.userId, now());
            // Relue : un autre participant a pu changer l'autre champ entre-temps.
            const saved = await ctx.repo.boards.findById(row.id);
            if (saved) whiteboard().sessions.notifyAppearance(row.id, appearanceOf(saved));
            return { boardId: row.id };
        }
    }),

    defineSdkFeature({
        ...whiteboardFileAdd,
        access: { level: 'write', item: 'boardId' },
        mutates: true,
        handler: async (ctx: Ctx, input) => {
            const row = await loadBoard(ctx, input.boardId);
            await assertSeatedOrUnlocked(ctx, row);
            await assertBoardKey(ctx, row, input.kid);
            const { sealed, mimeType, dataURL } = input;
            let image: Parameters<typeof addFile>[0]['image'];
            if (sealed !== undefined && mimeType === undefined && dataURL === undefined) image = { sealed };
            else if (sealed === undefined && mimeType !== undefined && dataURL !== undefined) {
                const cipher = await (await ctx.sharing.scope()).cipherFor(String(row.id));
                // Le titre d'un tableau scellé est une enveloppe : `addFile` refuse avant de s'en servir.
                image = { mime: mimeType, dataURL, title: untitled(await openTitle(cipher, row.content)) };
            } else throw new FeatureError('validation', 'Image illisible.');
            const { created } = await addFile({
                repo: ctx.repo,
                providers: ctx.providers,
                board: row,
                userId: ctx.userId,
                fileId: input.fileId,
                image
            });
            if (created) whiteboard().sessions.notifyFile(row.id, input.fileId);
            return { fileId: input.fileId, created };
        }
    }),

    defineSdkFeature({
        ...whiteboardFiles,
        access: { item: 'boardId' },
        handler: async (ctx: Ctx, input) => {
            const row = await loadBoard(ctx, input.boardId);
            await assertSeatedOrUnlocked(ctx, row);
            return readFiles(await ctx.repo.files.findMany(row.id, input.fileIds), input.fileIds);
        }
    }),

    defineSdkFeature({
        ...whiteboardJoin,
        access: { item: 'boardId' },
        handler: async (ctx: Ctx, input) => {
            let row = await loadBoard(ctx, input.boardId);
            await assertSeatedOrUnlocked(ctx, row, input.clientId);
            const [members, canWrite, scope, listed, readKey] = await Promise.all([
                ctx.deveye.members.list(),
                canWriteItem(ctx, row.id),
                ctx.sharing.scope(),
                ctx.repo.files.listOf(row.id),
                keyStateOf(ctx, row)
            ]);
            let [fileRows, boardKey] = [listed, readKey];
            const me = members.find((m) => m.userId === ctx.userId);
            const key = String(row.id);
            // Sur un tableau scellé, la trace d'un curseur est le trait : le canal n'y relaie que du scellé.
            const seat = await ctx.live.joinCursors(key, { sealed: row.board_key !== null });
            const { kid, ...joined } = await whiteboard()
                .sessions.join({
                    boardId: row.id,
                    home: row.workspace_id,
                    clientId: input.clientId,
                    connId: seat?.connId ?? null,
                    userId: ctx.userId,
                    workspaceId: ctx.workspaceId,
                    name: me?.name ?? 'Membre',
                    color: me?.color ?? defaultUserColor(ctx.userId),
                    canWrite,
                    key: boardKey
                })
                .catch((error: unknown) => {
                    ctx.live.leaveCursors(key);
                    throw error;
                });
            if (boardKey !== null && kid !== boardKey.kid) {
                // La clé du tableau a été renouvelée entre la lecture de la ligne et l'entrée : sa cellule,
                // son titre et ses images se relisent, pour aller avec la scène que la séance rend.
                row = await loadBoard(ctx, input.boardId);
                [fileRows, boardKey] = await Promise.all([ctx.repo.files.listOf(row.id), keyStateOf(ctx, row)]);
            }
            const title = await openTitle(await scope.cipherFor(String(row.id)), row.content);
            return {
                ...joined,
                channel: seat?.channel ?? null,
                title: row.board_key === null ? title : '',
                sealed: row.board_key === null || boardKey === null ? null : { key: row.board_key, title, ...boardKey },
                fileIds: fileRows.map((f) => f.file_id),
                canWrite,
                appearance: appearanceOf(row)
            };
        }
    }),

    defineSdkFeature({
        ...whiteboardLeave,
        access: { item: 'boardId' },
        handler: async (ctx: Ctx, input) => {
            ctx.live.leaveCursors(String(input.boardId));
            await whiteboard().sessions.leave(input.boardId, input.clientId, ctx.userId);
            return {};
        }
    }),

    defineSdkFeature({
        ...whiteboardPush,
        access: { level: 'write', item: 'boardId' },
        handler: async (ctx: Ctx, input) => {
            await assertStillFollows(input.boardId, input.clientId);
            await recheckBoardKey(ctx, input.boardId);
            return whiteboard().sessions.push(input.boardId, input.clientId, ctx.userId, input.elements, input.kid);
        }
    }),

    defineSdkFeature({
        ...whiteboardPresence,
        access: { item: 'boardId' },
        handler: async (ctx: Ctx, input) => {
            await assertStillFollows(input.boardId, input.clientId);
            whiteboard().sessions.presence(input.boardId, input.clientId, ctx.userId, {
                selectedIds: input.selectedIds,
                laser: input.laser
            });
            return {};
        }
    }),

    defineSdkFeature({
        ...whiteboardRekeyBegin,
        access: { level: 'write', item: 'boardId' },
        handler: async (ctx: Ctx, input) => {
            const row = await loadBoard(ctx, input.boardId);
            const key = await keyStateOf(ctx, row);
            if (row.board_key === null || key === null) {
                throw new FeatureError('validation', 'Ce tableau n’est pas chiffré de bout en bout.');
            }
            const { sessions, cipherFor } = whiteboard();
            sessions.keyed(row.id, key);
            if (!key.stale) return { state: 'fresh' as const };
            const turn = await sessions.rekeyBegin(row.id, input.clientId, ctx.userId);
            if ('busy' in turn) return { state: 'busy' as const, until: turn.busy };
            const [fileRows, previews] = await Promise.all([
                ctx.repo.files.listOf(row.id),
                ctx.repo.boards.previews([row.id])
            ]);
            const cipher = cipherFor(row.workspace_id);
            return {
                state: 'open' as const,
                key: row.board_key,
                title: await openTitle(cipher, row.content),
                preview: previews[0] ? await cipher.tryDecrypt(previews[0].preview) : null,
                elements: turn.elements,
                fileIds: fileRows.map((f) => f.file_id)
            };
        }
    }),

    defineSdkFeature({
        ...whiteboardRekeyFile,
        access: { level: 'write', item: 'boardId' },
        handler: async (ctx: Ctx, input) => {
            const row = await loadBoard(ctx, input.boardId);
            whiteboard().sessions.rekeyTouch(row.id, input.clientId, ctx.userId);
            await addFile({
                repo: ctx.repo,
                providers: ctx.providers,
                board: row,
                userId: ctx.userId,
                fileId: input.fileId,
                image: { sealed: input.sealed },
                staged: true
            });
            return {};
        }
    }),

    defineSdkFeature({
        ...whiteboardRekey,
        access: { level: 'write', item: 'boardId' },
        mutates: true,
        handler: async (ctx: Ctx, input) => {
            const row = await loadBoard(ctx, input.boardId);
            if (row.board_key === null) {
                throw new FeatureError('validation', 'Ce tableau n’est pas chiffré de bout en bout.');
            }
            await ctx.clientTier.assertFresh(input.key);
            const kid = sealedKid(input.key) ?? 0;
            const runtime = whiteboard();
            await runtime.sessions.rekey(row.id, input.clientId, ctx.userId, input.elements, {
                key: input.key,
                kid,
                title: input.title,
                preview: input.preview ?? null
            });
            // Ce que l'ancienne clé scellait d'images ne s'ouvre plus : rien n'en attend le ménage.
            for (const file of await ctx.repo.files.listOf(row.id)) {
                if (file.orphaned_at === null) continue;
                await ctx.repo.files.deleteRow(file.id);
                await runtime.objects.delete(file.object_key).catch(() => undefined);
            }
            ctx.audit({
                action: 'whiteboard.rekey',
                description: 'Clé d’un tableau blanc chiffré renouvelée',
                metadata: { boardId: row.id }
            });
            return { kid };
        }
    })
];
