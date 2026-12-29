import {Problem} from './store.mjs';

export async function farmerSupplyHistory(pool,farmerId){
 const {rows:[totals]}=await pool.query(`SELECT count(quantity_liters)::int AS records,
   coalesce(sum(quantity_liters),0)::text AS total_liters,
   min(supply_date) FILTER (WHERE quantity_liters IS NOT NULL)::text AS first_date,
   max(supply_date) FILTER (WHERE quantity_liters IS NOT NULL)::text AS latest_date,
   count(DISTINCT supply_date) FILTER (WHERE quantity_liters IS NOT NULL)::int AS supply_days
   FROM farmer_supply_history WHERE farmer_id=$1 AND is_current`,[farmerId]);
 const {rows:monthly}=await pool.query(`SELECT to_char(date_trunc('month',supply_date),'YYYY-MM') AS month,
   sum(quantity_liters)::text AS liters,count(*)::int AS records
   FROM farmer_supply_history WHERE farmer_id=$1 AND is_current AND quantity_liters IS NOT NULL
   GROUP BY 1 ORDER BY 1 DESC`,[farmerId]);
 const {rows:records}=await pool.query(`SELECT supply_date::text,quantity_liters::text,source_category,original_value,match_status
   FROM farmer_supply_history WHERE farmer_id=$1 AND is_current AND quantity_liters IS NOT NULL ORDER BY supply_date DESC,id DESC LIMIT 100`,[farmerId]);
 return {totals,monthly,records};
}

export function normalizePhone(value){
 const digits=String(value??'').replace(/\D/g,'');
 if(/^0[17]\d{8}$/.test(digits))return '+254'+digits.slice(1);
 if(/^254[17]\d{8}$/.test(digits))return '+'+digits;
 if(/^[17]\d{8}$/.test(digits))return '+254'+digits;
 return null;
}

export function parseSupplyCsv(text){
 const rows=[];let row=[],field='',quoted=false;
 for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'&&text[i+1]==='"'){field+='"';i++;}else if(c==='"')quoted=false;else field+=c;}else if(c==='"')quoted=true;else if(c===','){row.push(field);field='';}else if(c==='\n'){row.push(field.replace(/\r$/,''));rows.push(row);row=[];field='';}else field+=c;}
 if(quoted)throw new Error('Unclosed CSV quote');if(field||row.length){row.push(field.replace(/\r$/,''));rows.push(row);}
 const header=rows.shift()?.map(v=>v.trim());if(!header?.length||new Set(header).size!==header.length)throw new Error('Invalid supply CSV header');
 return rows.filter(r=>r.some(v=>v.trim())).map((r,i)=>{if(r.length!==header.length)throw new Error(`Invalid supply CSV column count at row ${i+2}`);const o=Object.fromEntries(header.map((h,j)=>[h,r[j].trim()]));o.source_row=Number(o.source_row||i+2);return o;});
}

const date=/^\d{4}-\d{2}-\d{2}$/;
const quantity=/^(?:0|\d+)(?:\.\d{1,6})?$/;
const clearKey=r=>`${r.source_row}@${r.supply_date}`;
export const normName=value=>String(value||'').trim().replace(/\s+/g,' ').toLowerCase();
const phonesConflict=(a,b)=>Boolean(a&&b&&a!==b);
const group=(items,key)=>{const map=new Map();for(const item of items){const k=key(item);if(!k)continue;if(!map.has(k))map.set(k,[]);map.get(k).push(item);}return map;};

// How two entries for the same date relate. The same rule applies to stored history and
// to rows inside one file. Anything a shared phone alone would decide is ambiguous.
export function supplyRelation(a,b){
 if(a.farmer_id&&a.farmer_id===b.farmer_id)return 'same';
 const samePhone=Boolean(a.normalized_phone&&a.normalized_phone===b.normalized_phone);
 if(a.farmer_id&&b.farmer_id)return samePhone?'ambiguous':'different';
 if(normName(a.source_name)===normName(b.source_name))return phonesConflict(a.normalized_phone,b.normalized_phone)?'different':'same';
 return samePhone?'ambiguous':'different';
}

// Row numbers only describe a position in one file. A supply record is identified
// by the person and the supply date, so another month or another file can never
// retire history it does not contain.
export async function planFarmerSupply(db,rows){
 const {rows:farmers}=await db.query("SELECT id,full_name,primary_phone FROM farmers WHERE record_kind='registered'");
 for(const farmer of farmers)farmer.phone=normalizePhone(farmer.primary_phone);
 const byPhone=group(farmers,f=>f.phone),byName=group(farmers,f=>normName(f.full_name));
 const {rows:current}=await db.query(`SELECT id,farmer_id,source_row,source_name,source_phone,normalized_phone,source_category,supply_date::text AS supply_date,
  quantity_liters::text AS quantity_liters,original_value,match_status,revision FROM farmer_supply_history WHERE is_current AND supply_date=ANY($1::date[])`,[[...new Set(rows.map(r=>r.supply_date))]]);
 // Only spellings a person approved count. Links in stored history may rest on a shared phone.
 const {rows:verified}=await db.query('SELECT farmer_id,name_key FROM farmer_supply_name_aliases WHERE revoked_at IS NULL');
 const aliases=new Set(verified.map(r=>r.farmer_id+'|'+r.name_key)),targeted=new Map();
 const byDate=group(current,r=>r.supply_date),seen=new Map();
 return rows.map(r=>{
  const name=normName(r.source_name),phone=normalizePhone(r.source_phone),phoneMatches=phone?byPhone.get(phone)||[]:[],nameMatches=byName.get(name)||[];
  let match=null;
  if(phoneMatches.length===1){
   // A phone needs a name that agrees: the directory name, or a spelling approved
   // for this farmer that is not another farmer's name. Phones get shared and reassigned.
   const [farmer]=phoneMatches;
   if(normName(farmer.full_name)===name||!nameMatches.length&&aliases.has(farmer.id+'|'+name))match=farmer;
  }else if(!phoneMatches.length&&nameMatches.length===1&&!phonesConflict(phone,nameMatches[0].phone))match=nameMatches[0];
  const planned={...r,normalized_phone:phone,farmer_id:match?.id||null,match_status:match?'matched':phoneMatches.length||nameMatches.length?'review':'unmatched',old:null,reason:null};
  const earlier=seen.get(r.supply_date)||[];seen.set(r.supply_date,[...earlier,planned]);
  const conflict=reason=>({...planned,action:'conflict',reason});
  const repeated=earlier.find(o=>supplyRelation(planned,o)!=='different');
  if(repeated)return conflict(`Source row ${repeated.source_row} may already cover this person and date.`);
  const related=(byDate.get(r.supply_date)||[]).map(old=>({old,relation:supplyRelation(planned,old)})).filter(x=>x.relation!=='different');
  if(related.some(x=>x.relation==='ambiguous'))return conflict('This phone is already recorded under a different name or farmer on this date.');
  if(related.length>1)return conflict('Several current records could be this supply entry.');
  if(!related.length)return {...planned,action:'insert'};
  const {old}=related[0],uncertain=!match;
  if(targeted.has(old.id))return conflict(`Source row ${targeted.get(old.id)} already matches the same stored record.`);
  targeted.set(old.id,r.source_row);
  // An identity already confirmed for this entry is never downgraded by a re-import.
  if(old.farmer_id&&!planned.farmer_id){planned.farmer_id=old.farmer_id;planned.match_status=old.match_status;}
  const quantity=r.quantity_liters===''?null:Number(r.quantity_liters),previous=old.quantity_liters===null?null:Number(old.quantity_liters);
  const same=quantity===previous&&old.farmer_id===planned.farmer_id&&old.match_status===planned.match_status&&old.source_category===r.source_category&&old.normalized_phone===phone&&(old.original_value||null)===(r.original_value||null);
  if(same)return {...planned,old,action:'unchanged',cleared:false};
  if(uncertain&&old.farmer_id)return conflict('Confirm this name belongs to the linked farmer before changing the record.');
  return {...planned,old,action:'revise',cleared:previous!==null&&quantity===null};
 });
}

export async function importFarmerSupply(db,rows,{sourceFilename,sourceHash,normalizedHash,worksheet='Table 1',actor='Satima administrator',revisionReason=null,confirmedClears=[],mode='preview'}={}){
 if(!['preview','apply'].includes(mode))throw new Error('Choose preview or apply.');
 if(!/^[a-f0-9]{64}$/.test(sourceHash||'')||!/^[a-f0-9]{64}$/.test(normalizedHash||''))throw new Error('Source and normalized SHA-256 hashes are required.');
 if(!rows.length)throw new Error('No farmer supply rows found.');
 for(const r of rows){if(!Number.isInteger(r.source_row)||r.source_row<1||!r.source_name?.trim()||!r.source_category?.trim()||!date.test(r.supply_date)||r.quantity_liters!==''&&!quantity.test(r.quantity_liters))throw new Error(`Invalid farmer supply row ${r.source_row}.`);}
 const summarize=planned=>{const count=(key,value)=>planned.filter(r=>r[key]===value).length;return {rows:planned.length,matched:count('match_status','matched'),review:count('match_status','review'),unmatched:count('match_status','unmatched'),inserted:count('action','insert'),revised:count('action','revise'),unchanged:count('action','unchanged'),conflicts:count('action','conflict'),cleared:count('cleared',true),clears:planned.filter(r=>r.cleared).map(clearKey)};};
 if(mode==='preview'){const planned=await planFarmerSupply(db,rows);return {...summarize(planned),planned};}
 await db.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
 try{
  await db.query('SELECT pg_advisory_xact_lock(728410031)');
  const planned=await planFarmerSupply(db,rows),result=summarize(planned);
  const prior=await db.query('SELECT id FROM farmer_supply_import_batches WHERE source_sha256=$1 AND normalized_sha256=$2',[sourceHash,normalizedHash]);
  if(prior.rowCount){await db.query('ROLLBACK');return {...result,inserted:0,revised:0,unchanged:planned.length,conflicts:0,cleared:0,clears:[],already_imported:true,planned};}
  const conflicts=planned.filter(r=>r.action==='conflict');
  if(conflicts.length)throw new Error(`Review ${conflicts.length} conflicting source row(s) before importing: ${conflicts.slice(0,10).map(r=>`row ${r.source_row} on ${r.supply_date}`).join(', ')}.`);
  if(result.revised&&(revisionReason||'').trim().length<8)throw new Error(`${result.revised} existing record(s) would change. Add --revision-reason with at least eight characters.`);
  // A blank cell usually means missing data, so erasing a known volume needs each row named.
  const confirmed=new Set(confirmedClears),unconfirmed=result.clears.filter(key=>!confirmed.has(key)),unexpected=[...confirmed].filter(key=>!result.clears.includes(key));
  if(unconfirmed.length)throw new Error(`Blank cells would erase ${unconfirmed.length} recorded quantity(ies). Restore the values, or confirm each one with --confirm-clears=${unconfirmed.join(',')}`);
  if(unexpected.length)throw new Error(`These confirmed rows do not erase a quantity: ${unexpected.join(',')}. Preview the file again.`);
  const changes=planned.filter(r=>r.action!=='unchanged');
  if(!changes.length){await db.query('ROLLBACK');return {...result,planned};}
  const {rows:[batch]}=await db.query(`INSERT INTO farmer_supply_import_batches(source_filename,source_sha256,normalized_sha256,source_worksheet,actor,revision_reason,record_count) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[sourceFilename,sourceHash,normalizedHash,worksheet,actor,revisionReason,changes.length]);
  const retired=changes.filter(r=>r.old).map(r=>r.old.id);
  if(retired.length){const updated=await db.query('UPDATE farmer_supply_history SET is_current=false WHERE id=ANY($1::uuid[]) AND is_current',[retired]);if(updated.rowCount!==retired.length)throw new Error('Supply history changed during the import.');}
  const columns=['import_batch_id','farmer_id','source_row','source_name','source_phone','normalized_phone','source_category','supply_date','quantity_liters','original_value','match_status','revision'];
  for(let start=0;start<changes.length;start+=100){
   const values=[],placeholders=[];
   for(const r of changes.slice(start,start+100)){
    const row=[batch.id,r.farmer_id,r.source_row,r.source_name,r.source_phone||null,r.normalized_phone,r.source_category,r.supply_date,r.quantity_liters===''?null:r.quantity_liters,r.original_value||null,r.match_status,r.old?r.old.revision+1:1],offset=values.length;
    values.push(...row);placeholders.push(`(${row.map((_,i)=>'$'+(offset+i+1)).join(',')})`);
   }
   await db.query(`INSERT INTO farmer_supply_history(${columns.join(',')}) VALUES ${placeholders.join(',')}`,values);
  }
  await db.query('COMMIT');return {...result,batch_id:batch.id,planned};
 }catch(error){await db.query('ROLLBACK');throw error;}
}
