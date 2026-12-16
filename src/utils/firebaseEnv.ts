export interface ViteFirebaseClientConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

export interface ResolvedFirebaseEnv {
  config: ViteFirebaseClientConfig | null;
  databaseId: string | undefined;
  missingVars: string[];
  projectId: string;
}

const REQUIRED_VITE_KEYS: Array<{
  envKey: string;
  configKey: keyof ViteFirebaseClientConfig;
}> = [
  { envKey: 'VITE_FIREBASE_API_KEY', configKey: 'apiKey' },
  { envKey: 'VITE_FIREBASE_AUTH_DOMAIN', configKey: 'authDomain' },
  { envKey: 'VITE_FIREBASE_PROJECT_ID', configKey: 'projectId' },
  { envKey: 'VITE_FIREBASE_STORAGE_BUCKET', configKey: 'storageBucket' },
  { envKey: 'VITE_FIREBASE_MESSAGING_SENDER_ID', configKey: 'messagingSenderId' },
  { envKey: 'VITE_FIREBASE_APP_ID', configKey: 'appId' },
];

export function resolveViteFirebaseConfig(
  env: Record<string, string | undefined>
): ResolvedFirebaseEnv {
  const missingVars: string[] = [];
  const partial: Partial<ViteFirebaseClientConfig> = {};

  for (const { envKey, configKey } of REQUIRED_VITE_KEYS) {
    const raw = typeof env[envKey] === 'string' ? env[envKey]!.trim() : '';
    if (!raw || raw === 'undefined' || raw === 'null') {
      missingVars.push(envKey);
    } else {
      partial[configKey] = raw;
    }
  }

  const rawDbId =
    typeof env.VITE_FIREBASE_DATABASE_ID === 'string'
      ? env.VITE_FIREBASE_DATABASE_ID.trim()
      : '';
  const databaseId =
    rawDbId && rawDbId !== '(default)' && rawDbId !== 'undefined' && rawDbId !== 'null'
      ? rawDbId
      : undefined;

  if (missingVars.length > 0) {
    return {
      config: null,
      databaseId,
      missingVars,
      projectId: partial.projectId || '',
    };
  }

  const config = partial as ViteFirebaseClientConfig;
  return {
    config,
    databaseId,
    missingVars: [],
    projectId: config.projectId,
  };
}
