# PixChats — состояние проекта

Документ описывает актуальную архитектуру, реализованные возможности и статус сборки проекта PixChats от **Pixset Studio**.

---

## 1. Обзор

**PixChats** — кроссплатформенный мессенджер (Web, PWA, Windows `.exe`, Android `.apk`) с фирменным дизайном **Pixset Studio**, сквозным шифрованием E2EE (AES-256-GCM), 1-на-1 и групповыми аудио/видеозвонками, прямыми эфирами в каналах, Premium-подпиской, настраиваемыми ролями и встроенным AI-ассистентом для разработчиков.

---

## 2. Технологический стек

| Слой | Технология |
|---|---|
| Frontend | React 18 + TypeScript, Next.js 15+ App Router (static export) |
| Стилизация | Чистая CSS-дизайн-система (`globals.css` + темы `pixchats`, `industrial`, `arcade`, `minimal`, `byteblaster`, `light`) |
| Backend | Supabase (Postgres + RLS + Auth + Realtime Broadcast/Postgres Changes + Storage + Edge Functions) |
| Шифрование | Web Crypto API **AES-256-GCM** + сверка отпечатков безопасности (Safety Fingerprint) |
| Звонки и эфиры | WebRTC P2P + Realtime Low-Latency PCM Audio Relay |
| Desktop (`.exe`) | Electron (`apps/desktop`) с системным треем, запуском свёрнутым/в фоне, автозапуском и автообновлением |
| Mobile (`.apk`) | Capacitor + Kotlin-мост (`PixChatsAndroid`) с системными уведомлениями, входящим экраном звонка и автоустановкой обновлений |

---

## 3. Структура репозитория

```
pixchats/
├── packages/
│   └── core/                         — общая бизнес-логика без зависимости от UI
│       └── src/
│           ├── supabaseClient.ts      — инициализация клиента Supabase с обёрткой Quota Shield
│           ├── quotaGuard.ts          — защита квот Free Tier: coalescing, микро-кэш, anti-loop, лимиты egress/запросов, 429 Circuit Breaker
│           ├── auth.ts                — регистрация, вход (пароль/OTP/OAuth), кэш профиля, гидратация envelope
│           ├── accountLinking.ts      — привязка дополнительных способов входа
│           ├── pixsetStudioAuth.ts    — вход через Pixset Studio ID
│           ├── types.ts               — TypeScript-интерфейсы проекта
│           ├── chats.ts               — создание/поиск/удаление чатов, «Избранное», участники с кэшированием
│           ├── messages.ts            — E2EE-отправка/редактирование/удаление/закреп/пересылка/реакции
│           ├── crypto.ts              — AES-256-GCM E2EE и вычисление отпечатков
│           ├── profile.ts             — аватар, юзернейм, тема, приватность
│           ├── social.ts              — друзья, заявки, блокировки (с лёгкой выборкой PROFILE_SELECT_WITHOUT_OTK)
│           ├── search.ts              — глобальный поиск пользователей и публичных чатов
│           ├── notifications.ts       — непрочитанные, мьют чатов, read-receipts + троттлинг cloud readWatermarks
│           ├── admin.ts               — админ-панель, баны с секундами..годами, кастомные роли, Premium, cloud envelopes
│           └── aiAssistant.ts         — AI-ассистент разработчика (Gemini Free Tier + Antigravity Agent + 16 инструментов)
│
├── scripts/
│   └── release-notes.js               — генератор примечаний к GitHub Releases на базе `CHANGELOG.md`
├── CHANGELOG.md                       — структурированный журнал изменений по категориям и версиям
├── apps/desktop/                      — Electron-обёртка для Windows (.exe)
├── apps/mobile/                       — Capacitor + Kotlin-мост (`native-android/`) для Android (.apk)
├── apps/web/                          — Next.js приложение
│   ├── app/
│   │   ├── (auth)/                    — `/login`, `/register`, `/complete-profile`, `/reset-password`
│   │   ├── chats/, chat/              — список и окно чата (кружочки, голосовые, опросы, чеклисты, таблицы, альбомы)
│   │   ├── chat-info/, chat-members/  — профиль группы/канала, теги участников, ссылки-приглашения, темы
│   │   ├── user/, profile/, friends/  — профили, музыка в профиле с загрузкой аудио, ДР друзей, заявки
│   │   ├── settings/                  — категоризированные настройки, активные устройства, темы, уведомления
│   │   ├── admin/, admin/ban/         — админ-панель, бан/заморозка, кастомные роли, AI-ассистент разработчика
│   │   ├── appeals/, banned/, faq/    — система апелляций, экран блокировки, FAQ
│   ├── lib/changelog.ts               — парсер `CHANGELOG.md` и релизов с фильтрацией технического шума
│   └── public/sw.js                   — Service Worker с поддержкой `basePath` для надёжных Web Push/уведомлений
│
└── supabase/migrations/               — миграции 0001_init.sql … 0031_read_receipts_rls.sql
```

---

## 4. Ключевые возможности и недавние улучшения

### Синие галочки прочтения (`✓✓`) и кросс-девайс синхронизация
- Выделенная CSS-переменная `--read-tick` (`#38bdf8` для тёмных тем, `#0284c7` для светлой темы) — прочитанные сообщения всегда подсвечиваются синим, а не жёлтым.
- Гибридная синхронизация прочтения:
  1. Мгновенный Realtime broadcast (`read-receipt`) по каналу чата и глобальному каналу сообщений.
  2. RLS-политика `chat_read_state_select_member` + Realtime для `chat_read_state` (`0031_read_receipts_rls.sql`).
  3. Облачный фолбэк `readWatermarks` внутри `signed_prekey_signature` с троттлингом записи (раз в 45с на чат).
- Учёт смещения часов устройства (`+2000 мс`) и доотметка прочитанного при возврате фокуса/вкладки (`visibilitychange` / `focus`).

### Надёжные Push и системные уведомления (100% доставка)
- Реактивная инициализация Realtime-подписок в `NotificationListener` по `onAuthStateChange` и `pixchats:profile_updated` (уведомления начинают приходить сразу после входа без перезагрузки страницы).
- Автодозагрузка пропущенных сообщений при восстановлении сети/переподключении Realtime (`SUBSCRIBED`, `online`, `focus`).
- Улучшенный Web Service Worker (`sw.js`) с учётом `basePath` и ожиданием `navigator.serviceWorker.ready` перед `reg.showNotification`.
- Нативная маршрутизация уведомлений в Electron (`.exe`), Capacitor/Kotlin (`PixChatsAndroid` на `.apk`) и Web/PWA.

### Полноценный офлайн-режим и расширенная строка поиска
- **Офлайн-сессия без выброса на экран входа (`packages/core/src/auth.ts`, `NotificationListener.tsx`)**:
  - `getCurrentProfile()` и `hasActiveSession()` сохраняют кэшированный профиль (`pixchats:cached_my_profile_v1`) и локальную сессию Supabase при отсутствии интернета или сетевых сбоях обновления токена (`isNetworkOrOfflineError` / `hasStoredSupabaseAuthSession`), сбрасывая кэш только при явном выходе (`signOut` / `SIGNED_OUT`).
- **Постоянный кэш чатов, сообщений и отложенная отправка (`chatListCache.ts`, `offlineMessagesStore.ts`)**:
  - Список чатов, партнёры, превью последних сообщений, непрочитанные и статусы прочтения сохраняются в `localStorage` (`pixchats:chat_list_cache_v1`) с защитой от переполнения квоты и не затираются при офлайн-ошибках.
  - Метаданные чатов (`pixchats:offline_chat_meta:*`), переписки (`pixchats:offline_messages:*`) и список друзей (`pixchats:offline_friends_v1:*`) доступны без сети на страницах `/chats/`, `/chat/`, `/friends/`, `/profile/`, `/user/`, `/chat-info/`, `/chat-members/` и `/settings/`.
  - При отправке сообщения в офлайне оно сохраняется в `pixchats:offline_outgoing_queue`, сразу отображается в чате и автоматически отправляется при восстановлении сети.
- **Офлайн-кэш оболочки в Service Worker (`apps/web/public/sw.js`)**:
  - Добавлен обработчик `fetch` со стратегией network-first + fallback в кэш (`pixchats-shell-v2`) для HTML-маршрутов и статики.
- **UI списка чатов (`ChatListPanel.tsx`)**:
  - Кнопка создания чата заменена на компактную квадратную жёлтую кнопку с чёрным значком `+` (`#000000`), а строка поиска расширена на всё освободившееся место.

### Максимальная защита квот бесплатного плана Supabase (`Quota Shield`)
- **Транспортный щит (`packages/core/src/quotaGuard.ts` в `supabaseClient.ts`)**:
  - **In-flight coalescing**: одновременные одинаковые GET/HEAD-запросы объединяются в один сетевой запрос.
  - **Умный микро-кэш REST-таблиц** с автоматической инвалидацией при `POST/PATCH/PUT/DELETE`.
  - **Anti-loop guard**: блокировка случайных циклических повторов одного и того же URL (свыше 6 обращений за 8 секунд).
  - **Суточные и минутные бюджеты + Eco Mode**: при приближении к лимиту или при неактивной вкладке автоматически отключаются фоновые опросы (`last_seen`, фоновая проверка пропущенных сообщений, синхронизация устройств/манифестов) без блокировки авторизации и отправки сообщений.
  - **Circuit Breaker** на HTTP `429`/`402`/quota-ошибки с экспоненциальным охлаждением (`Retry-After`).
- **Оптимизация Realtime и запросов**:
  - Устранены дублирующие `postgres_changes` каналы в `ChatListPanel.tsx` (`chat-list-messages`, `chat-list-members`) и нефильтрованный `DELETE`-слушатель в `messages.ts` — обновления доставляются через единый слушатель `NotificationListener.tsx`.
  - Добавлены серверные фильтры `id=eq.<user>` и `user_id=eq.<user>` на подписках `profiles` и `chat_members`.
  - Заменены оставшиеся `.select('*')` на `chats` и профилях точными списками колонок (`CHAT_SELECT_FIELDS`, `PROFILE_SELECT_WITHOUT_OTK`), закэшированы `getUserChatMute`, `getChatMembers`, `getChatMemberCount`, `getMyChatRole`.

### Структурированный Changelog и автообновления
- Корневой `CHANGELOG.md` разделён по версиям и категориям (`Новое`, `Улучшения`, `Исправления`, `Безопасность и оптимизация`).
- Скрипт `scripts/release-notes.js` в пайплайнах `.github/workflows/build-desktop.yml` и `.github/workflows/build-mobile.yml` автоматически собирает понятные описания для GitHub Releases вместо сырого списка git-коммитов.
- `UpdateNotifier.tsx` + `apps/web/lib/changelog.ts` загружают и красиво отображают категории изменений (и историю прошлых версий) без эмодзи, используя векторные иконки.

---

## 5. Миграции БД (`supabase/migrations/`)

Применять строго по порядку от `0001_init.sql` до `0031_read_receipts_rls.sql`:
- `0001`–`0027`: базовая схема, RLS-политики чатов/участников/блокировок/непрочитанных/мутов/админки.
- `0028_message_reports.sql`: система жалоб на сообщения.
- `0029_mutes_ipbans_appeals.sql` и `0030_fix_mutes_and_reasons.sql`: штрафные муты, IP-баны, апелляции и поля причин/комментариев модератора.
- `0031_read_receipts_rls.sql`: чтение `chat_read_state` участниками чата и включение Realtime для синих галочек прочтения.
