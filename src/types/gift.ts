import { CustomThemeConfig, ThemeId } from './theme';

export type EventType =
  | 'Birthday'
  | 'Anniversary'
  | 'Friendship'
  | 'Appreciation'
  | 'Celebration'
  | 'Other';

export type GiftStatus = 'draft' | 'published' | 'archived' | 'expired';

export type ModerationStatus = 'active' | 'paused' | 'unpublished' | 'deleted';

export type SectionType =
  | 'welcome'
  | 'gift_box'
  | 'celebration'
  | 'memory_wall'
  | 'memories'
  | 'timeline'
  | 'quiz'
  | 'scratch_card'
  | 'secret_messages'
  | 'future_wishes'
  | 'letters'
  | 'music'
  | 'closing';

export type FrameStyle =
  | 'polaroid'
  | 'vintage_wood'
  | 'minimal'
  | 'golden_luxury'
  | 'scrapbook'
  | 'pastel'
  | 'theme_custom';

export type FrameSize = 'small' | 'medium' | 'large';

export interface PasswordPageConfig {
  heading_prefix?: string;
  custom_heading?: string;
  subtitle?: string;
  instructions?: string;
  badge_text?: string;
  button_text?: string;
  card_style?: 'glass' | 'clean' | 'lavender' | 'minimal' | 'warm';
  text_align?: 'center' | 'left';
}

export interface ExpiryPageConfig {
  heading?: string;
  message?: string;
  theme_id?: ThemeId;
  show_home_button?: boolean;
  home_button_text?: string;
  show_create_button?: boolean;
  create_button_text?: string;
  card_style?: 'glass' | 'clean' | 'minimal';
}

export interface MemoryItem {
  id: string;
  gift_id?: string;
  image_path: string;
  caption: string;
  memory_date?: string;
  display_order: number;
  frame_style?: FrameStyle;
  frame_size?: FrameSize;
  rotation?: number; // in degrees, e.g. -5 to 5
  position_x?: number; // relative coordinate for manual wall layout
  position_y?: number;
}

export type WallLayoutMode = 'auto' | 'manual' | 'both';

export interface MemoryWallConfig {
  layout_mode: WallLayoutMode;
  wall_spacing?: 'compact' | 'comfortable' | 'spacious';
  enable_hanging_effect?: boolean;
  wall_background?: string;
}

export interface TimelineEntry {
  id: string;
  gift_id?: string;
  title: string;
  description: string;
  image_path?: string;
  event_date: string;
  display_order: number;
}

export interface QuizOption {
  id: string;
  question_id?: string;
  option_text: string;
  is_correct: boolean;
  display_order: number;
}

export interface QuizQuestion {
  id: string;
  gift_id?: string;
  question: string;
  display_order: number;
  options: QuizOption[];
}

export interface GiftLetter {
  id: string;
  gift_id?: string;
  heading: string;
  content: string;
  display_order: number;
}

export interface GiftWish {
  id: string;
  gift_id?: string;
  wish_text: string;
  display_order: number;
}

export interface SecretMessage {
  id: string;
  gift_id?: string;
  title: string;
  content: string;
  reveal_type: 'tap' | 'password';
  display_order: number;
}

export interface GiftSection {
  id: string;
  gift_id?: string;
  section_type: SectionType;
  display_order: number;
  enabled: boolean;
  added?: boolean;
  section_config?: Record<string, any>;
}

export type MusicSource = 'library' | 'upload' | 'none';

export interface GiftMusicConfig {
  music_enabled: boolean;
  music_source: MusicSource;
  library_track_id?: string;
  custom_audio_storage_path?: string;
  custom_audio_filename?: string;
  audio_duration?: number;
  playback_start_time?: number;
  playback_end_time?: number;
  loop_enabled: boolean;
}

export interface Gift {
  id: string;
  owner_id?: string;
  recipient_name: string;
  title: string;
  slug: string;
  event_type: EventType;
  event_date?: string;
  cover_image?: string;
  introduction?: string;
  welcome_heading?: string;
  welcome_message?: string;
  welcome_button_text?: string;
  
  // Theme
  selected_theme: ThemeId;
  theme_config?: CustomThemeConfig;
  
  // Independent Experience Configs
  password_page_config?: PasswordPageConfig;
  expiry_page_config?: ExpiryPageConfig;
  
  // Status
  status: GiftStatus;
  
  // Moderation & Platform Control
  moderation_status?: ModerationStatus;
  moderation_reason?: string;
  moderated_by?: string;
  moderated_at?: string;
  deleted_at?: string | null;
  deleted_by?: string;
  deletion_reason?: string;
  
  // Password & Access
  password_hash?: string;
  password_hint?: string;
  password_version?: number; // Incremented on every password update for immediate session invalidation
  is_demo?: boolean; // Identifies the designated showcase demonstration card
  
  // Expiry configuration
  expiry_enabled: boolean;
  expires_at?: string | null; // ISO UTC string
  expiry_timezone: string; // e.g. "Asia/Kolkata"
  expiry_heading?: string;
  expiry_message?: string;
  
  // Music & Interactive configs
  music_enabled?: boolean;
  music_source?: MusicSource;
  library_track_id?: string;
  custom_audio_storage_path?: string;
  custom_audio_filename?: string;
  audio_duration?: number;
  playback_start_time?: number;
  playback_end_time?: number;
  loop_enabled?: boolean;
  music_url?: string;
  music_title?: string;
  scratch_card_hidden_text?: string;
  gift_box_message?: string;
  closing_message?: string;
  
  // Memory Wall & Gallery configs
  memory_wall_config?: MemoryWallConfig;
  
  // Relational details
  sections?: GiftSection[];
  memories?: MemoryItem[];
  timeline_entries?: TimelineEntry[];
  quiz_questions?: QuizQuestion[];
  letters?: GiftLetter[];
  wishes?: GiftWish[];
  secret_messages?: SecretMessage[];
  
  // Download & Provenance Tracking
  download_count?: number;
  last_downloaded_at?: string;
  republished_at?: string;
  source_gift_id?: string;

  published_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicGiftMeta {
  id: string;
  recipient_name: string;
  title: string;
  slug: string;
  event_type: EventType;
  selected_theme: ThemeId;
  theme_config?: CustomThemeConfig;
  password_page_config?: PasswordPageConfig;
  expiry_page_config?: ExpiryPageConfig;
  status: GiftStatus;
  moderation_status?: ModerationStatus;
  is_unavailable?: boolean;
  unavailable_message?: string;
  password_hint?: string;
  is_demo?: boolean;
  password_version?: number;
  expiry_enabled: boolean;
  expires_at?: string | null;
  expiry_timezone: string;
  is_expired: boolean;
  expiry_heading?: string;
  expiry_message?: string;
}
