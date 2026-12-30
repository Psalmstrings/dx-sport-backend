'use strict';

const { getBaseUrl } = require('./metaGenerator');

function escapeXml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Generate robots.txt dynamically for the active host.
 */
function generateRobotsTxt(req = null) {
  const baseUrl = getBaseUrl(req);
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /admin/',
    '',
    `Sitemap: ${baseUrl}/sitemap.xml`,
    `Sitemap: ${baseUrl}/news-sitemap.xml`,
    ''
  ].join('\n');
}

/**
 * Generate dynamic XML sitemap covering core hubs, published articles, and match pages.
 */
function generateSitemapXml({ posts = [], matches = [] } = {}, req = null) {
  const baseUrl = getBaseUrl(req);
  const nowIso = new Date().toISOString();

  const staticRoutes = [
    { path: '/', changefreq: 'hourly', priority: '1.0', lastmod: nowIso },
    { path: '/npfl', changefreq: 'hourly', priority: '0.95', lastmod: nowIso },
    { path: '/npfl/news', changefreq: 'hourly', priority: '0.9', lastmod: nowIso },
    { path: '/npfl/fixtures', changefreq: 'hourly', priority: '0.9', lastmod: nowIso },
    { path: '/npfl/matches', changefreq: 'hourly', priority: '0.9', lastmod: nowIso },
    { path: '/npfl/table', changefreq: 'hourly', priority: '0.9', lastmod: nowIso },
    { path: '/npfl/clubs', changefreq: 'daily', priority: '0.85', lastmod: nowIso },
    { path: '/news', changefreq: 'hourly', priority: '0.9', lastmod: nowIso },
    { path: '/fixtures', changefreq: 'hourly', priority: '0.9', lastmod: nowIso },
    { path: '/table', changefreq: 'hourly', priority: '0.9', lastmod: nowIso },
    { path: '/media', changefreq: 'daily', priority: '0.75', lastmod: nowIso },
    { path: '/academy', changefreq: 'weekly', priority: '0.7', lastmod: nowIso }
  ];

  const urls = staticRoutes.map((r) => `  <url>
    <loc>${escapeXml(`${baseUrl}${r.path}`)}</loc>
    <lastmod>${escapeXml(r.lastmod)}</lastmod>
    <changefreq>${r.changefreq}</changefreq>
    <priority>${r.priority}</priority>
  </url>`);

  const seenSlugs = new Set();
  for (const post of posts) {
    if (!post || !post.slug || seenSlugs.has(post.slug)) continue;
    seenSlugs.add(post.slug);
    const lastmod = post.updatedAt || post.createdAt || nowIso;
    const lastmodIso = new Date(lastmod).toISOString();
    urls.push(`  <url>
    <loc>${escapeXml(`${baseUrl}/news/${encodeURIComponent(post.slug)}`)}</loc>
    <lastmod>${escapeXml(lastmodIso)}</lastmod>
    <changefreq>daily</changefreq>
    <priority>0.85</priority>
  </url>`);
  }

  const seenMatchIds = new Set();
  for (const match of matches) {
    if (!match || !match._id) continue;
    const idStr = String(match._id);
    if (seenMatchIds.has(idStr)) continue;
    seenMatchIds.add(idStr);
    const lastmod = match.updatedAt || match.matchDate || nowIso;
    const lastmodIso = new Date(lastmod).toISOString();
    const isLiveOrUpcoming = match.status === 'LIVE' || match.status === 'UPCOMING';
    urls.push(`  <url>
    <loc>${escapeXml(`${baseUrl}/match/${encodeURIComponent(idStr)}`)}</loc>
    <lastmod>${escapeXml(lastmodIso)}</lastmod>
    <changefreq>${isLiveOrUpcoming ? 'hourly' : 'weekly'}</changefreq>
    <priority>${isLiveOrUpcoming ? '0.8' : '0.65'}</priority>
  </url>`);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>`;
}

/**
 * Generate Google News XML Sitemap for recent published articles.
 */
function generateNewsSitemapXml(posts = [], req = null) {
  const baseUrl = getBaseUrl(req);
  const cutoff = Date.now() - 1000 * 60 * 60 * 24 * 30; // up to last 30 days (Google News uses recent articles)
  const recentPosts = posts.filter((p) => {
    if (!p || !p.slug || !p.title) return false;
    const ts = p.createdAt ? new Date(p.createdAt).getTime() : 0;
    return ts >= cutoff || posts.length <= 50;
  }).slice(0, 1000);

  const items = recentPosts.map((post) => {
    const pubDate = post.createdAt ? new Date(post.createdAt).toISOString() : new Date().toISOString();
    const keywords = [
      'Nigerian sport',
      'Nigerian football',
      'NPFL',
      'Super Eagles',
      post.category || 'Sports',
      ...(Array.isArray(post.tags) ? post.tags : [])
    ]
      .filter(Boolean)
      .slice(0, 10)
      .join(', ');

    return `  <url>
    <loc>${escapeXml(`${baseUrl}/news/${encodeURIComponent(post.slug)}`)}</loc>
    <news:news>
      <news:publication>
        <news:name>DX SPORTS</news:name>
        <news:language>en</news:language>
      </news:publication>
      <news:publication_date>${escapeXml(pubDate)}</news:publication_date>
      <news:title>${escapeXml(post.title)}</news:title>
      <news:keywords>${escapeXml(keywords)}</news:keywords>
    </news:news>
  </url>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
${items.join('\n')}
</urlset>`;
}

module.exports = {
  generateRobotsTxt,
  generateSitemapXml,
  generateNewsSitemapXml
};
