import React from 'react';
import { notFound } from 'next/navigation';
import { cookies } from 'next/headers';
import type { Metadata } from 'next';
import { getGiftWithChildCollections } from '@/lib/gifts/fetch-gift';
import { isCreatorSuspended } from '@/lib/gifts/creator-status';
import { evaluateRecipientGiftAccess } from '@/lib/gifts/recipient-access';
import { checkGiftExpiry } from '@/lib/expiry';
import { verifyRecipientToken, getRecipientCookieName } from '@/lib/auth/recipient-session';
import { RecipientExperience } from '@/components/recipient/RecipientExperience';
import { RecipientUnavailableScreen } from '@/components/recipient/RecipientUnavailableScreen';
import { Gift } from '@/types/gift';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface PageProps {
  params: {
    slug: string;
  };
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const gift = await getGiftWithChildCollections(params.slug);
  if (!gift || gift.moderation_status === 'deleted' || gift.deleted_at) {
    return {
      title: 'Dear You — A Special Surprise',
    };
  }

  return {
    title: `${gift.recipient_name} — ${gift.title} | Dear You`,
    description: `A personal digital surprise crafted for ${gift.recipient_name}.`,
    robots: {
      index: false,
      follow: false,
    },
  };
}

export default async function RecipientGiftPage({ params }: PageProps) {
  const { slug } = params;

  // Look up gift in database & mock repository with all child relational collections
  const gift = await getGiftWithChildCollections(slug);

  if (!gift || gift.moderation_status === 'deleted' || gift.deleted_at) {
    notFound();
  }

  // Check creator & explicit gift status (distinguishes draft, archived, paused, suspended, legacy)
  const creatorSuspended = await isCreatorSuspended(gift.owner_id);
  const accessEval = evaluateRecipientGiftAccess(gift, creatorSuspended);

  if (!accessEval.allowed) {
    if (accessEval.httpStatus === 404) {
      notFound();
    }
    return (
      <RecipientUnavailableScreen
        themeId={gift.selected_theme}
        customConfig={gift.theme_config}
        heading={accessEval.heading}
        customMessage={accessEval.message}
      />
    );
  }

  // Server-side expiry & password access verification
  // Never serialize private content or password_hash in RSC props unless unlocked and non-expired
  const expiry = checkGiftExpiry(gift.expiry_enabled, gift.expires_at, gift.expiry_timezone);
  const isDemo = gift.is_demo === true || slug === 'demo' || slug === 'demo-gift';

  let hasAccess = false;
  if (!gift.password_hash) {
    hasAccess = true;
  } else {
    const cookieStore = cookies();
    const token = cookieStore.get(getRecipientCookieName(slug))?.value;
    if (token) {
      const authCheck = await verifyRecipientToken(
        token,
        gift.id,
        gift.password_version || 1,
        slug
      );
      hasAccess = authCheck.valid;
    }
  }

  const safeThemeConfig = gift.theme_config
    ? {
        ...gift.theme_config,
        ...(expiry.isExpired || !hasAccess
          ? {
              music: undefined,
              sections: undefined,
              memories: undefined,
              timeline_entries: undefined,
              quiz_questions: undefined,
              secret_messages: undefined,
              letters: undefined,
              wishes: undefined,
            }
          : {}),
      }
    : undefined;

  const configuredHint = isDemo
    ? 'special'
    : typeof gift.password_hint === 'string' && gift.password_hint.trim().length > 0
    ? gift.password_hint.trim()
    : undefined;

  let clientGift: Gift;
  if (expiry.isExpired) {
    clientGift = {
      id: gift.id,
      owner_id: gift.owner_id,
      slug: gift.slug,
      recipient_name: gift.recipient_name,
      title: gift.title,
      event_type: gift.event_type,
      selected_theme: gift.selected_theme,
      theme_config: safeThemeConfig,
      status: gift.status,
      expiry_enabled: gift.expiry_enabled,
      expires_at: gift.expires_at,
      expiry_timezone: gift.expiry_timezone,
      expiry_heading: gift.expiry_heading,
      expiry_message: gift.expiry_message,
      expiry_page_config: gift.expiry_page_config,
      created_at: gift.created_at,
      updated_at: gift.updated_at,
    };
  } else if (!hasAccess) {
    clientGift = {
      id: gift.id,
      owner_id: gift.owner_id,
      slug: gift.slug,
      recipient_name: gift.recipient_name,
      title: gift.title,
      event_type: gift.event_type,
      selected_theme: gift.selected_theme,
      theme_config: safeThemeConfig,
      status: gift.status,
      is_demo: isDemo,
      password_hint: configuredHint,
      password_page_config: gift.password_page_config,
      expiry_enabled: false,
      expiry_timezone: gift.expiry_timezone || 'Asia/Kolkata',
      music_enabled: false,
      music_source: 'none',
      created_at: gift.created_at,
      updated_at: gift.updated_at,
    };
  } else {
    clientGift = {
      ...gift,
      password_hash: undefined,
      password_hint: configuredHint,
    };
  }

  return (
    <div className="min-h-screen">
      <RecipientExperience gift={clientGift} initialUnlocked={hasAccess && !expiry.isExpired} />
    </div>
  );
}
