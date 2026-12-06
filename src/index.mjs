#!/usr/bin/env node
/**
 * CLI Entry Point
 * 
 * Main entry point for all operations:
 * - Pitchfork to Spotify playlist creation (default)
 * - Email trash mover (trash-move)
 * - Spotify OAuth setup (auth)
 * 
 * Usage:
 *   npm start                    - Create Spotify playlists
 *   npm run auth                 - Set up Spotify OAuth
 *   npm run trash-move -- [...args]  - Move emails to trash
 */

import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import logger from './logger.mjs';
import { syncPlaylistsFromEmails, setupOAuth } from './services/sync/playlists.mjs';
import { moveEmailsToTrashCli } from './cli.mjs';
import { withRunLock } from './utils/run-lock.mjs';

const command = process.argv[2];
const args = process.argv.slice(3);

async function main() {
  try {
    if ((command === '--auth' || command === 'auth') && args.length === 0) {
      logger.info('Starting Spotify OAuth authentication');
      await withRunLock(() => setupOAuth());
    } else if (command === 'trash-move' || command === 'move-trash') {
      logger.info('Moving emails to trash', { argsCount: args.length });
      await withRunLock(() => moveEmailsToTrashCli(args));
    } else if (command === undefined) {
      // Default: sync playlists
      logger.info('Creating Spotify playlists from Pitchfork emails');
      await withRunLock(() => syncPlaylistsFromEmails());
    } else {
      throw new Error(`Unknown command or unexpected arguments: ${command}`);
    }
  } catch (err) {
    logger.error('Fatal error', { error: err.message });
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
