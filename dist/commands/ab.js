import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import { loadConfig } from '../lib/config.js';
import { KeyflowServer } from '../keyflow-api/keyflow-server.js';
import { getIdToken } from '../keyflow-api/get-id-token.js';
import { isLocalImagePath } from '../images/is-local-image-path.js';
import { resolveImagePath } from '../images/resolve-image-path.js';
import { uploadImages } from '../images/upload-images.js';
import { imageKey } from '../images/image-key.js';
import { findImageProblem } from '../markdown-check/find-image-problem.js';
import { splitDocument } from '../post/split-document.js';
import { parseFrontmatter } from '../post/parse-frontmatter.js';
import { AbTestApi } from '../ab-test/ab-test-api.js';
function resolvePostId(target) {
    const trimmed = target.trim();
    if (!trimmed)
        throw new Error('Provide a post ID or markdown file path.');
    const candidate = path.resolve(process.cwd(), trimmed);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const meta = parseFrontmatter(splitDocument(fs.readFileSync(candidate, 'utf8')));
        if (!meta.keyflowId) {
            throw new Error(`No keyflow.id found in ${trimmed}. Push the post first.`);
        }
        return meta.keyflowId;
    }
    return trimmed;
}
async function resolveSession(account) {
    const config = loadConfig(account);
    if (!config || (!config.deviceCredential && !config.refreshToken)) {
        throw new Error('Not logged in. Run "keyflow login" first.');
    }
    const baseUrl = KeyflowServer.of(config);
    const idToken = await getIdToken(baseUrl, config, () => { });
    return { baseUrl, idToken };
}
function exitError(json, error) {
    const message = error instanceof Error ? error.message : String(error);
    if (json)
        console.log(JSON.stringify({ ok: false, error: { message } }, null, 2));
    else
        console.error(chalk.red(`\n❌ ${message}\n`));
    process.exit(1);
}
async function status(target, options = {}) {
    try {
        const { baseUrl, idToken } = await resolveSession(options.account);
        const postId = target ? resolvePostId(target) : undefined;
        const data = await AbTestApi.status(baseUrl, idToken, postId);
        if (options.json) {
            console.log(JSON.stringify({ ok: true, ...data }, null, 2));
            return;
        }
        if (data.post?.pendingAbTest) {
            console.log(chalk.cyan(`🧪 Queued A/B test (${data.post.pendingAbTest.kind}) on ${data.post.id} — starts when published publicly.`));
        }
        if (data.experiments.length === 0) {
            console.log(chalk.gray('No A/B experiments found.'));
            return;
        }
        for (const exp of data.experiments) {
            console.log(chalk.bold(`\n🧪 ${exp.id} [${exp.status}] (${exp.kind}) — post ${exp.postId}`));
            if (exp.evaluation?.recommendedWinner) {
                console.log(chalk.green(`  Recommended winner: ${exp.evaluation.recommendedWinner}`));
            }
            for (const [arm, m] of Object.entries(exp.evaluation?.arms || {})) {
                const ctr = typeof m.ctr === 'number' ? `${(m.ctr * 100).toFixed(1)}%` : '0.0%';
                console.log(chalk.gray(`  ${arm}: imp=${m.impressions ?? 0} clicks=${m.clicks ?? 0} (${ctr}) engaged=${m.engagedReads ?? 0} ext=${m.externalClicks ?? 0}`));
            }
            for (const [arm, url] of Object.entries(exp.externalShareUrls || {})) {
                console.log(chalk.gray(`  Share ${arm}: ${url}`));
            }
        }
        console.log('');
    }
    catch (error) {
        exitError(options.json, error);
    }
}
async function start(target, options = {}) {
    try {
        const { baseUrl, idToken } = await resolveSession(options.account);
        const postId = resolvePostId(target);
        const titleB = options.title?.trim() || undefined;
        let coverB = options.cover?.trim() || undefined;
        if (coverB && isLocalImagePath(coverB)) {
            const abs = resolveImagePath(path.join(process.cwd(), 'post.md'), coverB);
            const image = { raw: coverB, absolutePath: abs, root: process.cwd(), usage: 'cover', line: 1 };
            const problem = findImageProblem(image);
            if (problem)
                throw new Error(problem.message);
            const uploaded = await uploadImages(baseUrl, idToken, 'public', [image]);
            coverB = uploaded.urls.get(imageKey('cover', abs));
        }
        const kind = AbTestApi.detectKind(Boolean(titleB), Boolean(coverB));
        if (!kind)
            throw new Error('Provide --title and/or --cover for Variant B.');
        const res = await AbTestApi.startOrQueue(baseUrl, idToken, { postId, kind, titleB, coverB });
        if (options.json) {
            console.log(JSON.stringify({ ok: true, ...res }, null, 2));
            return;
        }
        if (res.queued) {
            console.log(chalk.cyan(`\n🧪 A/B test queued (${kind}) on ${postId} — starts automatically when published publicly.\n`));
            return;
        }
        console.log(chalk.green.bold(`\n✅ A/B test started (${kind}): ${res.experiment?.id || ''}`));
        for (const [arm, url] of Object.entries(res.experiment?.externalShareUrls || {})) {
            console.log(chalk.gray(`  Share ${arm}: ${url}`));
        }
        console.log('');
    }
    catch (error) {
        exitError(options.json, error);
    }
}
async function promote(experimentId, winner, options = {}) {
    try {
        const normalized = winner.trim().toUpperCase();
        if (!['A', 'B', 'C'].includes(normalized))
            throw new Error('Winner must be A, B, or C.');
        const { baseUrl, idToken } = await resolveSession(options.account);
        const res = await AbTestApi.transition(baseUrl, idToken, { experimentId: experimentId.trim(), action: 'promote', winner: normalized });
        if (options.json)
            console.log(JSON.stringify(res, null, 2));
        else
            console.log(chalk.green(`\n✅ Promoted Variant ${normalized} for ${res.experimentId}\n`));
    }
    catch (error) {
        exitError(options.json, error);
    }
}
async function cancel(experimentId, options = {}) {
    try {
        const { baseUrl, idToken } = await resolveSession(options.account);
        const res = await AbTestApi.transition(baseUrl, idToken, { experimentId: experimentId.trim(), action: 'cancel' });
        if (options.json)
            console.log(JSON.stringify(res, null, 2));
        else
            console.log(chalk.yellow(`\n✅ Cancelled A/B test ${res.experimentId} (Variant A kept)\n`));
    }
    catch (error) {
        exitError(options.json, error);
    }
}
async function clear(target, options = {}) {
    try {
        const { baseUrl, idToken } = await resolveSession(options.account);
        const postId = resolvePostId(target);
        const res = await AbTestApi.clearPending(baseUrl, idToken, postId);
        if (options.json)
            console.log(JSON.stringify({ ...res, postId }, null, 2));
        else
            console.log(chalk.gray(`\n✅ Cleared queued A/B test on ${postId}\n`));
    }
    catch (error) {
        exitError(options.json, error);
    }
}
export const AbCommands = { status, start, promote, cancel, clear };
