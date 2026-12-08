import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node-fetch', () => ({ default: vi.fn() }));
import fetch from 'node-fetch';
import logger from '../../src/logger.mjs';
import { addTracksToPlaylist, createPlaylist, findPlaylistByName, getPlaylistTrackUris, reorderPlaylistByDateAdded, searchAlbum } from '../../src/services/spotify/playlist.mjs';

function responses(...values) {
  for (const value of values) fetch.mockResolvedValueOnce({ ok: true, json: async () => value });
}

beforeEach(() => { vi.resetAllMocks(); vi.stubEnv('SPOTIFY_API_MODE', 'development'); });
afterEach(() => vi.unstubAllEnvs());

describe('Spotify playlist reads', () => {
  it('reads all track pages under a stable snapshot', async () => {
    responses({ snapshot_id: 's' },
      { total: 2, items: [{ item: { uri: 'a' } }], next: 'page2' },
      { total: 2, items: [{ item: { uri: 'b' } }], next: null }, { snapshot_id: 's' });
    expect(await getPlaylistTrackUris('token', 'id')).toEqual(new Set(['a', 'b']));
    expect(fetch.mock.calls[1][0]).toContain('/playlists/id/items?limit=50');
  });

  it.each([
    [{ total: 2, items: [{ item: { uri: 'a' } }], next: null }],
    [{ total: 1, items: [{ item: null }], next: null }],
  ])('rejects incomplete track results', async (page) => {
    responses({ snapshot_id: 's' }, page);
    await expect(getPlaylistTrackUris('token', 'id')).rejects.toThrow();
  });

  it('rejects a playlist changed during reading', async () => {
    responses({ snapshot_id: 's' }, { total: 0, items: [], next: null }, { snapshot_id: 'new' });
    await expect(getPlaylistTrackUris('token', 'id')).rejects.toThrow('changed');
  });

  it('ignores another owner and rejects duplicate owned names', async () => {
    const item = (id, owner) => ({ id, name: 'target', owner: { id: owner } });
    responses({ id: 'me' }, { total: 2, items: [item('other', 'them'), item('mine', 'me')], next: null });
    expect((await findPlaylistByName('token', 'target')).id).toBe('mine');
    responses({ id: 'me' }, { total: 2, items: [item('1', 'me'), item('2', 'me')], next: null });
    await expect(findPlaylistByName('token', 'target')).rejects.toThrow('Multiple');
  });

  it('rejects incomplete playlist listings', async () => {
    responses({ id: 'me' }, { total: 1, items: [], next: null });
    await expect(findPlaylistByName('token', 'target')).rejects.toThrow('Incomplete');
    expect(fetch.mock.calls[1][0]).toContain('/me/playlists?limit=50');
  });

  it('moves newer items forward and verifies the resulting order', async () => {
    const old = { item: { uri: 'old' }, added_at: '2024-01-01T00:00:00Z' };
    const newer = { item: { uri: 'new' }, added_at: '2024-02-01T00:00:00Z' };
    responses({ snapshot_id: 's1' }, { total: 2, items: [old, newer], next: null }, { snapshot_id: 's1' },
      { snapshot_id: 's2' }, { snapshot_id: 's2' }, { total: 2, items: [newer, old], next: null }, { snapshot_id: 's2' });
    await reorderPlaylistByDateAdded('token', 'id');
    const request = fetch.mock.calls[3][1];
    expect(request.method).toBe('PUT');
    expect(fetch.mock.calls[3][0]).toContain('/playlists/id/items');
    expect(JSON.parse(request.body)).toEqual({ range_start: 1, range_length: 1, insert_before: 0, snapshot_id: 's1' });
  });

  it('fails when the resulting order differs', async () => {
    const old = { item: { uri: 'old' }, added_at: '2024-01-01T00:00:00Z' };
    const newer = { item: { uri: 'new' }, added_at: '2024-02-01T00:00:00Z' };
    responses({ snapshot_id: 's1' }, { total: 2, items: [old, newer], next: null }, { snapshot_id: 's1' },
      { snapshot_id: 's2' }, { snapshot_id: 's2' }, { total: 2, items: [old, newer], next: null }, { snapshot_id: 's2' });
    await expect(reorderPlaylistByDateAdded('token', 'id')).rejects.toThrow('could not be verified: item order or date differs at position 1');
  });

  it('accepts a changed snapshot only when the stable read exactly matches the target', async () => {
    const item = { item: { uri: 'a' }, added_at: '2024-01-01T00:00:00Z' };
    responses({ snapshot_id: 's1' }, { total: 1, items: [item], next: null }, { snapshot_id: 's1' },
      { snapshot_id: 's2' }, { total: 1, items: [item], next: null }, { snapshot_id: 's2' });
    await expect(reorderPlaylistByDateAdded('token', 'id')).resolves.toBeUndefined();
  });

  it('rejects a changed snapshot when the stable read differs', async () => {
    const item = { item: { uri: 'a' }, added_at: '2024-01-01T00:00:00Z' };
    const changed = { item: { uri: 'b' }, added_at: '2024-01-01T00:00:00Z' };
    responses({ snapshot_id: 's1' }, { total: 1, items: [item], next: null }, { snapshot_id: 's1' },
      { snapshot_id: 's2' }, { total: 1, items: [changed], next: null }, { snapshot_id: 's2' });
    await expect(reorderPlaylistByDateAdded('token', 'id')).rejects.toThrow('item order or date differs');
  });

  it('rejects missing dates before sending a reorder', async () => {
    responses({ snapshot_id: 's' }, { total: 1, items: [{ item: { uri: 'a' } }], next: null }, { snapshot_id: 's' });
    await expect(reorderPlaylistByDateAdded('token', 'id')).rejects.toThrow('invalid Spotify track date');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('uses development endpoints for playlist creation and additions', async () => {
    responses({ id: 'new' }, { snapshot_id: 's' });
    await createPlaylist('token', 'me', 'name', 'description');
    await addTracksToPlaylist('token', 'new', ['spotify:track:a']);
    expect(fetch.mock.calls[0][0]).toBe('https://api.spotify.com/v1/me/playlists');
    expect(fetch.mock.calls[1][0]).toBe('https://api.spotify.com/v1/playlists/new/items');
  });

  it('supports extended quota playlist endpoints and legacy track fields', async () => {
    vi.stubEnv('SPOTIFY_API_MODE', 'extended');
    responses({ id: 'new' }, { snapshot_id: 's' }, { snapshot_id: 's' },
      { total: 1, items: [{ track: { uri: 'a' } }], next: null }, { snapshot_id: 's' });
    await createPlaylist('token', 'me', 'name', 'description');
    await addTracksToPlaylist('token', 'new', ['spotify:track:a']);
    expect(await getPlaylistTrackUris('token', 'new')).toEqual(new Set(['a']));
    expect(fetch.mock.calls[0][0]).toBe('https://api.spotify.com/v1/users/me/playlists');
    expect(fetch.mock.calls[1][0]).toBe('https://api.spotify.com/v1/playlists/new/tracks');
    expect(fetch.mock.calls[3][0]).toContain('/playlists/new/tracks?limit=100');
  });
});

describe('Spotify album search', () => {
  it('matches typographic and straight apostrophes without weakening identity checks', async () => {
    const right = { id: 'right', name: "Nature's Pill", artists: [{ name: 'Wishy' }] };
    responses({ albums: { items: [right] } });
    expect(await searchAlbum('token', 'Nature’s Pill', 'Wishy')).toEqual(right);
    expect(decodeURIComponent(fetch.mock.calls[0][0])).toContain('album:"nature\'s pill"');
  });
  it('skips unrelated results and accepts an album and artist match', async () => {
    const wrong = { id: 'wrong', name: 'Different', artists: [{ name: 'Artist' }] };
    const right = { id: 'right', name: 'Album', artists: [{ name: 'Artist' }] };
    responses({ albums: { items: [wrong] } }, { albums: { items: [wrong, right] } });
    expect(await searchAlbum('token', 'album', 'artist')).toEqual(right);
  });

  it('finds an unambiguous EP title variant with the same artist', async () => {
    const album = { id: 'ep', name: 'Rapid Response', artists: [{ name: 'Sun Araw' }] };
    for (let i = 0; i < 5; i++) responses({ albums: { items: [album] } });
    expect(await searchAlbum('token', 'Rapid Response EP', 'Sun Araw')).toEqual(album);
  });

  it('accepts a unique subtitle with matching artist', async () => {
    const album = { id: 'subtitle', name: 'Music Is Invisible (Pentimento Volume Three)', artists: [{ name: 'Jon Hassell' }] };
    for (let i = 0; i < 5; i++) responses({ albums: { items: [album] } });
    expect(await searchAlbum('token', 'Music Is Invisible', 'Jon Hassell')).toEqual(album);
  });

  it('does not treat a live edition as a subtitle', async () => {
    const album = { id: 'live', name: 'Album (Live)', artists: [{ name: 'Artist' }] };
    for (let i = 0; i < 5; i++) responses({ albums: { items: [album] } });
    expect(await searchAlbum('token', 'Album', 'Artist')).toBeNull();
  });

  it('matches a group name included in the title when the credited artist is a prefix', async () => {
    const album = { id: 'group', name: 'Cecil Taylor Unit Live at the KiMo Theater Albuquerque 1979', artists: [{ name: 'Cecil Taylor' }] };
    for (let i = 0; i < 5; i++) responses({ albums: { items: [album] } });
    expect(await searchAlbum('token', 'Live at the KiMo Theater Albuquerque 1979', 'Cecil Taylor Unit')).toEqual(album);
  });

  it('does not choose between exact matches with different album IDs', async () => {
    const items = [1, 2].map((id) => ({ id: String(id), name: 'Album', artists: [{ name: 'Artist' }] }));
    responses({ albums: { items } });
    expect(await searchAlbum('token', 'Album', 'Artist')).toEqual({ ambiguous: true });
  });

  it('uses an existing first track only when it uniquely identifies an album edition', async () => {
    const items = [1, 2].map((id) => ({ id: String(id), name: 'Album', artists: [{ name: 'Artist' }] }));
    responses({ albums: { items, total: 2 } }, { items: [{ uri: 'spotify:track:one' }] }, { items: [{ uri: 'spotify:track:two' }] });
    expect(await searchAlbum('token', 'Album', 'Artist', new Set(['spotify:track:one']))).toEqual(items[0]);
    responses({ albums: { items, total: 2 } }, { items: [{ uri: 'spotify:track:same' }] }, { items: [{ uri: 'spotify:track:same' }] }, { items: [{ uri: 'spotify:track:same' }] }, { items: [{ uri: 'spotify:track:same' }] });
    expect(await searchAlbum('token', 'Album', 'Artist', new Set(['spotify:track:same']))).toEqual(items[0]);
    responses({ albums: { items, total: 3 } });
    expect(await searchAlbum('token', 'Album', 'Artist', new Set(['spotify:track:one']))).toEqual({ ambiguous: true });
    responses({ albums: { items, total: 2 } }, { items: [{ uri: 'spotify:track:one' }] }, { items: [] }, { items: [{ uri: 'spotify:track:one' }] }, { items: [] });
    expect(await searchAlbum('token', 'Album', 'Artist', new Set(['spotify:track:one']))).toEqual({ ambiguous: true });
  });

  it('logs reviewable metadata for ambiguous album candidates', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const items = [1, 2].map((id) => ({ id: String(id), name: 'Album', total_tracks: 6, release_date: '2026-01-01', artists: [{ name: 'Artist' }] }));
    responses({ albums: { items } });
    expect(await searchAlbum('token', 'Album', 'Artist')).toEqual({ ambiguous: true });
    expect(warn).toHaveBeenCalledWith('Album match ambiguous', expect.objectContaining({
      candidates: expect.arrayContaining([expect.objectContaining({ id: '1', name: 'Album', total_tracks: 6, release_date: '2026-01-01' })]),
    }));
  });

  it('does not select between different possible editions', async () => {
    const items = [1, 2].map((id) => ({ id: String(id), name: 'Album', artists: [{ name: 'Artist' }] }));
    for (let i = 0; i < 5; i++) responses({ albums: { items } });
    expect(await searchAlbum('token', 'Album EP', 'Artist')).toEqual({ ambiguous: true });
  });

  it('accepts multiple editions only when they have the same first track', async () => {
    const items = [1, 2].map((id) => ({ id: String(id), name: 'Album', artists: [{ name: 'Artist' }] }));
    responses({ albums: { items, total: 2 } }, { items: [{ uri: 'spotify:track:same' }] }, { items: [{ uri: 'spotify:track:same' }] });
    expect(await searchAlbum('token', 'Album', 'Artist')).toEqual(items[0]);
  });

  it('uses the approved six-track Lydia Loveless EP only after validating Spotify metadata', async () => {
    const ep = { id: '0J7kGUV2WevEHEgsVBZx5W', name: 'Accolades', total_tracks: 6, artists: [{ name: 'Lydia Loveless' }] };
    responses(ep);
    expect(await searchAlbum('token', 'Accolades EP', 'Lydia Loveless')).toEqual(ep);
    expect(fetch.mock.calls[0][0]).toContain('/albums/0J7kGUV2WevEHEgsVBZx5W');
    responses(ep);
    expect(await searchAlbum('token', 'Accolades', 'Lydia Loveless')).toEqual(ep);
    responses({ ...ep, total_tracks: 1 });
    await expect(searchAlbum('token', 'Accolades EP', 'Lydia Loveless')).rejects.toThrow();
  });

  it('does not accept a different album or artist from fallback searches', async () => {
    const unrelated = { albums: { items: [{ id: 'wrong', name: 'Album', artists: [{ name: 'Other' }] }] } };
    responses(unrelated, unrelated, unrelated, unrelated, unrelated);
    expect(await searchAlbum('token', 'Album', 'Artist')).toBeNull();
  });

  it('propagates API errors and malformed responses', async () => {
    fetch.mockRejectedValueOnce(new Error('network failed'));
    await expect(searchAlbum('token', 'Album', 'Artist')).rejects.toThrow('network error');
    responses({ albums: {} });
    await expect(searchAlbum('token', 'Album', 'Artist')).rejects.toThrow('Incomplete');
  });
});
