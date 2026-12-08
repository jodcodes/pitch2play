import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../src/config.mjs', () => ({ validateConfig: vi.fn() }));
vi.mock('../../src/services/email/fetch.mjs', () => ({
  fetchAllMatchingEmails: vi.fn(), isPitchforkNewsletterSender: vi.fn(() => true), moveEmailToTrash: vi.fn(),
}));
vi.mock('../../src/services/email/parser.mjs', () => ({ extractAlbumArtistPairs: vi.fn() }));
vi.mock('../../src/services/spotify/oauth.mjs', () => ({ loadRefreshToken: vi.fn(() => 'token'), getAccessTokenFromRefresh: vi.fn(async () => 'access'), runInteractiveAuth: vi.fn() }));
vi.mock('../../src/services/spotify/playlist.mjs', () => ({
  getCurrentUserId: vi.fn(async () => 'user'), findPlaylistByName: vi.fn(async () => ({ id: 'p', name: 'p' })),
  createPlaylist: vi.fn(), getPlaylistTrackUris: vi.fn(async () => new Set()),
  searchAlbum: vi.fn(async (_token, album) => ({ id: album })),
  getAlbumFirstTrackUri: vi.fn(async (_token, id) => id), addTracksToPlaylist: vi.fn(), reorderPlaylistByDateAdded: vi.fn(),
}));

import { syncPlaylistsFromEmails } from '../../src/services/sync/playlists.mjs';
import { fetchAllMatchingEmails, moveEmailToTrash } from '../../src/services/email/fetch.mjs';
import { extractAlbumArtistPairs } from '../../src/services/email/parser.mjs';
import { searchAlbum, getPlaylistTrackUris, reorderPlaylistByDateAdded } from '../../src/services/spotify/playlist.mjs';
import { beginPendingMove, checkPendingMove } from '../../src/services/email/pending-move.mjs';

const pairs = (count) => Array.from({ length: count }, (_, i) => ({ artist: `Artist ${i}`, album: `Album ${i}` }));
let stateDir;

describe('newsletter sync status', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch2play-test-'));
    vi.stubEnv('PITCH2PLAY_STATE_DIR', stateDir);
    vi.stubEnv('IMAP_MAILBOX', 'INBOX');
    searchAlbum.mockImplementation(async (_token, album) => ({ id: album }));
    getPlaylistTrackUris.mockImplementation(async () => new Set(pairs(10).map((p) => p.album)));
    fetchAllMatchingEmails.mockResolvedValue([{ uid: 123, uidValidity: 42, from: 'newsletter@pitchfork.com', date: '2026-11-01', body: '' }]);
    moveEmailToTrash.mockResolvedValue(true);
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(stateDir, { recursive: true, force: true }); });

  it('reports a newsletter with no recognized albums as incomplete', async () => {
    extractAlbumArtistPairs.mockReturnValue([]);
    await expect(syncPlaylistsFromEmails()).rejects.toThrow();
    expect(moveEmailToTrash).not.toHaveBeenCalled();
  });

  it('does not overwrite another pending move', () => {
    beginPendingMove(123, 42);
    expect(() => beginPendingMove(124, 42)).toThrow();
    expect(() => checkPendingMove()).toThrow('Pending mail move');
    expect(JSON.parse(fs.readFileSync(path.join(stateDir, 'pending-mail-move.json'), 'utf8')).uid).toBe(123);
  });

  it('moves a complete newsletter after all ten albums are added', async () => {
    extractAlbumArtistPairs.mockReturnValue(pairs(10));
    getPlaylistTrackUris.mockResolvedValueOnce(new Set());
    await expect(syncPlaylistsFromEmails()).resolves.toBeUndefined();
    expect(moveEmailToTrash).toHaveBeenCalledWith(123, 42, 'INBOX');
    expect(fs.existsSync(path.join(stateDir, 'pending-mail-move.json'))).toBe(false);
  });

  it('keeps the newsletter when an added track is absent on verification', async () => {
    extractAlbumArtistPairs.mockReturnValue(pairs(10));
    getPlaylistTrackUris.mockResolvedValueOnce(new Set());
    getPlaylistTrackUris.mockResolvedValueOnce(new Set(pairs(9).map((p) => p.album)));
    await expect(syncPlaylistsFromEmails()).rejects.toThrow('incomplete');
    expect(moveEmailToTrash).not.toHaveBeenCalled();
  });

  it('keeps and reports a newsletter when fewer than ten albums were parsed', async () => {
    extractAlbumArtistPairs.mockReturnValue(pairs(9));
    await expect(syncPlaylistsFromEmails()).rejects.toThrow();
    expect(moveEmailToTrash).not.toHaveBeenCalled();
  });

  it('does not treat success in another month as success in this playlist', async () => {
    fetchAllMatchingEmails.mockResolvedValue([
      { uid: 123, uidValidity: 42, from: 'newsletter@pitchfork.com', date: '2026-10-01', body: '' },
      { uid: 124, uidValidity: 42, from: 'newsletter@pitchfork.com', date: '2026-11-01', body: '' },
    ]);
    extractAlbumArtistPairs.mockReturnValue(pairs(10));
    searchAlbum.mockImplementation(async (_token, album) => {
      if (album === 'Album 0' && searchAlbum.mock.calls.filter((call) => call[1] === album).length > 1) throw new Error('Spotify error');
      return { id: album };
    });
    await expect(syncPlaylistsFromEmails()).rejects.toThrow();
    expect(moveEmailToTrash).toHaveBeenCalledWith(123, 42, 'INBOX');
    expect(moveEmailToTrash).not.toHaveBeenCalledWith(124, 42, 'INBOX');
  }, 20000);

  it('moves a newsletter after an album is confirmed missing', async () => {
    extractAlbumArtistPairs.mockReturnValue(pairs(10));
    searchAlbum.mockImplementation(async (_token, album) => album === 'Album 0' ? null : { id: album });
    await expect(syncPlaylistsFromEmails()).resolves.toBeUndefined();
    expect(moveEmailToTrash).toHaveBeenCalledWith(123, 42, 'INBOX');
  }, 20000);

  it('keeps a newsletter if an album remains ambiguous', async () => {
    extractAlbumArtistPairs.mockReturnValue(pairs(10));
    searchAlbum.mockImplementation(async (_token, album) => album === 'Album 0' ? { ambiguous: true } : { id: album });
    await expect(syncPlaylistsFromEmails()).rejects.toThrow('incomplete');
    expect(moveEmailToTrash).not.toHaveBeenCalled();
  }, 20000);

  it('keeps equal UIDs from different source folders separate', async () => {
    vi.stubEnv('IMAP_MAILBOX', 'NewMusicDigest');
    extractAlbumArtistPairs.mockReturnValue(pairs(10));
    await expect(syncPlaylistsFromEmails()).resolves.toBeUndefined();
    expect(moveEmailToTrash).toHaveBeenCalledWith(123, 42, 'NewMusicDigest');
    expect(moveEmailToTrash).toHaveBeenCalledWith(123, 42, 'INBOX');
  });

  it('reports an unsuccessful mail move as incomplete', async () => {
    extractAlbumArtistPairs.mockReturnValue(pairs(10));
    moveEmailToTrash.mockRejectedValueOnce(new Error('IMAP timeout'));
    await expect(syncPlaylistsFromEmails()).rejects.toThrow();
    const marker = JSON.parse(fs.readFileSync(path.join(stateDir, 'pending-mail-move.json'), 'utf8'));
    expect(marker).toMatchObject({ uid: 123, uidValidity: 42 });
    fetchAllMatchingEmails.mockClear();
    await expect(syncPlaylistsFromEmails()).rejects.toThrow('Pending mail move');
    expect(fetchAllMatchingEmails).not.toHaveBeenCalled();
  });

  it('rechecks ordering without new tracks and keeps mail if reordering fails', async () => {
    extractAlbumArtistPairs.mockReturnValue(pairs(10));
    getPlaylistTrackUris.mockResolvedValueOnce(new Set(pairs(10).map((p) => p.album)));
    reorderPlaylistByDateAdded.mockRejectedValueOnce(new Error('reorder failed'));
    await expect(syncPlaylistsFromEmails()).rejects.toThrow('reorder failed');
    expect(reorderPlaylistByDateAdded).toHaveBeenCalledOnce();
    expect(moveEmailToTrash).not.toHaveBeenCalled();
  });
});
