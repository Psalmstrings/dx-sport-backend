const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '../.env') });

const connectDB = require('../src/config/db');
const seedDatabase = require('../src/utils/seeder');
const errorHandler = require('../src/middlewares/errorHandler');

const authRoutes = require('../src/routes/authRoutes');
const matchRoutes = require('../src/routes/matchRoutes');
const tableRoutes = require('../src/routes/tableRoutes');
const teamRoutes = require('../src/routes/teamRoutes');
const leagueRoutes = require('../src/routes/leagueRoutes');
const metaRoutes = require('../src/routes/metaRoutes');

const app = express();
app.use(express.json());
app.use(cors());

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/matches', matchRoutes);
app.use('/api/v1/table', tableRoutes);
app.use('/api/v1/teams', teamRoutes);
app.use('/api/v1/leagues', leagueRoutes);
app.use(metaRoutes);
app.use(errorHandler);

let server;
let serverPort;

const request = (method, reqPath, body = null, headers = {}, isRawPath = false) => {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: serverPort,
        path: isRawPath ? reqPath : `/api/v1${reqPath}`,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
          ...headers
        }
      },
      (res) => {
        let resBody = '';
        res.on('data', (chunk) => (resBody += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: JSON.parse(resBody), raw: resBody });
          } catch (e) {
            resolve({ status: res.statusCode, raw: resBody });
          }
        });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
};

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

async function runTests() {
  console.log('================================================================');
  console.log('       LIVE SCORE & DEDICATED NPFL HUB VERIFICATION TESTS       ');
  console.log('================================================================');

  await connectDB();
  await seedDatabase();

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      serverPort = server.address().port;
      resolve();
    });
  });

  const loginRes = await request('POST', '/auth/login', {
    email: 'admin@dxsport.com',
    password: 'admin123'
  });
  assert(loginRes.status === 200 && loginRes.data.token, 'Admin login failed');
  const authHeaders = { Authorization: `Bearer ${loginRes.data.token}` };

  // Ensure NPFL has at least 2 teams (if in-memory DB has none yet, create 2 temporary teams)
  const leaguesRes = await request('GET', '/leagues');
  const npfl = leaguesRes.data.leagues.find((l) => l.code === 'NPFL');
  assert(npfl, 'NPFL league must exist');

  let teamsRes = await request('GET', `/teams?competition=${npfl._id}`);
  let npflTeams = teamsRes.data.teams || [];
  const createdTempTeamIds = [];

  if (npflTeams.length < 2) {
    const t1 = await request('POST', '/teams', {
      name: 'Enyimba Test FC',
      shortName: 'Enyimba',
      code: 'ENY',
      stadium: 'Enyimba International Stadium',
      competitions: [npfl._id]
    }, authHeaders);
    assert(t1.status === 201 && t1.data?.team?._id, `Create team 1 failed: ${JSON.stringify(t1)}`);
    const t2 = await request('POST', '/teams', {
      name: 'Remo Stars Test FC',
      shortName: 'Remo Stars',
      code: 'REM',
      stadium: 'Remo Stars Stadium',
      competitions: [npfl._id]
    }, authHeaders);
    assert(t2.status === 201 && t2.data?.team?._id, `Create team 2 failed: ${JSON.stringify(t2)}`);
    createdTempTeamIds.push(t1.data.team._id, t2.data.team._id);
    teamsRes = await request('GET', `/teams?competition=${npfl._id}`);
    npflTeams = teamsRes.data.teams;
  }

  const teamA = npflTeams[0];
  const teamB = npflTeams[1];
  const createdMatchIds = [];

  try {
    const now = Date.now();
    const mkMatch = async (payload) => {
      const r = await request('POST', '/matches', payload, authHeaders);
      assert(r.status === 201, `Create match failed: ${JSON.stringify(r)}`);
      createdMatchIds.push(r.data.match._id);
      return r.data.match;
    };

    // Create 1 LIVE, 2 UPCOMING (out of chronological order), 1 FINISHED, 1 CANCELLED, 1 POSTPONED, 1 ABANDONED
    const mUpcomingLate = await mkMatch({
      league: npfl._id,
      homeTeam: teamA._id,
      awayTeam: teamB._id,
      matchDate: new Date(now + 48 * 3600 * 1000).toISOString(),
      matchweek: 12,
      status: 'UPCOMING'
    });
    const mUpcomingSoon = await mkMatch({
      league: npfl._id,
      homeTeam: teamB._id,
      awayTeam: teamA._id,
      matchDate: new Date(now + 4 * 3600 * 1000).toISOString(),
      matchweek: 12,
      status: 'UPCOMING'
    });
    const mLive = await mkMatch({
      league: npfl._id,
      homeTeam: teamA._id,
      awayTeam: teamB._id,
      matchDate: new Date(now - 3600 * 1000).toISOString(),
      matchweek: 11,
      status: 'LIVE',
      homeScore: 2,
      awayScore: 1,
      period: '2H'
    });
    await request('PATCH', `/matches/${mLive._id}/scoreline`, {
      homeScore: 2,
      awayScore: 1,
      status: 'LIVE',
      currentMinute: 68,
      period: '2H'
    }, authHeaders);

    const mFinished = await mkMatch({
      league: npfl._id,
      homeTeam: teamA._id,
      awayTeam: teamB._id,
      matchDate: new Date(now - 24 * 3600 * 1000).toISOString(),
      matchweek: 10,
      status: 'FINISHED',
      homeScore: 1,
      awayScore: 0
    });
    const mCancelled = await mkMatch({
      league: npfl._id,
      homeTeam: teamB._id,
      awayTeam: teamA._id,
      matchDate: new Date(now + 12 * 3600 * 1000).toISOString(),
      status: 'CANCELLED'
    });
    const mPostponed = await mkMatch({
      league: npfl._id,
      homeTeam: teamA._id,
      awayTeam: teamB._id,
      matchDate: new Date(now + 18 * 3600 * 1000).toISOString(),
      status: 'POSTPONED'
    });
    const mAbandoned = await mkMatch({
      league: npfl._id,
      homeTeam: teamB._id,
      awayTeam: teamA._id,
      matchDate: new Date(now - 2 * 3600 * 1000).toISOString(),
      status: 'ABANDONED'
    });

    // 1. Verify /api/v1/matches/live-score filtering and prioritization
    const liveScoreRes = await request('GET', '/matches/live-score');
    assert(liveScoreRes.status === 200 && liveScoreRes.data.success, 'live-score endpoint failed');

    const ids = liveScoreRes.data.matches.map((m) => String(m._id));
    assert(ids.includes(String(mLive._id)), 'LIVE match missing from live-score');
    assert(ids.includes(String(mUpcomingSoon._id)), 'Upcoming soon match missing from live-score');
    assert(ids.includes(String(mUpcomingLate._id)), 'Upcoming late match missing from live-score');
    assert(!ids.includes(String(mFinished._id)), 'FINISHED match must NOT appear in live-score');
    assert(!ids.includes(String(mCancelled._id)), 'CANCELLED match must NOT appear in live-score');
    assert(!ids.includes(String(mPostponed._id)), 'POSTPONED match must NOT appear in live-score');
    assert(!ids.includes(String(mAbandoned._id)), 'ABANDONED match must NOT appear in live-score');

    // Verify LIVE precedes UPCOMING, and UPCOMING is chronological (soon before late)
    const idxLive = ids.indexOf(String(mLive._id));
    const idxSoon = ids.indexOf(String(mUpcomingSoon._id));
    const idxLate = ids.indexOf(String(mUpcomingLate._id));
    assert(idxLive < idxSoon && idxSoon < idxLate, `Unexpected order in live-score: live=${idxLive}, soon=${idxSoon}, late=${idxLate}`);
    console.log('✓ Test 1 passed: /matches/live-score excludes finished/cancelled/postponed/abandoned and prioritizes LIVE then chronological UPCOMING.');

    // 2. Verify automatic transition: LIVE -> FINISHED removes match; UPCOMING -> LIVE promotes match
    await request('PATCH', `/matches/${mLive._id}/scoreline`, {
      status: 'FINISHED',
      homeScore: 2,
      awayScore: 1,
      currentMinute: 90
    }, authHeaders);
    await request('PATCH', `/matches/${mUpcomingLate._id}/scoreline`, {
      status: 'LIVE',
      homeScore: 1,
      awayScore: 0,
      currentMinute: 12
    }, authHeaders);

    const liveAfterTransition = await request('GET', '/matches/live-score');
    const idsAfter = liveAfterTransition.data.matches.map((m) => String(m._id));
    assert(!idsAfter.includes(String(mLive._id)), 'Newly finished match must disappear from live-score');
    assert(idsAfter.indexOf(String(mUpcomingLate._id)) < idsAfter.indexOf(String(mUpcomingSoon._id)), 'Promoted LIVE match must move ahead of UPCOMING match');
    console.log('✓ Test 2 passed: Status transitions automatically remove FINISHED and promote UPCOMING -> LIVE.');

    // 3. Verify /api/v1/leagues/npfl hub endpoint
    const npflHub = await request('GET', '/leagues/npfl');
    assert(npflHub.status === 200 && npflHub.data.success, 'NPFL hub endpoint failed');
    assert(npflHub.data.league.code === 'NPFL', 'NPFL hub league code mismatch');
    assert(Array.isArray(npflHub.data.standings) && npflHub.data.standings.length >= 2, 'NPFL hub standings missing');
    assert(npflHub.data.matches.live.some((m) => String(m._id) === String(mUpcomingLate._id)), 'NPFL live match missing');
    assert(npflHub.data.matches.upcoming.some((m) => String(m._id) === String(mUpcomingSoon._id)), 'NPFL upcoming match missing');
    assert(npflHub.data.matches.completed.some((m) => String(m._id) === String(mFinished._id)), 'NPFL completed match must remain accessible in NPFL hub');
    assert(npflHub.data.filters.matchweeks.includes(12), 'NPFL matchweek filter missing');
    console.log('✓ Test 3 passed: /leagues/npfl returns overview, standings, partitioned matches (including completed), and filters.');

    // 4. Verify /npfl meta route
    const metaRes = await request('GET', '/npfl', null, {}, true);
    assert(metaRes.status === 200, `GET /npfl returned ${metaRes.status}`);
    assert(metaRes.raw.includes('"type":"NPFL"'), 'GET /npfl missing __DX_INITIAL_ROUTE__ type NPFL');
    console.log('✓ Test 4 passed: GET /npfl meta route serves initial NPFL route payload.');

    console.log('\n🎉 ALL LIVE SCORE & NPFL VERIFICATION TESTS PASSED!');
  } finally {
    // Cleanup temporary test matches & teams
    for (const mId of createdMatchIds) {
      await request('DELETE', `/matches/${mId}`, null, authHeaders);
    }
    for (const tId of createdTempTeamIds) {
      await request('DELETE', `/teams/${tId}`, null, authHeaders);
    }
    server.close();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n❌ VERIFICATION FAILED:', err);
    if (server) server.close();
    process.exit(1);
  });
