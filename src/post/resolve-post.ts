import type { PostMeta } from './parse-frontmatter.js';
import type { SplitDocument } from './split-document.js';
import { FrontmatterError } from './frontmatter-error.js';

export type ResolvedPost = {
  title: string;
  titleSource: 'frontmatter' | 'h1' | 'filename';
  /** Body to upload (frontmatter removed, H1 removed when it was used as title). */
  body: string;
  status: 'published' | 'draft';
  visibility: string;
  tags: string[];
  series?: string;
  cover?: string;
  abTitle?: string;
  abCover?: string;
  summary?: string;
  language?: string;
  /** Raw `translation_of`; analyzeMarkdown replaces it with the resolved post id. */
  translationOf?: string;
  scheduledAt?: string;
  postId?: string;
  existingUrl?: string;
};

export type ResolveOptions = {
  /** `--publish` flag: treat as `publish: true` for this run only. */
  publish?: boolean;
  /** Fallback title when neither frontmatter nor H1 provides one. */
  fallbackTitle: string;
};

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Apply the simple-publishing defaults:
 * - publish true (frontmatter or --publish) => published, visibility defaults to public
 * - otherwise => draft, visibility defaults to private
 * - title: frontmatter > first H1 (removed from the body) > file name
 */
export function resolvePost(doc: SplitDocument, meta: PostMeta, options: ResolveOptions): ResolvedPost {
  const publish = options.publish === true || meta.publish === true;
  if (publish && meta.scheduledAt) {
    throw new FrontmatterError('scheduled_at cannot be combined with publish: true or --publish. Schedule a draft instead.', 1);
  }
  let title = meta.title;
  let titleSource: ResolvedPost['titleSource'] = 'frontmatter';
  let body = doc.body;

  if (!title) {
    const h1 = findFirstH1(body);
    if (h1) {
      title = h1.title;
      titleSource = 'h1';
      body = removeLine(body, h1.index, doc.eol);
    } else {
      title = options.fallbackTitle;
      titleSource = 'filename';
    }
  } else {
    body = stripDuplicateLeadingH1(body, title, doc.eol);
  }

  if (meta.cover) {
    body = stripDuplicateLeadingCover(body, meta.cover, doc.eol);
  }

  return {
    title,
    titleSource,
    body,
    status: publish ? 'published' : 'draft',
    visibility: meta.visibility || (publish || meta.scheduledAt ? 'public' : 'private'),
    tags: meta.tags,
    series: meta.series,
    cover: meta.cover,
    abTitle: meta.abTitle,
    abCover: meta.abCover,
    summary: meta.summary,
    language: meta.language,
    translationOf: meta.translationOf,
    scheduledAt: meta.scheduledAt,
    postId: meta.keyflowId,
    existingUrl: meta.keyflowUrl,
  };
}

/** Find the first ATX H1 outside fenced code blocks. `index` is the 0-based line index. */
function findFirstH1(body: string): { title: string; index: number } | null {
  const lines = body.split(/\r?\n/);
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(FENCE_RE);
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length && line.trim() === fenceMatch[1]) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      continue;
    }
    const h1 = line.match(/^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/);
    if (h1) return { title: h1[1].trim(), index: i };
  }
  return null;
}

/** Remove one line (and a single blank line right after it) while keeping every other byte. */
function removeLine(body: string, index: number, eol: string): string {
  const lines = body.split(/\r?\n/);
  const removeCount = lines[index + 1] !== undefined && lines[index + 1].trim() === '' ? 2 : 1;
  lines.splice(index, removeCount);
  return lines.join(eol);
}

function firstNonBlankLineIndex(lines: string[]): number {
  return lines.findIndex((line) => line.trim() !== '');
}

function normalizeHeadingText(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

function normalizeCoverRef(value: string): string {
  return value.trim().replace(/^<(.+)>$/, '$1').replace(/^\.\//, '');
}

/** Strip a leading H1 when frontmatter already defines the exact same title and body content follows. */
function stripDuplicateLeadingH1(body: string, title: string, eol: string): string {
  const lines = body.split(/\r?\n/);
  const idx = firstNonBlankLineIndex(lines);
  if (idx === -1) return body;
  const match = lines[idx].match(/^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/);
  if (!match) return body;
  if (normalizeHeadingText(match[1]) !== normalizeHeadingText(title)) return body;
  const stripped = removeLine(body, idx, eol);
  return stripped.trim().length > 0 ? stripped : body;
}

/** Strip a leading standalone Markdown image when it duplicates frontmatter `cover` and body content follows. */
function stripDuplicateLeadingCover(body: string, cover: string, eol: string): string {
  const lines = body.split(/\r?\n/);
  const idx = firstNonBlankLineIndex(lines);
  if (idx === -1) return body;
  const match = lines[idx].match(/^ {0,3}!\[[^\]]*\]\(([^)\s]+)(?:[ \t]+(?:"[^"]*"|'[^']*'))?\)[ \t]*$/);
  if (!match) return body;
  if (normalizeCoverRef(match[1]) !== normalizeCoverRef(cover)) return body;
  const stripped = removeLine(body, idx, eol);
  return stripped.trim().length > 0 ? stripped : body;
}
