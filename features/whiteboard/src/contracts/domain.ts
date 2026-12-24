import { sealedCellSchema, userColorSchema } from '@deveye/types';
import { isItemSealed } from '@deveye/types/crypto';
import { z } from 'zod';

export const WHITEBOARD_TITLE_MAX = 200;
/** Le JSON de la scène en clair : le même plafond pour toutes les offres. */
export const SCENE_MAX_BYTES = 8 * 1024 * 1024;
export const SCENE_MAX_ELEMENTS = 20_000;
/** Une image décodée : la limite qu'Excalidraw applique déjà à ce qu'on colle. */
export const FILE_MAX_BYTES = 4 * 1024 * 1024;
/** Un aperçu en data URL : une vignette, pas une exportation. */
export const PREVIEW_MAX_CHARS = 128 * 1024;
/** Ce qu'une réponse de `whiteboard.files` porte au plus, une image comprise quoi qu'il arrive. */
export const FILES_BATCH_CHARS = 4 * 1024 * 1024;
export const PUSH_MAX_ELEMENTS = 500;
export const ELEMENT_MAX_CHARS = 512 * 1024;
/** Un élément supprimé se garde ce temps pour qu'un pair en retard ne le ressuscite pas. */
export const TOMBSTONE_TTL_MS = 24 * 3_600_000;

export const fileMimeSchema = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml']);
export type WhiteboardFileMime = z.infer<typeof fileMimeSchema>;

/** Un SHA-1 en hexadécimal par défaut, un nanoid sans contexte sécurisé. */
export const fileIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const boardIdSchema = z.number().int().positive();
export const clientIdSchema = z.uuid();

// ── Un tableau scellé ──────────────────────────────────────────────────────
// Chiffré de bout en bout : le navigateur tire une clé pour le tableau, la
// garde en cellule de son étage, et scelle sous elle le titre, chaque élément,
// l'aperçu et les images. Le serveur n'en vérifie que la forme.

/** Ce qu'un clair de `bytes` octets pèse une fois scellé et écrit en base64url. */
const sealedChars = (bytes: number): number => 3 + Math.ceil(((bytes + 28) * 4) / 3);

const itemSealed = (maxChars: number) =>
    z.string().max(maxChars).refine(isItemSealed, 'Ce contenu n’est pas scellé par le navigateur');

/** Le libellé de chaque partie, tel que le navigateur le passe au chiffre du tableau. */
export const BOARD_KEY_CELL = 'boardKey';
export const SEALED_TITLE = 'title';
export const SEALED_ELEMENT = 'element';
export const SEALED_PREVIEW = 'preview';
/** Lié à l'identifiant de l'image : une image mise à la place d'une autre ne s'ouvre pas. */
export const SEALED_FILE = 'file';
/** Une trame des curseurs : la position d'un participant, ou le texte de sa bulle. */
export const SEALED_LIVE = 'live';

export const sealedTitleSchema = itemSealed(sealedChars(WHITEBOARD_TITLE_MAX * 3));
export const sealedPreviewSchema = itemSealed(sealedChars(PREVIEW_MAX_CHARS));
/** L'image, son type et le sceau. */
export const SEALED_FILE_MAX_BYTES = FILE_MAX_BYTES + 256;

/** La clé du tableau, scellée par le navigateur, et son titre scellé sous elle, tels qu'il les envoie. */
export const boardSealSchema = z.object({ key: sealedCellSchema, title: sealedTitleSchema });
/**
 * Les mêmes, tels que le serveur les garde. Un titre vide : son enveloppe ne
 * s'ouvre plus. `kid` : le rang de la clé d'étage sous laquelle celle du
 * tableau a été tirée, que chaque écriture scellée redit.
 */
export const storedBoardSealSchema = z.object({
    key: z.string(),
    title: z.string(),
    kid: z.number().int().nonnegative()
});
export type BoardSeal = z.infer<typeof storedBoardSealSchema>;
/**
 * Ce qu'une entrée en séance en rend. `stale` : la clé d'étage a changé depuis
 * que celle du tableau a été tirée (un membre est parti, ou le serveur l'a
 * gardée un temps). Le tableau se lit encore, et ne reçoit plus rien avant
 * qu'un navigateur lui ait tiré une clé neuve.
 */
export const joinedBoardSealSchema = storedBoardSealSchema.extend({ stale: z.boolean() });

/**
 * Ce qu'un refus `conflict` porte quand une écriture arrive sous une clé de
 * tableau qui ne vaut plus : elle a changé, ou doit changer d'abord. Le
 * navigateur renouvelle la clé s'il le peut, relit le tableau et rescelle.
 */
export const STALE_BOARD_KEY = { staleBoardKey: true } as const;

export function isStaleBoardKey(error: unknown): boolean {
    const refusal = error as { code?: unknown; details?: unknown } | null;
    return (
        typeof refusal === 'object' &&
        refusal !== null &&
        refusal.code === 'conflict' &&
        (refusal.details as { staleBoardKey?: unknown } | null | undefined)?.staleBoardKey === true
    );
}
/** Ce qu'une liste en rend. Sous une session verrouillée, pas même les enveloppes : l'écran propose de déverrouiller. */
export const listedBoardSealSchema = z.union([storedBoardSealSchema, z.object({ locked: z.literal(true) })]);

/**
 * Un élément de scène tel qu'Excalidraw le produit. Seuls les champs que la
 * fusion lit sont vérifiés ; le reste traverse tel quel, scellé avec la scène.
 */
export const sceneElementSchema = z.looseObject({
    id: z.string().min(1).max(64),
    type: z.string().min(1).max(32),
    version: z.number().int().min(1),
    versionNonce: z.number().int(),
    isDeleted: z.boolean(),
    index: z.string().max(256).nullable().optional(),
    updated: z.number(),
    fileId: fileIdSchema.nullable().optional()
});
export type SceneElement = z.infer<typeof sceneElementSchema>;

export const SEALED_ELEMENT_TYPE = 'sealed';

/**
 * Ce qu'un tableau scellé garde d'un élément : ce que la fusion lit, et
 * l'élément entier scellé par le navigateur. `fileId` y est un pseudonyme tiré
 * par le navigateur. Stricte : aucun autre champ en clair ne passe.
 */
export const sealedElementSchema = z.strictObject({
    id: z.string().min(1).max(64),
    type: z.literal(SEALED_ELEMENT_TYPE),
    version: z.number().int().min(1),
    versionNonce: z.number().int(),
    isDeleted: z.boolean(),
    index: z.string().max(256).nullable().optional(),
    updated: z.number(),
    fileId: fileIdSchema.nullable().optional(),
    sealed: itemSealed(ELEMENT_MAX_CHARS)
});
export type SealedElement = z.infer<typeof sealedElementSchema>;

/** L'élément a-t-il la forme que ce tableau reçoit : une enveloppe s'il est scellé, tout sauf elle sinon. */
export function fitsBoard(el: SceneElement, sealed: boolean): boolean {
    return sealed ? sealedElementSchema.safeParse(el).success : el.type !== SEALED_ELEMENT_TYPE;
}

/** Un fond tel que le sélecteur d'Excalidraw l'écrit : hexadécimal, ou un nom de couleur. */
export const backgroundSchema = z.string().regex(/^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20})$/);
export const boardThemeSchema = z.enum(['light', 'dark']);

/** Commune à tous les participants. `null` : le fond d'Excalidraw, le thème du profil de chacun. */
export const appearanceSchema = z.object({
    background: backgroundSchema.nullable(),
    theme: boardThemeSchema.nullable()
});
export type BoardAppearance = z.infer<typeof appearanceSchema>;

export const boardSummarySchema = z.object({
    id: z.number().int(),
    title: z.string(),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
    updatedBy: z.number().int().nullable(),
    /** Scène, aperçu et images : ce que le quota compte. */
    byteSize: z.number().int().nonnegative(),
    hasPreview: z.boolean(),
    /** Change à chaque aperçu enregistré : la grille ne relit que ceux qui ont bougé. */
    previewVersion: z.number().int().nonnegative(),
    /** Projeté depuis un autre espace. */
    foreign: z.boolean(),
    /** L'aperçu se renverse comme le canevas : selon ce thème, sinon celui de DevEye. */
    theme: boardThemeSchema.nullable(),
    background: backgroundSchema.nullable(),
    /** Un tableau scellé : `title` est vide, le navigateur ouvre celui-ci. `null` : un tableau ordinaire. */
    sealed: listedBoardSealSchema.nullable()
});
export type BoardSummary = z.infer<typeof boardSummarySchema>;

export const whiteboardUsageSchema = z.object({ used: z.number(), limit: z.number() }).nullable();

export const peerSchema = z.object({
    clientId: clientIdSchema,
    /** La connexion dont DevEye dessine le curseur ; `null` hors socket (un test). */
    connId: z.string().min(1).nullable(),
    userId: z.number().int(),
    name: z.string(),
    color: userColorSchema,
    canWrite: z.boolean()
});
export type WhiteboardPeer = z.infer<typeof peerSchema>;

/**
 * Ce qu'un participant montre aux autres en plus de son curseur, que DevEye
 * transporte et dessine : ce qu'il a sélectionné, et son laser allumé.
 */
export const presenceSchema = z.object({
    selectedIds: z.array(z.string().max(64)).max(PUSH_MAX_ELEMENTS),
    laser: z.boolean()
});
export type WhiteboardPresence = z.infer<typeof presenceSchema>;

export const boardFileSchema = z.object({
    id: fileIdSchema,
    mimeType: fileMimeSchema,
    dataURL: z.string(),
    created: z.number().int()
});
export type BoardFile = z.infer<typeof boardFileSchema>;

/** L'image d'un tableau scellé : les octets scellés par le navigateur, en base64. Son type est dedans. */
export const sealedFileSchema = z.object({ id: fileIdSchema, data: z.string(), created: z.number().int() });
export type SealedFile = z.infer<typeof sealedFileSchema>;

// ── Les trames poussées aux participants d'une séance ─────────────────────

export const WHITEBOARD_ELEMENTS_EVENT = 'whiteboard.elements';
export const WHITEBOARD_PRESENCE_EVENT = 'whiteboard.presence';
export const WHITEBOARD_PEERS_EVENT = 'whiteboard.peers';
export const WHITEBOARD_SAVED_EVENT = 'whiteboard.saved';
export const WHITEBOARD_FILE_EVENT = 'whiteboard.fileAdded';
export const WHITEBOARD_CLOSED_EVENT = 'whiteboard.closed';
export const WHITEBOARD_APPEARANCE_EVENT = 'whiteboard.appearance';
/** La clé du tableau vient de changer : chaque participant reprend sa place, et rouvre la clé neuve. */
export const WHITEBOARD_REKEYED_EVENT = 'whiteboard.rekeyed';

/** L'émetteur d'éléments venus de la base (un autre serveur) plutôt que d'un participant. */
export const SERVER_ORIGIN = '00000000-0000-4000-8000-000000000000';

/** Numérotée : un trou dit qu'une trame s'est perdue, et le client rejoint la séance. */
export const elementsFrameSchema = z.object({
    boardId: boardIdSchema,
    seq: z.number().int(),
    from: clientIdSchema,
    elements: z.array(sceneElementSchema)
});

export const presenceFrameSchema = presenceSchema.extend({ boardId: boardIdSchema, clientId: clientIdSchema });

export const peersFrameSchema = z.object({ boardId: boardIdSchema, peers: z.array(peerSchema) });

export const savedFrameSchema = z.object({
    boardId: boardIdSchema,
    at: z.number().int(),
    /** `null` : écrit. Sinon la raison, que la pastille d'état dit. */
    failure: z.enum(['tooLarge', 'error']).nullable()
});

export const fileFrameSchema = z.object({ boardId: boardIdSchema, fileId: fileIdSchema });

export const appearanceFrameSchema = appearanceSchema.extend({ boardId: boardIdSchema });

/** `by` : le siège qui a posé la clé neuve, qui la tient déjà. */
export const rekeyedFrameSchema = z.object({ boardId: boardIdSchema, by: clientIdSchema });

export const closedFrameSchema = z.object({
    boardId: boardIdSchema,
    reason: z.enum(['removed', 'moved', 'revoked'])
});
