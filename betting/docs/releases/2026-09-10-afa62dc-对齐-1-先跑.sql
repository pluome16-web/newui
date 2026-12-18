-- 🔴 勘误(2026-09-10):**本文件已作废,不要执行。**
-- 它按 ba1f751 的 schema 算,而生产库早已不是那个结构(此前手工推进过一部分:
-- ChainToken / SweepRecord / ChainScanStatus 三张表、Account.ownerKey、
-- JournalEntry.idempotencyKey、出款代币那条部分索引都已在库里)。照本文件跑会撞
-- 「已存在」而整体回滚 —— 不会有损害,但也做不成。
-- 正确的那份从**生产库真实结构**算出:docs/releases/2026-09-10-910ccbc1-对齐-*.sql
-- 第一批 · 旧代码照常跑,可以提前执行(ba1f751 → afa62dc)
-- 生成方式:prisma migrate diff(ba1f751 的 schema → afa62dc 的 schema)原文,按「会不会打断旧代码」拆出第二批。
-- 执行前先跑一次查重(有结果就先停下来查,第二批的唯一索引会建不上):
--   SELECT "tenantId", type, currency, count(*) FROM "Account" WHERE "userId" IS NULL GROUP BY 1,2,3 HAVING count(*) > 1;

-- CreateEnum
BEGIN;

CREATE TYPE "RoundNoSource" AS ENUM ('INHOUSE', 'PROVIDER', 'LOTTERY');

-- CreateEnum
CREATE TYPE "SweepRecordStatus" AS ENUM ('PENDING', 'VERIFIED', 'MISMATCH');

-- AlterEnum
ALTER TYPE "PayoutStatus" ADD VALUE 'STALLED';


-- AlterTable
ALTER TABLE "User" ADD COLUMN     "fundsHoldAt" TIMESTAMP(3),
ADD COLUMN     "fundsHoldBy" TEXT,
ADD COLUMN     "fundsHoldReason" TEXT;

-- AlterTable
ALTER TABLE "LoginEvent" ADD COLUMN     "ip" TEXT;

-- AlterTable(三段式第一段:ownerKey 先**可空**加列 + 回填 —— 旧代码不写这一列,插进去是 NULL,不受影响)
ALTER TABLE "Account" ADD COLUMN IF NOT EXISTS "ownerKey" TEXT;
UPDATE "Account" SET "ownerKey" = COALESCE("userId", '@system') WHERE "ownerKey" IS NULL;

-- AlterTable(只加新列;旧列 status 留到第二批再删 —— 旧代码的 Prisma 读写凭证时会显式带上 status)
ALTER TABLE "JournalEntry" ADD COLUMN "idempotencyKey" TEXT;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "payoutAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "payoutFirstClaimedAt" TIMESTAMP(3),
ADD COLUMN     "payoutRetryAt" TIMESTAMP(3),
ADD COLUMN     "payoutTokenContract" TEXT,
ADD COLUMN     "payoutTokenDecimals" INTEGER;

-- AlterTable
ALTER TABLE "RebateAccrualLog" ADD COLUMN     "dateKey" TEXT,
ADD COLUMN     "grantedCents" BIGINT,
ADD COLUMN     "groupKey" TEXT,
ADD COLUMN     "reversedBetCents" BIGINT,
ADD COLUMN     "turnoverCents" BIGINT;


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
CREATE TABLE "SweepRecord" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "network" "DepositNetwork" NOT NULL,
    "fromAddress" TEXT NOT NULL,
    "toAddress" TEXT NOT NULL,
    "baseUnits" BIGINT NOT NULL,
    "usdCents" BIGINT NOT NULL,
    "txHash" TEXT NOT NULL,
    "tokenContract" TEXT NOT NULL DEFAULT '',
    "status" "SweepRecordStatus" NOT NULL DEFAULT 'PENDING',
    "source" TEXT NOT NULL DEFAULT 'signer',
    "verifyNote" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "runId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SweepRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChainToken" (
    "id" TEXT NOT NULL,
    "network" "DepositNetwork" NOT NULL,
    "symbol" TEXT NOT NULL,
    "contract" TEXT NOT NULL,
    "decimals" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 100,
    "isPayout" BOOLEAN NOT NULL DEFAULT false,
    "depositEnabled" BOOLEAN NOT NULL DEFAULT true,
    "verifiedAt" TIMESTAMP(3),
    "verifiedSymbol" TEXT,
    "verifiedDecimals" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChainToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChainScanStatus" (
    "tenantId" TEXT NOT NULL,
    "network" "DepositNetwork" NOT NULL,
    "attemptedAt" TIMESTAMP(3) NOT NULL,
    "outcome" TEXT NOT NULL,
    "detail" TEXT,

    CONSTRAINT "ChainScanStatus_pkey" PRIMARY KEY ("tenantId","network")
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
CREATE INDEX "SweepRecord_tenantId_createdAt_idx" ON "SweepRecord"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "SweepRecord_tenantId_status_idx" ON "SweepRecord"("tenantId", "status");

-- CreateIndex
CREATE INDEX "SweepRecord_tenantId_runId_idx" ON "SweepRecord"("tenantId", "runId");

-- CreateIndex
CREATE UNIQUE INDEX "SweepRecord_tenantId_network_txHash_tokenContract_key" ON "SweepRecord"("tenantId", "network", "txHash", "tokenContract");

-- CreateIndex
CREATE INDEX "ChainToken_network_depositEnabled_idx" ON "ChainToken"("network", "depositEnabled");

-- CreateIndex
CREATE UNIQUE INDEX "ChainToken_network_symbol_key" ON "ChainToken"("network", "symbol");

-- CreateIndex
CREATE UNIQUE INDEX "ChainToken_network_contract_key" ON "ChainToken"("network", "contract");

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
CREATE UNIQUE INDEX "JournalEntry_tenantId_idempotencyKey_key" ON "JournalEntry"("tenantId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "DepositOrder_channel_status_idx" ON "DepositOrder"("channel", "status");

-- AddForeignKey
ALTER TABLE "RebateVenue" ADD CONSTRAINT "RebateVenue_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RebateVenueGame" ADD CONSTRAINT "RebateVenueGame_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "RebateVenue"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- 出款代币「每条链至多一个」的部分唯一索引(handover「出款代币的唯一索引要人工建一次」)
CREATE UNIQUE INDEX IF NOT EXISTS "ChainToken_one_payout_per_network" ON "ChainToken" ("network") WHERE "isPayout";

COMMIT;
