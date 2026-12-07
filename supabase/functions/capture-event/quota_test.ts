// Tests for the per-user capture quota. Run with:
//   deno test --no-check --allow-env supabase/functions/capture-event/quota_test.ts
//
// WHY: extract forwards uploads to paid Anthropic/OpenAI APIs. The quota must be
// consumed after auth but before any model call, and a refused or unavailable
// quota store must reach the user as an error, not as a model request.
import { handler } from "./index.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function useQuotaEnv(): () => void {
  const saved = {
    url: Deno.env.get("SUPABASE_URL"),
    anon: Deno.env.get("SUPABASE_ANON_KEY"),
    service: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  };
  Deno.env.set("SUPABASE_URL", "https://example.supabase.co");
  Deno.env.set("SUPABASE_ANON_KEY", "anon");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
  return () => {
    for (
      const [name, value] of [
        ["SUPABASE_URL", saved.url],
        ["SUPABASE_ANON_KEY", saved.anon],
        ["SUPABASE_SERVICE_ROLE_KEY", saved.service],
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

function audioRequest(): Promise<Request> {
  const form = new FormData();
  form.append("mode", "extract");
  form.append("file", new File(["audio"], "memo.mp3", { type: "audio/mpeg" }));
  return multipartRequest(form);
}

// Deno does not attach Content-Length to a Request built from FormData, so set
// the length a browser would send to model a real upload.
async function multipartRequest(form: FormData): Promise<Request> {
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

interface StubResult {
  paidCalls: string[];
  rpcCalls: unknown[];
  restore: () => void;
}

// Auth succeeds; the quota RPC answers with `quotaResponse`.
function stubSupabase(quotaResponse: () => Response): StubResult {
  const originalFetch = globalThis.fetch;
  const paidCalls: string[] = [];
  const rpcCalls: unknown[] = [];

  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.includes("/rest/v1/rpc/consume_capture_quota")) {
      rpcCalls.push(init?.body ? JSON.parse(String(init.body)) : null);
      return Promise.resolve(quotaResponse());
    }
    if (url.includes("/auth/v1/user")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "11111111-1111-1111-1111-111111111111",
            aud: "authenticated",
            role: "authenticated",
            email: "test@example.com",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    if (url.includes("anthropic.com") || url.includes("openai.com")) {
      paidCalls.push(url);
    }
    return Promise.resolve(
      new Response(JSON.stringify({ error: "unexpected fetch" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;

  return {
    paidCalls,
    rpcCalls,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

Deno.test("a denied quota returns 429 before Whisper or Anthropic", async () => {
  const restoreEnv = useQuotaEnv();
  const stub = stubSupabase(() =>
    new Response("false", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
  );

  try {
    const resp = await handler(await audioRequest());

    assert(resp.status === 429, `expected 429, got ${resp.status}`);
    assert(
      Number(resp.headers.get("Retry-After")) > 0,
      `expected a positive Retry-After, got ${resp.headers.get("Retry-After")}`,
    );
    assert(
      stub.paidCalls.length === 0,
      `paid API called: ${stub.paidCalls.join(", ")}`,
    );
    assert(
      stub.rpcCalls.length === 1,
      `expected one quota RPC, got ${stub.rpcCalls.length}`,
    );
    assert(
      (stub.rpcCalls[0] as Record<string, string>).p_user_id ===
        "11111111-1111-1111-1111-111111111111",
      `unexpected quota RPC body: ${JSON.stringify(stub.rpcCalls[0])}`,
    );
    const body = await resp.json();
    assert(
      typeof body.error === "string" &&
        body.error.toLowerCase().includes("capture"),
      `unexpected error: ${body.error}`,
    );
    // ADR 0027: the numeric limit lives only in consume_capture_quota, so the
    // browser copy cannot drift from the quota store.
    assert(
      !/\d/.test(body.error),
      `429 copy repeats the numeric limit: ${body.error}`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});

Deno.test("an unavailable quota store fails closed before any model call", async () => {
  const restoreEnv = useQuotaEnv();
  const stub = stubSupabase(() =>
    new Response(JSON.stringify({ message: "quota store unavailable" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    })
  );

  try {
    const resp = await handler(await audioRequest());

    assert(resp.status === 503, `expected 503, got ${resp.status}`);
    assert(
      stub.paidCalls.length === 0,
      `paid API called: ${stub.paidCalls.join(", ")}`,
    );
    const body = await resp.json();
    assert(
      typeof body.error === "string" &&
        body.error.toLowerCase().includes("try again"),
      `unexpected error: ${body.error}`,
    );
  } finally {
    stub.restore();
    restoreEnv();
  }
});
