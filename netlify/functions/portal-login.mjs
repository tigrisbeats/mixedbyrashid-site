import { login, verifyRequestOrigin } from '@netlify/identity';

function redirect(location, status = 303) {
  return new Response(null, {
    status,
    headers: { Location: location, 'Cache-Control': 'no-store' },
  });
}

export function portalLoginDestination(next) {
  const fallback = '/client';
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || /[\\\x00-\x20]/.test(next)) return fallback;
  const url = new URL(next, 'https://mixedbyrashid.invalid');
  if (url.origin !== 'https://mixedbyrashid.invalid' || !['/book','/client','/client-dashboard.html','/admin','/admin-dashboard.html','/mastering-lab','/mastering-lab/','/memberships','/memberships/','/studio-membership','/studio-membership/','/member-work','/member-work/','/owner','/owner/','/owner/recording/'].includes(url.pathname)) return fallback;
  return url.pathname + url.search + url.hash;
}

export default async (request) => {
  if (request.method !== 'POST') return redirect('/login?error=method', 303);

  try {
    verifyRequestOrigin(request);
    const form = await request.formData();
    const email = String(form.get('email') || '').trim();
    const password = String(form.get('password') || '');
    const next = String(form.get('next') || '/client');

    if (!email || !password) return redirect('/login?error=missing');

    await login(email, password);

    return redirect(portalLoginDestination(next));
  } catch (error) {
    const message = String(error?.message || '');
    console.error('portal-login', message || error);
    if (/confirm|verified|verification/i.test(message)) {
      return redirect('/verify-email?login=unconfirmed');
    }
    return redirect('/login?error=invalid');
  }
};

export const config = {
  path: '/api/portal-login',
};
