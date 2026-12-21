// bundle.mjs — where a target site's artifacts live.
//
// Every phase reads and writes artifacts/<host>/, so the host must be derived the same way
// everywhere: sanitized with /[^a-z0-9.-]/gi -> '_' (localhost:3000 -> localhost_3000).
// Every script, playwright.config.mjs and report.mjs included, goes through this file.

import path from 'node:path';

/** A host as a folder name (localhost:3000 -> localhost_3000). */
export const sanitizeHost = (host) => host.replace(/[^a-z0-9.-]/gi, '_');

/** Bundle folder name for a URL; WEBTEST_HOST overrides the derived host. '' without either. */
export function hostOf(url) {
  return sanitizeHost(process.env.WEBTEST_HOST || (url ? new URL(url).host : ''));
}

/** artifacts/<host> for a URL, relative to the working directory. */
export function bundleDir(url) {
  return path.posix.join('artifacts', hostOf(url));
}
