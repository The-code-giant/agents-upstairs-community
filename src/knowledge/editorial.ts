import type { DirectoryEntry } from "../../server/extensions/directory";
import type { RepositoryPin } from "../../server/extensions/repository";

export const picks: DirectoryEntry[] = [
  {
    name: "Apply brand guidelines",
    slug: "brand-guidelines",
    source: "anthropics/skills",
  },
  {
    name: "Plan internal communications",
    slug: "internal-comms",
    source: "anthropics/skills",
  },
  {
    name: "Explore a design theme",
    slug: "theme-factory",
    source: "anthropics/skills",
  },
];

// Original Agents Upstairs writing prompts. No upstream files are embedded or executed.
const starters = new Map([
  [
    "skills/brand-guidelines/SKILL.md",
    "List the brand rules supplied in the brief. Check headings, colors, imagery and tone against them. Give an example and a correction for each mismatch. Flag missing guidance instead of inventing official colors or logos.",
  ],
  [
    "skills/internal-comms/SKILL.md",
    "Identify the audience, decision, impact and deadline from the notes. Draft a headline, a one-paragraph update and a next action with an owner. Mark unknown details and leave the message for review.",
  ],
  [
    "skills/theme-factory/SKILL.md",
    "Propose two visual directions for the intended audience. Describe each palette, type scale and example layout. Flag untested contrast as unverified. Explain the tradeoffs and recommend one direction.",
  ],
]);

export function editorialStarter(
  source: Pick<RepositoryPin, "repository" | "path" | "commit">,
) {
  if (
    source.repository !== "anthropics/skills" ||
    source.commit !== "c82f95bc9d46711013adb11f692bcd915f559ce0"
  )
    return;
  return starters.get(source.path);
}
