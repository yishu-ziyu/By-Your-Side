const SITE_HINTS: Array<{host: string; hint: string}> = [];

export function siteHintFor(url: string | null | undefined): {host: string; text: string} | null {
  let hostname: string;

  try { hostname = new URL(url ?? "").hostname; } catch { return null; }
  const entry = SITE_HINTS.find(site => hostname === site.host || hostname.endsWith(`.${site.host}`));

  return entry ? {host: entry.host, text: `# Site hint (${entry.host})\n${entry.hint}`} : null;
}
