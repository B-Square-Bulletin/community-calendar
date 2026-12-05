import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-ue-client-tx-id",
};

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
// Multipart framing adds a little to Content-Length; the file.size check is
// exact.
const MAX_REQUEST_BYTES = MAX_UPLOAD_BYTES + 64 * 1024;

const EVENT_JSON_FORMAT = `{
  "title": "event name",
  "start_time": "ISO8601 datetime (YYYY-MM-DDTHH:MM:SS)",
  "end_time": "ISO8601 datetime or null",
  "location": "venue/address or null",
  "description": "brief description or null",
  "url": "website if visible or null",
  "timezone": "IANA timezone identifier if mentioned or inferable from location (e.g., \\"America/New_York\\"), otherwise omit",
  "recurrence_until": "ISO8601 date (YYYY-MM-DD) when a recurring series ends, or null"
}`;

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function timeZoneOrNull(timezone?: string): string | null {
  if (!timezone) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return timezone;
  } catch {
    return null;
  }
}

// A bad zone from the client must not fail the capture; treat it as UTC.
function usableTimeZone(timezone?: string): string {
  return timeZoneOrNull(timezone) ?? "UTC";
}

// The calendar date `now` falls on in `timezone`, as UTC midnight of that date
// so day arithmetic stays calendar arithmetic.
function calendarDate(now: Date, timezone: string): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) =>
    Number(parts.find((p) => p.type === type)!.value);
  return new Date(Date.UTC(part("year"), part("month") - 1, part("day")));
}

function buildSharedRules(now: Date, defaultTimezone?: string): string {
  const todayDate = calendarDate(now, usableTimeZone(defaultTimezone));
  const today = todayDate.toISOString().substring(0, 10);
  const todayDay = DAY_NAMES[todayDate.getUTCDay()];
  // Pre-compute next 7 days so the model doesn't have to do day-of-week arithmetic
  const upcoming = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(todayDate);
    d.setUTCDate(d.getUTCDate() + i);
    return `${DAY_NAMES[d.getUTCDay()]} = ${d.toISOString().substring(0, 10)}`;
  }).join(', ');
  const tzRule = defaultTimezone
    ? `- This event is for a calendar in the "${defaultTimezone}" timezone. If the source material explicitly mentions a different timezone, use that. Otherwise, set the "timezone" field to "${defaultTimezone}".`
    : `- If the source material mentions a timezone or a location that implies one, include a "timezone" field with the IANA timezone identifier (e.g., "America/New_York"). If no timezone is mentioned or inferable, omit the field.`;
  return `Rules:
- Today is ${todayDay}, ${today}. The next 7 days are: ${upcoming}. Use these dates when a day of the week is mentioned — do NOT compute day-of-week yourself, use the mapping above.
- If you cannot determine the exact time, make a reasonable guess (e.g., evening events at 19:00).
- If end_time is unknown, estimate a reasonable duration (e.g., 1 hour for meetups, 2-3 hours for concerts/festivals).
- If the date/time is completely unreadable, set start_time to null.
- Keep description brief (1-2 sentences max).
- If the event sounds recurring (e.g., "every week", "weekly", a named day implying regularity), mention the recurrence in the description (e.g., "Weekly on Thursdays"). If an end date for the series is mentioned or visible (e.g., "until June 25", "through the end of May", "January-June"), set recurrence_until to that date as YYYY-MM-DD.
- If multiple events are mentioned, extract only the first/primary one.
${tzRule}
- Return ONLY the JSON object, no markdown or explanation.`;
}

export function buildImageExtractionPrompt(now: Date, defaultTimezone?: string): string {
  return `Extract event details from this poster image. Return ONLY valid JSON, no other text:
${EVENT_JSON_FORMAT}

${buildSharedRules(now, defaultTimezone)}`;
}

export function buildAudioExtractionPrompt(now: Date, defaultTimezone?: string): string {
  return `Extract event details from this transcript of an audio recording (e.g., a voice memo, radio ad, or voicemail about an event). Return ONLY valid JSON, no other text:
${EVENT_JSON_FORMAT}

${buildSharedRules(now, defaultTimezone)}
- The transcript may contain filler words, false starts, or informal speech — extract the key event details.
- For the url field: if the speaker says a website URL (e.g., "newworldballet.com", "check out srnow.org"), capture it as a full URL (add https:// if needed). If they mention a platform without a specific URL (e.g., "it's on meetup", "check eventbrite"), construct a search URL:
  - Facebook: https://www.facebook.com/search/top/?q={event+name+city}
  - Meetup: https://www.meetup.com/find/?keywords={event+name}&location={city}
  - Eventbrite: https://www.eventbrite.com/d/{state}--{city}/{event-name}
- If no website or platform is mentioned, leave url as null. Don't force it — the user can add it manually.`;
}

// Append UTC offset to a naive datetime. A model zone the runtime rejects
// falls back to the calendar zone; with neither, the wall-clock value is left
// as-is rather than failing the capture.
function applyTimezoneOffset(
  naiveDatetime: string,
  timezone?: string,
  calendarTimezone?: string,
): string {
  if (!naiveDatetime) return naiveDatetime;
  // Already has an offset or Z suffix — leave it alone
  if (/[+-]\d{2}(:\d{2})?$/.test(naiveDatetime) || naiveDatetime.endsWith("Z")) {
    return naiveDatetime;
  }
  const zone = timeZoneOrNull(timezone) ?? timeZoneOrNull(calendarTimezone);
  if (!zone) return naiveDatetime;
  // Compute the UTC offset for this timezone at the given wall-clock time
  const fakeUtc = new Date(naiveDatetime + "Z");
  const inTz = new Date(fakeUtc.toLocaleString("en-US", { timeZone: zone }));
  const inUtc = new Date(fakeUtc.toLocaleString("en-US", { timeZone: "UTC" }));
  const offsetMin = (inTz.getTime() - inUtc.getTime()) / 60000;
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const h = String(Math.floor(abs / 60)).padStart(2, "0");
  const m = String(abs % 60).padStart(2, "0");
  return `${naiveDatetime}${sign}${h}:${m}`;
}

function normalizeExtractedDateTime(value: any, fallbackTime = "19:00:00"): string | null {
  if (!value) return null;
  const s = String(value).trim();
  if (!s) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return `${s}T${fallbackTime}`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) {
    return `${s}:00`;
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) {
    return s.replace(" ", "T") + ":00";
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
    return s.replace(" ", "T");
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s)) {
    return s;
  }

  return s;
}

function normalizeExtractedEvent(event: any): any {
  if (!event || typeof event !== "object") return event;

  event.start_time = normalizeExtractedDateTime(event.start_time);

  if (event.end_time) {
    const rawEnd = String(event.end_time).trim();
    if (/^\d{2}:\d{2}(:\d{2})?$/.test(rawEnd) && typeof event.start_time === "string" && /^\d{4}-\d{2}-\d{2}T/.test(event.start_time)) {
      const datePart = event.start_time.substring(0, 10);
      event.end_time = normalizeExtractedDateTime(`${datePart}T${rawEnd}`);
    } else {
      event.end_time = normalizeExtractedDateTime(event.end_time);
    }
  } else {
    event.end_time = null;
  }

  return event;
}

// Apply timezone offset to start_time and end_time on an extracted event object
function applyEventTimezone(event: any, calendarTimezone?: string): void {
  if (event.start_time) {
    event.start_time = applyTimezoneOffset(
      event.start_time,
      event.timezone,
      calendarTimezone,
    );
  }
  if (event.end_time) {
    event.end_time = applyTimezoneOffset(
      event.end_time,
      event.timezone,
      calendarTimezone,
    );
  }
}

function parseEventJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch (e) {
    // Try to extract JSON from the response if it has extra text
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      return JSON.parse(jsonMatch[0]);
    }
    throw new Error("Failed to parse event JSON from response");
  }
}

async function callClaude(content: any[]): Promise<any> {
  const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!anthropicKey) {
    throw new Error("ANTHROPIC_API_KEY not configured");
  }

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": anthropicKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-sonnet-5",
      max_tokens: 1024,
      // Sonnet 5 runs adaptive thinking by default when `thinking` is omitted;
      // on this small extraction task the thinking spend can consume the whole
      // max_tokens budget, returning a response with no text block at all.
      thinking: { type: "disabled" },
      messages: [{ role: "user", content }],
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error("Anthropic API error:", errorText);
    throw new Error(`Anthropic API error: ${response.status}`);
  }

  const result = await response.json();
  const textContent = result.content?.find((c: any) => c.type === "text");
  if (!textContent?.text) {
    throw new Error("No text response from Claude");
  }

  return parseEventJson(textContent.text);
}

async function extractEventFromImage(imageBytes: Uint8Array, mediaType: string, defaultTimezone?: string): Promise<any> {
  console.log(`Processing image: ${mediaType}, ${imageBytes.length} bytes`);

  // Convert bytes to base64 (chunked to avoid stack overflow on large images)
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < imageBytes.length; i += chunkSize) {
    const chunk = imageBytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  const base64 = btoa(binary);

  return callClaude([
    {
      type: "image",
      source: { type: "base64", media_type: mediaType, data: base64 },
    },
    { type: "text", text: buildImageExtractionPrompt(new Date(), defaultTimezone) },
  ]);
}

async function transcribeAudio(audioBytes: Uint8Array<ArrayBuffer>, mediaType: string): Promise<string> {
  const openaiKey = Deno.env.get("OPENAI_API_KEY");
  if (!openaiKey) {
    throw new Error("OPENAI_API_KEY not configured");
  }

  // Map MIME type to file extension for Whisper
  const extMap: Record<string, string> = {
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/mp4": "mp4",
    "audio/m4a": "m4a",
    "audio/x-m4a": "m4a",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/flac": "flac",
  };
  const ext = extMap[mediaType] || "mp3";

  const formData = new FormData();
  formData.append("file", new File([audioBytes], `audio.${ext}`, { type: mediaType }));
  formData.append("model", "whisper-1");

  const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { "Authorization": `Bearer ${openaiKey}` },
    body: formData,
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error("Whisper API error:", errorText);
    throw new Error(`Whisper API error: ${response.status}`);
  }

  const result = await response.json();
  if (!result.text) {
    throw new Error("No transcript returned from Whisper");
  }

  console.log("Transcript:", result.text.substring(0, 200));
  return result.text;
}

async function extractEventFromAudio(audioBytes: Uint8Array<ArrayBuffer>, mediaType: string, defaultTimezone?: string): Promise<{ event: any; transcript: string }> {
  const transcript = await transcribeAudio(audioBytes, mediaType);

  const event = await callClaude([
    {
      type: "text",
      text: `${buildAudioExtractionPrompt(new Date(), defaultTimezone)}\n\nTranscript:\n${transcript}`,
    },
  ]);

  return { event, transcript };
}

async function commitEvent(
  supabase: any,
  event: any,
  userId: string,
  transcript?: string
): Promise<{ event_id: number }> {
  // Validate start_time is a proper datetime (not just a time fragment like "T00:00:00")
  if (!/^\d{4}-\d{2}-\d{2}/.test(event.start_time)) {
    throw new Error(`Invalid start_time: "${event.start_time}" — must start with a date (YYYY-MM-DD)`);
  }

  // Apply timezone offset so Postgres interprets the time correctly
  applyEventTimezone(event);

  // Generate unique source_uid
  const sourceUid = `poster_capture:${userId}:${crypto.randomUUID()}`;

  // Insert into events table
  const { data: eventData, error: eventError } = await supabase
    .from("events")
    .insert({
      title: event.title,
      start_time: event.start_time,
      end_time: event.end_time || null,
      location: event.location || null,
      description: event.description || null,
      url: event.url || null,
      city: event.city || null,
      source: "poster_capture",
      source_uid: sourceUid,
      transcript: transcript || null,
    })
    .select("id")
    .single();

  if (eventError) {
    console.error("Error inserting event:", eventError);
    throw new Error(`Failed to insert event: ${eventError.message}`);
  }

  // Insert into picks table
  const { error: pickError } = await supabase.from("picks").insert({
    user_id: userId,
    event_id: eventData.id,
  });

  if (pickError) {
    console.error("Error inserting pick:", pickError);
    throw new Error(`Failed to insert pick: ${pickError.message}`);
  }

  return { event_id: eventData.id };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// Seconds until the quota resets: the next UTC midnight.
function secondsUntilUtcMidnight(): number {
  const now = new Date();
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  );
  return Math.max(1, Math.ceil((nextMidnight - now.getTime()) / 1000));
}

async function authenticatedUser(
  req: Request,
): Promise<Response | { id: string; displayName: string }> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return jsonResponse({ error: "Missing authorization" }, 401);
  }

  const supabaseAuth = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
  );
  const { data, error } = await supabaseAuth.auth.getUser(
    authHeader.slice("Bearer ".length),
  );
  if (error || !data?.user) {
    return jsonResponse({ error: "Invalid authorization" }, 401);
  }

  return {
    id: data.user.id,
    displayName: data.user.user_metadata?.user_name || data.user.email || "unknown",
  };
}

export async function handler(req: Request): Promise<Response> {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const user = await authenticatedUser(req);
    if (user instanceof Response) return user;

    const contentLengthHeader = req.headers.get("content-length");
    const contentLength = contentLengthHeader === null
      ? null
      : Number(contentLengthHeader);
    if (contentLength !== null && contentLength > MAX_REQUEST_BYTES) {
      return jsonResponse({ error: "Upload too large (max 10 MiB)" }, 413);
    }

    const contentType = req.headers.get("content-type") || "";
    console.log("Content-Type:", contentType);

    // Handle multipart/form-data (from Actions.upload)
    if (contentType.includes("multipart/form-data")) {
      // formData() buffers the body, so refuse a chunked upload that declares
      // no length before parsing it.
      if (contentLength === null || !Number.isFinite(contentLength)) {
        return jsonResponse({ error: "Content-Length header required" }, 411);
      }
      const formData = await req.formData();
      const mode = formData.get("mode") as string;
      const defaultTimezone = formData.get("timezone") as string | null;

      // Find the file - Actions.upload uses the filename as the field name
      const file = Array.from(formData.values()).find(
        (value): value is File => value instanceof File,
      );
      console.log("Mode:", mode, "File:", file?.name, "File type:", file?.type);

      if (mode === "extract") {
        if (!file) {
          return new Response(JSON.stringify({ error: "Missing file" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        if (file.size > MAX_UPLOAD_BYTES) {
          return jsonResponse({ error: "Upload too large (max 10 MiB)" }, 413);
        }

        // Consume the per-user daily quota before any Anthropic or Whisper
        // call. Fail closed: a quota store outage must not become free spend.
        const supabase = createClient(
          Deno.env.get("SUPABASE_URL")!,
          Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
        );
        const { data: allowed, error: quotaError } = await supabase.rpc(
          "consume_capture_quota",
          { p_user_id: user.id },
        );
        if (quotaError) {
          console.error("Capture quota check failed:", quotaError);
          return jsonResponse({
            error: "Capture is temporarily unavailable. Please try again later.",
          }, 503);
        }
        if (allowed !== true) {
          return new Response(
            JSON.stringify({
              error:
                "Daily capture limit reached. Please try again after midnight UTC.",
            }),
            {
              status: 429,
              headers: {
                ...corsHeaders,
                "Content-Type": "application/json",
                "Retry-After": String(secondsUntilUtcMidnight()),
              },
            },
          );
        }

        const fileBytes = new Uint8Array(await file.arrayBuffer());
        const mediaType = file.type || "image/jpeg";
        const isAudio = mediaType.startsWith("audio/");

        console.log(`Extracting event from ${isAudio ? "audio" : "image"}, mediaType: ${mediaType}, size: ${fileBytes.length}`);

        if (isAudio) {
          const { event: extractedEvent, transcript } = await extractEventFromAudio(fileBytes, mediaType, defaultTimezone || undefined);
          normalizeExtractedEvent(extractedEvent);
          applyEventTimezone(extractedEvent, defaultTimezone || undefined);
          return new Response(JSON.stringify({ event: extractedEvent, transcript }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } else {
          const extractedEvent = await extractEventFromImage(fileBytes, mediaType, defaultTimezone || undefined);
          normalizeExtractedEvent(extractedEvent);
          applyEventTimezone(extractedEvent, defaultTimezone || undefined);
          return new Response(JSON.stringify({ event: extractedEvent }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }
    }

    // Handle application/json (commit mode)
    if (contentType.includes("application/json")) {
      const body = await req.json();
      const { mode, event, transcript } = body;

      if (mode === "commit") {
        // Commit mode: save event and create pick
        if (!event) {
          return new Response(JSON.stringify({ error: "Missing event parameter" }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        if (!event.title || !event.start_time) {
          return new Response(
            JSON.stringify({ error: "Event must have title and start_time" }),
            {
              status: 400,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            }
          );
        }

        // Create Supabase client with service role for database writes
        const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
        const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
        const supabase = createClient(supabaseUrl, supabaseServiceKey);

        // Append transcript to description if present
        if (transcript) {
          event.description =
            (event.description || "") +
            `\n\nTranscribed audio from ${user.displayName}:\n${transcript}`;
        }

        const result = await commitEvent(supabase, event, user.id, transcript);

        return new Response(JSON.stringify({ success: true, ...result }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    return new Response(
      JSON.stringify({ error: "Invalid request format or mode" }),
      {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    console.error("Error:", error);
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : "Internal server error",
      }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
}

if (import.meta.main) Deno.serve(handler);
