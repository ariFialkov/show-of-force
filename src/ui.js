// DOM/HUD layer: lobby screen, HUD, decision overlay, result screen,
// typewriter mission title.

// Amounts arrive already formatted in the session's currency — this layer
// never formats money itself, because only the platform knows the currency.

const $ = (id) => document.getElementById(id);

export const els = {
  hud: $('hud'), pot: $('hud-pot'), next: $('hud-next'), steps: $('hud-steps'),
  kills: $('hud-kills'), ammo: $('hud-ammo'), msg: $('hud-msg'), crosshair: $('crosshair'),
  scope: $('scope-overlay'), damage: $('damage-flash'), fade: $('fade'),
  title: $('mission-title'), titleText: $('mission-title-text'),
  cashBanner: $('cash-banner'), cbStep: $('cb-step'), cbAmt: $('cb-amt'),
  cbCashout: $('cb-cashout'), cbHint: $('cb-hint'),
  result: $('result'), resultHeadline: $('result-headline'), resultSub: $('result-sub'),
  resultPayout: $('result-payout'), resultStats: $('result-stats'), resultContinue: $('result-continue'),
  lobby: $('lobby'), lobbyId: $('lobby-id'), lobbyOp: $('lobby-op'),
  lobbyMission: $('lobby-mission'), lobbyBlurb: $('lobby-blurb'),
  lobbyEmblem: $('lobby-emblem'), lobbyTeam: $('lobby-team'), lobbyBranch: $('lobby-branch'),
  lobbyRoster: $('lobby-roster'), lobbyBalance: $('lobby-balance-amt'),
  lobbyRing: $('lobby-ring'), lobbyRotationS: $('lobby-rotation-s'),
  betAmt: $('bet-amt'), betChips: $('bet-chips'),
  deploy: $('btn-deploy'), deploying: $('deploying'), deployingCount: $('deploying-count'),
  deployingTitle: $('deploying-title'),
  touchLayer: $('touch-layer'), joyL: $('joy-left'), joyR: $('joy-right'),
  btnFire: $('btn-fire'), btnFrag: $('btn-frag')
};

// ------------------------------------------------------------------- HUD

export function buildStepDots(n) {
  els.steps.innerHTML = '';
  for (let i = 0; i < n; i++) {
    const d = document.createElement('div');
    d.className = 'step-dot';
    els.steps.appendChild(d);
  }
}

export function setObjective(title) {
  document.getElementById('hud-obj-title').textContent = `◈ ${title.toUpperCase()}`;
  setObjectiveDetail('', false);
}

export function setObjectiveDetail(text, warn) {
  const el = document.getElementById('hud-obj-detail');
  if (el.textContent !== text) el.textContent = text;
  el.classList.toggle('warn', !!warn);
}

export function setStep(step) {
  [...els.steps.children].forEach((d, i) => {
    d.className = 'step-dot' + (i < step - 1 ? ' done' : i === step - 1 ? ' current' : '');
  });
}

export function setPot(pot, next) {
  els.pot.textContent = pot;
  els.next.textContent = next;
}

export function setKills(k) { els.kills.textContent = k; }

export function setAmmo(a, reloading) {
  els.ammo.textContent = reloading ? '···' : a;
}

export function setWeaponLabel(name) {
  document.getElementById('hud-weapon-label').textContent = name;
}

export function setHealth(h) {
  els.damage.style.opacity = h >= 99 ? 0 : Math.min(1, (100 - h) / 90);
}

let msgTimer = null;
export function flashMsg(text, ms = 2200) {
  els.msg.textContent = text;
  els.msg.classList.add('show');
  clearTimeout(msgTimer);
  msgTimer = setTimeout(() => els.msg.classList.remove('show'), ms);
}

export function setScoped(v) {
  els.scope.classList.toggle('hidden', !v);
  els.crosshair.style.opacity = v ? 0 : 1;
}

export function showHud(v) {
  els.hud.classList.toggle('hidden', !v);
  document.body.classList.toggle('playing', v);
}

export function fade(on) {
  els.fade.classList.toggle('on', on);
}

// ------------------------------------------------------- typewriter title

export function typewriterTitle(text, done) {
  const el = els.title;
  const target = els.titleText;
  el.classList.remove('hidden');
  target.textContent = '';
  let i = 0;
  const typeIn = () => {
    if (i < text.length) {
      target.textContent = text.slice(0, ++i);
      setTimeout(typeIn, 34);
    } else {
      setTimeout(typeOut, 1700);
    }
  };
  const typeOut = () => {
    if (i > 0) {
      target.textContent = text.slice(0, --i);
      setTimeout(typeOut, 16);
    } else {
      el.classList.add('hidden');
      done?.();
    }
  };
  typeIn();
}

// ---------------------------------------------------------- decision UI

// Non-blocking checkpoint banner: cash out here, or walk a route gate.
export function showCashBanner({ step, maxSteps, pot, canCash, nextMult, isTouch }, onCashOut) {
  els.cbStep.textContent = `${step}/${maxSteps}`;
  els.cbAmt.textContent = pot;
  if (canCash) {
    els.cbCashout.disabled = false;
    els.cbCashout.textContent = isTouch ? `CASH OUT ${pot}` : `[C] CASH OUT ${pot}`;
    els.cbCashout.onclick = () => onCashOut();
  } else {
    els.cbCashout.disabled = true;
    els.cbCashout.textContent = 'CASH OUT LOCKED';
    els.cbCashout.onclick = null;
  }
  els.cbHint.textContent = nextMult
    ? `…or walk a route gate to push for ${nextMult}`
    : '…or walk through a route gate to push on';
  els.cashBanner.classList.remove('hidden');
}

export function hideCashBanner() {
  els.cashBanner.classList.add('hidden');
}

// ------------------------------------------------------------ result UI

export function showResult({ result, payout, step, kills, bet, maxSteps }, onContinue) {
  const kia = result === 'kia';
  els.resultHeadline.textContent = kia ? 'K.I.A.' : result === 'cashout' ? 'CASHED OUT' : 'EXTRACTED';
  els.resultHeadline.classList.toggle('kia', kia);
  els.resultSub.textContent = kia
    ? `Squad overrun at checkpoint ${step}. Bet lost.`
    : result === 'cashout'
      ? `Exfil confirmed at checkpoint ${step}.`
      : 'Full mission complete. Maximum payout.';
  els.resultPayout.textContent = kia ? `-${bet}` : `+${payout}`;
  els.resultPayout.style.color = kia ? 'var(--danger)' : 'var(--gold)';
  els.resultStats.innerHTML =
    `<span>CHECKPOINTS <b>${kia ? step - 1 : step}/${maxSteps}</b></span>` +
    `<span>KILLS <b>${kills}</b></span>` +
    `<span>BET <b>${bet}</b></span>`;
  els.resultContinue.onclick = () => {
    els.result.classList.add('hidden');
    onContinue();
  };
  els.result.classList.remove('hidden');
}

// ------------------------------------------------------------- lobby UI

export function renderLobbyMission(m) {
  els.lobbyId.textContent = `${m.lobbyId} · LIVE LOBBY`;
  els.lobbyOp.textContent = m.opName;
  els.lobbyMission.textContent = m.title;
  els.lobbyBlurb.textContent = `${m.location.blurb} ${m.brief}`;
  els.lobbyEmblem.textContent = m.team.emblem;
  els.lobbyTeam.textContent = m.team.name;
  els.lobbyBranch.textContent = m.team.branch.toUpperCase();
}

export function renderRoster(m, joinedCount, playerJoined) {
  const ul = els.lobbyRoster;
  ul.innerHTML = '';
  const li = document.createElement('li');
  li.innerHTML = playerJoined
    ? `<span class="seat-dot"></span><span>YOU</span><span class="r-rank">CDR</span><span class="r-you">SQUAD LEAD</span>`
    : `<span class="seat-dot empty"></span><span style="color:var(--dim)">Awaiting commander…</span>`;
  ul.appendChild(li);
  m.roster.forEach((b, i) => {
    const row = document.createElement('li');
    if (i < joinedCount) {
      row.innerHTML = `<span class="seat-dot"></span><span>${b.callsign}</span><span class="r-rank">${b.rank}</span><span class="r-status">READY</span>`;
    } else {
      row.innerHTML = `<span class="seat-dot empty"></span><span style="color:var(--dim)">Connecting…</span>`;
    }
    ul.appendChild(row);
  });
}

export function setLobbyCountdown(msLeft, totalMs) {
  const frac = Math.max(0, msLeft / totalMs);
  els.lobbyRing.style.strokeDashoffset = 100.5 * (1 - frac);
  els.lobbyRotationS.textContent = Math.ceil(msLeft / 1000);
}

export function setBalance(v) {
  els.lobbyBalance.textContent = v;
}

// ------------------------------------------------- stake and difficulty
//
// Both lists come from the platform session. Rendering them from data (and
// never from a local constant) is what keeps the UI incapable of offering
// a stake or a risk level the engine would refuse.

export function renderStakeChips(amounts, selected, fmt, onPick) {
  els.betChips.innerHTML = '';
  for (const v of amounts) {
    const b = document.createElement('button');
    b.className = 'chip' + (v === selected ? ' on' : '');
    b.textContent = fmt(v);
    b.addEventListener('click', () => onPick(v));
    els.betChips.appendChild(b);
  }
}

export function renderDifficulties(list, selected, onPick) {
  let row = document.getElementById('difficulty-row');
  if (!row) {
    row = document.createElement('div');
    row.id = 'difficulty-row';
    row.className = 'difficulty-row';
    els.betChips.parentElement.insertBefore(row, els.betChips);
  }
  row.innerHTML = '';
  for (const d of list) {
    const b = document.createElement('button');
    b.className = 'diff-chip' + (d === selected ? ' on' : '');
    b.dataset.risk = d;
    b.textContent = d.toUpperCase();
    b.addEventListener('click', () => onPick(d));
    row.appendChild(b);
  }
}

// A dead end the player cannot play past: the session is over or the
// platform refused us. Never silently retried — the player is told.
export function showFatal(message, onLobby) {
  let box = document.getElementById('fatal');
  if (!box) {
    box = document.createElement('div');
    box.id = 'fatal';
    box.className = 'fatal-screen';
    document.body.appendChild(box);
  }
  box.innerHTML = '';
  const h = document.createElement('h2');
  h.textContent = 'SESSION ENDED';
  const p = document.createElement('p');
  p.textContent = message;
  box.append(h, p);
  const btn = document.createElement('button');
  btn.className = 'fatal-btn';
  btn.textContent = onLobby ? 'BACK TO LOBBY' : 'RELOAD';
  btn.onclick = () => (onLobby ? onLobby() : window.location.reload());
  box.appendChild(btn);
  box.classList.remove('hidden');
  els.lobby.classList.add('hidden');
  els.deploying.classList.add('hidden');
}

export function showLobby(v) {
  els.lobby.classList.toggle('hidden', !v);
}
