import { captureVisibleToUser } from "./capture_visibility.ts";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const USER = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";

Deno.test("ordinary events are visible to any picker", () => {
  assert(captureVisibleToUser({ source: "Test Feed", source_uid: "x" }, USER), "ordinary");
  assert(captureVisibleToUser({ source: null, source_uid: null }, USER), "null source");
});

Deno.test("a capture is visible only to its owner", () => {
  const owned = {
    source: "poster_capture",
    source_uid: `poster_capture:${USER}:abc`,
  };
  const other = {
    source: "poster_capture",
    source_uid: `poster_capture:${OTHER}:abc`,
  };
  assert(captureVisibleToUser(owned, USER), "owner sees own capture");
  assert(!captureVisibleToUser(other, USER), "owner does not see another capture");
});

Deno.test("a malformed capture key fails closed", () => {
  assert(!captureVisibleToUser({ source: "poster_capture", source_uid: null }, USER), "null key");
  assert(
    !captureVisibleToUser({ source: "poster_capture", source_uid: "poster_capture:abc" }, USER),
    "malformed key",
  );
});
