import { createRoot } from 'react-dom/client';
import { hydrateChatCache } from '../services/chatCache';
import { ErrorBoundary } from '../components/ErrorBoundary.tsx';
import { PreferencesProvider } from '../context/PreferencesContext.tsx';
import { MessengerRoot } from './MessengerApp.tsx';
import '../index.css';
import './echat-chat.css';
import { installAvatarFallback } from '../utils/avatar';
import { UpdateToast } from '../components/UpdateToast.tsx';
import { startUpdateChecks } from '../services/appUpdate';
import { CHAT_BASE } from './chatBase';
import { installCrashNotes } from '../services/diag';

// Crashes nobody caught: a short private note for developers (never shown to people).
installCrashNotes();
installAvatarFallback();
// A new version is out -> small "New update available · Refresh" toast (never a forced reload).
startUpdateChecks();

// Echat Chat's own worker, only for its own address (/chat, or /messenger for older installs): keeps the app
// and its saved chats opening offline, and never touches the main Echat app's worker or caches. Production only.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    const [script, scope] = CHAT_BASE === '/chat' ? ['/chat-sw.js', '/chat'] : ['/messenger-sw.js', '/messenger'];
    navigator.serviceWorker.register(script, { scope }).catch(err => console.warn('Echat Chat service worker not registered:', err));
  });
}

// Saved chats (IndexedDB) are loaded first so they show at once, even offline. Never waits more than 0.8 s.
void Promise.race([hydrateChatCache(), new Promise(resolve => window.setTimeout(resolve, 800))]).finally(() => {
  createRoot(document.getElementById('root')!).render(
    <ErrorBoundary>
      <PreferencesProvider>
        <MessengerRoot />
        <UpdateToast />
      </PreferencesProvider>
    </ErrorBoundary>,
  );
});
