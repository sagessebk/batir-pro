# Services externes de Bâtir Pro

Les variables sont lues côté serveur. En local, utiliser les clés de test du prestataire. Définir `APP_URL` sur l’origine publique HTTPS (HTTP accepté sur localhost), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` et `OPENAI_API_KEY`. Les modèles peuvent être remplacés avec `OPENAI_TEXT_MODEL` et `OPENAI_IMAGE_MODEL`. Les clés restent dans le gestionnaire de secrets de l’hébergeur.

## Paiements

Définir `BATIR_BILLING_CURRENCY` (USD, EUR, CDF, XAF ou XOF), `BATIR_PROMOTION_PRICE` et `BATIR_SHOWCASE_PRICE` en unités monétaires principales par mois. `BATIR_COMMISSION_BPS` indique la commission, en points de base, entre 0 et 9999 (500 pour 5 %, zéro par défaut). Les commandes et marchés utilisent la devise de leur annonce. XAF et XOF exigent des montants entiers.

Le gestionnaire `commercial` propose `checkout` (order, fee, milestone, promotion, showcase), `stripeConnect` (pays ISO du vendeur), `releaseMilestone` (paiement à libérer) et `billingPortal` (paiement d’abonnement facultatif pour identifier le client). Configurer les notifications checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.expired, customer.subscription.created/updated/deleted, invoice.paid et invoice.payment_failed. Les droits de promotion et vitrine expirent à la date enregistrée dans promotionUntil et showcaseUntil, en secondes Unix. Le mode direct du marché utilise les modalités convenues entre participants.

Activer Stripe Connect dans un pays pris en charge pour la plateforme et vérifier la disponibilité des transferts vers les pays des vendeurs. Chaque vendeur termine son inscription Connect avant l’encaissement. Configurer le portail client pour les abonnements et l’endpoint HTTPS de notification exposé par le serveur. [Disponibilité de Connect](https://docs.stripe.com/connect/countries)

Le serveur crée une commande avec un identifiant stable, un montant entier en unité mineure, une devise et le tarif applicable. Il transmet ces données à `checkout` et conserve l’identifiant de session. Les achats marketplace utilisent une destination et une commission. Les frais de dossier reviennent à la plateforme. Les abonnements de profil ou de vitrine sont mensuels. [Checkout et commission](https://docs.stripe.com/connect/destination-charges)

Pour un jalon, le client finance l’étape puis confirme son achèvement. Le serveur rapproche le paiement avec sa commande, récupère le débit avec `settledCharge`, puis libère la part convenue par `releaseMilestone`. Unicité du transfert, autorisation du client, remboursements et suivi des contestations relèvent de la comptabilité applicative. [Paiement et transfert distincts](https://docs.stripe.com/connect/separate-charges-and-transfers)

Le gestionnaire de webhook vérifie le texte brut et l’en-tête Stripe-Signature avant de traiter l’événement. Il rapproche le mode test ou réel, le montant, la devise, la session et la commande. Il conserve l’identifiant d’événement avec le changement de statut dans une transaction. Pour les abonnements, suivre également les événements de facturation et de résiliation. [Notifications Stripe](https://docs.stripe.com/webhooks/signature)

## Assistant

Le module appelle l’API Responses pour les brouillons et Images pour les illustrations. Une route authentifiée contrôle l’accès, le quota et les entrées. Les modèles et quotas disponibles dépendent du compte fournisseur. [API Responses](https://developers.openai.com/api/reference/resources/responses/methods/create) · [API Images](https://developers.openai.com/api/reference/resources/images)

## Vérification

`node --test tests/integrations.test.mjs` vérifie les requêtes de commande, la séparation des transferts, les signatures, la génération et les services non configurés avec des réponses simulées.
