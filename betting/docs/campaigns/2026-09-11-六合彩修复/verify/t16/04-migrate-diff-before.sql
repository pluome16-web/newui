-- AlterTable
ALTER TABLE "ChainScanStatus" DROP COLUMN "lagMeasuredAt",
DROP COLUMN "lagSeconds";

-- CreateTable
CREATE TABLE "LotteryRuleDoc" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "lotteryCode" TEXT NOT NULL DEFAULT 'hk6',
    "content" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LotteryRuleDoc_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LotteryRuleDoc_tenantId_lotteryCode_key" ON "LotteryRuleDoc"("tenantId", "lotteryCode");

