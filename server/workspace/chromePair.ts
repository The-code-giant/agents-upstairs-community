import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";

// Local launcher only. No HTTP request can issue a ticket or choose its target.
export function chromePair(
  port: number,
  open = (url: string, failed: () => void) => {
    execFile("/usr/bin/open", ["-b", "com.google.Chrome", url], (error) => {
      if (error) failed();
    });
  },
  now = Date.now,
) {
  let ticket = "";
  let expires = 0;
  return {
    show() {
      const next = randomBytes(24).toString("base64url");
      ticket = next;
      expires = now() + 60_000;
      open("http://127.0.0.1:" + port + "/#pair=" + next, () => {
        if (ticket === next) ticket = "";
      });
    },
    consume(code: string) {
      if (!ticket || code !== ticket || now() >= expires) return false;
      ticket = "";
      return true;
    },
  };
}
