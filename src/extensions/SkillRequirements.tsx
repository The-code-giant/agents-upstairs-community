import type { SkillDetails } from "../../server/extensions/skillFile";

export function SkillRequirements({ info }: { info: SkillDetails }) {
  return (
    <div className="skillRequirements">
      <strong>Before you approve</strong>
      <p>{info.description}</p>
      <dl>
        <dt>License</dt>
        <dd>{info.license ?? "Not specified"}</dd>
        <dt>Requires</dt>
        <dd>{info.compatibility ?? "No requirements listed"}</dd>
        <dt>Requested tools</dt>
        <dd>{info.tools ?? "None listed"}</dd>
      </dl>
      <small>
        Only the checklist text is available to the employee. No tools or file
        access are granted.
      </small>
      {info.metadata.length > 0 && (
        <details>
          <summary>Publisher details</summary>
          <dl>
            {info.metadata.map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}

export function resourceLabel(path: string, skill: string) {
  if (path === skill) return "Instructions";
  const relative = path.slice(skill.lastIndexOf("/") + 1).toLowerCase();
  if (
    relative.startsWith("scripts/") ||
    /\.(sh|py|js|mjs|cjs|ts|rb|pl|exe|ps1|cmd|bat|tsx|jsx|command|wasm|php|zsh|bash)$/.test(
      relative,
    )
  )
    return "Script · disabled";
  if (relative.startsWith("references/")) return "Reference";
  if (relative.startsWith("assets/")) return "Asset";
  return "Other file";
}
