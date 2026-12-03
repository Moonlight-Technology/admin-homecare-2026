-- Additive only: homecare travel progress for the partner app (depart, arrive with photo, live location).
-- Existing orders get visitStage NONE.

-- CreateEnum
CREATE TYPE "VisitStage" AS ENUM ('NONE', 'EN_ROUTE', 'ARRIVED');

-- AlterEnum (the new value is not used inside this migration)
ALTER TYPE "DocumentOwnerType" ADD VALUE 'ORDER_VISIT';

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "arrivalLatitude" DECIMAL(9,6),
ADD COLUMN     "arrivalLongitude" DECIMAL(9,6),
ADD COLUMN     "arrivalPhotoDocumentId" UUID,
ADD COLUMN     "arrivedAt" TIMESTAMPTZ(3),
ADD COLUMN     "departedAt" TIMESTAMPTZ(3),
ADD COLUMN     "lastLatitude" DECIMAL(9,6),
ADD COLUMN     "lastLocationAt" TIMESTAMPTZ(3),
ADD COLUMN     "lastLongitude" DECIMAL(9,6),
ADD COLUMN     "visitStage" "VisitStage" NOT NULL DEFAULT 'NONE';
