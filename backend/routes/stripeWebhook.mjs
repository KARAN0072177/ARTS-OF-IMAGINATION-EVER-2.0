import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import Stripe from 'stripe';
import PaymentHistory from '../models/PaymentHistory.mjs';
import { sendReceiptEmail } from './emailService.mjs';

const router = express.Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

router.post('/', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;

  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, endpointSecret);
  } catch (err) {
    console.error('❌ Stripe webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;

    try {
      const metadata = session.metadata || {};
      console.log("📦 Webhook Metadata:", metadata);

      const userId = metadata.userId || session.customer_details?.email;
      const authMethod = metadata.authMethod || 'email';
      const username = metadata.username || session.customer_details?.name || 'User';

      // Validate required identifier
      if (!userId) {
        console.warn("⚠️ Missing userId metadata. Skipping save.");
        return res.status(400).send("Missing metadata fields");
      }

      const amount = (session.amount_total || 5000) / 100;
      const currency = session.currency || 'usd';
      const email = session.customer_details?.email || metadata.email || undefined;

      let receipt_url = null;

      if (session.payment_intent) {
        try {
          const intent = await stripe.paymentIntents.retrieve(session.payment_intent, {
            expand: ['latest_charge']
          });

          if (intent.latest_charge) {
            const charge = typeof intent.latest_charge === 'object'
              ? intent.latest_charge
              : await stripe.charges.retrieve(intent.latest_charge);

            if (charge && charge.receipt_url) {
              receipt_url = charge.receipt_url;
              console.log("💳 Receipt URL from latest charge:", receipt_url);
            } else {
              console.warn('⚠️ No receipt URL found in the charge.');
            }
          }
        } catch (piErr) {
          console.warn("Could not retrieve payment intent in webhook:", piErr.message);
        }
      }

      // Check if already saved
      let existingRecord = await PaymentHistory.findOne({ stripeSessionId: session.id });
      if (!existingRecord) {
        existingRecord = new PaymentHistory({
          userId,
          authMethod,
          username,
          email,
          amount,
          currency,
          stripeSessionId: session.id,
          receipt_url: receipt_url || '',
          product: 'Premium Access'
        });
        await existingRecord.save();
        console.log('✅ Payment history saved successfully from webhook.');
      } else if (receipt_url && !existingRecord.receipt_url) {
        existingRecord.receipt_url = receipt_url;
        await existingRecord.save();
      }

      // Send payment receipt email
      if (email && receipt_url) {
        console.log('Sending receipt email...');
        await sendReceiptEmail(email, username, amount, currency, receipt_url).catch((e) =>
          console.error("Receipt email error:", e.message)
        );
      }

    } catch (err) {
      console.error('❌ Error saving payment history from webhook:', err);
    }
  }

  res.status(200).send('Webhook received');
});

export default router;
