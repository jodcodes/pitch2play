/**
 * Playlist Sync Service
 * 
 * Orchestrates Pitchfork email → Spotify playlist creation workflow.
 */

import logger from '../../logger.mjs';
import { validateConfig } from '../../config.mjs';
import { fetchAllMatchingEmails, isPitchforkNewsletterSender, moveEmailToTrash } from '../email/fetch.mjs';
import { checkPendingMove, beginPendingMove, finishPendingMove } from '../email/pending-move.mjs';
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
const EXPECTED_ALBUMS = 10;
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 3000;

/**
 * Decide whether an email should be trashed based on album success ratio.
 * An email is trashed only when ALL albums were added.
 * @param {number} totalPairs - Total album-artist pairs in the email
 * @param {number} successfulPairs - Pairs found and added to Spotify
 * @returns {boolean} True if the email should be moved to trash
 */
export function shouldTrashEmail(totalPairs, successfulPairs) {
  if (totalPairs === 0) return false;
  return successfulPairs === totalPairs;
}

/**
 * Search for an album on Spotify and return its first track URI.
 * @param {string} accessToken - Spotify access token
 * @param {string} album - Album name
 * @param {string} artist - Artist name
 * @returns {Promise<string|null>} Track URI or null
 */
async function _searchAndGetTrackUri(accessToken, album, artist, existingUris) {
  const foundAlbum = await searchAlbum(accessToken, album, artist, existingUris);
  if (!foundAlbum) return null;
  return getAlbumFirstTrackUri(accessToken, foundAlbum.id);
}

/**
 * Create Spotify playlists from Pitchfork emails.
 *
 * Emails are only moved to trash when ALL their albums were found and
 * added to Spotify. Albums that fail the initial search are retried up
 * to MAX_RETRIES times. A newsletter is kept if fewer than ten albums
 * were parsed, any album failed, or moving the email failed.
 *
 * @returns {Promise<void>}
 * @throws {Error} If workflow fails
 */
export async function syncPlaylistsFromEmails() {
  try {
    checkPendingMove();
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
    let incomplete = false;

    for (const mail of emails) {
      if (!isPitchforkNewsletterSender(mail.from)) {
        continue;
      }

      const rawPairs = extractAlbumArtistPairs(mail.body);
      const pairs = uniqueBy(rawPairs, (p) => `${p.artist.toLowerCase()}::${p.album.toLowerCase()}`);

      if (!pairs || pairs.length === 0) {
        logger.warn('Email has no album-artist pairs', { uid: mail.uid });
        incomplete = true;
        continue;
      }

      const emailDate = new Date(mail.date);
      const monthStr = formatMonthYYYYMM(emailDate);
      const existing = monthToPairs.get(monthStr) || [];
      monthToPairs.set(monthStr, existing.concat(pairs));

      if (Number.isInteger(mail.uid) && mail.uid > 0) {
        emailUidToPairs.set(mail.uid, { pairs, monthStr, uidValidity: mail.uidValidity });
      } else {
        logger.warn('Email has no valid UID', { uid: mail.uid });
        incomplete = true;
      }
    }

    if (monthToPairs.size === 0) {
      if (incomplete) throw new Error('No usable albums in one or more newsletters');
      logger.info('No usable emails with album-artist pairs');
      return;
    }

    const accessToken = await getAccessTokenFromRefresh(refreshToken);

    // Track only albums verified in their target playlist.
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
      const foundTracks = new Map();

      for (const { album, artist } of pairs) {
        const key = `${artist.toLowerCase()}::${album.toLowerCase()}`;
        try {
          const firstTrackUri = await _searchAndGetTrackUri(accessToken, album, artist, existingUris);
          if (!firstTrackUri) {
            logger.warn('No album found', { artist, album });
            failedPairs.push({ artist, album });
            continue;
          }

          foundTracks.set(key, firstTrackUri);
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
            const firstTrackUri = await _searchAndGetTrackUri(accessToken, album, artist, existingUris);
            if (!firstTrackUri) {
              stillFailed.push({ artist, album });
              continue;
            }

            foundTracks.set(key, firstTrackUri);
            if (!existingUris.has(firstTrackUri) && !retryToAdd.includes(firstTrackUri)) {
              retryToAdd.push(firstTrackUri);
            }
            logger.info('Album found on retry', { artist, album, retry: retry + 1 });
          } catch (e) {
            logger.warn('Error processing album on retry', { artist, album, retry: retry + 1, error: e.message });
            stillFailed.push({ artist, album });
          }
        }

        if (retryToAdd.length > 0) {
          await addTracksToPlaylist(accessToken, playlist.id, retryToAdd);
          logger.info('Retry tracks added', { playlist: playlist.name, count: retryToAdd.length });
        }

        failedPairs.length = 0;
        failedPairs.push(...stillFailed);
      }

      await reorderPlaylistByDateAdded(accessToken, playlist.id);
      logger.info('Playlist order verified', { playlist: playlist.name });
      const verifiedUris = await getPlaylistTrackUris(accessToken, playlist.id);
      for (const [key, uri] of foundTracks) {
        if (verifiedUris.has(uri)) successfulAlbumKeys.add(`${monthStr}::${key}`);
        else logger.warn('Album track missing after playlist update', { playlist: playlist.name, albumKey: key, uri });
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

    for (const [uid, { pairs, monthStr, uidValidity }] of emailUidToPairs.entries()) {
      const total = pairs.length;
      const successful = pairs.filter((p) =>
        successfulAlbumKeys.has(`${monthStr}::${p.artist.toLowerCase()}::${p.album.toLowerCase()}`),
      ).length;

      if (total === EXPECTED_ALBUMS && shouldTrashEmail(total, successful)) {
        uidsToTrash.push({ uid, uidValidity });
        logger.info(`Email ${uid}: all ${total} albums added → trashing`);
      } else {
        uidsToKeep.push(uid);
        incomplete = true;
        logger.warn(`Email ${uid}: ${successful}/${total} albums added, ${EXPECTED_ALBUMS} expected → keeping for next run`);
      }
    }

    for (const { uid, uidValidity } of uidsToTrash) {
      try {
        beginPendingMove(uid, uidValidity, { source: process.env.IMAP_MAILBOX || 'INBOX', target: process.env.TRASH_MAILBOX || 'Deleted Messages', host: 'imap.mail.me.com', user: process.env.EMAIL_USER });
        await moveEmailToTrash(uid, uidValidity);
        finishPendingMove();
        logger.info('Email moved to trash', { uid });
      } catch (e) {
        logger.warn('Email move uncertain; check source and trash before retrying', { uid, error: e.message });
        throw e;
      }
    }

    if (uidsToKeep.length > 0) {
      logger.info('Emails kept for next run', { count: uidsToKeep.length, uids: uidsToKeep });
    }

    if (incomplete) throw new Error('Playlist sync incomplete; see warnings');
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
