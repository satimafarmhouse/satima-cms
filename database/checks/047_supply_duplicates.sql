-- Read-only. Run before migration 047; no rows means it is safe to apply.
-- Lists identifiers only. Reconcile by choosing the correct row with the owner and
-- marking the others is_current=false; never delete source history.
SELECT farmer_id,supply_date,count(*) AS current_rows,array_agg(id ORDER BY created_at,id) AS history_ids,
 count(DISTINCT quantity_liters)+(bool_or(quantity_liters IS NULL))::int AS distinct_values
FROM farmer_supply_history WHERE is_current AND farmer_id IS NOT NULL
GROUP BY farmer_id,supply_date HAVING count(*)>1 ORDER BY supply_date,farmer_id;
