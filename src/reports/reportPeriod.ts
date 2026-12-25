// Both boundaries inspect the approved text, never infer a period from the filename.
export function reportPeriod(text: string, month: string) {
  const headers = text.split(/\r?\n/).filter((l) => /^\s*month\s*:/i.test(l));
  return (
    /^\d{4}-(0[1-9]|1[012])$/.test(month) &&
    headers.length === 1 &&
    headers[0].trim().replace(/^month\s*:\s*/i, "") === month
  );
}
