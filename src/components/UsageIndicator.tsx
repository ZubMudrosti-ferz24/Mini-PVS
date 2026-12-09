import React, { useEffect, useRef, useState } from 'react';
import { AlertOctagon, AlertTriangle, CheckCircle2, RefreshCw, X } from 'lucide-react';
import type { UsageSummaryResponse } from '../types/legal';
import { formatCompactTokens, getUsageStatusMeta } from '../utils/usageFormat';

interface UsageIndicatorProps {
  usage: UsageSummaryResponse | null;
  loading?: boolean;
  isOwner: boolean;
  onRefresh: () => void;
}

export const UsageIndicator: React.FC<UsageIndicatorProps> = ({
  usage,
  loading = false,
  isOwner,
  onRefresh,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const percent = usage ? usage.percent : 0;
  const clampedBarWidth = Math.max(0, Math.min(100, percent));
  const quotaHit = Boolean(usage?.quotaHit);
  const statusMeta = getUsageStatusMeta(percent, quotaHit);

  const badgeColors =
    statusMeta.level === 'stop'
      ? 'border-red-300 dark:border-red-800/80 bg-red-50 dark:bg-red-950/50 text-red-800 dark:text-red-200'
      : statusMeta.level === 'high'
      ? 'border-orange-300 dark:border-orange-800/80 bg-orange-50 dark:bg-orange-950/40 text-orange-800 dark:text-orange-200'
      : statusMeta.level === 'caution'
      ? 'border-amber-300 dark:border-amber-700/80 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
      : 'border-emerald-300/80 dark:border-emerald-800/70 bg-emerald-50/80 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200';

  const barColor =
    statusMeta.level === 'stop'
      ? 'bg-red-600 dark:bg-red-500'
      : statusMeta.level === 'high'
      ? 'bg-orange-500 dark:bg-orange-400'
      : statusMeta.level === 'caution'
      ? 'bg-amber-500 dark:bg-amber-400'
      : 'bg-emerald-600 dark:bg-emerald-500';

  const spentLabel = usage
    ? `${Math.round(usage.percent)}% · ${formatCompactTokens(usage.spentTokens)} из ${formatCompactTokens(usage.budgetTokens)} токенов`
    : 'Лимит: загрузка...';

  const mobileLabel = usage
    ? `${Math.round(usage.percent)}% · ${formatCompactTokens(usage.spentTokens)}`
    : '...';

  const cacheShare =
    usage && usage.inputTokens > 0
      ? Math.round((usage.cachedTokens / usage.inputTokens) * 100)
      : 0;

  const formattedResetTime = usage?.resetsAt
    ? new Date(usage.resetsAt).toLocaleString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '00:00 America/Los_Angeles';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label={`Расход лимита на сегодня: ${spentLabel}, статус ${statusMeta.label}`}
        title={`${statusMeta.label}: ${statusMeta.description}`}
        className={`inline-flex items-center gap-2 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${badgeColors}`}
      >
        {quotaHit ? (
          <AlertOctagon className="w-3.5 h-3.5 text-red-600 dark:text-red-400 animate-pulse shrink-0" aria-hidden="true" />
        ) : statusMeta.level === 'stop' || statusMeta.level === 'high' || statusMeta.level === 'caution' ? (
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        )}

        <div className="flex flex-col items-start gap-0.5 text-left">
          <div className="flex items-center gap-1.5 font-mono-tabular leading-none">
            <span className="hidden sm:inline">{spentLabel}</span>
            <span className="sm:hidden">{mobileLabel}</span>
            <span className="font-sans font-semibold">· {statusMeta.label}</span>
          </div>
          <div className="w-full h-1 rounded-full bg-black/10 dark:bg-white/15 overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${barColor}`}
              style={{ width: `${clampedBarWidth}%` }}
            />
          </div>
        </div>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Сводка расхода токенов и запросов"
          className="fixed left-3 right-3 top-16 sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[390px] bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2E2E38] rounded-lg shadow-xl z-50 p-4 space-y-3 text-xs text-slate-700 dark:text-[#D4D4D8]"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-[#2A2A33]">
            <div>
              <div className="font-semibold text-sm text-slate-900 dark:text-white">
                Дневной расход · {statusMeta.label}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-[#9CA3AF]">
                {statusMeta.description}
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={onRefresh}
                disabled={loading}
                aria-label="Обновить данные расхода"
                title="Обновить"
                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-[#272730] text-slate-600 dark:text-[#A1A1AA]"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Закрыть панель расхода"
                className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-[#272730] text-slate-600 dark:text-[#A1A1AA]"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {!usage ? (
            <p className="py-4 text-center text-slate-500 dark:text-[#9CA3AF]">
              Загрузка статистики...
            </p>
          ) : (
            <>
              {!usage.persistent && (
                <div className="p-2.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-[11px]">
                  Счётчик сбрасывается при перезапуске сервера
                </div>
              )}

              {usage.quotaHit && (
                <div className="p-2.5 rounded bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 text-red-800 dark:text-red-200 text-[11px] font-medium">
                  Недавно пришла ошибка 429 от Google — лимит временно достигнут, подключится резерв или потребуется пауза.
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div className="p-2.5 rounded bg-slate-50 dark:bg-[#131317] border border-slate-200/80 dark:border-[#2A2A33]">
                  <div className="text-[11px] text-slate-500 dark:text-[#9CA3AF]">
                    Токены сегодня
                  </div>
                  <div className="font-mono-tabular font-semibold text-slate-900 dark:text-white mt-0.5">
                    {usage.spentTokens.toLocaleString('ru-RU')} / {usage.budgetTokens.toLocaleString('ru-RU')}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-[#9CA3AF] mt-0.5 font-mono-tabular">
                    вх {formatCompactTokens(usage.inputTokens)} · вых {formatCompactTokens(usage.outputTokens)}
                  </div>
                </div>

                <div className="p-2.5 rounded bg-slate-50 dark:bg-[#131317] border border-slate-200/80 dark:border-[#2A2A33]">
                  <div className="text-[11px] text-slate-500 dark:text-[#9CA3AF]">
                    Запросы сегодня
                  </div>
                  <div className="font-mono-tabular font-semibold text-slate-900 dark:text-white mt-0.5">
                    {usage.spentRequests} / {usage.budgetRequests}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-[#9CA3AF] mt-0.5 font-mono-tabular">
                    Посл.: {usage.lastRequestTokens.toLocaleString('ru-RU')} ток.
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded bg-slate-50 dark:bg-[#131317] border border-slate-200/80 dark:border-[#2A2A33]">
                <span>Кэшированные токены:</span>
                <span className="font-mono-tabular font-medium text-slate-900 dark:text-white">
                  {usage.cachedTokens.toLocaleString('ru-RU')} ({cacheShare}% от входа)
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-[#9CA3AF]">
                <span>Сброс лимита (PT):</span>
                <span className="font-mono-tabular text-slate-700 dark:text-[#D4D4D8]">
                  {formattedResetTime} (00:00 LA)
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="font-semibold text-slate-800 dark:text-[#E4E4E7]">
                  По моделям за сегодня ({usage.dateKey})
                </div>
                {usage.byModel.length === 0 ? (
                  <p className="text-[11px] text-slate-500 dark:text-[#9CA3AF]">
                    Сегодня вызовов моделей ещё не было.
                  </p>
                ) : (
                  <ul className="space-y-1 max-h-36 overflow-y-auto">
                    {usage.byModel.map((m) => (
                      <li
                        key={`${m.provider}-${m.model}`}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-50 dark:bg-[#131317] border border-slate-200/70 dark:border-[#2A2A33]"
                      >
                        <span className="truncate" title={`${m.provider} · ${m.model}`}>
                          {m.model} <span className="text-slate-400">({m.provider})</span>
                        </span>
                        <span className="font-mono-tabular whitespace-nowrap shrink-0">
                          {m.requests} запр. · {formatCompactTokens(m.tokens)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {isOwner && usage.topExpensiveRequests && usage.topExpensiveRequests.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-[#2A2A33]">
                  <div className="font-semibold text-slate-800 dark:text-[#E4E4E7]">
                    Топ-5 самых объёмных запросов дня
                  </div>
                  <ul className="space-y-1 max-h-36 overflow-y-auto">
                    {usage.topExpensiveRequests.map((reqItem) => (
                      <li
                        key={reqItem.id}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-50 dark:bg-[#131317] border border-slate-200/70 dark:border-[#2A2A33] text-[11px]"
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-medium text-slate-800 dark:text-white">
                            {reqItem.mode}
                          </span>{' '}
                          · {reqItem.userEmail}
                        </div>
                        <span className="font-mono-tabular font-semibold whitespace-nowrap shrink-0">
                          {reqItem.totalTokens.toLocaleString('ru-RU')} ток.
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
