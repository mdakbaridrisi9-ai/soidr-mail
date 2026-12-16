import React from 'react';

interface LogoProps {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
}

export const SoidrLogo: React.FC<LogoProps> = ({ size = 'md', showWordmark = true }) => {
  const boxSize = size === 'sm' ? 'h-8 w-8 rounded-lg' : size === 'lg' ? 'h-12 w-12 rounded-2xl' : 'h-9 w-9 rounded-xl';
  const iconSize = size === 'sm' ? 'h-4 w-4' : size === 'lg' ? 'h-7 w-7' : 'h-5 w-5';
  const textSize = size === 'sm' ? 'text-base' : size === 'lg' ? 'text-2xl' : 'text-lg';

  return (
    <div className="inline-flex items-center gap-2.5 select-none shrink-0">
      <div className={`${boxSize} bg-blue-700 flex items-center justify-center shadow-sm`}>
        <svg viewBox="0 0 24 24" fill="none" className={`${iconSize} text-white`} aria-hidden="true">
          <rect x="2.5" y="4.5" width="19" height="15" rx="3" fill="white" />
          <path
            d="M3.5 6.5L12 13L20.5 6.5"
            stroke="#1D4ED8"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      {showWordmark && (
        <span className={`font-display font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap ${textSize}`}>
          Soidr <span className="text-blue-700 dark:text-blue-400">Mail</span>
        </span>
      )}
    </div>
  );
};
