import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache } from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getAnalytics, isSupported } from "firebase/analytics";
import firebaseAppletConfig from "../../firebase-applet-config.json";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || firebaseAppletConfig.apiKey,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || firebaseAppletConfig.authDomain,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || firebaseAppletConfig.projectId,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || firebaseAppletConfig.storageBucket,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || firebaseAppletConfig.messagingSenderId,
  appId: import.meta.env.VITE_FIREBASE_APP_ID || firebaseAppletConfig.appId,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || firebaseAppletConfig.measurementId
};

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);

const databaseId = import.meta.env.VITE_FIREBASE_DATABASE_ID || firebaseAppletConfig.firestoreDatabaseId || "(default)";

let firestoreInstance: ReturnType<typeof getFirestore>;
try {
  // Device cache (IndexedDB): reopening Echat reuses data already downloaded, and listeners that
  // reconnect only pay for documents that changed. This cuts Firestore reads a lot.
  let localCache;
  try { localCache = persistentLocalCache({ tabManager: persistentMultipleTabManager() }); }
  catch { localCache = memoryLocalCache(); }
  firestoreInstance = initializeFirestore(app, {
    experimentalAutoDetectLongPolling: true,
    localCache,
  }, databaseId !== "(default)" ? databaseId : undefined);
} catch {
  firestoreInstance = (databaseId && databaseId !== "(default)") 
    ? getFirestore(app, databaseId) 
    : getFirestore(app);
}

export const db = firestoreInstance;
export const firestore = db;

/**
 * Echat Live's database. The Go Live functions (Vercel) keep every live there: liveStreams/{id} (the live, its
 * room, viewers, comments) and lives/{hostId} (who is live). That is the project's (default) database, NOT the
 * app's database above, so live screens must read it here, or they read an empty copy (comments said
 * "This live was not found", the viewer count stayed at 0). Override with VITE_LIVE_FIREBASE_DATABASE_ID.
 */
const liveDatabaseId = (import.meta.env.VITE_LIVE_FIREBASE_DATABASE_ID || "(default)").trim();
let liveFirestoreInstance: ReturnType<typeof getFirestore> = firestoreInstance;
if (liveDatabaseId !== databaseId) {
  try { liveFirestoreInstance = initializeFirestore(app, { experimentalAutoDetectLongPolling: true, localCache: memoryLocalCache() }, liveDatabaseId !== "(default)" ? liveDatabaseId : undefined); }
  catch { liveFirestoreInstance = liveDatabaseId !== "(default)" ? getFirestore(app, liveDatabaseId) : getFirestore(app); }
}
export const liveDb = liveFirestoreInstance;
export { firestoreInstance, liveFirestoreInstance };

export const storage = getStorage(app);

// Initialize analytics safely if supported in the current environment
let analyticsInstance: ReturnType<typeof getAnalytics> | null = null;
if (typeof window !== 'undefined') {
  isSupported().then(supported => {
    if (supported) {
      analyticsInstance = getAnalytics(app);
    }
  }).catch(() => {
    // Analytics not supported or blocked, ignore
  });
}

export const analytics = analyticsInstance;
export default app;