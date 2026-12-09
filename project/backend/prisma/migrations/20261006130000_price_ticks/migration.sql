-- CreateTable
CREATE TABLE "price_ticks" (
    "id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "price" DECIMAL(15,6) NOT NULL,
    "recorded_at" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_ticks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "price_ticks_asset_id_recorded_at_idx" ON "price_ticks"("asset_id", "recorded_at");

-- AddForeignKey
ALTER TABLE "price_ticks" ADD CONSTRAINT "price_ticks_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
