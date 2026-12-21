import type { BoardAppearance } from './domain';
import type { BoardDraft } from './transfer';

export interface ExcalidrawImage {
    id: string;
    mimeType: string;
    dataURL: string;
    /** En millisecondes. */
    created: number;
}

const encoder = new TextEncoder();

/**
 * Un `.excalidraw` que l'application d'origine rouvre telle quelle : la scène,
 * puis chaque image en data URL, écrites l'une après l'autre plutôt qu'en un
 * seul bloc en mémoire. Le serveur écrit ainsi un tableau ordinaire, et le
 * navigateur un tableau scellé.
 */
export async function* excalidrawFile(
    elementsJson: string,
    appearance: BoardAppearance,
    images: AsyncIterable<ExcalidrawImage>
): AsyncGenerator<Uint8Array> {
    const appState = {
        ...(appearance.background !== null ? { viewBackgroundColor: appearance.background } : {}),
        ...(appearance.theme !== null ? { theme: appearance.theme } : {})
    };
    yield encoder.encode(
        `{"type":"excalidraw","version":2,"source":"DevEye","elements":${elementsJson},"appState":${JSON.stringify(appState)},"files":{`
    );
    let first = true;
    for await (const image of images) {
        const entry = JSON.stringify({
            mimeType: image.mimeType,
            id: image.id,
            dataURL: image.dataURL,
            created: image.created
        });
        yield encoder.encode(`${first ? '' : ','}${JSON.stringify(image.id)}:${entry}`);
        first = false;
    }
    yield encoder.encode('}}');
}

/**
 * Le `.excalidraw` d'un tableau que le navigateur a ouvert : ses images sont
 * lues l'une après l'autre, ou pas du tout sans `withImages`. `created`, en
 * millisecondes, les date toutes.
 */
export function draftFile(draft: BoardDraft, created: number, withImages: boolean): AsyncGenerator<Uint8Array> {
    async function* images(): AsyncGenerator<ExcalidrawImage> {
        if (!withImages) return;
        for await (const file of draft.files()) yield { ...file, created };
    }
    return excalidrawFile(JSON.stringify(draft.elements), draft.appearance, images());
}

/** Le nom de fichier d'un tableau, sans extension ni ce qu'un système refuserait. */
export function boardFileStem(title: string): string {
    return (title.trim() || 'Sans titre').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120);
}
