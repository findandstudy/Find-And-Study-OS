-- One-time, operator-approved staging repair. No implicit branch defaults.
-- Run with psql -X -v ON_ERROR_STOP=1. Preview rolls back unless explicitly confirmed.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';
SET LOCAL search_path = pg_catalog, public;
DO $guard$
BEGIN
  IF current_database() <> 'fasos_staging' THEN
    RAISE EXCEPTION 'Unexpected database';
  END IF;
END $guard$;

LOCK TABLE branches, agents, agent_branches, users, leads, students, applications IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT FROM branches WHERE id=3 AND name='Find And Study' AND city='Istanbul' AND archived_at IS NULL)
    OR EXISTS (SELECT FROM audit_logs WHERE action='staging_main_branch_assignment_20261214')
    OR (SELECT count(*) FROM agent_branches WHERE branch_id=1) <> 1 THEN
    RAISE EXCEPTION 'Unexpected branch state or repair already applied';
  END IF;
END $guard$;

CREATE TEMP TABLE branch_receipts (resource text, id integer, PRIMARY KEY(resource,id)) ON COMMIT DROP;

WITH moved AS (
  UPDATE users SET branch_id=3, updated_at=now()
  WHERE branch_id IS NULL AND deleted_at IS NULL AND is_active
    AND role IN ('admin','manager','staff','consultant','editor','accountant')
  RETURNING id
) INSERT INTO branch_receipts SELECT 'user', id FROM moved;

WITH moved AS (
  INSERT INTO agent_branches(agent_id, branch_id)
  SELECT a.id, 3 FROM agents a WHERE a.deleted_at IS NULL AND a.status='active'
    AND NOT EXISTS (SELECT FROM agent_branches b WHERE b.agent_id=a.id)
  RETURNING agent_id
) INSERT INTO branch_receipts SELECT 'agent', agent_id FROM moved;

WITH moved AS (
  UPDATE leads SET branch_id=3, updated_at=now() WHERE deleted_at IS NULL AND branch_id IS NULL
  RETURNING id
) INSERT INTO branch_receipts SELECT 'lead', id FROM moved;

WITH moved AS (
  UPDATE students SET branch_id=3, updated_at=now() WHERE deleted_at IS NULL AND branch_id IS NULL
  RETURNING id
) INSERT INTO branch_receipts SELECT 'student', id FROM moved;

WITH moved AS (
  UPDATE applications a SET branch_id=3, updated_at=now()
  FROM students s WHERE s.id=a.student_id AND s.deleted_at IS NULL AND s.branch_id=3
    AND a.deleted_at IS NULL AND a.branch_id IS NULL
  RETURNING a.id
) INSERT INTO branch_receipts SELECT 'application', id FROM moved;

DO $guard$
BEGIN
  IF (SELECT count(*) FROM branch_receipts WHERE resource='user') <> 10
    OR (SELECT count(*) FROM branch_receipts WHERE resource='agent') <> 9
    OR (SELECT count(*) FROM branch_receipts WHERE resource='lead') <> 24
    OR (SELECT count(*) FROM branch_receipts WHERE resource='student') <> 27
    OR (SELECT count(*) FROM branch_receipts WHERE resource='application') <> 23
    OR EXISTS (SELECT FROM applications WHERE deleted_at IS NULL AND branch_id IS NULL)
    OR EXISTS (
      SELECT FROM (
        SELECT agent_id,branch_id FROM students WHERE deleted_at IS NULL
        UNION ALL SELECT agent_id,branch_id FROM applications WHERE deleted_at IS NULL
        UNION ALL SELECT agent_id,branch_id FROM leads WHERE deleted_at IS NULL
        UNION ALL SELECT a.parent_agent_id,b.branch_id FROM agents a JOIN agent_branches b ON b.agent_id=a.id
          WHERE a.deleted_at IS NULL AND a.status='active'
      ) r WHERE r.agent_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM agent_branches b WHERE b.agent_id=r.agent_id AND b.branch_id=r.branch_id
      )
    ) THEN RAISE EXCEPTION 'Unexpected repair counts or incompatible agency links';
  END IF;
END $guard$;

INSERT INTO audit_logs(action, resource, resource_id, changes)
SELECT 'staging_main_branch_assignment_20261214',resource,id,
       json_build_object('previousBranchId',NULL,'branchId',3,'source','operator-approved')::text
FROM branch_receipts;

SELECT resource, count(*) AS assigned FROM branch_receipts GROUP BY resource ORDER BY resource;
\if :{?confirm_staging_branch_3}
  \if :confirm_staging_branch_3
    COMMIT;
  \else
    ROLLBACK;
  \endif
\else
  ROLLBACK;
\endif
