const fs = require('fs');
const vm = require('vm');
const path = require('path');
const root = path.resolve(__dirname, '..');

function element() {
  const classes = new Set();
  return {
    textContent: '', innerHTML: '', style: {}, dataset: {}, children: [],
    classList: {
      add: (...xs) => xs.forEach(x => classes.add(x)),
      remove: (...xs) => xs.forEach(x => classes.delete(x)),
      toggle: (x, on) => { if (on) classes.add(x); else classes.delete(x); },
      contains: x => classes.has(x)
    },
    setAttribute() {}, appendChild() {}, remove() {}, scrollTop: 0, value: ''
  };
}

function makeGame(seed = 123456, metaOverrides = null) {
  const els = new Map();
  const store = new Map();
  if (metaOverrides) store.set('nyc_richest_meta_v1', JSON.stringify(metaOverrides));
  const document = {
    querySelector(sel) { if (!els.has(sel)) els.set(sel, element()); return els.get(sel); },
    querySelectorAll() { return []; },
    createElement() { return element(); }
  };
  let randomState = seed >>> 0;
  const seededMath = Object.create(Math);
  seededMath.random = () => {
    randomState += 0x6D2B79F5;
    let t = randomState;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  const context = {
    console, document, Math: seededMath, performance: { now: () => 0 },
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    requestAnimationFrame() {}, setTimeout() { return 1; }, clearTimeout() {},
    GAME_DATA: undefined
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, 'data.js'), 'utf8'), context);
  let source = fs.readFileSync(path.join(root, 'game.js'), 'utf8');
  source = source.replace('  renderTitle();\n  bindEvents();\n  requestAnimationFrame(frame);', `  globalThis.__test = {
    createState, normalizeState, getState: () => state, setState: s => { state = s; },
    trade, takeBite, visitLocation, startProject, recallProject, assignTalent,
    recruitTalent, giftTalent, showTalentScene, resolveTalentScene, buyAuction,
    maybeRefreshAuction, donate, phoneAction, showEvent, chooseEvent, nextDay, skipDays,
    settleDay, maxAP, maxDailyActions, maxActiveProjects, actionCount,
    canUseAction, useAction, balance, spendableBalance, D,
    tradeQuote, projectDecision, backtestStats, resolveElection, finalBinge, updateHUD,
    RANDOM_EVENTS, FOLLOW_UP_EVENTS, MAP_STORIES,
    mobileProgress: () => document.querySelector('#mobile-progress').textContent,
    threadHTML: () => document.querySelector('#phone-thread').innerHTML
  };`);
  vm.runInContext(source, context);
  return context.__test;
}

const results = [];
function test(name, fn) {
  try { fn(); results.push({ name, ok: true }); }
  catch (e) { results.push({ name, ok: false, error: e.stack || String(e) }); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function fresh(g, mode = 'standard') { const s = g.createState(mode); g.setState(s); return s; }

test('initial AP and daily caps', () => {
  const g = makeGame(); const s = fresh(g);
  assert(s.ap === 6 && g.maxAP() === 6, 'initial AP should be 6');
  assert(g.maxDailyActions() === 7, 'daily action cap should be 7');
  assert(g.maxActiveProjects() === 2, 'base project cap should be 2');
});

test('trade costs exactly 1 AP and stops at 3', () => {
  const g = makeGame(); const s = fresh(g);
  for (let i = 0; i < 3; i++) g.trade('MSTK', 'buy', 0.01);
  assert(s.ap === 3, `expected 3 AP, got ${s.ap}`);
  assert(g.actionCount('trade') === 3, 'trade count should be 3');
  g.trade('MSTK', 'buy', 0.01);
  assert(g.actionCount('trade') === 3, 'fourth trade should be blocked');
});

test('failed trade does not consume AP', () => {
  const g = makeGame(); const s = fresh(g); s.cash = 0;
  g.trade('MSTK', 'buy', 1);
  assert(s.ap === 6 && g.actionCount('trade') === 0, 'failed trade consumed resources');
});

test('restaurant charges 1 AP per bite and caps at 2', () => {
  const g = makeGame(); const s = fresh(g);
  g.takeBite(); assert(s.ap === 5 && s.bitesToday === 1, 'first bite AP wrong');
  g.takeBite(); assert(s.ap === 4 && s.bitesToday === 2, 'second bite AP wrong');
  g.takeBite(); assert(s.ap === 4 && s.bitesToday === 2, 'third bite should be blocked');
});

test('map visit charges once and restores foot energy', () => {
  const g = makeGame(); const s = fresh(g); const energy = s.energy;
  g.visitLocation('foot');
  assert(s.ap === 5 && g.actionCount('map:foot') === 1, 'foot AP wrong');
  assert(s.energy === Math.min(10, energy + 2), 'foot energy recovery wrong');
  g.visitLocation('foot');
  assert(g.actionCount('map:foot') === 1, 'repeat foot visit should be blocked');
});

test('foot massage remains available at zero energy', () => {
  const g = makeGame(); const s = fresh(g); s.energy = 0; s.ap = 3;
  g.visitLocation('foot');
  assert(s.energy === 3, `expected foot recovery to 3, got ${s.energy}`);
  assert(g.actionCount('map:foot') === 1, 'zero-energy foot visit should be allowed once');
});

test('project starts cost 2 AP and respect active cap', () => {
  const g = makeGame(); const s = fresh(g); s.ap = 10;
  g.startProject('ai-fortune'); g.startProject('ponzi');
  assert(s.ap === 6 && s.projects.length === 2, 'project start AP wrong');
  g.startProject('crypto');
  assert(s.projects.length === 2, 'third active project should be blocked');
  g.recallProject('ponzi'); g.startProject('crypto');
  assert(s.projects.length === 1 && g.actionCount('project-start') === 2, 'daily project start cap failed');
});

test('talent reassignment removes old project and charges correctly', () => {
  const g = makeGame(); const s = fresh(g); s.ap = 10;
  s.talents.winthrop = { loyalty: 70, assigned: null, lastGiftDay: 0 };
  g.assignTalent('winthrop', 'ai-fortune');
  assert(s.ap === 8 && s.projects[0].assigned.includes('winthrop'), 'new project assignment wrong');
  g.assignTalent('winthrop', 'ponzi');
  const ai = s.projects.find(p => p.projectId === 'ai-fortune');
  const ponzi = s.projects.find(p => p.projectId === 'ponzi');
  assert(s.ap === 6 && ai.assigned.length === 0 && ponzi.assigned.includes('winthrop'), 'reassignment leaked talent');
});

test('existing project assignment costs 1 AP', () => {
  const g = makeGame(); const s = fresh(g); s.ap = 10;
  s.talents.winthrop = { loyalty: 70, assigned: null, lastGiftDay: 0 };
  s.talents.bobby = { loyalty: 70, assigned: null, lastGiftDay: 0 };
  g.startProject('ai-fortune');
  g.assignTalent('winthrop', 'ai-fortune');
  assert(s.ap === 7, `expected 7 AP, got ${s.ap}`);
});

test('auction purchase costs 1 AP and is daily limited', () => {
  const g = makeGame(); const s = fresh(g);
  s.auction = { active: true, nextDay: s.day + 5, items: [JSON.parse(JSON.stringify(g.D.auctionItems[0])), JSON.parse(JSON.stringify(g.D.auctionItems[1]))] };
  g.buyAuction(0); g.buyAuction(0);
  assert(s.ap === 5 && s.auctionOwned.length === 1, 'auction AP or limit wrong');
});

test('charity costs 1 AP and is once per day', () => {
  const g = makeGame(); const s = fresh(g);
  g.donate(10000000); g.donate(1000000);
  assert(s.ap === 5 && s.charity === 10000000, 'charity AP or limit wrong');
});

test('phone research costs AP and option is daily limited', () => {
  const g = makeGame(); const s = fresh(g);
  g.phoneAction('research', { dataset: {} });
  assert(s.ap === 5 && s.phoneActions.used.research, 'research AP wrong');
  g.phoneAction('research', { dataset: {} });
  assert(s.ap === 5, 'repeat research consumed AP');
});

test('phone actions show a player line followed by the contact reply', () => {
  const g = makeGame(); const s = fresh(g);
  g.phoneAction('ask-status', { dataset: {} });
  const lawyer = s.messages.lawyer.slice(-2);
  assert(lawyer[0].from === 'player' && lawyer[1].from === 'them', 'lawyer message roles are reversed');
  assert(lawyer[0].text.includes('遗产进度') && lawyer[1].text.includes('剩余'), 'lawyer exchange copy missing');

  g.phoneAction('research', { dataset: {} });
  const chad = s.messages.chad.slice(-3);
  assert(chad[0].from === 'player' && chad[1].from === 'them' && chad[2].from === 'them', 'research message roles are reversed');
  assert(chad[0].text.includes('研报') && chad[1].text.includes('十二页模型') && chad[2].text.includes('不客气'), 'research exchange copy missing');
});

test('all phone service replies stay on the contact side', () => {
  const g = makeGame(); const s = fresh(g); s.ap = 30;
  g.phoneAction('loan', { dataset: {} });
  g.phoneAction('repay', { dataset: {} });
  g.phoneAction('chad-smalltalk', { dataset: {} });
  g.phoneAction('merc', { dataset: { tier: '0' } });
  g.phoneAction('merc-status', { dataset: {} });
  g.phoneAction('game-topup', { dataset: { amount: '50000000' } });
  g.phoneAction('game-status', { dataset: {} });
  g.phoneAction('campaign-start', { dataset: {} });
  g.phoneAction('campaign-donate', { dataset: {} });
  g.phoneAction('talent-info', { dataset: {} });
  for (const [contact, messages] of Object.entries(s.messages)) {
    const playerLines = messages.filter(m => m.from === 'player');
    assert(playerLines.length > 0, `${contact} has no player line`);
    for (let i = 0; i < messages.length - 1; i++) {
      if (messages[i].from === 'player') assert(messages[i + 1].from === 'them', `${contact} player line is followed by another player line`);
    }
  }
});

test('phone thread labels both speakers and uses a dedicated message scroller', () => {
  const g = makeGame(); const s = fresh(g);
  g.phoneAction('ask-status', { dataset: {} });
  const html = g.threadHTML();
  assert(html.includes('message from-player') && html.includes('message from-them'), 'thread missing explicit speaker sides');
  assert(html.includes('message-author') && html.includes('id="phone-messages"'), 'thread missing speaker labels or scroller');
  assert(html.includes('遗产进度'), 'message scroller markup does not contain latest exchange');
});

test('legacy mislabeled phone replies are migrated to the contact side', () => {
  const g = makeGame(); const s = fresh(g);
  s.messages.lawyer.push({ from: 'player', text: '过桥贷到账 2000 万，本金与手续费合计 2200 万。' });
  s.messages.campaign.push({ from: 'player', text: '计票结束，您赢了。现在只剩一个细节：请把账户花到零。' });
  s.messageSchema = 1;
  g.normalizeState(s);
  assert(s.messages.lawyer.at(-1).from === 'them', 'legacy lawyer reply was not migrated');
  assert(s.messages.campaign.at(-1).from === 'them', 'legacy campaign reply was not migrated');
  assert(s.messageSchema === 2, 'message schema was not upgraded');
});

test('mobile phone layout has a bounded thread and sticky actions', () => {
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  assert(css.includes('.phone-modal') && css.includes('.thread-scroll'), 'mobile phone layout styles missing');
  assert(css.includes('grid-template-rows: auto minmax(0, 1fr)'), 'mobile phone layout does not bound the thread');
  assert(css.includes('scroll-behavior: auto'), 'latest phone messages must scroll without animation delay');
  assert(/@media \(max-width: 760px\)[\s\S]*?\.modal \{[^}]*animation: none/.test(css), 'mobile modal entrance animation can cover the viewport');
});

test('game topups share a two-action daily cap', () => {
  const g = makeGame(); const s = fresh(g); s.ap = 10;
  g.phoneAction('game-topup', { dataset: { amount: '500000' } });
  g.phoneAction('game-topup', { dataset: { amount: '5000000' } });
  g.phoneAction('game-topup', { dataset: { amount: '50000000' } });
  assert(s.ap === 8 && s.gameStory.spent === 5500000, 'topup daily cap failed');
});

test('talent side story costs AP only when resolved', () => {
  const g = makeGame(); const s = fresh(g);
  s.talents.carlos = { loyalty: 70, assigned: null, lastGiftDay: 0 };
  g.showTalentScene('carlos');
  assert(s.ap === 6, 'opening scene should not charge AP');
  g.resolveTalentScene('carlos', 'boundary');
  assert(s.ap === 5 && s.talentScenesDone.carlos === 'boundary', 'scene resolution AP wrong');
});

test('random event choice costs 1 AP', () => {
  const g = makeGame(); const s = fresh(g);
  g.showEvent({ title: 'test', text: 'test', choices: [{ label: 'ok', effect: () => { s.reputation += 1; } }], apCost: 1 });
  g.chooseEvent(0);
  assert(s.ap === 5 && s.reputation === 1, 'event AP wrong');
});

test('failed event purchase gives no reward and consumes no AP', () => {
  const g = makeGame(); const s = fresh(g); s.cash = 0; const reputation = s.reputation;
  g.showEvent({ ...g.RANDOM_EVENTS[0], apCost: 1 });
  g.chooseEvent(0);
  assert(s.reputation === reputation, 'failed event purchase granted reputation');
  assert(s.ap === 6 && g.actionCount('event') === 0, 'failed event purchase consumed AP');
});

test('next day resets AP and daily counters', () => {
  const g = makeGame(); const s = fresh(g);
  g.trade('MSTK', 'buy', 0.01);
  g.nextDay();
  assert(s.day === 2 && s.ap === g.maxAP(), 'daily AP reset failed');
  assert(s.dailyActions.total === 0 && g.actionCount('trade') === 0, 'daily counters reset failed');
});

test('violation day skip settles projects and daily costs', () => {
  const g = makeGame(); const s = fresh(g); s.ap = 2; s.cash = 1000000000;
  s.projects.push({ projectId: 'ai-fortune', daysLeft: 5, totalDays: 5, invested: 5000000, profitChance: 0.45, assigned: [] });
  g.skipDays(3);
  assert(s.day === 4, `expected day 4, got ${s.day}`);
  assert(s.projects[0].daysLeft === 2, `expected project daysLeft 2, got ${s.projects[0].daysLeft}`);
  assert(s.cash < 1000000000 - 3 * 300000, 'daily living costs were not settled three times');
  assert(s.ap === g.maxAP(), 'skipped days should restore AP');
});

test('old saves normalize daily action state', () => {
  const g = makeGame(); const s = fresh(g); delete s.dailyActions;
  const n = g.normalizeState(s);
  assert(n.dailyActions.day === n.day && n.dailyActions.total === 0, 'old save normalization failed');
});

test('binge-only pacing by mode', () => {
  const out = {};
  for (const mode of ['story', 'standard', 'hard']) {
    const g = makeGame(1000 + mode.length); const s = fresh(g, mode);
    while (s.day <= s.days && g.balance() > 1) {
      while (s.bitesToday < 2 && s.ap >= 1 && s.energy > 0 && s.satiety < 100) g.takeBite();
      g.settleDay();
      if (g.balance() <= 1) break;
      g.nextDay();
    }
    out[mode] = { day: s.day, balance: Math.round(g.balance()), ending: g.balance() <= 1 ? 'zero' : 'timeout' };
  }
  assert(out.story.ending === 'zero', 'story binge route should finish');
  assert(out.standard.ending === 'zero', 'standard binge route should finish');
  assert(out.hard.ending === 'timeout', 'hard mode should require more than binge spam');
  console.log('BINGE_PACING', JSON.stringify(out));
});

test('small negative settlement balance is normalized to a real win', () => {
  const g = makeGame(); const s = fresh(g); s.cash = -200000;
  g.settleDay();
  assert(s.cash === 0, `expected settled cash 0, got ${s.cash}`);
  assert(s.pendingEnding, 'small negative balance should produce a real ending');
});

test('hard aggressive project route can finish', () => {
  const summaries = [];
  for (const seed of [4242, 7, 99, 2026, 8888, 31337, 65535, 12345, 777, 42]) {
    const g = makeGame(seed); const s = fresh(g, 'hard');
    const picks = ['movie', 'ponzi', 'game', 'ai-fortune'];
    while (s.day <= s.days && g.balance() > 1) {
      if (!s.merc.active && s.ap >= 2 && g.balance() > 120000000) g.phoneAction('merc', { dataset: { tier: '1' } });
      for (const id of picks) {
        if (s.projects.length >= g.maxActiveProjects() || g.actionCount('project-start') >= 2 || s.ap < 2) break;
        if (!s.projects.some(p => p.projectId === id) && g.balance() > g.D.projects.find(p => p.id === id).cost + 5000000) g.startProject(id);
      }
      while (s.bitesToday < 2 && s.ap >= 1 && s.energy > 0 && s.satiety < 100) g.takeBite();
      if (s.ap >= 1 && g.actionCount('charity') === 0 && g.balance() > 20000000) g.donate(10000000);
      if (s.day === s.days && g.balance() > 1 && g.balance() < 500000) {
        g.finalBinge();
        if (s._eventChoices) g.chooseEvent(0);
      }
      if (s.ended) break;
      g.settleDay();
      if (s.day === s.days && g.balance() > 1 && g.balance() < 500000) {
        g.finalBinge();
        if (s._eventChoices) g.chooseEvent(0);
      }
      if (g.balance() <= 1) break;
      g.nextDay();
    }
    summaries.push({ seed, day: s.day, balance: Math.round(g.balance()), ending: s.endingId || (s.pendingEnding || '') });
  }
  console.log('HARD_AGGRESSIVE', JSON.stringify(summaries));
  assert(summaries.every(x => x.balance <= 1 && x.ending), 'hard aggressive route should reach a real ending across seeds');
});

test('daily total action cap blocks eighth operation', () => {
  const g = makeGame(); const s = fresh(g); s.ap = 100;
  for (let i = 0; i < 7; i++) assert(g.canUseAction(1, 'test:' + i, 1), 'setup action blocked');
  for (let i = 0; i < 7; i++) g.useAction(1, 'test:' + i);
  assert(!g.canUseAction(1, 'test:last', 1), 'eighth action should be blocked');
});

test('all project lifecycles settle without errors', () => {
  for (const p of makeGame().D.projects) {
    const g = makeGame(700 + p.cost % 97); const s = fresh(g); s.ap = 10;
    g.startProject(p.id); assert(s.projects.length === 1, p.id + ' did not start');
    s.projects[0].daysLeft = 1; g.settleDay();
    assert(s.projects.length === 0, p.id + ' did not settle');
  }
});

test('all auction items can be bought and settled', () => {
  for (let i = 0; i < makeGame().D.auctionItems.length; i++) {
    const g = makeGame(800 + i); const s = fresh(g);
    s.auction = { active: true, nextDay: s.day + 5, items: [JSON.parse(JSON.stringify(g.D.auctionItems[i]))] };
    g.buyAuction(0); assert(s.auctionOwned.length === 1, 'auction item not owned');
    s.auctionOwned[0].dueDay = s.day; g.settleDay();
    assert(s.auctionOwned.length === 0, 'auction item not settled');
  }
});

test('all talent side-story choices resolve', () => {
  const base = makeGame();
  for (const talent of base.D.talents) {
    for (const choice of base.D.talentScenes[talent.id].choices) {
      const g = makeGame(900 + talent.ability); const s = fresh(g); s.ap = 10;
      s.talents[talent.id] = { loyalty: 70, assigned: null, lastGiftDay: 0 };
      g.showTalentScene(talent.id); g.resolveTalentScene(talent.id, choice.id);
      assert(s.talentScenesDone[talent.id] === choice.id, `${talent.id}/${choice.id} did not resolve`);
    }
  }
});

test('all map visits and map-story choices resolve', () => {
  const ids = ['foot', 'park', 'times', 'deck', 'exchange', 'broadway', 'shop', 'heli'];
  for (let i = 0; i < ids.length; i++) {
    const g = makeGame(1000 + i); const s = fresh(g); s.ap = 10;
    g.visitLocation(ids[i]);
    if (ids[i] !== 'heli') {
      assert(s.storyFlags.mapStories[ids[i]], ids[i] + ' story missing');
      g.chooseEvent(0);
      assert(s.storyFlags.mapStories[ids[i]], ids[i] + ' choice failed');
    } else {
      g.chooseEvent(0);
    }
  }
});

test('all random-event choices resolve', () => {
  const base = makeGame();
  for (let i = 0; i < base.RANDOM_EVENTS.length; i++) {
    for (let j = 0; j < base.RANDOM_EVENTS[i].choices.length; j++) {
      const g = makeGame(1100 + i * 10 + j); const s = fresh(g); s.ap = 10;
      g.showEvent({ ...g.RANDOM_EVENTS[i], apCost: 1 }); g.chooseEvent(j);
      if (i === 2 && j === 2) assert(s.day === 4 && s.ap === g.maxAP() - 1, `event ${i}/${j} day skip wrong: day=${s.day}, ap=${s.ap}, max=${g.maxAP()}, ended=${s.ended}`);
      else assert(s.ap === 9, `event ${i}/${j} AP wrong`);
    }
  }
});

test('all follow-up event choices resolve', () => {
  const base = makeGame();
  for (const [id, event] of Object.entries(base.FOLLOW_UP_EVENTS)) {
    for (let j = 0; j < event.choices.length; j++) {
      const g = makeGame(1200 + j); const s = fresh(g); s.ap = 10;
      g.showEvent({ ...g.FOLLOW_UP_EVENTS[id], apCost: 1 }); g.chooseEvent(j);
      assert(s.ap === 9, `${id}/${j} AP wrong`);
    }
  }
});

test('phone lawyer, merc, game, campaign and talent flows resolve', () => {
  let g = makeGame(); let s = fresh(g); s.ap = 20;
  g.phoneAction('ask-rules', { dataset: {} });
  g.phoneAction('ask-status', { dataset: {} });
  g.phoneAction('loan', { dataset: {} });
  g.phoneAction('repay', { dataset: {} });
  g.phoneAction('research', { dataset: {} });
  g.phoneAction('chad-smalltalk', { dataset: {} });
  assert(s.debt === 0 && s.ap === 17, 'lawyer phone flow wrong');

  g = makeGame(); s = fresh(g); s.ap = 20;
  g.phoneAction('merc', { dataset: { tier: '0' } });
  g.phoneAction('merc-status', { dataset: {} });
  g.phoneAction('merc-more', { dataset: {} });
  assert(s.merc.active && s.ap === 17, 'merc phone flow wrong');

  g = makeGame(); s = fresh(g); s.ap = 20;
  g.phoneAction('game-topup', { dataset: { amount: '50000000' } });
  g.phoneAction('game-status', { dataset: {} });
  assert(s.gameStory.saved && s.ap === 19, 'game phone flow wrong');

  g = makeGame(); s = fresh(g); s.ap = 20;
  g.phoneAction('campaign-start', { dataset: {} });
  g.phoneAction('campaign-donate', { dataset: {} });
  g.phoneAction('campaign-ads', { dataset: {} });
  g.phoneAction('talent-info', { dataset: {} });
  assert(s.campaign.active && s.campaign.ads === 1 && s.ap === 15, 'campaign phone flow wrong');
});

test('restaurant second bite costs two energy', () => {
  const g = makeGame(); const s = fresh(g);
  g.takeBite(); g.takeBite();
  assert(s.energy === 5, `expected energy 5 after two bites, got ${s.energy}`);
});

test('trade preview uses whole shares and never overdraws cash', () => {
  const g = makeGame(); const s = fresh(g);
  const quote = g.tradeQuote('MSTK', 'buy', 1);
  assert(Number.isInteger(quote.qty) && quote.qty > 0, 'buy quantity must be a positive integer');
  assert(quote.total <= s.cash, 'quote exceeds available cash');
  g.trade('MSTK', 'buy', 1);
  assert(Number.isInteger(s.holdings.MSTK), 'holding must be integer shares');
  assert(s.cash >= 0 && s.holdings.MSTK === quote.qty, 'trade does not match preview');
});

test('project decision includes total cost and expected net', () => {
  const g = makeGame(); fresh(g);
  const decision = g.projectDecision('ai-fortune');
  assert(decision.totalCost === 12500000, `unexpected total cost ${decision.totalCost}`);
  assert(Math.abs(decision.expectedNet + 7550000) < 0.01, `unexpected expected net ${decision.expectedNet}`);
});

test('project start refreshes mobile project HUD', () => {
  const g = makeGame(); const s = fresh(g);
  g.startProject('ai-fortune');
  assert(fs.readFileSync(path.join(root, 'index.html'), 'utf8').includes('id="mobile-progress"'), 'mobile progress markup missing');
  assert(s.projects.length === 1, 'project did not start');
});

test('project outcome roll is persisted and controls settlement', () => {
  let g = makeGame(); let s = fresh(g); s.ap = 10;
  g.startProject('ai-fortune');
  s.projects[0].outcomeRoll = 0.01; s.projects[0].daysLeft = 1;
  const before = s.cash; g.settleDay();
  assert(s.cash > before, 'locked successful roll did not pay out');

  g = makeGame(); s = fresh(g); s.ap = 10;
  g.startProject('ai-fortune');
  s.projects[0].outcomeRoll = 0.99; s.projects[0].daysLeft = 1;
  const cash = s.cash; g.settleDay();
  assert(s.cash < cash, 'locked failed roll paid out');
});

test('failed research tip does not move the named asset as a hit', () => {
  const g = makeGame(); const s = fresh(g);
  s.researchTip = { asset: 'MSTK', dir: 1, hit: false, day: s.day };
  g.settleDay();
  assert(s.researchTip === null, 'failed tip was not consumed');
  assert(s.history[0].researchHit === false, 'failed tip did not record a miss');
});

test('backtest starts with no fabricated samples', () => {
  const g = makeGame(); const s = fresh(g);
  let stats = g.backtestStats();
  assert(stats.samples === 0 && stats.newsAcc === null && stats.echoAcc === null && stats.conspiracyAcc === null, 'empty backtest fabricated percentages');
  g.settleDay();
  stats = g.backtestStats();
  assert(stats.samples === 1 && typeof s.history[0].newsHit === 'boolean', 'settlement did not record a real news result');
});

test('campaign win waits for zero balance before president ending', () => {
  const g = makeGame(); const s = fresh(g);
  s.campaign.active = true; s.campaign.electionDay = 1; s.campaign.poll = 50; s.campaign.opponent = 40;
  assert(g.resolveElection() === null && s.campaign.result === 'win', 'campaign win should not force puppet ending');
  s.cash = 0; g.settleDay();
  assert(s.pendingEnding === 'president', `expected president after zero balance, got ${s.pendingEnding}`);
});

test('initial energy is capped at ten', () => {
  const g = makeGame(1, { upgrades: { energy: 5, headstart: 1 } });
  const s = fresh(g);
  assert(s.energy === 10, `expected energy cap 10, got ${s.energy}`);
});

test('all paid event choices fail cleanly with no cash', () => {
  const groups = [g => Object.entries(g.RANDOM_EVENTS), g => Object.entries(g.FOLLOW_UP_EVENTS), g => Object.entries(g.MAP_STORIES)];
  for (const groupFn of groups) {
    const base = makeGame();
    for (const [key, event] of groupFn(base)) {
      for (let i = 0; i < event.choices.length; i++) {
        if (!/\d/.test(event.choices[i].label)) continue;
        const g = makeGame(); const s = fresh(g); s.cash = 0;
        const actual = groupFn(g).find(([id]) => id === key)[1];
        const reputation = s.reputation; const exposure = s.exposure; const charity = s.charity;
        g.showEvent({ ...actual, apCost: 1 }); g.chooseEvent(i);
        assert(s.cash === 0 && s.reputation === reputation && s.exposure === exposure && s.charity === charity, `failed payment granted reward: ${event.title}/${i}`);
        assert(s.ap === 6 && g.actionCount('event') === 0, `failed payment consumed AP: ${event.title}/${i}`);
      }
    }
  }
});

const failed = results.filter(r => !r.ok);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.error ? '\n' + r.error : ''}`);
console.log(`RESULT ${results.length - failed.length}/${results.length} passed`);
process.exitCode = failed.length ? 1 : 0;
