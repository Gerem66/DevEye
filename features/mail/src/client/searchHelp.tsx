import { openInfo } from 'deveye-sdk-client';

import { MAIL_QUERY_OPERATORS } from '../contracts/query';
import styles from './style.module.css';

interface HelpLine {
    example: string;
    finds: string;
}

const BEFORE_KEYWORDS: readonly HelpLine[] = [
    { example: 'facture dupont', finds: 'Les messages qui portent les deux mots, où qu’ils soient' },
    { example: '"bon de commande"', finds: 'Ces mots-là, dans cet ordre' }
];

const AFTER_KEYWORDS: readonly HelpLine[] = [
    { example: '-publicité', finds: 'Tout sauf les messages qui portent ce mot' },
    { example: '-de:lettre', finds: 'Tout sauf cet expéditeur' }
];

/** Les mots-clés anglais, tels que la table les admet, pour qui les a déjà dans les doigts. */
const ENGLISH = ['from:', 'to:', 'subject:', 'body:', 'is:', 'has:', 'after:', 'before:'];

/** Ce qu'on peut écrire dans la recherche, un exemple par ligne. */
export function SearchHelp() {
    const lines: HelpLine[] = [
        ...BEFORE_KEYWORDS,
        ...MAIL_QUERY_OPERATORS.map((op) => ({ example: op.example, finds: op.help })),
        ...AFTER_KEYWORDS
    ];
    return (
        <div className={styles.searchHelp}>
            <p>Tapez des mots, ou précisez où chercher avec un mot-clé suivi de deux-points.</p>
            <table className={styles.searchHelpTable}>
                <thead>
                    <tr>
                        <th scope='col'>Vous écrivez</th>
                        <th scope='col'>Vous trouvez</th>
                    </tr>
                </thead>
                <tbody>
                    {lines.map((line) => (
                        <tr key={line.example}>
                            <td>
                                <code>{line.example}</code>
                            </td>
                            <td>{line.finds}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <p>
                Tout se combine, et chaque critère doit correspondre :{' '}
                <code>de:dupont objet:facture -relance est:nonlu</code>. Majuscules et accents ne comptent pas.
            </p>
            <p className={styles.searchHelpNote}>
                Les mots-clés anglais fonctionnent aussi : {ENGLISH.join(' ')}. Les boutons sous la recherche écrivent
                ces mots-clés pour vous.
            </p>
        </div>
    );
}

export function openSearchHelp(): void {
    void openInfo({ title: 'Chercher dans vos messages', width: 560, body: <SearchHelp /> });
}
