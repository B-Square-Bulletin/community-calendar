// boot-decisions.js — pure pre-boot helpers.
//
// bootShell() in shell.js runs BEFORE helpers.js is injected (engine
// scripts load after), so hostname-to-theme, city-default and prefetch-merge
// helpers live here in a tiny synchronously-loaded script with no
// dependencies. Loaded by index.html before shell.js and by test.html before
// its test script.
(function () {
  // Exact BSB host maps to the BSB skin; everything else keeps the
  // default community-calendar theme. Exact match (no subdomain
  // wildcard, no port handling) so local dev and project Pages hosts
  // render the default theme.
  window.getThemeIdForHost = function (hostname) {
    if (hostname === 'calendar.bsquarebulletin.com') {
      return 'b-square-bulletin';
    }
    return 'community-calendar';
  };

  // Single-city boot default: on a host whose City list has exactly one
  // entry, a root visit without ?city= resolves to that City so the
  // calendar loads immediately instead of a one-button picker. Generic
  // (not hardcoded): only null/undefined count as absent (URLSearchParams
  // returns null when the key is missing); an explicit empty ?city=
  // passes through verbatim as today, and empty/null/multi-entry lists
  // yield no default (null).
  window.resolveCity = function (cityParam, cityKeys) {
    if (cityParam != null) {
      return cityParam;
    }
    if (Array.isArray(cityKeys) && cityKeys.length === 1 && cityKeys[0]) {
      return cityKeys[0];
    }
    return null;
  };

  // #247: merge the pages of the event prefetch into one payload. The query is
  // ordered start_time.asc,id.asc, so pages concatenate in order; a page
  // boundary that shifts between requests can repeat a row, and deduplicating
  // by id keeps the first occurrence so the list neither gaps nor doubles.
  // `truncated` means the last page came back full, i.e. paging may have
  // stopped before the Date window ended. The shell probes one row past its
  // ceiling and overrides this when the window is exactly full. This lives
  // before shell.js because the prefetch runs at boot, before helpers.js is
  // injected; vitest pins it via load-shipped.
  window.mergeEventPages = function (pages, pageSize) {
    var rows = [];
    if (!Array.isArray(pages)) return { rows: rows, truncated: false };
    var seen = Object.create(null);
    for (var p = 0; p < pages.length; p++) {
      var page = pages[p];
      if (!Array.isArray(page)) continue;
      for (var i = 0; i < page.length; i++) {
        var row = page[i];
        if (!row) continue;
        var key = String(row.id);
        if (seen[key]) continue;
        seen[key] = true;
        rows.push(row);
      }
    }
    var last = pages[pages.length - 1];
    var truncated = !!(pageSize && Array.isArray(last) && last.length >= pageSize);
    return { rows: rows, truncated: truncated };
  };
})();
