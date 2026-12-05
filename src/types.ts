export type FilterRange = '24H' | '7D' | '30D' | 'ALL';

export const FILTER_RANGES: readonly FilterRange[] = [
  '24H',
  '7D',
  '30D',
  'ALL',
] as const;

export interface Spot {
  id: string;
  imageUrl: string;
  latitude: number;
  longitude: number;
  title: string | null;
  artist: string | null;
  artistInstagram?: string | null;
  notes: string | null;
  neighborhood: string | null;
  takenAt: string | null;
  createdAt: string;
  lastVerifiedAt?: string | null;
  stillThereCount?: number;
  goneCount?: number;
  lastGoneAt?: string | null;
  /** Artist credit confirmed by the automatic lookup or by an admin. */
  artistVerified?: boolean;
  /** Page the credit rests on, when there is one. */
  artistSourceUrl?: string | null;
  /** When the automatic artist lookup last ran for this piece. */
  artistLookupAt?: string | null;
  /** Set once an admin crops the photo: the untouched original, for re-cropping or reset. */
  originalImageUrl?: string | null;
  /** Uploaded but not yet approved by an admin. Hidden from the public map. */
  pending?: boolean;
}

export function isFilterRange(value: string | null): value is FilterRange {
  return (
    value === '24H' || value === '7D' || value === '30D' || value === 'ALL'
  );
}
