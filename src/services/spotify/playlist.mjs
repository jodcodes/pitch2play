/**
 * Spotify Playlist Service
 * 
 * Handles Spotify playlist operations: creation, updates, track management.
 */

import fetch from 'node-fetch';
import logger from '../../logger.mjs';
import { stripHtml } from '../../utils/text.mjs';

const CHUNK_SIZE = 100; // Spotify API limit per request

function apiMode() {
  const mode = process.env.SPOTIFY_API_MODE || 'development';
  if (!['development', 'extended'].includes(mode)) throw new Error('SPOTIFY_API_MODE must be development or extended');
  return mode;
}

function playlistItemsUrl(playlistId) {
  const resource = apiMode() === 'extended' ? 'tracks' : 'items';
  return `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}/${resource}`;
}

/**
 * Make authenticated Spotify API request.
 * @param {string} method - HTTP method
 * @param {string} url - Request URL
 * @param {string} accessToken - Spotify access token
 * @param {Object} body - Request body (optional)
 * @returns {Promise<Object>} Response data
 * @throws {Error} If request fails
 */
async function _spotifyRequest(method, url, accessToken, body = null) {
  const options = {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
  };

  if (body) {
    options.body = JSON.stringify(body);
  }

  let res;
  try { res = await fetch(url, options); } catch (err) { throw new Error(`Spotify API ${method} request failed: network error`); }
  if (!res.ok) {
    logger.warn('Spotify API error', { status: res.status, method, path: new URL(url).pathname });
    throw new Error(`Spotify API error (${res.status})`);
  }

  try { return await res.json(); } catch (err) { throw new Error(`Spotify API ${method} response was invalid JSON`); }
}

/**
 * Get current Spotify user ID.
 * @param {string} accessToken - Spotify access token
 * @returns {Promise<string>} User ID
 * @throws {Error} If request fails
 */
export async function getCurrentUserId(accessToken) {
  const data = await _spotifyRequest('GET', 'https://api.spotify.com/v1/me', accessToken);
  return data.id;
}

/**
 * Find playlist by name.
 * @param {string} accessToken - Spotify access token
 * @param {string} name - Playlist name
 * @returns {Promise<Object|null>} Playlist or null
 */
export async function findPlaylistByName(accessToken, name) {
  const userId = await getCurrentUserId(accessToken);
  apiMode();
  let url = 'https://api.spotify.com/v1/me/playlists?limit=50';
  let found = null;
  let count = 0;
  let total;
  const visited = new Set();

  while (url) {
    if (visited.has(url)) throw new Error('Repeated Spotify playlist page');
    visited.add(url);
    const data = await _spotifyRequest('GET', url, accessToken);
    if (!Array.isArray(data.items) || !Number.isInteger(data.total) || data.total < 0 ||
        (total !== undefined && data.total !== total) || (data.next !== null && typeof data.next !== 'string')) {
      throw new Error('Incomplete Spotify playlist listing');
    }
    total = data.total;
    for (const playlist of data.items) {
      if (!playlist?.id || typeof playlist.name !== 'string' || !playlist.owner?.id) {
        throw new Error('Incomplete Spotify playlist entry');
      }
      if (playlist.name === name && playlist.owner.id === userId) {
        if (found) throw new Error(`Multiple owned playlists named ${name}`);
        found = playlist;
      }
    }
    count += data.items.length;
    url = data.next;
  }

  if (count !== total) throw new Error('Incomplete Spotify playlist listing');
  return found;
}

/**
 * Create a new playlist.
 * @param {string} accessToken - Spotify access token
 * @param {string} userId - User ID
 * @param {string} name - Playlist name
 * @param {string} description - Playlist description
 * @returns {Promise<Object>} Created playlist
 */
export async function createPlaylist(accessToken, userId, name, description) {
  return _spotifyRequest(
    'POST',
    apiMode() === 'extended' ? `https://api.spotify.com/v1/users/${encodeURIComponent(userId)}/playlists` : 'https://api.spotify.com/v1/me/playlists',
    accessToken,
    { name, description, public: false }
  );
}

/**
 * Get track URIs from playlist.
 * @param {string} accessToken - Spotify access token
 * @param {string} playlistId - Playlist ID
 * @returns {Promise<Set>} Set of track URIs
 */
async function readPlaylistTracks(accessToken, playlistId) {
  const items = [];
  const snapshotUrl = `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}?fields=snapshot_id`;
  const before = await _spotifyRequest('GET', snapshotUrl, accessToken);
  if (!before.snapshot_id) throw new Error('Missing Spotify playlist snapshot');
  const mode = apiMode();
  let url = `${playlistItemsUrl(playlistId)}?limit=${mode === 'extended' ? 100 : 50}`;
  let count = 0;
  let total;
  const visited = new Set();

  while (url) {
    if (visited.has(url)) throw new Error('Repeated Spotify track page');
    visited.add(url);
    const data = await _spotifyRequest('GET', url, accessToken);
    if (!Array.isArray(data.items) || !Number.isInteger(data.total) || data.total < 0 ||
        (total !== undefined && data.total !== total) || (data.next !== null && typeof data.next !== 'string')) {
      throw new Error('Incomplete Spotify track listing');
    }
    total = data.total;
    for (const entry of data.items) {
      const track = mode === 'extended' ? entry?.track : entry?.item;
      if (typeof track?.uri !== 'string' || !track.uri) throw new Error('Missing Spotify track URI');
      items.push({ track, added_at: entry.added_at });
    }
    count += data.items.length;
    url = data.next;
  }

  if (count !== total) throw new Error('Incomplete Spotify track listing');
  const after = await _spotifyRequest('GET', snapshotUrl, accessToken);
  if (before.snapshot_id !== after.snapshot_id) throw new Error('Spotify playlist changed while reading');
  return { items, snapshot: before.snapshot_id };
}

export async function getPlaylistTrackUris(accessToken, playlistId) {
  const { items } = await readPlaylistTracks(accessToken, playlistId);
  return new Set(items.map((item) => item.track.uri));
}

/**
 * Add tracks to playlist in batches.
 * @param {string} accessToken - Spotify access token
 * @param {string} playlistId - Playlist ID
 * @param {Array<string>} trackUris - Track URIs
 * @returns {Promise<void>}
 */
export async function addTracksToPlaylist(accessToken, playlistId, trackUris) {
  for (let i = 0; i < trackUris.length; i += CHUNK_SIZE) {
    const chunk = trackUris.slice(i, i + CHUNK_SIZE);
    await _spotifyRequest(
      'POST',
      playlistItemsUrl(playlistId),
      accessToken,
      { uris: chunk }
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * Reorder playlist by date added (newest first).
 * @param {string} accessToken - Spotify access token
 * @param {string} playlistId - Playlist ID
 * @returns {Promise<void>}
 */
export async function reorderPlaylistByDateAdded(accessToken, playlistId) {
  const { items, snapshot: initialSnapshot } = await readPlaylistTracks(accessToken, playlistId);
  if (items.some((item) => typeof item.added_at !== 'string' || !Number.isFinite(Date.parse(item.added_at)))) {
    throw new Error('Missing or invalid Spotify track date');
  }
  const sorted = [...items].sort((a, b) => Date.parse(b.added_at) - Date.parse(a.added_at));
  let snapshot = initialSnapshot;
  for (let i = 0; i < sorted.length; i++) {
    const from = items.indexOf(sorted[i]);
    if (from === i) continue;
    const result = await _spotifyRequest('PUT',
      playlistItemsUrl(playlistId), accessToken,
      { range_start: from, range_length: 1, insert_before: i, snapshot_id: snapshot });
    if (!result.snapshot_id) throw new Error('Missing Spotify snapshot after reorder');
    snapshot = result.snapshot_id;
    items.splice(i, 0, items.splice(from, 1)[0]);
  }
  const verified = await readPlaylistTracks(accessToken, playlistId);
  if (verified.items.length !== sorted.length) throw new Error('Spotify playlist reorder could not be verified: item count changed');
  const mismatch = verified.items.findIndex((item, i) => item.track.uri !== sorted[i].track.uri || item.added_at !== sorted[i].added_at);
  if (mismatch !== -1) throw new Error(`Spotify playlist reorder could not be verified: item order or date differs at position ${mismatch + 1}`);
  if (verified.snapshot !== snapshot) logger.warn('Spotify snapshot changed; stable playlist contents match the expected order');
}

/**
 * Search for album on Spotify.
 * @param {string} accessToken - Spotify access token
 * @param {string} album - Album name
 * @param {string} artist - Artist name
 * @returns {Promise<Object|null>} Album or null
 */
export async function searchAlbum(accessToken, album, artist, existingUris = new Set()) {
  const normalizeName = (value) => stripHtml(value).normalize('NFC').replace(/[‘’]/g, "'").toLowerCase().trim();
  const cleanAlbum = normalizeName(album);
  const cleanArtist = normalizeName(artist);
  if (!cleanAlbum || !cleanArtist) throw new Error('Album and artist are required');

  if (['accolades', 'accolades ep'].includes(cleanAlbum) && cleanArtist === 'lydia loveless') {
    const id = '0J7kGUV2WevEHEgsVBZx5W';
    const approved = await _spotifyRequest('GET', `https://api.spotify.com/v1/albums/${id}`, accessToken);
    if (approved.id !== id || normalizeName(approved.name || '') !== 'accolades' ||
        approved.total_tracks !== 6 || !approved.artists?.some((entry) => normalizeName(entry.name || '') === cleanArtist)) {
      throw new Error('Approved Lydia Loveless album metadata changed; inspect before syncing');
    }
    logger.info('Using approved album edition', { artist, album, spotifyAlbum: approved.name });
    return approved;
  }

  // Build search candidates with progressively looser criteria
  const candidates = [
    // 1. Full album + artist
    { album: cleanAlbum, artist: cleanArtist, weight: 1 },
    // 2. Album only
    { album: cleanAlbum, artist: null, weight: 2 },
    // 3. First few words of album + artist
    { album: cleanAlbum.split(/\s+/).slice(0, 3).join(' '), artist: cleanArtist, weight: 3 },
    // 4. First word of album + artist
    { album: cleanAlbum.split(/\s+/)[0], artist: cleanArtist, weight: 4 },
    // 5. Artist search (fallback)
    { album: null, artist: cleanArtist, weight: 5 },
  ];

  const variants = new Map();
  const candidateDetails = (albums) => [...albums.values()].map(({ id, name, total_tracks, release_date }) =>
    ({ id, name, total_tracks, release_date }));
  const sameFirstTrack = async (albums) => {
    const candidates = [...albums.values()];
    const tracks = await Promise.all(candidates.map((candidate) => getAlbumFirstTrackUri(accessToken, candidate.id)));
    return tracks[0] && tracks.every((track) => track === tracks[0]) ? candidates[0] : null;
  };
  const alreadyPresent = async (albums) => {
    if (!existingUris.size) return null;
    const candidates = [...albums.values()];
    const firstTracks = await Promise.all(candidates.map((candidate) => getAlbumFirstTrackUri(accessToken, candidate.id)));
    if (firstTracks.some((uri) => !uri)) return null;
    const matched = candidates.filter((_, index) => existingUris.has(firstTracks[index]));
    if (matched.length !== 1) return null;
    logger.info('Album edition identified by existing playlist track', { artist, album, spotifyAlbumId: matched[0].id });
    return matched[0];
  };
  const baseTitle = (name) => name.replace(/\s*(?:[-–—]\s*)?\bep\s*$/i, '').trim();
  const matchingTitle = (name) => {
    const normalized = normalizeName(name);
    if (baseTitle(normalized) === baseTitle(cleanAlbum)) return true;
    const subtitle = normalized.match(/^(.*?)\s+\(([^()]*)\)$/);
    return Boolean(subtitle && subtitle[1] === cleanAlbum &&
      !/\b(live|deluxe|remaster\w*|remix\w*|edition|expanded|acoustic|bonus|version)\b/i.test(subtitle[2]));
  };
  for (const { album: a, artist: ar } of candidates) {
    if (!a && !ar) continue; // Skip empty searches
    
    let q = '';
    if (a) q += `album:"${a}"`;
    if (ar) {
      if (q) q += ' ';
      q += `artist:"${ar}"`;
    }

    // Truncate if too long
    if (q.length > 250) {
      if (a) {
        const overflow = q.length - 250;
        const targetLen = Math.max(10, a.length - overflow - 10);
        const reduced = a.substring(0, targetLen);
        q = q.replace(`album:"${a}"`, `album:"${reduced}"`);
      }
      if (q.length > 230) {
        q = q.substring(0, 230);
      }
    }

    const url = `https://api.spotify.com/v1/search?type=album&limit=10&q=${encodeURIComponent(q)}`;
    const data = await _spotifyRequest('GET', url, accessToken);
    if (!Array.isArray(data.albums?.items)) throw new Error('Incomplete Spotify album search results');
    const matches = data.albums.items.filter((result) =>
      typeof result?.id === 'string' && result.id &&
      typeof result.name === 'string' && normalizeName(result.name) === cleanAlbum &&
      result.artists?.some((entry) => typeof entry.name === 'string' && normalizeName(entry.name) === cleanArtist)
    );
    const exact = new Map(matches.map((result) => [result.id, result]));
    if (exact.size > 1) {
      const existing = data.albums.total === data.albums.items.length ? await alreadyPresent(exact) : null;
      if (existing) return existing;
      const equivalent = data.albums.total === data.albums.items.length ? await sameFirstTrack(exact) : null;
      if (equivalent) return equivalent;
      logger.warn('Album match ambiguous', { artist, album, candidates: candidateDetails(exact) });
      return { ambiguous: true };
    }
    if (exact.size === 1) return exact.values().next().value;
    for (const result of data.albums.items) {
      if (typeof result?.id !== 'string' || !result.id || typeof result.name !== 'string') continue;
      const artists = (result.artists || []).filter((entry) => typeof entry?.name === 'string').map((entry) => normalizeName(entry.name));
      const sameArtist = artists.includes(cleanArtist) && baseTitle(cleanAlbum) && matchingTitle(result.name);
      const groupInTitle = normalizeName(result.name) === `${cleanArtist} ${cleanAlbum}` &&
        artists.some((name) => name.split(/\s+/).length >= 2 && cleanArtist.startsWith(`${name} `));
      if (sameArtist || groupInTitle) variants.set(result.id, result);
    }
  }

  if (variants.size === 1) {
    const result = variants.values().next().value;
    logger.info('Album matched with title variation', { artist, album, spotifyAlbum: result.name });
    return result;
  }
  if (variants.size > 1) {
    logger.warn('Album match ambiguous', { artist, album, candidates: candidateDetails(variants) });
    return { ambiguous: true };
  }
  return null;
}

/**
 * Get first track URI from album.
 * @param {string} accessToken - Spotify access token
 * @param {string} albumId - Album ID
 * @returns {Promise<string|null>} Track URI or null
 */
export async function getAlbumFirstTrackUri(accessToken, albumId) {
  const url = `https://api.spotify.com/v1/albums/${encodeURIComponent(albumId)}/tracks?limit=50`;
  const data = await _spotifyRequest('GET', url, accessToken);
  return data.items?.[0]?.uri || null;
}
