import { useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { AlertCircle, CheckCircle2, Download, RefreshCw } from 'lucide-react';
import { apiFetch } from '../platform/apiTransport';

type CheckState =
  | { kind: 'idle' | 'checking' }
  | { kind: 'none'; version: string }
  | { kind: 'current'; version: string }
  | { kind: 'update'; currentVersion: string; latestVersion: string; releaseUrl: string }
  | { kind: 'error'; message: string };

interface LatestReleaseResponse {
  version?: string;
  tagName?: string;
  releaseUrl?: string;
  error?: string;
}

function compareVersions(left: string, right: string): number {
  const parse = (value: string) => value.replace(/^v/i, '').split('-')[0]
    .split('.').map((part) => Number.parseInt(part, 10));
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

export function UpdateChecker() {
  const [state, setState] = useState<CheckState>({ kind: 'idle' });

  const checkForUpdates = async () => {
    setState({ kind: 'checking' });
    try {
      const [currentVersion, response] = await Promise.all([
        getVersion(),
        apiFetch('/api/desktop/latest-release', {
          method: 'GET',
          cache: 'no-store',
          credentials: 'omit',
          headers: { Accept: 'application/json' },
        }),
      ]);

      if (response.status === 404) {
        setState({ kind: 'none', version: currentVersion });
        return;
      }

      const payload = await response.json().catch(() => ({})) as LatestReleaseResponse;
      if (!response.ok) {
        throw new Error(payload.error || 'Не удалось проверить обновления.');
      }
      if (
        typeof payload.version !== 'string'
        || typeof payload.releaseUrl !== 'string'
        || !payload.releaseUrl.startsWith('https://github.com/ZubMudrosti-ferz24/Mini-PVS/releases/')
      ) {
        throw new Error('Сервер вернул некорректные данные о версии.');
      }

      if (compareVersions(payload.version, currentVersion) > 0) {
        setState({
          kind: 'update',
          currentVersion,
          latestVersion: payload.version,
          releaseUrl: payload.releaseUrl,
        });
      } else {
        setState({ kind: 'current', version: currentVersion });
      }
    } catch (error) {
      setState({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Не удалось проверить обновления.',
      });
    }
  };

  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <button
        type="button"
        onClick={() => void checkForUpdates()}
        disabled={state.kind === 'checking'}
        title="Проверить наличие новой версии Mini-PVS"
        aria-label="Проверить обновления Mini-PVS"
        className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-200 dark:border-[#2E2E38] bg-slate-50 dark:bg-[#23232A] px-2.5 py-2 text-xs font-medium text-slate-700 dark:text-[#E4E4E7] hover:bg-slate-100 dark:hover:bg-[#2D2D36] disabled:cursor-wait disabled:opacity-60 transition-colors whitespace-nowrap"
      >
        <RefreshCw className={`h-3.5 w-3.5 ${state.kind === 'checking' ? 'animate-spin' : ''}`} aria-hidden="true" />
        <span className="hidden xl:inline">{state.kind === 'checking' ? 'Проверяем…' : 'Обновления'}</span>
      </button>

      {state.kind === 'none' && (
        <span role="status" title="В репозитории пока нет опубликованных стабильных релизов." className="hidden lg:inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
          v{state.version} · релизов пока нет
        </span>
      )}
      {state.kind === 'current' && (
        <span role="status" className="hidden lg:inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5" /> v{state.version} актуальна
        </span>
      )}
      {state.kind === 'update' && (
        <button
          type="button"
          onClick={() => {
            if (isTauri()) {
              void invoke('open_release_url', { url: state.releaseUrl }).catch((error: unknown) => {
                setState({
                  kind: 'error',
                  message: error instanceof Error ? error.message : 'Не удалось открыть страницу релиза.',
                });
              });
            } else {
              window.open(state.releaseUrl, '_blank', 'noopener,noreferrer');
            }
          }}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:underline whitespace-nowrap"
          title={`Установлена v${state.currentVersion}; доступна v${state.latestVersion}`}
        >
          <Download className="h-3.5 w-3.5" /> v{state.latestVersion}
        </button>
      )}
      {state.kind === 'error' && (
        <span role="status" title={state.message} className="hidden lg:inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 whitespace-nowrap max-w-44 truncate">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" /> Ошибка проверки
        </span>
      )}
    </div>
  );
}
