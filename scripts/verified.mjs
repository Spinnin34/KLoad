// Only check public workflow results when main has changed.
const sha = process.argv[2];
const url = new URL('https://api.github.com/repos/Spinnin34/KLoad/actions/workflows/deploy.yml/runs');
url.search = new URLSearchParams({ branch: 'main', head_sha: sha, per_page: '1' });
try {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(String(response.status));
  const [run] = (await response.json()).workflow_runs;
  if (run?.head_sha !== sha || run.conclusion !== 'success') process.exitCode = 1;
} catch {
  console.warn('Cannot verify GitHub Actions yet. Retrying in 90s.');
  process.exitCode = 1;
}
