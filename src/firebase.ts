import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, type Firestore } from 'firebase/firestore';
import { getStorage, type FirebaseStorage } from 'firebase/storage';
import { resolveViteFirebaseConfig } from './utils/firebaseEnv';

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

const viteEnv: Record<string, string | undefined> =
  typeof import.meta !== 'undefined' &&
  (import.meta as { env?: Record<string, string | undefined> }).env
    ? (import.meta as { env: Record<string, string | undefined> }).env
    : {};

const resolvedEnv = resolveViteFirebaseConfig(viteEnv);

export const FIREBASE_PROJECT_ID = resolvedEnv.projectId;
export const FIREBASE_OAUTH_CLIENT_ID = viteEnv.VITE_GOOGLE_OAUTH_CLIENT_ID || '';

export const firebaseConfigStatus = {
  configured: resolvedEnv.config !== null,
  missingVars: resolvedEnv.missingVars,
  projectId: resolvedEnv.projectId,
};

let app: FirebaseApp | null = null;
if (resolvedEnv.config) {
  app = getApps().length > 0 ? getApp() : initializeApp(resolvedEnv.config);
} else if (typeof console !== 'undefined') {
  console.error(
    `FarmFund Firebase configuration incomplete. Missing environment variables: ${resolvedEnv.missingVars.join(', ')}`
  );
}

export const firebaseApp: FirebaseApp | null = app;
export const db: Firestore | null = app
  ? resolvedEnv.databaseId
    ? getFirestore(app, resolvedEnv.databaseId)
    : getFirestore(app)
  : null;
export const auth: Auth | null = app ? getAuth(app) : null;
export const storage: FirebaseStorage | null = app ? getStorage(app) : null;

const persistenceReadyPromise: Promise<void> =
  auth && typeof window !== 'undefined'
    ? setPersistence(auth, browserLocalPersistence).catch(() => undefined)
    : Promise.resolve();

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
  isConfigurationNotFound?: boolean;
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

  const isConfigurationNotFound =
    combined.includes('configuration-not-found') ||
    combined.includes('configuration_not_found');

  const isDomainBlocked =
    !isConfigurationNotFound &&
    (combined.includes('unauthorized-domain') ||
      combined.includes('origin_mismatch') ||
      combined.includes('redirect_uri_mismatch') ||
      combined.includes('access_blocked') ||
      combined.includes('app_not_authorized'));

  const isPopupBlocked =
    combined.includes('popup-blocked') ||
    combined.includes('cancelled-popup-request') ||
    combined.includes('operation-not-supported-in-this-environment');

  if (isConfigurationNotFound) {
    const projectLabel = FIREBASE_PROJECT_ID || 'your FarmFund Firebase project';
    return {
      code: rawCode || 'auth/configuration-not-found',
      userMessage: `Firebase Authentication is not yet enabled on project "${projectLabel}" (auth/configuration-not-found). Open Firebase Console -> ${projectLabel} -> Authentication -> Get started, enable Google (and Email/Password if used), and add "${currentHost || 'your app domain'}" under Settings -> Authorized domains.`,
      isDomainBlocked: false,
      isPopupBlocked: false,
      isConfigurationNotFound: true,
      currentHost,
      currentOrigin,
    };
  }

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

  if (combined.includes('popup-closed-by-user')) {
    return {
      code: rawCode,
      userMessage:
        'Google Sign-In was closed before finishing. Click "Sign in with Google" to try again.',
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
      userId: auth?.currentUser?.uid,
      email: auth?.currentUser?.email,
      emailVerified: auth?.currentUser?.emailVerified,
      isAnonymous: auth?.currentUser?.isAnonymous,
      tenantId: auth?.currentUser?.tenantId,
      providerInfo:
        auth?.currentUser?.providerData?.map((provider) => ({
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

export async function testConnection(): Promise<{ ok: boolean; message?: string }> {
  if (!db) {
    return {
      ok: false,
      message: `Firebase is not initialized (${firebaseConfigStatus.missingVars.join(', ')}).`,
    };
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { ok: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline')) {
      return {
        ok: false,
        message: `Cloud Firestore API (firestore.googleapis.com) or the "(default)" database is not yet enabled/accessible on project "${FIREBASE_PROJECT_ID}".`,
      };
    }
    return { ok: true };
  }
}

/**
 * Subscribes to Firebase Auth state changes, completes any pending OAuth redirect flow,
 * and ensures the in-memory OAuth token is cleared whenever the user signs out.
 */
export function initGmailAuth(
  onAuthSuccess?: (user: User, accessToken: string) => void,
  onAuthFailure?: () => void,
  onRedirectError?: (diag: FirebaseAuthDiagnostic) => void
): () => void {
  if (!auth) {
    if (onAuthFailure) onAuthFailure();
    return () => {};
  }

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

function assertFirebaseAuth(): Auth {
  if (!auth) {
    throw new Error(
      `Firebase is not initialized. Missing environment variables: ${resolvedEnv.missingVars.join(', ')}`
    );
  }
  return auth;
}

export async function signInWithGoogle() {
  const firebaseAuth = assertFirebaseAuth();
  isSigningInWithGoogle = true;
  try {
    await persistenceReadyPromise;
    const result = await signInWithPopup(firebaseAuth, googleProvider);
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
    throw new Error(
      'Google sign-in completed, but no Gmail access token was returned. Please grant Gmail access in the Google popup.'
    );
  }
  cachedGmailAccessToken = accessToken;
  return {
    user: result.user,
    accessToken,
  };
}

export async function connectGoogleGmailWithRedirect(): Promise<void> {
  const firebaseAuth = assertFirebaseAuth();
  await persistenceReadyPromise;
  await signInWithRedirect(firebaseAuth, googleProvider);
}

export function getGmailAccessToken(): string | null {
  return cachedGmailAccessToken;
}

export function clearGmailAccessToken(): void {
  cachedGmailAccessToken = null;
}

export async function logOutUser() {
  cachedGmailAccessToken = null;
  if (!auth) return;
  return signOut(auth);
}
