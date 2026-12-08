-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "paidAt" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "patients" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "sex" "Gender",
    "birthDate" DATE,
    "isSelf" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "patients_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "patients_customerId_idx" ON "patients"("customerId");

-- CreateIndex
CREATE INDEX "orders_customerId_createdAt_idx" ON "orders"("customerId", "createdAt");

-- AddForeignKey
ALTER TABLE "patients" ADD CONSTRAINT "patients_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill: orders paid before this column existed take the time their first paid attempt settled.
UPDATE "orders" SET "paidAt" = (SELECT MIN("paidAt") FROM "payments" WHERE "payments"."orderId" = "orders"."id" AND "payments"."status" = 'PAID')
WHERE "paymentStatus" IN ('PAID', 'REFUND_PENDING', 'REFUNDED') AND "paidAt" IS NULL;
