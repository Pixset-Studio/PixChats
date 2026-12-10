/**
 * Supabase Free Tier Quota Shield
 *
 * Защищает проект от превышения квот бесплатного плана Supabase:
 * 1. Дедупликация (coalescing) одновременных одинаковых GET/HEAD-запросов.
 * 2. Умный микро-кэш чтения REST-таблиц с мгновенной инвалидацией при записи (POST/PATCH/PUT/DELETE).
 * 3. Подавление циклических штормов (anti-loop guard) при повторных вызовах одного URL.
 * 4. Контроль дневного, минутного и 10-секундного бюджета запросов и исходящего трафика (egress).
 * 5. Деградация второстепенного фонового трафика (last_seen, фоновые синки, скрытая вкладка) при приближении к лимиту.
 * 6. Автоматический Circuit Breaker при получении HTTP 429 / 402 / quota-ошибок от Supabase.
 */

export type RequestPriority = 'critical' | 'interactive' | 'background';

export interface QuotaStatsSnapshot {
  dayKey: string;
  requestsToday: number;
  egressBytesToday: number;
  blockedToday: number;
  coalescedToday: number;
  cacheHitsToday: number;
  ecoMode: boolean;
  circuitOpenUntil: number;
}

const STORAGE_KEY = 'pixchats:supabase_quota_guard_v1';

// Безопасные пороги для бесплатного тарифа Supabase (5 GB egress/мес, защита от спайков)
export const QUOTA_LIMITS = {
  BURST_WINDOW_MS: 10_000,
  BURST_SOFT_MAX: 22,
  BURST_HARD_MAX: 38,
  MINUTE_WINDOW_MS: 60_000,
  MINUTE_SOFT_MAX: 55,
  MINUTE_HARD_MAX: 95,
  DAILY_SOFT_REQUESTS: 1_800,
  DAILY_HARD_REQUESTS: 3_200,
  DAILY_SOFT_EGRESS_BYTES: 18 * 1024 * 1024, // 18 МБ / день на клиента -> с запасом для >150 пользователей на 5 ГБ Free Tier
  DAILY_HARD_EGRESS_BYTES: 34 * 1024 * 1024, // 34 МБ / день жёсткий стоп для фоновых/тяжёлых загрузок
  LOOP_WINDOW_MS: 8_000,
  LOOP_MAX_HITS: 6,
  MIN_LAST_SEEN_PATCH_INTERVAL_MS: 120_000,
  MAX_CACHE_ENTRIES: 120,
  MAX_CACHEABLE_BODY_BYTES: 512 * 1024,
} as const;

const TABLE_CACHE_TTL_MS: Record<string, number> = {
  profiles: 15_000,
  chats: 15_000,
  chat_mutes: 20_000,
  banned_ips: 30_000,
  banned_usernames: 30_000,
  chat_members: 10_000,
  friendships: 10_000,
  blocked_users: 15_000,
  chat_read_state: 5_000,
  message_reactions: 5_000,
  messages: 3_000,
  message_reports: 15_000,
  system_status_checks: 30_000,
  admin_audit_log: 15_000,
};

interface CachedResponseEntry {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: ArrayBuffer;
  table: string | null;
  storedAt: number;
  ttlMs: number;
}

interface QuotaPersistState {
  dayKey: string;
  requestsToday: number;
  egressBytesToday: number;
  blockedToday: number;
  coalescedToday: number;
  cacheHitsToday: number;
  circuitOpenUntil: number;
  consecutiveLimitHits: number;
}

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function createInitialState(): QuotaPersistState {
  return {
    dayKey: getTodayKey(),
    requestsToday: 0,
    egressBytesToday: 0,
    blockedToday: 0,
    coalescedToday: 0,
    cacheHitsToday: 0,
    circuitOpenUntil: 0,
    consecutiveLimitHits: 0,
  };
}

let state: QuotaPersistState = createInitialState();
let stateLoaded = false;

const inflightGets = new Map<string, Promise<Response>>();
const microCache = new Map<string, CachedResponseEntry>();
const recentRequestTimestamps: number[] = [];
const urlHitTimestamps = new Map<string, number[]>();
let lastLastSeenPatchAt = 0;

function loadStateOnce(): void {
  const today = getTodayKey();
  if (stateLoaded && state.dayKey === today) return;
  stateLoaded = true;
  if (typeof window === 'undefined') {
    if (state.dayKey !== today) state = createInitialState();
    return;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<QuotaPersistState>;
      if (parsed && parsed.dayKey === today) {
        state = {
          dayKey: today,
          requestsToday: Number(parsed.requestsToday) || 0,
          egressBytesToday: Number(parsed.egressBytesToday) || 0,
          blockedToday: Number(parsed.blockedToday) || 0,
          coalescedToday: Number(parsed.coalescedToday) || 0,
          cacheHitsToday: Number(parsed.cacheHitsToday) || 0,
          circuitOpenUntil: Number(parsed.circuitOpenUntil) || 0,
          consecutiveLimitHits: Number(parsed.consecutiveLimitHits) || 0,
        };
        return;
      }
    }
  } catch {}
  state = createInitialState();
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePersistState(): void {
  if (typeof window === 'undefined') return;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {}
  }, 1500);
}

function extractUrlString(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url;
  return String(input);
}

function extractMethod(input: RequestInfo | URL, init?: RequestInit): string {
  const m = init?.method || (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET');
  return String(m || 'GET').toUpperCase();
}

function extractHeader(headersInit: HeadersInit | undefined, name: string): string {
  if (!headersInit) return '';
  const target = name.toLowerCase();
  if (typeof Headers !== 'undefined' && headersInit instanceof Headers) {
    return headersInit.get(name) || '';
  }
  if (Array.isArray(headersInit)) {
    for (const [k, v] of headersInit) {
      if (String(k).toLowerCase() === target) return String(v);
    }
    return '';
  }
  for (const [k, v] of Object.entries(headersInit as Record<string, string>)) {
    if (k.toLowerCase() === target) return String(v);
  }
  return '';
}

function extractRestTable(urlStr: string): string | null {
  try {
    const u = new URL(urlStr, 'https://localhost');
    const match = u.pathname.match(/\/rest\/v1\/([a-zA-Z0-9_]+)/);
    if (!match) return null;
    if (match[1] === 'rpc') return null;
    return match[1];
  } catch {
    return null;
  }
}

function extractBodyText(init?: RequestInit): string {
  if (!init?.body) return '';
  if (typeof init.body === 'string') return init.body;
  return '';
}

export function classifySupabaseRequest(
  urlStr: string,
  method: string,
  init?: RequestInit
): RequestPriority {
  const lower = urlStr.toLowerCase();

  // Критически важные операции авторизации и безопасности
  if (
    lower.includes('/auth/v1/token') ||
    lower.includes('/auth/v1/signup') ||
    lower.includes('/auth/v1/otp') ||
    lower.includes('/auth/v1/recover') ||
    lower.includes('/auth/v1/logout')
  ) {
    return 'critical';
  }

  // Запись/удаление сообщений, чатов, жалоб, банов — пользовательские действия
  if (method !== 'GET' && method !== 'HEAD') {
    const table = extractRestTable(urlStr);
    const bodyText = extractBodyText(init);

    // Патч только last_seen — второстепенный фон
    if (table === 'profiles' && bodyText.includes('"last_seen"') && bodyText.length < 90) {
      return 'background';
    }
    if (table === 'chat_read_state' || table === 'system_status_checks' || table === 'app_error_logs') {
      return 'background';
    }
    if (
      table === 'messages' ||
      table === 'chats' ||
      table === 'chat_members' ||
      table === 'friendships' ||
      table === 'blocked_users' ||
      table === 'message_reports' ||
      table === 'banned_ips' ||
      lower.includes('/rest/v1/rpc/') ||
      lower.includes('/storage/v1/object/')
    ) {
      return 'critical';
    }
    return 'interactive';
  }

  // Фоновые широкие выборки (истории, премиум-манифест, системные проверки)
  if (
    lower.includes('public_signed_prekey=like.') ||
    lower.includes('signed_prekey_signature=like.') ||
    lower.includes('/rest/v1/system_status_checks') ||
    lower.includes('/rest/v1/app_error_logs')
  ) {
    return 'background';
  }

  // Неактивная фоновая вкладка на обычном чтении не должна тратить квоту
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && lower.includes('/rest/v1/')) {
    return 'background';
  }

  return 'interactive';
}

function pruneTimestamps(now: number): void {
  const cutoff = now - QUOTA_LIMITS.MINUTE_WINDOW_MS;
  while (recentRequestTimestamps.length > 0 && recentRequestTimestamps[0] < cutoff) {
    recentRequestTimestamps.shift();
  }
}

function createShieldErrorResponse(reason: string, status = 429): Response {
  const payload = JSON.stringify({
    code: 'PIXCHATS_QUOTA_SHIELD',
    message: reason,
    hint: 'Запрос остановлен локальной защитой квот Supabase Free Tier',
  });
  return new Response(payload, {
    status,
    statusText: 'Too Many Requests',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-PixChats-Quota-Shield': reason,
    },
  });
}

function buildResponseFromCache(entry: CachedResponseEntry): Response {
  return new Response(entry.body.slice(0), {
    status: entry.status,
    statusText: entry.statusText,
    headers: entry.headers,
  });
}

export function invalidateQuotaCacheForTable(table?: string | null): void {
  if (!table) {
    microCache.clear();
    return;
  }
  for (const [k, entry] of microCache.entries()) {
    if (entry.table === table) {
      microCache.delete(k);
    }
  }
}

export function getQuotaGuardSnapshot(): QuotaStatsSnapshot {
  loadStateOnce();
  const ecoMode =
    state.requestsToday >= QUOTA_LIMITS.DAILY_SOFT_REQUESTS ||
    state.egressBytesToday >= QUOTA_LIMITS.DAILY_SOFT_EGRESS_BYTES ||
    Date.now() < state.circuitOpenUntil;

  return {
    dayKey: state.dayKey,
    requestsToday: state.requestsToday,
    egressBytesToday: state.egressBytesToday,
    blockedToday: state.blockedToday,
    coalescedToday: state.coalescedToday,
    cacheHitsToday: state.cacheHitsToday,
    ecoMode,
    circuitOpenUntil: state.circuitOpenUntil,
  };
}

export function resetQuotaGuardForTests(): void {
  state = createInitialState();
  stateLoaded = true;
  inflightGets.clear();
  microCache.clear();
  recentRequestTimestamps.length = 0;
  urlHitTimestamps.clear();
  lastLastSeenPatchAt = 0;
}

function isSupabaseQuotaOrRateLimitResponse(res: Response, bodyPreview: string): boolean {
  if (res.status === 429 || res.status === 402) return true;
  if (res.status === 503 || res.status === 500) {
    const low = bodyPreview.toLowerCase();
    return (
      low.includes('quota') ||
      low.includes('egress') ||
      low.includes('rate limit') ||
      low.includes('too many requests') ||
      low.includes('exceeded')
    );
  }
  return false;
}

/**
 * Создаёт обёртку над fetch для Supabase-клиента с полной защитой квот Free Tier.
 */
export function createGuardedSupabaseFetch(
  baseFetch?: typeof fetch
): typeof fetch {
  const rawFetch: typeof fetch =
    baseFetch ||
    ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    loadStateOnce();

    const now = Date.now();
    const urlStr = extractUrlString(input);
    const method = extractMethod(input, init);
    const table = extractRestTable(urlStr);
    const priority = classifySupabaseRequest(urlStr, method, init);
    const authHeader = extractHeader(init?.headers, 'authorization');
    const authSuffix = authHeader ? authHeader.slice(-12) : 'anon';
    const preferHeader = extractHeader(init?.headers, 'prefer');
    const cacheKey = `${method}:${urlStr}:${preferHeader}:${authSuffix}`;

    // 1. Инвалидация кэша при любой мутации таблицы
    if (method !== 'GET' && method !== 'HEAD') {
      if (table) {
        invalidateQuotaCacheForTable(table);
      }

      // Жёсткий троттлинг фоновых патчей last_seen (макс 1 раз в 120 сек)
      if (table === 'profiles') {
        const bodyText = extractBodyText(init);
        if (bodyText.includes('"last_seen"') && bodyText.length < 90) {
          if (now - lastLastSeenPatchAt < QUOTA_LIMITS.MIN_LAST_SEEN_PATCH_INTERVAL_MS) {
            state.blockedToday++;
            schedulePersistState();
            return new Response(null, { status: 204, headers: { 'X-PixChats-Quota-Shield': 'last-seen-throttled' } });
          }
          lastLastSeenPatchAt = now;
        }
      }
    }

    // 2. Микро-кэш для GET/HEAD запросов к PostgREST
    const isCacheableGet = (method === 'GET' || method === 'HEAD') && Boolean(table && TABLE_CACHE_TTL_MS[table]);
    const cachedEntry = isCacheableGet ? microCache.get(cacheKey) : undefined;
    if (cachedEntry && now - cachedEntry.storedAt <= cachedEntry.ttlMs) {
      state.cacheHitsToday++;
      schedulePersistState();
      return buildResponseFromCache(cachedEntry);
    }

    // 3. Дедупликация одновременных одинаковых GET/HEAD запросов (включая /auth/v1/user)
    if (method === 'GET' || method === 'HEAD') {
      const existingInflight = inflightGets.get(cacheKey);
      if (existingInflight) {
        state.coalescedToday++;
        schedulePersistState();
        const sharedResponse = await existingInflight;
        return sharedResponse.clone();
      }
    }

    // 4. Circuit Breaker при сработавшем 429/402 от Supabase
    if (now < state.circuitOpenUntil && priority !== 'critical') {
      state.blockedToday++;
      schedulePersistState();
      if (cachedEntry) {
        return buildResponseFromCache(cachedEntry);
      }
      return createShieldErrorResponse('supabase-circuit-open');
    }

    // 5. Проверка минутного, burst и дневного бюджета
    pruneTimestamps(now);
    const burstCount = recentRequestTimestamps.filter((ts) => now - ts < QUOTA_LIMITS.BURST_WINDOW_MS).length;
    const minuteCount = recentRequestTimestamps.length;
    const isEco =
      state.requestsToday >= QUOTA_LIMITS.DAILY_SOFT_REQUESTS ||
      state.egressBytesToday >= QUOTA_LIMITS.DAILY_SOFT_EGRESS_BYTES;

    if (priority === 'background') {
      if (
        isEco ||
        burstCount >= QUOTA_LIMITS.BURST_SOFT_MAX ||
        minuteCount >= QUOTA_LIMITS.MINUTE_SOFT_MAX
      ) {
        state.blockedToday++;
        schedulePersistState();
        if (cachedEntry) return buildResponseFromCache(cachedEntry);
        return createShieldErrorResponse('eco-background-shed');
      }
    }

    if (priority === 'interactive') {
      if (
        burstCount >= QUOTA_LIMITS.BURST_HARD_MAX ||
        minuteCount >= QUOTA_LIMITS.MINUTE_HARD_MAX ||
        state.requestsToday >= QUOTA_LIMITS.DAILY_HARD_REQUESTS ||
        state.egressBytesToday >= QUOTA_LIMITS.DAILY_HARD_EGRESS_BYTES
      ) {
        state.blockedToday++;
        schedulePersistState();
        if (cachedEntry) return buildResponseFromCache(cachedEntry);
        return createShieldErrorResponse('daily-or-rate-hard-limit');
      }
    }

    // 6. Anti-loop guard (одинаковый URL за 8 секунд более N раз)
    if (method === 'GET' && !urlStr.includes('/auth/v1/')) {
      const hits = (urlHitTimestamps.get(cacheKey) || []).filter(
        (ts) => now - ts < QUOTA_LIMITS.LOOP_WINDOW_MS
      );
      if (hits.length >= QUOTA_LIMITS.LOOP_MAX_HITS) {
        state.blockedToday++;
        schedulePersistState();
        if (cachedEntry) return buildResponseFromCache(cachedEntry);
        return createShieldErrorResponse('anti-loop-guard');
      }
      hits.push(now);
      urlHitTimestamps.set(cacheKey, hits);
      if (urlHitTimestamps.size > 150) {
        const firstKey = urlHitTimestamps.keys().next().value;
        if (firstKey) urlHitTimestamps.delete(firstKey);
      }
    }

    // 7. Выполняем реальный сетевой запрос с отслеживанием трафика и ошибок квот
    recentRequestTimestamps.push(now);
    state.requestsToday++;
    schedulePersistState();

    const executeNetworkCall = async (): Promise<Response> => {
      const res = await rawFetch(input, init);
      const cloneForInspect = res.clone();

      let byteSize = Number(res.headers.get('content-length') || 0);
      let bodyBuffer: ArrayBuffer | null = null;
      let previewText = '';

      if (res.status >= 400 || isCacheableGet || !byteSize) {
        try {
          bodyBuffer = await cloneForInspect.arrayBuffer();
          byteSize = bodyBuffer.byteLength;
          if (res.status >= 400 && byteSize > 0 && byteSize < 4096) {
            previewText = new TextDecoder().decode(bodyBuffer);
          }
        } catch {}
      }

      if (byteSize > 0) {
        state.egressBytesToday += byteSize;
      }

      if (isSupabaseQuotaOrRateLimitResponse(res, previewText)) {
        state.consecutiveLimitHits = Math.min(state.consecutiveLimitHits + 1, 5);
        const retryHeaderSec = Number(res.headers.get('retry-after') || 0);
        const cooldownMs =
          retryHeaderSec > 0
            ? Math.min(300_000, retryHeaderSec * 1000)
            : Math.min(180_000, 15_000 * Math.pow(2, state.consecutiveLimitHits - 1));
        state.circuitOpenUntil = Date.now() + cooldownMs;
      } else if (res.ok && state.consecutiveLimitHits > 0) {
        state.consecutiveLimitHits = 0;
      }

      if (
        isCacheableGet &&
        table &&
        res.ok &&
        bodyBuffer &&
        bodyBuffer.byteLength <= QUOTA_LIMITS.MAX_CACHEABLE_BODY_BYTES
      ) {
        const headers: [string, string][] = [];
        res.headers.forEach((v, k) => headers.push([k, v]));
        if (microCache.size >= QUOTA_LIMITS.MAX_CACHE_ENTRIES) {
          const oldestKey = microCache.keys().next().value;
          if (oldestKey) microCache.delete(oldestKey);
        }
        microCache.set(cacheKey, {
          status: res.status,
          statusText: res.statusText,
          headers,
          body: bodyBuffer,
          table,
          storedAt: Date.now(),
          ttlMs: TABLE_CACHE_TTL_MS[table],
        });
      }

      schedulePersistState();
      return res;
    };

    if (method === 'GET' || method === 'HEAD') {
      const promise = executeNetworkCall();
      inflightGets.set(cacheKey, promise);
      try {
        const res = await promise;
        return res.clone();
      } finally {
        inflightGets.delete(cacheKey);
      }
    }

    return executeNetworkCall();
  };
}
