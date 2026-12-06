/**
 * Email Parser Service
 * 
 * Parses HTML email content to extract album and artist information.
 */

import { load as loadHtml } from 'cheerio';
import { decodeQuotedPrintable } from '../../utils/text.mjs';
import logger from '../../logger.mjs';

/**
 * Extract album-artist pairs from email body.
 * @param {string} rawBody - HTML email body
 * @returns {Array} Array of { artist, album } pairs
 */
export function extractAlbumArtistPairs(rawBody) {
  const pairs = [];
  const body = /(?:=\r?\n|=[0-9A-Fa-f]{2})/.test(rawBody)
    ? decodeQuotedPrintable(rawBody)
    : rawBody;

  const addPair = (artist, album) => {
    let a = (artist || '').trim();
    let b = (album || '').trim();
    
    // Decode Quoted-Printable encoded text
    a = decodeQuotedPrintable(a);
    b = decodeQuotedPrintable(b);
    
    a = a.trim();
    b = b.trim();
    
    if (!a || !b || a.length < 2 || b.length < 2) return;
    const key = `${a.toLowerCase()}::${b.toLowerCase()}`;
    if (!pairs.some((p) => `${p.artist.toLowerCase()}::${p.album.toLowerCase()}` === key)) {
      pairs.push({ artist: a, album: b });
    }
  };

  try {
    const $ = loadHtml(body, { decodeEntities: true });

    // Primary: Card-specific parsing
    $('table.text_block.block-2').each((_, block) => {
      if (pairs.length >= 10) return;
      const root = $(block);

      const artistLink = root.find('p strong a[rel="noopener"]').first();
      const artist = (artistLink.text() || '').trim() || (root.find('strong a').first().text() || '').trim();

      let album = '';
      if (artistLink.length) {
        const artistP = artistLink.closest('p');
        if (artistP && artistP.length) {
          const nextEm = artistP.nextAll('p').find('em').first();
          if (nextEm && nextEm.length) album = (nextEm.text() || '').trim();
        }
      }
      if (!album) {
        album = (root.find('em').first().text() || '').trim();
      }

      addPair(artist, album);
    });

    if (pairs.length < 10) {
      // Current Pitchfork cards place the artist as text immediately before
      // the album title in an <em> element, without a dedicated artist link.
      $('em').each((_, albumElement) => {
        if (pairs.length >= 10) return;
        const album = $(albumElement).text().trim();
        const cardText = $(albumElement).closest('table').text().trim();
        const albumIndex = cardText.lastIndexOf(album);
        const artist = albumIndex > 0 ? cardText.slice(0, albumIndex).trim() : '';
        addPair(artist, album);
      });
    }

    if (pairs.length < 10) {
      // Secondary: generic approach
      const _findNearestEm = (startEl) => {
        const container = $(startEl).closest('table, td, div');
        let em = container.find('em').first();
        if (em && em.length) {
          const text = em.text().trim();
          if (text) return text;
        }
        let next = container.next();
        for (let i = 0; i < 4 && next && next.length; i++) {
          em = next.find('em').first();
          if (em && em.length) {
            const text = em.text().trim();
            if (text) return text;
          }
          next = next.next();
        }
        return '';
      };

      $('strong a').each((_, el) => {
        if (pairs.length >= 10) return;
        const artist = $(el).text().trim();
        const album = _findNearestEm(el);
        addPair(artist, album);
      });
    }

    // Image metadata
    if (pairs.length < 10) {
      const pat = /^(.{2,80})\s*[:–-]\s*(.{2,140})$/;
      $('img[alt], img[title]').each((_, img) => {
        if (pairs.length >= 10) return;
        let alt = ($(img).attr('alt') || '').trim();
        let title = ($(img).attr('title') || '').trim();
        
        // Decode Quoted-Printable encoded attributes
        alt = decodeQuotedPrintable(alt);
        title = decodeQuotedPrintable(title);
        
        const candidates = [alt, title].filter(Boolean);
        for (const txt of candidates) {
          if (/^image may contain\b/i.test(txt)) continue;
          const m = txt.match(pat);
          if (m) {
            addPair(m[1], m[2]);
            if (pairs.length >= 10) break;
          }
        }
      });
    }
  } catch (err) {
    logger.warn('Failed to extract album-artist pairs', { error: err.message });
  }

  return pairs;
}
