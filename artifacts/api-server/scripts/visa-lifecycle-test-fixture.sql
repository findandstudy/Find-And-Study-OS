-- Disposable fixture only. NOT a migration and never a staging data update.
DO $$ BEGIN
 IF current_database()<>'fasos_visa_workflow_test' OR inet_server_port()<>5437
 OR current_user<>'visa_test_owner' OR to_regclass('public.visa_test_marker') IS NULL
 THEN RAISE EXCEPTION 'Wrong disposable visa lifecycle target'; END IF;
END $$;
CREATE TABLE users(id integer PRIMARY KEY,role text,email text,is_active boolean,email_verified boolean,
 managing_agent_id integer,agent_staff_permissions jsonb,deleted_at timestamptz);
CREATE TABLE agents(id integer PRIMARY KEY,user_id integer,parent_agent_id integer,email text,notes text,
 status text,deleted_at timestamptz,company_name text,business_name text,logo_url text,primary_brand_color text,secondary_brand_color text);
CREATE TABLE students(id integer PRIMARY KEY,user_id integer,agent_id integer,first_name text,last_name text,email text,deleted_at timestamptz);
CREATE TABLE applications(id integer PRIMARY KEY,student_id integer,stage text,country text,university_name text,program_name text,agent_id integer,notes text,deleted_at timestamptz);
CREATE TABLE application_stage_documents(id integer PRIMARY KEY,application_id integer,stage text,file_name text,file_data text,mime_type text,valid_until timestamptz,is_missing_doc_note boolean);
CREATE TABLE documents(id integer PRIMARY KEY,student_id integer,application_id integer,name text,type text,file_data text,file_key text,file_url text,mime_type text,deleted_at timestamptz);
CREATE TABLE settings(id integer PRIMARY KEY,public_brand_name text,company_name text,pdf_logo_url text,logo_url text,pdf_primary_color text,theme_primary text,pdf_accent_color text,theme_accent text);
-- Stage activation writes an in-app notice and audit receipt in the same transaction.
ALTER TABLE users ADD COLUMN notification_preferences jsonb DEFAULT '{}';
ALTER TABLE students ADD COLUMN assigned_to_id integer;
ALTER TABLE applications ADD COLUMN assigned_to_id integer;
CREATE TABLE notification_rules(id serial PRIMARY KEY,event text UNIQUE NOT NULL,name text,description text,
 category text,channels jsonb NOT NULL,recipient_type text,recipient_roles jsonb,is_active boolean NOT NULL,
 template jsonb,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
INSERT INTO notification_rules(event,name,channels,is_active) VALUES ('visa.case_started','TEST case','["in_app"]',true);
CREATE TABLE notifications(id serial PRIMARY KEY,user_id integer NOT NULL REFERENCES users(id),type text NOT NULL,
 title text NOT NULL,body text,icon text,action_url text,data jsonb,is_read boolean DEFAULT false,
 read_at timestamptz,channel text,created_at timestamptz DEFAULT now());
CREATE TABLE audit_logs(id serial PRIMARY KEY,user_id integer,action text,resource text,resource_id integer,
 changes text,ip_address text,created_at timestamptz DEFAULT now());
GRANT SELECT ON notification_rules TO fas_app;
GRANT SELECT,INSERT,TRUNCATE ON notifications,audit_logs TO fas_app;
GRANT USAGE ON SEQUENCE notifications_id_seq,audit_logs_id_seq TO fas_app;
GRANT SELECT,INSERT,UPDATE ON users,agents,students,applications,application_stage_documents,documents,settings TO fas_app;
GRANT TRUNCATE ON users,agents,students,applications,application_stage_documents,documents,settings TO fas_app;
