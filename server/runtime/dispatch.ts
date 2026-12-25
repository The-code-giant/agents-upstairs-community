// A wake is only a hint to reread committed rows. The database owns the jobs.
// Set the flight before entering the consumer: a synchronous callback can
// enqueue more work before the consumer reaches its first await.
export class Dispatch {
  private pending = new Set<string>();
  private flight?: Promise<void>;
  get busy() {
    return !!this.flight;
  }

  wake(scope: string, read: (scopes: ReadonlySet<string>) => Promise<void>) {
    if (scope === "*") this.pending.clear();
    if (!this.pending.has("*")) this.pending.add(scope);
    if (this.flight) return this.flight;
    let settle!: () => void;
    const joined = (this.flight = new Promise<void>((resolve) => {
      settle = resolve;
    }));
    void this.consume(read, settle);
    return joined;
  }

  private async consume(
    read: (scopes: ReadonlySet<string>) => Promise<void>,
    settle: () => void,
  ) {
    try {
      while (this.pending.size) {
        const scopes = this.pending;
        this.pending = new Set();
        try {
          await read(scopes);
        } catch {
          console.warn(
            "Queue check interrupted. Saved work remains available for recovery.",
          );
        }
      }
    } finally {
      this.flight = undefined;
      settle();
    }
  }
}

// Count records, not calls. Some are waiting for quota, access or a current
// checkpoint. Only the normal dispatcher decides what may run.
export function queueSummary(db: import("node:sqlite").DatabaseSync) {
  const rows = db
    .prepare(
      `
   SELECT office, sum(projects) projects, sum(workflows) workflows FROM (
     SELECT office,count(*) projects,0 workflows FROM projects
       WHERE json_extract(body,'$.state') IN ('Planning','Assigned','Review') GROUP BY office
     UNION ALL
     SELECT office,0 projects,count(*) workflows FROM missions
       WHERE json_extract(body,'$.state') IN ('Queued','Running','Budget paused','Waiting for quota') GROUP BY office
   ) GROUP BY office`,
    )
    .all();
  return (scope: string) => {
    let projects = 0,
      workflows = 0;
    for (const row of rows) {
      if (scope !== "*" && scope !== row.office) continue;
      projects += Number(row.projects);
      workflows += Number(row.workflows);
    }
    return { projects, workflows };
  };
}
