import {all,one,run,user,person,admin,updateProfile,children,choice,text,fail,roles,record,decode,add,change,limit} from './store.mjs';

const publicKinds=new Set(['post','comment','product','review']);
const signed=u=>{if(!u)fail(401,'Connectez-vous pour continuer.');};
const deny=()=>fail(403,'Cette action est réservée aux participants concernés.');
const required=(v,max)=>text(v,max,true);
export function get(id,kind){if(typeof id!=='string')fail(400,'Identifiant requis.');const r=record(id);if(!r||kind&&r.kind!==kind)fail(404,'Dossier introuvable.');return r;}
export function parties(r){
 if(r.kind==='bid')return [...new Set([r.owner,get(r.parent,'post').owner,...(r.data.participants||[])])];
 if(r.kind==='order')return [r.owner,get(r.parent,'product').owner];
 if(r.kind==='team')return [r.owner,...r.data.members.map(m=>m.id)];
 return [r.owner];
}
function readable(r,u){
 if(publicKinds.has(r.kind))return true;
 if(!u)return false;
 if(r.owner===u.id)return true;
 if(r.kind==='verification')return admin(u);
 if(r.kind==='ticket')return admin(u);
 if(r.kind==='supportReply')return admin(u)||get(r.parent,'ticket').owner===u.id;
 if(['bid','order','team'].includes(r.kind))return parties(r).includes(u.id);
 if(r.kind==='message'||r.kind==='milestone')return parties(get(r.parent)).includes(u.id);
 return false;
}
export function fileVisible(id,u){
 const f=one('SELECT owner FROM files WHERE id=?',id);if(!f)return false;if(f.owner===u?.id)return true;
 return all("SELECT * FROM records WHERE json_extract(data,'$.attachment')=? OR json_extract(data,'$.file')=? OR json_extract(data,'$.deliveryFile')=?",id,id,id).map(decode).some(r=>{
  if(r.kind==='product'&&r.data.deliveryFile===id)return u&&children('order',r.id).some(o=>o.owner===u.id&&o.data.status==='paid');
  return readable(r,u);
 });
}
const attachment=(id,u)=>{if(!id)return '';if(typeof id!=='string'||!one('SELECT id FROM files WHERE id=? AND owner=?',id,u.id))fail(400,'Pièce jointe inconnue.');return id;};
function amount(v,allowZero=false){const n=Number(v);if(!Number.isFinite(n)||(!allowZero&&n<=0)||n<0||n>1e9||Math.abs(n*100-Math.round(n*100))>0.0001)fail(400,'Montant invalide.');return n;}
const currency=v=>choice(v||'USD',['USD','EUR','CDF','XOF','XAF']);
function date(v){if(!v)return '';const d=new Date(v);if(!Number.isFinite(d.getTime()))fail(400,'Date invalide.');return text(v,40);}
export function state(u){
 const records=all('SELECT * FROM records ORDER BY created DESC').map(decode).filter(r=>readable(r,u)).map(r=>{
  if(r.kind==='product'&&u?.id!==r.owner){const {delivery,deliveryFile,...d}=r.data;const paid=u&&children('order',r.id).some(o=>o.owner===u.id&&o.data.status==='paid');if(!paid)return {...r,data:d};}
  return r;
 });
 const env=process.env;
 return {me:u?person(u,true):null,people:all('SELECT * FROM users ORDER BY name').map(p=>person(p)),records,
  config:{google:!!(env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET),email:!!(env.RESEND_API_KEY&&env.MAIL_FROM),ai:!!env.OPENAI_API_KEY,payments:!!(env.STRIPE_SECRET_KEY&&env.STRIPE_WEBHOOK_SECRET),promotion:!!env.BATIR_PROMOTION_PRICE,showcase:!!env.BATIR_SHOWCASE_PRICE}};
}
export function editProfile(u,b){
 signed(u);const patch={};for(const k of ['trade','city','bio','references','skills','org','initiative'])if(k in b)patch[k]=text(b[k],k==='bio'||k==='references'?4000:250);
 const name=b.name===undefined?u.name:required(b.name,100),role=b.role===undefined?u.role:choice(b.role,roles);
 const prev=JSON.parse(u.profile);if(name!==u.name||Object.keys(patch).some(k=>['trade','references','skills','org'].includes(k)&&patch[k]!==prev[k]))patch.badges=[];
 run('UPDATE users SET name=?,role=? WHERE id=?',name,role,u.id);updateProfile(u,patch);return {ok:true};
}
export function action(u,b){
 signed(u);const id=(kind,parent,data)=>({ok:true,id:add(kind,u.id,parent,data)}),own=r=>{if(r.owner!==u.id)deny();};
 switch(b.action){
 case 'follow':{if(typeof b.parent!=='string'||u.id===b.parent||!user(b.parent))fail(400,'Profil non disponible.');const old=children('follow',b.parent).find(x=>x.owner===u.id);if(old){run('DELETE FROM records WHERE id=?',old.id);return {ok:true,following:false};}return id('follow',b.parent,{});}
 case 'ticket':return id('ticket','',{title:required(b.title,160),body:required(b.body,6000),status:'open'});
 case 'supportReply':{const t=get(b.parent,'ticket');if(t.owner!==u.id&&!admin(u))deny();return id('supportReply',t.id,{body:required(b.body,6000)});}
 case 'post':{
  const type=choice(b.type,['Opportunité','Réalisation','Discussion']);const fee=amount(b.fee||0,true);
  if(fee&&!stateConfigPayments())fail(400,'Activez les paiements avant de demander des frais de dossier.');
  return id('post','',{type,title:required(b.title,180),body:required(b.body,8000),trade:text(b.trade,130),city:text(b.city,160),budget:text(String(b.budget||''),120),deadline:date(b.deadline),payment:choice(b.payment||'direct',['direct','plateforme']),procedure:text(b.procedure,1500),fee,currency:currency(b.currency),attachment:attachment(b.attachment,u)});
 }
 case 'comment':{const p=get(b.parent,'post');return id('comment',p.id,{body:required(b.body,3000)});}
 case 'team':{
  if(!Array.isArray(b.members)||b.members.length>60)fail(400,'Liste des membres invalide.');const used=new Set([u.id]);
  const members=b.members.map(m=>{if(!m||typeof m.id!=='string'||used.has(m.id)||!user(m.id))fail(400,'Membre inconnu ou en double.');used.add(m.id);return {id:m.id,role:required(m.role,120),status:'pending'};});
  return id('team','',{title:required(b.title,150),project:required(b.project,250),members});
 }
 case 'inviteReply':{const t=get(b.parent,'team'),m=t.data.members.find(m=>m.id===u.id);if(!m)deny();if(m.status!=='pending'||typeof b.accept!=='boolean')fail(409,'Invitation déjà traitée ou réponse invalide.');
  m.status=b.accept?'accepted':'declined';change(t.id,t.data);return {ok:true};}
 case 'bid':{
  const p=get(b.parent,'post');if(p.owner===u.id||p.data.type!=='Opportunité')deny();
  if(p.data.status||p.data.deadline&&Date.parse(p.data.deadline)+(p.data.deadline.length===10?86400000:0)<=Date.now())fail(409,'Ce marché est fermé.');
  if(children('bid',p.id).some(r=>r.owner===u.id))fail(409,'Vous avez déjà déposé une offre.');
  if(p.data.fee&&!children('payment',p.id).some(r=>r.owner===u.id&&r.data.purpose==='fee'&&r.data.status==='paid'))fail(402,'Réglez les frais de dossier avant le dépôt.');
  let participants=[];if(b.team){const t=get(b.team,'team');own(t);if(t.data.members.some(m=>m.status==='pending')||!t.data.members.some(m=>m.status==='accepted'))fail(409,'Attendez la réponse des membres et au moins une acceptation.');participants=t.data.members.filter(m=>m.status==='accepted').map(m=>m.id);}
  return id('bid',p.id,{team:b.team||'',participants,amount:amount(b.amount),currency:p.data.currency,body:required(b.body,8000),attachment:attachment(b.attachment,u),status:'submitted'});
 }
 case 'award':case 'finish':{
  const r=get(b.parent,'bid'),p=get(r.parent,'post');own(p);
  if(b.action==='award'){if(r.data.status!=='submitted'||p.data.status)fail(409,'Une offre a déjà été retenue.');p.data.status='awarded';r.data.status='awarded';for(const other of children('bid',p.id).filter(x=>x.id!==r.id))change(other.id,{...other.data,status:'declined'});}
  else{if(r.data.status!=='awarded')fail(409,'Seul un chantier attribué peut être clôturé.');r.data.status='finished';p.data.status='finished';}
  change(r.id,r.data);change(p.id,p.data);return {ok:true};
 }
 case 'message':{const r=get(b.parent);if(!['order','bid'].includes(r.kind)||!parties(r).includes(u.id))deny();return id('message',r.id,{body:required(b.body,8000),attachment:attachment(b.attachment,u)});}
 case 'review':{const r=get(b.parent,'bid'),client=get(r.parent,'post').owner;
  if(r.data.status!=='finished'||!parties(r).includes(u.id))deny();
  const targets=u.id===client?[r.owner,...r.data.participants,r.data.team].filter(Boolean):[client];
  if(!targets.includes(b.target)||b.target===u.id)deny();
  if(children('review',r.id).some(x=>x.owner===u.id&&x.data.target===b.target))fail(409,'Cet avis a déjà été déposé.');
  return id('review',r.id,{target:b.target,score:choice(Number(b.score),[1,2,3,4,5]),body:required(b.body,3000),project:get(r.parent).data.title});
 }
 case 'lead':{const data={title:required(b.title,180),contact:text(b.contact,180),stage:required(b.stage,100),note:text(b.note,4000),due:date(b.due)};if(!b.id)return id('lead','',data);const r=get(b.id,'lead');own(r);change(r.id,data);return {ok:true,id:r.id};}
 case 'product':return id('product','',{title:required(b.title,180),category:choice(b.category,['Formation','Outil numérique','Prestation','Matériel']),body:required(b.body,8000),price:amount(b.price,true),currency:currency(b.currency),delivery:text(b.delivery,3000),deliveryFile:attachment(b.deliveryFile,u)});
 case 'order':{const p=get(b.parent,'product');if(p.owner===u.id)deny();const prev=children('order',p.id).find(o=>o.owner===u.id&&o.data.status!=='cancelled');if(prev)return {ok:true,id:prev.id};return id('order',p.id,{seller:p.owner,amount:p.data.price,currency:p.data.currency,status:p.data.price?'pending':'paid'});}
 case 'verification':return id('verification','',{type:choice(b.type,['Identité','Qualification','Référence']),body:required(b.body,4000),file:attachment(b.file,u),status:'pending'});
 case 'moderate':{if(!admin(u))deny();const r=get(b.parent,'verification');if(r.owner===u.id||typeof b.accept!=='boolean')deny();if(r.data.status!=='pending')fail(409,'Dossier déjà examiné.');change(r.id,{...r.data,status:b.accept?'accepted':'declined',decision:text(b.body,1200)});
  if(b.accept){const a=user(r.owner),p=JSON.parse(a.profile);updateProfile(a,{badges:[...new Set([...(p.badges||[]),r.data.type])]});}return {ok:true};}
 case 'rule':{const r=get(b.parent),when=date(b.when);if(!['bid','order'].includes(r.kind)||!parties(r).includes(u.id)||u.id===b.to||!parties(r).includes(b.to))deny();if(!when||Date.parse(when)<=Date.now())fail(400,'Choisissez une échéance future.');
  return id('rule',r.id,{to:b.to,when,msg:required(b.msg,4000),status:'scheduled'});}
 case 'cancelRule':{const r=get(b.parent,'rule');own(r);if(r.data.status!=='scheduled')fail(409,'Relance déjà traitée.');change(r.id,{...r.data,status:'cancelled'});return {ok:true};}
 default:fail(404,'Action inconnue.');
 }
}
function stateConfigPayments(){return !!(process.env.STRIPE_SECRET_KEY&&process.env.STRIPE_WEBHOOK_SECRET);}
export function dispatchRules(){
 for(const r of all("SELECT * FROM records WHERE kind='rule' AND json_extract(data,'$.status')='scheduled'").map(decode)){
  if(Date.parse(r.data.when)>Date.now())continue;
  const thread=get(r.parent);if(parties(thread).includes(r.owner)&&parties(thread).includes(r.data.to))add('message',r.owner,r.parent,{body:r.data.msg,to:r.data.to,rule:r.id});
  change(r.id,{...r.data,status:'sent'});
 }
}
