#!/usr/bin/env node
/**
 * Генератор чистых примечаний к релизу GitHub для PixChats.
 * Извлекает структурированные секции из CHANGELOG.md (раздел [Unreleased] или последнюю версию),
 * очищает технические шумы и добавляет метаданные сборки для автообновления.
 */

const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const out = {
    version: process.env.VERSION_STR || '0.2.0',
    sha: process.env.SHA || process.env.GITHUB_SHA || '',
    buildTime: process.env.BUILD_TIME || new Date().toISOString(),
    changelogPath: path.resolve(process.cwd(), 'CHANGELOG.md'),
    outFile: '',
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--version' && argv[i + 1]) out.version = argv[++i];
    else if (arg === '--sha' && argv[i + 1]) out.sha = argv[++i];
    else if (arg === '--build-time' && argv[i + 1]) out.buildTime = argv[++i];
    else if (arg === '--changelog' && argv[i + 1]) out.changelogPath = path.resolve(argv[++i]);
    else if (arg === '--out' && argv[i + 1]) out.outFile = path.resolve(argv[++i]);
  }
  return out;
}

function extractReleaseSections(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const blocks = [];
  let currentBlock = null;

  for (const line of lines) {
    const headerMatch = line.match(/^##\s+\[([^\]]+)\](.*)$/);
    if (headerMatch) {
      if (currentBlock) blocks.push(currentBlock);
      currentBlock = {
        tag: headerMatch[1].trim(),
        rawLines: [],
      };
      continue;
    }
    if (currentBlock) {
      currentBlock.rawLines.push(line);
    }
  }
  if (currentBlock) blocks.push(currentBlock);

  const cleanLines = (rawLines) =>
    rawLines
      .map((l) => l.trimEnd())
      .filter((l) => !/^---+$/.test(l.trim()))
      .join('\n')
      .trim();

  const unreleased = blocks.find((b) => /^unreleased$/i.test(b.tag));
  if (unreleased) {
    const body = cleanLines(unreleased.rawLines);
    if (body && /^-\s+/m.test(body)) {
      return body.replace(/^###\s+/gm, '#### ');
    }
  }

  const latestTagged = blocks.find((b) => !/^unreleased$/i.test(b.tag));
  if (latestTagged) {
    const body = cleanLines(latestTagged.rawLines);
    if (body && /^-\s+/m.test(body)) {
      return body.replace(/^###\s+/gm, '#### ');
    }
  }

  return [
    '#### Улучшения',
    '- Улучшена стабильность, скорость работы и экономия трафика.',
  ].join('\n');
}

function buildReleaseNotes({ version, sha, buildTime, changelogContent }) {
  const cleanVer = String(version || '0.2.0').replace(/^v/i, '').trim();
  const changelogBody = extractReleaseSections(changelogContent);

  return [
    `### Что нового в PixChats v${cleanVer}`,
    '',
    '<!-- PIXCHATS_CHANGELOG_START -->',
    changelogBody,
    '<!-- PIXCHATS_CHANGELOG_END -->',
    '',
    '---',
    '**Техническая информация сборки:**',
    `- Версия: v${cleanVer}`,
    `- Commit: ${sha || 'local'}`,
    `- Build-Time: ${buildTime}`,
    '',
  ].join('\n');
}

if (require.main === module) {
  const args = parseArgs(process.argv);
  const changelogContent = fs.existsSync(args.changelogPath)
    ? fs.readFileSync(args.changelogPath, 'utf8')
    : '';
  const notes = buildReleaseNotes({
    version: args.version,
    sha: args.sha,
    buildTime: args.buildTime,
    changelogContent,
  });

  if (args.outFile) {
    fs.writeFileSync(args.outFile, notes, 'utf8');
  } else {
    process.stdout.write(notes);
  }
}

module.exports = { extractReleaseSections, buildReleaseNotes };
