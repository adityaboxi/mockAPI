// src/context/SubscriptionContext.jsx
import React, { createContext, useContext, useCallback, useState, useEffect, useRef } from 'react';
import { apiClient } from '../services/apiClient';
import { useAuth } from './AuthContext';

const SubscriptionContext = createContext(null);

const BASE = import.meta.env.VITE_API_BASE_URL || '';

export function SubscriptionProvider({ children }) {
  const { user, refreshUser } = useAuth();
  const [plans, setPlans] = useState([]);
  const [status, setStatus] = useState(null);   // { plan, limits, subscribedAt, lastAction, … }
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [checkoutStep, setCheckoutStep] = useState('plans'); // 'plans' | 'payment' | 'success' | 'cancel_confirm'
  const fetchedRef = useRef(false);

  // ── Load public plan list once ─────────────────────────────────────
  useEffect(() => {
    apiClient.get(`${BASE}/api/subscription/plans`)
      .then(d => setPlans(d.plans || []))
      .catch(() => {});
  }, []);

  // ── Reload status when user changes ───────────────────────────────
  useEffect(() => {
    if (!user || user.role === 'guest') {
      setStatus(null);
      setHistory([]);
      return;
    }
    fetchStatus();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.username, user?.subscribe]);

  const fetchStatus = useCallback(async () => {
    if (!user || user.role === 'guest') return;
    try {
      const d = await apiClient.get(`${BASE}/api/subscription/status`);
      setStatus(d);
    } catch (_) {}
  }, [user]);

  const fetchHistory = useCallback(async () => {
    if (!user || user.role === 'guest') return;
    try {
      const d = await apiClient.get(`${BASE}/api/subscription/history?limit=50`);
      setHistory(d.transactions || []);
    } catch (_) {}
  }, [user]);

  // ── Checkout (activate Pro) ────────────────────────────────────────
  const checkout = useCallback(async ({ paymentMethodId = 'pm_simulated', planId = 'pro' } = {}) => {
    setLoading(true);
    try {
      const result = await apiClient.post(`${BASE}/api/subscription/checkout`, {
        paymentMethodId,
        planId,
        currency: 'USD',
      });
      await Promise.all([refreshUser(), fetchStatus()]);
      return { success: true, ...result };
    } catch (err) {
      return {
        success: false,
        code: err.code || 'UNKNOWN',
        message: err.message || 'Checkout failed',
      };
    } finally {
      setLoading(false);
    }
  }, [refreshUser, fetchStatus]);

  // ── Cancel subscription ────────────────────────────────────────────
  const cancelSubscription = useCallback(async () => {
    setLoading(true);
    try {
      const result = await apiClient.post(`${BASE}/api/subscription/cancel`, {});
      await Promise.all([refreshUser(), fetchStatus()]);
      return { success: true, ...result };
    } catch (err) {
      return {
        success: false,
        code: err.code || 'UNKNOWN',
        message: err.message || 'Cancel failed',
      };
    } finally {
      setLoading(false);
    }
  }, [refreshUser, fetchStatus]);

  // ── Modal helpers ──────────────────────────────────────────────────
  const openSubscribeModal = useCallback((step = 'plans') => {
    setCheckoutStep(step);
    setModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    setModalOpen(false);
    setTimeout(() => setCheckoutStep('plans'), 300);
  }, []);

  const value = {
    plans,
    status,
    history,
    loading,
    fetchStatus,
    fetchHistory,
    checkout,
    cancelSubscription,
    // Modal
    modalOpen,
    checkoutStep,
    setCheckoutStep,
    openSubscribeModal,
    closeModal,
  };

  return (
    <SubscriptionContext.Provider value={value}>
      {children}
    </SubscriptionContext.Provider>
  );
}

export function useSubscription() {
  const ctx = useContext(SubscriptionContext);
  if (!ctx) throw new Error('useSubscription must be used inside SubscriptionProvider');
  return ctx;
}
