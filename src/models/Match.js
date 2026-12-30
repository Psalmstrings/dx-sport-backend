const mongoose = require('mongoose');
const { getIsInMemory } = require('../config/db');
const memoryStore = require('../config/memoryStore');

const matchEventSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['GOAL', 'YELLOW_CARD', 'RED_CARD', 'SUBSTITUTION', 'PENALTY'], required: true },
    minute: { type: Number, required: true },
    player: { type: String, required: true, trim: true },
    team: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', required: true },
    detail: { type: String, default: '' }
  },
  { _id: true, timestamps: true }
);

const normalizeStatus = (status) => {
  if (!status) return 'UPCOMING';
  const s = String(status).trim().toUpperCase();
  if (['FINISHED', 'COMPLETED', 'FT', 'FULL TIME', 'FULLTIME', 'AET', 'PEN_FT', 'ENDED'].includes(s)) return 'FINISHED';
  if (['UPCOMING', 'SCHEDULED', 'NOT_STARTED', 'NOT STARTED', 'TIMED', 'NS', 'TBD'].includes(s)) return 'UPCOMING';
  if (['LIVE', 'IN_PROGRESS', 'IN PROGRESS', 'IN_PLAY', 'IN PLAY', '1H', '2H', 'HT', 'HALFTIME', 'HALF_TIME', 'ET', 'PAUSED'].includes(s)) return 'LIVE';
  if (['POSTPONED', 'PPD', 'PST', 'DELAYED'].includes(s)) return 'POSTPONED';
  if (['CANCELLED', 'CANCELED', 'CANC', 'VOID'].includes(s)) return 'CANCELLED';
  if (['ABANDONED', 'ABD', 'INTERRUPTED', 'SUSPENDED'].includes(s)) return 'ABANDONED';
  return s;
};

const matchSchema = new mongoose.Schema(
  {
    league: { type: mongoose.Schema.Types.ObjectId, ref: 'League', required: true },
    homeTeam: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', required: true },
    awayTeam: { type: mongoose.Schema.Types.ObjectId, ref: 'Team', required: true },
    matchDate: { type: Date, required: true },
    venue: { type: String, default: '' },
    matchweek: { type: Number, default: null },
    status: {
      type: String,
      set: normalizeStatus,
      enum: ['UPCOMING', 'LIVE', 'FINISHED', 'COMPLETED', 'POSTPONED', 'CANCELLED', 'ABANDONED'],
      default: 'UPCOMING'
    },
    homeScore: { type: Number, default: 0 },
    awayScore: { type: Number, default: 0 },
    halfTimeHomeScore: { type: Number, default: 0 },
    halfTimeAwayScore: { type: Number, default: 0 },
    currentMinute: { type: Number, default: 0 },
    period: { type: String, default: '' },
    events: [matchEventSchema],
    statistics: { type: mongoose.Schema.Types.Mixed, default: null },
    lineups: { type: mongoose.Schema.Types.Mixed, default: null },
    preview: { type: String, default: '' },
    report: { type: String, default: '' },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
  },
  { timestamps: true }
);

const isPostponedMatch = (match) => {
  if (!match || typeof match !== 'object') return false;
  if (normalizeStatus(match.status) === 'POSTPONED') return true;
  if (match.isPostponed === true || match.postponed === true) return true;
  if (/\b(postponed|ppd|pst)\b/i.test(String(match.period || ''))) return true;
  if (/^\s*(postponed|ppd|pst)\s*$/i.test(String(match.venue || ''))) return true;
  return false;
};

const resolveMatchStatus = (match) => {
  if (!match) return 'UPCOMING';
  if (isPostponedMatch(match)) return 'POSTPONED';
  return normalizeStatus(match.status);
};

matchSchema.index({ league: 1, matchDate: -1 });
matchSchema.index({ status: 1, matchDate: 1 });
matchSchema.index({ matchDate: -1 });

const MongooseMatch = mongoose.model('Match', matchSchema);
const memoryMatchColl = memoryStore.getCollection('matches');

const populateTeams = async (doc) => {
  if (!doc) return null;
  const Team = require('./Team');
  const League = require('./League');
  doc.homeTeam = await Team.findById(doc.homeTeam);
  doc.awayTeam = await Team.findById(doc.awayTeam);
  doc.league = await League.findById(doc.league);
  return doc;
};

const MatchProxy = new Proxy(MongooseMatch, {
  get(target, prop) {
    if (getIsInMemory()) {
      if (prop === 'create') {
        return async (data) => {
          const doc = await memoryMatchColl.create(data);
          doc.save = async function () {
            this.updatedAt = new Date();
            memoryMatchColl.documents.set(this._id.toString(), this);
            return this;
          };
          return doc;
        };
      }
      if (prop === 'find') {
        return (query) => {
          const builder = memoryMatchColl.find(query);
          const origThen = builder.then;
          builder.then = async function (resolve, reject) {
            const list = await new Promise((res) => origThen.call(builder, res));
            const populated = await Promise.all(list.map((m) => populateTeams({ ...m })));
            resolve(populated);
          };
          return builder;
        };
      }
      if (prop === 'findById') {
        return (id) => {
          return {
            populate: function () { return this; },
            select: function () { return this; },
            lean: function () { return this; },
            then: async function (resolve, reject) {
              try {
                const doc = await memoryMatchColl.findById(id);
                if (!doc) return resolve(null);
                doc.save = async function () {
                  this.updatedAt = new Date();
                  memoryMatchColl.documents.set(this._id.toString(), this);
                  return this;
                };
                resolve(await populateTeams(doc));
              } catch (e) { reject(e); }
            }
          };
        };
      }
      if (prop === 'countDocuments') return memoryMatchColl.countDocuments.bind(memoryMatchColl);
      if (prop === 'findByIdAndDelete') return memoryMatchColl.findByIdAndDelete.bind(memoryMatchColl);
    }
    return MongooseMatch[prop];
  }
});

MatchProxy.normalizeStatus = normalizeStatus;
MatchProxy.isPostponedMatch = isPostponedMatch;
MatchProxy.resolveMatchStatus = resolveMatchStatus;

module.exports = MatchProxy;
