import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SEALED_FILE_MAX_BYTES } from '../contracts/domain';
import { setRuntime, type WhiteboardRuntime } from './_shared';
import {
    addFile,
    decodeDataUrl,
    decodeSealed,
    looksLike,
    readFiles,
    SEALED_MIME,
    STORAGE_REFUSAL,
    type FileAddInput
} from './files';
import type { FileRow } from './repo';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

describe('decodeDataUrl et looksLike', () => {
    it('lit une data URL stricte et reconnaît le format par ses octets', () => {
        const bytes = decodeDataUrl(`data:image/png;base64,${PNG.toString('base64')}`, 'image/png');
        assert.equal(looksLike(bytes, 'image/png'), true);
        assert.equal(looksLike(bytes, 'image/jpeg'), false);
        assert.equal(looksLike(Buffer.from('<svg xmlns="x"></svg>'), 'image/svg+xml'), true);
    });

    it('refuse un type qui ne correspond pas ou un base64 de travers', () => {
        assert.throws(() => decodeDataUrl(`data:image/gif;base64,${PNG.toString('base64')}`, 'image/png'), {
            code: 'validation'
        });
        assert.throws(() => decodeDataUrl('data:image/png;base64,abc', 'image/png'), { code: 'validation' });
        assert.throws(() => decodeDataUrl('data:image/png;base64,', 'image/png'), { code: 'validation' });
    });
});

describe('addFile, stockage en panne', () => {
    it('refuse par une phrase fixe, sans le chemin ni l’erreur du serveur', async () => {
        setRuntime({ storageProblem: async () => "EACCES: permission denied, mkdir '/data'" } as WhiteboardRuntime);
        const input = {
            repo: { files: { find: async () => null } },
            board: { id: 1, board_key: null },
            fileId: 'f1',
            image: { mime: 'image/png', dataURL: `data:image/png;base64,${PNG.toString('base64')}`, title: 'Plan' }
        } as unknown as FileAddInput;
        try {
            await assert.rejects(addFile(input), (error: Error & { code?: string }) => {
                assert.equal(error.code, 'conflict');
                assert.equal(error.message, STORAGE_REFUSAL);
                assert.equal(error.message.includes('/data'), false);
                return true;
            });
        } finally {
            setRuntime(null);
        }
    });
});

describe('decodeSealed', () => {
    it('rend les octets d’un base64 strict, sans rien y lire', () => {
        const sealed = Buffer.alloc(64, 7);
        assert.deepEqual(decodeSealed(sealed.toString('base64')), sealed);
    });

    it('refuse un base64 de travers, un scellé trop court pour en être un, une image trop lourde', () => {
        assert.throws(() => decodeSealed('abc'), { code: 'validation' });
        assert.throws(() => decodeSealed('a_b-'), { code: 'validation' });
        assert.throws(() => decodeSealed(Buffer.alloc(28).toString('base64')), { code: 'validation' });
        assert.throws(() => decodeSealed(Buffer.alloc(SEALED_FILE_MAX_BYTES + 1).toString('base64')), {
            code: 'validation'
        });
    });
});

/** Un magasin d'objets en mémoire, un dépôt qui retient ses lignes, et une modération qui dit si on l'a appelée. */
function bench() {
    const objects = new Map<string, Buffer>();
    const rows: FileRow[] = [];
    let moderated = 0;
    setRuntime({
        storageProblem: async () => null,
        quotaFor: () => ({ assert: async () => undefined }),
        keys: { files: Buffer.alloc(32, 1) },
        objects: {
            async put(key: string, source: AsyncIterable<Buffer>) {
                const parts: Buffer[] = [];
                for await (const part of source) parts.push(part);
                objects.set(key, Buffer.concat(parts));
            },
            async *get(key: string) {
                const stored = objects.get(key);
                if (!stored) throw new Error('objet absent');
                yield stored;
            }
        }
    } as unknown as WhiteboardRuntime);
    const base = {
        repo: {
            boards: { storedBytesIn: async () => 0 },
            files: {
                find: async (_boardId: number, fileId: string) => rows.find((r) => r.file_id === fileId) ?? null,
                insert: async (row: { fileId: string; mime: string; bytes: number; objectKey: string; at: number }) => {
                    rows.push({
                        id: rows.length + 1,
                        board_id: 1,
                        file_id: row.fileId,
                        mime: row.mime,
                        bytes: row.bytes,
                        object_key: row.objectKey,
                        created: row.at,
                        orphaned_at: null
                    });
                    return rows.length;
                }
            }
        },
        providers: {
            get: () => ({
                check: async () => {
                    moderated++;
                    return null;
                }
            })
        },
        userId: 3
    };
    return {
        rows,
        objects,
        get moderated() {
            return moderated;
        },
        input: (boardKey: string | null, fileId: string, image: FileAddInput['image']) =>
            ({
                ...base,
                board: { id: 1, workspace_id: 1, board_key: boardKey },
                fileId,
                image
            }) as unknown as FileAddInput
    };
}

describe('addFile, tableau scellé', () => {
    const KEY = `S1.1.${'A'.repeat(40)}`;
    const clear = {
        mime: 'image/png' as const,
        dataURL: `data:image/png;base64,${PNG.toString('base64')}`,
        title: 'Plan'
    };
    const sealed = { sealed: Buffer.alloc(80, 9).toString('base64') };

    it('range ce que le navigateur a scellé sans le vérifier ni le soumettre à la modération, et le rend tel quel', async () => {
        const b = bench();
        try {
            assert.deepEqual(await addFile(b.input(KEY, 'f1', sealed)), { created: true });
            assert.equal(b.moderated, 0);
            assert.deepEqual(
                b.rows.map((r) => [r.file_id, r.mime, r.bytes]),
                [['f1', SEALED_MIME, 80]]
            );
            // Dans le magasin, la clé du module scelle par-dessus ce que le navigateur a scellé.
            assert.equal([...b.objects.values()][0].includes(Buffer.alloc(80, 9)), false);

            const read = await readFiles(b.rows, ['f1', 'absent']);
            assert.deepEqual(read.files, []);
            assert.deepEqual(
                read.sealed.map((f) => [f.id, f.data]),
                [['f1', sealed.sealed]]
            );
            assert.deepEqual(read.missing, ['absent']);
            assert.deepEqual(await addFile(b.input(KEY, 'f1', sealed)), { created: false });
        } finally {
            setRuntime(null);
        }
    });

    it('refuse une image en clair, et un tableau ordinaire refuse une image scellée', async () => {
        const b = bench();
        try {
            await assert.rejects(addFile(b.input(KEY, 'f1', clear)), { code: 'validation' });
            await assert.rejects(addFile(b.input(null, 'f1', sealed)), { code: 'validation' });
            assert.equal(b.rows.length, 0);
            assert.equal(b.moderated, 0);

            assert.deepEqual(await addFile(b.input(null, 'f2', clear)), { created: true });
            assert.equal(b.moderated, 1);
            const read = await readFiles(b.rows, ['f2']);
            assert.deepEqual(read.sealed, []);
            assert.equal(read.files[0].dataURL, clear.dataURL);
        } finally {
            setRuntime(null);
        }
    });
});
