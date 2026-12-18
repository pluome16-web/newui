-- 🔴 勘误(2026-09-10):**本文件已作废,不要执行。**
-- 它按 ba1f751 的 schema 算,而生产库早已不是那个结构(此前手工推进过一部分:
-- ChainToken / SweepRecord / ChainScanStatus 三张表、Account.ownerKey、
-- JournalEntry.idempotencyKey、出款代币那条部分索引都已在库里)。照本文件跑会撞
-- 「已存在」而整体回滚 —— 不会有损害,但也做不成。
-- 正确的那份从**生产库真实结构**算出:docs/releases/2026-09-10-910ccbc1-对齐-*.sql
-- 第二批 · 收紧 —— **执行完立刻触发发布**(从这一刻到新代码上线之间,旧代码建账户、记账都会被数据库拒绝)

-- 三段式第三段:再回填一次(第一批之后旧代码可能又插了几行 NULL)→ 收紧 → 建新唯一索引 → 删旧索引
BEGIN;

UPDATE "Account" SET "ownerKey" = COALESCE("userId", '@system') WHERE "ownerKey" IS NULL;
ALTER TABLE "Account" ALTER COLUMN "ownerKey" SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "Account_tenantId_type_currency_ownerKey_key" ON "Account"("tenantId", "type", "currency", "ownerKey");
DROP INDEX IF EXISTS "Account_tenantId_type_currency_userId_key";

-- 凭证表删掉 2026-09-01 退役的 status 列及其枚举(退役:从来没人写过它;新代码已不读)
ALTER TABLE "JournalEntry" DROP COLUMN "status";
DROP TYPE "JournalStatus";

COMMIT;
