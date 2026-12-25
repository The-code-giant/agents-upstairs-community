export function goalDue(
  g: { status: string; review: string; missing: boolean },
  today: string,
) {
  return g.status === "Active" && (g.review <= today || g.missing);
}
export function missedHeartbeat(h?: { review?: unknown }) {
  return !!h?.review;
}
