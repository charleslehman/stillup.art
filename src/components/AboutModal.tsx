import { useEffect } from 'react';
import { X } from 'lucide-react';

interface AboutModalProps {
  isOpen: boolean;
  onClose: () => void;
  isAdmin?: boolean;
  onOpenAdmin?: () => void;
}

export function AboutModal({
  isOpen,
  onClose,
  isAdmin = false,
  onOpenAdmin,
}: AboutModalProps) {
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="about-modal-title"
      className="fixed inset-0 z-40 bg-[#111111]/30 flex items-center justify-center p-3 sm:p-4 stillup-fade-in"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-[380px] bg-[#FAF9F6] border border-[#E2E2DF] rounded-[2px] stillup-rise-in">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#E2E2DF]">
          <h2
            id="about-modal-title"
            className="font-mono text-[12px] uppercase tracking-[0.08em] text-[#111111]"
          >
            About Still Up
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close about dialog"
            className="inline-flex items-center justify-center w-11 h-11 sm:w-8 sm:h-8 border border-[#E2E2DF] rounded-[2px] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="p-4 space-y-3 text-[13px] leading-relaxed text-[#111111]/90">
          <p>
            A live map of street art, murals, and paste-ups logged by people
            walking past them.
          </p>
          <p>
            Tap a photo on the map to see the piece, share it, or say whether
            it&apos;s still up.
          </p>
          <p>
            Found one? Tap{' '}
            <span className="font-medium text-[#111111]">Log piece</span>, take
            a photo, and it&apos;s pinned where you&apos;re standing.
          </p>
        </div>

        <div className="px-4 py-2.5 border-t border-[#E2E2DF] flex items-center justify-between font-mono text-[12px] tracking-[0.04em] text-[#666666]">
          <div className="flex items-center gap-2">
            <span>STILLUP.ART</span>
            {onOpenAdmin && (
              <>
                <span className="text-[#E2E2DF]">·</span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAdmin();
                  }}
                  className="hover:text-[#111111] hover:underline transition-colors cursor-pointer uppercase"
                >
                  {isAdmin ? 'Admin active' : 'Admin'}
                </button>
              </>
            )}
          </div>
          <a
            href="https://charleslehman.com"
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-[#111111] hover:underline transition-colors"
          >
            by charleslehman.com
          </a>
        </div>
      </div>
    </div>
  );
}
