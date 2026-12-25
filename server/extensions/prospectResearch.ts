import { resolveMx } from "node:dns/promises";
import { exactPage, fetchPage, pageText } from "../research/publicPage.ts";
import { createHash } from "node:crypto";

export type ProspectObservation = {
  url: string;
  domain: string;
  checked: number;
  emails: string[];
  mx: boolean | null;
  status: "read" | "unavailable";
  digest?: string;
  partnershipInquiry?: boolean;
};

export function publishedInboxes(lines: string[], domain: string) {
  const roles =
    /^(?:info|hello|contact|sales|business|partners|partnerships|inquiries|enquiries|general|newbusiness|team)$/i;
  const found = new Set<string>();
  for (const line of lines) {
    for (const [email] of line.matchAll(
      /(?<![\w.+%-])[a-z0-9._%+-]+@[a-z0-9.-]+[a-z0-9](?![\w@-])/gi,
    )) {
      const [role, host] = email.toLowerCase().split("@");
      if (host === domain && roles.test(role)) found.add(role + "@" + host);
      if (found.size === 5) return [...found];
    }
  }
  return [...found];
}

function partnershipInvitation(lines: string[], domain: string): boolean {
  const heading = /^technology\s+partnerships?$/i;
  const negative =
    /\b(?:no|not|never|don.t|without|stop|prohibit|unsolicited|closed|unavailable)\b/i;
  const invitation =
    /^(?:send us a message or )?e-?mail (?:us|our team) (?:at|via)\s*:?\s*(\S+)$/i;
  const roles = publishedInboxes(lines, domain).filter((email) =>
    /^partnerships?@|^partners@/i.test(email),
  );
  if (
    roles.length !== 1 ||
    lines.some((x) =>
      /\b(?:no solicitations?|no unsolicited|do not (?:email|contact)|not accepting)\b/i.test(
        x,
      ),
    )
  )
    return false;
  for (let i = 0; i < lines.length; i++) {
    const match =
      invitation.exec(lines[i]) ??
      invitation.exec(lines[i] + " " + (lines[i + 1] ?? ""));
    if (!match || match[1].toLowerCase() !== roles[0]) continue;
    let start = i - 1;
    while (start >= 0 && i - start <= 32 && !heading.test(lines[start]))
      start--;
    if (start < 0 || i - start > 32) continue;
    const section = lines.slice(start, i + 2);
    if (
      section.some(
        (x) =>
          negative.test(x) ||
          /^(?:support|jobs|careers|press|media|general inquiries|customer service)$/i.test(
            x,
          ),
      )
    )
      continue;
    if (
      i - start <= 5 ||
      (section.some((x) =>
        /\b(?:technology partner|integrate|integration)\b/i.test(x),
      ) &&
        section
          .slice(-7)
          .some((x) =>
            /\b(?:get involved|become a partner|apply now)\b/i.test(x),
          ))
    )
      return true;
  }
  return false;
}

export async function inspectProspect(
  url: string,
  check: () => void,
  read = fetchPage,
  mail: (name: string) => Promise<{ exchange: string }[]> = resolveMx,
): Promise<ProspectObservation> {
  const domain = exactPage(url).hostname.replace(/^www\./, "");
  const signal = AbortSignal.timeout(10000);
  const abort = new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(Error("Timed out")), {
      once: true,
    }),
  );
  check();
  let bytes: Buffer, lines: string[];
  try {
    bytes = await Promise.race([read(url, signal, check, true), abort]);
    lines = pageText(bytes, true);
    if (!lines.length) throw Error();
  } catch {
    check();
    return {
      url,
      domain,
      checked: Date.now(),
      status: "unavailable",
      emails: [],
      mx: null,
    };
  }
  check();
  const emails = publishedInboxes(lines, domain);
  let mx: boolean | null = null;
  if (emails.length && !signal.aborted) {
    try {
      const rows = await Promise.race([mail(domain), abort]);
      mx =
        rows.length > 0 &&
        rows.every((r) => Boolean(r.exchange) && r.exchange !== ".");
    } catch {
      /* Unknown is distinct from an explicit null MX. */
    }
  }
  check();
  return {
    url,
    domain,
    checked: Date.now(),
    emails,
    mx,
    status: "read",
    partnershipInquiry: partnershipInvitation(lines, domain),
    digest: createHash("sha256").update(bytes).digest("hex"),
  };
}
