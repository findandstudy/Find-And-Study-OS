-- One private pipeline per event. No backfill and no changes to CRM entities.
CREATE TABLE local_work_pipelines.events (
  tenant_id uuid NOT NULL, id uuid NOT NULL, branch_id integer NOT NULL REFERENCES public.branches(id),
  starts_at timestamptz NOT NULL, settings jsonb NOT NULL,
  assets jsonb NOT NULL DEFAULT '[]', revision integer NOT NULL DEFAULT 1, updated_by integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant_id,id),
  FOREIGN KEY (tenant_id,id) REFERENCES local_work_pipelines.boards(tenant_id,id)
);
CREATE INDEX event_schedule ON local_work_pipelines.events(tenant_id,starts_at);
CREATE TABLE local_work_pipelines.event_responses (
  tenant_id uuid NOT NULL, event_id uuid NOT NULL, user_id integer NOT NULL,
  card_id uuid NOT NULL, answer boolean NOT NULL, attended boolean,
  email_opt_in boolean NOT NULL, wa_opt_in boolean NOT NULL,
  responded_at timestamptz NOT NULL DEFAULT now(), recorded_by integer, recorded_at timestamptz,
  PRIMARY KEY(tenant_id,event_id,user_id), UNIQUE(tenant_id,card_id),
  FOREIGN KEY (tenant_id,event_id) REFERENCES local_work_pipelines.events(tenant_id,id),
  FOREIGN KEY (tenant_id,card_id) REFERENCES local_work_pipelines.cards(tenant_id,id)
);
CREATE TABLE local_work_pipelines.event_reminders (
  tenant_id uuid NOT NULL, event_id uuid NOT NULL, user_id integer NOT NULL,
  starts_at timestamptz NOT NULL, channel text NOT NULL CHECK(channel IN ('email','whatsapp')),
  minutes integer NOT NULL CHECK(minutes>0), request_id uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('claimed','queued','blocked')), created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,event_id,user_id,starts_at,channel,minutes),
  FOREIGN KEY(tenant_id,event_id,user_id) REFERENCES local_work_pipelines.event_responses(tenant_id,event_id,user_id)
);
DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['events','event_responses','event_reminders'] LOOP
    EXECUTE format('ALTER TABLE local_work_pipelines.%I ENABLE ROW LEVEL SECURITY',tab);
    EXECUTE format('ALTER TABLE local_work_pipelines.%I FORCE ROW LEVEL SECURITY',tab);
    EXECUTE format('CREATE POLICY tenant_boundary ON local_work_pipelines.%I USING (tenant_id::text=current_setting(''app.work_pipeline_tenant'',true)) WITH CHECK (tenant_id::text=current_setting(''app.work_pipeline_tenant'',true))',tab);
    EXECUTE format('GRANT SELECT,INSERT,UPDATE ON local_work_pipelines.%I TO fas_app',tab);
  END LOOP;
END $$;
