import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { Helmet } from 'react-helmet-async';
import { FaCheckCircle, FaCrown, FaReceipt, FaExternalLinkAlt } from 'react-icons/fa';

const PaymentSuccess = () => {
  const [searchParams] = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [receiptUrl, setReceiptUrl] = useState('');
  const [statusMessage, setStatusMessage] = useState('Verifying your payment and unlocking premium features...');

  useEffect(() => {
    const confirmAndSavePayment = async () => {
      const stripeSessionId = searchParams.get("session_id");

      if (!stripeSessionId) {
        console.warn("⚠️ No session_id found in URL parameters.");
        setStatusMessage("Thank you for your purchase. Please visit your profile or premium gallery to access your features.");
        setLoading(false);
        return;
      }

      const rawUser = localStorage.getItem('user');
      const user = rawUser ? JSON.parse(rawUser) : null;
      const authMethod = localStorage.getItem('loginMethod');

      try {
        // Step 1: Confirm payment with backend (safely retrieves charge and saves to PaymentHistory)
        const confirmRes = await axios.post(
          `${import.meta.env.VITE_API_URL}/api/stripe/confirm-payment`,
          { sessionId: stripeSessionId }
        );

        const savedPayment = confirmRes.data?.payment;
        if (savedPayment?.receipt_url) {
          setReceiptUrl(savedPayment.receipt_url);
        }

        // Mark user as premium in localStorage and dispatch storage event
        if (user) {
          const updatedUser = { ...user, isPremium: true };
          localStorage.setItem('user', JSON.stringify(updatedUser));
          window.dispatchEvent(new Event('storage'));
        }

        setStatusMessage("Your payment was confirmed and Premium Access is now active!");
        console.log("✅ Payment confirmed and saved!");
      } catch (confirmError) {
        console.warn("⚠️ /confirm-payment endpoint fallback:", confirmError.message);

        // Step 2: Fallback to direct session fetch + /api/payments/save
        try {
          const { data: sessionDetails } = await axios.get(
            `${import.meta.env.VITE_API_URL}/api/stripe/session/${stripeSessionId}`
          );

          const extractedReceiptUrl =
            sessionDetails.receipt_url ||
            sessionDetails.payment_intent?.latest_charge?.receipt_url ||
            sessionDetails.payment_intent?.charges?.data?.[0]?.receipt_url ||
            '';

          if (extractedReceiptUrl) {
            setReceiptUrl(extractedReceiptUrl);
          }

          const resolvedUserId =
            (authMethod === 'google' ? user?.googleId :
             authMethod === 'github' ? user?.githubId :
             authMethod === 'discord' ? user?.discordId :
             (user?.email || user?._id)) ||
            sessionDetails.metadata?.userId ||
            sessionDetails.customer_details?.email;

          const historyPayload = {
            userId: resolvedUserId,
            username: user?.username || user?.name || sessionDetails.metadata?.username || 'User',
            email: user?.email || sessionDetails.customer_details?.email || '',
            authMethod: authMethod || sessionDetails.metadata?.authMethod || 'email',
            amount: (sessionDetails.amount_total || 5000) / 100,
            currency: sessionDetails.currency || 'usd',
            stripeSessionId: sessionDetails.id || stripeSessionId,
            product: 'Premium Access',
            receipt_url: extractedReceiptUrl
          };

          await axios.post(
            `${import.meta.env.VITE_API_URL}/api/payments/save`,
            historyPayload
          );

          if (user) {
            const updatedUser = { ...user, isPremium: true };
            localStorage.setItem('user', JSON.stringify(updatedUser));
            window.dispatchEvent(new Event('storage'));
          }

          setStatusMessage("Your payment was confirmed and Premium Access is now active!");
          console.log("🧾 Purchase history saved via fallback!");
        } catch (fallbackError) {
          console.error("❌ Fallback saving also failed:", fallbackError);
          setStatusMessage("Your payment was processed. If your gallery doesn't unlock immediately, please refresh the page.");
        }
      } finally {
        setLoading(false);
      }
    };

    confirmAndSavePayment();
  }, [searchParams]);

  return (
    <>
      <Helmet>
        <title>Payment Success | ARTS OF IMAGINATION EVER</title>
        <meta name="description" content="Your payment was successful! Thank you for your purchase on ARTS OF IMAGINATION EVER. Enjoy your premium content." />
        <meta property="og:title" content="Payment Success | ARTS OF IMAGINATION EVER" />
        <meta property="og:description" content="Your payment was successful! Thank you for your purchase on ARTS OF IMAGINATION EVER. Enjoy your premium content." />
        <meta property="og:type" content="website" />
      </Helmet>

      <div className="payment-success-container mx-auto my-24 px-8 py-12 max-w-4xl shadow-blue-900/60 bg-[#121E3A] shadow-lg rounded-2xl text-center">
        <div className="flex justify-center mb-6">
          <div className="p-4 bg-green-500/20 rounded-full">
            <FaCheckCircle className="text-green-400 text-5xl" />
          </div>
        </div>

        <h1 className="text-4xl font-bold text-green-400 mb-4">Payment Successful!</h1>
        <p className="text-xl text-[#D1D5DB] mb-6 max-w-2xl mx-auto">
          {statusMessage}
        </p>

        {loading && (
          <div className="flex justify-center my-6">
            <div className="w-8 h-8 border-4 border-teal-400 border-t-transparent rounded-full animate-spin" />
          </div>
        )}

        <div className="flex flex-wrap justify-center gap-4 mt-8">
          <Link
            to="/pgallery"
            className="flex items-center gap-2 px-6 py-3 text-black bg-gradient-to-r from-yellow-400 to-amber-500 rounded-full text-lg font-semibold hover:scale-105 transition duration-300 shadow-lg"
          >
            <FaCrown /> Go to Premium Gallery
          </Link>

          <Link
            to="/phistory"
            className="flex items-center gap-2 px-6 py-3 text-black bg-gradient-to-r from-blue-500 to-teal-400 rounded-full text-lg font-semibold hover:scale-105 transition duration-300 shadow-lg"
          >
            <FaReceipt /> View Purchase History
          </Link>

          {receiptUrl && (
            <a
              href={receiptUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 px-6 py-3 text-white bg-gray-700 hover:bg-gray-600 rounded-full text-lg font-semibold hover:scale-105 transition duration-300 shadow-lg"
            >
              <FaExternalLinkAlt className="text-sm" /> View Receipt
            </a>
          )}
        </div>
      </div>
    </>
  );
};

export default PaymentSuccess;
