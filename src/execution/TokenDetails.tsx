import type { Usage } from "../../server/runtime/cli";
export function TokenDetails({ usage }: { usage?: Usage }) {
  if (!usage) return null;
  return (
    <small>
      Input {usage.input.toLocaleString()}{" "}
      {usage.cachedInput !== undefined
        ? "(including " + usage.cachedInput.toLocaleString() + " cached)"
        : "(cache unknown)"}{" "}
      · Output {usage.output.toLocaleString()}{" "}
      {usage.cacheRead + usage.cacheCreation > 0 &&
        " · Additional cache " +
          (usage.cacheRead + usage.cacheCreation).toLocaleString()}
    </small>
  );
}
