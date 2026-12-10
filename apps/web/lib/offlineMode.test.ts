import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  getItem(k: string): string | null {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
}

const memStorage = new MemoryStorage();
const dispatchedEvents: string[] = [];

(globalThis as any).window = {
  localStorage: memStorage,
  dispatchEvent: (ev: { type?: string }) => {
    if (ev?.type) dispatchedEvents.push(ev.type);
    return true;
  },
};
(globalThis as any).localStorage = memStorage;
(globalThis as any).CustomEvent = class {
  type: string;
  detail: unknown;
  constructor(type: string, init?: { detail?: unknown }) {
    this.type = type;
    this.detail = init?.detail;
  }
};

import {
  isBrowserOffline,
  isNetworkOrOfflineError,
  hasStoredSupabaseAuthSession,
  setCachedCurrentProfile,
  getCachedCurrentProfile,
  getCurrentProfile,
  hasActiveSession,
} from '../../../packages/core/src/auth';
import {
  getChatListCache,
  setChatListCache,
  clearChatListCache,
  clearUnreadInChatListCache,
} from './chatListCache';
import {
  saveOfflineMessages,
  getOfflineMessages,
  queueOfflineMessage,
  getOfflineQueue,
  removeOfflineQueuedMessage,
  saveOfflineChatMeta,
  getOfflineChatMeta,
} from './offlineMessagesStore';

const SAMPLE_PROFILE = {
  id: 'user-1',
  username: 'offline_tester',
  display_name: 'Offline Tester',
  bio: null,
  avatar_url: null,
  role: 'user',
  is_verified: false,
  verified_at: null,
  is_pixset_employee: false,
  banned_until: null,
  banned_permanently: false,
  frozen: false,
  privacy_who_can_message: 'everyone',
  privacy_show_last_seen: 'everyone',
  privacy_who_can_add_to_groups: 'everyone',
  last_seen: null,
  theme: 'pixchats',
  created_at: '2026-01-01T00:00:00.000Z',
  public_identity_key: null,
  public_signed_prekey: null,
  signed_prekey_signature: null,
} as any;

function setOnlineState(onLine: boolean) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine },
    configurable: true,
    writable: true,
  });
}

beforeEach(() => {
  memStorage.clear();
  dispatchedEvents.length = 0;
  setOnlineState(true);
  setCachedCurrentProfile(null);
  clearChatListCache();
});

test('Offline auth preserves cached profile and active session when browser is offline', async () => {
  setCachedCurrentProfile(SAMPLE_PROFILE);
  memStorage.setItem(
    'sb-kibhezfpafhitcvpkquu-auth-token',
    JSON.stringify({ access_token: 'expired-jwt', refresh_token: 'refresh-123', user: { id: 'user-1' } })
  );

  setOnlineState(false);

  assert.equal(isBrowserOffline(), true);
  assert.equal(hasStoredSupabaseAuthSession(), true);
  assert.equal(await hasActiveSession(), true);

  const prof = await getCurrentProfile(true);
  assert.equal(prof?.id, 'user-1');
  assert.equal(getCachedCurrentProfile()?.username, 'offline_tester');
});

test('isNetworkOrOfflineError detects fetch/network failures even if navigator.onLine is true', () => {
  setOnlineState(true);
  assert.equal(isNetworkOrOfflineError(new TypeError('Failed to fetch')), true);
  assert.equal(
    isNetworkOrOfflineError({ name: 'AuthRetryableFetchError', message: 'Load failed', status: 0 }),
    true
  );
  assert.equal(isNetworkOrOfflineError({ name: 'AuthApiError', message: 'Invalid login credentials', status: 400 }), false);
});

test('chatListCache persists across memory clears and clears unread safely', () => {
  setCachedCurrentProfile(SAMPLE_PROFILE);
  setChatListCache({
    profile: SAMPLE_PROFILE,
    chats: [
      {
        id: 'chat-1',
        type: 'direct',
        title: null,
        description: null,
        username: null,
        avatar_url: null,
        visibility: 'private',
        created_by: 'user-1',
        created_at: '2026-01-01T00:00:00.000Z',
        is_verified: false,
        pinned_message_id: null,
        direct_pair_key: 'user-1:user-2',
      },
    ],
    previews: {},
    partners: {},
    unreadCounts: { 'chat-1': 4 },
    muteStates: {},
    partnerLastRead: { 'chat-1': '2026-01-01T10:00:00.000Z' },
  });

  const cached = getChatListCache();
  assert.equal(cached?.chats.length, 1);
  assert.equal(cached?.unreadCounts['chat-1'], 4);

  clearUnreadInChatListCache('chat-1');
  assert.equal(getChatListCache()?.unreadCounts['chat-1'], 0);
});

test('offlineMessagesStore saves metadata, messages, and manages outgoing queue', () => {
  saveOfflineChatMeta('chat-42', {
    chat: {
      id: 'chat-42',
      type: 'group',
      title: 'Offline Group',
      description: null,
      username: null,
      avatar_url: null,
      visibility: 'private',
      created_by: 'user-1',
      created_at: '2026-01-01T00:00:00.000Z',
      is_verified: false,
      pinned_message_id: null,
      direct_pair_key: null,
    },
    memberCount: 7,
    myRole: 'admin',
    updatedAt: Date.now(),
  });
  const meta = getOfflineChatMeta('chat-42');
  assert.equal(meta?.chat.title, 'Offline Group');
  assert.equal(meta?.memberCount, 7);

  saveOfflineMessages('chat-42', [
    {
      id: 'msg-1',
      chat_id: 'chat-42',
      sender_id: 'user-1',
      text: 'Привет офлайн',
      message_type: 'text',
      media_path: null,
      caption: null,
      caption_position: 'below',
      sent_at: '2026-01-01T12:00:00.000Z',
      reply_to_id: null,
      edited_at: null,
      is_deleted: false,
      forwarded_from_chat_id: null,
    },
  ]);
  assert.equal(getOfflineMessages('chat-42').length, 1);

  queueOfflineMessage({
    id: 'offline-1',
    chatId: 'chat-42',
    text: 'Жду сеть',
    createdAt: Date.now(),
  });
  assert.equal(getOfflineQueue().length, 1);

  removeOfflineQueuedMessage('offline-1');
  assert.equal(getOfflineQueue().length, 0);
});
