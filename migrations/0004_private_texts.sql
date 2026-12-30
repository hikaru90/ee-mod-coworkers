-- Co-workers module: what only one person may read stays out of the company export (the core's
-- 'ee:private' mark). held_until goes with held_text: the table's check wants both or neither.
COMMENT ON COLUMN "coworker_matter"."told_text" IS 'ee:private';
--> statement-breakpoint
COMMENT ON COLUMN "coworker_matter"."held_text" IS 'ee:private';
--> statement-breakpoint
COMMENT ON COLUMN "coworker_matter"."held_until" IS 'ee:private';
--> statement-breakpoint
COMMENT ON COLUMN "coworker_wait"."note" IS 'ee:private';
