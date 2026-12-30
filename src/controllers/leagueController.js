const League = require('../models/League');
const Team = require('../models/Team');
const Match = require('../models/Match');
const { getIsInMemory } = require('../config/db');
const tableService = require('../services/tableService');
const auditService = require('../services/auditService');
const apiCache = require('../utils/apiCache');
const { compactPopulatedMatch } = require('../utils/responseHelpers');

const resolveMatchStatus = Match.resolveMatchStatus || Match.normalizeStatus;

const invalidateLeagueCaches = () => {
  apiCache.invalidatePrefix('npfl:');
  apiCache.invalidatePrefix('matches:');
  apiCache.invalidatePrefix('leagues:');
  apiCache.invalidatePrefix('teams:');
  apiCache.invalidatePrefix('table:');
  apiCache.invalidatePrefix('meta:');
};

// @desc    Get comprehensive NPFL hub data (overview, standings, live, upcoming, completed matches)
// @route   GET /api/v1/leagues/npfl
// @access  Public
const getNpflHub = async (req, res, next) => {
  try {
    const cacheKey = 'npfl:hub';
    const payload = await apiCache.getOrSet(cacheKey, 15000, async () => {
      const npflLeague = await tableService.getNpflLeague();
      if (!npflLeague) {
        return null;
      }

      const [teamsCount, rawStandings, rawMatches] = await Promise.all([
        Team.countDocuments({ competitions: npflLeague._id, isActive: { $ne: false } }),
        tableService.getStandings(npflLeague._id),
        Match.find({ league: npflLeague._id })
          .populate('homeTeam', 'name shortName code logo stadium city country')
          .populate('awayTeam', 'name shortName code logo stadium city country')
          .populate('league', 'name shortName season code type logo standingsEnabled isActive')
          .sort({ matchDate: 1 })
          .lean()
      ]);

      let standings = rawStandings;
      if (standings.length === 0 && teamsCount > 0) {
        standings = await tableService.recalculateTable(npflLeague._id);
      }

      const live = [];
      const upcoming = [];
      const completed = [];
      const other = [];
      const matchweekSet = new Set();
      const dateSet = new Set();
      const seen = new Set();

      for (const raw of rawMatches) {
        const id = (raw._id || '').toString();
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);

        if (raw.matchweek !== null && raw.matchweek !== undefined && raw.matchweek !== '') {
          matchweekSet.add(Number(raw.matchweek));
        }
        if (raw.matchDate) {
          const d = new Date(raw.matchDate);
          if (!Number.isNaN(d.getTime())) {
            dateSet.add(d.toISOString().slice(0, 10));
          }
        }

        const norm = resolveMatchStatus(raw);
        const m = compactPopulatedMatch(raw, resolveMatchStatus);

        if (norm === 'LIVE') {
          live.push(m);
        } else if (norm === 'UPCOMING') {
          upcoming.push(m);
        } else if (norm === 'FINISHED') {
          completed.push(m);
        } else {
          other.push(m);
        }
      }

      live.sort((a, b) => (Number(b.currentMinute) || 0) - (Number(a.currentMinute) || 0));
      upcoming.sort((a, b) => new Date(a.matchDate).getTime() - new Date(b.matchDate).getTime());
      completed.sort((a, b) => new Date(b.matchDate).getTime() - new Date(a.matchDate).getTime());

      const leagueObj = typeof npflLeague.toObject === 'function' ? npflLeague.toObject() : { ...npflLeague };

      return {
        success: true,
        league: {
          ...leagueObj,
          teamsCount,
          matchesCount: live.length + upcoming.length + completed.length + other.length
        },
        standings,
        matches: {
          live,
          upcoming,
          completed,
          other,
          all: [...live, ...upcoming, ...completed, ...other]
        },
        filters: {
          matchweeks: Array.from(matchweekSet).sort((a, b) => a - b),
          dates: Array.from(dateSet).sort()
        },
        updatedAt: new Date().toISOString()
      };
    });

    if (!payload) {
      return res.status(404).json({
        success: false,
        message: 'NPFL competition not found'
      });
    }

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.status(200).json(payload);
  } catch (error) {
    next(error);
  }
};

// @desc    Get all competitions with counts of teams and matches
// @route   GET /api/v1/leagues
// @access  Public
const getLeagues = async (req, res, next) => {
  try {
    const { activeOnly, type, search } = req.query;
    const cacheKey = `leagues:list:${activeOnly || ''}:${type || ''}:${search || ''}`;

    const augmentedLeagues = await apiCache.getOrSet(cacheKey, 30000, async () => {
      const query = {};
      if (activeOnly === 'true') {
        query.isActive = true;
      }
      if (type) {
        query.type = type;
      }
      if (search) {
        const regex = new RegExp(search.trim(), 'i');
        query.$or = [{ name: regex }, { shortName: regex }, { code: regex }];
      }

      const leagues = await League.find(query).sort({ createdAt: -1 }).lean();

      let result;
      if (!getIsInMemory() && leagues.length > 0 && typeof Team.aggregate === 'function' && typeof Match.aggregate === 'function') {
        const leagueIds = leagues.map((l) => l._id);
        const [teamCounts, matchCounts] = await Promise.all([
          Team.aggregate([
            { $match: { competitions: { $in: leagueIds } } },
            { $unwind: '$competitions' },
            { $match: { competitions: { $in: leagueIds } } },
            { $group: { _id: '$competitions', count: { $sum: 1 } } }
          ]),
          Match.aggregate([
            { $match: { league: { $in: leagueIds } } },
            { $group: { _id: '$league', count: { $sum: 1 } } }
          ])
        ]);

        const teamMap = new Map(teamCounts.map((tc) => [String(tc._id), tc.count]));
        const matchMap = new Map(matchCounts.map((mc) => [String(mc._id), mc.count]));

        result = leagues.map((league) => ({
          ...league,
          teamsCount: teamMap.get(String(league._id)) || 0,
          matchesCount: matchMap.get(String(league._id)) || 0
        }));
      } else {
        result = await Promise.all(
          leagues.map(async (league) => {
            const [teamsCount, matchesCount] = await Promise.all([
              Team.countDocuments({ competitions: league._id }),
              Match.countDocuments({ league: league._id })
            ]);
            const leagueObj = typeof league.toObject === 'function' ? league.toObject() : league;
            return { ...leagueObj, teamsCount, matchesCount };
          })
        );
      }

      result.sort((a, b) => {
        const aIsNpfl = a.code === 'NPFL' || a.shortName === 'NPFL' || (a.name && /nigeria premier/i.test(a.name));
        const bIsNpfl = b.code === 'NPFL' || b.shortName === 'NPFL' || (b.name && /nigeria premier/i.test(b.name));
        if (aIsNpfl && !bIsNpfl) return -1;
        if (!aIsNpfl && bIsNpfl) return 1;
        return 0;
      });

      return result;
    });

    res.status(200).json({
      success: true,
      count: augmentedLeagues.length,
      leagues: augmentedLeagues
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get single competition by ID
// @route   GET /api/v1/leagues/:id
// @access  Public
const getLeagueById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const leagueData = await apiCache.getOrSet(`leagues:id:${id}`, 30000, async () => {
      const league = await League.findById(id).lean();
      if (!league) return null;

      const [teamsCount, matchesCount] = await Promise.all([
        Team.countDocuments({ competitions: league._id }),
        Match.countDocuments({ league: league._id })
      ]);

      const leagueObj = typeof league.toObject === 'function' ? league.toObject() : league;
      return {
        ...leagueObj,
        teamsCount,
        matchesCount
      };
    });

    if (!leagueData) {
      return res.status(404).json({
        success: false,
        message: 'Competition not found'
      });
    }

    res.status(200).json({
      success: true,
      league: leagueData
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Register a new competition
// @route   POST /api/v1/leagues
// @access  Private (Admin, Editor)
const createLeague = async (req, res, next) => {
  try {
    const {
      name,
      shortName,
      code,
      type = 'League',
      description = '',
      country = '',
      logo = '',
      season = '2025/2026',
      standingsEnabled = false,
      isActive = true
    } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Competition Name is required' });
    }

    const normalizedName = name.trim();
    const normalizedShortName = (shortName || normalizedName.slice(0, 5)).trim();
    const normalizedCode = (code || normalizedShortName).trim().toUpperCase();

    // Check for duplicate competition by code or name
    const existing = await League.findOne({
      $or: [
        { code: normalizedCode },
        { name: new RegExp(`^${normalizedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
      ]
    });

    if (existing) {
      return res.status(400).json({
        success: false,
        message: `A competition with code "${normalizedCode}" or name "${normalizedName}" already exists.`
      });
    }

    // Notice: newly registered competitions have standingsEnabled disabled by default unless explicitly configured otherwise
    const league = await League.create({
      name: normalizedName,
      shortName: normalizedShortName,
      code: normalizedCode,
      type: ['League', 'Cup', 'International Competition'].includes(type) ? type : 'League',
      description: description.trim(),
      country: country.trim(),
      logo: logo.trim(),
      season: (season || '2025/2026').trim(),
      standingsEnabled: Boolean(standingsEnabled),
      isActive: isActive !== undefined ? Boolean(isActive) : true
    });

    invalidateLeagueCaches();

    if (auditService && req.user) {
      await auditService.logActivity({
        userId: req.user._id,
        action: 'CREATE_COMPETITION',
        targetEntity: 'League',
        targetId: league._id,
        details: { name: league.name, code: league.code, type: league.type },
        req
      });
    }

    res.status(201).json({
      success: true,
      message: 'Competition registered successfully',
      league
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update competition details
// @route   PUT /api/v1/leagues/:id
// @access  Private (Admin, Editor)
const updateLeague = async (req, res, next) => {
  try {
    const { id } = req.params;
    const league = await League.findById(id);

    if (!league) {
      return res.status(404).json({ success: false, message: 'Competition not found' });
    }

    const {
      name,
      shortName,
      code,
      type,
      description,
      country,
      logo,
      season,
      standingsEnabled,
      isActive
    } = req.body;

    // Check duplicate code / name if changed
    if (code || name) {
      const checkCode = (code || league.code).toUpperCase().trim();
      const checkName = (name || league.name).trim();

      const duplicate = await League.findOne({
        _id: { $ne: id },
        $or: [
          { code: checkCode },
          { name: new RegExp(`^${checkName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }
        ]
      });

      if (duplicate) {
        return res.status(400).json({
          success: false,
          message: `Another competition already exists with name "${checkName}" or code "${checkCode}".`
        });
      }
    }

    const updateData = {};
    if (name !== undefined) updateData.name = name.trim();
    if (shortName !== undefined) updateData.shortName = shortName.trim();
    if (code !== undefined) updateData.code = code.trim().toUpperCase();
    if (type !== undefined) updateData.type = type;
    if (description !== undefined) updateData.description = description.trim();
    if (country !== undefined) updateData.country = country.trim();
    if (logo !== undefined) updateData.logo = logo.trim();
    if (season !== undefined) updateData.season = season.trim();
    if (standingsEnabled !== undefined) updateData.standingsEnabled = Boolean(standingsEnabled);
    if (isActive !== undefined) updateData.isActive = Boolean(isActive);

    const updated = await League.findByIdAndUpdate(id, updateData, { new: true });
    invalidateLeagueCaches();

    if (auditService && req.user) {
      await auditService.logActivity({
        userId: req.user._id,
        action: 'UPDATE_COMPETITION',
        targetEntity: 'League',
        targetId: id,
        details: updateData,
        req
      });
    }

    res.status(200).json({
      success: true,
      message: 'Competition updated successfully',
      league: updated
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Toggle competition active status
// @route   PATCH /api/v1/leagues/:id/status
// @access  Private (Admin, Editor)
const toggleLeagueStatus = async (req, res, next) => {
  try {
    const { id } = req.params;
    const league = await League.findById(id);

    if (!league) {
      return res.status(404).json({ success: false, message: 'Competition not found' });
    }

    const newStatus = !league.isActive;
    const updated = await League.findByIdAndUpdate(id, { isActive: newStatus }, { new: true });
    invalidateLeagueCaches();

    res.status(200).json({
      success: true,
      message: `Competition ${newStatus ? 'activated' : 'deactivated'} successfully`,
      league: updated
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getNpflHub,
  getLeagues,
  getLeagueById,
  createLeague,
  updateLeague,
  toggleLeagueStatus
};
