/**
 * Unit tests for email trash decision logic.
 *
 * An email is only trashed when ALL its albums were added to Spotify,
 * or after retries when more than half were added.
 */
import { describe, it, expect } from 'vitest';
import { shouldTrashEmail } from '../../src/services/sync/playlists.mjs';

describe('shouldTrashEmail', () => {
  it('trashes when all albums were added', () => {
    expect(shouldTrashEmail(10, 10)).toBe(true);
  });

  it('trashes when more than half were added after retries', () => {
    expect(shouldTrashEmail(10, 6)).toBe(true);
    expect(shouldTrashEmail(10, 9)).toBe(true);
  });

  it('keeps email when exactly half were added', () => {
    expect(shouldTrashEmail(10, 5)).toBe(false);
  });

  it('keeps email when less than half were added', () => {
    expect(shouldTrashEmail(10, 4)).toBe(false);
    expect(shouldTrashEmail(10, 0)).toBe(false);
  });

  it('keeps email with no pairs', () => {
    expect(shouldTrashEmail(0, 0)).toBe(false);
  });

  it('handles single-album emails', () => {
    expect(shouldTrashEmail(1, 1)).toBe(true);
    expect(shouldTrashEmail(1, 0)).toBe(false);
  });
});
