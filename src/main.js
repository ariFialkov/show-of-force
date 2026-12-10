import './style.css';
import { GAME } from './config.js';
import { generateMission } from './missions.js';
import { Game } from './game/game.js';
import { IS_TOUCH } from './game/controls.js';
import { sound } from './game/effects.js';
import * as rollerz from './rollerz.js';
import * as ui from './ui.js';

if (IS_TOUCH) document.body.classList.add('touch-mode');

const game = new Game(document.getElementById('gl'), {
  touchLayer: ui.els.touchLayer,
  joyL: ui.els.joyL,
  joyR: ui.els.joyR,
  btnFire: ui.els.btnFire,
  btnFrag: ui.els.btnFrag
});

// debugging hooks (harmless in production; used by automated smoke tests)
window.__game = game;
window.__rollerz = rollerz;
import('three').then((m) => { window.__THREE = m; });
import('./game/models.js').then((m) => { window.__makeSoldier = m.makeSoldier; window.__models = m; });
import('./game/rigged.js').then((m) => { window.__rigged = m; });
window.__forceLocation = (id) => {
  clearTimeout(rotationTimer);
  clearInterval(rosterTimer);
  let m = null;
  const n = rollerz.ladderLength();
  for (let i = 0; i < 500 && (!m || m.location.id !== id); i++) m = generateMission(undefined, n);
  mission = m;
  game.setMission(m);
  ui.renderLobbyMission(m);
};

// unlock audio on first interaction
game.controls.onFirstInteract = () => sound.ensure();
document.addEventListener('pointerdown', () => sound.ensure(), { once: true });

// ----------------------------------------------------------------- state

let mission = null;
let stake = 0;              // minor units; always one of the session's own
let difficulty = null;      // 'easy' | 'medium' | 'hard', the engine's choice
let inLobby = false;
let rotationStart = 0;
let rotationTimer = null;
let rosterTimer = null;
let devPanel = null;
let fatalShown = false;

// ------------------------------------------------------- platform errors
//
// One place decides what a failed platform call means for the player. The
// game never retries a play or a step on its own: an unknown outcome is
// resolved by reloading, not by sending it again.

function handlePlatformError(err, call) {
  const how = rollerz.classify(err, { call });
  rollerz.logEvent('error', 'platform_call_failed', { call, code: how.code ?? 'none' });
  if (how.kind === 'session-end') {
    fatal(how.message || 'Your session has ended.', how.lobbyUrl, how.exitTarget);
    return;
  }
  if (how.kind === 'blocked') { fatal(how.message); return; }
  if (how.kind === 'reload') {
    fatal(`${how.message || 'The connection dropped.'} Reload the page to continue.`);
    return;
  }
  ui.flashMsg((how.message || 'Connection problem — try again.').toUpperCase(), 4000);
}

function fatal(message, lobbyUrl, exitTarget) {
  if (fatalShown) return;
  fatalShown = true;
  ui.showHud(false);
  ui.showFatal(message, lobbyUrl ? () => {
    window.open(lobbyUrl, exitTarget === 'parent' ? '_parent' : '_self');
  } : null);
}

// ----------------------------------------------------------------- lobby

function enterLobby() {
  inLobby = true;
  ui.showHud(false);
  ui.setScoped(false);
  ui.showLobby(true);
  ui.setBalance(rollerz.fmt(rollerz.balance()));
  rollerz.ragencyReset();
  ui.fade(false);
  rotateLobby();
}

function rotateLobby() {
  clearTimeout(rotationTimer);
  clearInterval(rosterTimer);
  mission = generateMission(undefined, rollerz.ladderLength());
  game.setMission(mission);
  ui.renderLobbyMission(mission);
  rotationStart = performance.now();

  // staggered fake joins — only re-render when the joined count changes,
  // so rows don't re-animate/flash on every tick
  let lastJoined = -1;
  const renderRoster = () => {
    const t = performance.now() - rotationStart;
    const joined = mission.roster.filter((b) => t >= b.joinDelay).length;
    if (joined !== lastJoined) {
      lastJoined = joined;
      ui.renderRoster(mission, joined, false);
    }
  };
  renderRoster();
  rosterTimer = setInterval(renderRoster, 400);

  rotationTimer = setTimeout(() => {
    if (inLobby) rotateLobby();
  }, GAME.lobbyRotateMs);
}

// countdown ring
setInterval(() => {
  if (!inLobby) return;
  const left = GAME.lobbyRotateMs - (performance.now() - rotationStart);
  ui.setLobbyCountdown(left, GAME.lobbyRotateMs);
}, 120);

// ------------------------------------------------- stake and difficulty
//
// Both come from the session: the engine publishes the difficulties it
// offers and the exact stakes each one allows, and play() refuses anything
// else. The game never invents an amount or a risk level of its own.

function renderStakes() {
  const amounts = rollerz.stakesFor(difficulty);
  if (!amounts.includes(stake)) stake = amounts[0] ?? 0;
  ui.renderStakeChips(amounts, stake, rollerz.fmt, (v) => {
    stake = v;
    renderStakes();
    sound.click();
  });
  ui.renderDifficulties(rollerz.difficulties(), difficulty, (d) => {
    difficulty = d;
    renderStakes();   // a difficulty may carry a different stake list
    sound.click();
  });
  ui.els.betAmt.textContent = rollerz.fmt(stake);
  ui.els.deploy.disabled = !stake || rollerz.balance() < stake || rollerz.hasOpenRound();
}

// ----------------------------------------------------------------- deploy

ui.els.deploy.addEventListener('click', async () => {
  if (!inLobby || !stake || rollerz.hasOpenRound()) return;
  if (rollerz.balance() < stake) return;
  inLobby = false;
  clearTimeout(rotationTimer);
  clearInterval(rosterTimer);
  sound.click();
  ui.els.deploy.disabled = true;

  // Open the round BEFORE the cinematic: the stake is taken now, and the
  // ladder that comes back is what the whole mission is built around.
  let round;
  try {
    // A round left open by a refresh or a lost tab blocks the next play, so
    // settle it first rather than letting the server refuse us.
    if (rollerz.hasOpenRound()) await rollerz.collectRound().catch(() => {});
    const cheat = devPanel?.getCheat?.(difficulty);
    round = await rollerz.playRound({ amount: stake, choice: difficulty, cheat });
  } catch (err) {
    const how = rollerz.classify(err, { call: 'play' });
    if (how.kind === 'round-open') {
      // the server knows of a round this page does not: collect, then let
      // the player deploy again rather than silently double-charging them
      await rollerz.collectRound().catch(() => {});
      ui.setBalance(rollerz.fmt(rollerz.balance()));
      ui.flashMsg('PREVIOUS CONTRACT SETTLED — DEPLOY AGAIN', 4000);
    } else {
      handlePlatformError(err, 'play');
    }
    ui.els.deploy.disabled = false;
    inLobby = true;
    rotateLobby();
    return;
  }

  ui.setBalance(rollerz.fmt(rollerz.balance()));
  ui.renderRoster(mission, mission.roster.length, true);

  // squad-locked countdown, then insertion
  ui.els.deployingTitle.textContent = `${mission.opName} — ${mission.location.name}`;
  ui.els.deploying.classList.remove('hidden');
  let n = 3;
  ui.els.deployingCount.textContent = n;
  const tick = setInterval(() => {
    n--;
    if (n > 0) {
      ui.els.deployingCount.textContent = n;
      sound.click();
    } else {
      clearInterval(tick);
      ui.els.deploying.classList.add('hidden');
      ui.showLobby(false);
      startRound(round);
    }
  }, 900);
});

let playedStake = 0;   // the stake the OPEN round was played with

function startRound(round) {
  playedStake = round.stake;
  const steps = round.steps.length || mission.steps;
  ui.buildStepDots(steps);
  ui.setStep(1);
  ui.setPot(rollerz.fmt(0), rollerz.fmt(round.steps[0]?.payout ?? 0));
  ui.setKills(0);
  ui.setAmmo(30, false);
  ui.setHealth(100);
  rollerz.logEvent('info', 'round_started', {
    difficulty, playAmount: round.stake, steps
  });
  // a multi-request engine reports once for the play result and once per
  // step; nothing is won yet, so this one is zero
  rollerz.ragencyReport({ winAmount: 0, score: 0 });
  game.startRound({
    roundId: round.roundId,
    stake: round.stake,
    choice: difficulty,
    ladder: round.steps,
    currentPayout: round.currentPayout
  });
}

// ----------------------------------------------------------------- game wiring

// mission title types across the screen during the insertion cinematic
game.cb.onCinematicStart = () => {
  ui.typewriterTitle(`${mission.subtype.toUpperCase()} — ${mission.location.name.toUpperCase()}`);
};
game.cb.onPreludeFade = (on) => ui.fade(on);

game.cb.onDismount = () => {
  ui.showHud(true);
  ui.setWeaponLabel('AMMO');
  if (!IS_TOUCH) ui.flashMsg('CLICK TO TAKE CONTROL — WASD MOVE · RMB SCOPE · SPACE FRAG · N BACKUP', 4200);
  else ui.flashMsg('LEFT STICK: MOVE · SWIPE: LOOK · 2× TAP: SCOPE · HOLD FIRE: BACKUP', 4200);
};

game.cb.onSegmentStart = (step) => {
  ui.setStep(step);
  if (step > 1) ui.flashMsg(`CHECKPOINT ${step} — PUSH FORWARD`);
};

// ------------------------------------------------- game ↔ platform bridge
//
// The game asks for a rung and for a collect; this is the only place those
// become SDK calls. Everything the game shows is driven by what comes back.

game.cb.formatAmount = (minor) => rollerz.fmt(minor);
game.cb.canCollect = () => rollerz.canCollectNow();

game.cb.onNeedStep = () => rollerz.stepRound();

game.cb.onCollect = (shownWinMinor) => rollerz.collectRound({ shownWinMinor });

game.cb.onStepWait = (waiting) => {
  if (waiting) ui.flashMsg('STAND BY — CONFIRMING', 1200);
};

game.cb.onPlatformError = (err, call) => handlePlatformError(err, call);

// Ragency checks what the game SHOWS against what the server decided, so
// it is fed the figure on the HUD as it moves, and the settled figure once
// the player has seen each rung play out.
game.cb.onShowWin = (shownMinor, shownScore = 0) =>
  rollerz.ragencyShows({ winAmount: shownMinor, score: shownScore });
game.cb.onStepSettled = (shownMinor, shownScore = 0) => {
  rollerz.ragencyReport({ winAmount: shownMinor, score: shownScore });
};

game.cb.onPot = (pot, next) => ui.setPot(rollerz.fmt(pot), rollerz.fmt(next));

game.cb.onWeapon = (name, ammo) => {
  ui.setWeaponLabel(name === 'RIFLE' ? 'AMMO' : name.split(' ')[0]);
  ui.setAmmo(ammo, false);
  ui.flashMsg(`SWITCHED — ${name}`);
};
game.cb.onKill = (k) => ui.setKills(k);
game.cb.onAmmo = (a, reloading) => ui.setAmmo(a, reloading);
game.cb.onHealth = (h) => ui.setHealth(h);
game.cb.onScope = (v) => ui.setScoped(v);

game.cb.onGatePhase = ({ step, pot, canCash }) => {
  ui.showCashBanner({
    step,
    maxSteps: mission.steps,
    pot: rollerz.fmt(pot),
    canCash,
    nextMult: null, // the ladder's own next-rung payout is on each gate
    isTouch: IS_TOUCH
  }, () => game.cashOut());
};

game.cb.onGateChoice = (choice) => {
  ui.hideCashBanner();
  ui.flashMsg(`ROGER — ${choice.toUpperCase()}`);
};

// desktop: pointer stays locked at the gates, so cash out on [C]
document.addEventListener('keydown', (e) => {
  if (e.code === 'KeyC' && game.gatePhase) game.cashOut();
});

game.cb.onObjective = (o) => ui.setObjective(o.title);
game.cb.onObjectiveTick = (detail, warn) => ui.setObjectiveDetail(detail, warn);
game.cb.onObjectiveHint = (title) => ui.flashMsg(`OBJECTIVE FIRST — ${title.toUpperCase()}`);
game.cb.onSquadResolve = () => ui.flashMsg('SQUAD SECURED THE OBJECTIVE');
game.cb.onCompromised = () => ui.flashMsg('COMPROMISED — WEAPONS FREE');
game.cb.onOverdue = () => ui.flashMsg('OVERDUE — SQUAD COVERING, MOVE!');
game.cb.onAssetPickup = () => ui.flashMsg('ASSET ACQUIRED — BRING THEM HOME');
game.cb.onAssetSecured = () => ui.flashMsg('ASSET SECURED');

game.cb.onRoundEnd = ({ result, payout, step, kills }) => {
  // the payout here is what collect() actually paid — the balance behind it
  // is the server's, never a local sum
  ui.setBalance(rollerz.fmt(rollerz.balance()));
  rollerz.logScore({
    score: kills, playAmount: playedStake, winAmount: payout, roundIndex: step
  });
  rollerz.logEvent('info', 'round_ended', {
    result, winAmount: payout, step, kills, difficulty
  });
  ui.hideCashBanner();
  setTimeout(() => {
    ui.fade(true);
    setTimeout(() => {
      ui.showHud(false);
      ui.setHealth(100);
      ui.showResult({
        result,
        payout: rollerz.fmt(payout),
        step,
        kills,
        bet: rollerz.fmt(playedStake),
        maxSteps: mission.steps
      }, () => {
        enterLobby();
      });
      ui.fade(false);
    }, 650);
  }, result === 'kia' ? 400 : 700);
};

// ----------------------------------------------------------------- boot
//
// The platform session opens before anything else: the stakes, the
// difficulties, the balance and the currency all come from it, so there is
// nothing to show the player until it answers.

import('./game/rigged.js').then(async ({ initRigged }) => {
  ui.els.deployingTitle.textContent = 'CONNECTING…';
  ui.els.deployingCount.textContent = '▚';
  ui.els.deploying.classList.remove('hidden');

  try {
    await rollerz.bootPlatform({
      onMute: (muted) => sound.setMuted?.(muted),
      onCloseRequested: () => { fatalShown = true; }
    });
  } catch (err) {
    ui.els.deploying.classList.add('hidden');
    handlePlatformError(err, 'init');
    if (!fatalShown) {
      fatal('Could not reach the game server. Reload the page to try again.');
    }
    return;
  }

  difficulty = rollerz.defaultDifficulty();
  stake = rollerz.stakesFor(difficulty)[0] ?? 0;

  // a dev-only panel for forcing test outcomes (CRASH_AT_n, GOLDEN_EGG);
  // it draws nothing where the server does not allow them, and is dropped
  // from production builds entirely
  if (import.meta.env.DEV) {
    rollerz.ragencyLogging(true);
    const cheats = await rollerz.availableCheats();
    if (cheats) {
      const { createDevPanel } = await import('@rollerz/framework');
      try { devPanel = createDevPanel({ cheats, position: 'bottom-left' }); } catch { /* optional */ }
    }
  }

  ui.els.deployingTitle.textContent = 'LOADING OPERATOR ASSETS…';
  const propsP = import('./game/props.js')
    .then((m) => { window.__props = m; return m.initProps(import.meta.env.BASE_URL + 'models/props.bin'); })
    .catch(() => {});
  await initRigged(import.meta.env.BASE_URL + 'models/trooper.bin');
  await propsP;
  ui.els.deploying.classList.add('hidden');
  renderStakes();
  enterLobby();
});

// PWA service worker
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  });
}
