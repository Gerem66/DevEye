import { MotionConfig } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';

import HomePage from './Pages/Home/index.js';
import LoginPage from './Pages/Login/index.js';
import MaintenancePage from './Pages/Maintenance';
import PasswordResetPage from './Pages/PasswordReset';
import SignupPage from './Pages/Signup';
import WaitingRoomPage from './Pages/WaitingRoom';
import { readPasswordResetRoute, type PasswordResetRoute } from './Pages/PasswordReset/route';
import { readSignupRoute, type SignupRoute } from './Pages/Signup/route';
import { useRootView } from './telemetry/useView';
import { RecoveryCodeDialog } from './Components/RecoveryCodeDialog';
import { SecrecyGate } from './Components/SecrecyGate';
import { StepUpGate } from './Components/StepUpGate';
import ErrorBoundary from './Components/ErrorBoundary';
import { ReportButton } from './Components/ReportButton';
import { AuthProvider, useAuth } from './auth/AuthProvider';
import { useAdmission } from './stores/admission';
import { useLocalUser } from './stores/currentUser';
import { refreshPublicMaintenance, useSiteMaintenance } from './stores/maintenance';
import { primeStatusPage } from './stores/statusPage';

import './Styles/theme.css';
import './Styles/fonts.css';
import './Styles/icons.css';
import './Styles/icons.generated.css';
// La feuille des modules privés est importée ici, pas par un `@import` depuis la
// précédente : postcss fusionne un `@import` hors du pipeline des plugins, et
// l'inlining des icônes ne la verrait jamais. Elle est toujours écrite par
// `gen:features`, vide s'il n'y a aucun module privé.
import './Styles/icons.local.css';
import './Styles/live.css';
import './Styles/input.css';
import './Styles/boot.css';

function AppRoot() {
    const { status, refresh, logout } = useAuth();
    const [signup, setSignup] = useState<SignupRoute | null>(readSignupRoute);
    const [reset, setReset] = useState<PasswordResetRoute | null>(readPasswordResetRoute);
    const [loginPrefill, setLoginPrefill] = useState<string | undefined>(undefined);
    const maintenance = useSiteMaintenance();
    const localUser = useLocalUser();
    const [adminLogin, setAdminLogin] = useState(false);
    // Tout compte d'ici hors l'administrateur. Sa session reste ouverte : elle
    // reprend à la levée, sans nouvelle connexion.
    const heldOut = maintenance.site && !(status === 'authenticated' && localUser?.role === 'admin');
    // Les places simultanées le font attendre : la session est ouverte, la socket relance.
    const admission = useAdmission();
    const waiting = status === 'authenticated' && admission !== null;
    useRootView(
        heldOut
            ? adminLogin
                ? 'auth/login'
                : 'auth/maintenance'
            : waiting
              ? 'auth/queue'
              : signup && (signup.kind === 'verify' || status !== 'authenticated')
                ? `auth/signup${signup.kind === 'verify' ? '/verify' : ''}`
                : reset && (reset.kind === 'reset' || status !== 'authenticated')
                  ? `auth/${reset.kind}`
                  : status === 'anonymous'
                    ? 'auth/login'
                    : null
    );

    useEffect(() => primeStatusPage(), []);

    // Sans socket ni bundle, seul l'état public dit la maintenance.
    useEffect(() => {
        if (status === 'anonymous') void refreshPublicMaintenance();
    }, [status]);

    const wasHeldOut = useRef(heldOut);
    useEffect(() => {
        if (wasHeldOut.current && !maintenance.site) {
            setAdminLogin(false);
            void refresh();
        }
        wasHeldOut.current = heldOut;
    }, [heldOut, maintenance.site, refresh]);

    // Le jeton quitte la barre d'adresse dès qu'il est lu : il ne reste ni dans
    // l'historique ni sous les yeux pendant que le formulaire se remplit.
    useEffect(() => {
        if (signup?.kind === 'verify') window.history.replaceState({}, '', '/signup/verify');
    }, [signup]);
    useEffect(() => {
        if (reset?.kind === 'reset') window.history.replaceState({}, '', '/reset-password');
    }, [reset]);

    useEffect(() => {
        const onPop = (): void => {
            setSignup(readSignupRoute());
            setReset(readPasswordResetRoute());
        };
        window.addEventListener('popstate', onPop);
        return () => window.removeEventListener('popstate', onPop);
    }, []);

    const go = (path: string): void => {
        window.history.pushState({}, '', path);
        setSignup(readSignupRoute());
        setReset(readPasswordResetRoute());
    };

    if (heldOut && !adminLogin) {
        return (
            <MaintenancePage
                message={maintenance.message}
                onAdminLogin={() => {
                    // Un compte ouvert passe la main : le formulaire ne sert
                    // qu'à une session neuve.
                    if (status === 'authenticated') void logout().then(() => setAdminLogin(true));
                    else setAdminLogin(true);
                }}
            />
        );
    }
    if (heldOut) return <LoginPage onBack={() => setAdminLogin(false)} />;
    if (waiting) return <WaitingRoomPage admission={admission} onLogout={() => void logout()} />;

    return (
        <>
            {/* Le bouton de signalement, frère et non enfant, survit à la chute
                de l'accueil : l'écran de secours peut donc proposer le signalement. */}
            {status === 'authenticated' && (
                <ErrorBoundary variant='page' canReport>
                    <HomePage />
                </ErrorBoundary>
            )}
            {status === 'authenticated' && <SecrecyGate />}
            {status === 'authenticated' && <RecoveryCodeDialog />}
            {status === 'authenticated' && <StepUpGate />}
            {/* Monté ici et non dans l'accueil : le bouton doit survivre à
                n'importe quelle vue, et se poser au-dessus d'elles toutes. */}
            {status === 'authenticated' && <ReportButton />}

            {/* L'inscription prend l'écran à la place du login. Elle reste montée
                après l'ouverture de la session et s'efface d'elle-même, à la fin de
                son animation : la démonter sur le statut couperait sa barre de
                progression en plein vol. */}
            {signup && (signup.kind === 'verify' || status !== 'authenticated') ? (
                <SignupPage
                    route={signup}
                    onDone={() => {
                        window.history.replaceState({}, '', '/');
                        setSignup(null);
                    }}
                    onLogin={() => go('/')}
                    onRestart={() => go('/signup')}
                />
            ) : reset && (reset.kind === 'reset' || status !== 'authenticated') ? (
                <PasswordResetPage
                    route={reset}
                    onLogin={(username) => {
                        setLoginPrefill(username);
                        go('/');
                    }}
                    onRestart={() => go('/forgot-password')}
                />
            ) : (
                <LoginPage
                    onSignup={() => go('/signup')}
                    onForgot={() => go('/forgot-password')}
                    prefillUsername={loginPrefill}
                />
            )}
        </>
    );
}

function App() {
    return (
        // `reducedMotion="user"` honours the OS "reduce motion" setting: framer
        // skips the heavy transform/layout morphs, keeping cheap opacity fades.
        <MotionConfig reducedMotion='user'>
            <AuthProvider>
                <AppRoot />
            </AuthProvider>
        </MotionConfig>
    );
}

export default App;
