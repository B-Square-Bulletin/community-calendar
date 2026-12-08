window._xsLogs = [];

(function () {
  var isLocalConfigHost =
    /^(localhost|127(?:\.\d+){3}|0\.0\.0\.0)$/.test(window.location.hostname) ||
    window.location.protocol === 'file:';

  function ccCityKeys() {
    try {
      if (Array.isArray(window._cities)) return window._cities;
      if (window._cities && typeof window._cities === 'object') return Object.keys(window._cities);
    } catch (e) {}
    return null;
  }

  // Resolve the current query through the one reader boot also uses. The
  // timezone comes from the resolved city so a restored date window decodes in
  // the right zone; both callers reuse this instead of repeating the lookup.
  function ccResolveUrlState(params) {
    if (typeof window.resolveUrlState !== 'function' || typeof window.resolveCity !== 'function') {
      return null;
    }
    var keys = ccCityKeys();
    var city = window.resolveCity(params.get('city'), keys) || null;
    var tz =
      (window._cities && city && window._cities[city] && window._cities[city].timezone) || 'UTC';
    return window.resolveUrlState(params, {
      cities: keys,
      timeZone: tz,
      horizonEnd: window.toDate,
    });
  }

  // #296: the query string was read once at boot, so browser Back/Forward moved
  // only the address bar. Resolve the restored query through the same reader
  // boot uses and post the result to App scope, where applyUrlState repaints
  // the six URL-backed keys. Never push: canonicalization is replace-only and
  // mirrors boot (missing single-city default, clamped Custom pair).
  // shortcut: a popstate between boot's query read and MessageListener mount
  // posts to nobody and is dropped; add a ready handshake or a pending-state
  // re-post if that sub-second race ever matters.
  window.addEventListener('popstate', function () {
    try {
      // A debounced search write holds the pre-navigation term; it must not
      // replace the URL this navigation restores.
      if (typeof window.cancelSearchParamSync === 'function') window.cancelSearchParamSync();
      var params = new URLSearchParams(window.location.search);
      var state = ccResolveUrlState(params);
      if (!state) {
        console.warn('URL state restore skipped: resolveUrlState/resolveCity unavailable');
        return;
      }
      // Mirror boot's settings precedence: a URL that names mode/images wins
      // over the signed-in user's saved layout/image settings.
      window.hasLayoutModeParam = params.has('mode');
      window.hasImagesParam = params.has('images');
      ccCanonicalizeUrl(params, state);
      window.postMessage({ cc: 'url-state', state: state }, window.location.origin);
    } catch (e) {
      console.warn('URL state restore skipped:', (e && e.message) || e);
    }
  });

  // Replace-only URL canonicalization shared by boot and popstate: a missing
  // ?city= gains the single-city default, and a clamped Custom pair is
  // rewritten to its corrected dates. Retired keys stay as the visitor wrote
  // them; nothing here pushes a history entry.
  function ccCanonicalizeUrl(params, state) {
    if (!params || !state) return;
    var url = new URL(window.location);
    var changed = false;
    if (params.get('city') == null && state.city) {
      url.searchParams.set('city', state.city);
      changed = true;
    }
    if (state.dateCommit && state.dateCommit.rewritten) {
      var p = state.dateCommit.urlParams || {};
      // Set-only: a rewritten Custom pair always names both dates, so deleting
      // the other date keys would only remove retired keys like ?date=month.
      Object.keys(p).forEach(function (k) {
        if (p[k]) url.searchParams.set(k, p[k]);
      });
      changed = true;
    }
    if (!changed) return;
    try {
      window.history.replaceState({}, '', url.toString());
    } catch (e) {}
  }

  // async-boot-fetches (#82 item 4): the four boot resources download in
  // PARALLEL as fetch() promises (started in index.html so they overlap
  // the CDN scripts; window.__ccBootFetches). The engine scripts are then
  // DOM-inserted with async=false (order preserved) once everything has
  // resolved — the same before-engine guarantees the old sequential
  // sync-XHR chain gave, at max(RTT) instead of sum(RTT). Measured
  // deployed cost of the old chain: ~0.77 s of serial blocking XHRs.
  // boot-attribution-marks (cc-* namespace, in-memory Performance
  // timeline only; summarized by window.__ccBootMarks() in helpers.js).
  // DOMContentLoaded now fires long before the engine scripts load, so
  // register (or backfill) the mark immediately.
  if (document.readyState !== 'loading') {
    try {
      performance.mark('cc-dom-ready');
    } catch (e) {}
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      try {
        performance.mark('cc-dom-ready');
      } catch (e) {}
    });
  }

  function ccFetches() {
    if (window.__ccBootFetches) return window.__ccBootFetches;
    // Defensive fallback if index.html didn't start the prefetches.
    var bust = '?_=' + Date.now();
    var j = function (u) {
      return fetch(u)
        .then(function (r) {
          return r.ok ? r.json() : null;
        })
        .catch(function () {
          return null;
        });
    };
    var t = function (u) {
      return fetch(u)
        .then(function (r) {
          return r.ok ? r.text() : '';
        })
        .catch(function () {
          return '';
        });
    };
    return {
      localConfig: isLocalConfigHost ? t('config.local.js' + bust) : Promise.resolve(''),
      config: j('config.json' + bust),
      categories: j('../categories.json' + bust),
      cities: j('../cities.json' + bust),
      sourcePriority: j('../source_priority.json' + bust),
      // Ticket 13: the allowlisted, timed exclusion fetch is defined by
      // index.html (it must start with the rest of the boot group). Pages that
      // boot without it simply get no external exclusions.
      exclusions:
        typeof window.__ccStartExcludeFetch === 'function'
          ? window.__ccStartExcludeFetch()
          : Promise.resolve(null),
    };
  }

  // No cache-buster: APP_VERSION changes on every load, so appending it here
  // re-downloaded the engine bundle and its neighbours on each visit. Plain
  // URLs let the HTTP cache serve them; brand components still bust per load.
  function injectScripts() {
    function script(src) {
      var s = document.createElement('script');
      s.src = src;
      s.async = false; // preserve execution order across the chain
      document.head.appendChild(s);
      return s;
    }
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'xmlui/xmlui-grid-layout.css';
    document.head.appendChild(link);
    // The bundle bracket now spans download+eval (DOM-inserted scripts
    // have no between-download execution point to mark).
    try {
      performance.mark('cc-bundle-eval-start');
    } catch (e) {}
    var bundle = script('xmlui/xmlui-standalone.umd.js');
    bundle.addEventListener('load', function () {
      try {
        performance.mark('cc-bundle-eval-end');
      } catch (e) {}
    });
    script('xmlui/xmlui-masonry.js');
    script('xmlui/xmlui-grid-layout.js');
    script('../supabase/functions/_shared/ics_text.js');
    script('helpers.js');
    script('xs-trace.js').addEventListener('load', function () {
      // index-standalone.ts arms startApp on DOMContentLoaded with no
      // readyState fallback, and DCL has long passed by the time the
      // DOM-inserted bundle evaluates — so start the engine explicitly
      // once the whole chain (bundle, extensions, helpers) has run.
      // Injection is gated on DCL below, so the engine's own listener
      // can never fire and double-start. (Upstream ask: a readyState
      // fallback in index-standalone.ts.)
      if (window.xmlui && typeof window.xmlui.startApp === 'function') {
        try {
          performance.mark('cc-xmlui-start');
        } catch (e) {}
        window.xmlui.startApp(undefined, undefined, window.xmlui.standalone);
      }
    });
  }

  var F = ccFetches();
  // Ticket 13: exclusions do NOT join the awaited boot group. Waiting on a
  // slow allowlisted host would hold first paint up to the fetch timeout, so
  // they resolve independently below — the calendar paints unfiltered first
  // and a late payload triggers one refetch so its exclusions still apply.
  var exclusionsPromise = F.exclusions || Promise.resolve(null);
  var booted = false;
  Promise.all([F.localConfig, F.config, F.categories, F.cities, F.sourcePriority]).then(
    function (r) {
      var localCfg = r[0],
        cfg = r[1];
      // config.local.js applies first, then config.json fills gaps —
      // same precedence as the old sync path.
      if (localCfg) {
        try {
          new Function(localCfg)();
        } catch (e) {}
      }
      if (!window.SUPABASE_URL || !window.SUPABASE_KEY) {
        var globals = (cfg && cfg.appGlobals) || {};
        window.SUPABASE_URL = window.SUPABASE_URL || globals.supabaseUrl;
        window.SUPABASE_KEY = window.SUPABASE_KEY || globals.supabasePublishableKey;
      }
      try {
        performance.mark('cc-config-loaded');
      } catch (e) {}

      // Per-load cache-buster; the name stays APP_VERSION because Main.xmlui
      // and the brand-chrome tests key on it.
      window.APP_VERSION = Date.now();

      window._categories = r[2];
      window._cities = r[3];
      window._sourcePriority = r[4];
      try {
        performance.mark('cc-static-json-loaded');
      } catch (e) {}

      bootShell();
      booted = true;
      // Gate injection on DCL so the engine's own DOMContentLoaded
      // listener is guaranteed dead by the time the bundle evaluates —
      // our explicit startApp above is then the only boot path.
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
          injectScripts();
        });
      } else {
        injectScripts();
      }
    }
  );

  // Exclusions resolved before boot land in window.externalExclusions before
  // the first events fetch, so that paint is filtered. A payload that arrives
  // after boot still applies — one refetch re-ingests the rows with it — while
  // a failure or timeout resolves null and leaves the calendar unfiltered.
  exclusionsPromise.then(function (value) {
    window.externalExclusions = value || null;
    if (value && booted && typeof window.refetchEvents === 'function') {
      window.refetchEvents();
    }
  });

  function bootShell() {
    // Host-based theme selection from first paint: the engine reads the
    // theme id from <App defaultTheme> on first render, so resolve it
    // here before anything renders (and before the events prefetch).
    try {
      if (typeof window.getThemeIdForHost === 'function') {
        window.ccThemeId = window.getThemeIdForHost(window.location.hostname);
      } else {
        window.ccThemeId = 'community-calendar';
      }
    } catch (e) {
      window.ccThemeId = 'community-calendar';
    }

    var params = new URLSearchParams(window.location.search);
    var cityParam = params.get('city');
    window.embed = params.get('embed') === 'true';

    // config.json ships xsVerbose:false (the engine's trace serialization is
    // too slow for production). ?trace=true arms the engine's per-session
    // localStorage override before it boots, so the Inspector and trace
    // capture still work anywhere; ?trace=false disarms it.
    if (params.get('trace') === 'true') {
      try {
        localStorage.setItem('xmlui:xsVerbose', 'true');
      } catch (e) {}
    } else if (params.get('trace') === 'false') {
      try {
        localStorage.removeItem('xmlui:xsVerbose');
      } catch (e) {}
    }

    // External exclusions (ticket 13) resolve independently of boot; if they
    // are already here window.externalExclusions is set, otherwise the
    // exclusionsPromise handler above sets it and refetches after first paint.

    window.hasLayoutModeParam = params.has('mode');
    window.layoutMode = 'list';
    window.setLayoutMode = function (val, writeUrl) {
      window.layoutMode = val;
      if (writeUrl === false) return;
      var url = new URL(window.location);
      if (val === 'multicol' || val === 'dashboard') {
        url.searchParams.set('mode', val);
      } else {
        url.searchParams.delete('mode');
      }
      window.history.replaceState({}, '', url);
    };

    window.hasImagesParam = params.has('images');
    window.showListImages = true;
    window.setShowListImages = function (val, writeUrl) {
      window.showListImages = val !== 'preview';
      if (writeUrl === false) return;
      var url = new URL(window.location);
      if (val === 'preview') {
        url.searchParams.set('images', 'preview');
      } else {
        url.searchParams.delete('images');
      }
      window.history.replaceState({}, '', url);
    };

    window.initialCategory = '';
    window.initialSearch = '';

    // ?cards=N overrides the browse page size (default 50, clamped 1..500).
    // Boot-time constant, same pattern as initialSearch. Search-mode paging
    // stays at 10 regardless; pageSizeFor is the one place that rule lives.
    var cardsParam = parseInt(params.get('cards'), 10);
    window.cardPageSize = cardsParam >= 1 && cardsParam <= 500 ? cardsParam : 50;
    window.pageSizeFor = function (term) {
      return term ? 10 : window.cardPageSize;
    };

    var cityNameOverrides = {
      santarosa: 'Santa Rosa',
      raleighdurham: 'Raleigh-Durham',
    };

    window.toDisplayName = function (slug) {
      if (!slug) return '';
      var name = cityNameOverrides[slug] || slug.charAt(0).toUpperCase() + slug.slice(1);
      return name + ' Now';
    };

    // One place updates the city globals and the document title, before the
    // App city var is assigned. Boot, selectCity and the popstate applier all
    // call it so the events PushSource always re-subscribes against the city
    // the chrome already names.
    window.setCityChrome = function (slug) {
      window.cityFilter = slug || null;
      window.cityName = window.toDisplayName(window.cityFilter);
      document.title = window.cityFilter
        ? window.cityName + ' Community Calendar'
        : 'Community Calendar';
    };

    window.cityFilter = null;
    window.cityName = '';
    (function () {
      // Single-city boot default (#85): a single-entry City list resolves
      // the missing ?city= to that City before the events-prefetch block
      // below. The one reader shared with popstate canonicalizes the URL
      // (city key only — sibling params and hash survive, no back-button
      // entry). Null/unloaded lists are guarded (picker as today, no crash).
      var keys = ccCityKeys();
      var resolved = cityParam || null;
      try {
        if (typeof window.resolveCity === 'function') {
          resolved = window.resolveCity(cityParam, keys);
        }
      } catch (e) {
        resolved = cityParam || null;
      }
      window.setCityChrome(resolved);
    })();

    window.selectCity = function (slug) {
      var url = new URL(window.location);
      url.searchParams.set('city', slug);
      window.history.pushState({}, '', url.toString());
      window.setCityChrome(slug);
    };

    // Prefetch horizon (#108): the committed windows truncate here, so it is
    // initialized before the date-tab seed below — a reloaded overrun link
    // restores its truncation label on first paint, not just on later taps.
    (function () {
      var now = new Date();
      var oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
      var threeMonthsLater = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
      window.fromDate = oneHourAgo.toISOString();
      window.toDate = threeMonthsLater.toISOString();
      console.log('Date range initialized:', window.fromDate, 'to', window.toDate);
    })();

    // One URL-state reader shared with the popstate listener (#296): boot maps
    // its result onto the existing initial* seeds, so a reload and a
    // Back/Forward land on the same city, date window, search, category,
    // layout and image state. date-windows.js loads before this file per
    // index.html; the typeof guard keeps the defaults rather than failing
    // boot. The reader performs no DOM or history writes.
    var urlState = null;
    if (typeof window.resolveUrlState === 'function') {
      try {
        urlState = ccResolveUrlState(params);
      } catch (e) {
        urlState = null;
      }
    }
    if (urlState) {
      window.layoutMode = urlState.layoutMode;
      window.showListImages = urlState.showListImages;
      window.initialCategory = urlState.category;
      window.initialSearch = urlState.search;
    }

    // Date-tab boot seed (#105 day presets + #106 intraday tabs + #107 Custom):
    // first paint already reflects a shared date link, alongside the
    // search/category seeds above. The reader resolves through the single
    // decodeDateParams + commitFor seam every tab tap and the Custom confirm
    // use, so boot cannot drift from the app's commit. A complete valid from/to
    // pair wins over the preset key and restores the exact Custom window;
    // partial or invalid pairs and unknown keys fall back to All so bad links
    // never strand the visitor on an empty. ?date= keys are lowercase exact
    // matches per the #103 URL contract (unknown = All); there is no alias map,
    // so the retired pre-rename `month` key falls back to All.
    window.initialDatePreset = 'all';
    window.initialDateStart = null;
    window.initialDateEnd = null;
    window.initialDateTruncationLabel = null;
    window.initialDateEmptyLabel = null;
    var commit = urlState && urlState.dateCommit;
    if (commit) {
      window.initialDatePreset = commit.preset;
      window.initialDateStart = commit.start;
      window.initialDateEnd = commit.end;
      window.initialDateTruncationLabel = commit.truncationLabel;
      window.initialDateEmptyLabel = commit.emptyLabel;
    }

    // Boot canonicalization mirrors what popstate does: the single-city
    // default and a clamped Custom pair rewrite via replaceState; retired keys
    // stay in the URL and no history entry is pushed.
    if (urlState) ccCanonicalizeUrl(params, urlState);

    var SUPABASE_URL = window.SUPABASE_URL;
    var SUPABASE_KEY = window.SUPABASE_KEY;
    var sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

    // #248: supabase-js stores the session under `sb-<ref>-auth-token`, where
    // <ref> is the first hostname label of the configured project URL. Derive
    // it here so boot read and sign out always address the same key on this
    // project and on forks — a hardcoded key signs fork users back in.
    function authStorageKey() {
      return 'sb-' + new URL(SUPABASE_URL).hostname.split('.')[0] + '-auth-token';
    }

    window.authUser = null;
    window.authSession = null;
    try {
      var stored = localStorage.getItem(authStorageKey());
      if (stored) {
        var parsed = JSON.parse(stored);
        if (parsed.user && parsed.expires_at) {
          var nowSec = Math.floor(Date.now() / 1000);
          if (parsed.expires_at > nowSec) {
            window.authUser = parsed.user;
            window.authSession = parsed;
          }
        }
      }
    } catch (e) {}

    window.signIn = function (provider) {
      var returnTo = window.location.origin + window.location.pathname + window.location.search;
      window.location.href =
        SUPABASE_URL +
        '/auth/v1/authorize?provider=' +
        (provider || 'github') +
        '&redirect_to=' +
        encodeURIComponent(returnTo);
    };

    window.signInWithEmail = async function (email, onSuccess) {
      var result = await sb.auth.signInWithOtp({
        email: email,
        options: {
          emailRedirectTo:
            window.location.origin + window.location.pathname + window.location.search,
        },
      });
      if (result.error) alert('Error: ' + result.error.message);
      else if (onSuccess) onSuccess();
    };

    window.verifyEmailOtp = async function (email, token, onSuccess) {
      var result = await sb.auth.verifyOtp({ email: email, token: token, type: 'email' });
      if (result.error) alert('Error: ' + result.error.message);
      else if (onSuccess) onSuccess();
    };

    window.signOut = function () {
      localStorage.removeItem(authStorageKey());
      window.location.reload();
    };

    sb.auth.onAuthStateChange(async function (event, session) {
      window.authSession = session;
      window.authUser = session && session.user ? session.user : null;
      console.log('Auth state changed:', event, window.authUser && window.authUser.email);

      if (session && session.user) {
        try {
          var headers = {
            apikey: SUPABASE_KEY,
            Authorization: 'Bearer ' + session.access_token,
            'Content-Type': 'application/json',
            Prefer: 'return=minimal',
          };

          var checkUrl =
            SUPABASE_URL + '/rest/v1/feed_tokens?select=token&user_id=eq.' + session.user.id;
          var checkRes = await fetch(checkUrl, { headers: headers });
          if (!checkRes.ok) {
            console.warn('Feed token check failed:', checkRes.status);
            return;
          }
          var existing = await checkRes.json();
          console.log('Feed token check:', existing);

          if (!existing || existing.length === 0) {
            var insertUrl = SUPABASE_URL + '/rest/v1/feed_tokens';
            var insertRes = await fetch(insertUrl, {
              method: 'POST',
              headers: headers,
              body: JSON.stringify({ user_id: session.user.id }),
            });
            if (insertRes.ok) {
              console.log('Created feed token for new user, reloading...');
              window.location.reload();
            } else {
              console.error('Error creating feed token:', insertRes.status);
            }
          }
        } catch (err) {
          console.warn('Feed token bootstrap skipped:', (err && err.message) || err);
        }
      }
    });

    if (window.location.hash.includes('access_token')) {
      sb.auth.getSession().then(function () {
        window.location.replace(window.location.pathname + window.location.search);
      });
    }

    window.togglePick = async function (eventId) {
      console.log('togglePick called with eventId:', eventId);
      if (!window.authSession) {
        alert('Please sign in to pick events');
        return;
      }
      var headers = {
        apikey: SUPABASE_KEY,
        Authorization: 'Bearer ' + window.authSession.access_token,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      };
      var userId = window.authUser.id;

      var checkUrl =
        SUPABASE_URL + '/rest/v1/picks?select=id&user_id=eq.' + userId + '&event_id=eq.' + eventId;
      var checkRes = await fetch(checkUrl, { headers: headers });
      var existing = await checkRes.json();
      console.log('Existing picks:', existing);

      if (existing && existing.length > 0) {
        console.log('Removing pick:', existing[0].id);
        var deleteUrl = SUPABASE_URL + '/rest/v1/picks?id=eq.' + existing[0].id;
        var deleteRes = await fetch(deleteUrl, { method: 'DELETE', headers: headers });
        console.log('Delete response:', deleteRes.status);
        if (window.xsTraceEvent)
          window.xsTraceEvent('unpick', { eventId: eventId, status: deleteRes.status });
      } else {
        console.log('Adding pick for event:', eventId);
        var insertUrl = SUPABASE_URL + '/rest/v1/picks';
        var insertRes = await fetch(insertUrl, {
          method: 'POST',
          headers: headers,
          body: JSON.stringify({ user_id: userId, event_id: eventId }),
        });
        console.log('Insert response:', insertRes.status);
        if (window.xsTraceEvent)
          window.xsTraceEvent('pick', { eventId: eventId, status: insertRes.status });
      }
    };

    window.getFromDate = function () {
      return window.fromDate;
    };
    window.getToDate = function () {
      return window.toDate;
    };
    window.getQueryMonths = function () {
      var from = new Date(window.fromDate);
      var to = new Date(window.toDate);
      return Math.round((to - from) / (30 * 24 * 60 * 60 * 1000));
    };

    // Events prefetch + cache. The events fetch starts here, at boot, instead
    // of waiting ~500ms for the XMLUI engine to evaluate a DataSource. The
    // last payload per city is kept in IndexedDB so repeat visits paint
    // immediately from cache while the network fetch refreshes in the
    // background. Main.xmlui consumes this through a PushSource bound to
    // window.subscribeEvents; window.refetchEvents replaces events.refetch().
    (function () {
      var STORE = 'payloads';
      window.eventsTruncated = false;
      function idbOpen() {
        return new Promise(function (resolve, reject) {
          var req = indexedDB.open('cc-events-cache', 1);
          req.onupgradeneeded = function () {
            req.result.createObjectStore(STORE);
          };
          req.onsuccess = function () {
            resolve(req.result);
          };
          req.onerror = function () {
            reject(req.error);
          };
        });
      }
      function idbGet(key) {
        return idbOpen().then(function (db) {
          return new Promise(function (resolve, reject) {
            var req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
            req.onsuccess = function () {
              resolve(req.result);
            };
            req.onerror = function () {
              reject(req.error);
            };
          });
        });
      }
      function idbSet(key, val) {
        return idbOpen().then(function (db) {
          return new Promise(function (resolve, reject) {
            var tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).put(val, key);
            tx.oncomplete = function () {
              resolve();
            };
            tx.onerror = function () {
              reject(tx.error);
            };
          });
        });
      }

      // The epoch nudge in Main.xmlui (xmlui#3816 workaround) makes the
      // fresh replacement emission actually repaint the list, so a stale
      // cached paint self-corrects seconds later and the TTL gate that
      // skipped it (4ff187d) is retired: instant paint always, correct
      // within the fresh fetch. The {at, rows} envelope stays; painting a
      // cache older than the nightly-build horizon marks
      // cc-events-cached-stale-painted for observability.
      var CACHE_TTL_MS = 6 * 60 * 60 * 1000;
      function unwrapCachedRows(val) {
        var rows = null;
        var age = null;
        if (val && Array.isArray(val.rows)) {
          rows = val.rows;
          if (typeof val.at === 'number') age = Date.now() - val.at;
        } else if (Array.isArray(val)) {
          rows = val; // legacy raw entry, age unknown
        }
        if (rows && (age === null || age > CACHE_TTL_MS)) {
          try {
            performance.mark('cc-events-cached-stale-painted');
          } catch (e) {}
        }
        return rows;
      }

      var fetchPromise = null;
      var fetchCity = null;
      var currentEmit = null;
      var cachedPromise = null;
      var cachedCity = null;
      // issue-82 emission coalescing state. lastEmitFn tracks WHICH
      // subscriber received the last emission — an identical-data skip is
      // only safe for a subscriber that already has the data; a fresh
      // subscriber (resubscribe after a city round-trip) must always get
      // its first emit.
      var fetchResolvedCity = null;
      var lastEmitFn = null;
      var lastEmitCity = null;
      var lastEmitSig = null;

      // #86: the ingest memos in helpers.js key on ccArraySig (length +
      // endpoint ids), which falsely HITs on a mid-only payload change and
      // returns the previous array BY REFERENCE — so fresh data the #85
      // emission fix correctly lets through never reaches the list. Every
      // emission publishes its own strong identity here, and the memo keys
      // carry it, so an emission whose content differs invalidates the chain
      // exactly once. emitSeq disambiguates an emission that carries no
      // independent payload signature (upstream's transient cached slice);
      // between emissions the value is constant, so repeat evaluations within
      // one emission still hit.
      var emitSeq = 0;
      function publishEmitSig(sig) {
        emitSeq += 1;
        window.__ccEmitSig = (sig == null ? 'null' : sig) + '#' + emitSeq;
      }

      // #247: the prefetch pages through the Date window instead of stopping
      // at one row cap. EVENTS_PAGE_SIZE is the request size; the ceiling is a
      // browser-safety limit, not the normal path — reaching it means the
      // calendar is genuinely too large and the UI shows a truncation notice.
      var EVENTS_PAGE_SIZE = 6000;
      var EVENTS_FETCH_CEILING = 30000;

      function eventsUrl(city, offset, limit) {
        return (
          window.SUPABASE_URL +
          '/rest/v1/deduplicated_events' +
          '?select=id,title,start_time,end_time,url,location,description,source,source_names,transcript,source_urls,category,image_url,all_day,merged_ids,duplicate_group,city' +
          // id.asc breaks ties on start_time: without it, offset paging over a
          // non-deterministic order can repeat one row and skip another.
          '&order=start_time.asc,id.asc&limit=' +
          (limit || EVENTS_PAGE_SIZE) +
          '&offset=' +
          offset +
          '&start_time=gte.' +
          window.fromDate +
          '&start_time=lte.' +
          window.toDate +
          '&city=eq.' +
          encodeURIComponent(city)
        );
      }

      function eventsHeaders() {
        return {
          apikey: window.SUPABASE_KEY,
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        };
      }

      // At the ceiling, a full last page cannot distinguish "exactly complete"
      // from "more remain". One probe row settles it; a failed probe stays
      // truncated rather than claiming a complete calendar.
      function hasMoreAfter(city, offset) {
        if (city !== window.cityFilter) return Promise.resolve(true);
        return fetch(eventsUrl(city, offset, 1), { headers: eventsHeaders() })
          .then(function (res) {
            if (!res.ok) throw new Error('probe failed');
            return res.json();
          })
          .then(function (rows) {
            // A non-list body is an error, not proof that the window ended.
            return !Array.isArray(rows) || rows.length > 0;
          })
          .catch(function () {
            return true;
          });
      }

      // Fetch successive start_time.asc,id.asc pages and merge them (#247).
      // A page is "complete" only when the server returns nothing: PostgREST
      // may cap the response below our requested limit (config.toml max_rows),
      // so a short page is not proof the window ended. Advance by the rows
      // actually returned, stop on an empty page or the safety ceiling, or when
      // the user switches city. Resolves to {rows, truncated} or null.
      function fetchEventPages(city) {
        var pages = [];
        var total = 0;
        function next(offset) {
          if (city !== window.cityFilter) return Promise.resolve(null); // stale-city guard (#76)
          var limit = Math.min(EVENTS_PAGE_SIZE, EVENTS_FETCH_CEILING - total);
          return fetch(eventsUrl(city, offset, limit), { headers: eventsHeaders() })
            .then(function (res) {
              return res.json();
            })
            .then(function (rows) {
              if (!Array.isArray(rows)) return null;
              pages.push(rows);
              total += rows.length;
              if (rows.length === 0) {
                return window.mergeEventPages(pages, EVENTS_PAGE_SIZE);
              }
              if (total >= EVENTS_FETCH_CEILING) {
                return hasMoreAfter(city, total).then(function (more) {
                  return {
                    rows: window.mergeEventPages(pages, EVENTS_PAGE_SIZE).rows,
                    truncated: more,
                  };
                });
              }
              return next(offset + rows.length);
            });
        }
        return next(0).then(function (merged) {
          if (!merged) return null;
          // True network completion, independent of any subscriber —
          // cc-events-emit-fresh records delivery, which collapses to
          // subscription time when the response wins that race.
          try {
            performance.mark('cc-events-fetch-resolved');
          } catch (e) {}
          return merged;
        });
      }

      function startFetch(city) {
        fetchCity = city;
        fetchResolvedCity = null;
        fetchPromise = fetchEventPages(city).then(function (merged) {
          if (merged) fetchResolvedCity = city;
          return merged;
        });
        return fetchPromise;
      }

      function deliverFresh(promise, city, force) {
        return promise
          .then(function (payload) {
            if (!payload || !Array.isArray(payload.rows)) return false;
            var rows = payload.rows;
            // rows are genuinely `city`'s rows — cache them even if the user has
            // switched away, but only emit if this city is still current.
            idbSet('events:' + city, {
              at: Date.now(),
              rows: rows,
              truncated: !!payload.truncated,
            }).catch(function () {});
            if (city !== window.cityFilter) return false; // stale-city race guard (#76)
            // Main.xmlui renders a visible notice from this flag (#247); the
            // console warning alone let a truncated calendar look complete.
            var wasTruncated = !!window.eventsTruncated;
            window.eventsTruncated = !!payload.truncated;
            // Hash the payload once: the coalescing decision and the stored
            // lastEmitSig both need the same full-payload eventsSignature.
            var freshSig = window.eventsSignature(rows);
            // issue-82: skip the replacement when this same subscriber already
            // holds identical data — the emit would only trigger a re-render.
            // An explicit refetch forces the emit, and a completeness change
            // must repaint the truncation notice even when the rows are equal.
            if (
              !force &&
              wasTruncated === window.eventsTruncated &&
              window.shouldSkipFreshEmit(
                {
                  currentEmit: currentEmit,
                  lastEmitFn: lastEmitFn,
                  city: city,
                  lastEmitCity: lastEmitCity,
                  lastEmitSig: lastEmitSig,
                },
                freshSig
              )
            ) {
              performance.mark('cc-events-skip-fresh-identical');
              return true;
            }
            performance.mark('cc-events-emit-fresh');
            if (currentEmit) {
              lastEmitFn = currentEmit;
              lastEmitCity = city;
              lastEmitSig = freshSig;
              publishEmitSig(freshSig);
              currentEmit(rows);
            }
            return true;
          })
          .catch(function () {
            return false;
          });
      }

      function startCacheRead(city) {
        cachedCity = city;
        cachedPromise = idbGet('events:' + city)
          .then(function (val) {
            return {
              rows: unwrapCachedRows(val),
              truncated: !!(val && val.truncated),
            };
          })
          .catch(function () {
            return null;
          });
        return cachedPromise;
      }

      window.subscribeEvents = function (emit) {
        currentEmit = emit;
        var city = window.cityFilter;
        if (!city) return;
        var gotFresh = false;
        // Cached copy paints first, unless the network won the race. The read
        // was started at boot, so by subscribe time it has usually resolved
        // and the emit fires immediately.
        var c = cachedPromise && cachedCity === city ? cachedPromise : startCacheRead(city);
        c.then(function (cached) {
          if (cached && Array.isArray(cached.rows) && !gotFresh) {
            if (city !== window.cityFilter) return; // stale-city guard (#76)
            // issue-82: when the network fetch has already resolved, the
            // fresh emit is imminent — a cached paint would only add a
            // full ingest+render that is immediately redone.
            if (fetchResolvedCity === city) {
              performance.mark('cc-events-skip-cached-superseded');
              return;
            }
            performance.mark('cc-events-emit-cached');
            lastEmitFn = emit;
            lastEmitCity = city;
            lastEmitSig = window.eventsSignature(cached.rows);
            window.eventsTruncated = !!cached.truncated;
            publishEmitSig(lastEmitSig);
            emit(cached.rows);
          }
        });
        var p = fetchPromise && fetchCity === city ? fetchPromise : startFetch(city);
        deliverFresh(p, city).then(function (ok) {
          if (ok) gotFresh = true;
        });
        return function () {
          if (currentEmit === emit) currentEmit = null;
        };
      };

      window.refetchEvents = function () {
        var city = window.cityFilter;
        if (!city) return;
        // Force: a late exclusion payload does not change the REST rows, so
        // the identical-payload skip would otherwise swallow this emit.
        deliverFresh(startFetch(city), city, true);
      };

      if (window.cityFilter) {
        startCacheRead(window.cityFilter);
        startFetch(window.cityFilter);
      }
    })();

    window.ccAutoHeight = new URLSearchParams(location.search).get('autoheight') === 'true';
    if (window.ccAutoHeight && window.parent !== window) {
      (function () {
        var lastH = 0;
        var observer = null;

        function report(el) {
          var h = Math.ceil(el.getBoundingClientRect().height);
          if (h === lastH || h === 0) return;
          lastH = h;
          window.parent.postMessage({ type: 'cc-embed-resize', height: h }, '*');
        }

        function findAndObserve() {
          var el = document.querySelector('[data-xmlui-app-fit-content]');
          if (!el) return false;
          if ('ResizeObserver' in window) {
            observer = new ResizeObserver(function () {
              report(el);
            });
            observer.observe(el);
          }
          report(el);
          return true;
        }

        var tries = 0;
        var findIv = setInterval(function () {
          if (findAndObserve() || ++tries > 80) clearInterval(findIv);
        }, 50);
      })();
    }
  } // end bootShell
})();
