import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';

export const folder = resolve(process.env.BATIR_DATA || '.batir-data');
mkdirSync(folder,{recursive:true,mode:0o700});
export const db = new DatabaseSync(resolve(folder,'batir.sqlite'));
db.exec(`
 PRAGMA journal_mode=WAL;
 PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,password TEXT,google TEXT UNIQUE,role TEXT NOT NULL,profile TEXT NOT NULL DEFAULT '{}',totp TEXT,step INTEGER DEFAULT -1,recovery TEXT DEFAULT '[]');
 CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid TEXT REFERENCES users(id),purpose TEXT NOT NULL,extra TEXT,expires INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
 CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, kind TEXT NOT NULL,owner TEXT NOT NULL REFERENCES users(id),parent TEXT NOT NULL DEFAULT '',data TEXT NOT NULL,created TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS record_parent ON records(kind,parent);
 CREATE INDEX IF NOT EXISTS record_owner ON records(kind,owner);
 CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,mime TEXT NOT NULL,bytes BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS attempts(key TEXT PRIMARY KEY,count INTEGER NOT NULL,until INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY);
`);
const keyPath=resolve(folder,'master.key');
export const masterKey=(()=>{if(process.env.BATIR_MASTER_KEY){const k=Buffer.from(process.env.BATIR_MASTER_KEY,'hex');if(k.length!==32)throw Error('BATIR_MASTER_KEY doit contenir 64 caractères hexadécimaux.');return k;}
 try{return readFileSync(keyPath);}catch(e){if(e.code!=='ENOENT')throw e;const k=randomBytes(32);try{writeFileSync(keyPath,k,{flag:'wx',mode:0o600});return k;}catch(err){if(err.code==='EEXIST')return readFileSync(keyPath);throw err;}}})();
export const one=(sql,...params)=>db.prepare(sql).get(...params);
export const all=(sql,...params)=>db.prepare(sql).all(...params);
export const run=(sql,...params)=>db.prepare(sql).run(...params);
export const hash=s=>createHash('sha256').update(s).digest('hex');
export const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
export function transaction(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
export function limit(key,max,windowMs){
 const now=Date.now();const a=one('SELECT * FROM attempts WHERE key=?',key);
 if(a && a.until>now && a.count>=max)fail(429,'Trop de tentatives. Réessayez plus tard.');
 if(a && a.until>now)run('UPDATE attempts SET count=count+1 WHERE key=?',key);else run('INSERT OR REPLACE INTO attempts VALUES(?,1,?)',key,now+windowMs);
}
export function text(v,max=4000,required=false){if(v==null&&!required)return '';if(typeof v!=='string'||v.length>max||(required&&!v.trim()))fail(400,'Un champ requis est vide ou dépasse la longueur autorisée.');return v.trim();}
export function choice(v,values){if(!values.includes(v))fail(400,'Choix non reconnu.');return v;}
export const roles=['Professionnel','Maître d’ouvrage','Institution / ONG'];
export const admin=u=>!!u&&!!process.env.BATIR_ADMIN_ID&&u.id===process.env.BATIR_ADMIN_ID;
export const user=id=>one('SELECT * FROM users WHERE id=?',id);
export function person(u,self=false){const p=JSON.parse(u.profile);const {stripeAccount,initiative,...publicFields}=p;
 return {id:u.id,name:u.name,role:u.role,profile:self?{...publicFields,initiative,payoutsConnected:!!stripeAccount}:publicFields,...(self?{email:u.email,mfa:!!u.totp,admin:admin(u)}:{})};}
export function updateProfile(u,patch){const p={...JSON.parse(user(u.id).profile),...patch};run('UPDATE users SET profile=? WHERE id=?',JSON.stringify(p),u.id);}
export function decode(r){return r&&{...r,data:JSON.parse(r.data)};}
export const record=id=>decode(one('SELECT * FROM records WHERE id=?',id));
export const children=(kind,parent)=>all('SELECT * FROM records WHERE kind=? AND parent=? ORDER BY created',kind,parent).map(decode);
export function add(kind,owner,parent,data){const id=randomUUID();run('INSERT INTO records VALUES(?,?,?,?,?,?)',id,kind,owner,parent||'',JSON.stringify(data),new Date().toISOString());return id;}
export const change=(id,d)=>run('UPDATE records SET data=? WHERE id=?',JSON.stringify(d),id);
