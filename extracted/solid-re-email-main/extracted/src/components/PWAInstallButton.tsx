import React, { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

interface Props {
  label?: string;
  compact?: boolean;
}

export const PWAInstallButton: React.FC<Props> = ({ label = 'Install App', compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const outcome = await install();
      if (outcome === 'unavailable') {
        setShowGuide(true);
      }
    } else {
      setShowGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/60 transition-colors whitespace-nowrap shrink-0 font-medium ${
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-xs sm:text-sm'
        }`}
        title="Install Soidr Mail as an app on your device"
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>{label}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-guide-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white">
                  <Smartphone className="h-5 w-5" />
                </div>
                <div>
                  <h3 id="pwa-guide-title" className="text-base font-semibold text-slate-900 dark:text-white">
                    Install Soidr Mail
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Add @idr.ir webmail to your home screen or desktop
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
                aria-label="Close installation guide"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isIOS ? (
              <ol className="mt-4 space-y-2.5 text-sm text-slate-700 dark:text-slate-300">
                <li>1. Open this page in <strong>Safari</strong> on your iPhone or iPad.</li>
                <li>2. Tap the <strong>Share</strong> icon in the browser toolbar.</li>
                <li>3. Scroll down and select <strong>Add to Home Screen</strong>.</li>
                <li>4. Tap <strong>Add</strong> to launch Soidr Mail like a native app.</li>
              </ol>
            ) : (
              <div className="mt-4 space-y-3 text-sm text-slate-700 dark:text-slate-300">
                <p>
                  Your browser has not triggered an automatic install prompt yet (this can happen in embedded previews or private windows). You can install manually:
                </p>
                <ul className="space-y-1.5 text-slate-600 dark:text-slate-400">
                  <li>• <strong>Chrome / Edge (Desktop):</strong> Click the install icon in the address bar or open the browser menu → <em>Install Soidr Mail</em>.</li>
                  <li>• <strong>Android (Chrome):</strong> Tap the three-dot menu → <em>Add to Home screen</em> → <em>Install</em>.</li>
                </ul>
              </div>
            )}

            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
