import { describe, expect, it } from 'vitest';
import { isPitchforkNewsletterSender } from '../../src/services/email/fetch.mjs';

describe('isPitchforkNewsletterSender', () => {
  it('accepts Pitchfork newsletters sent from either official sender address', () => {
    expect(isPitchforkNewsletterSender('Pitchfork <newsletter@pitchfork.com>')).toBe(true);
    expect(isPitchforkNewsletterSender('Pitchfork <newsletter@newsletter.pitchfork.com>')).toBe(true);
  });

  it('rejects unrelated and lookalike senders', () => {
    expect(isPitchforkNewsletterSender('newsletter@pitchfork.example')).toBe(false);
    expect(isPitchforkNewsletterSender('newsletter@notpitchfork.com')).toBe(false);
  });
});
