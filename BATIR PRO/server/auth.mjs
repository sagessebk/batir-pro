import {randomBytes,randomUUID,scrypt as derive,timingSafeEqual,createCipheriv,createDecipheriv,createHmac,createHash,createPublicKey,verify} from 'node:crypto';
import {promisify} from 'node:util';
import {one,run,user,hash,masterKey,fail,limit,roles,choice,text,transaction} from './store.mjs';
const scrypt=promisify(derive), alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const random=()=>randomBytes(32).toString('base64url');
const same=(a,b)=>a.length===b.length&&timingSafeEqual(a,b);
const emailOf=v=>{const e=text(v,254,true).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))fail(400,'Adresse e-mail invalide.');return e;};
async function encodePassword(password,salt=randomBytes(16).toString('hex')){
 if(typeof password!=='string'||password.length>256)fail(400,'Mot de passe invalide.');
 const out=await scrypt(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024});return salt+':'+out.toString('hex');
}
function protect(value){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',masterKey,iv);const b=Buffer.concat([c.update(value),c.final()]);return [iv,c.getAuthTag(),b].map(x=>x.toString('base64')).join('.');}
function unprotect(value){const [iv,tag,b]=value.split('.').map(x=>Buffer.from(x,'base64'));const d=createDecipheriv('aes-256-gcm',masterKey,iv);d.setAuthTag(tag);return Buffer.concat([d.update(b),d.final()]).toString();}
function base32(bytes){const bits=[...bytes].map(v=>v.toString(2).padStart(8,'0')).join('');return bits.match(/.{1,5}/g).map(v=>alphabet[parseInt(v.padEnd(5,'0'),2)]).join('');}
export function totp(secret,step){const bits=[...secret].map(v=>alphabet.indexOf(v).toString(2).padStart(5,'0')).join('');
 const key=Buffer.from(bits.match(/.{8}/g).map(x=>parseInt(x,2)));const time=Buffer.alloc(8);time.writeBigUInt64BE(BigInt(step));
 const m=createHmac('sha1',key).update(time).digest(),offset=m[19]&15;return ((m.readUInt32BE(offset)&0x7fffffff)%1000000).toString().padStart(6,'0');}
function matchStep(secret,code,last){const t=Math.floor(Date.now()/30000);return [t,t-1,t+1].find(i=>i>last&&same(Buffer.from(totp(secret,i)),Buffer.from(code)));}
function checkSecond(u,raw){
 const code=text(raw,80,true);const step=matchStep(unprotect(u.totp),code,u.step);
 if(step!==undefined){run('UPDATE users SET step=? WHERE id=?',step,u.id);return;}
 const list=JSON.parse(u.recovery),i=list.indexOf(hash(code.toUpperCase()));if(i<0)fail(401,'Code incorrect ou déjà utilisé.');
 list.splice(i,1);run('UPDATE users SET recovery=? WHERE id=?',JSON.stringify(list),u.id);
}
function getCookie(ctx,name){return (ctx.req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(name+'='))?.slice(name.length+1)||'';}
function cookie(ctx,name,value,seconds){ctx.cookies.push(name+'='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+seconds+(ctx.origin.startsWith('https:')?'; Secure':''));}
function ticket(ctx,purpose,uid,seconds,extra='',name='bp_session'){
 const tok=random();run('DELETE FROM sessions WHERE token=?',hash(getCookie(ctx,name)));run('INSERT INTO sessions VALUES(?,?,?,?,?)',hash(tok),uid,purpose,extra,Date.now()+seconds*1000);cookie(ctx,name,tok,seconds);
}
function current(ctx,purpose,name='bp_session'){return one('SELECT * FROM sessions WHERE token=? AND purpose=? AND expires>?',hash(getCookie(ctx,name)),purpose,Date.now());}
export function currentUser(ctx){const s=current(ctx,'login');return s&&user(s.uid);}
function login(ctx,u){const challenge=!!u.totp;ticket(ctx,challenge?'challenge':'login',u.id,challenge?300:7*86400);return {ok:true,challenge};}
function redirect(url){return {redirect:url};}
const cb=ctx=>ctx.origin+'/api/auth/google/callback';
export async function auth(path,ctx,b){
 const {ip}=ctx;
 if(path==='forgot'){
  const email=emailOf(b.email);limit('forgot:'+ip,12,3600000);limit('forgot-address:'+hash(email),3,3600000);
  if(!process.env.RESEND_API_KEY||!process.env.MAIL_FROM)fail(503,'La récupération par e-mail doit être activée par l’administrateur.');
  const u=one('SELECT * FROM users WHERE email=?',email);
  if(u?.password){
   const token=random();run("DELETE FROM sessions WHERE uid=? AND purpose='reset'",u.id);run('INSERT INTO sessions VALUES(?,?,?,?,?)',hash(token),u.id,'reset','',Date.now()+1800000);
   const response=await fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({from:process.env.MAIL_FROM,to:[u.email],subject:'Réinitialiser votre mot de passe Bâtir Pro',text:'Pour choisir un nouveau mot de passe dans les 30 prochaines minutes, ouvrez ce lien : '+ctx.origin+'/?reset='+token})});
   if(!response.ok){run('DELETE FROM sessions WHERE token=?',hash(token));console.error('Envoi de récupération indisponible',response.status);}
  }
  return {ok:true};
 }
 if(path==='reset'){
  limit('reset:'+ip,15,600000);if(typeof b.password!=='string'||b.password.length<12)fail(400,'Choisissez un mot de passe d’au moins 12 caractères.');
  const token=hash(text(b.token,120,true));if(!one("SELECT uid FROM sessions WHERE token=? AND purpose='reset' AND expires>?",token,Date.now()))fail(400,'Lien invalide ou expiré.');
  const password=await encodePassword(b.password);
  return transaction(()=>{const s=one("SELECT uid FROM sessions WHERE token=? AND purpose='reset' AND expires>?",token,Date.now());if(!s)fail(400,'Lien invalide ou expiré.');
   run('UPDATE users SET password=? WHERE id=?',password,s.uid);run('DELETE FROM sessions WHERE uid=?',s.uid);return {ok:true};});
 }
 if(path==='register'){
  limit('register:'+ip,12,3600000);const email=emailOf(b.email),name=text(b.name,100,true),role=choice(b.role,roles);
  if(typeof b.password!=='string'||b.password.length<12)fail(400,'Choisissez un mot de passe d’au moins 12 caractères.');
  const password=await encodePassword(b.password);if(one('SELECT id FROM users WHERE email=?',email))fail(409,'Cette adresse est déjà associée à un compte.');
  const id=randomUUID();run('INSERT INTO users(id,name,email,password,role) VALUES(?,?,?,?,?)',id,name,email,password,role);return login(ctx,user(id));
 }
 if(path==='login'){
  const email=emailOf(b.email);limit('login:'+ip,45,600000);limit('account:'+hash(email),12,600000);
  const u=one('SELECT * FROM users WHERE email=?',email),p=u?.password||'00000000000000000000000000000000:'+('0'.repeat(128));
  const result=await encodePassword(b.password,p.split(':')[0]);if(!u?.password||!same(Buffer.from(result),Buffer.from(p)))fail(401,'Adresse ou mot de passe incorrect.');return login(ctx,u);
 }
 if(path==='verify'){const s=current(ctx,'challenge');if(!s)fail(401,'Reconnectez-vous pour saisir votre code.');
  limit('mfa:'+s.uid,10,300000);return transaction(()=>{checkSecond(user(s.uid),b.code);ticket(ctx,'login',s.uid,7*86400);return {ok:true};});}
 if(path==='logout'){run('DELETE FROM sessions WHERE token=?',hash(getCookie(ctx,'bp_session')));cookie(ctx,'bp_session','',0);return {ok:true};}
 if(path.startsWith('totp/')){
  const u=currentUser(ctx);if(!u)fail(401,'Connectez-vous.');limit('settings:'+u.id,18,300000);
  if(path==='totp/start'){
   if(u.totp)fail(409,'La double authentification est déjà activée.');
   if(u.password){const p=await encodePassword(b.password||'',u.password.split(':')[0]);if(!same(Buffer.from(u.password),Buffer.from(p)))fail(401,'Confirmez votre mot de passe.');}
   const secret=base32(randomBytes(20));ticket(ctx,'enroll',u.id,600,protect(secret),'bp_enroll');
   return {secret,uri:'otpauth://totp/'+encodeURIComponent('Bâtir Pro:'+u.email)+'?issuer='+encodeURIComponent('Bâtir Pro')+'&secret='+secret};
  }
  if(path==='totp/confirm'){const s=current(ctx,'enroll','bp_enroll');if(!s||s.uid!==u.id||u.totp)fail(400,'Recommencez l’activation.');const step=matchStep(unprotect(s.extra),text(b.code,8,true),-1);if(step===undefined)fail(400,'Code incorrect.');
   const codes=Array.from({length:8},()=>randomBytes(6).toString('hex').toUpperCase());transaction(()=>{run('UPDATE users SET totp=?,step=?,recovery=? WHERE id=?',s.extra,step,JSON.stringify(codes.map(hash)),u.id);run('DELETE FROM sessions WHERE uid=?',u.id);ticket(ctx,'login',u.id,7*86400);});return {codes};}
  if(path==='totp/disable'&&u.totp){return transaction(()=>{checkSecond(u,b.code);run("UPDATE users SET totp=NULL,step=-1,recovery='[]' WHERE id=?",u.id);run('DELETE FROM sessions WHERE uid=?',u.id);ticket(ctx,'login',u.id,7*86400);return {ok:true};});}
 }
 if(path==='google'||path==='google/callback'){
  const client=process.env.GOOGLE_CLIENT_ID,secret=process.env.GOOGLE_CLIENT_SECRET;if(!client||!secret)fail(503,'La connexion Google doit être configurée par l’administrateur.');
  if(path==='google'){
   limit('oauth:'+ip,30,600000);const state=random(),verifier=random(),nonce=random();
   ticket(ctx,'oauth',null,600,JSON.stringify({state,verifier,nonce}),'bp_google');
   const q=new URLSearchParams({client_id:client,redirect_uri:cb(ctx),response_type:'code',scope:'openid email profile',state,nonce,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
   return redirect('https://accounts.google.com/o/oauth2/v2/auth?'+q);
  }
  const s=current(ctx,'oauth','bp_google');if(!s)fail(401,'Session Google expirée.');const {state,verifier,nonce}=JSON.parse(s.extra);
  if(ctx.url.searchParams.get('state')!==state)fail(401,'Échec de la vérification Google.');run('DELETE FROM sessions WHERE token=?',s.token);cookie(ctx,'bp_google','',0);
  const t=await fetch('https://oauth2.googleapis.com/token',{method:'POST',signal:AbortSignal.timeout(15000),body:new URLSearchParams({code:ctx.url.searchParams.get('code')||'',client_id:client,client_secret:secret,redirect_uri:cb(ctx),grant_type:'authorization_code',code_verifier:verifier})});
  if(!t.ok)fail(401,'Google a refusé la connexion.');const {id_token}=await t.json();
  if(typeof id_token!=='string')fail(401,'Jeton Google manquant.');
  const [h,p,sig]=id_token.split('.');const header=JSON.parse(Buffer.from(h,'base64url')),g=JSON.parse(Buffer.from(p,'base64url'));
  const keys=await fetch('https://www.googleapis.com/oauth2/v3/certs',{signal:AbortSignal.timeout(15000)}).then(r=>r.json());
  const jwk=keys.keys.find(k=>k.kid===header.kid&&k.kty==='RSA');
  if(!jwk||header.alg!=='RS256'||!verify('RSA-SHA256',Buffer.from(h+'.'+p),createPublicKey({key:jwk,format:'jwk'}),Buffer.from(sig,'base64url'))||!['accounts.google.com','https://accounts.google.com'].includes(g.iss)||g.aud!==client||g.exp<=Date.now()/1000||g.nonce!==nonce||!g.email_verified||!g.sub)fail(401,'Identité Google non confirmée.');
  const email=emailOf(g.email);let u=one('SELECT * FROM users WHERE google=?',g.sub);
  if(!u){if(one('SELECT id FROM users WHERE email=?',email))fail(409,'Cette adresse possède déjà un compte. Utilisez votre méthode de connexion initiale.');
   const id=randomUUID();run('INSERT INTO users(id,name,email,google,role) VALUES(?,?,?,?,?)',id,text(g.name||email,100,true),email,g.sub,roles[0]);u=user(id);}
  return redirect(login(ctx,u).challenge?'/?challenge=1':'/');
 }
 fail(404,'Action inconnue.');
}
