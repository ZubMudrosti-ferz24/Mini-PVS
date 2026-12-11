import { invoke } from '@tauri-apps/api/core';
import { diagnosticLog } from './diagnostics';

interface NativeFirebaseResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

let installed = false;

/**
 * WebView2 can fail Firebase Auth requests when its browser networking stack
 * cannot use the Windows system proxy/TLS configuration. Keep Firebase's JS
 * Auth SDK, but route only its two Auth REST hosts through native reqwest.
 */
export function installNativeFirebaseFetch(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  const browserFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const isFirebaseAuthHost = url.protocol === 'https:'
      && (url.hostname === 'identitytoolkit.googleapis.com'
        || url.hostname === 'securetoken.googleapis.com');

    if (!isFirebaseAuthHost) return browserFetch(input, init);

    const route = `${request.method} ${url.hostname}${url.pathname}`;
    diagnosticLog('INFO', 'firebase-native', `Перехвачен запрос Firebase: ${route}`);

    try {
      const body = request.method === 'GET' || request.method === 'HEAD'
        ? null
        : await request.clone().text();
      const headers = Object.fromEntries(request.headers.entries());
      const result = await invoke<NativeFirebaseResponse>('firebase_http_request', {
        request: {
          url: request.url,
          method: request.method,
          headers,
          body,
        },
      });

      diagnosticLog('INFO', 'firebase-native', `Нативный транспорт Firebase ответил: ${route}, HTTP ${result.status}`);
      return new Response(result.body || null, {
        status: result.status,
        headers: result.headers,
      });
    } catch (error) {
      diagnosticLog('ERROR', 'firebase-native', `Ошибка нативного транспорта Firebase: ${route}`, error);
      throw error;
    }
  };
}
