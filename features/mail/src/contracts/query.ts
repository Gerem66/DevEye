/**
 * La syntaxe de la recherche de Mails, lue du même œil par l'écran (la barre
 * de filtres, l'aide, ce qui s'affiche sous le champ) et par le serveur (les
 * deux jambes de la recherche, les règles de tri).
 *
 * Tous les critères doivent correspondre. Un mot cherche partout ; un mot-clé
 * (`de:`, `objet:`…) vise un champ, un `-` devant exclut, des guillemets
 * tiennent plusieurs mots ensemble. Les mots-clés se lisent sans casse ni
 * accents, en français comme en anglais. Un préfixe inconnu (`re:`, `https:`)
 * reste un mot : rien de ce qu'on tape n'est une erreur de syntaxe, seule une
 * valeur illisible derrière un mot-clé connu en est une.
 */

/** Au-delà, une recherche coûterait autant de passes sur le serveur de mail. */
export const MAIL_QUERY_MAX_CRITERIA = 16;

export type MailQueryField = 'any' | 'from' | 'to' | 'subject' | 'body';

export interface MailQueryText {
    field: MailQueryField;
    /** Tel que tapé, sans guillemets ni blancs autour ; jamais vide. */
    value: string;
    negated: boolean;
}

export interface MailQuery {
    texts: MailQueryText[];
    /** `null` : sans contrainte. */
    seen: boolean | null;
    flagged: boolean | null;
    hasAttachment: boolean | null;
    /** Des jours `AAAA-MM-JJ` : à partir de `after` compris, avant `before` exclu. */
    after: string | null;
    before: string | null;
}

export interface MailQueryIssue {
    /** Ce qui a été tapé et n'a pas été compris. */
    token: string;
    message: string;
}

export interface ParsedMailQuery {
    query: MailQuery;
    /** Non vide : la recherche ne part pas, l'écran dit pourquoi. */
    issues: MailQueryIssue[];
    /** Aucun critère : rien à chercher. */
    empty: boolean;
}

type OperatorKey = Exclude<MailQueryField, 'any'> | 'is' | 'has' | 'after' | 'before';

export interface MailQueryOperator {
    key: OperatorKey;
    /** Le mot-clé que l'aide montre et que la barre de filtres écrit. */
    keyword: string;
    /** Toutes les écritures admises, sans casse ni accents. */
    aliases: readonly string[];
    help: string;
    example: string;
}

/** La seule table des mots-clés : l'analyseur, l'aide et la barre de filtres la lisent. */
export const MAIL_QUERY_OPERATORS: readonly MailQueryOperator[] = [
    {
        key: 'from',
        keyword: 'de',
        aliases: ['de', 'from'],
        help: 'L’expéditeur, par son nom ou son adresse',
        example: 'de:dupont'
    },
    {
        key: 'to',
        keyword: 'à',
        aliases: ['a', 'to'],
        help: 'Un destinataire, en copie compris',
        example: 'à:compta@exemple.fr'
    },
    {
        key: 'subject',
        keyword: 'objet',
        aliases: ['objet', 'sujet', 'subject'],
        help: 'L’objet du message',
        example: 'objet:facture'
    },
    {
        key: 'body',
        keyword: 'contenu',
        aliases: ['contenu', 'corps', 'body'],
        help: 'Le texte du message',
        example: 'contenu:"bon de commande"'
    },
    { key: 'is', keyword: 'est', aliases: ['est', 'is'], help: 'Non lu, lu ou marqué', example: 'est:nonlu' },
    { key: 'has', keyword: 'avec', aliases: ['avec', 'has'], help: 'Avec une pièce jointe', example: 'avec:pj' },
    {
        key: 'after',
        keyword: 'après',
        aliases: ['apres', 'depuis', 'after', 'since'],
        help: 'À partir de ce jour',
        example: 'après:2026-01-01'
    },
    {
        key: 'before',
        keyword: 'avant',
        aliases: ['avant', 'before'],
        help: 'Avant ce jour',
        example: 'avant:30/06/2026'
    }
];

const OPERATOR_BY_ALIAS = new Map(
    MAIL_QUERY_OPERATORS.flatMap((op) => op.aliases.map((alias) => [alias, op] as const))
);

const IS_VALUES: Readonly<Record<string, 'seen' | 'unseen' | 'flagged'>> = {
    lu: 'seen',
    read: 'seen',
    nonlu: 'unseen',
    'non-lu': 'unseen',
    unread: 'unseen',
    marque: 'flagged',
    suivi: 'flagged',
    starred: 'flagged',
    flagged: 'flagged'
};

const HAS_VALUES: ReadonlySet<string> = new Set([
    'pj',
    'piecejointe',
    'piece-jointe',
    'fichier',
    'attachment',
    'attachments'
]);

/** La forme sous laquelle deux textes se comparent : sans casse ni accents. */
export function foldForSearch(value: string): string {
    return value
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .toLowerCase();
}

/** `AAAA-MM-JJ`, `AAAA/MM/JJ`, `JJ/MM/AAAA` ou `JJ-MM-AAAA` vers `AAAA-MM-JJ` ; `null` hors du calendrier. */
export function parseQueryDay(value: string): string | null {
    const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(value);
    const french = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value);
    const parts = iso ? [iso[1], iso[2], iso[3]] : french ? [french[3], french[2], french[1]] : null;
    if (!parts) return null;
    const [year, month, day] = parts.map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
        year < 1970 ||
        date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 ||
        date.getUTCDate() !== day
    ) {
        return null;
    }
    return date.toISOString().slice(0, 10);
}

/** Le début d'un jour `AAAA-MM-JJ`, en secondes Unix, à l'heure universelle. */
export function queryDayStart(day: string): number {
    return Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000);
}

/** Découpe sur les blancs, sauf entre guillemets ; un guillemet resté ouvert court jusqu'au bout. */
function tokenize(text: string): string[] {
    const tokens: string[] = [];
    let i = 0;
    while (i < text.length) {
        while (i < text.length && /\s/.test(text[i])) i++;
        if (i >= text.length) break;
        const start = i;
        let quoted = false;
        while (i < text.length && (quoted || !/\s/.test(text[i]))) {
            if (text[i] === '"') quoted = !quoted;
            i++;
        }
        tokens.push(text.slice(start, i));
    }
    return tokens;
}

function unquote(value: string): string {
    return value.replaceAll('"', '').trim();
}

/** Le premier deux-points hors guillemets, ou -1. */
function colonOutsideQuotes(value: string): number {
    let quoted = false;
    for (let i = 0; i < value.length; i++) {
        if (value[i] === '"') quoted = !quoted;
        else if (value[i] === ':' && !quoted) return i;
    }
    return -1;
}

type Meaning =
    | { kind: 'text'; text: MailQueryText }
    | { kind: 'seen' | 'flagged' | 'attachment'; value: boolean }
    | { kind: 'after' | 'before'; day: string }
    | { kind: 'issue'; message: string }
    /** Un mot-clé encore sans valeur, ou des guillemets vides : rien à dire, rien à reprocher. */
    | { kind: 'blank' };

/** Un morceau de la recherche, démonté : son `-`, son mot-clé s'il en porte un de connu, sa valeur. */
function splitToken(raw: string): { negated: boolean; operator: MailQueryOperator | undefined; value: string } {
    const negated = raw.length > 1 && raw.startsWith('-');
    const rest = negated ? raw.slice(1) : raw;
    const colon = colonOutsideQuotes(rest);
    const operator = colon > 0 ? OPERATOR_BY_ALIAS.get(foldForSearch(rest.slice(0, colon))) : undefined;
    return { negated, operator, value: unquote(operator ? rest.slice(colon + 1) : rest) };
}

function meaningOf(raw: string): Meaning {
    const { negated, operator, value } = splitToken(raw);
    if (value === '') return { kind: 'blank' };
    if (!operator) return { kind: 'text', text: { field: 'any', value, negated } };
    switch (operator.key) {
        case 'is': {
            const state = IS_VALUES[foldForSearch(value)];
            if (!state) return { kind: 'issue', message: '« est: » connaît nonlu, lu et marqué.' };
            if (state === 'flagged') return { kind: 'flagged', value: !negated };
            return { kind: 'seen', value: (state === 'seen') !== negated };
        }
        case 'has':
            return HAS_VALUES.has(foldForSearch(value))
                ? { kind: 'attachment', value: !negated }
                : { kind: 'issue', message: '« avec: » connaît pj, pour une pièce jointe.' };
        case 'after':
        case 'before': {
            const day = parseQueryDay(value);
            if (!day) return { kind: 'issue', message: 'Date illisible : écrivez 2026-06-30 ou 30/06/2026.' };
            // « Pas avant ce jour » dit « à partir de ce jour », et l'inverse.
            return { kind: (operator.key === 'after') !== negated ? 'after' : 'before', day };
        }
        default:
            return { kind: 'text', text: { field: operator.key, value, negated } };
    }
}

function emptyQuery(): MailQuery {
    return { texts: [], seen: null, flagged: null, hasAttachment: null, after: null, before: null };
}

/** Ne lève jamais : ce qu'elle ne comprend pas est une `issue`, ou un mot. */
export function parseMailQuery(text: string): ParsedMailQuery {
    const query = emptyQuery();
    const issues: MailQueryIssue[] = [];
    for (const token of tokenize(text)) {
        const meaning = meaningOf(token);
        switch (meaning.kind) {
            case 'text':
                query.texts.push(meaning.text);
                break;
            case 'seen':
                query.seen = meaning.value;
                break;
            case 'flagged':
                query.flagged = meaning.value;
                break;
            case 'attachment':
                query.hasAttachment = meaning.value;
                break;
            case 'after':
                query.after = meaning.day;
                break;
            case 'before':
                query.before = meaning.day;
                break;
            case 'issue':
                issues.push({ token, message: meaning.message });
                break;
            case 'blank':
                break;
        }
    }
    if (query.texts.length > MAIL_QUERY_MAX_CRITERIA) {
        issues.push({
            token: text,
            message: `Trop de critères : ${MAIL_QUERY_MAX_CRITERIA} mots ou mots-clés au plus.`
        });
    }
    if (query.after !== null && query.before !== null && query.after >= query.before) {
        issues.push({ token: text, message: 'Cette période est vide : « après » doit précéder « avant ».' });
    }
    const empty =
        query.texts.length === 0 &&
        query.seen === null &&
        query.flagged === null &&
        query.hasAttachment === null &&
        query.after === null &&
        query.before === null;
    return { query, issues, empty };
}

function keywordOf(key: OperatorKey): string {
    return MAIL_QUERY_OPERATORS.find((op) => op.key === key)?.keyword ?? key;
}

function quoted(value: string): string {
    return /[\s:]/.test(value) || value.startsWith('-') ? `"${value}"` : value;
}

/** La recherche récrite sous sa forme de référence : relue, elle rend la même. */
export function formatMailQuery(query: MailQuery): string {
    const parts = query.texts.map(
        (text) =>
            `${text.negated ? '-' : ''}${text.field === 'any' ? '' : `${keywordOf(text.field)}:`}${quoted(text.value)}`
    );
    if (query.seen !== null) parts.push(query.seen ? 'est:lu' : 'est:nonlu');
    if (query.flagged !== null) parts.push(query.flagged ? 'est:marqué' : '-est:marqué');
    if (query.hasAttachment !== null) parts.push(query.hasAttachment ? 'avec:pj' : '-avec:pj');
    if (query.after !== null) parts.push(`après:${query.after}`);
    if (query.before !== null) parts.push(`avant:${query.before}`);
    return parts.join(' ');
}

/*
 * Les gestes de la barre de filtres. Le texte du champ est la seule vérité :
 * ces fonctions le récrivent, et la barre relit ce qu'il dit.
 */

/** Insère `prefix` au curseur, détaché de ses voisins, et dit où le curseur se pose : juste après. */
export function insertQueryPrefix(text: string, caret: number, prefix: string): { text: string; caret: number } {
    const at = Math.max(0, Math.min(caret, text.length));
    const before = text.slice(0, at);
    const after = text.slice(at);
    const lead = before === '' || /\s$/.test(before) ? '' : ' ';
    const trail = after === '' || /^\s/.test(after) ? '' : ' ';
    return { text: `${before}${lead}${prefix}${trail}${after}`, caret: before.length + lead.length + prefix.length };
}

/**
 * Les morceaux gardés d'une recherche qu'on récrit. Un guillemet resté ouvert
 * est refermé : il avalerait ce qu'on ajoute derrière lui.
 */
function keptTokens(text: string, keep: (raw: string) => boolean): string[] {
    return tokenize(text)
        .filter(keep)
        .map((raw) => (raw.split('"').length % 2 === 0 ? `${raw}"` : raw));
}

export type MailQueryToggle = 'unread' | 'flagged' | 'attachment';

const TOGGLES: Readonly<Record<MailQueryToggle, { kind: 'seen' | 'flagged' | 'attachment'; token: string }>> = {
    unread: { kind: 'seen', token: 'est:nonlu' },
    flagged: { kind: 'flagged', token: 'est:marqué' },
    attachment: { kind: 'attachment', token: 'avec:pj' }
};

/** Ce filtre d'état est-il demandé par la recherche ? */
export function queryHasToggle(query: MailQuery, toggle: MailQueryToggle): boolean {
    if (toggle === 'unread') return query.seen === false;
    return toggle === 'flagged' ? query.flagged === true : query.hasAttachment === true;
}

/** Bascule un filtre d'état : tout ce qui en parlait s'en va, et il s'ajoute s'il n'était pas demandé. */
export function toggleQueryState(text: string, toggle: MailQueryToggle): string {
    const { kind, token } = TOGGLES[toggle];
    const active = queryHasToggle(parseMailQuery(text).query, toggle);
    const kept = keptTokens(text, (raw) => meaningOf(raw).kind !== kind);
    if (!active) kept.push(token);
    return kept.join(' ');
}

/**
 * Pose la période à la place de ce qui parlait de dates, une date illisible
 * comprise : choisir une période dans le menu répare aussi. Deux `null` l'effacent.
 */
export function setQueryPeriod(text: string, period: { after: string | null; before: string | null }): string {
    const kept = keptTokens(text, (raw) => {
        const key = splitToken(raw).operator?.key;
        return key !== 'after' && key !== 'before';
    });
    if (period.after !== null) kept.push(`après:${period.after}`);
    if (period.before !== null) kept.push(`avant:${period.before}`);
    return kept.join(' ');
}
