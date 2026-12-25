import { presence, type View, type Presence } from "./presence.ts";
import { home, station } from "../../sdk/office.ts";
export type Pose =
  "stand" | "talk" | "listen" | "work" | "nap" | "lunch" | "wait" | "review";
export type Scene = Presence & {
  pose: Pose;
  action: string;
  face: number;
  x: number;
  y: number;
  ambient: boolean;
  peer?: string;
};
function assign(place: Presence): Pose {
  if (place.status === "Awaiting review") return "review";
  if (
    place.status === "Queued" ||
    place.status === "Handed off" ||
    place.status === "Office paused"
  )
    return "stand";
  if (place.busy) return "work";
  return place.status === "Available" ? "stand" : "wait";
}
// Beat is local presentation time. A new job always wins on the next snapshot.
export function scenes(
  v: View,
  beat: number,
  walking: ReadonlySet<string> = new Set(),
): Scene[] {
  const cast = v.roster.map((p, i) => {
    const place = presence(v, p.id, i),
      pose = assign(place);
    return {
      ...place,
      pose,
      action:
        pose === "work"
          ? p.role === "Manager"
            ? "Coordinating"
            : "Working"
          : place.status,
      face: 1,
      x: 0,
      y: 0,
      ambient: false,
    } as Scene;
  });
  const available = cast
    .map((a, i) => (a.status === "Available" ? i : -1))
    .filter((i) => i >= 0);
  const phase = Math.floor(beat / 6);

  if (!v.paused && available.length) {
    const index = available[(phase + 2) % available.length];
    const a = cast[index];
    if (available.length > 2 || phase % 3 !== 0) {
      a.room = 7;
      a.ambient = true;
      a.pose = phase % 2 === 0 ? "lunch" : "nap";
      a.action = a.pose === "nap" ? "Napping" : "Eating";
    }
  }
  for (const [i, a] of cast.entries()) {
    if (!a.recipient) continue;
    const j = v.roster.findIndex((p) => p.id === a.recipientId);
    if (j >= 0 && cast[j].busy && cast[j].senderId === v.roster[i].id)
      a.room = cast[j].room;
  }
  for (const [i, a] of cast.entries()) {
    const residents = cast.map((_, j) => j).filter((j) => home[j] === a.room);
    const visitors = cast
      .map((_, j) => j)
      .filter((j) => home[j] !== a.room && cast[j].room === a.room);
    Object.assign(
      a,
      station(a.room, [...residents, ...visitors].indexOf(i), residents.length),
    );
    a.face = a.room === 7 ? -1 : a.room === 9 ? 1 : a.x > 50 ? -1 : 1;
  }
  // Keep the space between handoff partners clear.
  for (const a of cast) {
    if (!a.recipientId) continue;
    const b = cast.find(
      (p, k) => v.roster[k].id === a.recipientId && p.room === a.room,
    );
    if (!b) continue;
    const between = cast.find(
      (p) => p.room === a.room && !p.busy && (p.x - a.x) * (p.x - b.x) < 0,
    );
    if (between) {
      [between.x, a.x] = [a.x, between.x];
      [between.y, a.y] = [a.y, between.y];
    }
  }
  // Conversation is only visual. Never post chat, create a mission or invoke a model.
  function converse(i: number, j: number, ambient: boolean) {
    if (walking.has(v.roster[i].id) || walking.has(v.roster[j].id)) return;
    if (
      Math.abs(cast[i].y - cast[j].y) > 5 ||
      Math.abs(cast[i].x - cast[j].x) < 3
    )
      return;
    for (const [k, other] of [
      [i, j],
      [j, i],
    ]) {
      const a = cast[k],
        speaker = beat % 2 === (k === i ? 0 : 1);
      a.face = a.x < cast[other].x ? 1 : -1;
      a.pose = speaker ? "talk" : "listen";
      a.peer = v.roster[other].name;
      a.action = (speaker ? "Talking to " : "Listening to ") + a.peer;
      a.ambient = ambient;
    }
  }
  for (const i of available) {
    const a = cast[i];
    if (a.pose !== "stand") continue;
    const j = available.find(
      (j) =>
        j > i &&
        cast[j].pose === "stand" &&
        cast[j].room === a.room &&
        Math.abs(cast[j].x - a.x) <= 10,
    );
    if (j !== undefined && beat % 6 < 4) converse(i, j, true);
  }
  for (const [i, a] of cast.entries()) {
    if (!a.recipient) continue;
    const j = v.roster.findIndex((p) => p.id === a.recipientId);
    if (j < 0 || cast[j].senderId !== v.roster[i].id) continue;
    if (
      cast[j].room === a.room &&
      Math.abs(cast[j].x - a.x) <= 14 &&
      beat % 6 < 2
    )
      converse(i, j, false);
  }
  return cast;
}
