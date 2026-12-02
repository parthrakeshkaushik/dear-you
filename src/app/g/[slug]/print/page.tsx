import React from 'react';
import { notFound } from 'next/navigation';
import { cookies } from 'next/headers';
import type { Metadata } from 'next';
import { getGiftWithChildCollections } from '@/lib/gifts/fetch-gift';
import { isCreatorSuspended } from '@/lib/gifts/creator-status';
import { checkGiftExpiry } from '@/lib/expiry';
import { verifyRecipientToken, getRecipientCookieName } from '@/lib/auth/recipient-session';
import { getVerifiedUserFromCookies } from '@/lib/auth/server-auth';
import { PrintKeepsakeView } from '@/components/recipient/PrintKeepsakeView';
import { Lock, ArrowLeft, Clock } from 'lucide-react';
import Link from 'next/link';

interface PrintPageProps {
  params: {
    slug: string;
  };
  searchParams: {
    autoPrint?: string;
    preview?: string;
  };
}

export async function generateMetadata({ params }: PrintPageProps): Promise<Metadata> {
  const gift = await getGiftWithChildCollections(params.slug);
  if (!gift || gift.moderation_status === 'deleted' || gift.deleted_at) {
    return {
      title: 'Printable Keepsake — Dear You',
    };
  }

  return {
    title: `${gift.recipient_name} — Printable Memory Keepsake | Dear You`,
    description: `A permanent printable memory book crafted for ${gift.recipient_name}.`,
    robots: {
      index: false,
      follow: false,
    },
  };
}

export default async function PrintKeepsakePage({ params, searchParams }: PrintPageProps) {
  const { slug } = params;
  const gift = await getGiftWithChildCollections(slug);

  if (!gift || gift.moderation_status === 'deleted' || gift.deleted_at) {
    notFound();
  }

  // Server-side creator preview verification (strictly requires authenticated owner or developer)
  let isAuthorizedPreview = false;
  if (searchParams.preview === 'true') {
    const authUser = await getVerifiedUserFromCookies();
    if (
      authUser &&
      (authUser.role === 'developer' || (gift.owner_id && gift.owner_id === authUser.id))
    ) {
      isAuthorizedPreview = true;
    }
  }

  // Check creator status & moderation (unless authorized preview)
  const creatorSuspended = await isCreatorSuspended(gift.owner_id);
  if (
    !isAuthorizedPreview &&
    (gift.moderation_status === 'paused' ||
      gift.moderation_status === 'unpublished' ||
      gift.status !== 'published' ||
      creatorSuspended)
  ) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-[#FDFBF7] text-center">
        <div className="max-w-md p-8 rounded-2xl bg-white border border-stone-200 shadow-lg">
          <h2 className="font-serif text-xl font-semibold text-stone-900 mb-2">
            Keepsake Currently Unavailable
          </h2>
          <p className="text-xs text-stone-600 mb-4">
            This gift keepsake is temporarily unavailable for viewing or printing.
          </p>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-stone-900 text-white text-xs font-semibold"
          >
            <span>Return to Homepage</span>
          </Link>
        </div>
      </div>
    );
  }

  // Strict Server-Side Expiry Enforcement (unless authorized preview)
  if (!isAuthorizedPreview) {
    const expiry = checkGiftExpiry(gift.expiry_enabled, gift.expires_at, gift.expiry_timezone);
    if (expiry.isExpired) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[#FDFBF7] text-center">
          <div className="max-w-md p-8 rounded-2xl bg-white border border-stone-200 shadow-lg">
            <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-700 flex items-center justify-center mx-auto mb-4 border border-amber-200">
              <Clock className="w-6 h-6" />
            </div>
            <h2 className="font-serif text-xl font-semibold text-stone-900 mb-2">
              Keepsake Has Expired
            </h2>
            <p className="text-xs text-stone-600 mb-4">
              This online gift has reached its expiration date and is no longer available for online printing.
            </p>
            <Link
              href={`/g/${gift.slug}`}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-stone-900 text-white text-xs font-semibold"
            >
              <span>Return to Gift Page</span>
            </Link>
          </div>
        </div>
      );
    }
  }

  // Password Protection Gate Check (deny-by-default unless verified cookie or server-verified owner/developer preview)
  if (gift.password_hash) {
    const cookieStore = cookies();
    const cookieName = getRecipientCookieName(slug);
    const token = cookieStore.get(cookieName)?.value;
    let hasAccess = false;

    if (token) {
      const authCheck = await verifyRecipientToken(
        token,
        gift.id,
        gift.password_version || 1,
        slug
      );
      hasAccess = authCheck.valid;
    }

    if (!hasAccess && !isAuthorizedPreview) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[#FDFBF7] text-center">
          <div className="max-w-md w-full p-8 rounded-3xl bg-white border border-stone-200 shadow-xl">
            <div className="w-12 h-12 rounded-2xl bg-purple-50 text-purple-700 flex items-center justify-center mx-auto mb-4 border border-purple-200">
              <Lock className="w-6 h-6" />
            </div>
            <h2 className="font-serif text-2xl font-bold text-stone-900 mb-2">
              Password Verification Required
            </h2>
            <p className="text-xs text-stone-600 leading-relaxed mb-6 font-light">
              This keepsake is password protected. Please unlock your gift first on the main page before accessing the printable edition.
            </p>
            <div className="flex flex-col gap-2.5">
              <Link
                href={`/g/${gift.slug}`}
                className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#1A1625] text-white text-xs font-semibold hover:bg-black transition-all shadow-md"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Go to Gift to Enter Password</span>
              </Link>
            </div>
          </div>
        </div>
      );
    }
  }

  const sanitizedGift = { ...gift, password_hash: undefined };

  return (
    <PrintKeepsakeView
      gift={sanitizedGift}
      autoPrint={searchParams.autoPrint === 'true'}
    />
  );
}
