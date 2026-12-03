/** Only a path on this site, so a sign-in link can't send someone elsewhere. */
export function safeNext(value: string | string[] | undefined): string {
  const next = Array.isArray(value) ? value[0] : value;
  if (!next || !next.startsWith("/")) return "/";
  // Browsers drop tabs and newlines inside URLs, so "/\t/evil.com" would become "//evil.com".
  if (/[\s\\]/.test(next)) return "/";
  const base = new URL("http://studio.invalid");
  const url = new URL(next, base);
  if (url.origin !== base.origin) return "/";
  // "/..//evil.com" resolves to the path "//evil.com", which a browser reads as another site.
  const path = `${url.pathname}${url.search}${url.hash}`;
  return /^\/(?![/\\])/.test(path) ? path : "/";
}
