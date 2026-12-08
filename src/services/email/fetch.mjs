/**
 * Email Fetching Service
 * 
 * Handles email retrieval via IMAP connection.
 */

import Imap from 'node-imap';
import logger from '../../logger.mjs';
import { decodeMimeEncodedWords } from '../../utils/text.mjs';
import { imapStep, safeImapError } from './imap-step.mjs';

const BATCH_SIZE = 20; // Process emails in batches
const PITCHFORK_NEWSLETTER_SENDERS = new Set([
  'newsletter@pitchfork.com',
  'newsletter@newsletter.pitchfork.com',
]);

/**
 * Determine whether a From header belongs to an official Pitchfork newsletter sender.
 * @param {string} from - Decoded From header
 * @returns {boolean} Whether the sender is accepted
 */
export function isPitchforkNewsletterSender(from) {
  const address = String(from).match(/<([^>]+)>/)?.[1] || String(from);
  return PITCHFORK_NEWSLETTER_SENDERS.has(address.trim().toLowerCase());
}

/**
 * Open IMAP connection.
 * @returns {Promise<Object>} IMAP connection
 * @throws {Error} If connection fails
 */
export function openImapConnection() {
  return new Promise((resolve, reject) => {
    const imap = new Imap({
      user: process.env.EMAIL_USER,
      password: process.env.EMAIL_PASS,
      host: 'imap.mail.me.com',
      port: 993,
      tls: true,
      autotls: 'required',
      authTimeout: 30000,
      socketTimeout: 60000,
    });

    imap.on('error', (err) => logger.error('IMAP connection error', { error: safeImapError(err).message }));
    imapStep(imap, (done) => {
      imap.once('ready', done);
      imap.connect();
    }).then(() => resolve(imap), (err) => { imap.destroy(); reject(err); });
  });
}

/**
 * Fetch all matching Pitchfork emails.
 * @returns {Promise<Array>} Array of email objects
 */
export async function fetchAllMatchingEmails(mailbox = process.env.IMAP_MAILBOX || 'INBOX') {
  const imap = await openImapConnection();
  let validityChanged = false;
  imap.on('uidvalidity', () => { validityChanged = true; });
  try {
    const box = await imapStep(imap, (resolve, reject) => {
      imap.openBox(mailbox, false, (err, selected) => (err ? reject(err) : resolve(selected)));
    });
    if (!Number.isInteger(box?.uidvalidity) || box.uidvalidity <= 0) throw new Error('Missing IMAP UID validity');
    const uidValidity = box.uidvalidity;

    const criteria = [
      'ALL',
      ['OR', ['FROM', 'newsletter@pitchfork.com'], ['FROM', 'newsletter@newsletter.pitchfork.com']],
      ['SUBJECT', '10 Best Reviewed Albums of the Week'],
    ];

    const uids = await imapStep(imap, (resolve, reject) => {
      imap.search(criteria, (err, results) => (err ? reject(err) : resolve(results)));
    });

    if (!Array.isArray(uids) || uids.some((uid) => !Number.isInteger(uid) || uid <= 0) ||
        new Set(uids).size !== uids.length) throw new Error('Invalid IMAP search results');
    if (uids.length === 0) {
      if (validityChanged) throw new Error('IMAP UID validity changed during fetch');
      return [];
    }

    uids.sort((a, b) => a - b);

    const emails = [];

    for (let i = 0; i < uids.length; i += BATCH_SIZE) {
      const batch = uids.slice(i, i + BATCH_SIZE);
      const messages = await imapStep(imap, (resolve, reject) => {
        const f = imap.fetch(batch, {
          bodies: ['HEADER.FIELDS (DATE SUBJECT FROM)', 'TEXT'],
          struct: true,
          uid: true,
        });

        const messages = [];

        f.on('message', (msg) => {
          const agg = { uid: null, headers: '', body: '' };

          msg.on('attributes', (attrs) => {
            agg.uid = attrs && attrs.uid ? attrs.uid : agg.uid;
          });

          msg.on('body', (stream, info) => {
            const chunks = [];
            stream.on('data', (chunk) => chunks.push(chunk));
            stream.once('error', reject);
            stream.on('end', () => {
              const buffer = Buffer.concat(chunks).toString('utf8');
              if (info.which && String(info.which).toUpperCase().includes('HEADER')) {
                agg.headers += buffer;
              } else {
                agg.body += buffer;
              }
            });
          });

          msg.once('end', () => {
            messages.push(agg);
          });
          msg.once('error', reject);
        });

        f.once('error', (err) => reject(err));
        f.once('end', () => resolve(messages));
      });
      const received = new Set(messages.map((message) => message.uid));
      if (messages.length !== batch.length || received.size !== batch.length || batch.some((uid) => !received.has(uid))) {
        throw new Error('Incomplete IMAP message batch');
      }
      for (const { uid, headers, body } of messages) {
        const unfolded = headers.replace(/\r?\n[ \t]+/g, ' ');
        const dateMatch = unfolded.match(/^Date:[ \t]*(.*)$/im);
        const fromMatch = unfolded.match(/^From:[ \t]*(.*)$/im);
        const subjectMatch = unfolded.match(/^Subject:[ \t]*(.*)$/im);
        const date = dateMatch && new Date(dateMatch[1]);
        if (!date || !Number.isFinite(date.getTime()) || !fromMatch?.[1]?.trim() || !subjectMatch?.[1]?.trim() || !body.trim()) {
          throw new Error(`Incomplete IMAP message ${uid}`);
        }
        emails.push({ uid, uidValidity, date, from: decodeMimeEncodedWords(fromMatch[1]), subject: decodeMimeEncodedWords(subjectMatch[1]), body });
      }
    }

    if (validityChanged) throw new Error('IMAP UID validity changed during fetch');
    return emails;
  } finally {
    imap.end();
  }
}

/**
 * Move email to trash.
 * @param {number} uid - Email UID
 * @param {number} uidValidity - UID validity from the original mailbox selection
 * @returns {Promise<boolean>} Success
 */
export async function moveEmailToTrash(uid, uidValidity, mailbox = process.env.IMAP_MAILBOX || 'INBOX') {
  if (!Number.isInteger(uid) || uid <= 0) {
    throw new Error(`Invalid UID: ${uid}`);
  }
  if (!Number.isInteger(uidValidity) || uidValidity <= 0) throw new Error('Invalid IMAP UID validity');
  const imap = await openImapConnection();
  let validityChanged = false;
  imap.on('uidvalidity', () => { validityChanged = true; });
  try {
    const box = await imapStep(imap, (resolve, reject) => {
      imap.openBox(mailbox, false, (err, selected) => (err ? reject(err) : resolve(selected)));
    });
    if (validityChanged || box?.uidvalidity !== uidValidity) throw new Error('IMAP UID validity changed; refusing to move email');
    if (!imap.serverSupports('MOVE') && !imap.serverSupports('UIDPLUS')) {
      throw new Error('IMAP server lacks MOVE and UIDPLUS; refusing unsafe mailbox-wide expunge');
    }

    const trashMailbox = process.env.TRASH_MAILBOX || 'Deleted Messages';
    await imapStep(imap, (resolve, reject) => {
      imap.move([uid], trashMailbox, (err) => (err ? reject(err) : resolve()));
    });
    const remaining = await imapStep(imap, (resolve, reject) => {
      imap.search([['UID', uid]], (err, results) => (err ? reject(err) : resolve(results)));
    });
    if (validityChanged || !Array.isArray(remaining) || remaining.length !== 0) {
      throw new Error('Email move could not be verified in source mailbox');
    }
    return true;
  } finally {
    imap.end();
  }
}
