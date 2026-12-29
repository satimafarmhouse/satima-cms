// Owner-only. Signs every account out by removing all sessions. Required before rolling
// back to a release from before migration 048, which does not check credential generations.
// Usage: ADMIN_DATABASE_URL=... node app/scripts/revoke-sessions.mjs --confirm
import pg from 'pg';
if(process.argv[2]!=='--confirm'||process.argv.length!==3)throw new Error('This signs everyone out. Run again with --confirm.');
const url=new URL(process.env.ADMIN_DATABASE_URL||'');
if(!['localhost','127.0.0.1'].includes(url.hostname)&&url.searchParams.get('sslmode')!=='verify-full')throw new Error('Verified TLS is required for remote databases.');
const db=new pg.Client({connectionString:url.toString(),connectionTimeoutMillis:15000,options:'-c lock_timeout=5000 -c statement_timeout=60000'});
try{await db.connect();const {rowCount}=await db.query('DELETE FROM auth_sessions');console.log(JSON.stringify({sessions_removed:rowCount}));}
catch(error){console.error('Sessions were not removed:',error.code||error.name);process.exitCode=1;}finally{await db.end();}
