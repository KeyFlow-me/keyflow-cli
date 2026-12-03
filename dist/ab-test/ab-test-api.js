import { keyflowFetch } from '../keyflow-api/keyflow-fetch.js';
import { readKeyflowError } from '../keyflow-api/read-keyflow-error.js';
function detectKind(titleChanged, coverChanged) {
    if (titleChanged && coverChanged)
        return 'pair';
    if (titleChanged)
        return 'title';
    if (coverChanged)
        return 'cover';
    return null;
}
async function startOrQueue(baseUrl, idToken, params, fetchImpl = fetch) {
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
    if (!response.ok)
        throw await readKeyflowError(response, 'Failed to save or start A/B test');
    const json = await response.json().catch(() => ({}));
    return {
        queued: json.queued === true,
        experiment: json.experiment,
        pendingAbTest: json.pendingAbTest,
    };
}
async function status(baseUrl, idToken, postId, fetchImpl = fetch) {
    const query = postId ? `?postId=${encodeURIComponent(postId)}` : '';
    const response = await keyflowFetch(baseUrl, `/api/post/ab-test${query}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${idToken}` },
    }, fetchImpl);
    if (!response.ok)
        throw await readKeyflowError(response, 'Failed to fetch A/B test status');
    const json = await response.json().catch(() => ({}));
    return {
        post: json.post,
        experiments: Array.isArray(json.experiments) ? json.experiments : [],
    };
}
async function transition(baseUrl, idToken, params, fetchImpl = fetch) {
    const response = await keyflowFetch(baseUrl, '/api/post/ab-test', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify(params),
    }, fetchImpl);
    if (!response.ok)
        throw await readKeyflowError(response, `Failed to ${params.action} A/B test`);
    return await response.json().catch(() => ({ ok: true, experimentId: params.experimentId, action: params.action }));
}
async function clearPending(baseUrl, idToken, postId, fetchImpl = fetch) {
    const response = await keyflowFetch(baseUrl, `/api/post/ab-test?postId=${encodeURIComponent(postId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${idToken}` },
    }, fetchImpl);
    if (!response.ok)
        throw await readKeyflowError(response, 'Failed to clear queued A/B test');
    return { ok: true };
}
export const AbTestApi = { detectKind, startOrQueue, status, transition, clearPending };
