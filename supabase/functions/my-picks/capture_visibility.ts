// Capture visibility for the my-picks feed. The feed reads with the service
// role, bypassing the events RLS policy, so a Pick whose event is another
// user's capture must be filtered here (ADR 0026).
export type PickedEvent = {
  source?: string | null;
  source_uid?: string | null;
};

export function captureVisibleToUser(
  event: PickedEvent | null | undefined,
  userId: string,
): boolean {
  if (!event || event.source !== "poster_capture") return true;
  return (
    typeof event.source_uid === "string" &&
    event.source_uid.startsWith(`poster_capture:${userId}:`)
  );
}
