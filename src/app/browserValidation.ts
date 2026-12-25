// Avoid the dynamic Function probe under the browser content security policy.
import { z } from "zod";

if (typeof window !== "undefined") {
  z.config({ jitless: true });
}
