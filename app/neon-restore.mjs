// Neon adds its own column option (pg_attver), which standard PostgreSQL rejects.
// Removes only complete top-level statements that set it from pg_restore's SQL output.
// Text inside function bodies, strings, quoted names, comments and COPY data is untouched.
const neonOption=/^ALTER TABLE ONLY [^ ]+ ALTER COLUMN [^ ]+ SET \(pg_attver=[0-9]+\);$/;
const token=/\s+|--|\/\*|'|"|;|\$(?:[A-Za-z_\x80-\xff][\w\x80-\xff]*)?\$|[\w\x80-\xff][\w$\x80-\xff]*|[^]/y;

// Follows PostgreSQL's quoting rules across lines. "between" is true between statements.
class SqlPosition{
 open=null;between=true;
 read(line){
  let at=0,previous='';
  while(at<line.length){
   const {open}=this;
   if(open?.kind==='comment'){
    const next=/\/\*|\*\//g;next.lastIndex=at;const found=next.exec(line);if(!found)return;
    at=next.lastIndex;open.depth+=found[0]==='/*'?1:-1;if(!open.depth)this.open=null;
   }else if(open?.kind==='dollar'){
    const end=line.indexOf(open.tag,at);if(end<0)return;at=end+open.tag.length;this.open=null;
   }else if(open){
    if(open.escapes&&line[at]==='\\')at+=2;
    else if(line[at]!==open.quote)at++;
    else if(line[at+1]===open.quote)at+=2;
    else{at++;this.open=null;}
   }else{
    token.lastIndex=at;const [text]=token.exec(line);at=token.lastIndex;
    if(text==='--')return;
    if(text==='/*')this.open={kind:'comment',depth:1};
    else if(text===';')this.between=true;
    else if(text.trim()){
     this.between=false;
     if(text==="'"||text==='"')this.open={kind:'quote',quote:text,escapes:text==="'"&&/^e$/i.test(previous)};
     else if(text.length>1&&text[0]==='$')this.open={kind:'dollar',tag:text};
    }
    previous=text;
   }
  }
 }
}

export async function* withoutNeonOptions(source){
 const sql=new SqlPosition();let copying=false,rest='';
 const keep=line=>{
  if(copying){if(line==='\\.')copying=false;return true;}
  if(sql.open||!sql.between){sql.read(line);return true;}
  if(neonOption.test(line))return false;
  if(line[0]==='\\')return true; // A psql command such as \restrict.
  if(/^SET standard_conforming_strings = (?!on;)/.test(line))throw new Error('Unsupported string setting in the archive.');
  if(/^COPY .* FROM stdin;$/.test(line)){copying=true;return true;}
  sql.read(line);return true;
 };
 // latin1 maps every byte to one character, so the data passes through unchanged.
 for await(const chunk of source){
  const lines=(rest+chunk.toString('latin1')).split('\n');rest=lines.pop();
  const kept=lines.filter(keep);if(kept.length)yield Buffer.from(kept.join('\n')+'\n','latin1');
 }
 if(rest&&keep(rest))yield Buffer.from(rest,'latin1');
 if(copying||sql.open||!sql.between)throw new Error('The archive ended in the middle of a statement.');
}
