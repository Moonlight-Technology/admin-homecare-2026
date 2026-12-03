-- Additive only: partner app clinic profile (open/closed switch, photo categories, responsible person).
-- Existing clinics keep taking bookings (acceptingBookings defaults to true); existing photos get no category.

-- CreateEnum
CREATE TYPE "FacilityMediaCategory" AS ENUM ('MAIN_BUILDING', 'LOBBY', 'PRACTICE_ROOM', 'FEATURED');

-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('MALE', 'FEMALE');

-- AlterTable
ALTER TABLE "facilities" ADD COLUMN     "acceptingBookings" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "acceptingBookingsChangedAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "facility_media" ADD COLUMN     "category" "FacilityMediaCategory";

-- CreateTable
CREATE TABLE "facility_responsible_persons" (
    "id" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "fullName" TEXT NOT NULL,
    "nikEncrypted" TEXT NOT NULL,
    "nikMasked" TEXT NOT NULL,
    "nipEncrypted" TEXT,
    "nipMasked" TEXT,
    "phone" TEXT,
    "address" TEXT,
    "birthDate" DATE,
    "gender" "Gender",
    "lastEducation" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "facility_responsible_persons_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "facility_responsible_persons_facilityId_key" ON "facility_responsible_persons"("facilityId");

-- AddForeignKey
ALTER TABLE "facility_responsible_persons" ADD CONSTRAINT "facility_responsible_persons_facilityId_fkey" FOREIGN KEY ("facilityId") REFERENCES "facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
