const tableService = require('../services/tableService');
const League = require('../models/League');
const auditService = require('../services/auditService');
const apiCache = require('../utils/apiCache');

// @desc    Get automated league table standings (defaults exclusively to NPFL)
// @route   GET /api/v1/table
// @route   GET /api/v1/table/:leagueId
// @access  Public
const getStandings = async (req, res, next) => {
  try {
    const rawLeagueId = req.params.leagueId || 'current';
    const cacheKey = `table:resp:${rawLeagueId}`;

    // Set anti-caching headers so clients/proxies always receive the fresh table
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');

    const cached = apiCache.get(cacheKey);
    if (cached) {
      return res.status(200).json(cached);
    }

    const payload = await apiCache.getOrSet(cacheKey, 25000, async () => {
      let targetLeague = null;
      let leagueId = rawLeagueId;

      if (!leagueId || leagueId === 'current') {
        targetLeague = await tableService.getNpflLeague();
        if (!targetLeague) {
          return { status: 404, body: { success: false, message: 'NPFL competition not found' } };
        }
        leagueId = targetLeague._id;
      } else {
        targetLeague = await League.findById(leagueId).lean();
        if (!targetLeague) {
          return { status: 404, body: { success: false, message: 'Competition not found' } };
        }
      }

      const isNpfl = targetLeague.code === 'NPFL' ||
        targetLeague.shortName === 'NPFL' ||
        (targetLeague.name && /nigeria premier/i.test(targetLeague.name));

      if (!targetLeague.standingsEnabled && !isNpfl) {
        return {
          status: 200,
          body: {
            success: true,
            league: targetLeague,
            count: 0,
            standings: [],
            table: [],
            message: 'Standings are not enabled for this competition'
          }
        };
      }

      let standings = await tableService.getStandings(leagueId);
      if (standings.length === 0 && (targetLeague.standingsEnabled || isNpfl)) {
        standings = await tableService.recalculateTable(leagueId);
      }

      return {
        status: 200,
        body: {
          success: true,
          league: targetLeague,
          count: standings.length,
          standings,
          table: standings
        }
      };
    });

    if (payload.status === 404) {
      apiCache.invalidatePrefix(cacheKey);
      return res.status(404).json(payload.body);
    }

    // Store unwrapped body on subsequent cache hits by returning payload.body or storing body directly
    apiCache.set(cacheKey, payload.body || payload, 25000);
    return res.status(200).json(payload.body || payload);
  } catch (error) {
    next(error);
  }
};

// @desc    Manually trigger recalculation of league table standings
// @route   POST /api/v1/table/:leagueId/recalculate
// @access  Private (Admin, Editor)
const recalculateStandings = async (req, res, next) => {
  try {
    let { leagueId } = req.params;

    if (!leagueId || leagueId === 'current') {
      const npfl = await tableService.getNpflLeague();
      if (!npfl) return res.status(404).json({ success: false, message: 'NPFL league not found' });
      leagueId = npfl._id;
    }

    const league = await League.findById(leagueId);
    if (!league) {
      return res.status(404).json({
        success: false,
        message: 'Competition not found'
      });
    }

    const standings = await tableService.recalculateTable(leagueId);

    if (auditService && req.user) {
      await auditService.logActivity({
        userId: req.user._id,
        action: 'RECALCULATE_LEAGUE_TABLE',
        targetEntity: 'League',
        targetId: leagueId,
        req
      });
    }

    res.status(200).json({
      success: true,
      message: `Table standings for "${league.name}" recalculated successfully`,
      league,
      standings,
      table: standings
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getStandings,
  recalculateStandings
};
