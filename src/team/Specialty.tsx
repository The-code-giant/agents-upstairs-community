import { presets } from "./specialties";
export function Specialty({
  label,
  value,
  change,
}: {
  label: string;
  value: string;
  change: (v: string) => void;
}) {
  const custom = !Object.hasOwn(presets, value) || value === "Management";
  return (
    <div style={{ minWidth: 0, flex: "1 0 45%" }}>
      <select
        aria-label={label}
        value={custom ? "" : value}
        onChange={(e) => change(e.target.value)}
      >
        {Object.keys(presets)
          .filter((x) => x !== "Management")
          .map((x) => (
            <option key={x}>{x}</option>
          ))}
        <option value="">Custom…</option>
      </select>
      {custom && (
        <input
          aria-label={label + " custom name"}
          placeholder="Custom specialty"
          required
          minLength={2}
          maxLength={42}
          value={value}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </div>
  );
}
