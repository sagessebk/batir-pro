import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const temp=mkdtempSync(join(tmpdir(),'batir-commerce-'));
Object.assign(process.env,{BATIR_DATA:temp,STRIPE_SECRET_KEY:'sk_test_local',STRIPE_WEBHOOK_SECRET:'whsec_local',BATIR_COMMISSION_BPS:'500',BATIR_PROMOTION_PRICE:'10',BATIR_BILLING_CURRENCY:'USD'});
const {add,db,run,user,record,children}=await import('../server/store.mjs');
const {commercial,webhook}=await import('../server/commerce.mjs');
for(const name of ['acheteur','vendeur'])run('INSERT INTO users(id,name,email,role,profile) VALUES(?,?,?,?,?)',name,name,name+'@example.org','Professionnel',JSON.stringify(name==='vendeur'?{stripeAccount:'acct_Fixture'}:{}));
const buyer=user('acheteur'),seller=user('vendeur');
const origin='http://localhost:3333';
const cmds=(b,u=buyer)=>commercial(u,b,origin);
let eventNum=0;
async function event(type,data,id='evt_'+(++eventNum)){
 const t=Math.floor(Date.now()/1000),raw=JSON.stringify({id,type,livemode:false,data:{object:data}});
 const sign=createHmac('sha256',process.env.STRIPE_WEBHOOK_SECRET).update(t+'.'+raw).digest('hex');
 return webhook(raw,'t='+t+',v1='+sign,origin);
}
const checkoutPayload=(id,kind,amount,currency)=>({id:'cs_'+id,metadata:{order:id,kind},client_reference_id:id,payment_status:'paid',amount_total:amount,currency,payment_intent:'pi_X',mode:'payment'});
test('Commande, droits, concurrence, déduplication de notification et libération des fonds',async t=>{
 const calls=[];let subscription={};
 t.mock.method(globalThis,'fetch',async(url,options)=>{
   calls.push({url,options});
   if(url.endsWith('checkout/sessions')){const id=options.body.get('client_reference_id');return Response.json({id:'cs_'+id,url:'https://checkout.stripe.com/c/pay/'+id});}
   if(url.endsWith('payment_intents/pi_X'))return Response.json({status:'succeeded',latest_charge:'ch_X'});
   if(url.endsWith('transfers'))return Response.json({id:'tr_X'});
   if(url.endsWith('subscriptions/sub_X'))return Response.json(subscription);
   throw Error('unexpected provider endpoint');
 });
 const product=add('product',seller.id,'',{title:'Métré'}),o=add('order',buyer.id,product,{amount:31,currency:'XOF',status:'pending'});
 const op={action:'checkout',parent:o,purpose:'order'};
 await assert.rejects(cmds(op,seller),{status:403});
 const [first,second]=await Promise.all([cmds(op),cmds(op)]);
 assert.equal(first.id,second.id);assert.equal(children('payment',o).length,1);
 const cp=checkoutPayload(first.id,'marketplace',31,'xof');
 await assert.rejects(event('checkout.session.completed',{...cp,amount_total:3100}),{status:400});
 assert.equal(record(o).data.status,'pending');
 await event('checkout.session.completed',cp,'evt_replay');
 await event('checkout.session.completed',cp,'evt_replay');
 assert.equal(record(o).data.status,'paid');
 const post=add('post',buyer.id,'',{title:'École',payment:'plateforme',fee:5,currency:'XOF',type:'Opportunité'}),bid=add('bid',seller.id,post,{amount:1000,currency:'XOF',status:'awarded'});
 const fee=await cmds({action:'checkout',parent:post,purpose:'fee'},seller);
 await event('checkout.session.completed',checkoutPayload(fee.id,'dossier',5,'xof'));
 assert.equal(record(fee.id).data.status,'paid');
 const mil={action:'checkout',parent:bid,purpose:'milestone',amount:600};
 await assert.rejects(cmds({...mil,amount:0.5}),{status:400});
 const step=await cmds(mil);
 const release={action:'releaseMilestone',parent:step.id};
 await assert.rejects(cmds(release,seller),{status:403});
 await assert.rejects(cmds(release),{status:409});
 await event('checkout.session.completed',checkoutPayload(step.id,'jalon',600,'xof'));
 await cmds(release);await cmds(release);
 const transfers=calls.filter(c=>c.url.endsWith('transfers'));
 assert.equal(transfers.length,1);assert.equal(transfers[0].options.body.get('amount'),'570');
 await assert.rejects(cmds({...mil,amount:401}),{status:409});
 const plan=await cmds({action:'checkout',purpose:'promotion'});
 subscription={id:'sub_X',metadata:{order:plan.id},customer:'cus_X',status:'active',current_period_end:Math.floor(Date.now()/1000)+50000};
 await event('checkout.session.completed',{...checkoutPayload(plan.id,'profil',1000,'usd'),mode:'subscription',subscription:'sub_X'});
 assert.ok(JSON.parse(user(buyer.id).profile).promotionUntil>Date.now()/1000);
 subscription={...subscription,status:'canceled'};
 await event('customer.subscription.deleted',subscription);
 assert.equal(JSON.parse(user(buyer.id).profile).promotionUntil,0);
});
test.after(()=>{db.close();rmSync(temp,{recursive:true,force:true});});
