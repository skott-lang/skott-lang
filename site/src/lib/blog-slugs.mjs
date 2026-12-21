// Pure blog helpers (E06-S09): no Astro imports, so site tests can exercise
// the reserved-slug guard and date formatting directly in Node.

/** Slug owned by the changelog view (`/blog/changelog/`); a post entry with
 * this id would collide with that route, so the build fails instead. */
export const RESERVED_BLOG_SLUGS = Object.freeze(['changelog']);

/**
 * Fail closed on a reserved blog slug. `ids` are content entry ids from the
 * `blog` collection; the error names the offending entry file.
 * @param {Iterable<string>} ids
 */
export function assertNoReservedBlogSlug(ids) {
  for (const id of ids) {
    if (RESERVED_BLOG_SLUGS.includes(id)) {
      throw new Error(
        `[blog] reserved slug "${id}": src/content/blog/${id}.md collides with the /blog/changelog/ route; rename the post`,
      );
    }
  }
}

/**
 * A changelog entry's frontmatter `version` must equal its filename stem
 * (`src/content/changelog/<version>.md`, E06-S09 AC2) so the release-body
 * script and the site entry can never disagree about which file a version
 * names. Fails closed naming the file. Callers pass the entry's file path:
 * glob-loader entry ids are slugified (`v0.1.0.md` -> id `v010`), so the
 * id cannot be compared to the version.
 * @param {string} filePath entry file path (e.g. src/content/changelog/v0.1.0.md)
 * @param {string} version frontmatter version field
 */
export function assertChangelogVersion(filePath, version) {
  const base = filePath.split('/').pop() ?? filePath;
  const stem = base.replace(/\.md$/, '');
  if (stem !== version) {
    throw new Error(
      `[changelog] version mismatch: ${filePath} declares version "${version}"; the frontmatter version must equal the filename`,
    );
  }
}

/**
 * ISO calendar date (YYYY-MM-DD) for a coerced frontmatter date. Frontmatter
 * dates parse as UTC midnight, so the UTC slice is the written day.
 * @param {Date} date
 * @returns {string}
 */
export function isoDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error(`[blog] invalid date value: ${String(date)}`);
  }
  return date.toISOString().slice(0, 10);
}
