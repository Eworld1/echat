import { EmailAuthProvider, GoogleAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup, updatePassword } from 'firebase/auth';
import { GoogleSignInCancelled, nativeGoogleAvailable, nativeGoogleIdToken } from '../../services/nativeGoogle';
import { auth } from '../../services/firebase';

/** How this account signs in: 'password' (email + password), 'google', or 'other' (e.g. phone). */
export function signInMethod(): 'password' | 'google' | 'other' {
  const providers = auth.currentUser?.providerData.map(item => item.providerId) || [];
  if (providers.includes('password')) return 'password';
  if (providers.includes('google.com')) return 'google';
  return 'other';
}

/** A Firebase error as plain words for the person. */
export function identityError(error: unknown): string {
  const code = (error as { code?: string })?.code || '';
  if (code === 'auth/wrong-password' || code === 'auth/invalid-credential' || code === 'auth/invalid-login-credentials') return 'That password is not right.';
  if (code === 'auth/too-many-requests') return 'Too many tries. Wait a few minutes and try again.';
  if (code === 'auth/weak-password') return 'Choose a stronger password: at least 8 characters, with letters and numbers.';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return 'The Google window was closed. Try again.';
  if (code === 'auth/network-request-failed') return 'No connection. Check your internet and try again.';
  if (code === 'auth/requires-recent-login') return 'Please enter your password again to confirm it\'s you.';
  return error instanceof Error && error.message ? error.message : 'Could not confirm. Try again.';
}

/**
 * Confirm it's really the account owner (Firebase checks the password / Google account). Afterwards the
 * server accepts sensitive changes for 10 minutes (it reads the new login time from the token).
 */
export async function confirmIdentity(password?: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Please log in again.');
  const method = signInMethod();
  if (method === 'password') {
    if (!password) throw new Error('Enter your password.');
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email || '', password));
  } else if (method === 'google') {
    // Echat Android app: the native Google account picker (web pop-ups are blocked inside apps).
    if (nativeGoogleAvailable()) {
      let idToken: string;
      try { idToken = await nativeGoogleIdToken(); }
      catch (error) { if (error instanceof GoogleSignInCancelled) throw new Error('Google sign-in was cancelled.'); throw error; }
      await reauthenticateWithCredential(user, GoogleAuthProvider.credential(idToken));
    } else await reauthenticateWithPopup(user, new GoogleAuthProvider());
  } else {
    throw new Error('Log out and log in again, then try once more.');
  }
  await user.getIdToken(true);
}

/** Change the password: the OLD password is checked by Firebase first, then the new one is saved. */
export async function changePassword(oldPassword: string, newPassword: string): Promise<void> {
  await confirmIdentity(oldPassword);
  await updatePassword(auth.currentUser!, newPassword);
  await auth.currentUser!.getIdToken(true);
}

/** Simple strength rule (the same Firebase / the sign-up form use): 8+ characters with a letter and a number. */
export function passwordProblem(password: string): string {
  if (password.length < 8) return 'Use at least 8 characters.';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Use letters and numbers.';
  return '';
}
