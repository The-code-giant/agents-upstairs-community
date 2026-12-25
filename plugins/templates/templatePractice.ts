// Browser-local examples only. These switches are never service permissions.
export const teams = {
  Store: ["Catalog editor", "Stock controller"],
  Marketing: ["Writer", "Publisher"],
  Solo: ["Chief of staff", "Researcher", "Assistant"],
} as const;
export type Template = keyof typeof teams;
type Role = (typeof teams)[Template][number];
export const channels = ["Newsletter", "Website"] as const;
type Channel = (typeof channels)[number];
export type Practice = {
  roles: Role[];
  exception: boolean;
  counted: boolean;
  stock: number;
  channel: Channel;
  copy: string;
  grant?: Channel;
  queue?: { channel: Channel; copy: string };
  published?: { channel: Channel; copy: string };
  sharing: boolean;
};
export const initial: Practice = {
  roles: Object.values(teams).flat(),
  exception: true,
  counted: false,
  stock: 8,
  channel: "Newsletter",
  copy: "New arrivals this week",
  sharing: false,
};
type Step =
  | { kind: "role"; role: Role }
  | {
      kind:
        | "resolve"
        | "count"
        | "apply"
        | "grant"
        | "queue"
        | "publish"
        | "share"
        | "reset";
    }
  | { kind: "edit"; copy: string; channel: Channel };
export function totals(s: Practice) {
  if (!s.sharing) return undefined;
  return Object.keys(teams).map((key) => {
    const template = key as Template;
    return {
      template,
      count: teams[template].filter((role) => s.roles.includes(role)).length,
    };
  });
}
export function practiceStep(s: Practice, a: Step): Practice {
  const has = (role: Role) => s.roles.includes(role);
  switch (a.kind) {
    case "reset":
      return initial;
    case "role": {
      const roles = has(a.role)
        ? s.roles.filter((r) => r !== a.role)
        : [...s.roles, a.role];
      // Clear pending evidence and grants when its responsible role changes.
      if (a.role === "Catalog editor" || a.role === "Stock controller")
        return { ...s, roles, counted: false };
      if (a.role === "Publisher" || a.role === "Writer")
        return { ...s, roles, queue: undefined, grant: undefined };
      return { ...s, roles };
    }
    case "resolve":
      return s.exception && has("Catalog editor")
        ? { ...s, exception: false }
        : s;
    case "count":
      return has("Stock controller") && !s.exception && s.stock === 8
        ? { ...s, counted: true }
        : s;
    case "apply":
      return has("Stock controller") &&
        s.counted &&
        !s.exception &&
        s.stock === 8
        ? { ...s, stock: 12, counted: false }
        : s;
    case "edit":
      return channels.includes(a.channel) && a.copy.length <= 120
        ? {
            ...s,
            copy: a.copy,
            channel: a.channel,
            queue: undefined,
            grant: s.channel === a.channel ? s.grant : undefined,
          }
        : s;
    case "grant":
      return has("Publisher")
        ? {
            ...s,
            grant: s.grant === s.channel ? undefined : s.channel,
            queue: undefined,
          }
        : s;
    case "queue":
      return has("Writer") && s.copy.trim() && s.grant === s.channel && !s.queue
        ? { ...s, queue: { channel: s.channel, copy: s.copy } }
        : s;
    case "publish":
      return has("Publisher") &&
        s.grant === s.channel &&
        s.queue?.channel === s.channel &&
        s.queue.copy === s.copy
        ? { ...s, published: s.queue, queue: undefined, grant: undefined }
        : s;
    case "share":
      return { ...s, sharing: !s.sharing };
  }
}
