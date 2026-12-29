-- A spreadsheet row number is a position, not an identity. The previous index let
-- a new file displace unrelated history that happened to share its row numbers.
-- 046 is reserved by the open customer-editing branch.
DROP INDEX farmer_supply_current_source_row;
CREATE UNIQUE INDEX farmer_supply_current_farmer_date ON farmer_supply_history(farmer_id,supply_date)
 WHERE is_current AND farmer_id IS NOT NULL;
CREATE INDEX farmer_supply_current_date ON farmer_supply_history(supply_date) WHERE is_current;
