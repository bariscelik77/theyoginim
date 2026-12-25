// Serves the site at https://theyoginim.pages.dev (Cloudflare Pages project "theyoginim").
// It reads every page live from GitHub Pages, so a merge to main shows up here without a new deploy.
// Only a change to this file needs one: npx wrangler pages deploy cloudflare --project-name theyoginim --branch main
const ORIGIN = 'https://bariscelik77.github.io';
const BASE = '/theyoginim';

export default {
  async fetch(request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const url = new URL(request.url);
    const upstream = await fetch(ORIGIN + BASE + url.pathname + url.search, {
      method: request.method,
      headers: request.headers,
      redirect: 'manual',
    });

    // GitHub answers a folder without its final slash (/video) with a redirect to its own address.
    const location = upstream.headers.get('Location');
    if (!location) return upstream;
    const target = new URL(location, ORIGIN + BASE + url.pathname);
    const headers = new Headers(upstream.headers);
    if (target.host === new URL(ORIGIN).host && target.pathname.startsWith(BASE + '/')) {
      headers.set('Location', url.origin + target.pathname.slice(BASE.length) + target.search);
    }
    return new Response(null, { status: upstream.status, headers });
  },
};
