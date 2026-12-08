import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'Непредвиденная ошибка интерфейса',
    };
  }

  override render() {
    if (this.state.hasError) {
      let readable = this.state.errorMessage;
      try {
        const parsed = JSON.parse(this.state.errorMessage) as {
          error?: string;
          operationType?: string;
          path?: string;
        };
        if (parsed?.error) {
          readable = `Ошибка доступа к базе (${parsed.operationType || 'операция'} · ${parsed.path || ''}): ${parsed.error}`;
        }
      } catch {
        // plain error message
      }

      return (
        <main className="min-h-screen bg-slate-50 dark:bg-[#121215] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-white dark:bg-[#1B1B20] border border-slate-200 dark:border-[#2A2A33] rounded-lg p-6">
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white mb-2">
              Произошла ошибка приложения
            </h1>
            <p className="text-sm text-slate-600 dark:text-[#A1A1AA] mb-6 break-words">{readable}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-sm font-medium bg-[#D9165E] hover:bg-[#C01252] dark:bg-[#E11D67] dark:hover:bg-[#F02672] text-white rounded-md transition-colors"
            >
              Перезагрузить страницу
            </button>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}
