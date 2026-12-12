import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import {
  buildLegalContext,
  isValidIsoLegalDate,
  selectActsForIncidentDate,
  type PlannerHints,
  parseReadingMode,
  READING_MODE_CHARS,
} from './src/utils/legalRetriever';
import { buildActCodes, buildNormId } from './src/utils/normRef';
import { repairCitationsIfNeeded } from './server/citationRepair';
import {
  buildPlannerPrompt,
  extractTableOfContents,
  parsePlannerOutput,
  PLANNER_RESPONSE_SCHEMA,
} from './server/legalPlanner';
import {
  auditAiCliches,
  extractRewrittenParagraphBlocks,
  findProblematicParagraphs,
  reassembleParagraphs,
} from './src/utils/antiAiStyle';
import {
  buildAnalyzeUserPrompt,
  buildFollowupSystemInstruction,
  buildFollowupUserPrompt,
  buildSystemInstruction,
  formatPartialStructuredAnalysisToMarkdown,
  formatStructuredAnalysisToMarkdown,
  resolveGenerationProfile,
  ANALYSIS_RESPONSE_SCHEMA,
} from './server/legalPrompt';
import {
  describeCitationProblems,
  isProblemCitation,
  verifyCitationsAgainstPromptContext,
  type PassedArticleSegment,
} from './src/utils/citationVerifier';
import {
  buildCitationVerificationPrompt,
  CITATION_CHECK_RESPONSE_SCHEMA,
  parseAiVerificationJson,
} from './server/citationCheckAi';
import {
  extractBearerToken,
  fetchChamberAllowExternalAi,
  verifyAnalyzeAccess,
  verifyOwnerAccess,
} from './server/authGuard';
import {
  FirestorePermissionError,
  getChamberActsCached,
  invalidateChamberActsCache,
} from './server/lawsCache';
import {
  checkUserDailyLimit,
  consumeUserDailyRequest,
} from './server/rateLimit';
import {
  generateStreamWithRouter,
  generateWithRouter,
  getPublicLlmOverview,
  LlmClientFatalError,
  LlmExhaustedError,
  loadLlmConfig,
  testExternalSlotConnection,
  type LlmUsage,
} from './server/llm';
import {
  getAdminAuth,
  getAdminFirestore,
  isAdminFirestoreConfigured,
  readAuditLogsForChamber,
  writeAuditLogEntry,
} from './server/firebaseAdmin';
import {
  getDailyUsageSummary,
  recordQuotaHit429,
  recordUsageSuccess,
} from './server/usageTracker';
import { runHeavyModeOrchestration, type HeavyStageRecord } from './server/heavyDebate';
import { chunkTextForFirestore, parseLegislationText } from './src/utils/legalParser';
import { DEBATE_ROUNDS_MARKER, splitDebateOutput } from './src/utils/debateFormat';
import { hasSameLegalTextIntegrity } from './src/utils/legalTextIntegrity';
import { createEmptyPermissions, createFullOwnerPermissions, normalizePermissions } from './src/utils/permissions';
import { isPrimaryOwnerIdentity } from './server/ownerIdentity';
import { ACCESS_PERMISSION_KEYS, canGrantAccessPermissions } from './server/accessPolicy';
import { resolveAllowedCorsOrigin } from './server/cors';
import { exchangeGoogleOAuthCode, verifyGoogleAccessToken } from './server/googleOAuth';
import { createServerAuthSession, revokeServerAuthSession, revokeAllServerAuthSessions } from './server/serverAuthSession';
import type {
  AnalysisMode,
  CharterConfig,
  EditionStatus,
  HierarchyLevel,
  LawAct,
  VerifiedCitationRef,
} from './src/types/legal';
import {
  createUserSession,
  getSessionDetails,
  listUserDevices,
  removeUserDevice,
  revokeAllUserSessions,
  revokeUserSession,
  updateUserAccessState,
} from './server/sessionService';

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Web origins are configured through APP_URL / CORS_ALLOWED_ORIGINS.
// Capacitor and Tauri origins are explicitly allowlisted for native clients.
app.use((req, res, next) => {
  const origin = req.header('Origin');
  if (!origin) {
    if (req.method === 'OPTIONS') return res.sendStatus(403);
    return next();
  }
  const allowedOrigin = resolveAllowedCorsOrigin(origin);
  if (!allowedOrigin) return res.status(403).json({ error: 'Источник запроса не разрешён.' });
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.vary('Origin');
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-MiniPVS-Session');
    res.setHeader('Access-Control-Max-Age', '600');
    return res.status(204).end();
  }
  next();
});
app.use(express.json({ limit: '4mb' }));

const PORT = Number(process.env.PORT) || 3000;
function resolveTargetChamberId(
  access: { chamberId: string; isPrimaryOwner: boolean },
  requested: unknown,
): string {
  const requestedId = typeof requested === 'string' ? requested.trim() : '';
  const target = access.isPrimaryOwner ? (requestedId || access.chamberId) : access.chamberId;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(target)) return '';
  if (!access.isPrimaryOwner && requestedId && requestedId !== target) return '';
  return target;
}

const MAX_QUERY_CHARS = 30_000;
const MAX_IMPORTED_DOCUMENT_CHARS = 100_000;
const MAX_EXTRA_NOTES_CHARS = 30_000;

/**
 * Сколько символов закона подаём в модель.
 * LEGAL_CONTEXT_MAX_CHARS (15 000..400 000) задаёт точное значение;
 * иначе работает LEGAL_READING_MODE: economy (52k) / balanced (110k, по умолчанию) / max (260k).
 */
function getRetrievalMaxChars(): number {
  const parsed = Number(process.env.LEGAL_CONTEXT_MAX_CHARS);
  if (Number.isFinite(parsed) && parsed >= 15_000 && parsed <= 400_000) {
    return Math.floor(parsed);
  }
  return READING_MODE_CHARS[parseReadingMode(process.env.LEGAL_READING_MODE)];
}

function isPlannerEnabled(): boolean {
  return process.env.LEGAL_PLANNER !== '0';
}

async function buildContextWithPlanner(args: {
  chamberActs: LawAct[];
  queryText: string;
  includeArchived: boolean;
  incidentDate?: string;
  maxContextChars: number;
  allowExternal: boolean;
  chamberId: string;
  uid: string;
  userEmail: string;
}): Promise<{ contextResult: ReturnType<typeof buildLegalContext>; plannerHints: PlannerHints | null }> {
  const baseOptions = {
    maxContextChars: args.maxContextChars,
    includeArchived: args.includeArchived,
    incidentDate: args.incidentDate,
  };
  const first = buildLegalContext(args.chamberActs, args.queryText, baseOptions);
  if (first.mode === 'full' || !first.tableOfContentsIncluded || !isPlannerEnabled()) {
    return { contextResult: first, plannerHints: null };
  }
  try {
    const toc = extractTableOfContents(first.contextText);
    if (!toc) return { contextResult: first, plannerHints: null };
    const result = await generateWithRouter({
      prompt: buildPlannerPrompt(toc, args.queryText),
      thinking: 'LOW',
      maxOutputTokens: 4096,
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: PLANNER_RESPONSE_SCHEMA,
      tier: 'check',
      allowExternal: args.allowExternal,
    });
    void writeAuditLogEntry(args.chamberId, {
      uid: args.uid, userEmail: args.userEmail, mode: 'планировщик норм',
      provider: result.meta.provider, providerType: result.meta.providerType, model: result.meta.model,
      fallbackUsed: result.meta.fallbackUsed, externalUsed: result.meta.externalUsed,
      promptTokens: result.usage.promptTokens, cachedTokens: result.usage.cachedTokens,
      candidatesTokens: result.usage.candidatesTokens, totalTokens: result.usage.totalTokens,
    });
    await recordUsageSuccess({
      userEmail: args.userEmail, mode: 'планировщик норм', model: result.meta.model, provider: result.meta.provider,
      promptTokens: result.usage.promptTokens, cachedTokens: result.usage.cachedTokens,
      candidatesTokens: result.usage.candidatesTokens, totalTokens: result.usage.totalTokens,
      hadRateLimit429: Boolean(result.meta.hadRateLimit429),
    });
    const hints = parsePlannerOutput(result.text);
    if (!hints) return { contextResult: first, plannerHints: null };
    const second = buildLegalContext(args.chamberActs, args.queryText, { ...baseOptions, plannerHints: hints });
    return { contextResult: second, plannerHints: hints };
  } catch (err) {
    console.warn('Legal planner skipped:', err instanceof Error ? err.message : String(err));
    return { contextResult: first, plannerHints: null };
  }
}

function isAutoRepairEnabled(): boolean {
  return process.env.LEGAL_AUTO_REPAIR !== '0';
}

app.get('/api/access/status', async (req, res) => {
  const identity = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false, requireSession: false,
  });
  if (!identity.ok) { res.status(identity.status).json({ error: identity.error }); return; }
  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Сервис проверки доступа недоступен.' }); return; }
  try {
    const snap = await db.doc(`accessRequests/${identity.uid}`).get();
    if (!snap.exists) { res.status(404).json({ error: 'Заявка доступа не найдена.' }); return; }
    const data = snap.data() || {};
    let displayName = String(data.displayName || identity.email.split('@')[0] || 'Пользователь');
    const adminAuth = getAdminAuth();
    if (adminAuth) {
      const userRecord = await adminAuth.getUser(identity.uid).catch(() => null);
      if (userRecord?.displayName) displayName = userRecord.displayName;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ access: {
      uid: identity.uid, email: String(data.email || identity.email),
      displayName,
      status: ['pending', 'approved', 'rejected', 'blocked'].includes(String(data.status)) ? data.status : 'pending',
      chamberId: String(data.chamberId || ''), permissions: normalizePermissions(data.permissions),
      reviewedBy: typeof data.reviewedBy === 'string' ? data.reviewedBy : undefined,
      requestedAtMs: timestampToMillis(data.requestedAt), updatedAtMs: timestampToMillis(data.updatedAt),
    } });
  } catch (error) {
    console.error('Access status lookup failed:', error);
    res.status(503).json({ error: 'Не удалось проверить статус доступа.' });
  }
});

app.post('/api/access/bootstrap', async (req, res) => {
  const identity = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false, requireSession: false,
  });
  if (!identity.ok) { res.status(identity.status).json({ error: identity.error }); return; }
  const adminAuth = getAdminAuth();
  const db = getAdminFirestore();
  if (!adminAuth || !db) {
    res.status(503).json({ error: 'Серверная проверка доступа временно недоступна.' });
    return;
  }
  try {
    const uid = identity.uid;
    const email = identity.email.trim().slice(0, 160);
    if (!email) {
      res.status(403).json({ error: 'Требуется подтверждённая учётная запись Google.' }); return;
    }
    const userRecord = await adminAuth.getUser(uid);
    const displayName = String(userRecord.displayName || email.split('@')[0] || 'Пользователь').slice(0, 100);
    const profileRef = db.doc(`users/${uid}/private/profile`);
    const accessRef = db.doc(`accessRequests/${uid}`);
    const [profileSnap, accessSnap] = await Promise.all([profileRef.get(), accessRef.get()]);
    const now = new Date();
    const profile = profileSnap.data() || {};
    await profileRef.set({
      uid, email, displayName,
      createdAt: profile.createdAt || now,
      updatedAt: now,
      ...(typeof profile.activeChamberId === 'string' ? { activeChamberId: profile.activeChamberId } : {}),
    });

    let chamber: { id: string; title: string; serverName: string; ownerId: string; myRole: 'owner' | 'editor' | 'analyst' } | null = null;
    let accessData: Record<string, unknown>;
    if (isPrimaryOwnerIdentity(uid, email)) {
      let chamberId = typeof profile.activeChamberId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(profile.activeChamberId) ? profile.activeChamberId : '';
      let chamberSnap = chamberId ? await db.doc(`chambers/${chamberId}`).get() : null;
      if (chamberSnap?.exists && chamberSnap.data()?.ownerId !== uid) { chamberSnap = null; chamberId = ''; }
      if (!chamberSnap?.exists) {
        const owned = await db.collection('chambers').where('ownerId', '==', uid).limit(5).get();
        if (!owned.empty) {
          chamberSnap = owned.docs[0];
          chamberId = chamberSnap.id;
        }
      }
      if (!chamberSnap?.exists) {
        chamberId = `orlando_${uid.slice(0, 14).replace(/[^a-zA-Z0-9_-]/g, '')}`;
        const newRef = db.doc(`chambers/${chamberId}`);
        const title = 'Верховный суд штата San Andreas';
        const serverName = 'Majestic RP · Orlando';
        await newRef.set({ title, serverName, ownerId: uid, createdAt: now, updatedAt: now });
        await newRef.collection('members').doc(uid).set({
          uid, displayName, role: 'owner', addedBy: uid, createdAt: now,
        });
        chamberSnap = await newRef.get();
      }
      const chamberData = chamberSnap.data() || {};
      chamberId = chamberSnap.id;
      await profileRef.set({ activeChamberId: chamberId, updatedAt: now }, { merge: true });
      const fullPermissions = createFullOwnerPermissions();
      accessData = {
        uid, email, displayName, status: 'approved', chamberId,
        permissions: fullPermissions, reviewedBy: uid,
        requestedAt: accessSnap.exists ? accessSnap.data()?.requestedAt || now : now,
        updatedAt: now,
      };
      await accessRef.set(accessData);
      chamber = {
        id: chamberId, title: String(chamberData.title || 'Верховный суд штата San Andreas'),
        serverName: String(chamberData.serverName || 'Majestic RP · Orlando'),
        ownerId: String(chamberData.ownerId || uid), myRole: 'owner',
      };
    } else {
      const existing = accessSnap.data() || {};
      const status = ['pending', 'approved', 'rejected', 'blocked'].includes(String(existing.status))
        ? existing.status : 'pending';
      accessData = {
        uid, email, displayName, status,
        chamberId: String(existing.chamberId || ''),
        permissions: normalizePermissions(existing.permissions as Record<string, boolean> | undefined),
        ...(typeof existing.reviewedBy === 'string' ? { reviewedBy: existing.reviewedBy } : {}),
        requestedAt: accessSnap.exists ? existing.requestedAt || now : now,
        updatedAt: now,
      };
      if (accessSnap.exists) await accessRef.set(accessData, { merge: true });
      else await accessRef.set(accessData);
      if (status === 'approved' && typeof accessData.chamberId === 'string' && accessData.chamberId) {
        const chamberSnap = await db.doc(`chambers/${accessData.chamberId}`).get();
        if (chamberSnap.exists) {
          const data = chamberSnap.data() || {};
          const permissions = accessData.permissions as Record<string, boolean>;
          chamber = {
            id: accessData.chamberId, title: String(data.title || ''),
            serverName: String(data.serverName || ''), ownerId: String(data.ownerId || ''),
            myRole: permissions.fullOwner ? 'owner' : permissions.editLaws ? 'editor' : 'analyst',
          };
        }
      }
    }
    const toMs = (value: unknown) => timestampToMillis(value);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      access: {
        uid, email, displayName, status: accessData.status,
        chamberId: String(accessData.chamberId || ''),
        permissions: accessData.permissions,
        reviewedBy: accessData.reviewedBy,
        requestedAtMs: toMs(accessData.requestedAt),
        updatedAtMs: toMs(accessData.updatedAt),
      },
      chamber,
    });
  } catch (error) {
    console.error('Access bootstrap failed:', error);
    res.status(503).json({ error: 'Не удалось подготовить доступ к Mini-PVS.' });
  }
});

app.post('/api/auth/windows-session', async (req, res) => {
  const { code, codeVerifier, redirectUri, clientId, clientSecret } = req.body || {};
  const deviceId = req.body?.deviceId;
  if (
    typeof code !== 'string' || code.length < 10 || code.length > 4096
    || typeof codeVerifier !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeVerifier)
    || typeof redirectUri !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(redirectUri)
    || typeof clientId !== 'string' || !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)
    || typeof clientSecret !== 'string' || clientSecret.length < 8 || clientSecret.length > 256
    || typeof deviceId !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(deviceId)
  ) {
    res.status(400).json({ error: 'Переданы некорректные данные авторизации или устройства.' });
    return;
  }
  const adminAuth = getAdminAuth();
  if (!adminAuth) {
    res.status(503).json({ error: 'Серверная авторизация временно недоступна.' });
    return;
  }
  let serverToken = '';
  try {
    const accessToken = await exchangeGoogleOAuthCode({
      code, codeVerifier, redirectUri, clientId, clientSecret,
    });
    const googleIdentity = await verifyGoogleAccessToken(accessToken);
    let userRecord;
    try {
      userRecord = await adminAuth.getUserByEmail(googleIdentity.email);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code !== 'auth/user-not-found') throw error;
      userRecord = await adminAuth.createUser({
        email: googleIdentity.email,
        emailVerified: true,
        displayName: googleIdentity.name || googleIdentity.email.split('@')[0],
      });
    }
    if (userRecord.disabled || userRecord.emailVerified !== true) {
      res.status(403).json({ error: 'Учётная запись отключена или email не подтверждён.' });
      return;
    }
    const authTime = Math.floor(Date.now() / 1000);
    const issued = await createServerAuthSession(userRecord.uid, googleIdentity.email, authTime);
    serverToken = issued.token;
    const deviceSession = await createUserSession(
      userRecord.uid, req.headers['user-agent'] || '', deviceId, authTime,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(201).json({
      token: issued.token,
      expiresAtMs: issued.expiresAtMs,
      sessionId: deviceSession.sessionId,
      user: {
        uid: userRecord.uid,
        email: googleIdentity.email,
        displayName: userRecord.displayName || googleIdentity.name || googleIdentity.email.split('@')[0],
      },
    });
  } catch (error) {
    if (serverToken) await revokeServerAuthSession(serverToken).catch(() => undefined);
    const message = error instanceof Error ? error.message : 'Не удалось завершить серверную авторизацию.';
    console.error('Windows OAuth exchange failed:', message);
    res.status(401).json({ error: message });
  }
});

let latestDesktopReleaseCache: { expiresAt: number; payload: { version: string; tagName: string; releaseUrl: string } } | null = null;

app.get('/api/desktop/latest-release', async (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  if (latestDesktopReleaseCache && latestDesktopReleaseCache.expiresAt > Date.now()) {
    res.json(latestDesktopReleaseCache.payload);
    return;
  }

  try {
    const response = await fetch(
      'https://api.github.com/repos/ZubMudrosti-ferz24/Mini-PVS/releases/latest',
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'Mini-PVS-Desktop-Update-Check',
        },
        signal: AbortSignal.timeout(10_000),
      },
    );

    let tagName = '';
    let releaseUrl = '';
    let release: { tag_name?: unknown; html_url?: unknown; draft?: unknown; prerelease?: unknown } | null = null;

    if (response.status === 404) {
      res.status(404).json({ error: 'Опубликованных релизов Mini-PVS пока нет.' });
      return;
    }

    if (response.status === 403) {
      // Render's shared outbound IP can hit GitHub's unauthenticated API rate limit.
      // The public /releases/latest page redirects directly to the current stable tag
      // and does not consume the GitHub REST API rate limit.
      const pageResponse = await fetch(
        'https://github.com/ZubMudrosti-ferz24/Mini-PVS/releases/latest',
        {
          headers: { 'User-Agent': 'Mini-PVS-Desktop-Update-Check' },
          redirect: 'follow',
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (pageResponse.status === 404) {
        res.status(404).json({ error: 'Опубликованных релизов Mini-PVS пока нет.' });
        return;
      }
      if (!pageResponse.ok) {
        throw new Error(`GitHub Releases page returned HTTP ${pageResponse.status}`);
      }
      const match = pageResponse.url.match(/\/releases\/tag\/([^/?#]+)$/);
      if (!match) {
        // GitHub may leave /releases/latest unchanged or normalize it to /releases
        // when the repository has no published stable release.
        const finalUrl = new URL(pageResponse.url);
        const isRepositoryReleasesPage =
          finalUrl.hostname === 'github.com'
          && /^\/ZubMudrosti-ferz24\/Mini-PVS\/releases(?:\/latest)?\/?$/i.test(finalUrl.pathname);
        if (isRepositoryReleasesPage) {
          res.status(404).json({ error: 'Опубликованных стабильных релизов Mini-PVS пока нет.' });
          return;
        }
        throw new Error(`GitHub Releases fallback ended at an unexpected URL: ${finalUrl.pathname}`);
      }
      tagName = decodeURIComponent(match[1]);
      releaseUrl = pageResponse.url;
    } else {
      if (!response.ok) {
        throw new Error(`GitHub Releases API returned HTTP ${response.status}`);
      }
      release = await response.json() as {
        tag_name?: unknown;
        html_url?: unknown;
        draft?: unknown;
        prerelease?: unknown;
      };
      if (release.draft === true || release.prerelease === true) {
        res.status(404).json({ error: 'Опубликованных стабильных релизов Mini-PVS пока нет.' });
        return;
      }
      tagName = typeof release.tag_name === 'string' ? release.tag_name.trim() : '';
      releaseUrl = typeof release.html_url === 'string' ? release.html_url : '';
    }

    const version = tagName.replace(/^v/i, '');

    if (
      release?.draft === true
      || release?.prerelease === true
      || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
      || !releaseUrl.startsWith('https://github.com/ZubMudrosti-ferz24/Mini-PVS/releases/')
    ) {
      res.status(502).json({ error: 'Последний релиз имеет некорректные метаданные.' });
      return;
    }

    const payload = { version, tagName, releaseUrl };
    latestDesktopReleaseCache = { payload, expiresAt: Date.now() + 5 * 60_000 };
    res.json(payload);
  } catch (error) {
    console.error('Desktop release check failed:', error);
    res.status(503).json({ error: 'Не удалось получить сведения о последней версии.' });
  }
});

app.get('/api/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true });
});

app.post('/api/auth/session', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, { requireAnalyzePermission: false, requireSession: false });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  try {
    const result = await createUserSession(access.uid, req.headers['user-agent'] || '', req.body?.deviceId, access.authTime);
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Не удалось создать сессию.' });
  }
});

app.get('/api/access-request/me', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false, sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Сервис проверки доступа временно недоступен.' }); return; }
  try {
    const snap = await db.doc(`accessRequests/${access.uid}`).get();
    if (!snap.exists) { res.status(404).json({ error: 'Заявка доступа не найдена.' }); return; }
    const d = snap.data() || {};
    const status = ['pending', 'approved', 'rejected', 'blocked'].includes(String(d.status))
      ? d.status : 'pending';
    const requestedAt = timestampToMillis(d.requestedAt);
    const updatedAt = timestampToMillis(d.updatedAt);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ access: {
      uid: access.uid, email: String(d.email || access.email),
      displayName: String(d.displayName || 'Пользователь'), status,
      chamberId: String(d.chamberId || ''), permissions: d.permissions || {},
      reviewedBy: typeof d.reviewedBy === 'string' ? d.reviewedBy : undefined,
      requestedAtMs: requestedAt, updatedAtMs: updatedAt,
    } });
  } catch (error) {
    console.error('Failed to load own access request:', error);
    res.status(503).json({ error: 'Не удалось проверить статус доступа.' });
  }
});

app.get('/api/access-requests', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false,
    sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Сервис управления доступом временно недоступен.' }); return; }
  try {
    const actorSnap = await db.doc(`accessRequests/${access.uid}`).get();
    const actorData = actorSnap.data() || {};
    const actorPermissions = actorData.permissions || {};
    const isManager = access.isPrimaryOwner || (
      actorData.status === 'approved'
      && (actorPermissions.fullOwner === true || actorPermissions.manageAccess === true)
    );
    if (!isManager) { res.status(403).json({ error: 'Недостаточно прав для управления доступом.' }); return; }

    const collection = db.collection('accessRequests');
    let docs;
    if (access.isPrimaryOwner) {
      const snap = await collection.limit(100).get();
      docs = snap.docs;
    } else {
      const chamberId = typeof actorData.chamberId === 'string' ? actorData.chamberId : '';
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(chamberId)) {
        res.status(403).json({ error: 'Для управления доступом не назначена палата.' }); return;
      }
      const [pending, chamber] = await Promise.all([
        collection.where('status', '==', 'pending').where('chamberId', '==', '').limit(100).get(),
        collection.where('chamberId', '==', chamberId).limit(100).get(),
      ]);
      docs = [...pending.docs, ...chamber.docs];
    }

    const requests = docs.map((item) => {
      const d = item.data();
      const toMs = (value: unknown) => value && typeof (value as { toMillis?: unknown }).toMillis === 'function'
        ? (value as { toMillis: () => number }).toMillis()
        : typeof value === 'number' ? value : 0;
      return {
        uid: item.id,
        email: String(d.email || ''),
        displayName: String(d.displayName || ''),
        status: d.status,
        chamberId: String(d.chamberId || ''),
        permissions: d.permissions || {},
        reviewedBy: typeof d.reviewedBy === 'string' ? d.reviewedBy : undefined,
        requestedAtMs: toMs(d.requestedAt),
        updatedAtMs: toMs(d.updatedAt),
      };
    });
    requests.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ requests });
  } catch (error) {
    console.error('Failed to load access requests:', error);
    res.status(503).json({ error: 'Не удалось загрузить заявки на доступ.' });
  }
});

app.put('/api/access-requests/:uid', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false,
    sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const targetUid = String(req.params.uid || '');
  const { status, chamberId: requestedChamberId = '', permissions: rawPermissions } = req.body || {};
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(targetUid)
    || !['approved', 'rejected', 'blocked'].includes(status)
    || !rawPermissions || typeof rawPermissions !== 'object' || Array.isArray(rawPermissions)) {
    res.status(400).json({ error: 'Некорректные данные управления доступом.' }); return;
  }

  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Сервис управления доступом временно недоступен.' }); return; }
  try {
    const [actorSnap, targetSnap] = await Promise.all([
      db.doc(`accessRequests/${access.uid}`).get(),
      db.doc(`accessRequests/${targetUid}`).get(),
    ]);
    if (!targetSnap.exists) { res.status(404).json({ error: 'Заявка пользователя не найдена.' }); return; }
    const actor = actorSnap.data() || {};
    const target = targetSnap.data() || {};
    const actorPermissions = actor.permissions || {};
    const actorFullOwner = access.isPrimaryOwner || actorPermissions.fullOwner === true;
    const actorChamberId = typeof actor.chamberId === 'string' ? actor.chamberId : '';
    const isManager = access.isPrimaryOwner || (
      actor.status === 'approved'
      && (actorPermissions.fullOwner === true || actorPermissions.manageAccess === true)
    );
    if (!isManager) { res.status(403).json({ error: 'Недостаточно прав для управления доступом.' }); return; }
    if (isPrimaryOwnerIdentity(targetUid, target.email) || (target.permissions?.fullOwner === true && !actorFullOwner)) {
      res.status(403).json({ error: 'Нельзя изменять учётную запись владельца.' }); return;
    }
    if (!access.isPrimaryOwner && (target.chamberId || '') !== '' && target.chamberId !== actorChamberId) {
      res.status(403).json({ error: 'Нельзя управлять пользователем другой палаты.' }); return;
    }
    const effectiveChamberId = access.isPrimaryOwner ? String(requestedChamberId || target.chamberId || '') : actorChamberId;
    if (status === 'approved' && !/^[a-zA-Z0-9_-]{1,128}$/.test(effectiveChamberId)) {
      res.status(400).json({ error: 'Не выбрана корректная палата.' }); return;
    }
    const permissions = Object.fromEntries(ACCESS_PERMISSION_KEYS.map((key) => [key, rawPermissions[key] === true])) as Record<string, boolean>;
    if (!actorFullOwner && permissions.fullOwner) {
      res.status(403).json({ error: 'Только владелец палаты может назначать полный доступ.' }); return;
    }
    if (!canGrantAccessPermissions(actorPermissions, permissions, actorFullOwner)) {
      res.status(403).json({ error: 'Нельзя назначить разрешения, которыми вы сами не обладаете.' }); return;
    }
    if (status === 'rejected') {
      for (const key of ACCESS_PERMISSION_KEYS) permissions[key] = false;
    }
    await updateUserAccessState(targetUid, {
      status,
      chamberId: status === 'approved' ? effectiveChamberId : (typeof target.chamberId === 'string' ? target.chamberId : ''),
      permissions,
      reviewedBy: access.uid,
    });
    res.json({ ok: true });
  } catch (error) {
    console.error('Failed to update user access:', error);
    res.status(503).json({ error: 'Не удалось обновить доступ. Повторите попытку позже.' });
  }
});

app.delete('/api/access-requests/:uid', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false,
    sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const targetUid = String(req.params.uid || '');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(targetUid) || targetUid === access.uid) {
    res.status(400).json({ error: 'Некорректная цель удаления.' }); return;
  }
  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Сервис управления доступом временно недоступен.' }); return; }
  try {
    const [actorSnap, targetSnap] = await Promise.all([
      db.doc(`accessRequests/${access.uid}`).get(),
      db.doc(`accessRequests/${targetUid}`).get(),
    ]);
    if (!targetSnap.exists) { res.status(404).json({ error: 'Заявка пользователя не найдена.' }); return; }
    const actor = actorSnap.data() || {};
    const target = targetSnap.data() || {};
    const actorPermissions = actor.permissions || {};
    const actorFullOwner = access.isPrimaryOwner || actorPermissions.fullOwner === true;
    const actorChamberId = typeof actor.chamberId === 'string' ? actor.chamberId : '';
    const isManager = access.isPrimaryOwner || (
      actor.status === 'approved'
      && (actorPermissions.fullOwner === true || actorPermissions.manageAccess === true)
    );
    if (!isManager || isPrimaryOwnerIdentity(targetUid, target.email)
      || (target.permissions?.fullOwner === true && !actorFullOwner)
      || (!access.isPrimaryOwner && target.chamberId && target.chamberId !== actorChamberId)) {
      res.status(403).json({ error: 'Недостаточно прав для удаления этой заявки.' }); return;
    }
    const revokedPermissions = Object.fromEntries(
      ['fullOwner', 'analyze', 'viewLaws', 'editLaws', 'viewArchive', 'editArchive', 'viewCharter', 'editCharter', 'manageAccess']
        .map((key) => [key, false]),
    );
    await updateUserAccessState(targetUid, {
      status: 'rejected',
      chamberId: typeof target.chamberId === 'string' ? target.chamberId : actorChamberId,
      permissions: revokedPermissions,
      reviewedBy: access.uid,
    });
    await db.doc(`accessRequests/${targetUid}`).delete();
    res.json({ ok: true });
  } catch (error) {
    console.error('Failed to delete access request:', error);
    res.status(503).json({ error: 'Не удалось удалить заявку.' });
  }
});

app.get('/api/auth/session', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, { requireAnalyzePermission: false , sessionId: req.get('X-MiniPVS-Session')});
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const session = await getSessionDetails(access.uid, req.get('X-MiniPVS-Session'));
  if (!session || session.status !== 'active') {
    res.status(401).json({ error: 'Сессия устройства не найдена или завершена.' });
    return;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ ok: true, session });
});
app.get('/api/auth/devices', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, { requireAnalyzePermission: false , sessionId: req.get('X-MiniPVS-Session')});
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ devices: await listUserDevices(access.uid) });
  } catch { res.status(503).json({ error: 'Не удалось загрузить список устройств.' }); }
});

app.delete('/api/auth/devices/:deviceId', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, { requireAnalyzePermission: false , sessionId: req.get('X-MiniPVS-Session')});
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  try { await removeUserDevice(access.uid, req.params.deviceId); res.json({ ok: true }); }
  catch (err) { res.status(400).json({ error: err instanceof Error ? err.message : 'Не удалось удалить устройство.' }); }
});

app.post('/api/auth/logout', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, { requireAnalyzePermission: false , sessionId: req.get('X-MiniPVS-Session')});
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  try {
    await revokeUserSession(access.uid, req.get('X-MiniPVS-Session'));
    const bearer = extractBearerToken(req.headers.authorization);
    if (bearer?.startsWith('mpvs_')) await revokeServerAuthSession(bearer);
    res.json({ ok: true });
  } catch (err) { res.status(400).json({ error: err instanceof Error ? err.message : 'Не удалось завершить сессию.' }); }
});

app.post('/api/auth/logout-all', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, { requireAnalyzePermission: false , sessionId: req.get('X-MiniPVS-Session')});
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  try {
    await revokeAllUserSessions(access.uid);
    await revokeAllServerAuthSessions(access.uid);
    res.json({ ok: true });
  } catch (err) { res.status(503).json({ error: err instanceof Error ? err.message : 'Не удалось завершить все сессии.' }); }
});

app.get('/api/usage', async (req, res) => {
  const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false,
    sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }

  const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
  const rawPromptChars = Number(req.query.promptChars);
  const promptChars =
    Number.isFinite(rawPromptChars) && rawPromptChars >= 0
      ? Math.min(200_000, Math.floor(rawPromptChars))
      : 0;
  const rawMode = typeof req.query.mode === 'string' ? req.query.mode : 'analysis';
  const mode: AnalysisMode =
    rawMode === 'document' || rawMode === 'consultation' ? rawMode : 'analysis';

  const summary = await getDailyUsageSummary({
    isOwner,
    promptChars,
    mode,
    retrievalBudgetChars: getRetrievalMaxChars(),
  });
  res.json(summary);
});

async function checkGlobalDailyBudgetGate(
  isOwner: boolean,
): Promise<{ allowed: true } | { allowed: false; error: string }> {
  if (isOwner) return { allowed: true };
  const summary = await getDailyUsageSummary({ isOwner: false });
  if (summary.percent >= 100) {
    return {
      allowed: false,
      error:
        'Достигнут общий дневной ориентир лимита (100%). Запросы временно ограничены до сброса по Тихоокеанскому времени (America/Los_Angeles) или подтверждения владельца.',
    };
  }
  return { allowed: true };
}

app.get('/api/llm/slots', async (req, res) => {
  const accessCheck = await verifyOwnerAccess(req.headers.authorization, undefined, { sessionId: req.get('X-MiniPVS-Session') });
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }
  res.json(getPublicLlmOverview());
});

app.post('/api/llm/test-slot', async (req, res) => {
  const accessCheck = await verifyOwnerAccess(req.headers.authorization, undefined, { sessionId: req.get('X-MiniPVS-Session') });
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }

  const slotNumber = Number((req.body as { slot?: unknown })?.slot);
  if (slotNumber !== 1 && slotNumber !== 2 && slotNumber !== 3) {
    res.status(400).json({ error: 'Укажите номер слота: 1, 2 или 3.' });
    return;
  }

  const cfg = loadLlmConfig();
  const targetSlot = cfg.externalSlots.find((s) => s.slot === slotNumber);
  if (!targetSlot) {
    res.status(404).json({ error: 'Слот не найден.' });
    return;
  }

  const result = await testExternalSlotConnection(targetSlot);
  res.json(result);
});

async function loadAuthoritativeChamberCharter(chamberId: string): Promise<CharterConfig | null> {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(chamberId)) {
    throw new Error('Некорректный идентификатор палаты.');
  }
  const db = getAdminFirestore();
  if (!db) throw new Error('Серверное хранилище регламентов не настроено.');
  const snap = await db.doc(`chambers/${chamberId}/settings/charter`).get();
  if (!snap.exists) return null;
  const data = snap.data() || {};
  if ((data.mode !== 'custom_replace' && data.mode !== 'custom_append') || typeof data.content !== 'string') return null;
  return {
    mode: data.mode,
    title: String(data.title || 'Пользовательский регламент').slice(0, 160),
    content: data.content.slice(0, 80_000),
    updatedAtMs: typeof data.updatedAtMs === 'number' ? data.updatedAtMs : 0,
  };
}

async function resolveChamberActsForRequest(
  chamberId: string,
  idToken: string,
): Promise<LawAct[]> {
  // The legal corpus is authoritative server-side data. Client-supplied acts are never trusted.
  return getChamberActsCached(chamberId, idToken);
}

async function getSessionChamberPermissions(uid: string): Promise<Record<string, unknown> | null> {
  const db = getAdminFirestore();
  if (!db) return null;
  const snap = await db.doc(`accessRequests/${uid}`).get();
  if (!snap.exists || snap.data()?.status !== 'approved') return null;
  return snap.data() as Record<string, unknown>;
}

function sessionCanAccessChamber(
  access: { uid: string; chamberId: string; isPrimaryOwner: boolean },
  requestedChamberId: unknown,
  permission: string,
  permissions: Record<string, unknown> | null,
): string | null {
  const chamberId = typeof requestedChamberId === 'string' ? requestedChamberId : '';
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(chamberId)) return null;
  if (!access.isPrimaryOwner && chamberId !== access.chamberId) return null;
  const granted = permissions?.permissions && typeof permissions.permissions === 'object'
    ? permissions.permissions as Record<string, unknown>
    : {};
  if (!access.isPrimaryOwner && granted[permission] !== true
    && granted.fullOwner !== true) return null;
  return chamberId;
}

function timestampToMillis(value: unknown): number {
  if (value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis();
  }
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  return 0;
}

app.get('/api/chambers/:chamberId/cases', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false, sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Серверное хранилище архива недоступно.' }); return; }
  try {
    const permissions = await getSessionChamberPermissions(access.uid);
    const chamberId = sessionCanAccessChamber(access, req.params.chamberId, 'viewArchive', permissions);
    if (!chamberId) { res.status(403).json({ error: 'Нет доступа к архиву этой палаты.' }); return; }
    const snap = await db.collection('chambers').doc(chamberId).collection('cases')
      .orderBy('updatedAt', 'desc').limit(50).get();
    const cases = snap.docs.map((item) => {
      const d = item.data();
      return {
        id: item.id, chamberId,
        title: String(d.title || ''), mode: d.mode,
        documentType: String(d.documentType || ''),
        inputFacts: String(d.inputFacts || ''), incidentDate: String(d.incidentDate || '') || undefined,
        outputMarkdown: String(d.outputMarkdown || ''),
        citedActs: Array.isArray(d.citedActs) ? d.citedActs.map(String) : [],
        authorId: String(d.authorId || ''), authorName: String(d.authorName || ''),
        createdAtMs: timestampToMillis(d.createdAt), updatedAtMs: timestampToMillis(d.updatedAt),
      };
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ cases });
  } catch (error) {
    console.error('Failed to load archive cases:', error);
    res.status(503).json({ error: 'Не удалось загрузить архив.' });
  }
});

app.post('/api/chambers/:chamberId/cases', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false, sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Серверное хранилище архива недоступно.' }); return; }
  const body = req.body || {};
  const caseId = typeof body.id === 'string' && body.id ? body.id : `case_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(caseId)
    || typeof body.title !== 'string' || body.title.length > 200
    || typeof body.inputFacts !== 'string' || body.inputFacts.length > 40000
    || (body.incidentDate !== undefined && body.incidentDate !== '' && !isValidIsoLegalDate(body.incidentDate))
    || typeof body.outputMarkdown !== 'string' || body.outputMarkdown.length > 120000
    || typeof body.documentType !== 'string' || body.documentType.length > 80
    || !['analysis', 'document', 'consultation'].includes(String(body.mode || 'analysis'))) {
    res.status(400).json({ error: 'Некорректные данные архивной записи.' }); return;
  }
  try {
    const permissions = await getSessionChamberPermissions(access.uid);
    const chamberId = sessionCanAccessChamber(access, req.params.chamberId, 'editArchive', permissions);
    if (!chamberId) { res.status(403).json({ error: 'Нет прав на изменение архива этой палаты.' }); return; }
    const ref = db.collection('chambers').doc(chamberId).collection('cases').doc(caseId);
    const existing = await ref.get();
    if (body.id && !existing.exists) { res.status(404).json({ error: 'Архивная запись не найдена.' }); return; }
    const previous = existing.data() || {};
    const now = new Date();
    const safeCited = Array.isArray(body.citedActs)
      ? body.citedActs.slice(0, 30).map((value: unknown) => String(value).slice(0, 200)) : [];
    const actor = permissions || {};
    const record = {
      chamberId, title: body.title.slice(0, 200), mode: String(body.mode || 'analysis'),
      documentType: body.documentType.slice(0, 80),
      inputFacts: body.inputFacts, incidentDate: body.incidentDate || null,
      outputMarkdown: body.outputMarkdown, citedActs: safeCited,
      authorId: existing.exists ? String(previous.authorId || access.uid) : access.uid,
      authorName: existing.exists ? String(previous.authorName || actor.displayName || access.email).slice(0, 100)
        : String(actor.displayName || access.email).slice(0, 100),
      createdAt: existing.exists ? previous.createdAt : now, updatedAt: now,
    };
    await ref.set(record);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      case: {
        id: caseId, chamberId, title: record.title, mode: record.mode,
        documentType: record.documentType, inputFacts: record.inputFacts,
        incidentDate: body.incidentDate || undefined,
        outputMarkdown: record.outputMarkdown, citedActs: record.citedActs,
        authorId: record.authorId, authorName: record.authorName,
        createdAtMs: timestampToMillis(record.createdAt), updatedAtMs: now.getTime(),
      },
    });
  } catch (error) {
    console.error('Failed to save archive case:', error);
    res.status(503).json({ error: 'Не удалось сохранить архивную запись.' });
  }
});

app.delete('/api/chambers/:chamberId/cases/:caseId', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false, sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Серверное хранилище архива недоступно.' }); return; }
  try {
    const permissions = await getSessionChamberPermissions(access.uid);
    const chamberId = sessionCanAccessChamber(access, req.params.chamberId, 'editArchive', permissions);
    if (!chamberId || !/^[a-zA-Z0-9_-]{1,128}$/.test(req.params.caseId)) {
      res.status(403).json({ error: 'Нет прав на удаление этой записи.' }); return;
    }
    await db.collection('chambers').doc(chamberId).collection('cases').doc(req.params.caseId).delete();
    res.json({ ok: true });
  } catch (error) {
    console.error('Failed to delete archive case:', error);
    res.status(503).json({ error: 'Не удалось удалить архивную запись.' });
  }
});

app.get('/api/chambers/:chamberId/summary', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false, sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Серверное хранилище палаты недоступно.' }); return; }
  const chamberId = req.params.chamberId;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(chamberId)
    || (!access.isPrimaryOwner && chamberId !== access.chamberId)) {
    res.status(403).json({ error: 'Нет доступа к этой палате.' }); return;
  }
  try {
    const permissions = await getSessionChamberPermissions(access.uid);
    if (!access.isPrimaryOwner && !permissions) {
      res.status(403).json({ error: 'Доступ к палате не подтверждён.' }); return;
    }
    const snap = await db.doc(`chambers/${chamberId}`).get();
    if (!snap.exists) { res.status(404).json({ error: 'Палата не найдена.' }); return; }
    const data = snap.data() || {};
    const granted = permissions?.permissions && typeof permissions.permissions === 'object'
      ? permissions.permissions as Record<string, unknown> : {};
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ chamber: {
      id: chamberId, title: String(data.title || ''), serverName: String(data.serverName || ''),
      ownerId: String(data.ownerId || ''),
      myRole: access.isPrimaryOwner || granted.fullOwner === true ? 'owner'
        : granted.editLaws === true ? 'editor' : 'analyst',
    } });
  } catch (error) {
    console.error('Failed to load chamber summary:', error);
    res.status(503).json({ error: 'Не удалось загрузить палату.' });
  }
});

app.get('/api/chambers/:chamberId/settings/:settingId', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false, sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Серверные настройки палаты недоступны.' }); return; }
  const settingId = req.params.settingId;
  const permission = settingId === 'charter' ? 'viewCharter' : settingId === 'llm' ? 'fullOwner' : '';
  if (!permission) { res.status(404).json({ error: 'Настройка не найдена.' }); return; }
  try {
    const permissions = await getSessionChamberPermissions(access.uid);
    const chamberId = sessionCanAccessChamber(access, req.params.chamberId, permission, permissions);
    if (!chamberId) { res.status(403).json({ error: 'Нет доступа к настройкам этой палаты.' }); return; }
    const snap = await db.doc(`chambers/${chamberId}/settings/${settingId}`).get();
    const data = snap.data() || {};
    res.setHeader('Cache-Control', 'private, no-store');
    if (settingId === 'charter') {
      res.json({ charter: snap.exists ? {
        mode: ['custom_replace', 'custom_append'].includes(String(data.mode)) ? data.mode : 'default',
        title: String(data.title || 'Пользовательский регламент'),
        content: String(data.content || '').slice(0, 80_000),
        updatedAtMs: timestampToMillis(data.updatedAt),
      } : null });
    } else {
      res.json({ settings: {
        allowExternalAi: snap.exists && data.allowExternalAi === true,
        updatedAtMs: timestampToMillis(data.updatedAt),
      } });
    }
  } catch (error) {
    console.error('Failed to load chamber settings:', error);
    res.status(503).json({ error: 'Не удалось загрузить настройки палаты.' });
  }
});

app.put('/api/chambers/:chamberId/settings/:settingId', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false, sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Серверные настройки палаты недоступны.' }); return; }
  const settingId = req.params.settingId;
  const permission = settingId === 'charter' ? 'editCharter' : settingId === 'llm' ? 'fullOwner' : '';
  if (!permission) { res.status(404).json({ error: 'Настройка не найдена.' }); return; }
  try {
    const permissions = await getSessionChamberPermissions(access.uid);
    const chamberId = sessionCanAccessChamber(access, req.params.chamberId, permission, permissions);
    if (!chamberId) { res.status(403).json({ error: 'Нет прав на изменение настроек этой палаты.' }); return; }
    const ref = db.doc(`chambers/${chamberId}/settings/${settingId}`);
    const existing = await ref.get();
    const previous = existing.data() || {};
    const now = new Date();
    if (settingId === 'charter') {
      const body = req.body || {};
      if (!['default', 'custom_replace', 'custom_append'].includes(body.mode)
        || typeof body.content !== 'string' || body.content.length > 80_000
        || typeof body.title !== 'string' || body.title.length > 160) {
        res.status(400).json({ error: 'Некорректные данные регламента.' }); return;
      }
      const charter = {
        chamberId, mode: body.mode, title: body.title.trim() || 'Пользовательский регламент',
        content: body.content, authorId: access.uid,
        createdAt: existing.exists ? previous.createdAt : now, updatedAt: now,
      };
      await ref.set(charter);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ charter: { mode: charter.mode, title: charter.title, content: charter.content, updatedAtMs: now.getTime() } });
      return;
    }
    if (typeof req.body?.allowExternalAi !== 'boolean') {
      res.status(400).json({ error: 'Некорректное значение настройки ИИ.' }); return;
    }
    const settings = {
      chamberId, allowExternalAi: req.body.allowExternalAi, authorId: access.uid,
      createdAt: existing.exists ? previous.createdAt : now, updatedAt: now,
    };
    await ref.set(settings);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ settings: { allowExternalAi: settings.allowExternalAi, updatedAtMs: now.getTime() } });
  } catch (error) {
    console.error('Failed to update chamber settings:', error);
    res.status(503).json({ error: 'Не удалось сохранить настройки палаты.' });
  }
});

app.post('/api/chambers/:chamberId/acts', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false, sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Серверное хранилище НПА недоступно.' }); return; }
  const body = req.body || {};
  const actId = typeof body.id === 'string' && body.id
    ? body.id : `act_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const fullText = typeof body.fullText === 'string' ? body.fullText.trim() : '';
  const hierarchyLevel = Number(body.hierarchyLevel);
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(actId)
    || typeof body.title !== 'string' || !body.title.trim() || body.title.length > 200
    || typeof body.shortCode !== 'string' || body.shortCode.length > 40
    || typeof body.editionDate !== 'string' || body.editionDate.length > 60
    || (body.effectiveFrom !== undefined && body.effectiveFrom !== '' && !isValidIsoLegalDate(body.effectiveFrom))
    || (body.effectiveTo !== undefined && body.effectiveTo !== '' && !isValidIsoLegalDate(body.effectiveTo))
    || (Boolean(body.effectiveTo) && !body.effectiveFrom)
    || (body.effectiveSource !== undefined && (typeof body.effectiveSource !== 'string' || body.effectiveSource.length > 500))
    || (Boolean(body.effectiveFrom) && (typeof body.effectiveSource !== 'string' || body.effectiveSource.trim().length < 5))
    || (Boolean(body.effectiveFrom && body.effectiveTo) && String(body.effectiveTo) < String(body.effectiveFrom))
    || !Number.isInteger(hierarchyLevel) || hierarchyLevel < 1 || hierarchyLevel > 8
    || !['active', 'archived', 'unverified'].includes(body.editionStatus)
    || !fullText || fullText.length > 3_000_000) {
    res.status(400).json({ error: 'Некорректные данные нормативного акта.' }); return;
  }
  try {
    const permissions = await getSessionChamberPermissions(access.uid);
    const chamberId = sessionCanAccessChamber(access, req.params.chamberId, 'editLaws', permissions);
    if (!chamberId || (!access.isPrimaryOwner && permissions?.permissions
      && (permissions.permissions as Record<string, unknown>).editLaws !== true
      && (permissions.permissions as Record<string, unknown>).fullOwner !== true)) {
      res.status(403).json({ error: 'Нет прав на изменение законодательной базы этой палаты.' }); return;
    }
    const ref = db.collection('chambers').doc(chamberId).collection('acts').doc(actId);
    const existing = await ref.get();
    if (body.id && !existing.exists) { res.status(404).json({ error: 'Нормативный акт не найден.' }); return; }
    const previous = existing.data() || {};
    const articles = parseLegislationText(fullText);
    const chunks = chunkTextForFirestore(fullText, 300000);
    if (!chunks.length || chunks.length > 400) {
      res.status(413).json({ error: 'Документ превышает допустимый размер.' }); return;
    }
    const now = new Date();
    const metadata = {
      chamberId,
      title: body.title.trim().slice(0, 200),
      shortCode: body.shortCode.trim().slice(0, 40),
      hierarchyLevel,
      editionDate: (body.editionDate.trim() || 'Не указана').slice(0, 60),
      effectiveFrom: body.effectiveFrom || null,
      effectiveTo: body.effectiveTo || null,
      effectiveSource: body.effectiveSource || null,
      editionStatus: body.editionStatus,
      articleCount: articles.length,
      charCount: fullText.length,
      chunkCount: chunks.length,
      authorId: existing.exists ? String(previous.authorId || access.uid) : access.uid,
      createdAt: existing.exists ? previous.createdAt : now,
      updatedAt: now,
    };
    const oldChunks = existing.exists
      ? await ref.collection('chunks').get()
      : null;
    if (oldChunks && !oldChunks.empty) {
      for (let offset = 0; offset < oldChunks.docs.length; offset += 400) {
        const batch = db.batch();
        oldChunks.docs.slice(offset, offset + 400).forEach((item) => batch.delete(item.ref));
        await batch.commit();
      }
    }
    await ref.set(metadata);
    for (let offset = 0; offset < chunks.length; offset += 400) {
      const batch = db.batch();
      chunks.slice(offset, offset + 400).forEach((content, index) => {
        const chunkIndex = offset + index;
        batch.set(ref.collection('chunks').doc(`chunk_${chunkIndex}`), {
          chamberId, actId, chunkIndex, content, authorId: access.uid, createdAt: now,
        });
      });
      await batch.commit();
    }
    invalidateChamberActsCache(chamberId);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ act: {
      id: actId, ...metadata,
      effectiveFrom: body.effectiveFrom || undefined,
      effectiveTo: body.effectiveTo || undefined,
      effectiveSource: body.effectiveSource || undefined,
      fullText, articles,
      createdAtMs: timestampToMillis(metadata.createdAt), updatedAtMs: now.getTime(),
    } });
  } catch (error) {
    console.error('Failed to save chamber act:', error);
    res.status(503).json({ error: 'Не удалось сохранить нормативный акт.' });
  }
});

app.delete('/api/chambers/:chamberId/acts/:actId', async (req, res) => {
  const access = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false, sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const db = getAdminFirestore();
  if (!db) { res.status(503).json({ error: 'Серверное хранилище НПА недоступно.' }); return; }
  try {
    const permissions = await getSessionChamberPermissions(access.uid);
    const chamberId = sessionCanAccessChamber(access, req.params.chamberId, 'editLaws', permissions);
    if (!chamberId || (!access.isPrimaryOwner && permissions?.permissions
      && (permissions.permissions as Record<string, unknown>).editLaws !== true
      && (permissions.permissions as Record<string, unknown>).fullOwner !== true)
      || !/^[a-zA-Z0-9_-]{1,128}$/.test(req.params.actId)) {
      res.status(403).json({ error: 'Нет прав на удаление нормативного акта.' }); return;
    }
    const ref = db.collection('chambers').doc(chamberId).collection('acts').doc(req.params.actId);
    const chunks = await ref.collection('chunks').get();
    for (let offset = 0; offset < chunks.docs.length; offset += 400) {
      const batch = db.batch();
      chunks.docs.slice(offset, offset + 400).forEach((item) => batch.delete(item.ref));
      await batch.commit();
    }
    await ref.delete();
    invalidateChamberActsCache(chamberId);
    res.json({ ok: true });
  } catch (error) {
    console.error('Failed to delete chamber act:', error);
    res.status(503).json({ error: 'Не удалось удалить нормативный акт.' });
  }
});

app.get('/api/chambers/acts', async (req, res) => {
  const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false,
    sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }
  if (!accessCheck.canReadLaws) {
    res.status(403).json({ error: 'Недостаточно прав для просмотра законодательной базы.' });
    return;
  }

  const requestedChamberId = typeof req.query.chamberId === 'string' ? req.query.chamberId : '';
  const effectiveChamberId = resolveTargetChamberId(accessCheck, requestedChamberId);
  if (
    !effectiveChamberId ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(effectiveChamberId) ||
    (accessCheck.chamberId && requestedChamberId && requestedChamberId !== accessCheck.chamberId)
  ) {
    res.status(403).json({ error: 'Нет доступа к законодательной базе этой палаты.' });
    return;
  }

  try {
    // Reuse the same server-side cache as AI analysis instead of making every browser
    // download every act and chunk directly from Firestore on each new session.
    const acts = await getChamberActsCached(effectiveChamberId, accessCheck.idToken);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ acts });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof FirestorePermissionError) {
      console.warn('Server-side chamber acts read denied (403):', message);
      res.status(403).json({ error: message, code: 'FIRESTORE_REST_DENIED' });
      return;
    }
    console.error('Failed to load chamber acts:', message);
    res.status(503).json({ error: 'Не удалось загрузить законодательную базу. Повторите попытку позже.' });
  }
});

app.post('/api/chambers/invalidate-cache', async (req, res) => {
  const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, {
    requireAnalyzePermission: false,
    sessionId: req.get('X-MiniPVS-Session'),
  });
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }

  const requestedChamberId = typeof req.body?.chamberId === 'string' ? req.body.chamberId : '';
  const targetChamberId = accessCheck.isPrimaryOwner ? requestedChamberId : accessCheck.chamberId;
  if (!targetChamberId || !/^[a-zA-Z0-9_-]{1,128}$/.test(targetChamberId)) {
    res.status(400).json({ error: 'Некорректный идентификатор палаты.' });
    return;
  }
  if (!accessCheck.isPrimaryOwner && requestedChamberId && requestedChamberId !== targetChamberId) {
    res.status(403).json({ error: 'Нельзя сбрасывать кэш другой палаты.' });
    return;
  }
  if (!accessCheck.isPrimaryOwner) {
    const db = getAdminFirestore();
    if (!db) {
      res.status(503).json({ error: 'Проверка прав временно недоступна.' });
      return;
    }
    const actorSnap = await db.doc(`accessRequests/${accessCheck.uid}`).get();
    const actorPermissions = actorSnap.data()?.permissions || {};
    if (actorPermissions.fullOwner !== true && actorPermissions.editLaws !== true) {
      res.status(403).json({ error: 'Сбрасывать кэш НПА может только редактор законодательства.' });
      return;
    }
  }

  invalidateChamberActsCache(targetChamberId);
  res.json({ ok: true });
});

app.post('/api/analyze', async (req, res) => {
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, { sessionId: req.get('X-MiniPVS-Session') });
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const {
      chamberId: requestedChamberId = '',
      mode = 'analysis',
      documentType = '',
      query = '',
      isDocumentImport = false,
      extraNotes = '',
      includeArchived = false,
      incidentDate = '',
      } = req.body as {
      chamberId?: string;
      mode?: AnalysisMode;
      documentType?: string;
      query?: string;
      isDocumentImport?: boolean;
      extraNotes?: string;
      includeArchived?: boolean;
      incidentDate?: string;
      };

    if (incidentDate && !isValidIsoLegalDate(incidentDate)) {
      res.status(400).json({ error: 'Дата события должна быть в формате ГГГГ-ММ-ДД.' });
      return;
    }
    if (!query || typeof query !== 'string' || query.trim().length < 5) {
      res.status(400).json({
        error: 'Опишите правовую ситуацию, вопрос или текст для проверки (минимум 5 символов).',
      });
      return;
    }

    const queryLimit = isDocumentImport === true ? MAX_IMPORTED_DOCUMENT_CHARS : MAX_QUERY_CHARS;
    if (query.length > queryLimit) {
      res.status(400).json({
        error: `Основной запрос превышает лимит ${queryLimit.toLocaleString('ru-RU')} символов.`,
      });
      return;
    }

    if (typeof extraNotes === 'string' && extraNotes.length > MAX_EXTRA_NOTES_CHARS) {
      res.status(400).json({
        error: `Поле уточнений превышает лимит ${MAX_EXTRA_NOTES_CHARS.toLocaleString('ru-RU')} символов.`,
      });
      return;
    }

    const effectiveChamberId = resolveTargetChamberId(accessCheck, requestedChamberId);

    if (!effectiveChamberId) {
      res.status(400).json({ error: 'Не определена рабочая палата для загрузки базы НПА.' });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
    const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
    if (!budgetGate.allowed) {
      res.status(429).json({ error: budgetGate.error });
      return;
    }

    const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
    if (!limitPreview.allowed) {
      res.status(429).json({
        error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки). Лимит обновится после 00:00 по Тихоокеанскому времени (America/Los_Angeles).`,
      });
      return;
    }

    // Server reads acts from Firestore using Admin SDK or user's verified token (with fallback when Admin SDK is unconfigured)
    const chamberActs = await resolveChamberActsForRequest(
      effectiveChamberId,
      accessCheck.idToken,
    );

    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    const retrievalMaxChars = getRetrievalMaxChars();
    const safeExtraNotes = typeof extraNotes === 'string' ? extraNotes : '';
    const { contextResult, plannerHints } = await buildContextWithPlanner({
      chamberActs,
      queryText: `${query}\n${safeExtraNotes}`,
      includeArchived: Boolean(includeArchived),
      incidentDate: incidentDate || undefined,
      maxContextChars: retrievalMaxChars,
      allowExternal,
      chamberId: effectiveChamberId,
      uid: accessCheck.uid,
      userEmail: accessCheck.email,
    });

    const normalizedCharter = await loadAuthoritativeChamberCharter(effectiveChamberId);

    const systemInstruction = buildSystemInstruction(mode, documentType, normalizedCharter);
    const userPrompt = buildAnalyzeUserPrompt({
      legalContextText: contextResult.contextText,
      userQuery: query,
      extraNotes: safeExtraNotes,
    });

    const profile = resolveGenerationProfile(mode, query);
    consumeUserDailyRequest(accessCheck.uid, { isOwner });

    let compactContextResultForResponse: ReturnType<typeof buildLegalContext> | null = null;
    const buildCompactPrompt = (maxInputTokens: number) => {
      const totalCharBudget = Math.floor(maxInputTokens * 2.1);
      const fixedChars =
        systemInstruction.length + query.length + safeExtraNotes.length + 1200;
      const availableContextChars = totalCharBudget - fixedChars;
      if (availableContextChars < 4000) {
        return null;
      }
      const compactContext = buildLegalContext(
        chamberActs,
        `${query}\n${safeExtraNotes}`,
        {
          maxContextChars: Math.min(retrievalMaxChars, availableContextChars),
          includeArchived: Boolean(includeArchived),
          incidentDate: incidentDate || undefined,
          plannerHints,
        },
      );
      compactContextResultForResponse = compactContext;
      return {
        system: systemInstruction,
        prompt: buildAnalyzeUserPrompt({
          legalContextText: compactContext.contextText,
          userQuery: query,
          extraNotes: safeExtraNotes,
        }),
      };
    };

    const tryStructuredAnalysis = mode === 'analysis';
    let llmResult;
    if (tryStructuredAnalysis) {
      try {
        llmResult = await generateWithRouter({
          system: systemInstruction,
          prompt: userPrompt,
          thinking: profile.thinking,
          maxOutputTokens: profile.maxOutputTokens,
          temperature: profile.temperature,
          responseMimeType: 'application/json',
          responseSchema: ANALYSIS_RESPONSE_SCHEMA,
          tier: 'main',
          allowExternal,
          compactPromptBuilder: buildCompactPrompt,
        });
      } catch (structuredErr) {
        // Fallback to plain text if schema rejected with 400
        if (structuredErr instanceof LlmClientFatalError && structuredErr.status === 400) {
          llmResult = await generateWithRouter({
            system: systemInstruction,
            prompt: userPrompt,
            thinking: profile.thinking,
            maxOutputTokens: profile.maxOutputTokens,
            temperature: profile.temperature,
            tier: 'main',
            allowExternal,
            compactPromptBuilder: buildCompactPrompt,
          });
        } else {
          throw structuredErr;
        }
      }
    } else {
      llmResult = await generateWithRouter({
        system: systemInstruction,
        prompt: userPrompt,
        thinking: profile.thinking,
        maxOutputTokens: profile.maxOutputTokens,
        temperature: profile.temperature,
        tier: 'main',
        allowExternal,
        compactPromptBuilder: buildCompactPrompt,
      });
    }

    let rawText = llmResult.text.trim();
    let structuredUsed = false;
    if (tryStructuredAnalysis) {
      const formatted = formatStructuredAnalysisToMarkdown(rawText);
      if (formatted) {
        rawText = formatted;
        structuredUsed = true;
      } else if (rawText.startsWith('{')) {
        // Partial/broken JSON from schema mode -> fallback cleanly to plain text
        const fallbackPlain = await generateWithRouter({
          system: systemInstruction,
          prompt: userPrompt,
          thinking: profile.thinking,
          maxOutputTokens: profile.maxOutputTokens,
          temperature: profile.temperature,
          tier: 'main',
          allowExternal,
          compactPromptBuilder: buildCompactPrompt,
        });
        if (fallbackPlain.text.trim()) {
          llmResult = fallbackPlain;
          rawText = fallbackPlain.text.trim();
        }
      }
    }

    if (!rawText) {
      res.status(502).json({
        error: 'Модель вернула пустой ответ. Попробуйте уточнить запрос.',
      });
      return;
    }

    console.log(
      `[LLM usage] route=/api/analyze user=${accessCheck.email} mode=${mode} structured=${structuredUsed} provider=${llmResult.meta.provider} model=${llmResult.meta.model} input=${llmResult.usage.promptTokens} cached=${llmResult.usage.cachedTokens} output=${llmResult.usage.candidatesTokens} total=${llmResult.usage.totalTokens}`,
    );

    const citationContextResult = llmResult.meta.compacted && compactContextResultForResponse
      ? compactContextResultForResponse
      : contextResult;
    const finalized = await finalizeAnswerCitations({
      text: rawText,
      contextResult: citationContextResult,
      chamberActs: incidentDate ? selectActsForIncidentDate(chamberActs, incidentDate).acts : chamberActs,
      includeArchived: incidentDate ? true : Boolean(includeArchived),
      system: systemInstruction,
      allowExternal,
      mode,
      chamberId: effectiveChamberId,
      uid: accessCheck.uid,
      userEmail: accessCheck.email,
      allowRepair: true,
    });
    rawText = finalized.text;
    const verifiedCitations = finalized.verifiedCitations;
    const styleAudit = auditAiCliches(rawText);

    void writeAuditLogEntry(effectiveChamberId, {
      uid: accessCheck.uid,
      userEmail: accessCheck.email,
      mode,
      provider: llmResult.meta.provider,
      providerType: llmResult.meta.providerType,
      model: llmResult.meta.model,
      fallbackUsed: llmResult.meta.fallbackUsed,
      externalUsed: llmResult.meta.externalUsed,
      promptTokens: llmResult.usage.promptTokens,
      cachedTokens: llmResult.usage.cachedTokens,
      candidatesTokens: llmResult.usage.candidatesTokens,
      totalTokens: llmResult.usage.totalTokens,
    });

    await recordUsageSuccess({
      userEmail: accessCheck.email,
      mode,
      model: llmResult.meta.model,
      provider: llmResult.meta.provider,
      promptTokens: llmResult.usage.promptTokens,
      cachedTokens: llmResult.usage.cachedTokens,
      candidatesTokens: llmResult.usage.candidatesTokens,
      totalTokens: llmResult.usage.totalTokens,
      hadRateLimit429: Boolean(llmResult.meta.hadRateLimit429),
    });

    res.json({
      text: rawText,
      structuredUsed,
      styleAudit,
      verifiedCitations,
      usage: llmResult.usage,
      meta: {
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        warning: isOwner ? llmResult.meta.warning : undefined,
      },
      contextMeta: {
        usedFullCorpus: citationContextResult.usedFullCorpus,
        includedActTitles: citationContextResult.includedActTitles,
        matchedRefs: citationContextResult.matchedRefs,
        warnings: citationContextResult.warnings,
        totalCorpusChars: citationContextResult.totalCorpusChars,
        readingMode: citationContextResult.mode,
        totalArticles: citationContextResult.totalArticles,
        includedArticleCount: citationContextResult.includedArticleCount,
        omitted: citationContextResult.omitted,
      },
    });
  } catch (err) {
    if (err instanceof LlmExhaustedError && err.status === 429) {
      void recordQuotaHit429();
    }
    if (err instanceof LlmClientFatalError || err instanceof LlmExhaustedError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error('Analyze endpoint error:', message);
    res.status(500).json({
      error: 'Внутренняя ошибка сервера. Повторите попытку позже.',
    });
  }
});


async function prepareHeavyModeContext(req: express.Request) {
  const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, { sessionId: req.get('X-MiniPVS-Session') });
  if (!accessCheck.ok) {
    return { ok: false as const, status: accessCheck.status, error: accessCheck.error };
  }

  const {
    chamberId: requestedChamberId = '',
    query = '',
    isDocumentImport = false,
    extraNotes = '',
    externalDraft = '',
    includeArchived = false,
    incidentDate = '',
    debateMode = false,
  } = req.body as {
    chamberId?: string;
    query?: string;
    isDocumentImport?: boolean;
    extraNotes?: string;
    externalDraft?: string;
    includeArchived?: boolean;
    incidentDate?: string;
    debateMode?: boolean;
  };

  if (incidentDate && !isValidIsoLegalDate(incidentDate)) {
    return { ok: false as const, status: 400, error: 'Дата события должна быть в формате ГГГГ-ММ-ДД.' };
  }

  const queryLimit = isDocumentImport === true ? MAX_IMPORTED_DOCUMENT_CHARS : MAX_QUERY_CHARS;
  if (typeof query !== 'string' || query.trim().length < 5 || query.length > queryLimit) {
    return {
      ok: false as const,
      status: 400,
      error: `Фабула должна содержать от 5 до ${queryLimit.toLocaleString('ru-RU')} символов.`,
    };
  }
  if (typeof extraNotes !== 'string' || extraNotes.length > MAX_EXTRA_NOTES_CHARS) {
    return {
      ok: false as const,
      status: 400,
      error: 'Уточнения не должны превышать 30 000 символов.',
    };
  }
  if (typeof externalDraft !== 'string' || externalDraft.length > 30_000) {
    return {
      ok: false as const,
      status: 400,
      error: 'Внешний проект не должен превышать 30 000 символов.',
    };
  }

  const effectiveChamberId = resolveTargetChamberId(accessCheck, requestedChamberId);
  if (!effectiveChamberId) {
    return {
      ok: false as const,
      status: 400,
      error: 'Не определена рабочая палата для загрузки базы НПА.',
    };
  }

  const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
  const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
  if (!budgetGate.allowed) {
    return { ok: false as const, status: 429, error: budgetGate.error };
  }
  const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
  if (!limitPreview.allowed) {
    return {
      ok: false as const,
      status: 429,
      error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки).`,
    };
  }

  const chamberActs = await resolveChamberActsForRequest(
    effectiveChamberId,
    accessCheck.idToken,
  );
  const allowExternal = await fetchChamberAllowExternalAi(accessCheck.idToken, effectiveChamberId);
  const { contextResult } = await buildContextWithPlanner({
    chamberActs,
    queryText: `${query}\n${extraNotes}`,
    includeArchived: Boolean(includeArchived),
    incidentDate: incidentDate || undefined,
    maxContextChars: getRetrievalMaxChars(),
    allowExternal,
    chamberId: effectiveChamberId,
    uid: accessCheck.uid,
    userEmail: accessCheck.email,
  });
  const normalizedCharter = await loadAuthoritativeChamberCharter(effectiveChamberId);

  const commonCase = [
    'ФАБУЛА ДЕЛА:',
    query,
    extraNotes ? `ДОПОЛНИТЕЛЬНЫЕ СВЕДЕНИЯ:\n${extraNotes}` : '',
    'ЕДИНЫЙ КОНТЕКСТ НОРМАТИВНЫХ АКТОВ (используй только применимые нормы; не выдумывай статьи):',
    contextResult.contextText,
  ].filter(Boolean).join('\n\n');
  const baseSystem = buildSystemInstruction('analysis', '', normalizedCharter);

  return {
    ok: true as const,
    accessCheck,
    effectiveChamberId,
    isOwner,
    allowExternal,
    debateMode: Boolean(debateMode),
    externalDraft,
    contextResult,
    chamberActs: incidentDate ? selectActsForIncidentDate(chamberActs, incidentDate).acts : chamberActs,
    includeArchived: incidentDate ? true : Boolean(includeArchived),
    allArticleSegments: flattenActsToSegments(
      incidentDate ? selectActsForIncidentDate(chamberActs, incidentDate).acts : chamberActs,
      incidentDate ? true : Boolean(includeArchived),
    ),
    commonCase,
    baseSystem,
  };
}

function recordCompletedHeavyStage(
  stage: HeavyStageRecord,
  effectiveChamberId: string,
  accessCheck: { uid: string; email: string },
  modePrefix: string,
): Promise<void> {
  void writeAuditLogEntry(effectiveChamberId, {
    uid: accessCheck.uid,
    userEmail: accessCheck.email,
    mode: `${modePrefix}: ${stage.name}`,
    provider: stage.result.meta.provider,
    providerType: stage.result.meta.providerType,
    model: stage.result.meta.model,
    fallbackUsed: stage.result.meta.fallbackUsed,
    externalUsed: stage.result.meta.externalUsed,
    promptTokens: stage.result.usage.promptTokens,
    cachedTokens: stage.result.usage.cachedTokens,
    candidatesTokens: stage.result.usage.candidatesTokens,
    totalTokens: stage.result.usage.totalTokens,
  });
  return recordUsageSuccess({
    userEmail: accessCheck.email,
    mode: 'analysis',
    model: stage.result.meta.model,
    provider: stage.result.meta.provider,
    promptTokens: stage.result.usage.promptTokens,
    cachedTokens: stage.result.usage.cachedTokens,
    candidatesTokens: stage.result.usage.candidatesTokens,
    totalTokens: stage.result.usage.totalTokens,
    hadRateLimit429: Boolean(stage.result.meta.hadRateLimit429),
  });
}

function buildHeavyResponsePayload(
  orchestration: Awaited<ReturnType<typeof runHeavyModeOrchestration>>,
  contextResult: ReturnType<typeof buildLegalContext>,
  isOwner: boolean,
  allArticleSegments?: PassedArticleSegment[],
  finalized?: { text: string; verifiedCitations: VerifiedCitationRef[]; repairNote?: string },
) {
  const responseText = finalized?.text ?? orchestration.text;
  const { mainContent } = splitDebateOutput(responseText);
  const checkTarget = mainContent || responseText;
  return {
    text: responseText,
    repairNote: finalized?.repairNote,
    styleAudit: auditAiCliches(checkTarget),
    verifiedCitations: finalized?.verifiedCitations ?? verifyCitationsAgainstPromptContext(
      responseText,
      contextResult.selectedArticles,
      { allArticles: allArticleSegments },
    ),
    usage: orchestration.stages.reduce(
      (sum, stage) => ({
        promptTokens: sum.promptTokens + stage.result.usage.promptTokens,
        candidatesTokens: sum.candidatesTokens + stage.result.usage.candidatesTokens,
        cachedTokens: sum.cachedTokens + stage.result.usage.cachedTokens,
        totalTokens: sum.totalTokens + stage.result.usage.totalTokens,
      }),
      { promptTokens: 0, candidatesTokens: 0, cachedTokens: 0, totalTokens: 0 },
    ),
    meta: {
      provider: orchestration.finalJudgeResult.meta.provider,
      providerType: orchestration.finalJudgeResult.meta.providerType,
      model: orchestration.finalJudgeResult.meta.model,
      fallbackUsed: orchestration.stages.some((stage) => stage.result.meta.fallbackUsed),
      externalUsed: orchestration.stages.some((stage) => stage.result.meta.externalUsed),
      warning: isOwner
        ? orchestration.stages.map((stage) => stage.result.meta.warning).filter(Boolean).join(' ')
        : undefined,
    },
    contextMeta: {
      usedFullCorpus: contextResult.usedFullCorpus,
      includedActTitles: contextResult.includedActTitles,
      matchedRefs: contextResult.matchedRefs,
      warnings: contextResult.warnings,
      totalCorpusChars: contextResult.totalCorpusChars,
      readingMode: contextResult.mode,
      totalArticles: contextResult.totalArticles,
      includedArticleCount: contextResult.includedArticleCount,
      omitted: contextResult.omitted,
    },
  };
}

/**
 * Heavy mode: isolated legal perspectives and optional multi-round adversarial debate ("Режим прений сторон").
 */
app.post('/api/heavy-mode', async (req, res) => {
  const pendingUsageRecords: Promise<void>[] = [];
  try {
    const prep = await prepareHeavyModeContext(req);
    if (!prep.ok) {
      res.status(prep.status).json({ error: prep.error });
      return;
    }

    consumeUserDailyRequest(prep.accessCheck.uid, { isOwner: prep.isOwner });
    const modePrefix = prep.debateMode ? 'heavy-debate' : 'heavy-mode';

    const orchestration = await runHeavyModeOrchestration({
      baseSystem: prep.baseSystem,
      commonCase: prep.commonCase,
      externalDraft: prep.externalDraft,
      allowExternal: prep.allowExternal,
      debateMode: prep.debateMode,
      summarizeCitationProblems: (text) =>
        describeCitationProblems(
          verifyCitationsAgainstPromptContext(text, prep.contextResult.selectedArticles, {
            allArticles: prep.allArticleSegments,
          }),
        ),
      onStageComplete: (stage) => {
        pendingUsageRecords.push(
          recordCompletedHeavyStage(stage, prep.effectiveChamberId, prep.accessCheck, modePrefix),
        );
      },
    });
    await Promise.allSettled(pendingUsageRecords);

    const finalized = await finalizeAnswerCitations({
      text: orchestration.text,
      contextResult: prep.contextResult,
      chamberActs: prep.chamberActs,
      includeArchived: prep.includeArchived,
      system: prep.baseSystem,
      allowExternal: prep.allowExternal,
      mode: modePrefix,
      chamberId: prep.effectiveChamberId,
      uid: prep.accessCheck.uid,
      userEmail: prep.accessCheck.email,
      allowRepair: true,
      judgeOnly: true,
    });
    res.json(buildHeavyResponsePayload(
      orchestration, prep.contextResult, prep.isOwner, prep.allArticleSegments, finalized,
    ));
  } catch (err) {
    await Promise.allSettled(pendingUsageRecords);
    if (err instanceof LlmExhaustedError && err.status === 429) void recordQuotaHit429();
    if (err instanceof LlmClientFatalError || err instanceof LlmExhaustedError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error('Heavy mode endpoint error:', message);
    res.status(500).json({ error: 'Не удалось выполнить тяжёлый анализ. Повторите попытку позже.' });
  }
});

app.post('/api/heavy-mode-stream', async (req, res) => {
  const abortController = createResponseAbortController(res);
  const pendingUsageRecords: Promise<void>[] = [];
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  try {
    const prep = await prepareHeavyModeContext(req);
    if (!prep.ok) {
      if (!res.headersSent) {
        res.status(prep.status).json({ error: prep.error });
      }
      return;
    }

    if (abortController.signal.aborted) {
      return;
    }

    consumeUserDailyRequest(prep.accessCheck.uid, { isOwner: prep.isOwner });
    initSseResponse(res, abortController);
    writeSseEvent(res, 'start', {
      provider: 'heavy-mode',
      model: prep.debateMode ? 'Прения сторон (3+3+2)' : 'Тяжёлый режим (3 этапа)',
    });

    heartbeatTimer = setInterval(() => {
      writeSseEvent(res, 'ping', { ts: Date.now() });
    }, 12_000);

    const modePrefix = prep.debateMode ? 'heavy-debate' : 'heavy-mode';

    const orchestration = await runHeavyModeOrchestration({
      baseSystem: prep.baseSystem,
      commonCase: prep.commonCase,
      externalDraft: prep.externalDraft,
      allowExternal: prep.allowExternal,
      debateMode: prep.debateMode,
      summarizeCitationProblems: (text) =>
        describeCitationProblems(
          verifyCitationsAgainstPromptContext(text, prep.contextResult.selectedArticles, {
            allArticles: prep.allArticleSegments,
          }),
        ),
      signal: abortController.signal,
      onProgress: (progress) => {
        writeSseEvent(res, 'progress', progress);
      },
      onStageComplete: (stage) => {
        pendingUsageRecords.push(
          recordCompletedHeavyStage(stage, prep.effectiveChamberId, prep.accessCheck, modePrefix),
        );
      },
    });

    await Promise.allSettled(pendingUsageRecords);
    const finalized = await finalizeAnswerCitations({
      text: orchestration.text,
      contextResult: prep.contextResult,
      chamberActs: prep.chamberActs,
      includeArchived: prep.includeArchived,
      system: prep.baseSystem,
      allowExternal: prep.allowExternal,
      mode: modePrefix,
      chamberId: prep.effectiveChamberId,
      uid: prep.accessCheck.uid,
      userEmail: prep.accessCheck.email,
      allowRepair: true,
      judgeOnly: true,
      signal: abortController.signal,
      onProgress: (label) => writeSseEvent(res, 'progress', {
        step: prep.debateMode ? 6 : 3,
        totalSteps: prep.debateMode ? 6 : 3,
        label,
      }),
    });
    if (!abortController.signal.aborted && !res.writableEnded) {
      writeSseEvent(
        res,
        'done',
        buildHeavyResponsePayload(
          orchestration, prep.contextResult, prep.isOwner, prep.allArticleSegments, finalized,
        ),
      );
      res.end();
    }
  } catch (err) {
    await Promise.allSettled(pendingUsageRecords);
    const isAbort =
      (err instanceof DOMException && err.name === 'AbortError') ||
      abortController.signal.aborted;
    if (isAbort) {
      if (!res.writableEnded) res.end();
      return;
    }
    if (err instanceof LlmExhaustedError && err.status === 429) void recordQuotaHit429();
    const status =
      err instanceof LlmClientFatalError || err instanceof LlmExhaustedError
        ? err.status
        : 500;
    const message = err instanceof Error ? err.message : 'Ошибка тяжёлого режима.';
    console.error('Heavy mode stream error:', message);
    if (!res.headersSent) {
      res.status(status).json({ error: message });
    } else if (!res.writableEnded) {
      writeSseEvent(res, 'error', { error: message, status });
      res.end();
    }
  } finally {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
    }
  }
});

function writeSseEvent(
  res: express.Response,
  event: string,
  payload: unknown,
): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function createResponseAbortController(res: express.Response): AbortController {
  const controller = new AbortController();
  const abortOnDisconnect = () => {
    if (!res.writableFinished) controller.abort();
  };
  res.on('close', abortOnDisconnect);
  if (res.destroyed && !res.writableFinished) controller.abort();
  return controller;
}

function initSseResponse(
  res: express.Response,
  controller: AbortController = createResponseAbortController(res),
): AbortController {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  return controller;
}

function flattenActsToSegments(acts: LawAct[], includeArchived = false): PassedArticleSegment[] {
  const segments: PassedArticleSegment[] = [];
  const actCodes = buildActCodes(
    [...acts].sort((a, b) =>
      a.hierarchyLevel !== b.hierarchyLevel ? a.hierarchyLevel - b.hierarchyLevel : a.id.localeCompare(b.id),
    ),
  );
  for (const act of acts) {
    if (!includeArchived && act.editionStatus === 'archived') continue;
    const code = actCodes.get(act.id) || act.shortCode;
    for (const art of act.articles) {
      segments.push({
        actId: act.id,
        actTitle: act.title,
        shortCode: act.shortCode,
        hierarchyLevel: act.hierarchyLevel,
        articleNumber: art.articleNumber,
        heading: art.heading,
        content: art.content,
        normId: buildNormId(code, art.articleNumber),
        repealed: art.repealed || undefined,
        parts: art.parts,
      });
    }
  }
  return segments;
}

/**
 * Проверка ссылок кодом + один автоматический проход исправления, если найдены ошибки.
 * Никогда не бросает исключение: при сбое возвращает исходный текст с результатами проверки.
 */
async function finalizeAnswerCitations(args: {
  text: string;
  contextResult: ReturnType<typeof buildLegalContext>;
  chamberActs: LawAct[];
  includeArchived: boolean;
  system: string;
  allowExternal: boolean;
  mode: string;
  chamberId: string;
  uid: string;
  userEmail: string;
  allowRepair: boolean;
  judgeOnly?: boolean;
  signal?: AbortSignal;
  onProgress?: (label: string) => void;
}): Promise<{ text: string; verifiedCitations: VerifiedCitationRef[]; repairNote?: string }> {
  const allSegments = flattenActsToSegments(args.chamberActs, args.includeArchived);
  // Verify and repair the judge's final decision only. Party submissions and hidden
  // debate rounds remain in the document, but cannot contaminate the judge's citation status.
  const { mainContent, roundsContent } = splitDebateOutput(args.text);
  const sourceMain = mainContent || args.text;
  const judgeHeading = '# Итоговая оценка судьи';
  const judgeStart = sourceMain.lastIndexOf(judgeHeading);
  if (args.judgeOnly && judgeStart < 0) {
    throw new Error('Не удалось выделить итоговое решение судьи для обязательной проверки ссылок.');
  }
  const answerPrefix = judgeStart >= 0 ? sourceMain.slice(0, judgeStart) : '';
  const answerText = judgeStart >= 0 ? sourceMain.slice(judgeStart) : sourceMain;
  const reattachRounds = (finalText: string) => {
    const rebuiltMain = answerPrefix ? `${answerPrefix}${finalText}` : finalText;
    return roundsContent
      ? `${rebuiltMain}\n\n${DEBATE_ROUNDS_MARKER}\n${roundsContent}`
      : rebuiltMain;
  };
  const verified = verifyCitationsAgainstPromptContext(answerText, args.contextResult.selectedArticles, {
    allArticles: allSegments,
  });
  if (!args.allowRepair || !isAutoRepairEnabled() || verified.every((v) => !isProblemCitation(v))) {
    return { text: args.text, verifiedCitations: verified };
  }

  args.onProgress?.('Проверяю ссылки на нормы и исправляю найденные ошибки…');
  try {
    const outcome = await repairCitationsIfNeeded({
      text: answerText,
      verified,
      selectedArticles: args.contextResult.selectedArticles,
      allSegments,
      system: args.system,
      enabled: true,
      signal: args.signal,
      run: ({ system, prompt, compactPromptBuilder, signal }) =>
        generateWithRouter({
          system,
          prompt,
          thinking: 'MEDIUM',
          maxOutputTokens: 9000,
          temperature: 0.1,
          tier: 'main',
          allowExternal: args.allowExternal,
          compactPromptBuilder,
          signal,
        }),
    });

    if (outcome.result) {
      const r = outcome.result;
      console.log(
        `[LLM usage] route=citation-repair user=${args.userEmail} repaired=${outcome.repaired} before=${outcome.problemsBefore} after=${outcome.problemsAfter} provider=${r.meta.provider} model=${r.meta.model} input=${r.usage.promptTokens} output=${r.usage.candidatesTokens}`,
      );
      void writeAuditLogEntry(args.chamberId, {
        uid: args.uid,
        userEmail: args.userEmail,
        mode: `${args.mode} (правка ссылок)`,
        provider: r.meta.provider,
        providerType: r.meta.providerType,
        model: r.meta.model,
        fallbackUsed: r.meta.fallbackUsed,
        externalUsed: r.meta.externalUsed,
        promptTokens: r.usage.promptTokens,
        cachedTokens: r.usage.cachedTokens,
        candidatesTokens: r.usage.candidatesTokens,
        totalTokens: r.usage.totalTokens,
      });
      await recordUsageSuccess({
        userEmail: args.userEmail,
        mode: `${args.mode} (правка ссылок)`,
        model: r.meta.model,
        provider: r.meta.provider,
        promptTokens: r.usage.promptTokens,
        cachedTokens: r.usage.cachedTokens,
        candidatesTokens: r.usage.candidatesTokens,
        totalTokens: r.usage.totalTokens,
        hadRateLimit429: Boolean(r.meta.hadRateLimit429),
      });
    }
    if (outcome.repaired) {
      return {
        text: reattachRounds(outcome.text),
        verifiedCitations: outcome.verified,
        repairNote: `Ссылки на нормы автоматически исправлены: проблем ${outcome.problemsBefore} → ${outcome.problemsAfter}.`,
      };
    }
    return { text: args.text, verifiedCitations: verified };
  } catch (err) {
    if (args.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new DOMException('Генерация остановлена пользователем.', 'AbortError');
    }
    console.warn('Citation repair failed:', err instanceof Error ? err.message : String(err));
    return { text: args.text, verifiedCitations: verified };
  }
}

function extractFollowupSpecificExcerpts(question: string, acts: LawAct[]): string {
  const mentionedNumbers = new Set<string>();
  const artRegex = /(?:ст\.?|статья|статье|статью|статьи|article)\s*([0-9]+(?:\.[0-9]+)*)|(?:п\.|пункт[аеу]?)\s*([0-9]+\.\d+(?:\.\d+)*)\b(?!\s*ч\.)/gi;
  let m: RegExpExecArray | null;
  while ((m = artRegex.exec(question)) !== null) {
    mentionedNumbers.add(m[1] || m[2]);
  }
  if (mentionedNumbers.size === 0) return '';

  const snippets: string[] = [];
  let usedChars = 0;
  for (const act of acts) {
    if (act.editionStatus === 'archived') continue;
    for (const art of act.articles) {
      const normalizedArt = art.articleNumber.replace(/[^\d.]/g, '');
      if (mentionedNumbers.has(normalizedArt)) {
        const block = `[${act.shortCode || act.title} · Ст. ${art.articleNumber}${art.heading ? ` — ${art.heading}` : ''}]\n${art.content}`;
        if (usedChars + block.length > 8000) break;
        snippets.push(block);
        usedChars += block.length;
      }
    }
    if (snippets.length >= 4) break;
  }
  return snippets.join('\n\n');
}

app.post('/api/analyze-stream', async (req, res) => {
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, { sessionId: req.get('X-MiniPVS-Session') });
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const {
      chamberId: requestedChamberId = '',
      mode = 'analysis',
      documentType = '',
      query = '',
      isDocumentImport = false,
      extraNotes = '',
      includeArchived = false,
      incidentDate = '',
      } = req.body as {
      chamberId?: string;
      mode?: AnalysisMode;
      documentType?: string;
      query?: string;
      isDocumentImport?: boolean;
      extraNotes?: string;
      includeArchived?: boolean;
      incidentDate?: string;
      };

    if (incidentDate && !isValidIsoLegalDate(incidentDate)) {
      res.status(400).json({ error: 'Дата события должна быть в формате ГГГГ-ММ-ДД.' });
      return;
    }
    if (!query || typeof query !== 'string' || query.trim().length < 5) {
      res.status(400).json({
        error: 'Опишите правовую ситуацию, вопрос или текст для проверки (минимум 5 символов).',
      });
      return;
    }
    const queryLimit = isDocumentImport === true ? MAX_IMPORTED_DOCUMENT_CHARS : MAX_QUERY_CHARS;
    if (query.length > queryLimit) {
      res.status(400).json({
        error: `Основной запрос превышает лимит ${queryLimit.toLocaleString('ru-RU')} символов.`,
      });
      return;
    }
    if (typeof extraNotes === 'string' && extraNotes.length > MAX_EXTRA_NOTES_CHARS) {
      res.status(400).json({
        error: `Поле уточнений превышает лимит ${MAX_EXTRA_NOTES_CHARS.toLocaleString('ru-RU')} символов.`,
      });
      return;
    }

    const effectiveChamberId = resolveTargetChamberId(accessCheck, requestedChamberId);
    if (!effectiveChamberId) {
      res.status(400).json({ error: 'Не определена рабочая палата для загрузки базы НПА.' });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
    const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
    if (!budgetGate.allowed) {
      res.status(429).json({ error: budgetGate.error });
      return;
    }

    const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
    if (!limitPreview.allowed) {
      res.status(429).json({
        error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки). Лимит обновится после 00:00 по Тихоокеанскому времени (America/Los_Angeles).`,
      });
      return;
    }

    const chamberActs = await resolveChamberActsForRequest(
      effectiveChamberId,
      accessCheck.idToken,
    );
    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    const retrievalMaxChars = getRetrievalMaxChars();
    const safeExtraNotes = typeof extraNotes === 'string' ? extraNotes : '';
    const { contextResult, plannerHints } = await buildContextWithPlanner({
      chamberActs,
      queryText: `${query}\n${safeExtraNotes}`,
      includeArchived: Boolean(includeArchived),
      incidentDate: incidentDate || undefined,
      maxContextChars: retrievalMaxChars,
      allowExternal,
      chamberId: effectiveChamberId,
      uid: accessCheck.uid,
      userEmail: accessCheck.email,
    });

    const normalizedCharter = await loadAuthoritativeChamberCharter(effectiveChamberId);

    const systemInstruction = buildSystemInstruction(mode, documentType, normalizedCharter);
    const userPrompt = buildAnalyzeUserPrompt({
      legalContextText: contextResult.contextText,
      userQuery: query,
      extraNotes: safeExtraNotes,
    });
    const profile = resolveGenerationProfile(mode, query);
    consumeUserDailyRequest(accessCheck.uid, { isOwner });

    const abortController = initSseResponse(res);

    let compactContextResultForResponse: ReturnType<typeof buildLegalContext> | null = null;
    const buildCompactPrompt = (maxInputTokens: number) => {
      const totalCharBudget = Math.floor(maxInputTokens * 2.1);
      const fixedChars =
        systemInstruction.length + query.length + safeExtraNotes.length + 1200;
      const availableContextChars = totalCharBudget - fixedChars;
      if (availableContextChars < 4000) return null;
      const compactContext = buildLegalContext(
        chamberActs,
        `${query}\n${safeExtraNotes}`,
        {
          maxContextChars: Math.min(retrievalMaxChars, availableContextChars),
          includeArchived: Boolean(includeArchived),
          incidentDate: incidentDate || undefined,
          plannerHints,
        },
      );
      compactContextResultForResponse = compactContext;
      return {
        system: systemInstruction,
        prompt: buildAnalyzeUserPrompt({
          legalContextText: compactContext.contextText,
          userQuery: query,
          extraNotes: safeExtraNotes,
        }),
      };
    };

    try {
      const tryStructured = mode === 'analysis';
      let lastRendered = '';
      let activeProviderType = '';

      const emitProgressiveText = (fullRaw: string) => {
        if (tryStructured && activeProviderType !== 'openai-compatible' && fullRaw.trimStart().startsWith('{')) {
          const formatted = formatPartialStructuredAnalysisToMarkdown(fullRaw);
          if (formatted && formatted !== lastRendered) {
            // Keep generated text server-side until citation verification/repair finishes.
            lastRendered = formatted;
          }
        } else {
          // Do not expose an unverified draft to the client.
          lastRendered = fullRaw;
        }
      };

      let llmResult;
      try {
        llmResult = await generateStreamWithRouter(
          {
            system: systemInstruction,
            prompt: userPrompt,
            thinking: profile.thinking,
            maxOutputTokens: profile.maxOutputTokens,
            temperature: profile.temperature,
            responseMimeType: tryStructured ? 'application/json' : undefined,
            responseSchema: tryStructured ? ANALYSIS_RESPONSE_SCHEMA : undefined,
            tier: 'main',
            allowExternal,
            compactPromptBuilder: buildCompactPrompt,
            signal: abortController.signal,
          },
          {
            onStart: (info) => {
              activeProviderType = info.providerType;
              writeSseEvent(res, 'start', info);
            },
            onChunk: (fullText) => emitProgressiveText(fullText),
          },
        );
      } catch (err) {
        if (tryStructured && err instanceof LlmClientFatalError && err.status === 400) {
          lastRendered = '';
          llmResult = await generateStreamWithRouter(
            {
              system: systemInstruction,
              prompt: userPrompt,
              thinking: profile.thinking,
              maxOutputTokens: profile.maxOutputTokens,
              temperature: profile.temperature,
              tier: 'main',
              allowExternal,
              compactPromptBuilder: buildCompactPrompt,
              signal: abortController.signal,
            },
            {
              onStart: (info) => {
                activeProviderType = info.providerType;
                writeSseEvent(res, 'start', info);
              },
              onChunk: (fullText) => {
                // Fallback generation is also withheld until the verification gate completes.
                lastRendered = fullText;
              },
            },
          );
        } else {
          throw err;
        }
      }

      let rawText = llmResult.text.trim();
      let structuredUsed = false;

      if (tryStructured) {
        const formatted = llmResult.aborted
          ? formatPartialStructuredAnalysisToMarkdown(rawText)
          : formatStructuredAnalysisToMarkdown(rawText);
        if (formatted) {
          rawText = formatted;
          structuredUsed = !llmResult.aborted;
        } else if (!llmResult.aborted && rawText.startsWith('{')) {
          const fallbackPlain = await generateWithRouter({
            system: systemInstruction,
            prompt: userPrompt,
            thinking: profile.thinking,
            maxOutputTokens: profile.maxOutputTokens,
            temperature: profile.temperature,
            tier: 'main',
            allowExternal,
            compactPromptBuilder: buildCompactPrompt,
            signal: abortController.signal,
          });
          if (fallbackPlain.text.trim()) {
            llmResult = fallbackPlain;
            rawText = fallbackPlain.text.trim();
          }
        }
      }

      if (!rawText && !llmResult.aborted) {
        writeSseEvent(res, 'error', {
          error: 'Модель вернула пустой ответ. Попробуйте уточнить запрос.',
          status: 502,
        });
        res.end();
        return;
      }

      let finalDisplayText = rawText || lastRendered;
      let verifiedCitations: VerifiedCitationRef[] = [];
      const citationContextResult = llmResult.meta.compacted && compactContextResultForResponse
        ? compactContextResultForResponse
        : contextResult;
      if (finalDisplayText) {
        const finalized = await finalizeAnswerCitations({
          text: finalDisplayText,
          contextResult: citationContextResult,
          chamberActs: incidentDate ? selectActsForIncidentDate(chamberActs, incidentDate).acts : chamberActs,
          includeArchived: incidentDate ? true : Boolean(includeArchived),
          system: systemInstruction,
          allowExternal,
          mode,
          chamberId: effectiveChamberId,
          uid: accessCheck.uid,
          userEmail: accessCheck.email,
          // Прерванный пользователем ответ не «чиним»: он и так неполный
          allowRepair: !llmResult.aborted,
          signal: abortController.signal,
          onProgress: (label) => writeSseEvent(res, 'progress', { label }),
        });
        finalDisplayText = finalized.text;
        verifiedCitations = finalized.verifiedCitations;
      }
      const styleAudit = finalDisplayText ? auditAiCliches(finalDisplayText) : null;

      console.log(
        `[LLM usage] route=/api/analyze-stream user=${accessCheck.email} mode=${mode} aborted=${Boolean(llmResult.aborted)} structured=${structuredUsed} provider=${llmResult.meta.provider} model=${llmResult.meta.model} input=${llmResult.usage.promptTokens} cached=${llmResult.usage.cachedTokens} output=${llmResult.usage.candidatesTokens} total=${llmResult.usage.totalTokens}`,
      );

      void writeAuditLogEntry(effectiveChamberId, {
        uid: accessCheck.uid,
        userEmail: accessCheck.email,
        mode: llmResult.aborted ? `${mode} (прервано)` : mode,
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        promptTokens: llmResult.usage.promptTokens,
        cachedTokens: llmResult.usage.cachedTokens,
        candidatesTokens: llmResult.usage.candidatesTokens,
        totalTokens: llmResult.usage.totalTokens,
      });

      await recordUsageSuccess({
        userEmail: accessCheck.email,
        mode: llmResult.aborted ? `${mode} (прервано)` : mode,
        model: llmResult.meta.model,
        provider: llmResult.meta.provider,
        promptTokens: llmResult.usage.promptTokens,
        cachedTokens: llmResult.usage.cachedTokens,
        candidatesTokens: llmResult.usage.candidatesTokens,
        totalTokens: llmResult.usage.totalTokens,
        hadRateLimit429: Boolean(llmResult.meta.hadRateLimit429),
      });

      writeSseEvent(res, 'done', {
        text: finalDisplayText,
        aborted: Boolean(llmResult.aborted),
        structuredUsed,
        styleAudit,
        verifiedCitations,
        usage: llmResult.usage,
        meta: {
          provider: llmResult.meta.provider,
          providerType: llmResult.meta.providerType,
          model: llmResult.meta.model,
          fallbackUsed: llmResult.meta.fallbackUsed,
          externalUsed: llmResult.meta.externalUsed,
          warning: isOwner ? llmResult.meta.warning : undefined,
        },
        contextMeta: {
          usedFullCorpus: citationContextResult.usedFullCorpus,
          includedActTitles: citationContextResult.includedActTitles,
          matchedRefs: citationContextResult.matchedRefs,
          warnings: citationContextResult.warnings,
          totalCorpusChars: citationContextResult.totalCorpusChars,
        readingMode: citationContextResult.mode,
        totalArticles: citationContextResult.totalArticles,
        includedArticleCount: citationContextResult.includedArticleCount,
        omitted: citationContextResult.omitted,
        },
      });
      res.end();
    } catch (streamErr) {
      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (streamErr instanceof LlmExhaustedError && streamErr.status === 429) {
        void recordQuotaHit429();
      }
      const status =
        streamErr instanceof LlmClientFatalError || streamErr instanceof LlmExhaustedError
          ? streamErr.status
          : 500;
      const rawMessage = streamErr instanceof Error ? streamErr.message : 'Ошибка потоковой генерации.';
      const msg = status >= 500 ? 'Внутренняя ошибка сервера. Повторите попытку позже.' : rawMessage;
      if (status >= 500) console.error('Analyze stream generation error:', rawMessage);
      writeSseEvent(res, 'error', { error: msg, status });
      res.end();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) {
      console.error('Analyze stream endpoint error:', message);
      res.status(500).json({ error: 'Не удалось выполнить анализ. Повторите попытку позже.' });
    } else {
      writeSseEvent(res, 'error', { error: message, status: 500 });
      res.end();
    }
  }
});

app.post('/api/followup-stream', async (req, res) => {
  // Listen for disconnects before any authentication/cache awaits; otherwise an early Stop can be missed.
  const abortController = createResponseAbortController(res);
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, { sessionId: req.get('X-MiniPVS-Session') });
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const {
      chamberId: requestedChamberId = '',
      caseSummary = '',
      history = [],
      question = '',
      includeArchived = false,
      incidentDate = '',
    } = req.body as {
      chamberId?: string;
      caseSummary?: string;
      history?: Array<{ role: 'user' | 'model'; text: string }>;
      question?: string;
      includeArchived?: boolean;
      incidentDate?: string;
    };

    if (incidentDate && !isValidIsoLegalDate(incidentDate)) {
      res.status(400).json({ error: 'Дата события должна быть в формате ГГГГ-ММ-ДД.' });
      return;
    }
    if (!question || typeof question !== 'string' || question.trim().length < 2) {
      res.status(400).json({ error: 'Введите уточняющий вопрос (минимум 2 символа).' });
      return;
    }
    if (question.length > 6000) {
      res.status(400).json({ error: 'Уточняющий вопрос слишком длинный (максимум 6 000 символов).' });
      return;
    }
    if (typeof caseSummary !== 'string' || caseSummary.length > 40000) {
      res.status(400).json({ error: 'Краткое содержание дела слишком длинное (максимум 40 000 символов).' });
      return;
    }
    if (!Array.isArray(history) || history.length > 8 || history.some((item) =>
      !item || (item.role !== 'user' && item.role !== 'model')
      || typeof item.text !== 'string' || item.text.length > 20000
    )) {
      res.status(400).json({ error: 'История диалога имеет недопустимый формат или превышает лимит размера.' });
      return;
    }

    const effectiveChamberId = resolveTargetChamberId(accessCheck, requestedChamberId);
    if (!effectiveChamberId) {
      res.status(400).json({ error: 'Не определена рабочая палата.' });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
    const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
    if (!budgetGate.allowed) {
      res.status(429).json({ error: budgetGate.error });
      return;
    }

    const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
    if (!limitPreview.allowed) {
      res.status(429).json({
        error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки).`,
      });
      return;
    }

    const safeHistory = Array.isArray(history)
      ? history
          .filter(
            (h) =>
              h &&
              (h.role === 'user' || h.role === 'model') &&
              typeof h.text === 'string' &&
              h.text.trim().length > 0,
          )
          .slice(-8)
      : [];

    const chamberActs = await resolveChamberActsForRequest(
      effectiveChamberId,
      accessCheck.idToken,
    );
    const applicableChamberActs = incidentDate
      ? selectActsForIncidentDate(chamberActs, incidentDate).acts
      : chamberActs;
    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    const mentionedExcerpts = extractFollowupSpecificExcerpts(question, applicableChamberActs);
    const systemInstruction = buildFollowupSystemInstruction();
    const userPrompt = buildFollowupUserPrompt({
      caseSummary: typeof caseSummary === 'string' ? caseSummary : '',
      history: safeHistory,
      question,
      matchedExcerptsText: mentionedExcerpts,
    });

    consumeUserDailyRequest(accessCheck.uid, { isOwner });
    initSseResponse(res, abortController);

    try {
      let lastText = '';
      const llmResult = await generateStreamWithRouter(
        {
          system: systemInstruction,
          prompt: userPrompt,
          thinking: 'LOW',
          maxOutputTokens: 2500,
          temperature: 0.3,
          tier: 'main',
          allowExternal,
          signal: abortController.signal,
        },
        {
          onStart: (info) => writeSseEvent(res, 'start', info),
          onChunk: (fullText) => {
            lastText = fullText;
            writeSseEvent(res, 'delta', { text: fullText });
          },
        },
      );

      const finalText = (llmResult.text || lastText).trim();
      const allSegments = flattenActsToSegments(
        applicableChamberActs,
        incidentDate ? true : Boolean(includeArchived),
      );
      // В контекст уточнения реально попали только выдержки, выбранные по текущему вопросу.
      const passedSegments = allSegments.filter((segment) =>
        Boolean(segment.content) && mentionedExcerpts.includes(segment.content),
      );
      const verifiedCitations = finalText
        ? verifyCitationsAgainstPromptContext(finalText, passedSegments, { allArticles: allSegments })
        : [];

      console.log(
        `[LLM usage] route=/api/followup-stream user=${accessCheck.email} aborted=${Boolean(llmResult.aborted)} provider=${llmResult.meta.provider} model=${llmResult.meta.model} input=${llmResult.usage.promptTokens} cached=${llmResult.usage.cachedTokens} output=${llmResult.usage.candidatesTokens} total=${llmResult.usage.totalTokens}`,
      );

      void writeAuditLogEntry(effectiveChamberId, {
        uid: accessCheck.uid,
        userEmail: accessCheck.email,
        mode: llmResult.aborted ? 'followup (прервано)' : 'followup',
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        promptTokens: llmResult.usage.promptTokens,
        cachedTokens: llmResult.usage.cachedTokens,
        candidatesTokens: llmResult.usage.candidatesTokens,
        totalTokens: llmResult.usage.totalTokens,
      });

      await recordUsageSuccess({
        userEmail: accessCheck.email,
        mode: llmResult.aborted ? 'followup (прервано)' : 'followup',
        model: llmResult.meta.model,
        provider: llmResult.meta.provider,
        promptTokens: llmResult.usage.promptTokens,
        cachedTokens: llmResult.usage.cachedTokens,
        candidatesTokens: llmResult.usage.candidatesTokens,
        totalTokens: llmResult.usage.totalTokens,
        hadRateLimit429: Boolean(llmResult.meta.hadRateLimit429),
      });

      writeSseEvent(res, 'done', {
        text: finalText,
        aborted: Boolean(llmResult.aborted),
        verifiedCitations,
        usage: llmResult.usage,
        meta: {
          provider: llmResult.meta.provider,
          providerType: llmResult.meta.providerType,
          model: llmResult.meta.model,
          fallbackUsed: llmResult.meta.fallbackUsed,
          externalUsed: llmResult.meta.externalUsed,
          warning: isOwner ? llmResult.meta.warning : undefined,
        },
      });
      res.end();
    } catch (streamErr) {
      if (streamErr instanceof LlmExhaustedError && streamErr.status === 429) {
        void recordQuotaHit429();
      }
      const status =
        streamErr instanceof LlmClientFatalError || streamErr instanceof LlmExhaustedError
          ? streamErr.status
          : 500;
      const rawMessage = streamErr instanceof Error ? streamErr.message : 'Ошибка уточняющего ответа.';
      const msg = status >= 500 ? 'Внутренняя ошибка сервера. Повторите попытку позже.' : rawMessage;
      if (status >= 500) console.error('Follow-up generation error:', rawMessage);
      writeSseEvent(res, 'error', { error: msg, status });
      res.end();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!res.headersSent) {
      console.error('Follow-up endpoint error:', message);
      res.status(500).json({ error: 'Не удалось обработать уточнение. Повторите попытку позже.' });
    } else {
      writeSseEvent(res, 'error', { error: message, status: 500 });
      res.end();
    }
  }
});

app.get('/api/audit-logs', async (req, res) => {
  const accessCheck = await verifyOwnerAccess(req.headers.authorization, undefined, { sessionId: req.get('X-MiniPVS-Session') });
  if (!accessCheck.ok) {
    res.status(accessCheck.status).json({ error: accessCheck.error });
    return;
  }

  const requestedChamberId =
    typeof req.query.chamberId === 'string' ? req.query.chamberId : '';
  const effectiveChamberId = resolveTargetChamberId(accessCheck, requestedChamberId);

  if (!effectiveChamberId) {
    res.status(400).json({ error: 'Не определена рабочая палата для журнала.' });
    return;
  }

  const limitNum = Number(req.query.limit || 50);
  const data = await readAuditLogsForChamber(effectiveChamberId, limitNum);
  res.json(data);
});

app.post('/api/humanize', async (req, res) => {
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, { sessionId: req.get('X-MiniPVS-Session') });
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const { text = '', chamberId: requestedChamberId = '' } = req.body as {
      text?: string;
      chamberId?: string;
    };
    if (!text || typeof text !== 'string' || text.trim().length < 20) {
      res.status(400).json({ error: 'Передайте текст документа для редактуры стиля.' });
      return;
    }

    if (text.length > 120_000) {
      res.status(400).json({ error: 'Текст документа превышает допустимый размер.' });
      return;
    }

    // Free regex scan first — avoid calling any LLM if text is already clean
    const scan = findProblematicParagraphs(text);
    if (scan.clean) {
      res.json({
        text: text.trim(),
        styleAudit: scan.audit,
        alreadyClean: true,
        message: 'Текст чистый',
        usage: {
          promptTokens: 0,
          candidatesTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
        },
        meta: null,
      });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
    const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
    if (!budgetGate.allowed) {
      res.status(429).json({ error: budgetGate.error });
      return;
    }

    const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
    if (!limitPreview.allowed) {
      res.status(429).json({
        error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки).`,
      });
      return;
    }

    const effectiveChamberId = resolveTargetChamberId(accessCheck, requestedChamberId);
    if (!effectiveChamberId) {
      res.status(400).json({ error: 'Не определена корректная рабочая палата.' });
      return;
    }

    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    const blocksPayload = scan.problematicIndices
      .map(
        (idx) =>
          `<<<P_${idx}>>>\n${scan.paragraphs[idx]}\n<<<END_P_${idx}>>>`,
      )
      .join('\n\n');

    consumeUserDailyRequest(accessCheck.uid, { isOwner });

    const llmResult = await generateWithRouter({
      prompt: `Отредактируй ТОЛЬКО приведённые проблемные абзацы юридического документа, не меняя НИ ОДНОЙ ссылки на статьи, номера НПА, даты, факты, пометки [ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ] и выводы.
Убери нейросетевые клише («стоит отметить», «важно подчеркнуть», «несомненно», «безусловно», «подводя итог»), избыточные длинные тире и пафосные эпитеты, сохранив сухой деловой язык юриста.
Верни каждый абзац строго внутри тех же маркеров <<<P_N>>> ... <<<END_P_N>>> без лишних пояснений.

${blocksPayload}`,
      thinking: 'LOW',
      maxOutputTokens: 2500,
      tier: 'check',
      allowExternal,
    });

    const parsedBlocks = extractRewrittenParagraphBlocks(
      llmResult.text,
      scan.problematicIndices,
    );

    let cleaned = '';
    if (parsedBlocks) {
      cleaned = reassembleParagraphs(scan.paragraphs, parsedBlocks).trim();
    } else if (scan.problematicIndices.length === 1 && llmResult.text.trim()) {
      const fallbackMap = new Map<number, string>([
        [scan.problematicIndices[0], llmResult.text.trim()],
      ]);
      cleaned = reassembleParagraphs(scan.paragraphs, fallbackMap).trim();
    } else {
      cleaned = text.trim();
    }

    const integrityRejected = !hasSameLegalTextIntegrity(text, cleaned);
    if (integrityRejected) {
      // Keep the original document intact, but continue recording provider usage.
      cleaned = text.trim();
    }

    console.log(
      `[LLM usage] route=/api/humanize user=${accessCheck.email} edited=${scan.problematicIndices.length}/${scan.paragraphs.length} provider=${llmResult.meta.provider} model=${llmResult.meta.model} input=${llmResult.usage.promptTokens} cached=${llmResult.usage.cachedTokens} output=${llmResult.usage.candidatesTokens} total=${llmResult.usage.totalTokens}`,
    );

    if (effectiveChamberId) {
      void writeAuditLogEntry(effectiveChamberId, {
        uid: accessCheck.uid,
        userEmail: accessCheck.email,
        mode: 'humanize',
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        promptTokens: llmResult.usage.promptTokens,
        cachedTokens: llmResult.usage.cachedTokens,
        candidatesTokens: llmResult.usage.candidatesTokens,
        totalTokens: llmResult.usage.totalTokens,
      });
    }

    await recordUsageSuccess({
      userEmail: accessCheck.email,
      mode: 'humanize',
      model: llmResult.meta.model,
      provider: llmResult.meta.provider,
      promptTokens: llmResult.usage.promptTokens,
      cachedTokens: llmResult.usage.cachedTokens,
      candidatesTokens: llmResult.usage.candidatesTokens,
      totalTokens: llmResult.usage.totalTokens,
      hadRateLimit429: Boolean(llmResult.meta.hadRateLimit429),
    });

    res.json({
      text: cleaned,
      styleAudit: integrityRejected ? scan.audit : auditAiCliches(cleaned),
      alreadyClean: integrityRejected,
      integrityRejected,
      message: integrityRejected
        ? 'Редактура отклонена: модель изменила ссылку на норму или текст в кавычках. Исходный текст сохранён.'
        : undefined,
      editedParagraphs: integrityRejected ? 0 : scan.problematicIndices.length,
      totalParagraphs: scan.paragraphs.length,
      usage: llmResult.usage,
      meta: {
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        warning: isOwner ? llmResult.meta.warning : undefined,
      },
    });
  } catch (err) {
    if (err instanceof LlmExhaustedError && err.status === 429) {
      void recordQuotaHit429();
    }
    if (err instanceof LlmClientFatalError || err instanceof LlmExhaustedError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error('Humanize endpoint error:', message);
    res.status(500).json({ error: 'Не удалось выполнить редактуру стиля. Повторите попытку позже.' });
  }
});

app.post('/api/verify-citations', async (req, res) => {
  try {
    const accessCheck = await verifyAnalyzeAccess(req.headers.authorization, { sessionId: req.get('X-MiniPVS-Session') });
    if (!accessCheck.ok) {
      res.status(accessCheck.status).json({ error: accessCheck.error });
      return;
    }

    const {
      chamberId: requestedChamberId = '',
      answerText = '',
      writerProvider = '',
      isAutoStrict = false,
      includeArchived = false,
      incidentDate = '',
    } = req.body as {
      chamberId?: string;
      answerText?: string;
      writerProvider?: string;
      isAutoStrict?: boolean;
      includeArchived?: boolean;
      incidentDate?: string;
    };

    if (incidentDate && !isValidIsoLegalDate(incidentDate)) {
      res.status(400).json({ error: 'Дата события должна быть в формате ГГГГ-ММ-ДД.' });
      return;
    }
    if (!answerText || typeof answerText !== 'string' || answerText.trim().length < 20) {
      res.status(400).json({ error: 'Передайте текст ответа для перепроверки ссылок.' });
      return;
    }

    if (answerText.length > 100_000) {
      res.status(400).json({ error: 'Текст ответа превышает допустимый размер.' });
      return;
    }

    const effectiveChamberId = resolveTargetChamberId(accessCheck, requestedChamberId);

    if (!effectiveChamberId) {
      res.status(400).json({ error: 'Не определена рабочая палата для сверки статей.' });
      return;
    }

    const isOwner = accessCheck.isPrimaryOwner || accessCheck.isFullOwner;
    const budgetGate = await checkGlobalDailyBudgetGate(isOwner);
    if (!budgetGate.allowed) {
      res.status(429).json({ error: budgetGate.error });
      return;
    }

    const limitPreview = checkUserDailyLimit(accessCheck.uid, { isOwner });
    if (!limitPreview.allowed) {
      res.status(429).json({
        error: `Достигнут суточный лимит запросов (${limitPreview.limit} в сутки).`,
      });
      return;
    }

    const chamberActs = await resolveChamberActsForRequest(
      effectiveChamberId,
      accessCheck.idToken,
    );

    const applicableChamberActs = incidentDate
      ? selectActsForIncidentDate(chamberActs, incidentDate).acts
      : chamberActs;
    const allSegments = flattenActsToSegments(
      applicableChamberActs,
      incidentDate ? true : includeArchived === true,
    );

    const citedRefs = verifyCitationsAgainstPromptContext(answerText, allSegments, { allArticles: allSegments });
    const foundWithText = citedRefs.filter((c) => c.found && c.matchedContent);

    if (foundWithText.length === 0) {
      res.json({
        items: [],
        meta: null,
        usage: {
          promptTokens: 0,
          candidatesTokens: 0,
          cachedTokens: 0,
          totalTokens: 0,
        },
        message: 'В ответе не найдены статьи из активной базы для содержательной перепроверки.',
      });
      return;
    }

    const allowExternal = await fetchChamberAllowExternalAi(
      accessCheck.idToken,
      effectiveChamberId,
    );

    consumeUserDailyRequest(accessCheck.uid, { isOwner });

    const verifyPrompt = buildCitationVerificationPrompt(answerText, foundWithText);
    let llmResult;
    try {
      llmResult = await generateWithRouter({
        prompt: verifyPrompt,
        thinking: 'MEDIUM',
        maxOutputTokens: 4500,
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: CITATION_CHECK_RESPONSE_SCHEMA,
        tier: 'check',
        allowExternal,
        preferDifferentFromProvider: writerProvider || undefined,
      });
    } catch (err) {
      if (err instanceof LlmClientFatalError && err.status === 400) {
        llmResult = await generateWithRouter({
          prompt: verifyPrompt,
          thinking: 'MEDIUM',
          maxOutputTokens: 4500,
          temperature: 0.1,
          tier: 'check',
          allowExternal,
          preferDifferentFromProvider: writerProvider || undefined,
        });
      } else {
        throw err;
      }
    }

    const items = parseAiVerificationJson(llmResult.text);
    console.log(
      `[LLM usage] route=/api/verify-citations user=${accessCheck.email} checked=${foundWithText.length} items=${items.length} provider=${llmResult.meta.provider} model=${llmResult.meta.model} input=${llmResult.usage.promptTokens} output=${llmResult.usage.candidatesTokens}`,
    );

    void writeAuditLogEntry(effectiveChamberId, {
      uid: accessCheck.uid,
      userEmail: accessCheck.email,
      mode: isAutoStrict ? 'verify (авто)' : 'verify',
      provider: llmResult.meta.provider,
      providerType: llmResult.meta.providerType,
      model: llmResult.meta.model,
      fallbackUsed: llmResult.meta.fallbackUsed,
      externalUsed: llmResult.meta.externalUsed,
      promptTokens: llmResult.usage.promptTokens,
      cachedTokens: llmResult.usage.cachedTokens,
      candidatesTokens: llmResult.usage.candidatesTokens,
      totalTokens: llmResult.usage.totalTokens,
    });

    await recordUsageSuccess({
      userEmail: accessCheck.email,
      mode: isAutoStrict ? 'verify (авто)' : 'verify',
      model: llmResult.meta.model,
      provider: llmResult.meta.provider,
      promptTokens: llmResult.usage.promptTokens,
      cachedTokens: llmResult.usage.cachedTokens,
      candidatesTokens: llmResult.usage.candidatesTokens,
      totalTokens: llmResult.usage.totalTokens,
      hadRateLimit429: Boolean(llmResult.meta.hadRateLimit429),
    });

    res.json({
      items,
      usage: llmResult.usage,
      meta: {
        provider: llmResult.meta.provider,
        providerType: llmResult.meta.providerType,
        model: llmResult.meta.model,
        fallbackUsed: llmResult.meta.fallbackUsed,
        externalUsed: llmResult.meta.externalUsed,
        warning: isOwner ? llmResult.meta.warning : undefined,
      },
      message:
        items.length === 0
          ? 'Модель проверки не выделила спорных утверждений для списка.'
          : undefined,
    });
  } catch (err) {
    if (err instanceof LlmExhaustedError && err.status === 429) {
      void recordQuotaHit429();
    }
    if (err instanceof LlmClientFatalError || err instanceof LlmExhaustedError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error('Citation verification endpoint error:', message);
    res.status(500).json({ error: 'Не удалось выполнить сверку норм. Повторите попытку позже.' });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd && (!isAdminFirestoreConfigured() || !getAdminFirestore())) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT обязателен и должен быть корректно настроен для production.');
  }

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

void startServer().catch((error) => {
  console.error('Mini-PVS startup failed:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
