// Restores synthetic encrypted archives into a disposable container; never uses real data.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createCipheriv,randomBytes} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
const docker=process.env.DOCKER||'/Applications/Docker.app/Contents/Resources/bin/docker',name='satima-restore-test-'+randomBytes(4).toString('hex');
const dir=await mkdtemp(join(tmpdir(),'satima-restore-')),key=randomBytes(32),keyFile=join(dir,'key');
const run=(args,input)=>{const r=spawnSync(docker,args,{input,maxBuffer:1<<26,env:{...process.env,POSTGRES_PASSWORD:key.toString('hex')}});assert.equal(r.status,0,r.stderr?.toString());return r.stdout;};
const sql=(database,text)=>run(['exec','-i',name,'psql','-U','postgres','-d',database,'-v','ON_ERROR_STOP=1','-Atq'],text).toString().trim();
const encrypt=async(file,bytes)=>{const magic=Buffer.from('SATIMA01'),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(magic);const body=Buffer.concat([cipher.update(bytes),cipher.final()]),path=join(dir,file);await writeFile(path,Buffer.concat([magic,iv,body,cipher.getAuthTag()]),{mode:0o600});return path;};
// Same-length edits keep the archive valid, which is how a Neon-only option can be reproduced here.
const replaceAll=(bytes,from,to)=>{assert.equal(from.length,to.length);const copy=Buffer.from(bytes);let count=0,at=-1;while((at=copy.indexOf(from,at+1))!==-1){copy.write(to,at);count++;}assert.ok(count>0,'The archive must contain '+from);return copy;};
const restore=(file,errors)=>spawnSync(process.execPath,[fileURLToPath(new URL('backup-hosted.mjs',import.meta.url)),'restore-isolated',file,name],{encoding:'utf8',env:{...process.env,DOCKER:docker,BACKUP_KEY_FILE:keyFile,BACKUP_ERROR_FILE:errors||''}});
const fresh=()=>{sql('postgres','DROP DATABASE IF EXISTS satima_restore');sql('postgres','CREATE DATABASE satima_restore');};
const tables=()=>sql('satima_restore',"SELECT count(*) FROM pg_tables WHERE schemaname='public'");
try{
 await writeFile(keyFile,key,{mode:0o600});
 run(['run','--rm','-d','--name',name,'-e','POSTGRES_PASSWORD','postgres:18.6']);
 for(let n=0;n<120;n++){if(spawnSync(docker,['exec',name,'pg_isready','-h','127.0.0.1','-U','postgres'],{stdio:'ignore'}).status===0)break;await delay(250);}
 const line='ALTER TABLE ONLY public.notes ALTER COLUMN body SET (pg_attver=12345678);';
 // Names may contain line breaks, which spread one COPY or ALTER statement over several lines.
 const odd='"odd\ntable ""x"" FROM stdin;\n"',oddColumn='"odd\ncolumn"',oddRows=database=>sql(database,`SELECT count(*),md5(string_agg(o::text,'|' ORDER BY n)) FROM ${odd} o`);
 sql('postgres','CREATE DATABASE source');
 sql('source',`CREATE TABLE notes(body text);CREATE TABLE people(id int PRIMARY KEY,name text NOT NULL,photo bytea);CREATE TABLE visits(id int REFERENCES people(id),at date);
  INSERT INTO notes VALUES('${line}'),(E'two\\nlines\\\\.'),('');INSERT INTO people SELECT n,'Person '||n,decode(repeat(md5(n::text),2000),'hex') FROM generate_series(1,200) n;INSERT INTO visits SELECT n,'2026-01-01' FROM generate_series(1,200) n;
  CREATE FUNCTION note_text() RETURNS text LANGUAGE plpgsql AS $body$\nBEGIN\n RETURN 'it''s\n${line}\nend; -- ';\nEND $body$;
  CREATE FUNCTION plain_text() RETURNS text LANGUAGE sql AS E'SELECT \\'\n${line}\n$$ $body$\\'::text';
  CREATE TABLE defaults(body text DEFAULT E'\\\\\n${line}\n',"odd ""name" text);COMMENT ON TABLE defaults IS E'first;\n${line}\nlast';
  CREATE VIEW looks AS SELECT 'a;\n${line}\n'::text AS body;
  CREATE TABLE ${odd}(${oddColumn} text,n int);INSERT INTO ${odd} VALUES('${line}',1),('${line}',2),('COPY a FROM stdin;',3),(E'\\\\.',4),('last',5);
  ALTER TABLE people ALTER COLUMN name SET (n_distinct=1234567);ALTER TABLE visits ALTER COLUMN at SET (n_distinct=7654321);ALTER TABLE ${odd} ALTER COLUMN ${oddColumn} SET (n_distinct=7654321);`);
 const contents=database=>sql(database,"SELECT (SELECT md5(string_agg(body,'|' ORDER BY body)) FROM notes),(SELECT md5(string_agg(p::text,'|' ORDER BY id)) FROM people p),(SELECT count(*) FROM visits),(SELECT count(*) FROM pg_constraint WHERE contype IN('p','f') AND connamespace='public'::regnamespace)");
 // The whole database as SQL, without pg_dump's random \restrict keys.
 const everything=database=>run(['exec',name,'pg_dump','-U','postgres','--no-owner','--no-acl',database]).toString().replace(/^\\(un)?restrict .*$/gm,'');
 const dump=run(['exec',name,'pg_dump','-U','postgres','--format=custom','--no-owner','--no-acl','source']),expected=contents('source');
 sql('source','ALTER TABLE people ALTER COLUMN name RESET (n_distinct);ALTER TABLE visits ALTER COLUMN at RESET (n_distinct);'+`ALTER TABLE ${odd} ALTER COLUMN ${oddColumn} RESET (n_distinct);`);const original=everything('source');assert.ok(original.split(line).length>=6,'The look-alike text must be present');
 const neon=replaceAll(replaceAll(dump,'n_distinct=1234567','pg_attver=12345678'),'n_distinct=7654321','pg_attver=87654321');

 fresh();const good=await encrypt('neon.dump.enc',neon),result=restore(good);
 assert.equal(result.status,0,result.stderr);assert.equal(contents('satima_restore'),expected,'Every row, key and look-alike note must survive');
 assert.match(oddRows('source'),/^5\|/);assert.equal(oddRows('satima_restore'),oddRows('source'),'No row may be lost from a table whose name has line breaks');
 assert.equal(sql('satima_restore','SELECT note_text()'),sql('source','SELECT note_text()'));assert.ok(everything('satima_restore')===original,'The restored database must match the original in full, including function bodies');

 // An option nobody has reviewed must stop the restore, explain itself and save nothing.
 fresh();const errors=join(dir,'errors.txt'),unknown=restore(await encrypt('unknown.dump.enc',replaceAll(dump,'n_distinct=1234567','pg_unknwn=12345678')),errors);
 assert.notEqual(unknown.status,0);assert.match(unknown.stderr,/nothing was saved/);assert.equal(tables(),'0');
 assert.match(await readFile(errors,'utf8'),/pg_unknwn/);

 // An archive cut short, even one that authenticates, must not leave part of the data behind.
 const short=restore(await encrypt('short.dump.enc',neon.subarray(0,Math.floor(neon.length*0.6))));assert.notEqual(short.status,0);assert.equal(tables(),'0');
 const altered=await readFile(good);altered[altered.length>>1]^=1;const damaged=join(dir,'damaged.dump.enc');await writeFile(damaged,altered,{mode:0o600});
 assert.notEqual(restore(damaged).status,0);assert.equal(tables(),'0');
 // Extra bytes after the archive: a reported failure must mean that nothing was saved.
 for(const extra of [1,65536,1<<24]){
  fresh();const padded=restore(await encrypt('padded.dump.enc',Buffer.concat([neon,Buffer.alloc(extra,120)])));
  if(extra===1<<24)assert.notEqual(padded.status,0,'An archive that is not read to its end must fail');
  if(padded.status===0)assert.equal(contents('satima_restore'),expected);else{assert.match(padded.stderr,/nothing was saved/);assert.equal(tables(),'0','A failed restore must save nothing');}
 }
 assert.notEqual(spawnSync(process.execPath,[fileURLToPath(new URL('backup-hosted.mjs',import.meta.url)),'restore-isolated',good,'satima-cms-postgres-1'],{env:{...process.env,BACKUP_KEY_FILE:keyFile}}).status,0,'Only disposable containers are accepted');
 console.log('PASS: Neon-only settings removed, the rest of the database restored exactly; unknown settings and short, damaged or padded archives save nothing when they fail.');
}finally{spawnSync(docker,['stop',name],{stdio:'ignore'});await rm(dir,{recursive:true,force:true});}
