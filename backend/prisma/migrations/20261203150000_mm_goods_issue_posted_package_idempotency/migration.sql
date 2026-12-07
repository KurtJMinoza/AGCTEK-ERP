-- A package may have many historical/reversed GI records, but only one
-- immutable POSTED Goods Issue. This is the database backstop for SCM/SD
-- pickup retries and concurrent hand-off requests.
CREATE UNIQUE INDEX "mm_goods_issues_one_posted_per_package"
ON "mm_goods_issues"("packageId")
WHERE "packageId" IS NOT NULL AND "status" = 'POSTED';
