import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from '../components/ErrorBoundary.tsx';
import { PreferencesProvider } from '../context/PreferencesContext.tsx';
import { MessengerRoot } from './MessengerApp.tsx';
import '../index.css';
import { installAvatarFallback } from '../utils/avatar';
import { UpdateToast } from '../components/UpdateToast.tsx';
import { startUpdateChecks } from '../services/appUpdate';

installAvatarFallback();
// A new version is out -> small "New update available · Refresh" toast (never a forced reload).
startUpdateChecks();

// Own worker for /messenger: opens offline with the last saved chats. Production only.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/messenger-sw.js', { scope: '/messenger' }).catch(err => console.warn('Messenger service worker not registered:', err));
  });
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <PreferencesProvider>
      <MessengerRoot />
      <UpdateToast />
    </PreferencesProvider>
  </ErrorBoundary>,
);
