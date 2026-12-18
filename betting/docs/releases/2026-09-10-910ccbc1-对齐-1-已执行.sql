-- 生产库对齐 · 第一批(旧代码照常跑,可提前执行)
-- 目标提交:5e5eb53f(schema 与 afa62dc 相同)
--
-- ⚠️ 这份**不是**按 ba1f751 的 schema 算的。2026-09-10 实测:生产库早已不是那个结构 ——
-- ChainToken / SweepRecord / ChainScanStatus 三张表、Account.ownerKey(可空,已回填)、
-- JournalEntry.idempotencyKey、出款代币那条部分索引 **都已经在库里了**(此前手工推进过),
-- 而 8 张新表里另外 5 张、Transaction 的 3 列、User.fundsHold*、LoginEvent.ip、
-- RebateAccrualLog 5 列、PayoutStatus 的 STALLED **都还没有**。
-- 按旧起点算出来的那份对齐包直接跑会撞「已存在」而整体回滚。
--
-- 本文件由 `prisma migrate diff --from-url <生产库> --to-schema-datamodel <5e5eb53f 的 schema>`
-- 生成后**用脚本**按「会不会打断旧代码」拆出第二批,没有手抄。

BEGIN;

-- CreateEnum
CREATE TYPE "RoundNoSource" AS ENUM ('INHOUSE', 'PROVIDER', 'LOTTERY');

-- AlterEnum
ALTER TYPE "PayoutStatus" ADD VALUE 'STALLED';

-- AlterTable
ALTER TABLE "LoginEvent" ADD COLUMN     "ip" TEXT;

-- AlterTable
ALTER TABLE "RebateAccrualLog" ADD COLUMN     "dateKey" TEXT,
ADD COLUMN     "grantedCents" BIGINT,
ADD COLUMN     "groupKey" TEXT,
ADD COLUMN     "reversedBetCents" BIGINT,
ADD COLUMN     "turnoverCents" BIGINT;

-- AlterTable
ALTER TABLE "SweepRecord" ADD COLUMN     "runId" TEXT;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "payoutAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "payoutFirstClaimedAt" TIMESTAMP(3),
ADD COLUMN     "payoutRetryAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "fundsHoldAt" TIMESTAMP(3),
ADD COLUMN     "fundsHoldBy" TEXT,
ADD COLUMN     "fundsHoldReason" TEXT;

-- CreateTable
CREATE TABLE "ProviderVendor" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "vendorCode" TEXT NOT NULL,
    "vendorName" TEXT NOT NULL,
    "supportedCurrencies" JSONB NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderVendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoundNo" (
    "no" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "source" "RoundNoSource" NOT NULL,
    "anchorKey" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoundNo_pkey" PRIMARY KEY ("no")
);

-- CreateTable
CREATE TABLE "ProviderIntegration" (
    "provider" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB NOT NULL DEFAULT '{}',
    "disabledReason" TEXT,
    "configSource" TEXT NOT NULL DEFAULT 'admin',
    "lastCheckAt" TIMESTAMP(3),
    "lastCheckOk" BOOLEAN,
    "lastCheckDetail" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "ProviderIntegration_pkey" PRIMARY KEY ("provider")
);

-- CreateTable
CREATE TABLE "RebateVenue" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "categoryKey" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "vendorKey" TEXT,
    "gameCode" TEXT,
    "subCategoryId" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "autoManaged" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RebateVenue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RebateVenueGame" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "venueId" TEXT NOT NULL,
    "gameCode" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RebateVenueGame_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProviderVendor_provider_idx" ON "ProviderVendor"("provider");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderVendor_provider_vendorCode_key" ON "ProviderVendor"("provider", "vendorCode");

-- CreateIndex
CREATE INDEX "RoundNo_tenantId_userId_idx" ON "RoundNo"("tenantId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "RoundNo_tenantId_source_anchorKey_key" ON "RoundNo"("tenantId", "source", "anchorKey");

-- CreateIndex
CREATE INDEX "RebateVenue_tenantId_categoryKey_idx" ON "RebateVenue"("tenantId", "categoryKey");

-- CreateIndex
CREATE UNIQUE INDEX "RebateVenue_tenantId_key_key" ON "RebateVenue"("tenantId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "RebateVenue_tenantId_vendorKey_categoryKey_key" ON "RebateVenue"("tenantId", "vendorKey", "categoryKey");

-- CreateIndex
CREATE UNIQUE INDEX "RebateVenue_tenantId_subCategoryId_key" ON "RebateVenue"("tenantId", "subCategoryId");

-- CreateIndex
CREATE UNIQUE INDEX "RebateVenue_tenantId_gameCode_key" ON "RebateVenue"("tenantId", "gameCode");

-- CreateIndex
CREATE INDEX "RebateVenueGame_venueId_idx" ON "RebateVenueGame"("venueId");

-- CreateIndex
CREATE UNIQUE INDEX "RebateVenueGame_tenantId_gameCode_key" ON "RebateVenueGame"("tenantId", "gameCode");

-- CreateIndex
CREATE INDEX "SweepRecord_tenantId_runId_idx" ON "SweepRecord"("tenantId", "runId");

-- AddForeignKey
ALTER TABLE "RebateVenue" ADD CONSTRAINT "RebateVenue_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RebateVenueGame" ADD CONSTRAINT "RebateVenueGame_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "RebateVenue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
