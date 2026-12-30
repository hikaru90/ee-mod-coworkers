-- Co-workers module: procedures. How a job was done, written down once for all co-workers, with every
-- earlier version. The tool names a run called (names only, no input and no result) are kept with the
-- run, because a job that waits is done over several runs. Add-only.
CREATE TABLE "coworker_procedure" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"enabled" boolean NOT NULL DEFAULT true,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coworker_procedure_version" (
	"procedure_id" uuid NOT NULL REFERENCES "coworker_procedure" ("id") ON DELETE CASCADE,
	"number" integer NOT NULL CHECK ("number" >= 1),
	"name" text NOT NULL,
	"when_to_use" text NOT NULL,
	"steps" text NOT NULL,
	"pitfalls" text NOT NULL,
	"how_to_check" text NOT NULL,
	"by_person" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	PRIMARY KEY ("procedure_id", "number")
);
--> statement-breakpoint
CREATE TABLE "coworker_run_steps" (
	"run_id" uuid PRIMARY KEY REFERENCES "coworker_run" ("id") ON DELETE CASCADE,
	"steps" jsonb NOT NULL
);
