import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ uids: [], messages: [], instance: null, failConnect: false, closeOnSearch: false }));
vi.mock('node-imap', () => ({
  default: class extends EventEmitter {
    constructor(options) { super(); state.instance = this; this.options = options; this.end = vi.fn(); this.destroy = vi.fn(); }
    connect() { queueMicrotask(() => state.failConnect ? this.emit('error', Object.assign(new Error('server echoed synthetic-secret'), { source: 'timeout-auth' })) : this.emit('ready')); }
    openBox(_name, _readOnly, cb) { cb(null, { uidvalidity: 42 }); }
    search(_criteria, cb) {
      if (state.closeOnSearch) queueMicrotask(() => this.emit('close'));
      else cb(null, state.uids);
    }
    fetch() {
      const fetcher = new EventEmitter();
      queueMicrotask(() => {
        for (const data of state.messages) {
          const message = new EventEmitter();
          fetcher.emit('message', message);
          message.emit('attributes', { uid: data.uid });
          for (const [which, content] of [['HEADER', data.headers], ['TEXT', data.body]]) {
            const stream = new EventEmitter();
            message.emit('body', stream, { which });
            if (data.streamError) stream.emit('error', new Error('stream failed'));
            else { stream.emit('data', Buffer.from(content)); stream.emit('end'); }
          }
          message.emit('end');
        }
        fetcher.emit('end');
      });
      return fetcher;
    }
  },
}));
import { fetchAllMatchingEmails } from '../../src/services/email/fetch.mjs';
import { connect } from '../../src/services/email/trash-mover.mjs';

const valid = () => ({ uid: 1, headers: 'Date: Sun, 01 Nov 2026 12:00:00 +0000\r\nFrom: newsletter@pitchfork.com\r\nSubject: albums\r\n', body: 'body' });
beforeEach(() => { state.uids = [1]; state.messages = [valid()]; state.failConnect = false; state.closeOnSearch = false; });

it('reads complete messages and closes the connection', async () => {
  expect(await fetchAllMatchingEmails()).toMatchObject([{ uid: 1, uidValidity: 42, from: 'newsletter@pitchfork.com', body: 'body' }]);
  expect(state.instance.end).toHaveBeenCalledOnce();
});

it('allows time for authentication on both IMAP connection paths', async () => {
  await fetchAllMatchingEmails();
  expect(state.instance.options.authTimeout).toBe(30000);
  await connect('example.test', 'user', 'password');
  expect(state.instance.options.authTimeout).toBe(30000);
});

it('rejects invalid search results instead of treating them as empty', async () => {
  state.uids = null;
  await expect(fetchAllMatchingEmails()).rejects.toThrow('Invalid IMAP search results');
  expect(state.instance.end).toHaveBeenCalledOnce();
});

it('rejects missing messages and missing dates', async () => {
  state.messages = [];
  await expect(fetchAllMatchingEmails()).rejects.toThrow('Incomplete IMAP message batch');
  state.messages = [{ ...valid(), headers: 'From: x\r\nSubject: albums\r\n' }];
  await expect(fetchAllMatchingEmails()).rejects.toThrow('Incomplete IMAP message 1');
});

it('propagates stream errors', async () => {
  state.messages = [{ ...valid(), streamError: true }];
  await expect(fetchAllMatchingEmails()).rejects.toThrow('IMAP operation failed');
});

it('closes a connection that fails during authentication', async () => {
  state.failConnect = true;
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  await expect(fetchAllMatchingEmails()).rejects.toThrow('IMAP operation failed (timeout-auth)');
  expect(JSON.stringify(logged.mock.calls)).not.toContain('synthetic-secret');
  logged.mockRestore();
  expect(state.instance.destroy).toHaveBeenCalledOnce();
});

it('fails and closes when the IMAP connection drops during search', async () => {
  state.closeOnSearch = true;
  await expect(fetchAllMatchingEmails()).rejects.toThrow('IMAP connection closed during operation');
  expect(state.instance.end).toHaveBeenCalledOnce();
});
