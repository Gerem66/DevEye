import { randomUUID } from 'node:crypto';

import { isItemSealed, newItemKey, openItemKey, webCryptoProvider, type ItemCipher } from '@deveye/types/crypto';
import type { SdkE2eContext, SdkE2eScenario } from '@deveye/types/sdk/server';

import {
    BOARD_KEY_CELL,
    SEALED_ELEMENT,
    SEALED_FILE,
    SEALED_PREVIEW,
    SEALED_TITLE,
    type BoardSeal,
    type BoardSummary,
    type SceneElement
} from '../contracts/domain';
import { openScene, openTitle, whiteboard } from './_shared';
import { SEALED_MIME } from './files';
import type { WhiteboardRepo } from './repo';

type Ctx = SdkE2eContext<WhiteboardRepo>;

const provider = webCryptoProvider();

const TITLE = 'Plan de table confidentiel';
const TEXT = 'Texte que le serveur ne doit jamais lire';
const PREVIEW = 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4TAYAAAAvQWxvAGs=';
const IMAGE = Buffer.from('Octets d’une image que le serveur ne doit jamais lire');
/** Un pseudonyme tiré par le navigateur : l'identifiant d'Excalidraw dirait l'image. */
const FILE_ID = 'e2e-sealed-file';

interface Sealed {
    boardId: number;
    cipher: ItemCipher;
    /** Deux onglets du même compte. */
    a: string;
    b: string;
}

const sealedOf = (ctx: Ctx) => ctx.state.get('sealed') as Sealed;

/** Le sceau qu'un résumé porte, quand la session l'a reçu. */
const sealOf = (board: BoardSummary): BoardSeal | null =>
    board.sealed !== null && 'key' in board.sealed ? board.sealed : null;

/** Ce que le navigateur scelle d'un élément : l'élément entier, sous le chiffre du tableau. */
async function envelope(
    cipher: ItemCipher,
    id: string,
    over: { version?: number; versionNonce?: number; fileId?: string } = {}
): Promise<SceneElement> {
    const clear = {
        id,
        type: over.fileId === undefined ? 'text' : 'image',
        version: over.version ?? 1,
        versionNonce: over.versionNonce ?? 1000,
        isDeleted: false,
        index: 'a0',
        updated: Date.now(),
        ...(over.fileId === undefined ? { text: TEXT } : { fileId: over.fileId })
    };
    return {
        id,
        type: 'sealed',
        version: clear.version,
        versionNonce: clear.versionNonce,
        isDeleted: false,
        index: clear.index,
        updated: clear.updated,
        ...(over.fileId === undefined ? {} : { fileId: over.fileId }),
        sealed: await cipher.seal(JSON.stringify(clear), SEALED_ELEMENT)
    };
}

async function refused(attempt: Promise<unknown>, code: string, what: string): Promise<void> {
    try {
        await attempt;
    } catch (e) {
        const got = (e as { code?: string }).code;
        if (got === code) return;
        throw new Error(`${what} : refus « ${code} » attendu, reçu « ${got ?? (e as Error).message} »`);
    }
    throw new Error(`${what} : accepté`);
}

/**
 * Un tableau chiffré de bout en bout, tel que le navigateur le tiendra : sa
 * clé tirée par l'appareil et gardée en cellule de l'étage navigateur, son
 * titre, ses éléments, son aperçu et son image scellés sous elle. Le serveur
 * fusionne et range des enveloppes, refuse tout clair, et ne partage, ne copie
 * ni ne déplace ce qu'il ne lit pas.
 */
export const sealedScenario: SdkE2eScenario<WhiteboardRepo> = {
    id: 'sealed',
    label: 'Un tableau chiffré de bout en bout, que le serveur ne lit pas',
    steps: [
        {
            label: 'Créer un tableau dont l’appareil tire la clé',
            run: async (ctx) => {
                const made = await newItemKey(provider, await ctx.clientCipher(), BOARD_KEY_CELL);
                const { board } = await ctx.send<{ board: BoardSummary }>('whiteboard.add', {
                    title: '',
                    sealed: { key: made.cell, title: await made.cipher.seal(TITLE, SEALED_TITLE) },
                    elements: [await envelope(made.cipher, 'e2e-text')]
                });
                ctx.defer('Supprimer le tableau chiffré', async () => {
                    try {
                        await ctx.send('whiteboard.remove', { boardId: board.id });
                    } catch (e) {
                        if ((e as { code?: string }).code !== 'not_found') throw e;
                    }
                });
                if (board.title !== '' || sealOf(board)?.key !== made.cell) {
                    throw new Error('Le tableau ne revient pas scellé');
                }
                ctx.state.set('sealed', {
                    boardId: board.id,
                    cipher: made.cipher,
                    a: randomUUID(),
                    b: randomUUID()
                } satisfies Sealed);
                const { sealable } = await ctx.send<{ sealable: boolean }>('whiteboard.list', {});
                if (!sealable) throw new Error('L’espace personnel ne se dit pas ouvert aux tableaux chiffrés');
                return `Tableau ${board.id}`;
            }
        },
        {
            label: 'Refuser tout ce qui arrive en clair',
            run: async (ctx) => {
                const { boardId, cipher, a } = sealedOf(ctx);
                const tier = await ctx.clientCipher();
                const fresh = await newItemKey(provider, tier, BOARD_KEY_CELL);
                const seal = { key: fresh.cell, title: await fresh.cipher.seal(TITLE, SEALED_TITLE) };
                const clear = { ...(await envelope(cipher, 'e2e-clear')), type: 'text', text: TEXT };

                await refused(
                    ctx.send('whiteboard.add', { title: TITLE, sealed: seal }),
                    'validation',
                    'Un titre en clair à la création'
                );
                await refused(
                    ctx.send('whiteboard.add', { title: '', sealed: seal, elements: [clear] }),
                    'validation',
                    'Un élément en clair à la création'
                );
                await refused(
                    ctx.send('whiteboard.add', { title: '', sealed: { ...seal, title: TITLE } }),
                    'validation',
                    'Un titre qui n’a pas la forme d’un scellé'
                );
                await refused(
                    ctx.send('whiteboard.add', {
                        title: '',
                        sealed: { ...seal, key: seal.key.replace(/^S1\.\d+\./, `S1.${tier.kid + 7}.`) }
                    }),
                    'conflict',
                    'Une clé de tableau scellée sous une clé qui n’est pas la courante'
                );

                await ctx.send('whiteboard.join', { boardId, clientId: a });
                await refused(
                    ctx.send('whiteboard.push', { boardId, clientId: a, elements: [clear] }),
                    'validation',
                    'Un élément en clair'
                );
                await refused(
                    ctx.send('whiteboard.push', {
                        boardId,
                        clientId: a,
                        elements: [{ ...(await envelope(cipher, 'e2e-extra')), text: TEXT }]
                    }),
                    'validation',
                    'Une enveloppe qui porte un champ en clair'
                );
                await refused(
                    ctx.send('whiteboard.rename', { boardId, title: TITLE }),
                    'validation',
                    'Un titre en clair'
                );
                await refused(
                    ctx.send('whiteboard.setPreview', { boardId, dataURL: PREVIEW }),
                    'validation',
                    'Un aperçu en clair'
                );
                await refused(
                    ctx.send('whiteboard.fileAdd', {
                        boardId,
                        fileId: 'e2e-clear-file',
                        mimeType: 'image/png',
                        dataURL: `data:image/png;base64,${IMAGE.toString('base64')}`
                    }),
                    'validation',
                    'Une image en clair'
                );

                const { board: ordinary } = await ctx.send<{ board: BoardSummary }>('whiteboard.add', {
                    title: 'Essai ordinaire'
                });
                ctx.defer('Supprimer le tableau ordinaire', async () => {
                    await ctx.send('whiteboard.remove', { boardId: ordinary.id });
                });
                await ctx.send('whiteboard.join', { boardId: ordinary.id, clientId: a });
                await refused(
                    ctx.send('whiteboard.push', {
                        boardId: ordinary.id,
                        clientId: a,
                        elements: [await envelope(cipher, 'e2e-stray')]
                    }),
                    'validation',
                    'Une enveloppe sur un tableau ordinaire'
                );
                await ctx.send('whiteboard.leave', { boardId: ordinary.id, clientId: a });
            }
        },
        {
            label: 'Dessiner à deux onglets : des enveloppes fusionnées sans être lues',
            run: async (ctx) => {
                const { boardId, cipher, a, b } = sealedOf(ctx);
                await ctx.send('whiteboard.push', {
                    boardId,
                    clientId: a,
                    elements: [
                        await envelope(cipher, 'e2e-text', { version: 2, versionNonce: 500 }),
                        await envelope(cipher, 'e2e-image', { fileId: FILE_ID })
                    ]
                });
                const joined = await ctx.send<{
                    title: string;
                    channel: string | null;
                    sealed: { key: string; title: string } | null;
                    elements: SceneElement[];
                }>('whiteboard.join', { boardId, clientId: b });
                if (joined.channel !== null) throw new Error('La séance ouvre un canal de curseurs en clair');
                if (joined.title !== '' || joined.sealed === null) throw new Error('La séance rend un titre en clair');

                // Le second onglet repart de la cellule que le serveur lui rend.
                const mine = await openItemKey(provider, await ctx.clientCipher(), BOARD_KEY_CELL, joined.sealed.key);
                if ((await mine.open(joined.sealed.title, SEALED_TITLE)) !== TITLE) {
                    throw new Error('Le titre rendu ne s’ouvre pas sous la clé du tableau');
                }
                const text = joined.elements.find((el) => el.id === 'e2e-text');
                if (text?.type !== 'sealed' || text.version !== 2 || typeof text.sealed !== 'string') {
                    throw new Error('Le second onglet ne reçoit pas l’enveloppe gagnante');
                }
                const opened = JSON.parse(await mine.open(text.sealed, SEALED_ELEMENT)) as { text: string };
                if (opened.text !== TEXT) throw new Error('L’élément rendu ne s’ouvre pas sous la clé du tableau');

                const loser = await ctx.send<{ accepted: number }>('whiteboard.push', {
                    boardId,
                    clientId: b,
                    elements: [await envelope(mine, 'e2e-text', { version: 2, versionNonce: 900 })]
                });
                if (loser.accepted !== 0) throw new Error('La fusion ne suit pas la règle sur des enveloppes');
            }
        },
        {
            label: 'Une image scellée, que ni le serveur ni la modération ne voient',
            run: async (ctx) => {
                const { boardId, cipher } = sealedOf(ctx);
                const sealed = Buffer.from(await cipher.sealBytes(IMAGE, SEALED_FILE, FILE_ID)).toString('base64');
                const input = { boardId, fileId: FILE_ID, sealed };
                const first = await ctx.send<{ created: boolean }>('whiteboard.fileAdd', input);
                const again = await ctx.send<{ created: boolean }>('whiteboard.fileAdd', input);
                if (!first.created || again.created) throw new Error('Le second envoi aurait dû être reconnu');

                const read = await ctx.send<{ files: unknown[]; sealed: { id: string; data: string }[] }>(
                    'whiteboard.files',
                    { boardId, fileIds: [FILE_ID] }
                );
                if (read.files.length !== 0 || read.sealed[0]?.data !== sealed) {
                    throw new Error('L’image ne revient pas telle que le navigateur l’a scellée');
                }
                const back = Buffer.from(read.sealed[0].data, 'base64');
                const bytes = await cipher.openBytes(back, SEALED_FILE, FILE_ID);
                if (!Buffer.from(bytes).equals(IMAGE)) throw new Error('L’image rendue ne s’ouvre pas');
                const elsewhere = await cipher.openBytes(back, SEALED_FILE, 'autre-image').then(
                    () => true,
                    () => false
                );
                if (elsewhere) throw new Error('L’image s’ouvre à la place d’une autre');

                const row = await ctx.repo.files.find(boardId, FILE_ID);
                if (row?.mime !== SEALED_MIME) throw new Error('La ligne de l’image dit son type');
            }
        },
        {
            label: 'Renommer et poser un aperçu, scellés eux aussi',
            run: async (ctx) => {
                const { boardId, cipher } = sealedOf(ctx);
                await ctx.send('whiteboard.rename', {
                    boardId,
                    title: '',
                    sealedTitle: await cipher.seal(`${TITLE} (bis)`, SEALED_TITLE)
                });
                await ctx.send('whiteboard.setPreview', {
                    boardId,
                    sealed: await cipher.seal(PREVIEW, SEALED_PREVIEW)
                });
                const { boards } = await ctx.send<{ boards: BoardSummary[] }>('whiteboard.list', {});
                const mine = boards.find((board) => board.id === boardId);
                const listed = mine && sealOf(mine);
                if (!mine || !listed || mine.title !== '' || !mine.hasPreview) {
                    throw new Error('La liste ne montre pas le tableau scellé et son aperçu');
                }
                if ((await cipher.open(listed.title, SEALED_TITLE)) !== `${TITLE} (bis)`) {
                    throw new Error('Le titre renommé ne s’ouvre pas');
                }
                const read = await ctx.send<{
                    previews: unknown[];
                    sealed: { boardId: number; preview: string }[];
                }>('whiteboard.previews', { boardIds: [boardId] });
                if (read.previews.length !== 0 || read.sealed.length !== 1) {
                    throw new Error('L’aperçu ne revient pas scellé');
                }
                if ((await cipher.open(read.sealed[0].preview, SEALED_PREVIEW)) !== PREVIEW) {
                    throw new Error('L’aperçu rendu ne s’ouvre pas');
                }
            }
        },
        {
            label: 'Vérifier que la base ne garde que des enveloppes',
            run: async (ctx) => {
                const { boardId, a, b } = sealedOf(ctx);
                await ctx.send('whiteboard.leave', { boardId, clientId: a });
                await ctx.send('whiteboard.leave', { boardId, clientId: b });

                const row = await ctx.repo.boards.findById(boardId);
                const scene = await ctx.repo.boards.loadScene(boardId);
                const [preview] = await ctx.repo.boards.previews([boardId]);
                if (row === null || scene === null || preview === undefined)
                    throw new Error('Tableau introuvable en base');
                if (!row.board_key?.startsWith('S1.'))
                    throw new Error('La clé du tableau n’est pas une cellule scellée');

                // Ce que le serveur lit en ouvrant ses propres couches : des enveloppes, rien d'autre.
                const server = whiteboard().cipherFor(row.workspace_id);
                const elements = await openScene(server, scene.scene);
                if (elements === null || elements.length !== 2) throw new Error('La scène ne se relit pas en base');
                const stored = [
                    await openTitle(server, row.content),
                    (await server.tryDecrypt(preview.preview)) ?? '',
                    ...elements.map((el) => String(el.sealed))
                ];
                if (!stored.every(isItemSealed)) throw new Error('Une valeur en base n’est pas une enveloppe');
                const everything = JSON.stringify([stored, elements]);
                for (const secret of [TITLE, TEXT, PREVIEW]) {
                    if (everything.includes(secret)) throw new Error('Un clair se lit en base');
                }
                if (elements.some((el) => el.type !== 'sealed' || 'text' in el)) {
                    throw new Error('Un élément en base n’est pas une enveloppe');
                }

                const file = await ctx.repo.files.find(boardId, FILE_ID);
                if (file === null) throw new Error('Ligne de l’image absente');
                const parts: Buffer[] = [];
                for await (const part of whiteboard().objects.get(file.object_key)) parts.push(part);
                if (Buffer.concat(parts).includes(IMAGE)) throw new Error('L’image se lit dans le magasin');
            }
        },
        {
            label: 'Ni projeté, ni copié, ni déplacé par le serveur',
            run: async (ctx) => {
                const { boardId, cipher } = sealedOf(ctx);
                const ref = { feature: 'whiteboard', itemId: String(boardId) };
                const { workspace } = await ctx.send<{ workspace: { id: number } }>('workspace.add', {
                    name: 'Essai tableau chiffré'
                });
                ctx.defer('Supprimer le second espace', async () => {
                    await ctx.send('workspace.delete', { workspaceId: workspace.id });
                });
                const there = { workspaceId: workspace.id };

                const state = await ctx.send<{ blocker: string | null }>('share.get', ref);
                if (state.blocker !== 'item') throw new Error(`Le partage s’offre (${state.blocker ?? 'aucun motif'})`);
                await refused(
                    ctx.send('share.set', { ...ref, workspaceId: workspace.id, shared: true }),
                    'validation',
                    'La projection dans un autre espace'
                );
                const plan = await ctx.send<{ blockers: string[] }>('share.copyPlan', ref);
                if (plan.blockers.length === 0) throw new Error('La copie par le serveur s’offre');
                await refused(ctx.send('share.copyExport', ref), 'validation', 'La lecture pour copie');
                const move = await ctx.send<{ blockers: string[] }>('share.movePreview', {
                    ...ref,
                    workspaceId: workspace.id
                });
                if (move.blockers.length === 0) throw new Error('Le déplacement s’offre');
                await refused(ctx.send('whiteboard.duplicate', { boardId }), 'validation', 'La duplication');

                // Dans un espace partagé, le serveur garde la clé de l'étage : aucun tableau scellé n'y naît.
                const list = await ctx.send<{ sealable: boolean }>('whiteboard.list', {}, there);
                if (list.sealable) throw new Error('Un espace partagé se dit ouvert aux tableaux chiffrés');
                const shared = await newItemKey(provider, await ctx.clientCipher(there), BOARD_KEY_CELL);
                await refused(
                    ctx.send(
                        'whiteboard.add',
                        { title: '', sealed: { key: shared.cell, title: await cipher.seal(TITLE, SEALED_TITLE) } },
                        there
                    ),
                    'validation',
                    'Un tableau chiffré dans un espace partagé'
                );
            }
        },
        {
            label: 'Supprimer : lignes et objets partis',
            run: async (ctx) => {
                const { boardId } = sealedOf(ctx);
                const keys = await ctx.repo.files.objectKeysOf(boardId);
                await ctx.send('whiteboard.remove', { boardId });
                if ((await ctx.repo.boards.findById(boardId)) !== null) throw new Error('Le tableau est resté');
                for (const key of keys) {
                    if ((await whiteboard().objects.head(key)) !== null) throw new Error('Une image est restée');
                }
            }
        }
    ]
};
