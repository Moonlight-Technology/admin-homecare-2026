-- Additive only: lets refresh sessions belong to the partner mobile app. Existing rows become WEB sessions.

-- CreateEnum
CREATE TYPE "SessionClient" AS ENUM ('WEB', 'MOBILE');

-- AlterTable
ALTER TABLE "refresh_tokens" ADD COLUMN "client" "SessionClient" NOT NULL DEFAULT 'WEB',
ADD COLUMN "deviceId" TEXT,
ADD COLUMN "deviceName" TEXT;
