-- CreateTable
CREATE TABLE "LotteryHistoryDraw" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "lotteryCode" TEXT NOT NULL DEFAULT 'hk6',
    "issue" TEXT NOT NULL,
    "drawDate" TEXT NOT NULL,
    "drawNumbers" INTEGER[],
    "specialNumber" INTEGER NOT NULL,
    "zodiacYear" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LotteryHistoryDraw_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LotteryHistoryDraw_tenantId_lotteryCode_drawDate_idx" ON "LotteryHistoryDraw"("tenantId", "lotteryCode", "drawDate");

-- CreateIndex
CREATE UNIQUE INDEX "LotteryHistoryDraw_tenantId_lotteryCode_issue_key" ON "LotteryHistoryDraw"("tenantId", "lotteryCode", "issue");

