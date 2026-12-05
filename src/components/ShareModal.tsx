import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Download, Instagram, Link2, Share2, X } from 'lucide-react';
import { trackEvent } from '../analytics';
import { renderInstagramStoryBlob, type StoryTheme } from '../storyCard';
import type { Spot } from '../types';
import { shareOrigin } from '../platform';

interface ShareModalProps {
  spot: Spot | null;
  isOpen: boolean;
  onClose: () => void;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const input = document.createElement('input');
    input.value = text;
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    document.body.removeChild(input);
    return true;
  } catch {
    return false;
  }
}

export function ShareModal({ spot, isOpen, onClose }: ShareModalProps) {
  const [theme, setTheme] = useState<StoryTheme>('paper');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [storyBlob, setStoryBlob] = useState<Blob | null>(null);
  const [rendering, setRendering] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [handleCopied, setHandleCopied] = useState(false);
  const [storyStatus, setStoryStatus] = useState<string | null>(null);

  const shareUrl = spot
    ? `${shareOrigin()}/${encodeURIComponent(spot.id)}`
    : '';

  const generatePreview = useCallback(
    async (targetSpot: Spot, targetTheme: StoryTheme) => {
      setRendering(true);
      setRenderError(null);
      try {
        const result = await renderInstagramStoryBlob(targetSpot, targetTheme);
        setPreviewUrl(result.dataUrl);
        setStoryBlob(result.blob);
      } catch {
        setRenderError('Could not render Story card for this photo.');
        setPreviewUrl(null);
        setStoryBlob(null);
      } finally {
        setRendering(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!isOpen || !spot) return;
    setLinkCopied(false);
    setHandleCopied(false);
    setStoryStatus(null);
    generatePreview(spot, theme);
  }, [isOpen, spot, theme, generatePreview]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !spot) return null;

  const shareTitle = spot.title
    ? spot.artist
      ? `${spot.title} — ${spot.artist}`
      : spot.title
    : spot.neighborhood
      ? `Still Up in ${spot.neighborhood}`
      : 'Still Up';

  const canNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const canShareStoryFile = (() => {
    if (!canNativeShare || typeof navigator.canShare !== 'function' || !storyBlob) {
      return false;
    }
    try {
      const testFile = new File([storyBlob], `stillup-${spot.id}-story.jpg`, {
        type: 'image/jpeg',
      });
      return navigator.canShare({ files: [testFile] });
    } catch {
      return false;
    }
  })();

  const handleCopyLink = async () => {
    const ok = await copyTextToClipboard(shareUrl);
    if (ok) {
      setLinkCopied(true);
      trackEvent('stillup-share', {
        id: spot.id,
        title: spot.title || 'Untitled',
        method: 'copy-link',
        surface: 'share-modal',
      });
      window.setTimeout(() => setLinkCopied(false), 2200);
    }
  };

  const handleNativeShareLink = async () => {
    if (!canNativeShare) {
      await handleCopyLink();
      return;
    }
    try {
      await navigator.share({
        title: shareTitle,
        text: spot.neighborhood
          ? `${shareTitle} (${spot.neighborhood})`
          : shareTitle,
        url: shareUrl,
      });
      trackEvent('stillup-share', {
        id: spot.id,
        title: spot.title || 'Untitled',
        method: 'native-link',
        surface: 'share-modal',
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      await handleCopyLink();
    }
  };

  const triggerDownload = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stillup-${spot.id}-story.jpg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleShareInstagramStory = async () => {
    if (!storyBlob) return;

    // Copy the piece link automatically so the user can paste it into Instagram's Link Sticker
    const copied = await copyTextToClipboard(shareUrl);

    const storyFile = new File([storyBlob], `stillup-${spot.id}-story.jpg`, {
      type: 'image/jpeg',
    });

    if (canShareStoryFile) {
      try {
        await navigator.share({
          files: [storyFile],
          title: shareTitle,
        });
        trackEvent('stillup-share', {
          id: spot.id,
          title: spot.title || 'Untitled',
          method: 'instagram-story-native',
          theme,
        });
        setStoryStatus(
          copied
            ? 'Link copied — paste it into Instagram’s Link sticker.'
            : 'Story card shared.'
        );
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }

    // Fallback (desktop or browsers without file sharing): download high-res Story JPEG + copy link
    triggerDownload(storyBlob);
    trackEvent('stillup-share', {
      id: spot.id,
      title: spot.title || 'Untitled',
      method: 'instagram-story-download',
      theme,
    });
    setStoryStatus(
      copied
        ? 'Story saved & link copied — upload to Instagram Story and paste into a Link sticker.'
        : 'Story image saved — upload to Instagram Story.'
    );
  };

  const handleSaveStoryOnly = async () => {
    if (!storyBlob) return;
    const copied = await copyTextToClipboard(shareUrl);
    triggerDownload(storyBlob);
    trackEvent('stillup-share', {
      id: spot.id,
      title: spot.title || 'Untitled',
      method: 'instagram-story-download',
      theme,
    });
    setStoryStatus(
      copied
        ? 'Saved 1080×1920 Story JPEG & copied link for your IG Link sticker.'
        : 'Saved 1080×1920 Story JPEG.'
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-modal-title"
      className="fixed inset-0 z-[60] bg-[#111111]/40 flex items-center justify-center p-3 sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-[420px] max-h-[92dvh] overflow-y-auto bg-[#FAF9F6] border border-[#E2E2DF] rounded-[2px]">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#E2E2DF]">
          <h2
            id="share-modal-title"
            className="font-mono text-[11px] uppercase tracking-[0.08em] text-[#111111]"
          >
            Share Piece
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share dialog"
            className="inline-flex items-center justify-center w-7 h-7 border border-[#E2E2DF] rounded-[2px] text-[#666666] hover:text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Direct Link Strip */}
        <div className="p-4 border-b border-[#E2E2DF] space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#666666]">
              Direct link
            </span>
            {canNativeShare && (
              <button
                type="button"
                onClick={handleNativeShareLink}
                className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.06em] text-[#666666] hover:text-[#111111] cursor-pointer"
              >
                <Share2 className="w-3 h-3" strokeWidth={1.5} />
                <span>Share link</span>
              </button>
            )}
          </div>

          <div className="flex items-stretch gap-1.5">
            <div className="flex-1 min-w-0 px-2.5 py-2 border border-[#E2E2DF] bg-[#F1F0EC]/60 rounded-[2px] flex items-center gap-1.5">
              <Link2
                className="w-3.5 h-3.5 text-[#666666] shrink-0"
                strokeWidth={1.5}
              />
              <span className="font-mono text-[11px] text-[#111111] truncate">
                stillup.art/{spot.id}
              </span>
            </div>
            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] font-mono text-[11px] uppercase tracking-[0.04em] text-[#111111] transition-colors cursor-pointer shrink-0"
            >
              {linkCopied ? (
                <>
                  <Check className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Instagram Story Card Preview & Actions */}
        <div className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-[#666666]">
              <Instagram className="w-3.5 h-3.5 text-[#111111]" strokeWidth={1.5} />
              <span>Instagram Story · 9:16</span>
            </span>

            <div className="inline-flex border border-[#E2E2DF] rounded-[2px] divide-x divide-[#E2E2DF] font-mono text-[10px] uppercase tracking-[0.06em]">
              <button
                type="button"
                onClick={() => setTheme('paper')}
                className={`px-2 py-1 transition-colors cursor-pointer ${
                  theme === 'paper'
                    ? 'bg-[#111111] text-[#FAF9F6]'
                    : 'bg-[#FAF9F6] text-[#666666] hover:text-[#111111]'
                }`}
              >
                Paper
              </button>
              <button
                type="button"
                onClick={() => setTheme('dark')}
                className={`px-2 py-1 transition-colors cursor-pointer ${
                  theme === 'dark'
                    ? 'bg-[#111111] text-[#FAF9F6]'
                    : 'bg-[#FAF9F6] text-[#666666] hover:text-[#111111]'
                }`}
              >
                Dark
              </button>
            </div>
          </div>

          {/* 9:16 Story Preview */}
          <div className="flex justify-center bg-[#F1F0EC] border border-[#E2E2DF] rounded-[2px] p-3">
            <div className="w-[180px] sm:w-[196px] aspect-[9/16] bg-[#FAF9F6] border border-[#E2E2DF] flex items-center justify-center overflow-hidden">
              {rendering ? (
                <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[#666666]">
                  Rendering...
                </span>
              ) : previewUrl ? (
                <img
                  src={previewUrl}
                  alt={`Instagram Story card for ${shareTitle}`}
                  className="w-full h-full object-contain block"
                />
              ) : (
                <span className="px-3 text-center text-[11px] text-[#B91C1C]">
                  {renderError || 'Preview unavailable'}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={rendering || !storyBlob}
              onClick={handleShareInstagramStory}
              className="flex-1 inline-flex items-center justify-center gap-2 px-3.5 py-2.5 border border-[#111111] rounded-[2px] bg-[#111111] text-[12px] text-[#FAF9F6] hover:bg-[#111111]/90 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Instagram className="w-3.5 h-3.5" strokeWidth={1.5} />
              <span>
                {canShareStoryFile ? 'Share to Instagram Story' : 'Download Story Card'}
              </span>
            </button>

            {canShareStoryFile && (
              <button
                type="button"
                disabled={rendering || !storyBlob}
                onClick={handleSaveStoryOnly}
                title="Save 1080×1920 image"
                aria-label="Save 1080×1920 image"
                className="inline-flex items-center justify-center px-3 py-2.5 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] text-[#111111] transition-colors cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            )}
          </div>

          {spot.artistInstagram && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 border border-[#E2E2DF] bg-[#F1F0EC]/60 rounded-[2px]">
              <span className="font-mono text-[11px] text-[#666666] truncate">
                Tag artist:{' '}
                <span className="text-[#111111]">@{spot.artistInstagram}</span>
              </span>
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyTextToClipboard(
                    `@${spot.artistInstagram}`
                  );
                  if (ok) {
                    setHandleCopied(true);
                    window.setTimeout(() => setHandleCopied(false), 2000);
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-1 border border-[#E2E2DF] hover:border-[#111111] rounded-[2px] bg-[#FAF9F6] font-mono text-[10px] uppercase tracking-[0.04em] text-[#111111] cursor-pointer shrink-0"
              >
                {handleCopied ? (
                  <>
                    <Check className="w-3 h-3" strokeWidth={1.5} />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" strokeWidth={1.5} />
                    <span>Copy @</span>
                  </>
                )}
              </button>
            </div>
          )}

          {storyStatus ? (
            <p className="text-[11px] leading-relaxed text-[#111111]">
              {storyStatus}
            </p>
          ) : (
            <p className="text-[11px] leading-relaxed text-[#666666]">
              Copies <span className="font-mono text-[#111111]">stillup.art/{spot.id}</span> automatically — add a <span className="text-[#111111]">Link sticker</span> in Instagram Stories and paste to link straight back to this piece.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
