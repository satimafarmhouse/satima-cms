// Owner-only review of supply names that differ from the farmer directory.
//   review-supply-names.mjs list private.json
//   review-supply-names.mjs approve private.json --reviewer="Full name"
//   review-supply-names.mjs revoke private.json --reviewer="Full name"
// In the file, set "decision" to "same" or "different" for each entry. Approve records only
// "same"; revoke withdraws approval for "different". Supply history is never changed here.
// The file contains personal data: keep it outside the repository.
import pg from 'pg';
import {readFile,writeFile} from 'node:fs/promises';
import {normName,normalizePhone} from '../farmer-supply.mjs';
const [mode,path,flag]=process.argv.slice(2),reviewer=flag?.match(/^--reviewer=(.+)$/)?.[1].trim();
if(!['list','approve','revoke'].includes(mode)||!path||mode!=='list'&&!(reviewer?.length>=2))throw new Error('Usage: list|approve|revoke private.json [--reviewer="Full name"]');
const url=new URL(process.env.ADMIN_DATABASE_URL||'');
if(!['localhost','127.0.0.1'].includes(url.hostname)&&url.searchParams.get('sslmode')!=='verify-full')throw new Error('Verified TLS is required for remote databases.');
const db=new pg.Client({connectionString:url.toString(),connectionTimeoutMillis:15000,options:'-c lock_timeout=5000 -c statement_timeout=60000'});
try{
 await db.connect();
 if(mode==='list'){
  const {rows}=await db.query(`SELECT f.id AS farmer_id,f.customer_id,f.full_name,f.primary_phone,h.source_name,max(h.normalized_phone) AS source_phone,count(*)::int AS records,coalesce(sum(h.quantity_liters),0)::text AS liters,min(h.supply_date)::text AS first_date,max(h.supply_date)::text AS last_date
   FROM farmer_supply_history h JOIN farmers f ON f.id=h.farmer_id WHERE h.is_current GROUP BY f.id,h.source_name ORDER BY f.full_name,h.source_name`);
  const {rows:known}=await db.query('SELECT farmer_id,name_key FROM farmer_supply_name_aliases WHERE revoked_at IS NULL'),approved=new Set(known.map(r=>r.farmer_id+'|'+r.name_key));
  const entries=rows.filter(r=>normName(r.source_name)!==normName(r.full_name)&&!approved.has(r.farmer_id+'|'+normName(r.source_name))).map(({primary_phone,source_phone,...r})=>({...r,phone_matches:Boolean(source_phone&&normalizePhone(primary_phone)===source_phone),decision:''}));
  await writeFile(path,JSON.stringify({entries},null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify({to_review:entries.length}));
 }else{
  const {entries}=JSON.parse(await readFile(path,'utf8'));
  if(!Array.isArray(entries)||entries.some(e=>!['','same','different'].includes(e.decision)))throw new Error('Each decision must be "same", "different" or empty.');
  const summary={same:0,different:0,undecided:0,changed:0};for(const e of entries)summary[e.decision||'undecided']++;
  await db.query('BEGIN');
  for(const e of entries.filter(e=>e.decision===(mode==='approve'?'same':'different'))){
   const {rows:[farmer]}=await db.query('SELECT full_name FROM farmers WHERE id=$1 FOR SHARE',[e.farmer_id]);
   if(farmer?.full_name!==e.full_name)throw new Error('A farmer changed since the list was created. Create a new list.');
   const result=mode==='approve'?await db.query('INSERT INTO farmer_supply_name_aliases(farmer_id,name_key,source_name,verified_by) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[e.farmer_id,normName(e.source_name),e.source_name,reviewer])
    :await db.query('UPDATE farmer_supply_name_aliases SET revoked_by=$3,revoked_at=now() WHERE farmer_id=$1 AND name_key=$2 AND revoked_at IS NULL',[e.farmer_id,normName(e.source_name),reviewer]);
   summary.changed+=result.rowCount;
  }
  await db.query('COMMIT');console.log(JSON.stringify(summary));
 }
}catch(error){await db.query('ROLLBACK').catch(()=>{});console.error('Name review stopped; nothing was saved:',error.code||error.message);process.exitCode=1;}finally{await db.end();}
