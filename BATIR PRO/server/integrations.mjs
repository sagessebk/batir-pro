// Runtime dependencies: fetch, Web Crypto, URL and TextEncoder.
const encoder = new TextEncoder();
const subscriptions = new Set(['profil', 'vitrine']);
const kinds = new Set(['profil', 'vitrine', 'dossier', 'marketplace', 'jalon']);

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}
function required(env, key) {
  return env[key] || fail('Ce service doit être activé par l’administrateur.', 503);
}
function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(value)) fail('Identifiant invalide.');
  return value;
}
function accountId(value) {
  if (!/^acct_[a-zA-Z0-9]+$/.test(value)) fail('Compte de versement requis.');
  return value;
}
function amount(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 99999999) fail('Montant invalide.');
  return value;
}
function currency(value) {
  if (typeof value !== 'string' || !/^[a-z]{3}$/i.test(value)) fail('Devise invalide.');
  return value.toLowerCase();
}
function promptText(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 12000) fail('Saisissez un texte de 1 à 12 000 caractères.');
  return value.trim();
}

export function createServices(env, { fetcher = fetch, now = Date.now } = {}) {
  function returnUrl() {
    const url = new URL(required(env, 'APP_URL'));
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) fail('Adresse de retour HTTPS requise.', 503);
    return url.origin + '/';
  }
  async function provider(url, options, timeout) {
    let response;
    try {
      response = await fetcher(url, { ...options, signal: AbortSignal.timeout(timeout) });
    } catch { fail('Service externe momentanément inaccessible.', 502); }
    if (!response.ok) fail('Le prestataire n’a pas accepté la demande.', 502);
    return response.json();
  }
  async function stripe(path, values, requestKey) {
    const headers = { Authorization: 'Bearer ' + required(env, 'STRIPE_SECRET_KEY') };
    if (requestKey) headers['Idempotency-Key'] = requestKey;
    const options = values ? { method: 'POST', headers, body: new URLSearchParams(values) } : { headers };
    return provider('https://api.stripe.com/v1/' + path, options, 25000);
  }
  async function openai(path, data, timeout) {
    return provider('https://api.openai.com/v1/' + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + required(env, 'OPENAI_API_KEY'), 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    }, timeout);
  }
  return {
    async checkout(order) {
      const reference = id(order.id);
      if (!kinds.has(order.kind)) fail('Type de commande invalide.');
      const recurring = subscriptions.has(order.kind);
      const params = {
        mode: recurring ? 'subscription' : 'payment',
        success_url: returnUrl() + '?paiement=retour',
        cancel_url: returnUrl() + '?paiement=annule',
        client_reference_id: reference,
        'metadata[order]': reference,
        'metadata[kind]': order.kind,
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][unit_amount]': String(amount(order.amount)),
        'line_items[0][price_data][currency]': currency(order.currency),
        'line_items[0][price_data][product_data][name]': promptText(order.title).slice(0,120)
      };
      if (recurring) {
        params['line_items[0][price_data][recurring][interval]'] = 'month';
        params['subscription_data[metadata][order]'] = reference;
      } else {
        params['payment_intent_data[metadata][order]'] = reference;
        // Card payments permit looking up a settled charge for a later transfer.
        params['payment_method_types[0]'] = 'card';
      }
      if (order.kind === 'marketplace') {
        const fee = order.commission ?? 0;
        if (!Number.isSafeInteger(fee) || fee < 0 || fee >= order.amount) fail('Commission invalide.');
        params['payment_intent_data[application_fee_amount]'] = String(fee);
        params['payment_intent_data[transfer_data][destination]'] = accountId(order.account);
      }
      if (order.kind === 'jalon') {
        accountId(order.account);
        params['payment_intent_data[transfer_group]'] = reference;
      }
      const session = await stripe('checkout/sessions', params, 'checkout-' + reference);
      return { id: session.id, url: session.url };
    },
    async verifyWebhook(raw, signature) {
      const secret = required(env, 'STRIPE_WEBHOOK_SECRET');
      const bad = () => fail('Signature de notification invalide.');
      if (typeof raw !== 'string' || typeof signature !== 'string') bad();
      const parts = signature.split(',').map(part => part.trim().split('='));
      const stamp = parts.find(([k]) => k === 't')?.[1];
      if (!/^\d{1,12}$/.test(stamp) || Math.abs(now() / 1000 - Number(stamp)) > 300) bad();
      const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['verify']);
      const payload = encoder.encode(stamp + '.' + raw);
      for (const [name, digest] of parts) {
        if (name !== 'v1' || !/^[\da-f]{64}$/i.test(digest)) continue;
        const bytes = Uint8Array.from(digest.match(/../g), x => parseInt(x,16));
        if (await crypto.subtle.verify('HMAC', key, bytes, payload)) return JSON.parse(raw);
      }
      bad();
    },
    async settledCharge(paymentIntent) {
      if (!/^pi_[A-Za-z0-9]+$/.test(paymentIntent)) fail('Paiement invalide.');
      const pi = await stripe('payment_intents/' + paymentIntent);
      if (pi.status !== 'succeeded' || !pi.latest_charge) fail('Le paiement reste à confirmer.', 409);
      return pi.latest_charge;
    },
    async subscription(subscriptionId) {
      if (!/^sub_[A-Za-z0-9]+$/.test(subscriptionId)) fail('Abonnement invalide.');
      return stripe('subscriptions/' + subscriptionId);
    },
    async releaseMilestone(m) {
      if (!/^ch_[A-Za-z0-9]+$/.test(m.charge)) fail('Référence de paiement invalide.');
      const transfer = await stripe('transfers', {
        amount:String(amount(m.amount)), currency:currency(m.currency), destination:accountId(m.account),
        transfer_group:id(m.id), source_transaction:m.charge, 'metadata[order]':m.id
      }, 'release-' + m.id);
      return {id:transfer.id};
    },
    async createSeller(userId, country, email) {
      if (!/^[A-Z]{2}$/.test(country)) fail('Pays invalide.');
      const account = await stripe('accounts', {type:'express', country, email, 'capabilities[transfers][requested]':'true', 'metadata[user]':id(userId)}, 'seller-' + userId);
      return account.id;
    },
    async sellerOnboarding(account) {
      const link = await stripe('account_links', {account:accountId(account),type:'account_onboarding',return_url:returnUrl()+'?vendeur=retour',refresh_url:returnUrl()+'?vendeur=renouveler'});
      return link.url;
    },
    async billingPortal(customer) {
      if (!/^cus_[A-Za-z0-9]+$/.test(customer)) fail('Client invalide.');
      const session = await stripe('billing_portal/sessions', {customer,return_url:returnUrl()});
      return session.url;
    },
    async text(prompt) {
      const r = await openai('responses', {
        model:env.OPENAI_TEXT_MODEL || 'gpt-4.1-mini', store:false, max_output_tokens:1400,
        instructions:'Tu es l’assistant Bâtir Pro. Écris en français. Aide à rédiger des profils, annonces, messages et réponses de service client. Présente tes textes comme des brouillons. Ne prétends pas avoir reçu ou envoyé un paiement, validé une qualification ou envoyé un message. Pour les litiges, recommande le support humain.',
        input:promptText(prompt)
      },60000);
      const text = (r.output || []).flatMap(o=>o.content || []).filter(c=>c.type==='output_text').map(c=>c.text).join('\n').trim();
      return text || fail('Aucun texte disponible.',502);
    },
    async image(prompt) {
      const r = await openai('images/generations', {model:env.OPENAI_IMAGE_MODEL || 'gpt-image-1',prompt:promptText(prompt),size:'1024x1024',n:1,output_format:'webp'},180000);
      const base64 = r.data?.[0]?.b64_json;
      if (!base64) fail('Aucune image disponible.',502);
      return {mime:'image/webp',base64};
    }
  };
}
