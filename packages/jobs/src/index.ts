/**
 * Background jobs — Phase 1 stub (spec §2: BullMQ on Redis).
 * Job definitions live here; the BullMQ queue wiring lands in Phase 5/6
 * when imports, bulk uploads, image processing and emails need it.
 * Phase 1 only defines the job contract so later phases cannot drift it.
 *
 * Phase 5 decision (see DECISIONS.md): no Redis is available on this
 * VM, so the batch-import jobs run on Postgres rows (`import_jobs`) with
 * an in-process worker (`runPendingImportJobs` in @ecommerce/db/batch),
 * kicked with Next.js `after()` from the upload/commit actions. The job
 * model — statuses, progress, report, rollback data — is the same one a
 * BullMQ adapter would use; swapping the runner later does not change
 * the data or the admin UI. This queue contract stays as the interface
 * a BullMQ adapter would implement.
 */

export type JobName =
  | "import.parse" | "import.images" | "import.commit"
  | "bulk-upload.parse" | "bulk-upload.commit"
  | "image.process" | "email.send" | "sms.send"
  | "reservation.release-expired" | "order.invoice";

export interface JobDefinition<Payload = Record<string, unknown>> {
  name: JobName;
  payload: Payload;
  /** Max attempts before the job is marked failed and an admin alert is sent (§15). */
  maxAttempts: number;
  /** Idempotency key so a retried enqueue never duplicates work. */
  idempotencyKey?: string;
}

export interface JobQueue {
  enqueue<Payload>(job: JobDefinition<Payload>): Promise<string>;
}

/** In-process queue for the Phase 1 preview. Replaced by BullMQ in Phase 5. */
export class InMemoryJobQueue implements JobQueue {
  private jobs: Array<JobDefinition & { id: string; status: "queued" | "done" | "failed" }> = [];

  async enqueue<Payload>(job: JobDefinition<Payload>): Promise<string> {
    const id = `job-${this.jobs.length + 1}`;
    this.jobs.push({ ...job, id, status: "queued" });
    return id;
  }

  list() {
    return [...this.jobs];
  }
}

export const jobQueue = new InMemoryJobQueue();
