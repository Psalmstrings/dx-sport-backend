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
    const [posts, matches] = await Promise.all([
      Post.find({ status: 'published' }).sort({ createdAt: -1 }).limit(1000),
      Match.find({}).sort({ matchDate: -1 }).limit(500)
    ]);
    const xml = generateSitemapXml({ posts, matches }, req);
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
    const posts = await Post.find({ status: 'published' }).sort({ createdAt: -1 }).limit(1000);
    const xml = generateNewsSitemapXml(posts, req);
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
    const npflLeague = await League.findOne({ code: 'NPFL' });
    const [posts, matches, standings] = await Promise.all([
      Post.find({ status: 'published' }).sort({ createdAt: -1 }).limit(10),
      Match.find({ status: { $in: ['LIVE', 'UPCOMING'] } })
        .populate('homeTeam awayTeam league')
        .sort({ matchDate: 1 })
        .limit(8),
      npflLeague
        ? Standings.find({ league: npflLeague._id }).populate('team').sort({ position: 1, points: -1 }).limit(10)
        : Promise.resolve([])
    ]);
    const html = generateHomeMetaHtml({ posts, matches, standings }, req);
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
    const posts = await Post.find({ status: 'published' }).sort({ createdAt: -1 }).limit(12);
    const html = generateNewsHubMetaHtml(req, posts);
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
    const cleanSlug = (slug || '').trim();
    const queryConditions = [
      { slug: new RegExp(`^${cleanSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
    ];
    if (mongoose.isValidObjectId(cleanSlug)) {
      queryConditions.push({ _id: cleanSlug });
    }

    let post = await Post.findOne({
      $or: queryConditions,
      status: 'published'
    }).populate('author', 'name email');

    // Fallback if status field is omitted or varied in database
    if (!post) {
      post = await Post.findOne({
        $or: queryConditions
      }).populate('author', 'name email');
    }

    if (!post) {
      const html = generateMetaHtml(null, cleanSlug, req);
      return res.status(404).set('Content-Type', 'text/html; charset=utf-8').send(html);
    }

    const html = generateMetaHtml(post, cleanSlug, req);
    res
      .status(200)
      .set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600')
      .send(html);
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
    const match = await Match.findById(id).populate('homeTeam awayTeam league');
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
    let league = null;
    const { leagueCode } = req.params;
    if (leagueCode) {
      league = await League.findOne({
        $or: [
          { code: leagueCode.toUpperCase() },
          { shortName: new RegExp(`^${leagueCode}$`, 'i') }
        ]
      });
    }

    if (!league) {
      league = await League.findOne({ code: 'NPFL' });
    }

    const standings = league
      ? await Standings.find({ league: league._id }).populate('team').sort({ position: 1, points: -1 })
      : await Standings.find().populate('team').sort({ position: 1, points: -1 }).limit(20);

    const html = generateTableMetaHtml(standings, league, req);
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
 * GET /npfl
 * Dynamic meta tags for dedicated NPFL hub.
 */
router.get('/npfl', async (req, res) => {
  try {
    const league = await League.findOne({ code: 'NPFL' });
    const [standings, npflMatches] = league
      ? await Promise.all([
          Standings.find({ league: league._id }).populate('team').sort({ position: 1, points: -1 }),
          Match.find({ league: league._id }).populate('homeTeam awayTeam league').sort({ matchDate: -1 }).limit(15)
        ])
      : [[], []];

    const html = generateNpflMetaHtml(standings, league, req, npflMatches);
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
