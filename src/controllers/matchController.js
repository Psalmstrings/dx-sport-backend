const Match = require('../models/Match');
const League = require('../models/League');
const Team = require('../models/Team');
const tableService = require('../services/tableService');
const auditService = require('../services/auditService');
const apiCache = require('../utils/apiCache');
const { compactPopulatedMatch } = require('../utils/responseHelpers');

const normalizeStatus = Match.normalizeStatus;
const resolveMatchStatus = Match.resolveMatchStatus || ((m) => normalizeStatus(m?.status));

const POSTPONED_VENUE_REGEX = /^\s*(postponed|ppd|pst)\s*$/i;
const POSTPONED_PERIOD_REGEX = /\b(postponed|ppd|pst)\b/i;

const invalidateMatchCaches = () => {
  apiCache.invalidatePrefix('matches:');
  apiCache.invalidatePrefix('npfl:');
  apiCache.invalidatePrefix('table:');
  apiCache.invalidatePrefix('leagues:');
  apiCache.invalidatePrefix('meta:');
};

const populateMatchQuery = (queryBuilder) =>
  queryBuilder
    .populate('homeTeam', 'name shortName code logo stadium city country')
    .populate('awayTeam', 'name shortName code logo stadium city country')
    .populate('league', 'name shortName season code type logo standingsEnabled isActive');

// @desc    Get matches (Public filterable listing)
// @route   GET /api/v1/matches
// @access  Public
const getMatches = async (req, res, next) => {
  try {
    const {
      status,
      statuses,
      excludeStatuses,
      league,
      date,
      matchweek,
      page = 1,
      limit = 100
    } = req.query;

    const numericLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const numericPage = Math.max(Number(page) || 1, 1);
    const skip = (numericPage - 1) * numericLimit;

    const cacheKey = `matches:list:${status || ''}:${statuses || ''}:${excludeStatuses || ''}:${league || ''}:${date || ''}:${matchweek || ''}:${numericPage}:${numericLimit}`;

    const payload = await apiCache.getOrSet(cacheKey, 15000, async () => {
      const query = {};
      const requestedStatusNorm = status ? normalizeStatus(status) : null;
      const requestedStatusesList = statuses
        ? String(statuses).split(',').map((s) => normalizeStatus(s)).filter(Boolean)
        : null;

      if (requestedStatusNorm) {
        query.status = requestedStatusNorm;
      } else if (requestedStatusesList && requestedStatusesList.length > 0) {
        query.status = { $in: requestedStatusesList };
      } else if (excludeStatuses) {
        const list = String(excludeStatuses).split(',').map((s) => normalizeStatus(s)).filter(Boolean);
        if (list.length > 0) query.status = { $nin: list };
      }

      if (requestedStatusNorm === 'UPCOMING' || (requestedStatusesList && requestedStatusesList.includes('UPCOMING') && !requestedStatusesList.includes('POSTPONED'))) {
        query.$nor = [
          { venue: POSTPONED_VENUE_REGEX },
          { period: POSTPONED_PERIOD_REGEX },
          { isPostponed: true },
          { postponed: true }
        ];
      }

      if (league) query.league = league;
      if (matchweek !== undefined && matchweek !== '') {
        const mw = Number(matchweek);
        if (!Number.isNaN(mw)) query.matchweek = mw;
      }

      if (date) {
        const startOfDay = new Date(date);
        startOfDay.setHours(0, 0, 0, 0);
        const endOfDay = new Date(date);
        endOfDay.setHours(23, 59, 59, 999);
        query.matchDate = { $gte: startOfDay, $lte: endOfDay };
      }

      const rawMatches = await populateMatchQuery(Match.find(query))
        .sort({ matchDate: -1 })
        .skip(skip)
        .limit(numericLimit)
        .lean();

      let matches = rawMatches.map((m) => compactPopulatedMatch(m, resolveMatchStatus));
      if (requestedStatusNorm === 'UPCOMING') {
        matches = matches.filter((m) => m.status === 'UPCOMING');
      }

      const needsExactTotal = !(numericPage === 1 && rawMatches.length < numericLimit);
      const total = needsExactTotal ? await Match.countDocuments(query) : matches.length;

      return {
        success: true,
        count: matches.length,
        total,
        page: numericPage,
        totalPages: Math.ceil(total / numericLimit),
        matches
      };
    });

    res.status(200).json(payload);
  } catch (error) {
    next(error);
  }
};

// @desc    Get Live Score matches (strictly LIVE first, then chronological UPCOMING; excludes finished/abandoned/cancelled/postponed)
// @route   GET /api/v1/matches/live-score
// @access  Public
const getLiveScoreMatches = async (req, res, next) => {
  try {
    const cacheKey = 'matches:live-score';
    const payload = await apiCache.getOrSet(cacheKey, 10000, async () => {
      const candidates = await populateMatchQuery(
        Match.find({
          status: { $nin: ['FINISHED', 'COMPLETED', 'POSTPONED', 'CANCELLED', 'ABANDONED'] },
          $nor: [
            { venue: POSTPONED_VENUE_REGEX },
            { period: POSTPONED_PERIOD_REGEX },
            { isPostponed: true },
            { postponed: true }
          ]
        })
      )
        .sort({ matchDate: 1 })
        .lean();

      const seen = new Set();
      const liveMatches = [];
      const upcomingMatches = [];

      for (const raw of candidates) {
        const id = (raw._id || '').toString();
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);

        const norm = resolveMatchStatus(raw);
        if (norm !== 'LIVE' && norm !== 'UPCOMING') continue;

        const m = compactPopulatedMatch(raw, resolveMatchStatus);
        if (norm === 'LIVE') {
          liveMatches.push(m);
        } else {
          upcomingMatches.push(m);
        }
      }

      // Ongoing matches sorted by highest currentMinute / most recent matchDate
      liveMatches.sort((a, b) => {
        const minDiff = (Number(b.currentMinute) || 0) - (Number(a.currentMinute) || 0);
        if (minDiff !== 0) return minDiff;
        const dateA = a.matchDate ? new Date(a.matchDate).getTime() : 0;
        const dateB = b.matchDate ? new Date(b.matchDate).getTime() : 0;
        return dateB - dateA;
      });

      // Upcoming matches strictly chronological (nearest kickoff first)
      upcomingMatches.sort((a, b) => {
        const dateA = a.matchDate ? new Date(a.matchDate).getTime() : Infinity;
        const dateB = b.matchDate ? new Date(b.matchDate).getTime() : Infinity;
        return dateA - dateB;
      });

      const matches = [...liveMatches, ...upcomingMatches];
      return {
        success: true,
        count: matches.length,
        liveCount: liveMatches.length,
        upcomingCount: upcomingMatches.length,
        liveMatches,
        upcomingMatches,
        matches,
        updatedAt: new Date().toISOString()
      };
    });

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.status(200).json(payload);
  } catch (error) {
    next(error);
  }
};

// @desc    Get single match feature & live timeline
// @route   GET /api/v1/matches/:id
// @access  Public
const getMatchById = async (req, res, next) => {
  try {
    const rawMatch = await Match.findById(req.params.id)
      .populate('homeTeam', 'name shortName code logo stadium city country')
      .populate('awayTeam', 'name shortName code logo stadium city country')
      .populate('league', 'name shortName season code type logo standingsEnabled isActive')
      .populate('updatedBy', 'name email role')
      .lean();

    if (!rawMatch) {
      return res.status(404).json({
        success: false,
        message: 'Match not found'
      });
    }

    const match = compactPopulatedMatch(rawMatch, resolveMatchStatus);

    res.status(200).json({
      success: true,
      match
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Create match feature (Competition First & strict membership validation)
// @route   POST /api/v1/matches
// @access  Private (Admin, Editor)
const createMatch = async (req, res, next) => {
  try {
    const {
      league,
      homeTeam,
      awayTeam,
      matchDate,
      venue,
      matchweek,
      preview,
      status,
      homeScore,
      awayScore,
      period,
      statistics,
      lineups
    } = req.body;

    if (!league || !homeTeam || !awayTeam || !matchDate) {
      return res.status(400).json({
        success: false,
        message: 'Competition, Home Team, Away Team, and Match Date are required'
      });
    }

    const homeId = homeTeam.toString();
    const awayId = awayTeam.toString();

    if (homeId === awayId) {
      return res.status(400).json({
        success: false,
        message: 'Home team and Away team cannot be the same'
      });
    }

    // 1. Validate competition exists and is active
    const compDoc = await League.findById(league);
    if (!compDoc) {
      return res.status(400).json({
        success: false,
        message: 'Selected competition does not exist'
      });
    }
    if (!compDoc.isActive) {
      return res.status(400).json({
        success: false,
        message: `Competition "${compDoc.name}" is currently inactive. Please activate it first.`
      });
    }

    // 2. Validate teams exist, are active, and have membership in this competition
    const [homeDoc, awayDoc] = await Promise.all([
      Team.findById(homeId),
      Team.findById(awayId)
    ]);

    if (!homeDoc) {
      return res.status(400).json({ success: false, message: 'Home team does not exist' });
    }
    if (!awayDoc) {
      return res.status(400).json({ success: false, message: 'Away team does not exist' });
    }

    if (!homeDoc.isActive) {
      return res.status(400).json({
        success: false,
        message: `Home team "${homeDoc.name}" is marked as inactive`
      });
    }
    if (!awayDoc.isActive) {
      return res.status(400).json({
        success: false,
        message: `Away team "${awayDoc.name}" is marked as inactive`
      });
    }

    const leagueIdStr = compDoc._id.toString();
    const homeMemberships = (homeDoc.competitions || []).map((c) => (c?._id || c).toString());
    const awayMemberships = (awayDoc.competitions || []).map((c) => (c?._id || c).toString());

    if (!homeMemberships.includes(leagueIdStr)) {
      return res.status(400).json({
        success: false,
        message: `Home team "${homeDoc.name}" is not registered in competition "${compDoc.name}" (${compDoc.shortName || compDoc.code})`
      });
    }

    if (!awayMemberships.includes(leagueIdStr)) {
      return res.status(400).json({
        success: false,
        message: `Away team "${awayDoc.name}" is not registered in competition "${compDoc.name}" (${compDoc.shortName || compDoc.code})`
      });
    }

    let initialStatus = normalizeStatus(status || 'UPCOMING');
    let cleanVenue = venue || homeDoc.stadium || '';
    if (initialStatus === 'UPCOMING' && (POSTPONED_VENUE_REGEX.test(cleanVenue) || POSTPONED_PERIOD_REGEX.test(period || ''))) {
      initialStatus = 'POSTPONED';
      if (POSTPONED_VENUE_REGEX.test(cleanVenue)) {
        cleanVenue = homeDoc.stadium || '';
      }
    }

    const match = await Match.create({
      league: compDoc._id,
      homeTeam: homeDoc._id,
      awayTeam: awayDoc._id,
      matchDate: new Date(matchDate),
      venue: cleanVenue,
      matchweek: matchweek !== undefined && matchweek !== null && matchweek !== '' ? Number(matchweek) : null,
      preview: preview || '',
      status: initialStatus,
      homeScore: homeScore !== undefined ? Number(homeScore) : 0,
      awayScore: awayScore !== undefined ? Number(awayScore) : 0,
      period: period ? String(period).trim() : '',
      statistics: statistics || null,
      lineups: lineups || null,
      updatedBy: req.user._id
    });

    if (initialStatus === 'FINISHED' && (compDoc.standingsEnabled || compDoc.code === 'NPFL' || compDoc.shortName === 'NPFL')) {
      await tableService.recalculateTable(compDoc._id);
    }

    invalidateMatchCaches();

    const populatedMatch = await populateMatchQuery(Match.findById(match._id));

    if (auditService && req.user) {
      await auditService.logActivity({
        userId: req.user._id,
        action: 'CREATE_MATCH_FEATURE',
        targetEntity: 'Match',
        targetId: match._id,
        details: {
          home: homeDoc.name,
          away: awayDoc.name,
          competition: compDoc.name,
          matchDate
        },
        req
      });
    }

    res.status(201).json({
      success: true,
      message: 'Match fixture scheduled successfully',
      match: populatedMatch
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update match feature details (preview, report, date, venue, teams, league)
// @route   PUT /api/v1/matches/:id
// @access  Private (Admin, Editor)
const updateMatch = async (req, res, next) => {
  try {
    const { id } = req.params;
    const match = await Match.findById(id);

    if (!match) {
      return res.status(404).json({
        success: false,
        message: 'Match not found'
      });
    }

    const previousLeagueId = (match.league?._id || match.league || '').toString();
    const previousStatus = match.status;

    const {
      league,
      homeTeam,
      awayTeam,
      matchDate,
      venue,
      matchweek,
      preview,
      report,
      homeScore,
      awayScore,
      status,
      currentMinute,
      period,
      statistics,
      lineups
    } = req.body;

    const targetLeagueId = (league || match.league?._id || match.league).toString();
    const targetHomeId = (homeTeam || match.homeTeam?._id || match.homeTeam).toString();
    const targetAwayId = (awayTeam || match.awayTeam?._id || match.awayTeam).toString();

    if (targetHomeId === targetAwayId) {
      return res.status(400).json({
        success: false,
        message: 'Home team and Away team cannot be the same'
      });
    }

    // Validate competition
    const compDoc = await League.findById(targetLeagueId);
    if (!compDoc) {
      return res.status(400).json({
        success: false,
        message: 'Selected competition does not exist'
      });
    }

    // Validate teams and competition memberships
    const [homeDoc, awayDoc] = await Promise.all([
      Team.findById(targetHomeId),
      Team.findById(targetAwayId)
    ]);

    if (!homeDoc || !awayDoc) {
      return res.status(400).json({
        success: false,
        message: 'One or both selected teams do not exist'
      });
    }

    const leagueIdStr = compDoc._id.toString();
    const homeMemberships = (homeDoc.competitions || []).map((c) => (c?._id || c).toString());
    const awayMemberships = (awayDoc.competitions || []).map((c) => (c?._id || c).toString());

    if (!homeMemberships.includes(leagueIdStr)) {
      return res.status(400).json({
        success: false,
        message: `Home team "${homeDoc.name}" is not registered in competition "${compDoc.name}"`
      });
    }

    if (!awayMemberships.includes(leagueIdStr)) {
      return res.status(400).json({
        success: false,
        message: `Away team "${awayDoc.name}" is not registered in competition "${compDoc.name}"`
      });
    }

    match.league = compDoc._id;
    match.homeTeam = homeDoc._id;
    match.awayTeam = awayDoc._id;
    if (matchDate) match.matchDate = new Date(matchDate);
    if (venue !== undefined) match.venue = venue;
    if (matchweek !== undefined) {
      match.matchweek = matchweek !== null && matchweek !== '' ? Number(matchweek) : null;
    }
    if (preview !== undefined) match.preview = preview;
    if (report !== undefined) match.report = report;
    if (homeScore !== undefined && homeScore !== null && homeScore !== '') match.homeScore = Number(homeScore);
    if (awayScore !== undefined && awayScore !== null && awayScore !== '') match.awayScore = Number(awayScore);
    if (status !== undefined) match.status = normalizeStatus(status);
    if (currentMinute !== undefined) {
      const parsedMin = typeof currentMinute === 'string'
        ? parseInt(currentMinute.replace(/\D/g, ''), 10)
        : Number(currentMinute);
      match.currentMinute = isNaN(parsedMin) ? 0 : parsedMin;
    }
    if (period !== undefined) match.period = String(period || '').trim();
    if (statistics !== undefined) match.statistics = statistics;
    if (lineups !== undefined) match.lineups = lineups;
    if (match.status === 'UPCOMING' && (POSTPONED_VENUE_REGEX.test(match.venue || '') || POSTPONED_PERIOD_REGEX.test(match.period || ''))) {
      match.status = 'POSTPONED';
      if (POSTPONED_VENUE_REGEX.test(match.venue || '')) {
        match.venue = homeDoc.stadium || '';
      }
    }
    match.updatedBy = req.user._id;

    await match.save();

    let tableUpdated = false;
    let freshStandings = [];

    const isCurrentNpfl = compDoc.code === 'NPFL' ||
      compDoc.shortName === 'NPFL' ||
      (compDoc.name && /nigeria premier/i.test(compDoc.name));

    if (compDoc.standingsEnabled || isCurrentNpfl) {
      if (match.status === 'FINISHED' || previousStatus === 'FINISHED') {
        freshStandings = await tableService.recalculateTable(compDoc._id);
        tableUpdated = true;
      }
    }

    if (previousLeagueId && previousLeagueId !== compDoc._id.toString()) {
      const prevComp = await League.findById(previousLeagueId);
      if (prevComp && (prevComp.standingsEnabled || prevComp.code === 'NPFL')) {
        await tableService.recalculateTable(prevComp._id);
      }
    }

    invalidateMatchCaches();

    const populatedMatch = await populateMatchQuery(Match.findById(match._id));

    if (auditService && req.user) {
      await auditService.logActivity({
        userId: req.user._id,
        action: 'UPDATE_MATCH_FEATURE',
        targetEntity: 'Match',
        targetId: match._id,
        details: { updatedByRole: req.user.role },
        req
      });
    }

    res.status(200).json({
      success: true,
      message: `Match details updated successfully.${tableUpdated ? ' League table automatically updated!' : ''}`,
      tableAutoUpdated: tableUpdated,
      match: populatedMatch,
      standings: freshStandings
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update match scoreline & status
// @route   PATCH /api/v1/matches/:id/scoreline
// @access  Private (Admin, Editor)
const updateScoreline = async (req, res, next) => {
  try {
    const { id } = req.params;
    const match = await Match.findById(id);

    if (!match) {
      return res.status(404).json({
        success: false,
        message: 'Match not found'
      });
    }

    const {
      homeScore,
      awayScore,
      status,
      currentMinute,
      period,
      halfTimeHomeScore,
      halfTimeAwayScore,
      report
    } = req.body;

    const previousStatus = match.status;

    if (homeScore !== undefined && homeScore !== null && homeScore !== '') {
      match.homeScore = Number(homeScore);
    }
    if (awayScore !== undefined && awayScore !== null && awayScore !== '') {
      match.awayScore = Number(awayScore);
    }
    if (status !== undefined) {
      match.status = normalizeStatus(status);
    }
    if (currentMinute !== undefined) {
      const parsedMin = typeof currentMinute === 'string'
        ? parseInt(currentMinute.replace(/\D/g, ''), 10)
        : Number(currentMinute);
      match.currentMinute = isNaN(parsedMin) ? 0 : parsedMin;
    }
    if (period !== undefined) {
      match.period = String(period || '').trim();
    }
    if (halfTimeHomeScore !== undefined && halfTimeHomeScore !== null && halfTimeHomeScore !== '') {
      match.halfTimeHomeScore = Number(halfTimeHomeScore);
    }
    if (halfTimeAwayScore !== undefined && halfTimeAwayScore !== null && halfTimeAwayScore !== '') {
      match.halfTimeAwayScore = Number(halfTimeAwayScore);
    }
    if (report !== undefined) match.report = report;

    match.updatedBy = req.user._id;
    await match.save();

    let tableUpdated = false;
    let freshStandings = [];

    // Check if competition has standingsEnabled: true OR is NPFL
    const leagueId = (match.league?._id || match.league || '').toString();
    const compDoc = await League.findById(leagueId);
    const isNpfl = compDoc && (
      compDoc.code === 'NPFL' ||
      compDoc.shortName === 'NPFL' ||
      (compDoc.name && /nigeria premier/i.test(compDoc.name))
    );

    if (compDoc && (compDoc.standingsEnabled || isNpfl)) {
      if (match.status === 'FINISHED' || previousStatus === 'FINISHED') {
        freshStandings = await tableService.recalculateTable(compDoc._id);
        tableUpdated = true;
      }
    }

    invalidateMatchCaches();

    const populatedMatch = await populateMatchQuery(Match.findById(match._id));

    if (auditService && req.user) {
      await auditService.logActivity({
        userId: req.user._id,
        action: 'UPDATE_SCORELINE',
        targetEntity: 'Match',
        targetId: match._id,
        details: {
          score: `${populatedMatch.homeTeam?.shortName} ${match.homeScore} - ${match.awayScore} ${populatedMatch.awayTeam?.shortName}`,
          competition: compDoc?.name,
          status: match.status,
          tableAutoUpdated: tableUpdated
        },
        req
      });
    }

    res.status(200).json({
      success: true,
      message: `Scoreline updated successfully.${tableUpdated ? ' League table automatically updated!' : ''}`,
      tableAutoUpdated: tableUpdated,
      match: populatedMatch,
      standings: freshStandings
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Cancel a match fixture
// @route   PATCH /api/v1/matches/:id/cancel
// @access  Private (Admin, Editor)
const cancelMatch = async (req, res, next) => {
  try {
    const { id } = req.params;
    const match = await Match.findById(id);

    if (!match) {
      return res.status(404).json({
        success: false,
        message: 'Match not found'
      });
    }

    const previousStatus = match.status;
    match.status = 'CANCELLED';
    match.updatedBy = req.user._id;
    await match.save();

    const compDoc = await League.findById(match.league?._id || match.league);
    if (compDoc && compDoc.standingsEnabled && previousStatus === 'FINISHED') {
      await tableService.recalculateTable(compDoc._id);
    }

    invalidateMatchCaches();

    if (auditService && req.user) {
      await auditService.logActivity({
        userId: req.user._id,
        action: 'CANCEL_MATCH',
        targetEntity: 'Match',
        targetId: match._id,
        details: { previousStatus },
        req
      });
    }

    res.status(200).json({
      success: true,
      message: 'Match cancelled successfully',
      match
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Add match event (Goal, Card, Sub)
// @route   POST /api/v1/matches/:id/events
// @access  Private (Admin, Editor)
const addMatchEvent = async (req, res, next) => {
  try {
    const { id } = req.params;
    const match = await Match.findById(id);

    if (!match) {
      return res.status(404).json({
        success: false,
        message: 'Match not found'
      });
    }

    const { type, minute, player, team, detail, autoIncrementScore } = req.body;

    if (!type || minute === undefined || !player || !team) {
      return res.status(400).json({
        success: false,
        message: 'Type, minute, player, and team are required'
      });
    }

    if (!Array.isArray(match.events)) match.events = [];
    match.events.push({
      type,
      minute: Number(minute),
      player,
      team,
      detail: detail || ''
    });

    if (type === 'GOAL' && autoIncrementScore) {
      const homeId = (match.homeTeam?._id || match.homeTeam || '').toString();
      const awayId = (match.awayTeam?._id || match.awayTeam || '').toString();
      if (team.toString() === homeId) {
        match.homeScore += 1;
      } else if (team.toString() === awayId) {
        match.awayScore += 1;
      }
    }

    match.updatedBy = req.user._id;
    await match.save();

    const compDoc = await League.findById(match.league?._id || match.league);
    if (compDoc && compDoc.standingsEnabled && match.status === 'FINISHED') {
      await tableService.recalculateTable(compDoc._id);
    }

    invalidateMatchCaches();

    if (auditService && req.user) {
      await auditService.logActivity({
        userId: req.user._id,
        action: 'ADD_MATCH_EVENT',
        targetEntity: 'Match',
        targetId: match._id,
        details: { eventType: type, player, minute },
        req
      });
    }

    res.status(200).json({
      success: true,
      message: 'Match event recorded',
      match
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete match
// @route   DELETE /api/v1/matches/:id
// @access  Private (Admin only)
const deleteMatch = async (req, res, next) => {
  try {
    const { id } = req.params;
    const match = await Match.findById(id);

    if (!match) {
      return res.status(404).json({
        success: false,
        message: 'Match not found'
      });
    }

    const leagueId = match.league?._id || match.league;
    await Match.findByIdAndDelete(id);

    const compDoc = await League.findById(leagueId);
    if (compDoc && compDoc.standingsEnabled) {
      await tableService.recalculateTable(leagueId);
    }

    invalidateMatchCaches();

    if (auditService && req.user) {
      await auditService.logActivity({
        userId: req.user._id,
        action: 'DELETE_MATCH',
        targetEntity: 'Match',
        targetId: id,
        req
      });
    }

    res.status(200).json({
      success: true,
      message: 'Match deleted successfully'
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getMatches,
  getLiveScoreMatches,
  getMatchById,
  createMatch,
  updateMatch,
  updateScoreline,
  cancelMatch,
  addMatchEvent,
  deleteMatch
};
