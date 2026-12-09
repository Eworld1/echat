import { useEffect, useState } from 'react';

/** Move inside eChat Learning (/learning/...) the way the rest of eChat moves: history + echat:navigate. */
export function goLearning(path: string) {
  window.history.pushState({ echatApp: true, tab: 'learning' }, '', path);
  window.dispatchEvent(new Event('echat:navigate'));
  window.scrollTo({ top: 0 });
}
/** The current /learning/... address (follows Back and in-app navigation). */
export function useLearningPath(): { path: string; search: URLSearchParams } {
  const read = () => ({ path: window.location.pathname.replace(/\/+$/, '') || '/learning', search: new URLSearchParams(window.location.search) });
  const [state, setState] = useState(read);
  useEffect(() => {
    const update = () => setState(read());
    window.addEventListener('echat:navigate', update);
    window.addEventListener('popstate', update);
    return () => { window.removeEventListener('echat:navigate', update); window.removeEventListener('popstate', update); };
  }, []);
  return state;
}
