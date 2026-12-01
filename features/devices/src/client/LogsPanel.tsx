import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
    Button,
    CopyButton,
    DeviceChannelNote,
    deviceLogs,
    errorNote,
    ErrorNote,
    LoadingVeil,
    SearchSelect,
    TextInput,
    type ErrorNoteInput,
    type SearchSelectFilter,
    type SearchSelectOption
} from 'deveye-sdk-client';
import {
    DEVICE_LOG_LEVELS,
    DEVICE_LOG_PAGE_DEFAULT,
    type DeviceLogAnchor,
    type DeviceLogFilter,
    type DeviceLogLevel,
    type DeviceLogLine,
    type DeviceLogSource,
    type DeviceLogSourceKind
} from '@deveye/types';

import styles from './style.module.css';

/**
 * Plafond de ce qu'on empile en remontant l'historique. La liste n'est pas
 * virtualisée : au-delà, la fenêtre devient poisseuse à faire défiler.
 */
const MAX_LOADED_LINES = 10_000;

const LEVEL_LABELS: Record<DeviceLogLevel, string> = {
    debug: 'Debug',
    info: 'Info',
    notice: 'Notice',
    warning: 'Avertissement',
    error: 'Erreur',
    critical: 'Critique'
};

const LEVEL_CLASS: Record<DeviceLogLevel, string> = {
    debug: styles.logLvlDebug,
    info: styles.logLvlInfo,
    notice: styles.logLvlNotice,
    warning: styles.logLvlWarning,
    error: styles.logLvlError,
    critical: styles.logLvlCritical
};

/** Teinte de toute la rangée, pour ce qui mérite l'œil. */
const LINE_TONE: Partial<Record<DeviceLogLevel, string>> = {
    warning: styles.logLineWarning,
    error: styles.logLineError,
    critical: styles.logLineError
};

const LEVEL_OPTIONS: readonly SearchSelectOption<DeviceLogLevel | ''>[] = [
    { value: '', label: 'Tous niveaux' },
    ...DEVICE_LOG_LEVELS.map((level) => ({ value: level, label: `≥ ${LEVEL_LABELS[level]}` }))
];

/** Group label for the source list, by source kind. */
const KIND_GROUP: Record<DeviceLogSourceKind, string> = {
    journald: 'Système',
    oslog: 'Système',
    eventlog: 'Système',
    syslog: 'Fichiers',
    docker: 'Conteneurs'
};

const CONTAINER_GROUP = KIND_GROUP.docker;

/** Mot-clé d'un conteneur qui tourne : la pastille « En cours » et la recherche le lisent. */
const RUNNING_KEYWORDS = ['running', 'en cours'];

/** Les pastilles du sélecteur de source ; celles d'un type absent ne s'affichent pas. */
const SOURCE_FILTERS: readonly SearchSelectFilter[] = [
    { value: 'system', label: 'Système', exclusive: 'kind', test: (o) => o.group === KIND_GROUP.journald },
    { value: 'containers', label: 'Conteneurs', exclusive: 'kind', test: (o) => o.group === CONTAINER_GROUP },
    { value: 'files', label: 'Fichiers', exclusive: 'kind', test: (o) => o.group === KIND_GROUP.syslog },
    { value: 'running', label: 'En cours', test: (o) => o.keywords?.includes(RUNNING_KEYWORDS[0]) ?? false }
];

/**
 * Quand aucun conteneur n'est listé : l'agent ne peut pas distinguer « pas de
 * moteur » de « socket refusée », la note dit donc la condition.
 */
const NO_CONTAINERS_HINT =
    'Aucun conteneur listé. L’agent les énumère avec « docker ps » / « podman ps » : il lui faut ' +
    'donc accès au démon : service installé en root, ou son utilisateur dans le groupe « docker ».';

/** `span` complète la phrase d'un journal vide : « aucune ligne sur la dernière heure ». */
const TIME_PRESETS: { label: string; seconds: number | null; span: string }[] = [
    { label: 'Tout', seconds: null, span: '' },
    { label: '15 min', seconds: 15 * 60, span: 'les 15 dernières minutes' },
    { label: '1 h', seconds: 60 * 60, span: 'la dernière heure' },
    { label: '6 h', seconds: 6 * 60 * 60, span: 'les 6 dernières heures' },
    { label: '24 h', seconds: 24 * 60 * 60, span: 'les 24 dernières heures' }
];

/**
 * Un conteneur vide alors qu'il a tourné : Docker efface le journal avec le
 * conteneur, et un redéploiement en crée un neuf.
 */
const EMPTY_CONTAINER_HINT =
    'Docker efface le journal d’un conteneur avec lui : recréé par un redéploiement, il repart d’un journal vide. ' +
    'Les conteneurs arrêtés gardent le leur tant qu’ils existent.';

const LIVE_INTERVAL_MS = 3000;

/**
 * Délai au-delà duquel on cesse d'attendre une interrogation. Filet de sécurité :
 * l'agent abandonne lui-même au bout de 45 s avec une erreur, celui-ci ne sert
 * qu'à un agent disparu en plein vol.
 */
const QUERY_TIMEOUT_MS = 60_000;

/** Au-delà, l'inventaire est réputé perdu : l'agent répond d'ordinaire en quelques secondes. */
const SOURCES_TIMEOUT_MS = 20_000;

/**
 * `replace` repart de l'extrémité choisie, `more` réclame la page suivante dans la
 * direction que dicte l'ancre : plus ancien depuis `newest`, plus récent depuis
 * `oldest`.
 */
type LoadMode = 'replace' | 'more';

/** Ce que le rendu suivant doit faire du défilement, décidé à la fusion. */
type ScrollAction = 'bottom' | 'top' | 'keep' | null;

/** Une ligne et sa clé de rendu, stable même quand une page s'insère en tête. */
type KeyedLine = { key: number; line: DeviceLogLine };

const formatTs = (ts: number | null): string => (ts ? new Date(ts).toLocaleString('fr-FR', { hour12: false }) : '·');

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Les occurrences de la recherche dans un texte, surlignées. */
function highlight(text: string, re: RegExp | null): ReactNode {
    if (!re) return text;
    const parts: ReactNode[] = [];
    let from = 0;
    for (const match of text.matchAll(re)) {
        if (match[0] === '') continue;
        const at = match.index;
        if (at > from) parts.push(text.slice(from, at));
        parts.push(
            <mark key={at} className={styles.logMark}>
                {match[0]}
            </mark>
        );
        from = at + match[0].length;
    }
    if (parts.length === 0) return text;
    if (from < text.length) parts.push(text.slice(from));
    return parts;
}

/**
 * Log viewer for one device: its log sources (system journal, one entry per
 * container, files), filtered queries against the selected one, a live mode.
 * Chaque demande ouvre un canal chiffré vers l'agent : la source, le filtre et
 * les lignes passent scellés.
 */
export function LogsPanel({ deviceId }: { deviceId: string }) {
    const [sources, setSources] = useState<DeviceLogSource[] | null>(null);
    const [sourcesLoading, setSourcesLoading] = useState(false);
    const [sourcesError, setSourcesError] = useState<ErrorNoteInput | null>(null);
    const [sourceId, setSourceId] = useState('');
    const [search, setSearch] = useState('');
    const [regex, setRegex] = useState(false);
    const [levelMin, setLevelMin] = useState<DeviceLogLevel | ''>('');
    const [unit, setUnit] = useState('');
    const [sinceSec, setSinceSec] = useState<number | null>(null);
    const [anchor, setAnchor] = useState<DeviceLogAnchor>('newest');
    const [lines, setLines] = useState<KeyedLine[]>([]);
    const [hasMore, setHasMore] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<ErrorNoteInput | null>(null);
    const [live, setLive] = useState(false);

    /**
     * L'interrogation en vol : une réponse d'un tour dépassé ne compte plus, et
     * `abort` ferme son canal, ce qui arrête la lecture sur la machine. `silent`
     * pour un tic du mode direct, qui ne doit pas voiler la liste toutes les 3 s.
     */
    const queryRef = useRef<{ turn: number; abort: AbortController | null; silent: boolean }>({
        turn: 0,
        abort: null,
        silent: false
    });
    const sourcesRef = useRef<{ turn: number; abort: AbortController | null }>({ turn: 0, abort: null });
    const scrollRef = useRef<HTMLDivElement>(null);
    const sentinelRef = useRef<HTMLDivElement>(null);
    /** Lu par le minuteur du mode direct, qui ne doit pas dépendre du rendu. */
    const loadingRef = useRef(false);
    loadingRef.current = loading;
    /** Lignes déjà empilées, en ref : l'offset ne doit pas refabriquer `runQuery`. */
    const linesRef = useRef<KeyedLine[]>([]);
    const nextKeyRef = useRef(0);
    const scrollActionRef = useRef<ScrollAction>(null);
    /** Distance au bas du contenu, relevée avant une insertion en tête. */
    const bottomGapRef = useRef(0);

    // Quitter le panneau ou changer de machine ferme les canaux en cours.
    useEffect(
        () => () => {
            queryRef.current.turn++;
            queryRef.current.abort?.abort();
            sourcesRef.current.turn++;
            sourcesRef.current.abort?.abort();
        },
        [deviceId]
    );

    const selectedSource = useMemo(() => sources?.find((s) => s.id === sourceId) ?? null, [sources, sourceId]);

    // Reset when the device changes; the effect below re-fetches its sources.
    useEffect(() => {
        setSources(null);
        setSourcesError(null);
        setSourceId('');
        setLines([]);
        setAnchor('newest');
        setHasMore(false);
        setError(null);
        linesRef.current = [];
    }, [deviceId]);

    /** (Re)demande l'inventaire des sources : les conteneurs vont et viennent. */
    const requestSources = useCallback(() => {
        sourcesRef.current.abort?.abort();
        const abort = new AbortController();
        const turn = sourcesRef.current.turn + 1;
        sourcesRef.current = { turn, abort };
        setSourcesLoading(true);
        setSourcesError(null);
        // Sans réponse, le panneau dirait « détection… » pour toujours.
        let timedOut = false;
        const watchdog = setTimeout(() => {
            timedOut = true;
            abort.abort();
        }, SOURCES_TIMEOUT_MS);
        deviceLogs
            .sources(deviceId, { signal: abort.signal })
            .then(
                (found) => {
                    if (turn !== sourcesRef.current.turn) return;
                    setSources(found);
                    setSourcesLoading(false);
                    // Une source disparue entre deux inventaires ne doit pas rester
                    // sélectionnée : la requête suivante échouerait.
                    setSourceId((cur) => (found.some((s) => s.id === cur) ? cur : (found[0]?.id ?? '')));
                },
                (e: unknown) => {
                    if (turn !== sourcesRef.current.turn) return;
                    setSourcesLoading(false);
                    setSourcesError(
                        timedOut
                            ? {
                                  message: 'L’appareil n’a pas répondu à l’inventaire de ses sources de logs.',
                                  code: 'conflict'
                              }
                            : errorNote(e, 'Les sources de logs n’ont pas pu être listées.')
                    );
                }
            )
            .finally(() => clearTimeout(watchdog));
    }, [deviceId]);

    useEffect(() => requestSources(), [requestSources]);

    const runQuery = useCallback(
        (mode: LoadMode, silent = false) => {
            if (!sourceId) return;
            queryRef.current.abort?.abort();
            const abort = new AbortController();
            const turn = queryRef.current.turn + 1;
            queryRef.current = { turn, abort, silent };
            setLoading(true);
            setError(null);
            let timedOut = false;
            const watchdog = setTimeout(() => {
                timedOut = true;
                abort.abort();
            }, QUERY_TIMEOUT_MS);
            const failed = (note: ErrorNoteInput): void => {
                setLoading(false);
                // Ni la sentinelle ni le direct ne relancent en rafale une source
                // en erreur : le direct effacerait l'erreur toutes les 3 s pour
                // la reposer aussitôt.
                setHasMore(false);
                setLive(false);
                setError(note);
            };
            const filter: DeviceLogFilter = {};
            if (search.trim()) {
                filter.search = search.trim();
                if (regex) filter.regex = true;
            }
            if (levelMin) filter.levelMin = levelMin;
            if (unit.trim() && selectedSource?.kind === 'journald') filter.unit = unit.trim();
            if (sinceSec) filter.since = Math.floor(Date.now() / 1000) - sinceSec;
            deviceLogs
                .query(
                    deviceId,
                    {
                        sourceId,
                        filter: Object.keys(filter).length ? filter : undefined,
                        limit: DEVICE_LOG_PAGE_DEFAULT,
                        offset: mode === 'replace' ? 0 : linesRef.current.length,
                        anchor
                    },
                    { signal: abort.signal }
                )
                .then(
                    (page) => {
                        if (turn !== queryRef.current.turn) return;
                        setLoading(false);
                        const prepend = mode === 'more' && anchor === 'newest';
                        if (prepend) {
                            const el = scrollRef.current;
                            bottomGapRef.current = el ? el.scrollHeight - el.scrollTop : 0;
                        }
                        scrollActionRef.current =
                            mode === 'replace' ? (anchor === 'newest' ? 'bottom' : 'top') : prepend ? 'keep' : null;

                        const keyed = page.map((line) => ({ key: nextKeyRef.current++, line }));
                        const prev = linesRef.current;
                        const next = mode === 'replace' ? keyed : prepend ? [...keyed, ...prev] : [...prev, ...keyed];
                        linesRef.current = next;
                        setLines(next);
                        setHasMore(page.length >= DEVICE_LOG_PAGE_DEFAULT && next.length < MAX_LOADED_LINES);
                    },
                    (e: unknown) => {
                        if (turn !== queryRef.current.turn) return;
                        failed(
                            timedOut
                                ? {
                                      message:
                                          "L'appareil n'a pas répondu. Resserrez la fenêtre de temps ou le filtre, puis réessayez.",
                                      code: 'conflict'
                                  }
                                : errorNote(e, 'Le journal n’a pas pu être lu.')
                        );
                    }
                )
                .finally(() => clearTimeout(watchdog));
        },
        [deviceId, sourceId, search, regex, levelMin, unit, sinceSec, anchor, selectedSource]
    );

    // Debounced auto-run on any filter/source/anchor change.
    useEffect(() => {
        if (!sourceId) return;
        const t = setTimeout(() => runQuery('replace'), 300);
        return () => clearTimeout(t);
    }, [runQuery, sourceId]);

    /**
     * Remonter (ou descendre) dans l'historique et le mode direct s'excluent :
     * celui-ci réinterroge toutes les 3 s et écraserait la lecture en cours.
     */
    const loadMore = useCallback(() => {
        if (loadingRef.current || !hasMore) return;
        setLive(false);
        runQuery('more');
    }, [hasMore, runQuery]);

    useEffect(() => {
        if (!live || !sourceId) return;
        const iv = setInterval(() => {
            if (loadingRef.current) return;
            runQuery('replace', true);
        }, LIVE_INTERVAL_MS);
        return () => clearInterval(iv);
    }, [live, sourceId, runQuery]);

    // La sentinelle est en tête quand on remonte, en pied quand on part du début.
    useEffect(() => {
        if (!hasMore || loading) return;
        const sentinel = sentinelRef.current;
        const root = scrollRef.current;
        if (!sentinel || !root) return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries[0]?.isIntersecting) loadMore();
            },
            { root, rootMargin: '200px' }
        );
        observer.observe(sentinel);
        return () => observer.disconnect();
    }, [hasMore, loading, loadMore, lines.length]);

    /**
     * Le défilement se règle avant la peinture, sinon une page insérée en tête
     * fait sauter la ligne qu'on lisait.
     */
    useLayoutEffect(() => {
        const el = scrollRef.current;
        const action = scrollActionRef.current;
        scrollActionRef.current = null;
        if (!el || !action) return;
        if (action === 'bottom') el.scrollTop = el.scrollHeight;
        else if (action === 'top') el.scrollTop = 0;
        else el.scrollTop = el.scrollHeight - bottomGapRef.current;
    }, [lines]);

    const grouped = useMemo(() => {
        const g = new Map<string, DeviceLogSource[]>();
        for (const s of sources ?? []) {
            const key = KIND_GROUP[s.kind] ?? 'Autres';
            const list = g.get(key) ?? [];
            list.push(s);
            g.set(key, list);
        }
        // Les conteneurs arrivent dans l'ordre de `docker ps` (création
        // décroissante) : illisible passé quelques-uns. Les autres groupes gardent
        // leur ordre, qui est délibéré côté agent.
        const containers = g.get(CONTAINER_GROUP);
        containers?.sort(
            (a, b) =>
                Number(b.running ?? false) - Number(a.running ?? false) ||
                a.label.localeCompare(b.label, 'fr', { numeric: true })
        );
        return [...g.entries()];
    }, [sources]);

    const sourceOptions = useMemo<SearchSelectOption[]>(
        () =>
            grouped.flatMap(([group, list]) =>
                list.map((s) => ({
                    value: s.id,
                    label: s.label,
                    group,
                    detail: s.detail ?? undefined,
                    keywords: s.running ? RUNNING_KEYWORDS : undefined,
                    prefix:
                        s.kind === 'docker' ? (
                            <span className={`${styles.logDot} ${s.running ? styles.logDotOn : styles.logDotOff}`} />
                        ) : (
                            <span
                                className={`icon ${s.kind === 'syslog' ? 'icon-file' : 'icon-server'} ${styles.logKindIcon}`}
                            />
                        )
                }))
            ),
        [grouped]
    );
    // Une seule pastille ne trierait rien : la rangée n'apparaît qu'à partir de deux.
    const sourceFilters = useMemo(() => {
        const present = SOURCE_FILTERS.filter((f) => sourceOptions.some((o) => f.test(o)));
        return present.length >= 2 ? present : [];
    }, [sourceOptions]);

    const copyValue = useMemo(
        () =>
            lines
                .map(({ line }) =>
                    [formatTs(line.ts), line.level?.toUpperCase(), line.unit, line.message].filter(Boolean).join('  ')
                )
                .join('\n'),
        [lines]
    );

    // Les lignes affichées passent déjà le filtre de l'agent : il ne reste qu'à montrer où.
    const highlightRe = useMemo(() => {
        const term = search.trim();
        if (!term) return null;
        try {
            return new RegExp(regex ? term : escapeRegExp(term), 'gi');
        } catch {
            return null;
        }
    }, [search, regex]);

    if (sources === null) {
        return (
            <div className={styles.logsPanel}>
                {sourcesError ? (
                    <>
                        <ErrorNote note={sourcesError}>
                            <Button variant='secondary' onClick={requestSources}>
                                Réessayer
                            </Button>
                        </ErrorNote>
                        <DeviceChannelNote deviceId={deviceId} />
                    </>
                ) : (
                    <div className={styles.logViewWrap}>
                        <div className={styles.logView} />
                        <LoadingVeil label='Détection des sources de logs…' />
                    </div>
                )}
            </div>
        );
    }
    if (sources.length === 0) {
        return (
            <div className={styles.logsPanel}>
                <p className={styles.logHint}>Aucune source de logs détectée sur cet appareil.</p>
                <p className={styles.logHint}>{NO_CONTAINERS_HINT}</p>
                <div className={styles.logToolbar}>
                    <Button variant='secondary' onClick={requestSources} disabled={sourcesLoading}>
                        Réessayer
                    </Button>
                </div>
            </div>
        );
    }

    const sentinel = hasMore ? (
        <div ref={sentinelRef} className={styles.logSentinel} />
    ) : lines.length >= MAX_LOADED_LINES ? (
        <p className={styles.logSentinel}>
            Plafond de {MAX_LOADED_LINES.toLocaleString('fr-FR')} lignes atteint. Resserrez la recherche ou la fenêtre
            de temps.
        </p>
    ) : null;
    const showVeil = loading && !queryRef.current.silent;

    // Ce qui restreint la lecture, dit en clair quand elle revient vide.
    const sinceSpan = TIME_PRESETS.find((p) => p.seconds === sinceSec)?.span ?? '';
    const restrictions = [
        levelMin && `de niveau ${LEVEL_LABELS[levelMin].toLowerCase()} ou plus`,
        search.trim() && `contenant « ${search.trim()} »`,
        selectedSource?.kind === 'journald' && unit.trim() && `de l’unité « ${unit.trim()} »`,
        sinceSpan && `sur ${sinceSpan}`
    ].filter(Boolean);
    const clearRestrictions = () => {
        setLevelMin('');
        setSearch('');
        setUnit('');
        setSinceSec(null);
    };

    return (
        <div className={styles.logsPanel}>
            <div className={styles.logToolbar}>
                <div className={styles.logToolbarStart}>
                    <SearchSelect
                        value={sourceId}
                        options={sourceOptions}
                        filters={sourceFilters}
                        onChange={setSourceId}
                        aria-label='Source de logs'
                        placeholder='Choisir une source…'
                        searchPlaceholder='Chercher une source…'
                        resizeKey='devices.logs.source'
                        className={styles.logSourceSelect}
                    />
                    <button
                        type='button'
                        className={styles.logIconBtn}
                        onClick={requestSources}
                        disabled={sourcesLoading}
                        title='Réinventorier les sources (conteneurs démarrés depuis, nouveaux fichiers…)'
                        aria-label='Réinventorier les sources'
                    >
                        <span className={`icon icon-refresh ${sourcesLoading ? styles.spinning : ''}`} />
                    </button>
                </div>

                <div className={styles.logToolbarEnd}>
                    <TextInput
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder={regex ? 'Regex…' : 'Rechercher…'}
                        className={styles.logSearch}
                    />
                    <button
                        type='button'
                        className={`${styles.logIconBtn} ${regex ? styles.logToggleOn : ''}`}
                        onClick={() => setRegex((v) => !v)}
                        aria-pressed={regex}
                        title='Interpréter la recherche comme une expression régulière'
                    >
                        .*
                    </button>
                    {selectedSource?.kind === 'journald' && (
                        <TextInput
                            value={unit}
                            onChange={(e) => setUnit(e.target.value)}
                            placeholder='unité (ex. nginx.service)'
                            className={styles.logUnitInput}
                        />
                    )}
                    <SearchSelect
                        value={levelMin}
                        options={LEVEL_OPTIONS}
                        onChange={setLevelMin}
                        aria-label='Niveau minimum'
                        className={styles.logLevelSelect}
                    />
                </div>
            </div>

            <div className={styles.logTimeRow}>
                {TIME_PRESETS.map((p) => (
                    <button
                        key={p.label}
                        type='button'
                        className={`${styles.logTimeBtn} ${sinceSec === p.seconds ? styles.logTimeBtnOn : ''}`}
                        onClick={() => setSinceSec(p.seconds)}
                    >
                        {p.label}
                    </button>
                ))}
                <div className={styles.logAnchorGroup}>
                    <button
                        type='button'
                        className={`${styles.logTimeBtn} ${anchor === 'oldest' ? styles.logTimeBtnOn : ''}`}
                        onClick={() => {
                            setLive(false);
                            setAnchor('oldest');
                        }}
                        title='Sauter aux toutes premières lignes du journal, sans charger ce qu’il y a entre'
                    >
                        Début du journal
                    </button>
                    <button
                        type='button'
                        className={`${styles.logTimeBtn} ${anchor === 'newest' ? styles.logTimeBtnOn : ''}`}
                        onClick={() => setAnchor('newest')}
                        title='Revenir aux lignes les plus récentes'
                    >
                        Plus récent
                    </button>
                </div>
                <div className={styles.logTimeEnd}>
                    <DeviceChannelNote deviceId={deviceId} className={styles.logSealed} />
                    <span className={styles.logCount}>{`${lines.length} ligne${lines.length > 1 ? 's' : ''}`}</span>
                    <CopyButton value={copyValue} label='Copier les lignes affichées' />
                    <button
                        type='button'
                        className={`${styles.logTimeBtn} ${styles.logRowAction} ${live ? styles.logTimeBtnOn : ''}`}
                        onClick={() => setLive((v) => !v)}
                        aria-pressed={live}
                        title='Relire le journal toutes les 3 secondes'
                    >
                        <span className={`icon ${live ? 'icon-pause' : 'icon-play'}`} aria-hidden='true' />
                        Live
                    </button>
                    <button
                        type='button'
                        className={`${styles.logTimeBtn} ${styles.logRowAction}`}
                        onClick={() => runQuery('replace')}
                        disabled={loading}
                    >
                        <span className={`icon icon-refresh ${loading ? styles.spinning : ''}`} aria-hidden='true' />
                        Actualiser
                    </button>
                </div>
            </div>

            {sourcesError && <ErrorNote note={sourcesError} />}
            {!sources.some((s) => s.kind === 'docker') && <p className={styles.logHint}>{NO_CONTAINERS_HINT}</p>}

            <div className={styles.logViewWrap}>
                <div className={styles.logView} ref={scrollRef}>
                    {error ? (
                        <ErrorNote note={error} />
                    ) : lines.length === 0 && !loading ? (
                        <div className={styles.logEmpty}>
                            <p className={styles.logHint}>
                                {restrictions.length > 0
                                    ? `Aucune ligne ${restrictions.join(', ')}.`
                                    : 'Ce journal est vide.'}
                            </p>
                            {restrictions.length > 0 ? (
                                <Button variant='secondary' onClick={clearRestrictions}>
                                    Retirer les filtres
                                </Button>
                            ) : (
                                selectedSource?.kind === 'docker' && (
                                    <p className={styles.logHint}>{EMPTY_CONTAINER_HINT}</p>
                                )
                            )}
                        </div>
                    ) : (
                        <>
                            {anchor === 'newest' && sentinel}
                            {lines.map(({ key, line: l }) => (
                                <div key={key} className={`${styles.logLine} ${(l.level && LINE_TONE[l.level]) || ''}`}>
                                    <span className={styles.logTs}>{formatTs(l.ts)}</span>
                                    {l.level && (
                                        <span className={`${styles.logLvl} ${LEVEL_CLASS[l.level]}`}>{l.level}</span>
                                    )}
                                    {l.unit && <span className={styles.logUnit}>{highlight(l.unit, highlightRe)}</span>}
                                    <span className={styles.logMsg}>{highlight(l.message, highlightRe)}</span>
                                </div>
                            ))}
                            {anchor === 'oldest' && sentinel}
                        </>
                    )}
                </div>
                {showVeil && (
                    <LoadingVeil
                        delayed
                        align={anchor === 'oldest' ? 'top' : 'center'}
                        label={lines.length === 0 ? 'Lecture du journal…' : undefined}
                    />
                )}
            </div>
        </div>
    );
}
