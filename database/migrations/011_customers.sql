CREATE SEQUENCE customer_number AS bigint MINVALUE 1 NO CYCLE;
CREATE FUNCTION next_customer_id() RETURNS text LANGUAGE sql VOLATILE AS $$
 SELECT 'SF-C-' || CASE WHEN length(n::text)<4 THEN lpad(n::text,4,'0') ELSE n::text END
 FROM (SELECT nextval('customer_number') AS n) s;
$$;
CREATE TABLE customers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 customer_id text NOT NULL UNIQUE DEFAULT next_customer_id() CHECK(customer_id ~ '^SF-C-[0-9]{4,}$'),
 customer_name text NOT NULL CHECK(btrim(customer_name)<>'' AND length(customer_name)<=300),
 home_address text CHECK(length(home_address)<=2000),
 phone_number text CHECK(length(phone_number)<=100),
 alternative_phone_number text CHECK(length(alternative_phone_number)<=100),
 status text NOT NULL CHECK(status IN ('active','inactive')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION protect_customer_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
  RAISE EXCEPTION 'Customer identifiers are immutable';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER customers_identity BEFORE UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION protect_customer_identity();
CREATE TRIGGER customers_updated BEFORE UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE INDEX customers_name_idx ON customers(lower(customer_name));
CREATE TABLE customer_import_sources (
 source_hash text NOT NULL CHECK(source_hash ~ '^[a-f0-9]{64}$'),
 source_row integer NOT NULL CHECK(source_row>=2),
 customer_uuid uuid NOT NULL UNIQUE REFERENCES customers(id) ON DELETE RESTRICT,
 imported_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(source_hash,source_row)
);
GRANT SELECT,INSERT,UPDATE ON customers TO satima_app;
GRANT USAGE ON SEQUENCE customer_number TO satima_app;
GRANT SELECT,INSERT ON customer_import_sources TO satima_app;
