-- Source PDFs are protected document payloads, not audit-history payloads.
-- Keep source metadata auditable without duplicating binary files in JSONB.
UPDATE farmer_audit_events
SET before_record=before_record-'document_bytes',
    after_record=after_record-'document_bytes'
WHERE table_name='farmer_registration_sources'
  AND (before_record ? 'document_bytes' OR after_record ? 'document_bytes');

CREATE OR REPLACE FUNCTION audit_farmer_change() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE fid uuid; before_value jsonb; after_value jsonb;
BEGIN
 IF TG_TABLE_NAME = 'farmers' THEN fid := NEW.id; ELSE fid := NEW.farmer_id; END IF;
 before_value := CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD) ELSE NULL END;
 after_value := to_jsonb(NEW);
 IF TG_TABLE_NAME = 'farmer_registration_sources' THEN
  before_value := before_value-'document_bytes';
  after_value := after_value-'document_bytes';
 END IF;
 INSERT INTO public.farmer_audit_events(farmer_id,table_name,operation,actor,before_record,after_record)
 VALUES(fid,TG_TABLE_NAME,TG_OP,coalesce(nullif(current_setting('app.actor',true),''),session_user),before_value,after_value);
 RETURN NEW;
END $$;
