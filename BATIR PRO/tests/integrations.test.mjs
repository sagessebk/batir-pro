import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {createServices} from '../server/integrations.mjs';

const env = {APP_URL:'http://localhost:4400',STRIPE_SECRET_KEY:'test-only',STRIPE_WEBHOOK_SECRET:'local-fixture',OPENAI_API_KEY:'test-only'};
function fixture(data={id:'provider-id',url:'https://example.invalid/session'}) {
  const requests=[];
  const services=createServices(env,{now:()=>1750000000000,fetcher:async (url,options)=>{
    requests.push({url,...options}); return Response.json(data);
  }});
  return {requests,services};
}
const order={id:'order-43',kind:'marketplace',amount:5500,commission:250,title:'Métré',currency:'USD',account:'acct_ABC123'};
test('Checkout destinations, devises, références et commission', async ()=>{
  const {services,requests}=fixture();
  assert.equal((await services.checkout(order)).id,'provider-id');
  const {body,headers}=requests[0];
  assert.equal(body.get('payment_intent_data[application_fee_amount]'),'250');
  assert.equal(body.get('payment_intent_data[transfer_data][destination]'),order.account);
  assert.equal(body.get('line_items[0][price_data][currency]'),'usd');
  assert.equal(headers['Idempotency-Key'],'checkout-order-43');
  await assert.rejects(()=>services.checkout({...order,commission:5501}));
  await assert.rejects(()=>services.checkout({...order,account:''}));
  assert.equal(requests.length,1);
});
test('Abonnements, frais et financement de jalon ont des destinations distinctes',async ()=>{
  const {services,requests}=fixture();
  for(const kind of ['profil','vitrine','dossier','jalon']) await services.checkout({...order,kind});
  for(const q of requests.slice(0,2))assert.equal(q.body.get('line_items[0][price_data][recurring][interval]'),'month');
  for(const q of requests)assert.equal(q.body.has('payment_intent_data[transfer_data][destination]'),false);
  assert.equal(requests[3].body.get('payment_intent_data[transfer_group]'),order.id);
  await services.releaseMilestone({...order,amount:5250,charge:'ch_OK'});
  assert.equal(requests[4].body.get('source_transaction'),'ch_OK');
  assert.equal(requests[4].headers['Idempotency-Key'],'release-order-43');
});
test('Les webhooks vérifient le corps brut signé, la fraîcheur et les secrets en rotation',async ()=>{
  const {services}=fixture();
  const raw='{"id":"evt_ref"}',t=1750000000;
  const sign=stamp=>'t='+stamp+',v1='+'0'.repeat(64)+',v1='+createHmac('sha256',env.STRIPE_WEBHOOK_SECRET).update(stamp+'.'+raw).digest('hex');
  assert.equal((await services.verifyWebhook(raw,sign(t))).id,'evt_ref');
  await assert.rejects(()=>services.verifyWebhook(raw+' ',sign(t)));
  await assert.rejects(()=>services.verifyWebhook(raw,sign(t-301)));
});
test('Texte, image et indisponibilité des fournisseurs',async ()=>{
  const text=fixture({output:[{content:[{type:'output_text',text:'Bonjour'}]}]});
  assert.equal(await text.services.text('Présenter une offre'),'Bonjour');
  assert.equal(JSON.parse(text.requests[0].body).store,false);
  const image=fixture({data:[{b64_json:'aGk='}]});
  assert.deepEqual(await image.services.image('Dessiner une vue'),{mime:'image/webp',base64:'aGk='});
  await assert.rejects(()=>createServices({}).text('Bonjour'),{status:503});
});
