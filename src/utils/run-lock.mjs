import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultDir = fileURLToPath(new URL('../../.state/', import.meta.url));

export async function withRunLock(run) {
  const stateDir = process.env.PITCH2PLAY_STATE_DIR || defaultDir;
  const lockDir = path.join(stateDir, 'active-run.lock');
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  try {
    fs.mkdirSync(lockDir, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Pitch2Play already running or requires review: ${lockDir}`);
    throw error;
  }
  const owner = path.join(lockDir, 'owner.json');
  try {
    fs.writeFileSync(owner, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
    return await run();
  } finally {
    if (fs.existsSync(owner)) fs.unlinkSync(owner);
    fs.rmdirSync(lockDir);
  }
}
