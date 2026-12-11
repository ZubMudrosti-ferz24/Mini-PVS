import { useEffect, useState } from 'react';
import {
  clearDiagnosticEntries,
  getDiagnosticEntries,
  getDiagnosticEnvironment,
  subscribeDiagnostics,
  type DiagnosticEntry,
} from '../platform/diagnostics';

const line = (entry: DiagnosticEntry) =>
  `[${entry.timestamp}] [${entry.level}] [${entry.source}] ${entry.message}`;

export function DeveloperConsole() {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<DiagnosticEntry[]>(getDiagnosticEntries);
  const [filter, setFilter] = useState<'ALL' | 'INFO' | 'WARN' | 'ERROR'>('ALL');
  const [notice, setNotice] = useState('');

  useEffect(() => subscribeDiagnostics(() => setEntries(getDiagnosticEntries())), []);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'F12' || (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'd')) {
        event.preventDefault();
        event.stopPropagation();
        setOpen((value) => !value);
      }
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, []);

  const report = () => [
    'MINI-PVS DIAGNOSTIC REPORT',
    `Created: ${new Date().toISOString()}`,
    '',
    '=== ENVIRONMENT ===',
    JSON.stringify(getDiagnosticEnvironment(), null, 2),
    '',
    '=== EVENTS (oldest first) ===',
    ...entries.map(line),
    '',
    '=== PRIVACY ===',
    'Request bodies, authorization headers and URL query strings are not included.',
    'Known credentials and tokens are redacted before entries are stored.',
  ].join('\\n');

  const save = () => {
    const url = URL.createObjectURL(new Blob([report()], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `mini-pvs-diagnostics-${Date.now()}.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice('Полный отчёт сохранён');
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report());
      setNotice('Полный отчёт скопирован');
    } catch {
      setNotice('Не удалось скопировать — сохраните TXT');
    }
  };

  const visible = entries.filter((entry) => filter === 'ALL' || entry.level === filter);
  const errors = entries.filter((entry) => entry.level === 'ERROR').length;
  const warnings = entries.filter((entry) => entry.level === 'WARN').length;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="fixed bottom-3 right-3 z-[9998] rounded-full border border-slate-500/50 bg-slate-900/90 px-3 py-1.5 text-[11px] font-mono text-slate-100 shadow-lg opacity-50 hover:opacity-100"
        title="Диагностика (F12)"
      >
        DEV · {errors} ERR
      </button>

      {open && (
        <section
          className="fixed inset-x-2 bottom-2 z-[9999] flex max-h-[68vh] flex-col overflow-hidden rounded-xl border border-slate-600 bg-[#101319] text-slate-100 shadow-2xl sm:inset-x-6"
          aria-label="Диагностическая консоль"
        >
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700 px-3 py-2">
            <div>
              <div className="font-mono text-xs font-bold">MINI-PVS · DEVELOPER CONSOLE</div>
              <div className="text-[10px] text-slate-400">
                {entries.length} записей · {errors} ошибок · {warnings} предупреждений · журнал переживает перезагрузку
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(['ALL', 'INFO', 'WARN', 'ERROR'] as const).map((value) => (
                <button
                  key={value}
                  onClick={() => setFilter(value)}
                  className={`rounded px-2 py-1 text-[10px] ${filter === value ? 'bg-slate-600' : 'bg-slate-800'}`}
                >
                  {value}
                </button>
              ))}
              <button onClick={copy} className="rounded bg-slate-700 px-2 py-1 text-[10px]">Копировать отчёт</button>
              <button onClick={save} className="rounded bg-emerald-700 px-2 py-1 text-[10px]">Сохранить TXT</button>
              <button onClick={clearDiagnosticEntries} className="rounded bg-slate-800 px-2 py-1 text-[10px]">Очистить</button>
              <button onClick={() => setOpen(false)} className="rounded bg-rose-900 px-2 py-1 text-[10px]">Закрыть</button>
            </div>
          </header>

          {notice && <div className="px-3 py-1 text-[10px] text-emerald-300">{notice}</div>}
          <div className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[10px] leading-5">
            {visible.length === 0 ? (
              <div className="text-slate-500">Записей нет.</div>
            ) : visible.map((entry, index) => (
              <div
                key={entry.timestamp + index}
                className={entry.level === 'ERROR' ? 'text-rose-300' : entry.level === 'WARN' ? 'text-amber-200' : 'text-slate-300'}
              >
                {line(entry)}
              </div>
            ))}
          </div>
          <footer className="border-t border-slate-700 px-3 py-1 text-[10px] text-slate-500">
            F12 / Ctrl+Shift+D — открыть · Esc — закрыть · лимит журнала: 600 записей
          </footer>
        </section>
      )}
    </>
  );
}
