import {Problem,text} from './store.mjs';
const fields=['customer_name','home_address','phone_number','alternative_phone_number','status'];
export function customerInput(input){
 const out={};
 for(const key of fields)out[key]=text(input[key],key.replaceAll('_',' '),['customer_name','status'].includes(key),key==='home_address'?2000:key.includes('phone')?100:300);
 if(!['active','inactive'].includes(out.status))throw new Problem(400,'Choose Active or Inactive.');
 return out;
}
export async function saveCustomer(c,id,input){
 const data=customerInput(input);
 if(!id)return (await c.query(`INSERT INTO customers(${fields.join(',')}) VALUES($1,$2,$3,$4,$5) RETURNING id,customer_id`,fields.map(k=>data[k]))).rows[0];
 const {rows:[old]}=await c.query('SELECT updated_at::text AS revision FROM customers WHERE id=$1 FOR UPDATE',[id]);
 if(!old)throw new Problem(404,'Customer not found.');
 if(input.revision!==old.revision)throw new Problem(409,'This customer changed. Reload before saving.');
 return (await c.query(`UPDATE customers SET ${fields.map((k,i)=>k+'=$'+(i+2)).join(',')} WHERE id=$1 RETURNING id,customer_id`,[id,...fields.map(k=>data[k])])).rows[0];
}
export async function customerDetail(c,id){
 const {rows:[record]}=await c.query('SELECT *,updated_at::text AS revision FROM customers WHERE id=$1',[id]);
 if(!record)throw new Problem(404,'Customer not found.');return record;
}
export function customerQuery(params){
 const q=(params.get('q')||'').trim(),status=params.get('status')||'',sort=params.get('sort')||'customer_id',direction=params.get('direction')||'asc';
 const sorts={customer_id:'substring(customer_id from 6)::numeric',customer_name:'lower(customer_name)',status:'status',created_at:'created_at'};
 const page=Number(params.get('page')||1);
 if(q.length>100||!Number.isSafeInteger(page)||page<1||page>1000000||!['','active','inactive'].includes(status)||!Object.hasOwn(sorts,sort)||!['asc','desc'].includes(direction))throw new Problem(400,'Invalid customer search or filter.');
 const escaped=q.toLowerCase().replace(/[\\%_]/g,'\\$&');
 return {page,values:[status,'%'+escaped+'%',50,(page-1)*50],sql:`WITH filtered AS MATERIALIZED (
 SELECT * FROM customers WHERE ($1='' OR status=$1) AND lower(concat_ws(' ',customer_id,customer_name,home_address,phone_number,alternative_phone_number,status)) LIKE $2 ESCAPE E'\\\\'),
 stats AS (SELECT count(*)::int AS total,count(*) FILTER(WHERE status='active')::int AS active FROM filtered),
 paged AS (SELECT id,customer_id,customer_name,home_address,phone_number,alternative_phone_number,status FROM filtered ORDER BY ${sorts[sort]} ${direction},id ${direction} LIMIT $3 OFFSET $4)
 SELECT row_to_json(stats) AS stats,coalesce((SELECT json_agg(paged) FROM paged),'[]'::json) AS customers FROM stats`};
}
export async function listCustomers(c,params){const q=customerQuery(params);const {rows:[data]}=await c.query(q.sql,q.values);return {...data,pagination:{page:q.page,page_size:50,total_pages:Math.ceil(data.stats.total/50)}};}
