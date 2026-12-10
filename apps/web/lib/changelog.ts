export type ChangelogCategoryKind = 'new' | 'improved' | 'fixed' | 'security' | 'other';

export interface ChangelogSection {
  title: string;
  kind: ChangelogCategoryKind;
  items: string[];
}

export interface ChangelogRelease {
  version: string;
  date?: string;
  sections: ChangelogSection[];
}

export interface ReleaseMetadata {
  version: string | null;
  commitSha: string | null;
  buildTime: string | null;
}

export interface ParsedReleaseNotes {
  meta: ReleaseMetadata;
  currentSections: ChangelogSection[];
  history: ChangelogRelease[];
  source: 'release-body' | 'repo-changelog' | 'bundled';
}

export const BUNDLED_CHANGELOG_RELEASES: ChangelogRelease[] = [
  {
    version: '0.2.3',
    sections: [
      {
        title: 'Новое',
        kind: 'new',
        items: [
          'Структурированный журнал изменений из CHANGELOG.md с категориями и историей версий.',
          'Многоуровневая защита квот бесплатного тарифа Supabase (Quota Shield): дедупликация запросов, микро-кэш, защита от циклов и Circuit Breaker.',
        ],
      },
      {
        title: 'Улучшения',
        kind: 'improved',
        items: [
          'Компактная квадратная кнопка создания чата с чёрным плюсом и расширенная поисковая строка.',
          'Удалены дублирующие Realtime-подписки списка чатов, добавлена фильтрация событий профиля и участников на сервере.',
        ],
      },
      {
        title: 'Исправления',
        kind: 'fixed',
        items: [
          'Полноценный офлайн-режим без выброса из аккаунта с локальным кэшем чатов, переписки и отложенной отправкой сообщений.',
        ],
      },
    ],
  },
  {
    version: '0.2.2',
    date: '2026-12-08',
    sections: [
      {
        title: 'Новое',
        kind: 'new',
        items: [
          'Синие галочки прочтения сообщений с мгновенной и облачной синхронизацией.',
          'Надёжные системные уведомления о новых сообщениях на Web, Windows и Android.',
          'Загрузка и прослушивание любимой музыки в профиле пользователя.',
        ],
      },
      {
        title: 'Улучшения',
        kind: 'improved',
        items: [
          'Кросс-девайс синхронизация PixChats Premium, кружочки в отдельной вкладке и категоризация настроек.',
        ],
      },
    ],
  },
];

const LEGACY_BOILERPLATE_PATTERNS = [
  /быстрый вход по qr-коду с телефона без ввода пароля/i,
  /истории \(stories\) на 24 часа над списком чатов и глобальный мини-плеер/i,
  /кнопка «скачать» в веб-версии с выбором платформы/i,
  /^техническая информация сборки/i,
  /^актуальная сборка/i,
  /^merge (pull request|branch)/i,
];

const RAW_COMMIT_NOISE_PATTERN = /^(chore|ci|build|refactor|wip|fixup|squash)(\([^)]*\))?:\s*/i;

function classifySectionKind(heading: string): ChangelogCategoryKind {
  const low = heading.toLowerCase();
  if (/(нов|added|features?|фич)/.test(low)) return 'new';
  if (/(исправ|fix|баг)/.test(low)) return 'fixed';
  if (/(безопас|оптимиз|защит|security|perf|квот)/.test(low)) return 'security';
  if (/(улучш|измен|changed|improv|обнов)/.test(low)) return 'improved';
  return 'other';
}

function cleanBulletText(line: string): string {
  let cleaned = line
    .trim()
    .replace(/^[•*-]\s+/, '')
    .replace(RAW_COMMIT_NOISE_PATTERN, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();

  // Убираем начальные эмодзи в пунктах, если попали из старых коммитов
  cleaned = cleaned.replace(/^[\u{1F300}-\u{1FAFF}\u2600-\u27BF]+\s*/u, '').trim();
  return cleaned;
}

function isNoiseLine(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (/^(---|<!--|\*\*Техническая информация|Техническая информация сборки)/i.test(t)) return true;
  if (/^-\s*(Версия|Version|Commit|Build-Time):/i.test(t)) return true;
  if (/^#{1,4}\s*Что нового/i.test(t)) return true;
  return LEGACY_BOILERPLATE_PATTERNS.some((re) => re.test(t));
}

export function extractReleaseMetadata(body: string): ReleaseMetadata {
  const text = String(body || '');
  const versionMatch =
    text.match(/Версия:\s*v?([0-9]+\.[0-9]+\.[0-9]+)/i) ||
    text.match(/Version:\s*v?([0-9]+\.[0-9]+\.[0-9]+)/i);
  const commitMatch = text.match(/Commit:\s*([a-f0-9]{7,40})/i);
  const timeMatch = text.match(/Build-Time:\s*([^\s\n]+)/i);

  return {
    version: versionMatch ? versionMatch[1] : null,
    commitSha: commitMatch ? commitMatch[1].toLowerCase() : null,
    buildTime: timeMatch ? timeMatch[1] : null,
  };
}

/**
 * Разбирает секции заголовков (### / ####) и списки внутри блока одного релиза.
 */
export function parseSectionsFromMarkdownBlock(blockText: string): ChangelogSection[] {
  const lines = String(blockText || '').split(/\r?\n/);
  const sections: ChangelogSection[] = [];
  let current: ChangelogSection | null = null;

  const ensureSection = (title: string) => {
    const cleanTitle = title.replace(/^#+\s*/, '').replace(/:$/, '').trim();
    const kind = classifySectionKind(cleanTitle);
    const existing = sections.find((s) => s.title.toLowerCase() === cleanTitle.toLowerCase());
    if (existing) {
      current = existing;
      return;
    }
    current = { title: cleanTitle, kind, items: [] };
    sections.push(current);
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (isNoiseLine(line)) continue;

    const headingMatch = line.match(/^#{2,5}\s+(.+)$/);
    if (headingMatch) {
      const headingText = headingMatch[1].replace(/^[\u{1F300}-\u{1FAFF}\u2600-\u27BF]+\s*/u, '').trim();
      if (headingText && !/^что нового/i.test(headingText)) {
        ensureSection(headingText);
      }
      continue;
    }

    const cleaned = cleanBulletText(line);
    if (!cleaned || isNoiseLine(cleaned)) continue;

    if (!current) {
      ensureSection('Изменения');
    }
    if (!current!.items.includes(cleaned)) {
      current!.items.push(cleaned);
    }
  }

  return sections.filter((s) => s.items.length > 0);
}

/**
 * Парсит корневой CHANGELOG.md в структурированный список релизов.
 */
export function parseChangelogMarkdown(markdown: string): ChangelogRelease[] {
  if (!markdown || !markdown.trim()) return [];
  const lines = markdown.split(/\r?\n/);
  const releases: ChangelogRelease[] = [];
  let activeHeader: { version: string; date?: string } | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (!activeHeader) return;
    const sections = parseSectionsFromMarkdownBlock(buffer.join('\n'));
    if (sections.length > 0) {
      releases.push({
        version: activeHeader.version,
        date: activeHeader.date,
        sections,
      });
    }
    activeHeader = null;
    buffer = [];
  };

  for (const line of lines) {
    const m = line.match(/^##\s+\[([^\]]+)\](?:\s*[—-]\s*([0-9-]+))?/);
    if (m) {
      flush();
      activeHeader = {
        version: m[1].trim(),
        date: m[2]?.trim(),
      };
      continue;
    }
    if (activeHeader) {
      buffer.push(line);
    }
  }
  flush();

  return releases;
}

/**
 * Объединяет GitHub Release body и (опционально) CHANGELOG.md из репозитория,
 * всегда возвращая аккуратный структурированный список изменений без мусора.
 */
export function buildParsedReleaseNotes(params: {
  releaseBody?: string | null;
  repoChangelogMd?: string | null;
  targetVersion?: string | null;
}): ParsedReleaseNotes {
  const body = params.releaseBody || '';
  const meta = extractReleaseMetadata(body);
  const targetVer = (params.targetVersion || meta.version || '').replace(/^v/i, '').trim();

  const repoReleases = params.repoChangelogMd
    ? parseChangelogMarkdown(params.repoChangelogMd)
    : [];

  // 1. Проверяем явный маркер <!-- PIXCHATS_CHANGELOG_START --> ... <!-- PIXCHATS_CHANGELOG_END -->
  const markerMatch = body.match(/<!--\s*PIXCHATS_CHANGELOG_START\s*-->([\s\S]*?)<!--\s*PIXCHATS_CHANGELOG_END\s*-->/i);
  if (markerMatch) {
    const markerSections = parseSectionsFromMarkdownBlock(markerMatch[1]);
    if (markerSections.length > 0) {
      return {
        meta,
        currentSections: markerSections,
        history: repoReleases.length > 0 ? repoReleases : BUNDLED_CHANGELOG_RELEASES,
        source: 'release-body',
      };
    }
  }

  // 2. Если GitHub Release сгенерирован по старому шаблону или пуст — приоритет CHANGELOG.md из репозитория
  const hasLegacyBoilerplate = LEGACY_BOILERPLATE_PATTERNS.some((re) => re.test(body));
  if (repoReleases.length > 0) {
    const exactMatch = targetVer
      ? repoReleases.find((r) => r.version.toLowerCase() === targetVer.toLowerCase())
      : undefined;
    const unreleased = repoReleases.find((r) => /^unreleased$/i.test(r.version));
    const latestRepo = exactMatch || unreleased || repoReleases[0];

    if (latestRepo && (hasLegacyBoilerplate || !body.trim() || !/^####\s+/m.test(body))) {
      return {
        meta,
        currentSections: latestRepo.sections,
        history: repoReleases.filter((r) => r !== latestRepo),
        source: 'repo-changelog',
      };
    }
  }

  // 3. Разбираем очищенный releaseBody без старого шаблонного мусора
  if (!hasLegacyBoilerplate && body.trim()) {
    const bodySections = parseSectionsFromMarkdownBlock(body);
    if (bodySections.length > 0) {
      return {
        meta,
        currentSections: bodySections,
        history: repoReleases.length > 0 ? repoReleases : BUNDLED_CHANGELOG_RELEASES,
        source: 'release-body',
      };
    }
  }

  // 4. Надёжный встроенный fallback (если и релиз старый, и CHANGELOG.md недоступен офлайн)
  const fallbackReleases = repoReleases.length > 0 ? repoReleases : BUNDLED_CHANGELOG_RELEASES;
  return {
    meta,
    currentSections: fallbackReleases[0].sections,
    history: fallbackReleases.slice(1),
    source: repoReleases.length > 0 ? 'repo-changelog' : 'bundled',
  };
}
