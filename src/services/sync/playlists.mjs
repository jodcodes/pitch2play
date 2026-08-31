/**
 * Playlist Sync Service
 * 
 * Orchestrates Pitchfork email → Spotify playlist creation workflow.
 */

import logger from '../../logger.mjs';
import { validateConfig } from '../../config.mjs';
import { fetchAllMatchingEmails, moveEmailToTrash } from '../email/fetch.mjs';
import { extractAlbumArtistPairs } from '../email/parser.mjs';
import {
  getCurrentUserId,
  findPlaylistByName,
  createPlaylist,
  getPlaylistTrackUris,
  searchAlbum,
  getAlbumFirstTrackUri,
  addTracksToPlaylist,
  reorderPlaylistByDateAdded,
} from '../spotify/playlist.mjs';
import { getAccessTokenFromRefresh, loadRefreshToken, runInteractiveAuth } from '../spotify/oauth.mjs';
import { formatMonthYYYYMM, uniqueBy } from '../../utils/index.mjs';

const PLAYLIST_PREFIX = 'Pitchfork Best Albums';
const REPO_URL = 'https://github.com/jodcodes/pitch2play';
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 3000;

/**
 * Decide whether an email should be trashed based on album success ratio.
 * An email is trashed when ALL albums were added, or after retries when
 * more than half were added.
 * @param {number} totalPairs - Total album-artist pairs in the email
 * @param {number} successfulPairs - Pairs found and added to Spotify
 * @returns {boolean} True if the email should be moved to trash
 */
export function shouldTrashEmail(totalPairs, successfulPairs) {
  if (totalPairs === 0) return false;
  if (successfulPairs === totalPairs) return true;
  return successfulPairs > totalPairs / 2;
}

/**
 * Search for an album on Spotify and return its first track URI.
 * @param {string} accessToken - Spotify access token
 * @param {string} album - Album name
 * @param {string} artist - Artist name
 * @returns {Promise<string|null>} Track URI or null
 */
async function _searchAndGetTrackUri(accessToken, album, artist) {
  const foundAlbum = await searchAlbum(accessToken, album, artist);
  if (!foundAlbum) return null;
  return getAlbumFirstTrackUri(accessToken, foundAlbum.id);
}

/**
 * Create Spotify playlists from Pitchfork emails.
 *
 * Emails are only moved to trash when ALL their albums were found and
 * added to Spotify. Albums that fail the initial search are retried up
 * to MAX_RETRIES times. After retries, an email is still trashed if
 * more than half of its albums were added.
 *
 * @returns {Promise<void>}
 * @throws {Error} If workflow fails
 */
export async function syncPlaylistsFromEmails() {
  try {
    logger.info('Validating configuration...');
    validateConfig();

    const refreshToken = loadRefreshToken();
    if (!refreshToken) {
      throw new Error('No SPOTIFY_REFRESH_TOKEN found. Run `npm run auth` first.');
    }

    logger.info('Fetching Pitchfork emails...');
    const emails = await fetchAllMatchingEmails();

    if (!emails || emails.length === 0) {
      logger.info('No matching emails found');
      return;
    }

    logger.info('Processing emails', { count: emails.length });

    // Track which pairs come from which email (for per-email trash decisions)
    const emailUidToPairs = new Map();
    const monthToPairs = new Map();

    for (const mail of emails) {
      if (!String(mail.from).toLowerCase().includes('newsletter@pitchfork.com')) {
        continue;
      }

      const rawPairs = extractAlbumArtistPairs(mail.body);
      const pairs = uniqueBy(rawPairs, (p) => `${p.artist.toLowerCase()}::${p.album.toLowerCase()}`);

      if (!pairs || pairs.length === 0) {
        logger.warn('Email has no album-artist pairs', { uid: mail.uid });
        continue;
      }

      const emailDate = new Date(mail.date);
      const monthStr = formatMonthYYYYMM(emailDate);
      const existing = monthToPairs.get(monthStr) || [];
      monthToPairs.set(monthStr, existing.concat(pairs));

      if (Number.isInteger(mail.uid)) {
        emailUidToPairs.set(mail.uid, pairs);
      }
    }

    if (monthToPairs.size === 0) {
      logger.info('No usable emails with album-artist pairs');
      return;
    }

    const accessToken = await getAccessTokenFromRefresh(refreshToken);

    // Track which album keys were successfully found on Spotify
    const successfulAlbumKeys = new Set();

    for (const [monthStr, rawPairs] of monthToPairs.entries()) {
      const pairs = uniqueBy(rawPairs, (p) => `${p.artist.toLowerCase()}::${p.album.toLowerCase()}`);
      if (pairs.length === 0) continue;

      const playlistName = `${PLAYLIST_PREFIX} ${monthStr}`;
      const userId = await getCurrentUserId(accessToken);
      let playlist = await findPlaylistByName(accessToken, playlistName);

      if (!playlist) {
        const description = `Pitchfork's Best Reviewed Albums of ${monthStr} - ${REPO_URL}`;
        playlist = await createPlaylist(accessToken, userId, playlistName, description);
        logger.info('Playlist created', { name: playlist.name });
      } else {
        logger.info('Playlist found', { name: playlist.name });
      }

      let existingUris = await getPlaylistTrackUris(accessToken, playlist.id);

      // First pass: search and collect
      const failedPairs = [];
      const toAdd = [];

      for (const { album, artist } of pairs) {
        const key = `${artist.toLowerCase()}::${album.toLowerCase()}`;
        try {
          const firstTrackUri = await _searchAndGetTrackUri(accessToken, album, artist);
          if (!firstTrackUri) {
            logger.warn('No album found', { artist, album });
            failedPairs.push({ artist, album });
            continue;
          }

          successfulAlbumKeys.add(key);
          if (!existingUris.has(firstTrackUri) && !toAdd.includes(firstTrackUri)) {
            toAdd.push(firstTrackUri);
          }

          await new Promise((resolve) => setTimeout(resolve, 200));
        } catch (e) {
          logger.warn('Error processing album', { artist, album, error: e.message });
          failedPairs.push({ artist, album });
        }
      }

      if (toAdd.length > 0) {
        await addTracksToPlaylist(accessToken, playlist.id, toAdd);
        logger.info('Tracks added to playlist', { playlist: playlist.name, count: toAdd.length });
        await reorderPlaylistByDateAdded(accessToken, playlist.id);
        logger.info('Playlist reordered', { playlist: playlist.name });
      } else {
        logger.info('No new tracks to add', { playlist: playlist.name });
      }

      // Retry failed albums
      for (let retry = 0; retry < MAX_RETRIES && failedPairs.length > 0; retry++) {
        logger.info(`Retry round ${retry + 1}/${MAX_RETRIES}`, {
          failed: failedPairs.length,
          playlist: playlist.name,
        });
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));

        // Refresh playlist state after previous additions
        existingUris = await getPlaylistTrackUris(accessToken, playlist.id);
        const stillFailed = [];
        const retryToAdd = [];

        for (const { album, artist } of failedPairs) {
          const key = `${artist.toLowerCase()}::${album.toLowerCase()}`;
          try {
            const firstTrackUri = await _searchAndGetTrackUri(accessToken, album, artist);
            if (!firstTrackUri) {
              stillFailed.push({ artist, album });
              continue;
            }

            successfulAlbumKeys.add(key);
            if (!existingUris.has(firstTrackUri) && !retryToAdd.includes(firstTrackUri)) {
              retryToAdd.push(firstTrackUri);
            }
            logger.info('Album found on retry', { artist, album, retry: retry + 1 });
          } catch (e) {
            stillFailed.push({ artist, album });
          }
        }

        if (retryToAdd.length > 0) {
          await addTracksToPlaylist(accessToken, playlist.id, retryToAdd);
          logger.info('Retry tracks added', { playlist: playlist.name, count: retryToAdd.length });
          await reorderPlaylistByDateAdded(accessToken, playlist.id);
        }

        failedPairs.length = 0;
        failedPairs.push(...stillFailed);
      }

      if (failedPairs.length > 0) {
        logger.warn('Albums not found after retries', {
          playlist: playlist.name,
          failed: failedPairs.map((p) => `${p.artist} – ${p.album}`),
        });
      }
    }

    // Decide which emails to trash based on per-email success ratio
    const uidsToTrash = [];
    const uidsToKeep = [];

    for (const [uid, pairs] of emailUidToPairs.entries()) {
      const total = pairs.length;
      const successful = pairs.filter((p) =>
        successfulAlbumKeys.has(`${p.artist.toLowerCase()}::${p.album.toLowerCase()}`),
      ).length;

      if (shouldTrashEmail(total, successful)) {
        uidsToTrash.push(uid);
        if (successful === total) {
          logger.info(`Email ${uid}: all ${total} albums added → trashing`);
        } else {
          logger.info(`Email ${uid}: ${successful}/${total} albums added (>half) → trashing`);
        }
      } else {
        uidsToKeep.push(uid);
        logger.warn(`Email ${uid}: only ${successful}/${total} albums added → keeping for next run`);
      }
    }

    for (const uid of uidsToTrash) {
      try {
        await moveEmailToTrash(uid);
        logger.info('Email moved to trash', { uid });
      } catch (e) {
        logger.warn('Could not move email to trash', { uid, error: e.message });
      }
    }

    if (uidsToKeep.length > 0) {
      logger.info('Emails kept for next run', { count: uidsToKeep.length, uids: uidsToKeep });
    }

    logger.info('Playlist sync completed successfully');
  } catch (err) {
    logger.error('Playlist sync failed', { error: err.message, stack: err.stack });
    throw err;
  }
}

/**
 * Run OAuth setup.
 * @returns {Promise<void>}
 */
export async function setupOAuth() {
  try {
    logger.info('Starting OAuth setup...');
    await runInteractiveAuth();
  } catch (err) {
    logger.error('OAuth setup failed', { error: err.message });
    throw err;
  }
}
