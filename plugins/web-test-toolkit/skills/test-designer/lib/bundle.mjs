// bundle.mjs — where a target site's artifacts live.
//
// Every phase reads and writes artifacts/<host>/, so the host must be derived the same way
// everywhere: sanitized with /[^a-z0-9.-]/gi -> '_' (localhost:3000 -> localhost_3000).
// Every script, playwright.config.mjs and report.mjs included, goes through this file.

import { createHash } from 'node:crypto';
import path from 'node:path';

/** A host as a folder name (localhost:3000 -> localhost_3000). */
export const sanitizeHost = (host) => host.replace(/[^a-z0-9.-]/gi, '_');

/** Bundle folder name for a URL or a bare host (example.com, localhost:3000); WEBTEST_HOST
 *  overrides the derived host. '' without either. */
export function hostOf(url) {
  const host = !url ? '' : url.includes('://') ? new URL(url).host : url.split('/')[0].toLowerCase();
  return sanitizeHost(process.env.WEBTEST_HOST || host);
}

/** Folder name for one URL's evidence: readable path, cut to 80 chars, plus a short hash. */
export function pageDir(url) {
  const { pathname, search } = new URL(url);
  const name = `${pathname}${search}`.replace(/^\//, '').replaceAll('/', '__').replace(/[^a-z0-9.-]/gi, '_').slice(0, 80);
  return `${name || '_root'}-${createHash('sha1').update(url).digest('hex').slice(0, 8)}`;
}

/** artifacts/<host> for a URL, relative to the working directory. */
export function bundleDir(url) {
  return path.posix.join('artifacts', hostOf(url));
}
