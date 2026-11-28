// src/components/SubscriptionModal.jsx
// Full payment-gateway modal: plan picker → payment form → success/failure → cancel confirmation
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useSubscription } from '../context/SubscriptionContext';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useToast } from '../context/ToastContext';
import { useNavigate } from 'react-router-dom';

// ─── Plan feature lists ────────────────────────────────────────
const PLAN_FEATURES = {
  free: [
    '2 Collaborative Workspaces',
    '10 Endpoints per Workspace',
    '10 Versions per Endpoint',
    '5 AI Blueprint Calls / month',
    'Basic latency telemetry',
    'Community support',
  ],
  pro: [
    '5 Workspaces (Full Team Isolation)',
    '30 Dynamic Endpoints per Workspace',
    '20 Versions with Instant Rollback',
    'Unlimited AI Generation (Llama-3.3)',
    'High-Priority Mock Container Pool',
    'Real-time telemetry dashboard',
    'Priority support',
  ],
};

// ─── Fake card brands for UI polish ───────────────────────────
const CARD_BRAND_ICONS = { visa: '💳', mc: '💳', amex: '💳', unknown: '💳' };

function detectCardBrand(num) {
  if (/^4/.test(num)) return 'visa';
  if (/^5[1-5]/.test(num)) return 'mc';
  if (/^3[47]/.test(num)) return 'amex';
  return 'unknown';
}

function formatCardNumber(raw) {
  return raw.replace(/\D/g, '').substring(0, 16).replace(/(.{4})/g, '$1 ').trim();
}

function formatExpiry(raw) {
  const digits = raw.replace(/\D/g, '').substring(0, 4);
  if (digits.length >= 3) return `${digits.substring(0, 2)}/${digits.substring(2)}`;
  return digits;
}

// ─────────────────────────────────────────────────────────────
// Step: Plan Selector
// ─────────────────────────────────────────────────────────────
function PlanStep({ onSelect, onClose, isWhiteTheme }) {
  const { user } = useAuth();
  const isSubscribed = user?.subscribe === true;

  const bg = isWhiteTheme ? 'bg-white' : 'bg-zinc-900';
  const border = isWhiteTheme ? 'border-zinc-200' : 'border-zinc-700';
  const muted = isWhiteTheme ? 'text-zinc-500' : 'text-zinc-400';
  const text = isWhiteTheme ? 'text-zinc-900' : 'text-zinc-100';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="text-center space-y-1">
        <div className="inline-block text-[10px] font-bold tracking-widest uppercase text-blue-500 bg-blue-500/10 px-3 py-1 rounded-full border border-blue-500/20">
          Developer Plans
        </div>
        <h2 className={`text-xl font-extrabold ${text}`}>Scale Your API Workflow</h2>
        <p className={`text-xs ${muted}`}>
          Supercharge your mock backends with expanded limits and AI.
        </p>
      </div>

      {/* Plan cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {/* Free */}
        <div className={`p-5 rounded-xl border ${border} ${bg} flex flex-col gap-4`}>
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className={`text-[11px] font-bold uppercase tracking-wider ${muted}`}>Free</span>
              {!isSubscribed && (
                <span className="text-[9px] font-bold uppercase tracking-wider text-emerald-500 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                  Current Plan
                </span>
              )}
            </div>
            <div className={`text-3xl font-black ${text}`}>$0 <span className={`text-xs font-medium ${muted}`}>/ forever</span></div>
          </div>
          <ul className={`space-y-1.5 text-xs ${muted} flex-1`}>
            {PLAN_FEATURES.free.map(f => (
              <li key={f} className="flex items-start gap-2"><span className="text-zinc-400 mt-0.5">✓</span>{f}</li>
            ))}
          </ul>
          <button
            disabled
            className={`w-full py-2 rounded-lg text-xs font-bold ${isWhiteTheme ? 'bg-zinc-100 text-zinc-400' : 'bg-zinc-800 text-zinc-500'} cursor-not-allowed`}
          >
            Default Plan
          </button>
        </div>

        {/* Pro */}
        <div className={`p-5 rounded-xl border-2 border-blue-500 ${bg} flex flex-col gap-4 relative overflow-hidden shadow-lg shadow-blue-500/10`}>
          <div className="absolute top-0 right-0 bg-gradient-to-l from-blue-600 to-indigo-600 text-white text-[8px] font-black uppercase px-3 py-1 rounded-bl-xl tracking-widest">
            {isSubscribed ? '✓ Active' : 'Recommended'}
          </div>
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-blue-500">Pro Developer</span>
            </div>
            <div className={`text-3xl font-black ${text}`}>$0 <span className={`text-xs font-medium ${muted}`}>/ simulated</span></div>
          </div>
          <ul className="space-y-1.5 text-xs flex-1">
            {PLAN_FEATURES.pro.map(f => (
              <li key={f} className="flex items-start gap-2 text-emerald-400"><span className="mt-0.5">✓</span>{f}</li>
            ))}
          </ul>
          {isSubscribed ? (
            <button
              onClick={() => onSelect('cancel_confirm')}
              className={`w-full py-2 rounded-lg text-xs font-bold border ${isWhiteTheme ? 'border-zinc-300 bg-zinc-100 text-zinc-600 hover:bg-zinc-200' : 'border-zinc-700 bg-zinc-800 text-zinc-300 hover:bg-zinc-700'} transition-all`}
            >
              Downgrade to Free
            </button>
          ) : (
            <button
              onClick={() => onSelect('payment')}
              className="w-full py-2 rounded-lg text-xs font-black bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow-md shadow-blue-500/25 transition-all active:scale-95"
            >
              ✨ Upgrade to Pro — Free Simulation
            </button>
          )}
        </div>
      </div>

      {/* Footer note */}
      <p className={`text-center text-[10px] ${muted}`}>
        🔒 This is a simulated payment flow — no real charges will occur. Safe to test.
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Step: Payment Form
// ─────────────────────────────────────────────────────────────
function PaymentStep({ onBack, onPay, loading, isWhiteTheme }) {
  const [cardNumber, setCardNumber] = useState('');
  const [expiry, setExpiry] = useState('');
  const [cvv, setCvv] = useState('');
  const [name, setName] = useState('');
  const [declined, setDeclined] = useState(false);
  const [localLoading, setLocalLoading] = useState(false);
  const brand = detectCardBrand(cardNumber.replace(/\s/g, ''));

  const inputClass = `w-full px-3 py-2 rounded-lg text-xs border outline-none transition-all ${
    isWhiteTheme
      ? 'bg-white border-zinc-300 text-zinc-900 focus:border-blue-500'
      : 'bg-zinc-800 border-zinc-700 text-zinc-100 focus:border-blue-500'
  }`;
  const label = `block text-[10px] font-bold uppercase tracking-wider mb-1 ${isWhiteTheme ? 'text-zinc-500' : 'text-zinc-400'}`;

  const validateCard = useCallback(() => {
    const rawCard = cardNumber.replace(/\s/g, '');
    if (rawCard.length < 13) return 'Card number is too short.';
    const [mm, yy] = expiry.split('/');
    const now = new Date();
    const expDate = new Date(2000 + parseInt(yy || '0', 10), parseInt(mm || '0', 10) - 1);
    if (!mm || !yy || expDate < now) return 'Expiry date is invalid or in the past.';
    if (cvv.length < 3) return 'CVV must be 3-4 digits.';
    if (!name.trim()) return 'Cardholder name is required.';
    return null;
  }, [cardNumber, expiry, cvv, name]);

  const handlePay = async () => {
    setDeclined(false);
    const err = validateCard();
    if (err) { setDeclined(err); return; }
    setLocalLoading(true);
    // Use 'pm_declined' for decline simulation
    const rawCard = cardNumber.replace(/\s/g, '');
    const pmId = rawCard === '0000000000000000' ? 'pm_declined' : `pm_sim_${rawCard.substring(0, 8)}`;
    const result = await onPay({ paymentMethodId: pmId });
    setLocalLoading(false);
    if (!result.success && result.code === 'PAYMENT_FAILED') {
      setDeclined(result.message);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <button onClick={onBack} className={`text-xs px-2.5 py-1.5 rounded-lg border ${isWhiteTheme ? 'border-zinc-300 hover:bg-zinc-100 text-zinc-600' : 'border-zinc-700 hover:bg-zinc-800 text-zinc-400'} transition-all`}>← Back</button>
        <div>
          <h3 className={`font-bold text-sm ${isWhiteTheme ? 'text-zinc-900' : 'text-zinc-100'}`}>Payment Details</h3>
          <p className={`text-[10px] ${isWhiteTheme ? 'text-zinc-500' : 'text-zinc-400'}`}>Simulated gateway — no real charge</p>
        </div>
      </div>

      {/* Plan summary */}
      <div className={`flex items-center justify-between px-4 py-3 rounded-xl border-2 border-blue-500/40 ${isWhiteTheme ? 'bg-blue-50' : 'bg-blue-500/5'}`}>
        <div>
          <div className="text-xs font-bold text-blue-500">Pro Developer Plan</div>
          <div className={`text-[10px] ${isWhiteTheme ? 'text-zinc-500' : 'text-zinc-400'}`}>Simulated monthly billing</div>
        </div>
        <div className="text-xl font-black text-blue-500">$0</div>
      </div>

      {declined && (
        <div className="bg-red-500/10 border border-red-500/40 rounded-xl px-4 py-3 text-xs text-red-400 font-medium">
          ⚠️ {declined}
        </div>
      )}

      <div className="space-y-3">
        <div>
          <label className={label}>Card Number {CARD_BRAND_ICONS[brand]}</label>
          <input
            className={inputClass}
            placeholder="4242 4242 4242 4242"
            value={cardNumber}
            onChange={e => setCardNumber(formatCardNumber(e.target.value))}
            maxLength={19}
            inputMode="numeric"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={label}>Expiry (MM/YY)</label>
            <input className={inputClass} placeholder="12/27" value={expiry} onChange={e => setExpiry(formatExpiry(e.target.value))} maxLength={5} inputMode="numeric" />
          </div>
          <div>
            <label className={label}>CVV</label>
            <input className={inputClass} placeholder="123" value={cvv} onChange={e => setCvv(e.target.value.replace(/\D/g, '').substring(0, 4))} maxLength={4} inputMode="numeric" type="password" />
          </div>
        </div>
        <div>
          <label className={label}>Cardholder Name</label>
          <input className={inputClass} placeholder="Ada Lovelace" value={name} onChange={e => setName(e.target.value)} />
        </div>
      </div>

      <button
        onClick={handlePay}
        disabled={localLoading || loading}
        className="w-full py-2.5 rounded-xl text-xs font-black bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow-md shadow-blue-500/25 transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
      >
        {localLoading || loading ? (
          <>
            <svg className="animate-spin h-3.5 w-3.5" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
            Processing...
          </>
        ) : '🔒 Activate Pro Plan'}
      </button>

      <p className={`text-center text-[10px] ${isWhiteTheme ? 'text-zinc-400' : 'text-zinc-500'}`}>
        Enter card <strong>0000 0000 0000 0000</strong> to simulate a decline.
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Step: Success
// ─────────────────────────────────────────────────────────────
function SuccessStep({ transactionId, onClose, isWhiteTheme }) {
  return (
    <div className="text-center space-y-5 py-4">
      <div className="text-5xl animate-bounce">🎉</div>
      <div>
        <h3 className={`text-lg font-extrabold ${isWhiteTheme ? 'text-zinc-900' : 'text-zinc-100'}`}>
          You're on Pro!
        </h3>
        <p className={`text-xs mt-1 ${isWhiteTheme ? 'text-zinc-500' : 'text-zinc-400'}`}>
          Your Pro plan is now active. All limits have been unlocked.
        </p>
      </div>
      <div className={`px-4 py-3 rounded-xl border ${isWhiteTheme ? 'bg-zinc-50 border-zinc-200' : 'bg-zinc-800 border-zinc-700'}`}>
        <div className={`text-[10px] font-bold uppercase tracking-wider mb-1 ${isWhiteTheme ? 'text-zinc-400' : 'text-zinc-500'}`}>Transaction ID</div>
        <div className={`text-xs font-mono ${isWhiteTheme ? 'text-zinc-700' : 'text-zinc-300'}`}>{transactionId}</div>
      </div>
      <div className={`text-xs space-y-1 ${isWhiteTheme ? 'text-zinc-600' : 'text-zinc-400'}`}>
        <div>✅ 5 Workspaces unlocked</div>
        <div>✅ Unlimited AI generation</div>
        <div>✅ High-priority container pool</div>
      </div>
      <button
        onClick={onClose}
        className="w-full py-2.5 rounded-xl text-xs font-black bg-gradient-to-r from-emerald-600 to-teal-600 text-white hover:from-emerald-500 hover:to-teal-500 transition-all active:scale-95"
      >
        Start Building →
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Step: Cancel Confirmation
// ─────────────────────────────────────────────────────────────
function CancelConfirmStep({ onConfirm, onBack, loading, isWhiteTheme }) {
  return (
    <div className="space-y-5">
      <div className="text-center">
        <div className="text-4xl mb-3">⚠️</div>
        <h3 className={`text-base font-extrabold ${isWhiteTheme ? 'text-zinc-900' : 'text-zinc-100'}`}>
          Downgrade to Free?
        </h3>
        <p className={`text-xs mt-1 ${isWhiteTheme ? 'text-zinc-500' : 'text-zinc-400'}`}>
          Your Pro features will be removed immediately.
        </p>
      </div>
      <div className={`p-4 rounded-xl border ${isWhiteTheme ? 'bg-amber-50 border-amber-200' : 'bg-amber-500/5 border-amber-500/30'}`}>
        <p className={`text-xs font-medium ${isWhiteTheme ? 'text-amber-700' : 'text-amber-400'}`}>
          ⚠️ If you have more than 2 projects, the extras will be <strong>locked</strong> (not deleted). You can reactivate them by re-subscribing.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <button
          onClick={onBack}
          className={`py-2 rounded-xl text-xs font-bold border transition-all ${isWhiteTheme ? 'border-zinc-300 hover:bg-zinc-100 text-zinc-700' : 'border-zinc-700 hover:bg-zinc-800 text-zinc-300'}`}
        >
          Keep Pro
        </button>
        <button
          onClick={onConfirm}
          disabled={loading}
          className="py-2 rounded-xl text-xs font-bold bg-red-600 hover:bg-red-500 text-white transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {loading ? 'Processing…' : 'Confirm Downgrade'}
        </button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Step: Downgrade Success
// ─────────────────────────────────────────────────────────────
function DowngradeSuccessStep({ warning, onClose, isWhiteTheme }) {
  return (
    <div className="text-center space-y-4 py-2">
      <div className="text-4xl">📉</div>
      <h3 className={`text-base font-extrabold ${isWhiteTheme ? 'text-zinc-900' : 'text-zinc-100'}`}>
        Downgraded to Free Plan
      </h3>
      {warning && (
        <div className={`px-4 py-3 rounded-xl border text-xs text-left ${isWhiteTheme ? 'bg-amber-50 border-amber-200 text-amber-700' : 'bg-amber-500/5 border-amber-500/30 text-amber-400'}`}>
          ⚠️ {warning}
        </div>
      )}
      <button
        onClick={onClose}
        className={`w-full py-2.5 rounded-xl text-xs font-bold border transition-all ${isWhiteTheme ? 'border-zinc-300 hover:bg-zinc-100 text-zinc-700' : 'border-zinc-700 hover:bg-zinc-800 text-zinc-300'}`}
      >
        Close
      </button>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Main Modal
// ─────────────────────────────────────────────────────────────
export default function SubscriptionModal() {
  const { theme } = useTheme();
  const isWhiteTheme = theme === 'white';
  const { modalOpen, checkoutStep, setCheckoutStep, closeModal, checkout, cancelSubscription, loading } = useSubscription();
  const { showSuccess, showError } = useToast();
  const navigate = useNavigate();
  const [txId, setTxId] = useState(null);
  const [cancelWarning, setCancelWarning] = useState(null);
  const overlayRef = useRef(null);

  // Close on Escape
  useEffect(() => {
    if (!modalOpen) return;
    const handler = (e) => { if (e.key === 'Escape') closeModal(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [modalOpen, closeModal]);

  const handlePay = useCallback(async ({ paymentMethodId }) => {
    const result = await checkout({ paymentMethodId, planId: 'pro' });
    if (result.success) {
      setTxId(result.transactionId || 'sim_ok');
      setCheckoutStep('success');
      showSuccess('🎉 Pro plan activated!');
    } else if (result.code === 'ALREADY_SUBSCRIBED') {
      showError(result.message);
      closeModal();
    }
    return result;
  }, [checkout, setCheckoutStep, showSuccess, showError, closeModal]);

  const handleCancelConfirm = useCallback(async () => {
    const result = await cancelSubscription();
    if (result.success) {
      setCancelWarning(result.warning || null);
      setCheckoutStep('downgrade_success');
      showSuccess('Downgraded to Free plan.');
    } else {
      showError(result.message || 'Failed to cancel subscription');
    }
  }, [cancelSubscription, setCheckoutStep, showSuccess, showError]);

  const handleSuccessClose = useCallback(() => {
    closeModal();
    navigate('/home');
  }, [closeModal, navigate]);

  if (!modalOpen) return null;

  const panelBg = isWhiteTheme ? 'bg-white' : 'bg-zinc-900';
  const borderColor = isWhiteTheme ? 'border-zinc-200' : 'border-zinc-700/80';

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-[100] flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }}
      onClick={(e) => { if (e.target === overlayRef.current) closeModal(); }}
      role="dialog"
      aria-modal="true"
      aria-label="Subscription"
    >
      <div
        className={`relative w-full max-w-lg rounded-2xl border shadow-2xl ${panelBg} ${borderColor} overflow-hidden`}
        style={{ maxHeight: '90vh', overflowY: 'auto' }}
      >
        {/* Header */}
        <div className={`flex items-center justify-between px-6 py-4 border-b ${borderColor}`}>
          <div className="flex items-center gap-2.5">
            <span className="text-sm font-black bg-gradient-to-r from-blue-500 to-indigo-500 bg-clip-text text-transparent">
              ⚡ MockAPI
            </span>
            <span className={`text-[10px] font-bold tracking-wider uppercase px-2 py-0.5 rounded-full border ${isWhiteTheme ? 'border-zinc-300 text-zinc-500' : 'border-zinc-700 text-zinc-400'}`}>
              Plans
            </span>
          </div>
          <button
            onClick={closeModal}
            className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all ${isWhiteTheme ? 'hover:bg-zinc-100 text-zinc-500' : 'hover:bg-zinc-800 text-zinc-400'}`}
            aria-label="Close modal"
          >
            ✕
          </button>
        </div>

        {/* Content */}
        <div className="px-6 py-5">
          {checkoutStep === 'plans' && (
            <PlanStep onSelect={setCheckoutStep} onClose={closeModal} isWhiteTheme={isWhiteTheme} />
          )}
          {checkoutStep === 'payment' && (
            <PaymentStep onBack={() => setCheckoutStep('plans')} onPay={handlePay} loading={loading} isWhiteTheme={isWhiteTheme} />
          )}
          {checkoutStep === 'success' && (
            <SuccessStep transactionId={txId} onClose={handleSuccessClose} isWhiteTheme={isWhiteTheme} />
          )}
          {checkoutStep === 'cancel_confirm' && (
            <CancelConfirmStep onConfirm={handleCancelConfirm} onBack={() => setCheckoutStep('plans')} loading={loading} isWhiteTheme={isWhiteTheme} />
          )}
          {checkoutStep === 'downgrade_success' && (
            <DowngradeSuccessStep warning={cancelWarning} onClose={closeModal} isWhiteTheme={isWhiteTheme} />
          )}
        </div>
      </div>
    </div>
  );
}
