import path from 'path';
import { IMAGE_LIMITS } from '../images/image-limits.js';
import { collectLocalImages } from '../images/collect-local-images.js';
import { isLocalImagePath } from '../images/is-local-image-path.js';
import type { LocalImage } from '../images/local-image.js';
import { resolveImagePath } from '../images/resolve-image-path.js';
import { FrontmatterError } from '../post/frontmatter-error.js';
import { parseFrontmatter } from '../post/parse-frontmatter.js';
import { resolvePost, type ResolvedPost } from '../post/resolve-post.js';
import { resolveTranslation } from '../post/resolve-translation.js';
import { splitDocument } from '../post/split-document.js';
import type { CheckItem } from './check-item.js';
import { findBlockProblems } from './find-block-problems.js';
import { findImageProblem } from './find-image-problem.js';

export type Analysis = {
  items: CheckItem[];
  errors: number;
  warnings: number;
  /** Resolved post fields. Missing only when the frontmatter could not be parsed. */
  post?: ResolvedPost;
  /** Unique local images (content and cover) that exist and passed validation. */
  images: LocalImage[];
};

const VISIBILITIES = ['public', 'followers', 'private'];

/**
 * Offline analysis shared by `keyflow check` and `keyflow push`. Never touches the network.
 * `publish` mirrors the `--publish` flag.
 */
export function analyzeMarkdown(filePath: string, source: string, publish?: boolean): Analysis {
  const items: CheckItem[] = [];
  const doc = splitDocument(source);
  const images: LocalImage[] = [];
  let post: ResolvedPost | undefined;

  try {
    const fallbackTitle = path.basename(filePath, path.extname(filePath));
    post = resolvePost(doc, parseFrontmatter(doc), { publish, fallbackTitle });
  } catch (error) {
    if (!(error instanceof FrontmatterError)) throw error;
    items.push({
      code: 'invalid-frontmatter',
      line: error.line,
      message: error.message,
      hint: 'Fix the YAML between the --- lines at the top of the file.',
      severity: 'error',
    });
  }

  if (post && !VISIBILITIES.includes(post.visibility)) {
    items.push({
      code: 'invalid-visibility',
      line: frontmatterKeyLine(doc.yaml, 'visibility'),
      message: `Unknown visibility "${post.visibility}".`,
      hint: `Use one of: ${VISIBILITIES.join(', ')}.`,
      severity: 'error',
    });
  }
  if (post?.translationOf) {
    const translation = resolveTranslation(filePath, post.translationOf, post.language);
    if (translation.ok) {
      post.translationOf = translation.postId;
    } else {
      const { code, message, hint } = translation;
      items.push({ code, line: frontmatterKeyLine(doc.yaml, 'translation_of'), message, hint, severity: 'error' });
    }
  }
  if (post && !post.body.trim()) {
    items.push({
      code: 'empty-content',
      line: doc.bodyStartLine,
      message: 'The post body is empty.',
      hint: 'Write some content below the title.',
      severity: 'error',
    });
  }

  items.push(...findBlockProblems(doc.body, doc.bodyStartLine));

  const candidates: LocalImage[] = [];
  const root = path.dirname(path.resolve(filePath));
  if (post?.cover && isLocalImagePath(post.cover)) {
    const line = frontmatterKeyLine(doc.yaml, 'cover');
    candidates.push({ raw: post.cover, absolutePath: resolveImagePath(filePath, post.cover), root, usage: 'cover', line });
  }
  if (post?.abCover && isLocalImagePath(post.abCover)) {
    const line = frontmatterKeyLine(doc.yaml, 'ab_cover');
    candidates.push({ raw: post.abCover, absolutePath: resolveImagePath(filePath, post.abCover), root, usage: 'cover', line });
  }
  if (post && (post.abTitle || post.abCover)) {
    const titleDiff = Boolean(post.abTitle && post.abTitle.trim() !== post.title.trim());
    const coverDiff = Boolean(post.abCover && post.abCover.trim() !== (post.cover || '').trim());
    if (!titleDiff && !coverDiff) {
      items.push({
        code: 'ab-no-diff',
        line: frontmatterKeyLine(doc.yaml, post.abTitle ? 'ab_title' : 'ab_cover'),
        message: 'ab_title and ab_cover match Variant A; no A/B test will be created.',
        hint: 'Provide a different ab_title and/or ab_cover to test Variant B.',
        severity: 'warning',
      });
    }
  }
  for (const ref of collectLocalImages(doc.body)) {
    const line = doc.bodyStartLine + ref.line - 1;
    candidates.push({ raw: ref.raw, absolutePath: resolveImagePath(filePath, ref.raw), root, usage: 'content', line });
  }

  const seen = new Set<string>();
  for (const image of candidates) {
    const key = `${image.usage}:${image.absolutePath}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const problem = findImageProblem(image);
    if (problem) items.push(problem);
    else images.push(image);
  }

  if (seen.size > IMAGE_LIMITS.maxPerPush) {
    items.push({
      code: 'too-many-images',
      line: 1,
      message: `This post references ${seen.size} local images.`,
      hint: `A single push can upload at most ${IMAGE_LIMITS.maxPerPush} images. Split the post or remove some images.`,
      severity: 'error',
    });
  }

  items.sort((a, b) => a.line - b.line);
  const errors = items.filter((item) => item.severity === 'error').length;
  return { items, errors, warnings: items.length - errors, post, images };
}

/** 1-based file line of a top-level frontmatter key, or 1 when it is not found. */
function frontmatterKeyLine(yaml: string, key: string): number {
  const index = yaml.split(/\r?\n/).findIndex((line) => new RegExp(`^${key}[ \\t]*:`).test(line));
  return index === -1 ? 1 : index + 2; // +1 for the opening fence, +1 for 1-based lines
}
