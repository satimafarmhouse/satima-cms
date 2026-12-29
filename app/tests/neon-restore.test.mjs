import test from 'node:test';
import assert from 'node:assert/strict';
import {withoutNeonOptions} from '../neon-restore.mjs';
const option='ALTER TABLE ONLY public.farmers ALTER COLUMN full_name SET (pg_attver=246099768);';
const filter=async(text,size=text.length||1)=>{const bytes=Buffer.from(text),chunks=[];for(let i=0;i<bytes.length;i+=size)chunks.push(bytes.subarray(i,i+size));const out=[];for await(const part of withoutNeonOptions(chunks))out.push(part);return Buffer.concat(out).toString();};

test('Neon column settings are removed only as top-level statements',async()=>{
 const inside={
  'dollar-quoted function':`CREATE FUNCTION f() RETURNS text AS $$\nSELECT 'x;\n${option}\n';\n$$;`,
  'tagged dollar quotes':`CREATE FUNCTION f() RETURNS text AS $_$ $$;\n${option}\n$$ $_$;`,
  'string':`COMMENT ON TABLE a IS 'it''s;\n${option}\n';`,
  'escape string':`COMMENT ON TABLE a IS E'it\\';\n${option}\n\\\\';`,
  'plain string ending in a backslash':`COMMENT ON TABLE a IS '\\';\nCOMMENT ON TABLE a IS 'x;\n${option}\n';`,
  'quoted name':`CREATE TABLE "a;\n${option}\n" (id int);`,
  'nested comment':`/* one /* two */;\n${option}\n*/ SELECT 1;`,
  'unfinished statement':`SELECT 1 AS a$b$,\n${option}`,
  'COPY data':`COPY public.notes (body) FROM stdin;\n${option}\nit's $$ open\n\\.\n`,
  'COPY into a name with line breaks':`COPY public."a\nb ""c"" FROM stdin;\n" ("d\ne") FROM stdin;\n${option}\nit's $$ open\n\\.\n`,
  'COPY data that looks like SQL':`COPY public."from" (stdin) FROM stdin;\nCOPY public.a (b) FROM stdin;\n${option}\n\\.\n`,
  'COPY only in a name':`CREATE TABLE "x\nCOPY a FROM stdin;\n" (copy text, stdin text);`,
  'unicode and parameters':`CREATE FUNCTION f(int) RETURNS text AS $é$ SELECT $1::text;\n${option}\n$é$;`};
 for(const [label,statement] of Object.entries(inside)){
  // A real setting before and after proves the filter knows where each construct ends.
  const text=`SET standard_conforming_strings = on;\n\\restrict it's\n-- it's\n${option}\n${statement}\n${option}\nSELECT 'Wanjikũ';\n`,expected=`SET standard_conforming_strings = on;\n\\restrict it's\n-- it's\n${statement}\nSELECT 'Wanjikũ';\n`;
  for(const size of [1,7,text.length*2])assert.equal(await filter(text,size),expected,`${label}, ${size}-byte parts`);
 }
});
test('Neon settings on names with spaces, quotes and line breaks are removed',async()=>{
 for(const name of ['"two words"','"a ""b"" c"','"a;\nb"','"SET (x);\n\n--"'])for(const size of [1,7,4096]){
  const text=`SELECT 1;\nALTER TABLE ONLY public.${name} ALTER COLUMN ${name} SET (pg_attver=1);\nSELECT 2;\n`;
  assert.equal(await filter(text,size),'SELECT 1;\nSELECT 2;\n',name);
 }
});
test('other settings, unusual string rules and incomplete SQL are not hidden',async()=>{
 for(const other of [option.replace('pg_attver','n_distinct'),option.replace(';',', n_distinct=1);'),' '+option,option+' SELECT 1;'])assert.equal(await filter(other+'\n'),other+'\n');
 await assert.rejects(filter('SET standard_conforming_strings = off;\n'),/Unsupported/);
 for(const cut of ['SELECT 1',"SELECT 'a;\n",'COPY public.a (b) FROM stdin;\n1\n'])await assert.rejects(filter(cut),/middle of a statement/);
});
