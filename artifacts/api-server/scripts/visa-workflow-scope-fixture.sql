-- Disposable synthetic fixture only; this is NOT a migration.
DO $$ BEGIN
 IF current_database()<>'fasos_visa_workflow_test' OR inet_server_port()<>5437 OR current_user<>'visa_test_owner' OR to_regclass('public.visa_test_marker') IS NULL THEN RAISE EXCEPTION 'Wrong disposable visa test target'; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS local_work_pipelines AUTHORIZATION visa_test_owner;
CREATE TABLE IF NOT EXISTS local_work_pipelines.boards(tenant_id uuid NOT NULL,id uuid NOT NULL,document jsonb NOT NULL,PRIMARY KEY(tenant_id,id));
ALTER TABLE local_work_pipelines.boards ENABLE ROW LEVEL SECURITY;
ALTER TABLE local_work_pipelines.boards FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_boundary ON local_work_pipelines.boards;
CREATE POLICY tenant_boundary ON local_work_pipelines.boards USING(tenant_id::text=current_setting('app.work_pipeline_tenant',true)) WITH CHECK(tenant_id::text=current_setting('app.work_pipeline_tenant',true));
GRANT USAGE ON SCHEMA local_work_pipelines TO fas_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON local_work_pipelines.boards TO fas_app;
INSERT INTO pipeline_stages(id,key,entity_type) VALUES(980051,'TEST-shared','lead'),(980052,'TEST-shared','student'),(980053,'TEST-shared','application') ON CONFLICT DO NOTHING;
