import React from 'react';
import { notFound, redirect } from 'next/navigation';
import Link from 'next/link';
import { RecipientExperience } from '@/components/recipient/RecipientExperience';
import { getVerifiedUserFromCookies } from '@/lib/auth/server-auth';
import { getGiftWithChildCollections } from '@/lib/gifts/fetch-gift';
import { Eye, ArrowLeft } from 'lucide-react';
import { LegacyBlobPhotoRescue } from '@/components/admin/LegacyBlobPhotoRescue';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface PageProps {
  params: {
    slug: string;
  };
}

export default async function GiftPreviewPage({ params }: PageProps) {
  const { slug } = params;

  // 1. Authenticate active user strictly server-side (enforces suspension + developer role verification)
  const verifiedUser = await getVerifiedUserFromCookies();

  // If user is completely unauthenticated or suspended, redirect to login
  if (!verifiedUser) {
    redirect(`/login?redirect=/g/${encodeURIComponent(slug)}/preview`);
  }

  const authenticatedUserId = verifiedUser.id;
  const isDeveloper = verifiedUser.role === 'developer';

  // 2. Fetch gift with all child relational collections (sections, memories, timeline, letters, quiz, etc.)
  const gift = await getGiftWithChildCollections(slug);

  if (!gift) {
    notFound();
  }

  const isDemoCard = gift.is_demo === true || slug === 'demo' || slug === 'demo-gift';
  const isOwner = Boolean(gift.owner_id && gift.owner_id === authenticatedUserId);

  // 3. Strict Server-Side Ownership Enforcement:
  // Only the gift's authenticated owner, an authorized platform developer, or the demo card can access preview
  if (!isOwner && !isDeveloper && !isDemoCard) {
    // Attempting to access another user's draft or gift preview is strictly denied
    notFound();
  }

  const sanitizedGift = { ...gift, password_hash: undefined };

  return (
    <div className="relative min-h-screen">
      {/* Floating Admin Preview Banner */}
      <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 inline-flex items-center gap-3 px-4 py-2 rounded-full bg-stone-900/90 text-white text-xs font-medium shadow-xl border border-white/10 backdrop-blur-md">
        <Eye className="w-3.5 h-3.5 text-amber-400" />
        <span>Creator Preview Mode • Unlocked</span>
        <Link
          href="/admin/gifts"
          className="ml-2 pl-2 border-l border-white/20 hover:text-amber-300 transition-colors flex items-center gap-1"
        >
          <ArrowLeft className="w-3 h-3" />
          <span>Exit</span>
        </Link>
      </div>

      <RecipientExperience gift={sanitizedGift} initialUnlocked={true} isPreview={true} />
      <LegacyBlobPhotoRescue
        giftId={sanitizedGift.id}
        giftSlug={sanitizedGift.slug}
        memories={sanitizedGift.memories}
      />
    </div>
  );
}
