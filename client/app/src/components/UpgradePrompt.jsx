// src/components/UpgradePrompt.jsx
import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useSubscription } from '../context/SubscriptionContext';
import { useTheme } from '../context/ThemeContext';

export default function UpgradePrompt({
  feature = 'more workspaces and higher limits',
  compact = false,
  className = '',
}) {
  const { user } = useAuth();
  const { openSubscribeModal } = useSubscription();
  const { theme } = useTheme();
  const navigate = useNavigate();
  const isWhiteTheme = theme === 'white';

  const isGuest = !user || user.role === 'guest' || user.isGuest;
  const isPro = !isGuest && user.subscribe === true;

  if (isPro) return null;

  const handleAction = () => {
    if (isGuest) {
      navigate('/signup');
    } else {
      openSubscribeModal('plans');
    }
  };

  if (compact) {
    return (
      <div
        className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg border text-xs ${
          isWhiteTheme
            ? 'bg-blue-50/80 border-blue-200 text-blue-800'
            : 'bg-blue-500/10 border-blue-500/30 text-blue-200'
        } ${className}`}
      >
        <span>
          {isGuest
            ? `Sign up to unlock ${feature}.`
            : `Upgrade to Pro for ${feature}.`}
        </span>
        <button
          type="button"
          onClick={handleAction}
          className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-blue-600 hover:bg-blue-500 text-white shrink-0 transition-colors"
        >
          {isGuest ? 'Sign Up' : 'Upgrade'}
        </button>
      </div>
    );
  }

  return (
    <div
      className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
        isWhiteTheme
          ? 'bg-gradient-to-r from-blue-50 to-indigo-50 border-blue-200 text-slate-800'
          : 'bg-gradient-to-r from-blue-950/40 to-indigo-950/40 border-blue-500/30 text-zinc-200'
      } ${className}`}
    >
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <span className="text-sm font-bold">
            {isGuest ? 'Guest Session Active' : 'Unlock Pro Developer Limits'}
          </span>
          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-400">
            {isGuest ? '1 Workspace Max' : 'Free Plan'}
          </span>
        </div>
        <p className={`text-xs ${isWhiteTheme ? 'text-slate-600' : 'text-zinc-400'}`}>
          {isGuest
            ? `Your guest workspace is temporary and cleared when you close the window. Create a free account to save projects and unlock ${feature}.`
            : `Upgrade to Pro (simulated $0) to get 5 workspaces, 30 APIs each, 20 versions, and ${feature}.`}
        </p>
      </div>
      <button
        type="button"
        onClick={handleAction}
        className="px-4 py-2 rounded-lg text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white shadow-sm shrink-0 transition-colors"
      >
        {isGuest ? 'Create Free Account →' : 'Upgrade to Pro →'}
      </button>
    </div>
  );
}
