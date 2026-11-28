// src/components/PlanBadge.jsx
import React from 'react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';

export default function PlanBadge({ className = '', onClick }) {
  const { user } = useAuth();
  const { theme } = useTheme();
  const isWhiteTheme = theme === 'white';

  const isGuest = !user || user.role === 'guest' || user.isGuest;
  const isPro = !isGuest && user.subscribe === true;

  let label = 'FREE';
  let style = isWhiteTheme
    ? 'bg-slate-100 text-slate-600 border-slate-200'
    : 'bg-zinc-800 text-zinc-300 border-zinc-700';

  if (isGuest) {
    label = 'GUEST';
    style = isWhiteTheme
      ? 'bg-amber-50 text-amber-700 border-amber-200'
      : 'bg-amber-500/10 text-amber-400 border-amber-500/30';
  } else if (isPro) {
    label = 'PRO';
    style = 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white border-transparent shadow-sm shadow-blue-500/20';
  }

  const Tag = onClick ? 'button' : 'span';

  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wider uppercase border select-none transition-all ${style} ${
        onClick ? 'cursor-pointer hover:opacity-90' : ''
      } ${className}`}
      title={isGuest ? 'Guest Tier (1 workspace)' : isPro ? 'Pro Developer Tier' : 'Free Tier (2 workspaces)'}
    >
      {isPro && <span className="mr-1">★</span>}
      {label}
    </Tag>
  );
}
