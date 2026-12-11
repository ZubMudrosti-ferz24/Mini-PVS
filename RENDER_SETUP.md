# Render setup: Heavy mode and Cloudflare Workers AI

This change is deployed from the `feature/heavy-mode-cloudflare` branch. Keep production on `main` until the pull request has been reviewed and merged.

## Required Render environment variables

Keep your existing Firebase and Gemini variables. Add or update:

```env
MODEL_MAIN=gemini-3.5-flash-lite
MODEL_FALLBACK=gemini-3.8-flash
MODEL_CHECK=gemini-3.8-flash

EXT1_NAME=Cloudflare Workers AI
EXT1_BASE_URL=https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1
EXT1_API_KEY=YOUR_CLOUDFLARE_WORKERS_AI_TOKEN
EXT1_MODEL=@cf/google/gemma-4-26b-a4b-it
EXT1_ROLE=both
EXT1_MAX_INPUT_TOKENS=100000

LLM_PRIORITY_MAIN=gemini-3.8-flash,cloudflare,gemini-3.5-flash-lite
LLM_PRIORITY_FALLBACK=gemini-3.8-flash,cloudflare,gemini-3.5-flash-lite
LLM_PRIORITY_CHECK=gemini-3.8-flash,cloudflare,gemini-3.5-flash-lite
```

Replace `YOUR_ACCOUNT_ID` with the Cloudflare account ID and use a Cloudflare API token permitted to run Workers AI. Do not put secrets in GitHub or the frontend.

The existing chamber-level `allowExternalAi` setting still controls whether Cloudflare and other external slots can be called. If it is disabled, the router uses Gemini only.

## Heavy mode

The new `/api/heavy-mode` endpoint performs three sequential generations:
1. Prosecutor receives the case and the retrieved legal-act context.
2. Defense receives the same case and legal-act context, but does not receive the prosecutor's output.
3. Judge receives the case, legal-act context, both independent positions, and an optional external draft.

One user request is charged to the existing daily request limit. Usage and audit entries are recorded for each of the three model calls.

## Deployment

1. Review the feature branch and merge its pull request into `main` only after tests pass.
2. Add the environment variables above in Render Dashboard → service → Environment.
3. Trigger a deploy from `main`.
4. Verify `/api/health`, then test a normal analysis before testing Heavy mode.
5. Enable external AI for the intended chamber only if you want Cloudflare to be eligible.

Render Free may sleep while idle. The first request after inactivity can take longer.


## Чтение законов и ссылки на нормы

Новые необязательные переменные (без них всё работает с безопасными значениями по умолчанию):

```env
LEGAL_READING_MODE=balanced   # economy / balanced / max: сколько текста законов получает нейросеть
LEGAL_CONTEXT_MAX_CHARS=      # точный лимит в символах (15000..400000); обычно пусто
LEGAL_PLANNER=1               # 0 = выключить подбор статей планировщиком
LEGAL_AUTO_REPAIR=1           # 0 = выключить автоисправление ссылок после ответа
```

Что изменилось:
- Если вся база помещается в лимит, она подаётся целиком; если нет, подаётся оглавление всей базы и самые нужные статьи (включая соседние и перекрёстные).
- Каждая статья подписана этикеткой `[НОРМА ПК SA:ст.12 | …]`; нейросеть обязана приводить дословную цитату.
- Сервер проверяет цитаты, номера, части и пункты кодом; при ошибках делает один проход исправления.
- Окно «Законодательство» показывает «Проверку разбора» каждого акта.

Расход токенов: режим `balanced` отправляет закона примерно вдвое больше, чем прежние 52 000 символов. Повторяющаяся часть кэшируется Gemini. Если токенов не хватает, поставьте `LEGAL_READING_MODE=economy`.

Для чтения законов первой в `LLM_PRIORITY_MAIN` стоит Gemini, а Cloudflare Gemma остаётся резервом: Gemma 4 26B-A4B слабее держит длинные юридические тексты.
