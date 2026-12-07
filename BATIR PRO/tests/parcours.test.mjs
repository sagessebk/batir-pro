import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {createHmac} from 'node:crypto';

let child,folder,origin,port;
async function launch(){
 child=spawn(process.execPath,['server.mjs'],{env:{...process.env,BATIR_DATA:folder,PORT:String(port),HOST:'127.0.0.1',APP_URL:origin,STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'',GOOGLE_CLIENT_ID:'',GOOGLE_CLIENT_SECRET:'',OPENAI_API_KEY:''},stdio:['ignore','pipe','pipe']});
 await new Promise((ok,no)=>{child.stdout.once('data',ok);child.once('error',no);child.once('exit',c=>no(Error('Serveur arrêté '+c)));});
}
async function stop(){if(child.exitCode!==null||child.signalCode)return;await new Promise(ok=>{child.once('exit',ok);child.kill();});}
before(async()=>{folder=await mkdtemp(join(tmpdir(),'batir-parcours-'));const s=createServer();await new Promise(ok=>s.listen(0,'127.0.0.1',ok));port=s.address().port;await new Promise(ok=>s.close(ok));origin='http://127.0.0.1:'+port;await launch();});
after(async()=>{await stop();await rm(folder,{recursive:true,force:true});});
function browser(){
 const jar=new Map();
 const request=async(path,body,expected=200)=>{
  const headers={origin,cookie:[...jar].map(([k,v])=>k+'='+v).join('; ')};
  if(body!==undefined)headers['content-type']='application/json';
  const res=await fetch(origin+'/api/'+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});
  for(const c of res.headers.getSetCookie()){const [k,v]=c.split(';')[0].split('=');jar.set(k,v);}
  const d=await res.json();assert.equal(res.status,expected,JSON.stringify(d));return d;
 };
 return {request,act:(action,b={},code=200)=>request('action',{action,...b},code),state:()=>request('state'),get cookies(){return [...jar].map(([k,v])=>k+'='+v).join('; ');}};
}
const password='Compte-de-test-exclusif-42';
async function signup(b,n,role){await b.request('auth/register',{name:n,email:n+'@example.test',password,role});return (await b.state()).me.id;}
function codeFor(secret){const alpha='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bits=[...secret].map(k=>alpha.indexOf(k).toString(2).padStart(5,'0')).join(''),key=Buffer.from(bits.match(/.{8}/g).map(b=>parseInt(b,2))),buf=Buffer.alloc(8);buf.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));const dig=createHmac('sha1',key).update(buf).digest();return String((dig.readUInt32BE(dig[19]&15)&0x7fffffff)%1000000).padStart(6,'0');}
test('Compte, activation authenticator, deuxième étape, code de secours unique et persistance',async()=>{
 const b=browser();await signup(b,'Auth','Professionnel');await b.request('auth/totp/start',{password:'inexact'},401);
 const {secret}=await b.request('auth/totp/start',{password});const {codes}=await b.request('auth/totp/confirm',{code:codeFor(secret)});assert.equal(codes.length,8);assert.equal((await b.state()).me.mfa,true);
 await b.request('auth/logout',{});assert.equal((await b.request('auth/login',{email:'auth@example.test',password})).challenge,true);assert.equal((await b.state()).me,null);
 await b.request('auth/verify',{code:codes[0]});assert.equal((await b.state()).me.name,'Auth');
 await stop();await launch();assert.equal((await b.state()).me.name,'Auth');
 await b.request('auth/logout',{});await b.request('auth/login',{email:'auth@example.test',password});await b.request('auth/verify',{code:codes[0]},401);await b.request('auth/verify',{code:codes[1]});await b.request('auth/totp/disable',{code:codes[2]});assert.equal((await b.state()).me.mfa,false);
});
test('Chantier collectif entre trois comptes, devis, discussion privée, attribution, avis et CRM',async()=>{
 const client=browser(),lead=browser(),artisan=browser(),out=browser();const clientId=await signup(client,'Ecole','Institution / ONG'),leadId=await signup(lead,'Chef','Professionnel'),member=await signup(artisan,'Plombier','Professionnel');
 const post=(await client.act('post',{type:'Opportunité',title:'Sanitaires scolaires',body:'Remplacer la plomberie',currency:'USD'})).id;
 const team=(await lead.act('team',{title:'Équipe eau',project:'École',members:[{id:member,role:'Plomberie'}]})).id;
 const offer={parent:post,team,amount:2150,body:'Pose et essais'};
 await lead.act('bid',offer,409);await artisan.act('inviteReply',{parent:team,accept:true});const bid=(await lead.act('bid',offer)).id;
 await artisan.act('message',{parent:bid,body:'Références disponibles'});await client.act('award',{parent:bid});await client.act('finish',{parent:bid});
 await client.act('review',{parent:bid,target:team,score:5,body:'Équipe ponctuelle'});await client.act('review',{parent:bid,target:member,score:5,body:'Pose soignée'});await lead.act('review',{parent:bid,target:clientId,score:4,body:'Paiement au terme convenu'});
 await lead.act('lead',{title:'École',contact:'Direction',stage:'Terminé',note:'Réception effectuée'});
 assert.ok((await client.state()).records.some(r=>r.kind==='message'));assert.ok(!(await client.state()).records.some(r=>r.kind==='lead'&&r.owner===leadId));const anon=await out.state();assert.equal(anon.records.filter(r=>r.kind==='review').length,3);assert.ok(!anon.records.some(r=>['message','bid','team','lead'].includes(r.kind)));
 await client.act('follow',{parent:leadId});assert.ok((await client.state()).records.some(r=>r.kind==='follow'));
});
test('Marketplace, livraison à l’acheteur, pièces de vérification privées et support',async()=>{
 const seller=browser(),buyer=browser(),guest=browser();await signup(seller,'Atelier','Professionnel');await signup(buyer,'Client','Maître d’ouvrage');
 const file=await fetch(origin+'/api/files',{method:'POST',headers:{origin,cookie:seller.cookies,'content-type':'application/pdf','x-file-name':'metre.pdf'},body:'%PDF-1.4\nTest de livraison'});assert.equal(file.status,201);const {id}=await file.json();
 const p=(await seller.act('product',{title:'Métré',category:'Outil numérique',price:0,currency:'EUR',body:'Modèle de travail',deliveryFile:id})).id;
 assert.equal((await fetch(origin+'/api/files/'+id)).status,404);await buyer.act('order',{parent:p});assert.equal((await fetch(origin+'/api/files/'+id,{headers:{cookie:buyer.cookies}})).status,200);
 await seller.act('verification',{type:'Qualification',body:'Titre professionnel'});assert.ok(!(await buyer.state()).records.some(r=>r.kind==='verification'));
 const t=(await buyer.act('ticket',{title:'Livraison',body:'Besoin d’aide'})).id;await seller.act('supportReply',{parent:t,body:'Message'},403);assert.ok(!(await guest.state()).records.some(r=>r.kind==='ticket'));
 const landing=await fetch(origin+'/');assert.equal(landing.status,200);assert.match(await landing.text(),/Bâtir Pro/);
});
