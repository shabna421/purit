import React, { useState } from 'react';
import { Eye, EyeOff, Lock, X } from 'lucide-react';
import { SECTION_UNLOCK_PASSCODE } from '../utils/passcodeLock';

interface PasscodeUnlockCardProps {
  title: string;
  subtitle: string;
  inputId: string;
  inputName: string;
  onUnlock: () => void;
  onCancel?: () => void;
  className?: string;
}

/**
 * Reusable numeric passcode unlock card for protected dashboard sections and pages.
 * Uses type="text" with inputMode="numeric" and pattern="[0-9]*" so mobile browsers
 * open the numeric keypad while masking digits via CSS.
 */
export const PasscodeUnlockCard: React.FC<PasscodeUnlockCardProps> = ({
  title,
  subtitle,
  inputId,
  inputName,
  onUnlock,
  onCancel,
  className = '',
}) => {
  const [passwordInput, setPasswordInput] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (passwordInput === SECTION_UNLOCK_PASSCODE) {
      setPasswordError('');
      onUnlock();
    } else {
      setPasswordError('Incorrect password');
    }
  };

  return (
    <div
      className={`w-full max-w-sm overflow-hidden rounded-[2rem] border border-zinc-200 bg-white shadow-2xl ${className}`}
    >
      <div className="flex items-start justify-between gap-3 border-b border-zinc-100 bg-zinc-50/70 px-6 py-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white border border-zinc-200 text-zinc-700 shadow-sm">
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-zinc-900">{title}</h3>
            <p className="text-xs text-zinc-500">{subtitle}</p>
          </div>
        </div>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-full p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 transition-colors"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      <form onSubmit={handleSubmit} autoComplete="off" className="p-6 space-y-4">
        <div className="space-y-2">
          <label
            htmlFor={inputId}
            className="block text-[10px] font-bold uppercase tracking-widest text-zinc-400"
          >
            Password
          </label>
          <div className="relative">
            <input
              id={inputId}
              name={inputName}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoFocus
              autoComplete="one-time-code"
              value={passwordInput}
              onChange={(e) => {
                const digitsOnly = e.target.value.replace(/\D/g, '');
                setPasswordInput(digitsOnly);
                if (passwordError) setPasswordError('');
              }}
              placeholder="Enter password"
              className={`w-full rounded-xl border bg-white px-3.5 py-2.5 pr-10 text-sm font-semibold text-zinc-800 outline-none transition-all placeholder:text-zinc-300 ${
                showPassword ? '' : 'pin-input-masked'
              } ${
                passwordError
                  ? 'border-red-400 focus:border-red-500 focus:ring-4 focus:ring-red-100'
                  : 'border-zinc-200 focus:border-orange-400 focus:ring-4 focus:ring-orange-100'
              }`}
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-zinc-400 hover:text-zinc-600 transition-colors"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {passwordError && (
            <p className="text-xs font-semibold text-red-600">{passwordError}</p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-xl border border-zinc-200 bg-white px-4 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-50 transition-colors"
            >
              Cancel
            </button>
          )}
          <button
            type="submit"
            className="rounded-xl bg-orange-500 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-orange-600 transition-colors"
          >
            Unlock
          </button>
        </div>
      </form>
    </div>
  );
};
