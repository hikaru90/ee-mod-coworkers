-- Co-workers module: noticing. Events lead to runs that only read and prepare, one matter per subject,
-- and a daily number of such runs. Add-only: the closed sets grow, nothing is dropped but the checks
-- that are added again wider. Switches from the trial before (acts = false) count as off.
ALTER TABLE "coworker_event_subscription" ADD COLUMN "acts" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "coworker_event_subscription" DROP CONSTRAINT "coworker_event_subscription_kind_check";
--> statement-breakpoint
ALTER TABLE "coworker_event_subscription" ADD CONSTRAINT "coworker_event_subscription_kind_check" CHECK ("event_kind" IN ('channel_message', 'shared_mail', 'task_overdue', 'calendar', 'crm'));
--> statement-breakpoint
ALTER TABLE "coworker_event_route" DROP CONSTRAINT "coworker_event_route_kind_check";
--> statement-breakpoint
ALTER TABLE "coworker_event_route" ADD CONSTRAINT "coworker_event_route_kind_check" CHECK ("event_kind" IN ('channel_message', 'shared_mail', 'task_overdue', 'calendar', 'crm'));
--> statement-breakpoint
ALTER TABLE "coworker_event_observation" DROP CONSTRAINT "coworker_event_observation_kind_check";
--> statement-breakpoint
ALTER TABLE "coworker_event_observation" ADD CONSTRAINT "coworker_event_observation_kind_check" CHECK ("event_kind" IN ('channel_message', 'shared_mail', 'task_overdue', 'calendar', 'crm'));
--> statement-breakpoint
ALTER TABLE "coworker_event_route" DROP CONSTRAINT "coworker_event_route_outcome_check";
--> statement-breakpoint
ALTER TABLE "coworker_event_route" ADD CONSTRAINT "coworker_event_route_outcome_check" CHECK ("outcome" IN ('claimed', 'decided', 'skipped_author_cap', 'skipped_daily_cap', 'skipped_run_limit', 'failed'));
--> statement-breakpoint
ALTER TABLE "coworker_event_observation" DROP CONSTRAINT "coworker_event_observation_outcome_check";
--> statement-breakpoint
ALTER TABLE "coworker_event_observation" ADD CONSTRAINT "coworker_event_observation_outcome_check" CHECK ("outcome" IN ('claimed', 'observed', 'queued', 'skipped_rate_limit', 'skipped_daily_cap', 'skipped_author_cap', 'skipped_run_limit', 'failed'));
--> statement-breakpoint
ALTER TABLE "coworker_run" ADD COLUMN "matter_id" uuid;
--> statement-breakpoint
CREATE INDEX "coworker_run_event_day_idx" ON "coworker_run" ("coworker_user_id", "triggered_at") WHERE "trigger_kind" = 'event';
--> statement-breakpoint
ALTER TABLE "coworker_wait" DROP CONSTRAINT "coworker_wait_kind_check";
--> statement-breakpoint
ALTER TABLE "coworker_wait" ADD CONSTRAINT "coworker_wait_kind_check" CHECK ("kind" IN ('approval', 'reply', 'mail_answer', 'sign_in', 'date'));
--> statement-breakpoint
ALTER TABLE "coworker_wait" DROP CONSTRAINT "coworker_wait_outcome_check";
--> statement-breakpoint
ALTER TABLE "coworker_wait" ADD CONSTRAINT "coworker_wait_outcome_check" CHECK ("outcome" IN ('approved', 'denied', 'reply', 'mail', 'signed_in', 'date', 'nothing_came', 'limit_days', 'limit_wakes'));
--> statement-breakpoint
ALTER TABLE "coworker_wait" ADD COLUMN "matter_id" uuid;
--> statement-breakpoint
ALTER TABLE "coworker_wait" ADD COLUMN "fired_by" text;
--> statement-breakpoint
CREATE INDEX "coworker_wait_fired_by_idx" ON "coworker_wait" ("fired_by") WHERE "fired_by" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE "coworker_matter" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"coworker_user_id" text NOT NULL,
	"kind" text NOT NULL CHECK ("kind" IN ('channel_message', 'shared_mail', 'task_overdue', 'calendar', 'crm')),
	"subject_id" text NOT NULL,
	"status" text NOT NULL DEFAULT 'open' CHECK ("status" IN ('open', 'closed')),
	"told_at" timestamp with time zone,
	"told_text" text,
	"told_to" text,
	"held_text" text,
	"held_until" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" text,
	CONSTRAINT "coworker_matter_held_check" CHECK (("held_text" IS NULL) = ("held_until" IS NULL) AND ("status" = 'open' OR "held_text" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "coworker_matter_subject_unique" ON "coworker_matter" ("coworker_user_id", "kind", "subject_id");
--> statement-breakpoint
CREATE INDEX "coworker_matter_held_idx" ON "coworker_matter" ("held_until") WHERE "held_text" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE "coworker_event_limit" (
	"coworker_user_id" text PRIMARY KEY,
	"daily_runs" integer NOT NULL CHECK ("daily_runs" BETWEEN 1 AND 200),
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
