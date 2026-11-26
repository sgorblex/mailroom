/** This page's own build, as Vite stamped it; the commit is empty where it is not known (tests). */
export const PAGE_SHA = import.meta.env.VITE_GIT_SHA

/** A commit as people quote it: its first 7 characters. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7)
}

/** Whether the page open is another build than the one the server runs (a reload gets the
 * server's); false when either commit is not known. */
export function pageOutdated(serverSha: string, pageSha: string): boolean {
  return pageSha !== '' && serverSha !== '' && pageSha !== serverSha
}
