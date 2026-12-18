-- T16:只执行本单这张表的建表与索引(从 04 的预览里摘出;ChainScanStatus 两列属在途分支,不动)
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
