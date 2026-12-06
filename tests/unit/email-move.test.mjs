import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ instance: null, error: null, validity: 42, disconnect: false, capabilities: ['MOVE'], remaining: [] }));
vi.mock('node-imap', () => ({
  default: class extends EventEmitter {
    constructor() { super(); state.instance = this; this.move = vi.fn((_uids, _box, cb) => state.disconnect ? this.emit('close') : cb(state.error)); this.end = vi.fn(); }
    connect() { queueMicrotask(() => this.emit('ready')); }
    openBox(_box, _readOnly, cb) { cb(null, { uidvalidity: state.validity }); }
    serverSupports(capability) { return state.capabilities.includes(capability); }
    search(_criteria, cb) { cb(null, state.remaining); }
  },
}));
import { moveEmailToTrash } from '../../src/services/email/fetch.mjs';

beforeEach(() => { state.error = null; state.validity = 42; state.disconnect = false; state.capabilities = ['MOVE']; state.remaining = []; });

it('does not repeat a move whose result is uncertain', async () => {
  state.error = new Error('connection lost');
  await expect(moveEmailToTrash(123, 42)).rejects.toThrow('IMAP operation failed');
  expect(state.instance.move).toHaveBeenCalledTimes(1);
  expect(state.instance.end).toHaveBeenCalledOnce();
});

it('moves once to the configured trash mailbox', async () => {
  await expect(moveEmailToTrash(123, 42)).resolves.toBe(true);
  expect(state.instance.move).toHaveBeenCalledTimes(1);
  expect(state.instance.end).toHaveBeenCalledOnce();
});

it('refuses to move a UID from a different mailbox generation', async () => {
  state.validity = 43;
  await expect(moveEmailToTrash(123, 42)).rejects.toThrow('UID validity changed');
  expect(state.instance.move).not.toHaveBeenCalled();
  expect(state.instance.end).toHaveBeenCalledOnce();
});

it('fails instead of hanging when the connection closes during a move', async () => {
  state.disconnect = true;
  await expect(moveEmailToTrash(123, 42)).rejects.toThrow('IMAP connection closed');
  expect(state.instance.move).toHaveBeenCalledTimes(1);
  expect(state.instance.end).toHaveBeenCalledOnce();
});

it('refuses a move that could expunge unrelated messages', async () => {
  state.capabilities = [];
  await expect(moveEmailToTrash(123, 42)).rejects.toThrow('unsafe mailbox-wide expunge');
  expect(state.instance.move).not.toHaveBeenCalled();
});

it('accepts UIDPLUS and rejects a move if the original UID remains', async () => {
  state.capabilities = ['UIDPLUS'];
  state.remaining = [123];
  await expect(moveEmailToTrash(123, 42)).rejects.toThrow('could not be verified');
  expect(state.instance.move).toHaveBeenCalledTimes(1);
});
