import { reportingPaths } from "../team/reportingPaths";
import type { Seat } from "../../server/team/organization";

type Member = {
  id: string;
  name: string;
  role: string;
  availability: { held: boolean };
};
export function assignmentCapacity(
  seats: Seat[],
  people: Member[],
  employee: string,
  {
    readers = 0,
    followUp = false,
    planFirst = false,
    privateFile = false,
  } = {},
) {
  if (privateFile) return;
  const manager = people.find((person) => person.role === "Manager");
  if (!manager) return;
  const { paths, issue } = reportingPaths(seats, manager.name);
  if (issue) return;
  const available = new Set(
    people.filter((p) => !p.availability.held).map((p) => p.name.trim()),
  );
  const candidates = people
    .filter((p) => p.role === "Researcher" && available.has(p.name.trim()))
    .map((p) => ({ id: p.id, chain: paths.get(p.name.trim()) ?? [] }))
    .filter(
      (p) => p.chain.length && p.chain.every((name) => available.has(name)),
    );
  const first = candidates.filter((p) => !employee || employee === p.id);
  if (!first.length) return;
  const reviews = Math.max(...first.map((p) => p.chain.length));
  const planning = employee ? 0 : planFirst ? 1 : reviews;
  const firstPass = planning + readers + 1 + reviews;
  const question = employee && !followUp ? 0 : 2;
  const next = followUp ? candidates.filter((p) => p.id !== employee) : [];
  if (followUp && (!next.length || candidates.length < 2)) return;
  const nextReviews = next.length
    ? Math.max(...next.map((p) => p.chain.length))
    : 0;
  const secondPass = nextReviews ? 1 + nextReviews : 0;
  const correction = 1 + Math.max(reviews, nextReviews);
  const total = firstPass + secondPass + question + correction;
  return {
    readers,
    firstPass,
    question,
    correction,
    secondPass,
    reviews,
    planning,
    total,
    cap: Math.min(20, total),
  };
}
