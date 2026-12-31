-- Co-workers module: procedures live in the company's skills now (the core's Settings → Skills). Each row
-- moves there once, with its versions (server/db-run-steps.ts); the rows stay here until a later release.
ALTER TABLE "coworker_procedure" ADD COLUMN "moved_at" timestamp with time zone;
