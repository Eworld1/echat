import { nativeCall, nativePlugin } from './nativeApp';

/**
 * Native Google sign-in in the Echat Android app (@capacitor-firebase/authentication, skipNativeAuth): Android's
 * own Google account picker returns a Google ID token, and the website signs in to Firebase with it
 * (signInWithCredential), so it is the same Firebase user and the same Echat account as on the website.
 * Google blocks its web sign-in pages inside apps, which is why the app can't use the website's popup/redirect.
 * Browsers and the PWA never use this (nativeGoogleAvailable() is false there).
 */
const PLUGIN = 'FirebaseAuthentication';
export const nativeGoogleAvailable = () => nativePlugin(PLUGIN);

/** The person closed the account picker: not an error, nothing to show. */
export class GoogleSignInCancelled extends Error {}
const isCancel = (error: unknown) => /cancel|12501|closed by the user|user closed/i.test(String((error as Error)?.message || error));

type SignInResult = { credential?: { idToken?: string } | null };

/** Show the Google account picker and return the chosen account's Google ID token. */
export async function nativeGoogleIdToken(): Promise<string> {
  const attempt = (useCredentialManager: boolean) => nativeCall<SignInResult>(PLUGIN, 'signInWithGoogle', { useCredentialManager });
  let result: SignInResult;
  try {
    result = await attempt(true); // Android's account sheet (Credential Manager)
  } catch (error) {
    if (isCancel(error)) throw new GoogleSignInCancelled();
    console.warn('[Google sign-in] Account sheet unavailable, using the Google account picker:', (error as Error)?.message || error);
    try { result = await attempt(false); } // the classic Google account picker
    catch (second) {
      if (isCancel(second)) throw new GoogleSignInCancelled();
      console.warn('[Google sign-in] Failed:', (second as Error)?.message || second);
      throw new Error('Google sign-in did not work on this phone. Please try again, or log in with your email and password.');
    }
  }
  const idToken = result?.credential?.idToken;
  if (!idToken) throw new Error('Google did not finish the sign-in. Please try again.');
  return idToken;
}

/** Logging out of Echat also forgets the Google account in the app, so the picker shows next time. */
export async function nativeGoogleSignOut(): Promise<void> {
  if (nativeGoogleAvailable()) await nativeCall(PLUGIN, 'signOut').catch(() => {});
}
