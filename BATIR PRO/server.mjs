import {createServer} from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname,resolve,extname,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {db,run,one,all,decode,transaction,limit,fail,text,choice} from './server/store.mjs';
import {auth,currentUser} from './server/auth.mjs';
import {state,editProfile,action,fileVisible,dispatchRules} from './server/network.mjs';
import {createServices} from './server/integrations.mjs';
import {commercial,webhook} from './server/commerce.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'public');
const port=Number(process.env.PORT||4173),host=process.env.HOST||'127.0.0.1';
const origin=new URL(process.env.APP_URL||'http://127.0.0.1:'+port).origin;
const mime={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.jpg':'image/jpeg','.png':'image/png','.webp':'image/webp','.ico':'image/x-icon','.woff2':'font/woff2'};
const services=createServices({...process.env,APP_URL:origin});
const guards={'X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'"};
async function body(req,max){const parts=[];let n=0;for await(const p of req){n+=p.length;if(n>max)fail(413,'Fichier ou message trop volumineux.');parts.push(p);}return Buffer.concat(parts);}
async function json(req){if(req.headers['content-type']?.split(';')[0]!=='application/json')fail(415,'Format JSON requis.');let b;try{b=JSON.parse((await body(req,96*1024)).toString());}catch(e){if(e.status)throw e;fail(400,'Données JSON invalides.');}if(!b||typeof b!=='object'||Array.isArray(b))fail(400,'Données invalides.');return b;}
function putFile(u,name,type,bytes){
 if(!bytes.length||bytes.length>12*1024*1024)fail(400,'Fichier vide ou trop volumineux (12 Mo maximum).');
 const hex=bytes.subarray(0,12).toString('hex');
 const valid=type==='image/png'&&hex.startsWith('89504e470d0a1a0a')||type==='image/jpeg'&&hex.startsWith('ffd8ff')||type==='application/pdf'&&bytes.subarray(0,5).toString()==='%PDF-'||type==='image/webp'&&bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';
 if(!valid)fail(415,'Utilisez un document PDF ou une image JPEG, PNG ou WebP.');
 const size=one('SELECT coalesce(sum(length(bytes)),0) AS total FROM files WHERE owner=?',u.id).total;if(size+bytes.length>250*1024*1024)fail(413,'Espace de fichiers du compte épuisé.');
 const id=randomUUID();run('INSERT INTO files VALUES(?,?,?,?,?)',id,u.id,name,type,bytes);return id;
}
async function assistant(u,b){const task=choice(b.task,['guide','draft','image']);const prompt=text(b.body,8000,true);
 limit('ai:'+u.id+task,task==='image'?5:50,86400000);
 if(task==='image'){const img=await services.image(prompt),id=putFile(u,'illustration.webp',img.mime,Buffer.from(img.base64,'base64'));return {id,image:'/api/files/'+id};}
 const context=task==='guide'?all("SELECT data FROM records WHERE owner=? AND kind='lead' ORDER BY created DESC LIMIT 12",u.id).map(x=>{const d=JSON.parse(x.data);return {titre:d.title,étape:d.stage,échéance:d.due};}):[];
 return {text:await services.text(JSON.stringify({demande:prompt,action:task,suivi:context}))};
}
export const server=createServer(async(req,res)=>{
 const url=new URL(req.url,origin),path=url.pathname,ctx={req,url,cookies:[],origin,ip:req.socket.remoteAddress||'local'};
 const headers=(other={})=>({...guards,...other,...(ctx.cookies.length?{'Set-Cookie':ctx.cookies}:{})});
 const send=(status,obj)=>{res.writeHead(status,headers({'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}));res.end(JSON.stringify(obj));};
 try{
  if(path.startsWith('/api/')){
   const method=req.method,u=currentUser(ctx);
   if(path==='/api/stripe/webhook'&&method==='POST'){return send(200,await webhook((await body(req,1048576)).toString(),req.headers['stripe-signature'],origin));}
   if(method==='POST'&&req.headers.origin!==origin)fail(403,'Origine de la requête non reconnue.');
   if(path==='/api/state'&&method==='GET')return send(200,state(u));
   if(path.startsWith('/api/auth/')){
    const name=path.slice(10),google=['google','google/callback'].includes(name);if(method!==(google?'GET':'POST'))fail(405,'Méthode incorrecte.');
    const result=await auth(name,ctx,google?{}:await json(req));if(result.redirect){res.writeHead(303,headers({Location:result.redirect,'Cache-Control':'no-store'}));res.end();return;}return send(200,result);
   }
   if(path.startsWith('/api/files/')&&method==='GET'){
    const id=path.slice(11);if(!fileVisible(id,u))fail(404,'Fichier indisponible.');
    const f=one('SELECT * FROM files WHERE id=?',id);res.writeHead(200,headers({'Content-Type':f.mime,'Cache-Control':'private, no-store','Content-Security-Policy':"default-src 'none'; sandbox",'Content-Disposition':(f.mime.startsWith('image/')?'inline':'attachment')+"; filename*=UTF-8''"+encodeURIComponent(f.name)}));res.end(Buffer.from(f.bytes));return;
   }
   if(!u)fail(401,'Connectez-vous pour continuer.');if(method!=='POST')fail(405,'Méthode incorrecte.');
   limit('actions:'+u.id,180,60000);
   if(path==='/api/files'){let name;try{name=decodeURIComponent(req.headers['x-file-name']||'document');}catch{fail(400,'Nom de fichier invalide.');}return send(201,{id:putFile(u,text(name,220,true),req.headers['content-type'],await body(req,12*1024*1024))});}
   const b=await json(req);
   if(path==='/api/profile')return send(200,transaction(()=>editProfile(u,b)));
   if(path==='/api/action'){
    if(['checkout','stripeConnect','billingPortal','releaseMilestone'].includes(b.action))return send(200,await commercial(u,b,origin));
    if(b.action==='assistant')return send(200,await assistant(u,b));
    return send(200,transaction(()=>action(u,b)));
   }
   fail(404,'Route inconnue.');
  }
  if(!['HEAD','GET'].includes(req.method))fail(405,'Méthode incorrecte.');
  const file=resolve(root,'.'+decodeURIComponent(path==='/'?'/index.html':path));
  if(!file.startsWith(root+sep)||!mime[extname(file)])fail(404,'Page introuvable.');
  const info=await stat(file).catch(()=>null);if(!info?.isFile())fail(404,'Page introuvable.');
  res.writeHead(200,headers({'Content-Type':mime[extname(file)],'Cache-Control':'no-cache','Content-Length':info.size}));res.end(req.method==='HEAD'?undefined:await readFile(file));
 }catch(e){if(!e.status)console.error('Échec de requête',req.method,path,e.name,e.code||'');if(!res.headersSent)send(e.status||500,{error:e.status?e.message:'Le serveur n’a pas pu traiter cette demande.'});else res.end();}
});
server.requestTimeout=200000;
server.listen(port,host,()=>console.log('Bâtir Pro · '+origin));
const tick=setInterval(()=>{try{transaction(()=>{dispatchRules();run('DELETE FROM sessions WHERE expires<=?',Date.now());run('DELETE FROM attempts WHERE until<=?',Date.now());});}catch(e){console.error('Relances',e.name);}},30000);tick.unref();
for(const sign of ['SIGINT','SIGTERM'])process.once(sign,()=>{clearInterval(tick);server.close(()=>{db.close();process.exit(0);});});
