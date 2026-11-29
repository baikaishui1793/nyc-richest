(function () {
  'use strict';

  const D = window.GAME_DATA;
  const SAVE_KEY = 'nyc_richest_save_v1';
  const META_KEY = 'nyc_richest_meta_v1';
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const rand = (min, max) => min + Math.random() * (max - min);
  const randInt = (min, max) => Math.floor(rand(min, max + 1));
  const chance = (p) => Math.random() < p;
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const clone = (obj) => JSON.parse(JSON.stringify(obj));
  const esc = (str) => String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function money(n, exact = false) {
    n = Number(n) || 0;
    const abs = Math.abs(n);
    const sign = n < 0 ? '-$' : '$';
    if (exact) return sign + Math.round(abs).toLocaleString('en-US');
    if (abs >= 1e8) return sign + (abs / 1e8).toFixed(abs >= 1e10 ? 1 : 2) + '亿';
    if (abs >= 1e4) return sign + (abs / 1e4).toFixed(abs >= 1e6 ? 0 : 1) + '万';
    return sign + Math.round(abs).toLocaleString('en-US');
  }

  function pct(n, digits = 1) { return (Number(n) || 0).toFixed(digits) + '%'; }

  function loadMeta() {
    try {
      const raw = localStorage.getItem(META_KEY);
      if (raw) {
        const m = JSON.parse(raw);
        const base = defaultMeta();
        return Object.assign(base, m, { upgrades: Object.assign(base.upgrades, m.upgrades || {}) });
      }
    } catch (e) {}
    return defaultMeta();
  }

  function defaultMeta() {
    return {
      points: 0,
      upgrades: { appetite: 0, energy: 0, slots: 0, headstart: 0 },
      endings: [],
      conspiracies: [],
      runs: 0,
      bestBurn: 0,
      achievements: []
    };
  }

  let meta = loadMeta();
  let state = null;
  let selectedMode = 'standard';
  let introIndex = 0;
  let introTimer = null;
  let introFullText = '';
  let currentTab = 'news';
  let currentContact = 'lawyer';
  let activeTrade = null;
  let resolvingEvent = false;
  let eventSpendFailed = false;
  let lockedModal = false;
  let dayProgress = 0;
  let settings = loadSettings();
  let speed = settings.speed;
  let paused = false;
  let lastFrame = performance.now();
  let soundOn = settings.sound;
  let audioCtx = null;
  let masterGain = null;
  let musicTimer = null;
  let rainSource = null;

  function saveMeta() {
    try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch (e) {}
  }

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem('nyc_richest_settings_v1') || '{}');
      return { sound: saved.sound !== false, speed: [1, 3].includes(saved.speed) ? saved.speed : 1 };
    } catch (e) { return { sound: true, speed: 1 }; }
  }

  function saveSettings() {
    settings = { sound: soundOn, speed };
    try { localStorage.setItem('nyc_richest_settings_v1', JSON.stringify(settings)); } catch (e) {}
  }

  function hasSave() {
    try { return !!localStorage.getItem(SAVE_KEY); } catch (e) { return false; }
  }

  function saveGame() {
    if (!state || state.ended) return;
    state.savedAt = Date.now();
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch (e) {}
  }

  function loadGame() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return false;
      const s = JSON.parse(raw);
      if (!s || s.version !== 1) return false;
      state = normalizeState(s);
      paused = false;
      dayProgress = 0;
      if (state.billPending) {
        if (state.pendingEnding) showBill();
        else showTalentDraw();
      } else {
        showScreen('desk');
        updateHUD();
        renderReport();
        updateTicker();
        renderCall();
      }
      toast('已继续上次的遗嘱。时间没有等您，不是吗？');
      return true;
    } catch (e) { return false; }
  }

  function migrateMessageRoles(s) {
    if (s.messageSchema === 2) return;
    const contactReplies = [
      /^只有两条，先生。/, /^目前是第 .* 天，剩余/, /^过桥贷到账/, /^已偿还 /,
      /^根据我的十二页模型/, /^市场就像天气/, /^我昨天说会涨/, /^先生，您有没有觉得/,
      /^进度 /, /^账号估值 /, /^目前团队 /, /^您还没有团队。/, /^合同已生效/,
      /^您买了第一个礼包/, /^您登上了排行榜首页/, /^厂商发布公告/, /^委员会成立/,
      /^(政治献金|竞选广告|造势活动|媒体关系)投入/, /^计票结束，您赢了/
    ];
    Object.values(s.messages || {}).forEach(messages => {
      (messages || []).forEach(message => {
        if (message && message.from === 'player' && contactReplies.some(pattern => pattern.test(message.text || ''))) {
          message.from = 'them';
        }
      });
    });
    s.messageSchema = 2;
  }

  function normalizeState(s) {
    migrateMessageRoles(s);
    s.assetLocks = s.assetLocks || {};
    s.phoneActions = {
      day: s.day,
      used: s.phoneActions && s.phoneActions.day === s.day ? s.phoneActions.used || {} : {}
    };
    s.storyFlags = Object.assign({ mapStories: {} }, s.storyFlags || {});
    s.storyFlags.mapStories = s.storyFlags.mapStories || {};
    s.followUps = (s.followUps || []).filter(f => f && f.eventId).map(f => ({ dueDay: f.dueDay, eventId: f.eventId }));
    s.talentScenesDone = s.talentScenesDone || {};
    s.marketBoosts = s.marketBoosts || [];
    s.auctionOwned = s.auctionOwned || [];
    s.visitedToday = s.visitedToday || {};
    s.dailyActions = s.dailyActions && s.dailyActions.day === s.day ? s.dailyActions : { day: s.day, total: 0, used: {} };
    s.dailyActions.total = s.dailyActions.total || 0;
    s.dailyActions.used = s.dailyActions.used || {};
    s.researchTip = s.researchTip || null;
    s._finalEventShown = !!s._finalEventShown;
    s.projects = (s.projects || []).map(p => Object.assign({ assigned: [] }, p));
    s.dayStreak = s.dayStreak || 0;
    s.bestStreak = s.bestStreak || 0;
    s.lastBillRate = s.lastBillRate || 0;
    s.stats = Object.assign({ trades: 0, echoAttempts: 0, echoWins: 0, conspiracyDays: 0, conspiracyHits: 0, daysMissed: 0 }, s.stats || {});
    s.flags = Object.assign({ introSigned: false, achievements: [] }, s.flags || {});
    s.gameStory = Object.assign({ stage: 0, spent: 0, saved: false }, s.gameStory || {});
    s.merc = Object.assign({ active: false, tier: 0, progress: 0, daily: 0, rate: 0, crowned: false }, s.merc || {});
    s.campaign = Object.assign({ active: false, poll: 18, opponent: 35, spent: 0, donationToday: 0, ads: 0, rally: 0, media: 0, scandal: 0, result: null }, s.campaign || {});
    return s;
  }

  function getAsset(id) { return D.assets.find(a => a.id === id); }
  function getTalent(id) { return D.talents.find(t => t.id === id); }
  function getProject(id) { return D.projects.find(p => p.id === id); }
  function talentIds() { return Object.keys(state.talents); }
  function talentCount() { return talentIds().length; }
  function holdingsValue() {
    if (!state) return 0;
    return D.assets.reduce((sum, a) => sum + (state.holdings[a.id] || 0) * state.prices[a.id], 0);
  }
  function balance() { return state ? state.cash + holdingsValue() - state.debt : 0; }
  function isAssetLocked(id) {
    const asset = getAsset(id);
    return !!asset && !!asset.lock && (state.assetLocks[id] || 0) > state.day;
  }
  function spendableBalance() {
    return state.cash + D.assets.reduce((sum, a) => {
      return sum + (isAssetLocked(a.id) ? 0 : (state.holdings[a.id] || 0) * state.prices[a.id]);
    }, 0) - state.debt;
  }
  function remainingDays() { return state ? Math.max(0, state.days - state.day + 1) : 0; }
  function burnRate() { return balance() > 0 ? balance() / Math.max(1, remainingDays()) : 0; }
  function burnProgress() { return clamp((1 - balance() / 1e9) * 100, 0, 100); }
  function runTalentLevel(id) { return (state.talentsRun && state.talentsRun[id]) || 0; }
  function appetiteLevel() { return (meta.upgrades.appetite || 0) + runTalentLevel('appetite'); }
  function energyLevel() { return (meta.upgrades.energy || 0) + runTalentLevel('energy'); }
  function maxAP() { return 5 + runTalentLevel('ap') + (state.energy >= 8 ? 1 : 0) - (state.energy <= 2 ? 1 : 0); }
  function maxSlots() { return 3 + (meta.upgrades.slots || 0); }
  function maxDailyActions() { return 7 + runTalentLevel('ap'); }
  function maxActiveProjects() { return Math.min(4, 2 + Math.floor(talentCount() / 3)); }
  function feeRate() { return 0.001 * (runTalentLevel('fee') >= 2 ? 0.25 : runTalentLevel('fee') === 1 ? 0.5 : 1); }

  function syncDailyActions() {
    if (!state.dailyActions || state.dailyActions.day !== state.day) {
      state.dailyActions = { day: state.day, total: 0, used: {} };
    }
    state.dailyActions.total = state.dailyActions.total || 0;
    state.dailyActions.used = state.dailyActions.used || {};
    return state.dailyActions;
  }

  function canUseAction(apCost, key, limit = Infinity) {
    const actions = syncDailyActions();
    if (state.ap < apCost) {
      toast(`行动点不足：需要 ${apCost} AP，当前 ${Math.floor(state.ap)} AP。`, 'bad');
      return false;
    }
    if (actions.total >= maxDailyActions()) {
      toast(`今日操作已达 ${maxDailyActions()} 次上限。剩余时间请留给账单。`, 'bad');
      return false;
    }
    if ((actions.used[key] || 0) >= limit) {
      toast('这项安排今天已经做过了。律师不允许加班，也不允许重复买单。', 'bad');
      return false;
    }
    return true;
  }

  function useAction(apCost, key) {
    const actions = syncDailyActions();
    state.ap = Math.max(0, state.ap - apCost);
    actions.total++;
    actions.used[key] = (actions.used[key] || 0) + 1;
    updateHUD();
  }

  function actionCount(key) {
    return syncDailyActions().used[key] || 0;
  }

  function createState(modeId) {
    const mode = D.modes.find(m => m.id === modeId) || D.modes[1];
    const prices = {};
    D.assets.forEach(a => { prices[a.id] = a.base; });
    const startingTalents = {};
    const headstartPool = D.advancedTalents.filter(t => t.id !== 'cash');
    for (let i = 0; i < (meta.upgrades.headstart || 0) && headstartPool.length; i++) {
      startingTalents[headstartPool.splice(randInt(0, headstartPool.length - 1), 1)[0].id] = 1;
    }
    const s = {
      version: 1,
      mode: mode.id,
      days: mode.days,
      day: 1,
      cash: 1e9,
      holdings: Object.fromEntries(D.assets.map(a => [a.id, 0])),
      assetLocks: {},
      prices,
      prevPrices: Object.assign({}, prices),
      debt: 0,
      ap: 5,
      energy: clamp(8 + (meta.upgrades.energy || 0) + (startingTalents.energy || 0), 0, 10),
      satiety: 0,
      talents: {},
      talentsRun: startingTalents,
      projects: [],
      investments: [],
      auctionOwned: [],
      auction: { nextDay: 5, active: false, items: [] },
      news: [],
      conspiracyToday: null,
      newsRead: false,
      ledger: [],
      dayStartBalance: 1e9,
      dayStartHoldingsValue: 0,
      dayTarget: 1e9 / mode.days,
      totalSpent: 0,
      totalIncome: 0,
      charity: 0,
      reputation: 0,
      largestSpend: 0,
      exposure: 0,
      echoBoost: 0,
      echoCandidate: null,
      pendingEcho: null,
      researchTip: null,
      violations: 0,
      exemptions: startingTalents.exempt || 0,
      visitedToday: {},
      dailyActions: { day: 1, total: 0, used: {} },
      bitesToday: 0,
      callToday: false,
      eventToday: false,
      conspiraciesSeen: [],
      messages: initialMessages(mode.days),
      messageSchema: 2,
      phoneActions: { day: 1, used: {} },
      unread: 3,
      flags: { introSigned: false, achievements: [] },
      gameStory: { stage: 0, spent: 0, saved: false },
      storyFlags: {},
      followUps: [],
      talentScenesDone: {},
      marketBoosts: [],
      dayStreak: 0,
      bestStreak: 0,
      lastBillRate: 0,
      merc: { active: false, tier: 0, progress: 0, daily: 0, rate: 0, crowned: false },
      campaign: {
        active: false, poll: 18, opponent: 35, spent: 0, donationToday: 0,
        ads: 0, rally: 0, media: 0, scandal: 0, electionDay: Math.floor(mode.days * 0.85), result: null
      },
      history: [],
      stats: { trades: 0, echoAttempts: 0, echoWins: 0, conspiracyDays: 0, conspiracyHits: 0, daysMissed: 0 },
      log: ['遗嘱已送达。账户到账十个亿。'],
      pendingEnding: null,
      billPending: false,
      settling: false,
      ended: false,
      endingId: null,
      savedAt: Date.now()
    };
    s.ap = Math.min(maxAPFor(s), 5 + (s.energy >= 8 ? 1 : 0));
    s.news = generateNews();
    s.conspiracyToday = pickConspiracy(s);
    s.conspiraciesSeen.push(s.conspiracyToday.id);
    s.messages.lawyer.push({ from: 'them', text: `先生，账本已经准备好了。请记住：不能刻意浪费，不能离开曼哈顿。您有 ${s.days} 天，祝您花钱愉快。` });
    return s;
  }

  function maxAPFor(s) {
    const apTalent = (s.talentsRun && s.talentsRun.ap) || 0;
    return 5 + apTalent + (s.energy >= 8 ? 1 : 0) - (s.energy <= 2 ? 1 : 0);
  }

  function initialMessages(days) {
    return {
      lawyer: [{ from: 'them', text: `您好，马爱国先生。我是遗嘱执行人。您有 ${days} 天。请允许我提醒您：别把钱扔了，也别过桥。` }],
      chad: [{ from: 'them', text: '先生，我是查德，华尔街分析师。我的模型显示市场会涨。至于为什么，模型里写了，但没有人看得懂。' }],
      merc: [{ from: 'them', text: '尊敬的客户：我们提供“非洲小国大项目”一站式解决方案。保密加密邮件，绝不退款。' }],
      game: [{ from: 'them', text: '【系统公告】您曾经游玩过的《指尖帝国》将在 7 天后关服。关服前充值，是史上最干净的确定性支出。' }],
      campaign: [{ from: 'them', text: '先生，只要一千万元，您就可以组建竞选委员会。政治是一门花钱的艺术，尤其是花别人的钱。' }],
      talents: [{ from: 'them', text: '办公室人才服务部：聘请人才可扩大团队。请注意，能力越强的人，越容易把项目做成摇钱树。' }]
    };
  }

  function generateNews() {
    const main = clone(pick(D.news));
    const rest = D.news.filter(n => n.headline !== main.headline);
    const second = clone(pick(rest));
    const third = clone(pick(rest.filter(n => n.headline !== second.headline)));
    return [main, second, third];
  }

  function pickConspiracy(s) {
    const unseen = D.conspiracies.filter(c => !s.conspiraciesSeen.includes(c.id));
    return clone(unseen.length ? pick(unseen) : pick(D.conspiracies));
  }

  function showScreen(id) {
    $$('.screen').forEach(el => el.classList.remove('active'));
    const screen = $('#screen-' + id);
    if (screen) screen.classList.add('active');
    $('#topbar').classList.toggle('hidden', id === 'title' || id === 'intro');
    if (screen) screen.scrollTop = 0;
  }

  function openModal(html, extraClass = '') {
    $('#modal-root').innerHTML = `<div class="modal-backdrop" ${lockedModal ? '' : 'data-close="modal"'}><div class="modal ${extraClass}">${html}</div></div>`;
    sfx('click');
  }

  function closeModal() {
    $('#modal-root').innerHTML = '';
    activeTrade = null;
    lockedModal = false;
  }

  function syncSettingsUI() {
    $('#btn-sound').textContent = soundOn ? '♪' : '×';
    $('#btn-sound').setAttribute('aria-label', soundOn ? '关闭声音' : '打开声音');
    $$('[data-speed]').forEach(b => b.classList.toggle('active', Number(b.dataset.speed) === speed));
  }

  function modalHeader(title, closeLabel = '关闭') {
    return `<div class="modal-head"><h2>${esc(title)}</h2><button class="modal-close" data-close-modal aria-label="${closeLabel}">×</button></div>`;
  }

  function toast(msg, type = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = msg;
    $('#toast-root').appendChild(el);
    setTimeout(() => el.remove(), 3100);
  }

  function achieve(id, text) {
    if (!state.flags.achievements.includes(id)) {
      state.flags.achievements.push(id);
      toast('成就解锁 · ' + text, 'good');
      sfx('win');
    }
  }

  function addLog(text) {
    state.log.unshift(text);
    state.log = state.log.slice(0, 40);
  }

  function addMessage(contact, text, from = 'them') {
    if (!state.messages[contact]) state.messages[contact] = [];
    state.messages[contact].push({ from, text });
    const phoneOpen = !!$('#phone-thread') && currentContact === contact;
    if (from !== 'player' && !phoneOpen) state.unread++;
    updateHUD();
  }

  function recordExpense(amount, label) {
    state.ledger.push({ type: 'expense', label, amount });
    state.totalSpent += amount;
    state.largestSpend = Math.max(state.largestSpend, amount);
  }

  function pay(amount, label, options = {}) {
    amount = Math.max(0, Number(amount) || 0);
    if (amount <= 0) return true;
    let need = amount;
    if (state.cash < need) liquidate(need - state.cash, true);
    if (state.cash < need) {
      if (!options.allowOverdraw) return false;
      state.cash -= need;
    } else {
      state.cash -= need;
    }
    recordExpense(amount, label);
    if (!state.settling) updateHUD();
    return true;
  }

  function payAuto(amount, label) { return pay(amount, label, { allowOverdraw: true }); }

  function income(amount, label) {
    amount = Math.max(0, Number(amount) || 0);
    if (amount <= 0) return;
    state.cash += amount;
    state.totalIncome += amount;
    state.ledger.push({ type: 'income', label, amount });
    if (!state.settling) updateHUD();
  }

  function liquidate(need, silent = false) {
    let raised = 0;
    for (const a of D.assets) {
      if (raised >= need) break;
      if (isAssetLocked(a.id)) continue;
      const qty = state.holdings[a.id] || 0;
      if (qty <= 0) continue;
      const value = qty * state.prices[a.id];
      const sellQty = Math.min(qty, (need - raised) / state.prices[a.id]);
      state.holdings[a.id] -= sellQty;
      raised += sellQty * state.prices[a.id];
    }
    if (raised > 0 && !silent) toast('已自动平仓部分资产，换出现金继续花钱。');
    return raised;
  }

  function canAfford(amount) { return spendableBalance() + 1e-6 >= amount; }

  function trySpend(amount, label) {
    if (!canAfford(amount)) {
      if (resolvingEvent) eventSpendFailed = true;
      toast('余额不足。先生，败家也需要本金。', 'bad');
      return false;
    }
    const ok = pay(amount, label);
    if (ok) {
      sfx('spend');
      addLog(`${label} · ${money(amount)}`);
      saveGame();
    }
    return ok;
  }

  function updateHUD() {
    if (!state) return;
    $('#stat-balance').textContent = money(balance());
    $('#stat-breakdown').textContent = `现金 ${money(state.cash)} · 持仓 ${money(holdingsValue())}`;
    $('#stat-burn').textContent = money(burnRate());
    $('#stat-progress-text').textContent = pct(burnProgress());
    $('#stat-progress-bar').style.width = burnProgress() + '%';
    $('#stat-remaining').textContent = `剩余 ${remainingDays()} 天`;
    $('#stat-ap').textContent = `${Math.floor(state.ap)} / ${maxAP()}`;
    $('#stat-ap').title = `今日操作 ${syncDailyActions().total}/${maxDailyActions()} · 进行中项目 ${state.projects.length}/${maxActiveProjects()}`;
    $('#stat-energy').textContent = `${Math.floor(state.energy)} / 10`;
    $('#stat-debt').textContent = money(state.debt);
    $('#topbar-day').textContent = `第 ${state.day} 天 / ${state.days}`;
    $('#report-day').textContent = 'DAY ' + String(state.day).padStart(3, '0');
    $('#map-ap-hint').textContent = `${Math.floor(state.ap)} AP`;
    $('#phone-badge').textContent = state.unread > 9 ? '9+' : state.unread;
    $('#phone-badge').classList.toggle('hidden', state.unread <= 0);
    $('#computer-badge').classList.toggle('hidden', state.newsRead);
    $('#desk-phone').classList.toggle('ringing', !!state.call);
    if ($('#map-ap')) $('#map-ap').textContent = Math.floor(state.ap);
    if ($('#map-energy')) $('#map-energy').textContent = Math.floor(state.energy);
    if ($('#mobile-ap')) $('#mobile-ap').textContent = `${Math.floor(state.ap)} / ${maxAP()}`;
    if ($('#mobile-energy')) $('#mobile-energy').textContent = `${Math.floor(state.energy)} / 10`;
    if ($('#mobile-progress')) $('#mobile-progress').textContent = pct(burnProgress(), 1);
    if ($('#mobile-actions')) $('#mobile-actions').textContent = `${syncDailyActions().total} / ${maxDailyActions()}`;
    if ($('#mobile-projects')) $('#mobile-projects').textContent = `${state.projects.length} / ${maxActiveProjects()}`;
    if (!state.settling && !state.billPending && !state.ended && balance() <= 1 && balance() > -1 && Math.abs(balance() - spendableBalance()) <= 1) {
      state.billPending = true;
      setTimeout(finalBinge, 350);
    }
  }

  function renderReport() {
    if (!state) return;
    const ids = talentIds();
    if (!ids.length) {
      $('#report-avatar').textContent = '律';
      $('#report-name').textContent = '律师';
      $('#report-quote').textContent = '“先生，如果您不需要会计，我就在这里。毕竟总得有人看着您花钱。”';
      return;
    }
    const id = ids[(state.day - 1) % ids.length];
    const t = getTalent(id);
    const data = state.talents[id];
    $('#report-name').textContent = t.name;
    $('#report-quote').textContent = '“' + (data.loyalty < 30 ? '我今天没什么精神。预算的事，问别人吧。' : t.quote) + '”';
    if (t.portrait) $('#report-avatar').innerHTML = `<img src="${t.portrait}" alt="${t.name}">`;
    else {
      $('#report-avatar').textContent = t.name.slice(0, 1);
      $('#report-avatar').style.background = t.color;
    }
  }

  function updateTicker() {
    if (!state || !state.news.length) return;
    const main = state.news[0];
    $('#desk-ticker-text').textContent = `${main.headline}　·　阴谋论专栏：${state.conspiracyToday.name}　·　请记住，红色是成绩，进账是坏消息。`;
  }

  function renderTitle() {
    const mode = D.modes.find(m => m.id === selectedMode) || D.modes[0];
    const dayWords = { 30: '三十', 180: '一百八十', 365: '三百六十五' };
    $('#title-premise').innerHTML = `你继承了十个亿。<br>${dayWords[mode.days] || mode.days}天，账户必须归零，一分不剩。`;
    $('#title-stamp').innerHTML = `${mode.days}<br><span>DAYS</span><br>TO ZERO`;
    $('#mode-list').innerHTML = D.modes.map(m => `
      <button class="mode-card ${m.id === selectedMode ? 'selected' : ''}" data-mode="${m.id}">
        <strong>${m.name}</strong><span class="mode-tag">${m.tag}</span>
        <p>${m.desc}</p>
      </button>`).join('');
    $('#title-talent-points').textContent = meta.points;
    $('#title-ending-count').textContent = `${meta.endings.length} / ${Object.keys(D.endings).length}`;
    $('#title-conspiracy-count').textContent = `${meta.conspiracies.length} / ${D.conspiracies.length}`;
    $('#btn-continue').classList.toggle('hidden', !hasSave());
    syncSettingsUI();
  }

  function startNewGame(modeId) {
    closeModal();
    state = createState(modeId);
    selectedMode = modeId;
    introIndex = 0;
    dayProgress = 0;
    paused = false;
    try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
    showScreen('intro');
    renderIntro();
  }

  function renderIntro() {
    const line = D.intro[introIndex];
    if (!line) return finishIntro(false);
    const dayWords = { 30: '三十', 180: '一百八十', 365: '三百六十五' };
    const displayText = line.text.replace('一百八十天', (dayWords[state.days] || state.days) + '天');
    const portrait = $('#intro-portrait');
    if (line.speaker === 'lawyer') portrait.innerHTML = '<img src="assets/lawyer.jpg" alt="律师">';
    else portrait.innerHTML = '<img src="assets/hero.jpg" alt="马爱国">';
    const names = { stage: '序章', lawyer: '律师', hero: '马爱国', winthrop: '温思罗普三世' };
    $('#intro-speaker').textContent = names[line.speaker] || '旁白';
    $('#intro-chapter').textContent = '序章 · 一份非常远的亲戚';
    $('#intro-count').textContent = String(introIndex + 1).padStart(2, '0') + ' / ' + D.intro.length;
    $('#intro-choices').innerHTML = '';
    $('#btn-intro-next').classList.add('hidden');
    const textEl = $('#intro-text');
    textEl.textContent = '';
    textEl.classList.add('typing');
    introFullText = displayText;
    let i = 0;
    clearInterval(introTimer);
    introTimer = setInterval(() => {
      i += 2;
      textEl.textContent = introFullText.slice(0, i);
      if (i >= introFullText.length) {
        clearInterval(introTimer);
        textEl.classList.remove('typing');
        onIntroLineDone();
      }
    }, 18);
  }

  function onIntroLineDone() {
    if (introIndex === D.intro.length - 1) {
      $('#intro-choices').innerHTML = `
        <button class="choice-btn" data-intro-choice="sign">A · 签下温思罗普三世，支付签约金 ${money(2000000)}。得到一个会把预算存回家族基金的会计。</button>
        <button class="choice-btn" data-intro-choice="refuse">B · 拒绝，先自己花一天试试。得到成就“第一次亲手花钱”。</button>`;
      $('#btn-intro-next').classList.add('hidden');
    } else {
      $('#btn-intro-next').classList.remove('hidden');
    }
  }

  function nextIntro() {
    const textEl = $('#intro-text');
    if (textEl.classList.contains('typing')) {
      clearInterval(introTimer);
      textEl.textContent = introFullText;
      textEl.classList.remove('typing');
      onIntroLineDone();
      return;
    }
    if (introIndex < D.intro.length - 1) {
      introIndex++;
      renderIntro();
    }
  }

  function finishIntro(sign) {
    clearInterval(introTimer);
    if (sign) {
      state.talents.winthrop = { loyalty: 70, assigned: null, lastGiftDay: 0 };
      pay(2000000, '温思罗普三世签约金');
      state.flags.introSigned = true;
      addMessage('lawyer', '很好，温思罗普三世会替您记账。请相信他，虽然他总是建议您把钱存起来。');
    } else {
      achieve('first_hand', '第一次亲手花钱');
    }
    state.dayStartBalance = balance();
    state.dayStartHoldingsValue = holdingsValue();
    state.dayTarget = burnRate();
    showScreen('desk');
    updateHUD();
    renderReport();
    updateTicker();
    paused = false;
    saveGame();
    toast('遗嘱生效。今天的目标：把燃烧率划掉，不是吗？');
  }

  function showHelp() {
    openModal(`
      ${modalHeader('怎么玩 · 一份遗嘱的自我修养')}
      <div class="modal-body">
        <div class="help-grid">
          <div class="help-card"><h4>目标</h4><p>在期限内把账户总资产降到零。现金和持仓市值都算资产，投资只是换了一种形式持有它。</p></div>
          <div class="help-card"><h4>两条规则</h4><p>不能刻意浪费，不能离开曼哈顿。律师会质询可疑操作，说服失败扣三天。</p></div>
          <div class="help-card"><h4>每天做什么</h4><p>读报免费；交易、招聘、送礼、项目、拍卖、慈善和外出消费消耗 AP。每日默认 7 次操作，进行中项目最多 2 个，团队扩大后可提升到 4 个。</p></div>
          <div class="help-card"><h4>行动点与次数</h4><p>每项操作无论消耗多少 AP，都只计 1 次日程。餐厅每口 1 AP、每天最多 2 口；交易每天最多 3 次。行动点或次数耗尽后，结束今天即可恢复。</p></div>
          <div class="help-card"><h4>颜色的价值观</h4><p>红色是燃烧、是成绩。进账用灰色显示，因为那是坏消息。市场上涨也是坏消息。</p></div>
          <div class="help-card"><h4>保底路线</h4><p>高级餐厅每口花掉当前资产的 3.35%，每口 1 AP，每天最多两口。不看新闻也能通关，只是会有点撑。</p></div>
          <div class="help-card"><h4>失败也有收获</h4><p>周目结束按燃烧比例发放永久天赋值。下一局可以升级胃口、精力和人才上限。</p></div>
          <div class="help-card"><h4>人物与地点支线</h4><p>人才卡片里的“聊聊近况”和每个地点的首次打卡都有独立选择。某些选择会改变结局，某些只会让律师更头疼。</p></div>
          <div class="help-card"><h4>声望与曝光</h4><p>声望影响项目、竞选和公众评价；曝光会带来机会，也会放大丑闻。两者都会在办公桌汇报中显示。</p></div>
          <div class="help-card"><h4>负债与余波</h4><p>律师可提供过桥贷，借得越多，每日利息越重。部分事件会在几天后寄来后续，记得回来收信。</p></div>
        </div>
        <div class="modal-actions"><button class="btn btn-primary" data-close-modal>明白了，开始花钱</button></div>
      </div>`);
  }

  function showCredits() {
    openModal(`
      ${modalHeader('关于这个世界')}
      <div class="modal-body">
        <p><strong>《纽约首富》</strong>是一款反向增量叙事游戏。你叫马爱国，你的远房亲戚叫马斯克，他不姓马，但律师团坚持这是远房。</p>
        <p>这是一个完全架空的世界。现实人物名字均已脱敏，政治、暴力、疾病与阴谋论仅作为黑色幽默素材，所有情节均为虚构。</p>
        <p>美术风格：日漫美型角色 × 美式卡通夸张表情 × 粗黑手绘线 × 平涂硬影 × 涂鸦文字。界面语言：复古报纸、账本、译制片翻译腔。</p>
        <div class="modal-actions"><button class="btn btn-primary" data-close-modal>我明白了</button></div>
      </div>`);
  }

  function showMenu() {
    openModal(`
      ${modalHeader('暂停菜单')}
      <div class="modal-body">
        <p>时间已经暂停。您可以喘口气，但遗嘱不会因此变得更容易。</p>
        <div class="modal-actions" style="flex-wrap:wrap">
          <button class="btn btn-paper" data-close-modal>继续游戏</button>
          <button class="btn btn-paper" data-action="save-title">保存并返回标题</button>
          <button class="btn btn-paper" data-action="help">玩法说明</button>
          <button class="btn btn-danger" data-action="confirm-restart">重新开始</button>
        </div>
      </div>`);
  }

  function showMeta() {
    const upgrades = [
      { id: 'appetite', name: '永久胃口', desc: '每级让暴食比例 +0.5%，饱食度上限 +20。', max: 5 },
      { id: 'energy', name: '永久精力', desc: '每级增加 1 点初始精力，并改善每日恢复。', max: 5 },
      { id: 'slots', name: '人才编制', desc: '每级增加 1 个可签约人才上限。', max: 5 },
      { id: 'headstart', name: '初始天赋', desc: '每级让新周目开局随机获得一个高级天赋。', max: 3 }
    ];
    openModal(`
      ${modalHeader('天赋与图鉴')}
      <div class="modal-body">
        <p>您当前拥有 <strong style="color:var(--red)">${meta.points}</strong> 点永久天赋值。完成周目、提高燃烧比例、收集结局，都能获得更多。</p>
        <div class="meta-upgrades">
          ${upgrades.map(u => {
            const lv = meta.upgrades[u.id] || 0;
            const baseCost = { appetite: 3, energy: 3, slots: 4, headstart: 5 }[u.id];
            const cost = baseCost + lv * 2;
            return `<div class="meta-upgrade"><h4>${u.name} · Lv.${lv}/${u.max}</h4><button class="mini-btn" data-meta-buy="${u.id}" ${lv >= u.max ? 'disabled' : ''}>${lv >= u.max ? '已满级' : cost + ' 天赋点'}</button><p>${u.desc}</p></div>`;
          }).join('')}
        </div>
        <h3 style="font-family:var(--serif);margin-top:24px">结局收集 · ${meta.endings.length}/${Object.keys(D.endings).length}</h3>
        <div class="ending-collection">
          ${Object.entries(D.endings).map(([id, e]) => `<div class="ending-chip ${meta.endings.includes(id) ? '' : 'locked'}">${meta.endings.includes(id) ? e.title : '？？？'}</div>`).join('')}
        </div>
        <h3 style="font-family:var(--serif);margin-top:24px">阴谋论图鉴 · ${meta.conspiracies.length}/${D.conspiracies.length}</h3>
        <div class="collection-grid">
          ${D.conspiracies.map(c => `<div class="collection-card ${meta.conspiracies.includes(c.id) ? '' : 'locked'}"><h4>${meta.conspiracies.includes(c.id) ? c.name : '未发现'}</h4><p>${meta.conspiracies.includes(c.id) ? c.claim : '继续读报，世界比您想象的更荒唐。'}</p></div>`).join('')}
        </div>
      </div>`);
  }

  function buyMetaUpgrade(id) {
    const costs = { appetite: 3, energy: 3, slots: 4, headstart: 5 };
    const maxes = { appetite: 5, energy: 5, slots: 5, headstart: 3 };
    const lv = meta.upgrades[id] || 0;
    const cost = costs[id] + lv * 2;
    if (lv >= maxes[id]) return;
    if (meta.points < cost) { toast('天赋点不够。先去花钱，或者至少努力地失败。', 'bad'); return; }
    meta.points -= cost;
    meta.upgrades[id] = lv + 1;
    saveMeta();
    sfx('win');
    showMeta();
    renderTitle();
    toast('永久天赋已升级。下一局，您会花得更有章法。', 'good');
  }

  /* Audio */
  function initAudio() {
    if (audioCtx) {
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return;
    }
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = soundOn ? 0.18 : 0;
      masterGain.connect(audioCtx.destination);
      startAmbience();
      musicTimer = setInterval(playJazzChord, 2400);
    } catch (e) {}
  }

  function tone(freq, duration, type = 'sine', volume = 0.2, when = 0) {
    if (!audioCtx || !masterGain) return;
    const t = audioCtx.currentTime + when;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(volume, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(gain); gain.connect(masterGain);
    osc.start(t); osc.stop(t + duration + 0.03);
  }

  function noise(duration, volume = 0.15, filterFreq = 1200) {
    if (!audioCtx || !masterGain) return;
    const length = Math.floor(audioCtx.sampleRate * duration);
    const buffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass'; filter.frequency.value = filterFreq;
    const gain = audioCtx.createGain(); gain.gain.value = volume;
    src.connect(filter); filter.connect(gain); gain.connect(masterGain);
    src.start();
  }

  function sfx(type) {
    if (!soundOn) return;
    initAudio();
    if (!audioCtx) return;
    if (type === 'click') tone(620, 0.06, 'triangle', 0.12);
    if (type === 'spend') { tone(980, 0.08, 'square', 0.08); tone(1320, 0.12, 'square', 0.06, 0.06); }
    if (type === 'stamp') { noise(0.18, 0.35, 500); tone(90, 0.2, 'sine', 0.3); }
    if (type === 'tear') noise(0.28, 0.18, 2600);
    if (type === 'phone') { tone(760, 0.16, 'sine', 0.16); tone(980, 0.16, 'sine', 0.16, 0.2); }
    if (type === 'win') [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.3, 'triangle', 0.16, i * 0.11));
    if (type === 'lose') [392, 330, 262, 196].forEach((f, i) => tone(f, 0.35, 'sine', 0.14, i * 0.14));
  }

  function startAmbience() {
    if (!audioCtx || !masterGain) return;
    const length = audioCtx.sampleRate * 2;
    const buffer = audioCtx.createBuffer(1, length, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * 0.35;
    rainSource = audioCtx.createBufferSource();
    rainSource.buffer = buffer; rainSource.loop = true;
    const filter = audioCtx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 900;
    const gain = audioCtx.createGain(); gain.gain.value = 0.035;
    rainSource.connect(filter); filter.connect(gain); gain.connect(masterGain);
    rainSource.start();
  }

  function playJazzChord() {
    if (!soundOn || !audioCtx || audioCtx.state !== 'running') return;
    const chords = [[146.83, 220, 261.63, 329.63], [196, 246.94, 293.66, 349.23], [130.81, 196, 246.94, 293.66], [110, 164.81, 220, 277.18]];
    const chord = chords[Math.floor(Date.now() / 2400) % chords.length];
    chord.forEach((f, i) => tone(f, 1.9, 'sine', 0.025, i * 0.03));
    tone(chord[0] / 2, 1.2, 'triangle', 0.035);
  }

  function toggleSound() {
    soundOn = !soundOn;
    if (masterGain) masterGain.gain.value = soundOn ? 0.18 : 0;
    saveSettings();
    syncSettingsUI();
    if (soundOn) { initAudio(); sfx('click'); }
  }

  /* Computer */
  function openComputer(tab = 'news') {
    if (!state) return;
    currentTab = tab;
    maybeRefreshAuction();
    openModal(`
      <div class="modal-head"><h2>马爱国先生的办公电脑</h2><button class="modal-close" data-close-modal aria-label="关闭">×</button></div>
      <div class="computer-tabs">
        <button class="computer-tab ${tab === 'news' ? 'active' : ''}" data-tab="news">报纸与新闻</button>
        <button class="computer-tab ${tab === 'market' ? 'active' : ''}" data-tab="market">市场行情</button>
        <button class="computer-tab ${tab === 'talent' ? 'active' : ''}" data-tab="talent">人才与项目</button>
        <button class="computer-tab ${tab === 'auction' ? 'active' : ''}" data-tab="auction">拍卖会 ${state.auction.active ? '· 进行中' : ''}</button>
        <button class="computer-tab ${tab === 'backtest' ? 'active' : ''}" data-tab="backtest">历史回测</button>
        <button class="computer-tab ${tab === 'collection' ? 'active' : ''}" data-tab="collection">图鉴</button>
      </div>
      <div class="computer-content" id="computer-content"></div>`, 'computer-modal');
    renderComputerTab();
  }

  function renderComputerTab() {
    $$('.computer-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === currentTab));
    const el = $('#computer-content');
    if (!el) return;
    if (currentTab === 'news') renderNews(el);
    if (currentTab === 'market') renderMarket(el);
    if (currentTab === 'talent') renderTalentProjects(el);
    if (currentTab === 'auction') renderAuction(el);
    if (currentTab === 'backtest') renderBacktest(el);
    if (currentTab === 'collection') renderCollection(el);
  }

  function renderNews(el) {
    state.newsRead = true;
    updateHUD();
    const main = state.news[0];
    const secondary = state.news.slice(1);
    const dirText = main.dir > 0 ? '利好' : main.dir < 0 ? '利空' : '噪音';
    el.innerHTML = `
      <div class="computer-status"><span>DAY ${String(state.day).padStart(3, '0')} · 晨报</span><span>所有信息均为公开资料，没有内幕，请您放心。</span></div>
      <article class="newspaper">
        <div class="newspaper-masthead"><h3>曼哈顿纪事报</h3><p>THE MANHATTAN LEDGER · 全世界最刻薄的财经报纸</p></div>
        <div class="news-grid">
          <div class="news-main">
            <span class="news-tag ${main.dir < 0 ? 'bearish' : 'bullish'}">${main.type} · ${dirText} · ${getAsset(main.asset).name}</span>
            <h4>${esc(main.headline)}</h4>
            <p>${esc(main.body)}</p>
            <p style="font-size:11px;color:var(--ink-faint)">编辑按：我们不对准确性负责，但我们对发行量负责。</p>
          </div>
          <aside class="news-side">
            <span class="eyebrow">CONSPIRACY WATCH</span>
            <h4>《他们不想让您知道的事》</h4>
            <p><strong>${esc(state.conspiracyToday.name)}</strong><br>${esc(state.conspiracyToday.claim)}</p>
            <p style="color:var(--red);font-size:10px;margin-top:10px">本专栏默认全是噪音。偶尔成真的概率约为 3%，但没人承认自己错过。</p>
          </aside>
        </div>
        <div class="news-secondary">
          ${secondary.map(n => `<article><span class="news-tag ${n.type === '传闻' ? 'rumor' : ''}">${n.type} · ${getAsset(n.asset).name}</span><h5>${esc(n.headline)}</h5><p>${esc(n.body)}</p></article>`).join('')}
        </div>
        <div class="conspiracy-column"><h4>地狱笑话备用栏</h4><p>${esc(state.conspiracyToday.event)}</p></div>
      </article>`;
    saveGame();
  }

  function renderMarket(el) {
    const rows = D.assets.map(a => {
      const price = state.prices[a.id];
      const prev = state.prevPrices[a.id] || price;
      const change = (price / prev - 1) * 100;
      const qty = state.holdings[a.id] || 0;
      const value = qty * price;
      const lockText = isAssetLocked(a.id) ? ` · 锁至第 ${state.assetLocks[a.id]} 天` : '';
      return `<div class="market-row">
        <div class="market-name"><strong>${a.name}</strong><span>${a.ticker} · ${a.type}${a.lock ? ' · 锁仓 ' + a.lock + ' 天' : ''}${lockText}</span></div>
        <div class="market-price">${money(price, true)}</div>
        <div class="market-change ${change > 0.05 ? 'up' : change < -0.05 ? 'down' : ''}">${change > 0 ? '↑' : change < 0 ? '↓' : '—'} ${pct(Math.abs(change), 2)}</div>
        <div class="market-holding">持仓 ${qty}<strong>${money(value)}</strong></div>
        <div class="trade-buttons"><button class="trade-btn buy" data-trade="buy" data-asset="${a.id}">买入 · 1AP</button><button class="trade-btn" data-trade="sell" data-asset="${a.id}" ${qty <= 0 || isAssetLocked(a.id) ? 'disabled' : ''}>卖出 · 1AP</button></div>
        ${activeTrade && activeTrade.asset === a.id ? (() => {
          const quote = tradeQuote(a.id, activeTrade.side, activeTrade.ratio);
          return `<div class="trade-panel">
            <span style="font-size:11px;color:var(--ink-soft)">${activeTrade.side === 'buy' ? '买入金额' : '卖出比例'}：</span>
            ${(activeTrade.side === 'buy' ? [0.1, 0.25, 0.5, 1] : [0.25, 0.5, 1]).map(r => `<button class="amount-chip" data-amount="${r}">${r === 1 ? (activeTrade.side === 'buy' ? '全部现金' : '全部卖出') : r * 100 + '%'}</button>`).join('')}
            <div class="trade-quote"><strong>${quote.qty} 份</strong><span>${activeTrade.side === 'buy' ? '含手续费支出' : '扣除手续费到账'} ${money(quote.total)} · 手续费 ${money(quote.fee)}</span></div>
            <button class="mini-btn" data-trade-confirm ${quote.qty <= 0 ? 'disabled' : ''}>确认${activeTrade.side === 'buy' ? '买入' : '卖出'}</button>
            <button class="mini-btn" data-trade-cancel>取消</button>
          </div>`;
        })() : ''}
      </div>`;
    }).join('');
    el.innerHTML = `
      <div class="computer-status"><span>市场行情 · 红色上涨对您是坏消息</span><span>手续费 ${pct(feeRate() * 100, 2)}</span></div>
      <div class="market-summary">
        <div><span>可用现金</span><strong>${money(state.cash)}</strong></div>
        <div><span>持仓市值</span><strong>${money(holdingsValue())}</strong></div>
        <div><span>账户总资产</span><strong style="color:var(--red)">${money(balance())}</strong></div>
      </div>
      <div class="market-list">${rows}</div>
      <div class="market-note">逆着晨报操作，有 70% 概率触发“新闻回响”：新闻唱衰您买入，结果一买就涨；新闻看好您卖出，结果一卖就跌。晚间播报会用一件完全无关的事解释。${state.echoBoost ? ' 今日敲钟加成：回响概率 +20%。' : ''}</div>`;
  }

  function tradeQuote(assetId, side, ratio = 1) {
    const price = state.prices[assetId];
    const rate = feeRate();
    if (side === 'buy') {
      const budget = Math.max(0, state.cash * ratio);
      const qty = Math.floor(budget / (price * (1 + rate)));
      const gross = qty * price;
      return { qty, gross, fee: gross * rate, total: gross * (1 + rate) };
    }
    const qty = Math.floor((state.holdings[assetId] || 0) * ratio);
    const gross = qty * price;
    return { qty, gross, fee: gross * rate, total: gross * (1 - rate) };
  }

  function trade(assetId, side, ratio) {
    const a = getAsset(assetId);
    if (!canUseAction(1, 'trade', 3)) return;
    const quote = tradeQuote(assetId, side, ratio);
    if (quote.qty <= 0) { toast('现金或持仓不足，至少需要买到一份。', 'bad'); return; }
    if (side === 'buy') {
      state.cash -= quote.total;
      state.holdings[assetId] += quote.qty;
      if (a.lock) state.assetLocks[assetId] = Math.max(state.assetLocks[assetId] || 0, state.day + a.lock);
      recordExpense(quote.fee, `买入 ${a.name} 手续费`);
      state.stats.trades++;
      toast(`买入 ${a.name} ${quote.qty} 份，含手续费 ${money(quote.total)}。`);
    } else {
      if (isAssetLocked(assetId)) { toast('这笔房产还在锁仓期。合同比感情更牢固。', 'bad'); return; }
      state.holdings[assetId] -= quote.qty;
      state.cash += quote.total;
      recordExpense(quote.fee, `卖出 ${a.name} 手续费`);
      state.stats.trades++;
      toast(`卖出 ${a.name} ${quote.qty} 份，到账 ${money(quote.total)}。`);
    }
    useAction(1, 'trade');
    const main = state.news.find(n => n.asset === assetId) || state.news[0];
    if ((side === 'buy' && main.dir === -1) || (side === 'sell' && main.dir === 1)) {
      state.echoCandidate = { assetId, side, day: state.day };
      state.stats.echoAttempts++;
      toast('您逆着新闻下注了。市场可能会奖励这种赌性。', 'good');
    }
    activeTrade = null;
    sfx('spend');
    addLog(`${side === 'buy' ? '买入' : '卖出'} ${a.name}`);
    renderComputerTab();
    updateHUD();
    saveGame();
  }

  function projectDecision(projectId) {
    const p = getProject(projectId);
    const totalCost = p.cost + p.daily * p.duration;
    const expectedNet = p.profit * p.ret * p.cost - totalCost;
    return { totalCost, expectedNet };
  }

  function renderTalentProjects(el) {
    const roster = talentIds().map(id => {
      const t = getTalent(id);
      const data = state.talents[id];
      const project = data.assigned ? getProject(data.assigned) : null;
      return `<div class="talent-card-small">
        <div class="talent-top"><div class="mini-avatar" style="background:${t.color}">${t.portrait ? `<img src="${t.portrait}" alt="${t.name}">` : esc(t.name.slice(0, 1))}</div><div><h4>${t.name}</h4><span class="talent-tag">${t.tag} · 日薪 ${money(t.salary)}</span></div></div>
        <div class="talent-meta"><span>能力 ${'★'.repeat(t.ability)}</span><span>忠诚 ${Math.round(data.loyalty)}</span></div>
        <div class="loyalty-track"><div class="loyalty-fill" style="width:${data.loyalty}%;background:${data.loyalty < 30 ? 'var(--red)' : 'var(--green)'}"></div></div>
        <div class="talent-meta"><span>${project ? '正在负责：' + project.name : '待命中'}</span><span>签约金 ${money(t.sign)}</span></div>
        <div class="talent-card-actions">
          <button class="mini-btn" data-talent-scene="${id}">${state.talentScenesDone[id] ? '支线已完成' : '聊聊近况 · 1AP'}</button>
          <button class="mini-btn" data-gift="${id}">送礼 +15 忠诚 · 1AP</button>
          <button class="mini-btn" data-assign="${id}">委派项目</button>
        </div>
        <select class="mini-btn" data-assign="${id}" aria-label="委派${esc(t.name)}到项目">
          <option value="">当前：${project ? esc(project.name) : '待命中'}</option>
          ${D.projects.map(p => `<option value="${p.id}" ${data.assigned === p.id ? 'selected' : ''}>${p.name}</option>`).join('')}
        </select>
      </div>`;
    }).join('');
    const active = state.projects.map(ap => {
      const p = getProject(ap.projectId);
      const progress = (1 - ap.daysLeft / ap.totalDays) * 100;
      return `<div class="project-card active-project"><h4>${p.name} · 进行中</h4><p>${p.desc}</p><div class="project-stats"><span>剩余 <strong>${ap.daysLeft}</strong> 天</span><span>已投入 <strong>${money(ap.invested)}</strong></span><span>回本概率 <strong>${pct(ap.profitChance * 100, 0)}</strong></span></div><div class="project-progress"><div style="width:${progress}%"></div></div><button class="mini-btn" data-recall="${ap.projectId}">中止项目（不退款）</button></div>`;
    }).join('');
    el.innerHTML = `
      <div class="section-title-row"><h3>人才办公室 · ${talentCount()}/${maxSlots()}</h3><button class="btn ${talentCount() >= maxSlots() ? 'btn-paper' : 'btn-primary'}" data-recruit ${talentCount() >= maxSlots() ? 'disabled' : ''}>招聘启事 · 1AP · ${money(100000 * (1 - 0.2 * runTalentLevel('recruit')))}</button></div>
      <div class="talent-roster">${roster || '<div class="empty-roster">还没有人才。您也可以自己花钱，虽然效率低一点，但至少不会顶嘴。</div>'}</div>
      <div class="section-title-row"><h3>项目委派</h3><span>同时进行 ${state.projects.length}/${maxActiveProjects()} · 每日最多启动 2 个</span></div>
      ${active ? `<div class="project-grid" style="margin-bottom:18px">${active}</div>` : ''}
      <div class="project-grid">
        ${D.projects.map(p => { const decision = projectDecision(p.id); return `<div class="project-card"><h4>${p.name}</h4><p>${p.desc}</p><div class="project-stats"><span>启动 <strong>${money(p.cost)}</strong></span><span>总成本 <strong>${money(decision.totalCost)}</strong></span><span>周期 <strong>${p.duration}天</strong></span><span>回报 <strong>${p.ret}×</strong></span><span>基础成功率 <strong>${pct(p.profit * 100, 0)}</strong></span><span>期望净收益 <strong style="color:${decision.expectedNet >= 0 ? 'var(--green)' : 'var(--red)'}">${money(decision.expectedNet)}</strong></span></div><button class="mini-btn" data-project="${p.id}" ${state.projects.length >= maxActiveProjects() ? 'disabled' : ''}>签下项目 · 2AP</button></div>`; }).join('')}
      </div>`;
  }

  function recruitTalent() {
    if (talentCount() >= maxSlots()) { toast('人才编制已满。请先升级永久天赋，或者解雇一个太能干的人。', 'bad'); return; }
    if (!canUseAction(1, 'recruit', 1)) return;
    const owned = new Set(talentIds());
    const pool = D.talents.filter(t => !owned.has(t.id));
    const recruitCost = 100000 * (1 - 0.2 * runTalentLevel('recruit'));
    if (!pool.length) {
      if (!trySpend(recruitCost, '人才招聘启事')) return;
      useAction(1, 'recruit');
      income(300000, '重复人才转化人脉');
      toast('抽到了重复人才，折算 30 万人脉。至少不是空气。');
      renderComputerTab();
      return;
    }
    const t = pick(pool);
    if (!canAfford(recruitCost + t.sign)) { toast('余额不足，付不起招聘启事和签约金。', 'bad'); return; }
    if (!trySpend(recruitCost, '人才招聘启事') || !trySpend(t.sign, t.name + '签约金')) return;
    useAction(1, 'recruit');
    state.talents[t.id] = { loyalty: 65, assigned: null, lastGiftDay: 0 };
    addMessage('talents', `${t.name} 已加入团队。入职第一天，他说：“${t.quote}”`);
    addLog(`招募人才 · ${t.name}`);
    sfx('win');
    openModal(`
      ${modalHeader('招聘结果 · 请不要以貌取人')}
      <div class="modal-body" style="text-align:center">
        <div class="mini-avatar" style="width:96px;height:96px;font-size:40px;margin:0 auto 16px;background:${t.color}">${t.portrait ? `<img src="${t.portrait}" alt="${t.name}">` : esc(t.name.slice(0, 1))}</div>
        <h3 style="font-family:var(--serif);font-size:26px;margin:0">${t.name}</h3>
        <p style="color:var(--red)">${t.tag} · 日薪 ${money(t.salary)}</p>
        <p>“${t.quote}”</p>
        <p style="font-size:11px">${t.story}</p>
        <div class="modal-actions" style="justify-content:center"><button class="btn btn-primary" data-close-modal>欢迎加入败家团队</button></div>
      </div>`);
    renderComputerTab();
    renderReport();
    saveGame();
  }

  function giftTalent(id) {
    const t = getTalent(id);
    if (!state.talents[id]) return;
    if (state.talents[id].loyalty >= 100) { toast(t.name + '已经忠诚度满格。再送就要送礼送到破产了。'); return; }
    if (!canUseAction(1, 'gift:' + id, 1)) return;
    if (!trySpend(500000, '赠送' + t.name + '礼物')) return;
    useAction(1, 'gift:' + id);
    state.talents[id].loyalty = clamp(state.talents[id].loyalty + 15, 0, 100);
    state.talents[id].lastGiftDay = state.day;
    toast(t.name + '的忠诚度 +15。感情也是可以明码标价的。', 'good');
    renderComputerTab();
    renderReport();
  }

  function showTalentScene(id) {
    const scene = D.talentScenes[id];
    const talent = getTalent(id);
    if (!scene || !state.talents[id]) return;
    if (state.talentScenesDone[id]) {
      openModal(`${modalHeader(talent.name + ' · 近况')}<div class="modal-body"><p>${esc(scene.choices.find(c => c.id === state.talentScenesDone[id]).result)}</p><div class="modal-actions"><button class="btn btn-primary" data-close-modal>知道了</button></div></div>`);
      return;
    }
    if (!canUseAction(1, 'talent-scene:' + id, 1)) return;
    showEvent({
      kicker: 'OFFICE SIDE STORY · ' + talent.tag,
      title: scene.title,
      text: scene.text,
      art: talent.name,
      choices: scene.choices.map(c => ({ label: c.label, effect: () => resolveTalentScene(id, c.id) }))
    });
  }

  function resolveTalentScene(id, choiceId) {
    const data = state.talents[id];
    const scene = D.talentScenes[id];
    const choice = scene && scene.choices.find(c => c.id === choiceId);
    if (!data || !choice || state.talentScenesDone[id]) return;
    if (!canUseAction(1, 'talent-scene:' + id, 1)) return;
    const spend = (amount) => amount > 0 ? trySpend(amount, scene.title) : true;
    const loyalty = (amount) => { data.loyalty = clamp(data.loyalty + amount, 0, 100); };
    let result = choice.result;
    if (id === 'winthrop' && choiceId === 'audit') { if (!spend(1000000)) return; loyalty(10); state.storyFlags.catTrust = true; }
    else if (id === 'winthrop') { if (!spend(3000000)) return; loyalty(15); state.exposure += 5; }
    else if (id === 'bobby' && choiceId === 'fund') {
      if (!spend(2000000)) return;
      if (chance(0.5)) { income(6000000, '大鲍比烧烤分红'); result += ' 烧烤店真的盈利了，进账 600 万。'; }
      else { income(2000000, '大鲍比烧烤保本'); result += ' 烧烤店勉强回本，进账 200 万。'; }
    } else if (id === 'bobby') { if (!spend(200000)) return; state.talents.bobby.loyalty = clamp(state.talents.bobby.loyalty + 15, 0, 100); talentIds().filter(t => t !== 'bobby').forEach(t => { state.talents[t].loyalty = clamp(state.talents[t].loyalty + 5, 0, 100); }); state.reputation += 3; }
    else if (id === 'raj' && choiceId === 'sponsor') { if (!spend(2000000)) return; loyalty(15); state.storyFlags.projectEfficiency = 0.1; }
    else if (id === 'raj') { state.energy = Math.max(0, state.energy - 2); loyalty(15); }
    else if (id === 'vikram' && choiceId === 'fund') { if (!spend(5000000)) return; state.exposure += 20; state.reputation += 5; state.storyFlags.projectCost = 0.1; }
    else if (id === 'vikram') { loyalty(-8); state.ap = Math.min(maxAP(), state.ap + 1); }
    else if (id === 'willie' && choiceId === 'match') { if (!spend(3000000)) return; state.reputation += 10; state.storyFlags.catTrust = true; }
    else if (id === 'willie') { loyalty(5); state.storyFlags.catAdvisor = true; }
    else if (id === 'dzone' && choiceId === 'chain') { if (!spend(2000000)) return; state.exposure += 15; talentIds().forEach(t => { state.talents[t].loyalty = clamp(state.talents[t].loyalty + 5, 0, 100); }); }
    else if (id === 'dzone') {
      if (!spend(5000000)) return;
      if (chance(0.5)) { income(12000000, 'D-区专辑版税'); result += ' 专辑爆红，版税进账 1200 万。'; }
      else { income(2000000, 'D-区专辑版税'); result += ' 专辑反响平平，版税进账 200 万。'; }
    } else if (id === 'wolf' && choiceId === 'casino') { if (!spend(4000000)) return; if (chance(0.45)) { income(12000000, '祖先愿景分红'); result += ' 赌场居然盈利了，进账 1200 万。'; } else loyalty(5); }
    else if (id === 'wolf') { if (!spend(500000)) return; state.energy = clamp(state.energy + 3, 0, 10); loyalty(12); }
    else if (id === 'carlos' && choiceId === 'family') { if (!spend(1000000)) return; state.reputation += 5; talentIds().forEach(t => { state.talents[t].loyalty = clamp(state.talents[t].loyalty + 5, 0, 100); }); state.storyFlags.familyEmpire = true; }
    else if (id === 'carlos') loyalty(8);
    else if (id === 'linda' && choiceId === 'heli') { if (!spend(8000000)) return; state.exposure += 20; state.reputation -= 4; loyalty(10); }
    else if (id === 'linda') { if (!spend(2000000)) return; state.reputation += 12; }
    else if (id === 'ivan' && choiceId === 'team') { if (!spend(10000000)) return; state.exposure += 15; state.storyFlags.expensiveTaste = true; }
    else if (id === 'ivan') { if (!spend(4000000)) return; state.marketBoosts.push({ asset: 'ART', amount: 0.08 }); }
    else if (id === 'chad' && choiceId === 'model') { if (!spend(1000000)) return; const a = pick(D.assets); state.researchTip = { asset: a.id, dir: chance(0.6) ? 1 : -1, hit: chance(0.6), day: state.day }; }
    else if (id === 'chad') { if (!spend(2000000)) return; state.reputation += 4; }
    else if (id === 'guru' && choiceId === 'enlighten') { if (!spend(1000000)) return; state.reputation += 15; state.storyFlags.enlightened = true; achieve('enlightened', '电子开悟'); }
    else if (id === 'guru') { income(2000000, '能量发票退票'); state.reputation += 3; loyalty(-10); }
    useAction(1, 'talent-scene:' + id);
    state.talentScenesDone[id] = choiceId;
    addMessage('talents', result);
    addLog(`${getTalent(id).name}支线 · ${scene.title}`);
    achieve('first_office_story', '办公室故事');
    toast(result, 'good');
    renderComputerTab();
    renderReport();
    updateHUD();
    saveGame();
  }

  function assignTalent(id, projectId) {
    if (!state.talents[id]) return;
    const previous = state.talents[id].assigned;
    if (previous === (projectId || null)) return;
    const target = projectId ? state.projects.find(p => p.projectId === projectId) : null;
    if (projectId && !getProject(projectId)) return;
    if (projectId && !target) {
      if (state.projects.length >= maxActiveProjects()) { toast(`同时最多进行 ${maxActiveProjects()} 个项目。先结束一个，再制造下一个麻烦。`, 'bad'); return; }
      if (!canUseAction(2, 'project-start', 2)) return;
      const p = getProject(projectId);
      if (!trySpend(p.cost, '启动项目 · ' + p.name)) return;
      useAction(2, 'project-start');
      const ap = { projectId, daysLeft: p.duration, totalDays: p.duration, invested: p.cost, profitChance: p.profit, outcomeRoll: Math.random(), assigned: [id] };
      state.projects.push(ap);
      recalculateProject(ap);
    } else if (target) {
      if (!canUseAction(1, 'assign', 2)) return;
      useAction(1, 'assign');
      target.assigned.push(id);
      recalculateProject(target);
    }
    if (previous) {
      const oldProject = state.projects.find(p => p.projectId === previous);
      if (oldProject) {
        oldProject.assigned = oldProject.assigned.filter(t => t !== id);
        recalculateProject(oldProject);
      }
    }
    state.talents[id].assigned = projectId || null;
    toast(projectId ? getTalent(id).name + '已委派至' + getProject(projectId).name + '。' : getTalent(id).name + '已回到待命状态。');
    renderComputerTab();
    updateHUD();
    saveGame();
  }

  function recalculateProject(ap) {
    const p = getProject(ap.projectId);
    const assigned = ap.assigned.map(id => getTalent(id)).filter(Boolean);
    const ability = assigned.length ? assigned.reduce((sum, t) => sum + t.ability, 0) / assigned.length : 2;
    ap.profitChance = clamp(p.profit + (ability - 3) * 0.05 + Math.max(-0.05, Math.min(0.05, state.reputation / 1000)) + (state.storyFlags.expensiveTaste ? 0.03 : 0), 0.1, 0.9);
  }

  function startProject(projectId) {
    const p = getProject(projectId);
    if (state.projects.some(x => x.projectId === projectId)) { toast('这个项目已经在运行了。请不要重复制造麻烦。', 'bad'); return; }
    if (state.projects.length >= maxActiveProjects()) { toast(`同时最多进行 ${maxActiveProjects()} 个项目。先结束一个，再制造下一个麻烦。`, 'bad'); return; }
    if (!canUseAction(2, 'project-start', 2)) return;
    if (!trySpend(p.cost, '启动项目 · ' + p.name)) return;
    useAction(2, 'project-start');
    const ability = talentCount() ? talentIds().reduce((s, id) => s + getTalent(id).ability, 0) / talentCount() : 2;
    state.projects.push({ projectId, daysLeft: p.duration, totalDays: p.duration, invested: p.cost, profitChance: p.profit, outcomeRoll: Math.random(), assigned: [] });
    recalculateProject(state.projects[state.projects.length - 1]);
    toast('项目已启动。它可能会成为摇钱树，请做好心理准备。');
    renderComputerTab();
    updateHUD();
    saveGame();
  }

  function recallProject(projectId) {
    state.projects = state.projects.filter(p => p.projectId !== projectId);
    talentIds().forEach(id => { if (state.talents[id].assigned === projectId) state.talents[id].assigned = null; });
    toast('项目已中止。沉没成本也是成本，这很遗憾。');
    renderComputerTab();
    updateHUD();
    saveGame();
  }

  function renderAuction(el) {
    maybeRefreshAuction();
    if (!state.auction.active) {
      el.innerHTML = `<div class="computer-status"><span>苏富比·曼哈顿 · 下一场 ${state.auction.nextDay} 天</span><span>拍卖会每五天一次</span></div><div class="empty-roster" style="padding:60px 20px"><h3 style="font-family:var(--serif);font-size:24px;margin:0 0 8px">今天没有拍卖</h3><p>拍卖会每五天开一次。您可以先回家练习如何假装不在意价格。</p></div>`;
      return;
    }
    el.innerHTML = `<div class="computer-status"><span>本场拍卖 · 落槌之后三天估值</span><span>剩余 ${state.auction.items.length} 件</span></div><div class="project-grid">${state.auction.items.map((item, i) => `<div class="project-card"><span class="eyebrow">LOT ${String(i + 1).padStart(2, '0')}</span><h4 style="margin-top:6px">${item.name}</h4><p>${item.desc}</p><div class="project-stats"><span>一口价 <strong>${money(item.base * 1.2)}</strong></span><span>估值区间 <strong>${item.mult[0]}× ~ ${item.mult[1]}×</strong></span></div><button class="mini-btn" data-auction-buy="${i}">举牌 · ${money(item.base * 1.2)} · 1AP</button></div>`).join('')}</div>`;
  }

  function maybeRefreshAuction() {
    if (!state) return;
    if (state.auction.active) {
      if (state.day < state.auction.nextDay) return;
      state.auction = { active: false, items: [], nextDay: state.day + 5 };
      addMessage('lawyer', '上一场拍卖的临时展柜已撤走。没卖掉的拍品被贴上“勿动”，暂时没人知道它们归谁。');
      addLog('拍卖会散场 · 未成交拍品退库');
      return;
    }
    if (state.day < state.auction.nextDay) return;
    const items = [];
    const pool = [...D.auctionItems];
    for (let i = 0; i < 3; i++) items.push(clone(pool.splice(randInt(0, pool.length - 1), 1)[0]));
    state.auction = { active: true, items, nextDay: state.day + 5 };
    addLog('苏富比拍卖会开幕。三件拍品，个个来历可疑。');
  }

  function buyAuction(index) {
    const item = state.auction.items[index];
    if (!item) return;
    if (!canUseAction(1, 'auction', 1)) return;
    const cost = item.base * 1.2;
    if (!trySpend(cost, '拍卖 · ' + item.name)) return;
    useAction(1, 'auction');
    state.auctionOwned.push({ name: item.name, cost, dueDay: state.day + 3, mult: rand(item.mult[0], item.mult[1]), appraisal: item.appraisal, aftermath: item.aftermath });
    state.auction.items.splice(index, 1);
    if (!state.auction.items.length) state.auction.active = false;
    sfx('stamp');
    toast(`落槌！${item.name}归您了。${item.appraisal}`, 'good');
    addMessage('lawyer', `拍卖行补充鉴定：${item.appraisal}`);
    renderAuction($('#computer-content'));
    saveGame();
  }

  function backtestStats() {
    const samples = state.history.length;
    const newsHits = state.history.filter(h => h.newsHit).length;
    return {
      samples,
      newsAcc: samples ? newsHits / samples * 100 : null,
      echoAcc: state.stats.echoAttempts ? state.stats.echoWins / state.stats.echoAttempts * 100 : null,
      conspiracyAcc: state.stats.conspiracyDays ? state.stats.conspiracyHits / state.stats.conspiracyDays * 100 : null
    };
  }

  function renderBacktest(el) {
    const stats = backtestStats();
    const metric = (value, digits = 0) => value === null ? '暂无样本' : pct(value, digits);
    const width = value => value === null ? 0 : clamp(value, 0, 100);
    el.innerHTML = `
      <div class="computer-status"><span>历史回测工具 · 合法公开信息</span><span>已记录 ${stats.samples} 个交易日</span></div>
      <div class="backtest-grid">
        <div class="backtest-card"><h4>普通新闻有效性</h4><div class="accuracy-label"><span>收盘方向应验</span><strong>${metric(stats.newsAcc)}</strong></div><div class="accuracy-bar"><div style="width:${width(stats.newsAcc)}%"></div></div><p>只统计本局真实收盘记录。新闻、随机波动和您的操作混在一起，别急着找规律。</p></div>
        <div class="backtest-card"><h4>逆向新闻回响</h4><div class="accuracy-label"><span>触发后顺势</span><strong>${metric(stats.echoAcc)}</strong></div><div class="accuracy-bar"><div style="width:${width(stats.echoAcc)}%"></div></div><p>样本来自您实际逆市操作的 ${state.stats.echoAttempts} 次记录，不再把普通交易当作回响尝试。</p></div>
        <div class="backtest-card"><h4>阴谋论成真率</h4><div class="accuracy-label"><span>实际异动 / 天数</span><strong>${metric(stats.conspiracyAcc)}</strong></div><div class="accuracy-bar bad"><div style="width:${width(stats.conspiracyAcc)}%"></div></div><p>本局已记录 ${state.stats.conspiracyHits} 次阴谋论异动，共观察 ${state.stats.conspiracyDays} 天。偶尔准一次，不代表它值得信任。</p></div>
        <div class="backtest-card"><h4>您的燃烧表现</h4><div class="accuracy-label"><span>当前进度</span><strong>${pct(burnProgress())}</strong></div><div class="accuracy-bar bad"><div style="width:${burnProgress()}%"></div></div><p>已燃烧 ${money(state.totalSpent)}，已进账 ${money(state.totalIncome)}。进账是坏消息，请克制。</p></div>
      </div>`;
  }

  function renderCollection(el) {
    el.innerHTML = `
      <div class="section-title-row"><h3>阴谋论图鉴 · ${state.conspiraciesSeen.length}/${D.conspiracies.length}</h3><span>越严肃，越好笑</span></div>
      <div class="collection-grid">${D.conspiracies.map(c => {
        const seen = state.conspiraciesSeen.includes(c.id);
        return `<div class="collection-card ${seen ? '' : 'locked'}"><h4>${seen ? c.name : '未发现'}</h4><p>${seen ? c.claim : '继续读报，世界比您想象的更荒唐。'}</p>${seen ? `<p class="collection-event">${c.event}</p>` : ''}</div>`;
      }).join('')}</div>`;
  }

  /* Phone */
  function openPhone(contact = 'lawyer') {
    if (!state) return;
    currentContact = contact;
    const contacts = [
      { id: 'lawyer', name: '律师', sub: '遗嘱执行人' },
      { id: 'chad', name: '查德', sub: '华尔街分析师' },
      { id: 'merc', name: '加密邮件', sub: '非洲大项目' },
      { id: 'game', name: '指尖帝国', sub: '即将关服' },
      { id: 'campaign', name: '竞选顾问', sub: '白宫之路' },
      { id: 'talents', name: '人才服务部', sub: '办公室消息' }
    ];
    openModal(`
      ${modalHeader('手机 · 信息来找您')}
      <div class="modal-body"><div class="phone-layout">
        <div class="contact-list">${contacts.map(c => `<button class="contact ${c.id === contact ? 'active' : ''}" data-contact="${c.id}"><span class="contact-avatar">${c.name.slice(0, 1)}</span><span><strong>${c.name}</strong><span>${c.sub}</span></span></button>`).join('')}</div>
        <div class="thread" id="phone-thread"></div>
      </div></div>`, 'phone-modal');
    renderThread();
    state.unread = 0;
    updateHUD();
    saveGame();
  }

  function syncPhoneActions() {
    if (!state.phoneActions || state.phoneActions.day !== state.day) {
      state.phoneActions = { day: state.day, used: {} };
    }
    return state.phoneActions.used;
  }

  function phoneActionKey(action, btn) {
    const value = btn && (btn.dataset.tier ?? btn.dataset.amount);
    return value === undefined ? action : action + ':' + value;
  }

  function phoneActionCost(action) {
    const costs = {
      loan: 1, repay: 1, research: 1, merc: 2, 'merc-more': 1,
      'game-topup': 1, 'campaign-start': 2, 'campaign-donate': 1,
      'campaign-ads': 2, 'campaign-rally': 1, 'campaign-media': 1
    };
    return costs[action] || 0;
  }

  function phoneButton(action, label, data = {}) {
    const entries = Object.entries(data);
    const attrs = entries.map(([key, value]) => `data-${key}="${esc(value)}"`).join(' ');
    const key = entries.length ? action + ':' + entries[0][1] : action;
    const used = !!syncPhoneActions()[key];
    const cost = phoneActionCost(action);
    return `<button class="mini-btn" data-phone-action="${action}" ${attrs} ${used ? 'disabled' : ''}>${esc(label)}${cost ? ` · ${cost}AP` : ''}${used ? ' · 今日已回复' : ''}</button>`;
  }

  function renderThread() {
    const thread = $('#phone-thread');
    if (!thread) return;
    const names = { lawyer: '律师', chad: '查德', merc: '加密邮件', game: '指尖帝国', campaign: '竞选顾问', talents: '人才服务部' };
    const messages = state.messages[currentContact] || [];
    let actions = '';
    if (currentContact === 'lawyer') {
      actions = phoneButton('ask-rules', '询问两条规则') + phoneButton('ask-status', '询问遗产进度') + phoneButton('loan', '申请过桥贷 · 2000 万') + (state.debt > 0 ? phoneButton('repay', '偿还过桥贷') : '');
    } else if (currentContact === 'chad') {
      actions = phoneButton('research', `购买公开研报 · ${money(500000)}`) + phoneButton('chad-smalltalk', '聊聊市场');
    } else if (currentContact === 'merc') {
      if (!state.merc.active) {
        actions = phoneButton('merc', `试探报价 · ${money(10000000)}`, { tier: 0 }) + phoneButton('merc', `武装团建 · ${money(50000000)}`, { tier: 1 }) + phoneButton('merc', `王国套餐 · ${money(200000000)}`, { tier: 2 });
      } else {
        actions = phoneButton('merc-status', '查询进度') + phoneButton('merc-more', `追加军费 · ${money(state.merc.daily * 5)}`);
      }
    } else if (currentContact === 'game') {
      if (!state.gameStory.saved) {
        actions = phoneButton('game-topup', '充值 50 万', { amount: 500000 }) + phoneButton('game-topup', '充值 500 万', { amount: 5000000 }) + phoneButton('game-topup', '充值 5000 万', { amount: 50000000 });
      } else {
        actions = phoneButton('game-status', '查看账号估值');
      }
    } else if (currentContact === 'campaign') {
      if (!state.campaign.active) {
        actions = phoneButton('campaign-start', `参选 · ${money(10000000)}`);
      } else {
        actions = phoneButton('campaign-donate', `政治献金 · ${money(1000000)}`) + phoneButton('campaign-ads', `竞选广告 · ${money(5000000)}`) + phoneButton('campaign-rally', `造势活动 · ${money(2000000)}`) + phoneButton('campaign-media', `买媒体关系 · ${money(3000000)}`);
      }
    } else {
      actions = phoneButton('talent-info', '查看人才状态');
    }
    thread.innerHTML = `
      <div class="thread-head"><h3>${names[currentContact]}</h3><p>${currentContact === 'merc' ? '加密等级：非常不保密' : '通讯良好 · 翻译腔信号稳定'} · 每个选项每天可回复一次</p></div>
      <div class="thread-scroll" id="phone-messages" role="log" aria-live="polite">
        ${messages.map(m => `<div class="message ${m.from === 'player' ? 'from-player' : 'from-them'}" aria-label="${m.from === 'player' ? '您' : names[currentContact]}"><span class="message-author">${m.from === 'player' ? '您' : names[currentContact]}</span>${esc(m.text)}</div>`).join('')}
        ${currentContact === 'campaign' && state.campaign.active ? `<div class="message system">当前民调 ${pct(state.campaign.poll)} · 对手 ${pct(state.campaign.opponent)} · 大选日 第 ${state.campaign.electionDay} 天</div>` : ''}
        ${currentContact === 'merc' && state.merc.active ? `<div class="message system">政变进度 ${pct(state.merc.progress, 0)} · 每日军费 ${money(state.merc.daily)}</div>` : ''}
        ${currentContact === 'game' ? `<div class="message system">累计氪金 ${money(state.gameStory.spent)} · 救活阈值 ${money(10000000)}</div>` : ''}
      </div>
      <div class="thread-actions">${actions}</div>`;
    const scroller = $('#phone-messages');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }

  function phoneAction(action, btn) {
    const used = syncPhoneActions();
    const key = phoneActionKey(action, btn);
    if (used[key]) {
      toast('这条消息今天已经回复过了。明天再来，律师不会替您加班。');
      return;
    }
    const cost = phoneActionCost(action);
    const actionKey = action === 'game-topup' ? 'game-topup' : action.startsWith('campaign-') && action !== 'campaign-start' ? 'campaign-action' : key;
    const actionLimit = action === 'game-topup' || actionKey === 'campaign-action' ? 2 : 1;
    if (cost && !canUseAction(cost, actionKey, actionLimit)) return;
    let completed = false;
    if (action === 'ask-rules') {
      const targetState = state;
      addMessage('lawyer', '遗嘱的两条规则到底是什么？', 'player');
      addMessage('lawyer', '只有两条，先生。不能刻意浪费，不能离开曼哈顿。请客、买没用的画、给游戏氪金都算有意义；点钞票、往海里扔，不行。');
      setTimeout(() => {
        if (state !== targetState || state.ended) return;
        addMessage('lawyer', '回答正确。您比我想象的更适合继承这笔钱，虽然这不是什么好话。');
        if ($('#phone-thread') && currentContact === 'lawyer') renderThread();
        saveGame();
      }, 450);
      completed = true;
    } else if (action === 'ask-status') {
      addMessage('lawyer', '遗产进度怎么样了？', 'player');
      addMessage('lawyer', `目前是第 ${state.day} 天，剩余 ${remainingDays()} 天。您的燃烧进度 ${pct(burnProgress())}。${burnProgress() < 30 ? '请允许我建议您加快速度。' : '继续保持，别突然发财。'}`);
      completed = true;
    } else if (action === 'loan') {
      income(20000000, '遗嘱执行人过桥贷');
      state.debt += 22000000;
      state.exposure += 3;
      addMessage('lawyer', '先给我一笔过桥贷，2000 万。', 'player');
      addMessage('lawyer', '过桥贷到账 2000 万，本金与手续费合计 2200 万。您可以把它花掉，但别忘了，借来的钱也是坏消息。');
      toast('过桥贷到账。负债 +2200 万，律师建议您别高兴得太早。', 'good');
      completed = true;
    } else if (action === 'repay') {
      const amount = Math.min(state.debt, Math.max(0, state.cash));
      if (amount <= 0) { toast('没有可偿还的现金。先处理一些资产。', 'bad'); return; }
      if (!pay(amount, '偿还过桥贷')) return;
      state.debt = Math.max(0, state.debt - amount);
      addMessage('lawyer', `先偿还 ${money(amount)}。`, 'player');
      addMessage('lawyer', `已偿还 ${money(amount)}。剩余负债 ${money(state.debt)}。您做了今天最不像败家的事。`);
      toast(`偿还 ${money(amount)}，剩余负债 ${money(state.debt)}。`, 'good');
      completed = true;
    } else if (action === 'research') {
      if (!trySpend(500000, '查德公开研报')) return;
      const a = pick(D.assets);
      const dir = chance(0.6) ? 1 : -1;
      state.researchTip = { asset: a.id, dir, hit: chance(0.6), day: state.day };
      addMessage('chad', '买一份今天的公开研报。', 'player');
      addMessage('chad', `根据我的十二页模型，${a.name}今日收盘${dir > 0 ? '可能上涨' : '可能下跌'}。准确率大约六成，但我的自信是十成。`);
      addMessage('chad', '不客气。请记住，公开研报不是内幕消息，虽然我的语气很像。');
      completed = true;
    } else if (action === 'chad-smalltalk') {
      addMessage('chad', '聊聊市场？', 'player');
      addMessage('chad', pick(['市场就像天气，每个人都在谈论，但没人真的带伞。', '我昨天说会涨，今天跌了。这说明市场需要更多时间理解我的模型。', '先生，您有没有觉得，红色其实是一种温暖的绿色？']));
      completed = true;
    } else if (action === 'merc') {
      completed = startMerc(Number(btn.dataset.tier));
    } else if (action === 'merc-status') {
      addMessage('merc', '项目现在到哪一步了？', 'player');
      addMessage('merc', `进度 ${pct(state.merc.progress, 0)}。已越过边界，首都机场已控制，总统府周围有零星抵抗。细节不便透露，主要因为我们也搞不清。`);
      completed = true;
    } else if (action === 'merc-more') {
      const cost = state.merc.daily * 5;
      if (trySpend(cost, '追加雇佣兵军费')) {
        state.merc.progress = clamp(state.merc.progress + state.merc.rate * 5, 0, 100);
        addMessage('merc', '军费已收到。装甲车已加油，直升机已起飞，至于士兵，他们正在路上。');
        if (state.merc.progress >= 100) completeMerc();
        completed = true;
      }
    } else if (action === 'game-topup') {
      completed = topUpGame(Number(btn.dataset.amount));
    } else if (action === 'game-status') {
      addMessage('game', '这账号现在值多少？', 'player');
      addMessage('game', `账号估值 ${money(10000000 + state.gameStory.spent * 1.8)}。全服没有买家出得起这个价格。您救活了一家公司，也制造了一个永远花不掉的漂亮数字。`);
      completed = true;
    } else if (action === 'campaign-start') {
      completed = startCampaign();
    } else if (action.startsWith('campaign-')) {
      completed = campaignInvest(action.replace('campaign-', ''));
    } else if (action === 'talent-info') {
      addMessage('talents', '团队现在情况如何？', 'player');
      addMessage('talents', talentCount() ? `目前团队 ${talentCount()} 人。平均忠诚 ${Math.round(talentIds().reduce((s, id) => s + state.talents[id].loyalty, 0) / talentCount())}。请记住，人才会老，会累，会要求涨工资。` : '您还没有团队。一个人也能败家，只是没人帮您写复盘。');
      completed = true;
    }
    if (!completed) return;
    if (cost) useAction(cost, actionKey);
    used[key] = true;
    renderThread();
    saveGame();
  }

  function startMerc(tier) {
    const tiers = [
      { cost: 10000000, daily: 500000, rate: 8 },
      { cost: 50000000, daily: 2000000, rate: 12 },
      { cost: 200000000, daily: 8000000, rate: 18 }
    ];
    const t = tiers[tier];
    if (!t || !trySpend(t.cost, '雇佣兵项目启动金')) return false;
    state.merc = { active: true, tier, progress: 0, daily: t.daily, rate: t.rate, crowned: false };
    addMessage('merc', ['先谈谈试探报价。', '按武装团建方案办。', '我要王国套餐。'][tier], 'player');
    addMessage('merc', '合同已生效。每日扣款，进度更新。我们承诺：要么给您一个王国，要么给您一个非常好的故事。');
    addMessage('merc', '温馨提示：本项目不受曼哈顿离城规则保护。最终结算时，您可能需要“跑路”。');
    addLog('雇佣兵项目启动。目标：一个您可能没听说过的小国。');
    toast('加密邮件已发送。您离穷鬼总统又近了一步。');
    return true;
  }

  function completeMerc() {
    if (state.merc.crowned) return;
    state.merc.crowned = true;
    state.merc.daily = 0;
    achieve('crown', '花钱买王冠');
    addMessage('merc', '恭喜。政变成功。您现在是“自由共和国”的总统。国库是空的，但国旗很大。');
    toast('雇佣兵线完成 · 获得一顶并不值钱的王冠', 'good');
  }

  function topUpGame(amount) {
    if (state.gameStory.saved || ![500000, 5000000, 50000000].includes(amount)) return false;
    if (!trySpend(amount, '《指尖帝国》充值')) return false;
    state.gameStory.spent += amount;
    state.gameStory.stage++;
    const stages = ['您买了第一个礼包。战力提升了，钱包变小了。', '您登上了排行榜首页。全服都在问，这位神秘富豪是谁。', '厂商发布公告：本月营收创历史新高，决定不关服了。'];
    addMessage('game', `充值 ${money(amount)}，别关服。`, 'player');
    addMessage('game', stages[Math.min(state.gameStory.stage - 1, 2)]);
    if (state.gameStory.spent >= 10000000) {
      state.gameStory.saved = true;
      achieve('game_savior', '游戏救世主');
      addMessage('game', '您的账号成了全服最贵的存在。挂出去，却没人买得起。感谢您，救世主。');
      toast('支线完成 · 游戏救世主。账号已成为无法变现的资产。', 'good');
    }
    return true;
  }

  function startCampaign() {
    if (state.campaign.active || !trySpend(10000000, '组建竞选委员会')) return false;
    state.campaign.active = true;
    state.campaign.electionDay = Math.max(state.day + 5, Math.floor(state.days * 0.85));
    addMessage('campaign', '我要参选，先把委员会搭起来。', 'player');
    addMessage('campaign', '委员会成立。先生，白宫之路正式开始。请记住，民调每天更新，丑闻也是。');
    toast('总统竞选线开启。大选日：第 ' + state.campaign.electionDay + ' 天。');
    return true;
  }

  function campaignInvest(type) {
    const c = state.campaign;
    if (!c.active || c.result) return false;
    const configs = {
      donate: { cost: 1000000, poll: 0.8, label: '政治献金' },
      ads: { cost: 5000000, poll: 1.6, label: '竞选广告' },
      rally: { cost: 2000000, poll: 1.1, label: '造势活动' },
      media: { cost: 3000000, poll: 0.6, label: '媒体关系' }
    };
    const cfg = configs[type];
    if (!cfg) return false;
    if (type === 'donate' && c.donationToday >= 5000000) { toast('单日献金已达上限。律师正看着您。', 'bad'); return false; }
    if (!trySpend(cfg.cost, cfg.label)) return false;
    let gain = cfg.poll;
    if (type === 'donate') c.donationToday += cfg.cost;
    if (type === 'ads') { c.ads++; gain *= chance(0.65) ? 1.5 : 0.5; }
    if (type === 'rally') c.rally++;
    if (type === 'media') { c.media++; c.scandal += 0.6; }
    c.spent += cfg.cost;
    c.poll = clamp(c.poll + gain + rand(-0.3, 0.3) + state.reputation / 100 + state.exposure / 250, 0, 99);
    addMessage('campaign', `办理${cfg.label}，预算 ${money(cfg.cost)}。`, 'player');
    addMessage('campaign', `${cfg.label}投入 ${money(cfg.cost)}，民调变为 ${pct(c.poll)}。${type === 'media' ? '小报很友好，但账本留了下来。' : '效果立竿见影，至少今天是这样。'}`);
    toast(`民调 ${pct(c.poll)}。离白宫又近了一步，也可能离丑闻近了一步。`);
    return true;
  }

  /* Map */
  const MAP_POSITIONS = {
    heli: [31, 17], park: [51, 36], deck: [69, 43], restaurant: [45, 52],
    times: [61, 56], broadway: [39, 64], exchange: [58, 69], foot: [66, 79], shop: [42, 87]
  };

  const MAP_STORIES = {
    foot: {
      kicker: 'FOOT MASSAGE · 深夜档', title: '师傅问起您的职业', art: 'THE PAIN IS THE POINT',
      text: '洗脚师傅按到您的足底，眉头一皱：“先生，您最近是不是总做违背良心的决定？”您说花钱不算。他点头，按断了您一根思考的弦。',
      choices: [
        { label: '加 20 万小费，请他忘掉刚才的话', effect: () => { if (trySpend(200000, '洗脚封口费')) { state.reputation += 2; toast('师傅收下钱，说您的脚比他见过的客户都干净。'); } } },
        { label: '坦白这是家族传统', effect: () => { state.energy = clamp(state.energy + 2, 0, 10); state.reputation += 1; toast('师傅很感动，送您一张下次再来券。可惜败家券用不上。'); } }
      ]
    },
    park: {
      kicker: 'CENTRAL PARK · 捐赠长椅', title: '鸽子见证了您的慷慨', art: 'FOR THE BIRDS',
      text: '长椅铭牌刻好了。鸽子排队验收，其中一只站上铭牌，像在剪彩。律师提醒您：市政府不接受用鸽子抵税。',
      choices: [
        { label: '买 10 万高级鸽粮，搞一场发布会', effect: () => { if (trySpend(100000, '中央公园鸽粮')) { state.reputation += 4; state.exposure += 5; toast('鸽粮品牌方转发了您的照片，并称您为最有爱心的富豪。'); } } },
        { label: '把铭牌改成“致所有前任”', effect: () => { state.exposure += 8; state.reputation -= 2; toast('游客开始打卡。您的前任们则开始换电话号码。'); } }
      ]
    },
    times: {
      kicker: 'TIMES SQUARE · 全城直播', title: '大屏只有十秒', art: 'LOOK AT ME',
      text: '广告公司说十秒足够传达一个伟大想法。您提出放自己的脸。对方沉默后回答：钱到位，想法也可以很伟大。',
      choices: [
        { label: '花 500 万，让脸占满九秒', effect: () => { if (trySpend(5000000, '时代广场个人广告')) { state.exposure += 15; state.reputation += 6; toast('全城都看见了您的脸。至少有九秒认为您是大人物。', 'good'); } } },
        { label: '最后改文案：“其实也没那么有钱”', effect: () => { state.exposure += 10; state.reputation += 4; toast('谦虚文案意外走红。网友说您是装穷界的天花板。'); } }
      ]
    },
    deck: {
      kicker: 'ROOFTOP 101 · 云端社交', title: '把曼哈顿踩在脚下', art: 'ABOVE IT ALL',
      text: '您在第一百层举办私人酒会。客人称赞景色，您称赞自己。楼下的街道像一张账单，每一格都花过您的钱。',
      choices: [
        { label: '开一瓶 200 万的香槟，喷泉模式', effect: () => { if (trySpend(2000000, '云端香槟喷泉')) { state.exposure += 12; state.reputation += 3; toast('香槟雨下了三层。保洁员的加班费另计。', 'good'); } } },
        { label: '关掉音乐，安静看五分钟', effect: () => { state.energy = clamp(state.energy + 2, 0, 10); state.reputation += 2; toast('您第一次发现，安静也是一种昂贵的消费。'); } }
      ]
    },
    exchange: {
      kicker: 'WALL STREET · 公开表演', title: '钟声为您而鸣', art: 'BUY THE SIGNAL',
      text: '交易所工作人员问您要不要敲钟。您问敲钟能不能让股票上涨。他说不能，但能让不明真相的人以为您能。',
      choices: [
        { label: '包下安全演练，气势要做足', effect: () => { if (trySpend(1000000, '交易所安全演练')) { state.exposure += 15; state.echoBoost += 0.1; toast('警报响了三次，市场没有上涨，但您的回响概率上升了。', 'good'); } } },
        { label: '认真回答三个财经问题', effect: () => { state.reputation += 5; addMessage('chad', '您在电视上说得太对了。我已经把您的回答抄进研报，标题是《他好像真的懂》。'); toast('查德把您的发言做成了研报。数据为零，信心满分。'); } }
      ]
    },
    broadway: {
      kicker: 'BROADWAY · 首演夜', title: '掌声需要预订', art: 'PLEASE CLAP',
      text: '音乐剧进入彩排。投资人坚持加一场“雨中告白”，因为雨伞可以做成周边。编剧说这不像爱情，像防水材料广告。',
      choices: [
        { label: '加 100 万重写结局，观众要happy ending', effect: () => { if (trySpend(1000000, '百老汇快乐结局')) { state.reputation += 6; addMessage('lawyer', '音乐剧结局改了，主角把钱花光后幸福地破产。观众起立鼓掌，律师没有。'); toast('编剧含泪改写。至少这次，主角破产得很有尊严。'); } } },
        { label: '让演员即兴发挥，说不定是艺术', effect: () => { if (chance(0.5)) { state.reputation += 8; toast('即兴演出被评论家称为后现代杰作。编剧决定以后都即兴。'); } else { state.reputation -= 3; toast('即兴演出包括演员现场向投资人要工资。艺术非常真实。'); } } }
      ]
    },
    shop: {
      kicker: 'DOWNTOWN · 救活一家店', title: '老店学会了直播', art: 'SMALL BUSINESS, BIG DEBT',
      text: '您盘下的老店终于开张。老板坚持保留手写价签，直到第一位网红问能不能用触屏。老板盯着那部手机，像在看一张外星地图。',
      choices: [
        { label: '投 50 万找网红探店', effect: () => { if (trySpend(500000, '老店网红营销')) { state.exposure += 12; state.reputation += 3; toast('视频爆了。招牌咖啡卖到断货，手写价签成了最贵的装饰。', 'good'); } } },
        { label: '不追流量，请街坊免费喝一杯', effect: () => { state.reputation += 7; state.exposure += 3; toast('街坊们说这店傻得可爱。口碑没有算法，但能续杯。'); } }
      ]
    }
  };

  function showMapStory(id) {
    const story = MAP_STORIES[id];
    if (!story || state.storyFlags.mapStories?.[id]) return;
    state.storyFlags.mapStories = state.storyFlags.mapStories || {};
    state.storyFlags.mapStories[id] = true;
    showEvent({ ...story, kicker: story.kicker });
  }

  function openMap() {
    if (!state) return;
    showScreen('map');
    renderMapNodes();
    renderMapDetail(null);
    updateHUD();
  }

  function renderMapNodes() {
    $('#map-nodes').innerHTML = D.mapLocations.map(loc => {
      const pos = MAP_POSITIONS[loc.id];
      const apCost = locationAPCost(loc.id);
      const affordable = state.ap >= apCost && canAfford(loc.cost);
      return `<button class="map-node ${affordable ? '' : 'unaffordable'}" style="left:${pos[0]}%;top:${pos[1]}%" data-map-node="${loc.id}" data-name="${loc.name}" aria-label="${loc.name}">${loc.char}</button>`;
    }).join('');
  }

  function locationAPCost(id) {
    if (id === 'restaurant') return 1;
    if (id === 'foot') return Math.max(1, Math.round(1 - 0.2 * energyLevel()));
    return D.mapLocations.find(l => l.id === id).ap;
  }

  function renderMapDetail(id) {
    $$('.map-node').forEach(n => n.classList.toggle('selected', n.dataset.mapNode === id));
    const detail = $('#map-detail');
    if (!id) {
      detail.innerHTML = `<div class="map-detail-empty"><span>⌖</span><h3>选一个地方</h3><p>曼哈顿不大，但每一个街区都能花掉一笔像样的钱。</p></div>`;
      return;
    }
    const loc = D.mapLocations.find(l => l.id === id);
    const apCost = locationAPCost(id);
    let extra = '';
    if (id === 'restaurant') {
      const cap = 100 + appetiteLevel() * 20;
      extra = `<div class="satiety-wrap"><div class="satiety-label"><span>饱食度</span><strong>${Math.round(state.satiety)} / ${cap}</strong></div><div class="satiety-track"><div class="satiety-fill" style="width:${state.satiety / cap * 100}%"></div></div></div>
        <button class="bite-btn" data-bite ${state.satiety >= cap || state.bitesToday >= 2 ? 'disabled' : ''}>吃一口 · 1AP · ${1 + state.bitesToday} 精力 · ${pct(3.35 + appetiteLevel() * 0.5, 2)} 余额<small>每天最多 2 口 · 已吃 ${state.bitesToday}/2</small></button>
        ${spendableBalance() >= balance() - 1 && balance() < 500000 ? `<button class="btn btn-danger btn-wide" style="margin-top:12px" data-clear-balance>包场清空 · ${money(balance())}</button>` : ''}`;
    } else if (id === 'foot') {
      extra = `<div class="location-note">洗脚后恢复 ${3 + runTalentLevel('foot')} 点精力。精力越高，每日行动点越多；精力过低，会少一点行动点。</div>`;
    } else if (id === 'heli') {
      extra = `<div class="location-note">律师会质询：“您飞过东河上空，等于离开曼哈顿。”请准备好说辞。</div>`;
    } else if (id === 'broadway') {
      extra = `<div class="location-note">五天后结算。35% 概率回报 2 倍，65% 概率成为一部昂贵的教训。</div>`;
    } else if (id === 'shop') {
      extra = `<div class="location-note">七天后结算。25% 概率成为网红店并回报 2 倍，否则钱纯燃烧。</div>`;
    }
    detail.innerHTML = `
      <div class="location-char">${loc.char}</div><span class="location-area">${loc.area} · MANHATTAN</span><h3>${loc.name}</h3><p>${loc.desc}</p>
      <div class="location-costs"><span class="cost-chip">现金<strong>${loc.cost ? money(loc.cost) : '按口计'}</strong></span><span class="cost-chip">行动点<strong>${apCost}</strong></span><span class="cost-chip">精力<strong>-1</strong></span></div>
      ${id !== 'restaurant' ? `<button class="btn btn-primary location-action" data-location-action="${id}" ${state.visitedToday[id] ? 'disabled' : ''}>${state.visitedToday[id] ? '今日已打卡 · 明天再来' : '出发 · ' + loc.name}</button>` : ''}
      ${state.storyFlags.mapStories?.[id] ? '<div class="location-note">这里的支线已完成。曼哈顿记得您来过。</div>' : ''}
      ${extra}`;
  }

  function takeBite() {
    if (!state) return;
    const cap = 100 + appetiteLevel() * 20;
    if (state.satiety >= cap) { toast('实在吃不下了。让胃休息一下，明天继续。', 'bad'); return; }
    if (state.bitesToday >= 2) { toast('今天已经吃了两口。再吃就要把晚餐吃成诉讼了。', 'bad'); return; }
    const energyCost = 1 + state.bitesToday;
    if (!canUseAction(1, 'restaurant', 2)) return;
    if (state.energy < energyCost) { toast(`精力不足：这一口需要 ${energyCost} 点精力。先回家睡觉，胃不能代替您工作。`, 'bad'); return; }
    let mult = 1;
    let crit = false;
    if (runTalentLevel('crit') && chance(0.12 * runTalentLevel('crit'))) { mult *= 2; crit = true; }
    const amount = Math.max(1, Math.min(balance(), spendableBalance(), balance() * (0.0335 + appetiteLevel() * 0.005) * mult));
    if (amount <= 0 || spendableBalance() <= 0) { toast('可动用的现金不足。锁仓资产暂时帮不上忙。', 'bad'); return; }
    if (!pay(amount, '米其林暴食' + (crit ? ' · 暴击' : ''))) return;
    useAction(1, 'restaurant');
    state.energy = Math.max(0, state.energy - energyCost);
    state.visitedToday.restaurant = true;
    state.satiety = Math.min(cap, state.satiety + 55);
    state.bitesToday++;
    sfx('spend');
    toast(`${crit ? '暴食暴击！' : ''}一口 ${money(amount)}，精力 -${energyCost}。余额被您亲手啃掉了一块。`, crit ? 'good' : '');
    if (balance() <= 0) { finalBinge(); return; }
    renderMapDetail('restaurant');
    renderMapNodes();
    updateHUD();
    saveGame();
  }

  function visitLocation(id) {
    const loc = D.mapLocations.find(l => l.id === id);
    if (!loc) return;
    if (id !== 'restaurant' && state.visitedToday[id]) { toast('今天已经去过这里了。同一条街，不用买两次单。'); return; }
    if (loc.cost && !canAfford(loc.cost)) { toast('余额不足。这个街区暂时不属于您。', 'bad'); return; }
    if (!canUseAction(locationAPCost(id), 'map:' + id, 1)) return;
    if (state.energy <= 0 && id !== 'foot') { toast('精力耗尽。去洗脚城恢复一下，或者直接睡觉。', 'bad'); return; }
    if (loc.cost && !trySpend(loc.cost, loc.name)) return;
    useAction(locationAPCost(id), 'map:' + id);
    state.energy = Math.max(0, state.energy - 1);
    state.visitedToday[id] = true;
    if (id === 'foot') {
      state.energy = clamp(state.energy + 3 + runTalentLevel('foot'), 0, 10);
      toast(`洗脚完成。精力恢复到 ${Math.round(state.energy)}。师傅说，人生就像脚底，路还长。`, 'good');
    } else if (id === 'park') {
      state.exposure += 5;
      toast('长椅铭牌已刻好。鸽子是第一批观众，它们没有鼓掌。');
    } else if (id === 'times') {
      state.exposure += 20;
      addMessage('lawyer', '时代广场的大屏亮了十秒。全城都看见了您的名字，包括那些打算起诉您的人。');
      toast('时代广场大屏独播十秒。曝光度 +20。');
    } else if (id === 'deck') {
      state.exposure += 10;
      toast('您在第一百层俯瞰曼哈顿。脚下的街区，刚刚被您花过钱。');
    } else if (id === 'exchange') {
      state.echoBoost += 0.2;
      state.exposure += 25;
      toast('开市钟敲响。今日新闻回响概率 +20%。全城都在看您，市场也是。', 'good');
    } else if (id === 'broadway') {
      state.investments.push({ name: '百老汇音乐剧', amount: loc.cost * 2, dueDay: state.day + 5, chance: 0.35, outcomeRoll: Math.random(), label: '百老汇投资回报' });
      toast('音乐剧已开票。您买了很多票送人，媒体开始说它一票难求。');
    } else if (id === 'shop') {
      state.investments.push({ name: '下城老店', amount: loc.cost * 2, dueDay: state.day + 7, chance: 0.25, outcomeRoll: Math.random(), label: '老店网红分红' });
      toast('老店救活了。至于能不能成为网红，七天后见分晓。');
    } else if (id === 'heli') {
      helicopterChallenge();
    }
    if (id !== 'heli') showMapStory(id);
    sfx('spend');
    renderMapDetail(id);
    renderMapNodes();
    updateHUD();
    saveGame();
  }

  function helicopterChallenge() {
    if (state.exemptions > 0) {
      state.exemptions--;
      achieve('island', '岛上行者');
      toast('律师刚开口，您的“律师嘴替”天赋已经替您说完。律师决定原谅这次飞行。', 'good');
      return;
    }
    showEvent({
      kicker: 'LEGAL QUESTION · 规则质询',
      title: '先生，您离开了曼哈顿。',
      text: '直升机飞过了东河上空。律师在电话里沉默了三秒，说：“从地理上讲，您还在岛上。从法律上讲，您正在试探我。” 您需要说明这笔钱花得有意义。',
      art: 'DID YOU LEAVE THE ISLAND?',
      choices: [
        { label: '“我没有离开曼哈顿。我是在它上面。”', effect: () => { achieve('island', '岛上行者'); toast('律师接受了。他补充：飞出岛外看见别的区，就算违规。', 'good'); } },
        { label: '“风景太好了，我忘了。”', effect: () => { state.violations++; toast('违规 · 扣除三天。律师把日历撕得很有仪式感。', 'bad'); sfx('lose'); skipDays(3); } },
        { label: '给律师也买一张机票 · 10 万', effect: () => { if (trySpend(100000, '律师直升机同行')) { achieve('island', '岛上行者'); toast('律师戴上耳机：“下不为例。” 他其实很想去。', 'good'); } } }
      ]
    });
  }

  function finalBinge() {
    if (!state || state.ended || state._finalEventShown) return;
    state.billPending = true;
    state.settling = true;
    const available = spendableBalance();
    if (available > 0) pay(available, '最后一顿 · 包场清空');
    state.settling = false;
    if (balance() > 1 || balance() < -1) {
      if (available <= 0) toast('没有可动用的资产。锁仓合约还没到期，先把锁仓处理掉。', 'bad');
      state.billPending = false;
      return;
    }
    state._finalEventShown = true;
    state.pendingEnding = selectWinEnding();
    sfx('win');
    showEvent({
      kicker: 'THE LAST DOLLAR',
      title: '最后一块钱，终于花出去了。',
      text: available > 0
        ? '餐厅经理为您包下整间厨房。账单长得像一卷卫生纸，但最后一行清清楚楚：余额，零。律师合上账本，第一次没有皱眉。窗外，曼哈顿的灯还亮着。'
        : '最后一笔钱早已花光。律师翻到空白页，郑重写下“结清”。餐厅经理问要不要加收服务费，律师说那是坏消息，不是账单。',
      art: 'BALANCE: $0',
      locked: true,
      choices: [{ label: '合上账本，看看这一切意味着什么', effect: () => triggerEnding(selectWinEnding()) }]
    });
  }

  function openCharity() {
    openModal(`
      ${modalHeader('慈善捐赠 · 让钱去更远的地方')}
      <div class="modal-body">
        <p>捐赠是正当支出，不会回本，但会带来声望。每天最多捐赠一次，避免把遗嘱变成一次性刷屏。若慈善支出超过总燃烧的 40%，可能解锁“普惠人间”结局。街头撒钱属于刻意浪费，请不要尝试。</p>
        <div class="event-choices">
          ${[1000000, 5000000, 10000000].map(a => `<button class="choice-btn" data-charity="${a}">捐赠 ${money(a)} · 1AP</button>`).join('')}
        </div>
        <div class="location-note">今日已捐赠 ${actionCount('charity')}/1 次 · 当前慈善占比：${pct(state.totalSpent ? state.charity / state.totalSpent * 100 : 0)} · 声望 ${Math.round(state.reputation)}</div>
      </div>`);
  }

  function donate(amount) {
    if (!canUseAction(1, 'charity', 1)) return;
    if (!trySpend(amount, '慈善捐赠')) return;
    useAction(1, 'charity');
    state.charity += amount;
    state.reputation += amount / 1e6 * (runTalentLevel('charity') ? 2 : 1);
    toast('捐赠到账。纽约的穷人、教堂和鸽子，都记住了您的名字。', 'good');
    closeModal();
    saveGame();
  }

  /* Events */
  function showEvent(config) {
    lockedModal = !!config.locked;
    openModal(`
      <div class="modal event-modal">
        <div class="event-art">${esc(config.art || 'BLAH BLAH BLAH')}</div>
        <div style="padding:0 22px 22px">
          <div class="event-kicker">${esc(config.kicker || 'EVENT CARD')}</div>
          <h2>${esc(config.title)}</h2>
          <p style="font-size:13px;line-height:1.9;color:var(--ink-soft)">${esc(config.text)}</p>
          <div class="event-choices">${config.choices.map((c, i) => `<button class="choice-btn" data-event-choice="${i}">${esc(c.label)}${config.apCost ? ` · ${config.apCost}AP` : ''}</button>`).join('')}</div>
        </div>
      </div>`, 'event-modal');
    state._eventChoices = config.choices;
    state._eventAP = config.apCost || 0;
  }

  const RANDOM_EVENTS = [
    {
      kicker: 'STREET INTERVIEW', title: '记者拦住了您', art: '“先生，您怎么看？”',
      text: '一位电视台记者把话筒怼到您面前：“听说您继承了十个亿，请问您成功了吗？” 摄影师很兴奋，旁边的律师示意您别乱说话。',
      choices: [
        { label: '请整条街的人替你鼓掌 · 100 万', effect: () => { if (!trySpend(1000000, '街头采访气氛组')) return false; state.reputation += 5; toast('整条街都在鼓掌。记者很感动，至少画面很好看。', 'good'); } },
        { label: '“我正在学习如何花钱。”', effect: () => { state.reputation += 2; toast('诚实是一种昂贵的品质。记者把您剪成了表情包。'); } },
        { label: '拒绝采访，转身离开', effect: () => { state.reputation -= 2; toast('记者写道：神秘富豪拒绝回应是否姓马。'); } }
      ]
    },
    {
      kicker: 'CHARITY GALA', title: '一场为您准备的慈善晚宴', art: 'PLEASE GIVE GENEROUSLY',
      text: '纽约本地基金会的邀请函送到桌上。会长说，只要您捐一笔钱，您的名字就会刻在墙上。“比遗嘱上的字还大。”他补充道。',
      choices: [
        { label: '捐 500 万，换个好位置', effect: () => { if (trySpend(5000000, '慈善晚宴捐赠')) { state.charity += 5000000; state.reputation += 8; toast('您的名字刻在了墙上，字体确实比遗嘱大。', 'good'); } } },
        { label: '只捐 100 万，保持低调', effect: () => { if (trySpend(1000000, '慈善晚宴捐赠')) { state.charity += 1000000; state.reputation += 2; toast('会长笑得很勉强，但您的名字还是上墙了。'); } } },
        { label: '把邀请函折成纸飞机', effect: () => { state.reputation -= 3; toast('纸飞机落在了律师头上。他说这是刻意浪费，但纸飞机确实很好玩。'); } }
      ]
    },
    {
      kicker: 'MYSTERIOUS CALL', title: '一个没有号码的来电', art: 'THEY ARE WATCHING',
      text: '电话响了七声，您还是接了。对面说：“先生，我们听说您在花钱。我们有一个项目，回报率很高，风险也很高，主要是对您。”',
      choices: [
        { label: '投资 200 万，听听他们怎么说', effect: () => { if (trySpend(2000000, '神秘项目')) { if (chance(0.25)) { income(8000000, '神秘项目回报'); toast('对方寄来一张支票，说这是“临时分红”。您更困惑了。', 'good'); } else toast('电话挂了。两千万换来了七声“喂”。'); } } },
        { label: '举报这是诈骗', effect: () => { state.reputation += 3; toast('警方感谢您。对方换了一个号码，又打来了。'); } },
        { label: '跟着对方念出神秘暗号', effect: () => { state.violations++; toast('暗号是“蓝色星期二”。律师认为这没有任何意义，扣您三天。', 'bad'); skipDays(3); } }
      ]
    },
    {
      kicker: 'ESTATE PRINTING · 遗嘱加印', title: '遗嘱打印机卡纸了', art: 'PLEASE INSERT SOUL',
      text: '律师带来一台新打印机，说以后账单、遗嘱和道歉信可以一次打印。机器吐出一张纸：“您将在花光十个亿后获得幸福。”您问它依据是什么，它开始无限加纸。',
      choices: [
        { label: '买 30 万豪华纸盒，结束打印噩梦', effect: () => { if (trySpend(300000, '遗嘱打印机纸盒')) { state.reputation += 3; toast('机器终于安静。律师把第一张纸裱起来，题为《机器也会画饼》。'); } }, followUp: { delay: 1, id: 'printer' } },
        { label: '断电，拔墨盒，给它一点现实', effect: () => { state.reputation -= 2; state.energy += 1; toast('机器停了。律师说，这是您今天最像总裁的一次决定。'); } }
      ]
    },
    {
      kicker: 'LUXURY BUNKER · 开发商推销', title: '曼哈顿地下防空洞样板间', art: 'THE END IS NIGH, OPEN HOUSE',
      text: '开发商邀请您参观“末日豪宅”。地下室有健身房、影院和一座假天空。销售说，世界毁灭后，这里依然是曼哈顿。您问物业费会不会也毁灭，他笑了。',
      choices: [
        { label: '买 2000 万末日套房，附赠逃生舱', effect: () => { if (trySpend(20000000, '末日豪宅')) { state.exposure += 15; state.reputation -= 2; toast('销售说您是今晚最有远见的人。毕竟别人只关心明天。', 'good'); } }, followUp: { delay: 2, id: 'bunker' } },
        { label: '反问：“世界都毁灭了，你找谁收物业费？”', effect: () => { state.reputation += 4; addMessage('lawyer', '开发商被您问沉默了。他说做这行十年，第一次有人考虑售后。'); toast('销售当场给您打了九折。您没买，但赢了。'); } }
      ]
    },
    {
      kicker: 'PIGEON FUNERAL · 城市礼仪', title: '一只鸽子的葬礼', art: 'COO COO, AMEN',
      text: '中央公园的鸽子“董事长”去世了。鸟友群给您发来讣告，称它是“一位有翅膀的梦想家”。追悼会采用AA制，但您可以自愿成为那个A。',
      choices: [
        { label: '赞助 50 万，鸽子也配拥有体面', effect: () => { if (trySpend(500000, '董事长鸽子葬礼')) { state.reputation += 5; state.exposure += 5; toast('葬礼放飞了一群白鸽。它们似乎是来砸场子的。', 'good'); } } },
        { label: '只送花，不送钱', effect: () => { state.reputation += 2; toast('花圈上写着：感谢您为本市鸟类经济做出的贡献。') ; } },
        { label: '询问能否收购鸟友群', effect: () => { state.exposure += 8; state.reputation -= 3; toast('群主把您移出群聊。您失去了进入鸟界高层的唯一机会。'); } }
      ]
    },
    {
      kicker: 'WELLNESS SEMINAR · 呼吸税', title: '一堂价值三万的呼吸课', art: 'INHALE. EXHALE. PAY.',
      text: '灵修大师说，纽约人呼吸太浅，是因为忘记为空气付费。他邀请您参加“高阶呼吸工作坊”，学费三万，包含一次深呼吸和一张证书。',
      choices: [
        { label: '交 3 万，考取呼吸证书', effect: () => { if (trySpend(30000, '高阶呼吸课')) { state.reputation += 3; state.energy = clamp(state.energy + 2, 0, 10); toast('证书上写着：恭喜您掌握了呼吸。大师建议下次学习憋气。'); } } },
        { label: '当场深呼吸，证明天赋', effect: () => { state.energy = clamp(state.energy + 1, 0, 10); state.reputation += 1; toast('大师说您很有慧根，然后推销了进阶班。'); } },
        { label: '问他能不能替全纽约人呼吸', effect: () => { state.reputation += 4; toast('大师沉默很久，说这个项目需要天使投资。您承认找错人了。'); } }
      ]
    },
    {
      kicker: 'AI DIVORCE · 算法律师', title: '您的律师被AI起诉了', art: 'OBJECTION, YOUR HONOR',
      text: '律师协会通知，一位客户起诉自己的AI律师，理由是“它在离婚案中建议我先把房子烧了”。AI律师反诉客户侮辱算法。法院要求双方先证明自己不是机器人。',
      choices: [
        { label: '赞助 100 万，推动AI律师独立', effect: () => { if (trySpend(1000000, 'AI律师独立基金')) { state.exposure += 12; state.reputation += 4; toast('AI律师发表独立宣言，第一句话是请求增加算力。'); } } },
        { label: '帮人类律师写反驳状 · 50 万', effect: () => { if (trySpend(500000, '人类律师反击基金')) { state.reputation += 6; addMessage('lawyer', '谢谢您的五十万。我会亲自写反驳状，用纸，证明我是人类。'); toast('律师很感动。他说纸张的触感让他重新相信正义。'); } } },
        { label: '建议双方先做个家庭会议', effect: () => { state.reputation += 2; toast('AI律师给人类律师发了368页会议纪要。家庭会议失败了。'); } }
      ]
    }
  ];

  const FOLLOW_UP_EVENTS = {
    printer: {
      kicker: 'PRINTER RECEIPT · 后续', title: '打印机寄来了保修单', art: 'HAPPINESS NOT COVERED',
      text: '保修单上写着：机器造成的纸张浪费不予理赔，造成的幸福不在保修范围。最后一行还有一行小字：请为您的灵魂续费。',
      choices: [
        { label: '付 10 万延保，图个心安', effect: () => { if (trySpend(100000, '灵魂延保')) { state.reputation += 2; toast('延保生效。机器承诺下次卡纸前先通知您。'); } } },
        { label: '把保修单也喂给打印机', effect: () => { state.energy = Math.max(0, state.energy - 1); toast('打印机吐出一句“谢谢”。您确定它说的是谢谢。'); } }
      ]
    },
    bunker: {
      kicker: 'BUNKER DELIVERY · 后续', title: '逃生舱里放着一本手册', art: 'APOCALYPSE, ASSEMBLED',
      text: '手册第一页写着：如遇世界末日，请先阅读说明书。您翻开第二页，发现第一页就是说明书。窗外一切正常，只有您的账户在末日。',
      choices: [
        { label: '组织一次末日演习 · 100 万', effect: () => { if (trySpend(1000000, '末日演习')) { state.reputation += 5; toast('全团队戴防毒面具开会。律师说这是他参加过最清醒的董事会。'); } } },
        { label: '把假天空调成阴天，真实一点', effect: () => { state.exposure += 5; toast('客户很喜欢。销售说阴天版末日豪宅更好卖，因为希望更贵。'); } }
      ]
    }
  };

  function maybeTriggerEvent() {
    if (!state || state.ended || state.eventToday || state.billPending) return;
    if (isModalOpen() || !$('#screen-desk').classList.contains('active')) return;
    if (state.ap < 1) return;
    if (!chance(0.35 + Math.min(0.2, state.exposure / 500))) return;
    state.eventToday = true;
    const ev = pick(RANDOM_EVENTS);
    showEvent({ ...ev, apCost: 1 });
  }

  function maybeTriggerFollowUp() {
    if (!state || state.ended || state.eventToday || state.billPending || isModalOpen() || !$('#screen-desk').classList.contains('active')) return;
    if (state.ap < 1) return;
    const index = state.followUps.findIndex(f => f.dueDay <= state.day);
    if (index < 0) return;
    const follow = state.followUps.splice(index, 1)[0];
    const event = FOLLOW_UP_EVENTS[follow.eventId];
    if (!event) return;
    state.eventToday = true;
    showEvent({ ...event, apCost: 1 });
  }

  function chooseEvent(index) {
    const choice = state._eventChoices && state._eventChoices[index];
    if (!choice) return;
    if (state._eventAP && !canUseAction(state._eventAP, 'event', 1)) return;
    eventSpendFailed = false;
    resolvingEvent = true;
    let result;
    try { result = choice.effect(); }
    finally { resolvingEvent = false; }
    if (result === false || eventSpendFailed || state.ended) return;
    closeModal();
    if (state._eventAP) useAction(state._eventAP, 'event');
    if (choice.followUp) state.followUps.push({ dueDay: state.day + (choice.followUp.delay || 1), eventId: choice.followUp.id });
    saveGame();
  }

  function maybeTriggerCall() {
    if (!state || state.ended || state.callToday || state.billPending || dayProgress < 0.25) return;
    state.callToday = true;
    if (!chance(0.55)) return;
    let type = 'lawyer';
    const roll = Math.random();
    if (state.campaign.active && roll < 0.25) type = 'campaign';
    else if (state.merc.active && roll < 0.45) type = 'merc';
    else if (roll < 0.7) type = 'chad';
    else if (roll < 0.85) type = 'unknown';
    const data = {
      lawyer: { name: '律师', text: '先生，我只是提醒您一下今天的燃烧率。没有别的意思。' },
      chad: { name: '查德', text: '先生，我有个“内部公开消息”，要不要听听？' },
      merc: { name: '加密邮件', text: '政变进展顺利。至少付款很顺利。' },
      campaign: { name: '竞选顾问', text: '民调有变化。是好事还是坏事，取决于您怎么读。' },
      unknown: { name: '未知号码', text: '别挂。我们知道您办公室落地窗朝西。' }
    }[type];
    state.call = { type, ...data };
    updateHUD();
    sfx('phone');
    renderCall();
  }

  function renderCall() {
    const box = $('#phone-call');
    if (!state.call) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');
    box.innerHTML = `<div class="call-head"><div class="call-avatar">${state.call.name.slice(0, 1)}</div><div><strong>${state.call.name}</strong><span>来电中 ·  Translation Channel</span></div></div><p>${state.call.text}</p><div class="call-actions"><button class="accept" data-call="accept">接听</button><button data-call="decline">拒接</button></div>`;
  }

  function answerCall(accept) {
    if (!state.call) return;
    const type = state.call.type;
    state.call = null;
    renderCall();
    updateHUD();
    if (!accept) { toast('您挂断了电话。世界不会因此停止转动，但有人会记仇。'); return; }
    sfx('click');
    if (type === 'lawyer') openPhone('lawyer');
    else if (type === 'chad') openPhone('chad');
    else if (type === 'merc') openPhone('merc');
    else if (type === 'campaign') openPhone('campaign');
    else {
      showEvent({
        kicker: 'UNKNOWN NUMBER', title: '“我们知道您在花钱。”', art: 'WE KNOW ABOUT THE WILL',
        text: '陌生号码发来一条短信：“先生，您花钱的速度太快了。慢一点，让我们也能跟上。” 随后是一张照片：您的办公室，落地窗，台灯，还有半杯咖啡。',
        choices: [
          { label: '把照片转发给律师', effect: () => { addMessage('lawyer', '有人拍到了我的办公室。我该怎么办？'); toast('律师回复：先确认照片里的咖啡是不是您常喝的那款。'); } },
          { label: '回复：“你们先跟上。”', effect: () => { state.reputation += 2; toast('对方回了一个“👍”。您觉得自己可能卷入了一个非常贵的笑话。'); } },
          { label: '关机，假装没发生过', effect: () => { state.energy = Math.max(0, state.energy - 1); toast('您获得了片刻宁静，以及一点不必要的恐惧。'); } }
        ]
      });
    }
  }

  /* Day loop */
  function isModalOpen() {
    return $('#modal-root').children.length > 0 || !$('#phone-call').classList.contains('hidden');
  }

  function frame(ts) {
    const dt = Math.min(0.1, (ts - lastFrame) / 1000);
    lastFrame = ts;
    if (state && !state.ended && !paused && !state.billPending && !isModalOpen() && $('#screen-desk').classList.contains('active')) {
      dayProgress += dt * speed / 45;
      if (dayProgress >= 0.25) maybeTriggerCall();
      if (dayProgress >= 1) {
        dayProgress = 0;
        endDay();
      }
      $('#day-timer-fill').style.width = (dayProgress * 100) + '%';
    }
    requestAnimationFrame(frame);
  }

  function endDay() {
    if (!state || state.ended || state.billPending) return;
    state.billPending = true;
    state.settling = true;
    paused = true;
    sfx('tear');
    settleDay();
    state.settling = false;
    showBill();
    saveGame();
  }

  function settleDay() {
    const startHoldings = holdingsValue();
    const mainNews = state.news[0];
    const mainPriceBefore = state.prices[mainNews.asset];
    const researchTip = state.researchTip && state.researchTip.day === state.day ? state.researchTip : null;
    state.prevPrices = Object.assign({}, state.prices);

    let interest = Math.max(0, state.cash) * 0.0002 * (1 - 0.5 * runTalentLevel('interest'));
    if (interest > 0) income(interest, '银行利息');

    const mode = D.modes.find(m => m.id === state.mode) || D.modes[1];
    payAuto(mode.dailyCost || 300000, '基础生活开销');

    let salaryTotal = 0;
    talentIds().forEach(id => {
      const t = getTalent(id);
      const data = state.talents[id];
      salaryTotal += t.salary;
      const decay = 2 * (runTalentLevel('loyalty') ? 0.5 : 1);
      data.loyalty = clamp(data.loyalty - decay, 0, 100);
      if (data.loyalty < 30) income(t.salary * 0.1, t.name + '消极怠工退款');
    });
    if (salaryTotal > 0) payAuto(salaryTotal, '人才日薪');

    state.projects.slice().forEach(ap => {
      const p = getProject(ap.projectId);
      let daily = p.daily * (1 + 0.2 * runTalentLevel('project')) * (1 - (state.storyFlags.projectEfficiency || 0)) * (1 + (state.storyFlags.projectCost || 0));
      const assigned = ap.assigned.map(id => getTalent(id)).filter(Boolean);
      const slacking = assigned.some(t => state.talents[t.id] && state.talents[t.id].loyalty < 30);
      if (slacking) daily *= 0.5;
      const rivals = assigned.some(t => t.id === 'winthrop' || t.id === 'bobby') && assigned.some(t => t.id === 'winthrop' || t.id === 'bobby') && assigned.some(t => t.id === 'winthrop') && assigned.some(t => t.id === 'bobby');
      const indianRivals = assigned.some(t => t.id === 'vikram') && assigned.some(t => t.id === 'raj');
      if (rivals || indianRivals) {
        daily *= 1.15;
        assigned.forEach(t => { state.talents[t.id].loyalty = clamp(state.talents[t.id].loyalty - 8, 0, 100); });
      }
      payAuto(daily, p.name + '日耗');
      ap.daysLeft--;
      if (ap.daysLeft <= 0) {
        state.projects = state.projects.filter(x => x !== ap);
        if ((ap.outcomeRoll === undefined ? chance(ap.profitChance) : ap.outcomeRoll < ap.profitChance)) {
          const ret = ap.invested * p.ret * (1 + (state.storyFlags.projectEfficiency || 0));
          income(ret, p.name + '投资回报');
          const story = p.success || '项目意外盈利。律师对此表示遗憾。';
          addMessage('lawyer', story);
          addMessage('talents', story);
          addLog(`${p.name}意外盈利 · ${money(ret)} · ${story}`);
          toast(`${p.name}结算 · ${story} 进账 ${money(ret)}。`, 'good');
        } else {
          const story = p.failure || '项目失败了。钱烧得很干净。';
          addMessage('lawyer', story);
          addMessage('talents', story);
          addLog(`${p.name}失败 · ${story}`);
          toast(`${p.name}结算 · ${story}`);
        }
      }
    });

    if (state.debt > 0) payAuto(state.debt * 0.005, '高利贷利息');

    state.investments = state.investments.filter(inv => {
      if (inv.dueDay <= state.day) {
        if (inv.outcomeRoll === undefined ? chance(inv.chance) : inv.outcomeRoll < inv.chance) {
          income(inv.amount, inv.label);
          toast(inv.label + '到账 ' + money(inv.amount) + '。投资成功了，真遗憾。', 'good');
        } else {
          toast(inv.label + '没有回报。至少钱烧得很干净。');
        }
        return false;
      }
      return true;
    });

    state.auctionOwned = state.auctionOwned.filter(item => {
      if (item.dueDay <= state.day) {
        const value = item.cost * item.mult;
        income(value, '拍卖品转手 · ' + item.name);
        const aftermath = item.aftermath || '拍卖行说，艺术品的故事比艺术品本身更值钱。';
        toast(`${item.name}估值 ${item.mult.toFixed(2)}×，转手得到 ${money(value)}。${aftermath}`, value > item.cost ? 'good' : '');
        addMessage('lawyer', aftermath);
        return false;
      }
      return true;
    });

    if (state.merc.active && !state.merc.crowned) {
      payAuto(state.merc.daily, '雇佣兵军费');
      state.merc.progress = clamp(state.merc.progress + state.merc.rate, 0, 100);
      if (state.merc.progress >= 100) completeMerc();
      else if (state.merc.progress >= 50) addMessage('merc', '进展汇报：首都机场已控制，总统府周围有零星抵抗。请继续付款，我们不喜欢半途而废。');
    }

    const marketResult = moveMarket();
    const newsHit = mainNews.dir !== 0 && (state.prices[mainNews.asset] / mainPriceBefore - 1) * mainNews.dir > 0;
    state.stats.conspiracyDays++;
    if (marketResult.conspiracyHit) state.stats.conspiracyHits++;

    const holdingChange = holdingsValue() - startHoldings;
    if (holdingChange > 1) state.ledger.push({ type: 'income', label: '持仓市值变动', amount: holdingChange });
    if (holdingChange < -1) state.ledger.push({ type: 'expense', label: '持仓市值变动', amount: -holdingChange });

    if (state.pendingEcho) {
      addMessage('lawyer', `晚间播报：${state.pendingEcho}`);
      state.pendingEcho = null;
    }

    if (state.campaign.active && !state.campaign.result) {
      state.campaign.poll = clamp(state.campaign.poll + rand(-0.6, 0.8) + state.reputation / 500, 0, 99);
      state.campaign.opponent = clamp(state.campaign.opponent + rand(-1.2, 1.2), 20, 60);
      if (state.conspiracyToday.id === 'reptile' && chance(0.08)) state.campaign.poll = Math.max(0, state.campaign.poll - 3);
      if (state.exposure >= 80 && chance(0.15)) {
        state.campaign.scandal += 0.5;
        addMessage('lawyer', '您的曝光度过高，小报开始翻旧账。律师建议您要么少露面，要么多交朋友。');
      }
    }

    state.energy = clamp(state.energy + 1 + energyLevel() * 0.2, 0, 10);
    state.satiety = Math.max(0, state.satiety - 25);
    state.exposure = Math.max(0, state.exposure - 1);
    state.history.push({ day: state.day, newsHit, conspiracyHit: marketResult.conspiracyHit, researchHit: researchTip ? marketResult.researchHit : null, balance: balance() });
    const settledBalance = balance();
    if (settledBalance < 0) income(-settledBalance, '结算归零');
    state.pendingEnding = checkEnding();
  }

  function moveMarket() {
    state.prevPrices = Object.assign({}, state.prices);
    let conspiracyHit = false;
    let researchHit = null;
    const main = state.news[0];
    const validity = rand(0.2, 0.8);
    D.assets.forEach(a => {
      let change = rand(-1, 1) * a.vol * 0.45;
      if (main.asset === a.id) change += main.dir * 0.025 * validity;
      state.prices[a.id] = Math.max(0.01, state.prices[a.id] * (1 + change));
    });

    const conspiracyEffects = {
      area51: ['MSTK', 0.06], illuminati: ['BULL', 0.04], moonfake: ['MOON', -0.08],
      kennedy: ['ART', 0.03], '911': ['UES', -0.05], pizza: ['DOGE', 0.07],
      elvis: ['ART', 0.04], mj: ['ART', 0.04], einstein: ['MSTK', 0.05],
      obama: ['BULL', -0.03], chip: ['BULL', -0.06], bio: ['BULL', 0.03], bigfoot: ['DOGE', 0.05]
    };
    const effect = conspiracyEffects[state.conspiracyToday.id];
    if (effect && chance(0.45)) {
      state.prices[effect[0]] *= 1 + effect[1];
      state.pendingEcho = `“${state.conspiracyToday.name}”传闻影响市场，${getAsset(effect[0]).name}出现异动。专家说这纯属巧合，随后修改了“巧合”的定义。`;
    }

    state.marketBoosts = (state.marketBoosts || []).filter(b => {
      const asset = getAsset(b.asset);
      if (!asset) return false;
      state.prices[b.asset] *= 1 + b.amount;
      state.pendingEcho = `${asset.name}受到办公室资源影响，走势异常强劲。分析师把原因归结为“那个人又开始花钱了”。`;
      return false;
    });

    if (state.researchTip && state.researchTip.day === state.day) {
      const tip = state.researchTip;
      if (tip.hit === false) {
        researchHit = false;
        state.pendingEcho = `查德的公开研报没有应验。他说模型需要更多数据，您说这需要更多退款。`;
      } else {
        researchHit = true;
        const change = tip.dir * rand(0.018, 0.032);
        state.prices[tip.asset] *= 1 + change;
        state.pendingEcho = `查德的公开研报应验了：${getAsset(tip.asset).name}${tip.dir > 0 ? '上涨' : '下跌'} ${pct(Math.abs(change) * 100)}。他说这是模型的力量，您觉得也可能是天气。`;
      }
      state.researchTip = null;
    }

    if (chance(0.03)) {
      conspiracyHit = true;
      const a = pick(D.assets);
      state.prices[a.id] *= rand(1.08, 1.18);
      state.pendingEcho = `阴谋论居然成真了。${state.conspiracyToday.name}引发${a.name}异动，专家拒绝解释，但收费接受采访。`;
    }

    if (state.echoCandidate && state.echoCandidate.day === state.day) {
      if (chance(0.7 + clamp(state.echoBoost, 0, 0.3))) {
        const { assetId, side } = state.echoCandidate;
        const move = rand(0.08, 0.15);
        if (side === 'buy') state.prices[assetId] *= 1 + move;
        else state.prices[assetId] *= 1 - move;
        state.stats.echoWins++;
        state.pendingEcho = pick(D.eveningNews);
        achieve('echo', '逆向赌徒');
        toast(`新闻回响触发！${getAsset(assetId).name}${side === 'buy' ? '上涨' : '下跌'} ${pct(move * 100)}。市场奖励了您的赌性。`, 'good');
      }
      state.echoCandidate = null;
    }
    return { conspiracyHit, researchHit };
  }

  function showBill() {
    const expenses = state.ledger.filter(l => l.type === 'expense');
    const incomes = state.ledger.filter(l => l.type === 'income');
    const spent = expenses.reduce((s, l) => s + l.amount, 0);
    const earned = incomes.reduce((s, l) => s + l.amount, 0);
    const net = spent - earned;
    const rate = state.dayTarget > 0 ? net / state.dayTarget * 100 : 0;
    if (state._lastBillDay !== state.day) {
      state._lastBillDay = state.day;
      state.lastBillRate = rate;
      state.dayStreak = rate >= 100 ? (state.dayStreak || 0) + 1 : 0;
      state.bestStreak = Math.max(state.bestStreak || 0, state.dayStreak);
      if (state.dayStreak === 3) achieve('streak3', '连续三日超额燃烧');
      if (state.dayStreak === 7) achieve('streak7', '燃烧周冠军');
    }
    state.billData = { expenses, incomes, spent, earned, net, rate };
    $('#bill-date').textContent = `DAY ${String(state.day).padStart(3, '0')} · ${state.mode === 'hard' ? '极限模式' : state.mode === 'story' ? '叙事模式' : '标准模式'}`;
    $('#bill-target').textContent = money(state.dayTarget);
    $('#bill-expenses').innerHTML = expenses.length ? expenses.map(l => `<div class="bill-line"><span>${esc(l.label)}</span><strong>${money(l.amount)}</strong></div>`).join('') : '<div class="bill-empty">今天没有支出。您是怎么做到的？</div>';
    $('#bill-incomes').innerHTML = incomes.length ? incomes.map(l => `<div class="bill-line"><span>${esc(l.label)}</span><strong>+${money(l.amount)}</strong></div>`).join('') : '<div class="bill-empty">没有进账。真是完美的一天。</div>';
    $('#bill-net').textContent = money(Math.abs(net));
    $('#bill-net').classList.toggle('negative', net < 0);
    $('#bill-rate').textContent = `达成率 ${pct(rate, 0)}${net < 0 ? ' · 今天赚钱了，真是坏消息' : ''}${state.dayStreak > 1 ? ' · 连续 ' + state.dayStreak + ' 天达标' : ''}`;
    $('#bill-remaining').textContent = money(balance());
    $('#bill-tomorrow').textContent = money(balance() > 0 ? balance() / Math.max(1, remainingDays() - 1) : 0);
    $('#bill-stamp').classList.toggle('hidden', rate < 100);
    $('#btn-bill-next').innerHTML = state.pendingEnding ? '查看结局 <span>→</span>' : '确认账单，领取今日天赋 <span>→</span>';
    showScreen('bill');
    if (rate >= 100) sfx('stamp');
    updateHUD();
  }

  function confirmBill() {
    if (!state) return;
    sfx('click');
    if (state.pendingEnding) { triggerEnding(state.pendingEnding); return; }
    showTalentDraw();
  }

  function showTalentDraw() {
    if (!state._talentChoices || state._talentChoices.length < 3) {
      const available = D.advancedTalents.filter(t => runTalentLevel(t.id) < t.max);
      const choices = [];
      const pool = [...available];
      while (choices.length < 3 && pool.length) choices.push(pool.splice(randInt(0, pool.length - 1), 1)[0]);
      while (choices.length < 3) choices.push({ id: 'cash', name: '现金安慰奖', char: '钱', desc: '获得 100 万现金。是的，在花钱游戏里，这是一份安慰奖。', max: 99 });
      state._talentChoices = choices;
    }
    const choices = state._talentChoices;
    $('#talent-cards').innerHTML = choices.map(t => `<button class="talent-card" data-talent-pick="${t.id}"><span class="talent-char">${t.char}</span><h3>${t.name}</h3><p>${t.desc}</p><span class="talent-pick">就选这个</span></button>`).join('');
    showScreen('talent');
    updateHUD();
    saveGame();
  }

  function chooseTalent(id) {
    const t = state._talentChoices.find(x => x.id === id);
    if (!t) return;
    state._talentChoices = null;
    if (id === 'cash') income(1000000, '天赋安慰奖');
    else {
      state.talentsRun[id] = (state.talentsRun[id] || 0) + 1;
      if (id === 'exempt') state.exemptions++;
    }
    sfx('win');
    toast('获得高级天赋 · ' + t.name, 'good');
    nextDay();
  }

  function nextDay(silent = false) {
    state.day++;
    state.ledger = [];
    state.visitedToday = {};
    state.dailyActions = { day: state.day, total: 0, used: {} };
    state.bitesToday = 0;
    state.newsRead = false;
    state.callToday = false;
    state.eventToday = false;
    state.phoneActions = { day: state.day, used: {} };
    state.echoCandidate = null;
    state.echoBoost = 0;
    state.pendingEcho = null;
    state.billPending = false;
    state.pendingEnding = null;
    state.campaign.donationToday = 0;
    state.ap = clamp(maxAP(), 3, 12);
    state.dayStartBalance = balance();
    state.dayStartHoldingsValue = holdingsValue();
    state.dayTarget = burnRate();
    state.news = generateNews();
    state.conspiracyToday = pickConspiracy(state);
    if (!state.conspiraciesSeen.includes(state.conspiracyToday.id)) state.conspiraciesSeen.push(state.conspiracyToday.id);
    dayProgress = 0;
    paused = false;
    if (state.day > state.days) { triggerEnding('miser'); return; }
    if (!silent) showScreen('desk');
    updateHUD();
    if (!silent) {
      renderReport();
      updateTicker();
    }
    saveGame();
    if (!silent) {
      setTimeout(maybeTriggerFollowUp, 1400);
      setTimeout(maybeTriggerEvent, 2400);
    }
  }

  function skipDays(count) {
    for (let i = 0; i < count && !state.ended; i++) {
      settleDay();
      if (state.pendingEnding) { triggerEnding(state.pendingEnding); return; }
      nextDay(true);
    }
    renderReport();
    updateTicker();
    renderMapNodes();
    saveGame();
  }

  function checkEnding() {
    if (state.campaign.active && state.campaign.result === 'loss' && state.day >= state.campaign.electionDay) return 'electionLoss';
    if (state.campaign.active && state.campaign.result === 'scandal' && state.day >= state.campaign.electionDay) return 'scandal';
    if (state.campaign.active && state.campaign.result === 'reptile' && state.day >= state.campaign.electionDay) return 'reptile';
    if (state.campaign.active && state.campaign.result === 'puppet' && state.day >= state.campaign.electionDay) return 'puppet';
    if (state.campaign.active && !state.campaign.result && state.day >= state.campaign.electionDay) return resolveElection();
    if (balance() <= 1 && balance() > -1) return selectWinEnding();
    if (balance() >= 2e9) return 'monster';
    if (balance() <= -5e7) return 'bankrupt';
    if (talentCount() >= 3 && talentIds().every(id => state.talents[id].loyalty <= 0)) return 'betrayal';
    if (state.day >= state.days) return 'miser';
    return null;
  }

  function checkEndingNow() {
    const ending = checkEnding();
    if (ending) {
      closeModal();
      triggerEnding(ending);
    }
  }

  function selectWinEnding() {
    if (state.campaign.active && state.campaign.result === 'win' && balance() <= 0) return 'president';
    if (state.storyFlags.catTrust && state.charity > 0) return 'trust';
    if (state.storyFlags.familyEmpire) return 'family';
    if (state.storyFlags.enlightened) return 'enlightened';
    if (state.totalSpent > 0 && state.charity / state.totalSpent >= 0.4) return 'charity';
    if (talentCount() > 0 && talentIds().every(id => state.talents[id].loyalty >= 95) && state.violations === 0) return 'empire';
    if (state.largestSpend >= 200000000) return 'legend';
    return 'spend';
  }

  function resolveElection() {
    const c = state.campaign;
    if (c.scandal >= 3) { c.result = 'scandal'; return 'scandal'; }
    if (state.conspiraciesSeen.includes('reptile') && chance(0.25)) { c.result = 'reptile'; return 'reptile'; }
    if (c.poll >= c.opponent) {
      if (state.conspiraciesSeen.includes('deepstate') && chance(0.35)) { c.result = 'puppet'; return 'puppet'; }
      c.result = 'win';
      addMessage('campaign', '计票结束，您赢了。现在只剩一个细节：请把账户花到零。律师说，白宫不接受余额作为政治献金。');
      toast('您赢下了大选。把遗产花光，就能以“穷光蛋总统”的身份入主白宫。', 'good');
      return null;
    }
    c.result = 'loss';
    return 'electionLoss';
  }

  function triggerEnding(id) {
    if (!state) return;
    if (state.ended) {
      if (id !== 'exile') return;
      const ending = D.endings.exile;
      state.endingId = 'exile';
      paused = true;
      closeModal();
      if (!meta.endings.includes('exile')) { meta.endings.push('exile'); saveMeta(); }
      $('#ending-type').textContent = 'EASTER EGG';
      $('#ending-title').textContent = ending.title;
      $('#ending-sub').textContent = ending.sub;
      $('#ending-desc').textContent = ending.desc;
      $('#ending-stats').innerHTML = `<div><span>经历天数</span><strong>${state.day}</strong></div><div><span>燃烧进度</span><strong>${pct(burnProgress())}</strong></div><div><span>团队人数</span><strong>${talentCount()}</strong></div>`;
      $('#ending-reward').textContent = '结局图鉴已收录。这次不再重复发放永久天赋值，律师说人情账不能算两遍。';
      $('#ending-actions').innerHTML = `<button id="btn-restart" class="btn btn-primary">再来一局</button><button id="btn-ending-home" class="btn btn-ghost">返回标题</button>`;
      showScreen('ending');
      sfx('lose');
      return;
    }
    const ending = D.endings[id] || D.endings.spend;
    state.ended = true;
    state.endingId = id;
    paused = true;
    closeModal();
    const progress = burnProgress();
    const success = ending.type === 'good' || ending.type === 'secret';
    const reward = success ? 10 + Math.floor(progress / 20) : Math.max(1, Math.floor(progress / 10));
    meta.runs++;
    meta.bestBurn = Math.max(meta.bestBurn, progress);
    if (!meta.endings.includes(id)) meta.endings.push(id);
    state.conspiraciesSeen.forEach(c => { if (!meta.conspiracies.includes(c)) meta.conspiracies.push(c); });
    state.flags.achievements.forEach(a => { if (!meta.achievements.includes(a)) meta.achievements.push(a); });
    meta.points += reward;
    saveMeta();
    try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
    const typeLabels = { good: 'GOOD ENDING', secret: 'SECRET ENDING', bad: 'BAD ENDING', easter: 'EASTER EGG' };
    $('#ending-type').textContent = typeLabels[ending.type] || 'ENDING';
    $('#ending-title').textContent = ending.title;
    $('#ending-sub').textContent = ending.sub;
    $('#ending-desc').textContent = ending.desc;
    $('#ending-stats').innerHTML = `<div><span>经历天数</span><strong>${state.day}</strong></div><div><span>燃烧进度</span><strong>${pct(progress)}</strong></div><div><span>团队人数</span><strong>${talentCount()}</strong></div>`;
    $('#ending-reward').textContent = `本周目获得 ${reward} 点永久天赋值。当前共有 ${meta.points} 点。${success ? '您证明了自己会花钱，这居然也是一种能力。' : '失败也有收获。下一局，您会更懂怎么败家。'}`;
    const actions = $('#ending-actions');
    actions.innerHTML = `<button id="btn-restart" class="btn btn-primary">再来一局</button><button id="btn-ending-home" class="btn btn-ghost">返回标题</button>`;
    if (state.merc.active && ending.type === 'bad') {
      const exile = document.createElement('button');
      exile.id = 'btn-exile';
      exile.className = 'btn btn-ghost';
      exile.textContent = '跑路去当穷鬼总统';
      actions.appendChild(exile);
    }
    showScreen('ending');
    sfx(success ? 'win' : 'lose');
    renderTitle();
  }

  function goTitle() {
    if (state && !state.ended) saveGame();
    paused = true;
    closeModal();
    showScreen('title');
    renderTitle();
  }

  function confirmRestart() {
    openModal(`
      ${modalHeader('重新开始 · 遗嘱可以重写')}
      <div class="modal-body"><p>当前周目的进度会被清除，永久天赋值和图鉴保留。您确定要重新开始吗？</p><div class="modal-actions"><button class="btn btn-paper" data-close-modal>再想想</button><button class="btn btn-danger" data-action="restart-yes">确定，重新开始</button></div></div>`);
  }

  /* Bindings */
  function bindEvents() {
    document.addEventListener('pointerdown', () => initAudio(), { once: true });

    $('#btn-new').addEventListener('click', () => startNewGame(selectedMode));
    $('#btn-continue').addEventListener('click', () => { if (!loadGame()) toast('存档读取失败。请开始一份新的遗嘱。', 'bad'); });
    $('#btn-how').addEventListener('click', showHelp);
    $('#btn-credits').addEventListener('click', showCredits);
    $('#btn-meta').addEventListener('click', showMeta);
    $('#btn-help').addEventListener('click', showHelp);
    $('#btn-menu').addEventListener('click', showMenu);
    $('#btn-sound').addEventListener('click', toggleSound);
    $('#brand-home').addEventListener('click', goTitle);

    $('#btn-intro-next').addEventListener('click', nextIntro);
    $('#btn-intro-skip').addEventListener('click', () => finishIntro(false));

    $('#desk-computer').addEventListener('click', () => openComputer('news'));
    $('#desk-phone').addEventListener('click', () => openPhone('lawyer'));
    $('#btn-report').addEventListener('click', showReport);
    $('#btn-map').addEventListener('click', openMap);
    $('#btn-charity').addEventListener('click', openCharity);
    $('#btn-end-day').addEventListener('click', endDay);
    $('#btn-pause').addEventListener('click', () => {
      paused = !paused;
      $('#btn-pause').textContent = paused ? '▷' : 'Ⅱ';
      $('#btn-pause').classList.toggle('active', paused);
      toast(paused ? '时间已暂停。律师也不会催您。' : '时间继续。请不要突然发财。');
    });
    $$('[data-speed]').forEach(b => b.addEventListener('click', () => {
      speed = Number(b.dataset.speed);
      saveSettings();
      $$('[data-speed]').forEach(x => x.classList.toggle('active', x === b));
      paused = false;
      $('#btn-pause').textContent = 'Ⅱ';
    }));

    $('#btn-bill-next').addEventListener('click', confirmBill);

    document.addEventListener('click', (e) => {
      const close = e.target.closest('[data-close-modal]');
      if (close) { closeModal(); return; }
      const backdrop = e.target.closest('[data-close]');
      if (backdrop && e.target === backdrop) { closeModal(); return; }
      const mode = e.target.closest('[data-mode]');
      if (mode) { selectedMode = mode.dataset.mode; renderTitle(); sfx('click'); return; }
      const tab = e.target.closest('[data-tab]');
      if (tab) { currentTab = tab.dataset.tab; activeTrade = null; renderComputerTab(); sfx('click'); return; }
      const tradeBtn = e.target.closest('[data-trade]');
      if (tradeBtn) { activeTrade = { asset: tradeBtn.dataset.asset, side: tradeBtn.dataset.trade, ratio: 1 }; renderComputerTab(); return; }
      const amount = e.target.closest('[data-amount]');
      if (amount && activeTrade) { activeTrade.ratio = Number(amount.dataset.amount); renderComputerTab(); return; }
      if (e.target.closest('[data-trade-confirm]') && activeTrade) { trade(activeTrade.asset, activeTrade.side, activeTrade.ratio); return; }
      if (e.target.closest('[data-trade-cancel]')) { activeTrade = null; renderComputerTab(); return; }
      if (e.target.closest('[data-recruit]')) { recruitTalent(); return; }
      const gift = e.target.closest('[data-gift]');
      if (gift) { giftTalent(gift.dataset.gift); return; }
      const talentScene = e.target.closest('[data-talent-scene]');
      if (talentScene) { showTalentScene(talentScene.dataset.talentScene); return; }
      const project = e.target.closest('[data-project]');
      if (project) { startProject(project.dataset.project); return; }
      const recall = e.target.closest('[data-recall]');
      if (recall) { recallProject(recall.dataset.recall); return; }
      const auction = e.target.closest('[data-auction-buy]');
      if (auction) { buyAuction(Number(auction.dataset.auctionBuy)); return; }
      const contact = e.target.closest('[data-contact]');
      if (contact) { currentContact = contact.dataset.contact; $$('.contact').forEach(c => c.classList.toggle('active', c === contact)); renderThread(); return; }
      const phoneActionBtn = e.target.closest('[data-phone-action]');
      if (phoneActionBtn) { phoneAction(phoneActionBtn.dataset.phoneAction, phoneActionBtn); return; }
      const mapNode = e.target.closest('[data-map-node]');
      if (mapNode) { renderMapDetail(mapNode.dataset.mapNode); sfx('click'); return; }
      if (e.target.closest('[data-bite]')) { takeBite(); return; }
      if (e.target.closest('[data-clear-balance]')) { finalBinge(); return; }
      const locationAction = e.target.closest('[data-location-action]');
      if (locationAction) { visitLocation(locationAction.dataset.locationAction); return; }
      const back = e.target.closest('[data-back]');
      if (back) { showScreen('desk'); updateHUD(); return; }
      const charity = e.target.closest('[data-charity]');
      if (charity) { donate(Number(charity.dataset.charity)); return; }
      const eventChoice = e.target.closest('[data-event-choice]');
      if (eventChoice) { chooseEvent(Number(eventChoice.dataset.eventChoice)); return; }
      const introChoice = e.target.closest('[data-intro-choice]');
      if (introChoice) { finishIntro(introChoice.dataset.introChoice === 'sign'); return; }
      const talentPick = e.target.closest('[data-talent-pick]');
      if (talentPick) { chooseTalent(talentPick.dataset.talentPick); return; }
      const metaBuy = e.target.closest('[data-meta-buy]');
      if (metaBuy) { buyMetaUpgrade(metaBuy.dataset.metaBuy); return; }
      const call = e.target.closest('[data-call]');
      if (call) { answerCall(call.dataset.call === 'accept'); return; }
      const action = e.target.closest('[data-action]');
      if (action) {
        if (action.dataset.action === 'save-title') goTitle();
        if (action.dataset.action === 'help') showHelp();
        if (action.dataset.action === 'confirm-restart') confirmRestart();
        if (action.dataset.action === 'restart-yes') startNewGame(state ? state.mode : selectedMode);
        return;
      }
      if (e.target.closest('#btn-restart')) { startNewGame(state ? state.mode : selectedMode); return; }
      if (e.target.closest('#btn-ending-home')) { goTitle(); return; }
      if (e.target.closest('#btn-exile')) { triggerEnding('exile'); }
    });

    document.addEventListener('change', (e) => {
      const assign = e.target.closest('[data-assign]');
      if (assign) assignTalent(assign.dataset.assign, assign.value);
    });

    window.addEventListener('beforeunload', saveGame);
  }

  function showReport() {
    if (!state) return;
    const ids = talentIds();
    const lines = ids.length ? ids.map(id => {
      const t = getTalent(id), d = state.talents[id];
      return `${t.name}：忠诚 ${Math.round(d.loyalty)}，${d.assigned ? '负责' + getProject(d.assigned).name : '待命中'}。`;
    }).join('<br>') : '您还没有团队。目前所有麻烦都由您亲自制造。';
    openModal(`
      ${modalHeader('办公桌汇报')}
      <div class="modal-body">
        <p style="font-size:14px;line-height:2">${lines}</p>
        <div class="location-note">当前项目 ${state.projects.length}/${maxActiveProjects()} · 今日操作 ${syncDailyActions().total}/${maxDailyActions()} · 声望 ${Math.round(state.reputation)} · 曝光 ${Math.round(state.exposure)} · 负债 ${money(state.debt)} · 连续达标 ${state.dayStreak || 0} 天</div>
        <div class="location-note">剧情进度：人才支线 ${Object.keys(state.talentScenesDone || {}).length}/${D.talents.length} · 地点支线 ${Object.keys(state.storyFlags.mapStories || {}).length}/${Object.keys(MAP_STORIES).length} · 待处理余波 ${state.followUps.length} 条</div>
        <p style="margin-top:16px">“先生，我必须说，您今天的燃烧率是 ${money(burnRate())}。如果我是您，我会先看看报纸，再决定要不要相信这句话。”</p>
        <div class="modal-actions"><button class="btn btn-primary" data-close-modal>知道了，继续花钱</button></div>
      </div>`);
  }

  renderTitle();
  bindEvents();
  requestAnimationFrame(frame);
})();
