import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
    Button,
    DeviceChannelNote,
    DeviceKeyCheck,
    errorNote,
    ErrorNote,
    FeatureSettingsButton,
    openAgentChannel,
    useDeviceKey,
    WsError,
    type AgentChannel,
    type ErrorNoteInput
} from 'deveye-sdk-client';
import {
    AGENT_TERM_OPEN,
    TERMINAL_PIECE_BYTES,
    terminalClearFields,
    terminalMessage,
    terminalUser,
    type TerminalExit
} from '@deveye/types';

import { agent } from './api';
import { currentDevices, useDevices } from './store';
import styles from './style.module.css';

/**
 * Les réglages du terminal portés par l'appareil, lus à l'instant où on en a
 * besoin : ils vivent dans la liste de l'espace, qui se rafraîchit en direct.
 */
function terminalPrefs(deviceId: string): { user: string | undefined; closeOnExit: boolean } {
    const device = currentDevices().find((d) => d.id === deviceId);
    const u = device?.terminalDefaultUser ?? '';
    return {
        user: u && terminalUser.safeParse(u).success ? u : undefined,
        closeOnExit: device?.terminalCloseOnExit ?? true
    };
}

/** Les couleurs du terminal, prises au thème (`--terminal-*`, sombres dans les deux). */
function themeColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (name: string) => cs.getPropertyValue(name).trim();
    return {
        background: v('--terminal-bg'),
        foreground: v('--terminal-fg'),
        cursor: v('--terminal-cursor'),
        selectionBackground: v('--terminal-selection')
    };
}

/**
 * Interactive remote terminal for one device, backed by an agent-side PTY:
 * xterm.js bridged over an encrypted channel to the agent, PTY sized to the
 * viewport, session closed on unmount. What is typed and what the shell
 * writes are sealed here and on the machine: the server relays them unread.
 */
export function TerminalPanel({ deviceId, onClose }: { deviceId: string; onClose?: () => void }) {
    const containerRef = useRef<HTMLDivElement>(null);
    const deviceName = useDevices().devices.find((d) => d.id === deviceId)?.name ?? 'Appareil';
    const deviceKey = useDeviceKey(deviceId);
    const [exited, setExited] = useState<{ code: number | null; error?: string } | null>(null);
    /** La session n'a pas pu s'ouvrir : un échec de la commande, pas une fin de shell. */
    const [failure, setFailure] = useState<ErrorNoteInput | null>(null);
    // Bumped to force a full remount of the effect (a fresh session) on "restart".
    const [generation, setGeneration] = useState(0);
    const relaunch = () => setGeneration((g) => g + 1);
    // La clé changée vient d'être confirmée ici : la session repart d'elle-même.
    const keyChanged = useRef(false);
    useEffect(() => {
        if (failure && keyChanged.current && deviceKey.status === 'verified') relaunch();
        keyChanged.current = deviceKey.status === 'changed';
    }, [deviceKey.status, failure]);
    // In a ref so the session effect never re-runs on a parent re-render.
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        setExited(null);
        setFailure(null);

        const term = new Terminal({
            cursorBlink: true,
            // The app's bundled Powerline-patched Meslo first (Styles/fonts.css), so
            // prompt separators render for every viewer; then any local Nerd Font.
            fontFamily:
                "'MesloLGS', 'MesloLGS NF', 'FiraCode Nerd Font', 'Hack Nerd Font', 'JetBrainsMono Nerd Font', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
            fontSize: 13,
            scrollback: 5000,
            theme: themeColors()
        });
        const fit = new FitAddon();
        term.loadAddon(fit);
        term.open(container);

        let disposed = false;
        let channel: AgentChannel | null = null;
        let over = false;
        // Fin du shell : la popup se ferme, ou reste avec le bandeau. Une session
        // coupée se dit toujours.
        const ended = (exit: TerminalExit) => {
            if (over || disposed) return;
            over = true;
            if (!exit.error && terminalPrefs(deviceId).closeOnExit) onCloseRef.current?.();
            else setExited({ code: exit.code ?? null, error: exit.error });
        };
        const safeFit = () => {
            try {
                fit.fit();
            } catch {
                /* container not laid out yet */
            }
        };

        // Open the PTY once the terminal has a size.
        requestAnimationFrame(() => {
            if (disposed) return;
            safeFit();
            term.focus();
            // xterm measures glyph-cell size eagerly: re-fit and repaint once the
            // bundled font is loaded, or the first paint looks misaligned.
            void document.fonts.load("13px 'MesloLGS'").then(() => {
                if (disposed) return;
                safeFit();
                term.refresh(0, term.rows - 1);
            });
            const size = { cols: term.cols, rows: term.rows };
            const user = terminalPrefs(deviceId).user;
            openAgentChannel({
                deviceId,
                kind: AGENT_TERM_OPEN,
                clear: terminalClearFields({ ...size, user }),
                open: ({ channelId, opening }) =>
                    agent.send('agent.termOpen', { deviceId, channelId, ...size, user, opening }),
                // La machine n'écrit pas plus vite que le terminal n'affiche : son
                // crédit lui revient quand xterm a pris ce qu'elle a envoyé.
                onMessage: (plain) => {
                    const event = terminalMessage.readEvent(plain);
                    if (event?.kind === 'exit') return ended(event.exit);
                    if (event?.kind !== 'output') return;
                    return new Promise<void>((shown) => term.write(event.bytes, shown));
                },
                onClose: (error) => {
                    if (error !== null) ended({ error });
                }
            }).then(
                (opened) => {
                    if (disposed) return opened.close();
                    channel = opened;
                    // La fenêtre a pu bouger pendant l'ouverture.
                    if (term.cols !== size.cols || term.rows !== size.rows) pushResize();
                },
                (e: unknown) => {
                    if (disposed) return;
                    // Le refus qui revient jusqu'ici est celui d'une invite du code refermée.
                    if (e instanceof WsError && e.code === 'stepup_required') onCloseRef.current?.();
                    else setFailure(errorNote(e, 'La session n’a pas pu s’ouvrir.'));
                }
            );
        });

        // Keystrokes / paste → agent, a pasted megabyte in pieces a frame can hold.
        const encoder = new TextEncoder();
        const onData = term.onData((d) => {
            const bytes = encoder.encode(d);
            for (let at = 0; at < bytes.length; at += TERMINAL_PIECE_BYTES) {
                const piece = terminalMessage.input(bytes.subarray(at, at + TERMINAL_PIECE_BYTES));
                void channel?.send(piece).catch(() => {});
            }
        });

        // Viewport changes → resize the PTY to match. A window being dragged asks
        // for dozens: only the size it settles on travels behind the one in flight.
        let resizing = false;
        let resizeAgain = false;
        const pushResize = () => {
            if (!channel) return;
            if (resizing) {
                resizeAgain = true;
                return;
            }
            resizing = true;
            void channel
                .send(terminalMessage.resize(term.cols, term.rows))
                .catch(() => {})
                .finally(() => {
                    resizing = false;
                    if (!resizeAgain) return;
                    resizeAgain = false;
                    pushResize();
                });
        };
        const onResize = term.onResize(pushResize);
        const observer = new ResizeObserver(() => {
            safeFit();
        });
        observer.observe(container);

        return () => {
            disposed = true;
            onData.dispose();
            onResize.dispose();
            observer.disconnect();
            channel?.close();
            term.dispose();
        };
    }, [deviceId, generation]);

    const endActions = (
        <>
            <Button variant='secondary' onClick={relaunch}>
                Relancer
            </Button>
            <Button variant='ghost' onClick={() => onCloseRef.current?.()}>
                Fermer
            </Button>
        </>
    );

    return (
        <div className={styles.terminalWrap}>
            {/* Une clé changée refuse l'ouverture : c'est ici qu'elle se compare. */}
            {failure && deviceKey.status === 'changed' && <DeviceKeyCheck deviceId={deviceId} />}
            {/* Les réglages vivent dans la coquille, à l'échelle de CET
                appareil ; relancer applique un nouveau compte. */}
            <div className={styles.terminalBar}>
                <DeviceChannelNote deviceId={deviceId} className={styles.terminalSealed} />
                <Button variant='ghost' icon='refresh' onClick={relaunch} title='Relancer la session'>
                    Relancer la session
                </Button>
                <FeatureSettingsButton
                    scope={{ kind: 'item', feature: 'devices', itemId: deviceId, itemLabel: deviceName }}
                    variant='ghost'
                />
            </div>
            <div className={styles.terminalHost}>
                <div className={styles.terminalMount} ref={containerRef} />
            </div>
            <ErrorNote note={failure}>{endActions}</ErrorNote>
            {exited && (
                <div className={styles.terminalExit}>
                    <span>
                        {exited.error
                            ? `Session terminée : ${exited.error}`
                            : `Session terminée${exited.code != null ? ` (code ${exited.code})` : ''}.`}
                    </span>
                    <div className={styles.terminalExitActions}>{endActions}</div>
                </div>
            )}
        </div>
    );
}
