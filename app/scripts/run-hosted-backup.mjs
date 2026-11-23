import {readFile,stat,writeFile,unlink} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {dirname,join} from 'node:path';
import {backup} from './backup-hosted.mjs';
// On failure, a short private note explains why: is Docker running, and the last lines PostgreSQL or Docker
// printed (connection strings and passwords removed). It holds the latest failure only, so it never grows.
let detail=null,raw=null;
try{
 const path=process.env.BACKUP_CONFIG_FILE;if(!path)throw new Error('BACKUP_CONFIG_FILE is required');
 if((await stat(path)).mode&0o077)throw new Error('Backup configuration must be private (mode 0600)');
 const config=JSON.parse(await readFile(path,'utf8'));
 for(const key of ['ADMIN_DATABASE_URL','BACKUP_KEY_FILE','BACKUP_DIR','DOCKER'])if(config[key])process.env[key]=config[key];
 detail=join(dirname(path),'scheduled-backup-detail.log');raw=join(dirname(path),'.backup-stderr');
 process.env.BACKUP_ERROR_FILE=raw;
 await backup();
}catch(e){
 console.error('Scheduled backup failed:',e.message);process.exitCode=1;
 if(detail)await note(e).catch(()=>{});
}finally{if(raw)await unlink(raw).catch(()=>{});}

async function note(e){
 const docker=process.env.DOCKER||'/Applications/Docker.app/Contents/Resources/bin/docker';
 const up=await new Promise(r=>execFile(docker,['info','--format','{{.ServerVersion}}'],{timeout:15000},err=>r(!err)));
 let lines=[];try{lines=(await readFile(raw,'utf8')).split('\n');}catch{}
 lines=lines.map(l=>l.replace(/postgres(?:ql)?:\/\/\S+/gi,'[connection removed]').replace(/(password|passwd|pwd|secret|token)\S*\s*[=:]\s*\S+/gi,'$1=[removed]').trim().slice(0,300)).filter(Boolean).slice(-12);
 const text=[`${new Date().toISOString()} Backup failed: ${e.message}`,`Docker: ${up?'running':'not running. The backup needs Docker Desktop open at 12:00.'}`,...lines.map(l=>'  '+l)].join('\n')+'\n';
 await writeFile(detail,text,{mode:0o600});
}
