import { initializeApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export const GMAIL_SCOPES = [
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.addons.current.action.compose',
  'https://www.googleapis.com/auth/gmail.addons.current.message.action',
  'https://www.googleapis.com/auth/gmail.addons.current.message.metadata',
  'https://www.googleapis.com/auth/gmail.addons.current.message.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.insert',
  'https://www.googleapis.com/auth/gmail.labels',
  'https://www.googleapis.com/auth/gmail.metadata',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.settings.basic',
  'https://www.googleapis.com/auth/gmail.settings.sharing',
] as const;

const env =
  typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string | undefined> }).env
    ? (import.meta as { env: Record<string, string | undefined> }).env
    : {};

const resolvedFirebaseConfig = {
  apiKey: firebaseConfig.apiKey || env.VITE_FIREBASE_API_KEY || '',
  authDomain: firebaseConfig.authDomain || env.VITE_FIREBASE_AUTH_DOMAIN || '',
  projectId: firebaseConfig.projectId || env.VITE_FIREBASE_PROJECT_ID || '',
  storageBucket: firebaseConfig.storageBucket || env.VITE_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId:
    firebaseConfig.messagingSenderId || env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: firebaseConfig.appId || env.VITE_FIREBASE_APP_ID || '',
};

const app = initializeApp(resolvedFirebaseConfig);
const envDatabaseId =
  env.VITE_FIREBASE_DATABASE_ID && env.VITE_FIREBASE_DATABASE_ID !== '(default)'
    ? env.VITE_FIREBASE_DATABASE_ID
    : '';
const firestoreDatabaseId =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  envDatabaseId ||
  'ai-studio-80d1c3f0-11ec-4bbc-b2e1-edce4beda9e0';

export const FIREBASE_PROJECT_ID = resolvedFirebaseConfig.projectId;
export const FIREBASE_OAUTH_CLIENT_ID =
  (firebaseConfig as { oAuthClientId?: string }).oAuthClientId || '';

export const db = getFirestore(app, firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

for (const scope of GMAIL_SCOPES) {
  googleProvider.addScope(scope);
}
googleProvider.setCustomParameters({
  prompt: 'consent select_account',
  include_granted_scopes: 'true',
});

// Strict in-memory OAuth access token cache — NEVER persisted to localStorage or sessionStorage.
let cachedGmailAccessToken: string | null = null;
let isSigningInWithGoogle = false;

export interface FirebaseAuthDiagnostic {
  code: string;
  userMessage: string;
  isDomainBlocked: boolean;
  isPopupBlocked: boolean;
  currentHost: string;
  currentOrigin: string;
}

export function formatFirebaseAuthError(error: unknown): FirebaseAuthDiagnostic {
  const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const rawCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  const rawMessage = error instanceof Error ? error.message : String(error || '');
  const combined = `${rawCode} ${rawMessage}`.toLowerCase();

  const isDomainBlocked =
    combined.includes('unauthorized-domain') ||
    combined.includes('origin_mismatch') ||
    combined.includes('redirect_uri_mismatch') ||
    combined.includes('access_blocked') ||
    combined.includes('app_not_authorized') ||
    combined.includes('domain');

  const isPopupBlocked =
    combined.includes('popup-blocked') ||
    combined.includes('cancelled-popup-request') ||
    combined.includes('operation-not-supported-in-this-environment');

  if (isDomainBlocked) {
    return {
      code: rawCode || 'auth/unauthorized-domain',
      userMessage: `This domain (${currentHost || 'current host'}) is not yet allowlisted in Firebase Authentication & Google OAuth settings for project "${FIREBASE_PROJECT_ID}".`,
      isDomainBlocked: true,
      isPopupBlocked: false,
      currentHost,
      currentOrigin,
    };
  }

  if (isPopupBlocked) {
    return {
      code: rawCode || 'auth/popup-blocked',
      userMessage:
        'Your browser blocked the Google Sign-In popup. Allow popups for this site or use Full-Page Redirect Sign-In below.',
      isDomainBlocked: false,
      isPopupBlocked: true,
      currentHost,
      currentOrigin,
    };
  }

  if (combined.includes('configuration-not-found')) {
    return {
      code: rawCode || 'auth/configuration-not-found',
      userMessage: `Firebase Authentication is not configured for project "${FIREBASE_PROJECT_ID}". Enable Authentication and the Google Sign-In provider in Firebase Console.`,
      isDomainBlocked: false,
      isPopupBlocked: false,
      currentHost,
      currentOrigin,
    };
  }

  if (combined.includes('popup-closed-by-user')) {
    return {
      code: rawCode,
      userMessage: 'Google Sign-In was closed before finishing. Click "Sign in with Google" to try again.',
      isDomainBlocked: false,
      isPopupBlocked: false,
      currentHost,
      currentOrigin,
    };
  }

  return {
    code: rawCode,
    userMessage: rawMessage || 'Google Sign-In could not be completed.',
    isDomainBlocked: false,
    isPopupBlocked: false,
    currentHost,
    currentOrigin,
  };
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

testConnection();

/**
 * Subscribes to Firebase Auth state changes, completes any pending OAuth redirect flow,
 * and ensures the in-memory OAuth token is cleared whenever the user signs out.
 */
export function initGmailAuth(
  onAuthSuccess?: (user: User, accessToken: string) => void,
  onAuthFailure?: () => void,
  onRedirectError?: (diag: FirebaseAuthDiagnostic) => void
): () => void {
  void getRedirectResult(auth)
    .then((result) => {
      if (!result) return;
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (credential?.accessToken) {
        cachedGmailAccessToken = credential.accessToken;
        if (onAuthSuccess) onAuthSuccess(result.user, cachedGmailAccessToken);
      }
    })
    .catch((err) => {
      if (onRedirectError) {
        onRedirectError(formatFirebaseAuthError(err));
      }
    });

  return onAuthStateChanged(auth, (user: User | null) => {
    if (user && cachedGmailAccessToken) {
      if (onAuthSuccess) onAuthSuccess(user, cachedGmailAccessToken);
    } else if (!isSigningInWithGoogle) {
      if (!user) {
        cachedGmailAccessToken = null;
      }
      if (!cachedGmailAccessToken && onAuthFailure) {
        onAuthFailure();
      }
    }
  });
}

export async function signInWithGoogle() {
  isSigningInWithGoogle = true;
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cachedGmailAccessToken = credential.accessToken;
    }
    return result;
  } finally {
    isSigningInWithGoogle = false;
  }
}

export async function connectGoogleGmail(): Promise<{
  user: User;
  accessToken: string;
}> {
  const result = await signInWithGoogle();
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken || cachedGmailAccessToken;
  if (!accessToken) {
    throw new Error('Google sign-in completed, but no Gmail access token was returned. Please grant Gmail access in the Google popup.');
  }
  cachedGmailAccessToken = accessToken;
  return {
    user: result.user,
    accessToken,
  };
}

export async function connectGoogleGmailWithRedirect(): Promise<void> {
  await signInWithRedirect(auth, googleProvider);
}

export function getGmailAccessToken(): string | null {
  return cachedGmailAccessToken;
}

export function clearGmailAccessToken(): void {
  cachedGmailAccessToken = null;
}

export async function logOutUser() {
  cachedGmailAccessToken = null;
  return signOut(auth);
}
