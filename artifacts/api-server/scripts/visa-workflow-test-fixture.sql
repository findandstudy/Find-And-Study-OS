-- Only the separate disposable DB. Refuse any staging/production target.
DO $$ BEGIN
  IF current_database()<>'fasos_visa_workflow_test' OR inet_server_port()<>5437
    OR current_user<>'visa_test_owner' THEN RAISE EXCEPTION 'Wrong fixture target'; END IF;
END $$;
CREATE TABLE public.visa_test_marker (disposable boolean NOT NULL DEFAULT true);
CREATE TABLE public.sessions (sid varchar PRIMARY KEY, sess jsonb NOT NULL, expire timestamp NOT NULL, user_id integer);
CREATE TABLE public.pipeline_stages (id serial PRIMARY KEY, key text NOT NULL, entity_type text NOT NULL);
INSERT INTO public.pipeline_stages(key,entity_type) VALUES('final_acceptance','application'),('visa_ready','application');
CREATE TABLE public.channel_accounts (id integer PRIMARY KEY, channel text, is_active boolean,provider text,metadata jsonb,external_account_id text);
CREATE TABLE public.message_templates (id integer PRIMARY KEY, channel text, is_active boolean,approval_status text,external_template_name text,content text,variables jsonb);
CREATE TABLE public.message_template_email_versions (id integer PRIMARY KEY, template_id integer, status text,variables jsonb);
INSERT INTO public.channel_accounts VALUES(1,'email',true,'smtp','{"emailSender":{"verified":true}}',null),(3,'whatsapp',true,'zernio','{}','TEST-SENDER');
INSERT INTO public.message_templates VALUES(2,'email',true,'approved',null,'TEST notification','[]'),(4,'whatsapp',true,'approved','test_visa','TEST notification','[]');
INSERT INTO public.message_template_email_versions VALUES(2,2,'approved','[]');
GRANT SELECT,INSERT,UPDATE,DELETE ON public.sessions TO fas_app;
GRANT SELECT ON public.visa_test_marker,public.pipeline_stages,public.channel_accounts,public.message_templates,public.message_template_email_versions TO fas_app;
