/**
 * offlineMessagesStore.ts — 100% Офлайн-доступ к истории сообщений и метаданным чатов PixChats.
 * Сохраняет историю сообщений, метаданные чатов и очередь исходящих сообщений в localStorage устройства,
 * что позволяет свободно открывать чаты, читать переписки и отправлять сообщения без интернета.
 */

import type { Chat, Message, Profile } from '@pixchats/core';

export interface OfflineQueuedMessage {
  id: string;
  chatId: string;
  text: string;
  replyToId?: string;
  mediaPath?: string;
  caption?: string;
  messageType?: string;
  createdAt: number;
}

export interface OfflineChatMeta {
  chat: Chat;
  otherProfile?: Profile | null;
  memberCount?: number;
  myRole?: string | null;
  partnerLastReadAt?: string | null;
  senderProfiles?: Record<string, Profile>;
  updatedAt: number;
}

const MESSAGES_KEY_PREFIX = 'pixchats:offline_messages:';
const CHAT_META_KEY_PREFIX = 'pixchats:offline_chat_meta:';
const QUEUE_KEY = 'pixchats:offline_outgoing_queue';

export function saveOfflineMessages(chatId: string, messages: Message[]): void {
  if (typeof window === 'undefined' || !chatId) return;
  try {
    // Сохраняем последние 250 сообщений чата для офлайн чтения
    const sliced = messages.slice(-250);
    localStorage.setItem(`${MESSAGES_KEY_PREFIX}${chatId}`, JSON.stringify(sliced));
  } catch {}
}

export function getOfflineMessages(chatId: string): Message[] {
  if (typeof window === 'undefined' || !chatId) return [];
  try {
    const raw = localStorage.getItem(`${MESSAGES_KEY_PREFIX}${chatId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

export function removeOfflineMessageById(chatId: string, messageId: string): void {
  if (typeof window === 'undefined' || !chatId || !messageId) return;
  const current = getOfflineMessages(chatId);
  const next = current.filter((m) => m.id !== messageId);
  if (next.length !== current.length) {
    saveOfflineMessages(chatId, next);
  }
}

export function saveOfflineChatMeta(chatId: string, meta: OfflineChatMeta): void {
  if (typeof window === 'undefined' || !chatId || !meta?.chat) return;
  try {
    localStorage.setItem(`${CHAT_META_KEY_PREFIX}${chatId}`, JSON.stringify(meta));
  } catch {}
}

export function getOfflineChatMeta(chatId: string): OfflineChatMeta | null {
  if (typeof window === 'undefined' || !chatId) return null;
  try {
    const raw = localStorage.getItem(`${CHAT_META_KEY_PREFIX}${chatId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OfflineChatMeta;
    if (parsed?.chat?.id) return parsed;
  } catch {}
  return null;
}

export function queueOfflineMessage(item: OfflineQueuedMessage): void {
  if (typeof window === 'undefined') return;
  try {
    const queue = getOfflineQueue();
    if (!queue.some((q) => q.id === item.id)) {
      queue.push(item);
      localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
      window.dispatchEvent(new CustomEvent('pixchats:offline_queue_changed'));
    }
  } catch {}
}

export function getOfflineQueue(): OfflineQueuedMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

export function removeOfflineQueuedMessage(id: string): void {
  if (typeof window === 'undefined' || !id) return;
  try {
    const next = getOfflineQueue().filter((item) => item.id !== id);
    localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('pixchats:offline_queue_changed'));
  } catch {}
}

export function clearOfflineQueue(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(QUEUE_KEY);
}
