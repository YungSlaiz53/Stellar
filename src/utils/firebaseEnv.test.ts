import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveViteFirebaseConfig } from './firebaseEnv';

test('resolveViteFirebaseConfig resolves valid FarmFund VITE_FIREBASE_* environment variables', () => {
  const res = resolveViteFirebaseConfig({
    VITE_FIREBASE_API_KEY: 'test-api-key',
    VITE_FIREBASE_AUTH_DOMAIN: 'farmfund-1e9cb.firebaseapp.com',
    VITE_FIREBASE_PROJECT_ID: 'farmfund-1e9cb',
    VITE_FIREBASE_STORAGE_BUCKET: 'farmfund-1e9cb.firebasestorage.app',
    VITE_FIREBASE_MESSAGING_SENDER_ID: '651033285002',
    VITE_FIREBASE_APP_ID: '1:651033285002:web:1f3d690a61c67e5414b873',
    VITE_FIREBASE_DATABASE_ID: '(default)',
  });

  assert.equal(res.missingVars.length, 0);
  assert.equal(res.projectId, 'farmfund-1e9cb');
  assert.equal(res.databaseId, undefined);
  assert.deepEqual(res.config, {
    apiKey: 'test-api-key',
    authDomain: 'farmfund-1e9cb.firebaseapp.com',
    projectId: 'farmfund-1e9cb',
    storageBucket: 'farmfund-1e9cb.firebasestorage.app',
    messagingSenderId: '651033285002',
    appId: '1:651033285002:web:1f3d690a61c67e5414b873',
  });
});

test('resolveViteFirebaseConfig rejects empty or undefined values without mixing fallback projects', () => {
  const res = resolveViteFirebaseConfig({
    VITE_FIREBASE_API_KEY: 'undefined',
    VITE_FIREBASE_AUTH_DOMAIN: 'farmfund-1e9cb.firebaseapp.com',
    VITE_FIREBASE_PROJECT_ID: 'farmfund-1e9cb',
    VITE_FIREBASE_STORAGE_BUCKET: '',
    VITE_FIREBASE_MESSAGING_SENDER_ID: '651033285002',
    VITE_FIREBASE_APP_ID: '1:651033285002:web:1f3d690a61c67e5414b873',
  });

  assert.equal(res.config, null);
  assert.deepEqual(res.missingVars, [
    'VITE_FIREBASE_API_KEY',
    'VITE_FIREBASE_STORAGE_BUCKET',
  ]);
});

test('resolveViteFirebaseConfig preserves explicit non-default database ID when specified', () => {
  const res = resolveViteFirebaseConfig({
    VITE_FIREBASE_API_KEY: 'test-api-key',
    VITE_FIREBASE_AUTH_DOMAIN: 'farmfund-1e9cb.firebaseapp.com',
    VITE_FIREBASE_PROJECT_ID: 'farmfund-1e9cb',
    VITE_FIREBASE_STORAGE_BUCKET: 'farmfund-1e9cb.firebasestorage.app',
    VITE_FIREBASE_MESSAGING_SENDER_ID: '651033285002',
    VITE_FIREBASE_APP_ID: '1:651033285002:web:1f3d690a61c67e5414b873',
    VITE_FIREBASE_DATABASE_ID: 'farmfund-prod-db',
  });

  assert.equal(res.databaseId, 'farmfund-prod-db');
  assert.equal(res.missingVars.length, 0);
});
