'use strict';
// tests/js/load-shipped.js — vm + stub loader for the shipped browser globals.
//
// WHY: date-windows.js / helpers.js attach to `window` and expect
// window._categories, cityFilter, localStorage, etc. This keeps the existing
// bare-node `vm` + stub pattern inside vitest (per grill decision Q2) so the
// shipped sources load with zero changes. Each test file calls loadShipped()
// with its own stubs; vm runs in the current context like scripts/validate_*.js.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..', 'xmlui');

function loadShipped(opts = {}) {
  const win = {
    _categories: [],
    _sourcePriority: { aggregators: [] },
    cityFilter: opts.cityFilter || 'davis',
    _cities: opts.cities || { davis: { timezone: 'America/Los_Angeles' } },
    location: new URL(opts.url || 'https://example.com/?city=davis'),
    history: {
      replaceState(o, t, u) {
        win.location = new URL(u);
      },
      pushState(o, t, u) {
        win.location = new URL(u);
      },
    },
  };
  global.window = win;
  global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  if (opts.document) global.document = opts.document;

  vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'boot-decisions.js'), 'utf8'), {
    filename: 'boot-decisions.js',
  });
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'date-windows.js'), 'utf8'), {
    filename: 'date-windows.js',
  });
  vm.runInThisContext(
    fs.readFileSync(
      path.join(ROOT, '..', 'supabase', 'functions', '_shared', 'ics_text.js'),
      'utf8'
    ),
    { filename: 'supabase/functions/_shared/ics_text.js' }
  );
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'helpers.js'), 'utf8'), {
    filename: 'helpers.js',
  });
  return win;
}

// Globals.xs is the XMLUI code-behind: evaluating it puts its top-level vars
// and functions on `global`. Call after loadShipped() (it reads window.*), and
// seed the state its functions assign to, since the XMLUI runtime normally
// supplies those as markup-bound app vars.
function loadGlobals(seed = {}) {
  Object.assign(global, seed);
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'Globals.xs'), 'utf8'), {
    filename: 'Globals.xs',
  });
}

function readShipped(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

module.exports = { loadShipped, loadGlobals, readShipped, ROOT };
