// tests/js/exclude-allowlist.test.js — ticket 13: the shared ?exclude= link may
// only load from the configured exclusion hosts, asynchronously, with a timeout.
//
// WHY static: shell.js has no unit seam — bootShell() needs the full browser
// (document, fetch, URLSearchParams, AbortController, supabase global). This is
// the repo's usual file-content pin for shipped boot code
// (see validate-auth-storage-key.test.js). The behavioral proof — no request
// for a rejected host, no exclusions for a slow host, exclusions applied for a
// valid payload — is tests/js/exclude-allowlist.browser.spec.js.
'use strict';
import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { readShipped, ROOT } from './load-shipped.js';

const shell = readShipped('shell.js');
const index = readShipped('index.html');

describe('ticket 13 exclude is allowlisted and async', () => {
  it('index.html starts the exclusion fetch inside the boot group', () => {
    // The group entry is what makes the fetch overlap the other boot fetches
    // instead of adding a serial round trip.
    expect(index).toMatch(/exclusions:\s*window\.__ccStartExcludeFetch\(\)/);
  });

  it('index.html allowlists exactly the configured exclusion hosts', () => {
    expect(index).toMatch(/api\.github\.com/);
    expect(index).toMatch(/raw\.githubusercontent\.com/);
    // The allowlist must gate the request, not merely document it.
    expect(index).toMatch(/EXCLUDE_HOSTS\.indexOf\([^)]*hostname\)\s*<\s*0/);
  });

  it('index.html aborts the exclusion fetch on a timeout', () => {
    const start = index.indexOf('__ccStartExcludeFetch = function');
    const body = index.slice(start, index.indexOf('window.__ccBootFetches', start));
    expect(body).toMatch(/AbortController/);
    expect(body).toMatch(/\.abort\(\)/);
  });

  it('shell.js consumes the boot group result and keeps no synchronous XHR', () => {
    expect(shell).not.toMatch(/XMLHttpRequest/);
    expect(shell).not.toMatch(/\.open\([^)]*,\s*false\s*\)/);
    expect(shell).toMatch(/F\.exclusions/);
  });

  it('shell.js starts exclusions outside the awaited boot group, then refetches', () => {
    // A slow allowlisted host must not hold first paint: the awaited group
    // resolves without them, and a late payload still applies via refetch.
    const start = shell.indexOf('Promise.all([', shell.indexOf('var F = ccFetches();'));
    const awaitedGroup = shell.slice(start, shell.indexOf('exclusionsPromise =', start));
    expect(awaitedGroup).not.toMatch(/F\.exclusions/);
    expect(shell).toMatch(/exclusionsPromise\.then\(function/);
    expect(shell).toMatch(/window\.refetchEvents\(\)/);
    // The late payload does not change the REST rows, so the refetch must
    // force its emit past the identical-payload skip.
    expect(shell).toMatch(/deliverFresh\(startFetch\(city\),\s*city,\s*true\)/);
  });

  it('ships no other page that still carries the synchronous exclude XHR', () => {
    const pages = {
      'index.html': index,
      'shell.js': shell,
      'test.html': readShipped('test.html'),
      'report.html': fs.readFileSync(path.join(ROOT, '..', 'report.html'), 'utf8'),
    };
    for (const [name, source] of Object.entries(pages)) {
      expect(source, name).not.toMatch(/\.open\(\s*'GET'\s*,\s*[^)]*,\s*false\s*\)/);
    }
  });
});
