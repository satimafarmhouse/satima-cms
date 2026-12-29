// Owner-only review of supply names that differ from the farmer directory.
//   review-supply-names.mjs list private.json
//   review-supply-names.mjs approve private.json --reviewer="Full name"
//   review-supply-names.mjs revoke private.json --reviewer="Full name"
// In the file, set "decision" to "same" or "different" for each entry. Approve records only
// "same"; revoke withdraws approval for "different". Supply history is never changed here.
// Each decision applies only to the evidence and approval history that was listed, so a
// file works once: after any change, create a new list and review it again. Edit only
// "decision"; a decided entry is refused if anything else in it differs from the current list.
// Every active approval is listed, even with no current records behind it ("records": 0),
// because the importer still uses it until it is revoked.
// The file contains personal data: keep it outside the repository.
import pg from 'pg';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {readFile,writeFile} from 'node:fs/promises';
import {normName,normalizePhone} from '../farmer-supply.mjs';
const [mode,path,flag]=process.argv.slice(2),reviewer=flag?.match(/^--reviewer=(.+)$/)?.[1].trim();
if(!['list','approve','revoke'].includes(mode)||!path||mode!=='list'&&!(reviewer?.length>=2))throw new Error('Usage: list|approve|revoke private.json [--reviewer="Full name"]');
const url=new URL(process.env.ADMIN_DATABASE_URL||'');
if(!['localhost','127.0.0.1'].includes(url.hostname)&&url.searchParams.get('sslmode')!=='verify-full')throw new Error('Verified TLS is required for remote databases.');
const db=new pg.Client({connectionString:url.toString(),connectionTimeoutMillis:15000,options:'-c lock_timeout=5000 -c statement_timeout=60000'});
const keyOf=(farmerId,name)=>farmerId+'|'+normName(name);
async function currentEntries(){
 const {rows}=await db.query(`SELECT h.id,f.id AS farmer_id,f.customer_id,f.full_name,f.primary_phone,h.source_name,h.normalized_phone,h.quantity_liters::text AS liters,h.supply_date::text AS day
  FROM farmer_supply_history h JOIN farmers f ON f.id=h.farmer_id WHERE h.is_current ORDER BY f.full_name,f.id,h.supply_date,h.id`);
 const {rows:aliases}=await db.query(`SELECT a.id,a.farmer_id,f.customer_id,f.full_name,f.primary_phone,a.name_key,a.source_name,a.verified_by,a.revoked_at::text AS revoked_at
  FROM farmer_supply_name_aliases a JOIN farmers f ON f.id=a.farmer_id ORDER BY f.full_name,f.id,a.verified_at,a.id`);
 const history=new Map(),groups=new Map(),activeKeys=new Set(aliases.filter(a=>!a.revoked_at).map(a=>a.farmer_id+'|'+a.name_key));
 for(const a of aliases){const key=a.farmer_id+'|'+a.name_key;history.set(key,[...(history.get(key)||[]),a]);}
 for(const row of rows){const key=keyOf(row.farmer_id,row.source_name);if(normName(row.source_name)===normName(row.full_name)&&!activeKeys.has(key))continue;groups.set(key,[...(groups.get(key)||[]),row]);}
 for(const key of activeKeys)if(!groups.has(key))groups.set(key,[]);
 return [...groups].map(([key,records])=>{
  const approvals=history.get(key)||[],active=approvals.find(a=>!a.revoked_at),first=records[0]||active,phone=normalizePhone(first.primary_phone);
  const phones=[...new Set(records.map(r=>r.normalized_phone).filter(Boolean))].sort(),count=test=>records.filter(test).length;
  return {farmer_id:first.farmer_id,customer_id:first.customer_id,full_name:first.full_name,source_name:first.source_name,
   status:active?'approved by '+active.verified_by:approvals.length?'approval withdrawn':'not reviewed',
   records:records.length,liters:String(records.reduce((sum,r)=>sum+Math.round(Number(r.liters||0)*1e6),0)/1e6),first_date:records[0]?.day??null,last_date:records.at(-1)?.day??null,
   phone_evidence:{directory_phone:phone?'available':first.primary_phone?.trim()?'unrecognised':'missing',same_as_directory:count(r=>phone&&r.normalized_phone===phone),different_from_directory:count(r=>phone&&r.normalized_phone&&r.normalized_phone!==phone),not_comparable:count(r=>!phone&&r.normalized_phone),no_phone:count(r=>!r.normalized_phone),mixed:phones.length>1,source_phones:phones},
   review_state:createHash('sha256').update(JSON.stringify([key,first.full_name,first.primary_phone,records.map(r=>[r.id,r.source_name,r.normalized_phone]),approvals.map(a=>[a.id,a.revoked_at])])).digest('hex'),
   decision:''};
 });
}
try{
 await db.connect();
 if(mode==='list'){
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');const entries=await currentEntries();await db.query('COMMIT');
  await writeFile(path,JSON.stringify({entries},null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({to_review:entries.filter(e=>!e.status.startsWith('approved')).length,approved:entries.filter(e=>e.status.startsWith('approved')).length,mixed_phones:entries.filter(e=>e.phone_evidence.mixed).length}));
 }else{
  const {entries}=JSON.parse(await readFile(path,'utf8'));
  if(!Array.isArray(entries)||entries.some(e=>!['','same','different'].includes(e.decision)))throw new Error('Each decision must be "same", "different" or empty.');
  if(new Set(entries.map(e=>keyOf(e.farmer_id,e.source_name))).size!==entries.length)throw new Error('The file repeats a name.');
  const summary={same:0,different:0,undecided:0,changed:0};for(const e of entries)summary[e.decision||'undecided']++;
  await db.query('BEGIN');
  // Shares the importer's lock, so evidence and approvals cannot change underneath a review.
  await db.query('SELECT pg_advisory_xact_lock(728410031)');await db.query('LOCK TABLE farmer_supply_name_aliases IN SHARE ROW EXCLUSIVE MODE');
  const decided=entries.filter(e=>e.decision===(mode==='approve'?'same':'different'));
  if(decided.length)await db.query('SELECT 1 FROM farmers WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE',[decided.map(e=>e.farmer_id)]);
  const current=new Map((await currentEntries()).map(e=>[keyOf(e.farmer_id,e.source_name),e]));
  const stale=decided.filter(e=>{const entry=current.get(keyOf(e.farmer_id,e.source_name));return !entry||typeof e.review_state!=='string'||e.review_state!==entry.review_state;});
  if(stale.length)throw new Error(`${stale.length} decision(s) are not in the current review list, or are out of date because the record or its approval changed after this list was created. Create a new list and review it again.`);
  // The token proves the database is unchanged; this proves the reviewer's copy still shows it.
  const shown=e=>{const {decision,...evidence}=JSON.parse(JSON.stringify(e));return evidence;};
  const edited=decided.filter(e=>!isDeepStrictEqual(shown(e),shown(current.get(keyOf(e.farmer_id,e.source_name)))));
  if(edited.length)throw new Error(`${edited.length} decision(s) have edited evidence. Only "decision" may be changed. Create a new list and review it again.`);
  for(const e of decided){
   const values=[e.farmer_id,normName(e.source_name),reviewer];
   const result=mode==='approve'?await db.query('INSERT INTO farmer_supply_name_aliases(farmer_id,name_key,verified_by,source_name) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[...values,e.source_name])
    :await db.query('UPDATE farmer_supply_name_aliases SET revoked_by=$3,revoked_at=now() WHERE farmer_id=$1 AND name_key=$2 AND revoked_at IS NULL',values);
   summary.changed+=result.rowCount;
  }
  await db.query('COMMIT');console.log(JSON.stringify(summary));
 }
}catch(error){await db.query('ROLLBACK').catch(()=>{});console.error('Name review stopped; nothing was saved:',error.code||error.message);process.exitCode=1;}finally{await db.end();}
