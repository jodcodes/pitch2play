/**
 * Unit tests for email trash-mover service
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import Imap from 'node-imap';
import {
  findTrashFolder,
  ensureMailbox,
  moveUid,
  moveUidsToTrash,
  closeConnection,
} from '../../src/services/email/trash-mover.mjs';

describe('email-trash-mover', () => {
  let mockImap;
  let stateDir;

  it('uses mailbox methods supplied by node-imap', () => {
    expect(typeof Imap.prototype.getBoxes).toBe('function');
    expect(typeof Imap.prototype.addBox).toBe('function');
  });

  beforeEach(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitch2play-trash-test-'));
    vi.stubEnv('PITCH2PLAY_STATE_DIR', stateDir);
    mockImap = Object.assign(new EventEmitter(), {
      getBoxes: vi.fn(),
      openBox: vi.fn(),
      move: vi.fn(),
      copy: vi.fn(),
      addFlags: vi.fn(),
      expunge: vi.fn(),
      end: vi.fn(),
      addBox: vi.fn(),
      serverSupports: vi.fn((capability) => capability === 'MOVE'),
      search: vi.fn((_criteria, cb) => cb(null, [])),
    });
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(stateDir, { recursive: true, force: true }); });

  describe('findTrashFolder', () => {
    it('should find trash folder by special-use flag', async () => {
      mockImap.getBoxes.mockImplementation((cb) => {
        cb(null, { INBOX: { attribs: [], children: null }, 'Deleted Messages': { attribs: ['\\Trash'], children: null } });
      });

      const result = await findTrashFolder(mockImap);
      expect(result).toBe('Deleted Messages');
    });

    it('should find trash folder by name keyword', async () => {
      mockImap.getBoxes.mockImplementation((cb) => {
        cb(null, { INBOX: { attribs: [], delimiter: '/', children: { Trash: { attribs: [], children: null } } } });
      });

      const result = await findTrashFolder(mockImap);
      expect(result).toBe('INBOX/Trash');
    });

    it('should return null if no trash folder found', async () => {
      mockImap.getBoxes.mockImplementation((cb) => {
        cb(null, { INBOX: { attribs: [], children: null } });
      });

      const result = await findTrashFolder(mockImap);
      expect(result).toBeNull();
    });
  });

  describe('ensureMailbox', () => {
    it('should return true if mailbox exists', async () => {
      mockImap.getBoxes = vi.fn().mockImplementation((cb) => {
        cb(null, { INBOX: { attribs: [], delimiter: '/', children: { Trash: { attribs: [], children: null } } } });
      });

      // Mock the promise-based list call
      mockImap.addBox = vi.fn();

      const result = await ensureMailbox(mockImap, 'INBOX/Trash');
      expect(result).toBe(true);
    });

    it('should create mailbox if it does not exist', async () => {
      mockImap.getBoxes = vi.fn().mockImplementation((cb) => {
        cb(null, { INBOX: { attribs: [], children: null } });
      });

      mockImap.addBox.mockImplementation((name, cb) => {
        cb(null);
      });

      const result = await ensureMailbox(mockImap, 'INBOX/Trash');
      expect(result).toBe(true);
      expect(mockImap.addBox).toHaveBeenCalledWith('INBOX/Trash', expect.any(Function));
    });
  });

  describe('moveUidsToTrash', () => {
    it('should move UIDs to trash folder', async () => {
      mockImap.serverCapabilities = ['MOVE'];
      mockImap.getBoxes = vi.fn().mockImplementation((cb) => {
        cb(null, { 'Deleted Messages': { attribs: ['\\Trash'], children: null } });
      });

      mockImap.openBox.mockImplementation((name, readonly, cb) => {
        cb(null, { uidvalidity: 42 });
      });

      mockImap.move = vi.fn().mockImplementation((uid, target, cb) => {
        cb(null);
      });

      const result = await moveUidsToTrash(mockImap, 'INBOX', ['123', '124']);
      expect(result).toBe(2);
      expect(mockImap.search).toHaveBeenCalledWith([['UID', 123]], expect.any(Function));
      expect(fs.existsSync(path.join(stateDir, 'pending-mail-move.json'))).toBe(false);
    });

    it('should throw error if no UIDs provided', async () => {
      await expect(moveUidsToTrash(mockImap, 'INBOX', [])).rejects.toThrow('No UIDs provided');
    });
  });

  it('refuses unscoped expunge when MOVE and UIDPLUS are unavailable', async () => {
    mockImap.serverSupports.mockReturnValue(false);
    await expect(moveUid(mockImap, '123', 'Trash')).rejects.toThrow('unsafe mailbox-wide expunge');
    expect(mockImap.copy).not.toHaveBeenCalled();
    expect(mockImap.expunge).not.toHaveBeenCalled();
  });

  it('stops after an uncertain MOVE failure', async () => {
    mockImap.openBox.mockImplementation((_box, _readOnly, cb) => cb(null, { uidvalidity: 42 }));
    mockImap.move.mockImplementation((_uid, _target, cb) => cb(new Error('connection lost')));
    await expect(moveUidsToTrash(mockImap, 'INBOX', ['123', '124'], 'Trash')).rejects.toThrow('IMAP operation failed');
    expect(mockImap.move).toHaveBeenCalledTimes(1);
    expect(mockImap.copy).not.toHaveBeenCalled();
    const pending = JSON.parse(fs.readFileSync(path.join(stateDir, 'pending-mail-move.json'), 'utf8'));
    expect(pending).toMatchObject({ uid: 123, uidValidity: 42, source: 'INBOX', target: 'Trash' });
    await expect(moveUidsToTrash(mockImap, 'INBOX', ['123'], 'Trash')).rejects.toThrow('Pending mail move');
  });

  it('does not create a mailbox in dry-run mode', async () => {
    mockImap.openBox.mockImplementation((_box, _readOnly, cb) => cb(null));
    mockImap.getBoxes.mockImplementation((cb) => cb(null, {}));
    await expect(moveUidsToTrash(mockImap, 'INBOX', ['123'], null, true)).rejects.toThrow('dry run cannot create');
    expect(mockImap.addBox).not.toHaveBeenCalled();
  });

  it('rejects ambiguous trash folders', async () => {
    mockImap.getBoxes.mockImplementation((cb) => cb(null, {
      One: { attribs: ['\\Trash'], children: null }, Two: { attribs: ['\\Trash'], children: null },
    }));
    await expect(findTrashFolder(mockImap)).rejects.toThrow('Multiple special-use');
  });

  it('keeps the marker if the source still contains the UID', async () => {
    mockImap.openBox.mockImplementation((_box, _readOnly, cb) => cb(null, { uidvalidity: 42 }));
    mockImap.move.mockImplementation((_uid, _target, cb) => cb(null));
    mockImap.search.mockImplementation((_criteria, cb) => cb(null, [123]));
    await expect(moveUidsToTrash(mockImap, 'INBOX', ['123'], 'Trash')).rejects.toThrow('could not be verified');
    expect(fs.existsSync(path.join(stateDir, 'pending-mail-move.json'))).toBe(true);
  });

  it('keeps the marker if UID validity changes during verification', async () => {
    mockImap.openBox.mockImplementation((_box, _readOnly, cb) => cb(null, { uidvalidity: 42 }));
    mockImap.move.mockImplementation((_uid, _target, cb) => cb(null));
    mockImap.search.mockImplementation((_criteria, cb) => { mockImap.emit('uidvalidity', 43); cb(null, []); });
    await expect(moveUidsToTrash(mockImap, 'INBOX', ['123'], 'Trash')).rejects.toThrow('could not be verified');
    expect(fs.existsSync(path.join(stateDir, 'pending-mail-move.json'))).toBe(true);
  });

  it('stops and retains the marker when the connection closes during MOVE', async () => {
    mockImap.openBox.mockImplementation((_box, _readOnly, cb) => cb(null, { uidvalidity: 42 }));
    mockImap.move.mockImplementation(() => { mockImap.emit('close'); });
    await expect(moveUidsToTrash(mockImap, 'INBOX', ['123'], 'Trash')).rejects.toThrow('IMAP connection closed');
    expect(fs.existsSync(path.join(stateDir, 'pending-mail-move.json'))).toBe(true);
  });

  it('does not wait for a close event after disconnection', async () => {
    mockImap.state = 'disconnected';
    await expect(closeConnection(mockImap)).resolves.toBeUndefined();
    expect(mockImap.end).not.toHaveBeenCalled();
  });
});
