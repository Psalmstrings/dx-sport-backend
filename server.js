const path = require('path');
const zlib = require('zlib');
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

// Load environment variables
dotenv.config();

const connectDB = require('./src/config/db');
const seedDatabase = require('./src/utils/seeder');
const errorHandler = require('./src/middlewares/errorHandler');

// Route Imports
const authRoutes = require('./src/routes/authRoutes');
const adminRoutes = require('./src/routes/adminRoutes');
const postRoutes = require('./src/routes/postRoutes');
const mediaRoutes = require('./src/routes/mediaRoutes');
const matchRoutes = require('./src/routes/matchRoutes');
const tableRoutes = require('./src/routes/tableRoutes');
const teamRoutes = require('./src/routes/teamRoutes');
const leagueRoutes = require('./src/routes/leagueRoutes');
const transferRoutes = require('./src/routes/transferRoutes');
const metaRoutes = require('./src/routes/metaRoutes');
const analyticsRoutes = require('./src/routes/analyticsRoutes');

const app = express();

// Lightweight built-in gzip compression for API JSON & HTML/XML responses > 1 KB
app.use((req, res, next) => {
  const acceptEncoding = req.headers['accept-encoding'] || '';
  if (!/\bgzip\b/i.test(acceptEncoding)) {
    return next();
  }

  const origSend = res.send.bind(res);
  res.send = function (body) {
    if (res.headersSent || res.getHeader('Content-Encoding')) {
      return origSend(body);
    }

    const contentType = String(res.getHeader('Content-Type') || '');
    const isCompressibleType =
      !contentType ||
      /json|text|javascript|xml|svg/i.test(contentType);

    if (!isCompressibleType || body === undefined || body === null) {
      return origSend(body);
    }

    const buf = Buffer.isBuffer(body)
      ? body
      : typeof body === 'string'
        ? Buffer.from(body)
        : Buffer.from(JSON.stringify(body));

    if (buf.length < 1024) {
      return origSend(body);
    }

    if (!contentType && typeof body === 'object' && !Buffer.isBuffer(body)) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }

    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.removeHeader('Content-Length');
    return zlib.gzip(buf, (err, compressed) => {
      if (err) {
        res.removeHeader('Content-Encoding');
        return origSend(body);
      }
      return origSend(compressed);
    });
  };
  next();
});

// Express Middlewares
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cors());

// Serve static public assets with headers that allow external crawlers to load images
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, filePath) {
    // Allow social crawlers (WhatsApp, Facebook, Twitter…) to fetch images
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    // Cache static assets for 1 hour
    if (/\.(png|jpe?g|webp|gif|svg|ico)$/i.test(filePath)) {
      res.set('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
    }
  }
}));
app.use('/uploads', express.static(path.join(__dirname, 'public/uploads'), {
  setHeaders(res) {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.set('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
  }
}));

// Mount API Routers
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/posts', postRoutes);
app.use('/api/v1/media', mediaRoutes);
app.use('/api/v1/matches', matchRoutes);
app.use('/api/v1/table', tableRoutes);
app.use('/api/v1/teams', teamRoutes);
app.use('/api/v1/leagues', leagueRoutes);
app.use('/api/v1/transfers', transferRoutes);
app.use('/api/v1/analytics', analyticsRoutes);

// ── Social Media & SEO Dynamic Meta Routes ─────────────────────────────────
// Mounted BEFORE the SPA catch-all so that social crawlers requesting news,
// fixtures, matches, and tables receive server-rendered HTML with rich
// Open Graph, Twitter Cards, WhatsApp microdata and Schema.org JSON-LD.
app.use(metaRoutes);

// Single Page Web Dashboard entry route (catch-all for all other paths)
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return next();
  }
  res.sendFile(path.join(__dirname, 'public/index.html'));
});

// Central Error Handler
app.use(errorHandler);

const PORT = process.env.PORT || 5000;

// Pre-warm high-traffic public endpoint caches immediately after startup
const warmPublicCaches = async () => {
  try {
    const noopRes = {
      statusCode: 200,
      set() { return this; },
      status(code) { this.statusCode = code; return this; },
      json() { return this; },
      send() { return this; }
    };
    const { getPosts } = require('./src/controllers/postController');
    const { getMatches, getLiveScoreMatches } = require('./src/controllers/matchController');
    const { getNpflHub, getLeagues } = require('./src/controllers/leagueController');
    const { getStandings } = require('./src/controllers/tableController');
    const { getMedia } = require('./src/controllers/mediaController');

    await Promise.allSettled([
      getPosts({ query: { limit: 100 } }, noopRes, () => {}),
      getMatches({ query: { limit: 100 } }, noopRes, () => {}),
      getLiveScoreMatches({ query: {} }, noopRes, () => {}),
      getNpflHub({ query: {} }, noopRes, () => {}),
      getLeagues({ query: { activeOnly: 'true' } }, noopRes, () => {}),
      getStandings({ params: { leagueId: 'current' } }, noopRes, () => {}),
      getMedia({ query: {} }, noopRes, () => {})
    ]);
    console.log('[Cache] Public API caches pre-warmed.');
  } catch (err) {
    console.warn('[Cache] Cache pre-warm skipped:', err.message);
  }
};

// Initialize Database & Start Server
const startServer = async () => {
  await connectDB();
  await seedDatabase();

  const { isCloudinaryConfigured } = require('./src/config/cloudinary');

  app.listen(PORT, () => {
    console.log(`=================================================`);
    console.log(`🚀 DX SPORT FOOTBALL BACKEND ENGINE RUNNING`);
    console.log(`🌐 Dashboard & API Portal: http://localhost:${PORT}`);
    console.log(`⚡ Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`☁️ Cloudinary Storage: ${isCloudinaryConfigured() ? 'ENABLED & CONNECTED' : 'LOCAL FALLBACK (Set CLOUDINARY_* in .env)'}`);
    console.log(`=================================================`);
    warmPublicCaches();
  });
};

startServer();
