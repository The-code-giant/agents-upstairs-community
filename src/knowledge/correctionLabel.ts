export function correctionLabel(extra: number) {
  return "Review correction · +" + extra + (extra === 1 ? " run" : " runs");
}
