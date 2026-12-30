'use strict';

const path = require('path');
const fs = require('fs');

const DEFAULT_SITE_URL = process.env.SITE_URL || 'https://dxsportz.com';
const SITE_NAME = 'DX SPORTS';
const TWITTER_HANDLE = '@DXSportsbr';
const DEFAULT_OG_IMAGE = process.env.DEFAULT_OG_IMAGE || `${DEFAULT_SITE_URL}/og-default.png`;
const DEFAULT_OG_IMAGE_TYPE = 'image/png';

/**
 * Determine dynamic base URL based on incoming request if available.
 */
function getBaseUrl(req) {
  if (req) {
    const forwardedHost = req.get('x-forwarded-host');
    if (forwardedHost) {
      const proto = req.get('x-forwarded-proto') || 'https';
      const cleanHost = forwardedHost.split(',')[0].trim();
      return `${proto}://${cleanHost}`;
    }
    const host = req.get('host');
    if (host && !host.includes('onrender.com') && !host.includes('localhost:5000')) {
      const isSecure = req.secure || req.get('x-forwarded-proto') === 'https';
      const protocol = isSecure ? 'https' : (process.env.NODE_ENV === 'production' ? 'https' : (req.protocol || 'http'));
      return `${protocol}://${host}`;
    }
  }
  return DEFAULT_SITE_URL;
}

/**
 * Read the <script> and <link rel="stylesheet"> asset tags from the built
 * frontend index.html so we can embed the correct hashed filenames in our
 * server-rendered meta pages.
 */
let _cachedAssetTags = null;
function getAssetTags() {
  if (_cachedAssetTags) return _cachedAssetTags;
  try {
    const builtHtml = fs.readFileSync(
      path.join(__dirname, '../../public/index.html'),
      'utf8'
    );
    const scriptMatches = [...builtHtml.matchAll(/<script[^>]+src="([^"]+)"[^>]*><\/script>/g)];
    const linkMatches = [...builtHtml.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"[^>]*>/g)];

    const scripts = scriptMatches.map(m => `  <script type="module" crossorigin src="${m[1]}"></script>`).join('\n');
    const links = linkMatches.map(m => `  <link rel="stylesheet" crossorigin href="${m[1]}" />`).join('\n');
    _cachedAssetTags = { scripts, links };
  } catch (e) {
    _cachedAssetTags = { scripts: '  <script type="module" src="/src/main.jsx"></script>', links: '' };
  }
  return _cachedAssetTags;
}

/**
 * Determine MIME type from image URL extension or Cloudinary format transform.
 */
function getMimeType(url) {
  if (!url) return DEFAULT_OG_IMAGE_TYPE;
  if (/\/f_jpg\b/i.test(url) || /[?&]fm=jpe?g\b/i.test(url)) return 'image/jpeg';
  if (/\/f_png\b/i.test(url) || /[?&]fm=png\b/i.test(url)) return 'image/png';
  if (/\/f_webp\b/i.test(url) || /[?&]fm=webp\b/i.test(url)) return 'image/webp';
  const ext = url.split('?')[0].split('.').pop().toLowerCase();
  const map = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
    svg: 'image/svg+xml'
  };
  return map[ext] || 'image/jpeg';
}

/**
 * Strip HTML tags/scripts, decode HTML entities, collapse whitespace, and truncate cleanly.
 */
function toPlainText(html, maxLen = 220) {
  if (!html || typeof html !== 'string') return '';
  let text = html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<\/(p|div|li|br|h[1-6]|blockquote)>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&rdquo;|&ldquo;/gi, '"')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '...')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code) || 32))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16) || 32))
    .replace(/\s+/g, ' ')
    .trim();

  if (!maxLen || text.length <= maxLen) return text;
  const sliced = text.slice(0, maxLen).trim();
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[.,;:!?-]+$/, '')}...`;
}

/**
 * Build a rich preview description for news cards from summary and body content.
 */
function buildArticlePreviewText(post, maxLen = 220) {
  if (!post) return '';
  const summaryText = toPlainText(post.summary || '', 300);
  const contentText = toPlainText(post.content || '', 600);

  let combined = '';
  if (summaryText.length >= 110) {
    combined = summaryText;
  } else if (summaryText && contentText) {
    combined = contentText.toLowerCase().startsWith(summaryText.toLowerCase())
      ? contentText
      : `${summaryText} — ${contentText}`;
  } else {
    combined = summaryText || contentText || post.title || '';
  }

  return toPlainText(combined, maxLen);
}

/**
 * Ensure an image URL is absolute HTTPS and optimized for social sharing cards.
 */
function toAbsoluteImageUrl(url, baseUrl = DEFAULT_SITE_URL) {
  if (!url || typeof url !== 'string') return DEFAULT_OG_IMAGE;
  let clean = url.trim();
  if (!clean || clean.startsWith('data:')) return DEFAULT_OG_IMAGE;

  // Upgrade http:// to https:// (WhatsApp, Twitter, Facebook require secure images)
  if (clean.startsWith('http://')) {
    clean = 'https://' + clean.slice(7);
  }

  // Optimize Cloudinary images for social cards: 1200x630 JPEG < 300KB
  if (clean.includes('res.cloudinary.com') && clean.includes('/image/upload/') && !clean.includes('w_') && !clean.includes('c_fill')) {
    clean = clean.replace('/image/upload/', '/image/upload/c_fill,w_1200,h_630,q_auto,f_jpg/');
  }

  if (clean.startsWith('https://')) return clean;
  if (clean.startsWith('//')) return `https:${clean}`;
  if (clean.startsWith('/')) return `${baseUrl}${clean}`;
  return `${baseUrl}/${clean}`;
}

/**
 * Resolve an article's cover image into an absolute crawlable HTTPS URL, MIME type,
 * and whether its dimensions are guaranteed 1200x630.
 */
function resolvePostOgImage(post, baseUrl = DEFAULT_SITE_URL) {
  const raw = String(post?.coverImage || post?.image || '').trim();
  if (!raw) {
    return { url: DEFAULT_OG_IMAGE, mimeType: DEFAULT_OG_IMAGE_TYPE, is1200x630: true };
  }

  const dataMatch = raw.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,/i);
  if (dataMatch) {
    const slugOrId = post?.slug || (post?._id ? String(post._id) : '');
    if (slugOrId) {
      return {
        url: `${baseUrl}/og/post/${encodeURIComponent(slugOrId)}`,
        mimeType: dataMatch[1],
        is1200x630: false
      };
    }
    return { url: DEFAULT_OG_IMAGE, mimeType: DEFAULT_OG_IMAGE_TYPE, is1200x630: true };
  }

  const absUrl = toAbsoluteImageUrl(raw, baseUrl);
  const is1200x630 =
    absUrl === DEFAULT_OG_IMAGE ||
    (/res\.cloudinary\.com/.test(absUrl) && /w_1200/.test(absUrl) && /h_630/.test(absUrl));

  return {
    url: absUrl,
    mimeType: getMimeType(absUrl),
    is1200x630
  };
}

/**
 * Safely escape a string for use inside an HTML attribute or text node.
 */
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Escape a string for embedding inside a JSON-LD <script> block.
 */
function escapeJsonLd(str) {
  if (!str) return '';
  return String(str)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

const DEFAULT_KEYWORDS = 'Nigerian sport, Nigerian sports, Nigeria sports news, NPFL, Nigeria Premier Football League, NPFL standings, NPFL live scores, Super Eagles, Nigerian football, DX Sports, DXSportsbr, African football';

function buildBreadcrumbLd(items = [], baseUrl = DEFAULT_SITE_URL) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.name,
      item: item.url.startsWith('http') ? item.url : `${baseUrl}${item.url}`
    }))
  };
}

function buildCoreOrgSchemas(baseUrl) {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: SITE_NAME,
      alternateName: ['DX Sport', 'DX Sports Nigeria'],
      url: `${baseUrl}/`,
      inLanguage: 'en-NG',
      potentialAction: {
        '@type': 'SearchAction',
        target: `${baseUrl}/news?q={search_term_string}`,
        'query-input': 'required name=search_term_string'
      }
    },
    {
      '@context': 'https://schema.org',
      '@type': 'NewsMediaOrganization',
      name: SITE_NAME,
      url: `${baseUrl}/`,
      logo: {
        '@type': 'ImageObject',
        url: DEFAULT_OG_IMAGE,
        width: 1200,
        height: 630
      },
      areaServed: {
        '@type': 'Country',
        name: 'Nigeria'
      },
      sameAs: [
        'https://www.facebook.com/DXSportsbr/',
        'https://x.com/DXSportsbr',
        'https://www.youtube.com/channel/UCKTdgZGovXp1D2pdu-G7taQ'
      ]
    }
  ];
}

function buildCrawlerNavHtml(baseUrl) {
  return `<nav aria-label="Primary Navigation">
      <a href="${baseUrl}/">Home</a> |
      <a href="${baseUrl}/npfl">NPFL</a> |
      <a href="${baseUrl}/news">Nigerian Football News</a> |
      <a href="${baseUrl}/fixtures">Live Scores &amp; Fixtures</a> |
      <a href="${baseUrl}/table">NPFL Standings</a> |
      <a href="${baseUrl}/media">Sports Media</a> |
      <a href="${baseUrl}/academy">DX Football Academy</a>
    </nav>`;
}

/**
 * Render standard HTML layout with rich SEO meta tags, Schema.org JSON-LD, and crawler-friendly SSR content.
 */
function renderHtmlShell({
  pageTitle,
  description,
  canonicalUrl,
  keywords = DEFAULT_KEYWORDS,
  ogType = 'website',
  ogImage,
  ogImageType = 'image/png',
  ogImageIs1200x630 = true,
  author = SITE_NAME,
  jsonLd = null,
  initialRoute = null,
  extraMeta = '',
  ssrBodyHtml = ''
}) {
  const { scripts, links } = getAssetTags();
  const schemas = Array.isArray(jsonLd) ? jsonLd : (jsonLd ? [jsonLd] : []);
  const jsonLdBlock = schemas.length > 0
    ? schemas
        .map((schema) => `  <script type="application/ld+json">\n${escapeJsonLd(JSON.stringify(schema, null, 2))}\n  </script>`)
        .join('\n')
    : '';

  const initialRouteScript = initialRoute
    ? `  <script>
    window.__DX_INITIAL_ROUTE__ = ${JSON.stringify(initialRoute)};
    window.__DX_INITIAL_SLUG__ = ${initialRoute.slug ? JSON.stringify(initialRoute.slug) : 'null'};
  </script>`
    : `  <script>window.__DX_INITIAL_ROUTE__ = null; window.__DX_INITIAL_SLUG__ = null;</script>`;

  const ogDimensionsBlock = ogImageIs1200x630
    ? `  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />\n`
    : '';

  return `<!DOCTYPE html>
<html lang="en-NG">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0" />

  <!-- Primary SEO -->
  <title>${pageTitle}</title>
  <meta name="title" content="${pageTitle}" />
  <meta name="description" content="${description}" />
  <meta name="keywords" content="${escapeHtml(keywords)}" />
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />
  <meta name="googlebot" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1" />
  <meta name="author" content="${escapeHtml(author)}" />
  <meta name="theme-color" content="#000b3d" />
  <meta name="geo.region" content="NG" />
  <meta name="geo.placename" content="Nigeria" />
  <meta http-equiv="content-language" content="en-NG" />
  <link rel="canonical" href="${canonicalUrl}" />
  <link rel="alternate" hreflang="en-NG" href="${canonicalUrl}" />
  <link rel="alternate" hreflang="en" href="${canonicalUrl}" />

  <!-- Microdata for WhatsApp / Telegram / iMessage -->
  <meta itemprop="name" content="${pageTitle}" />
  <meta itemprop="description" content="${description}" />
  <meta itemprop="image" content="${ogImage}" />

  <!-- Open Graph / Facebook / WhatsApp / LinkedIn / Telegram / Messenger -->
  <meta property="og:type" content="${ogType}" />
  <meta property="og:site_name" content="${SITE_NAME}" />
  <meta property="og:url" content="${canonicalUrl}" />
  <meta property="og:title" content="${pageTitle}" />
  <meta property="og:description" content="${description}" />
  <meta property="og:image" content="${ogImage}" />
  <meta property="og:image:url" content="${ogImage}" />
  <meta property="og:image:secure_url" content="${ogImage}" />
  <meta property="og:image:type" content="${ogImageType}" />
${ogDimensionsBlock}  <meta property="og:image:alt" content="${pageTitle}" />
  <meta property="og:locale" content="en_NG" />
  <meta property="og:locale:alternate" content="en_US" />

${extraMeta}

  <!-- X / Twitter Card -->
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:site" content="${TWITTER_HANDLE}" />
  <meta name="twitter:creator" content="${TWITTER_HANDLE}" />
  <meta name="twitter:title" content="${pageTitle}" />
  <meta name="twitter:description" content="${description}" />
  <meta name="twitter:image" content="${ogImage}" />
  <meta name="twitter:image:src" content="${ogImage}" />
  <meta name="twitter:image:alt" content="${pageTitle}" />
  <meta name="twitter:url" content="${canonicalUrl}" />
  <meta name="twitter:domain" content="dxsportz.com" />

  <!-- Favicon -->
  <link rel="icon" type="image/png" href="/og-default.png" />
  <link rel="apple-touch-icon" href="/og-default.png" />

  <!-- Schema.org JSON-LD -->
${jsonLdBlock}

  <!-- Initial routing state for client React SPA -->
${initialRouteScript}

  <!-- Google Fonts -->
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&family=Outfit:wght@500;600;700;800;900&display=swap" rel="stylesheet" />

  <!-- React SPA assets -->
${links}
</head>
<body>
  <div id="root">${ssrBodyHtml}</div>
${scripts}
</body>
</html>`;
}

/**
 * 0. Homepage Meta HTML Generator
 */
function generateHomeMetaHtml({ posts = [], standings = [], matches = [] } = {}, req = null) {
  const baseUrl = getBaseUrl(req);
  const canonicalUrl = `${baseUrl}/`;
  const pageTitle = `${SITE_NAME} — Nigerian Sports Hub | NPFL Live Scores, Super Eagles &amp; Football News`;
  const description = 'DX Sports is Nigeria&#39;s premier sports and football portal — live NPFL scores, official Nigeria Premier Football League standings, Super Eagles updates, Nigerian sports news, transfer exclusives, and match highlights.';

  const newsListHtml = posts.slice(0, 8).map((p) =>
    `<li><a href="${baseUrl}/news/${encodeURIComponent(p.slug)}">${escapeHtml(p.title)}</a></li>`
  ).join('');

  const standingsHtml = standings.slice(0, 10).map((s, idx) => {
    const teamName = s.team?.name || s.team?.shortName || 'Club';
    return `<li>#${s.position || idx + 1} ${escapeHtml(teamName)} — ${s.points ?? 0} pts (${s.played ?? 0} P)</li>`;
  }).join('');

  const matchesHtml = matches.slice(0, 6).map((m) => {
    const home = m.homeTeam?.name || m.homeTeam?.shortName || 'Home';
    const away = m.awayTeam?.name || m.awayTeam?.shortName || 'Away';
    return `<li><a href="${baseUrl}/match/${encodeURIComponent(String(m._id))}">${escapeHtml(home)} vs ${escapeHtml(away)} (${escapeHtml(m.status || 'UPCOMING')})</a></li>`;
  }).join('');

  const ssrBodyHtml = `<main style="background:#000726;color:#fff;font-family:Inter,sans-serif;padding:24px;max-width:1100px;margin:0 auto;">
    <header><h1>DX SPORTS — Nigerian Sports, NPFL Live Scores &amp; Football News</h1>${buildCrawlerNavHtml(baseUrl)}</header>
    <p>Follow live Nigerian sport updates, Nigeria Premier Football League (NPFL) fixtures and standings, Super Eagles headlines, and breaking football news.</p>
    ${matchesHtml ? `<section><h2>Live &amp; Upcoming Football Matches</h2><ul>${matchesHtml}</ul></section>` : ''}
    ${newsListHtml ? `<section><h2>Latest Nigerian Sports &amp; Football News</h2><ul>${newsListHtml}</ul></section>` : ''}
    ${standingsHtml ? `<section><h2>Nigeria Premier Football League (NPFL) Standings</h2><ol>${standingsHtml}</ol></section>` : ''}
  </main>`;

  return renderHtmlShell({
    pageTitle,
    description,
    canonicalUrl,
    ogType: 'website',
    ogImage: DEFAULT_OG_IMAGE,
    ogImageType: DEFAULT_OG_IMAGE_TYPE,
    author: SITE_NAME,
    jsonLd: [
      ...buildCoreOrgSchemas(baseUrl),
      {
        '@context': 'https://schema.org',
        '@type': 'SportsOrganization',
        name: 'DX SPORTS — Nigerian Football & NPFL Portal',
        sport: 'Soccer',
        url: `${baseUrl}/npfl`,
        location: { '@type': 'Country', name: 'Nigeria' }
      }
    ],
    initialRoute: null,
    ssrBodyHtml
  });
}

/**
 * 1. News Article Meta HTML Generator
 */
function generateMetaHtml(post, slug, req = null, options = {}) {
  const baseUrl = getBaseUrl(req);
  const isArticle = !!post;
  if (!isArticle && !slug) {
    return generateHomeMetaHtml({}, req);
  }

  const encodedSlug = isArticle && post.slug ? encodeURIComponent(post.slug) : '';
  const defaultArticlePath = encodedSlug ? `/news/${encodedSlug}` : '/';
  const routePath = isArticle
    ? (options.canonicalPath || defaultArticlePath)
    : '/';
  const canonicalUrl = `${baseUrl}${routePath.startsWith('/') ? routePath : `/${routePath}`}`;

  const pageTitle = isArticle
    ? `${escapeHtml(post.title)} | ${SITE_NAME}`
    : `${SITE_NAME} — Nigerian Sports Hub | NPFL Live Scores, Super Eagles &amp; Football News`;

  const rawDescription = isArticle
    ? buildArticlePreviewText(post, 220)
    : 'DX Sports is Nigeria\'s premier sports and football portal — live NPFL scores, official Nigeria Premier Football League standings, Super Eagles updates, and breaking Nigerian sports news.';
  const description = escapeHtml(rawDescription.slice(0, 300));

  const resolvedImg = isArticle
    ? resolvePostOgImage(post, baseUrl)
    : { url: DEFAULT_OG_IMAGE, mimeType: DEFAULT_OG_IMAGE_TYPE, is1200x630: true };
  const ogImage = resolvedImg.url;
  const ogImageType = resolvedImg.mimeType;

  const authorName = isArticle && post.author
    ? (post.author.name || SITE_NAME)
    : SITE_NAME;

  const publishedTime = isArticle && post.createdAt ? new Date(post.createdAt).toISOString() : '';
  const modifiedTime = isArticle && post.updatedAt ? new Date(post.updatedAt).toISOString() : '';

  const category = isArticle ? (post.category || 'News') : '';
  const tags = isArticle && Array.isArray(post.tags) ? post.tags : [];
  const tagMetas = tags.map(t => `  <meta property="article:tag" content="${escapeHtml(t)}" />`).join('\n');

  const extraMeta = isArticle ? `  <meta property="article:published_time" content="${publishedTime}" />
  <meta property="article:modified_time" content="${modifiedTime || publishedTime}" />
  <meta property="article:author" content="${escapeHtml(authorName)}" />
  <meta property="article:section" content="${escapeHtml(category)}" />
${tagMetas}` : '';

  const keywords = isArticle
    ? [post.title, post.category, 'Nigerian sport', 'Nigerian football', 'NPFL', ...tags].filter(Boolean).join(', ')
    : DEFAULT_KEYWORDS;

  const isNpflArticle = routePath.startsWith('/npfl');
  const jsonLd = isArticle
    ? [
        ...buildCoreOrgSchemas(baseUrl),
        buildBreadcrumbLd([
          { name: 'Home', url: '/' },
          ...(isNpflArticle
            ? [{ name: 'NPFL', url: '/npfl' }, { name: 'NPFL News', url: '/npfl/news' }]
            : [{ name: 'News', url: '/news' }]),
          { name: post.title, url: routePath }
        ], baseUrl),
        {
          '@context': 'https://schema.org',
          '@type': 'NewsArticle',
          headline: post.title,
          description: rawDescription.slice(0, 300),
          image: [ogImage],
          datePublished: publishedTime,
          dateModified: modifiedTime || publishedTime,
          inLanguage: 'en-NG',
          author: {
            '@type': 'Person',
            name: authorName
          },
          publisher: {
            '@type': 'Organization',
            name: SITE_NAME,
            logo: {
              '@type': 'ImageObject',
              url: DEFAULT_OG_IMAGE
            }
          },
          mainEntityOfPage: {
            '@type': 'WebPage',
            '@id': canonicalUrl
          }
        }
      ]
    : buildCoreOrgSchemas(baseUrl);

  const ssrBodyHtml = isArticle
    ? `<article style="background:#000726;color:#fff;font-family:Inter,sans-serif;padding:24px;max-width:900px;margin:0 auto;">
        <header>${buildCrawlerNavHtml(baseUrl)}<h1>${escapeHtml(post.title)}</h1></header>
        <p>${escapeHtml(rawDescription)}</p>
        <div>${escapeHtml(toPlainText(post.content, 1200))}</div>
      </article>`
    : '';

  return renderHtmlShell({
    pageTitle,
    description,
    canonicalUrl,
    keywords,
    ogType: isArticle ? 'article' : 'website',
    ogImage,
    ogImageType,
    ogImageIs1200x630: resolvedImg.is1200x630,
    author: authorName,
    jsonLd,
    initialRoute: isArticle ? { type: isNpflArticle ? 'NPFL' : 'NEWS', slug: post.slug } : null,
    extraMeta,
    ssrBodyHtml
  });
}

/**
 * 2. Fixture / Match Meta HTML Generator
 */
function generateFixtureMetaHtml(match, matchId, req = null) {
  const baseUrl = getBaseUrl(req);
  if (!match) {
    return generateFixturesCenterMetaHtml(req);
  }

  const homeTeamName = match.homeTeam?.name || 'Home Team';
  const awayTeamName = match.awayTeam?.name || 'Away Team';
  const leagueName = match.league?.name || match.league?.code || 'Football Match';

  let statusText = '';
  if (match.status === 'LIVE') {
    statusText = `[LIVE ${match.currentMinute}'] ${match.homeScore} - ${match.awayScore}`;
  } else if (match.status === 'FINISHED' || match.status === 'COMPLETED') {
    statusText = `[FT: ${match.homeScore} - ${match.awayScore}]`;
  } else {
    statusText = 'Live Match Fixture';
  }

  const pageTitle = `${homeTeamName} vs ${awayTeamName} ${statusText} | ${leagueName} | ${SITE_NAME}`;

  const formattedDate = match.matchDate ? new Date(match.matchDate).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  }) : 'Upcoming Match';

  const venueText = match.venue ? ` at ${match.venue}` : '';
  const description = match.status === 'FINISHED' || match.status === 'COMPLETED'
    ? `Full-time match result: ${homeTeamName} ${match.homeScore} - ${match.awayScore} ${awayTeamName} in ${leagueName}${venueText}. View match details, timeline, and highlights on DX SPORTS.`
    : `Match preview & live updates for ${homeTeamName} vs ${awayTeamName} in ${leagueName} on ${formattedDate}${venueText}. Follow live Nigerian football scores and stats on DX SPORTS.`;

  const matchImage = match.homeTeam?.logo
    ? toAbsoluteImageUrl(match.homeTeam.logo, baseUrl)
    : (match.awayTeam?.logo ? toAbsoluteImageUrl(match.awayTeam.logo, baseUrl) : DEFAULT_OG_IMAGE);

  const canonicalUrl = `${baseUrl}/match/${match._id}`;

  const jsonLd = [
    ...buildCoreOrgSchemas(baseUrl),
    buildBreadcrumbLd([
      { name: 'Home', url: '/' },
      { name: 'Fixtures & Scores', url: '/fixtures' },
      { name: `${homeTeamName} vs ${awayTeamName}`, url: `/match/${match._id}` }
    ], baseUrl),
    {
      '@context': 'https://schema.org',
      '@type': 'SportsEvent',
      name: `${homeTeamName} vs ${awayTeamName}`,
      sport: 'Soccer',
      startDate: match.matchDate ? new Date(match.matchDate).toISOString() : new Date().toISOString(),
      eventStatus: match.status === 'CANCELLED'
        ? 'https://schema.org/EventCancelled'
        : match.status === 'POSTPONED'
          ? 'https://schema.org/EventPostponed'
          : 'https://schema.org/EventScheduled',
      location: {
        '@type': 'Place',
        name: match.venue || `${homeTeamName} Home Ground`
      },
      homeTeam: {
        '@type': 'SportsTeam',
        name: homeTeamName
      },
      awayTeam: {
        '@type': 'SportsTeam',
        name: awayTeamName
      },
      organizer: {
        '@type': 'Organization',
        name: leagueName,
        url: baseUrl
      }
    }
  ];

  const ssrBodyHtml = `<main style="background:#000726;color:#fff;font-family:Inter,sans-serif;padding:24px;max-width:900px;margin:0 auto;">
    ${buildCrawlerNavHtml(baseUrl)}
    <h1>${escapeHtml(homeTeamName)} vs ${escapeHtml(awayTeamName)} — ${escapeHtml(leagueName)}</h1>
    <p>${escapeHtml(description)}</p>
  </main>`;

  return renderHtmlShell({
    pageTitle: escapeHtml(pageTitle),
    description: escapeHtml(description),
    canonicalUrl,
    keywords: `${homeTeamName}, ${awayTeamName}, ${leagueName}, Nigerian sport, NPFL live scores, DX Sports`,
    ogType: 'website',
    ogImage: matchImage,
    ogImageType: getMimeType(matchImage),
    author: SITE_NAME,
    jsonLd,
    initialRoute: { type: 'FIXTURE', matchId: String(match._id) },
    ssrBodyHtml
  });
}

/**
 * 3. General Fixtures Center Meta HTML Generator
 */
function generateFixturesCenterMetaHtml(req = null) {
  const baseUrl = getBaseUrl(req);
  const pageTitle = `Live Football Fixtures, Nigerian Sports Scores &amp; Results | ${SITE_NAME}`;
  const description = 'Follow live NPFL scores, Nigerian football fixtures, Premier League, Champions League kick-off times, and real-time results on DX SPORTS.';
  const canonicalUrl = `${baseUrl}/fixtures`;

  const jsonLd = [
    ...buildCoreOrgSchemas(baseUrl),
    buildBreadcrumbLd([
      { name: 'Home', url: '/' },
      { name: 'Fixtures & Scores', url: '/fixtures' }
    ], baseUrl),
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: pageTitle,
      url: canonicalUrl,
      description
    }
  ];

  const ssrBodyHtml = `<main style="background:#000726;color:#fff;font-family:Inter,sans-serif;padding:24px;max-width:900px;margin:0 auto;">
    ${buildCrawlerNavHtml(baseUrl)}
    <h1>Live Nigerian Football Fixtures, Scores &amp; Results</h1>
    <p>${escapeHtml(description)}</p>
  </main>`;

  return renderHtmlShell({
    pageTitle,
    description,
    canonicalUrl,
    ogType: 'website',
    ogImage: DEFAULT_OG_IMAGE,
    ogImageType: DEFAULT_OG_IMAGE_TYPE,
    author: SITE_NAME,
    jsonLd,
    initialRoute: { type: 'FIXTURES' },
    ssrBodyHtml
  });
}

/**
 * 4. League Standings & Table Meta HTML Generator
 */
function generateTableMetaHtml(standings = [], league = null, req = null) {
  const baseUrl = getBaseUrl(req);
  const leagueName = league?.name || league?.code || 'NPFL';
  const pageTitle = `Official ${leagueName} League Table &amp; Standings | ${SITE_NAME}`;

  let topSummary = '';
  if (Array.isArray(standings) && standings.length > 0) {
    const leader = standings[0]?.team?.name || standings[0]?.team?.shortName || 'Leader';
    const leaderPts = standings[0]?.points || 0;
    topSummary = ` Currently topped by ${leader} with ${leaderPts} points.`;
  }

  const description = `Check current ${leagueName} Nigerian football standings, points table, matches played, goal differences, form guide, and league rankings on DX SPORTS.${topSummary}`;
  const canonicalUrl = `${baseUrl}/table`;

  const jsonLd = [
    ...buildCoreOrgSchemas(baseUrl),
    buildBreadcrumbLd([
      { name: 'Home', url: '/' },
      { name: 'NPFL Standings', url: '/table' }
    ], baseUrl),
    {
      '@context': 'https://schema.org',
      '@type': 'SportsOrganization',
      name: `${leagueName} Standings - ${SITE_NAME}`,
      sport: 'Soccer',
      url: canonicalUrl,
      logo: DEFAULT_OG_IMAGE,
      description
    }
  ];

  const standingsHtml = standings.slice(0, 20).map((s, idx) => {
    const teamName = s.team?.name || s.team?.shortName || 'Club';
    return `<li>#${s.position || idx + 1} ${escapeHtml(teamName)} — P:${s.played ?? 0} W:${s.won ?? 0} D:${s.drawn ?? 0} L:${s.lost ?? 0} GD:${s.goalDifference ?? 0} PTS:${s.points ?? 0}</li>`;
  }).join('');

  const ssrBodyHtml = `<main style="background:#000726;color:#fff;font-family:Inter,sans-serif;padding:24px;max-width:900px;margin:0 auto;">
    ${buildCrawlerNavHtml(baseUrl)}
    <h1>Official ${escapeHtml(leagueName)} Standings &amp; Table</h1>
    <p>${escapeHtml(description)}</p>
    ${standingsHtml ? `<ol>${standingsHtml}</ol>` : ''}
  </main>`;

  return renderHtmlShell({
    pageTitle,
    description,
    canonicalUrl,
    ogType: 'website',
    ogImage: DEFAULT_OG_IMAGE,
    ogImageType: DEFAULT_OG_IMAGE_TYPE,
    author: SITE_NAME,
    jsonLd,
    initialRoute: { type: 'TABLE' },
    ssrBodyHtml
  });
}

/**
 * 5. General News Hub Meta HTML Generator
 */
function generateNewsHubMetaHtml(req = null, posts = []) {
  const baseUrl = getBaseUrl(req);
  const pageTitle = `Latest Nigerian Sports News, NPFL Updates &amp; Super Eagles | ${SITE_NAME}`;
  const description = 'Read the latest Nigerian sports news, NPFL match reports, Super Eagles headlines, Nigerian athletes abroad, and transfer exclusives on DX SPORTS.';
  const canonicalUrl = `${baseUrl}/news`;

  const jsonLd = [
    ...buildCoreOrgSchemas(baseUrl),
    buildBreadcrumbLd([
      { name: 'Home', url: '/' },
      { name: 'News', url: '/news' }
    ], baseUrl),
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: `${SITE_NAME} - Nigerian Sports News Hub`,
      url: canonicalUrl,
      description
    }
  ];

  const listHtml = Array.isArray(posts) && posts.length > 0
    ? `<ul>${posts.slice(0, 12).map((p) => `<li><a href="${baseUrl}/news/${encodeURIComponent(p.slug)}">${escapeHtml(p.title)}</a></li>`).join('')}</ul>`
    : '';

  const ssrBodyHtml = `<main style="background:#000726;color:#fff;font-family:Inter,sans-serif;padding:24px;max-width:900px;margin:0 auto;">
    ${buildCrawlerNavHtml(baseUrl)}
    <h1>Latest Nigerian Sports &amp; Football News</h1>
    <p>${escapeHtml(description)}</p>
    ${listHtml}
  </main>`;

  return renderHtmlShell({
    pageTitle,
    description,
    canonicalUrl,
    ogType: 'website',
    ogImage: DEFAULT_OG_IMAGE,
    ogImageType: DEFAULT_OG_IMAGE_TYPE,
    author: SITE_NAME,
    jsonLd,
    initialRoute: { type: 'NEWS' },
    ssrBodyHtml
  });
}

/**
 * 6. Dedicated NPFL Hub Meta HTML Generator
 */
function generateNpflMetaHtml(standings = [], league = null, req = null, matches = [], subPath = '/npfl') {
  const baseUrl = getBaseUrl(req);
  const season = league?.season || '2026/2027';
  const pageTitle = `NPFL — Nigeria Premier Football League (${season}) Live Scores, Table &amp; Fixtures | ${SITE_NAME}`;

  let topSummary = '';
  if (Array.isArray(standings) && standings.length > 0) {
    const leader = standings[0]?.team?.name || standings[0]?.team?.shortName || 'Leader';
    const leaderPts = standings[0]?.points || 0;
    topSummary = ` Current leader: ${leader} (${leaderPts} pts).`;
  }

  const description = `Dedicated Nigeria Premier Football League (NPFL) hub on DX SPORTS: live NPFL scores, official ${season} league table, fixtures, results, and match details.${topSummary}`;
  const canonicalUrl = `${baseUrl}${subPath && subPath.startsWith('/npfl') ? subPath : '/npfl'}`;

  const jsonLd = [
    ...buildCoreOrgSchemas(baseUrl),
    buildBreadcrumbLd([
      { name: 'Home', url: '/' },
      { name: 'NPFL', url: '/npfl' }
    ], baseUrl),
    {
      '@context': 'https://schema.org',
      '@type': 'SportsOrganization',
      name: `Nigeria Premier Football League (NPFL) - ${SITE_NAME}`,
      sport: 'Soccer',
      url: canonicalUrl,
      logo: league?.logo ? toAbsoluteImageUrl(league.logo, baseUrl) : DEFAULT_OG_IMAGE,
      location: { '@type': 'Country', name: 'Nigeria' },
      description
    }
  ];

  const standingsHtml = standings.slice(0, 20).map((s, idx) => {
    const teamName = s.team?.name || s.team?.shortName || 'Club';
    return `<li>#${s.position || idx + 1} ${escapeHtml(teamName)} — ${s.points ?? 0} pts</li>`;
  }).join('');

  const matchesHtml = Array.isArray(matches) && matches.length > 0
    ? `<ul>${matches.slice(0, 10).map((m) => {
        const home = m.homeTeam?.name || m.homeTeam?.shortName || 'Home';
        const away = m.awayTeam?.name || m.awayTeam?.shortName || 'Away';
        return `<li><a href="${baseUrl}/match/${encodeURIComponent(String(m._id))}">${escapeHtml(home)} vs ${escapeHtml(away)} (${escapeHtml(m.status || 'UPCOMING')})</a></li>`;
      }).join('')}</ul>`
    : '';

  const ssrBodyHtml = `<main style="background:#000726;color:#fff;font-family:Inter,sans-serif;padding:24px;max-width:1000px;margin:0 auto;">
    ${buildCrawlerNavHtml(baseUrl)}
    <h1>Nigeria Premier Football League (NPFL) — ${escapeHtml(season)}</h1>
    <p>${escapeHtml(description)}</p>
    ${matchesHtml ? `<section><h2>NPFL Fixtures &amp; Results</h2>${matchesHtml}</section>` : ''}
    ${standingsHtml ? `<section><h2>NPFL League Table</h2><ol>${standingsHtml}</ol></section>` : ''}
  </main>`;

  return renderHtmlShell({
    pageTitle: escapeHtml(pageTitle),
    description: escapeHtml(description),
    canonicalUrl,
    keywords: `NPFL, Nigeria Premier Football League, NPFL table ${season}, NPFL live scores, NPFL fixtures, Nigerian football, DX Sports`,
    ogType: 'website',
    ogImage: league?.logo ? toAbsoluteImageUrl(league.logo, baseUrl) : DEFAULT_OG_IMAGE,
    ogImageType: DEFAULT_OG_IMAGE_TYPE,
    author: SITE_NAME,
    jsonLd,
    initialRoute: { type: 'NPFL' },
    ssrBodyHtml
  });
}

/**
 * 7. Sports Media & Highlights Meta HTML Generator
 */
function generateMediaMetaHtml(req = null) {
  const baseUrl = getBaseUrl(req);
  const pageTitle = `Nigerian Sports Photos, Highlights &amp; Media Gallery | ${SITE_NAME}`;
  const description = 'Explore Nigerian sports photography, Super Eagles matchday galleries, NPFL stadium moments, and football video highlights on DX SPORTS.';
  const canonicalUrl = `${baseUrl}/media`;

  const jsonLd = [
    ...buildCoreOrgSchemas(baseUrl),
    buildBreadcrumbLd([
      { name: 'Home', url: '/' },
      { name: 'Media', url: '/media' }
    ], baseUrl),
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: pageTitle,
      url: canonicalUrl,
      description
    }
  ];

  const ssrBodyHtml = `<main style="background:#000726;color:#fff;font-family:Inter,sans-serif;padding:24px;max-width:900px;margin:0 auto;">
    ${buildCrawlerNavHtml(baseUrl)}
    <h1>Nigerian Sports Media &amp; Highlights</h1>
    <p>${escapeHtml(description)}</p>
  </main>`;

  return renderHtmlShell({
    pageTitle,
    description,
    canonicalUrl,
    ogType: 'website',
    ogImage: DEFAULT_OG_IMAGE,
    ogImageType: DEFAULT_OG_IMAGE_TYPE,
    author: SITE_NAME,
    jsonLd,
    initialRoute: { type: 'MEDIA' },
    ssrBodyHtml
  });
}

function generateDefaultMetaHtml(req = null) {
  return generateHomeMetaHtml({}, req);
}

module.exports = {
  generateHomeMetaHtml,
  generateMetaHtml,
  generateNewsHubMetaHtml,
  generateFixtureMetaHtml,
  generateFixturesCenterMetaHtml,
  generateTableMetaHtml,
  generateNpflMetaHtml,
  generateMediaMetaHtml,
  generateDefaultMetaHtml,
  getBaseUrl
};
