import express from 'express';
import Stripe from 'stripe';
import DiscordLogin from '../models/DiscordLogin.mjs';
import DiscordUser from '../models/DiscordUser.mjs'; // ✅ Used for Discord ID lookup
import GitHubLogin from '../models/GitHubLogin.mjs';
import GoogleLogin from '../models/GoogleLogin.mjs';
import EmailUser from '../models/EmailUser.mjs';
import PaymentHistory from '../models/PaymentHistory.mjs';

const router = express.Router();
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// Helper to safely extract receipt URL from Stripe session
export const extractReceiptUrl = async (session, stripeInstance) => {
    try {
        let pi = session.payment_intent;
        if (!pi) return '';

        if (typeof pi === 'string') {
            pi = await stripeInstance.paymentIntents.retrieve(pi, {
                expand: ['latest_charge']
            });
        }

        if (pi.latest_charge) {
            if (typeof pi.latest_charge === 'object') {
                return pi.latest_charge.receipt_url || '';
            } else if (typeof pi.latest_charge === 'string') {
                const charge = await stripeInstance.charges.retrieve(pi.latest_charge);
                return charge.receipt_url || '';
            }
        }

        if (pi.charges?.data?.[0]?.receipt_url) {
            return pi.charges.data[0].receipt_url;
        }
    } catch (e) {
        console.warn('⚠️ Could not extract receipt URL from Stripe:', e.message);
    }
    return '';
};

// Helper to auto-reconcile Stripe completed sessions if missing in DB
export const findOrCreateStripePayment = async (userId, authMethod) => {
    if (!process.env.STRIPE_SECRET_KEY) return null;
    try {
        const sessions = await stripe.checkout.sessions.list({ limit: 50 });
        const userStr = String(userId || '').trim().toLowerCase();

        const matchingSession = sessions.data.find(s => {
            if (s.payment_status !== 'paid' && s.status !== 'complete') return false;
            const meta = s.metadata || {};
            const metaUserId = String(meta.userId || '').trim().toLowerCase();
            const metaEmail = String(meta.email || '').trim().toLowerCase();
            const custEmail = String(s.customer_details?.email || '').trim().toLowerCase();

            return (
                (metaUserId && metaUserId === userStr) ||
                (metaEmail && metaEmail === userStr) ||
                (custEmail && custEmail === userStr)
            );
        });

        if (matchingSession) {
            const receipt_url = await extractReceiptUrl(matchingSession, stripe);
            let payment = await PaymentHistory.findOne({ stripeSessionId: matchingSession.id });
            if (!payment) {
                payment = new PaymentHistory({
                    userId,
                    authMethod: matchingSession.metadata?.authMethod || authMethod || 'email',
                    username: matchingSession.metadata?.username || 'User',
                    email: matchingSession.customer_details?.email || matchingSession.metadata?.email || (userStr.includes('@') ? userStr : undefined),
                    amount: (matchingSession.amount_total || 5000) / 100,
                    currency: matchingSession.currency || 'usd',
                    stripeSessionId: matchingSession.id,
                    receipt_url,
                    product: 'Premium Access'
                });
                await payment.save();
                console.log(`✅ Auto-reconciled Stripe payment for user: ${userId}`);
            } else if (receipt_url && !payment.receipt_url) {
                payment.receipt_url = receipt_url;
                await payment.save();
            }
            return payment;
        }
    } catch (err) {
        console.warn('⚠️ Error during Stripe payment auto-reconciliation:', err.message);
    }
    return null;
};

// Create Checkout Session
router.post('/create-checkout-session', async (req, res) => {
    const { userId, authMethod } = req.body;

    try {
        let user;

        switch (authMethod) {
            case 'google':
                user = await GoogleLogin.findOne({ googleId: userId });
                break;
            case 'github':
                user = await GitHubLogin.findOne({ githubId: userId });
                break;
            case 'discord':
                const discordUser = await DiscordUser.findOne({ discordId: userId });

                if (!discordUser) {
                    return res.status(404).send({ message: "Discord user not found" });
                }

                const discordLogin = await DiscordLogin.findOne({ userId: discordUser._id });

                // Construct a custom user object for metadata
                user = {
                    username: discordUser.username,
                    email: discordUser.email || '', // fallback to empty string
                    _id: discordUser._id,           // Optional: if needed elsewhere
                    ...discordLogin?._doc           // Spread login doc if needed
                };
                break;

            case 'manual':
            case 'email':
                user = await EmailUser.findOne({ email: userId });
                if (!user) {
                    user = await EmailUser.findById(userId).catch(() => null);
                }
                break;

            default:
                return res.status(400).send({ message: "Invalid authentication method" });
        }

        if (!user) {
            return res.status(404).send({ message: "User not found" });
        }

        const session = await stripe.checkout.sessions.create({
            payment_method_types: ['card'],
            line_items: [{
                price_data: {
                    currency: 'usd',
                    product_data: { name: 'Premium Access' },
                    unit_amount: 5000
                },
                quantity: 1
            }],
            mode: 'payment',
            // Pass session_id query param so the success page receives the Stripe Checkout Session ID
            success_url: `${process.env.FRONTEND_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${process.env.FRONTEND_URL}/payment/cancel`,

            // ✅ Add metadata to carry user info forward
            metadata: {
                userId: String(userId),
                authMethod: authMethod,
                username: user.username || 'User',
                email: user.email || '' // optional
            }
        });

        return res.send({ url: session.url });
    } catch (error) {
        console.error("Error creating checkout session:", error);
        res.status(500).send({ message: "Failed to create checkout session" });
    }
});

// Get Stripe Session Details by ID
router.get('/session/:sessionId', async (req, res) => {
    const { sessionId } = req.params;

    try {
        const session = await stripe.checkout.sessions.retrieve(sessionId, {
            expand: ['payment_intent', 'payment_intent.latest_charge']
        });

        const receipt_url = await extractReceiptUrl(session, stripe);

        res.json({
            ...session,
            receipt_url
        });
    } catch (err) {
        console.error('❌ Stripe session fetch failed:', err.message);
        res.status(500).json({ message: 'Failed to retrieve session details' });
    }
});

// Confirm and record payment
router.post("/confirm-payment", async (req, res) => {
    try {
        const { sessionId } = req.body;
        if (!sessionId) {
            return res.status(400).json({ message: "Missing sessionId" });
        }

        const session = await stripe.checkout.sessions.retrieve(sessionId, {
            expand: ['payment_intent', 'payment_intent.latest_charge']
        });

        if (session.payment_status !== 'paid' && session.status !== 'complete') {
            return res.status(400).json({ message: "Payment has not been completed." });
        }

        const userId = session.metadata?.userId;
        const authMethod = session.metadata?.authMethod || 'email';
        let username = session.metadata?.username;
        let email = session.customer_details?.email || session.metadata?.email;

        // If username missing in metadata, fetch from DB
        if (!username && userId) {
            try {
                let user;
                switch (authMethod) {
                    case 'google':
                        user = await GoogleLogin.findOne({ googleId: userId });
                        break;
                    case 'github':
                        user = await GitHubLogin.findOne({ githubId: userId });
                        break;
                    case 'discord':
                        const discordUser = await DiscordUser.findOne({ discordId: userId });
                        if (discordUser) {
                            user = await DiscordLogin.findOne({ userId: discordUser._id }) || discordUser;
                        }
                        break;
                    case 'email':
                    case 'manual':
                        user = await EmailUser.findOne({ email: userId }) || await EmailUser.findById(userId).catch(() => null);
                        break;
                }
                if (user) {
                    username = user.username || username;
                    email = user.email || email;
                }
            } catch (uErr) {
                console.warn("Could not fetch user details for confirmation:", uErr.message);
            }
        }

        const receipt_url = await extractReceiptUrl(session, stripe);

        // Idempotently save/update PaymentHistory
        let paymentRecord = await PaymentHistory.findOne({ stripeSessionId: session.id });
        if (!paymentRecord) {
            paymentRecord = new PaymentHistory({
                userId: userId || email,
                authMethod,
                username: username || 'User',
                email: email || undefined,
                amount: (session.amount_total || 5000) / 100,
                currency: session.currency || 'usd',
                stripeSessionId: session.id,
                receipt_url: receipt_url || '',
                product: 'Premium Access',
            });
            await paymentRecord.save();
        } else if (receipt_url && !paymentRecord.receipt_url) {
            paymentRecord.receipt_url = receipt_url;
            await paymentRecord.save();
        }

        res.status(200).json({ 
            message: "Payment confirmed and saved.", 
            isPremium: true, 
            payment: paymentRecord 
        });
    } catch (err) {
        console.error("Error confirming payment:", err);
        res.status(500).json({ error: "Failed to confirm payment." });
    }
});

// Check premium status by authMethod and userId
router.get('/check-premium/:authMethod/:userId', async (req, res) => {
    const { authMethod, userId } = req.params;

    try {
        const methodQuery = (authMethod === 'manual' || authMethod === 'email')
            ? { $in: ['manual', 'email'] }
            : authMethod;

        let payment = await PaymentHistory.findOne({
            authMethod: methodQuery,
            $or: [{ userId }, { email: userId }]
        });

        // Auto-reconcile with Stripe if not yet found in DB
        if (!payment) {
            payment = await findOrCreateStripePayment(userId, authMethod);
        }

        return res.json({ isPremium: !!payment });
    } catch (err) {
        console.error('Failed to check premium status:', err);
        res.status(500).json({ message: 'Internal server error' });
    }
});

// Post endpoint to check premium status
router.post('/is-premium', async (req, res) => {
    const { userId, authMethod } = req.body;

    try {
        const methodQuery = (authMethod === 'manual' || authMethod === 'email')
            ? { $in: ['manual', 'email'] }
            : authMethod;

        let premiumUser = await PaymentHistory.findOne({
            authMethod: methodQuery,
            $or: [{ userId }, { email: userId }]
        });

        // Auto-reconcile with Stripe if not yet found in DB
        if (!premiumUser) {
            premiumUser = await findOrCreateStripePayment(userId, authMethod);
        }

        res.json({ premium: !!premiumUser });
    } catch (error) {
        console.error("🔥 Error in is-premium:", error);
        res.status(500).json({ error: "Server error" });
    }
});

export default router;
