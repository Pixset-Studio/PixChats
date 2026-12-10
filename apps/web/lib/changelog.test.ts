import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildParsedReleaseNotes,
  extractReleaseMetadata,
  parseChangelogMarkdown,
} from './changelog';

describe('Structured Changelog & Release Notes Parser', () => {
  it('parses root CHANGELOG.md into categorized releases', () => {
    const changelogPath = path.resolve(process.cwd(), 'CHANGELOG.md');
    const raw = fs.readFileSync(changelogPath, 'utf8');
    const parsed = parseChangelogMarkdown(raw);

    assert.ok(parsed.length >= 2);
    const first = parsed[0];
    assert.equal(first.version, 'Unreleased');
    assert.ok(first.sections.some((s) => s.kind === 'new'));
    assert.ok(first.sections.some((s) => s.kind === 'security'));
  });

  it('extracts marked changelog block and metadata from GitHub Release body cleanly', () => {
    const releaseBody = [
      '### Что нового в PixChats v0.2.99',
      '',
      '<!-- PIXCHATS_CHANGELOG_START -->',
      '#### Новое',
      '- Появился полноценный Changelog.',
      '',
      '#### Исправления',
      '- Исправлен офлайн-режим.',
      '<!-- PIXCHATS_CHANGELOG_END -->',
      '',
      '---',
      '**Техническая информация сборки:**',
      '- Версия: v0.2.99',
      '- Commit: abcdef1234567',
      '- Build-Time: 2026-12-10T12:00:00Z',
    ].join('\n');

    const meta = extractReleaseMetadata(releaseBody);
    assert.equal(meta.version, '0.2.99');
    assert.equal(meta.commitSha, 'abcdef1234567');

    const res = buildParsedReleaseNotes({ releaseBody, targetVersion: '0.2.99' });
    assert.equal(res.source, 'release-body');
    assert.equal(res.currentSections.length, 2);
    assert.equal(res.currentSections[0].title, 'Новое');
    assert.deepEqual(res.currentSections[0].items, ['Появился полноценный Changelog.']);
    assert.equal(res.currentSections[1].title, 'Исправления');
  });

  it('prefers repo CHANGELOG.md when GitHub Release body uses old legacy boilerplate', () => {
    const legacyBody = [
      '### ✨ Что нового в PixChats v0.2.50:',
      '• Быстрый вход по QR-коду с телефона без ввода пароля и управление активными сессиями («Устройства»)',
      '• Истории (Stories) на 24 часа над списком чатов и глобальный мини-плеер для голосовых и аудиофайлов',
      '- Версия: v0.2.50',
    ].join('\n');

    const repoMd = [
      '## [Unreleased]',
      '### Новое',
      '- Настоящий журнал изменений из CHANGELOG.md.',
      '',
      '## [0.2.49] — 2026-12-01',
      '### Исправления',
      '- Предыдущее исправление.',
    ].join('\n');

    const res = buildParsedReleaseNotes({
      releaseBody: legacyBody,
      repoChangelogMd: repoMd,
      targetVersion: '0.2.50',
    });

    assert.equal(res.source, 'repo-changelog');
    assert.equal(res.currentSections[0].items[0], 'Настоящий журнал изменений из CHANGELOG.md.');
    assert.equal(res.history.length, 1);
    assert.equal(res.history[0].version, '0.2.49');
  });
});
