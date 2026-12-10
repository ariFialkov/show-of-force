// --------------------------------------------------------------- Rollerz
//
// The platform boundary. Every Rollerz SDK and Ragency call this game makes
// goes through this module: nothing else imports the SDK, sees a roundId,
// or decides an outcome.
//
// The rules it enforces, so the game cannot break them by accident:
//
//   * The server owns every outcome and every amount. Nothing here invents
//     a crash, a payout or a balance — they are only ever read off a result.
//   * One platform call is in flight at a time. A double-click, a wedged
//     frame or a retry can never open two rounds or climb two steps.
//   * play() and step() are NEVER resent once their outcome is unknown
//     (CLIENT_TIMEOUT / RECOVER_REQUIRED): a resend could charge the player
//     or climb the ladder twice. collect() is idempotent, so it is retried.
//   * Every round is collected — win, crash or walk-away — before another
//     can be played, because the server refuses a play over an open round.
//
// Amounts are whole numbers in minor units (what the SDK uses) everywhere
// in this module and everywhere it hands them to the game. Only fmt() turns
// one into something a player reads.

import { formatAmount } from '@rollerz/framework';

const ENGINE = 'STEPPER';

// Codes that mean the session is finished: every later call fails too, so
// the game stops and sends the player back to the lobby.
const SESSION_END = new Set([
  'SESSION_EXPIRED', 'PLAYER_UNAUTHORIZED',
  'SERVER_UNAUTHORIZED', 'LAUNCH_CREDENTIAL_MISSING'
]);
// Transient: the call never reached the server, so resending is safe.
const RETRYABLE = new Set(['BRIDGE_NOT_READY', 'PLAY_IN_PROGRESS', 'OPEN_TIMEOUT']);
// The call may or may not have landed. Never resend a play or a step.
const UNKNOWN_OUTCOME = new Set(['CLIENT_TIMEOUT', 'RECOVER_REQUIRED']);

let sdk = null;
let rag = null;
let state = {
  session: null,
  balance: 0,
  round: null,   // { roundId, stake, choice, data } while a round is open
  settling: false, // a collect is in flight: the round is closing
  closed: false
};

// ------------------------------------------------------------- plumbing

function requireSdk() {
  if (state.closed) throw new Error('The platform session is closed. Reload to play again.');
  if (!sdk) throw new Error('Rollerz SDK is not loaded.');
  return sdk;
}

// The SDK and Ragency arrive as globals from their script tags, which may
// still be loading when the module graph runs.
function waitForGlobal(name, timeoutMs = 10000) {
  if (window[name]) return Promise.resolve(window[name]);
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const tick = () => {
      if (window[name]) return resolve(window[name]);
      if (performance.now() - t0 > timeoutMs) {
        return reject(new Error(`${name} did not load. Check the SDK script tag.`));
      }
      setTimeout(tick, 50);
    };
    tick();
  });
}

// Every platform call runs through this one chain, so two of them can never
// overlap however the UI calls in.
let chain = Promise.resolve();
function serial(fn) {
  const next = chain.then(fn, fn);
  chain = next.then(() => {}, () => {}); // a failure must not poison the chain
  return next;
}

// What the game should DO about a failure, independent of which call failed.
export function classify(err, { call = 'call' } = {}) {
  const code = err?.code;
  const apiError = err?.name === 'RollerzApiError';
  if (!apiError) {
    // thrown locally before anything was sent (bad amount, bad choice,
    // a step the round does not offer, a call before init or after close)
    return { kind: 'local', code: null, message: err?.message ?? 'Something went wrong.' };
  }
  if (SESSION_END.has(code)) {
    return {
      kind: 'session-end', code, message: err.message,
      lobbyUrl: err.lobbyUrl, exitTarget: err.exitTarget
    };
  }
  if (code === 'BLOCKED_TERRITORY') return { kind: 'blocked', code, message: err.message };
  if (UNKNOWN_OUTCOME.has(code)) {
    return {
      kind: call === 'collect' ? 'retry' : 'reload',
      code,
      message: err.message
    };
  }
  if (RETRYABLE.has(code)) return { kind: 'retry', code, message: err.message };
  if (code === 'ROUND_OPEN') return { kind: 'round-open', code, message: err.message };
  return { kind: 'other', code: code ?? null, message: err?.message ?? 'Something went wrong.' };
}

// ------------------------------------------------------------- lifecycle

export async function bootPlatform({ onMute, onCloseRequested } = {}) {
  sdk = await waitForGlobal('RollerzSDK');
  rag = window.ragency ?? null; // optional: reporting only, never gates play

  await sdk.init({
    engineId: sdk.Engines[ENGINE],
    platformEvents: {
      MUTE_CHANGED: (msg) => onMute?.(!!msg?.payload?.muted),
      GAME_CLOSE_REQUESTED: () => { state.closed = true; onCloseRequested?.(); }
    }
  });

  const session = await sdk.openGame();
  state.session = session;
  state.balance = session.balance;
  return session;
}

export const isReady = () => !!state.session;
export const getSession = () => state.session;
export const currency = () => state.session?.currency ?? null;
export const sessionMode = () => state.session?.mode ?? 'demo';
export const balance = () => state.balance;

// The only place an amount becomes words. Every amount shown to a player
// goes through here so it carries the session's real currency.
export function fmt(minorAmount) {
  const c = currency();
  if (!c) return String(minorAmount);
  return formatAmount(Math.round(minorAmount), c);
}

// ------------------------------------------------------- stakes & choices

// The ladder's difficulties, straight from the session: 'easy' | 'medium' |
// 'hard'. The game never hardcodes this list.
export function difficulties() {
  try {
    const list = sdk?.getChoices?.() ?? [];
    return [...list];
  } catch {
    return [];
  }
}

export function defaultDifficulty() {
  try {
    return sdk?.getDefaultChoice?.() ?? difficulties()[0] ?? null;
  } catch {
    return difficulties()[0] ?? null;
  }
}

// The stakes this session allows for a difficulty. play() refuses anything
// else, so the bet UI is built from exactly this list and nothing else.
export function stakesFor(choice) {
  try {
    const list = sdk?.getPlayAmounts?.(choice ? { choice } : undefined) ?? [];
    return [...list];
  } catch {
    return [];
  }
}

// How many rungs this session's ladder has, so the mission can be built
// with one checkpoint per rung. Read from the session's preset where it is
// published; the authoritative count arrives with the round itself.
export function ladderLength(fallback = 10) {
  const s = state.session;
  const preset = s?.presets?.[s?.preset ?? s?.defaultPreset ?? 'standard'];
  const n = Number(preset?.steps ?? preset?.params?.steps);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

// ------------------------------------------------------------- the round

// The ladder speaks a different unit from the rest of the SDK. Verified
// against a real balance change on the test server: a round staked at 500
// (minor units, €5.00) reports `currentPayout: 13.15` after three rungs,
// and collecting it credits 1315 — so `steps[].payout` and `currentPayout`
// are MAJOR units, while stake, balance and totalWinAmount are minor. The
// docs describe the ladder as minor units, so the conversion lives here,
// at the boundary, and is checked against the real payout on every collect
// (see checkLadderScale). Everything past this module is minor units only.
function majorToMinor(amount) {
  const c = currency();
  const d = Number(c?.denomination);
  const factor = Number.isFinite(d) && d > 0 ? d : 10 ** (c?.precision ?? 2);
  return Math.round(amount * factor);
}

let scaleWarned = false;
function checkLadderScale(expectedMinor, paidMinor) {
  if (scaleWarned || expectedMinor === paidMinor) return;
  scaleWarned = true;
  // Loud, once: the ladder's unit changed under us. The player is never
  // shown a wrong number because every settled figure comes from the
  // collect result, but this needs to be caught in testing.
  const msg = `ladder scale mismatch: expected ${expectedMinor}, paid ${paidMinor}`;
  console.warn('[rollerz]', msg);
  logEvent('warn', 'ladder_scale_mismatch', { expected: expectedMinor, paid: paidMinor });
}

export const hasOpenRound = () => !!state.round;
export const openRoundId = () => state.round?.roundId ?? null;

export function canStepNow() {
  const id = openRoundId();
  try { return !!id && !!sdk?.canStep?.(id); } catch { return false; }
}

export function canCollectNow() {
  const id = openRoundId();
  try { return !!id && !!sdk?.canCollect?.(id); } catch { return false; }
}

// Open a round. The stake is validated against the session's own list
// before we send anything, so a tampered UI cannot ask for an amount the
// player is not allowed to play.
export function playRound({ amount, choice, cheat } = {}) {
  return serial(async () => {
    const api = requireSdk();
    if (state.round) throw new Error('A round is already open.');
    const allowed = stakesFor(choice);
    if (allowed.length && !allowed.includes(amount)) {
      throw new Error('That stake is not available on this session.');
    }
    const opts = { choice };
    if (cheat) opts.cheat = cheat;
    const result = await api.play(amount, opts);
    state.balance = result.balance;
    state.round = {
      roundId: result.roundId,
      stake: result.playAmount ?? amount,
      choice,
      data: result.data
    };
    return snapshot(result);
  });
}

// Climb one rung. This is the call that decides whether the leg the player
// is about to walk is survivable — the game reads the outcome off the
// result and stages the mission to match. It never decides for itself.
export function stepRound() {
  return serial(async () => {
    const api = requireSdk();
    const r = state.round;
    if (!r) throw new Error('No round is open.');
    const result = await api.step(r.roundId);
    state.balance = result.balance;
    r.data = result.data;
    return snapshot(result);
  });
}

// Close the round and take what it is worth. Required after EVERY round,
// including a crash that pays nothing — the next play is refused until the
// open round is collected. Safe to retry, so transient failures are retried
// here rather than handed to the player.
export function collectRound({ attempts = 3, shownWinMinor = null } = {}) {
  return serial(async () => {
    const api = requireSdk();
    const r = state.round;
    if (!r) return { winAmount: 0, balance: state.balance, alreadyClosed: true };
    // the settlement check compares the game's last shown win against what
    // the platform pays, and that comparison is in minor units
    state.settling = true;
    if (rag && typeof shownWinMinor === 'number') {
      try {
        rag.updateWin({ roundId: r.roundId, winAmount: Math.round(shownWinMinor) });
      } catch { /* reporting must never block a collect */ }
    }
    let lastErr = null;
    const expected = majorToMinor(r.data?.currentPayout ?? 0);
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await api.collect(r.roundId);
        state.balance = res.balance;
        const win = res.result?.totalWinAmount ?? 0;
        // the one place both units meet: what the ladder said this round
        // was worth, against what the platform actually paid for it
        checkLadderScale(expected, win);
        state.round = null;
        state.settling = false;
        return { winAmount: win, balance: res.balance, result: res.result ?? null };
      } catch (err) {
        lastErr = err;
        const how = classify(err, { call: 'collect' });
        if (how.kind !== 'retry') break;
        await new Promise((res) => setTimeout(res, 400 * (i + 1)));
      }
    }
    state.settling = false; // collect failed: the round is still open
    throw lastErr;
  });
}

// A plain, read-only view of the round for the game to drive visuals from.
// Everything in it came off a server result.
function snapshot(result) {
  const d = result.data ?? {};
  const steps = Array.isArray(d.steps) ? d.steps : [];
  return {
    roundId: result.roundId ?? state.round?.roundId ?? null,
    stake: d.stake ?? result.playAmount ?? state.round?.stake ?? 0,
    difficulty: d.difficulty ?? null,
    currentStep: d.currentStep ?? 0,
    // converted to minor units, like every other amount the game sees
    currentPayout: majorToMinor(d.currentPayout ?? 0),
    totalWinAmount: result.totalWinAmount ?? 0,
    roundEnded: !!d.roundEnded,
    balance: result.balance ?? state.balance,
    steps: steps.map((s) => ({
      step: s.step,
      payout: majorToMinor(s.payout),
      outcome: s.outcome
    })),
    // what the step just played did, or null before the first step
    lastOutcome: steps.length && d.currentStep > 0
      ? (steps[d.currentStep - 1]?.outcome ?? null)
      : null
  };
}

// ------------------------------------------------------------- test play

// Test outcomes (CRASH_AT_1..CRASH_AT_10, GOLDEN_EGG) exist only on servers
// that allow them, never in production. A rejection just means "none here".
export async function availableCheats() {
  try {
    const res = await sdk?.getCheats?.();
    return res?.cheats ?? res ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- Ragency
//
// Ragency independently checks that what the game PUTS ON SCREEN matches
// what the server decided. So these report the game's own displayed figures
// — never a copy of the SDK's numbers, which would make the check circular
// and worthless.
//
// It checks against the engine's RAW ladder figure, not the minor-unit
// amount the platform actually pays: asked about a rung worth €13.80 it
// answers `expected: { winAmount: 13.8 }` while collect() credits 1380. The
// game works in minor units throughout, so the figures it reports are
// converted back to the ladder's unit on the way out — the mirror of the
// conversion snapshot() does on the way in.
// Ragency checks the game's figure twice, and wants a different scale each
// time. Per step it compares against the engine's raw ladder value (a rung
// paying €13.80 reads as 13.8) and refuses a fractional winAmount, so the
// per-step report goes as a `multiplier` — the ratio Ragency itself derives
// — which has no such restriction and matches exactly. At settlement it
// compares the game's latest win against the amount actually paid, which IS
// in minor units, so the final figure is sent that way. Both are the same
// number the player saw; only the unit the checker wants differs.
function minorToLadder(minorAmount) {
  const c = currency();
  const d = Number(c?.denomination);
  const factor = Number.isFinite(d) && d > 0 ? d : 10 ** (c?.precision ?? 2);
  return minorAmount / factor;
}

// the shown win as a share of the stake, in the scale Ragency compares in
function ladderMultiplier(shownMinor) {
  const staked = state.round?.stake ?? 0;
  if (!staked) return 0;
  return minorToLadder(shownMinor) / staked;
}

export function ragencyShows({ winAmount, score } = {}) {
  const id = openRoundId();
  // a round being settled is already closed as far as Ragency is concerned
  if (!rag || !id || state.settling) return;
  try {
    const payload = { roundId: id };
    if (typeof winAmount === 'number') payload.multiplier = ladderMultiplier(Math.round(winAmount));
    if (typeof score === 'number') payload.score = Math.round(score);
    rag.updateWin(payload);
  } catch { /* reporting must never break play */ }
}

// Call once per server result, after the player has SEEN that result play
// out: on a Stepper round that is once for the play and once per step.
export function ragencyReport({ winAmount, score } = {}) {
  const id = openRoundId();
  if (!rag || !id) return null;
  try {
    const payload = { roundId: id };
    if (typeof winAmount === 'number') payload.multiplier = ladderMultiplier(Math.round(winAmount));
    if (typeof score === 'number') payload.score = Math.round(score);
    return rag.reportResult(payload);
  } catch {
    return null;
  }
}

// Clear the shown win between rounds, so the next round starts from zero.
export function ragencyReset() {
  try { rag?.updateWin?.({ winAmount: 0 }); } catch { /* ignore */ }
}

export function ragencyLogging(on) {
  try { rag?.setLogging?.(!!on); } catch { /* ignore */ }
}

// ----------------------------------------------------------------- misc

export function logEvent(level, event, data) {
  try { sdk?.log?.(level, event, data); } catch { /* fire and forget */ }
}

export function logScore(data) {
  try { sdk?.log?.score?.(data); } catch { /* fire and forget */ }
}

export async function closeGame() {
  try { await sdk?.close?.(); } finally { state.closed = true; }
}
