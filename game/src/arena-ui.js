// BotArena UI: five screens (Arena, Replay, Leaderboard, Compare,
// Developer) over the deterministic duel engine. No framework, no network:
// every screen is rendered from the same in-memory duel log, so what you
// watch live is exactly what Replay steps through and what the hash covers.

import {
  builtinBots, findBotById, makeCustomBot, BOT_INTERFACE_EXAMPLE,
} from './bot-interface-and-builtin-bots.js';
import {
  runDuel, runRoundRobinLeaderboard, compareBotVersions,
  exportDuelLogJson, importDuelLogJson, START_CAPACITY,
} from './duel-engine.js';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const state = {
  tab: 'arena',
  customBots: [],
  botAId: 'taktik',
  botBId: 'kalkulator',
  seed: '20261224',
  duel: null,
  step: 11, // opening frame: order 12 revealed, history already readable
  playing: false,
  timer: null,
  speed: 1,
  muted: false,
  audio: null,
  leaderboard: null,
  compare: {
    x: { marginShare: 0.35, minMargin: 1, lateSpend: false },
    y: { marginShare: 0.70, minMargin: 5, lateSpend: true },
  },
  compareResult: null,
  devMsg: '',
  devMsgClass: '',
  replayMsg: '',
  replayMsgClass: '',
};

const allBots = () => [...builtinBots, ...state.customBots];
const botById = (id) => findBotById(id, state.customBots) || builtinBots[0];
const botForKey = (key) => botById(key === 'A' ? state.duel.botA.id : state.duel.botB.id);

// ------------------------------------------------------------------ sound
// Procedural Web Audio blips; created lazily on first user gesture.
function beep(freq, dur = 0.09, type = 'sine', gain = 0.05) {
  if (state.muted) return;
  try {
    if (!state.audio) state.audio = new (window.AudioContext || window.webkitAudioContext)();
    const ctx = state.audio;
    if (ctx.state === 'suspended') ctx.resume();
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    amp.gain.setValueAtTime(gain, ctx.currentTime);
    amp.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    osc.connect(amp).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur);
  } catch { /* audio is decoration; never break the duel for it */ }
}
const soundForEntry = (entry) => {
  if (!entry || entry.winnerKey === null) beep(220, 0.08, 'triangle', 0.03);
  else if (entry.tieBreak) { beep(660, 0.09); setTimeout(() => beep(880, 0.1), 90); }
  else beep(520 + entry[entry.winnerKey].points * 28, 0.1);
};

// ------------------------------------------------------------------ robot
function robotSvg(color, mood) {
  const eyes = mood === 'win'
    ? '<path d="M38 52 q6 -8 12 0 M70 52 q6 -8 12 0" stroke="#0b1220" stroke-width="5" fill="none" stroke-linecap="round"/>'
    : '<circle cx="44" cy="50" r="6" fill="#0b1220"/><circle cx="76" cy="50" r="6" fill="#0b1220"/>';
  const mouth = mood === 'win'
    ? '<path d="M46 72 q14 12 28 0" stroke="#0b1220" stroke-width="5" fill="none" stroke-linecap="round"/>'
    : mood === 'lose'
      ? '<path d="M48 78 q12 -8 24 0" stroke="#0b1220" stroke-width="5" fill="none" stroke-linecap="round"/>'
      : '<rect x="48" y="70" width="24" height="5" rx="2.5" fill="#0b1220"/>';
  return `<svg viewBox="0 0 120 112" width="128" height="118" role="img" aria-label="robot">
    <line x1="60" y1="8" x2="60" y2="24" stroke="${color}" stroke-width="5" stroke-linecap="round"/>
    <circle cx="60" cy="8" r="6" fill="${color}"/>
    <rect x="18" y="24" width="84" height="66" rx="16" fill="${color}"/>
    <rect x="8" y="46" width="10" height="24" rx="5" fill="${color}" opacity=".65"/>
    <rect x="102" y="46" width="10" height="24" rx="5" fill="${color}" opacity=".65"/>
    ${eyes}${mouth}
    <rect x="38" y="94" width="44" height="12" rx="6" fill="${color}" opacity=".8"/>
  </svg>`;
}

// ------------------------------------------------------------------ stage
function botCard(key, entry) {
  const bot = botForKey(key);
  const side = entry[key];
  const won = entry.winnerKey === key;
  const mood = entry.winnerKey === null ? 'idle' : won ? 'win' : 'lose';
  const segs = Array.from({ length: START_CAPACITY }, (_, i) =>
    `<i class="${i < side.capacityAfter ? 'on' : ''}"></i>`).join('');
  const bidHtml = side.bid === null
    ? '<div class="bid pass">PASS</div>'
    : `<div class="bid" style="color:${bot.color}">${side.bid}</div>`;
  const particles = won && !reducedMotion
    ? Array.from({ length: 14 }, (_, i) => {
      const angle = (i / 14) * Math.PI * 2 + entry.step;
      const dist = 46 + ((entry.step * 7 + i * 13) % 40);
      const dx = Math.round(Math.cos(angle) * dist);
      const dy = Math.round(Math.sin(angle) * dist - 26);
      return `<span class="particle" style="left:50%;top:110px;background:${bot.color};--dx:${dx}px;--dy:${dy}px"></span>`;
    }).join('')
    : '';
  return `<article class="bot-card ${won ? 'winner' : ''}" style="color:${bot.color}">
    ${won ? `<div class="popup">+${side.points}</div>` : ''}${particles}
    <div class="seat">Seat ${side.seat} · Bot ${key}</div>
    <div class="robot">${robotSvg(bot.color, mood)}</div>
    <h2 style="color:${bot.color}">${esc(bot.name)}</h2>
    <div class="tagline">${esc(bot.tagline)}</div>
    <div class="score" style="color:var(--text)">${entry.totalsAfter[key]}<small> pts total</small></div>
    <div class="capbar" aria-label="capacity ${side.capacityAfter} of ${START_CAPACITY}">${segs}</div>
    <div class="captext">Capacity ${side.capacityBefore} → ${side.capacityAfter} / ${START_CAPACITY}</div>
    <div class="bidbox">
      <div class="bidlabel">Sealed bid revealed</div>
      ${bidHtml}
      <div class="explain">${esc(side.explain)}${side.valid ? '' : ` <b>(${esc(side.reason)})</b>`}</div>
    </div>
  </article>`;
}

function stageHtml(entry) {
  const winner = entry.winnerKey === null
    ? 'Nobody takes this order'
    : `${esc(botForKey(entry.winnerKey).name)} wins +${entry[entry.winnerKey].points} pts`;
  return `<div class="arena-grid">
    ${botCard('A', entry)}
    <article class="panel order-card">
      <div class="where">Playing <b>${entry.playing} / 2</b> · Order <b>${entry.orderIndex + 1} / 30</b>
        · Step <b>${entry.step + 1} / 60</b></div>
      <div class="vs">— DELIVERY ORDER —</div>
      <div class="order-facts">
        <div class="fact"><div class="k">Needs</div><div class="v">${entry.size}</div>
          <div class="captext">capacity units</div></div>
        <div class="fact"><div class="k">Ceiling</div><div class="v">${entry.ceiling}</div>
          <div class="captext">max points</div></div>
        <div class="fact"><div class="k">Cost</div><div class="v">${entry.cost}</div>
          <div class="captext">3 × ${entry.size} units</div></div>
        <div class="fact"><div class="k">Room</div><div class="v">${entry.room}</div>
          <div class="captext">ceiling − cost</div></div>
      </div>
      <div class="order-winner">${winner}</div>
      <div class="captext">Lowest valid bid wins · tie goes to Seat 1 · seats swap in playing 2</div>
    </article>
    ${botCard('B', entry)}
  </div>
  <div class="whybar ${entry.tieBreak ? 'tie' : ''}"><b>Why:</b> ${esc(entry.explanation)}</div>
  <div class="progress"><i style="width:${((entry.step + 1) / 60) * 100}%"></i></div>`;
}

function historyHtml() {
  const from = Math.max(0, state.step - 11);
  const chips = state.duel.entries.slice(from, state.step + 1).map((e) => {
    const label = e.winnerKey === null ? 'nobody' : `${botForKey(e.winnerKey).name} +${e[e.winnerKey].points}`;
    return `<button type="button" class="chip ${e.step === state.step ? 'now' : ''} ${e.tieBreak ? 'tie' : ''}"
      data-jump="${e.step}" title="${esc(e.explanation)}">P${e.playing}·#${e.orderIndex + 1} ${esc(label)}${e.tieBreak ? ' (tie→S1)' : ''}</button>`;
  }).join('');
  return `<div class="history" aria-label="Recent orders">${chips}</div>`;
}

function transportHtml(prefix) {
  return `<div class="transport">
    <button type="button" data-act="restart" title="Back to step 1">⏮ Restart</button>
    <button type="button" data-act="back" title="Previous order (←)">◀ Step</button>
    <button type="button" data-act="play" class="primary">${state.playing ? '⏸ Pause' : '▶ Play'}</button>
    <button type="button" data-act="step" title="Next order (→)">Step ▶</button>
    <button type="button" data-act="end" title="Jump to final order">End ⏭</button>
    <label>Speed
      <select id="${prefix}Speed">
        ${[0.5, 1, 2, 4].map((s) => `<option value="${s}" ${state.speed === s ? 'selected' : ''}>${s}×</option>`).join('')}
      </select>
    </label>
    <span class="spacer"></span>
    <span class="captext">Step ${state.step + 1} / 60 · Space = play/pause</span>
  </div>`;
}

function botOptions(selectedId) {
  return allBots().map((b) =>
    `<option value="${esc(b.id)}" ${b.id === selectedId ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
}

// ------------------------------------------------------------------ screens
function renderArena() {
  const entry = state.duel.entries[state.step];
  $('#screen-arena').innerHTML = `
    <div class="controls">
      <label>Bot A <select id="botA">${botOptions(state.botAId)}</select></label>
      <label>Bot B <select id="botB">${botOptions(state.botBId)}</select></label>
      <label>Seed <input id="seedInput" value="${esc(state.seed)}" size="12" inputmode="numeric"></label>
      <button type="button" id="startDuel" class="primary">▶ Start Duel</button>
      <button type="button" id="swapBots">⇄ Swap bots</button>
      <span class="captext">Same seed + same bots = same 60-entry log, every time.</span>
    </div>
    ${stageHtml(entry)}
    ${transportHtml('arena')}
    ${historyHtml()}
    <p class="rules"><b>Rules:</b> 30 orders (size 1–5, ceiling 8–28), 24 capacity each, cost 3/unit.
      Hidden integer bids; valid only above cost, at or under ceiling, with capacity to serve.
      Lowest valid bid wins bid − cost points; ties go to Seat 1; the same 30 orders replay with
      seats swapped. Higher combined total wins.</p>`;
  $('#startDuel').onclick = () => {
    state.botAId = $('#botA').value;
    state.botBId = $('#botB').value;
    state.seed = $('#seedInput').value.trim() || '20261224';
    newDuel(0);
    setPlaying(true);
  };
  $('#swapBots').onclick = () => {
    [state.botAId, state.botBId] = [state.botBId, state.botAId];
    newDuel(11);
  };
  wireTransport('arena');
}

function renderReplay() {
  const entry = state.duel.entries[state.step];
  const grid = state.duel.entries.map((e) =>
    `<button type="button" data-jump="${e.step}" class="${e.step === state.step ? 'now' : ''} ${e.tieBreak ? 'tie' : ''}"
      title="Playing ${e.playing} order ${e.orderIndex + 1}${e.tieBreak ? ' — tie-break to Seat 1' : ''}">${e.step + 1}</button>`).join('');
  $('#screen-replay').innerHTML = `
    <div class="controls">
      <label>Bot A <select id="replayBotA">${botOptions(state.botAId)}</select></label>
      <label>Bot B <select id="replayBotB">${botOptions(state.botBId)}</select></label>
      <label>Seed <input id="replaySeed" value="${esc(state.seed)}" size="12"></label>
      <button type="button" id="openReplay" class="primary">Open Replay</button>
      <span class="captext">Amber steps are tie-breaks decided by Seat 1 priority. Click any step to jump.</span>
    </div>
    ${stageHtml(entry)}
    ${transportHtml('replay')}
    <div class="jumpgrid" aria-label="Jump to step">${grid}</div>
    <div class="panel" style="margin-top:12px">
      <b>Export / import this duel log (JSON, hash-verified)</b>
      <textarea id="replayJson" placeholder="Export fills this box; paste a log here and Import to verify its hash."></textarea>
      <div class="transport">
        <button type="button" id="replayExport">Export JSON</button>
        <button type="button" id="replayImport">Import &amp; verify</button>
        <span class="msg ${state.replayMsgClass}">${esc(state.replayMsg)}</span>
      </div>
    </div>`;
  $('#openReplay').onclick = () => {
    state.botAId = $('#replayBotA').value;
    state.botBId = $('#replayBotB').value;
    state.seed = $('#replaySeed').value.trim() || '20261224';
    newDuel(0);
  };
  $('#replayExport').onclick = () => { $('#replayJson').value = exportDuelLogJson(state.duel); };
  $('#replayImport').onclick = () => importFrom($('#replayJson').value, 'replay');
  wireTransport('replay');
}

function renderLeaderboard() {
  if (!state.leaderboard) state.leaderboard = runRoundRobinLeaderboard(builtinBots, '20261224');
  const { table, matches } = state.leaderboard;
  const maxPts = Math.max(...table.map((r) => r.leaguePoints), 1);
  const rows = table.map((r, i) => `<tr class="clickable" data-bot="${esc(r.bot.id)}" title="Open ${esc(r.bot.name)} in Arena">
      <td>${i + 1}. <span class="dot" style="background:${r.bot.color}"></span><b>${esc(r.bot.name)}</b>
        <span class="captext">${esc(r.bot.tagline)}</span></td>
      <td>${r.played}</td><td>${r.wins}</td><td>${r.draws}</td><td>${r.losses}</td>
      <td><b>${r.leaguePoints}</b></td>
      <td><div class="ptsbar"><i style="width:${(r.leaguePoints / maxPts) * 100}%;background:${r.bot.color}"></i></div></td>
      <td>${r.avgScore.toFixed(1)}</td><td>${r.scoreFor}–${r.scoreAgainst}</td>
    </tr>`).join('');
  $('#screen-leaderboard').innerHTML = `<div class="panel">
    <h2 style="margin:2px 0 4px">Round-robin league</h2>
    <p class="captext" style="margin:0 0 8px">All 6 built-in bots, every pair duels on its own seed
      (league seed 20261224); each duel already plays both seat orders. Win = 3 league points, draw = 1.
      Click a bot to open it in the Arena.</p>
    <table><thead><tr><th>Bot</th><th>P</th><th>W</th><th>D</th><th>L</th><th>League pts</th>
      <th></th><th>Avg score</th><th>For–Against</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="captext">${matches.length} duels · deterministic: rerunning this league reproduces every hash.</p>
  </div>`;
  document.querySelectorAll('#screen-leaderboard tr[data-bot]').forEach((tr) => {
    tr.onclick = () => {
      state.botAId = tr.dataset.bot;
      if (state.botBId === state.botAId) state.botBId = 'taktik';
      newDuel(11);
      showTab('arena');
    };
  });
}

function compareBots() {
  const x = makeCustomBot({
    id: 'taktik-v1', name: 'Taktik v1', color: '#38bdf8',
    tagline: 'Baseline version.', ...state.compare.x,
  });
  const y = makeCustomBot({
    id: 'taktik-v2', name: 'Taktik v2', color: '#34d399',
    tagline: 'Tuned version.', ...state.compare.y,
  });
  return { x, y };
}

function runCompare() {
  const { x, y } = compareBots();
  const opponents = ['sprint', 'marge', 'zufall-fix'].map(botById);
  state.compareResult = compareBotVersions({
    versionX: x, versionY: y, opponents, seeds: ['20261224', '777', '42'],
  });
  return state.compareResult;
}

function chartSvg(result) {
  const w = 1180; const h = 230; const pad = 34;
  const maxStep = result.series.length - 1;
  const maxScore = Math.max(result.totalX, result.totalY, 1) * 1.08;
  const px = (s) => pad + (s / maxStep) * (w - pad * 2);
  const py = (v) => h - pad - (v / maxScore) * (h - pad * 2);
  const line = (key) => result.series.map((p) => `${px(p.step).toFixed(1)},${py(p[key]).toFixed(1)}`).join(' ');
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Cumulative score chart">
    <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#26365a"/>
    <line x1="${pad}" y1="${pad}" x2="${pad}" y2="${h - pad}" stroke="#26365a"/>
    <polyline points="${line('x')}" fill="none" stroke="#38bdf8" stroke-width="3"/>
    <polyline points="${line('y')}" fill="none" stroke="#34d399" stroke-width="3"/>
    <text x="${w - pad}" y="${py(result.totalX) - 8}" fill="#38bdf8" font-size="17" font-weight="700" text-anchor="end">v1 ${result.totalX}</text>
    <text x="${w - pad}" y="${py(result.totalY) - 8}" fill="#34d399" font-size="17" font-weight="700" text-anchor="end">v2 ${result.totalY}</text>
    <text x="${pad}" y="${h - 8}" fill="#93a5c9" font-size="13">9 duels · 540 orders, identical tasks for both versions</text>
  </svg>`;
}

function versionControls(which, title, color) {
  const p = state.compare[which];
  return `<div class="panel">
    <h3 style="margin:0;color:${color}">${title}</h3>
    <label>marginShare <b>${p.marginShare.toFixed(2)}</b> — share of room kept as margin
      <input type="range" min="0.05" max="0.95" step="0.05" value="${p.marginShare}" data-cmp="${which}.marginShare"></label>
    <label>minMargin <b>${p.minMargin}</b> — pass when room is below this
      <input type="range" min="1" max="12" step="1" value="${p.minMargin}" data-cmp="${which}.minMargin"></label>
    <label><input type="checkbox" ${p.lateSpend ? 'checked' : ''} data-cmp="${which}.lateSpend">
      lateSpend — halve margin share in the last 5 orders</label>
  </div>`;
}

function renderCompare() {
  const r = runCompare();
  const matchRows = r.matches.map((m) => `<tr><td>${esc(m.opponentName)}</td><td>${esc(m.seed)}</td>
    <td>${m.xScore}–${m.xAgainst}</td><td>${m.yScore}–${m.yAgainst}</td>
    <td style="color:${m.yScore >= m.xScore ? 'var(--green)' : 'var(--red)'}">${m.yScore - m.xScore >= 0 ? '+' : ''}${m.yScore - m.xScore}</td></tr>`).join('');
  const changedRows = r.changed.slice(0, 12).map((c) => `<tr>
    <td>${esc(c.opponentName)} · seed ${esc(c.seed)} · P${c.playing} #${c.orderIndex + 1}</td>
    <td>${c.size} / ${c.ceiling}</td>
    <td>${c.xBid === null ? 'pass' : c.xBid} → ${c.xWon ? `+${c.xPoints}` : 'lost'}</td>
    <td>${c.yBid === null ? 'pass' : c.yBid} → ${c.yWon ? `+${c.yPoints}` : 'lost'}</td></tr>`).join('');
  $('#screen-compare').innerHTML = `
    <div class="compare-head">
      <div class="panel version-card"><div class="captext">VERSION X</div>
        <h2 style="margin:2px;color:#38bdf8">Taktik v1</h2>
        <div class="total">${r.totalX}</div>
        <div class="captext">marginShare ${state.compare.x.marginShare.toFixed(2)} · minMargin ${state.compare.x.minMargin} · lateSpend ${state.compare.x.lateSpend ? 'on' : 'off'}</div></div>
      <div class="diffbox"><div class="captext">v2 − v1</div>
        <div class="diff" style="color:${r.diff >= 0 ? 'var(--green)' : 'var(--red)'}">${r.diff >= 0 ? '+' : ''}${r.diff}</div>
        <div class="captext">same opponents<br>same seeds</div></div>
      <div class="panel version-card"><div class="captext">VERSION Y</div>
        <h2 style="margin:2px;color:#34d399">Taktik v2</h2>
        <div class="total">${r.totalY}</div>
        <div class="captext">marginShare ${state.compare.y.marginShare.toFixed(2)} · minMargin ${state.compare.y.minMargin} · lateSpend ${state.compare.y.lateSpend ? 'on' : 'off'}</div></div>
    </div>
    <div class="sliders">${versionControls('x', 'Tune v1', '#38bdf8')}${versionControls('y', 'Tune v2', '#34d399')}</div>
    ${chartSvg(r)}
    <div class="devgrid" style="margin-top:12px">
      <div class="panel"><h3 style="margin-top:0">Per-duel results</h3>
        <table><thead><tr><th>Opponent</th><th>Seed</th><th>v1</th><th>v2</th><th>Δ</th></tr></thead>
        <tbody>${matchRows}</tbody></table></div>
      <div class="panel"><h3 style="margin-top:0">Orders that changed (${r.changed.length})</h3>
        <table><thead><tr><th>Where</th><th>Size/Ceil</th><th>v1 bid → result</th><th>v2 bid → result</th></tr></thead>
        <tbody>${changedRows}</tbody></table>
        <p class="captext">First 12 shown. Identical tasks: every difference is the version, not luck.</p></div>
    </div>
    <p class="rules"><b>Developer strip:</b> both versions are <code>makeCustomBot({marginShare, minMargin, lateSpend})</code>
      run through <code>compareBotVersions()</code> against Sprint, Marge and Zufall-fix on seeds 20261224, 777, 42.
      Drag a slider and the whole comparison reruns deterministically.</p>`;
  document.querySelectorAll('[data-cmp]').forEach((input) => {
    input.oninput = () => {
      const [which, key] = input.dataset.cmp.split('.');
      state.compare[which][key] = input.type === 'checkbox' ? input.checked : Number(input.value);
      renderCompare();
    };
  });
}

function renderDeveloper() {
  $('#screen-developer').innerHTML = `<div class="devgrid">
    <div class="panel">
      <h2 style="margin-top:0">Bot interface: decide(visibleState) → bid | null</h2>
      <pre>${esc(BOT_INTERFACE_EXAMPLE)}</pre>
      <h3>Add your bot in 3 steps</h3>
      <ol>
        <li>Copy the object above; give it a unique <code>id</code>, name and colour.</li>
        <li>Write <code>decide()</code> from the visible state only — size, ceiling, cost,
          room, your capacity, orders left. Stay deterministic: no Math.random, no clock.</li>
        <li>Register it with the tuner (right) for instant Arena duels, or push it onto
          <code>builtinBots</code> in <code>src/bot-interface-and-builtin-bots.js</code>.</li>
      </ol>
      <p class="captext">A crashing decide() is treated as a pass; an invalid bid simply cannot win.</p>
    </div>
    <div>
      <div class="panel">
        <h2 style="margin-top:0">Custom bot tuner</h2>
        <div class="controls">
          <label>Name <input id="customName" value="My Taktik" size="14"></label>
          <label>Colour <input id="customColor" type="color" value="#38bdf8"></label>
        </div>
        <div class="sliders" style="grid-template-columns:1fr">
          <label>marginShare <b id="customShareVal">0.55</b>
            <input type="range" id="customShare" min="0.05" max="0.95" step="0.05" value="0.55"></label>
          <label>minMargin <b id="customMarginVal">3</b>
            <input type="range" id="customMargin" min="1" max="12" step="1" value="3"></label>
          <label><input type="checkbox" id="customLate" checked> lateSpend in last 5 orders</label>
        </div>
        <button type="button" id="addCustom" class="primary">Add to Arena &amp; duel Taktik</button>
        <span class="captext">${state.customBots.length} custom bot(s) registered this session.</span>
      </div>
      <div class="panel" style="margin-top:12px">
        <h2 style="margin-top:0">Duel log export / import</h2>
        <textarea id="devJson" placeholder="Export the current duel, edit a bid, then Import — the hash check will reject it."></textarea>
        <div class="transport">
          <button type="button" id="devExport">Export current duel</button>
          <button type="button" id="devImport">Import &amp; verify hash</button>
        </div>
        <div class="msg ${state.devMsgClass}">${esc(state.devMsg)}</div>
      </div>
    </div>
  </div>`;
  const sync = () => {
    $('#customShareVal').textContent = Number($('#customShare').value).toFixed(2);
    $('#customMarginVal').textContent = $('#customMargin').value;
  };
  $('#customShare').oninput = sync;
  $('#customMargin').oninput = sync;
  $('#addCustom').onclick = () => {
    const bot = makeCustomBot({
      name: $('#customName').value.trim() || 'My Taktik',
      color: $('#customColor').value,
      marginShare: Number($('#customShare').value),
      minMargin: Number($('#customMargin').value),
      lateSpend: $('#customLate').checked,
    });
    state.customBots = [...state.customBots.filter((b) => b.id !== bot.id), bot];
    state.botAId = bot.id;
    state.botBId = 'taktik';
    newDuel(11);
    showTab('arena');
  };
  $('#devExport').onclick = () => { $('#devJson').value = exportDuelLogJson(state.duel); };
  $('#devImport').onclick = () => importFrom($('#devJson').value, 'dev');
}

function importFrom(text, where) {
  try {
    const duel = importDuelLogJson(text);
    state.duel = duel;
    state.seed = duel.seed;
    state.botAId = duel.botA.id;
    state.botBId = duel.botB.id;
    state.step = 0;
    setPlaying(false);
    const msg = `Imported and verified: hash ${duel.hash} matches the log contents.`;
    if (where === 'dev') { state.devMsg = msg; state.devMsgClass = 'ok'; }
    else { state.replayMsg = msg; state.replayMsgClass = 'ok'; }
    render();
    if (where === 'dev') showTab('replay');
  } catch (err) {
    if (where === 'dev') { state.devMsg = err.message; state.devMsgClass = 'err'; renderDeveloper(); }
    else { state.replayMsg = err.message; state.replayMsgClass = 'err'; renderReplay(); }
  }
}

// ------------------------------------------------------------------ control
function newDuel(step) {
  state.duel = runDuel(botById(state.botAId), botById(state.botBId), state.seed);
  state.step = Math.min(59, Math.max(0, step));
  setPlaying(false);
  render();
}

function setPlaying(on) {
  state.playing = on;
  clearInterval(state.timer);
  state.timer = null;
  if (on) {
    state.timer = setInterval(() => {
      if (state.step >= 59) { setPlaying(false); render(); return; }
      state.step++;
      soundForEntry(state.duel.entries[state.step]);
      render();
    }, 1250 / state.speed);
  }
}

function goStep(step, sound = false) {
  state.step = Math.min(59, Math.max(0, step));
  if (sound) soundForEntry(state.duel.entries[state.step]);
  render();
}

function wireTransport(prefix) {
  const root = state.tab === 'arena' ? $('#screen-arena') : $('#screen-replay');
  root.querySelectorAll('[data-act]').forEach((btn) => {
    btn.onclick = () => {
      const act = btn.dataset.act;
      if (act === 'restart') { setPlaying(false); goStep(0); }
      if (act === 'back') { setPlaying(false); goStep(state.step - 1, true); }
      if (act === 'step') { setPlaying(false); goStep(state.step + 1, true); }
      if (act === 'end') { setPlaying(false); goStep(59, true); }
      if (act === 'play') {
        if (!state.playing && state.step >= 59) state.step = 0;
        setPlaying(!state.playing);
        render();
      }
    };
  });
  root.querySelectorAll('[data-jump]').forEach((btn) => {
    btn.onclick = () => { setPlaying(false); goStep(Number(btn.dataset.jump), true); };
  });
  const speed = document.getElementById(`${prefix}Speed`);
  if (speed) speed.onchange = () => {
    state.speed = Number(speed.value);
    if (state.playing) setPlaying(true);
    render();
  };
}

function renderBanner() {
  $('#bannerSeed').textContent = state.duel.seed;
  $('#bannerHash').textContent = state.duel.hash;
  const d = state.duel;
  $('#bannerVerdict').textContent =
    `${d.botA.name} ${d.totals.A} — ${d.totals.B} ${d.botB.name}` +
    (d.winnerKey === null ? ' · Draw' : ` · ${d.winnerName} wins`);
}

function render() {
  renderBanner();
  document.querySelectorAll('#tabs button').forEach((b) =>
    b.classList.toggle('active', b.dataset.tab === state.tab));
  for (const tab of ['arena', 'replay', 'leaderboard', 'compare', 'developer']) {
    document.getElementById(`screen-${tab}`).classList.toggle('hidden', tab !== state.tab);
  }
  if (state.tab === 'arena') renderArena();
  if (state.tab === 'replay') renderReplay();
  if (state.tab === 'leaderboard') renderLeaderboard();
  if (state.tab === 'compare') renderCompare();
  if (state.tab === 'developer') renderDeveloper();
}

function showTab(tab) {
  state.tab = tab;
  if (tab !== 'arena' && tab !== 'replay') setPlaying(false);
  render();
}

document.querySelectorAll('#tabs button').forEach((b) => {
  b.onclick = () => showTab(b.dataset.tab);
});

$('#muteBtn').onclick = () => {
  state.muted = !state.muted;
  $('#muteBtn').textContent = state.muted ? 'Sound: off' : 'Sound: on';
  if (!state.muted) beep(660, 0.08);
};

document.addEventListener('keydown', (ev) => {
  const tag = (ev.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  if (ev.code === 'Space') {
    ev.preventDefault();
    if (!state.playing && state.step >= 59) state.step = 0;
    setPlaying(!state.playing);
    render();
  } else if (ev.key === 'ArrowRight') { setPlaying(false); goStep(state.step + 1, true); }
  else if (ev.key === 'ArrowLeft') { setPlaying(false); goStep(state.step - 1, true); }
  else if (ev.key.toLowerCase() === 'm') $('#muteBtn').click();
  else if (['1', '2', '3', '4', '5'].includes(ev.key)) {
    showTab(['arena', 'replay', 'leaderboard', 'compare', 'developer'][Number(ev.key) - 1]);
  }
});

// Screenshot staging: ?shot=arena|replay|leaderboard|compare opens that
// screen paused on a readable frame. Normal visits land on the Arena.
const shot = new URLSearchParams(location.search).get('shot');
state.duel = runDuel(botById(state.botAId), botById(state.botBId), state.seed);
if (shot === 'replay') { state.tab = 'replay'; state.step = 41; } // playing 2, seats swapped
else if (shot === 'leaderboard') state.tab = 'leaderboard';
else if (shot === 'compare') state.tab = 'compare';
else { state.tab = 'arena'; state.step = 11; }
render();
