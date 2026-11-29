-- Disposable synthetic catalog only. Never run as a staging migration.
DO $$ BEGIN
 IF current_database()<>'fasos_visa_workflow_test' OR inet_server_port()<>5437 OR current_user<>'visa_test_owner' OR to_regclass('public.visa_test_marker') IS NULL THEN RAISE EXCEPTION 'Wrong disposable visa test target'; END IF;
END $$;
CREATE TABLE IF NOT EXISTS countries(id integer PRIMARY KEY,name text NOT NULL,code text NOT NULL,is_active boolean NOT NULL);
CREATE TABLE IF NOT EXISTS universities(id integer PRIMARY KEY,country text NOT NULL,is_active boolean NOT NULL,status text NOT NULL);
CREATE TABLE IF NOT EXISTS programs(id integer PRIMARY KEY,university_id integer NOT NULL,is_active boolean NOT NULL,quota integer);
GRANT SELECT,UPDATE ON countries,universities,programs TO fas_app;
INSERT INTO countries VALUES(1,'Türkiye','TR',true),(2,'Canada','CA',true),(3,'France','FR',true),(4,'Germany','DE',false) ON CONFLICT DO NOTHING;
INSERT INTO universities VALUES(1,'Turkey',true,'open'),(2,'CA',true,'open'),(3,'France',true,'closed'),(4,'Germany',true,'open'),(5,'France',true,'open'),(6,'Türkiye',false,'open') ON CONFLICT DO NOTHING;
INSERT INTO programs VALUES(1,1,true,null),(2,2,true,5),(3,3,true,5),(4,4,true,5),(5,5,false,5),(6,5,true,0),(7,6,true,5) ON CONFLICT DO NOTHING;
