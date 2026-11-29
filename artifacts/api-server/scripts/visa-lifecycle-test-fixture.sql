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
GRANT SELECT,INSERT,UPDATE ON users,agents,students,applications,application_stage_documents,documents,settings TO fas_app;
GRANT TRUNCATE ON users,agents,students,applications,application_stage_documents,documents,settings TO fas_app;
