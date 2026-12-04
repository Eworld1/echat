import { useEffect, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { usePreferences } from '../../context/PreferencesContext';
import { api } from '../../services/api';
import { CHAT_SETTINGS_EVENT, getChatSettings, setChatSettings, type ChatSettingsData } from '../../services/chatSettings';
import { RECONNECTED_EVENT } from '../../services/connection';

/**
 * Keeps this phone's chat settings the same as the account: loads them after sign-in (and after a
 * reconnect), takes live changes from the person's other phones, and puts the saved theme on the whole
 * app. A theme picked anywhere in eChat (Settings page or Chat settings) is saved to the account too.
 */
export const ChatSettingsSync: React.FC = () => {
  const { user } = useAuth();
  const { theme, setTheme } = usePreferences();
  const uid = user?.id || '';
  const loaded = useRef(false);
  const themeRef = useRef(theme);
  themeRef.current = theme;

  useEffect(() => {
    loaded.current = false;
    if (!uid) return;
    let alive = true;
    const apply = (settings: ChatSettingsData) => {
      setChatSettings(uid, settings);
      if (settings.theme && settings.theme !== themeRef.current) setTheme(settings.theme);
      loaded.current = true;
    };
    const load = () => { void api.getChatSettings().then(result => { if (alive) apply(result.settings || {}); }).catch(() => { /* offline: the copy on this phone stays */ }); };
    load();
    const onLive = (event: Event) => { const settings = (event as CustomEvent<ChatSettingsData>).detail; if (settings && typeof settings === 'object') apply(settings); };
    window.addEventListener(CHAT_SETTINGS_EVENT, onLive);
    window.addEventListener(RECONNECTED_EVENT, load);
    return () => { alive = false; window.removeEventListener(CHAT_SETTINGS_EVENT, onLive); window.removeEventListener(RECONNECTED_EVENT, load); };
  }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps

  // A theme chosen on the Settings page is saved to the account, so it comes back on every phone.
  useEffect(() => {
    if (!uid || !loaded.current) return;
    if (getChatSettings(uid).theme === theme) return;
    void api.updateChatSettings({ theme }).then(settings => setChatSettings(uid, settings)).catch(() => {});
  }, [theme, uid]);

  return null;
};
