import { getCachedCurrentProfile } from '@pixchats/core';
import type { Chat, Profile, Message, MuteState } from '@pixchats/core';

/**
 * Кэш списка чатов в памяти и localStorage.
 * Позволяет списку чатов мгновенно открываться при переходах, перезагрузке страницы и в полном офлайн-режиме.
 */
export interface ChatListCache {
  profile: Profile;
  chats: Chat[];
  previews: Record<string, Message>;
  partners: Record<string, Profile>;
  unreadCounts: Record<string, number>;
  muteStates: Record<string, MuteState>;
  partnerLastRead?: Record<string, string>;
  fetchedAt?: number;
}

const STORAGE_KEY = 'pixchats:chat_list_cache_v1';
let cache: ChatListCache | null = null;
let memoryFetchedAt = 0;

function stripOversizedAvatar(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('data:') && url.length > 32_768) return null;
  return url;
}

function buildCompactCacheForStorage(value: ChatListCache): ChatListCache {
  const compactChats = value.chats.slice(0, 120).map((c) => ({
    ...c,
    avatar_url: stripOversizedAvatar(c.avatar_url),
  }));
  const compactPartners: Record<string, Profile> = {};
  for (const [k, p] of Object.entries(value.partners || {})) {
    compactPartners[k] = {
      ...p,
      avatar_url: stripOversizedAvatar(p.avatar_url),
    };
  }
  const compactPreviews: Record<string, Message> = {};
  for (const [k, m] of Object.entries(value.previews || {})) {
    compactPreviews[k] = {
      ...m,
      media_path: stripOversizedAvatar(m.media_path),
    };
  }
  return {
    ...value,
    profile: {
      ...value.profile,
      avatar_url: stripOversizedAvatar(value.profile?.avatar_url),
    },
    chats: compactChats,
    partners: compactPartners,
    previews: compactPreviews,
  };
}

function persistCacheToStorage(value: ChatListCache): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(buildCompactCacheForStorage(value)));
    } catch {}
  }
}

export function getChatListCache(): ChatListCache | null {
  if (cache) return cache;
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ChatListCache;
    if (!parsed || !parsed.profile?.id || !Array.isArray(parsed.chats)) return null;
    const activeCachedProfile = getCachedCurrentProfile();
    if (activeCachedProfile && activeCachedProfile.id !== parsed.profile.id) {
      return null;
    }
    cache = parsed;
    return cache;
  } catch {
    return null;
  }
}

export function isChatListCacheFresh(maxAgeMs = 90_000): boolean {
  const current = getChatListCache();
  if (!current || !memoryFetchedAt) return false;
  return Date.now() - memoryFetchedAt < maxAgeMs;
}

export function setChatListCache(value: ChatListCache, markFresh = true): void {
  const now = Date.now();
  cache = {
    ...value,
    fetchedAt: value.fetchedAt ?? now,
  };
  if (markFresh) {
    memoryFetchedAt = now;
  }
  persistCacheToStorage(cache);
}

/** Вызывать при выходе из аккаунта, чтобы следующий пользователь не увидел чужой список. */
export function clearChatListCache(): void {
  cache = null;
  memoryFetchedAt = 0;
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
  }
}

/** Мгновенно обнуляет счётчик непрочитанных для указанного чата в кэше списка чатов. */
export function clearUnreadInChatListCache(chatId: string): void {
  const current = getChatListCache();
  if (!current || !chatId) return;
  if (current.unreadCounts && current.unreadCounts[chatId]) {
    cache = {
      ...current,
      unreadCounts: {
        ...current.unreadCounts,
        [chatId]: 0,
      },
    };
    persistCacheToStorage(cache);
  }
}
