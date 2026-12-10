'use client';

import { useEffect, useMemo, useState } from 'react';
import { detectRuntimePlatform } from '../lib/nativePlatform';
import {
  buildParsedReleaseNotes,
  extractReleaseMetadata,
  type ChangelogCategoryKind,
} from '../lib/changelog';
import {
  CheckCircleIcon,
  DownloadIcon,
  PackageIcon,
  RefreshIcon,
  ShieldIcon,
  SparklesIcon,
  WrenchIcon,
} from './Icons';

const CURRENT_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || '0.2.0';
const CURRENT_BUILD_SHA = (process.env.NEXT_PUBLIC_BUILD_SHA || '').trim();
const GITHUB_REPO = 'Pixset-Studio/PixChats';
const CHANGELOG_RAW_URL = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/CHANGELOG.md`;

export function triggerManualUpdateCheck(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('pixchats:check_updates_manual'));
}

interface ReleaseAsset {
  id?: number;
  name: string;
  browser_download_url: string;
  size: number;
  updated_at?: string;
}

interface GitHubRelease {
  id: number;
  tag_name: string;
  name: string;
  body: string;
  html_url: string;
  published_at?: string;
  created_at?: string;
  assets: ReleaseAsset[];
}

function parseSemver(v: string): number[] {
  return v
    .replace(/^[^0-9]*/i, '')
    .split('.')
    .map((x) => parseInt(x, 10) || 0);
}

function isNewerSemver(latest: string, current: string): boolean {
  const [lMaj, lMin, lPat] = parseSemver(latest);
  const [cMaj, cMin, cPat] = parseSemver(current);
  if (lMaj > cMaj) return true;
  if (lMaj === cMaj && lMin > cMin) return true;
  if (lMaj === cMaj && lMin === cMin && lPat > cPat) return true;
  return false;
}

function normalizeVersionString(v: string): string {
  const m = v.match(/([0-9]+\.[0-9]+\.[0-9]+)/);
  return m ? m[1] : v.replace(/^[^0-9]*/i, '').trim();
}

function renderCategoryIcon(kind: ChangelogCategoryKind) {
  switch (kind) {
    case 'new':
      return <SparklesIcon size={14} />;
    case 'improved':
      return <WrenchIcon size={14} />;
    case 'fixed':
      return <CheckCircleIcon size={14} />;
    case 'security':
      return <ShieldIcon size={14} />;
    default:
      return <PackageIcon size={14} />;
  }
}

export function UpdateNotifier() {
  const [release, setRelease] = useState<GitHubRelease | null>(null);
  const [repoChangelogMd, setRepoChangelogMd] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [isUpToDateModal, setIsUpToDateModal] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [progressStatus, setProgressStatus] = useState<'idle' | 'downloading' | 'installing'>('idle');
  const [platform, setPlatform] = useState<'desktop-exe' | 'android-apk' | 'web'>('web');

  async function executeAutoInstall(rel: GitHubRelease, currentPlat: 'desktop-exe' | 'android-apk' | 'web') {
    setUpdating(true);
    setProgressPercent(4);
    setProgressStatus('downloading');

    const exeAsset = rel.assets?.find((a) => a.name.toLowerCase().endsWith('.exe'));
    const apkAsset = rel.assets?.find((a) => a.name.toLowerCase().endsWith('.apk'));
    const targetAsset =
      currentPlat === 'desktop-exe'
        ? exeAsset
        : currentPlat === 'android-apk'
          ? apkAsset
          : exeAsset || apkAsset;

    const meta = extractReleaseMetadata(rel.body || '');
    const remoteVer = normalizeVersionString(meta.version || rel.tag_name || rel.name || CURRENT_VERSION);
    const releaseSignature = `${remoteVer}:${meta.commitSha || rel.tag_name}`;
    localStorage.setItem('pixchats:installed_release_sig', releaseSignature);
    localStorage.setItem('pixchats:installed_version', remoteVer);
    localStorage.setItem('pixchats:last_known_release_id', String(rel.id));

    const downloadUrl = targetAsset ? targetAsset.browser_download_url : rel.html_url;

    // 1. Нативное автообновление Windows (.exe): тихое скачивание в %TEMP%, тихая самоустановка (/S) и автоматический перезапуск
    if (currentPlat === 'desktop-exe' && window.pixchatsDesktop?.installUpdate && targetAsset) {
      try {
        const ok = await window.pixchatsDesktop.installUpdate(downloadUrl, targetAsset.name);
        if (ok) {
          setProgressPercent(100);
          setProgressStatus('installing');
          return;
        }
      } catch {
        // fallback ниже
      }
    }

    // 2. Нативное автообновление Android (.apk): автоматическое скачивание и самоустановка через PackageInstaller Session API
    if (currentPlat === 'android-apk' && window.PixChatsAndroid?.downloadAndInstallApk && targetAsset) {
      try {
        window.PixChatsAndroid.downloadAndInstallApk(downloadUrl);
        return;
      } catch {
        // fallback ниже
      }
    }

    // 3. Fallback — прямая автоматическая загрузка пакета обновления
    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = targetAsset ? targetAsset.name : 'PixChats-Update';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    setProgressPercent(100);
    setProgressStatus('installing');
    setTimeout(() => {
      setUpdating(false);
      setShowModal(false);
    }, 3500);
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const detected = detectRuntimePlatform();
    setPlatform(detected);

    const onProgress = (e: Event) => {
      const detail = (e as CustomEvent<{ percent?: number; status?: 'downloading' | 'installing' }>).detail;
      if (!detail) return;
      if (typeof detail.percent === 'number') {
        setProgressPercent(Math.max(0, Math.min(100, detail.percent)));
      }
      if (detail.status) {
        setProgressStatus(detail.status);
      }
      if (detail.percent === 100 && detail.status === 'installing') {
        setTimeout(() => {
          setUpdating(false);
          setShowModal(false);
        }, 4500);
      }
    };

    window.addEventListener('pixchats:update_progress', onProgress);

    async function fetchRepoChangelogSafe(): Promise<string | null> {
      try {
        const res = await fetch(CHANGELOG_RAW_URL, { cache: 'no-store' });
        if (!res.ok) return null;
        return await res.text();
      } catch {
        return null;
      }
    }

    async function checkForUpdates(isManual = false) {
      const currentPlat = detectRuntimePlatform();
      if (currentPlat === 'web' && !isManual) {
        return; // Автоматическая самоустановка работает в нативных клиентах (.exe и .apk)
      }

      try {
        const [relRes, changelogText] = await Promise.all([
          fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=5`, {
            headers: { Accept: 'application/vnd.github.v3+json' },
            cache: 'no-store',
          }),
          fetchRepoChangelogSafe(),
        ]);

        if (changelogText) {
          setRepoChangelogMd(changelogText);
        }

        if (!relRes.ok) {
          if (isManual) {
            setRelease({
              id: 0,
              tag_name: `v${CURRENT_VERSION}`,
              name: `PixChats v${CURRENT_VERSION}`,
              body: '',
              html_url: `https://github.com/${GITHUB_REPO}/releases`,
              assets: [],
            });
            setIsUpToDateModal(true);
            setShowHistory(false);
            setShowModal(true);
          }
          return;
        }

        const list: GitHubRelease[] = await relRes.json();
        if (!Array.isArray(list) || list.length === 0) return;

        const latestRel = list[0];
        if (!latestRel) return;

        const meta = extractReleaseMetadata(latestRel.body || '');
        const mySha = CURRENT_BUILD_SHA.toLowerCase();
        const remoteVer = normalizeVersionString(meta.version || latestRel.tag_name || latestRel.name || '');
        const currentVer = normalizeVersionString(CURRENT_VERSION);
        const installedVer = localStorage.getItem('pixchats:installed_version') || '';

        const releaseSignature = `${remoteVer}:${meta.commitSha || latestRel.tag_name}`;
        const installedSig = localStorage.getItem('pixchats:installed_release_sig');

        const isSameCommit =
          Boolean(mySha && meta.commitSha) &&
          (mySha.startsWith(meta.commitSha!) || meta.commitSha!.startsWith(mySha));
        const isSameOrOlderVersion =
          Boolean(remoteVer) &&
          (!isNewerSemver(remoteVer, currentVer) ||
            (Boolean(installedVer) && !isNewerSemver(remoteVer, installedVer)));

        let needsUpdate = false;
        if (!isSameCommit && !isSameOrOlderVersion) {
          if (remoteVer && isNewerSemver(remoteVer, currentVer)) {
            needsUpdate = true;
          } else if (mySha && meta.commitSha && !isSameCommit && !remoteVer) {
            needsUpdate = true;
          }
        }

        if (installedSig === releaseSignature) {
          needsUpdate = false;
        }

        if (!needsUpdate) {
          localStorage.setItem('pixchats:installed_release_sig', releaseSignature);
          if (remoteVer) {
            localStorage.setItem('pixchats:installed_version', remoteVer);
          }
          localStorage.setItem('pixchats:last_known_release_id', String(latestRel.id));

          if (isManual) {
            setRelease(latestRel);
            setIsUpToDateModal(true);
            setShowHistory(false);
            setShowModal(true);
          }
          return;
        }

        setIsUpToDateModal(false);
        setShowHistory(false);
        setRelease(latestRel);
        setShowModal(true);

        if (currentPlat === 'desktop-exe' || currentPlat === 'android-apk') {
          void executeAutoInstall(latestRel, currentPlat);
        }
      } catch {
        // Оффлайн или лимит GitHub API — при ручной проверке показываем локальный Changelog
        if (isManual) {
          setRelease({
            id: 0,
            tag_name: `v${CURRENT_VERSION}`,
            name: `PixChats v${CURRENT_VERSION}`,
            body: '',
            html_url: `https://github.com/${GITHUB_REPO}/releases`,
            assets: [],
          });
          setIsUpToDateModal(true);
          setShowHistory(false);
          setShowModal(true);
        }
      }
    }

    void checkForUpdates(false);
    const interval = setInterval(() => void checkForUpdates(false), 15 * 60 * 1000);

    const onManualCheck = () => void checkForUpdates(true);
    window.addEventListener('pixchats:check_updates_manual', onManualCheck);

    return () => {
      clearInterval(interval);
      window.removeEventListener('pixchats:check_updates_manual', onManualCheck);
      window.removeEventListener('pixchats:update_progress', onProgress);
    };
  }, []);

  const parsedNotes = useMemo(() => {
    if (!release) return null;
    const rawVer = extractReleaseMetadata(release.body || '').version || release.tag_name || CURRENT_VERSION;
    return buildParsedReleaseNotes({
      releaseBody: release.body,
      repoChangelogMd,
      targetVersion: normalizeVersionString(rawVer),
    });
  }, [release, repoChangelogMd]);

  if (!showModal || !release || !parsedNotes) return null;

  const versionNumber = normalizeVersionString(
    parsedNotes.meta.version || release.tag_name || release.name || CURRENT_VERSION
  );
  const displayVersion = `v${versionNumber}`;
  const releaseTitle =
    release.name && !release.name.toLowerCase().includes('lastest')
      ? release.name
      : `PixChats ${displayVersion}`;

  const exeAsset = release.assets?.find((a) => a.name.toLowerCase().endsWith('.exe'));
  const apkAsset = release.assets?.find((a) => a.name.toLowerCase().endsWith('.apk'));
  const targetAsset =
    platform === 'desktop-exe'
      ? exeAsset
      : platform === 'android-apk'
        ? apkAsset
        : exeAsset || apkAsset;

  return (
    <div className="update-modal-overlay" onClick={() => !updating && setShowModal(false)}>
      <div className="update-modal-card" onClick={(e) => e.stopPropagation()}>
        <div
          className="update-badge"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, textDecoration: 'none' }}
        >
          {isUpToDateModal ? (
            <>
              <CheckCircleIcon size={14} />
              <span>Актуальная версия · v{CURRENT_VERSION}</span>
            </>
          ) : updating ? (
            <>
              <RefreshIcon size={14} />
              <span>Автообновление · {releaseTitle}</span>
            </>
          ) : (
            <>
              <SparklesIcon size={14} />
              <span>Новая версия · {releaseTitle}</span>
            </>
          )}
        </div>

        <h3 style={{ margin: '0 0 6px', fontSize: 19, fontFamily: 'var(--font-display)' }}>
          {isUpToDateModal
            ? 'У вас установлена последняя версия PixChats'
            : updating
              ? `Автоматическое обновление до ${releaseTitle}`
              : `Доступно обновление ${releaseTitle}`}
        </h3>
        <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.45 }}>
          {isUpToDateModal ? (
            <>
              Установлена актуальная сборка <b style={{ color: 'var(--accent)' }}>v{CURRENT_VERSION}</b>. Скачивать
              обновление не требуется.
            </>
          ) : (
            <>
              Текущая версия: <b>v{CURRENT_VERSION}</b> → Новая версия:{' '}
              <b style={{ color: 'var(--accent)' }}>{displayVersion}</b>.{' '}
              {platform === 'desktop-exe'
                ? 'Обновление скачивается и устанавливается автоматически в фоновом режиме, после чего приложение само перезапустится.'
                : platform === 'android-apk'
                  ? 'Обновление скачивается и автоматически запускает установку поверх текущей версии без удаления данных.'
                  : ''}
            </>
          )}
        </p>

        {/* Индикатор автоматической загрузки и самоустановки */}
        {updating && !isUpToDateModal && (
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              background: 'var(--surface-raised)',
              border: '1px solid rgba(255, 212, 0, 0.35)',
              marginBottom: 14,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: 12,
                fontWeight: 600,
                marginBottom: 6,
                color: 'var(--accent)',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {progressStatus === 'installing' ? (
                  <>
                    <WrenchIcon size={14} />
                    <span>Автоматическая установка обновления…</span>
                  </>
                ) : (
                  <>
                    <DownloadIcon size={14} />
                    <span>Автоматическое скачивание обновления…</span>
                  </>
                )}
              </span>
              <span>{progressPercent}%</span>
            </div>
            <div
              style={{
                width: '100%',
                height: 6,
                borderRadius: 999,
                background: 'rgba(255, 255, 255, 0.08)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  width: `${Math.max(6, progressPercent)}%`,
                  height: '100%',
                  background: 'var(--accent)',
                  transition: 'width 0.25s ease',
                }}
              />
            </div>
          </div>
        )}

        {/* Структурированный Changelog */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 10,
            background: 'rgba(255, 212, 0, 0.06)',
            border: '1px solid rgba(255, 212, 0, 0.25)',
            marginBottom: 14,
          }}
        >
          <div
            style={{
              fontSize: 12.5,
              fontWeight: 700,
              color: 'var(--accent)',
              marginBottom: 10,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <SparklesIcon size={15} />
              <span>Что изменилось в {displayVersion}:</span>
            </span>
            {parsedNotes.history.length > 0 && (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => setShowHistory((prev) => !prev)}
                style={{
                  width: 'auto',
                  padding: '2px 8px',
                  fontSize: 11,
                  color: 'var(--accent)',
                  textDecoration: 'none',
                }}
              >
                {showHistory ? 'Скрыть историю' : 'История версий'}
              </button>
            )}
          </div>

          <div
            style={{
              maxHeight: 210,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              paddingRight: 2,
            }}
          >
            {parsedNotes.currentSections.map((section, sIdx) => (
              <div key={`${section.title}-${sIdx}`}>
                <div
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11.5,
                    fontWeight: 700,
                    color: 'var(--accent)',
                    marginBottom: 4,
                  }}
                >
                  {renderCategoryIcon(section.kind)}
                  <span>{section.title}</span>
                </div>
                <ul
                  style={{
                    margin: 0,
                    paddingLeft: 18,
                    fontSize: 12.5,
                    color: 'var(--text)',
                    lineHeight: 1.48,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                  }}
                >
                  {section.items.map((item, iIdx) => (
                    <li key={iIdx}>{item}</li>
                  ))}
                </ul>
              </div>
            ))}

            {showHistory &&
              parsedNotes.history.map((relHist, hIdx) => (
                <div
                  key={`${relHist.version}-${hIdx}`}
                  style={{
                    paddingTop: 8,
                    borderTop: '1px solid rgba(255, 212, 0, 0.16)',
                  }}
                >
                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      color: 'var(--text-muted)',
                      marginBottom: 6,
                    }}
                  >
                    {relHist.version === 'Unreleased' ? 'Текущие изменения' : `v${relHist.version}`}
                    {relHist.date ? ` (${relHist.date})` : ''}
                  </div>
                  {relHist.sections.map((sec, scIdx) => (
                    <div key={scIdx} style={{ marginBottom: 6 }}>
                      <div
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          fontSize: 11,
                          fontWeight: 700,
                          color: 'var(--accent)',
                          marginBottom: 3,
                        }}
                      >
                        {renderCategoryIcon(sec.kind)}
                        <span>{sec.title}</span>
                      </div>
                      <ul
                        style={{
                          margin: 0,
                          paddingLeft: 18,
                          fontSize: 12,
                          color: 'var(--text-muted)',
                          lineHeight: 1.42,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                        }}
                      >
                        {sec.items.map((it, itIdx) => (
                          <li key={itIdx}>{it}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ))}
          </div>
        </div>

        {!isUpToDateModal && targetAsset && (
          <div
            style={{
              padding: '8px 12px',
              borderRadius: 8,
              background: 'var(--surface-raised)',
              border: '1px solid var(--border)',
              fontSize: 12.5,
              marginBottom: 14,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span
              style={{
                fontWeight: 600,
                color: 'var(--accent)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <PackageIcon size={14} />
              <span>
                {targetAsset.name} ({displayVersion})
              </span>
            </span>
            {targetAsset.size > 0 && (
              <span style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>
                {(targetAsset.size / (1024 * 1024)).toFixed(1)} МБ
              </span>
            )}
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {isUpToDateModal ? (
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%', padding: '11px 18px', fontWeight: 700, color: '#000000' }}
              onClick={() => setShowModal(false)}
            >
              Отлично
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                style={{ width: 'auto', padding: '11px 14px', fontSize: 13 }}
                onClick={() => setShowModal(false)}
              >
                Свернуть в фон
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{
                  flex: 1,
                  padding: '11px 18px',
                  fontWeight: 700,
                  color: '#000000',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
                onClick={() => void executeAutoInstall(release, platform)}
                disabled={updating}
              >
                {updating ? (
                  progressStatus === 'installing' ? (
                    <>
                      <WrenchIcon size={15} style={{ color: '#000000' }} />
                      <span>Устанавливается автоматически…</span>
                    </>
                  ) : (
                    <>
                      <DownloadIcon size={15} style={{ color: '#000000' }} />
                      <span>Скачивание ({progressPercent}%)…</span>
                    </>
                  )
                ) : (
                  <>
                    <RefreshIcon size={15} style={{ color: '#000000' }} />
                    <span>Установить {displayVersion} сейчас</span>
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
