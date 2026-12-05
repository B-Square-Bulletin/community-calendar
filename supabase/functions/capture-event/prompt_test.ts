// Tests for the capture prompt's calendar date. Run with:
//   deno test --no-check --allow-env supabase/functions/capture-event/prompt_test.ts
//
// WHY: a 02:00 UTC capture is still the previous evening in Bloomington. The
// prompt must name the calendar's local date, or "tonight" schedules tomorrow.
import {
  buildAudioExtractionPrompt,
  buildImageExtractionPrompt,
} from "./index.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

// 2026-12-04 02:00 UTC is 2026-12-03 21:00 in Bloomington (EST, UTC-5).
const EVENING_CAPTURE = new Date("2026-12-04T02:00:00Z");
const BLOOMINGTON = "America/Indiana/Indianapolis";

Deno.test("the image prompt uses the calendar timezone's date", () => {
  const prompt = buildImageExtractionPrompt(EVENING_CAPTURE, BLOOMINGTON);

  assert(
    prompt.includes("Thursday, 2026-12-03"),
    `expected Thursday 2026-12-03 as today, got:\n${prompt}`,
  );
  assert(
    prompt.includes("Thursday = 2026-12-03"),
    `expected the 7-day map to start on Thursday 2026-12-03, got:\n${prompt}`,
  );
  assert(
    prompt.includes("Wednesday = 2026-12-09"),
    `expected the 7-day map to run through Wednesday 2026-12-09, got:\n${prompt}`,
  );
});

Deno.test("the audio prompt uses the same date rule as the image prompt", () => {
  const prompt = buildAudioExtractionPrompt(EVENING_CAPTURE, BLOOMINGTON);

  assert(
    prompt.includes("Thursday, 2026-12-03"),
    `expected Thursday 2026-12-03 as today, got:\n${prompt}`,
  );
  assert(
    prompt.includes("Thursday = 2026-12-03"),
    `expected the 7-day map to start on Thursday 2026-12-03, got:\n${prompt}`,
  );
});

Deno.test("without a calendar timezone the prompt uses UTC", () => {
  const prompt = buildImageExtractionPrompt(EVENING_CAPTURE);

  assert(
    prompt.includes("Friday, 2026-12-04"),
    `expected Friday 2026-12-04 as today, got:\n${prompt}`,
  );
  assert(
    prompt.includes("Friday = 2026-12-04"),
    `expected the 7-day map to start on Friday 2026-12-04, got:\n${prompt}`,
  );
});

Deno.test("an unusable calendar timezone falls back to UTC", () => {
  const prompt = buildImageExtractionPrompt(EVENING_CAPTURE, "Not/AZone");

  assert(
    prompt.includes("Friday, 2026-12-04"),
    `expected UTC fallback for an invalid zone, got:\n${prompt}`,
  );
  assert(
    !prompt.includes("Not/AZone"),
    `the prompt must not name a zone the date math rejected, got:\n${prompt}`,
  );
});
