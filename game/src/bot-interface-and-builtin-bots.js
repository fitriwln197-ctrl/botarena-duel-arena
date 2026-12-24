// BotArena bot interface and the six deterministic built-in bots.
//
// A bot is a plain object:
//   {
//     id: 'my-bot',            // stable slug, used in logs and hashes
//     name: 'My Bot',          // display name
//     tagline: 'One line.',    // shown on the arena card
//     color: '#22d3ee',        // accent colour for card, bar and chart
//     decide(visibleState) {   // -> integer bid, or null to pass
//       return visibleState.cost + 1;
//     },
//     explain(visibleState, bid) { return 'why this bid'; } // optional
//   }
//
// visibleState is everything a bot may legally see on its turn:
//   seed, playing (1|2), seat (1|2), orderIndex (0..29), ordersLeft
//   (including this order), size (1..5 capacity units), ceiling (8..28),
//   cost (3 * size), room (ceiling - cost), capacity (own units left),
//   ownScore, opponentScore (totals so far in this playing).
// A bid is valid only when cost < bid <= ceiling and capacity >= size.
// Bots must be deterministic: same visibleState in, same bid out. The
// seeded bot below derives its randomness from the visible state itself,
// never from Math.random or the clock, so a duel replays byte for byte.

export const BOT_INTERFACE_EXAMPLE = `// Add a bot in three steps:
// 1. Copy this object and give it a unique id, name and colour.
// 2. Write decide(): return an integer bid, or null to pass.
//    You see size, ceiling, cost, room, your capacity and ordersLeft.
//    A bid counts only when cost < bid <= ceiling and capacity >= size.
// 3. Register it in the Developer tab tuner, or push it onto builtinBots.
const myBot = {
  id: 'my-bot',
  name: 'My Bot',
  tagline: 'Bids halfway into the room.',
  color: '#38bdf8',
  decide(state) {
    if (state.capacity < state.size || state.room < 2) return null;
    return state.cost + Math.max(1, Math.round(state.room * 0.5));
  },
  explain(state, bid) {
    return bid === null ? 'Pass: room too thin.' : 'Half the room as margin.';
  },
};`;

// Small string hash (FNV-1a) so seeded bots can derive a stable stream
// from the visible state without any shared mutable RNG.
export function hashStringToUint32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// mulberry32: tiny deterministic PRNG, identical in every browser and Node.
export function mulberry32(seedUint32) {
  let a = seedUint32 >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clampBid = (state, bid) => {
  if (bid === null || bid === undefined) return null;
  const value = Math.round(bid);
  if (value <= state.cost || value > state.ceiling) return null;
  if (state.capacity < state.size) return null;
  return value;
};

// --- Sprint: bid cost+1, chase volume, accept 1 point per order. --------
const sprint = {
  id: 'sprint',
  name: 'Sprint',
  tagline: 'Lowest legal bid, maximum volume.',
  color: '#22d3ee',
  decide(state) {
    return clampBid(state, state.cost + 1);
  },
  explain(state, bid) {
    return bid === null
      ? 'Pass: no capacity or no room above cost.'
      : 'Cost + 1: wins almost every auction it can serve, keeps 1 point.';
  },
};

// --- Marge: only play when the margin is worth the capacity. ------------
const marge = {
  id: 'marge',
  name: 'Marge',
  tagline: 'Passes thin orders, bids for margin.',
  color: '#fbbf24',
  decide(state) {
    if (state.room < 4) return null;
    return clampBid(state, Math.max(state.cost + 3, Math.floor(state.ceiling * 0.82)));
  },
  explain(state, bid) {
    return bid === null
      ? `Pass: room ${state.room} is under the 4-point margin floor.`
      : 'Bids near 82% of ceiling: fewer wins, fatter margin each.';
  },
};

// --- Taktik: adapts its margin share to remaining capacity. -------------
// scarcity = capacity per remaining order. Scarce capacity is precious,
// so Taktik keeps a large share of the room (high bid, selective wins);
// abundant capacity must be spent before it expires, so the share drops.
// In the endgame (<=5 orders left) the share halves again to convert
// leftover capacity into points instead of dying with it unused.
export function taktikShare(state) {
  const scarcity = state.capacity / Math.max(1, state.ordersLeft);
  let share = scarcity <= 0.8 ? 0.72 : scarcity <= 1.2 ? 0.5 : 0.3;
  if (state.ordersLeft <= 5) share *= 0.5;
  return { scarcity, share };
}

const taktik = {
  id: 'taktik',
  name: 'Taktik',
  tagline: 'Adapts margin to remaining capacity.',
  color: '#34d399',
  decide(state) {
    const { scarcity, share } = taktikShare(state);
    if (scarcity < 0.8 && state.room < 4 && state.ordersLeft > 5) return null;
    return clampBid(state, state.cost + Math.max(1, Math.round(state.room * share)));
  },
  explain(state, bid) {
    const { scarcity, share } = taktikShare(state);
    if (bid === null) return `Pass: capacity scarce (${scarcity.toFixed(2)}/order) and room thin.`;
    return `Scarcity ${scarcity.toFixed(2)}/order -> keeps ${Math.round(share * 100)}% of room` +
      (state.ordersLeft <= 5 ? ' (endgame: share halved to spend capacity).' : '.');
  },
};

// --- Zufall-fix: seeded pseudo-random, fully replayable. ----------------
const zufallFix = {
  id: 'zufall-fix',
  name: 'Zufall-fix',
  tagline: 'Seeded dice: same seed, same bids.',
  color: '#f472b6',
  decide(state) {
    const key = `${state.seed}|${state.playing}|${state.seat}|${state.orderIndex}`;
    const rng = mulberry32(hashStringToUint32(key));
    if (rng() < 0.14) return null;
    if (state.room < 1) return null;
    return clampBid(state, state.cost + 1 + Math.floor(rng() * state.room));
  },
  explain(state, bid) {
    return bid === null
      ? 'Seeded roll said pass (14% of orders).'
      : 'Seeded roll picked this bid; replaying the seed reproduces it.';
  },
};

// --- Sabar: patient sniper, only rich orders, bid just under ceiling. ---
const sabar = {
  id: 'sabar',
  name: 'Sabar',
  tagline: 'Waits for rich orders only.',
  color: '#a78bfa',
  decide(state) {
    if (state.room < 8) return null;
    return clampBid(state, state.ceiling - 2);
  },
  explain(state, bid) {
    return bid === null
      ? `Pass: room ${state.room} below the 8-point patience threshold.`
      : 'Rich order: bids ceiling - 2 and banks almost the whole room.';
  },
};

// --- Kalkulator: share of room scaled by room per capacity unit. --------
const kalkulator = {
  id: 'kalkulator',
  name: 'Kalkulator',
  tagline: 'Prices every capacity unit.',
  color: '#fb923c',
  decide(state) {
    if (state.room < 1) return null;
    const perUnit = state.room / state.size;
    const share = Math.min(0.85, Math.max(0.2, 0.2 + perUnit * 0.09));
    return clampBid(state, state.cost + Math.max(1, Math.round(state.room * share)));
  },
  explain(state, bid) {
    if (bid === null) return 'Pass: nothing above cost to win.';
    const perUnit = (state.room / state.size).toFixed(1);
    return `Room per unit is ${perUnit}; share scales with that value.`;
  },
};

export const builtinBots = [sprint, marge, taktik, zufallFix, sabar, kalkulator];

export function findBotById(id, extraBots = []) {
  return [...builtinBots, ...extraBots].find((bot) => bot.id === id) || null;
}

// Custom bot from the Developer tuner / Compare versions. marginShare is
// the fraction of the room kept as margin; minMargin is the smallest room
// worth playing; lateSpend halves the share in the last five orders so
// leftover capacity gets converted instead of expiring.
export function makeCustomBot({ id, name, tagline, color, marginShare, minMargin, lateSpend }) {
  const share0 = Math.min(0.95, Math.max(0.02, Number(marginShare) || 0.5));
  const floor = Math.max(1, Math.round(Number(minMargin) || 1));
  return {
    id: id || `custom-${hashStringToUint32(String(name || 'bot')).toString(16)}`,
    name: name || 'Custom Bot',
    tagline: tagline || `marginShare ${share0}, minMargin ${floor}${lateSpend ? ', lateSpend on' : ''}.`,
    color: color || '#38bdf8',
    params: { marginShare: share0, minMargin: floor, lateSpend: Boolean(lateSpend) },
    decide(state) {
      if (state.room < floor) return null;
      let share = share0;
      if (lateSpend && state.ordersLeft <= 5) share *= 0.5;
      return clampBid(state, state.cost + Math.max(1, Math.round(state.room * share)));
    },
    explain(state, bid) {
      if (bid === null) return `Pass: room ${state.room} under minMargin ${floor}.`;
      const late = lateSpend && state.ordersLeft <= 5;
      return `Keeps ${Math.round(share0 * (late ? 50 : 100))}% of room` +
        (late ? ' (lateSpend halves the share in the endgame).' : '.');
    },
  };
}
