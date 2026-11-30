import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ConnectionScreen } from './components/ConnectionScreen.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { PreferencesProvider } from './context/PreferencesContext.tsx';
import './index.css';
import { installAvatarFallback } from './utils/avatar';
import { installConnectionWatcher } from './services/connection';
import { preloadEchatLogo } from './components/EchatLogo';

// Any profile picture that fails to load turns into an initials circle (no broken-image icons).
installAvatarFallback();

// Offline / server unreachable -> full "Connecting to eChat..." screen on every page (no red error text).
installConnectionWatcher();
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

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <PreferencesProvider>
      <ConnectionScreen />
      <App />
    </PreferencesProvider>
  </ErrorBoundary>,
);
