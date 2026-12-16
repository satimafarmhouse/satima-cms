// Attach private source PDFs to the matching registration-source rows.
// Run with an owner/admin connection; the restricted app role is intentionally
// not granted UPDATE on farmer_registration_sources.
import pg from 'pg';
import {createHash} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import {basename,resolve} from 'node:path';

const roots=process.argv.slice(2).filter(Boolean).map(path=>resolve(path));
if(!roots.length)roots.push(resolve('data/private'));
const connectionString=process.env.SOURCE_DOCUMENT_DATABASE_URL||process.env.ADMIN_DATABASE_URL||process.env.DATABASE_URL;
if(!connectionString&&!process.env.PGHOST)throw new Error('Set SOURCE_DOCUMENT_DATABASE_URL, ADMIN_DATABASE_URL, or PostgreSQL environment variables.');
const client=new pg.Client(connectionString?{connectionString}:{});
async function pdfs(dir){
 const out=[];
 for(const entry of await readdir(dir,{withFileTypes:true})){ 
  const path=resolve(dir,entry.name);
  if(entry.isDirectory())out.push(...await pdfs(path));
  else if(entry.isFile()&&entry.name.toLowerCase().endsWith('.pdf'))out.push(path);
 }
 return out;
}
await client.connect();
let scanned=0,attached=0,skipped=0,unmatched=0;
try{
 await client.query('BEGIN');
 await client.query('SELECT pg_advisory_xact_lock(728410024)');
 for(const path of (await Promise.all(roots.map(pdfs))).flat()){
  scanned++;
  const bytes=await readFile(path),hash=createHash('sha256').update(bytes).digest('hex');
  const matches=await client.query('SELECT id,document_bytes IS NOT NULL AS attached FROM farmer_registration_sources WHERE document_sha256=$1 FOR UPDATE',[hash]);
  if(!matches.rowCount){unmatched++;continue;}
  if(matches.rows.some(row=>row.attached)){skipped++;continue;}
  const row=matches.rows[0];
  await client.query(`UPDATE farmer_registration_sources
     SET document_filename=$2,document_content_type='application/pdf',document_bytes=$3,
         document_size_bytes=$4,document_attached_at=clock_timestamp()
     WHERE id=$1 AND document_bytes IS NULL`,[row.id,basename(path),bytes,bytes.length]);
  attached++;
 }
 await client.query('COMMIT');
 console.log(JSON.stringify({scanned,attached,already_attached:skipped,unmatched},null,2));
}catch(error){await client.query('ROLLBACK');console.error('Attachment failed; transaction rolled back.');process.exitCode=1;}finally{await client.end();}
