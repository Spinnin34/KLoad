// Exercise the deployed HTTP server from inside its private Ptero network.
const origin = new URL('http://127.0.0.1:' + process.env.PORT);
const request = path => fetch(new URL(path, origin), {
  redirect: 'manual', signal: AbortSignal.timeout(12000),
});
try {
  const me = await (await request('/api/me')).json();
  console.log('KLoad anonymous limit:', me.limits.maxUploadBytes);
  if (me.sso.ready) {
    const login = await request('/api/auth/login');
    const target = new URL(login.headers.get('location') ?? '/', origin);
    const valid = target.origin === 'https://id.karmancos.space'
      && target.searchParams.get('redirect_uri') === 'https://kload.karmancos.space/api/auth/callback'
      && target.searchParams.get('code_challenge_method') === 'S256'
      && target.searchParams.has('nonce') && target.searchParams.has('state');
    console.log('KLoad OIDC redirect:', valid ? 'OK' : 'check provider settings');
  } else console.warn('KLoad anonymous mode');
  const stats = await (await request('/api/stats')).json();
  console.log('KLoad MongoDB:', stats.ok ? 'OK' : 'check database connection');
} catch {
  console.warn('KLoad startup check failed. Review server status.');
}
