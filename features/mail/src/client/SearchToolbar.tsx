import { ActionMenu, type ActionMenuItem } from 'deveye-sdk-client';

import {
    insertQueryPrefix,
    MAIL_QUERY_OPERATORS,
    parseMailQuery,
    queryHasToggle,
    setQueryPeriod,
    toggleQueryState,
    type MailQueryToggle
} from '../contracts/query';
import styles from './style.module.css';

interface SearchToolbarProps {
    /** Le texte du champ de recherche : la barre le lit et le récrit, sans rien tenir d'autre. */
    value: string;
    /** `caret` : où poser le curseur dans le champ, quand le geste attend qu'on tape la suite. */
    onChange: (value: string, caret?: number) => void;
    /** Où le curseur se tient dans le champ au moment du geste. */
    caretAt: () => number;
    /** Le jour d'où partent les périodes du menu Date. */
    today?: Date;
}

const FIELD_CHIPS = [
    { key: 'from', label: 'De', title: 'Chercher dans l’expéditeur' },
    { key: 'to', label: 'À', title: 'Chercher dans les destinataires' },
    { key: 'subject', label: 'Objet', title: 'Chercher dans l’objet' },
    { key: 'body', label: 'Contenu', title: 'Chercher dans le texte du message' }
] as const;

const TOGGLE_CHIPS: readonly { toggle: MailQueryToggle; label: string }[] = [
    { toggle: 'unread', label: 'Non lu' },
    { toggle: 'flagged', label: 'Marqué' },
    { toggle: 'attachment', label: 'Pièce jointe' }
];

function prefixOf(key: (typeof FIELD_CHIPS)[number]['key']): string {
    return `${MAIL_QUERY_OPERATORS.find((op) => op.key === key)?.keyword ?? key}:`;
}

/** Le jour `AAAA-MM-JJ` de `date`, à l'heure de qui regarde l'écran. */
function localDay(date: Date): string {
    const two = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function daysBefore(today: Date, days: number): string {
    const date = new Date(today);
    date.setDate(date.getDate() - days);
    return localDay(date);
}

/**
 * Les filtres de la recherche, à portée de clic. Deux familles que l'écran
 * sépare : les puces de champ écrivent un mot-clé et rendent la main au
 * clavier, les puces d'état basculent et disent si elles sont posées. Aucune
 * ne prend le focus du champ : le curseur reste où il était.
 */
export function SearchToolbar({ value, onChange, caretAt, today = new Date() }: SearchToolbarProps) {
    const { query } = parseMailQuery(value);
    const hasPeriod = query.after !== null || query.before !== null;

    function insert(prefix: string): void {
        const next = insertQueryPrefix(value, caretAt(), prefix);
        onChange(next.text, next.caret);
    }

    const since = (after: string) => () => onChange(setQueryPeriod(value, { after, before: null }));
    const periods: ActionMenuItem[] = [
        { label: '7 derniers jours', onSelect: since(daysBefore(today, 7)) },
        { label: '30 derniers jours', onSelect: since(daysBefore(today, 30)) },
        { label: 'Cette année', onSelect: since(`${today.getFullYear()}-01-01`) },
        {
            label: 'Toutes les dates',
            icon: 'x',
            disabled: !hasPeriod,
            onSelect: () => onChange(setQueryPeriod(value, { after: null, before: null }))
        }
    ];

    return (
        <div
            className={styles.searchToolbar}
            role='toolbar'
            aria-label='Filtres de recherche'
            onMouseDown={(e) => e.preventDefault()}
        >
            {FIELD_CHIPS.map((chip) => (
                <button
                    key={chip.key}
                    type='button'
                    className={styles.searchChip}
                    title={chip.title}
                    onClick={() => insert(prefixOf(chip.key))}
                >
                    {chip.label}
                </button>
            ))}
            <button
                type='button'
                className={styles.searchChip}
                title='Exclure un mot : écrivez-le derrière le tiret'
                onClick={() => insert('-')}
            >
                Sans
            </button>
            <span className={styles.searchToolbarSep} aria-hidden='true' />
            {TOGGLE_CHIPS.map((chip) => {
                const on = queryHasToggle(query, chip.toggle);
                return (
                    <button
                        key={chip.toggle}
                        type='button'
                        className={`${styles.searchChip} ${on ? styles.searchChipOn : ''}`}
                        aria-pressed={on}
                        onClick={() => onChange(toggleQueryState(value, chip.toggle))}
                    >
                        {chip.label}
                    </button>
                );
            })}
            <ActionMenu
                className={`${styles.searchChip} ${hasPeriod ? styles.searchChipOn : ''}`}
                label='Filtrer par date'
                items={periods}
                trigger={
                    <>
                        Date
                        <span className='icon icon-chevron-down' aria-hidden='true' />
                    </>
                }
            />
        </div>
    );
}

export default SearchToolbar;
