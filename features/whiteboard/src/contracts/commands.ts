import { sealedCellSchema } from '@deveye/types';
import { z } from 'zod';

import {
    appearanceSchema,
    boardFileSchema,
    boardIdSchema,
    boardSealSchema,
    boardSummarySchema,
    clientIdSchema,
    fileIdSchema,
    fileMimeSchema,
    joinedBoardSealSchema,
    peerSchema,
    presenceSchema,
    PREVIEW_MAX_CHARS,
    PUSH_MAX_ELEMENTS,
    SCENE_MAX_ELEMENTS,
    sceneElementSchema,
    SEALED_FILE_MAX_BYTES,
    sealedFileSchema,
    sealedPreviewSchema,
    sealedTitleSchema,
    whiteboardUsageSchema,
    WHITEBOARD_TITLE_MAX
} from './domain';

const title = z.string().trim().max(WHITEBOARD_TITLE_MAX);
/** Le rang sous lequel le navigateur tient la clé du tableau : absent pour un tableau ordinaire. */
const kid = z.number().int().nonnegative().optional();
/** Les octets qu'un navigateur a scellés, en base64. */
const sealedFile = z.string().max(Math.ceil(SEALED_FILE_MAX_BYTES / 3) * 4);

/** Les tableaux de l'espace et ceux qui y sont projetés, sans leur scène. */
export const whiteboardList = {
    command: 'whiteboard.list' as const,
    input: z.object({}),
    output: z.object({
        boards: z.array(boardSummarySchema),
        usage: whiteboardUsageSchema,
        /**
         * Un tableau scellé peut naître ici : le serveur ne garde pas la clé
         * de l'étage (un compte chiffré par mot de passe dans son espace, un
         * espace partagé dont les tableaux sont de bout en bout), et ne les
         * interdit pas.
         */
        sealable: z.boolean()
    })
};

export const whiteboardCount = {
    command: 'whiteboard.count' as const,
    input: z.object({}),
    output: z.object({ count: z.number().int().nonnegative() })
};

/**
 * Un tableau neuf, vide ou importé d'un `.excalidraw`. `filesBytes` annonce les
 * images qui suivront (`fileAdd`), pour refuser l'import avant le premier envoi.
 * Avec `sealed`, le tableau naît scellé et le reste : `title` est vide, et les
 * éléments sont des enveloppes.
 */
export const whiteboardAdd = {
    command: 'whiteboard.add' as const,
    input: z.object({
        title,
        elements: z.array(sceneElementSchema).max(SCENE_MAX_ELEMENTS).optional(),
        filesBytes: z.number().int().nonnegative().optional(),
        appearance: appearanceSchema.optional(),
        sealed: boardSealSchema.optional()
    }),
    output: z.object({ board: boardSummarySchema })
};

/** Sur un tableau scellé, `title` est vide, `sealedTitle` porte le titre et `kid` dit sous quelle clé. */
export const whiteboardRename = {
    command: 'whiteboard.rename' as const,
    input: z.object({ boardId: boardIdSchema, title, sealedTitle: sealedTitleSchema.optional(), kid }),
    output: z.object({ board: boardSummarySchema })
};

/** Une copie dans l'espace actif, images comprises. */
export const whiteboardDuplicate = {
    command: 'whiteboard.duplicate' as const,
    input: z.object({ boardId: boardIdSchema }),
    output: z.object({ board: boardSummarySchema })
};

export const whiteboardRemove = {
    command: 'whiteboard.remove' as const,
    input: z.object({ boardId: boardIdSchema }),
    output: z.object({ boardId: boardIdSchema })
};

/** `sealed` : les aperçus des tableaux scellés, que le navigateur ouvre. */
export const whiteboardPreviews = {
    command: 'whiteboard.previews' as const,
    input: z.object({ boardIds: z.array(boardIdSchema).max(50) }),
    output: z.object({
        previews: z.array(z.object({ boardId: boardIdSchema, dataURL: z.string() })),
        sealed: z.array(z.object({ boardId: boardIdSchema, preview: z.string() }))
    })
};

/** `dataURL` pour un tableau ordinaire, `sealed` et `kid` pour un tableau scellé : l'un ou l'autre. */
export const whiteboardSetPreview = {
    command: 'whiteboard.setPreview' as const,
    input: z.object({
        boardId: boardIdSchema,
        dataURL: z
            .string()
            .max(PREVIEW_MAX_CHARS)
            .regex(/^data:image\/(png|webp);base64,[A-Za-z0-9+/]+=*$/)
            .optional(),
        sealed: sealedPreviewSchema.optional(),
        kid
    }),
    output: z.object({ boardId: boardIdSchema })
};

/** Ce qui est absent reste tel quel : deux participants qui changent l'un le fond, l'autre le thème, ne s'écrasent pas. */
export const whiteboardSetAppearance = {
    command: 'whiteboard.setAppearance' as const,
    input: appearanceSchema.partial().extend({ boardId: boardIdSchema }),
    output: z.object({ boardId: boardIdSchema })
};

/**
 * Idempotent : une image déjà là répond `created: false`. `mimeType` et
 * `dataURL` pour un tableau ordinaire ; `sealed` et `kid` pour un tableau
 * scellé, les octets scellés par le navigateur, en base64.
 */
export const whiteboardFileAdd = {
    command: 'whiteboard.fileAdd' as const,
    input: z.object({
        boardId: boardIdSchema,
        fileId: fileIdSchema,
        mimeType: fileMimeSchema.optional(),
        dataURL: z.string().optional(),
        sealed: sealedFile.optional(),
        kid
    }),
    output: z.object({ fileId: fileIdSchema, created: z.boolean() })
};

/**
 * Des images par leur id. Au-delà du budget d'une réponse, le reste est dans
 * `more`, à redemander ; `missing` n'existe pas (ou plus) sur ce tableau. Celles
 * d'un tableau scellé sont dans `sealed`.
 */
export const whiteboardFiles = {
    command: 'whiteboard.files' as const,
    input: z.object({ boardId: boardIdSchema, fileIds: z.array(fileIdSchema).max(500) }),
    output: z.object({
        files: z.array(boardFileSchema),
        sealed: z.array(sealedFileSchema),
        missing: z.array(fileIdSchema),
        more: z.array(fileIdSchema)
    })
};

// ── La séance en direct ────────────────────────────────────────────────────

/** Entrer dans la séance du tableau : la scène telle que le serveur la tient. */
export const whiteboardJoin = {
    command: 'whiteboard.join' as const,
    input: z.object({ boardId: boardIdSchema, clientId: clientIdSchema }),
    output: z.object({
        seq: z.number().int(),
        title: z.string(),
        elements: z.array(sceneElementSchema),
        fileIds: z.array(fileIdSchema),
        peers: z.array(peerSchema),
        canWrite: z.boolean(),
        appearance: appearanceSchema,
        /** L'offre du propriétaire est pleine : seules les poussées qui n'agrandissent pas passent. */
        overQuota: z.boolean(),
        /**
         * Le canal où DevEye fait circuler les curseurs de ce tableau ; `null`
         * hors socket, et sur un tableau scellé : la trace d'un curseur est le
         * trait qu'il dessine.
         */
        channel: z.string().nullable(),
        /** Un tableau scellé : `title` est vide, et les éléments sont des enveloppes. */
        sealed: joinedBoardSealSchema.nullable()
    })
};

export const whiteboardLeave = {
    command: 'whiteboard.leave' as const,
    input: z.object({ boardId: boardIdSchema, clientId: clientIdSchema }),
    output: z.object({})
};

/** Les éléments changés depuis le dernier envoi. Sans `mutates` : chaque trait relirait la liste chez tous. */
export const whiteboardPush = {
    command: 'whiteboard.push' as const,
    input: z.object({
        boardId: boardIdSchema,
        clientId: clientIdSchema,
        elements: z.array(sceneElementSchema).min(1).max(PUSH_MAX_ELEMENTS),
        kid
    }),
    output: z.object({
        seq: z.number().int(),
        accepted: z.number().int(),
        /** Ce qui agrandissait la scène a été écarté : l'offre est pleine, ou le tableau au plafond. */
        refused: z.enum(['quota', 'tooLarge']).nullable()
    })
};

/** Posté sans réponse attendue, à chaque changement ; vaut aussi signe de vie toutes les quelques secondes. */
export const whiteboardPresence = {
    command: 'whiteboard.presence' as const,
    input: presenceSchema.extend({ boardId: boardIdSchema, clientId: clientIdSchema }),
    output: z.object({})
};

// ── Le renouvellement de la clé d'un tableau scellé ────────────────────────
// Le navigateur d'un participant qui peut écrire tire une clé neuve et rescelle
// tout sous elle. Il prend le tour, envoie les images une à une, puis pose le
// reste d'un seul geste. La séance ne reçoit rien entre-temps.

/**
 * Prend le tour, et rend ce qu'il y a à resceller, tel que la séance le tient.
 * `fresh` : la clé du tableau vaut encore, ou un autre vient de la renouveler.
 * `busy` : un autre navigateur s'en occupe, jusqu'à `until` au plus (ms).
 */
export const whiteboardRekeyBegin = {
    command: 'whiteboard.rekeyBegin' as const,
    input: z.object({ boardId: boardIdSchema, clientId: clientIdSchema }),
    output: z.discriminatedUnion('state', [
        z.object({ state: z.literal('fresh') }),
        z.object({ state: z.literal('busy'), until: z.number().int() }),
        z.object({
            state: z.literal('open'),
            key: z.string(),
            title: z.string(),
            preview: z.string().nullable(),
            elements: z.array(sceneElementSchema),
            fileIds: z.array(fileIdSchema)
        })
    ])
};

/** Une image rescellée sous la clé neuve, sous un pseudonyme neuf. Elle ne compte qu'une fois posée. */
export const whiteboardRekeyFile = {
    command: 'whiteboard.rekeyFile' as const,
    input: z.object({
        boardId: boardIdSchema,
        clientId: clientIdSchema,
        fileId: fileIdSchema,
        sealed: sealedFile
    }),
    output: z.object({})
};

/**
 * Pose la clé neuve et tout ce qu'elle scelle. `elements` : les mêmes éléments
 * que `rekeyBegin` a rendus, un pour un, dans leur enveloppe neuve.
 */
export const whiteboardRekey = {
    command: 'whiteboard.rekey' as const,
    input: z.object({
        boardId: boardIdSchema,
        clientId: clientIdSchema,
        key: sealedCellSchema,
        title: sealedTitleSchema,
        preview: sealedPreviewSchema.optional(),
        elements: z.array(sceneElementSchema).max(SCENE_MAX_ELEMENTS)
    }),
    output: z.object({ kid: z.number().int().nonnegative() })
};

export const whiteboardCommands = [
    whiteboardList,
    whiteboardCount,
    whiteboardAdd,
    whiteboardRename,
    whiteboardDuplicate,
    whiteboardRemove,
    whiteboardPreviews,
    whiteboardSetPreview,
    whiteboardSetAppearance,
    whiteboardFileAdd,
    whiteboardFiles,
    whiteboardJoin,
    whiteboardLeave,
    whiteboardPush,
    whiteboardPresence,
    whiteboardRekeyBegin,
    whiteboardRekeyFile,
    whiteboardRekey
] as const;
