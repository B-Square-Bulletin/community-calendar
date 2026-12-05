// tests/js/ics-fold.test.js — the browser single-event download folds its ICS
// lines at the RFC 5545 limit, using the same rule as the personal feed.
'use strict';
import { describe, it, expect } from 'vitest';
import { loadShipped } from './load-shipped.js';

const win = loadShipped();
const encoder = new TextEncoder();

function unfold(text) {
  return text.replace(/\r\n[ \t]/g, '');
}

function valueOf(ics, property) {
  const line = unfold(ics)
    .split('\r\n')
    .find((l) => l.startsWith(property + ':'));
  return line && globalThis.unescapeICS(line.slice(property.length + 1));
}

describe('browser single-event ICS', () => {
  it('folds every line at 75 octets and unfolds to the original text', () => {
    const description = 'x'.repeat(62) + '🎟' + 'é' + 'y'.repeat(30);
    const location = 'Z'.repeat(100);
    const event = {
      id: 7,
      title: 'A'.repeat(100),
      start_time: '2030-10-31T19:00:00Z',
      end_time: null,
      description,
      location,
      url: null,
    };

    const ics = win.buildEventICS(event);

    for (const line of ics.split('\r\n')) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(valueOf(ics, 'DESCRIPTION')).toBe(description);
    expect(valueOf(ics, 'LOCATION')).toBe(location);
    expect(valueOf(ics, 'SUMMARY')).toBe(event.title);
  });
});
