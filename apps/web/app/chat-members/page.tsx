'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  getCurrentProfile,
  getChatMembers,
  getSupabaseClient,
  getMyChatRole,
  getFriends,
  addMemberToChat,
  removeMember,
} from '@pixchats/core';
import type { Chat, Profile } from '@pixchats/core';
import { UserRow } from '../../components/UserRow';
import { DesktopShell } from '../../components/DesktopShell';
import { isBanned } from '../../lib/ban';
import { Loading } from '../../components/Loading';
import { BackIcon, PlusIcon } from '../../components/Icons';
import { getChatListCache } from '../../lib/chatListCache';
import { getOfflineChatMeta } from '../../lib/offlineMessagesStore';

function ChatMembersInner() {
  const searchParams = useSearchParams();
  const chatId = searchParams.get('id') ?? '';
  const router = useRouter();
  const [me, setMe] = useState<Profile | null>(null);
  const [chat, setChat] = useState<Chat | null>(null);
  const [chatNotFound, setChatNotFound] = useState(false);
  const [members, setMembers] = useState<Profile[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [friendsToAdd, setFriendsToAdd] = useState<Profile[]>([]);
  const [showAddPanel, setShowAddPanel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function reload(profile: Profile, _chatRow: Chat) {
    const memberList = await getChatMembers(chatId);
    setMembers(memberList);

    const friends = await getFriends(profile.id);
    const memberIds = new Set(memberList.map((m) => m.id));
    setFriendsToAdd(friends.map((f) => f.friend_profile).filter((f) => !memberIds.has(f.id)));
  }

  useEffect(() => {
    if (!chatId) {
      router.push('/chats');
      return;
    }
    let channel: any = null;

    (async () => {
      try {
        const profile = await getCurrentProfile();
        if (!profile) {
          router.push('/login');
          return;
        }
        if (isBanned(profile)) {
          router.push('/banned');
          return;
        }
        setMe(profile);

        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        const cachedMeta = getOfflineChatMeta(chatId);
        const cachedFromList = getChatListCache()?.chats.find((c) => c.id === chatId) ?? null;

        let chatRow: Chat | null = null;
        if (!offline) {
          try {
            const supabase = getSupabaseClient();
            const { data } = await supabase
              .from('chats')
              .select('id, type, visibility, username, title, description, avatar_url, is_verified, created_by, created_at, pinned_message_id, direct_pair_key')
              .eq('id', chatId)
              .maybeSingle();
            chatRow = (data as Chat | null) ?? null;
          } catch {}
        }

        if (!chatRow) {
          chatRow = cachedMeta?.chat ?? cachedFromList ?? null;
        }
        if (!chatRow) {
          setChatNotFound(true);
          return;
        }
        setChat(chatRow);

        if (offline) {
          const cachedSenders = cachedMeta?.senderProfiles ? Object.values(cachedMeta.senderProfiles) : [];
          setMembers([profile, ...cachedSenders.filter((p) => p.id !== profile.id)]);
          return;
        }

        try {
          const role = await getMyChatRole(chatId, profile.id);
          setCanManage(role === 'owner' || role === 'admin');
          if (chatRow) await reload(profile, chatRow);

          const supabase = getSupabaseClient();
          // Realtime subscription: обновление участников в реальном времени
          channel = supabase
            .channel(`chat-members-${chatId}`)
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'chat_members', filter: `chat_id=eq.${chatId}` },
              () => {
                if (chatRow) void reload(profile, chatRow);
              }
            )
            .subscribe();
        } catch {}
      } catch {}
    })();

    return () => {
      if (channel) {
        getSupabaseClient().removeChannel(channel);
      }
    };
  }, [chatId, router]);

  async function handleAddFriend(friendId: string) {
    if (!me || !chat) return;
    setError(null);
    try {
      await addMemberToChat(chatId, friendId, me.id, chat.type);
      setNotice('Добавлен(а)');
      await reload(me, chat);
    } catch (err: any) {
      setError(err.message ?? 'Не удалось добавить');
    }
  }

  async function handleRemoveMember(targetId: string) {
    if (!me || !chat) return;
    setError(null);
    try {
      await removeMember(chatId, targetId);
      setNotice('Удалён(а) из чата');
      await reload(me, chat);
    } catch (err: any) {
      setError(err.message ?? 'Не удалось удалить');
    }
  }

  if (chatNotFound) {
    return (
      <main className="page-center">
        <div className="container-narrow card" style={{ textAlign: 'center' }}>
          <h2 style={{ fontFamily: 'var(--font-display)' }}>Этот чат не существует</h2>
          <Link href="/chats" className="btn btn-primary" style={{ marginTop: 12 }}>
            К списку чатов
          </Link>
        </div>
      </main>
    );
  }

  if (!chat) return <Loading />;

  return (
    <main className="container-wide with-bottom-nav">
      <Link
        href={`/chat-info/?id=${chatId}`}
        style={{ color: 'var(--text-muted)', fontSize: 13, textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 6 }}
      >
        <BackIcon size={16} />
        <span>Назад к профилю чата</span>
      </Link>
      <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 20 }}>
        {chat.type === 'channel' ? 'Подписчики' : 'Участники'} ({members.length})
      </h1>

      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      {canManage && (
        <div style={{ marginBottom: 20 }}>
          {!showAddPanel ? (
            <button
              className="btn btn-primary btn-compact"
              onClick={() => setShowAddPanel(true)}
            >
              <PlusIcon size={16} />
              <span>Пригласить друга</span>
            </button>
          ) : (
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                <strong>Кого добавить</strong>
                <button className="btn-ghost" style={{ width: 'auto' }} onClick={() => setShowAddPanel(false)}>
                  ✕
                </button>
              </div>
              {friendsToAdd.length === 0 ? (
                <p style={{ color: 'var(--text-muted)', fontSize: 14 }}>
                  Все ваши друзья уже здесь, либо список друзей пуст.
                </p>
              ) : (
                friendsToAdd.map((f) => (
                  <UserRow
                    key={f.id}
                    profile={f}
                    action={
                      <button className="btn btn-compact" onClick={() => handleAddFriend(f.id)}>
                        Добавить
                      </button>
                    }
                  />
                ))
              )}
            </div>
          )}
        </div>
      )}

      {members.map((m) => (
        <Link key={m.id} href={`/user/?id=${m.id}`} style={{ textDecoration: 'none', color: 'inherit' }}>
          <UserRow
            profile={m}
            action={
              canManage && me && m.id !== me.id ? (
                <button
                  className="btn btn-compact"
                  style={{ color: 'var(--danger)' }}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    handleRemoveMember(m.id);
                  }}
                >
                  Удалить
                </button>
              ) : undefined
            }
          />
        </Link>
      ))}
    </main>
  );
}

export default function ChatMembersPage() {
  return (
    <DesktopShell>
      <Suspense fallback={<Loading />}>
        <ChatMembersInner />
      </Suspense>
    </DesktopShell>
  );
}

