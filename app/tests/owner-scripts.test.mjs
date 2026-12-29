// Owner-run imports and recovery, tested end to end in a temporary database.
// Requires TEST_OWNER_DATABASE_URL for a disposable PostgreSQL server; synthetic data only.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {PDFDocument} from 'pdf-lib';
import {spawnSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {importFarmerSupply,supplyRelation} from '../farmer-supply.mjs';
import {PersistentSessionStore,credentialFingerprint} from '../security.mjs';
import {dailyReportsRoutes} from '../daily-reports.mjs';

const ownerUrl=process.env.TEST_OWNER_DATABASE_URL,options={skip:!ownerUrl};
const name='satima_scripts_'+randomBytes(4).toString('hex');
let admin,db,dir,url;
before(async()=>{
 if(!ownerUrl)return;
 if(!['localhost','127.0.0.1'].includes(new URL(ownerUrl).hostname))throw new Error('Owner script tests only run against a local server.');
 admin=new pg.Client({connectionString:ownerUrl});await admin.connect();await admin.query(`CREATE DATABASE ${name}`);
 url=new URL(ownerUrl);url.pathname='/'+name;url=url.toString();
 db=new pg.Client({connectionString:url});await db.connect();
 const migrations=new URL('../../database/migrations/',import.meta.url);
 for(const file of (await readdir(migrations)).filter(f=>f.endsWith('.sql')).sort())await db.query(await readFile(new URL(file,migrations),'utf8'));
 dir=await mkdtemp(join(tmpdir(),'satima-owner-test-'));
});
after(async()=>{await db?.end();if(admin){await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);await admin.end();}if(dir)await rm(dir,{recursive:true,force:true});});
const run=(script,...args)=>spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/'+script,import.meta.url)),...args],{cwd:dir,env:{...process.env,ADMIN_DATABASE_URL:url},encoding:'utf8'});
const hash=value=>createHash('sha256').update(value).digest('hex');
const farmer=(full_name,phone)=>db.query("INSERT INTO farmers(full_name,primary_phone,registered_by) VALUES($1,$2,'TEST') RETURNING id",[full_name,phone]).then(r=>r.rows[0].id);

test('supply imports keep other months and revise only the same person and date',options,async()=>{
 const a=await farmer('TEST SUPPLY A','0711000001'),b=await farmer('TEST SUPPLY B','0711000002');
 const row=(source_row,letter,phone,supply_date,quantity_liters)=>({source_row,source_name:'TEST SUPPLY '+letter,source_phone:phone,source_category:'Others',supply_date,quantity_liters,original_value:''});
 const go=(key,rows,extra={})=>importFarmerSupply(db,rows,{sourceFilename:key,sourceHash:hash(key),normalizedHash:hash(key),mode:'apply',...extra});
 const current=()=>db.query("SELECT farmer_id,supply_date::text AS day,quantity_liters::float8 AS liters,revision FROM farmer_supply_history WHERE is_current ORDER BY 2,3").then(r=>r.rows);
 const october=[row(2,'A','0711000001','2026-10-05','10'),row(3,'B','0711000002','2026-10-05','11')];
 assert.equal((await go('october',october)).inserted,2);
 // Same row numbers, another month: October must remain.
 assert.equal((await go('november',[row(2,'A','0711000001','2026-11-05','20'),row(3,'B','0711000002','2026-11-05','21')])).inserted,2);
 assert.deepEqual((await current()).map(r=>[r.day,r.liters]),[['2026-10-05',10],['2026-10-05',11],['2026-11-05',20],['2026-11-05',21]]);
 // Same date and row number, different person: nobody is displaced.
 const c=await farmer('TEST SUPPLY C','0711000003');
 await go('other-route',[row(2,'C','0711000003','2026-11-05','30')]);assert.equal((await current()).length,5);
 // A correction needs a reason, keeps the old value and increments the revision, even if rows moved.
 const corrected=[row(9,'A','0711000001','2026-11-05','25'),row(3,'B','0711000002','2026-11-05','21')];
 await assert.rejects(go('correction',corrected),/revision-reason/);
 const result=await go('correction',corrected,{revisionReason:'Corrected November sheet'});
 assert.equal(result.revised,1);assert.equal(result.unchanged,1);
 const fixed=(await current()).find(r=>r.farmer_id===a&&r.day==='2026-11-05');assert.equal(fixed.liters,25);assert.equal(fixed.revision,2);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM farmer_supply_history WHERE farmer_id=$1 AND NOT is_current',[a])).rows[0].n,1);
 assert.equal((await go('october',october)).already_imported,true);assert.equal((await current()).length,5);
 await assert.rejects(go('repeated',[row(2,'B','0711000002','2026-12-05','1'),row(3,'B','0711000002','2026-12-05','2')]),/conflicting source row/);
 assert.ok(b&&c);
});
test('supply rows with a known name but a different phone go to review',options,async()=>{
 await farmer('TEST SHARED NAME','0711000010');
 const preview=phone=>importFarmerSupply(db,[{source_row:2,source_name:'Test Shared Name',source_phone:phone,source_category:'Others',supply_date:'2026-10-06',quantity_liters:'5'}],{sourceHash:hash('x'),normalizedHash:hash('x')}).then(r=>r.planned[0].match_status);
 assert.equal(await preview('0799999999'),'review');assert.equal(await preview(''),'matched');assert.equal(await preview('+254711000010'),'matched');
});
test('distributor synchronization stores the lines person and phone in their own fields',options,async()=>{
 await db.query("INSERT INTO distributors(name,record_type,source_sha256) VALUES('TESTDIST','distributor',repeat('a',64))");
 await db.query("INSERT INTO distributors(name,record_type,parent_id,source_sha256) SELECT 'TEST STORE','store',id,repeat('a',64) FROM distributors WHERE name='TESTDIST'");
 await writeFile(join(dir,'d.csv'),'Distributor,Store,Lines Person,Lines Person Phone\nTESTDIST,TEST STORE,Fictional Person,0700000009\n');
 for(const mode of ['check','apply']){const result=run('sync-distributor-stores.mjs',mode,'d.csv','d.plan');assert.equal(result.status,0,result.stderr);}
 assert.deepEqual((await db.query("SELECT lines_person_name,phone_number FROM distributors WHERE name='TEST STORE'")).rows[0],{lines_person_name:'Fictional Person',phone_number:'0700000009'});
});
test('master synchronization adds an unregistered farmer without a Farmer ID',options,async()=>{
 await writeFile(join(dir,'f.csv'),'full_name,primary_phone,category\nTEST MASTER ADD,0722000111,Others\n');
 for(const mode of ['preview','apply']){const result=run('sync-master.mjs',mode,'farmers','f.csv','f.plan');assert.equal(result.status,0,result.stderr);}
 assert.deepEqual((await db.query("SELECT customer_id,registration_status FROM farmers WHERE full_name='TEST MASTER ADD'")).rows[0],{customer_id:null,registration_status:'not_registered'});
});
test('a complete paper form creates a profile for review and can be re-run',options,async()=>{
 const pdf=await PDFDocument.create();for(let i=0;i<8;i++)pdf.addPage();const bytes=Buffer.from(await pdf.save());await writeFile(join(dir,'forms.pdf'),bytes);
 const form=(i,extra={})=>({page_start:i*2+1,page_end:i*2+2,full_name:'TEST FORM '+i,primary_phone:'073300000'+i,action:'hold',...extra});
 const manifest={batch_id:'BATCH-TEST',batch_name:'Test',original_filename:'forms.pdf',document_path:'forms.pdf',document_sha256:hash(bytes),forms:[form(0,{action:'create',registration_date:'01/10/2026',registered_by:'TEST OFFICER',gender:'female',gender_source:'registration_document',date_of_birth:'02/03/1980'}),form(1),form(2),form(3)]};
 await writeFile(join(dir,'m.json'),JSON.stringify(manifest));
 let result=run('import-registration-forms.mjs','m.json','apply');assert.equal(result.status,0,result.stderr);
 const {rows:[saved]}=await db.query("SELECT f.registration_status,f.customer_id,f.gender,f.gender_verified_at IS NOT NULL AS dated,f.date_of_birth::text AS dob,s.raw_transcription->>'registration_date' AS form_date FROM farmers f JOIN farmer_registration_sources s ON s.farmer_id=f.id WHERE f.full_name='TEST FORM 0'");
 assert.deepEqual(saved,{registration_status:'review_required',customer_id:null,gender:'female',dated:true,dob:'1980-03-02',form_date:'01/10/2026'});
 result=run('import-registration-forms.mjs','m.json','apply');assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/already_applied/);
});
test('Daily Reports returns calendar dates from PostgreSQL and loads its renderer',options,async()=>{
 await db.query("INSERT INTO daily_report_imports(id,source_shas,row_counts,expected_control_totals,importer_version,actor) VALUES('t','{}','{}','{}','1','t')");
 await db.query("INSERT INTO daily_report_days(operational_date,report_type,validation_status,import_id,overall_litres_calculated) VALUES('2026-10-05','EOD','OK','t',15)");
 await db.query("INSERT INTO daily_report_home_monthly(import_id,month,home_deliveries) VALUES('t','2026-10-01',3)");
 const call=async(path)=>{let body='';const res={setHeader(){},writeHead(){},end(value){body=String(value);}};await dailyReportsRoutes({method:'GET'},res,path,new URL(path,'http://satima.test'),{pool:db,role:'administrator'});return body;};
 const data=JSON.parse(await call('/api/daily-reports'));
 assert.equal(data.days[0].date,'2026-10-05');assert.equal(data.homeMonthly[0].month,'2026-10');assert.equal(data.calculations.monthly.at(-1).totalLitres,15);
 assert.match(await call('/api/daily-reports/export.csv'),/"2026-10-05"/);
 const page=await call('/daily-reports');assert.ok(page.indexOf('src="/daily-reports.js"')>0&&page.indexOf('src="/daily-reports.js"')<page.indexOf('src="/api/daily-reports/daily-reports.js"'));
 const response=await fetch(`http://127.0.0.1:${process.env.CMS_PORT}/daily-reports.js`);assert.equal(response.status,200);assert.match(await response.text(),/mountDailyReports/);
});
test('the recovery grants file restores exactly the privileges the migrations give',options,async()=>{
 const snapshot=async()=>(await db.query(`SELECT c.relname,'' AS col,a.privilege_type AS p FROM pg_class c,aclexplode(c.relacl) a WHERE c.relnamespace='public'::regnamespace AND a.grantee='satima_app'::regrole
  UNION ALL SELECT c.relname,t.attname,a.privilege_type FROM pg_class c JOIN pg_attribute t ON t.attrelid=c.oid,aclexplode(t.attacl) a WHERE c.relnamespace='public'::regnamespace AND a.grantee='satima_app'::regrole ORDER BY 1,2,3`)).rows;
 const expected=await snapshot();assert.ok(expected.length>50);
 await db.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM satima_app');await db.query('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM satima_app');
 assert.equal((await snapshot()).length,0);
 for(let i=0;i<2;i++)await db.query(await readFile(new URL('../../database/grants/satima_app.sql',import.meta.url),'utf8'));
 assert.deepEqual(await snapshot(),expected);
});

const supply=(key,rows,extra={})=>importFarmerSupply(db,rows,{sourceFilename:key,sourceHash:hash(key),normalizedHash:hash(key),mode:'apply',...extra});
const supplyRow=(source_row,source_name,source_phone,supply_date,quantity_liters)=>({source_row,source_name,source_phone,source_category:'Others',supply_date,quantity_liters,original_value:''});
test('a reused phone number never moves supply history between farmers',options,async()=>{
 const a=await farmer('TEST REUSE A','0711000020');await supply('reuse-a',[supplyRow(2,'TEST REUSE A','0711000020','2026-09-01','16')]);
 await db.query("UPDATE farmers SET primary_phone='0711000021' WHERE id=$1",[a]);const b=await farmer('TEST REUSE B','0711000020');
 const reused=[supplyRow(5,'TEST REUSE B','0711000020','2026-09-01','9')];
 assert.equal((await supply('reuse-b',reused,{mode:'preview'})).planned[0].action,'conflict');
 await assert.rejects(supply('reuse-b',reused,{revisionReason:'Generic correction'}),/conflicting source row/);
 const {rows}=await db.query("SELECT farmer_id,quantity_liters::float8 AS liters FROM farmer_supply_history WHERE is_current AND supply_date='2026-09-01'");assert.deepEqual(rows,[{farmer_id:a,liters:16}]);
 // The old holder's name with the reassigned phone must not be credited to the new holder.
 const stale=(await supply('reuse-c',[supplyRow(2,'TEST REUSE A','0711000020','2026-09-02','7')],{mode:'preview'})).planned[0];assert.equal(stale.match_status,'review');assert.equal(stale.farmer_id,null);
 // Without the disputed phone, B is a separate person and both records stand.
 await supply('reuse-d',[supplyRow(5,'TEST REUSE B','','2026-09-01','9')]);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM farmer_supply_history WHERE is_current AND supply_date='2026-09-01' AND farmer_id=ANY($1::uuid[])",[[a,b]])).rows[0].n,2);
});
test('a blank cell erases a recorded quantity only when that row is confirmed',options,async()=>{
 const id=await farmer('TEST CLEAR','0711000030');await supply('clear-1',[supplyRow(4,'TEST CLEAR','0711000030','2026-09-03','16')]);
 const blank=[supplyRow(4,'TEST CLEAR','0711000030','2026-09-03','')],revisionReason='Generic correction';
 const value=async()=>(await db.query('SELECT quantity_liters::float8 AS liters FROM farmer_supply_history WHERE is_current AND farmer_id=$1',[id])).rows[0].liters;
 assert.deepEqual((await supply('clear-2',blank,{mode:'preview'})).clears,['4@2026-09-03']);
 await assert.rejects(supply('clear-2',blank,{revisionReason}),/erase 1 recorded quantity.*4@2026-09-03/);assert.equal(await value(),16);
 await assert.rejects(supply('clear-2',blank,{revisionReason,confirmedClears:['4@2026-09-03','9@2026-09-03']}),/do not erase/);assert.equal(await value(),16);
 await supply('clear-2',blank,{revisionReason,confirmedClears:['4@2026-09-03']});assert.equal(await value(),null);
});
const start=async password=>new PersistentSessionStore({query:(...args)=>db.query(...args),connect:async()=>({query:(...args)=>db.query(...args),release(){}})},{fingerprint:await credentialFingerprint([password,'operations'])});
// The query used by releases before migration 048.
const earlierRelease=token=>db.query('SELECT role FROM auth_sessions WHERE token_hash=$1 AND expires_at>now()',[hash(token)]).then(r=>r.rowCount);
test('restoring an earlier password does not revive its sessions',options,async()=>{
 const first=await start('first-password'),admin=await first.issue(null,'administrator'),viewer=await first.issue(null,'viewer');
 assert.equal(await (await start('first-password')).role(admin),'administrator','A restart with the same passwords keeps sessions');
 const second=await start('second-password');assert.equal(await second.role(admin),null);assert.equal(await second.role(viewer),null);
 assert.equal(await first.role(admin),null,'The previous process stops accepting its sessions too');
 const current=await second.issue(null,'administrator');assert.equal(await second.role(current),'administrator');
 const restored=await start('first-password');for(const token of [admin,viewer,current])assert.equal(await restored.role(token),null);
 await db.query('UPDATE auth_credential_state SET generation=1');assert.equal((await db.query('SELECT generation::int AS g FROM auth_credential_state')).rows[0].g,3,'The generation never goes back');
});
test('migration 047 stops on duplicate current rows without changing them',options,async()=>{
 const migration=await readFile(new URL('../../database/migrations/047_supply_history_identity.sql',import.meta.url),'utf8'),check=await readFile(new URL('../../database/checks/047_supply_duplicates.sql',import.meta.url),'utf8');
 const id=await farmer('TEST DUPLICATE','0711000040');
 await db.query('BEGIN');
 try{
  await db.query('DROP INDEX farmer_supply_current_farmer_date');await db.query('DROP INDEX farmer_supply_current_date');
  await db.query('UPDATE farmer_supply_history SET is_current=false');
  await db.query('CREATE UNIQUE INDEX farmer_supply_current_source_row ON farmer_supply_history(source_row,supply_date) WHERE is_current');
  const {rows:[batch]}=await db.query("INSERT INTO farmer_supply_import_batches(source_filename,source_sha256,normalized_sha256,source_worksheet,actor,record_count) VALUES('dup',$1,$1,'s','t',2) RETURNING id",[hash('dup')]);
  for(const n of [2,3])await db.query("INSERT INTO farmer_supply_history(import_batch_id,farmer_id,source_row,source_name,source_category,supply_date,quantity_liters,match_status) VALUES($1,$2,$3,'TEST DUPLICATE','Others','2026-09-04',$4,'matched')",[batch.id,id,n,String(n)]);
  const {rows}=await db.query(check);assert.equal(rows.length,1);assert.equal(rows[0].history_ids.length,2);
  await db.query('SAVEPOINT attempt');await assert.rejects(db.query(migration),/1 farmer\/date pair\(s\)/);await db.query('ROLLBACK TO attempt');
  await db.query('UPDATE farmer_supply_history SET is_current=false WHERE id=$1',[rows[0].history_ids[0]]);
  await db.query(migration);assert.equal((await db.query(check)).rows.length,0);
 }finally{await db.query('ROLLBACK');}
});

test('a phone match under an unfamiliar name cannot change or claim a farmer record',options,async()=>{
 const id=await farmer('TEST ALIAS OWNER','0711000050');await supply('alias-1',[supplyRow(2,'TEST ALIAS OWNER','0711000050','2026-08-01','16')]);
 await assert.rejects(supply('alias-2',[supplyRow(2,'TEST SOMEONE ELSE','0711000050','2026-08-01','25')],{revisionReason:'Generic correction'}),/conflicting source row/);
 assert.deepEqual((await db.query("SELECT farmer_id,quantity_liters::float8 AS liters FROM farmer_supply_history WHERE is_current AND supply_date='2026-08-01'")).rows,[{farmer_id:id,liters:16}]);
 const [other]=(await supply('alias-3',[supplyRow(2,'TEST SOMEONE ELSE','0711000050','2026-08-02','25')],{mode:'preview'})).planned;assert.equal(other.match_status,'review');assert.equal(other.farmer_id,null);
});
test('rows inside one file follow the same identity rule as stored history',options,async()=>{
 const pairs=[[['TEST UNLINKED','0711000060'],['TEST UNLINKED','']],[['TEST UNLINKED',''],['TEST UNLINKED','0711000060']],[['TEST UNLINKED',''],['test  unlinked','']],[['TEST UNLINKED','0711000060'],['TEST OTHER NAME','0711000060']]];
 for(const [n,[first,second]] of pairs.entries()){
  const file=[supplyRow(2,...first,'2026-08-03','5'),supplyRow(3,...second,'2026-08-03','6')];
  await assert.rejects(supply('pair-'+n,file),/1 conflicting source row/,JSON.stringify(file));
 }
 assert.equal((await supply('pair-ok',[supplyRow(2,'TEST UNLINKED','0711000060','2026-08-03','5'),supplyRow(3,'TEST UNLINKED','0711000061','2026-08-03','6')])).inserted,2);
 // Order never changes the answer.
 const values=[null,'x','y'],entries=values.flatMap(farmer_id=>values.flatMap(normalized_phone=>['A','B'].map(source_name=>({farmer_id,normalized_phone,source_name}))));
 for(const a of entries)for(const b of entries)assert.equal(supplyRelation(a,b),supplyRelation(b,a));
});
test('superseded sessions are removed and a superseded process cannot sign anyone in',options,async()=>{
 const before=randomBytes(32).toString('hex');await db.query("INSERT INTO auth_sessions(token_hash,role,expires_at) VALUES($1,'administrator',now()+interval '1 day')",[hash(before)]);
 const old=await start('old-password'),token=await old.issue(null,'administrator');assert.equal(await earlierRelease(before),0);assert.equal(await earlierRelease(token),1);
 const next=await start('next-password');await next.generation();assert.equal(await earlierRelease(token),0,'An earlier release cannot accept it either');
 assert.equal(await old.issue(null,'administrator'),null);assert.equal((await db.query('SELECT count(*)::int AS n FROM auth_sessions')).rows[0].n,0);
 const current=await next.issue(null,'administrator');assert.equal(await next.role(current),'administrator');
 // Rollback: a session from the earlier release and a current one are both removed.
 await db.query("INSERT INTO auth_sessions(token_hash,role,expires_at) VALUES($1,'viewer',now()+interval '1 day')",[hash(before)]);
 assert.notEqual(run('revoke-sessions.mjs').status,0);assert.equal(await earlierRelease(current),1);
 const result=run('revoke-sessions.mjs','--confirm');assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),{sessions_removed:2});
 for(const value of [before,current])assert.equal(await earlierRelease(value),0);
});

// Reproduces what the importer released before migration 047 stored for a phone-only match.
const legacyLink=async(farmer_id,name,phone,day,liters,row=2)=>{
 const {rows:[batch]}=await db.query("INSERT INTO farmer_supply_import_batches(source_filename,source_sha256,normalized_sha256,source_worksheet,actor,record_count) VALUES('legacy',$1,$1,'Table 1','t',1) RETURNING id",[hash('legacy'+name+day)]);
 await db.query("INSERT INTO farmer_supply_history(import_batch_id,farmer_id,source_row,source_name,source_phone,normalized_phone,source_category,supply_date,quantity_liters,match_status) VALUES($1,$2,$3,$4,$5,'+254'||right($5,9),'Others',$6,$7,'matched')",[batch.id,farmer_id,row,name,phone,day,liters]);
};
test('links left by the earlier importer are not proof that a name belongs to a farmer',options,async()=>{
 const phone='0711000070',id=await farmer('TEST LEGACY OWNER',phone),revisionReason='Generic correction';
 await legacyLink(id,'TEST LEGACY OTHER',phone,'2026-07-01',8);await legacyLink(id,'TEST LEGACY OWNER',phone,'2026-07-02',16);
 const day=async date=>(await db.query('SELECT quantity_liters::float8 AS liters FROM farmer_supply_history WHERE is_current AND farmer_id=$1 AND supply_date=$2',[id,date])).rows.map(r=>r.liters);
 // The other name cannot change the owner's record, or its own unverified link, with or without a phone.
 for(const [key,row] of Object.entries({owner:supplyRow(2,'TEST LEGACY OTHER',phone,'2026-07-02','25'),own:supplyRow(2,'TEST LEGACY OTHER',phone,'2026-07-01','25'),blank:supplyRow(2,'TEST LEGACY OTHER','','2026-07-01','25')}))await assert.rejects(supply('legacy-'+key,[row],{revisionReason}),/conflicting source row/,key);
 assert.deepEqual([await day('2026-07-01'),await day('2026-07-02')],[[8],[16]]);
 const plan=async(name,date,liters)=>(await supply('legacy-plan',[supplyRow(2,name,phone,date,liters)],{mode:'preview'})).planned[0];
 assert.equal((await plan('TEST LEGACY OTHER','2026-07-01','8')).action,'unchanged','Re-importing the same figures is harmless');
 const fresh=await plan('TEST LEGACY OTHER','2026-07-03','5');assert.equal(fresh.match_status,'review');assert.equal(fresh.farmer_id,null);
 assert.equal((await plan('TEST LEGACY OWNER','2026-07-02','17')).action,'revise');
 // A person's approval is what makes the spelling count, and it can be withdrawn.
 const reviewer='--reviewer=Test Reviewer',review=(mode,file)=>run('review-supply-names.mjs',mode,file,reviewer);
 const list=async(file,decision='')=>{
  const listed=run('review-supply-names.mjs','list',file);assert.equal(listed.status,0,listed.stderr);
  const content=JSON.parse(await readFile(join(dir,file),'utf8')),entry=content.entries.find(e=>e.source_name==='TEST LEGACY OTHER');entry.decision=decision;await writeFile(join(dir,file),JSON.stringify(content));return entry;
 };
 const refused=(mode,file)=>{const result=review(mode,file);assert.notEqual(result.status,0);assert.match(result.stderr,/out of date/);};
 const accepted=(mode,file,changed)=>{const result=review(mode,file);assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).changed,changed);};
 const active=async()=>(await db.query('SELECT count(*)::int AS n FROM farmer_supply_name_aliases WHERE farmer_id=$1 AND revoked_at IS NULL',[id])).rows[0].n;
 const first=await list('undecided.json');assert.equal(first.status,'not reviewed');assert.deepEqual(first.phone_evidence,{directory_phone:'available',same_as_directory:1,different_from_directory:0,not_comparable:0,no_phone:0,mixed:false,source_phones:['+254711000070']});
 accepted('approve','undecided.json',0);
 await list('approve-1.json','same');await list('approve-2.json','same');assert.notEqual(run('review-supply-names.mjs','approve','approve-1.json').status,0,'A reviewer is required');
 accepted('approve','approve-1.json',1);refused('approve','approve-2.json');
 assert.equal((await plan('TEST LEGACY OTHER','2026-07-01','9')).action,'revise');assert.equal((await plan('TEST LEGACY OTHER','2026-07-03','5')).farmer_id,id);
 // approve -> revoke -> replay: old files stay dead, in both directions.
 assert.equal((await list('revoke-1.json','different')).status,'approved by Test Reviewer');accepted('revoke','revoke-1.json',1);
 for(const file of ['approve-1.json','approve-2.json'])refused('approve',file);refused('revoke','revoke-1.json');
 assert.equal(await active(),0);assert.equal((await plan('TEST LEGACY OTHER','2026-07-01','9')).action,'conflict');
 assert.equal((await list('approve-3.json','same')).status,'approval withdrawn');accepted('approve','approve-3.json',1);assert.equal(await active(),1);refused('revoke','revoke-1.json');
 await list('revoke-2.json','different');accepted('revoke','revoke-2.json',1);
 // New evidence also requires a new review, and mixed phones are shown.
 await list('approve-4.json','same');await legacyLink(id,'test legacy  OTHER','0711000071','2026-07-04',3);refused('approve','approve-4.json');
 const mixed=await list('approve-5.json','same');assert.equal(mixed.records,2);assert.equal(mixed.phone_evidence.mixed,true);assert.equal(mixed.phone_evidence.different_from_directory,1);
 await db.query("UPDATE farmers SET primary_phone='0711000072' WHERE id=$1",[id]);refused('approve','approve-5.json');assert.equal(await active(),0);
});
test('a name decision needs a current list entry with its review token',options,async()=>{
 const id=await farmer('TEST TOKEN OWNER','0711000075');await legacyLink(id,'TEST TOKEN OTHER','0711000075','2026-07-05',4);
 const count=async()=>(await db.query('SELECT count(*)::int AS n FROM farmer_supply_name_aliases WHERE farmer_id=$1',[id])).rows[0].n;
 const listed=run('review-supply-names.mjs','list','token-list.json');assert.equal(listed.status,0,listed.stderr);
 const entry=JSON.parse(await readFile(join(dir,'token-list.json'),'utf8')).entries.find(e=>e.farmer_id===id),{review_state,...untokened}=entry;assert.match(review_state,/^[a-f0-9]{64}$/);
 const unlisted={farmer_id:id,source_name:'TEST TOKEN UNLISTED'};
 const cases={'unlisted without token':unlisted,'unlisted with null token':{...unlisted,review_state:null},'unlisted with borrowed token':{...unlisted,review_state},'listed without token':untokened,'listed with null token':{...untokened,review_state:null},'listed with wrong token':{...untokened,review_state:'0'.repeat(64)}};
 for(const [label,value] of Object.entries(cases))for(const [mode,decision] of [['approve','same'],['revoke','different']]){
  // A valid decision in the same file must not be saved either.
  const entries=label.startsWith('unlisted')?[{...entry,decision},{...value,decision}]:[{...value,decision}];
  await writeFile(join(dir,'token-case.json'),JSON.stringify({entries}));
  const result=run('review-supply-names.mjs',mode,'token-case.json','--reviewer=Test Reviewer');assert.notEqual(result.status,0,`${mode}: ${label}`);assert.match(result.stderr,/not in the current review list/);assert.equal(await count(),0,`${mode}: ${label}`);
 }
});
test('a name decision is refused when the evidence in the file was edited',options,async()=>{
 const phone='0711000077',id=await farmer('TEST EDITED OWNER',phone);
 await legacyLink(id,'TEST EDITED OTHER',phone,'2026-07-09',4);await legacyLink(id,'TEST EDITED OTHER','0711000078','2026-07-11',4);
 await legacyLink(id,'TEST EDITED SECOND',phone,'2026-07-12',4);
 const active=async()=>(await db.query('SELECT count(*)::int AS n FROM farmer_supply_name_aliases WHERE farmer_id=$1 AND revoked_at IS NULL',[id])).rows[0].n;
 const list=async file=>{const listed=run('review-supply-names.mjs','list',file);assert.equal(listed.status,0,listed.stderr);const entries=JSON.parse(await readFile(join(dir,file),'utf8')).entries.filter(e=>e.farmer_id===id);return ['TEST EDITED OTHER','TEST EDITED SECOND'].map(n=>entries.find(e=>e.source_name===n));};
 const submit=async(mode,entries)=>{await writeFile(join(dir,'edited-case.json'),JSON.stringify({entries}));return run('review-supply-names.mjs',mode,'edited-case.json','--reviewer=Test Reviewer');};
 const refusesEdits=async(mode,decision,entry,second,expected)=>{
  const evidence=entry.phone_evidence,cases={
   'phones made to agree':{...entry,phone_evidence:{...evidence,same_as_directory:2,different_from_directory:0,mixed:false,source_phones:[evidence.source_phones[0]]}},
   'nested field removed':{...entry,phone_evidence:{...evidence,mixed:undefined}},'extra field':{...entry,note:'checked'},'spelling':{...entry,source_name:'test edited  other'}};
  // Every listed field is covered, including any added later.
  for(const key of Object.keys(entry))if(!['decision','farmer_id','source_name','review_state'].includes(key)){cases['changed '+key]={...entry,[key]:'edited'};cases['removed '+key]={...entry,[key]:undefined};}
  for(const [label,value] of Object.entries(cases)){
   // An untouched decision in the same file must not be saved either.
   const result=await submit(mode,[{...second,decision},{...value,decision}]);assert.notEqual(result.status,0,`${mode}: ${label}`);assert.match(result.stderr,/edited evidence/,`${mode}: ${label}`);assert.equal(await active(),expected,`${mode}: ${label}`);
  }
 };
 const [entry,second]=await list('edited-1.json');assert.equal(entry.phone_evidence.mixed,true);
 await refusesEdits('approve','same',entry,second,0);
 // Reordered fields are the same evidence; only the decision differs.
 const reordered=Object.fromEntries(Object.entries({...entry,decision:'same'}).reverse());
 const approved=await submit('approve',[reordered,{...second,decision:'same'}]);assert.equal(approved.status,0,approved.stderr);assert.equal(await active(),2);
 const [approvedEntry,approvedSecond]=await list('edited-2.json');await refusesEdits('revoke','different',approvedEntry,approvedSecond,2);
 const revoked=await submit('revoke',[{...approvedEntry,decision:'different'}]);assert.equal(revoked.status,0,revoked.stderr);assert.equal(await active(),1);
});
test('an active approval stays listed and revocable without current records',options,async()=>{
 const phone='0711000076',other='TEST ORPHAN OTHER',id=await farmer('TEST ORPHAN OWNER',phone);await legacyLink(id,other,phone,'2026-07-06',4);
 const list=async(file,decision='')=>{
  const listed=run('review-supply-names.mjs','list',file);assert.equal(listed.status,0,listed.stderr);
  const entry=JSON.parse(await readFile(join(dir,file),'utf8')).entries.find(e=>e.farmer_id===id);if(entry)await writeFile(join(dir,file),JSON.stringify({entries:[{...entry,decision}]}));return entry;
 };
 const apply=(mode,file)=>{const result=run('review-supply-names.mjs',mode,file,'--reviewer=Test Reviewer');assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).changed,1);};
 const linked=async()=>(await supply('orphan-plan',[supplyRow(2,other,phone,'2026-07-08','5')],{mode:'preview'})).planned[0].farmer_id;
 await list('orphan-1.json','same');apply('approve','orphan-1.json');
 await db.query('UPDATE farmer_supply_history SET is_current=false WHERE farmer_id=$1',[id]);assert.equal(await linked(),id);
 const orphan=await list('orphan-2.json','different');assert.equal(orphan.source_name,other);assert.equal(orphan.status,'approved by Test Reviewer');assert.equal(orphan.records,0);assert.equal(orphan.liters,'0');assert.equal(orphan.first_date,null);
 apply('revoke','orphan-2.json');assert.equal(await linked(),null);assert.equal(await list('orphan-3.json'),undefined);
 // The same holds when the directory name later becomes the approved spelling.
 await legacyLink(id,other,phone,'2026-07-07',4);await list('orphan-4.json','same');apply('approve','orphan-4.json');
 await db.query('UPDATE farmers SET full_name=$2 WHERE id=$1',[id,other]);
 assert.equal((await list('orphan-5.json','different')).records,1);apply('revoke','orphan-5.json');
 // A missing or unreadable directory phone is not reported as a disagreement.
 await db.query("UPDATE farmers SET full_name='TEST ORPHAN OWNER',primary_phone=NULL WHERE id=$1",[id]);
 const evidence=(await list('orphan-6.json')).phone_evidence;assert.equal(evidence.directory_phone,'missing');assert.equal(evidence.different_from_directory,0);assert.equal(evidence.not_comparable,1);
 await db.query("UPDATE farmers SET primary_phone='12' WHERE id=$1",[id]);assert.equal((await list('orphan-7.json')).phone_evidence.directory_phone,'unrecognised');
});
test('two rows cannot revise the same stored record',options,async()=>{
 await supply('target-1',[supplyRow(2,'TEST TARGET','','2026-07-10','4')]);
 const rows=[supplyRow(2,'TEST TARGET','0711000080','2026-07-10','5'),supplyRow(3,'TEST TARGET','0711000081','2026-07-10','6')];
 assert.deepEqual((await supply('target-2',rows,{mode:'preview'})).planned.map(r=>r.action),['revise','conflict']);
 await assert.rejects(supply('target-2',rows,{revisionReason:'Generic correction'}),/1 conflicting source row.*row 3/);
});
