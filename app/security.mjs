import {createHash,randomBytes,scrypt as scryptCallback,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
const tokenHash=token=>createHash('sha256').update(token).digest('hex');
const scrypt=promisify(scryptCallback);
export class SessionStore{
 constructor({ttl=8*3600000,limit=2048,now=Date.now}={}){this.ttl=ttl;this.limit=limit;this.now=now;this.entries=new Map();}
 prune(){for(const [key,entry] of this.entries)if(entry.expires<=this.now())this.entries.delete(key);}
 role(token){if(typeof token!=='string'||! /^[a-f0-9]{64}$/.test(token))return null;const key=tokenHash(token),entry=this.entries.get(key);if(!entry||entry.expires<=this.now()){this.entries.delete(key);return null;}return entry.role;}
 valid(token){return this.role(token)!==null;}
 revoke(token){if(typeof token==='string'&&/^[a-f0-9]{64}$/.test(token))this.entries.delete(tokenHash(token));}
 issue(previous,role='administrator'){this.prune();this.revoke(previous);if(this.entries.size>=this.limit)return null;const token=randomBytes(32).toString('hex');this.entries.set(tokenHash(token),{expires:this.now()+this.ttl,role});return token;}
}
// One fingerprint for every configured credential. scrypt keeps the stored value
// from being a fast way to guess the administrator password.
export async function credentialFingerprint(credentials){
 return (await scrypt(JSON.stringify(credentials.map(value=>value||null)),'satima-credential-fingerprint',32,{N:16384,r:8,p:1,maxmem:32*1024*1024})).toString('hex');
}
export class PersistentSessionStore{
 constructor(pool,{ttl=30*86400000,fingerprint}={}){if(!/^[a-f0-9]{64}$/.test(fingerprint||''))throw new Error('A credential fingerprint is required.');this.pool=pool;this.ttl=ttl;this.fingerprint=fingerprint;this.pending=null;}
 // Registers this process's credentials once. The database advances the generation when
 // they differ from the last ones used; a failed attempt is retried on the next request.
 generation(){
  this.pending??=this.pool.query('INSERT INTO auth_credential_state(fingerprint) VALUES($1) ON CONFLICT(singleton) DO UPDATE SET fingerprint=EXCLUDED.fingerprint RETURNING generation::text',[this.fingerprint]).then(({rows:[row]})=>row.generation).catch(error=>{this.pending=null;throw error;});
  return this.pending;
 }
 async role(token){
  if(typeof token!=='string'||!unsignedToken.test(token))return null;
  const {rows:[entry]}=await this.pool.query('SELECT s.role FROM auth_sessions s JOIN auth_credential_state c ON c.generation=s.credential_generation WHERE s.token_hash=$1 AND s.expires_at>now() AND s.credential_generation=$2',[tokenHash(token),await this.generation()]);
  return entry?.role||null;
 }
 async revoke(token){if(typeof token==='string'&&unsignedToken.test(token))await this.pool.query('DELETE FROM auth_sessions WHERE token_hash=$1',[tokenHash(token)]);}
 async issue(previous,role='administrator'){
  const generation=await this.generation(),token=randomBytes(32).toString('hex');
  const client=await this.pool.connect();
  try{await client.query('BEGIN');
   // Holds the generation until commit. A process whose passwords were replaced gets no
   // row, so the sign-in fails instead of returning a session that cannot be used.
   if(!(await client.query('SELECT 1 FROM auth_credential_state WHERE generation=$1 FOR SHARE',[generation])).rowCount){await client.query('ROLLBACK');return null;}
   if(typeof previous==='string'&&unsignedToken.test(previous))await client.query('DELETE FROM auth_sessions WHERE token_hash=$1',[tokenHash(previous)]);
   await client.query('INSERT INTO auth_sessions(token_hash,role,expires_at,credential_generation) VALUES($1,$2,now()+$3::interval,$4)',[tokenHash(token),role,`${this.ttl} milliseconds`,generation]);await client.query('COMMIT');return token;
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 }
 async prune(){await this.pool.query('DELETE FROM auth_sessions WHERE expires_at<=now() OR credential_generation IS DISTINCT FROM (SELECT generation FROM auth_credential_state)');}
}
const unsignedToken=/^[a-f0-9]{64}$/;
export async function hashViewerPassword(password,salt=randomBytes(16)){
 if(typeof password!=='string'||password.length<9)throw new Error('Viewer password must be at least 9 characters.');
 const derived=await scrypt(password,salt,64,{N:16384,r:8,p:1,maxmem:32*1024*1024});
 return `scrypt$16384$8$1$${salt.toString('hex')}$${derived.toString('hex')}`;
}
export function validViewerHash(value){return typeof value==='string'&&/^scrypt\$16384\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(value);}
export async function verifyViewerPassword(password,encoded){
 if(typeof password!=='string'||password.length>1024||!validViewerHash(encoded))return false;
 const [,N,r,p,salt,expected]=encoded.split('$');
 const derived=await scrypt(password,Buffer.from(salt,'hex'),64,{N:Number(N),r:Number(r),p:Number(p),maxmem:32*1024*1024});
 return timingSafeEqual(derived,Buffer.from(expected,'hex'));
}
export class LoginLimiter{
 constructor({limit=10,window=900000,maxKeys=10000,now=Date.now}={}){Object.assign(this,{limit,window,maxKeys,now});this.entries=new Map();}
 prune(){for(const [key,a] of this.entries)if(a.until<=this.now())this.entries.delete(key);}
 attempt(key){let a=this.entries.get(key);if(!a||a.until<=this.now()){this.prune();if(this.entries.size>=this.maxKeys)return false;a={count:0,until:this.now()+this.window};this.entries.set(key,a);}if(a.count>=this.limit)return false;a.count++;return true;}
 clear(key){this.entries.delete(key);}
}
