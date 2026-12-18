-- 生产库对齐 · 第二批(收紧 —— **跑完立刻触发发布**)
-- 从这一刻到新代码上线之间,旧代码的记账会被数据库拒绝(status 列没了)。
--
-- 前置(2026-09-10 已核):生产上重复的系统账户 = 0 行,所以新唯一索引建得上。
-- 查重语句(只读,随时可重跑):
--   SELECT "tenantId", type, currency, count(*) FROM "Account"
--   WHERE "userId" IS NULL GROUP BY 1,2,3 HAVING count(*) > 1;

BEGIN;

-- 二次回填:第一批之后旧代码可能又建了几个账户,它不认识 ownerKey,插进去是 NULL。
-- 这一句必须在 SET NOT NULL 之前,否则收紧会失败。
UPDATE "Account" SET "ownerKey" = COALESCE("userId", '@system') WHERE "ownerKey" IS NULL;

-- DropIndex
DROP INDEX "Account_tenantId_type_currency_userId_key";

-- AlterTable
ALTER TABLE "Account" ALTER COLUMN "ownerKey" SET NOT NULL;

-- AlterTable
ALTER TABLE "JournalEntry" DROP COLUMN "status";

-- DropEnum
DROP TYPE "JournalStatus";

-- CreateIndex
CREATE UNIQUE INDEX "Account_tenantId_type_currency_ownerKey_key" ON "Account"("tenantId", "type", "currency", "ownerKey");

COMMIT;
