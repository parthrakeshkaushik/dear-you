'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { ImageOff, RefreshCw } from 'lucide-react';
import { sanitizeAssetUrl } from '@/lib/security/html-escape.mjs';

interface SafeGiftImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  fallbackClassName?: string;
  itemId?: string;
  sectionLabel?: string;
  loading?: 'eager' | 'lazy';
}

/**
 * Resilient photograph renderer for desktop, mobile, incognito, and offline exports.
 * Preserves captions/frames gracefully when a storage asset fails or a legacy
 * browser-only blob: URL cannot be resolved across devices, and lets recipients
 * retry transient mobile network failures.
 */
export function SafeGiftImage({
  src,
  alt,
  className = 'w-full h-full object-cover',
  fallbackClassName = 'w-full h-full min-h-[160px]',
  itemId,
  sectionLabel = 'GiftPhoto',
  loading = 'eager',
}: SafeGiftImageProps) {
  const sanitized = sanitizeAssetUrl(src);
  const [hasError, setHasError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    setHasError(false);
    setRetryCount(0);
  }, [sanitized]);

  const isEphemeralBlob = sanitized.startsWith('blob:');

  const handleError = useCallback(() => {
    setHasError(true);
    if (typeof console !== 'undefined') {
      console.warn(
        `[ImageDeliveryDiagnostic] Failed to load photograph in ${sectionLabel}`,
        {
          itemId: itemId || 'unknown',
          sourceType: isEphemeralBlob ? 'ephemeral-blob-url' : sanitized.startsWith('/api/') ? 'private-gift-storage' : 'external-url',
        }
      );
    }
  }, [sectionLabel, itemId, isEphemeralBlob, sanitized]);

  const handleRetry = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (isEphemeralBlob || !sanitized) return;
      setHasError(false);
      setRetryCount((c) => c + 1);
    },
    [isEphemeralBlob, sanitized]
  );

  if (!sanitized || hasError) {
    return (
      <div
        role="img"
        aria-label={alt || 'Photograph unavailable'}
        className={`${fallbackClassName} flex flex-col items-center justify-center gap-2 px-4 py-6 text-center bg-black/10 dark:bg-white/5 text-[var(--theme-muted)] select-none`}
      >
        <div className="w-10 h-10 rounded-full bg-black/10 dark:bg-white/10 flex items-center justify-center">
          <ImageOff className="w-5 h-5 opacity-75" />
        </div>
        <p className="text-[11px] font-medium text-[var(--theme-text)]/80 leading-snug max-w-[190px]">
          {isEphemeralBlob
            ? 'Photo file needs to be re-uploaded by creator'
            : 'Photograph could not be loaded'}
        </p>
        {!isEphemeralBlob && sanitized && (
          <button
            type="button"
            onClick={handleRetry}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/10 dark:bg-white/10 hover:bg-black/20 text-[10px] font-medium text-[var(--theme-text)] transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Tap to retry</span>
          </button>
        )}
      </div>
    );
  }

  const effectiveSrc =
    retryCount > 0 && !isEphemeralBlob && !sanitized.startsWith('data:')
      ? `${sanitized}${sanitized.includes('?') ? '&' : '?'}r=${retryCount}`
      : sanitized;

  return (
    <img
      src={effectiveSrc}
      alt={alt || 'Memory photograph'}
      className={className}
      loading={loading}
      decoding="async"
      onError={handleError}
    />
  );
}
