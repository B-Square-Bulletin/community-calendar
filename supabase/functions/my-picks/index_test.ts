// Tests for the personal feed's bundled city→timezone map. Run with:
//   deno test --no-check --allow-env supabase/functions/my-picks/index_test.ts
//
// WHY: the feed rendered a recurring series in UTC when it could not fetch
// cities.json, shifting every instance. The map now ships beside the function,
// and a recurring event whose city is absent fails instead of rendering UTC.
// index.ts imports supabase-js, so these handler tests stub fetch and run
// unchecked, like the load-events and capture-event handler tests.
import { handler } from "./index.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function useSupabaseEnv(): () => void {
  const saved = {
    url: Deno.env.get("SUPABASE_URL"),
    key: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  };
  Deno.env.set("SUPABASE_URL", "https://stub.supabase.co");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-role");
  return () => {
    for (const [name, value] of [
      ["SUPABASE_URL", saved.url],
      ["SUPABASE_SERVICE_ROLE_KEY", saved.key],
    ] as const) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  };
}

// One Pick of a weekly series at 19:00 UTC. The event row arrives as the
// picks query's embedded `events` object, exactly as PostgREST returns it.
function pickedEvent(city: string | null): any {
  return {
    event_id: 1,
    events: {
      id: 1,
      title: "Trivia night",
      start_time: "2030-10-31T19:00:00Z",
      end_time: null,
      location: null,
      description: null,
      url: null,
      source: "test",
      image_url: null,
      city,
      source_uid: "test:trivia",
      duplicate_group: null,
      duplicate_group_representative: null,
      created_at: "2026-01-02T03:04:05Z",
      updated_at: "2026-01-02T03:04:05Z",
    },
  };
}

interface StubResult {
  urls: string[];
  restore: () => void;
}

function stubSupabase(
  pick: any,
  { enrichmentFails = false } = {},
): StubResult {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = requestUrl(input);
    urls.push(url);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    if (url.includes("/rest/v1/feed_tokens")) return Promise.resolve(json({ user_id: "user-1" }));
    if (url.includes("/rest/v1/picks")) return Promise.resolve(json(pick ? [pick] : []));
    if (url.includes("/rest/v1/event_enrichments")) {
      if (enrichmentFails) {
        return Promise.resolve(json({ message: "transient failure" }, 500));
      }
      return Promise.resolve(json([
        {
          event_id: 1,
          rrule: "FREQ=WEEKLY;BYDAY=TH",
          categories: null,
          notes: "Bring a friend",
          location: "The Back Room",
          updated_at: null,
        },
      ]));
    }
    return Promise.resolve(
      new Response(JSON.stringify({ error: "unexpected fetch" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;
  return { urls, restore: () => { globalThis.fetch = originalFetch; } };
}

function feedRequest(): Request {
  return new Request("http://localhost/functions/v1/my-picks?token=feed-token");
}

Deno.test("a recurring Pick renders with the city's TZID and wall clock", async () => {
  const restoreEnv = useSupabaseEnv();
  const stub = stubSupabase(pickedEvent("bloomington"));

  try {
    const resp = await handler(feedRequest());
    const body = await resp.text();

    assert(resp.status === 200, `expected 200, got ${resp.status}: ${body}`);
    // 19:00 UTC on 2030-10-31 is 15:00 EDT (Indianapolis is UTC-4 until Nov 3).
    assert(
      body.includes("DTSTART;TZID=America/Indiana/Indianapolis:20301031T150000"),
      `recurring Pick did not render in the city's zone: ${body}`,
    );
    assert(
      !stub.urls.some((url) => url.includes("raw.githubusercontent.com")),
      `the feed fetched its timezone map over the network: ${stub.urls.join(", ")}`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});

Deno.test("a user with no Picks gets an empty feed without an enrichment query", async () => {
  const restoreEnv = useSupabaseEnv();
  const stub = stubSupabase(null);

  try {
    const resp = await handler(feedRequest());
    const body = await resp.text();

    assert(resp.status === 200, `expected 200, got ${resp.status}: ${body}`);
    assert(body.includes("BEGIN:VCALENDAR"), `expected an empty calendar: ${body}`);
    assert(!body.includes("BEGIN:VEVENT"), `expected no events: ${body}`);
    assert(
      !stub.urls.some((url) => url.includes("/rest/v1/event_enrichments")),
      `queried enrichments with no Picks: ${stub.urls.join(", ")}`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});

Deno.test("a successful enrichment query keeps recurrence, notes and location overrides", async () => {
  const restoreEnv = useSupabaseEnv();
  const stub = stubSupabase(pickedEvent("bloomington"));

  try {
    const resp = await handler(feedRequest());
    const body = await resp.text();

    assert(resp.status === 200, `expected 200, got ${resp.status}: ${body}`);
    assert(body.includes("RRULE:FREQ=WEEKLY;BYDAY=TH"), `recurrence override missing: ${body}`);
    assert(body.includes("LOCATION:The Back Room"), `location override missing: ${body}`);
    assert(body.includes("DESCRIPTION:Bring a friend"), `notes override missing: ${body}`);
  } finally {
    stub.restore();
    restoreEnv();
  }
});

Deno.test("a failed enrichment query returns 500 instead of a feed without overrides", async () => {
  const restoreEnv = useSupabaseEnv();
  const stub = stubSupabase(pickedEvent("bloomington"), { enrichmentFails: true });

  try {
    const resp = await handler(feedRequest());
    const body = await resp.text();

    assert(resp.status === 500, `expected 500, got ${resp.status}: ${body}`);
    assert(!body.includes("BEGIN:VCALENDAR"), `returned a feed without overrides: ${body}`);
  } finally {
    stub.restore();
    restoreEnv();
  }
});

Deno.test("a recurring Pick in an unknown city returns 500 instead of UTC", async () => {
  const restoreEnv = useSupabaseEnv();
  const stub = stubSupabase(pickedEvent("atlantis"));

  try {
    const resp = await handler(feedRequest());
    const body = await resp.text();

    assert(resp.status === 500, `expected 500, got ${resp.status}: ${body}`);
    assert(
      !body.includes("DTSTART:20301031T190000Z"),
      `the series rendered in UTC instead of failing: ${body}`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});

Deno.test("a recurring Pick with no city returns 500 instead of UTC", async () => {
  const restoreEnv = useSupabaseEnv();
  const stub = stubSupabase(pickedEvent(null));

  try {
    const resp = await handler(feedRequest());
    const body = await resp.text();

    assert(resp.status === 500, `expected 500, got ${resp.status}: ${body}`);
    assert(
      !body.includes("DTSTART:20301031T190000Z"),
      `the series rendered in UTC instead of failing: ${body}`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});
