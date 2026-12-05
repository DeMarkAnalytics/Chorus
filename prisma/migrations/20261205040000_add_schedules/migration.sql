-- CreateTable
CREATE TABLE "Schedule" (
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "projectUuid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "cron" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "assigneeUuid" TEXT NOT NULL,
    "template" JSONB NOT NULL,
    "nextRunAt" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "lastRunOutcome" TEXT,
    "lastTaskUuid" TEXT,
    "createdByType" TEXT NOT NULL,
    "createdByUuid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Schedule_pkey" PRIMARY KEY ("uuid")
);

-- CreateTable
CREATE TABLE "ScheduleRun" (
    "uuid" TEXT NOT NULL,
    "scheduleUuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "trigger" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "taskUuid" TEXT,
    "missedCount" INTEGER,
    "error" TEXT,

    CONSTRAINT "ScheduleRun_pkey" PRIMARY KEY ("uuid")
);

-- CreateIndex
CREATE INDEX "Schedule_companyUuid_projectUuid_idx" ON "Schedule"("companyUuid", "projectUuid");

-- CreateIndex
CREATE INDEX "Schedule_projectUuid_idx" ON "Schedule"("projectUuid");

-- CreateIndex
CREATE INDEX "Schedule_enabled_nextRunAt_idx" ON "Schedule"("enabled", "nextRunAt");

-- CreateIndex
CREATE INDEX "ScheduleRun_scheduleUuid_startedAt_idx" ON "ScheduleRun"("scheduleUuid", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ScheduleRun_scheduleUuid_scheduledFor_key" ON "ScheduleRun"("scheduleUuid", "scheduledFor");
