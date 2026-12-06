import { beforeEach, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../src/services/email/trash-mover.mjs', () => ({
  connect: vi.fn(async () => ({})),
  moveUidsToTrash: vi.fn(async (_imap, _source, uids) => uids.length),
  closeConnection: vi.fn(async () => {}),
}));
import { moveEmailsToTrashCli } from '../../src/cli.mjs';
import { connect, moveUidsToTrash } from '../../src/services/email/trash-mover.mjs';

const credentials = ['--user', 'example', '--password', 'test', '--env-file', '/nonexistent'];
beforeEach(() => vi.clearAllMocks());

it.each(['1:*', '1:5', '0', '4294967296', '1,,2', '1,01'])('rejects unsafe UID list %s before connecting', async (uids) => {
  await expect(moveEmailsToTrashCli([...credentials, '--uids', uids])).rejects.toThrow('distinct positive');
  expect(connect).not.toHaveBeenCalled();
});

it('rejects misspelled options and missing values before connecting', async () => {
  await expect(moveEmailsToTrashCli([...credentials, '--uids', '1', '--dryrun'])).rejects.toThrow('Unknown option');
  await expect(moveEmailsToTrashCli([...credentials, '--uids', '--dry-run'])).rejects.toThrow('Missing value');
  expect(connect).not.toHaveBeenCalled();
});

it('passes explicit UIDs and dry-run through', async () => {
  await moveEmailsToTrashCli([...credentials, '--uids', '1, 2', '--dry-run']);
  expect(moveUidsToTrash).toHaveBeenCalledWith(expect.anything(), 'INBOX', ['1', '2'], null, true, { host: 'imap.mail.me.com', user: 'example' });
});

it('does not start sync for an unknown command', () => {
  const child = spawnSync(process.execPath, ['src/index.mjs', 'trash-mvoe'], { encoding: 'utf8' });
  expect(child.status).toBe(1);
  expect(child.stderr).toContain('Unknown command');
  expect(child.stdout).not.toContain('Creating Spotify playlists');
});

it('releases the run lock when displaying trash-move help', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch2play-help-'));
  try {
    const child = spawnSync(process.execPath, ['src/index.mjs', 'trash-move', '--help'], {
      encoding: 'utf8', env: { ...process.env, PITCH2PLAY_STATE_DIR: dir },
    });
    expect(child.status).toBe(0);
    expect(child.stdout).toContain('Move emails to trash');
    expect(fs.existsSync(path.join(dir, 'active-run.lock'))).toBe(false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
