import { createRoot } from 'react-dom/client';
import { hydrateChatCache } from './services/chatCache';
import App from './App.tsx';
import { ConnectionScreen } from './components/ConnectionScreen.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { PreferencesProvider } from './context/PreferencesContext.tsx';
import './index.css';
// Main platform only (never Echat Chat): Echat green and white instead of Facebook blue.
import './styles/echat-main-green.css';
import { installAvatarFallback } from './utils/avatar';
import { installConnectionWatcher } from './services/connection';
import { preloadEchatLogo } from './components/EchatLogo';
import { UpdateToast } from './components/UpdateToast.tsx';
import { startUpdateChecks } from './services/appUpdate';
import { installCrashNotes } from './services/diag';

// Crashes nobody caught: a short private note for developers (never shown to people).
installCrashNotes();

// Any profile picture that fails to load turns into an initials circle (no broken-image icons).
installAvatarFallback();

// Offline / server busy -> a small "Connecting to Echat…" bar on top (the page stays on screen).
installConnectionWatcher();
// A new version is out -> small "New update available · Refresh" toast (never a forced reload).
startUpdateChecks();
// The official logo is kept in memory so the offline screen can still show it.
preloadEchatLogo();

// Makes the app installable and fast. Production only, so dev hot-reload is never cached.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(err => console.warn('Service worker not registered:', err));
    // Push notifications worker (public/firebase-messaging-sw.js), ready before "Turn on" is tapped.
    navigator.serviceWorker.register('/firebase-messaging-sw.js', { scope: '/firebase-cloud-messaging-push-scope' }).catch(err => console.warn('Push service worker not registered:', err));
  });
}

// Saved chats (IndexedDB) are loaded first so they show at once, even offline. Never waits more than 0.8 s.
void Promise.race([hydrateChatCache(), new Promise(resolve => window.setTimeout(resolve, 800))]).finally(() => {
  createRoot(document.getElementById('root')!).render(
    <ErrorBoundary>
      <PreferencesProvider>
        <ConnectionScreen />
        <App />
        <UpdateToast />
      </PreferencesProvider>
    </ErrorBoundary>,
  );
});
