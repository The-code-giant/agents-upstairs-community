import type { ServerResponse } from "node:http";
import type { Holds } from "./holds.ts";

// Local handler settlement is distinct from remote process termination.
export class RequestControl {
  private readonly active = new Map<
    AbortController,
    { office: string; requested?: number; kind: "model" | "read" | "patch" }
  >();
  constructor(private readonly holds: Holds) {}
  status(scope: string) {
    let pendingRequests = 0;
    let overdueRequests = 0;
    let pendingReads = 0;
    let pendingPatches = 0;
    for (const entry of this.active.values()) {
      if (scope !== "*" && scope !== entry.office) continue;
      pendingRequests++;
      if (entry.kind === "read") pendingReads++;
      if (entry.kind === "patch") pendingPatches++;
      if (
        entry.requested !== undefined &&
        performance.now() - entry.requested >= 5000
      )
        overdueRequests++;
    }
    return { pendingRequests, overdueRequests, pendingReads, pendingPatches };
  }
  private cancel(controller: AbortController) {
    const entry = this.active.get(controller);
    if (!entry || controller.signal.aborted) return;
    entry.requested = performance.now();
    controller.abort();
  }
  stop(scope: string) {
    for (const [controller, entry] of this.active)
      if (scope === "*" || entry.office === scope) this.cancel(controller);
  }
  async run<T>(
    office: string,
    epoch: number,
    response: ServerResponse,
    hostReady: () => boolean,
    operation: (signal: AbortSignal, valid: () => boolean) => Promise<T>,
    kind: "model" | "read" | "patch" = "model",
  ) {
    const controller = new AbortController();
    const valid = () => {
      if (controller.signal.aborted || response.destroyed || !hostReady())
        return false;
      const state = this.holds.state(office);
      return !state.held && state.revision === epoch;
    };
    if (!valid()) throw Error("Request interrupted");
    this.active.set(controller, { office, kind });
    const disconnect = () => this.cancel(controller);
    response.once("close", disconnect);
    try {
      const result = await operation(controller.signal, valid);
      if (!valid()) throw Error("Request interrupted");
      return result;
    } finally {
      response.off("close", disconnect);
      this.active.delete(controller);
    }
  }
}
