// Code-behind for Main.xmlui
// All variables and functions here are global (visible to all components)

var categoryColorMap = window.categoryColorMap;


var layoutMode = window.layoutMode;
var showListImages = window.showListImages;
var oneClickPick = false;

var categoryFilter = window.initialCategory || '';
var pickEvent = null;
var enrichmentsData = null;
var picksCounter = 0;
var eventsCounter = 0;
var activePanel = '';

// The pager guards delegate to helpers.js so the Earlier/Later controls read
// the same date + search + category predicate the list renders through
// (#146). They stay here as global call targets so XMLUI reactivity tracks the
// arguments passed from the `when` bindings (d86627969).
function moreHasMore(events, term, startIndex, pageSize, category) {
  return window.moreHasMore(events, term, startIndex, pageSize, category);
}

function moreHasPrev(events, term, startIndex, category) {
  return window.moreHasPrev(events, term, startIndex, category);
}

function moreNextIndex(startIndex, pageSize) {
  return startIndex + Math.max(1, pageSize - 1);
}

function morePrevIndex(startIndex, pageSize) {
  return Math.max(0, startIndex - Math.max(1, pageSize - 1));
}

function getPagedEvents(events, term, startIndex, pageSize, category) {
  // Date filtering lives upstream: the caller passes dateFilteredEvents (the
  // single committed window, #105), so this stage only applies search +
  // category + paging. Picks and Dashboard never pass through here.
  const filtered = window.filterEvents(events, term, category) || [];
  const size = pageSize || 50;
  const index = Number.isFinite(startIndex) ? Math.max(0, startIndex) : 0;

  if (!filtered.length) return [];

  return filtered.slice(index, index + size);
}

// Dashboard state — null means "use server data", non-null means "user has modified"
var dashboardTiles = null;
var dashboardGridLayout = null;


// Single category-commit path: the dropdown and every EventCard category badge
// funnel through here. Paging is reset by the app-scope ChangeListener on
// categoryFilter in Main.xmlui, not here: an assignment made from a call
// originating in a child component (the badge) does not repaint the list's
// displayStartIndex binding, while the listener runs in the app scope where it
// does (#146).
function setCategoryFilter(category) {
  categoryFilter = category || '';
  window.syncCategoryParam(categoryFilter);
}

// Single date-commit applier: the preset tabs, the empty-state reset, and the
// Custom confirm all hand a window.commitFor patch to this one function, so
// the committed preset/bounds/label/Custom flag and the ?date= or
// ?from=&to= link can never disagree. The engine decides; this only assigns
// and resets paging. `syncUrl` is false for a popstate restore: the URL is
// already what was navigated to, and re-syncing it would delete retired keys
// the visitor's history carried.
function applyDateCommit(commit, withScroll, syncUrl) {
  datePreset = commit.preset;
  customOpen = commit.customOpen;
  dateWindowStart = commit.start;
  dateWindowEnd = commit.end;
  dateTruncationLabel = commit.truncationLabel;
  dateEmptyLabel = commit.emptyLabel;
  displayStartIndex = 0;
  if (withScroll) scrollRequest = scrollRequest + 1;
  if (syncUrl !== false) window.syncDateParams(commit.urlParams);
}

// Single date-tab commit path: every preset tab plus the empty-state reset
// funnels through here instead of repeating the commit sequence inline in
// markup. Resolves the absolute window via the date-window engine, then
// applies the shared commit (preset/bounds, Custom closed, label, paging
// reset, scroll on user taps, history-replace URL). The empty-state reset
// passes {scroll: false} and chains window.focusDateTabHeading() so focus
// moves without scrolling.
function commitDatePreset(preset, opts) {
  applyDateCommit(
    window.commitFor(window.dateWindowForPreset(preset), window.customPickerTimezone()),
    !opts || opts.scroll !== false
  );
}

// Single Custom commit path: the picker's explicit confirm resolves the exact
// range and applies the same commit, so the range display and the committed
// window stay in step. Malformed or partial input is ignored (nothing commits
// mid-drag or per tick).
function commitCustomRange(range) {
  const customWindow = window.dateWindowForCustom(range);
  if (!customWindow) return;
  applyDateCommit(window.commitFor(customWindow, window.customPickerTimezone()), true);
}

// Apply one URL-state payload posted by the boot popstate listener (#296).
// Only the six URL-backed keys are restored; open panels, the pick editor and
// picks survive. Paging resets exactly as the equivalent in-app change does:
// date and search reset it here, category resets through the existing
// ChangeListener; city, mode and images do not. Order matters for city:
// window.cityFilter/cityName/title change before the App city var, so the
// events PushSource re-subscribes against the new city. Never pushes history,
// and a state equal to the current one changes nothing.
// Apply one fetched user_settings row. Boot may canonicalize mode/images into
// the URL; a row that lands after a popstate must paint only, because the
// restored entry may change its URL only through the two allowed
// canonicalizations. A row from another city is a stale response and is
// ignored rather than applied or relabelled.
function applyUserSettings(rows) {
  if (!rows || !rows.length) return;
  const s = rows[0];
  if (!s) return;
  if (s.city && city && s.city !== city) return;
  userSettingsData = rows;
  const writeUrl = urlRestoredCity !== city;
  if (s.layout_mode && !window.embed && !window.hasLayoutModeParam) {
    window.setLayoutMode(s.layout_mode, writeUrl);
    layoutMode = s.layout_mode;
  }
  if (s.image_mode && !window.hasImagesParam) {
    window.setShowListImages(s.image_mode === 'everywhere' ? 'list' : 'preview', writeUrl);
    showListImages = (s.image_mode !== 'preview');
  }
  oneClickPick = !!s.one_click_pick;
}

function applyUrlState(state) {
  if (!state) return;
  const nextCity = state.city || null;
  // Every restoration, city-changing or not, marks the fetched-settings path
  // so a delayed response cannot rewrite this entry's URL.
  urlRestoredCity = nextCity;
  if (nextCity !== window.cityFilter) {
    window.setCityChrome(nextCity);
    city = nextCity;
    if (typeof window.refetchEvents === 'function') window.refetchEvents();
  }
  // Boot lets the signed-in saved layout/image setting win when the URL names
  // no mode/images. Mirror that here so a restored entry paints the same
  // calendar a reload of it would. On a city-changing Back/Forward the previous
  // city's row is still cached until the DataSource refetches, so only the
  // destination city's row may supply fallbacks.
  const savedRow = userSettingsData && userSettingsData[0];
  const saved = savedRow && nextCity && savedRow.city === nextCity ? savedRow : null;
  const nextLayout =
    !window.embed && !window.hasLayoutModeParam && saved && saved.layout_mode
      ? saved.layout_mode
      : state.layoutMode;
  if (nextLayout && nextLayout !== window.layoutMode) {
    window.layoutMode = nextLayout;
    layoutMode = nextLayout;
  }
  const nextImages =
    !window.hasImagesParam && saved && saved.image_mode
      ? saved.image_mode !== 'preview'
      : state.showListImages;
  if (nextImages !== window.showListImages) {
    window.showListImages = nextImages;
    showListImages = nextImages;
  }
  const nextCategory = state.category || '';
  if (nextCategory !== categoryFilter) categoryFilter = nextCategory;
  const nextSearch = state.search || '';
  if (nextSearch !== filterTerm) {
    filterTerm = nextSearch;
    searchSeed = nextSearch;
    displayStartIndex = 0;
  }
  const commit = state.dateCommit;
  if (
    commit &&
    (commit.preset !== datePreset ||
      commit.start !== dateWindowStart ||
      commit.end !== dateWindowEnd)
  ) {
    applyDateCommit(commit, false, false);
  }
  // Every popstate reseeds the search box from the restored term, even when
  // filterTerm already matches: an uncommitted draft may be in the box, and a
  // keystroke debounce may still be armed.
  searchSeedEpoch = searchSeedEpoch + 1;
}

function openPanel(name) {
  activePanel = name || '';
}

function closePanel(name) {
  if (!name || activePanel === name) {
    activePanel = '';
  }
}

function togglePanel(name) {
  activePanel = activePanel === name ? '' : name;
}

function openPickEditor(event) {
  pickEvent = event;
  activePanel = 'pick';
  scrollRequest = scrollRequest + 1;
}

function closePickEditor() {
  pickEvent = null;
  if (activePanel === 'pick') {
    activePanel = '';
  }
}

function getInlinePanelHostMinHeight(name) {
  if (!window.ccAutoHeight || !name) {
    return '0px';
  }
  if (name === 'pick' || name === 'capture' || name === 'audio') {
    return '760px';
  }
  if (name === 'sources') {
    return '520px';
  }
  if (name === 'feeds') {
    return '560px';
  }
  if (name === 'settings') {
    return '260px';
  }
  if (name === 'signIn') {
    return '220px';
  }
  return '0px';
}

function getInlinePanelHostHeight(name) {
  if (!window.ccAutoHeight || !name) {
    return undefined;
  }
  return getInlinePanelHostMinHeight(name);
}

function getInlinePanelHostOverflow(name) {
  if (!window.ccAutoHeight || !name) {
    return 'visible';
  }
  return 'auto';
}

function togglePick(event) {
  if (!authSession) {
    alert('Please sign in to pick events');
    return;
  }
  const headers = {
    apikey: appGlobals.supabasePublishableKey,
    Authorization: 'Bearer ' + authSession?.access_token
  };
  const ids = window.eventMergedIds(event);
  const pickId = window.eventPickId(event);
  if (!ids.length || pickId == null) return;
  const existing = Actions.callApi({
    method: 'get',
    url: appGlobals.supabaseUrl + '/rest/v1/picks?select=id&user_id=eq.' + authUser.id + '&event_id=in.(' + ids.join(',') + ')',
    headers,
    invalidates: []
  });
  if (existing?.length > 0) {
    // Unpicking: clear every pick in the group so the card goes dark everywhere
    existing.forEach(function(pick) {
      Actions.callApi({
        method: 'delete',
        url: appGlobals.supabaseUrl + '/rest/v1/picks?id=eq.' + pick.id,
        headers,
        invalidates: []
      });
    });
    // Also delete any enrichment the user created for these event IDs
    ids.forEach(function(eid) {
      Actions.callApi({
        method: 'delete',
        url: appGlobals.supabaseUrl + '/rest/v1/event_enrichments?event_id=eq.' + eid + '&curator_id=eq.' + authUser.id,
        headers,
        invalidates: []
      });
    });
    picksCounter = picksCounter + 1;
  } else if (oneClickPick && pickId != null) {
    // One-click pick: skip the editor and create pick directly
    Actions.callApi({
      method: 'post',
      url: appGlobals.supabaseUrl + '/rest/v1/picks',
      headers: Object.assign({}, headers, {
        'Content-Type': 'application/json',
        Prefer: 'return=minimal'
      }),
      body: {
        user_id: authUser.id,
        event_id: pickId
      },
      invalidates: []
    });
    picksCounter = picksCounter + 1;
  } else {
    // Picking: set pickEvent to trigger PickEditor via when
    openPickEditor(event);
  }
}

function toggleSourceVisibility(source) {
  if (!authSession) return;
  userSettingsData = window.toggleSourceAndSave(source, userSettingsData, appGlobals.supabaseUrl, appGlobals.supabasePublishableKey);
}

function applyHiddenSources(hiddenArray) {
  if (authSession) {
    userSettingsData = window.saveHiddenSources(hiddenArray, userSettingsData, appGlobals.supabaseUrl, appGlobals.supabasePublishableKey);
  } else {
    localStorage.setItem('hidden_sources', JSON.stringify(hiddenArray));
    userSettingsData = [{ hidden_sources: hiddenArray }];
  }
}

function saveCategoryOverride(eventId, category) {
  if (!authSession) return;
  const headers = {
    apikey: appGlobals.supabasePublishableKey,
    Authorization: 'Bearer ' + authSession?.access_token,
  };
  // Upsert override (on_conflict=event_id)
  // DB trigger on category_overrides automatically updates events.category
  Actions.callApi({
    method: 'post',
    url: appGlobals.supabaseUrl + '/rest/v1/category_overrides?on_conflict=event_id',
    headers: Object.assign({}, headers, {
      'Content-Type': 'application/json',
      Prefer: 'return=minimal,resolution=merge-duplicates',
    }),
    body: {
      event_id: eventId,
      category: category,
      curator_id: authUser.id,
    },
    invalidates: [],
    onSuccess: () => { eventsCounter = eventsCounter + 1; },
  });
}

// Dashboard functions
function addTile() {
  const tile = window.defaultDashboardTile(city);
  const layout = window.defaultDashboardLayout(tile.i);
  const newTiles = (dashboardTiles || []).concat([tile]);
  const newLayout = (dashboardGridLayout || []).concat([layout]);
  dashboardTiles = newTiles;
  dashboardGridLayout = newLayout;
  persistDashboard(newTiles, newLayout);
}

function removeTile(tileId) {
  const newTiles = (dashboardTiles || []).filter(t => t.i !== tileId);
  const newLayout = (dashboardGridLayout || []).filter(l => l.i !== tileId);
  dashboardTiles = newTiles;
  dashboardGridLayout = newLayout;
  persistDashboard(newTiles, newLayout);
}

function updateTile(tileId, field, value) {
  const newTiles = (dashboardTiles || []).map(t => {
    if (t.i !== tileId) return t;
    const updated = Object.assign({}, t);
    updated[field] = value;
    return updated;
  });
  dashboardTiles = newTiles;
  persistDashboard(newTiles, dashboardGridLayout || (dashboardGridLayout || []));
}

function updateGridLayout(newLayout) {
  const tiles = (dashboardTiles || []);
  const newGridLayout = newLayout.map(function(item, idx) {
    if (tiles[idx] && item.i !== tiles[idx].i) {
      return Object.assign({}, item, { i: tiles[idx].i });
    }
    return item;
  });
  dashboardGridLayout = newGridLayout;
  persistDashboard(dashboardTiles || tiles, newGridLayout);
}

function persistDashboard(tiles, layout) {
  window.saveDashboardConfig(tiles, layout, appGlobals.supabaseUrl, appGlobals.supabasePublishableKey);
}

function removePick(pickId, duplicateGroup) {
  const headers = {
    apikey: appGlobals.supabasePublishableKey,
    Authorization: 'Bearer ' + authSession?.access_token
  };
  let pickIds = [pickId];
  if (duplicateGroup) {
    const groupPicks = Actions.callApi({
      method: 'get',
      url: appGlobals.supabaseUrl + '/rest/v1/picks?select=id,events!inner(duplicate_group)&user_id=eq.' + authUser.id + '&events.duplicate_group=eq.' + encodeURIComponent(duplicateGroup),
      headers,
      invalidates: []
    });
    if (Array.isArray(groupPicks) && groupPicks.length) {
      pickIds = groupPicks.map(function(pick) { return pick.id; });
    }
  }
  Actions.callApi({
    method: 'delete',
    url: appGlobals.supabaseUrl + '/rest/v1/picks?id=in.(' + pickIds.join(',') + ')',
    headers,
    invalidates: []
  });
  picksCounter = picksCounter + 1;
}
