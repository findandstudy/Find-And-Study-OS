-- Additive disposable fixture only. Never run on staging or production.
DO $$ BEGIN
 IF current_database()<>'fasos_visa_workflow_test' OR inet_server_port()<>5437
 OR current_user<>'visa_test_owner' OR to_regclass('public.visa_test_marker') IS NULL
 THEN RAISE EXCEPTION 'Wrong disposable visa stage target'; END IF;
END $$;
ALTER TABLE students ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
CREATE TABLE IF NOT EXISTS leads(id integer PRIMARY KEY,converted_student_id integer,status text,first_name text,email text,deleted_at timestamptz);
CREATE TABLE IF NOT EXISTS local_work_pipelines.cards(tenant_id uuid NOT NULL,board_id uuid NOT NULL,id uuid NOT NULL,
 document jsonb NOT NULL,revision integer NOT NULL DEFAULT 1,PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,board_id) REFERENCES local_work_pipelines.boards(tenant_id,id));
ALTER TABLE local_work_pipelines.cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE local_work_pipelines.cards FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_boundary ON local_work_pipelines.cards;
CREATE POLICY tenant_boundary ON local_work_pipelines.cards USING(tenant_id::text=current_setting('app.work_pipeline_tenant',true))
 WITH CHECK(tenant_id::text=current_setting('app.work_pipeline_tenant',true));
GRANT SELECT,INSERT,UPDATE,DELETE ON leads,local_work_pipelines.cards TO fas_app;
GRANT TRUNCATE ON leads TO fas_app;
