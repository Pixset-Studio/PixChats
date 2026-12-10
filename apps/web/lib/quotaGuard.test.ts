import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGuardedSupabaseFetch,
  getQuotaGuardSnapshot,
  QUOTA_LIMITS,
  resetQuotaGuardForTests,
} from '../../../packages/core/src/quotaGuard';

describe('Supabase Free Tier Quota Shield', () => {
  beforeEach(() => {
    resetQuotaGuardForTests();
  });

  it('coalesces concurrent identical GET requests and serves repeated reads from micro-cache', async () => {
    let networkCalls = 0;
    const guardedFetch = createGuardedSupabaseFetch(async () => {
      networkCalls++;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(JSON.stringify([{ id: 'u1', display_name: 'Alice' }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const url = 'https://kibhezfpafhitcvpkquu.supabase.co/rest/v1/profiles?select=id,display_name&id=eq.u1';

    // 3 одновременных одинаковых запроса должны слиться в 1 сетевой вызов
    const [r1, r2, r3] = await Promise.all([
      guardedFetch(url, { method: 'GET' }),
      guardedFetch(url, { method: 'GET' }),
      guardedFetch(url, { method: 'GET' }),
    ]);

    assert.equal(networkCalls, 1);
    assert.equal(await r1.text(), await r2.text());
    assert.equal(r3.status, 200);

    // Повторный запрос сразу после ответа должен обслужиться из микро-кэша (0 сетевых вызовов)
    const r4 = await guardedFetch(url, { method: 'GET' });
    assert.equal(networkCalls, 1);
    const parsed = await r4.json();
    assert.equal(parsed[0].id, 'u1');

    // После PATCH-записи в ту же таблицу кэш автоматически инвалидируется
    await guardedFetch('https://kibhezfpafhitcvpkquu.supabase.co/rest/v1/profiles?id=eq.u1', {
      method: 'PATCH',
      body: JSON.stringify({ display_name: 'Alice 2' }),
    });
    assert.equal(networkCalls, 2);

    await guardedFetch(url, { method: 'GET' });
    assert.equal(networkCalls, 3);
  });

  it('throttles background last_seen patches and blocks runaway identical GET loops', async () => {
    let networkCalls = 0;
    const guardedFetch = createGuardedSupabaseFetch(async () => {
      networkCalls++;
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const lastSeenUrl = 'https://kibhezfpafhitcvpkquu.supabase.co/rest/v1/profiles?id=eq.u1';
    await guardedFetch(lastSeenUrl, {
      method: 'PATCH',
      body: JSON.stringify({ last_seen: '2026-12-10T10:00:00Z' }),
    });
    const blockedLastSeen = await guardedFetch(lastSeenUrl, {
      method: 'PATCH',
      body: JSON.stringify({ last_seen: '2026-12-10T10:00:05Z' }),
    });
    assert.equal(networkCalls, 1);
    assert.equal(blockedLastSeen.status, 204);

    // Имитируем цикл без кэша (например, к некэшируемому rpc GET / custom endpoint)
    let blockedCount = 0;
    for (let i = 0; i < QUOTA_LIMITS.LOOP_MAX_HITS + 3; i++) {
      const res = await guardedFetch('https://kibhezfpafhitcvpkquu.supabase.co/rest/v1/rpc/ping_test', {
        method: 'GET',
      });
      if (res.status === 429) blockedCount++;
    }
    assert.ok(blockedCount >= 3);
    assert.ok(getQuotaGuardSnapshot().blockedToday >= 4);
  });

  it('opens circuit breaker on Supabase 429 and sheds background reads while allowing critical message sends', async () => {
    let callCount = 0;
    const guardedFetch = createGuardedSupabaseFetch(async (input) => {
      callCount++;
      const url = String(input);
      if (url.includes('trigger_429')) {
        return new Response(JSON.stringify({ message: 'Too many requests' }), {
          status: 429,
          headers: { 'Retry-After': '30' },
        });
      }
      return new Response(JSON.stringify([{ id: 'msg1' }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await guardedFetch('https://kibhezfpafhitcvpkquu.supabase.co/rest/v1/messages?trigger_429=1', {
      method: 'GET',
    });

    const snap = getQuotaGuardSnapshot();
    assert.equal(snap.ecoMode, true);
    assert.ok(snap.circuitOpenUntil > Date.now());

    const callsBeforeBackground = callCount;
    const bgRes = await guardedFetch(
      'https://kibhezfpafhitcvpkquu.supabase.co/rest/v1/profiles?public_signed_prekey=like.pxadm*',
      { method: 'GET' }
    );
    assert.equal(bgRes.status, 429);
    assert.equal(callCount, callsBeforeBackground);

    // Критическая отправка сообщения пользователем по-прежнему пропускается
    const critRes = await guardedFetch('https://kibhezfpafhitcvpkquu.supabase.co/rest/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ chat_id: 'c1', ciphertext: 'abc' }),
    });
    assert.equal(critRes.status, 200);
    assert.equal(callCount, callsBeforeBackground + 1);
  });
});
