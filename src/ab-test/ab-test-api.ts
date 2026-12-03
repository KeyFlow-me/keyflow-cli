import { keyflowFetch } from '../keyflow-api/keyflow-fetch.js';
import { readKeyflowError } from '../keyflow-api/read-keyflow-error.js';

type AbExperimentKind = 'title' | 'cover' | 'pair';
type AbVariantId = 'A' | 'B' | 'C';
type AbExperimentSummary = {
  id: string;
  postId: string;
  status: string;
  kind: AbExperimentKind;
  externalShareUrls?: Record<string, string>;
  control?: { title?: string; coverImage?: string | null };
  variants?: Array<{ id: string; title?: string; coverImage?: string }>;
  evaluation?: {
    status?: string;
    recommendedWinner?: string | null;
    arms?: Record<string, { impressions?: number; clicks?: number; engagedReads?: number; externalClicks?: number; ctr?: number }>;
  };
};

function detectKind(titleChanged: boolean, coverChanged: boolean): AbExperimentKind | null {
  if (titleChanged && coverChanged) return 'pair';
  if (titleChanged) return 'title';
  if (coverChanged) return 'cover';
  return null;
}

async function startOrQueue(
  baseUrl: string,
  idToken: string,
  params: { postId: string; kind: AbExperimentKind; titleB?: string; coverB?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ queued: boolean; experiment?: AbExperimentSummary; pendingAbTest?: { kind: AbExperimentKind } }> {
  const response = await keyflowFetch(baseUrl, '/api/post/ab-test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({
      postId: params.postId,
      kind: params.kind,
      variants: [
        {
          id: 'B',
          ...(params.titleB ? { title: params.titleB } : {}),
          ...(params.coverB ? { coverImage: params.coverB } : {}),
        },
      ],
    }),
  }, fetchImpl);
  if (!response.ok) throw await readKeyflowError(response, 'Failed to save or start A/B test');
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  return {
    queued: json.queued === true,
    experiment: json.experiment as AbExperimentSummary | undefined,
    pendingAbTest: json.pendingAbTest as { kind: AbExperimentKind } | undefined,
  };
}

async function status(
  baseUrl: string,
  idToken: string,
  postId?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  post?: { id: string; title: string; status: string; visibility: string; pendingAbTest?: { kind: AbExperimentKind } | null };
  experiments: AbExperimentSummary[];
}> {
  const query = postId ? `?postId=${encodeURIComponent(postId)}` : '';
  const response = await keyflowFetch(baseUrl, `/api/post/ab-test${query}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${idToken}` },
  }, fetchImpl);
  if (!response.ok) throw await readKeyflowError(response, 'Failed to fetch A/B test status');
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  return {
    post: json.post as { id: string; title: string; status: string; visibility: string; pendingAbTest?: { kind: AbExperimentKind } | null } | undefined,
    experiments: Array.isArray(json.experiments) ? (json.experiments as AbExperimentSummary[]) : [],
  };
}

async function transition(
  baseUrl: string,
  idToken: string,
  params: { experimentId: string; action: 'promote' | 'cancel' | 'close'; winner?: AbVariantId },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; experimentId: string; action: string }> {
  const response = await keyflowFetch(baseUrl, '/api/post/ab-test', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify(params),
  }, fetchImpl);
  if (!response.ok) throw await readKeyflowError(response, `Failed to ${params.action} A/B test`);
  return await response.json().catch(() => ({ ok: true, experimentId: params.experimentId, action: params.action })) as {
    ok: boolean; experimentId: string; action: string;
  };
}

async function clearPending(
  baseUrl: string,
  idToken: string,
  postId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean }> {
  const response = await keyflowFetch(baseUrl, `/api/post/ab-test?postId=${encodeURIComponent(postId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${idToken}` },
  }, fetchImpl);
  if (!response.ok) throw await readKeyflowError(response, 'Failed to clear queued A/B test');
  return { ok: true };
}

export const AbTestApi = { detectKind, startOrQueue, status, transition, clearPending };
