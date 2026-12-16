-- ==============================================================================
-- DEAR YOU — MIGRATION: EXPLICIT FEATURE SECTIONS CONFIGURATION BACKFILL
-- ==============================================================================
-- Safely ensures legacy gift records lacking `theme_config->'sections'` receive
-- deterministic explicit section objects based on their existing saved content,
-- without overwriting gifts that already have explicit `sections` configured.

UPDATE public.gifts g
SET theme_config = jsonb_set(
  COALESCE(g.theme_config, '{}'::jsonb),
  '{sections}',
  jsonb_build_array(
    jsonb_build_object('id', '1', 'section_type', 'gift_box', 'display_order', 1, 'enabled', true, 'added', true),
    jsonb_build_object('id', '2', 'section_type', 'celebration', 'display_order', 2, 'enabled', true, 'added', true),
    jsonb_build_object('id', '3', 'section_type', 'memory_wall', 'display_order', 3, 'enabled', (jsonb_array_length(COALESCE(g.theme_config->'memories', '[]'::jsonb)) > 0), 'added', (jsonb_array_length(COALESCE(g.theme_config->'memories', '[]'::jsonb)) > 0)),
    jsonb_build_object('id', '4', 'section_type', 'memories', 'display_order', 4, 'enabled', (jsonb_array_length(COALESCE(g.theme_config->'memories', '[]'::jsonb)) > 0), 'added', (jsonb_array_length(COALESCE(g.theme_config->'memories', '[]'::jsonb)) > 0)),
    jsonb_build_object('id', '5', 'section_type', 'timeline', 'display_order', 5, 'enabled', (jsonb_array_length(COALESCE(g.theme_config->'timeline_entries', '[]'::jsonb)) > 0), 'added', (jsonb_array_length(COALESCE(g.theme_config->'timeline_entries', '[]'::jsonb)) > 0)),
    jsonb_build_object('id', '6', 'section_type', 'quiz', 'display_order', 6, 'enabled', (jsonb_array_length(COALESCE(g.theme_config->'quiz_questions', '[]'::jsonb)) > 0), 'added', (jsonb_array_length(COALESCE(g.theme_config->'quiz_questions', '[]'::jsonb)) > 0)),
    jsonb_build_object('id', '7', 'section_type', 'scratch_card', 'display_order', 7, 'enabled', (NULLIF(trim(COALESCE(g.scratch_card_hidden_text, '')), '') IS NOT NULL), 'added', (NULLIF(trim(COALESCE(g.scratch_card_hidden_text, '')), '') IS NOT NULL)),
    jsonb_build_object('id', '8', 'section_type', 'secret_messages', 'display_order', 8, 'enabled', (jsonb_array_length(COALESCE(g.theme_config->'secret_messages', '[]'::jsonb)) > 0), 'added', (jsonb_array_length(COALESCE(g.theme_config->'secret_messages', '[]'::jsonb)) > 0)),
    jsonb_build_object('id', '9', 'section_type', 'future_wishes', 'display_order', 9, 'enabled', (jsonb_array_length(COALESCE(g.theme_config->'wishes', '[]'::jsonb)) > 0), 'added', (jsonb_array_length(COALESCE(g.theme_config->'wishes', '[]'::jsonb)) > 0)),
    jsonb_build_object('id', '10', 'section_type', 'letters', 'display_order', 10, 'enabled', (jsonb_array_length(COALESCE(g.theme_config->'letters', '[]'::jsonb)) > 0), 'added', (jsonb_array_length(COALESCE(g.theme_config->'letters', '[]'::jsonb)) > 0)),
    jsonb_build_object('id', '11', 'section_type', 'closing', 'display_order', 11, 'enabled', true, 'added', true),
    jsonb_build_object('id', '12', 'section_type', 'music', 'display_order', 12, 'enabled', COALESCE((g.theme_config->'music'->>'enabled')::boolean, false), 'added', COALESCE((g.theme_config->'music'->>'enabled')::boolean, false))
  ),
  true
)
WHERE g.theme_config->'sections' IS NULL
   OR jsonb_array_length(COALESCE(g.theme_config->'sections', '[]'::jsonb)) = 0;
