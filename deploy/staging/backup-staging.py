#!/usr/bin/env python3
"""Staging-only backup + optional isolated restore. Never restores a live DB.

Raw dump/manifests stay root-private. Only six bounded aggregate fields are
published to the application's read-only health-evidence mount. No retention
deletion, production target, provider send or credential output is supported.
"""
import argparse, datetime, hashlib, json, os, pathlib, re, selectors, subprocess, sys, time, uuid

BASE = pathlib.Path('/opt/findandstudy-staging')
DB = 'findandstudy-staging-db-1'
PG_IMAGE = 'postgres:16.15@sha256:e17e86066e5ef83e0952a9347f5c792b7ece00972e2aa787a6986f471b3dd3d5'
TABLES = ('public.settings','public.integrations','public.students','public.applications',
          'public.documents','public.commissions','public.agents','public.users',
          'public.application_stage_documents','visa_preparation.workflow_states')

def run(args, **kw):
    return subprocess.run(args, check=True, timeout=120, **kw)

def iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')

def read_line(process):
    with selectors.DefaultSelector() as selector:
        selector.register(process.stdout, selectors.EVENT_READ)
        if not selector.select(15): raise RuntimeError('Snapshot response timeout')
        value = process.stdout.readline(4096).strip()
    if not value: raise RuntimeError('Snapshot connection closed')
    return value

def sql_hash(table):
    assert table in TABLES
    return "SELECT count(*)::text||':'||md5(COALESCE(string_agg(h,'' ORDER BY h),'')) FROM (SELECT md5(row_to_json(t)::text) h FROM "+table+" t) s;\n"

def atomic_json(path, value, mode):
    temp = path.with_name(path.name+'.'+uuid.uuid4().hex+'.tmp')
    with temp.open('x', encoding='utf-8') as stream:
        os.chmod(temp, mode); json.dump(value, stream); stream.flush(); os.fsync(stream.fileno())
    os.replace(temp, path)

def main(restore_test=False):
    if sys.platform != 'linux' or os.geteuid() != 0: raise RuntimeError('Linux operator required')
    if BASE.is_symlink() or BASE.resolve() != BASE: raise RuntimeError('Unexpected staging base')
    # Exact fixed container and database; no caller-supplied DB URL or target.
    inspected = json.loads(run(['docker','inspect',DB],capture_output=True,text=True).stdout)[0]
    if inspected['Name'] != '/'+DB or inspected['State']['Status'] != 'running': raise RuntimeError('Staging DB unavailable')
    backup_dir = BASE/'backups'; evidence_dir = BASE/'health-evidence'
    for folder,mode in ((backup_dir,0o700),(evidence_dir,0o755)):
        if folder.is_symlink(): raise RuntimeError('Symlink directory refused')
        folder.mkdir(mode=mode,exist_ok=True); os.chmod(folder,mode)
    token = uuid.uuid4().hex
    stem = 'staging-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+token[:8]
    dump = backup_dir/(stem+'.dump'); part=backup_dir/(stem+'.part')
    command = ['docker','exec','-i',DB,'sh','-c','exec psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d fasos_staging']
    snapshot_process = subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
    source_hashes = {}; source_roles = []
    try:
        snapshot_process.stdin.write('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_export_snapshot();\n'); snapshot_process.stdin.flush()
        snapshot=read_line(snapshot_process)
        if not re.fullmatch(r'[0-9A-Fa-f]+-[0-9A-Fa-f]+-[0-9]+',snapshot): raise RuntimeError('Invalid exported snapshot')
        snapshot_process.stdin.write("SELECT COALESCE(json_agg(rolname ORDER BY rolname),'[]'::json) FROM pg_roles WHERE rolname NOT LIKE 'pg_%' AND rolname<>'postgres';\n");snapshot_process.stdin.flush()
        source_roles=json.loads(read_line(snapshot_process))
        if not isinstance(source_roles,list) or len(source_roles)>100 or any(not isinstance(r,str) or len(r.encode())>63 for r in source_roles):raise RuntimeError('Invalid fixture role inventory')
        # Keep psql stdout reads separate so its buffered reader cannot hide the
        # next response from the selector while gathering the frozen hashes.
        for table in TABLES:
            snapshot_process.stdin.write(sql_hash(table));snapshot_process.stdin.flush()
            value=read_line(snapshot_process)
            if not re.fullmatch(r'[0-9]+:[0-9a-f]{32}',value): raise RuntimeError('Invalid snapshot hash')
            source_hashes[table]=value
        with part.open('xb') as stream:
            os.chmod(part,0o600)
            run(['docker','exec',DB,'sh','-c','exec pg_dump -Fc --no-owner --no-acl --snapshot="$1" -U "$POSTGRES_USER" -d fasos_staging','sh',snapshot],stdout=stream,stderr=subprocess.DEVNULL)
            stream.flush();os.fsync(stream.fileno())
        with part.open('rb') as stream:
            run(['docker','exec','-i',DB,'pg_restore','--list'],stdin=stream,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        os.replace(part,dump)
    finally:
        try: snapshot_process.communicate('ROLLBACK;\n\\q\n',timeout=5)
        except (subprocess.TimeoutExpired,BrokenPipeError): snapshot_process.kill();snapshot_process.wait(timeout=5)
    sha=hashlib.file_digest(dump.open('rb'),'sha256').hexdigest()
    manifest={'schemaVersion':1,'createdAt':iso(),'sha256':sha,'bytes':dump.stat().st_size,'sourceTableHashes':source_hashes,'restoreRoleNames':source_roles}
    atomic_json(backup_dir/(stem+'.json'),manifest,0o600)
    entries=[]
    scan_start=time.monotonic()
    with os.scandir(backup_dir) as scan:
        for index,entry in enumerate(scan):
            if index>=2000 or time.monotonic()-scan_start>1.5:raise RuntimeError('Backup scan budget exceeded')
            if entry.is_file(follow_symlinks=False) and entry.name.endswith('.dump'):entries.append(entry.name)
    observed=iso()
    atomic_json(evidence_dir/'backups.json',{'schemaVersion':1,'observedAt':observed,'count':len(entries),
        'latestAt':datetime.datetime.fromtimestamp(dump.stat().st_mtime,datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z'),
        'latestSizeBytes':dump.stat().st_size,'latestSha256':sha},0o644)
    print(json.dumps({'backup':'PASS','bytes':dump.stat().st_size,'sha256':sha,'frozenTables':len(source_hashes)}),flush=True)
    if not restore_test:return
    name='fasos-staging-restore-'+token[:12];started=time.monotonic()
    try:
        run(['docker','run','-d','--name',name,'--label','fas.staging.restore='+token,'--network','none',
             '--memory','1536m','--cpus','1','--pids-limit','128','--tmpfs','/var/lib/postgresql/data:rw,size=768m',
             '-e','POSTGRES_HOST_AUTH_METHOD=trust',PG_IMAGE,'postgres','-c','listen_addresses='],stdout=subprocess.DEVNULL)
        for _ in range(30):
            ready=subprocess.run(['docker','exec',name,'pg_isready','-U','postgres'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5)
            if ready.returncode==0:break
            time.sleep(1)
        else:raise RuntimeError('Restore fixture did not start')
        run(['docker','exec',name,'createdb','-U','postgres','staging_restore_test'])
        # Policy principals must exist for schema restore. In this network-none
        # fixture they are inert NOLOGIN stubs, never copied grants/passwords.
        for role in source_roles:
            quoted='"'+role.replace('"','""')+'"'
            run(['docker','exec',name,'psql','-X','-v','ON_ERROR_STOP=1','-U','postgres','-d','staging_restore_test','-c',
                 'CREATE ROLE '+quoted+' NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE'],stdout=subprocess.DEVNULL)
        with dump.open('rb') as stream:
            run(['docker','exec','-i',name,'pg_restore','--exit-on-error','--no-owner','--no-acl','-U','postgres','-d','staging_restore_test'],stdin=stream,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        restored={}
        for table in TABLES:
            restored[table]=run(['docker','exec',name,'psql','-X','-A','-t','-v','ON_ERROR_STOP=1','-U','postgres','-d','staging_restore_test','-c',sql_hash(table)],capture_output=True,text=True).stdout.strip()
        if restored!=source_hashes:raise RuntimeError('Restored data does not match exported snapshot')
        proof={'schemaVersion':1,'kind':'isolated-database-restore','completedAt':iso(),'backupSha256':sha,
               'protectedTablesMatched':len(TABLES),'elapsedSeconds':round(time.monotonic()-started,2),
               'network':'none','storageRestoreTested':False,'offsiteVerified':False}
        atomic_json(backup_dir/(stem+'.restore.json'),proof,0o600);print(json.dumps(proof),flush=True)
    finally:
        check=subprocess.run(['docker','inspect','-f','{{index .Config.Labels "fas.staging.restore"}}',name],capture_output=True,text=True,timeout=10)
        if check.returncode==0 and check.stdout.strip()==token:
            run(['docker','rm','-f',name],stdout=subprocess.DEVNULL)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--restore-test',action='store_true');args=parser.parse_args()
    os.umask(0o077)
    try:main(args.restore_test)
    except Exception as error:
        print(json.dumps({'status':'FAIL','code':type(error).__name__,'reason':str(error)[:200]}),file=sys.stderr);sys.exit(1)
