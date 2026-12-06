/**
 * Email Trash Mover
 * 
 * Moves messages to trash folder via IMAP.
 * Uses MOVE or the UIDPLUS-scoped fallback provided by node-imap.
 */

import Imap from 'node-imap';
import logger from '../../logger.mjs';
import { checkPendingMove, beginPendingMove, finishPendingMove } from './pending-move.mjs';
import { imapStep, safeImapError } from './imap-step.mjs';

const DEFAULT_HOST = 'imap.mail.me.com';
const DEFAULT_PORT = 993;
const TRASH_KEYWORDS = ['trash', 'deleted', 'papierkorb', 'gelöscht', 'eliminados'];

/**
 * Connect to IMAP server.
 * @param {string} host - IMAP host
 * @param {string} user - Email address
 * @param {string} password - Email password
 * @param {number} port - IMAP port (default: 993)
 * @returns {Promise<Object>} IMAP connection
 * @throws {Error} If connection fails
 */
export async function connect(host, user, password, port = DEFAULT_PORT) {
  logger.info('Connecting to IMAP server', { host, user });
  const imap = new Imap({
      user,
      password,
      host,
      port,
      tls: true,
      autotls: 'required',
      authTimeout: 30000,
      socketTimeout: 60000,
  });
  imap.on('error', (err) => logger.error('IMAP connection error', { error: safeImapError(err).message }));
  try {
    await imapStep(imap, (resolve) => { imap.once('ready', resolve); imap.connect(); });
    logger.info('IMAP connection established');
    return imap;
  } catch (err) { imap.destroy(); throw err; }
}

/**
 * List all mailboxes on the server.
 * @param {Object} imap - IMAP connection
 * @returns {Promise<Array>} Array of { flags, name }
 */
async function _listMailboxes(imap) {
  return imapStep(imap, (resolve, reject) => {
    imap.getBoxes((err, boxes) => {
      if (err) {
        reject(new Error(`LIST failed: ${err.message}`));
        return;
      }
      try {
        const parsed = [];
        const visit = (tree, prefix = '') => {
          if (!tree || typeof tree !== 'object' || Array.isArray(tree)) throw new Error('Invalid mailbox listing');
          for (const [name, box] of Object.entries(tree)) {
            if (!box || !Array.isArray(box.attribs) || (box.children && typeof box.delimiter !== 'string')) {
              throw new Error('Invalid mailbox entry');
            }
            const fullName = prefix + name;
            if (!box.attribs.some((flag) => String(flag).toUpperCase() === '\\NOSELECT')) {
              parsed.push({ name: fullName, flags: box.attribs });
            }
            if (box.children) visit(box.children, fullName + box.delimiter);
          }
        };
        visit(boxes);
        resolve(parsed);
      } catch (error) { reject(error); }
    });
  });
}

/**
 * Find trash folder via SPECIAL-USE flags or name heuristics.
 * @param {Object} imap - IMAP connection
 * @returns {Promise<string|null>} Exact mailbox name or null
 */
export async function findTrashFolder(imap) {
  logger.info('Looking for trash folder via LIST');
  
  const boxes = await _listMailboxes(imap);
  
  // Primary: look for special-use flags
  const special = boxes.filter(({ flags }) => flags.some((flag) => String(flag).toLowerCase() === '\\trash'));
  if (special.length > 1) throw new Error('Multiple special-use trash folders; specify a target');
  if (special.length === 1) return special[0].name;
  
  // Secondary: name contains keyword
  const named = boxes.filter(({ name }) => TRASH_KEYWORDS.some((keyword) => name.toLowerCase().includes(keyword)));
  if (named.length > 1) throw new Error('Multiple possible trash folders; specify a target');
  if (named.length === 1) return named[0].name;
  
  logger.info('No trash folder found via heuristics');
  return null;
}

/**
 * Ensure mailbox exists; create if missing.
 * @param {Object} imap - IMAP connection
 * @param {string} target - Target mailbox name
 * @returns {Promise<boolean>} True if present/created
 */
export async function ensureMailbox(imap, target) {
  const boxes = await _listMailboxes(imap);
  const exists = boxes.some((box) => box.name === target);
  
  if (exists) {
    logger.info('Target mailbox exists', { target });
    return true;
  }
  
  logger.info('Target mailbox not found; attempting to create', { target });
  
  return imapStep(imap, (resolve, reject) => {
    imap.addBox(target, (err) => {
      if (err) {
        logger.error('Failed to create mailbox', { target, error: safeImapError(err).message });
        reject(err);
      } else {
        logger.info('Mailbox created', { target });
        resolve(true);
      }
    });
  });
}

/**
 * Check if server supports MOVE capability.
 * @param {Object} imap - IMAP connection
 * @returns {boolean} True if MOVE is supported
 */
function _supportsMove(imap) {
  return imap.serverSupports('MOVE') || imap.serverSupports('UIDPLUS');
}

/**
 * Move a single UID to target mailbox.
 * Requires MOVE or UIDPLUS to avoid a mailbox-wide expunge.
 * @param {Object} imap - IMAP connection
 * @param {string} uid - Message UID
 * @param {string} target - Target mailbox
 * @param {boolean} dryRun - Don't perform actual changes
 * @returns {Promise<boolean>} True on success
 */
export async function moveUid(imap, uid, target, dryRun = false) {
  logger.info('Moving UID to target mailbox', { uid, target, dryRun });
  
  if (dryRun) {
    logger.info('DRY RUN: would move UID', { uid, target });
    return true;
  }

  if (!_supportsMove(imap)) throw new Error('IMAP server lacks MOVE and UIDPLUS; refusing unsafe mailbox-wide expunge');
  await imapStep(imap, (resolve, reject) => {
    imap.move(uid, target, (err) => (err ? reject(err) : resolve()));
  });
  logger.info('UID moved', { uid });
  return true;
}

/**
 * Move multiple UIDs to trash folder.
 * @param {Object} imap - IMAP connection
 * @param {string} source - Source mailbox
 * @param {Array<string>} uids - UIDs to move
 * @param {string} target - Target mailbox (auto-detected if omitted)
 * @param {boolean} dryRun - Don't perform actual changes
 * @returns {Promise<number>} Number of successfully moved UIDs
 */
export async function moveUidsToTrash(imap, source, uids, target = null, dryRun = false, context = {}) {
  if (!uids || uids.length === 0) {
    logger.error('No UIDs provided');
    throw new Error('No UIDs provided');
  }
  if (!dryRun) checkPendingMove();
  let validityChanged = false;
  imap.on('uidvalidity', () => { validityChanged = true; });

  logger.info('Opening source mailbox', { source });
  
  const box = await imapStep(imap, (resolve, reject) => {
    imap.openBox(source, false, (err, selected) => (err ? reject(err) : resolve(selected)));
  });
  if (!dryRun && (!Number.isInteger(box?.uidvalidity) || box.uidvalidity <= 0)) throw new Error('Missing IMAP UID validity');

  let trashFolder = target;
  if (!trashFolder) {
    trashFolder = await findTrashFolder(imap);
    if (!trashFolder) {
      if (dryRun) throw new Error('No trash folder found; dry run cannot create one');
      const fallback = 'INBOX/Trash';
      const created = await ensureMailbox(imap, fallback);
      if (!created) {
        throw new Error('Could not determine or create trash mailbox');
      }
      trashFolder = fallback;
    }
  }

  logger.info('Using trash folder', { folder: trashFolder });
  if (trashFolder === source) throw new Error('Source and target mailbox must differ');
  if (!dryRun && !_supportsMove(imap)) throw new Error('IMAP server lacks MOVE and UIDPLUS; refusing unsafe mailbox-wide expunge');

  let successCount = 0;
  for (const uid of uids) {
    if (validityChanged) throw new Error('IMAP UID validity changed during move');
    if (!dryRun) beginPendingMove(Number(uid), box.uidvalidity, { ...context, source, target: trashFolder });
    const ok = await moveUid(imap, uid, trashFolder, dryRun);
    if (!dryRun) {
      const remaining = await imapStep(imap, (resolve, reject) => {
        imap.search([['UID', Number(uid)]], (err, results) => (err ? reject(err) : resolve(results)));
      });
      if (validityChanged || !Array.isArray(remaining) || remaining.length !== 0) throw new Error('Email move could not be verified in source mailbox');
      finishPendingMove();
    }
    if (ok) successCount += 1;
    await new Promise((resolve) => setTimeout(resolve, 200)); // Rate limit
  }

  return successCount;
}

/**
 * Close IMAP connection.
 * @param {Object} imap - IMAP connection
 * @returns {Promise<void>}
 */
export async function closeConnection(imap) {
  if (imap.state === 'disconnected' || imap.state === 'CLOSED') return;
  return new Promise((resolve) => {
    imap.once('close', resolve);
    imap.end();
  });
}
