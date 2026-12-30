'use strict';

const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Post = require('../models/Post');
const Match = require('../models/Match');
const Standings = require('../models/Standings');
const League = require('../models/League');
const {
  generateHomeMetaHtml,
  generateMetaHtml,
  generateNewsHubMetaHtml,
  generateFixtureMetaHtml,
  generateFixturesCenterMetaHtml,
  generateTableMetaHtml,
  generateNpflMetaHtml,
  generateMediaMetaHtml
} = require('../utils/metaGenerator');
const {
  generateRobotsTxt,
  generateSitemapXml,
  generateNewsSitemapXml
} = require('../utils/sitemapGenerator');
const apiCache = require('../utils/apiCache');
const tableService = require('../services/tableService');
const { getPostImage } = require('../controllers/postController');

/**
 * GET /og/post/:slug
 * Public image endpoint for OG/Twitter crawlers when post coverImage is base64/relative.
 */
router.get('/og/post/:slug', getPostImage);

/**
 * GET /robots.txt
 */
router.get('/robots.txt', (req, res) => {
  res
    .status(200)
    .set('Content-Type', 'text/plain; charset=utf-8')
    .set('Cache-Control', 'public, max-age=3600')
    .send(generateRobotsTxt(req));
});

/**
 * GET /sitemap.xml
 */
router.get('/sitemap.xml', async (req, res) => {
  try {
    const xml = await apiCache.getOrSet('meta:sitemap', 300000, async () => {
      const [posts, matches] = await Promise.all([
        Post.find({ status: 'published' }).select('slug updatedAt createdAt').sort({ createdAt: -1 }).limit(1000).lean(),
        Match.find({}).select('_id status updatedAt matchDate').sort({ matchDate: -1 }).limit(500).lean()
      ]);
      return generateSitemapXml({ posts, matches }, req);
    });
    res
      .status(200)
      .set('Content-Type', 'application/xml; charset=utf-8')
      .set('Cache-Control', 'public, max-age=600, stale-while-revalidate=1200')
      .send(xml);
  } catch (err) {
    console.error('[MetaRoute] Error generating sitemap.xml:', err.message);
    const xml = generateSitemapXml({ posts: [], matches: [] }, req);
    res.status(200).set('Content-Type', 'application/xml; charset=utf-8').send(xml);
  }
});

/**
 * GET /news-sitemap.xml
 */
router.get('/news-sitemap.xml', async (req, res) => {
  try {
    const xml = await apiCache.getOrSet('meta:news-sitemap', 300000, async () => {
      const posts = await Post.find({ status: 'published' }).select('slug title category tags createdAt').sort({ createdAt: -1 }).limit(1000).lean();
      return generateNewsSitemapXml(posts, req);
    });
    res
      .status(200)
      .set('Content-Type', 'application/xml; charset=utf-8')
      .set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600')
      .send(xml);
  } catch (err) {
    console.error('[MetaRoute] Error generating news-sitemap.xml:', err.message);
    const xml = generateNewsSitemapXml([], req);
    res.status(200).set('Content-Type', 'application/xml; charset=utf-8').send(xml);
  }
});

/**
 * GET /
 * Server-rendered SEO metadata & crawlable summary for homepage.
 */
router.get('/', async (req, res) => {
  try {
    const html = await apiCache.getOrSet(`meta:home:${req.get('host') || 'default'}`, 60000, async () => {
      const npflLeague = await tableService.getNpflLeague();
      const [posts, rawMatches, standings] = await Promise.all([
        Post.find({ status: 'published' }).select('title slug summary coverImage category createdAt').sort({ createdAt: -1 }).limit(10).lean(),
        Match.find({
          status: { $in: ['LIVE', 'UPCOMING'] },
          $nor: [
            { venue: /^\s*(postponed|ppd|pst)\s*$/i },
            { period: /\b(postponed|ppd|pst)\b/i },
            { isPostponed: true },
            { postponed: true }
          ]
        })
          .populate('homeTeam', 'name shortName code')
          .populate('awayTeam', 'name shortName code')
          .populate('league', 'name shortName code')
          .sort({ matchDate: 1 })
          .limit(8)
          .lean(),
        npflLeague ? tableService.getStandings(npflLeague._id) : Promise.resolve([])
      ]);
      const resolveStatus = Match.resolveMatchStatus || Match.normalizeStatus;
      const matches = rawMatches.filter((m) => {
        const s = resolveStatus(m);
        return s === 'LIVE' || s === 'UPCOMING';
      });
      return generateHomeMetaHtml({ posts, matches, standings: standings.slice(0, 10) }, req);
    });
    res
      .status(200)
      .set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', 'public, max-age=120, stale-while-revalidate=300')
      .send(html);
  } catch (err) {
    console.error('[MetaRoute] Error generating home meta:', err.message);
    const html = generateHomeMetaHtml({}, req);
    res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(html);
  }
});

/**
 * GET /news
 * Dynamic meta tags for news hub.
 */
router.get('/news', async (req, res) => {
  try {
    const html = await apiCache.getOrSet(`meta:news-hub:${req.get('host') || 'default'}`, 60000, async () => {
      const posts = await Post.find({ status: 'published' }).select('title slug summary coverImage category createdAt').sort({ createdAt: -1 }).limit(12).lean();
      return generateNewsHubMetaHtml(req, posts);
    });
    res
      .status(200)
      .set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600')
      .send(html);
  } catch (err) {
    console.error('[MetaRoute] Error generating news hub meta:', err.message);
    const html = generateNewsHubMetaHtml(req, []);
    res.status(500).set('Content-Type', 'text/html; charset=utf-8').send(html);
  }
});

/**
 * GET /news/:slug
 * Full dynamic meta tags for news articles.
 */
router.get('/news/:slug', async (req, res) => {
  const { slug } = req.params;
  try {
    const cleanSlug = decodeURIComponent(slug || '').trim();
    const hostKey = req.get('x-forwarded-host') || req.get('host') || 'default';
    const result = await apiCache.getOrSet(`meta:news:${cleanSlug.toLowerCase()}:${hostKey}`, 60000, async () => {
      let post = await Post.findOne({
        slug: cleanSlug.toLowerCase(),
        status: 'published'
      }).populate('author', 'name email').lean();

      if (!post) {
        const queryConditions = [
          { slug: new RegExp(`^${cleanSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
        ];
        if (mongoose.isValidObjectId(cleanSlug)) {
          queryConditions.push({ _id: cleanSlug });
        }

        post = await Post.findOne({
          $or: queryConditions,
          status: 'published'
        }).populate('author', 'name email').lean();

        // Fallback if status field is omitted or varied in database
        if (!post) {
          post = await Post.findOne({
            $or: queryConditions
          }).populate('author', 'name email').lean();
        }
      }

      if (!post) {
        return { found: false, html: generateMetaHtml(null, cleanSlug, req) };
      }

      return { found: true, html: generateMetaHtml(post, cleanSlug, req) };
    });

    if (!result.found) {
      return res.status(404).set('Content-Type', 'text/html; charset=utf-8').send(result.html);
    }

    res
      .status(200)
      .set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600')
      .send(result.html);
  } catch (err) {
    console.error('[MetaRoute] Error generating meta for news slug:', slug, err.message);
    const html = generateMetaHtml(null, slug, req);
    res.status(500).set('Content-Type', 'text/html; charset=utf-8').send(html);
  }
});

/**
 * GET /match/:id or /fixtures/:id
 * Dynamic meta tags for specific match fixture.
 */
router.get(['/match/:id', '/fixtures/:id'], async (req, res) => {
  const { id } = req.params;
  try {
    const match = await Match.findById(id).populate('homeTeam awayTeam league').lean();
    if (!match) {
      const html = generateFixturesCenterMetaHtml(req);
      return res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(html);
    }

    const html = generateFixtureMetaHtml(match, id, req);
    res
      .status(200)
      .set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', 'public, max-age=120, stale-while-revalidate=300')
      .send(html);
  } catch (err) {
    console.error('[MetaRoute] Error generating meta for match ID:', id, err.message);
    const html = generateFixturesCenterMetaHtml(req);
    res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(html);
  }
});

/**
 * GET /fixtures
 * Dynamic meta tags for match center / fixtures hub.
 */
router.get('/fixtures', async (req, res) => {
  try {
    const html = generateFixturesCenterMetaHtml(req);
    res
      .status(200)
      .set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600')
      .send(html);
  } catch (err) {
    console.error('[MetaRoute] Error generating fixtures hub meta:', err.message);
    res.status(500).sendFile(require('path').join(__dirname, '../../public/index.html'));
  }
});

/**
 * GET /table, /table/:leagueCode, /standings
 * Dynamic meta tags for league standings table.
 */
router.get(['/table', '/table/:leagueCode', '/standings'], async (req, res) => {
  try {
    const { leagueCode } = req.params;
    const html = await apiCache.getOrSet(`meta:table:${leagueCode || 'NPFL'}:${req.get('host') || 'default'}`, 60000, async () => {
      let league = null;
      if (leagueCode) {
        league = await League.findOne({
          $or: [
            { code: leagueCode.toUpperCase() },
            { shortName: new RegExp(`^${leagueCode}$`, 'i') }
          ]
        }).lean();
      }

      if (!league) {
        league = await tableService.getNpflLeague();
      }

      const standings = league
        ? await tableService.getStandings(league._id)
        : await Standings.find().populate('team', 'name shortName code logo').sort({ position: 1, points: -1 }).limit(20).lean();

      return generateTableMetaHtml(standings, league, req);
    });
    res
      .status(200)
      .set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600')
      .send(html);
  } catch (err) {
    console.error('[MetaRoute] Error generating table meta:', err.message);
    res.status(500).sendFile(require('path').join(__dirname, '../../public/index.html'));
  }
});

/**
 * GET /npfl and /npfl/*
 * Dynamic meta tags for dedicated NPFL hub and sub-routes.
 */
router.get(/^\/npfl(\/.*)?$/i, async (req, res) => {
  try {
    const subPath = req.path;
    const npflNewsMatch = subPath.match(/^\/npfl\/news\/([^/]+)\/?$/i);
    if (npflNewsMatch && npflNewsMatch[1]) {
      const cleanSlug = decodeURIComponent(npflNewsMatch[1]).trim();
      const hostKey = req.get('x-forwarded-host') || req.get('host') || 'default';
      const articleHtml = await apiCache.getOrSet(`meta:npfl-news:${cleanSlug.toLowerCase()}:${hostKey}`, 60000, async () => {
        let post = await Post.findOne({ slug: cleanSlug.toLowerCase() }).populate('author', 'name email').lean();
        if (!post) {
          const escaped = cleanSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const queryConditions = [{ slug: new RegExp(`^${escaped}$`, 'i') }];
          if (mongoose.isValidObjectId(cleanSlug)) {
            queryConditions.push({ _id: cleanSlug });
          }
          post = await Post.findOne({ $or: queryConditions }).populate('author', 'name email').lean();
        }
        if (!post) return null;
        return generateMetaHtml(post, cleanSlug, req, {
          canonicalPath: `/npfl/news/${encodeURIComponent(post.slug)}`
        });
      });
      if (articleHtml) {
        return res
          .status(200)
          .set('Content-Type', 'text/html; charset=utf-8')
          .set('Cache-Control', 'public, max-age=180, stale-while-revalidate=300')
          .send(articleHtml);
      }
    }

    const npflMatchDetail = subPath.match(/^\/npfl\/(?:matches|fixtures)\/([^/]+)\/?$/i);
    if (npflMatchDetail && npflMatchDetail[1]) {
      const matchId = npflMatchDetail[1].trim();
      if (mongoose.isValidObjectId(matchId)) {
        const match = await Match.findById(matchId).populate('homeTeam awayTeam league').lean();
        if (match) {
          const html = generateFixtureMetaHtml(match, matchId, req);
          return res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(html);
        }
      }
    }

    const html = await apiCache.getOrSet(`meta:npfl:${subPath}:${req.get('host') || 'default'}`, 60000, async () => {
      const league = await tableService.getNpflLeague();
      const [standings, npflMatches] = league
        ? await Promise.all([
            tableService.getStandings(league._id),
            Match.find({ league: league._id })
              .populate('homeTeam', 'name shortName code')
              .populate('awayTeam', 'name shortName code')
              .populate('league', 'name shortName code')
              .sort({ matchDate: -1 })
              .limit(15)
              .lean()
          ])
        : [[], []];

      return generateNpflMetaHtml(standings, league, req, npflMatches, subPath);
    });
    res
      .status(200)
      .set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', 'public, max-age=180, stale-while-revalidate=300')
      .send(html);
  } catch (err) {
    console.error('[MetaRoute] Error generating NPFL meta:', err.message);
    res.status(500).sendFile(require('path').join(__dirname, '../../public/index.html'));
  }
});

/**
 * GET /media
 * Dynamic meta tags for sports media gallery.
 */
router.get('/media', async (req, res) => {
  try {
    const html = generateMediaMetaHtml(req);
    res
      .status(200)
      .set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600')
      .send(html);
  } catch (err) {
    console.error('[MetaRoute] Error generating media meta:', err.message);
    res.status(500).sendFile(require('path').join(__dirname, '../../public/index.html'));
  }
});

module.exports = router;
