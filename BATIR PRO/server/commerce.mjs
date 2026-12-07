import {createServices} from './integrations.mjs';
import {one,all,run,transaction,decode,children,change,add,user,updateProfile,fail,limit} from './store.mjs';
import {get} from './network.mjs';

const plans={promotion:'BATIR_PROMOTION_PRICE',showcase:'BATIR_SHOWCASE_PRICE'};
const kinds={order:'marketplace',fee:'dossier',milestone:'jalon',promotion:'profil',showcase:'vitrine'};
const profile=id=>JSON.parse(user(id).profile);
const patch=(r,d)=>change(r.id,{...r.data,...d});
const denied=()=>fail(403,'Paiement réservé au titulaire de ce dossier.');
const pending=new Set(['creating','open']);
const paymentBy=(field,value)=>value&&decode(one("SELECT * FROM records WHERE kind='payment' AND json_extract(data,?)=?", '$.'+field,value));
const accountFor=id=>profile(id).stripeAccount || fail(409,'Le bénéficiaire doit d’abord activer son compte de versement.');
function minor(v,code){
 const factor=['XAF','XOF'].includes(code)?1:100, value=Number(v)*factor;
 if(!Number.isFinite(value)||Math.abs(value-Math.round(value))>1e-7||value<1||value>99999999)fail(400,'Montant incompatible avec la devise.');
 return Math.round(value);
}
function config(origin){
 const env={...process.env,APP_URL:process.env.APP_URL||origin};
 if(!env.STRIPE_SECRET_KEY||!env.STRIPE_WEBHOOK_SECRET)fail(503,'Le paiement en ligne doit être activé par l’administrateur.');
 return createServices(env);
}
function commission(value){
 const bp=Number(process.env.BATIR_COMMISSION_BPS||0);
 if(!Number.isInteger(bp)||bp<0||bp>9999)fail(503,'Barème de commission incorrect.');
 return Math.min(value-1,Math.floor(value*bp/10000));
}
function reservation(u,b){
 if(!Object.hasOwn(kinds,b.purpose))fail(400,'Objet du paiement inconnu.');
 const purpose=b.purpose, plan=Object.hasOwn(plans,purpose);
 const parent=plan?'':get(b.parent).id;
 const previous=children('payment',parent).filter(p=>p.owner===u.id&&p.data.purpose===purpose);
 let title,amount,currency,account='',cap;
 if(plan){
   currency=process.env.BATIR_BILLING_CURRENCY?.toUpperCase();
   if(!['USD','EUR','CDF','XAF','XOF'].includes(currency)||!Number(process.env[plans[purpose]]))fail(503,'Tarif de cet abonnement à configurer.');
   amount=minor(process.env[plans[purpose]],currency);
   title=purpose==='promotion'?'Mise en avant du profil':'Vitrine organisation';
   if(previous.some(p=>p.data.subscription&&!['canceled','incomplete_expired'].includes(p.data.subscriptionStatus)))fail(409,'Abonnement existant. Utilisez le portail de facturation.');
 }else if(purpose==='order'){
   const o=get(parent,'order'),product=get(o.parent,'product');
   if(o.owner!==u.id)denied();
   if(o.data.status!=='pending')fail(409,'Cette commande n’est plus à régler.');
   currency=o.data.currency;amount=minor(o.data.amount,currency);account=accountFor(product.owner);title=product.data.title;
 }else if(purpose==='fee'){
   const post=get(parent,'post');if(post.owner===u.id||post.data.type!=='Opportunité')denied();
   if(post.data.status||post.data.deadline&&Date.parse(post.data.deadline)+(post.data.deadline.length===10?86400000:0)<=Date.now())fail(409,'Appel d’offres clôturé.');
   if(previous.some(p=>p.data.status==='paid'))fail(409,'Frais déjà payés.');
   currency=post.data.currency;amount=minor(post.data.fee,currency);title='Frais de dossier · '+post.data.title;
 }else{
   const bid=get(parent,'bid'),post=get(bid.parent,'post');if(post.owner!==u.id)denied();
   if(post.data.payment!=='plateforme'||bid.data.status!=='awarded')fail(409,'Ce marché ne permet pas le financement d’un jalon.');
   currency=bid.data.currency;amount=minor(b.amount,currency);account=accountFor(bid.owner);title='Jalon · '+post.data.title;
   cap=minor(bid.data.amount,currency);
 }
 const active=previous.find(p=>pending.has(p.data.status));
 if(active){
   if(purpose==='milestone'&&amount!==active.data.amount)fail(409,'Un autre jalon attend son règlement.');
   return active;
 }
 if(cap&&previous.filter(p=>['paid','released'].includes(p.data.status)).reduce((total,p)=>total+p.data.amount,0)+amount>cap)fail(409,'Le total dépasse le montant de l’offre retenue.');
 const d={purpose,currency,amount,title,account,commission:['order','milestone'].includes(purpose)?commission(amount):0,status:'creating'};
 return get(add('payment',u.id,parent,d));
}
export async function commercial(u,b,origin){
 if(!u)fail(401,'Connectez-vous pour continuer.');
 const svc=config(origin);limit('commerce:'+u.id,60,60000);
 switch(b.action){
 case 'stripeConnect':{
   let account=profile(u.id).stripeAccount;
   if(!account){account=await svc.createSeller(u.id,b.country,u.email);updateProfile(u,{stripeAccount:account});}
   return {ok:true,url:await svc.sellerOnboarding(account)};
 }
 case 'billingPortal':{
   const rows=all("SELECT * FROM records WHERE kind='payment' AND owner=? AND json_extract(data,'$.customer') IS NOT NULL ORDER BY created DESC",u.id).map(decode);
   const r=b.parent?rows.find(p=>p.id===b.parent):rows[0];
   if(!r)fail(404,'Aucun abonnement disponible.');
   return {ok:true,url:await svc.billingPortal(r.data.customer)};
 }
 case 'releaseMilestone':{
   const r=get(b.parent,'payment');
   if(r.data.purpose!=='milestone'||r.owner!==u.id||get(get(r.parent,'bid').parent,'post').owner!==u.id)denied();
   if(r.data.status==='released')return {ok:true,id:r.id};
   if(r.data.status!=='paid')fail(409,'Le financement doit être confirmé avant le versement.');
   const charge=await svc.settledCharge(r.data.intent);
   const transfer=await svc.releaseMilestone({id:r.id,amount:r.data.amount-r.data.commission,currency:r.data.currency,account:r.data.account,charge});
   transaction(()=>patch(get(r.id),{status:'released',transfer:transfer.id}));
   return {ok:true,id:r.id};
 }
 case 'checkout':{
   const r=transaction(()=>reservation(u,b));
   if(r.data.status==='open'&&r.data.url)return {ok:true,id:r.id,url:r.data.url};
   const s=await svc.checkout({...r.data,id:r.id,kind:kinds[r.data.purpose]});
   transaction(()=>{const current=get(r.id);if(pending.has(current.data.status))patch(current,{session:s.id,url:s.url,status:'open'});});
   return {ok:true,id:r.id,url:s.url};
 }
 default:fail(404,'Opération de paiement inconnue.');
 }
}
function syncSubscription(r,sub){
 if(!Object.hasOwn(plans,r.data.purpose))fail(400,'Abonnement sans formule.');
 const period=Math.max(sub.current_period_end||0,...(sub.items?.data||[]).map(i=>i.current_period_end||0));
 const enabled=['active','trialing'].includes(sub.status)&&period>Date.now()/1000;
 patch(r,{subscription:sub.id,subscriptionStatus:sub.status,customer:sub.customer,periodEnd:period,enabled});
 const entitlement=children('payment','').filter(p=>p.owner===r.owner&&p.data.purpose===r.data.purpose&&p.data.enabled).reduce((v,p)=>Math.max(v,p.data.periodEnd),0);
 updateProfile(user(r.owner),{[r.data.purpose+'Until']:entitlement});
}
export async function webhook(raw,signature,origin){
 const svc=config(origin),ev=await svc.verifyWebhook(raw,signature);
 if(typeof ev.id!=='string'||typeof ev.livemode!=='boolean'||ev.livemode!==/^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY))fail(400,'Environnement de notification incohérent.');
 if(one('SELECT id FROM events WHERE id=?',ev.id))return {ok:true};
 const obj=ev.data.object;
 let subId;
 if(ev.type.startsWith('customer.subscription.'))subId=obj.id;
 if(['invoice.paid','invoice.payment_failed'].includes(ev.type))subId=obj.parent?.subscription_details?.subscription||obj.subscription;
 if(ev.type==='checkout.session.completed'&&obj.mode==='subscription')subId=obj.subscription;
 // Fetch the current subscription so out-of-order invoices and updates converge.
 const sub=subId?await svc.subscription(subId):null;
 return transaction(()=>{
  if(one('SELECT id FROM events WHERE id=?',ev.id))return {ok:true};
  if(['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.expired'].includes(ev.type)){
    const orderId=obj.client_reference_id;
    if(orderId&&obj.metadata?.order===orderId){
      const r=get(orderId,'payment');
      if((r.data.session&&r.data.session!==obj.id)||obj.metadata.kind!==kinds[r.data.purpose])fail(400,'Session de paiement incohérente.');
      if(ev.type==='checkout.session.expired'){
        if(pending.has(r.data.status))patch(r,{status:'expired',url:null,session:obj.id});
      }else if(obj.payment_status==='paid'){
        if(obj.amount_total!==r.data.amount||obj.currency?.toUpperCase()!==r.data.currency)fail(400,'Montant du paiement incohérent.');
        if(pending.has(r.data.status)){
          patch(r,{status:'paid',session:obj.id,intent:obj.payment_intent||null,url:null});
          if(r.data.purpose==='order')patch(get(r.parent,'order'),{status:'paid'});
        }
      }
    }
  }
  if(sub){
    const r=paymentBy('subscription',sub.id)||(sub.metadata?.order&&get(sub.metadata.order,'payment'));
    if(r)syncSubscription(r,sub);
  }
  run('INSERT INTO events VALUES(?)',ev.id);return {ok:true};
 });
}
