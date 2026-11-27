import express from 'express';
import Stripe from 'stripe';
import PaymentHistory from '../models/PaymentHistory.mjs';

const router = express.Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// 📦 GET user's payment history (authMethod: google, github, discord, manual/email)
router.get('/history/:authMethod/:userId', async (req, res) => {
    const { authMethod, userId } = req.params;

    const methodQuery = (authMethod === 'manual' || authMethod === 'email')
        ? ['manual', 'email']
        : [authMethod];

    try {
        let history = await PaymentHistory.find({
            authMethod: { $in: methodQuery },
            $or: [{ userId }, { email: userId }]
        }).sort({ timestamp: -1 });

        // Auto-reconcile with Stripe if history is empty
        if ((!history || history.length === 0) && process.env.STRIPE_SECRET_KEY) {
            try {
                const sessions = await stripe.checkout.sessions.list({ limit: 50 });
                const userStr = String(userId || '').trim().toLowerCase();

                for (const s of sessions.data) {
                    if (s.payment_status !== 'paid' && s.status !== 'complete') continue;
                    const meta = s.metadata || {};
                    const metaUserId = String(meta.userId || '').trim().toLowerCase();
                    const metaEmail = String(meta.email || '').trim().toLowerCase();
                    const custEmail = String(s.customer_details?.email || '').trim().toLowerCase();

                    if (
                        (metaUserId && metaUserId === userStr) ||
                        (metaEmail && metaEmail === userStr) ||
                        (custEmail && custEmail === userStr)
                    ) {
                        let receipt_url = '';
                        if (s.payment_intent) {
                            try {
                                const pi = await stripe.paymentIntents.retrieve(s.payment_intent, {
                                    expand: ['latest_charge']
                                });
                                receipt_url = pi?.latest_charge?.receipt_url || pi?.charges?.data?.[0]?.receipt_url || '';
                            } catch (e) {}
                        }

                        let record = await PaymentHistory.findOne({ stripeSessionId: s.id });
                        if (!record) {
                            record = new PaymentHistory({
                                userId,
                                authMethod: meta.authMethod || authMethod,
                                username: meta.username || 'User',
                                email: s.customer_details?.email || meta.email || (userStr.includes('@') ? userStr : undefined),
                                amount: (s.amount_total || 5000) / 100,
                                currency: s.currency || 'usd',
                                stripeSessionId: s.id,
                                receipt_url,
                                product: 'Premium Access'
                            });
                            await record.save();
                        } else if (receipt_url && !record.receipt_url) {
                            record.receipt_url = receipt_url;
                            await record.save();
                        }
                    }
                }

                // Re-fetch history after sync
                history = await PaymentHistory.find({
                    authMethod: { $in: methodQuery },
                    $or: [{ userId }, { email: userId }]
                }).sort({ timestamp: -1 });
            } catch (err) {
                console.warn('⚠️ Stripe payment auto-sync failed:', err.message);
            }
        }

        // Backfill missing receipt_url on existing records from Stripe
        for (const record of history) {
            if (!record.receipt_url && record.stripeSessionId && process.env.STRIPE_SECRET_KEY) {
                try {
                    const session = await stripe.checkout.sessions.retrieve(record.stripeSessionId, {
                        expand: ['payment_intent.latest_charge']
                    });
                    const pi = session?.payment_intent;
                    const rUrl = pi?.latest_charge?.receipt_url || pi?.charges?.data?.[0]?.receipt_url;
                    if (rUrl) {
                        record.receipt_url = rUrl;
                        await PaymentHistory.updateOne({ _id: record._id }, { $set: { receipt_url: rUrl } });
                    }
                } catch (e) {}
            }
        }

        res.json(history);
    } catch (err) {
        console.error('❌ Error fetching payment history:', err);
        res.status(500).json({ message: 'Failed to fetch payment history' });
    }
});

// ✅ Save a new payment history entry
router.post('/save', async (req, res) => {
    try {
        const {
            userId,
            authMethod,
            username,
            email,
            amount,
            currency,
            stripeSessionId,
            receipt_url,
            product
        } = req.body;

        if (!stripeSessionId) {
            return res.status(400).json({ message: 'Missing stripeSessionId' });
        }

        // Idempotency: avoid duplicates
        let existing = await PaymentHistory.findOne({ stripeSessionId });
        if (existing) {
            if (receipt_url && !existing.receipt_url) {
                existing.receipt_url = receipt_url;
                await existing.save();
            }
            return res.status(200).json({ message: 'Payment history already recorded', data: existing });
        }

        const newRecord = new PaymentHistory({
            userId,
            authMethod,
            username: username || 'User',
            email: email || undefined,
            amount,
            currency: currency || 'usd',
            stripeSessionId,
            receipt_url: receipt_url || '',
            product: product || 'Premium Access'
        });

        await newRecord.save();
        res.status(201).json({ message: 'Payment history saved successfully', data: newRecord });
    } catch (error) {
        console.error('❌ Failed to save payment history:', error);
        res.status(500).json({ message: 'Error saving payment history' });
    }
});

export default router;
