-- AlterTable
ALTER TABLE "customers" ALTER COLUMN "regionCode" DROP NOT NULL;

-- CreateTable
CREATE TABLE "legacy_orders" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "legacyId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "legacyStatus" TEXT NOT NULL,
    "serviceType" TEXT,
    "scheduledAt" TIMESTAMPTZ(3) NOT NULL,
    "partnerName" TEXT,
    "patientName" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "totalOrder" DECIMAL(14,2) NOT NULL,
    "discount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "reviewRating" INTEGER,
    "reviewNotes" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "importedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legacy_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_legacy_balances" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'LOCKED',
    "importedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_legacy_balances_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "legacy_orders_legacyId_key" ON "legacy_orders"("legacyId");

-- CreateIndex
CREATE UNIQUE INDEX "legacy_orders_code_key" ON "legacy_orders"("code");

-- CreateIndex
CREATE INDEX "legacy_orders_customerId_createdAt_idx" ON "legacy_orders"("customerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "customer_legacy_balances_customerId_key" ON "customer_legacy_balances"("customerId");

-- AddForeignKey
ALTER TABLE "legacy_orders" ADD CONSTRAINT "legacy_orders_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_legacy_balances" ADD CONSTRAINT "customer_legacy_balances_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

