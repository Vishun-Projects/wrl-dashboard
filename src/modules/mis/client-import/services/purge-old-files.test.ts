import { access, mkdtemp, utimes, writeFile, mkdir } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  IMPORT_FILE_UNAVAILABLE_LABEL,
  IMPORT_FILE_RETENTION_DAYS,
  canManageImportFile,
  importFileRetentionTooltip,
  isImportFilePastRetention,
} from './file-retention';
import { resolveImportDir, sweepImportFilesOlderThan } from './file-store';
import {
  DEFAULT_IMPORT_FILE_RETENTION_DAYS,
  resolveImportFileRetentionDays,
} from './purge-old-files';

describe('resolveImportFileRetentionDays', () => {
  it('defaults to one week', () => {
    expect(resolveImportFileRetentionDays({} as NodeJS.ProcessEnv)).toBe(
      DEFAULT_IMPORT_FILE_RETENTION_DAYS
    );
    expect(DEFAULT_IMPORT_FILE_RETENTION_DAYS).toBe(IMPORT_FILE_RETENTION_DAYS);
    expect(IMPORT_FILE_RETENTION_DAYS).toBe(7);
  });

  it('reads positive env override', () => {
    expect(
      resolveImportFileRetentionDays({
        MIS_CLIENT_IMPORT_FILE_RETENTION_DAYS: '14',
      } as unknown as NodeJS.ProcessEnv)
    ).toBe(14);
  });

  it('falls back on garbage / non-positive', () => {
    expect(
      resolveImportFileRetentionDays({
        MIS_CLIENT_IMPORT_FILE_RETENTION_DAYS: '0',
      } as unknown as NodeJS.ProcessEnv)
    ).toBe(7);
  });
});

describe('import file retention UI rules', () => {
  const now = Date.parse('2026-07-27T10:00:00+05:30');

  it('locks actions after 7 days even if path still set', () => {
    expect(
      canManageImportFile({
        uploadedAt: '2026-06-25T12:00:00.000Z',
        fileRetained: true,
        storedFilePath: 'coke/x/file.xlsx',
        nowMs: now,
      })
    ).toBe(false);
    expect(isImportFilePastRetention('2026-06-25T12:00:00.000Z', 7, now)).toBe(true);
  });

  it('allows download/delete inside window when file is retained', () => {
    expect(
      canManageImportFile({
        uploadedAt: '2026-07-24T12:00:00.000Z',
        fileRetained: true,
        nowMs: now,
      })
    ).toBe(true);
  });

  it('blocks when file already purged inside window', () => {
    expect(
      canManageImportFile({
        uploadedAt: '2026-07-24T12:00:00.000Z',
        fileRetained: false,
        nowMs: now,
      })
    ).toBe(false);
  });

  it('explains retention on unavailable label', () => {
    expect(IMPORT_FILE_UNAVAILABLE_LABEL).toBe('Unavailable');
    expect(importFileRetentionTooltip()).toBe('Kept for 7 days only');
  });
});

describe('resolveImportDir', () => {
  it('prefers MIS_CLIENT_IMPORT_DIR over cwd cache', () => {
    expect(
      resolveImportDir({
        MIS_CLIENT_IMPORT_DIR: '/opt/wrl/shared/mis-client-import',
      } as unknown as NodeJS.ProcessEnv)
    ).toBe('/opt/wrl/shared/mis-client-import');
  });

  it('maps …/current cwd to sibling shared/mis-client-import', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'vps-release-'));
    const current = path.join(root, 'current');
    await mkdir(current, { recursive: true });
    const prev = process.cwd();
    try {
      process.chdir(current);
      expect(resolveImportDir({} as NodeJS.ProcessEnv).replace(/\\/g, '/')).toBe(
        path.join(root, 'shared', 'mis-client-import').replace(/\\/g, '/')
      );
    } finally {
      process.chdir(prev);
    }
  });
});

describe('sweepImportFilesOlderThan', () => {
  it('deletes files older than retention and keeps recent ones', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'mis-import-sweep-'));
    const oldFile = path.join(root, 'cadbury', 'old', 'Mondelez.csv');
    const newFile = path.join(root, 'coke', 'new', 'HCCB.xlsx');
    await mkdir(path.dirname(oldFile), { recursive: true });
    await mkdir(path.dirname(newFile), { recursive: true });
    await writeFile(oldFile, 'old');
    await writeFile(newFile, 'new');
    const nineDaysAgo = new Date(Date.now() - 9 * 86_400_000);
    await utimes(oldFile, nineDaysAgo, nineDaysAgo);

    const deleted = await sweepImportFilesOlderThan(7, {
      ...process.env,
      MIS_CLIENT_IMPORT_DIR: root,
    });

    expect(deleted).toBe(1);
    await expect(access(newFile)).resolves.toBeUndefined();
    await expect(access(oldFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
