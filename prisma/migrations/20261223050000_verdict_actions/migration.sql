-- Closing the loop on a recommendation: what was wrong (a picture), what
-- to do (the fix), and whether it was done (the button).
--
-- "Fiz isso" writes to TrafficChange, which already is the operator's own
-- log and already is the only evidence of adherence the scoreboard
-- accepts. The link columns make the match exact instead of a text search
-- over whatever they happened to type.

ALTER TABLE "TrafficChange"
    ADD COLUMN "verdictDimension" TEXT,
    ADD COLUMN "verdictKey" TEXT,
    ADD COLUMN "verdict" TEXT;

CREATE INDEX "TrafficChange_envId_verdictDimension_verdictKey_idx"
    ON "TrafficChange"("envId", "verdictDimension", "verdictKey");

ALTER TABLE "TrafficVerdict"
    ADD COLUMN "foldedIntoPage" TEXT;

CREATE TABLE "PaidPageCapture" (
    "id" TEXT NOT NULL,
    "envId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "r2Key" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "factsJson" JSONB NOT NULL,
    "copyJson" JSONB,
    "textHash" TEXT NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaidPageCapture_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PaidPageCapture_envId_path_capturedAt_idx"
    ON "PaidPageCapture"("envId", "path", "capturedAt");

ALTER TABLE "PaidPageCapture"
    ADD CONSTRAINT "PaidPageCapture_envId_fkey"
    FOREIGN KEY ("envId") REFERENCES "Environment"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
