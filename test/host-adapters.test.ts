import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { sanitizePreviewSettings, type PreviewSettings } from '../src/preview/previewProtocol';
import { shadowCopy } from '../src/preview/shadowCopy';
import { validateSettingValue } from '../src/ui/settingsProtocol';
import { KeyedAsyncMutex } from '../src/util/asyncMutex';
import { ProcessTimeoutError, runProcess } from '../src/util/process';

describe('SettingsPanel value validation', () => {
  it('validates enums, booleans, bounded integers, string arrays, and strings', () => {
    assert.deepEqual(validateSettingValue({ enum: ['Fluent', 'Simple', 'HighContrast'] }, 'Simple'), { ok: true, value: 'Simple' });
    assert.equal(validateSettingValue({ enum: ['Fluent', 'Simple'] }, 'Unknown').ok, false);
    assert.equal(validateSettingValue({ enum: ['Fluent', 'Simple'] }, 42).ok, false);

    assert.deepEqual(validateSettingValue({ type: 'boolean' }, true), { ok: true, value: true });
    assert.equal(validateSettingValue({ type: 'boolean' }, 'true').ok, false);

    assert.deepEqual(validateSettingValue({ type: 'integer', minimum: 0, maximum: 65535 }, 5000.9), { ok: true, value: 5000 });
    assert.equal(validateSettingValue({ type: 'integer', minimum: 0, maximum: 65535 }, -1).ok, false);
    assert.equal(validateSettingValue({ type: 'integer', minimum: 0, maximum: 65535 }, 70000).ok, false);
    assert.equal(validateSettingValue({ type: 'integer', minimum: 0, maximum: 65535 }, Number.NaN).ok, false);
    assert.equal(validateSettingValue({ type: 'number' }, Number.POSITIVE_INFINITY).ok, false);

    assert.deepEqual(validateSettingValue({ type: 'array' }, ['AuditLog', 'Telemetry']), { ok: true, value: ['AuditLog', 'Telemetry'] });
    assert.equal(validateSettingValue({ type: 'array' }, ['ok', 123]).ok, false);
    assert.equal(validateSettingValue({ type: 'array' }, 'not-an-array').ok, false);

    assert.deepEqual(validateSettingValue({ type: 'string' }, 'bg-BG'), { ok: true, value: 'bg-BG' });
    assert.equal(validateSettingValue({ type: 'string' }, null).ok, false);
  });
});

describe('PreviewManager settings sanitization', () => {
  const fallback: PreviewSettings = {
    theme: 'Dark',
    themeFamily: 'Fluent',
    inspector: false,
    culture: '',
    device: 'design',
    customSize: { width: 800, height: 600 },
  };

  it('clamps customSize and falls back on invalid theme, family, or non-string fields', () => {
    const sanitized = sanitizePreviewSettings(
      {
        theme: 'Evil' as unknown as PreviewSettings['theme'],
        themeFamily: 'Custom' as unknown as PreviewSettings['themeFamily'],
        inspector: 1 as unknown as boolean,
        culture: 123 as unknown as string,
        device: null as unknown as string,
        customSize: { width: 10, height: 99999 },
      },
      fallback,
    );
    assert.equal(sanitized.theme, 'Dark');
    assert.equal(sanitized.themeFamily, 'Fluent');
    assert.equal(sanitized.inspector, true);
    assert.equal(sanitized.culture, '');
    assert.equal(sanitized.device, 'design');
    assert.deepEqual(sanitized.customSize, { width: 50, height: 10_000 });
  });

  it('ignores non-finite or non-positive customSize values', () => {
    const sanitized = sanitizePreviewSettings(
      {
        theme: 'Light',
        themeFamily: 'HighContrast',
        inspector: false,
        culture: 'bg-BG',
        device: 'custom',
        customSize: { width: Number.NaN, height: -100 },
      },
      fallback,
    );
    assert.equal(sanitized.theme, 'Light');
    assert.equal(sanitized.themeFamily, 'HighContrast');
    assert.equal(sanitized.culture, 'bg-BG');
    assert.deepEqual(sanitized.customSize, fallback.customSize);
  });
});

describe('KeyedAsyncMutex (LocalizationService write serialization)', () => {
  it('serializes concurrent mutations for the same key and recovers after errors', async () => {
    const mutex = new KeyedAsyncMutex();
    const events: string[] = [];
    let counter = 0;

    const tasks = [
      mutex.run('projA', async () => {
        const snapshot = counter;
        events.push('A1-start');
        await new Promise((r) => setTimeout(r, 20));
        counter = snapshot + 1;
        events.push('A1-end');
        return counter;
      }),
      mutex.run('projA', async () => {
        events.push('A2-fail');
        throw new Error('simulated write error');
      }),
      mutex.run('projA', async () => {
        const snapshot = counter;
        events.push('A3-start');
        await new Promise((r) => setTimeout(r, 5));
        counter = snapshot + 1;
        events.push('A3-end');
        return counter;
      }),
      mutex.run('projB', async () => {
        events.push('B1-run');
        return 'ok';
      }),
    ];

    const settled = await Promise.allSettled(tasks);
    assert.equal(settled[0].status, 'fulfilled');
    assert.equal(settled[1].status, 'rejected');
    assert.equal(settled[2].status, 'fulfilled');
    assert.equal((settled[2] as PromiseFulfilledResult<number>).value, 2);
    assert.equal(settled[3].status, 'fulfilled');
    assert.deepEqual(
      events.filter((e) => e.startsWith('A')),
      ['A1-start', 'A1-end', 'A2-fail', 'A3-start', 'A3-end'],
    );
    // All completed locks are cleaned up from the internal map.
    await new Promise((r) => setImmediate(r));
    assert.equal(mutex.activeCount, 0);
  });
});

describe('shadowCopy filesystem isolation', () => {
  it('copies files with 0o700 permissions on POSIX, prunes stale files, and replaces symlinks safely', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'avalonia-shadow-test-'));
    try {
      const srcDir = path.join(tmp, 'bin');
      const dest = path.join(tmp, 'shadow-dest');
      const outside = path.join(tmp, 'outside.txt');
      await fs.mkdir(path.join(srcDir, 'sub'), { recursive: true });
      await fs.writeFile(path.join(srcDir, 'App.dll'), 'v1');
      await fs.writeFile(path.join(srcDir, 'sub', 'Dep.dll'), 'dep1');
      await fs.writeFile(outside, 'DO_NOT_OVERWRITE');

      const copied = await shadowCopy(srcDir, dest);
      assert.equal(copied, 2);
      assert.equal(await fs.readFile(path.join(dest, 'App.dll'), 'utf8'), 'v1');
      assert.equal(await fs.readFile(path.join(dest, 'sub', 'Dep.dll'), 'utf8'), 'dep1');

      if (process.platform !== 'win32') {
        const mode = (await fs.stat(dest)).mode & 0o777;
        assert.equal(mode, 0o700);
      }

      // Plant a stale file and (on POSIX) a symlink pointing outside the shadow directory.
      await fs.writeFile(path.join(dest, 'Stale.dll'), 'stale');
      if (process.platform !== 'win32') {
        await fs.unlink(path.join(dest, 'App.dll'));
        await fs.symlink(outside, path.join(dest, 'App.dll'));
      }
      await fs.writeFile(path.join(srcDir, 'App.dll'), 'v2-updated');

      await shadowCopy(srcDir, dest);
      assert.equal(await fs.readFile(path.join(dest, 'App.dll'), 'utf8'), 'v2-updated');
      assert.equal(await fs.readFile(outside, 'utf8'), 'DO_NOT_OVERWRITE');
      await assert.rejects(() => fs.stat(path.join(dest, 'Stale.dll')));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('runProcess hardening', () => {
  it('throws ProcessTimeoutError when a subprocess exceeds timeoutMs', async () => {
    await assert.rejects(
      () => runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { timeoutMs: 150 }),
      (err: unknown) => err instanceof ProcessTimeoutError,
    );
  });

  it('captures stdout cleanly for normal commands', async () => {
    const result = await runProcess(process.execPath, ['-e', 'process.stdout.write("hello-avalonia")'], { timeoutMs: 5000 });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, 'hello-avalonia');
  });
});
