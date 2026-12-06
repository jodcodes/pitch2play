/**
 * Unit tests for email parser service
 */

import { describe, it, expect } from 'vitest';
import { extractAlbumArtistPairs } from '../../src/services/email/parser.mjs';
import { decodeQuotedPrintable } from '../../src/utils/text.mjs';

describe('spotify-playlist-creator', () => {
  describe('extractAlbumArtistPairs', () => {
    it('preserves decoded Unicode alongside quoted-printable bytes', () => {
      expect(decodeQuotedPrintable('Café 🐈 and Nature=E2=80=99s Pill')).toBe('Café 🐈 and Nature’s Pill');
      const html = '<table><tr><td>Wishy <em>Nature=E2=80=99s Pill</em></td></tr></table>';
      expect(extractAlbumArtistPairs(html)).toContainEqual({ artist: 'Wishy', album: 'Nature’s Pill' });
    });
    it('ignores automatically generated image descriptions', () => {
      expect(extractAlbumArtistPairs('<img alt="Image may contain: Person, Clothing, and Shoe">')).toEqual([]);
    });
    it('should extract album-artist pairs from HTML', () => {
      const html = `
        <table class="text_block block-2">
          <tr><td>
            <p><strong><a rel="noopener">The Beatles</a></strong></p>
            <p><em>Abbey Road</em></p>
          </td></tr>
        </table>
      `;

      const pairs = extractAlbumArtistPairs(html);
      expect(pairs.length).toBeGreaterThan(0);
      expect(pairs[0]).toMatchObject({
        artist: expect.any(String),
        album: expect.any(String),
      });
    });

    it('should handle empty HTML gracefully', () => {
      const pairs = extractAlbumArtistPairs('<html></html>');
      expect(Array.isArray(pairs)).toBe(true);
      expect(pairs.length).toBe(0);
    });

    it('should extract pairs from quoted-printable HTML email bodies', () => {
      const quotedPrintableHtml = `
        =3Ctable class=3D"text_block block-2"=3E
          =3Ctr=3E=3Ctd=3E
            =3Cp=3E=3Cstrong=3E=3Ca rel=3D"noopener"=3EArtist Name=3C/a=3E=3C/strong=3E=3C/p=3E
            =3Cp=3E=3Cem=3EAlbum Name=3C/em=3E=3C/p=3E
          =3C/td=3E=3C/tr=3E
        =3C/table=3E
      `;

      expect(extractAlbumArtistPairs(quotedPrintableHtml)).toContainEqual({
        artist: 'Artist Name',
        album: 'Album Name',
      });
    });

    it('should extract a card artist from text preceding an album title', () => {
      const html = `
        <table>
          <tr><td>Artist Name <em>Album Name</em> By Reviewer / ROCK</td></tr>
        </table>
      `;

      expect(extractAlbumArtistPairs(html)).toContainEqual({
        artist: 'Artist Name',
        album: 'Album Name',
      });
    });

    it('should extract cards whose artist and album share the same name', () => {
      const html = `
        <table>
          <tr><td>Same Name <em>Same Name</em> By Reviewer / ELECTRONIC</td></tr>
        </table>
      `;

      expect(extractAlbumArtistPairs(html)).toContainEqual({
        artist: 'Same Name',
        album: 'Same Name',
      });
    });

    it('should deduplicate pairs', () => {
      const html = `
        <strong><a>Artist</a></strong>
        <em>Album</em>
        <strong><a>Artist</a></strong>
        <em>Album</em>
      `;

      const pairs = extractAlbumArtistPairs(html);
      const dedupCount = pairs.filter((p) => p.artist === 'Artist' && p.album === 'Album').length;
      expect(dedupCount).toBeLessThanOrEqual(1);
    });

    it('should reject pairs with short names', () => {
      const html = `
        <strong><a>A</a></strong>
        <em>B</em>
      `;

      const pairs = extractAlbumArtistPairs(html);
      expect(pairs.length).toBe(0);
    });

    it('should extract up to 10 pairs', () => {
      let html = '';
      for (let i = 0; i < 15; i++) {
        html += `
          <table class="text_block block-2">
            <tr><td>
              <p><strong><a rel="noopener">Artist ${i}</a></strong></p>
              <p><em>Album ${i}</em></p>
            </td></tr>
          </table>
        `;
      }

      const pairs = extractAlbumArtistPairs(html);
      expect(pairs.length).toBeLessThanOrEqual(10);
    });
  });
});
