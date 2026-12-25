import type { Job } from "./runner.ts";

const failures = {
  "provider-error": { retryable: false, label: "The provider rejected the run. Review the provider and model settings before retrying." },
  "provider-transient": { retryable: true, label: "The provider reported a temporary failure. Retry this step with backoff." },
  "provider-quota": { retryable: false, label: "The provider usage limit blocked this step. Wait for the recorded cooldown or verify the limit." },
  "sign-in-required": { retryable: false, label: "Refresh the provider sign-in before retrying this step." },
  "incompatible-cli": { retryable: false, label: "Update or repair the CLI before retrying with the required execution settings." },
  "sandbox-denied": { retryable: false, label: "The response tried to use an operation outside the approved runner policy. Review the task scope before retrying." },
  "malformed-output": { retryable: false, label: "The runner could not validate the response. Review the task instructions before retrying." },
  "output-too-long": { retryable: true, label: "The response exceeded the deliverable length limit. Retry concisely or split into focused sections." },
  "invalid-json": { retryable: true, label: "The structured decision could not be parsed. Retry using the required JSON format." },
  "timeout": { retryable: true, label: "The provider timed out before a result was accepted. Retry this step with backoff." },
  "cli-unavailable": { retryable: false, label: "The runner could not start the local CLI. Check the installation and host permissions before retrying." },
  "process-exit": { retryable: false, label: "The local CLI or host exited before the result was recorded. Check the host and reconcile the attempt before retrying." },
} as const;

export type RunnerFailure = keyof typeof failures;

export function runnerFailure(
  status: string,
  detail?: RunnerFailure,
): RunnerFailure | undefined {
  switch (status) {
    case "error":
      return detail === "provider-transient" ||
        detail === "process-exit" ||
        detail === "malformed-output" ||
        detail === "output-too-long" ||
        detail === "invalid-json"
        ? detail
        : "provider-error";
    case "quota": return "provider-quota";
    case "auth": return "sign-in-required";
    case "incompatible": return "incompatible-cli";
    case "unsafe": return "sandbox-denied";
    case "timeout": return "timeout";
    case "unavailable": return "cli-unavailable";
    case "unknown": return "process-exit";
  }
}

export function runnerFailureDetails(failure: unknown) {
  if (typeof failure === "string" && Object.hasOwn(failures, failure))
    return failures[failure as RunnerFailure];
}

export function runnerFailureMessage(job: Job) {
  if (!/^(Stopped · |Interrupted|Waiting for quota$)/.test(job.state)) return;
  return runnerFailureDetails(job.attempts.at(-1)?.failure)?.label;
}
