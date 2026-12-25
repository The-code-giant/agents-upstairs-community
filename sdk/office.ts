// Fixed room IDs are behavior contracts. Art can never supply routes or permissions.
export const rooms = [
  ["Manager’s Office", 16, 10, 16, 34, "Chat with manager", 9],
  ["Meeting Room", 41, 10, 41, 31, "Review missions", 9],
  ["Library", 65, 10, 65, 31, "Search company memory", 2],
  ["Archive", 87, 10, 88, 34, "View work receipts", 4],
  ["Recruitment", 11, 40, 12, 67, "Hire or manage teammates", 3],
  ["Main Office", 50, 35, 50, 66, "Open assignments", 4],
  ["Operations", 90, 40, 90, 67, "Monitor progress", 8],
  ["Coffee Lounge", 17, 74, 18, 99, "View team", 3],
  ["Innovation Lab", 50, 74, 50, 99, "Run a simulation", 0],
  ["Workshop", 84, 74, 84, 99, "Manage extensions", 5],
] as const;
export type Spot = { x: number; y: number };
export const zones = [
  [1, 1, 26, 30],
  [28, 1, 23, 30],
  [52, 1, 21, 30],
  [74, 1, 25, 30],
  [1, 37, 20, 26],
  [25, 36, 49, 24],
  [79, 37, 20, 26],
  [1, 73, 30, 26],
  [34, 73, 31, 26],
  [70, 73, 29, 26],
];
export const aisles = {
  upper: 34,
  lower: 68.5,
  left: 22.8,
  right: 77.8,
  lounge: 32.4,
  workshop: 68,
};
export function station(room: Room, i: number, residents: number): Spot {
  const { upper, lower, lounge, workshop } = aisles;
  if (room === 7 || room === 9) {
    if (i < 3) return { x: room === 7 ? lounge : workshop, y: 96 - i * 9 };
    return {
      x: (room === 7 ? 18 : 83) + (((i - 3) % 3) - 1) * 6,
      y: lower + 2,
    };
  }
  const center = [14, 40, 64, 87, 12, 50, 89, 0, 49, 0][room];
  const offset =
    room === 5
      ? (i - (Math.min(4, residents) - 1) / 2) * (residents === 2 ? 14 : 9)
      : [0, -6, 6, -9, 9][i % 5];
  return {
    x: Math.max(4, Math.min(96, center + offset)),
    y: room < 4 ? upper : room === 8 ? 72 : lower + (i % 2 ? 1 : -1),
  };
}
const dist = (a: Spot, b: Spot) => Math.hypot(b.x - a.x, (b.y - a.y) / 1.5);
// Project both endpoints onto the parquet aisles. Intermediate positions
// during a reassignment can also be partway down a connecting passage.
export function route(start: Spot, end: Spot) {
  const { upper, lower, left, right } = aisles;
  if (dist(start, end) < 0.02) return [end];
  const middle = (p: Spot) => p.y > upper + 2 && p.y < lower - 2;
  const lane = (x: number) => (x < 50 ? left : right);
  const row = (p: Spot, other: Spot) =>
    middle(p) ? (other.y < 51 ? upper : lower) : p.y < 51 ? upper : lower;
  const a = row(start, end),
    b = row(end, start);
  const path: Spot[] = [start];
  const add = (x: number, y: number) => {
    if (dist(path.at(-1)!, { x, y }) > 0.01) path.push({ x, y });
  };
  if (!(
    Math.abs(start.x - end.x) < 0.1 &&
    ((start.y > lower - 2 && end.y > lower - 2) ||
      Math.abs(start.x - lane(start.x)) < 1)
  )) {
    if (Math.abs(start.y - a) > 2) add(start.x, a);
    if (a !== b) {
      const via = [left, right].sort(
        (x, y) =>
          Math.abs(start.x - x) +
          Math.abs(end.x - x) -
          Math.abs(start.x - y) -
          Math.abs(end.x - y),
      )[0];
      add(via, a);
      add(via, b);
    }
    if (Math.abs(end.y - b) > 2) add(end.x, b);
  }
  add(end.x, end.y);
  const curve = [start];
  const toward = (a: Spot, b: Spot, t: number) => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  });
  for (let i = 1; i < path.length - 1; i++) {
    const p = path[i],
      before = path[i - 1],
      after = path[i + 1];
    const radius = Math.min(
      1.65,
      dist(p, before) * 0.42,
      dist(p, after) * 0.42,
    );
    const u = toward(p, before, radius / dist(p, before)),
      v = toward(p, after, radius / dist(p, after));
    for (let j = 0; j <= 8; j++) {
      const t = j / 8;
      const q = toward(toward(u, p, t), toward(p, v, t), t);
      if (dist(curve.at(-1)!, q) > 0.001) curve.push(q);
    }
  }
  curve.push(end);
  return curve;
}
export const layout = {
  version: 2,
  aisles,
  zones,
  width: 1536,
  height: 1024,
  rooms: rooms.map(([name, x, y], index) => ({
    name,
    label: [x, y],
    feet: Object.values(station(index as Room, 0, 1)),
  })),
};
export type Room = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
export const home: Room[] = [5, 5, 5, 5, 2, 6, 7, 9, 3, 8, 1, 4];
export function destination(text: string): Room {
  if (/research|source|evidence|reference|knowledge|library/i.test(text))
    return 2;
  if (/hire|recruit|candidate/i.test(text)) return 4;
  if (/integration|plugin|connector|extension/i.test(text)) return 9;
  if (/test|experiment|prototype|improv/i.test(text)) return 8;
  if (/report|monitor|metric|analys/i.test(text)) return 6;
  if (/plan|handoff|review|meeting/i.test(text)) return 1;
  return 5;
}
