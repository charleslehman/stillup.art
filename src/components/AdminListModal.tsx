import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, MapPin, Pencil, Search, Trash2, X } from 'lucide-react';
import { formatRelativeTime, spotThumbnailUrl } from '../format';
import type { Spot } from '../types';

interface AdminListModalProps {
  isOpen: boolean;
  spots: Spot[];
  onClose: () => void;
  onSelectSpot: (spotId: string) => void;
  onMoveSpot: (spot: Spot) => void;
  onDeleteSpot: (spotId: string) => Promise<void>;
  onApproveSpot?: (spotId: string) => Promise<void>;
}

type AdminFilter = 'PENDING' | 'ALL' | 'UNTITLED' | 'GONE';

export function AdminListModal({
  isOpen,
  spots,
  onClose,
  onSelectSpot,
  onMoveSpot,
  onDeleteSpot,
  onApproveSpot,
}: AdminListModalProps) {
  const pendingCount = spots.filter((spot) => spot.pending).length;
  const hasPendingRef = useRef(false);
  hasPendingRef.current = pendingCount > 0;
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AdminFilter>('ALL');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setConfirmDeleteId(null);
    // Open on the review queue when something is waiting.
    if (hasPendingRef.current) setFilter('PENDING');

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return spots.filter((spot) => {
      if (filter === 'PENDING' && !spot.pending) return false;
      if (filter === 'UNTITLED' && spot.title) return false;
      if (filter === 'GONE') {
        const goneMs = spot.lastGoneAt ? Date.parse(spot.lastGoneAt) : 0;
        const verifiedMs = Date.parse(spot.lastVerifiedAt || spot.createdAt);
        const isGone =
          (spot.goneCount ?? 0) > 0 &&
          !Number.isNaN(goneMs) &&
          goneMs > (Number.isNaN(verifiedMs) ? 0 : verifiedMs);
        if (!isGone) return false;
      }
      if (!q) return true;
      const haystack = [
        spot.id,
        spot.title,
        spot.artist,
        spot.artistInstagram ? `@${spot.artistInstagram}` : null,
        spot.neighborhood,
        spot.notes,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [spots, query, filter]);

  if (!isOpen) return null;

  const handleConfirmDelete = async (spotId: string) => {
    setDeletingId(spotId);
    try {
      await onDeleteSpot(spotId);
      setConfirmDeleteId(null);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-list-title"
      className="fixed inset-0 z-50 bg-[#111111]/35 flex items-center justify-center p-3 sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-[640px] max-h-[85dvh] bg-[#FAF9F6] border border-[#E2E2DF] rounded-[2px] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#E2E2DF] shrink-0">
          <div className="flex items-center gap-2">
            <h2
              id="admin-list-title"
              className="font-mono text-[12px] uppercase tracking-[0.08em] text-[#111111]"
            >
              Manage Pieces
            </h2>
            <span className="font-mono text-[12px] text-[#666666] tabular-nums">
              ({filtered.length}/{spots.length})
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close piece manager"
            className="inline-flex items-center justify-center w-7 h-7 border border-[#E2E2DF] rounded-[2px] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Search & Quick Filters */}
        <div className="px-4 py-2.5 border-b border-[#E2E2DF] flex flex-wrap items-center gap-2 shrink-0">
          <div className="relative flex-1 min-w-[180px]">
            <Search
              className="w-3.5 h-3.5 text-[#666666] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              strokeWidth={1.5}
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by title, artist, slug, neighborhood..."
              className="w-full pl-8 pr-3 py-1.5 bg-[#FAF9F6] border border-[#E2E2DF] focus:border-[#111111] focus:outline-none rounded-[2px] text-[12px] text-[#111111]"
            />
          </div>

          <div className="inline-flex border border-[#E2E2DF] rounded-[2px] divide-x divide-[#E2E2DF] font-mono text-[12px] uppercase tracking-[0.06em]">
            {(['PENDING', 'ALL', 'UNTITLED', 'GONE'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`px-2.5 py-1.5 transition-colors cursor-pointer ${
                  filter === tab
                    ? 'bg-[#111111] text-[#FAF9F6]'
                    : 'bg-[#FAF9F6] text-[#666666] hover:text-[#111111]'
                }`}
              >
                {tab === 'PENDING' ? `Review (${pendingCount})` : tab}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Piece Rows */}
        <div className="overflow-y-auto flex-1 divide-y divide-[#E2E2DF]">
          {filtered.length === 0 ? (
            <div className="p-8 text-center font-mono text-[12px] uppercase tracking-[0.06em] text-[#666666]">
              {filter === 'PENDING' ? 'Nothing waiting for review' : 'No matching pieces'}
            </div>
          ) : (
            filtered.map((spot) => {
              const goneMs = spot.lastGoneAt ? Date.parse(spot.lastGoneAt) : 0;
              const verifiedMs = Date.parse(
                spot.lastVerifiedAt || spot.createdAt
              );
              const isReportedGone =
                (spot.goneCount ?? 0) > 0 &&
                !Number.isNaN(goneMs) &&
                goneMs > (Number.isNaN(verifiedMs) ? 0 : verifiedMs);
              const isConfirming = confirmDeleteId === spot.id;
              const isDeleting = deletingId === spot.id;

              return (
                <div
                  key={spot.id}
                  className="px-4 py-2.5 flex items-center gap-3 hover:bg-[#F1F0EC]/60 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSpot(spot.id);
                      onClose();
                    }}
                    className="w-12 h-12 shrink-0 border border-[#E2E2DF] bg-[#F1F0EC] overflow-hidden rounded-[2px] cursor-pointer"
                    aria-label={`Inspect ${spot.title || spot.id}`}
                  >
                    <img
                      src={spotThumbnailUrl(spot, 96)}
                      alt={spot.title || 'Piece thumbnail'}
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />
                  </button>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectSpot(spot.id);
                          onClose();
                        }}
                        className="text-[13px] font-medium text-[#111111] hover:underline truncate text-left cursor-pointer"
                      >
                        {spot.title || 'Untitled Piece'}
                      </button>
                      {spot.pending && (
                        <span className="font-mono text-[12px] uppercase tracking-[0.06em] text-[#111111] border border-dashed border-[#111111] px-1 rounded-[2px] shrink-0">
                          In review
                        </span>
                      )}
                      {isReportedGone && (
                        <span className="font-mono text-[9px] uppercase tracking-[0.06em] text-[#B91C1C] shrink-0">
                          GONE
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 font-mono text-[12px] text-[#666666] truncate">
                      <span>/{spot.id}</span>
                      {spot.artist && (
                        <>
                          <span>·</span>
                          <span className="truncate">{spot.artist}</span>
                        </>
                      )}
                      {spot.artistInstagram && (
                        <>
                          <span>·</span>
                          <span className="truncate">
                            @{spot.artistInstagram}
                          </span>
                        </>
                      )}
                      {spot.neighborhood && (
                        <>
                          <span>·</span>
                          <span className="truncate">{spot.neighborhood}</span>
                        </>
                      )}
                      <span>·</span>
                      <span className="shrink-0">
                        {formatRelativeTime(spot.createdAt)}
                      </span>
                    </div>
                  </div>

                  {isConfirming ? (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => handleConfirmDelete(spot.id)}
                        className="px-2 py-1 border border-[#B91C1C] bg-[#B91C1C] text-[#FAF9F6] rounded-[2px] font-mono text-[12px] uppercase tracking-[0.05em] cursor-pointer disabled:opacity-50"
                      >
                        {isDeleting ? '...' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        disabled={isDeleting}
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2 py-1 border border-[#E2E2DF] bg-[#FAF9F6] text-[#666666] hover:text-[#111111] rounded-[2px] font-mono text-[12px] uppercase tracking-[0.05em] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 shrink-0">
                      {spot.pending && onApproveSpot && (
                        <button
                          type="button"
                          disabled={approvingId === spot.id}
                          onClick={async () => {
                            setApprovingId(spot.id);
                            await onApproveSpot(spot.id);
                            setApprovingId(null);
                          }}
                          title="Approve: put it on the map"
                          className="inline-flex items-center gap-1 h-7 px-2 border border-[#111111] rounded-[2px] bg-[#111111] text-[#FAF9F6] font-mono text-[12px] uppercase tracking-[0.05em] hover:bg-[#111111]/90 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                          <span>{approvingId === spot.id ? '...' : 'Approve'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onSelectSpot(spot.id);
                          onClose();
                        }}
                        title="Inspect & Edit"
                        aria-label={`Edit ${spot.title || spot.id}`}
                        className="inline-flex items-center justify-center w-7 h-7 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onMoveSpot(spot);
                        }}
                        title="Move pin on map"
                        aria-label={`Move ${spot.title || spot.id} on map`}
                        className="inline-flex items-center justify-center w-7 h-7 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
                      >
                        <MapPin className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(spot.id)}
                        title="Delete piece"
                        aria-label={`Delete ${spot.title || spot.id}`}
                        className="inline-flex items-center justify-center w-7 h-7 border border-[#E2E2DF] rounded-[2px] bg-[#FAF9F6] text-[#666666] hover:text-[#B91C1C] hover:border-[#B91C1C] transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
