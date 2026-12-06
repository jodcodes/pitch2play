import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultDir = fileURLToPath(new URL('../../../.state/', import.meta.url));
const stateDir = () => process.env.PITCH2PLAY_STATE_DIR || defaultDir;
const markerPath = () => path.join(stateDir(), 'pending-mail-move.json');

function syncDirectory() {
  const fd = fs.openSync(stateDir(), 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export function checkPendingMove() {
  try { fs.lstatSync(markerPath()); } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  throw new Error(`Pending mail move requires manual review: ${markerPath()}`);
}

export function beginPendingMove(uid, uidValidity, context = {}) {
  fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(markerPath(), 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify({ ...context, uid, uidValidity, pid: process.pid, startedAt: new Date().toISOString() }) + '\n');
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  syncDirectory();
}

export function finishPendingMove() {
  fs.unlinkSync(markerPath());
  syncDirectory();
}
