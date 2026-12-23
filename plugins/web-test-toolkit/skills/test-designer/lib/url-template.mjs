// url-template.mjs — pure URL helpers for the crawler: normalize discovered links, refuse
// URLs that look like they change state, recognise file links, and group URLs into route
// templates (/orders/42 and /orders/43 -> /orders/:id).

const TRACKING_PARAM = /^(utm_.+|gclid|fbclid)$/i;
const UNSAFE_WORDS = [
  'logout', 'signout', 'logoff', 'delete', 'remove', 'destroy',
  'unsubscribe', 'cancel', 'revoke', 'deactivate', 'disable', 'archive', 'reset', 'export',
  'generate', 'live', 'callback',
];
const FILE_EXTENSIONS = new Set([
  'pdf', 'csv', 'xls', 'xlsx', 'doc', 'docx', 'ppt', 'pptx', 'zip', 'gz', 'tar', 'rar', '7z',
  'txt', 'json', 'xml', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'mp3', 'mp4', 'mov', 'webm',
]);

/** Split 'report.pdf' into ['report', '.pdf']; segments without an extension keep ''. */
function splitExtension(segment) {
  const dot = segment.lastIndexOf('.');
  if (dot <= 0 || !/^[a-z0-9]{1,5}$/i.test(segment.slice(dot + 1))) return [segment, ''];
  return [segment.slice(0, dot), segment.slice(dot)];
}

// A hash-routed SPA (#/orders/42, #!/orders/42): the fragment is the page, up to its own '?'.
const HASH_ROUTE = /^(#!?)(\/[^?]*)/;

/**
 * Resolve `href` against `base` and return a canonical URL, or null when it leaves the
 * origin of `base`, is not http(s), or does not parse. Fragments (except a hash route,
 * #/path) and tracking parameters are dropped and the query is sorted by key, so equivalent links compare equal.
 */
export function normalizeUrl(href, base) {
  if (!URL.canParse(href, base)) return null;
  const url = new URL(href, base);
  if (url.origin !== new URL(base).origin) return null;
  if (!HASH_ROUTE.test(url.hash)) url.hash = ''; // #/admin is a page of a hash-routed SPA, #top is not
  const params = [...url.searchParams].filter(([key]) => !TRACKING_PARAM.test(key));
  params.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  url.search = new URLSearchParams(params).toString();
  return url.href;
}

// shortcut: an action word (delete, export...) must be a whole word, so /deleteaccount passes;
// only the logout family is caught inside a longer word (/j_spring_security_logout, /logoutall).
// Add a word to UNSAFE_WORDS when a site hides an action in a compound.
const LOGOUT_WORDS = ['logout', 'signout', 'logoff'];

/** Words of one URL part: ';jsessionid=...' and a file extension dropped, split on
 *  separators and camelCase (remove_member -> remove, member; logoutAll -> logout, all). */
function wordsOf(part) {
  const [raw] = splitExtension(part.split(';')[0]);
  return raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

// A part is unsafe when one of its words is a listed word (two words joined count too:
// log-out, sign_out), or a word contains a logout word.
function looksUnsafe(part) {
  const words = wordsOf(part);
  return words.some((word, i) => UNSAFE_WORDS.includes(word)
    || UNSAFE_WORDS.includes(word + (words[i + 1] ?? ''))
    || LOGOUT_WORDS.some((logout) => word.includes(logout)));
}

const decode = (text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // a stray '%' is just text
  }
};

/** The parts of a URL that can name an action: decoded path segments, query keys and values,
 *  each split again on '/' (an encoded %2F, a return_to=/logout value). */
const partsOf = (url) => {
  const { pathname, searchParams } = new URL(url);
  return [...pathname.split('/').map(decode), ...[...searchParams].flat()].flatMap((part) => part.split('/'));
};

/**
 * True when opening `url` could change state: a path segment, query key or query value looks
 * like a word such as logout or delete (see looksUnsafe). `exclude` patterns (tested against
 * the whole URL) always block; an `allow` pattern reopens only the parts it matches, so
 * --allow archive keeps /posts/archive/7/delete blocked.
 */
export function isUnsafe(url, { exclude = [], allow = [] } = {}) {
  if (exclude.some((pattern) => pattern.test(url))) return true;
  return partsOf(url).some((part) => !allow.some((pattern) => pattern.test(part)) && looksUnsafe(part));
}

const withoutSlash = (pathname) => pathname.replace(/\/+$/, '') || '/';

/** True when `pathname` is the login page `loginPath` ('/accounts/login' matches '/accounts/login/'),
 *  compared as login.mjs does when it waits for the tester to sign in. */
export const isLoginPath = (pathname, loginPath) =>
  withoutSlash(pathname) === withoutSlash(new URL(loginPath, 'http://site').pathname);

const SECRET_WORDS = new Set([
  'token', 'jwt', 'sig', 'signature', 'key', 'apikey', 'code', 'otp', 'auth', 'authorization', 'session',
  'sessionid', 'jsessionid', 'sid', 'secret', 'password', 'passwd', 'pwd', 'credential', 'credentials',
]);

/**
 * `url` with the value of every secret-looking parameter (access_token, X-Amz-Signature, apiKey,
 * code...) replaced by ***, in the query and in a #a=b fragment. For evidence files only: a
 * pre-signed link or an OAuth code must not travel into a bug report. Other URLs come back unchanged.
 */
export function redactUrl(url) {
  if (!URL.canParse(url)) return url;
  const parsed = new URL(url);
  const scrub = (params) => {
    const secret = [...params.keys()].filter((key) => wordsOf(key).some((word) => SECRET_WORDS.has(word)));
    for (const key of new Set(secret)) params.set(key, '***');
    return secret.length > 0;
  };
  if (scrub(parsed.searchParams)) url = parsed.href;
  if (parsed.hash.includes('=')) {
    const fragment = new URLSearchParams(parsed.hash.slice(1));
    if (scrub(fragment)) {
      parsed.hash = fragment.toString();
      url = parsed.href;
    }
  }
  return url;
}

/** True when the URL's last path segment has a known file extension (sitemap.xml aside). */
export function isFileUrl(url) {
  const { pathname } = new URL(url);
  if (pathname === '/sitemap.xml') return false;
  const [, extension] = splitExtension(pathname.slice(pathname.lastIndexOf('/') + 1));
  return FILE_EXTENSIONS.has(extension.slice(1).toLowerCase());
}

const DYNAMIC_SEGMENT = [
  /^\d+$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{16,}$/i,
  /^\d{4}-\d{2}-\d{2}$/,
];

/**
 * Groups URLs into route templates. A segment that looks like an id (number, UUID, long
 * hex, date) becomes ':id'. Below the first level, once a parent has more than
 * `slugThreshold` distinct non-id children they all become ':slug' — URLs added earlier
 * regroup too, because templates are recomputed from the current state on every call.
 * Top-level segments never collapse: /about and /pricing are different pages. The query
 * never takes part; the file extension is kept (/invoices/:id.pdf). A hash route is part of
 * the path: /#/orders/42 -> /#/orders/:id.
 */
export class TemplateIndex {
  #children = new Map();
  #urls = [];
  #seen = new Set();

  constructor({ slugThreshold = 20 } = {}) {
    this.slugThreshold = slugThreshold;
  }

  #walk(url, record) {
    let prefix = '';
    const { pathname, hash } = new URL(url);
    const route = HASH_ROUTE.exec(hash); // /#/admin/users -> segments '#', 'admin', 'users'
    const segments = [...pathname.split('/'), ...(route ? [route[1], ...route[2].split('/')] : [])];
    for (const segment of segments.filter(Boolean)) {
      const [stem, extension] = splitExtension(segment);
      let part = stem;
      if (DYNAMIC_SEGMENT.some((pattern) => pattern.test(stem))) {
        part = ':id';
      } else {
        let siblings = this.#children.get(prefix);
        if (record) {
          if (!siblings) this.#children.set(prefix, (siblings = new Set()));
          siblings.add(stem);
        }
        if (prefix !== '' && siblings && siblings.size > this.slugThreshold) part = ':slug';
      }
      prefix += `/${part}${extension}`;
    }
    return prefix || '/';
  }

  add(url) {
    if (this.#seen.has(url)) return this.templateOf(url);
    this.#seen.add(url);
    this.#urls.push(url);
    return this.#walk(url, true);
  }

  templateOf(url) {
    return this.#walk(url, false);
  }

  groups() {
    const groups = new Map();
    for (const url of this.#urls) {
      const template = this.templateOf(url);
      if (!groups.has(template)) groups.set(template, []);
      groups.get(template).push(url);
    }
    return groups;
  }
}
