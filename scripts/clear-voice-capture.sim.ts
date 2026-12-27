import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

test('清除录音遇到缺失或空目录参数时保留工作区，只清空明确指定的录音目录', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'bys-clear-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (...args: string[]) => spawnSync(process.execPath, [resolve('scripts/clear-voice-capture.mjs'), '--root', ...args], { cwd });
  const keep = join(cwd, 'keep');
  writeFileSync(keep, 'keep');
  for (const args of [[], [''], ['  '], ['--dry-run'], ['.'], [cwd]]) {
    assert.equal(existsSync(keep), true);
    const result = run(...args);
    assert.ok(existsSync(keep), '工作区文件不应被删除');
    assert.equal(result.status, 1);
  }
  const dir = join(cwd, 'recordings');
  mkdirSync(dir);
  const sample = join(dir, 'test.wav');
  writeFileSync(sample, 'sample');
  assert.equal(run(dir, '--dry-run').status, 0);
  assert.ok(existsSync(sample));
  assert.equal(run(dir).status, 0);
  assert.ok(!existsSync(sample) && existsSync(dir) && existsSync(keep));
});
