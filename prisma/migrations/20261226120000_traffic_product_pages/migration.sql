-- Which product a landing page sells, when the customer corrected what we
-- read from its address. Empty until someone does.

CREATE TABLE "TrafficProductPage" (
    "id" TEXT NOT NULL,
    "envId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrafficProductPage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TrafficProductPage_envId_path_key"
    ON "TrafficProductPage"("envId", "path");

ALTER TABLE "TrafficProductPage"
    ADD CONSTRAINT "TrafficProductPage_envId_fkey"
    FOREIGN KEY ("envId") REFERENCES "Environment"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
