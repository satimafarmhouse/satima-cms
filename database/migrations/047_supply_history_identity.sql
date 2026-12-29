-- A spreadsheet row number is a position, not an identity. The previous index let
-- a new file displace unrelated history that happened to share its row numbers.
-- 046 is reserved by the open customer-editing branch.
-- The old rule allowed one farmer to have several current rows on a date. Stop
-- before changing anything so the owner can decide which row is current; run
-- database/checks/047_supply_duplicates.sql to list them. Nothing is discarded here.
DO $$ DECLARE n integer; BEGIN
 SELECT count(*) INTO n FROM (SELECT 1 FROM farmer_supply_history
  WHERE is_current AND farmer_id IS NOT NULL GROUP BY farmer_id,supply_date HAVING count(*)>1) d;
 IF n>0 THEN RAISE EXCEPTION 'Migration 047 stopped: % farmer/date pair(s) have several current supply rows. Reconcile them first; see database/checks/047_supply_duplicates.sql.', n; END IF;
END $$;
DROP INDEX farmer_supply_current_source_row;
CREATE UNIQUE INDEX farmer_supply_current_farmer_date ON farmer_supply_history(farmer_id,supply_date)
 WHERE is_current AND farmer_id IS NOT NULL;
CREATE INDEX farmer_supply_current_date ON farmer_supply_history(supply_date) WHERE is_current;
