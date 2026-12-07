BEGIN;
SET LOCAL lock_timeout = '3s';
SELECT pg_advisory_xact_lock(hashtextextended('fas-staging-crm-campaign-uat', 0));

DO $seed$
DECLARE
  maker integer;
  checker integer;
  email_template integer;
  email_version integer;
  whatsapp_template integer;
  email_sender integer;
  whatsapp_sender integer;
  test_lead integer;
  test_student integer;
  test_application integer;
  test_agent integer;
BEGIN
  IF current_database() <> 'fasos_staging' THEN
    RAISE EXCEPTION 'CRM UAT requires the staging database';
  END IF;

  IF EXISTS (SELECT 1 FROM channel_accounts WHERE external_account_id IN (
    'fas-staging-crm-uat-email', 'fas-staging-crm-uat-whatsapp'
  )) THEN
    RAISE EXCEPTION 'CRM UAT sender fixture already exists';
  END IF;

  INSERT INTO users (email, first_name, last_name, role, is_active)
    VALUES ('crm-uat-maker@example.invalid', 'TEST CRM UAT', 'Maker', 'admin', false)
    RETURNING id INTO maker;
  INSERT INTO users (email, first_name, last_name, role, is_active)
    VALUES ('crm-uat-checker@example.invalid', 'TEST CRM UAT', 'Checker', 'admin', false)
    RETURNING id INTO checker;

  INSERT INTO channel_accounts (channel, display_name, external_account_id, provider, metadata)
    VALUES ('email', 'TEST · Staging Email · No delivery', 'fas-staging-crm-uat-email', 'smtp',
      jsonb_build_object('emailSender', jsonb_build_object('revision', 1,
        'fromEmail', 'crm-uat-sender@example.invalid', 'fromName', 'Staging Email Test', 'replyTo', '',
        'verified', true, 'createdById', maker, 'lastChangedById', maker, 'approvedById', checker)))
    RETURNING id INTO email_sender;
  INSERT INTO channel_accounts (channel, display_name, external_account_id, provider)
    VALUES ('whatsapp', 'TEST · Staging WhatsApp · No delivery', 'fas-staging-crm-uat-whatsapp', 'zernio')
    RETURNING id INTO whatsapp_sender;

  INSERT INTO message_templates (name, channel, content, external_template_name, created_by_id)
    VALUES ('TEST · Staging Email · No delivery', 'email', '<p>Staging queue test.</p>', 'fas_staging_crm_uat_email', maker)
    RETURNING id INTO email_template;
  INSERT INTO message_template_email_versions (template_id, version, subject, content, language, created_by_id)
    VALUES (email_template, 1, 'Staging queue test', '<p>Staging queue test.</p>', 'en', maker)
    RETURNING id INTO email_version;
  UPDATE message_template_email_versions SET status = 'review' WHERE id = email_version;
  UPDATE message_template_email_versions SET status = 'approved', approved_by_id = checker, approved_at = now()
    WHERE id = email_version;
  INSERT INTO message_templates (name, channel, content, external_template_name, approval_status, created_by_id)
    VALUES ('TEST · Staging WhatsApp · No delivery', 'whatsapp', 'Staging queue test.', 'fas_staging_crm_uat_whatsapp', 'approved', maker)
    RETURNING id INTO whatsapp_template;

  INSERT INTO leads (first_name, last_name, email, phone, phone_e164)
    VALUES ('TEST CRM UAT', 'Lead', 'crm-uat-lead@example.invalid', '+12025550191', '+12025550191')
    RETURNING id INTO test_lead;
  INSERT INTO students (first_name, last_name, email, phone, phone_e164)
    VALUES ('TEST CRM UAT', 'Student', 'crm-uat-student@example.invalid', '+12025550192', '+12025550192')
    RETURNING id INTO test_student;
  INSERT INTO applications (student_id, university_name, program_name)
    VALUES (test_student, 'TEST CRM UAT University', 'TEST CRM UAT Programme')
    RETURNING id INTO test_application;
  INSERT INTO agents (first_name, last_name, email, phone, phone_e164, company_name)
    VALUES ('TEST CRM UAT', 'Agent', 'crm-uat-agent@example.invalid', '+12025550193', '+12025550193', 'TEST CRM UAT Agency')
    RETURNING id INTO test_agent;

  INSERT INTO audit_logs (user_id, action, resource, resource_id, changes)
    VALUES (checker, 'message_campaign.uat_fixture_seed', 'message_template', email_template,
      jsonb_build_object('testOnly', true, 'emailVersionId', email_version, 'whatsappTemplateId', whatsapp_template,
        'emailSenderId', email_sender, 'whatsappSenderId', whatsapp_sender)::text);

  RAISE NOTICE 'CRM_UAT_SEEDED lead=% student=% application=% agent=%', test_lead, test_student, test_application, test_agent;
END
$seed$;
COMMIT;
