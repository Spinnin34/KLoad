/** The direct address if it answers from here, or '' for the site's own. */
export async function reach(direct: string): Promise<string> {
  if (!direct) return '';
  try {
    const res = await fetch(`${direct}/api/ping`, { cache: 'no-store', signal: AbortSignal.timeout(2500) });
    return res.ok ? direct : '';
  } catch {
    return '';
  }
}
