import { useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { isTauri } from '@tauri-apps/api/core';
import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { AlertCircle, CheckCircle2, Download, RefreshCw } from 'lucide-react';
import { diagnosticLog } from '../platform/diagnostics';

type CheckState =
  | { kind: 'idle' | 'checking' | 'installing' }
  | { kind: 'current'; version: string }
  | { kind: 'update'; currentVersion: string; latestVersion: string }
  | { kind: 'error'; message: string };

function errorDetails(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const value = error as Error & { code?: unknown; cause?: unknown };
    return {
      name: value.name,
      message: value.message,
      code: value.code,
      cause: value.cause,
      stack: value.stack,
    };
  }
  return { value: String(error) };
}

export function UpdateChecker() {
  const [state, setState] = useState<CheckState>({ kind: 'idle' });

  const checkForUpdates = async () => {
    if (!isTauri()) {
      const message = 'Автообновление доступно только в приложении Mini-PVS для Windows.';
      diagnosticLog('WARN', 'updater', 'Проверка обновлений вызвана вне Tauri', { userAgent: navigator.userAgent });
      setState({ kind: 'error', message });
      return;
    }

    const startedAt = Date.now();
    diagnosticLog('INFO', 'updater', 'Пользователь запустил проверку обновлений');
    setState({ kind: 'checking' });

    try {
      const currentVersion = await getVersion();
      diagnosticLog('INFO', 'updater', 'Получена установленная версия приложения', { currentVersion });

      diagnosticLog('INFO', 'updater', 'Запрос манифеста обновления', {
        endpoint: 'https://github.com/ZubMudrosti-ferz24/Mini-PVS/releases/latest/download/latest.json',
      });
      const update = await check();

      if (!update) {
        diagnosticLog('INFO', 'updater', 'Обновление не найдено: установленная версия актуальна', {
          currentVersion,
          durationMs: Date.now() - startedAt,
        });
        setState({ kind: 'current', version: currentVersion });
        return;
      }

      diagnosticLog('INFO', 'updater', 'Манифест получен: доступно обновление', {
        currentVersion,
        latestVersion: update.version,
        date: update.date,
        bodyPresent: Boolean(update.body),
        durationMs: Date.now() - startedAt,
      });
      setState({ kind: 'update', currentVersion, latestVersion: update.version });
      setState({ kind: 'installing' });

      let totalBytes: number | undefined;
      let downloadedBytes = 0;
      let nextProgressMark = 20;
      diagnosticLog('INFO', 'updater', 'Начата загрузка и проверка подписи пакета', {
        latestVersion: update.version,
      });

      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength;
          diagnosticLog('INFO', 'updater', 'Сервер начал передачу пакета обновления', {
            totalBytes: totalBytes ?? null,
          });
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes && totalBytes > 0) {
            const percent = Math.floor((downloadedBytes / totalBytes) * 100);
            if (percent >= nextProgressMark) {
              diagnosticLog('INFO', 'updater', 'Загрузка обновления', {
                percent: Math.min(percent, 100),
                downloadedBytes,
                totalBytes,
              });
              nextProgressMark = Math.floor(percent / 20 + 1) * 20;
            }
          }
        } else if (event.event === 'Finished') {
          diagnosticLog('INFO', 'updater', 'Пакет загружен; установка завершена');
        }
      });

      diagnosticLog('INFO', 'updater', 'Установка завершена, выполняется перезапуск приложения', {
        latestVersion: update.version,
        totalDurationMs: Date.now() - startedAt,
      });
      await relaunch();
    } catch (error) {
      diagnosticLog('ERROR', 'updater', 'Сбой проверки, загрузки, проверки подписи или установки обновления', {
        durationMs: Date.now() - startedAt,
        error: errorDetails(error),
      });
      setState({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Не удалось проверить или установить обновление.',
      });
    }
  };

  const busy = state.kind === 'checking' || state.kind === 'installing';

  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <button
        type="button"
        onClick={() => void checkForUpdates()}
        disabled={busy}
        title="Проверить и установить обновление Mini-PVS"
        aria-label="Проверить обновления Mini-PVS"
        className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-200 dark:border-[#2E2E38] bg-slate-50 dark:bg-[#23232A] px-2.5 py-2 text-xs font-medium text-slate-700 dark:text-[#E4E4E7] hover:bg-slate-100 dark:hover:bg-[#2D2D36] disabled:cursor-wait disabled:opacity-60 transition-colors whitespace-nowrap"
      >
        <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
        <span className="hidden xl:inline">{state.kind === 'checking' ? 'Проверяем…' : state.kind === 'installing' ? 'Устанавливаем…' : 'Обновления'}</span>
      </button>

      {state.kind === 'current' && (
        <span role="status" className="hidden lg:inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5" /> v{state.version} актуальна
        </span>
      )}
      {state.kind === 'update' && (
        <span role="status" className="hidden lg:inline-flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400 whitespace-nowrap">
          <Download className="h-3.5 w-3.5" /> Доступна v{state.latestVersion}
        </span>
      )}
      {state.kind === 'installing' && (
        <span role="status" className="hidden lg:inline-flex text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
          Загрузка и установка обновления…
        </span>
      )}
      {state.kind === 'error' && (
        <span role="status" title={state.message} className="hidden lg:inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 whitespace-nowrap max-w-44 truncate">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" /> Ошибка обновления
        </span>
      )}
    </div>
  );
}
