import chalk from 'chalk';
import { AbTestApi } from './ab-test-api.js';
export async function syncPushAbTest(baseUrl, idToken, postId, post, coverImage, abCoverImage, log) {
    const titleB = post.abTitle?.trim();
    const titleChanged = Boolean(titleB && titleB !== post.title.trim());
    const coverChanged = Boolean(abCoverImage && abCoverImage !== coverImage);
    const kind = AbTestApi.detectKind(titleChanged, coverChanged);
    if (!kind)
        return undefined;
    try {
        log(chalk.gray(`Configuring A/B test (${kind})...`));
        const res = await AbTestApi.startOrQueue(baseUrl, idToken, {
            postId,
            kind,
            ...(titleChanged ? { titleB } : {}),
            ...(coverChanged ? { coverB: abCoverImage } : {}),
        });
        if (res.queued) {
            log(chalk.cyan(`🧪 A/B test queued (${kind}) — starts automatically when published publicly.`));
            return { kind, status: 'queued' };
        }
        const exp = res.experiment;
        log(chalk.green(`🧪 A/B test started (${kind}): ${exp?.id || ''}`));
        if (exp?.externalShareUrls) {
            for (const [arm, url] of Object.entries(exp.externalShareUrls)) {
                log(chalk.gray(`  Share ${arm}: ${url}`));
            }
        }
        return { kind, status: 'running', experimentId: exp?.id, externalShareUrls: exp?.externalShareUrls };
    }
    catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        log(chalk.yellow(`⚠️  Post saved, but A/B test was not applied: ${msg}`));
        return { kind, status: 'skipped', warning: msg };
    }
}
