const User = require('../models/User');
const Team = require('../models/Team');
const League = require('../models/League');
const Post = require('../models/Post');
const Match = require('../models/Match');
const Transfer = require('../models/Transfer');
const Media = require('../models/Media');
const Standings = require('../models/Standings');
const tableService = require('../services/tableService');
const analyticsService = require('../services/analyticsService');

const seedDatabase = async () => {
  try {
    // 1. Seed Super Admin (admin@dxsport.com)
    let admin = await User.findOne({ email: 'admin@dxsport.com' });
    if (!admin) {
      admin = await User.create({
        name: 'DX Sport Admin',
        email: 'admin@dxsport.com',
        password: 'admin123',
        role: 'admin',
        status: 'active'
      });
      console.log('[Seeder] Super Admin initialized: admin@dxsport.com / admin123');
    }

    // 2. Seed Elite Admin (admin@elitesport.ng)
    let eliteAdmin = await User.findOne({ email: 'admin@elitesport.ng' });
    if (!eliteAdmin) {
      eliteAdmin = await User.create({
        name: 'Elite Sports Admin',
        email: 'admin@elitesport.ng',
        password: 'admin123',
        role: 'admin',
        status: 'active'
      });
      console.log('[Seeder] Elite Admin initialized: admin@elitesport.ng / admin123');
    }

    // 3. Seed Editor (editor@dxsport.com)
    let editor = await User.findOne({ email: 'editor@dxsport.com' });
    if (!editor) {
      editor = await User.create({
        name: 'DX Editor',
        email: 'editor@dxsport.com',
        password: 'editor123',
        role: 'editor',
        status: 'active'
      });
      console.log('[Seeder] Editor initialized: editor@dxsport.com / editor123');
    }

    // 4. Seed / Verify NPFL League (Competition)
    let npflLeague = await League.findOne({ code: 'NPFL' });
    if (!npflLeague) {
      npflLeague = await League.findOne({ shortName: 'NPFL' });
    }
    if (!npflLeague) {
      npflLeague = await League.findOne({ name: 'Nigeria Premier Football League' });
    }

    if (!npflLeague) {
      npflLeague = await League.create({
        name: 'Nigeria Premier Football League',
        shortName: 'NPFL',
        code: 'NPFL',
        type: 'League',
        description: 'Top tier of the Nigerian football league system.',
        country: 'Nigeria',
        season: '2026/2027',
        standingsEnabled: true,
        isActive: true
      });
      console.log('[Seeder] NPFL League Season initialized (2026/2027)');
    } else {
      const needsNpflSave =
        npflLeague.name !== 'Nigeria Premier Football League' ||
        npflLeague.shortName !== 'NPFL' ||
        npflLeague.code !== 'NPFL' ||
        npflLeague.type !== 'League' ||
        npflLeague.country !== 'Nigeria' ||
        npflLeague.season !== '2026/2027' ||
        npflLeague.standingsEnabled !== true ||
        npflLeague.isActive !== true;
      if (needsNpflSave) {
        npflLeague.name = 'Nigeria Premier Football League';
        npflLeague.shortName = 'NPFL';
        npflLeague.code = 'NPFL';
        npflLeague.type = 'League';
        npflLeague.country = 'Nigeria';
        npflLeague.season = '2026/2027';
        npflLeague.standingsEnabled = true;
        npflLeague.isActive = true;
        await npflLeague.save();
        console.log('[Seeder] Verified & updated NPFL competition flags (2026/2027)');
      }
    }

    // 5. Verify English Premier League (EPL) record if present
    const eplLeague = await League.findOne({
      $or: [
        { code: 'EPL' },
        { name: 'English Premier League' },
        { name: 'Premier League', _id: { $ne: npflLeague._id } }
      ]
    });

    if (eplLeague && eplLeague._id.toString() !== npflLeague._id.toString()) {
      const needsEplSave =
        eplLeague.name !== 'English Premier League' ||
        eplLeague.shortName !== 'EPL' ||
        eplLeague.code !== 'EPL' ||
        eplLeague.country !== 'England' ||
        eplLeague.type !== 'League' ||
        eplLeague.standingsEnabled !== false;
      if (needsEplSave) {
        eplLeague.name = 'English Premier League';
        eplLeague.shortName = 'EPL';
        eplLeague.code = 'EPL';
        eplLeague.country = 'England';
        eplLeague.type = 'League';
        eplLeague.standingsEnabled = false;
        await eplLeague.save();
        console.log('[Seeder] Verified English Premier League (EPL) competition record');
      }

      // Safe Migration: Move any matches involving NPFL clubs from EPL to NPFL
      const eplMatchCount = await Match.countDocuments({ league: eplLeague._id });
      if (eplMatchCount > 0) {
        const [npflTeams, misassignedMatches] = await Promise.all([
          Team.find({ competitions: npflLeague._id }).select('_id').lean(),
          Match.find({ league: eplLeague._id })
        ]);
        const npflTeamIds = new Set(npflTeams.map((t) => t._id.toString()));

        let migratedCount = 0;
        for (const m of misassignedMatches) {
          const homeId = (m.homeTeam?._id || m.homeTeam || '').toString();
          const awayId = (m.awayTeam?._id || m.awayTeam || '').toString();
          if (npflTeamIds.has(homeId) || npflTeamIds.has(awayId)) {
            m.league = npflLeague._id;
            await m.save();
            migratedCount++;
          }
        }
        if (migratedCount > 0) {
          console.log(`[Seeder] Migrated ${migratedCount} misassigned Nigerian matches from EPL to NPFL`);
        }
      }

      // Purge orphaned standings for EPL if any
      const eplStandingsCount = await Standings.countDocuments({ league: eplLeague._id });
      if (eplStandingsCount > 0) {
        await Standings.deleteMany({ league: eplLeague._id });
      }
    }

    // 6. Migrate any existing teams without competitions array to NPFL
    const unlinkedTeams = await Team.find({
      $or: [{ competitions: { $exists: false } }, { competitions: { $size: 0 } }]
    });
    for (const team of unlinkedTeams) {
      team.competitions = [npflLeague._id];
      if (team.isActive === undefined) team.isActive = true;
      await team.save();
      console.log(`[Seeder] Associated existing team "${team.name}" with NPFL`);
    }

    // 7. Ensure NPFL standings exist if teams are registered
    const [npflTeamCount, existingStandingsCount] = await Promise.all([
      Team.countDocuments({ competitions: npflLeague._id, isActive: { $ne: false } }),
      Standings.countDocuments({ league: npflLeague._id })
    ]);
    if (npflTeamCount > 0 && existingStandingsCount === 0) {
      await tableService.recalculateTable(npflLeague._id);
    }

    console.log('[Seeder] System ready. Multi-competition & NPFL isolation verified.');
  } catch (error) {
    console.error('[Seeder] Error seeding database:', error.message);
  }
};

module.exports = seedDatabase;
