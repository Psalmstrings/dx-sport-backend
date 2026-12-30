'use strict';

/**
 * Replace oversized inline base64 data:image URIs on populated Team objects
 * with cacheable /api/v1/teams/:id/logo endpoints to keep list JSON payloads small.
 */
function compactTeamLogo(team) {
  if (!team || typeof team !== 'object') return team;
  const plain = typeof team.toObject === 'function' ? team.toObject() : { ...team };
  if (
    plain._id &&
    typeof plain.logo === 'string' &&
    plain.logo.startsWith('data:image/') &&
    plain.logo.length > 512
  ) {
    plain.logo = `/api/v1/teams/${plain._id}/logo`;
  }
  return plain;
}

/**
 * Normalize a populated Match document with compacted team logos and resolved status.
 */
function compactPopulatedMatch(match, resolveStatusFn = null) {
  if (!match || typeof match !== 'object') return match;
  const plain = typeof match.toObject === 'function' ? match.toObject() : { ...match };
  if (plain.homeTeam && typeof plain.homeTeam === 'object') {
    plain.homeTeam = compactTeamLogo(plain.homeTeam);
  }
  if (plain.awayTeam && typeof plain.awayTeam === 'object') {
    plain.awayTeam = compactTeamLogo(plain.awayTeam);
  }
  if (resolveStatusFn) {
    plain.status = resolveStatusFn(plain);
  }
  return plain;
}

/**
 * Normalize a populated Standings row with compacted team logo.
 */
function compactStandingsRow(row) {
  if (!row || typeof row !== 'object') return row;
  const plain = typeof row.toObject === 'function' ? row.toObject() : { ...row };
  if (plain.team && typeof plain.team === 'object') {
    plain.team = compactTeamLogo(plain.team);
  }
  return plain;
}

module.exports = {
  compactTeamLogo,
  compactPopulatedMatch,
  compactStandingsRow
};
