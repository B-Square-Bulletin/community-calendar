// Tests for the capture timezone offset. Run with:
//   deno test --no-check --allow-env supabase/functions/capture-event/timezone_test.ts
//
// WHY: the model supplies the IANA zone. A typo must not become a 500 after the
// quota was consumed, and a good extraction should fall back to the calendar's
// zone instead of being lost.
import { handler } from "./index.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const NEW_YORK = "America/New_York";

// Dec 15 2026 is EST (UTC-5) in New York and PST (UTC-8) in Los Angeles.
const NAIVE_START = "2026-12-15T19:00:00";

function useCaptureEnv(): () => void {
  const saved = {
    url: Deno.env.get("SUPABASE_URL"),
    anon: Deno.env.get("SUPABASE_ANON_KEY"),
    service: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
    anthropic: Deno.env.get("ANTHROPIC_API_KEY"),
  };
  Deno.env.set("SUPABASE_URL", "https://example.supabase.co");
  Deno.env.set("SUPABASE_ANON_KEY", "anon");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
  Deno.env.set("ANTHROPIC_API_KEY", "anthropic-key");
  return () => {
    for (
      const [name, value] of [
        ["SUPABASE_URL", saved.url],
        ["SUPABASE_ANON_KEY", saved.anon],
        ["SUPABASE_SERVICE_ROLE_KEY", saved.service],
        ["ANTHROPIC_API_KEY", saved.anthropic],
      ] as const
    ) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  };
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function extractedJson(timezone?: string): string {
  return JSON.stringify({
    title: "Winter Lecture",
    start_time: NAIVE_START,
    end_time: null,
    location: null,
    description: null,
    url: null,
    ...(timezone ? { timezone } : {}),
  });
}

interface StubResult {
  inserts: Array<Record<string, unknown>>;
  restore: () => void;
}

// Auth succeeds, quota allows, and Claude returns `extracted` as the event JSON.
function stubFetch(extracted: string): StubResult {
  const originalFetch = globalThis.fetch;
  const inserts: Array<Record<string, unknown>> = [];

  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.includes("/auth/v1/user")) {
      return Promise.resolve(
        new Response(JSON.stringify({ id: "user-1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (url.includes("/rest/v1/rpc/consume_capture_quota")) {
      return Promise.resolve(
        new Response("true", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (url.includes("/rest/v1/events")) {
      inserts.push(JSON.parse(String(init?.body)));
      return Promise.resolve(
        new Response(JSON.stringify({ id: 42 }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (url.includes("/rest/v1/picks")) {
      return Promise.resolve(new Response("", { status: 201 }));
    }
    if (url.includes("anthropic.com")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ content: [{ type: "text", text: extracted }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify({ error: "unexpected fetch" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;

  return {
    inserts,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

async function extractRequest(calendarTimezone?: string): Promise<Request> {
  const form = new FormData();
  form.append("mode", "extract");
  if (calendarTimezone) form.append("timezone", calendarTimezone);
  form.append(
    "file",
    new File(["image"], "poster.jpg", { type: "image/jpeg" }),
  );
  const encoded = new Response(form);
  const bytes = await encoded.arrayBuffer();
  return new Request("http://localhost/functions/v1/capture-event", {
    method: "POST",
    headers: {
      Authorization: "Bearer token",
      "Content-Type": encoded.headers.get("content-type")!,
      "Content-Length": String(bytes.byteLength),
    },
    body: bytes,
  });
}

async function extractStartTime(
  modelTimezone: string | undefined,
  calendarTimezone?: string,
): Promise<string> {
  const restoreEnv = useCaptureEnv();
  const stub = stubFetch(extractedJson(modelTimezone));
  try {
    const resp = await handler(await extractRequest(calendarTimezone));
    const body = await resp.json();
    assert(
      resp.status === 200,
      `expected 200, got ${resp.status}: ${JSON.stringify(body)}`,
    );
    return body.event.start_time;
  } finally {
    stub.restore();
    restoreEnv();
  }
}

Deno.test("an invalid model timezone uses the calendar timezone", async () => {
  const start = await extractStartTime("Not/AZone", NEW_YORK);
  assert(
    start === `${NAIVE_START}-05:00`,
    `expected the calendar offset, got ${start}`,
  );
});

Deno.test("a valid model timezone is unchanged", async () => {
  const start = await extractStartTime("America/Los_Angeles", NEW_YORK);
  assert(
    start === `${NAIVE_START}-08:00`,
    `expected the model offset, got ${start}`,
  );
});

Deno.test("a missing model timezone uses the calendar timezone", async () => {
  const start = await extractStartTime(undefined, NEW_YORK);
  assert(
    start === `${NAIVE_START}-05:00`,
    `expected the calendar offset, got ${start}`,
  );
});

Deno.test("without a calendar timezone the wall clock is unchanged", async () => {
  const start = await extractStartTime(undefined);
  assert(start === NAIVE_START, `expected the wall clock, got ${start}`);
});

Deno.test("a datetime that already carries an offset is unchanged", async () => {
  const restoreEnv = useCaptureEnv();
  const stub = stubFetch(
    JSON.stringify({
      title: "Winter Lecture",
      start_time: "2026-12-15T19:00:00-04:00",
      timezone: "Not/AZone",
    }),
  );
  try {
    const resp = await handler(await extractRequest(NEW_YORK));
    const body = await resp.json();
    assert(
      body.event.start_time === "2026-12-15T19:00:00-04:00",
      `expected the existing offset to survive, got ${body.event.start_time}`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});

Deno.test("committing an invalid model timezone does not fail the capture", async () => {
  const restoreEnv = useCaptureEnv();
  const stub = stubFetch(extractedJson());
  try {
    const resp = await handler(
      new Request("http://localhost/functions/v1/capture-event", {
        method: "POST",
        headers: {
          Authorization: "Bearer token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          mode: "commit",
          event: {
            title: "Winter Lecture",
            start_time: NAIVE_START,
            timezone: "Not/AZone",
          },
        }),
      }),
    );
    const body = await resp.json();
    assert(
      resp.status === 200,
      `expected 200, got ${resp.status}: ${JSON.stringify(body)}`,
    );
    assert(
      stub.inserts.length === 1,
      `expected one insert, got ${stub.inserts.length}`,
    );
    assert(
      stub.inserts[0].start_time === NAIVE_START,
      `expected the wall clock to survive, got ${stub.inserts[0].start_time}`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});
