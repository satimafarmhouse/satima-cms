// Neon adds its own column option (pg_attver), which standard PostgreSQL rejects.
// Removes only complete top-level statements that set it from pg_restore's SQL output.
// Text inside function bodies, strings, quoted names, comments and COPY data is untouched.
// Statements are judged whole, because a quoted name can contain spaces and line breaks.
const name='(?:"(?:[^"]|"")+"|[\\w$\\x80-\\xff]+)';
const neonOption=new RegExp(`^ALTER TABLE ONLY ${name}(?:\\.${name})? ALTER COLUMN ${name} SET \\(pg_attver=[0-9]+\\);$`);
const token=/\s+|--|\/\*|'|"|;|\$(?:[A-Za-z_\x80-\xff][\w\x80-\xff]*)?\$|[\w\x80-\xff][\w$\x80-\xff]*|[^]/y;

// Follows PostgreSQL's quoting rules across lines. "between" is true between statements.
// "copy" is true once a COPY ... FROM stdin statement has ended, so data lines follow.
class SqlPosition{
 open=null;between=true;copy=false;first='';last='';fromStdin=false;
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
    else if(text===';'){this.copy||=this.first==='copy'&&this.fromStdin;this.between=true;}
    else if(text.trim()){
     const word=text.toLowerCase();
     if(this.between){this.first=word;this.last='';this.fromStdin=false;}
     if(this.last==='from'&&word==='stdin')this.fromStdin=true;
     this.last=word;this.between=false;
     if(text==="'"||text==='"')this.open={kind:'quote',quote:text,escapes:text==="'"&&/^e$/i.test(previous)};
     else if(text.length>1&&text[0]==='$')this.open={kind:'dollar',tag:text};
    }
    previous=text;
   }
  }
 }
}

export async function* withoutNeonOptions(source){
 const sql=new SqlPosition();let statement=[],rest='';
 // Returns the lines that are ready to pass on; an unfinished statement is held back.
 const read=line=>{
  if(sql.copy){if(line==='\\.')sql.copy=false;return [line];}
  if(!statement.length){
   if(line[0]==='\\')return [line]; // A psql command such as \restrict.
   if(/^SET standard_conforming_strings = (?!on;)/.test(line))throw new Error('Unsupported string setting in the archive.');
  }
  statement.push(line);sql.read(line);
  if(sql.open||!sql.between)return [];
  const lines=statement;statement=[];
  return neonOption.test(lines.join('\n'))?[]:lines;
 };
 // latin1 maps every byte to one character, so the data passes through unchanged.
 for await(const chunk of source){
  const lines=(rest+chunk.toString('latin1')).split('\n');rest=lines.pop();
  const kept=lines.flatMap(read);if(kept.length)yield Buffer.from(kept.join('\n')+'\n','latin1');
 }
 if(rest){const kept=read(rest);if(kept.length)yield Buffer.from(kept.join('\n'),'latin1');}
 if(sql.copy||statement.length)throw new Error('The archive ended in the middle of a statement.');
}
