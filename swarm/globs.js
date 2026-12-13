// @ts-check
/**
 * Path globs, as superagent's job board writes them: `**` crosses `/`, `*`
 * and `?` do not. The scheduler's claims and the scope gate use these. A
 * copy of `globsOverlap` and `globMatches` from superagent's
 * `core/ownership.js`, so the engine needs nothing from superagent.
 */

/** Translate a glob to a regex. `**` crosses separators, `*` does not. */
const globToRegExp = (/** @type {string} */ glob) => {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        out += '.*';
        i += 1;
        if (glob[i + 1] === '/') i += 1; // `**/` also matches zero directories
      } else {
        out += '[^/]*';
      }
      continue;
    }
    if (ch === '?') {
      out += '[^/]';
      continue;
    }
    out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
};

// Patterns repeat across every pairwise comparison in a dispatch, and the
// alternations are cheap to match but not free to compile.
const regexCache = /** @type {Map<string, RegExp>} */ (new Map());
const cachedRegExp = (/** @type {string} */ glob) => {
  let compiled = regexCache.get(glob);
  if (!compiled) {
    compiled = globToRegExp(glob);
    regexCache.set(glob, compiled);
  }
  return compiled;
};

/**
 * Do two write claims overlap?
 *
 * Exact glob intersection is undecidable in general, so this is deliberately a
 * conservative approximation: two patterns conflict if either matches the
 * other's literal prefix. It over-reports rather than under-reports, because a
 * spurious warning costs a sentence and a missed conflict costs work.
 */
export const globsOverlap = (/** @type {string} */ a, /** @type {string} */ b) => {
  if (a === b) return true;
  const literalPrefix = (/** @type {string} */ glob) => glob.split(/[*?]/)[0];
  return (
    cachedRegExp(a).test(literalPrefix(b)) ||
    cachedRegExp(b).test(literalPrefix(a)) ||
    literalPrefix(a).startsWith(literalPrefix(b)) ||
    literalPrefix(b).startsWith(literalPrefix(a))
  );
};

/** Does `path` match `glob`? Same dialect as `globsOverlap`: `**` crosses `/`, `*` does not. */
export const globMatches = (/** @type {string} */ glob, /** @type {string} */ path) =>
  cachedRegExp(glob).test(path);
