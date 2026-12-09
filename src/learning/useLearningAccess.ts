import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { auth } from '../services/firebase';
import { learningApi } from './learningApi';

/**
 * Is eChat Learning switched on for this person? (Server switch LEARNING_ENABLED: off / admins / on.)
 * Asked once per signed-in account; until the answer arrives the Learning menu item stays hidden.
 */
const answers = new Map<string, boolean>();
/** true / false, or null while the answer is not known yet. */
export function useLearningAccess(): boolean | null {
  const { user } = useAuth();
  const uid = user?.id || '';
  const [enabled, setEnabled] = useState<boolean | null>(() => (uid ? answers.get(uid) ?? null : false));
  useEffect(() => {
    if (!uid) { setEnabled(false); return; }
    if (answers.has(uid)) { setEnabled(answers.get(uid)!); return; }
    setEnabled(null);
    let alive = true;
    let timer = 0;
    const ask = async (tries: number) => {
      // The app can show the saved profile before the login itself has loaded: wait for it, or the
      // server would (rightly) answer as if nobody were logged in.
      await auth.authStateReady().catch(() => undefined);
      try {
        const result = await learningApi.status();
        if (!alive) return;
        if (result.signedIn) { answers.set(uid, result.enabled); setEnabled(result.enabled); return; }
        if (tries > 0) { timer = window.setTimeout(() => void ask(tries - 1), 2000); return; }
        setEnabled(false);
      } catch { if (alive) setEnabled(false); /* offline: hidden, asked again next time */ }
    };
    void ask(5);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [uid]);
  return enabled;
}
