import React, { useEffect, useState } from 'react';
import { SoidrLogo } from './SoidrLogo.tsx';

export const SplashScreen: React.FC<{ ready: boolean }> = ({ ready }) => {
  const [visible, setVisible] = useState(true);
  const [fading, setFading] = useState(false);

  useEffect(() => {
    if (!ready) return;
    const t1 = setTimeout(() => setFading(true), 220);
    const t2 = setTimeout(() => setVisible(false), 520);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [ready]);

  if (!visible) return null;

  return (
    <div
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center bg-white dark:bg-slate-950 transition-opacity duration-300 ${
        fading ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
      aria-label="Loading Soidr Mail"
    >
      <div className="flex flex-col items-center gap-4">
        <SoidrLogo size="lg" />
        <p className="text-xs font-medium tracking-wide text-slate-500 dark:text-slate-400">
          @idr.ir Encrypted Webmail
        </p>
        <div className="mt-2 h-1 w-36 overflow-hidden rounded-full bg-blue-100 dark:bg-slate-800">
          <div className="h-full w-1/2 animate-[pulse_1s_ease-in-out_infinite] rounded-full bg-blue-700" />
        </div>
      </div>
    </div>
  );
};
