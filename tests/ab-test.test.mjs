import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { splitDocument } from '../dist/post/split-document.js';
import { parseFrontmatter } from '../dist/post/parse-frontmatter.js';
import { resolvePost } from '../dist/post/resolve-post.js';
import { analyzeMarkdown } from '../dist/markdown-check/analyze-markdown.js';
import { AbTestApi } from '../dist/ab-test/ab-test-api.js';
import { syncPushAbTest } from '../dist/ab-test/sync-push-ab-test.js';

const tempDir = () => mkdtempSync(path.join(tmpdir(), 'keyflow-cli-ab-'));
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082', 'hex');

const resolve = (source, publish) => {
  const doc = splitDocument(source);
  return resolvePost(doc, parseFrontmatter(doc), { publish, fallbackTitle: 'file-name' });
};

test('frontmatter parses ab_title and ab_cover onto ResolvedPost', () => {
  const source = [
    '---',
    'title: Original Title',
    'cover: ./a.png',
    'ab_title: Challenger Title',
    'ab_cover: ./b.png',
    '---',
    '',
    'Body text.',
  ].join('\n');
  const post = resolve(source, true);
  assert.equal(post.abTitle, 'Challenger Title');
  assert.equal(post.abCover, './b.png');
});

test('analyzeMarkdown validates local ab_cover and warns when Variant B matches Variant A', () => {
  const dir = tempDir();
  mkdirSync(path.join(dir, 'img'), { recursive: true });
  writeFileSync(path.join(dir, 'img', 'a.png'), PNG);

  const missingCover = [
    '---',
    'title: Original',
    'ab_cover: ./img/missing.png',
    '---',
    '',
    'Body.',
  ].join('\n');
  const missingResult = analyzeMarkdown(path.join(dir, 'post.md'), missingCover);
  assert.equal(missingResult.errors > 0, true);
  assert.ok(missingResult.items.some(i => i.code === 'missing-image' && i.severity === 'error'));

  const sameAsControl = [
    '---',
    'title: Original',
    'cover: ./img/a.png',
    'ab_title: Original',
    'ab_cover: ./img/a.png',
    '---',
    '',
    'Body.',
  ].join('\n');
  const warnResult = analyzeMarkdown(path.join(dir, 'post.md'), sameAsControl);
  assert.equal(warnResult.errors, 0);
  assert.ok(warnResult.items.some(i => i.code === 'ab-no-diff' && i.severity === 'warning'));
});

test('AbTestApi.detectKind covers title, cover, pair, and none', () => {
  assert.equal(AbTestApi.detectKind(true, false), 'title');
  assert.equal(AbTestApi.detectKind(false, true), 'cover');
  assert.equal(AbTestApi.detectKind(true, true), 'pair');
  assert.equal(AbTestApi.detectKind(false, false), null);
});

test('AbTestApi sends startOrQueue, status, transition, and clearPending to /api/post/ab-test', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init.method, auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : undefined });
    if (init.method === 'POST') {
      return Response.json({
        queued: false,
        experiment: {
          id: 'exp-1',
          postId: 'post-1',
          status: 'running',
          kind: 'title',
          externalShareUrls: { A: 'https://www.keyflow.me/s/post-1?ab=a', B: 'https://www.keyflow.me/s/post-1?ab=b' },
        },
      });
    }
    if (init.method === 'GET') {
      return Response.json({
        post: { id: 'post-1', title: 'Original', status: 'published', visibility: 'public', pendingAbTest: null },
        experiments: [{ id: 'exp-1', postId: 'post-1', status: 'running', kind: 'title' }],
      });
    }
    if (init.method === 'PATCH') {
      return Response.json({ ok: true, experimentId: 'exp-1', action: 'promote' });
    }
    return Response.json({ ok: true });
  };

  const started = await AbTestApi.startOrQueue('https://keyflow.test', 'tok-1', {
    postId: 'post-1',
    kind: 'title',
    titleB: 'Variant B',
  }, fakeFetch);
  assert.equal(started.queued, false);
  assert.equal(started.experiment?.id, 'exp-1');
  assert.equal(calls[0].url, 'https://keyflow.test/api/post/ab-test');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].auth, 'Bearer tok-1');
  assert.deepEqual(calls[0].body, {
    postId: 'post-1',
    kind: 'title',
    variants: [{ id: 'B', title: 'Variant B' }],
  });

  const fetched = await AbTestApi.status('https://keyflow.test', 'tok-1', 'post-1', fakeFetch);
  assert.equal(fetched.experiments.length, 1);
  assert.equal(calls[1].url, 'https://keyflow.test/api/post/ab-test?postId=post-1');

  const promoted = await AbTestApi.transition('https://keyflow.test', 'tok-1', {
    experimentId: 'exp-1',
    action: 'promote',
    winner: 'B',
  }, fakeFetch);
  assert.equal(promoted.ok, true);
  assert.deepEqual(calls[2].body, { experimentId: 'exp-1', action: 'promote', winner: 'B' });

  const cleared = await AbTestApi.clearPending('https://keyflow.test', 'tok-1', 'post-1', fakeFetch);
  assert.equal(cleared.ok, true);
  assert.equal(calls[3].url, 'https://keyflow.test/api/post/ab-test?postId=post-1');
  assert.equal(calls[3].method, 'DELETE');
});

test('syncPushAbTest queues on draft and starts on published public post', async () => {
  const original = globalThis.fetch;
  const noop = () => {};
  try {
    globalThis.fetch = async () => Response.json({ queued: true, pendingAbTest: { kind: 'title' } });
    const draftPost = resolve('---\ntitle: Title A\nab_title: Title B\n---\n\nBody.\n', false);
    const queued = await syncPushAbTest(
      'https://keyflow.test',
      'tok-1',
      'draft-1',
      draftPost,
      undefined,
      undefined,
      noop,
    );
    assert.deepEqual(queued, { status: 'queued', kind: 'title' });

    globalThis.fetch = async () => Response.json({
      queued: false,
      experiment: {
        id: 'exp-2',
        postId: 'pub-1',
        status: 'running',
        kind: 'pair',
        externalShareUrls: { A: 'https://www.keyflow.me/s/pub-1?ab=a', B: 'https://www.keyflow.me/s/pub-1?ab=b' },
      },
    });
    const pubPost = resolve('---\ntitle: Title A\nab_title: Title B\n---\n\nBody.\n', true);
    const running = await syncPushAbTest(
      'https://keyflow.test',
      'tok-1',
      'pub-1',
      pubPost,
      'https://cdn.example/a.png',
      'https://cdn.example/b.png',
      noop,
    );
    assert.equal(running?.status, 'running');
    assert.equal(running?.experimentId, 'exp-2');
    assert.equal(running?.kind, 'pair');
    assert.equal(running?.externalShareUrls?.B, 'https://www.keyflow.me/s/pub-1?ab=b');
  } finally {
    globalThis.fetch = original;
  }
});
