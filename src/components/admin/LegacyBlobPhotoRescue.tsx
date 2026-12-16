'use client';

import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, CloudUpload } from 'lucide-react';
import type { MemoryItem } from '@/types/gift';

interface LegacyBlobPhotoRescueProps {
  giftId?: string | null;
  giftSlug?: string | null;
  memories?: MemoryItem[];
  onRepairedMemories?: (updated: MemoryItem[]) => void;
}

/**
 * Runs only in authenticated creator contexts (Direct Preview / Gift Builder).
 * If legacy memory entries still hold browser-memory `blob:` URLs that are still readable
 * in this browser session, silently uploads their bytes to private Supabase Storage
 * and swaps ONLY those references cleanly so recipients on mobile & other browsers see them.
 */
export function LegacyBlobPhotoRescue({
  giftId,
  giftSlug,
  memories = [],
  onRepairedMemories,
}: LegacyBlobPhotoRescueProps) {
  const attemptedRef = useRef(false);
  const [bannerText, setBannerText] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (attemptedRef.current || !giftId || !giftSlug) return;
    const blobItems = memories.filter(
      (m) => typeof m?.image_path === 'string' && m.image_path.startsWith('blob:')
    );
    if (blobItems.length === 0) return;

    attemptedRef.current = true;

    (async () => {
      const replacements: Array<{
        memoryId: string;
        oldBlobUrl: string;
        storagePath: string;
      }> = [];

      for (let i = 0; i < blobItems.length; i++) {
        const mem = blobItems[i];
        try {
          const blobRes = await fetch(mem.image_path);
          if (!blobRes.ok) continue;
          const blob = await blobRes.blob();
          if (!blob || blob.size === 0 || !blob.type.startsWith('image/')) continue;

          setBannerText(
            `Syncing legacy photo ${i + 1} of ${blobItems.length} to cloud storage so recipients can view it...`
          );

          const ext =
            blob.type === 'image/png'
              ? 'png'
              : blob.type === 'image/webp'
              ? 'webp'
              : blob.type === 'image/gif'
              ? 'gif'
              : 'jpg';
          const file = new File([blob], `memory-${mem.id || i}.${ext}`, { type: blob.type });

          const form = new FormData();
          form.append('file', file);
          form.append('giftId', giftId);

          const upRes = await fetch('/api/gifts/photo/upload', {
            method: 'POST',
            body: form,
          });
          if (!upRes.ok) continue;
          const upJson = await upRes.json();
          if (upJson?.storage_path) {
            replacements.push({
              memoryId: mem.id,
              oldBlobUrl: mem.image_path,
              storagePath: upJson.storage_path,
            });
          }
        } catch {
          // Ephemeral blob is unreadable in this browser profile — leave untouched
        }
      }

      if (replacements.length === 0) {
        setBannerText(null);
        return;
      }

      try {
        const saveRes = await fetch(
          `/api/gifts/${encodeURIComponent(giftSlug)}/rescue-photos`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ replacements }),
          }
        );
        if (saveRes.ok) {
          const saveJson = await saveRes.json();
          if (saveJson?.repairedCount > 0) {
            if (onRepairedMemories && Array.isArray(saveJson.memories)) {
              onRepairedMemories(saveJson.memories);
            }
            setDone(true);
            setBannerText(
              `Saved ${saveJson.repairedCount} photograph(s) permanently to cloud storage — mobile & published recipient links can now load them!`
            );
            setTimeout(() => setBannerText(null), 6000);
            return;
          }
        }
      } catch {}

      setBannerText(null);
    })();
  }, [giftId, giftSlug, memories, onRepairedMemories]);

  if (!bannerText) return null;

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 max-w-md w-[92vw] px-4 py-3 rounded-2xl bg-stone-900/95 text-white border border-white/15 shadow-2xl backdrop-blur-md text-xs flex items-center gap-2.5">
      {done ? (
        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
      ) : (
        <CloudUpload className="w-4 h-4 text-amber-300 shrink-0 animate-pulse" />
      )}
      <span className="leading-snug">{bannerText}</span>
    </div>
  );
}
