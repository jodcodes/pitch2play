import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { withRunLock } from '../../src/utils/run-lock.mjs';

const dirs = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it('prevents a second run while the first is active and releases after completion', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch2play-lock-'));
  dirs.push(dir);
  vi.stubEnv('PITCH2PLAY_STATE_DIR', dir);
  let release;
  const first = withRunLock(() => new Promise((resolve) => { release = resolve; }));
  await expect(withRunLock(async () => {})).rejects.toThrow('already running or requires review');
  release();
  await first;
  await expect(withRunLock(async () => 'ok')).resolves.toBe('ok');
});

it('releases after an operation fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch2play-lock-'));
  dirs.push(dir);
  vi.stubEnv('PITCH2PLAY_STATE_DIR', dir);
  await expect(withRunLock(async () => { throw new Error('test failure'); })).rejects.toThrow('test failure');
  await expect(withRunLock(async () => 'ok')).resolves.toBe('ok');
});

it('does not replace a marker left by an interrupted process', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch2play-lock-'));
  dirs.push(dir);
  vi.stubEnv('PITCH2PLAY_STATE_DIR', dir);
  const lock = path.join(dir, 'active-run.lock');
  fs.mkdirSync(lock);
  const run = vi.fn();
  await expect(withRunLock(run)).rejects.toThrow('already running or requires review');
  expect(run).not.toHaveBeenCalled();
  expect(fs.existsSync(lock)).toBe(true);
});
