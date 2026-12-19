ALTER TABLE "ShopRateLimit"
  ALTER COLUMN "dailyLimitLoggedIn" SET DEFAULT 6,
  ALTER COLUMN "dailyLimitAnonymous" SET DEFAULT 6;

UPDATE "ShopRateLimit"
SET "dailyLimitLoggedIn" = CASE WHEN "dailyLimitLoggedIn" = 8 THEN 6 ELSE "dailyLimitLoggedIn" END,
    "dailyLimitAnonymous" = CASE WHEN "dailyLimitAnonymous" = 8 THEN 6 ELSE "dailyLimitAnonymous" END,
    "updatedAt" = NOW()
WHERE "dailyLimitLoggedIn" = 8 OR "dailyLimitAnonymous" = 8;
