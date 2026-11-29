import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config();

import Anthropic from '@anthropic-ai/sdk';
import { createClient } from '@supabase/supabase-js';
import {
  NUTRIENT_PILLARS,
  PLACE_PILLARS,
  CONCEPT_PILLARS,
  TIMING_PILLARS,
  FREE_FROM_PILLARS,
  NutrientPillar,
  PlacePillar,
  ConceptPillar,
  TimingPillar,
  FreeFromPillar,
} from './data/blog-pillars';
import { buildPlannerPrompt, BlogPlan } from './modes/planner-prompt';
import { buildWriterPrompt } from './modes/writer-prompt';
import { generateAndUploadCoverImage } from './modes/image-prompt';
import { readingMinutes } from '../lib/content/markdown';

// ─── CONFIGURATION & ENVIRONMENT VALIDATION ──────────────────────────────────
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';

const BLOG_MODEL = process.env.BLOG_MODEL || 'claude-haiku-5-5';

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('❌ Missing Supabase credentials in environment (NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY).');
  process.exit(1);
}

if (!ANTHROPIC_API_KEY) {
  console.error('❌ Missing ANTHROPIC_API_KEY in environment. Claude is required for content generation.');
  process.exit(1);
}

const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false },
});

// Helper: Call Claude (Messages API). The SDK retries 429/5xx/connection errors itself.
// JSON mode: Claude has no response_format switch, so the prompt asks for pure JSON and we
// extract the object from the reply (same approach as the Zane ProEd job ingest).
async function callClaude(systemMessage: string, userMessage: string, jsonMode = false): Promise<string> {
  const maxAttempts = 2;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      console.log(`🤖 Querying Claude [${BLOG_MODEL}]${jsonMode ? ' (JSON Mode)' : ''}...`);
      let response: Anthropic.Message;
      try {
        response = await anthropic.messages.create({
          model: BLOG_MODEL,
          max_tokens: 16000,
          system: systemMessage,
          messages: [{ role: 'user', content: userMessage }],
        });
      } catch (apiErr) {
        // Auth / billing / bad-request errors fail every call the same way: don't retry.
        if (
          apiErr instanceof Anthropic.AuthenticationError ||
          apiErr instanceof Anthropic.PermissionDeniedError ||
          apiErr instanceof Anthropic.BadRequestError
        ) {
          attempt = maxAttempts;
        }
        if (apiErr instanceof Anthropic.APIError) {
          throw new Error(`Claude API error [${apiErr.status}]: ${apiErr.message}`);
        }
        throw apiErr;
      }

      if (response.stop_reason === 'refusal') {
        throw new Error(`Claude declined the request (${response.stop_details?.category ?? 'no category'})`);
      }
      if (response.stop_reason === 'max_tokens') {
        throw new Error('Claude response was cut off at max_tokens');
      }

      let content = response.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('')
        .trim();
      if (!content) throw new Error('Claude returned empty content');

      if (jsonMode) {
        // Strip code fences, then take the outermost JSON object even if wrapped in prose.
        const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/);
        if (fenced) content = fenced[1].trim();
        const first = content.indexOf('{');
        const last = content.lastIndexOf('}');
        if (first >= 0 && last > first) content = content.slice(first, last + 1);
        JSON.parse(content); // throws (and triggers a retry) if still not valid JSON
      }
      return content;
    } catch (err: any) {
      lastError = err;
      console.warn(`⚠️  Claude call failed (attempt ${attempt}/${maxAttempts}): ${err.message}`);
    }
  }

  throw lastError || new Error('Claude call failed');
}

// Helper: Sanitize slug to adhere to database constraint: check (slug ~ '^[a-z0-9-]+$')
function sanitizeSlug(rawSlug: string): string {
  return rawSlug
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100);
}

// ─── MASTER GENERATION WORKFLOW ─────────────────────────────────────────────
async function generateBlog() {
  console.log('\n============================================================');
  console.log('🚀 BroTin Box Automated Blog Engine');
  console.log(`   Text Engine:  ${BLOG_MODEL}`);
  console.log(`   Image Engine: ${process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2.5-sunburst'} (quality: low, C2PA stripped)`);
  console.log('   Storage:      Cloudflare R2 (zero egress CDN)');
  console.log('============================================================\n');

  // 1. Fetch existing blog posts & categories
  console.log('📦 Fetching existing posts & categories from Supabase...');
  const { data: existingPosts, error: postsErr } = await supabase
    .from('blog_posts')
    .select('slug, title, tags');

  if (postsErr) {
    console.error('❌ Failed to fetch blog_posts:', postsErr.message);
    process.exit(1);
  }

  const { data: categories, error: catErr } = await supabase
    .from('blog_categories')
    .select('id, slug, name');

  if (catErr || !categories || categories.length === 0) {
    console.error('❌ Failed to fetch blog_categories:', catErr?.message);
    process.exit(1);
  }

  const categoryMap = new Map<string, string>();
  categories.forEach((c) => categoryMap.set(c.slug, c.id));
  const existingSlugs = (existingPosts || []).map((p) => p.slug);
  console.log(`Found ${existingSlugs.length} existing articles in database.`);

  // 2. Select Strategic Pillars (including high-intent Free-From search terms)
  const nutrient: NutrientPillar = NUTRIENT_PILLARS[Math.floor(Math.random() * NUTRIENT_PILLARS.length)];
  const place: PlacePillar = PLACE_PILLARS[Math.floor(Math.random() * PLACE_PILLARS.length)];
  const concept: ConceptPillar = CONCEPT_PILLARS[Math.floor(Math.random() * CONCEPT_PILLARS.length)];
  const timing: TimingPillar = TIMING_PILLARS[Math.floor(Math.random() * TIMING_PILLARS.length)];
  const freeFrom: FreeFromPillar = FREE_FROM_PILLARS[Math.floor(Math.random() * FREE_FROM_PILLARS.length)];

  console.log('\n🎯 Selected Strategic Pillars:');
  console.log(`  1. Clean Guarantee: ${freeFrom.name} (${freeFrom.searchKeyword})`);
  console.log(`  2. Nutrient Focus:  ${nutrient.name}`);
  console.log(`  3. Place Target:    ${place.name} (${place.type})`);
  console.log(`  4. Persona/Concept: ${concept.name} (${concept.categorySlug})`);
  console.log(`  5. Meal Timing:     ${timing.name}`);

  // 3. Claude Planning Step
  console.log('\n🧠 [Step 1/4] Running Claude Blog Planner (JSON Mode)...');
  const plannerPrompt = buildPlannerPrompt(nutrient, place, concept, timing, freeFrom, existingSlugs);
  const rawPlanJson = await callClaude(
    'You are an expert clinical nutrition SEO/AEO architect. Output pure, valid JSON.',
    plannerPrompt,
    true
  );

  let plan: BlogPlan;
  try {
    plan = JSON.parse(rawPlanJson);
  } catch (err) {
    console.error('❌ Failed to parse Claude plan JSON:', rawPlanJson);
    throw err;
  }

  // Sanitize and ensure slug uniqueness
  let slug = sanitizeSlug(plan.slug || plan.title);
  if (existingSlugs.includes(slug)) {
    slug = `${slug}-${Math.floor(Math.random() * 900 + 100)}`;
  }

  console.log(`✅ Plan Created:`);
  console.log(`   Title: ${plan.title}`);
  console.log(`   Slug:  ${slug}`);
  console.log(`   Badge: ${plan.macros_highlight}`);

  // 4. Claude Writing Step
  console.log('\n✍️  [Step 2/4] Running Claude Article Writer...');
  const writerPrompt = buildWriterPrompt(plan, place);
  const markdownContent = await callClaude(
    'You are a senior clinical pharmacist and functional South Indian nutrition specialist. Output rich, pure markdown.',
    writerPrompt,
    false
  );

  const readMinutes = readingMinutes(markdownContent);
  console.log(`✅ Content written: ${markdownContent.split(/\s+/).length} words (~${readMinutes} min read).`);

  // 5. OpenAI Image Generation (Low Quality, AI Metadata Stripped) + Cloudflare R2 Upload
  console.log('\n📸 [Step 3/4] Generating Low-Quality Image, Stripping AI Metadata, & Uploading to R2...');
  const coverImageUrl = await generateAndUploadCoverImage(plan.image_prompt, slug, OPENAI_API_KEY);
  console.log(`✅ Cover image URL: ${coverImageUrl}`);

  // 6. Database Insertion into public.blog_posts
  console.log('\n💾 [Step 4/4] Inserting article into Supabase public.blog_posts...');
  const categoryId = categoryMap.get(plan.category_slug) || categories[0].id;

  const newPostData = {
    slug,
    title: plan.title,
    excerpt: plan.excerpt,
    content: markdownContent,
    cover_image_url: coverImageUrl,
    og_image_url: coverImageUrl,
    category_id: categoryId,
    tags: Array.isArray(plan.tags) ? plan.tags.map((t) => t.toLowerCase()) : ['nutrition', 'coimbatore'],
    author_name: plan.author_name,
    author_role: plan.author_role,
    read_minutes: readMinutes,
    macros_highlight: plan.macros_highlight,
    status: 'published' as const,
    published_at: new Date().toISOString(),
    seo_title: plan.seo_title,
    seo_description: plan.seo_description,
    is_featured: false,
    views: 0,
  };

  const { data: inserted, error: insertErr } = await supabase
    .from('blog_posts')
    .insert(newPostData)
    .select('id, slug, title')
    .single();

  if (insertErr) {
    console.error('❌ Failed to insert into blog_posts:', insertErr.message);
    process.exit(1);
  }

  console.log('\n🎉 ============================================================');
  console.log('🚀 Blog Post Published Successfully!');
  console.log(`   ID:    ${inserted.id}`);
  console.log(`   Title: ${inserted.title}`);
  console.log(`   Link:  http://localhost:3000/blog/${inserted.slug}`);
  console.log('============================================================\n');
}

generateBlog().catch((err) => {
  console.error('\n❌ Fatal error during blog generation:', err);
  process.exit(1);
});
