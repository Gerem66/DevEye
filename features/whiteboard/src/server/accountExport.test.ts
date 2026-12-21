import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
    accountExportProblem,
    type SdkCipher,
    type SdkExportWriter,
    type SdkWorkspaceExportContext
} from '@deveye/types/sdk/server';

import { parseExcalidraw } from '../client/importFile';
import type { SceneElement } from '../contracts/domain';
import { sealScene } from './_shared';
import { whiteboardAccountExport } from './accountExport';
import type { WhiteboardRepo } from './repo';

/** L'étage du serveur, sur papier : la ligne se relit telle qu'elle est rangée. */
const cipher = { encrypt: async (plain: string) => plain, tryDecrypt: async (blob: string) => blob } as SdkCipher;

const element: SceneElement = {
    id: 'a',
    type: 'text',
    version: 1,
    versionNonce: 10,
    isDeleted: false,
    index: 'a0',
    updated: 1_700_000_000_000,
    text: 'Bonjour'
};

async function board(id: number, title: string, sealed: boolean) {
    return {
        id,
        content: sealed ? 'I1.enveloppe' : JSON.stringify({ title }),
        scene: sealed ? 'I1.enveloppe' : (await sealScene(cipher, JSON.stringify({ elements: [element] }))).sealed,
        background: '#fff',
        theme: null,
        sealed: sealed ? 1 : 0,
        created: 1_700_000_000,
        updated: 1_700_000_500
    };
}

async function run(rows: Awaited<ReturnType<typeof board>>[]) {
    const files = new Map<string, string>();
    const documents = new Map<string, unknown>();
    const left: number[] = [];
    const out: SdkExportWriter = {
        json: async (path, value) => void documents.set(path, value),
        rows: () => Promise.resolve(),
        table: () => Promise.resolve(),
        async file(path, bytes) {
            const parts: Buffer[] = [];
            for await (const chunk of bytes instanceof Uint8Array ? [bytes] : bytes) parts.push(Buffer.from(chunk));
            files.set(path, Buffer.concat(parts).toString('utf8'));
        }
    };
    const ctx = {
        repo: { files: { listOf: async () => [] } } as unknown as WhiteboardRepo,
        q: { query: async () => rows, execute: () => Promise.reject(new Error('lecture seule')) },
        userId: 1,
        out,
        includes: () => true,
        leftToBrowser: (count: number) => void left.push(count),
        signal: new AbortController().signal,
        workspace: { id: 1, kind: 'personal', name: 'Perso' },
        cipher: () => cipher,
        open: (blob: string) => Promise.resolve(blob)
    } as unknown as SdkWorkspaceExportContext<WhiteboardRepo>;
    await whiteboardAccountExport.workspace?.(ctx);
    return { files, documents, left };
}

describe('l’export des tableaux blancs', () => {
    it('déclare chacune de ses tables sans faute', () => {
        assert.equal(accountExportProblem(whiteboardAccountExport), null);
    });

    it('écrit chaque tableau ordinaire en .excalidraw que l’import relit', async () => {
        const { files, documents, left } = await run([await board(3, 'Plan', false), await board(4, 'Plan', false)]);
        assert.deepEqual([...files.keys()], ['Plan (3).excalidraw', 'Plan (4).excalidraw']);
        const back = parseExcalidraw('Plan (3).excalidraw', files.get('Plan (3).excalidraw') ?? '');
        assert.deepEqual(back.elements, [element]);
        assert.deepEqual(back.appearance, { background: '#fff', theme: null });
        assert.equal((documents.get('tableaux.json') as unknown[]).length, 2);
        assert.deepEqual(left, [0]);
    });

    it('cite un tableau scellé sans rien en écrire, et le laisse au navigateur du titulaire', async () => {
        const { files, documents, left } = await run([await board(3, 'Plan', false), await board(7, '', true)]);
        assert.deepEqual([...files.keys()], ['Plan.excalidraw']);
        assert.deepEqual(documents.get('tableaux.json'), [
            {
                id: 3,
                title: 'Plan',
                file: 'Plan.excalidraw',
                endToEnd: false,
                created: '2023-11-14T22:13:20.000Z',
                updated: '2023-11-14T22:21:40.000Z'
            },
            {
                id: 7,
                title: null,
                file: null,
                endToEnd: true,
                created: '2023-11-14T22:13:20.000Z',
                updated: '2023-11-14T22:21:40.000Z'
            }
        ]);
        assert.deepEqual(left, [1]);
    });
});
