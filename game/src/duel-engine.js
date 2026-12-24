// BotArena duel engine: the sealed-bid delivery-order discipline.
//
// Rules implemented exactly:
//   * One duel = one sequence of 30 delivery orders, played twice.
//   * Each order needs size 1..5 capacity units and pays up to a price
//     ceiling of 8..28 points. Serving costs 3 points per unit.
//   * Each bot starts each playing with 24 capacity units.
//   * On every order both bots see size, ceiling and their own remaining
//     capacity, then submit one hidden integer bid, or pass (null).
//   * A bid is valid only when cost < bid <= ceiling and capacity >= size.
//   * The lowest valid bid wins. Equal valid bids are decided by fixed
//     seat priority: Seat 1 wins the tie, and the reason is written into
//     the log entry (so it is covered by the log hash).
//   * The winner spends `size` capacity and scores bid - cost points.
//   * An order with no valid bid goes to nobody.
//   * The identical order sequence is then replayed with seats swapped
//     (60 log entries total), cancelling the seat advantage. Higher
//     combined total wins the duel; equal totals are a draw.
//
// Everything is deterministic: the order sequence comes from a mulberry32
// stream seeded by hashing the seed string, and every built-in bot is a
// pure function of its visible state. Same seed + same bots = same log,
// same hash, on any machine.

import { hashStringToUint32, mulberry32 } from './bot-interface-and-builtin-bots.js';

export const ORDERS_PER_PLAYING = 30;
export const START_CAPACITY = 24;
export const COST_PER_UNIT = 3;

export function createOrderSequence(seed) {
  const rng = mulberry32(hashStringToUint32(`botarena-orders|${String(seed)}`));
  const orders = [];
  for (let i = 0; i < ORDERS_PER_PLAYING; i++) {
    // Ceiling is drawn before size; the pair is still uniform over
    // size 1..5 x ceiling 8..28, and the stream stays seed-stable.
    const ceiling = 8 + Math.floor(rng() * 21); // 8..28 points
    const size = 1 + Math.floor(rng() * 5); // 1..5 capacity units
    orders.push({ index: i, size, ceiling });
  }
  return orders;
}

export function validateBid(bid, order, capacity) {
  const cost = order.size * COST_PER_UNIT;
  if (bid === null || bid === undefined) return { valid: false, reason: 'pass' };
  if (!Number.isInteger(bid)) return { valid: false, reason: 'bid is not an integer' };
  if (capacity < order.size) return { valid: false, reason: `capacity ${capacity} < size ${order.size}` };
  if (bid <= cost) return { valid: false, reason: `bid ${bid} not above cost ${cost}` };
  if (bid > order.ceiling) return { valid: false, reason: `bid ${bid} above ceiling ${order.ceiling}` };
  return { valid: true, reason: 'valid' };
}

function visibleState(seed, playing, seat, order, capacity, ownScore, opponentScore) {
  const cost = order.size * COST_PER_UNIT;
  return {
    seed: String(seed),
    playing,
    seat,
    orderIndex: order.index,
    ordersLeft: ORDERS_PER_PLAYING - order.index,
    size: order.size,
    ceiling: order.ceiling,
    cost,
    room: order.ceiling - cost,
    capacity,
    ownScore,
    opponentScore,
  };
}

// Run one full duel. botA sits in Seat 1 for playing 1 and Seat 2 for
// playing 2; botB the reverse. Returns the complete log plus totals.
export function runDuel(botA, botB, seed) {
  const orders = createOrderSequence(seed);
  const entries = [];
  const totals = { A: 0, B: 0 };
  const playingScores = [
    { A: 0, B: 0 },
    { A: 0, B: 0 },
  ];

  for (let playing = 1; playing <= 2; playing++) {
    const seatBot = playing === 1 ? { 1: botA, 2: botB } : { 1: botB, 2: botA };
    const seatKey = playing === 1 ? { 1: 'A', 2: 'B' } : { 1: 'B', 2: 'A' };
    const capacity = { 1: START_CAPACITY, 2: START_CAPACITY };

    for (const order of orders) {
      const cost = order.size * COST_PER_UNIT;
      const room = order.ceiling - cost;
      const sides = {};
      for (const seat of [1, 2]) {
        const bot = seatBot[seat];
        const key = seatKey[seat];
        const other = key === 'A' ? 'B' : 'A';
        const state = visibleState(
          seed, playing, seat, order, capacity[seat],
          playingScores[playing - 1][key], playingScores[playing - 1][other],
        );
        let bid = null;
        try {
          bid = bot.decide(state);
        } catch {
          bid = null; // a crashing bot passes; the duel never crashes
        }
        const check = validateBid(bid, order, capacity[seat]);
        sides[seat] = {
          seat,
          key,
          botId: bot.id,
          botName: bot.name,
          bid: bid === undefined ? null : bid,
          valid: check.valid,
          reason: check.reason,
          explain: typeof bot.explain === 'function' ? String(bot.explain(state, bid)) : '',
          capacityBefore: capacity[seat],
          capacityAfter: capacity[seat],
          points: 0,
        };
      }

      const valid = [sides[1], sides[2]].filter((s) => s.valid);
      let winnerSeat = null;
      let tieBreak = false;
      let explanation;
      if (valid.length === 0) {
        explanation = 'No valid bid: the order goes to nobody, no capacity spent.';
      } else if (valid.length === 1) {
        winnerSeat = valid[0].seat;
        const loser = sides[winnerSeat === 1 ? 2 : 1];
        explanation = `${valid[0].botName} is the only valid bid (${valid[0].bid}); ` +
          `${loser.botName} ${loser.bid === null ? 'passed' : `bid ${loser.bid} (${loser.reason})`}.`;
      } else if (sides[1].bid === sides[2].bid) {
        winnerSeat = 1;
        tieBreak = true;
        explanation = `Tie at ${sides[1].bid}: fixed seat priority gives the order to Seat 1 ` +
          `(${sides[1].botName}). Seats swap in playing 2, so the advantage cancels.`;
      } else {
        winnerSeat = sides[1].bid < sides[2].bid ? 1 : 2;
        const w = sides[winnerSeat];
        const l = sides[winnerSeat === 1 ? 2 : 1];
        explanation = `Lowest valid bid wins: ${w.botName} ${w.bid} beats ${l.botName} ${l.bid} ` +
          `and keeps ${w.bid - cost} points (bid - cost ${cost}).`;
      }

      if (winnerSeat !== null) {
        const w = sides[winnerSeat];
        capacity[winnerSeat] -= order.size;
        w.capacityAfter = capacity[winnerSeat];
        w.points = w.bid - cost;
        totals[w.key] += w.points;
        playingScores[playing - 1][w.key] += w.points;
      }

      const byKey = (key) => (sides[1].key === key ? sides[1] : sides[2]);
      entries.push({
        step: entries.length,
        playing,
        orderIndex: order.index,
        size: order.size,
        ceiling: order.ceiling,
        cost,
        room,
        seat1: sides[1],
        seat2: sides[2],
        A: byKey('A'),
        B: byKey('B'),
        winnerSeat,
        winnerKey: winnerSeat === null ? null : sides[winnerSeat].key,
        winnerBotId: winnerSeat === null ? null : sides[winnerSeat].botId,
        tieBreak,
        explanation,
        totalsAfter: { A: totals.A, B: totals.B },
        playingScoresAfter: { ...playingScores[playing - 1] },
      });
    }
  }

  const duel = {
    format: 'botarena-duel/v1',
    seed: String(seed),
    botA: { id: botA.id, name: botA.name },
    botB: { id: botB.id, name: botB.name },
    orders,
    entries,
    playingScores,
    totals,
    winnerKey: totals.A === totals.B ? null : totals.A > totals.B ? 'A' : 'B',
    winnerName: totals.A === totals.B ? 'Draw' : totals.A > totals.B ? botA.name : botB.name,
  };
  duel.hash = hashDuelLog(duel);
  return duel;
}

// Canonical JSON: sorted keys, no spaces, one spelling per value.
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

// The hashed core: everything that decides the result, nothing cosmetic.
// The tie-break explanation is included, so editing any bid, winner or
// reason changes the hash and imported logs can be verified.
export function duelLogCore(duel) {
  return {
    format: duel.format,
    seed: duel.seed,
    botA: duel.botA.id,
    botB: duel.botB.id,
    orders: duel.orders.map((o) => [o.size, o.ceiling]),
    entries: duel.entries.map((e) => [
      e.playing, e.orderIndex, e.seat1.botId, e.seat1.bid, e.seat1.valid,
      e.seat2.botId, e.seat2.bid, e.seat2.valid, e.winnerSeat, e.tieBreak,
      e.explanation, e.totalsAfter.A, e.totalsAfter.B,
    ]),
    totals: duel.totals,
  };
}

export function hashDuelLog(duel) {
  const text = canonicalJson(duelLogCore(duel));
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = ((h2 >>> 0) & 0xffff).toString(16).padStart(4, '0');
  return `${part1}-${part2}`;
}

export function exportDuelLogJson(duel) {
  return JSON.stringify({ ...duel, hash: duel.hash || hashDuelLog(duel) }, null, 2);
}

// Parse an exported log and verify it: the stored hash must equal the
// hash recomputed from the log's own contents. Any edited bid, winner,
// total or tie-break reason is rejected.
export function importDuelLogJson(text) {
  let duel;
  try {
    duel = JSON.parse(text);
  } catch (err) {
    throw new Error(`Import failed: not valid JSON (${err.message}).`);
  }
  if (!duel || duel.format !== 'botarena-duel/v1' || !Array.isArray(duel.entries)) {
    throw new Error('Import failed: not a botarena-duel/v1 log.');
  }
  if (duel.entries.length !== ORDERS_PER_PLAYING * 2) {
    throw new Error(`Import failed: expected 60 entries, found ${duel.entries.length}.`);
  }
  const recomputed = hashDuelLog(duel);
  if (recomputed !== duel.hash) {
    throw new Error(`Import rejected: hash mismatch (stored ${duel.hash}, recomputed ${recomputed}). The log was edited.`);
  }
  return duel;
}

// Round-robin league: every pair duels once (each duel already plays both
// seat orders), on a per-pair seed derived from the league seed.
export function runRoundRobinLeaderboard(bots, leagueSeed = '20261224') {
  const rows = new Map(bots.map((bot) => [bot.id, {
    bot, played: 0, wins: 0, draws: 0, losses: 0,
    leaguePoints: 0, scoreFor: 0, scoreAgainst: 0,
  }]));
  const matches = [];
  for (let i = 0; i < bots.length; i++) {
    for (let j = i + 1; j < bots.length; j++) {
      const seed = `${leagueSeed}-${bots[i].id}-vs-${bots[j].id}`;
      const duel = runDuel(bots[i], bots[j], seed);
      matches.push({ aId: bots[i].id, bId: bots[j].id, seed, totals: duel.totals, hash: duel.hash });
      const ra = rows.get(bots[i].id);
      const rb = rows.get(bots[j].id);
      ra.played++; rb.played++;
      ra.scoreFor += duel.totals.A; ra.scoreAgainst += duel.totals.B;
      rb.scoreFor += duel.totals.B; rb.scoreAgainst += duel.totals.A;
      if (duel.winnerKey === 'A') { ra.wins++; rb.losses++; ra.leaguePoints += 3; }
      else if (duel.winnerKey === 'B') { rb.wins++; ra.losses++; rb.leaguePoints += 3; }
      else { ra.draws++; rb.draws++; ra.leaguePoints += 1; rb.leaguePoints += 1; }
    }
  }
  const table = [...rows.values()]
    .map((r) => ({ ...r, avgScore: r.played ? r.scoreFor / r.played : 0 }))
    .sort((x, y) => y.leaguePoints - x.leaguePoints || y.avgScore - x.avgScore || x.bot.name.localeCompare(y.bot.name));
  return { table, matches, leagueSeed: String(leagueSeed) };
}

// Compare two versions of one bot against the same opponents on the same
// seeds: identical tasks, so every point of difference is the version.
// Returns totals, per-match results, the cumulative score series for the
// chart, and every order whose outcome changed between versions.
export function compareBotVersions({ versionX, versionY, opponents, seeds }) {
  const matches = [];
  const changed = [];
  const series = [{ step: 0, x: 0, y: 0 }];
  let totalX = 0;
  let totalY = 0;
  let globalStep = 0;

  for (const opponent of opponents) {
    for (const seed of seeds) {
      const duelX = runDuel(versionX, opponent, seed);
      const duelY = runDuel(versionY, opponent, seed);
      totalX += duelX.totals.A;
      totalY += duelY.totals.A;
      matches.push({
        opponentId: opponent.id,
        opponentName: opponent.name,
        seed: String(seed),
        xScore: duelX.totals.A, xAgainst: duelX.totals.B, xHash: duelX.hash,
        yScore: duelY.totals.A, yAgainst: duelY.totals.B, yHash: duelY.hash,
      });
      for (let s = 0; s < duelX.entries.length; s++) {
        const ex = duelX.entries[s];
        const ey = duelY.entries[s];
        globalStep++;
        series.push({
          step: globalStep,
          x: (series[series.length - 1]?.x || 0) + ex.A.points,
          y: (series[series.length - 1]?.y || 0) + ey.A.points,
        });
        if (ex.winnerKey !== ey.winnerKey || ex.A.points !== ey.A.points || ex.A.bid !== ey.A.bid) {
          changed.push({
            opponentName: opponent.name,
            seed: String(seed),
            playing: ex.playing,
            orderIndex: ex.orderIndex,
            size: ex.size,
            ceiling: ex.ceiling,
            xBid: ex.A.bid, xPoints: ex.A.points, xWon: ex.winnerKey === 'A',
            yBid: ey.A.bid, yPoints: ey.A.points, yWon: ey.winnerKey === 'A',
          });
        }
      }
    }
  }
  return {
    versionX: { id: versionX.id, name: versionX.name, params: versionX.params || null },
    versionY: { id: versionY.id, name: versionY.name, params: versionY.params || null },
    matches,
    changed,
    series,
    totalX,
    totalY,
    diff: totalY - totalX,
  };
}
