// Tests for the multipart Content-Length gate. Run with:
//   deno test --no-check --allow-env supabase/functions/capture-event/length_gate_test.ts
//
// WHY: req.formData() buffers the whole body. A chunked multipart upload sends
// no Content-Length, so it must be refused before the body is read instead of
// reaching the 10 MiB file-size check with an unbounded buffer.
import { handler, MAX_UPLOAD_BYTES } from "./index.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const URL = "http://localhost/functions/v1/capture-event";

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

const EXTRACTED_JSON = JSON.stringify({
  title: "Winter Lecture",
  start_time: "2026-12-15T19:00:00",
  end_time: null,
  location: null,
  description: null,
  url: null,
});

interface StubResult {
  inserts: Array<Record<string, unknown>>;
  anthropicCalls: number;
  restore: () => void;
}

// Auth succeeds, quota allows, Claude returns a valid event, and the commit
// path records what it inserts.
function stubSupabase(): StubResult {
  const originalFetch = globalThis.fetch;
  const inserts: Array<Record<string, unknown>> = [];
  const result: StubResult = { inserts, anthropicCalls: 0, restore: () => {} };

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
      result.anthropicCalls++;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            content: [{ type: "text", text: EXTRACTED_JSON }],
          }),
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

  result.restore = () => {
    globalThis.fetch = originalFetch;
  };
  return result;
}

// A multipart body declared with the length the browser would send, so the
// request models a normal FormData upload rather than a chunked one.
async function multipartRequest(form: FormData): Promise<Request> {
  const encoded = new Response(form);
  const body = await encoded.arrayBuffer();
  return new Request(URL, {
    method: "POST",
    headers: {
      Authorization: "Bearer token",
      "Content-Type": encoded.headers.get("content-type")!,
      "Content-Length": String(body.byteLength),
    },
    body,
  });
}

function posterForm(): FormData {
  const form = new FormData();
  form.append("mode", "extract");
  form.append("file", new File(["image"], "poster.jpg", { type: "image/jpeg" }));
  return form;
}

Deno.test("a multipart upload without Content-Length is rejected before parsing", async () => {
  const restoreEnv = useCaptureEnv();
  const stub = stubSupabase();
  // A poisoned body: any attempt to parse it fails, so a 411 (rather than the
  // catch-all 500) proves the length gate ran before formData().
  const body = new ReadableStream({
    start(controller) {
      controller.error(new Error("body must not be read"));
    },
  });

  try {
    const resp = await handler(
      new Request(URL, {
        method: "POST",
        headers: {
          Authorization: "Bearer token",
          "Content-Type": "multipart/form-data; boundary=----chunked",
        },
        body,
        duplex: "half",
      } as RequestInit),
    );
    const json = await resp.json();

    assert(resp.status === 411, `expected 411, got ${resp.status}`);
    assert(
      typeof json.error === "string" && json.error.toLowerCase().includes("length"),
      `unexpected error: ${json.error}`,
    );
    assert(
      stub.anthropicCalls === 0,
      `model called ${stub.anthropicCalls} times`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});

Deno.test("a multipart upload with a length and a valid file still extracts", async () => {
  const restoreEnv = useCaptureEnv();
  const stub = stubSupabase();

  try {
    const resp = await handler(await multipartRequest(posterForm()));
    const json = await resp.json();

    assert(resp.status === 200, `expected 200, got ${resp.status}`);
    assert(
      json.event?.title === "Winter Lecture",
      `unexpected event: ${JSON.stringify(json)}`,
    );
    assert(
      stub.anthropicCalls === 1,
      `expected one model call, got ${stub.anthropicCalls}`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});

Deno.test("a JSON commit request is unaffected", async () => {
  const restoreEnv = useCaptureEnv();
  const stub = stubSupabase();

  try {
    const resp = await handler(
      new Request(URL, {
        method: "POST",
        headers: {
          Authorization: "Bearer token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          mode: "commit",
          event: { title: "Winter Lecture", start_time: "2026-12-15T19:00:00" },
        }),
      }),
    );

    assert(resp.status === 200, `expected 200, got ${resp.status}`);
    assert(
      stub.inserts.length === 1,
      `expected one insert, got ${stub.inserts.length}`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});

Deno.test("a declared length over the request limit returns 413", async () => {
  const restoreEnv = useCaptureEnv();
  const stub = stubSupabase();

  try {
    const resp = await handler(
      new Request(URL, {
        method: "POST",
        headers: {
          Authorization: "Bearer token",
          "Content-Type": "multipart/form-data; boundary=----big",
          "Content-Length": String(MAX_UPLOAD_BYTES * 2),
        },
        body: "x",
      }),
    );
    const json = await resp.json();

    assert(resp.status === 413, `expected 413, got ${resp.status}`);
    assert(
      typeof json.error === "string" && json.error.includes("too large"),
      `unexpected error: ${json.error}`,
    );
    assert(
      stub.anthropicCalls === 0,
      `model called ${stub.anthropicCalls} times`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});
