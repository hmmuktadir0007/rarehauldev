-- Case-insensitive uniqueness for SKUs and handles (spec §5.1: SKU is
-- globally unique, case-insensitive; handles are lowercase slugs but the
-- database should enforce uniqueness regardless of case). The service layer
-- also checks with mode: "insensitive" so errors name the existing product;
-- these indexes are the backstop against races.
CREATE UNIQUE INDEX "variants_sku_lower_idx" ON "variants" (lower("sku"));
CREATE UNIQUE INDEX "products_handle_lower_idx" ON "products" (lower("handle"));
