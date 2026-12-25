import { dutyQuery } from "../operations/dutyLookup.ts";
import { researchLink } from "../research/researchLink.ts";
import { workQuery } from "../projects/workLookup.ts";
import {
  inquiryDuty,
  bareGreeting,
  rosterLookup,
  weeklyReview,
} from "../team/specialties.ts";

export function hiringApprovalMessage(text: string) {
  return /^(?:i\s+)?(?:approve|approved|apporve)\s+(?:(?:your|the|initial)\s+)?(?:hiring|hire|hires|hiring plan)[.!\s]*$/i.test(
    text.trim(),
  );
}

export function chatIntent(
  text: string,
  manager: boolean,
  urls: string[] = [],
) {
  const duty = dutyQuery(text);
  const status = workQuery(text, manager);
  const lookup = !status && manager && rosterLookup(text);
  const report = manager && (weeklyReview(text) || inquiryDuty(text));
  const research =
    manager &&
    !status &&
    !lookup &&
    !report &&
    /\b(research|investigate|audit|analy[sz]e|explore|read|review|summari[sz]e)\b/i.test(
      text,
    ) &&
    !!researchLink(text, urls);
  return {
    duty,
    research,
    status,
    lookup,
    report,
    local: !!(duty || research || bareGreeting(text) || lookup || status || report ||
      (manager && hiringApprovalMessage(text))),
  };
}

export const staleNotes =
  "Saved notes changed. Preview the matches again or turn off saved notes.";
