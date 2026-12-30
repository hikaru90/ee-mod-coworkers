-- Co-workers module: what a co-worker's job waits for. Runs as the module role with search_path =
-- mod_coworkers. Links to runs, conversations, tasks, approvals and mail threads are plain ids.
-- Add-only: a later change is a new file.
CREATE TABLE "coworker_wait" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	-- One job = one durable session of the co-worker: a digest of session_id, so it names no place.
	"job_id" text NOT NULL,
	"coworker_user_id" text NOT NULL,
	"run_id" uuid NOT NULL,
	"session_id" text NOT NULL,
	"trigger_kind" text NOT NULL CHECK ("trigger_kind" IN ('mention', 'dm', 'assignment')),
	"conversation_id" uuid,
	"thread_root_id" uuid,
	"task_id" uuid,
	"requested_by_user_id" text,
	"kind" text NOT NULL CHECK ("kind" IN ('approval', 'reply', 'mail_answer', 'date')),
	"approval_id" text,
	"tool" text,
	"mail_thread_id" text,
	"note" text,
	"until" timestamp with time zone NOT NULL,
	"until_is_limit" boolean NOT NULL,
	"status" text NOT NULL DEFAULT 'open' CHECK ("status" IN ('open', 'fired', 'woken', 'stopped')),
	"outcome" text CHECK ("outcome" IN ('approved', 'denied', 'reply', 'mail', 'date', 'nothing_came', 'limit_days', 'limit_wakes')),
	"wake_run_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "coworker_wait_place_check" CHECK (("task_id" IS NULL) <> ("conversation_id" IS NULL)),
	CONSTRAINT "coworker_wait_subject_check" CHECK (
		("kind" = 'approval') = ("approval_id" IS NOT NULL)
		AND ("kind" = 'mail_answer') = ("mail_thread_id" IS NOT NULL)
		AND ("kind" = 'approval' OR "note" IS NOT NULL)
	)
);
--> statement-breakpoint
CREATE INDEX "coworker_wait_live_idx" ON "coworker_wait" ("coworker_user_id", "status", "until") WHERE "status" IN ('open', 'fired');
--> statement-breakpoint
CREATE INDEX "coworker_wait_job_idx" ON "coworker_wait" ("job_id", "closed_at");
--> statement-breakpoint
CREATE INDEX "coworker_wait_wake_run_idx" ON "coworker_wait" ("wake_run_id");
