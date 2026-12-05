import { useEffect, useRef, useState } from 'react';
import { Lock, X } from 'lucide-react';
import { verifyAdminPasscode } from '../adminApi';

interface AdminAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAuthenticated: (passcode: string) => void;
}

export function AdminAuthModal({
  isOpen,
  onClose,
  onAuthenticated,
}: AdminAuthModalProps) {
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setPasscode('');
    setError(null);
    setSubmitting(false);
    window.setTimeout(() => inputRef.current?.focus(), 40);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, submitting]);

  if (!isOpen) return null;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = passcode.trim();
    if (!trimmed) {
      setError('Enter the admin passcode.');
      return;
    }

    setError(null);
    setSubmitting(true);
    const result = await verifyAdminPasscode(trimmed);
    setSubmitting(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    onAuthenticated(trimmed);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-auth-title"
      className="fixed inset-0 z-50 bg-[#111111]/35 flex items-center justify-center p-3 sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-[360px] bg-[#FAF9F6] border border-[#E2E2DF] rounded-[2px]">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#E2E2DF]">
          <h2
            id="admin-auth-title"
            className="inline-flex items-center gap-1.5 font-mono text-[12px] uppercase tracking-[0.08em] text-[#111111]"
          >
            <Lock className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>Admin Mode</span>
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close admin sign in"
            className="inline-flex items-center justify-center w-7 h-7 border border-[#E2E2DF] rounded-[2px] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3.5">
          <p className="text-[12px] leading-relaxed text-[#666666]">
            Enter your <span className="font-mono text-[#111111]">ADMIN_PASSCODE</span> to edit piece details, move map pins, or delete entries.
          </p>

          <div>
            <label
              htmlFor="admin-passcode-input"
              className="block font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666] mb-1.5"
            >
              Passcode
            </label>
            <input
              ref={inputRef}
              id="admin-passcode-input"
              type="password"
              autoComplete="current-password"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              disabled={submitting}
              placeholder="••••••••"
              className="w-full px-3 py-2 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[13px] text-[#111111] font-mono"
            />
          </div>

          {error && (
            <p role="alert" className="text-[12px] text-[#B91C1C]">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-3 py-2 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[12px] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-3.5 py-2 border border-[#111111] rounded-[2px] bg-[#111111] text-[12px] text-[#FAF9F6] hover:bg-[#111111]/90 transition-colors cursor-pointer disabled:opacity-50"
            >
              {submitting ? 'Checking...' : 'Unlock'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
