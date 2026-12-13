import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

function extractErrorDetails(reason: unknown): {
  message: string;
  stack: string;
  code?: number | string;
} {
  if (reason instanceof Error) {
    const code =
      'code' in reason ? (reason as { code?: number | string }).code : undefined;
    return {
      message: reason.message || '',
      stack: reason.stack || '',
      code,
    };
  }
  if (typeof reason === 'string') {
    return { message: reason, stack: '' };
  }
  if (typeof reason === 'object' && reason !== null) {
    const rec = reason as Record<string, unknown>;
    const message =
      typeof rec.message === 'string'
        ? rec.message
        : (() => {
            try {
              return JSON.stringify(reason);
            } catch {
              return '';
            }
          })();
    const stack = typeof rec.stack === 'string' ? rec.stack : '';
    const code =
      typeof rec.code === 'number' || typeof rec.code === 'string' ? rec.code : undefined;
    return { message, stack, code };
  }
  return { message: '', stack: '' };
}

function isThirdPartyExtensionError(
  message: string,
  source?: string,
  code?: number | string
): boolean {
  const src = (source || '').toLowerCase();
  const msg = (message || '').toLowerCase();
  if (
    src.startsWith('chrome-extension://') ||
    src.startsWith('moz-extension://') ||
    src.startsWith('safari-extension://') ||
    src.includes('nkbihfbeogaeaoehlefnkodbefgpgknn') ||
    src.includes('inpage.js')
  ) {
    return true;
  }
  if (
    msg.includes('failed to connect to metamask') ||
    msg.includes('wallet must has at least one account') ||
    (msg.includes('metamask') && msg.includes('inpage.js'))
  ) {
    return true;
  }
  // Browser wallet extension EIP-1193 / Unisat plain object rejections (e.g. code 4001)
  if ((code === 4001 || code === '4001') && !src.includes('/src/')) {
    return true;
  }
  return false;
}

if (typeof window !== 'undefined') {
  window.addEventListener(
    'error',
    (event) => {
      const details = extractErrorDetails(event.error);
      if (
        isThirdPartyExtensionError(
          event.message || details.message,
          event.filename || details.stack,
          details.code
        )
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );

  window.addEventListener(
    'unhandledrejection',
    (event) => {
      const details = extractErrorDetails(event.reason);
      if (isThirdPartyExtensionError(details.message, details.stack, details.code)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true
  );
}

createRoot(document.getElementById('root')!).render(<App />);
