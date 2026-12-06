import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('node-fetch', () => ({ default: vi.fn() }));
import fetch from 'node-fetch';
import { getCurrentUserId } from '../../src/services/spotify/playlist.mjs';
import { getAccessTokenFromRefresh } from '../../src/services/spotify/oauth.mjs';

beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it('does not expose a credential echoed in a Spotify API error', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  fetch.mockResolvedValueOnce({ ok: false, status: 401, text: async () => 'echo: fake-secret-token' });
  let caught;
  try { await getCurrentUserId('fake-secret-token'); } catch (error) { caught = error; }
  expect(caught?.message).toContain('401');
  expect(caught?.message).not.toContain('fake-secret-token');
  expect(JSON.stringify(warn.mock.calls)).not.toContain('fake-secret-token');
});

it('does not expose Spotify credentials in transport or response parsing errors', async () => {
  fetch.mockRejectedValueOnce(new Error('fake-secret-token'));
  await expect(getCurrentUserId('fake-secret-token')).rejects.not.toThrow('fake-secret-token');
  fetch.mockResolvedValueOnce({ ok: true, json: async () => { throw new Error('fake-secret-token'); } });
  await expect(getCurrentUserId('fake-secret-token')).rejects.not.toThrow('fake-secret-token');
});

it('does not expose a credential echoed in a token refresh error', async () => {
  vi.stubEnv('SPOTIFY_CLIENT_ID', 'fake-client');
  vi.stubEnv('SPOTIFY_CLIENT_SECRET', 'fake-client-secret');
  fetch.mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'echo: fake-refresh-token' });
  await expect(getAccessTokenFromRefresh('fake-refresh-token')).rejects.toThrow('400');
  fetch.mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'echo: fake-refresh-token' });
  await expect(getAccessTokenFromRefresh('fake-refresh-token')).rejects.not.toThrow('fake-refresh-token');
});

it('does not expose credentials in transport or JSON parsing errors', async () => {
  vi.stubEnv('SPOTIFY_CLIENT_ID', 'fake-client');
  vi.stubEnv('SPOTIFY_CLIENT_SECRET', 'fake-client-secret');
  fetch.mockRejectedValueOnce(new Error('fake-client-secret'));
  await expect(getAccessTokenFromRefresh('fake-refresh-token')).rejects.not.toThrow('fake-client-secret');
  fetch.mockResolvedValueOnce({ ok: true, json: async () => { throw new Error('fake-refresh-token'); } });
  await expect(getAccessTokenFromRefresh('fake-refresh-token')).rejects.not.toThrow('fake-refresh-token');
});
