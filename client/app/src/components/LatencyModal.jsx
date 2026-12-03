// src/components/LatencyModal.jsx
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { apiClient } from '../services/apiClient';
import { useTheme } from '../context/ThemeContext';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '';
const SAMPLE_COUNT = 5;

export default function LatencyModal({ isOpen, onComplete }) {
  const { theme } = useTheme();
  const isWhiteTheme = theme === 'white';

  const [status, setStatus] = useState('running'); // 'running' | 'done' | 'error'
  const [avgMs, setAvgMs] = useState(null);
  const [progress, setProgress] = useState(0);
  const mountedRef = useRef(true);
  const abortRef = useRef(null);

  const runLatencyProbe = useCallback(async () => {
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setStatus('running');
    setAvgMs(null);
    setProgress(0);

    const samples = [];
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      if (controller.signal.aborted || !mountedRef.current) return;
      const t0 = performance.now();
      try {
        const res = await fetch(`${API_BASE}/api/latency-test`, {
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (res.ok) {
          await res.json().catch(() => ({}));
          samples.push(performance.now() - t0);
        }
      } catch (err) {
        if (err.name === 'AbortError' || !mountedRef.current) return;
      }
      if (mountedRef.current) {
        setProgress(Math.round(((i + 1) / SAMPLE_COUNT) * 100));
      }
      if (i < SAMPLE_COUNT - 1) {
        await new Promise((r) => setTimeout(r, 60));
      }
    }

    if (!mountedRef.current || controller.signal.aborted) return;

    if (samples.length === 0) {
      setStatus('error');
      return;
    }

    const avg = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
    setAvgMs(avg);
    setStatus('done');

    try {
      localStorage.setItem('mockapi_client_latency_ms', String(avg));
      sessionStorage.setItem('mockapi_latency_checked', '1');
    } catch (_) {}

    apiClient.post('/api/latency-report', { rtts: avg }).catch(() => {});
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    if (isOpen) {
      runLatencyProbe();
    }
    return () => {
      mountedRef.current = false;
      if (abortRef.current) abortRef.current.abort();
    };
  }, [isOpen, runLatencyProbe]);

  if (!isOpen) return null;

  const panelBg = isWhiteTheme ? 'bg-white border-gray-200 text-gray-900' : 'bg-zinc-900 border-zinc-800 text-zinc-100';
  const mutedText = isWhiteTheme ? 'text-gray-500' : 'text-zinc-400';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Network Latency Check"
    >
      <div className={`w-full max-w-xs rounded-2xl border p-6 shadow-2xl text-center space-y-4 ${panelBg}`}>
        <h2 className="text-sm font-semibold tracking-wide uppercase">Network Latency</h2>

        {status === 'running' && (
          <div className="space-y-3 py-2">
            <div className="text-2xl font-mono font-bold text-blue-500">{progress}%</div>
            <div className={`w-full h-1.5 rounded-full overflow-hidden ${isWhiteTheme ? 'bg-gray-200' : 'bg-zinc-800'}`}>
              <div
                className="h-full bg-blue-500 transition-all duration-150"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        )}

        {status === 'done' && (
          <div className="py-1">
            <div className="text-3xl font-mono font-bold text-emerald-500">{avgMs} ms</div>
            <p className={`text-xs mt-1 ${mutedText}`}>Calibrated</p>
          </div>
        )}

        {status === 'error' && (
          <div className="py-1">
            <div className="text-sm font-medium text-amber-400">Unavailable</div>
          </div>
        )}

        <div className="flex gap-2 pt-1">
          {status === 'error' && (
            <button
              type="button"
              onClick={runLatencyProbe}
              className="flex-1 py-2 rounded-lg text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
            >
              Retry
            </button>
          )}
          <button
            type="button"
            onClick={() => onComplete?.(avgMs)}
            disabled={status === 'running'}
            className="flex-1 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            Continue
          </button>
        </div>
      </div>
    </div>
  );
}
