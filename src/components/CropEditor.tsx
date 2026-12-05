import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { compressOgThumbnail } from '../exif';
import type { Spot } from '../types';
import { imageSrc } from '../platform';

/** Crop box in fractions of the source image (0–1 on each axis). */
interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type DragMode = 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';

const FULL: CropRect = { x: 0, y: 0, w: 1, h: 1 };
const MIN_SIZE = 0.08;
const MAX_OUTPUT_EDGE = 1920;

const RATIOS: { label: string; value: number | null }[] = [
  { label: 'Free', value: null },
  { label: '1:1', value: 1 },
  { label: '4:5', value: 4 / 5 },
  { label: '3:4', value: 3 / 4 },
  { label: '3:2', value: 3 / 2 },
];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Largest box of `ratio` (width/height in pixels) that fits the image, centred on `center`. */
function fitRatio(
  ratio: number,
  imageAspect: number,
  center: { x: number; y: number }
): CropRect {
  // In fractions: w / h = ratio / imageAspect
  const rel = ratio / imageAspect;
  let w = 1;
  let h = w / rel;
  if (h > 1) {
    h = 1;
    w = h * rel;
  }
  return {
    w,
    h,
    x: clamp(center.x - w / 2, 0, 1 - w),
    y: clamp(center.y - h / 2, 0, 1 - h),
  };
}

interface CropEditorProps {
  spot: Spot;
  onCancel: () => void;
  onSave: (
    file: File,
    ogFile: File | null
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  onReset?: () => Promise<{ ok: true } | { ok: false; error: string }>;
}

export function CropEditor({ spot, onCancel, onSave, onReset }: CropEditorProps) {
  // Always crop from the untouched original, so crops never compound.
  const sourceUrl = imageSrc(spot.originalImageUrl || spot.imageUrl);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [crop, setCrop] = useState<CropRect>(FULL);
  const [ratio, setRatio] = useState<number | null>(null);
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dragRef = useRef<{
    mode: DragMode;
    startX: number;
    startY: number;
    start: CropRect;
    id: number;
  } | null>(null);

  const imageAspect = natural.width && natural.height ? natural.width / natural.height : 1;

  const measure = useCallback(() => {
    const stage = stageRef.current;
    const img = imgRef.current;
    if (!stage || !img || !img.naturalWidth) return;
    const s = stage.getBoundingClientRect();
    const r = img.getBoundingClientRect();
    setBox({ left: r.left - s.left, top: r.top - s.top, width: r.width, height: r.height });
  }, []);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [measure]);

  const handleSave = useCallback(async () => {
    const img = imgRef.current;
    if (!img || !img.naturalWidth || busy) return;
    setBusy('save');
    setError(null);
    try {
      const sx = Math.round(crop.x * img.naturalWidth);
      const sy = Math.round(crop.y * img.naturalHeight);
      const sw = Math.max(1, Math.round(crop.w * img.naturalWidth));
      const sh = Math.max(1, Math.round(crop.h * img.naturalHeight));
      const scale = Math.min(1, MAX_OUTPUT_EDGE / Math.max(sw, sh));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(sw * scale));
      canvas.height = Math.max(1, Math.round(sh * scale));
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('no canvas');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.88)
      );
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) throw new Error('no blob');
      const file = new File([blob], `${spot.id}.jpg`, { type: 'image/jpeg' });
      const ogFile = await compressOgThumbnail(file);
      const result = await onSave(file, ogFile);
      if (!result.ok) {
        setError(result.error);
        setBusy(null);
      }
    } catch {
      setError('Could not crop this photo.');
      setBusy(null);
    }
  }, [busy, crop, onSave, spot.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCancel();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        handleSave();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onCancel, handleSave]);

  const applyRatio = (value: number | null) => {
    setRatio(value);
    if (value === null) return;
    setCrop((prev) =>
      fitRatio(value, imageAspect, { x: prev.x + prev.w / 2, y: prev.y + prev.h / 2 })
    );
  };

  const startDrag = (mode: DragMode) => (event: React.PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragRef.current = {
      mode,
      startX: event.clientX,
      startY: event.clientY,
      start: crop,
      id: event.pointerId,
    };
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId || !box.width || !box.height) return;
    const dx = (event.clientX - drag.startX) / box.width;
    const dy = (event.clientY - drag.startY) / box.height;
    const s = drag.start;

    if (drag.mode === 'move') {
      setCrop({
        ...s,
        x: clamp(s.x + dx, 0, 1 - s.w),
        y: clamp(s.y + dy, 0, 1 - s.h),
      });
      return;
    }

    const west = drag.mode.includes('w');
    const east = drag.mode.includes('e');
    const north = drag.mode.includes('n');
    const south = drag.mode.includes('s');

    if (ratio !== null && west !== east && north !== south) {
      // Corner with a locked ratio: the opposite corner stays put.
      const ax = west ? s.x + s.w : s.x;
      const ay = north ? s.y + s.h : s.y;
      const rel = ratio / imageAspect;
      const maxW = west ? ax : 1 - ax;
      const maxH = north ? ay : 1 - ay;
      let w = clamp((west ? s.w - dx : s.w + dx), MIN_SIZE, maxW);
      let h = w / rel;
      if (h > maxH) {
        h = maxH;
        w = h * rel;
      }
      if (h < MIN_SIZE) {
        h = MIN_SIZE;
        w = h * rel;
      }
      setCrop({ w, h, x: west ? ax - w : ax, y: north ? ay - h : ay });
      return;
    }

    let { x, y, w, h } = s;
    if (west) {
      const nx = clamp(s.x + dx, 0, s.x + s.w - MIN_SIZE);
      w = s.w + (s.x - nx);
      x = nx;
    }
    if (east) w = clamp(s.w + dx, MIN_SIZE, 1 - s.x);
    if (north) {
      const ny = clamp(s.y + dy, 0, s.y + s.h - MIN_SIZE);
      h = s.h + (s.y - ny);
      y = ny;
    }
    if (south) h = clamp(s.h + dy, MIN_SIZE, 1 - s.y);
    setCrop({ x, y, w, h });
  };

  const endDrag = (event: React.PointerEvent) => {
    if (dragRef.current?.id === event.pointerId) dragRef.current = null;
  };

  const handleReset = async () => {
    if (!onReset || busy) return;
    setBusy('reset');
    setError(null);
    const result = await onReset();
    if (!result.ok) {
      setError(result.error);
      setBusy(null);
    }
  };

  const isFull = crop.x === 0 && crop.y === 0 && crop.w === 1 && crop.h === 1;
  const outW = Math.round(crop.w * natural.width);
  const outH = Math.round(crop.h * natural.height);

  const handles: { mode: DragMode; style: React.CSSProperties; cursor: string }[] = [
    { mode: 'nw', style: { left: 0, top: 0 }, cursor: 'nwse-resize' },
    { mode: 'ne', style: { left: '100%', top: 0 }, cursor: 'nesw-resize' },
    { mode: 'sw', style: { left: 0, top: '100%' }, cursor: 'nesw-resize' },
    { mode: 'se', style: { left: '100%', top: '100%' }, cursor: 'nwse-resize' },
    ...(ratio === null
      ? ([
          { mode: 'n', style: { left: '50%', top: 0 }, cursor: 'ns-resize' },
          { mode: 's', style: { left: '50%', top: '100%' }, cursor: 'ns-resize' },
          { mode: 'w', style: { left: 0, top: '50%' }, cursor: 'ew-resize' },
          { mode: 'e', style: { left: '100%', top: '50%' }, cursor: 'ew-resize' },
        ] as const)
      : []),
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Crop photo"
      className="fixed inset-0 z-[60] bg-[#111111] flex flex-col select-none stillup-fade-in"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[#FAF9F6]/15 shrink-0">
        <div className="min-w-0">
          <p className="text-[15px] font-medium text-[#FAF9F6]">Crop photo</p>
          <p className="text-[12px] text-[#FAF9F6]/60 truncate">
            Drag the corners to frame the art.
            {natural.width ? ` ${outW} × ${outH}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy !== null}
            aria-label="Cancel crop"
            className="inline-flex items-center justify-center w-11 h-11 sm:w-9 sm:h-9 border border-[#FAF9F6]/25 rounded-[2px] text-[#FAF9F6] hover:border-[#FAF9F6] transition-colors cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={busy !== null || !natural.width || isFull}
            className="h-11 sm:h-9 px-4 rounded-[2px] bg-[#FAF9F6] text-[14px] sm:text-[13px] font-medium text-[#111111] hover:bg-[#FAF9F6]/90 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default"
          >
            {busy === 'save' ? 'Saving...' : 'Save crop'}
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        className="relative flex-1 min-h-0 overflow-hidden flex items-center justify-center p-6 sm:p-10 touch-none"
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <img
          ref={imgRef}
          src={sourceUrl}
          alt=""
          draggable={false}
          crossOrigin={sourceUrl.startsWith('http') ? 'anonymous' : undefined}
          onLoad={(event) => {
            const el = event.currentTarget;
            setNatural({ width: el.naturalWidth, height: el.naturalHeight });
            measure();
          }}
          onError={() => setError('Could not load the photo.')}
          className="max-w-full max-h-full object-contain pointer-events-none"
        />

        {box.width > 0 && (
          <div
            className="absolute"
            style={{
              left: box.left + crop.x * box.width,
              top: box.top + crop.y * box.height,
              width: crop.w * box.width,
              height: crop.h * box.height,
              boxShadow: '0 0 0 9999px rgba(17, 17, 17, 0.66)',
              outline: '1px solid #FAF9F6',
              cursor: 'move',
            }}
            onPointerDown={startDrag('move')}
          >
            {/* Rule of thirds */}
            <div className="absolute inset-0 pointer-events-none">
              <div className="absolute left-1/3 top-0 bottom-0 w-px bg-[#FAF9F6]/35" />
              <div className="absolute left-2/3 top-0 bottom-0 w-px bg-[#FAF9F6]/35" />
              <div className="absolute top-1/3 left-0 right-0 h-px bg-[#FAF9F6]/35" />
              <div className="absolute top-2/3 left-0 right-0 h-px bg-[#FAF9F6]/35" />
            </div>
            {handles.map((handle) => (
              <div
                key={handle.mode}
                role="presentation"
                onPointerDown={startDrag(handle.mode)}
                className="absolute w-11 h-11 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center"
                style={{ ...handle.style, cursor: handle.cursor }}
              >
                <span
                  className={`block bg-[#FAF9F6] border border-[#111111] ${
                    handle.mode.length === 2 ? 'w-3.5 h-3.5' : 'w-2.5 h-2.5'
                  }`}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-[#FAF9F6]/15 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Crop shape">
          {RATIOS.map((option) => (
            <button
              key={option.label}
              type="button"
              onClick={() => applyRatio(option.value)}
              aria-pressed={ratio === option.value}
              className={`h-11 sm:h-9 min-w-[44px] px-3 rounded-[2px] border font-mono text-[12px] transition-colors cursor-pointer ${
                ratio === option.value
                  ? 'bg-[#FAF9F6] text-[#111111] border-[#FAF9F6]'
                  : 'text-[#FAF9F6] border-[#FAF9F6]/25 hover:border-[#FAF9F6]'
              }`}
            >
              {option.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setRatio(null);
              setCrop(FULL);
            }}
            disabled={isFull}
            className="h-11 sm:h-9 px-3 rounded-[2px] text-[13px] text-[#FAF9F6]/75 hover:text-[#FAF9F6] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default"
          >
            Whole photo
          </button>
        </div>

        {onReset && spot.originalImageUrl && (
          <button
            type="button"
            onClick={handleReset}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 h-11 sm:h-9 px-3 rounded-[2px] border border-[#FAF9F6]/25 text-[13px] text-[#FAF9F6] hover:border-[#FAF9F6] transition-colors cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
            <span>{busy === 'reset' ? 'Restoring...' : 'Restore original'}</span>
          </button>
        )}

        {error && (
          <p role="alert" className="w-full text-[13px] text-[#F87171]">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
