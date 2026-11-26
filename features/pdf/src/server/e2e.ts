import type { FeatureE2eEntry } from '@deveye/types/sdk/server';

import { SIGNATURE_CELL, type KeptSignature } from '../contracts/signatures';
import type { PdfRepo } from './repo';

function check(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message);
}

const PATH = 'M 0 10 L 40 0 L 80 20';
const DRAWN = JSON.stringify({ kind: 'path', path: PATH, width: 80, height: 20, stroke: 2.5 });

/** Une signature gardée sur le compte : scellée par l'appareil, rangée telle quelle, rouverte par lui, retirée. */
export const pdfE2e: FeatureE2eEntry<PdfRepo> = {
    scenarios: [
        {
            id: 'savedSignature',
            label: 'Une signature gardée, de l’enregistrement au retrait',
            steps: [
                {
                    label: 'Garder une signature dessinée, scellée par l’appareil',
                    run: async (ctx) => {
                        const cipher = await ctx.clientCipher();
                        const { signature } = await ctx.send<{ signature: KeptSignature }>('pdf.signatureSave', {
                            role: 'signature',
                            sealed: await cipher.seal(DRAWN, SIGNATURE_CELL)
                        });
                        ctx.state.set('signatureId', signature.id);
                        ctx.defer('Retirer la signature', async () => {
                            await ctx.send('pdf.signatureRemove', { id: signature.id });
                        });
                        return `Signature ${signature.id}`;
                    }
                },
                {
                    label: 'La relire, et l’ouvrir avec les clés de l’appareil',
                    run: async (ctx) => {
                        const { signatures } = await ctx.send<{ signatures: KeptSignature[] }>('pdf.signatures', {});
                        const mine = signatures.find((s) => s.id === ctx.state.get('signatureId'));
                        check(mine?.sealed, 'La signature gardée ne revient pas scellée dans la liste');
                        const cipher = await ctx.clientCipher();
                        check(
                            (await cipher.open(mine.sealed, SIGNATURE_CELL)) === DRAWN,
                            'Le tracé rouvert n’est pas celui gardé'
                        );
                        const { count } = await ctx.send<{ count: number }>('pdf.signatureCount', {});
                        check(count === signatures.length, 'Le compte de la carte ne suit pas la liste');
                    }
                },
                {
                    label: 'Vérifier qu’elle est scellée au repos',
                    run: async (ctx) => {
                        const rows = await ctx.repo.signatures(ctx.account.userId);
                        const row = rows.find((r) => r.id === ctx.state.get('signatureId'));
                        check(row, 'La signature est introuvable en base');
                        check(row.data_enc.startsWith('S1.'), 'La base ne tient pas une cellule de l’étage navigateur');
                        check(!row.data_enc.includes(PATH), 'Le tracé est lisible en clair en base');
                    }
                },
                {
                    label: 'La retirer',
                    run: async (ctx) => {
                        const { removed } = await ctx.send<{ removed: boolean }>('pdf.signatureRemove', {
                            id: ctx.state.get('signatureId')
                        });
                        check(removed, 'Le retrait n’a rien retiré');
                        const { signatures } = await ctx.send<{ signatures: KeptSignature[] }>('pdf.signatures', {});
                        check(
                            !signatures.some((s) => s.id === ctx.state.get('signatureId')),
                            'La signature retirée est encore listée'
                        );
                    }
                }
            ]
        }
    ]
};
