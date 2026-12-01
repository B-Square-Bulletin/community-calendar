// tests/js/dashboard-tile.test.js — dashboard tiles filter on the server.
//
// WHY: a tile used to fetch the first 200 rows of the Date window and filter
// them in the browser, so a rare category or a term that appeared later in the
// window reported "No events found". The category/search must be PostgREST
// predicates on the tile request. `filterTileEvents` stays as a guard over the
// rows the server already filtered.
import { describe, it, expect } from 'vitest';
import { loadShipped, readShipped } from './load-shipped.js';

// loadShipped runs the shipped sources once via vm.runInThisContext; a second
// call re-declares their top-level consts, so load once and share the shim.
loadShipped();
const win = global.window;

function filterParams(category, search) {
  return new URL('https://x/?' + win.tileFilterParams(category, search).replace(/^&/, ''))
    .searchParams;
}

describe('dashboard tiles filter on the server', () => {
  it('turns a tile category into a server-side category predicate', () => {
    const params = filterParams('Rare / Category', '');

    expect(params.get('category')).toBe('eq.Rare / Category');
    expect(params.get('or')).toBeNull();
  });

  it('turns a tile search into an ilike OR over title, description and location', () => {
    const params = filterParams('', 'Zebra Corn');

    expect(params.get('or')).toBe(
      '(title.ilike.*Zebra Corn*,description.ilike.*Zebra Corn*,location.ilike.*Zebra Corn*)'
    );
    expect(params.get('category')).toBeNull();
  });

  it('neutralizes PostgREST syntax characters in a tile search term', () => {
    const or = filterParams('', 'Jazz, Blues (Live) 100%_* "quoted" C:\\path').get('or');

    // The term stays one value on all three columns; no comma, paren, quote,
    // LIKE wildcard or escape can end the predicate or change the match.
    expect(or).toBe(
      '(title.ilike.*Jazz Blues Live 100 quoted C: path*,description.ilike.*Jazz Blues Live 100 quoted C: path*,location.ilike.*Jazz Blues Live 100 quoted C: path*)'
    );
  });

  it('uses the same normalized term in the server predicate and the client guard', () => {
    const rows = [{ id: '1', title: 'Jazz Blues Night', category: '', location: 'Hall' }];

    // The server gets "Jazz Blues"; the guard must not look for "jazz, blues"
    // and drop the row the server returned.
    expect(filterParams('', 'Jazz, Blues').get('or')).toContain('*Jazz Blues*');
    expect(win.filterTileEvents(rows, '', 'Jazz, Blues').map((e) => e.id)).toEqual(['1']);
  });

  it('adds no predicates when a tile has no category or search', () => {
    expect(win.tileFilterParams('', '')).toBe('');
  });

  it('asks for one row past the display page so a subset is detectable', () => {
    const tile = readShipped('components/FeedTile.xmlui');

    expect(tile).toMatch(/limit=51/);
    expect(tile).toMatch(/tileFilterParams\(\$props\.category, \$props\.search\)/);
  });

  it('keeps filterTileEvents as a client-side guard over server rows', () => {
    const rows = [
      { id: '1', title: 'Zebra Corn Fest', category: 'Rare', location: 'Park' },
      { id: '2', title: 'Other', category: 'Rare', location: 'Hall' },
      { id: '3', title: 'Zebra Corn Lecture', category: 'Common', location: 'Hall' },
    ];

    expect(win.filterTileEvents(rows, 'Rare', 'zebra').map((e) => e.id)).toEqual(['1']);
    expect(win.filterTileEvents(rows, 'Rare', '').map((e) => e.id)).toEqual(['1', '2']);
    expect(win.filterTileEvents(rows, '', 'zebra').map((e) => e.id)).toEqual(['1', '3']);
  });
});
