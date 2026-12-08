import React from 'react';
import { BANNED_AI_PHRASES } from '../utils/antiAiStyle';

export const RulesCharterView: React.FC = () => {
  return (
    <section aria-label="Регламент ТЗ и стандарты стиля" className="space-y-6">
      <div className="pb-4 border-b border-slate-200">
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-slate-900">
          Регламент работы аналитика (ТЗ и анти-ИИ стиль)
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Принципы, жёстко закреплённые в системном ядре каждого запроса по делам и актам сервера Majestic RP Orlando.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <h2 className="font-display text-xl font-bold text-slate-900">
            01. Процессуальный регламент (разделы I–X ТЗ)
          </h2>
          <div className="space-y-3 text-sm leading-relaxed text-slate-700">
            <p>
              <strong className="text-slate-900">Источники права:</strong> единственным основанием для выводов служат акты, загруженные в базу сервера Orlando. Использование Конституции РФ, кодексов РФ или реальной судебной практики в качестве правового основания запрещено.
            </p>
            <p>
              <strong className="text-slate-900">Фиксация пробелов:</strong> при отсутствии нужной нормы в загруженной базе аналитик не восполняет пробел по памяти, а выводит пометку <span className="font-mono-tabular text-xs font-medium text-amber-800 bg-amber-50 border border-amber-300 px-1.5 py-0.5 rounded">[ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ]</span> и указывает, какой документ нужно догрузить.
            </p>
            <p>
              <strong className="text-slate-900">Иерархия и редакции:</strong> при отборе норм учитывается юридическая сила актов (от Конституции штата к подзаконным регламентам) и статус редакции — недействующие или неподтверждённые редакции не смешиваются с актуальными без пояснения.
            </p>
            <p>
              <strong className="text-slate-900">Объективность и доказательства:</strong> факты отделяются от утверждений сторон. Позиция госоргана или должностного лица не считается заранее достоверной без подтверждений в материалах дела.
            </p>
            <p>
              <strong className="text-slate-900">Судебные акты:</strong> готовятся в строгом официально-деловом стиле исключительно для ролевой игры на сервере Orlando, без OOC-комментариев внутри документа. Если обязательных данных не хватает — сначала запрашиваются недостающие сведения.
            </p>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <h2 className="font-display text-xl font-bold text-slate-900">
            02. Защита от «нейрослога» (живой юридический текст)
          </h2>
          <div className="space-y-3 text-sm leading-relaxed text-slate-700">
            <p>
              <strong className="text-slate-900">Сразу к делу:</strong> ответы начинаются непосредственно с фактуры и правового вывода, без вводных разогревов и вежливых завершений.
            </p>
            <p>
              <strong className="text-slate-900">Связная проза и переменный ритм:</strong> мотивировочная часть строится живыми абзацами с чередованием коротких точных фраз и развёрнутых обоснований, без монотонных однотипных списков.
            </p>
            <p>
              <strong className="text-slate-900">Отказ от штампов и пафоса:</strong> оценочные эпитеты заменяются точным указанием на норму и процессуальное последствие; ограничена плотность длинных тире и запрещена шаблонная антитеза «это не просто X, это — Y».
            </p>
            <div>
              <p className="font-medium text-slate-900 mb-1.5">
                Автоматически контролируемые стоп-фразы:
              </p>
              <p className="text-xs text-slate-600 leading-relaxed">
                {BANNED_AI_PHRASES.join(' · ')}
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
