import type { Gift } from '@/types/gift';

export type RecipientAccessReason =
  | 'active'
  | 'missing'
  | 'deleted'
  | 'creator_suspended'
  | 'moderator_paused'
  | 'moderator_unpublished'
  | 'draft'
  | 'archived'
  | 'unpublished';

export interface RecipientAccessEvaluation {
  allowed: boolean;
  httpStatus: 200 | 404 | 423;
  reason: RecipientAccessReason;
  heading: string;
  message: string;
}

export type GiftAccessInput = Pick<
  Partial<Gift>,
  'status' | 'moderation_status' | 'deleted_at' | 'published_at'
>;

/**
 * Evaluates whether a gift record is eligible for public/recipient delivery
 * and distinguishes clearly between missing, deleted, creator-suspended,
 * moderator-paused/unpublished, draft, archived, and legacy published states.
 *
 * Null or omitted moderation_status on a published gift is safely treated as active
 * so legacy records do not accidentally render as moderation-paused.
 */
export function evaluateRecipientGiftAccess(
  gift: GiftAccessInput | null | undefined,
  creatorSuspended: boolean = false
): RecipientAccessEvaluation {
  if (!gift) {
    return {
      allowed: false,
      httpStatus: 404,
      reason: 'missing',
      heading: 'Gift not found',
      message: 'We could not find a gift at this link. Please check the URL shared with you.',
    };
  }

  if (gift.moderation_status === 'deleted' || Boolean(gift.deleted_at)) {
    return {
      allowed: false,
      httpStatus: 404,
      reason: 'deleted',
      heading: 'Gift not found',
      message: 'This gift link is no longer available.',
    };
  }

  if (creatorSuspended) {
    return {
      allowed: false,
      httpStatus: 423,
      reason: 'creator_suspended',
      heading: 'This gift is currently unavailable',
      message:
        'Access to this experience has been temporarily suspended by platform moderation. Please contact the person who shared this link with you.',
    };
  }

  if (gift.moderation_status === 'unpublished') {
    return {
      allowed: false,
      httpStatus: 423,
      reason: 'moderator_unpublished',
      heading: 'This gift is currently unavailable',
      message:
        'Platform moderation has temporarily removed public access to this gift.',
    };
  }

  if (gift.moderation_status === 'paused') {
    return {
      allowed: false,
      httpStatus: 423,
      reason: 'moderator_paused',
      heading: 'This gift is temporarily paused',
      message:
        'The creator or platform has temporarily paused access to this experience. Please reach out to the person who shared this link with you.',
    };
  }

  // Legacy safeguard: if status was omitted/null on an older row that has published_at set,
  // treat it as published; if neither status nor published_at is set, fail closed as draft.
  const effectiveStatus =
    gift.status ?? (gift.published_at ? 'published' : 'draft');

  if (effectiveStatus === 'draft') {
    return {
      allowed: false,
      httpStatus: 423,
      reason: 'draft',
      heading: 'This gift is not published yet',
      message:
        'The creator is still putting the finishing touches on this keepsake. Please check back once they share the published link.',
    };
  }

  if (effectiveStatus === 'archived') {
    return {
      allowed: false,
      httpStatus: 423,
      reason: 'archived',
      heading: 'This gift has been archived',
      message:
        'The creator has archived this gift so it is currently closed for viewing. Please reach out to the creator if you need it reopened.',
    };
  }

  if (effectiveStatus !== 'published') {
    return {
      allowed: false,
      httpStatus: 423,
      reason: 'unpublished',
      heading: 'This gift is currently unavailable',
      message:
        'This gift is not currently published for public viewing. Please reach out to the person who shared this link with you.',
    };
  }

  return {
    allowed: true,
    httpStatus: 200,
    reason: 'active',
    heading: '',
    message: '',
  };
}
