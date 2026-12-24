import { randomUUID } from 'node:crypto';

import {
    isItemSealed,
    newItemKey,
    openItemKey,
    sealedKid,
    webCryptoProvider,
    type ItemCipher
} from '@deveye/types/crypto';
import type { SdkE2eContext, SdkE2eScenario } from '@deveye/types/sdk/server';

import {
    BOARD_KEY_CELL,
    isStaleBoardKey,
    type BoardFile,
    type BoardSeal,
    type BoardSummary,
    type SceneElement,
    type SealedFile
} from '../contracts/domain';
import { draftFile } from '../contracts/excalidrawFile';
import { rekeyBoard } from '../contracts/rekey';
import { sealedBoardCodec, type SealedBoardCodec } from '../contracts/sealedBoard';
import { openSealedBoard, writeBoard, type BoardPort } from '../contracts/transfer';
import { openScene, openTitle, whiteboard } from './_shared';
import { SEALED_MIME } from './files';
import type { WhiteboardRepo } from './repo';

type Ctx = SdkE2eContext<WhiteboardRepo>;

const provider = webCryptoProvider();

const TITLE = 'Plan de table confidentiel';
const TEXT = 'Texte que le serveur ne doit jamais lire';
const PREVIEW = 'data:image/webp;base64,UklGRhIAAABXRUJQVlA4TAYAAAAvQWxvAGs=';
/** Un vrai PNG d'un pixel : porté en clair dans un espace partagé, le serveur vérifie que c'en est un. */
const IMAGE = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64'
);
const IMAGE_URL = `data:image/png;base64,${IMAGE.toString('base64')}`;
/** L'identifiant de l'image chez Excalidraw : le serveur n'en voit que le pseudonyme tiré par le codec. */
const FILE_ID = 'e2e-excalidraw-file';

interface Sealed {
    boardId: number;
    /** Le codec du premier onglet, celui du navigateur. */
    codec: SealedBoardCodec;
    /** Le rang de la clé du compte sous laquelle la clé du tableau a été tirée. */
    kid: number;
    /** Deux onglets du même compte. */
    a: string;
    b: string;
}

const codecOf = (cipher: ItemCipher): SealedBoardCodec =>
    sealedBoardCodec(cipher, () => randomUUID().replaceAll('-', ''));

const sealedOf = (ctx: Ctx) => ctx.state.get('sealed') as Sealed;

/** Le sceau qu'un résumé porte, quand la session l'a reçu. */
const sealOf = (board: BoardSummary): BoardSeal | null =>
    board.sealed !== null && 'key' in board.sealed ? board.sealed : null;

/** L'enveloppe que le navigateur envoie d'un élément : un texte, ou une image quand `fileId` est donné. */
function envelope(
    codec: SealedBoardCodec,
    id: string,
    over: { version?: number; versionNonce?: number; fileId?: string } = {}
): Promise<SceneElement> {
    return codec.sealElement({
        id,
        type: over.fileId === undefined ? 'text' : 'image',
        version: over.version ?? 1,
        versionNonce: over.versionNonce ?? 1000,
        isDeleted: false,
        index: 'a0',
        updated: Date.now(),
        ...(over.fileId === undefined ? { text: TEXT } : { fileId: over.fileId })
    });
}

/** Les commandes du module vers un espace, comme le navigateur les envoie. */
function portOf(ctx: Ctx, opts?: { workspaceId: number }): BoardPort {
    return {
        list: () => ctx.send('whiteboard.list', {}, opts),
        add: (input) => ctx.send('whiteboard.add', input, opts),
        join: (input) => ctx.send('whiteboard.join', input, opts),
        leave: (input) => ctx.send('whiteboard.leave', input, opts),
        files: (input) => ctx.send('whiteboard.files', input, opts),
        fileAdd: (input) => ctx.send('whiteboard.fileAdd', input, opts),
        previews: (input) => ctx.send('whiteboard.previews', input, opts),
        setPreview: (input) => ctx.send('whiteboard.setPreview', input, opts),
        remove: (input) => ctx.send('whiteboard.remove', input, opts),
        unlocked: (run) => run(),
        seat: randomUUID
    };
}

/** Ce que la séance rend de la clé d'un tableau scellé. */
type Joined = { sealed: { key: string; title: string; kid: number; stale: boolean } | null };

/** Le refus d'une écriture scellée sous une clé de tableau qui ne vaut plus. */
async function refusedStale(attempt: Promise<unknown>, what: string): Promise<void> {
    try {
        await attempt;
    } catch (e) {
        if (isStaleBoardKey(e)) return;
        throw new Error(`${what} : refus pour clé à renouveler attendu, reçu « ${(e as Error).message} »`);
    }
    throw new Error(`${what} : accepté`);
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
 * ni ne déplace ce qu'il ne lit pas : le navigateur le porte lui-même ailleurs.
 * Quand la clé du compte change, plus rien ne s'écrit sous celle du tableau
 * avant qu'un navigateur lui en ait tiré une neuve.
 */
export const sealedScenario: SdkE2eScenario<WhiteboardRepo> = {
    id: 'sealed',
    label: 'Un tableau chiffré de bout en bout, que le serveur ne lit pas',
    passwordEncrypted: true,
    steps: [
        {
            label: 'Créer un tableau dont l’appareil tire la clé',
            run: async (ctx) => {
                const tier = await ctx.clientCipher();
                const made = await newItemKey(provider, tier, BOARD_KEY_CELL);
                const codec = codecOf(made.cipher);
                const { board } = await ctx.send<{ board: BoardSummary }>('whiteboard.add', {
                    title: '',
                    sealed: { key: made.cell, title: await codec.sealTitle(TITLE) },
                    elements: [await envelope(codec, 'e2e-text')]
                });
                ctx.defer('Supprimer le tableau chiffré', async () => {
                    try {
                        await ctx.send('whiteboard.remove', { boardId: board.id });
                    } catch (e) {
                        if ((e as { code?: string }).code !== 'not_found') throw e;
                    }
                });
                const seal = sealOf(board);
                if (board.title !== '' || seal?.key !== made.cell) throw new Error('Le tableau ne revient pas scellé');
                if (seal.kid !== tier.kid)
                    throw new Error('Le tableau ne dit pas le rang de la clé qui scelle la sienne');
                ctx.state.set('sealed', {
                    boardId: board.id,
                    codec,
                    kid: seal.kid,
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
                const { boardId, codec, kid, a } = sealedOf(ctx);
                const tier = await ctx.clientCipher();
                const fresh = await newItemKey(provider, tier, BOARD_KEY_CELL);
                const seal = { key: fresh.cell, title: await codecOf(fresh.cipher).sealTitle(TITLE) };
                const clear = { ...(await envelope(codec, 'e2e-clear')), type: 'text', text: TEXT };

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

                const joined = await ctx.send<Joined>('whiteboard.join', { boardId, clientId: a });
                if (joined.sealed?.kid !== kid || joined.sealed.stale) {
                    throw new Error('La séance ne rend pas la clé du tableau sous son rang, en état de servir');
                }
                await refused(
                    ctx.send('whiteboard.push', { boardId, clientId: a, kid, elements: [clear] }),
                    'validation',
                    'Un élément en clair'
                );
                await refused(
                    ctx.send('whiteboard.push', {
                        boardId,
                        clientId: a,
                        kid,
                        elements: [{ ...(await envelope(codec, 'e2e-extra')), text: TEXT }]
                    }),
                    'validation',
                    'Une enveloppe qui porte un champ en clair'
                );
                await refused(
                    ctx.send('whiteboard.rename', { boardId, kid, title: TITLE }),
                    'validation',
                    'Un titre en clair'
                );
                await refused(
                    ctx.send('whiteboard.setPreview', { boardId, kid, dataURL: PREVIEW }),
                    'validation',
                    'Un aperçu en clair'
                );
                await refused(
                    ctx.send('whiteboard.fileAdd', {
                        boardId,
                        kid,
                        fileId: 'e2e-clear-file',
                        mimeType: 'image/png',
                        dataURL: IMAGE_URL
                    }),
                    'validation',
                    'Une image en clair'
                );
                await refusedStale(
                    ctx.send('whiteboard.push', {
                        boardId,
                        clientId: a,
                        kid: kid + 1,
                        elements: [await envelope(codec, 'e2e-rank')]
                    }),
                    'Une enveloppe sous un autre rang que celui de la clé du tableau'
                );
                await refusedStale(
                    ctx.send('whiteboard.rename', { boardId, title: '', sealedTitle: await codec.sealTitle(TITLE) }),
                    'Un titre scellé qui ne dit pas sous quelle clé'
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
                        elements: [await envelope(codec, 'e2e-stray')]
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
                const { boardId, codec, kid, a, b } = sealedOf(ctx);
                await ctx.send('whiteboard.push', {
                    boardId,
                    clientId: a,
                    kid,
                    elements: [
                        await envelope(codec, 'e2e-text', { version: 2, versionNonce: 500 }),
                        await envelope(codec, 'e2e-image', { fileId: FILE_ID })
                    ]
                });
                const joined = await ctx.send<{
                    title: string;
                    channel: string | null;
                    sealed: { key: string; title: string } | null;
                    elements: SceneElement[];
                }>('whiteboard.join', { boardId, clientId: b });
                if (joined.channel === null) throw new Error('La séance n’ouvre pas le canal des curseurs');
                if (joined.title !== '' || joined.sealed === null) throw new Error('La séance rend un titre en clair');

                // Le second onglet repart de la cellule que le serveur lui rend.
                const mine = codecOf(
                    await openItemKey(provider, await ctx.clientCipher(), BOARD_KEY_CELL, joined.sealed.key)
                );
                if ((await mine.openTitle(joined.sealed.title)) !== TITLE) {
                    throw new Error('Le titre rendu ne s’ouvre pas sous la clé du tableau');
                }
                const text = joined.elements.find((el) => el.id === 'e2e-text');
                if (text?.type !== 'sealed' || text.version !== 2) {
                    throw new Error('Le second onglet ne reçoit pas l’enveloppe gagnante');
                }
                if ((await mine.openElement(text))?.text !== TEXT) {
                    throw new Error('L’élément rendu ne s’ouvre pas sous la clé du tableau');
                }
                const image = joined.elements.find((el) => el.id === 'e2e-image');
                const alias = codec.aliasOf(FILE_ID);
                if (image?.fileId !== alias || alias === FILE_ID || JSON.stringify(joined).includes(FILE_ID)) {
                    throw new Error('L’image voyage sous l’identifiant qui la dit');
                }
                if ((await mine.openElement(image))?.fileId !== FILE_ID || mine.aliasOf(FILE_ID) !== alias) {
                    throw new Error('Le second onglet n’apprend pas le pseudonyme de l’image');
                }

                const loser = await ctx.send<{ accepted: number }>('whiteboard.push', {
                    boardId,
                    clientId: b,
                    kid,
                    elements: [await envelope(mine, 'e2e-text', { version: 2, versionNonce: 900 })]
                });
                if (loser.accepted !== 0) throw new Error('La fusion ne suit pas la règle sur des enveloppes');
            }
        },
        {
            label: 'Une image scellée, que ni le serveur ni la modération ne voient',
            run: async (ctx) => {
                const { boardId, codec, kid } = sealedOf(ctx);
                const packed = await codec.sealFile({ id: FILE_ID, mimeType: 'image/png', dataURL: IMAGE_URL });
                if (packed === null) throw new Error('L’image ne se scelle pas');
                const input = { boardId, kid, ...packed };
                const first = await ctx.send<{ created: boolean }>('whiteboard.fileAdd', input);
                const again = await ctx.send<{ created: boolean }>('whiteboard.fileAdd', input);
                if (!first.created || again.created) throw new Error('Le second envoi aurait dû être reconnu');

                const read = await ctx.send<{ files: unknown[]; sealed: SealedFile[] }>('whiteboard.files', {
                    boardId,
                    fileIds: [packed.fileId]
                });
                const back = read.sealed[0];
                if (read.files.length !== 0 || back?.data !== packed.sealed) {
                    throw new Error('L’image ne revient pas telle que le navigateur l’a scellée');
                }
                const opened = await codec.openFile(back);
                if (opened?.id !== FILE_ID || opened.mimeType !== 'image/png' || opened.dataURL !== IMAGE_URL) {
                    throw new Error('L’image rendue ne s’ouvre pas');
                }
                if ((await codec.openFile({ ...back, id: 'autre-image' })) !== null) {
                    throw new Error('L’image s’ouvre à la place d’une autre');
                }

                const row = await ctx.repo.files.find(boardId, packed.fileId);
                if (row?.mime !== SEALED_MIME) throw new Error('La ligne de l’image dit son type');
            }
        },
        {
            label: 'Renommer et poser un aperçu, scellés eux aussi',
            run: async (ctx) => {
                const { boardId, codec, kid } = sealedOf(ctx);
                await ctx.send('whiteboard.rename', {
                    boardId,
                    kid,
                    title: '',
                    sealedTitle: await codec.sealTitle(`${TITLE} (bis)`)
                });
                await ctx.send('whiteboard.setPreview', { boardId, kid, sealed: await codec.sealPreview(PREVIEW) });
                const { boards } = await ctx.send<{ boards: BoardSummary[] }>('whiteboard.list', {});
                const mine = boards.find((board) => board.id === boardId);
                const listed = mine && sealOf(mine);
                if (!mine || !listed || mine.title !== '' || !mine.hasPreview) {
                    throw new Error('La liste ne montre pas le tableau scellé et son aperçu');
                }
                if ((await codec.openTitle(listed.title)) !== `${TITLE} (bis)`) {
                    throw new Error('Le titre renommé ne s’ouvre pas');
                }
                const read = await ctx.send<{
                    previews: unknown[];
                    sealed: { boardId: number; preview: string }[];
                }>('whiteboard.previews', { boardIds: [boardId] });
                if (read.previews.length !== 0 || read.sealed.length !== 1) {
                    throw new Error('L’aperçu ne revient pas scellé');
                }
                if ((await codec.openPreview(read.sealed[0]?.preview ?? '')) !== PREVIEW) {
                    throw new Error('L’aperçu rendu ne s’ouvre pas');
                }
            }
        },
        {
            label: 'Vérifier que la base ne garde que des enveloppes',
            run: async (ctx) => {
                const { boardId, codec, a, b } = sealedOf(ctx);
                await ctx.send('whiteboard.leave', { boardId, clientId: a });
                await ctx.send('whiteboard.leave', { boardId, clientId: b });

                const row = await ctx.repo.boards.findById(boardId);
                const scene = await ctx.repo.boards.loadScene(boardId);
                const [preview] = await ctx.repo.boards.previews([boardId]);
                if (row === null || scene === null || preview === undefined)
                    throw new Error('Tableau introuvable en base');
                if (!row.board_key?.startsWith('S1.'))
                    throw new Error('La clé du tableau n’est pas une cellule scellée');
                if (row.key_kid !== sealedKid(row.board_key)) {
                    throw new Error('La ligne ne garde pas le rang de la clé qui a vu naître celle du tableau');
                }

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
                for (const secret of [TITLE, TEXT, PREVIEW, FILE_ID]) {
                    if (everything.includes(secret)) throw new Error('Un clair se lit en base');
                }
                if (elements.some((el) => el.type !== 'sealed' || 'text' in el)) {
                    throw new Error('Un élément en base n’est pas une enveloppe');
                }

                const file = await ctx.repo.files.find(boardId, codec.aliasOf(FILE_ID));
                if (file === null) throw new Error('Ligne de l’image absente');
                const parts: Buffer[] = [];
                for await (const part of whiteboard().objects.get(file.object_key)) parts.push(part);
                if (Buffer.concat(parts).includes(IMAGE)) throw new Error('L’image se lit dans le magasin');
            }
        },
        {
            label: 'La clé du compte change : celle du tableau ne scelle plus rien, un onglet lui en tire une neuve',
            timeoutMs: 40_000,
            run: async (ctx) => {
                const { boardId, codec, kid, a, b } = sealedOf(ctx);
                const seat = { boardId, clientId: a };
                const rival = { boardId, clientId: b };
                const former = await ctx.repo.files.find(boardId, codec.aliasOf(FILE_ID));
                if (former === null) throw new Error('Ligne de l’image absente');
                const replay = async () => ({
                    ...seat,
                    kid,
                    elements: [await envelope(codec, 'e2e-text', { version: 2, versionNonce: 900 })]
                });

                await ctx.send('whiteboard.join', seat);
                const idle = await ctx.send<{ state: string }>('whiteboard.rekeyBegin', seat);
                if (idle.state !== 'fresh') throw new Error('Une clé qui vaut se dit à renouveler');

                await ctx.renewClientKey();
                const tier = await ctx.clientCipher();
                if (tier.kid === kid) throw new Error('La clé du compte n’a pas changé');

                // Assise avant le changement, la séance l'apprend d'elle-même en dessinant.
                await ctx.waitFor(
                    async () =>
                        ctx.send('whiteboard.push', await replay()).then(
                            () => false,
                            (e: unknown) => {
                                if (isStaleBoardKey(e)) return true;
                                throw e;
                            }
                        ),
                    { timeoutMs: 15_000, intervalMs: 500, what: 'le refus d’une poussée sous la clé à renouveler' }
                );
                const stale = await ctx.send<Joined>('whiteboard.join', seat);
                if (stale.sealed?.kid !== kid || !stale.sealed.stale) {
                    throw new Error('La séance ne dit pas la clé du tableau à renouveler');
                }
                await refusedStale(
                    ctx.send('whiteboard.rename', {
                        boardId,
                        kid,
                        title: '',
                        sealedTitle: await codec.sealTitle(TITLE)
                    }),
                    'Un titre sous la clé à renouveler'
                );
                await refusedStale(
                    ctx.send('whiteboard.setPreview', { boardId, kid, sealed: await codec.sealPreview(PREVIEW) }),
                    'Un aperçu sous la clé à renouveler'
                );
                const late = await codec.sealFile({ id: 'e2e-late-file', mimeType: 'image/png', dataURL: IMAGE_URL });
                if (late === null) throw new Error('L’image ne se scelle pas');
                await refusedStale(
                    ctx.send('whiteboard.fileAdd', { boardId, kid, ...late }),
                    'Une image sous la clé à renouveler'
                );

                await ctx.send('whiteboard.join', rival);
                const outcome = await rekeyBoard(
                    {
                        begin: () => ctx.send('whiteboard.rekeyBegin', seat),
                        files: (fileIds) => ctx.send('whiteboard.files', { boardId, fileIds }),
                        file: (image) => ctx.send('whiteboard.rekeyFile', { ...seat, ...image }),
                        commit: (input) => ctx.send('whiteboard.rekey', { ...seat, ...input })
                    },
                    async (cell) => {
                        // Le tour est pris : le second onglet attend son issue.
                        const turn = await ctx.send<{ state: string }>('whiteboard.rekeyBegin', rival);
                        if (turn.state !== 'busy') throw new Error('Deux onglets renouvellent la clé à la fois');
                        return codecOf(await openItemKey(provider, tier, BOARD_KEY_CELL, cell));
                    },
                    async () => {
                        const made = await newItemKey(provider, tier, BOARD_KEY_CELL);
                        return { key: made.cell, codec: codecOf(made.cipher) };
                    }
                );
                if (outcome.state !== 'done' || outcome.kid !== tier.kid) {
                    throw new Error('La clé neuve du tableau n’est pas posée sous la clé courante du compte');
                }
                const next = outcome.codec;

                await refusedStale(ctx.send('whiteboard.push', await replay()), 'Une poussée sous l’ancienne clé');
                const again = await ctx.send<{ state: string }>('whiteboard.rekeyBegin', rival);
                if (again.state !== 'fresh') throw new Error('La clé neuve se dit encore à renouveler');
                const back = await ctx.send<Joined>('whiteboard.join', rival);
                if (back.sealed?.key !== outcome.key || back.sealed.kid !== tier.kid || back.sealed.stale) {
                    throw new Error('Le second onglet ne reçoit pas la clé neuve');
                }
                await ctx.send('whiteboard.push', {
                    ...rival,
                    kid: outcome.kid,
                    elements: [await envelope(next, 'e2e-text', { version: 3 })]
                });
                await ctx.send('whiteboard.leave', seat);
                await ctx.send('whiteboard.leave', rival);

                // En base : tout ce que l'ancienne clé ouvrait est sous la neuve, et sous elle seule.
                const row = await ctx.repo.boards.findById(boardId);
                const scene = await ctx.repo.boards.loadScene(boardId);
                const [preview] = await ctx.repo.boards.previews([boardId]);
                if (row === null || scene === null || preview === undefined)
                    throw new Error('Tableau introuvable en base');
                if (row.board_key !== outcome.key || row.key_kid !== tier.kid) {
                    throw new Error('La ligne ne garde pas la clé neuve et son rang');
                }
                const server = whiteboard().cipherFor(row.workspace_id);
                const elements = await openScene(server, scene.scene);
                if (elements === null || elements.length !== 2) throw new Error('La scène ne se relit pas en base');
                for (const el of elements) {
                    if ((await codec.openElement(el)) !== null) throw new Error('Un élément reste sous l’ancienne clé');
                }
                const text = elements.find((el) => el.id === 'e2e-text');
                const image = elements.find((el) => el.id === 'e2e-image');
                if (!text || (await next.openElement(text))?.text !== TEXT || text.version !== 3) {
                    throw new Error('Le texte ne s’ouvre pas sous la clé neuve');
                }
                const alias = next.aliasOf(FILE_ID);
                if (alias === former.file_id || image?.fileId !== alias) {
                    throw new Error('L’image garde le pseudonyme que l’ancienne clé lui donnait');
                }
                if ((await next.openElement(image))?.fileId !== FILE_ID) {
                    throw new Error('L’image ne retrouve pas son identifiant sous la clé neuve');
                }
                const title = await openTitle(server, row.content);
                const shown = (await server.tryDecrypt(preview.preview)) ?? '';
                if ((await next.openTitle(title)) !== `${TITLE} (bis)` || (await next.openPreview(shown)) !== PREVIEW) {
                    throw new Error('Le titre ou l’aperçu ne s’ouvre pas sous la clé neuve');
                }
                if ((await codec.openTitle(title)) !== null || (await codec.openPreview(shown)) !== null) {
                    throw new Error('Le titre ou l’aperçu reste sous l’ancienne clé');
                }

                const rows = await ctx.repo.files.listOf(boardId);
                if (rows.length !== 1 || rows[0]?.file_id !== alias || rows[0].orphaned_at !== null) {
                    throw new Error('Le tableau ne garde pas la seule image rescellée');
                }
                if ((await whiteboard().objects.head(former.object_key)) !== null) {
                    throw new Error('L’image scellée sous l’ancienne clé est restée dans le magasin');
                }
                const read = await ctx.send<{ sealed: SealedFile[] }>('whiteboard.files', {
                    boardId,
                    fileIds: [alias]
                });
                const opened = read.sealed[0] && (await next.openFile(read.sealed[0]));
                if (!opened || opened.id !== FILE_ID || opened.dataURL !== IMAGE_URL) {
                    throw new Error('L’image rescellée ne s’ouvre pas sous la clé neuve');
                }
                ctx.state.set('sealed', { boardId, codec: next, kid: outcome.kid, a, b } satisfies Sealed);
                return `Clé ${kid} du compte remplacée par la ${tier.kid}`;
            }
        },
        {
            label: 'Ni projeté, ni lu pour une copie, ni déplacé par le serveur',
            run: async (ctx) => {
                const { boardId, codec } = sealedOf(ctx);
                const ref = { feature: 'whiteboard', itemId: String(boardId) };
                const { workspace } = await ctx.send<{ workspace: { id: number } }>('workspace.add', {
                    name: 'Essai tableau chiffré'
                });
                ctx.defer('Supprimer le second espace', async () => {
                    await ctx.send('workspace.delete', { workspaceId: workspace.id });
                });
                const there = { workspaceId: workspace.id };

                const state = await ctx.send<{ blocker: string | null; carried: boolean }>('share.get', ref);
                if (state.blocker !== 'item') throw new Error(`Le partage s’offre (${state.blocker ?? 'aucun motif'})`);
                if (!state.carried) throw new Error('L’écran n’apprend pas que le navigateur porte ce tableau');
                await refused(
                    ctx.send('share.set', { ...ref, workspaceId: workspace.id, shared: true }),
                    'validation',
                    'La projection dans un autre espace'
                );
                const plan = await ctx.send<{ blockers: string[]; byClient: boolean; tier: string }>(
                    'share.copyPlan',
                    ref
                );
                if (plan.blockers.length > 0 || !plan.byClient || plan.tier !== 'client') {
                    throw new Error('Le plan ne confie pas la copie au navigateur');
                }
                await refused(ctx.send('share.copyExport', ref), 'validation', 'La lecture pour copie');
                const move = await ctx.send<{ blockers: string[] }>('share.movePreview', {
                    ...ref,
                    workspaceId: workspace.id
                });
                if (move.blockers.length === 0) throw new Error('Le déplacement s’offre');
                await refused(ctx.send('whiteboard.duplicate', { boardId }), 'validation', 'La duplication');

                // Un espace partagé dont le serveur garde la clé de l'étage : aucun tableau scellé n'y naît.
                const list = await ctx.send<{ sealable: boolean }>('whiteboard.list', {}, there);
                if (list.sealable) {
                    throw new Error('Un espace dont le serveur garde la clé se dit ouvert aux tableaux chiffrés');
                }
                const shared = await newItemKey(provider, await ctx.clientCipher(there), BOARD_KEY_CELL);
                await refused(
                    ctx.send(
                        'whiteboard.add',
                        { title: '', sealed: { key: shared.cell, title: await codec.sealTitle(TITLE) } },
                        there
                    ),
                    'validation',
                    'Un tableau chiffré là où le serveur garde la clé'
                );
                ctx.state.set('elsewhere', workspace.id);
            }
        },
        {
            label: 'Le navigateur le porte dans l’espace partagé, où il arrive ordinaire',
            run: async (ctx) => {
                const { boardId } = sealedOf(ctx);
                const there = { workspaceId: ctx.state.get('elsewhere') as number };
                const tier = await ctx.clientCipher();
                const source = await openSealedBoard(portOf(ctx), boardId, async (key) =>
                    codecOf(await openItemKey(provider, tier, BOARD_KEY_CELL, key))
                );
                let copy: BoardSummary;
                try {
                    copy = await writeBoard(portOf(ctx, there), source.draft, null);
                } finally {
                    await source.leave();
                }
                if (copy.sealed !== null || copy.title !== `${TITLE} (bis)`) {
                    throw new Error('La copie n’arrive pas en tableau ordinaire, sous son titre');
                }
                const seat = { boardId: copy.id, clientId: randomUUID() };
                const joined = await ctx.send<{ elements: SceneElement[] }>('whiteboard.join', seat, there);
                await ctx.send('whiteboard.leave', seat, there);
                if (joined.elements.find((el) => el.id === 'e2e-text')?.text !== TEXT) {
                    throw new Error('Le texte porté ne se lit pas à l’arrivée');
                }
                const read = await ctx.send<{ files: BoardFile[] }>(
                    'whiteboard.files',
                    { boardId: copy.id, fileIds: [FILE_ID] },
                    there
                );
                if (read.files[0]?.dataURL !== IMAGE_URL) throw new Error('L’image portée ne se lit pas à l’arrivée');
                const shown = await ctx.send<{ previews: { dataURL: string }[] }>(
                    'whiteboard.previews',
                    { boardIds: [copy.id] },
                    there
                );
                if (shown.previews[0]?.dataURL !== PREVIEW) throw new Error('L’aperçu n’a pas suivi le tableau');

                // L'original reste scellé, chez lui.
                const { boards } = await ctx.send<{ boards: BoardSummary[] }>('whiteboard.list', {});
                if (boards.find((board) => board.id === boardId)?.sealed == null) {
                    throw new Error('L’original a changé');
                }
                await ctx.send('whiteboard.remove', { boardId: copy.id }, there);
            }
        },
        {
            label: 'Pour l’export du compte, le navigateur écrit son .excalidraw, images comprises ou non',
            run: async (ctx) => {
                const { boardId } = sealedOf(ctx);
                const tier = await ctx.clientCipher();
                const written = async (withImages: boolean) => {
                    const source = await openSealedBoard(portOf(ctx), boardId, async (key) =>
                        codecOf(await openItemKey(provider, tier, BOARD_KEY_CELL, key))
                    );
                    try {
                        const parts: Buffer[] = [];
                        for await (const chunk of draftFile(source.draft, 1_700_000_000_000, withImages)) {
                            parts.push(Buffer.from(chunk));
                        }
                        return JSON.parse(Buffer.concat(parts).toString('utf8')) as {
                            type: string;
                            elements: SceneElement[];
                            files: Record<string, { dataURL: string; mimeType: string }>;
                        };
                    } finally {
                        await source.leave();
                    }
                };
                const full = await written(true);
                if (full.type !== 'excalidraw' || full.elements.find((el) => el.id === 'e2e-text')?.text !== TEXT) {
                    throw new Error('Le fichier ne porte pas le texte du tableau');
                }
                if (full.elements.find((el) => el.type === 'image')?.fileId !== FILE_ID) {
                    throw new Error('L’image du fichier n’a pas retrouvé son identifiant d’origine');
                }
                if (full.files[FILE_ID]?.dataURL !== IMAGE_URL || Object.keys(full.files).length !== 1) {
                    throw new Error('Le fichier ne porte pas l’image du tableau');
                }
                const light = await written(false);
                if (Object.keys(light.files).length !== 0 || light.elements.length !== full.elements.length) {
                    throw new Error('Sans les images, le fichier doit garder la scène et elle seule');
                }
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
