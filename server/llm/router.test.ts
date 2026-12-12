import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearQuarantine,
  getPublicLlmOverview,
  isForbiddenPaidModel,
  isQuarantined,
  loadLlmConfig,
} from './index';
import {
  callOpenAiCompatibleProvider,
  callOpenAiStreamProvider,
  HttpStatusError,
  sanitizeTextForExternalProvider,
  stripThinkBlocks,
  testExternalSlotConnection,
} from './providers';
import {
  generateWithRouter,
  generateStreamWithRouter,
  LlmClientFatalError,
  LlmExhaustedError,
} from './router';
import type { LlmConfig } from './types';
import { acquireSlotSemaphore } from './semaphore';

function makeTestConfig(overrides: Partial<LlmConfig> = {}): LlmConfig {
  return {
    geminiApiKey: 'key_primary',
    geminiApiKeyBackup: 'key_backup',
    modelMain: 'gemini-4-hydrogen',
    modelFallback: 'gemini-3.1-flash-lite',
    modelCheck: 'gemini-3.1-flash-lite',
    externalSlots: [
      {
        slot: 1,
        name: 'Mistral',
        baseUrl: 'https://api.mistral.ai/v1',
        apiKey: 'ext1_secret',
        model: 'mistral-small-latest',
        role: 'both',
        maxInputTokens: 30000,
        configured: true,
      },
      {
        slot: 2,
        name: 'Cerebras',
        baseUrl: 'https://api.cerebras.ai/v1',
        apiKey: 'ext2_secret',
        model: 'llama3.3-70b',
        role: 'writer',
        maxInputTokens: 30000,
        configured: true,
      },
      {
        slot: 3,
        name: 'Groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: 'ext3_secret',
        model: 'llama-3.1-8b-instant',
        role: 'checker',
        maxInputTokens: 8000,
        configured: true,
      },
    ],
    ...overrides,
  };
}

test('external slot semaphore limits concurrency and releases queued work', async () => {
  const key = 'test-semaphore-router-slot';
  const release1 = await acquireSlotSemaphore(key, 2);
  const release2 = await acquireSlotSemaphore(key, 2);
  let thirdAcquired = false;
  const thirdPending = acquireSlotSemaphore(key, 2).then((release) => {
    thirdAcquired = true;
    return release;
  });
  await Promise.resolve();
  assert.equal(thirdAcquired, false);
  release1();
  const release3 = await thirdPending;
  assert.equal(thirdAcquired, true);
  release2();
  release3();
});

test('external slot semaphore removes an aborted waiter without blocking the queue', async () => {
  const key = 'test-semaphore-abort-slot';
  const release1 = await acquireSlotSemaphore(key, 1);
  const controller = new AbortController();
  const waiting = acquireSlotSemaphore(key, 1, controller.signal);
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  release1();
  const release2 = await acquireSlotSemaphore(key, 1);
  release2();
});

test('loadLlmConfig and getPublicLlmOverview read env and never expose API keys', () => {
  const cfg = loadLlmConfig({
    GEMINI_API_KEY: 'secret_g1',
    GEMINI_API_KEY_BACKUP: 'secret_g2',
    EXT1_NAME: 'Mistral',
    EXT1_BASE_URL: 'https://api.mistral.ai/v1/',
    EXT1_API_KEY: 'secret_mistral',
    EXT1_MODEL: 'mistral-small-latest',
    EXT1_ROLE: 'both',
    EXT1_MAX_CONCURRENT_REQUESTS: '3',
    EXT2_NAME: 'NVIDIA NIM',
    EXT2_BASE_URL: 'https://integrate.api.nvidia.com/v1',
    EXT2_API_KEY: 'secret_nvidia',
    EXT2_MODEL: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    EXT2_ROLE: 'both',
    EXT2_MAX_INPUT_TOKENS: '100000',
  });

  assert.equal(cfg.modelMain, 'gemini-3.5-flash-lite');
  assert.equal(cfg.priorityMain?.[0], 'nvidia');
  assert.equal(cfg.priorityFallback?.[0], 'nvidia');
  assert.equal(cfg.externalSlots[0].baseUrl, 'https://api.mistral.ai/v1');
  assert.equal(cfg.externalSlots[0].configured, true);
  assert.equal(cfg.externalSlots[0].maxConcurrentRequests, 3);
  assert.equal(cfg.externalSlots[1].name, 'NVIDIA NIM');
  assert.equal(cfg.externalSlots[1].model, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.equal(cfg.externalSlots[1].maxInputTokens, 100000);
  assert.equal(cfg.externalSlots[1].configured, true);

  const overview = getPublicLlmOverview(cfg);
  const serialized = JSON.stringify(overview);
  assert.equal(serialized.includes('secret_g1'), false);
  assert.equal(serialized.includes('secret_g2'), false);
  assert.equal(serialized.includes('secret_mistral'), false);
  assert.equal(serialized.includes('secret_nvidia'), false);
  assert.equal(overview.hasPrimaryKey, true);
  assert.equal(overview.hasBackupKey, true);
  assert.equal(overview.slots[0].baseHost, 'api.mistral.ai');
});

test('isForbiddenPaidModel blocks paid Gemini models and allows free ones', () => {
  assert.equal(isForbiddenPaidModel('gemini-4-carbon'), true);
  assert.equal(isForbiddenPaidModel('gemini-4-argon'), true);
  assert.equal(isForbiddenPaidModel('gemini-4-neon'), true);
  assert.equal(isForbiddenPaidModel('gemini-3-pro-image'), true);
  assert.equal(isForbiddenPaidModel('gemini-4-hydrogen'), false);
  assert.equal(isForbiddenPaidModel('gemini-3.1-flash-lite'), false);
});

test('stripThinkBlocks removes leading reasoning blocks and sanitizeTextForExternalProvider strips emails', () => {
  const raw = '<think>internal reasoning\nstep 2</think>\n\nОкончательный правовой ответ.';
  assert.equal(stripThinkBlocks(raw), 'Окончательный правовой ответ.');

  const sanitized = sanitizeTextForExternalProvider(
    'Истец user.test@example.com обратился с жалобой к admin@court.rp',
  );
  assert.equal(sanitized.includes('user.test@example.com'), false);
  assert.equal(sanitized.includes('admin@court.rp'), false);
});

test('callOpenAiCompatibleProvider omits thinking parameter and strips <think> from output', async () => {
  const config = makeTestConfig();
  let capturedBody: Record<string, unknown> | null = null;

  const mockFetch = (async (_url: string, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '<think>hidden</think>Сухой итог по делу.' } }],
        usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const res = await callOpenAiCompatibleProvider(
    {
      slot: config.externalSlots[0],
      system: 'Система',
      prompt: 'Фабула',
      maxOutputTokens: 1000,
    },
    mockFetch,
  );

  assert.equal(res.text, 'Сухой итог по делу.');
  assert.equal(res.usage.totalTokens, 150);
  assert.ok(capturedBody);
  assert.equal('thinking' in capturedBody, false);
  assert.equal('thinkingConfig' in capturedBody, false);
});

test('OpenAI-compatible provider requests JSON mode and retries without response_format only when unsupported', async () => {
  const slot = makeTestConfig().externalSlots[0];
  const bodies: Array<Record<string, unknown>> = [];
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    bodies.push(body);
    if (bodies.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'response_format is not supported' } }), {
        status: 400, headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: '{"ok":true}' } }],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  const result = await callOpenAiCompatibleProvider({
    slot, prompt: 'Верни JSON', responseMimeType: 'application/json',
  }, mockFetch);
  assert.equal(result.text, '{"ok":true}');
  assert.deepEqual(bodies[0].response_format, { type: 'json_object' });
  assert.equal('response_format' in bodies[1], false);
});

test('streaming OpenAI-compatible provider requests JSON mode and retries unsupported response_format', async () => {
  const slot = makeTestConfig().externalSlots[0];
  const bodies: Array<Record<string, unknown>> = [];
  const sse = [
    'data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"},"finish_reason":null}]}',
    '',
    'data: [DONE]',
    '',
  ].join('\n');
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    bodies.push(body);
    if (bodies.length === 1) return new Response(JSON.stringify({ error: { message: 'response_format is unsupported' } }), { status: 400 });
    return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  }) as typeof fetch;
  const result = await callOpenAiStreamProvider({
    slot, prompt: 'Верни JSON', responseMimeType: 'application/json',
  }, mockFetch);
  assert.equal(result.text, '{"ok":true}');
  assert.deepEqual(bodies[0].response_format, { type: 'json_object' });
  assert.equal('response_format' in bodies[1], false);
});

test('NVIDIA Nemotron disables hidden reasoning and reports streamed usage without changing other providers', async () => {
  const nvidiaSlot = {
    slot: 2 as const,
    name: 'NVIDIA NIM',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    apiKey: 'nvidia_secret',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    role: 'both' as const,
    maxInputTokens: 100000,
    configured: true,
  };
  let capturedBody: Record<string, unknown> = {};
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify({
      choices: [{ message: { content: '<think>internal</think>Юридический вывод.' } }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const result = await callOpenAiCompatibleProvider({
    slot: nvidiaSlot,
    system: 'Ты правовой аналитик.',
    prompt: 'Проверь правовую норму.',
    maxOutputTokens: 2000,
  }, mockFetch);

  assert.equal(result.text, 'Юридический вывод.');
  assert.equal(capturedBody.reasoning_effort, 'none');
  assert.equal('chat_template_kwargs' in capturedBody, false);
  assert.equal(capturedBody.model, nvidiaSlot.model);

  let streamBody: Record<string, unknown> = {};
  const sse = [
    'data: {"choices":[{"delta":{"content":"Проверенный ответ."},"finish_reason":null}]}',
    '',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    '',
    'data: {"choices":[],"usage":{"prompt_tokens":123,"completion_tokens":45,"total_tokens":168}}',
    '',
    'data: [DONE]',
    '',
  ].join('\n');
  const streamFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    streamBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(sse, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }) as typeof fetch;
  const streamed = await callOpenAiStreamProvider({
    slot: nvidiaSlot,
    system: 'Ты правовой аналитик.',
    prompt: 'Проверь норму.',
    maxOutputTokens: 2000,
  }, streamFetch);
  assert.equal(streamed.text, 'Проверенный ответ.');
  assert.equal(streamed.usage.promptTokens, 123);
  assert.equal(streamed.usage.candidatesTokens, 45);
  assert.equal(streamed.usage.totalTokens, 168);
  assert.equal(streamBody.reasoning_effort, 'none');
  assert.deepEqual(streamBody.stream_options, { include_usage: true });
  assert.equal(streamBody.stream, true);
});

test('NVIDIA empty response reports max-token exhaustion without exposing reasoning text', async () => {
  const nvidiaSlot = {
    slot: 2 as const,
    name: 'NVIDIA NIM',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    apiKey: 'nvidia_secret',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    role: 'both' as const,
    maxInputTokens: 100000,
    configured: true,
  };
  const mockFetch = (async () => new Response(JSON.stringify({
    choices: [{ message: { content: '', reasoning: 'must not leak' }, finish_reason: 'length' }],
    usage: {
      prompt_tokens: 12000,
      completion_tokens: 9000,
      total_tokens: 21000,
      completion_tokens_details: { reasoning_tokens: 9000 },
    },
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })) as typeof fetch;

  await assert.rejects(
    callOpenAiCompatibleProvider({
      slot: nvidiaSlot,
      prompt: 'Длинный правовой контекст',
      maxOutputTokens: 9000,
    }, mockFetch),
    (err: unknown) => {
      assert.match(String(err), /finish_reason=length/);
      assert.match(String(err), /reasoning_tokens=9000/);
      assert.doesNotMatch(String(err), /must not leak/);
      return true;
    },
  );
});

test('router retries twice on 503 transient failure before failing over to backup key', async () => {
  clearQuarantine();
  const cfg = makeTestConfig();
  const calls: string[] = [];
  const delays: number[] = [];

  const res = await generateWithRouter(
    { system: 'S', prompt: 'Вопрос', tier: 'main', thinking: 'MEDIUM', allowExternal: false },
    {
      config: cfg,
      sleep: async (ms) => {
        delays.push(ms);
      },
      callGemini: async ({ apiKey, model }) => {
        calls.push(`${apiKey}:${model}`);
        if (apiKey === 'key_primary' && model === 'gemini-4-hydrogen') {
          throw new HttpStatusError(503, 'Service Unavailable');
        }
        return {
          text: 'Ответ от резервного ключа',
          usage: { promptTokens: 10, candidatesTokens: 5, cachedTokens: 0, totalTokens: 15 },
        };
      },
    },
  );

  assert.deepEqual(delays, [1000, 3000]);
  assert.deepEqual(calls, [
    'key_primary:gemini-4-hydrogen',
    'key_primary:gemini-4-hydrogen',
    'key_primary:gemini-4-hydrogen',
    'key_backup:gemini-4-hydrogen',
  ]);
  assert.equal(res.meta.fallbackUsed, true);
  assert.equal(res.meta.providerType, 'gemini-backup');
  assert.equal(res.meta.externalUsed, false);
});

test('router switches immediately on 429, applies 60s and 15m quarantines, and fails over to external slot when enabled', async () => {
  clearQuarantine();
  const cfg = makeTestConfig();
  let currentTime = 1_000_000;
  const geminiCalls: string[] = [];
  const extCalls: string[] = [];

  const res = await generateWithRouter(
    {
      system: 'Система',
      prompt: 'Фабула для проверки user@example.com',
      tier: 'main',
      allowExternal: true,
    },
    {
      config: cfg,
      now: () => currentTime,
      callGemini: async ({ apiKey, model }) => {
        geminiCalls.push(`${apiKey}:${model}`);
        if (model === 'gemini-4-hydrogen' && apiKey === 'key_primary') {
          throw new HttpStatusError(429, 'Too Many Requests RPM');
        }
        throw new HttpStatusError(429, 'Exceeded your current quota per day RPD');
      },
      callOpenAi: async ({ slot, prompt }) => {
        extCalls.push(`${slot.name}:${prompt}`);
        return {
          text: 'Ответ Mistral',
          usage: { promptTokens: 50, candidatesTokens: 20, cachedTokens: 0, totalTokens: 70 },
        };
      },
    },
  );

  assert.equal(geminiCalls.length, 4); // No retries on 429!
  assert.equal(res.meta.provider, 'Mistral');
  assert.equal(res.meta.externalUsed, true);
  assert.equal(res.meta.fallbackUsed, true);
  assert.equal(extCalls[0].includes('user@example.com'), false);

  // Primary RPM quarantine expires after 60s, daily quota stays quarantined for 15m
  assert.equal(isQuarantined('gemini:primary:gemini-4-hydrogen', currentTime + 30_000), true);
  assert.equal(isQuarantined('gemini:primary:gemini-4-hydrogen', currentTime + 61_000), false);
  assert.equal(isQuarantined('gemini:backup:gemini-4-hydrogen', currentTime + 61_000), true);
  assert.equal(isQuarantined('gemini:backup:gemini-4-hydrogen', currentTime + 15 * 60_000 + 1), false);
});

test('router strictly refuses external slots when allowExternal is false', async () => {
  clearQuarantine();
  const cfg = makeTestConfig();
  let extCalled = false;

  await assert.rejects(
    () =>
      generateWithRouter(
        { prompt: 'Фабула', tier: 'main', allowExternal: false },
        {
          config: cfg,
          callGemini: async () => {
            throw new HttpStatusError(429, 'Rate limit');
          },
          callOpenAi: async () => {
            extCalled = true;
            return {
              text: 'Should not happen',
              usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 },
            };
          },
        },
      ),
    (err: unknown) => {
      assert.ok(err instanceof LlmExhaustedError);
      assert.equal(err.status, 429);
      return true;
    },
  );
  assert.equal(extCalled, false);
});

test('router skips paid and billing-required models, warns owner on 404, and does not failover on 401/400', async () => {
  clearQuarantine();
  const cfg = makeTestConfig({
    modelMain: 'gemini-4-carbon', // forbidden paid model in env!
    modelFallback: 'gemini-missing-model',
    geminiApiKeyBackup: '',
  });

  const res = await generateWithRouter(
    { prompt: 'Проверка', tier: 'main', allowExternal: true },
    {
      config: cfg,
      callGemini: async ({ model }) => {
        if (model === 'gemini-4-carbon') {
          throw new Error('Should never invoke paid model');
        }
        throw new HttpStatusError(404, 'Model is not found for API version');
      },
      callOpenAi: async ({ slot }) => ({
        text: `Ответил ${slot.name}`,
        usage: { promptTokens: 10, candidatesTokens: 10, cachedTokens: 0, totalTokens: 20 },
      }),
    },
  );

  assert.equal(res.meta.provider, 'Mistral');
  assert.match(res.meta.warning || '', /запрещена в бесплатном режиме/i);
  assert.match(res.meta.warning || '', /404/);

  clearQuarantine();
  await assert.rejects(
    () =>
      generateWithRouter(
        { prompt: 'Проверка', tier: 'main', allowExternal: true },
        {
          config: makeTestConfig(),
          callGemini: async () => {
            throw new HttpStatusError(401, 'Invalid API key');
          },
          callOpenAi: async () => {
            throw new Error('Must not failover on 401');
          },
        },
      ),
    (err: unknown) => {
      assert.ok(err instanceof LlmClientFatalError);
      assert.equal(err.status, 401);
      return true;
    },
  );
});

test('router rebuilds shorter context or skips external slot exceeding maxInputTokens', async () => {
  clearQuarantine();
  const cfg = makeTestConfig({
    geminiApiKey: '',
    geminiApiKeyBackup: '',
    externalSlots: [
      {
        slot: 1,
        name: 'SmallCapSlot',
        baseUrl: 'https://small.test/v1',
        apiKey: 'k1',
        model: 'small-m',
        role: 'both',
        maxInputTokens: 100,
        configured: true,
      },
      {
        slot: 2,
        name: 'LargeSlot',
        baseUrl: 'https://large.test/v1',
        apiKey: 'k2',
        model: 'large-m',
        role: 'writer',
        maxInputTokens: 1000,
        configured: true,
      },
    ],
  });

  const usedSlots: string[] = [];
  const res = await generateWithRouter(
    {
      system: 'S',
      prompt: 'А'.repeat(10000),
      tier: 'main',
      allowExternal: true,
      compactPromptBuilder: (cap) => {
        if (cap <= 100) {
          // Still too big for SmallCapSlot
          return { system: 'S', prompt: 'Б'.repeat(500) };
        }
        return { system: 'S', prompt: 'Коротко' };
      },
    },
    {
      config: cfg,
      callOpenAi: async ({ slot }) => {
        usedSlots.push(slot.name);
        return {
          text: 'Успех',
          usage: { promptTokens: 20, candidatesTokens: 5, cachedTokens: 0, totalTokens: 25 },
        };
      },
    },
  );

  assert.deepEqual(usedSlots, ['LargeSlot']);
  assert.equal(res.meta.provider, 'LargeSlot');
  assert.equal(res.meta.compacted, true);
});

test('checker excludes the writer provider family before same-family fallback slots', async () => {
  clearQuarantine();
  const cfg = makeTestConfig({
    externalSlots: [
      { ...makeTestConfig().externalSlots[0], slot: 1, name: 'Mistral writer', role: 'both' },
      { ...makeTestConfig().externalSlots[0], slot: 2, name: 'Mistral secondary', role: 'checker' },
      { ...makeTestConfig().externalSlots[2], slot: 3, name: 'Groq checker', role: 'checker' },
    ],
  });
  const calls: string[] = [];
  const result = await generateWithRouter(
    { prompt: 'Проверь ответ', tier: 'check', allowExternal: true, preferDifferentFromProvider: 'Mistral writer' },
    {
      config: cfg,
      callOpenAi: async ({ slot }) => {
        calls.push(slot.name);
        return { text: slot.name, usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } };
      },
      callGemini: async () => ({ text: 'Gemini', usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } }),
    },
  );
  assert.deepEqual(calls, ['Groq checker']);
  assert.equal(result.meta.provider, 'Groq checker');
});

test('checker keeps configured priority when external providers are disabled', async () => {
  clearQuarantine();
  const cfg = makeTestConfig({
    modelCheck: 'gemini-check-model',
    modelFallback: 'gemini-fallback-model',
    priorityCheck: ['gemini-fallback-model'],
  });
  let selectedModel = '';
  const result = await generateWithRouter(
    { prompt: 'Проверь ответ', tier: 'check', allowExternal: false, preferDifferentFromProvider: 'Mistral' },
    {
      config: cfg,
      callGemini: async ({ model }) => {
        selectedModel = model;
        return { text: 'Проверено', usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } };
      },
    },
  );
  assert.equal(selectedModel, 'gemini-fallback-model');
  assert.equal(result.meta.provider, 'Gemini');
});

test('checker identifies gateway family from hostname before model-vendor label', async () => {
  clearQuarantine();
  const base = makeTestConfig().externalSlots[0];
  const cfg = makeTestConfig({
    externalSlots: [
      { ...base, slot: 1, name: 'Mistral via OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', role: 'both' },
      { ...base, slot: 2, name: 'OpenRouter secondary', baseUrl: 'https://openrouter.ai/api/v1', role: 'checker' },
      { ...base, slot: 3, name: 'Mistral direct', baseUrl: 'https://api.mistral.ai/v1', role: 'checker' },
    ],
  });
  const result = await generateWithRouter(
    { prompt: 'Проверь ответ', tier: 'check', allowExternal: true, preferDifferentFromProvider: 'Mistral via OpenRouter' },
    {
      config: cfg,
      callOpenAi: async ({ slot }) => ({ text: slot.name, usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } }),
      callGemini: async () => ({ text: 'Gemini', usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } }),
    },
  );
  assert.equal(result.meta.provider, 'Mistral direct');
});

test('checker tier prefers different provider when requested and testExternalSlotConnection checks /models', async () => {
  clearQuarantine();
  const cfg = makeTestConfig();
  const res = await generateWithRouter(
    {
      prompt: 'Проверь ссылки',
      tier: 'check',
      allowExternal: true,
      preferDifferentFromProvider: 'Gemini',
    },
    {
      config: cfg,
      callGemini: async () => {
        throw new Error('Should prefer external checker first when writer was Gemini');
      },
      callOpenAi: async ({ slot }) => ({
        text: `Проверено: ${slot.name}`,
        usage: { promptTokens: 15, candidatesTokens: 5, cachedTokens: 0, totalTokens: 20 },
      }),
    },
  );
  assert.equal(res.meta.provider, 'Mistral');

  const slotTestOk = await testExternalSlotConnection(cfg.externalSlots[0], (async () =>
    new Response(JSON.stringify({ data: [{ id: 'mistral-small-latest' }, { id: 'open-mistral-nemo' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch);
  assert.equal(slotTestOk.ok, true);
  assert.match(slotTestOk.message, /работает/);

  const slotTestMissingModel = await testExternalSlotConnection(cfg.externalSlots[0], (async () =>
    new Response(JSON.stringify({ data: [{ id: 'other-model' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch);
  assert.equal(slotTestMissingModel.ok, false);
  assert.equal(slotTestMissingModel.modelFound, false);
});


test('configured Cloudflare priority is applied before Gemini for main tier', async () => {
  clearQuarantine();
  const cfg = makeTestConfig({
    modelMain: 'gemini-3.5-flash-lite',
    priorityMain: ['cloudflare', 'gemini-3.5-flash-lite'],
    externalSlots: [{
      slot: 1,
      name: 'Cloudflare Workers AI',
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/test/ai/v1',
      apiKey: 'cloudflare_secret',
      model: '@cf/google/gemma-4-26b-a4b-it',
      role: 'both',
      maxInputTokens: 100000,
      configured: true,
    }],
  });
  const calls: string[] = [];
  const result = await generateWithRouter(
    { prompt: 'Проверь фабулу дела', tier: 'main', allowExternal: true },
    {
      config: cfg,
      callOpenAi: async ({ slot }) => {
        calls.push(slot.name);
        return {
          text: 'Ответ Cloudflare',
          usage: { promptTokens: 10, candidatesTokens: 5, cachedTokens: 0, totalTokens: 15 },
        };
      },
      callGemini: async ({ model }) => {
        calls.push(model);
        return {
          text: 'Ответ Gemini',
          usage: { promptTokens: 10, candidatesTokens: 5, cachedTokens: 0, totalTokens: 15 },
        };
      },
    },
  );
  assert.deepEqual(calls, ['Cloudflare Workers AI']);
  assert.equal(result.meta.model, '@cf/google/gemma-4-26b-a4b-it');
  assert.equal(result.meta.externalUsed, true);
});


test('configured NVIDIA priority is applied before Gemini for main tier', async () => {
  clearQuarantine();
  const nvidiaSlot = {
    slot: 2 as const,
    name: 'NVIDIA NIM',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    apiKey: 'nvidia_secret',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    role: 'both' as const,
    maxInputTokens: 100000,
    configured: true,
  };
  const cfg = makeTestConfig({
    modelMain: 'gemini-3.5-flash-lite',
    priorityMain: ['nvidia', 'gemini-3.5-flash-lite'],
    externalSlots: [makeTestConfig().externalSlots[0], nvidiaSlot, makeTestConfig().externalSlots[2]],
  });
  const calls: string[] = [];
  const result = await generateWithRouter(
    { prompt: 'Проверь фабулу дела', tier: 'main', allowExternal: true },
    {
      config: cfg,
      callOpenAi: async ({ slot }) => {
        calls.push(slot.name);
        return {
          text: 'Ответ NVIDIA',
          usage: { promptTokens: 10, candidatesTokens: 5, cachedTokens: 0, totalTokens: 15 },
        };
      },
      callGemini: async ({ model }) => {
        calls.push(model);
        return {
          text: 'Ответ Gemini',
          usage: { promptTokens: 10, candidatesTokens: 5, cachedTokens: 0, totalTokens: 15 },
        };
      },
    },
  );
  assert.deepEqual(calls, ['NVIDIA NIM']);
  assert.equal(result.meta.provider, 'NVIDIA NIM');
  assert.equal(result.meta.model, nvidiaSlot.model);
});

test('NVIDIA HTTP 202 responses are polled without resubmitting inference', async () => {
  const nvidiaSlot = {
    slot: 2 as const,
    name: 'NVIDIA NIM',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    apiKey: 'nvidia_secret',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    role: 'both' as const,
    maxInputTokens: 100000,
    configured: true,
  };

  const makePendingFetch = (pendingPolls: number) => {
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
    let polls = 0;
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const method = String(init?.method || 'GET');
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      calls.push({ url: String(url), method, body });
      if (method === 'POST') {
        return new Response(JSON.stringify({ status: 'pending' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json', 'nvcf-reqid': 'req-12345678' },
        });
      }
      polls++;
      if (polls <= pendingPolls) {
        return new Response(JSON.stringify({ status: 'pending' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Ответ после ожидания NVIDIA' } }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    return { calls, mockFetch };
  };

  const nonStream = makePendingFetch(1);
  const result = await callOpenAiCompatibleProvider({
    slot: nvidiaSlot,
    prompt: 'Проверь норму.',
    maxOutputTokens: 4096,
    timeoutMs: 10_000,
  }, nonStream.mockFetch);
  assert.equal(result.text, 'Ответ после ожидания NVIDIA');
  assert.equal(nonStream.calls.filter((call) => call.method === 'POST').length, 1);
  assert.equal(nonStream.calls.filter((call) => call.method === 'GET').length, 2);
  assert.equal(nonStream.calls[1].url, 'https://integrate.api.nvidia.com/v1/status/req-12345678');

  const stream = makePendingFetch(0);
  const streamed = await callOpenAiStreamProvider({
    slot: nvidiaSlot,
    prompt: 'Проверь норму.',
    maxOutputTokens: 4096,
    timeoutMs: 10_000,
  }, stream.mockFetch);
  assert.equal(streamed.text, 'Ответ после ожидания NVIDIA');
  assert.equal(stream.calls.filter((call) => call.method === 'POST').length, 1);
  assert.equal(stream.calls[0].body.stream, true);
  assert.equal(stream.calls.filter((call) => call.method === 'GET').length, 1);
});

test('testExternalSlotConnection uses chat completions POST for Cloudflare Workers AI', async () => {
  const cloudflareSlot = {
    slot: 1 as const,
    name: 'Cloudflare Workers AI',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/test-account/ai/v1',
    apiKey: 'cloudflare_secret',
    model: '@cf/google/gemma-4-26b-a4b-it',
    role: 'both' as const,
    maxInputTokens: 100000,
    configured: true,
  };
  let capturedUrl = '';
  let capturedMethod = '';
  let capturedBody: Record<string, unknown> = {};
  const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(url);
    capturedMethod = String(init?.method || 'GET');
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'OK' } }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const result = await testExternalSlotConnection(cloudflareSlot, mockFetch);
  assert.equal(result.ok, true);
  assert.equal(capturedUrl, `${cloudflareSlot.baseUrl}/chat/completions`);
  assert.equal(capturedMethod, 'POST');
  assert.equal(capturedBody.model, cloudflareSlot.model);
  assert.equal(capturedBody.max_tokens, 5);
});

test('generateStreamWithRouter forwards JSON response mode to OpenAI-compatible providers', async () => {
  clearQuarantine();
  const cfg = makeTestConfig({
    geminiApiKey: '',
    geminiApiKeyBackup: '',
    externalSlots: [makeTestConfig().externalSlots[0]],
  });
  let receivedMimeType: string | undefined;
  const result = await generateStreamWithRouter(
    { prompt: 'Верни JSON', tier: 'main', allowExternal: true, responseMimeType: 'application/json' },
    { onChunk: () => undefined },
    {
      config: cfg,
      callOpenAiStream: async (params) => {
        receivedMimeType = params.responseMimeType;
        return {
          text: '{"ok":true}',
          usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 },
        };
      },
    },
  );
  assert.equal(receivedMimeType, 'application/json');
  assert.equal(result.text, '{"ok":true}');
});

test('generateWithRouter forwards AbortSignal to non-streaming provider and stops before fallback when already aborted', async () => {
  clearQuarantine();
  const controller = new AbortController();
  let receivedSignal: AbortSignal | undefined;
  const cfg = makeTestConfig({ externalSlots: [] });
  const result = await generateWithRouter(
    { prompt: 'Проверка отменяемости', tier: 'main', signal: controller.signal },
    {
      config: cfg,
      callGemini: async (params) => {
        receivedSignal = params.signal;
        return {
          text: 'Ответ',
          usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 },
        };
      },
    },
  );
  assert.equal(receivedSignal, controller.signal);
  assert.equal(result.text, 'Ответ');

  const aborted = new AbortController();
  aborted.abort();
  let providerCalled = false;
  await assert.rejects(
    () => generateWithRouter(
      { prompt: 'Не должно запускаться', tier: 'main', signal: aborted.signal },
      {
        config: cfg,
        callGemini: async () => {
          providerCalled = true;
          return {
            text: 'Неожиданный ответ',
            usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 },
          };
        },
      },
    ),
    (error: unknown) => error instanceof DOMException && error.name === 'AbortError',
  );
  assert.equal(providerCalled, false);
});

test('JSON mode includes an explicit JSON instruction and forwards the schema to OpenAI-compatible providers', async () => {
  const slot = makeTestConfig().externalSlots[0];
  let capturedBody: Record<string, unknown> = {};
  const schema = { type: 'OBJECT', properties: { briefConclusion: { type: 'STRING' } } };
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify({
      choices: [{ message: { content: '{"briefConclusion":"ok"}' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  await callOpenAiCompatibleProvider({
    slot, prompt: 'Проанализируй материалы', responseMimeType: 'application/json', responseSchema: schema,
  }, mockFetch);
  const messages = capturedBody.messages as Array<{ role: string; content: string }>;
  assert.ok(messages.some((message) => /valid JSON/i.test(message.content)));
  assert.ok(messages.some((message) => message.content.includes('briefConclusion')));
});

test('OpenAI-compatible JSON mode retries 422 format rejection but not unrelated 400 errors', async () => {
  const slot = makeTestConfig().externalSlots[0];
  let attempts = 0;
  const retryFetch = (async () => {
    attempts += 1;
    if (attempts === 1) {
      return new Response(JSON.stringify({ detail: 'response_format json_object is not enabled' }), { status: 422 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 });
  }) as typeof fetch;
  const result = await callOpenAiCompatibleProvider({
    slot, prompt: 'Верни JSON', responseMimeType: 'application/json',
  }, retryFetch);
  assert.equal(result.text, '{"ok":true}');
  assert.equal(attempts, 2);

  let unrelatedAttempts = 0;
  const unrelatedFetch = (async () => {
    unrelatedAttempts += 1;
    return new Response(JSON.stringify({ error: { message: 'invalid prompt content' } }), { status: 400 });
  }) as typeof fetch;
  await assert.rejects(() => callOpenAiCompatibleProvider({
    slot, prompt: 'Верни JSON', responseMimeType: 'application/json',
  }, unrelatedFetch), (error: unknown) => error instanceof HttpStatusError && error.status === 400);
  assert.equal(unrelatedAttempts, 1);
});

test('semaphore preserves FIFO and wakes all queued callers when the limit increases', async () => {
  const key = 'test-semaphore-limit-increase';
  const releaseA = await acquireSlotSemaphore(key, 1);
  const order: string[] = [];
  const pendingB = acquireSlotSemaphore(key, 1).then((release) => { order.push('B'); return release; });
  const pendingC = acquireSlotSemaphore(key, 1).then((release) => { order.push('C'); return release; });
  const pendingD = acquireSlotSemaphore(key, 3).then((release) => { order.push('D'); return release; });
  const [releaseB, releaseC] = await Promise.all([pendingB, pendingC]);
  assert.deepEqual(order, ['B', 'C']);
  releaseB();
  const releaseD = await pendingD;
  assert.deepEqual(order, ['B', 'C', 'D']);
  releaseA();
  releaseC();
  releaseD();
});

test('checker recognizes custom writer labels and excludes matching provider family', async () => {
  clearQuarantine();
  const base = makeTestConfig().externalSlots[0];
  const cfg = makeTestConfig({
    geminiApiKey: '',
    geminiApiKeyBackup: '',
    externalSlots: [
      { ...base, slot: 1, name: 'Mistral checker', baseUrl: 'https://api.mistral.ai/v1', role: 'checker' },
      { ...base, slot: 2, name: 'Cloudflare checker', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/x/ai/v1', role: 'checker' },
    ],
  });
  const calls: string[] = [];
  const result = await generateWithRouter(
    { prompt: 'Проверь', tier: 'check', allowExternal: true, preferDifferentFromProvider: 'Mistral custom writer' },
    {
      config: cfg,
      callOpenAi: async ({ slot }) => {
        calls.push(slot.name);
        return { text: slot.name, usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } };
      },
    },
  );
  assert.deepEqual(calls, ['Cloudflare checker']);
  assert.equal(result.meta.provider, 'Cloudflare checker');
});

test('checker applies priorityCheck within independent provider families', async () => {
  clearQuarantine();
  const base = makeTestConfig().externalSlots[0];
  const cfg = makeTestConfig({
    modelCheck: 'gemini-3.8-flash',
    modelFallback: 'gemini-fallback',
    priorityCheck: ['gemini-3.8-flash', 'cloudflare'],
    externalSlots: [
      { ...base, slot: 1, name: 'Cloudflare checker', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/x/ai/v1', role: 'checker' },
      { ...base, slot: 2, name: 'NVIDIA writer', baseUrl: 'https://integrate.api.nvidia.com/v1', role: 'writer' },
    ],
  });
  let chosen = '';
  const result = await generateWithRouter(
    { prompt: 'Проверь', tier: 'check', allowExternal: true, preferDifferentFromProvider: 'NVIDIA NIM' },
    {
      config: cfg,
      callGemini: async ({ model }) => {
        chosen = model;
        return { text: 'Gemini check', usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } };
      },
      callOpenAi: async ({ slot }) => {
        chosen = slot.name;
        return { text: slot.name, usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } };
      },
    },
  );
  assert.equal(chosen, 'gemini-3.8-flash');
  assert.equal(result.meta.provider, 'Gemini');
});

test('fallbackUsed is true when failover changes external slot but keeps the same model name', async () => {
  clearQuarantine();
  const base = makeTestConfig().externalSlots[0];
  const cfg = makeTestConfig({
    geminiApiKey: '',
    geminiApiKeyBackup: '',
    externalSlots: [
      { ...base, slot: 1, name: 'Gateway A', baseUrl: 'https://a.example/v1', model: 'shared-model', role: 'writer' },
      { ...base, slot: 2, name: 'Gateway B', baseUrl: 'https://b.example/v1', model: 'shared-model', role: 'writer' },
    ],
  });
  const result = await generateWithRouter(
    { prompt: 'Напиши', tier: 'main', allowExternal: true },
    {
      config: cfg,
      callOpenAi: async ({ slot }) => {
        if (slot.slot === 1) throw new HttpStatusError(503, 'temporary');
        return { text: 'Ответ', usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } };
      },
    },
  );
  assert.equal(result.meta.slot, 2);
  assert.equal(result.meta.fallbackUsed, true);
});

test('stream router does not emit onStart again when aborted during retry sleep', async () => {
  clearQuarantine();
  const controller = new AbortController();
  let startCount = 0;
  const cfg = makeTestConfig({ externalSlots: [] });
  const result = await generateStreamWithRouter(
    { prompt: 'Поток', tier: 'main', signal: controller.signal },
    { onChunk: () => undefined, onStart: () => { startCount += 1; } },
    {
      config: cfg,
      callGeminiStream: async () => { throw new HttpStatusError(503, 'temporary'); },
      sleep: async () => { controller.abort(); },
    },
  );
  assert.equal(startCount, 1);
  assert.equal(result.aborted, true);
});

test('streaming JSON mode retries 422 gateway validation errors and JSON-wording errors', async () => {
  const slot = makeTestConfig().externalSlots[0];
  for (const message of ['response_format json_object is not allowed', "messages must contain the word 'json'"]) {
    let attempts = 0;
    const sse = [
      'data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"},"finish_reason":null}]}',
      '',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      '',
      'data: [DONE]',
      '',
    ].join('\n');
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      attempts += 1;
      if (attempts === 1) return new Response(JSON.stringify({ detail: message }), { status: 422 });
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }) as typeof fetch;
    const result = await callOpenAiStreamProvider({
      slot, prompt: 'Return JSON', responseMimeType: 'application/json',
    }, mockFetch);
    assert.equal(result.text, '{"ok":true}');
    assert.equal(attempts, 2);
  }
});

test('checker does not treat Gemini behind an unknown custom proxy as an independent family', async () => {
  clearQuarantine();
  const base = makeTestConfig().externalSlots[0];
  const cfg = makeTestConfig({
    geminiApiKey: 'key_primary',
    geminiApiKeyBackup: '',
    externalSlots: [
      { ...base, slot: 1, name: 'My Custom Proxy', baseUrl: 'https://my-proxy.internal/v1', model: 'gemini-3.8-flash', role: 'writer' },
      { ...base, slot: 2, name: 'Google Gateway', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.8-flash', role: 'checker' },
      { ...base, slot: 3, name: 'Mistral Checker', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', role: 'checker' },
    ],
  });
  let selected = '';
  const result = await generateWithRouter(
    { prompt: 'Проверь', tier: 'check', allowExternal: true, preferDifferentFromProvider: 'My Custom Proxy' },
    {
      config: cfg,
      callOpenAi: async ({ slot }) => {
        selected = slot.name;
        return { text: slot.name, usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } };
      },
      callGemini: async () => {
        selected = 'Gemini';
        return { text: 'Gemini', usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } };
      },
    },
  );
  assert.equal(selected, 'Mistral Checker');
  assert.equal(result.meta.provider, 'Mistral Checker');
});

test('external slots sharing gateway host and API key share one concurrency budget', async () => {
  clearQuarantine();
  const base = makeTestConfig().externalSlots[0];
  const shared = {
    ...base,
    baseUrl: 'https://shared-gateway.example/v1',
    apiKey: 'shared-secret',
    maxConcurrentRequests: 1,
    role: 'writer' as const,
  };
  const cfgA = makeTestConfig({ geminiApiKey: '', geminiApiKeyBackup: '', externalSlots: [{ ...shared, slot: 1, name: 'Gateway slot A' }] });
  const cfgB = makeTestConfig({ geminiApiKey: '', geminiApiKeyBackup: '', externalSlots: [{ ...shared, slot: 2, name: 'Gateway slot B' }] });
  const calls: number[] = [];
  let releaseFirst!: () => void;
  const firstResult = new Promise<{ text: string; usage: { promptTokens: number; candidatesTokens: number; cachedTokens: number; totalTokens: number } }>((resolve) => {
    releaseFirst = () => resolve({
      text: 'Первый ответ',
      usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 },
    });
  });
  const first = generateWithRouter(
    { prompt: 'Первый', tier: 'main', allowExternal: true },
    {
      config: cfgA,
      callOpenAi: async ({ slot }) => { calls.push(slot.slot); return firstResult; },
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  const second = generateWithRouter(
    { prompt: 'Второй', tier: 'main', allowExternal: true },
    {
      config: cfgB,
      callOpenAi: async ({ slot }) => {
        calls.push(slot.slot);
        return { text: 'Второй ответ', usage: { promptTokens: 1, candidatesTokens: 1, cachedTokens: 0, totalTokens: 2 } };
      },
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [1]);
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(calls, [1, 2]);
});
