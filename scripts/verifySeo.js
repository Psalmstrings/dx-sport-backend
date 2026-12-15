const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '../.env') });

const connectDB = require('../src/config/db');
const seedDatabase = require('../src/utils/seeder');
const metaRoutes = require('../src/routes/metaRoutes');

const app = express();
app.use(express.json());
app.use(cors());
app.use(metaRoutes);

let server;
let serverPort;

const getRaw = (reqPath) =>
  new Promise((resolve, reject) => {
    http.get(
      {
        hostname: '127.0.0.1',
        port: serverPort,
        path: reqPath
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      }
    ).on('error', reject);
  });

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

async function runSeoVerification() {
  console.log('================================================================');
  console.log('             DX SPORT TECHNICAL & NIGERIAN SEO TESTS            ');
  console.log('================================================================');

  await connectDB();
  await seedDatabase();

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      serverPort = server.address().port;
      resolve();
    });
  });

  try {
    // 1. /robots.txt
    const robots = await getRaw('/robots.txt');
    assert(robots.status === 200, `/robots.txt returned ${robots.status}`);
    assert(robots.body.includes('Sitemap:'), '/robots.txt missing Sitemap directive');
    assert(robots.body.includes('/news-sitemap.xml'), '/robots.txt missing news-sitemap.xml');
    console.log('✓ Test 1 passed: /robots.txt serves valid directives & sitemap links.');

    // 2. /sitemap.xml
    const sitemap = await getRaw('/sitemap.xml');
    assert(sitemap.status === 200, `/sitemap.xml returned ${sitemap.status}`);
    assert(sitemap.headers['content-type'].includes('xml'), '/sitemap.xml missing XML content-type');
    assert(sitemap.body.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'), 'Invalid sitemap.xml root');
    assert(sitemap.body.includes('/npfl</loc>'), 'sitemap.xml missing /npfl');
    assert(sitemap.body.includes('/news</loc>'), 'sitemap.xml missing /news');
    assert(sitemap.body.includes('/fixtures</loc>'), 'sitemap.xml missing /fixtures');
    assert(sitemap.body.includes('/table</loc>'), 'sitemap.xml missing /table');
    console.log('✓ Test 2 passed: /sitemap.xml serves valid XML with all core routes & dynamic entries.');

    // 3. /news-sitemap.xml
    const newsSitemap = await getRaw('/news-sitemap.xml');
    assert(newsSitemap.status === 200, `/news-sitemap.xml returned ${newsSitemap.status}`);
    assert(newsSitemap.body.includes('xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"'), 'Invalid Google News sitemap schema');
    console.log('✓ Test 3 passed: /news-sitemap.xml serves valid Google News XML.');

    // 4. Core SSR routes
    for (const route of ['/', '/npfl', '/news', '/fixtures', '/table', '/media']) {
      const res = await getRaw(route);
      assert(res.status === 200, `${route} returned ${res.status}`);
      assert(res.body.includes('<html lang="en-NG">'), `${route} missing lang="en-NG"`);
      assert(res.body.includes('rel="canonical"'), `${route} missing canonical link`);
      assert(res.body.includes('application/ld+json'), `${route} missing JSON-LD structured data`);
      assert(res.body.includes('<h1>'), `${route} missing crawler SSR <h1> content`);
      assert(res.body.includes('og:locale" content="en_NG"'), `${route} missing og:locale en_NG`);
    }
    console.log('✓ Test 4 passed: /, /npfl, /news, /fixtures, /table, /media all serve rich Nigerian SEO HTML, canonicals, JSON-LD, and SSR <h1>.');

    console.log('\n🎉 ALL SEO VERIFICATION TESTS PASSED!');
  } finally {
    server.close();
  }
}

runSeoVerification()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n❌ SEO VERIFICATION FAILED:', err);
    if (server) server.close();
    process.exit(1);
  });
