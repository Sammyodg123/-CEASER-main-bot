const { Telegraf } = require('telegraf');
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const CEASER_API = global.CeaserBot || require('./index.js');
const { CONFIG, requestPairingWithCustomCode, globalActiveSockets, sessionEvents } = CEASER_API;
const sharedGroupStatus = CEASER_API.postGroupStatusAllFromTelegram;

console.log(`
 ██████╗███████╗ █████╗ ███████╗███████╗██████╗ ███╗   ███╗██████╗ 
██╔════╝██╔════╝██╔══██╗██╔════╝██╔════╝██╔══██╗████╗ ████║██╔══██╗
██║     █████╗  ███████║███████╗█████╗  ██████╔╝██╔████╔██║██║  ██║
██║     ██╔══╝  ██╔══██║╚════██║██╔══╝  ██╔══██╗██║╚██╔╝██║██║  ██║
╚██████╗███████╗██║  ██║███████║███████╗██║  ██║██║ ╚═╝ ██║██████╔╝
 ╚═════╝╚══════╝╚═╝  ╚═╝╚══════╝╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝╚═════╝ 
              v4.1 • PAIR CENTER • CEASERMD • WHATSAPP BOT
`);

if(!CONFIG.BOT_TOKEN || CONFIG.BOT_TOKEN === '' || CONFIG.BOT_TOKEN === 'YOUR_TOKEN'){
  console.error('❌ BOT_TOKEN not set - Telegram disabled, waiting for sessions');
  setInterval(()=>{}, 10000);
} else {
  const bot = new Telegraf(CONFIG.BOT_TOKEN);

  // ===================================================================
  //  CONFIG + JSON STORES  (existing tg-data files keep working)
  // ===================================================================
  const OWNER_HANDLE = process.env.OWNER_TG_HANDLE || '@Lord_CeAser_Himself';
  const MAX_PAIRS = Number(process.env.MAX_PAIRS_PER_TG || 3);   // normal users only - owners are unlimited
  const DATA_DIR = path.join(__dirname, 'tg-data');
  if(!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const USERS_FILE      = path.join(DATA_DIR, 'tg-users.json');
  const PAIRS_FILE      = path.join(DATA_DIR, 'tg-pairs.json');
  const SITE_PAIRS_FILE = path.join(DATA_DIR, 'site-pairs.json');
  const REPORTS_FILE    = path.join(DATA_DIR, 'tg-reports.json');
  const OWNERS_FILE     = path.join(DATA_DIR, 'tg-owners.json');       // co-owners added from Telegram
  const BLOCK_FILE      = path.join(DATA_DIR, 'blocked-numbers.json'); // BB blocklist (survives restarts)
  const parsedBasePrice = Number(process.env.BASE_PRICE_STARS ?? 100);
  const BASE_PRICE_STARS = Number.isFinite(parsedBasePrice) ? Math.max(0, Math.floor(parsedBasePrice)) : 100;
  const BASE_FILES = ['index.js', 'package.json', 'Telegram.js'];

  const loadJSON = (f, d) => { try{ return JSON.parse(fs.readFileSync(f, 'utf8')); }catch{ return d; } };
  const saveJSON = (f, d) => { try{ fs.writeFileSync(f, JSON.stringify(d)); }catch(e){ console.log('[tg-data save]', e.message); } };
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  // v-fix: a WhatsApp request that never answers must not freeze /bb forever
  const withTimeout = (p, ms, label = 'action') => { let t; return Promise.race([Promise.resolve(p), new Promise((_, rej) => { t = setTimeout(() => rej(new Error(label + ' timed out')), ms); })]).finally(() => clearTimeout(t)); };

  function locateBaseFiles(){
    const configuredRoot = process.env.BASE_FILES_DIR ? path.resolve(process.env.BASE_FILES_DIR) : null;
    const roots = [...new Set([configuredRoot, process.cwd(), __dirname, path.dirname(__dirname)].filter(Boolean))];
    const found = {};
    for(const name of BASE_FILES){
      const match = roots.map(root => path.join(root, name)).find(file => fs.existsSync(file));
      if(match) found[name] = match;
    }
    return found;
  }
  function makeBaseBundle(){
    return new Promise((resolve, reject)=>{
      const files = locateBaseFiles();
      const missing = BASE_FILES.filter(name => !files[name]);
      if(missing.length) return reject(new Error(`Missing bundle file(s): ${missing.join(', ')}`));
      const archive = path.join(os.tmpdir(), `ceasermd-base-${Date.now()}.zip`);
      execFile('zip', ['-j', archive, ...BASE_FILES.map(name => files[name])], { timeout: 120000 }, (err)=>{
        if(err) return reject(err);
        resolve(archive);
      });
    });
  }

  // ---- roles ----
  //  MAIN OWNER  = CONFIG.OWNER_TG_ID  -> everything, incl. session downloads + managing owners
  //  CO-OWNER    = added by ID         -> broadcast, stats, BB, unlimited pairs (NO session downloads)
  const mainId = () => String(CONFIG.OWNER_TG_ID || '');
  const coOwners = () => loadJSON(OWNERS_FILE, []);
  const isOwnerId = (id) => (!!mainId() && String(id) === mainId()) || coOwners().some(o => String(o.id) === String(id));
  const isMain = (ctx) => !!mainId() && String(ctx.from?.id) === mainId();
  const isOwnerTg = (ctx) => !!ctx.from && isOwnerId(ctx.from.id);
  const capFor = (ctx) => isOwnerTg(ctx) ? Infinity : MAX_PAIRS;
  const capTxt = (cap) => cap === Infinity ? '∞' : String(cap);

  // ---- users ----
  function rememberUser(ctx){
    const users = loadJSON(USERS_FILE, {});
    const id = String(ctx.from.id);
    const isNew = !users[id];
    if(isNew) users[id] = { id, username: ctx.from.username || null, name: ctx.from.first_name || '', since: Date.now() };
    else { users[id].username = ctx.from.username || users[id].username; users[id].name = ctx.from.first_name || users[id].name; }
    saveJSON(USERS_FILE, users);
    return isNew;
  }
  const allUserIds = () => Object.keys(loadJSON(USERS_FILE, {}));
  const allUsers = () => Object.values(loadJSON(USERS_FILE, {})).sort((a, b) => b.since - a.since);

  async function alertNewUser(ctx){
    if(!CONFIG.OWNER_TG_ID) return;
    const u = ctx.from;
    const text = `${head('🆕', 'New bot user')}
<blockquote>🆔 <code>${esc(u.id)}</code>
👤 ${esc(u.username ? '@' + u.username : u.first_name || 'no username')}
🕒 ${esc(new Date().toLocaleString())}</blockquote>
👥 Total users: <b>${allUserIds().length}</b>`;
    try{ await bot.telegram.sendMessage(CONFIG.OWNER_TG_ID, text, { parse_mode: 'HTML' }); }
    catch(e){ console.log('[new-user->owner]', e.message); }
  }

  // ---- pairs ----
  const pairsFor = (tgId) => loadJSON(PAIRS_FILE, {})[String(tgId)] || [];
  function addPair(tgId, phone, sessionName){
    const o = loadJSON(PAIRS_FILE, {});
    const k = String(tgId);
    o[k] = [...(o[k] || []), { phone, sessionName, linked: false, at: Date.now() }];
    saveJSON(PAIRS_FILE, o);
  }
  function markLinked(tgId, sessionName){
    const o = loadJSON(PAIRS_FILE, {});
    const p = (o[String(tgId)] || []).find(x => x.sessionName === sessionName);
    if(p){ p.linked = true; p.linkedAt = Date.now(); saveJSON(PAIRS_FILE, o); }
  }

  // ===================================================================
  //  SESSION DELETION  (self-service + admin "delete everybody's")
  //  Logs the WhatsApp socket out, wipes its auth folder on disk, and
  //  scrubs the pairing record so it can't reconnect or show up again.
  // ===================================================================
  function removePairRecord(sessionName){
    const all = loadJSON(PAIRS_FILE, {});
    let ownerId = null;
    for(const tgId of Object.keys(all)){
      const before = all[tgId].length;
      all[tgId] = all[tgId].filter(p => {
        if(p.sessionName === sessionName){ ownerId = tgId; return false; }
        return true;
      });
      if(all[tgId].length !== before && !all[tgId].length) delete all[tgId];
    }
    saveJSON(PAIRS_FILE, all);
    try{ saveJSON(SITE_PAIRS_FILE, sitePairs().filter(p => p.sessionName !== sessionName)); }catch(e){}
    return ownerId;
  }
  const END_FNS = ['logout', 'end']; // Baileys: logout() invalidates server-side, end() just closes locally
  async function killLiveSocket(sessionName){
    let killed = false;
    try{
      const entry = globalActiveSockets.get ? globalActiveSockets.get(sessionName) : null;
      const sock = (entry && typeof entry.updateBlockStatus === 'function') ? entry : (entry?.sock || entry?.socket || null);
      if(sock){
        for(const fn of END_FNS){
          if(typeof sock[fn] === 'function'){
            try{ await sock[fn](); killed = true; break; }catch(e){}
          }
        }
        try{ sock.ws?.close?.(); }catch(e){}
      }
    }catch(e){}
    try{ globalActiveSockets.delete && globalActiveSockets.delete(sessionName); }catch(e){}
    return killed;
  }
  function deleteSessionFiles(sessionName){
    try{ fs.rmSync(path.join(CONFIG.SESSIONS_DIR, sessionName), { recursive: true, force: true }); return true; }
    catch(e){ return false; }
  }
  async function purgeSession(sessionName){
    const ownerId = removePairRecord(sessionName);
    const killed = await killLiveSocket(sessionName);
    const filesRemoved = deleteSessionFiles(sessionName);
    return { ownerId, killed, filesRemoved };
  }

  // ---- website pairs (web.js hook) ----
  const sitePairs = () => loadJSON(SITE_PAIRS_FILE, []);
  function recordSitePair(event, data){
    const list = sitePairs();
    const existing = list.find(x => x.sessionName === data.sessionName);
    if(existing) Object.assign(existing, data, { event, updatedAt: Date.now() });
    else list.push({ event, ...data, at: Date.now(), updatedAt: Date.now() });
    saveJSON(SITE_PAIRS_FILE, list);
    return existing || list[list.length - 1];
  }
  async function notifyOwner(text){
    if(!CONFIG.OWNER_TG_ID) return;
    try{ await bot.telegram.sendMessage(CONFIG.OWNER_TG_ID, text, { parse_mode: 'HTML' }); }
    catch(e){ console.log('[web-pair->owner]', e.message); }
  }
  global.CeaserTelegram = global.CeaserTelegram || {};
  global.CeaserTelegram.notifyWebPairing = async (event, data) => {
    const record = recordSitePair(event, data);
    const done = event === 'linked';
    await notifyOwner(
`<b>${done ? '✅ WEBSITE PAIR LINKED' : '🌐 NEW WEBSITE PAIR'}</b>
<code>━━━━━━━━━━━━━━━━━━</code>
<blockquote>📱 Phone   <code>${esc(data.phone)}</code>
🆔 Session <code>${esc(record.sessionName)}</code>
📡 Status  <b>${esc(event)}</b>
🕒 Time    ${esc(new Date().toLocaleString())}</blockquote>
📊 Website pairs total: <b>${sitePairs().length}</b>`);
  };
  // Shared hooks used by the WhatsApp runtime and the separate web relay.
  global.CeaserTelegram.notifyPairing = async (event, data) => {
    const title = event === 'linked' ? '✅ WHATSAPP PAIR LINKED' : '🔑 WHATSAPP PAIRING CODE CREATED';
    await notifyOwner(`<b>${title}</b>
<blockquote>📱 Phone <code>${esc(data.phone)}</code>
🆔 Session <code>${esc(data.sessionName || '')}</code>
👤 Telegram <code>${esc(data.telegramId || 'website')}</code>
🕒 ${esc(new Date().toLocaleString())}</blockquote>`);
  };
  global.CeaserTelegram.notifyWebPayment = async data => {
    await notifyOwner(`<b>💳 WEBPAY EVENT</b>
<blockquote>🧾 Payment <code>${esc(data.paymentId || 'unknown')}</code>
👤 Customer <code>${esc(data.customerId || data.customer || 'unknown')}</code>
📱 Sessions <b>${esc(data.sessions || 0)}</b>
🛡 Risk <b>${esc(data.riskLevel || 'unknown')}</b> (${esc(data.riskScore || 0)}/100)
✅ Verified <b>${data.verified ? 'yes' : 'no'}</b></blockquote>`);
  };

  // ---- reports ----
  function addReport(ctx, text){
    const list = loadJSON(REPORTS_FILE, []);
    const r = { id: Date.now().toString(36), from: ctx.from.id, username: ctx.from.username || null, name: ctx.from.first_name || '', text, at: Date.now(), status: 'open' };
    list.push(r);
    saveJSON(REPORTS_FILE, list);
    return r;
  }
  const getReport = (id) => loadJSON(REPORTS_FILE, []).find(r => r.id === id);

  // ===================================================================
  //  UI HELPERS  (button colours: primary = blue, success = green, danger = red)
  // ===================================================================
  const B = {
    cb:   (text, data, style) => ({ text, callback_data: data, ...(style ? { style } : {}) }),
    url:  (text, url, style)  => ({ text, url, ...(style ? { style } : {}) }),
    copy: (text, value, style) => ({ text, copy_text: { text: String(value) }, ...(style ? { style } : {}) })
  };
  const kb = (rows) => ({ reply_markup: { inline_keyboard: rows } });
  const LINE = '<code>━━━━━━━━━━━━━━━━━━</code>';
  const head = (icon, title) => `<b>${icon} ${esc(title)}</b>\n${LINE}`;
  const meter = (n, max) => max === Infinity
    ? '▰'.repeat(Math.min(n, 6)) + '▱'.repeat(Math.max(6 - n, 0))
    : '▰'.repeat(Math.min(n, max)) + '▱'.repeat(Math.max(max - n, 0));
  const backRow = [B.cb('◀ Back to Home', 'home')];
  const validChannelLink = () => /^https?:\/\//i.test(CONFIG.CHANNEL_LINK || '');
  const roleOf = (ctx) => isMain(ctx) ? '👑 Main Owner' : isOwnerTg(ctx) ? '🎖 Owner' : '👤 Member';

  async function say(ctx, text, extra = {}){
    const reply = ctx.message ? { reply_parameters: { message_id: ctx.message.message_id, allow_sending_without_reply: true } } : {};
    return ctx.reply(text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...reply, ...extra });
  }
  async function show(ctx, text, extra = {}){
    const m = ctx.callbackQuery?.message;
    if(m){
      const opts = { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra };
      try{
        if(m.photo) return await ctx.editMessageCaption(text, opts);
        return await ctx.editMessageText(text, opts);
      }catch(e){
        if(/not modified/i.test(e.message || '')) return;
      }
    }
    return say(ctx, text, extra);
  }

  // ===================================================================
  //  WHATSAPP BLOCK + REPORT  ("BB")
  //  Works on every live WhatsApp session, and is remembered so sessions
  //  that connect later (or after a restart) block the same numbers.
  // ===================================================================
  const loadBlocked = () => loadJSON(BLOCK_FILE, []);
  const appliedMap = new WeakMap();   // sock -> Set(phone) already blocked on that socket

  function activeSocks(){
    const out = [];
    try{
      for(const [k, v] of globalActiveSockets.entries()){
        const sock = (v && typeof v.updateBlockStatus === 'function') ? v : (v?.sock || v?.socket || null);
        if(sock && typeof sock.updateBlockStatus === 'function') out.push({ name: typeof k === 'string' ? k : 'session', sock });
      }
    }catch(e){}
    return out;
  }
  const selfDigits = (sock) => String(sock?.user?.id || '').split(':')[0].split('@')[0].replace(/\D/g, '');

  // Reporting depends on what your Baileys fork exposes. We use it if it exists; blocking always runs.
  // v-fix4: ceaser-baileys' reportUser/reportSpam are NOT single-arg functions — calling them with
  // just the jid sends a malformed request (spam_flow becomes the string "undefined") that WhatsApp
  // quietly accepts without actually filing a report, which made this look "reported" when it wasn't.
  // Real signatures (lib/Socket/chats.js):
  //   sock.reportSpam(jid, messages = [], spamFlow = 'contact_info_report', subject?)
  //   sock.reportUser(jid, { block = true, messages = [], flow = 'contact_info_report' } = {})  -> also blocks unless block:false
  async function tryReport(sock, jid){
    if(typeof sock.reportUser === 'function'){
      await withTimeout(sock.reportUser(jid, { block: false, messages: [], flow: 'contact_info_report' }), 25000, 'report');
      return true;
    }
    if(typeof sock.reportSpam === 'function'){
      await withTimeout(sock.reportSpam(jid, [], 'contact_info_report'), 25000, 'report');
      return true;
    }
    for(const fn of ['reportJid', 'reportContact', 'report']){   // older/other Baileys forks: single-arg report call
      if(typeof sock[fn] === 'function'){ await withTimeout(sock[fn](jid), 25000, 'report'); return true; }
    }
    return false;   // this build has no report function at all
  }

  // v-fix3: Baileys' updateBlockStatus throws "Unable to resolve LID for PN JID" when a session has never seen the number.
  // Fix: ask WhatsApp for the number's LID, store the LID<->phone mapping on that session, then retry.
  async function setBlock(sock, jid, action){
    const attempt = () => withTimeout(sock.updateBlockStatus(jid, action), 25000, action);
    try{ return await attempt(); }
    catch(e1){
      const m1 = String((e1 && e1.message) || e1);
      if(!/resolve (LID|PN)/i.test(m1)) throw e1;          // a different error: show it as it is
      let lid = null;
      try{
        const r = await withTimeout(sock.onWhatsApp(jid), 15000, 'lookup');
        const x = Array.isArray(r) ? r[0] : null;
        if(x && x.exists === false) throw new Error('that number is not on WhatsApp');
        lid = x && x.lid ? x.lid : null;
      }catch(e){ if(/not on WhatsApp/.test(String(e.message))) throw e; }
      const lm = sock.signalRepository && sock.signalRepository.lidMapping;
      if(lid && lm && typeof lm.storeLIDPNMappings === 'function'){
        try{ await lm.storeLIDPNMappings([{ lid, pn: jid }]); return await attempt(); }catch(e2){ /* fall through to the LID form */ }
      }
      if(lid){
        try{ return await withTimeout(sock.updateBlockStatus(lid, action), 25000, action + ' (lid)'); }
        catch(e3){ throw new Error(m1 + ' | lid retry: ' + String((e3 && e3.message) || e3)); }
      }
      throw new Error(m1 + ' (this session has never seen the number and WhatsApp returned no LID)');
    }
  }
  async function reportOnSock(sock, phone){
    if(selfDigits(sock) === phone) return { status: 'self' };
    const jid = `${phone}@s.whatsapp.net`;
    let reported = false, reportErr = null;
    try{ reported = await tryReport(sock, jid); }catch(e){ reportErr = e.message || String(e); }
    return { status: reported ? 'reported' : 'unreported', reportErr, noReportFn: !reported && !reportErr };
  }

  async function applyReport(phone){
    const res = { sessions: 0, reported: 0, failed: 0, self: 0, noReportFn: false, errors: [] };
    for(const { name, sock } of activeSocks()){
      res.sessions++;
      try{
        const r = await reportOnSock(sock, phone);
        if(r.status === 'self') res.self++;
        else if(r.status === 'reported') res.reported++;
        if(r.noReportFn) res.noReportFn = true;
        if(r.reportErr) res.errors.push(`${name} (report): ${r.reportErr}`);
      }catch(e){ res.failed++; res.errors.push(`${name}: ${e.message || e}`); }
      await sleep(350);
    }
    return res;
  }

  async function blockOnSock(sock, phone, shouldReport = true){
    let set = appliedMap.get(sock);
    if(!set){ set = new Set(); appliedMap.set(sock, set); }
    if(selfDigits(sock) === phone){ set.add(phone); return { status: 'self' }; }
    const jid = `${phone}@s.whatsapp.net`;
    let reported = false, reportErr = null;
    if(shouldReport){
      try{ reported = await tryReport(sock, jid); }catch(e){ reportErr = e.message || String(e); }
    }
    await setBlock(sock, jid, 'block');
    set.add(phone);
    return { status: reported ? 'reported' : 'blocked', reportErr, noReportFn: !reported && !reportErr };
  }

  async function applyBlock(phone, shouldReport = true){
    const res = { sessions: 0, blocked: 0, reported: 0, failed: 0, self: 0, noReportFn: false, errors: [] };
    for(const { name, sock } of activeSocks()){
      res.sessions++;
      try{
        const r = await blockOnSock(sock, phone, shouldReport);
        if(r.status === 'self') res.self++;
        else {
          res.blocked++;
          if(r.status === 'reported') res.reported++;
          if(r.noReportFn) res.noReportFn = true;
          if(r.reportErr) res.errors.push(`${name} (report): ${r.reportErr}`);
        }
      }catch(e){ res.failed++; res.errors.push(`${name}: ${e.message || e}`); }
      await sleep(350);
    }
    return res;
  }
  async function applyUnblock(phone){
    let n = 0;
    for(const { sock } of activeSocks()){
      try{
        await setBlock(sock, `${phone}@s.whatsapp.net`, 'unblock');
        appliedMap.get(sock)?.delete(phone);
        n++;
      }catch(e){}
      await sleep(350);
    }
    return n;
  }

  // Re-applies the saved list to any session that hasn't got it yet (new pairs, reconnects, restarts)
  let sweeping = false;
  async function sweepBlocklist(){
    if(sweeping) return;
    sweeping = true;
    try{
      const list = loadBlocked();
      if(!list.length) return;
      for(const { sock } of activeSocks()){
        let set = appliedMap.get(sock);
        if(!set){ set = new Set(); appliedMap.set(sock, set); }
        for(const b of list){
          if(set.has(b.phone)) continue;
          try{ await blockOnSock(sock, b.phone); }catch(e){ continue; }
          await sleep(350);
        }
      }
    } finally { sweeping = false; }
  }
  setInterval(()=> sweepBlocklist().catch(()=>{}), 60 * 1000);
  setTimeout(()=> sweepBlocklist().catch(()=>{}), 20 * 1000);

  // ===================================================================
  //  HOME DASHBOARD + TYPING ANIMATION
  // ===================================================================
  function homeParts(ctx){
    const used = pairsFor(ctx.from.id).length;
    const cap = capFor(ctx);
    const live = globalActiveSockets ? globalActiveSockets.size : 0;
    const users = allUserIds().length;
    const today = allUsers().filter(u => Date.now() - u.since < 86400000).length;
    const pad = (a, b) => `${a}`.padEnd(10) + '│ ' + b;
    const table = `<pre>┌──────────┬──────────────────┐
│ ${pad('Users', String(users).padEnd(16))} │
├──────────┼──────────────────┤
│ ${pad('Live', String(live).padEnd(16))} │
├──────────┼──────────────────┤
│ ${pad('Slots', (used + '/' + capTxt(cap)).padEnd(16))} │
├──────────┼──────────────────┤
│ ${pad('Today', ('+' + today + ' users').padEnd(16))} │
└──────────┴──────────────────┘</pre>`;
    const bullets = [
      '🔗 <b>PAIR</b> · link your WhatsApp',
      '📱 <b>MANAGE</b> · your numbers & sessions',
      '💫 <b>BUY</b> · get the bot base',
      '🆘 <b>HELP</b> · support & reports'
    ];
    const foot = `\n🎚 Access  <b>${roleOf(ctx)}</b>\n👑 Owner  ${esc(OWNER_HANDLE)}\n\n<i>tap a button below 👇</i>`;
    return { table, bullets, foot };
  }
  function homeFrames(ctx){
    const { table, bullets, foot } = homeParts(ctx);
    const title = `<b>🚀 ${esc(CONFIG.BOT_NAME)} · PAIR CENTER</b>`;
    const welcome = (n) => `👋 Welcome, <b>${n}</b>!`;
    const full = `${title}\n\n${welcome('{NAME}')}\n\n${table}\n\n${bullets.map(b => '• ' + b).join('\n')}\n${foot}`;
    return { full, title, welcome, table, bullets, foot };
  }

  // Sends the banner (video/photo if configured) then "types" the dashboard in by editing it.
  async function sendHomeAnimated(ctx){
    const name = esc(ctx.from.first_name || ctx.from.username || 'friend');
    const raw = String(ctx.from.first_name || ctx.from.username || 'friend');
    const f = homeFrames(ctx);
    const CUR = '▌';
    const kbd = { ...homeKb(ctx) };
    ctx.sendChatAction('typing').catch(()=>{});

    // 1) first frame: banner + blinking cursor (no buttons yet)
    const first = await sendBanner(ctx, `${f.title}\n\n👋 ${CUR}`, replyTo(ctx));
    if(!first){ return sendHome(ctx); }
    const chatId = first.chat.id, msgId = first.message_id;
    const isMedia = !!(first.photo || first.video || first.animation);
    let last = '';
    const edit = async (text, extra = {}) => {
      if(text === last) return;
      last = text;
      try{
        const opts = { parse_mode: 'HTML', ...extra };
        if(isMedia) await bot.telegram.editMessageCaption(chatId, msgId, undefined, text, opts);
        else await bot.telegram.editMessageText(chatId, msgId, undefined, text, { link_preview_options: { is_disabled: true }, ...opts });
      }catch(e){
        if(/retry after (\d+)/i.test(e.message || '')){ await sleep(Number(RegExp.$1) * 1000 + 200); }
        else if(!/not modified/i.test(e.message || '')) console.log('[type-anim]', e.message);
      }
    };

    // 2) type "Welcome, <name>!" in chunks
    const chars = [...raw];
    const step = Math.max(1, Math.ceil(chars.length / 3));
    await edit(`${f.title}\n\n👋 Welcome,${CUR}`); await sleep(500);
    for(let i = step; i < chars.length; i += step){
      await edit(`${f.title}\n\n👋 Welcome, <b>${esc(chars.slice(0, i).join(''))}</b>${CUR}`);
      await sleep(450);
    }
    const head2 = `${f.title}\n\n${f.welcome(name)}`;
    await edit(head2); await sleep(500);

    // 3) table pops in
    await edit(`${head2}\n\n${f.table}`); await sleep(650);

    // 4) bullets write in line by line
    let body = `${head2}\n\n${f.table}\n`;
    for(let i = 0; i < f.bullets.length; i++){
      body += `\n• ${f.bullets[i]}`;
      await edit(body + ` ${CUR}`); await sleep(550);
    }

    // 5) footer + buttons appear
    await edit(`${body}\n${f.foot}`, kbd);
    return first;
  }

  // ===================================================================
  //  NATIVE RICH MESSAGES  (Telegram Bot API 10.1+ : real <table>, 10.3+ : buttons inside the message)
  //  sendRichMessage / editMessageText{rich_message}. Falls back automatically to the older look
  //  if the Bot API in use does not know these methods.
  // ===================================================================
  const CUR = '▌';
  const richApi = (method, payload) => bot.telegram.callApi(method, payload);
  const richBody = (blocks) => ({ blocks, skip_entity_detection: true });
  const bannerSrc = () => {
    const v = CONFIG.TG_IMAGE || process.env.TG_IMAGE || '';
    return v || null;                           // https URL or Telegram file_id
  };

  // inline_keyboard rows -> rich button blocks (one block per row, centred)
  function richButtonBlocks(rows){
    return rows.map(row => ({
      type: 'buttons', align: 'center',
      buttons: row.slice(0, 8).map(b => ({
        text: b.text,
        ...(b.callback_data ? { callback_data: b.callback_data } : {}),
        ...(b.url ? { url: b.url } : {}),
        ...(b.style ? { style: b.style } : {})
      }))
    }));
  }
  const cell = (text, bold) => ({ text: bold ? { type: 'bold', text } : text, align: 'left', valign: 'middle' });

  // o: { name, typing, table, bullets, footer, buttons }
  function richHomeBlocks(ctx, o = {}){
    const full = o.full === true;
    const nameFull = String(ctx.from.first_name || ctx.from.username || 'friend');
    const name = o.name === undefined ? nameFull : o.name;
    const used = pairsFor(ctx.from.id).length;
    const cap = capFor(ctx);
    const live = globalActiveSockets ? globalActiveSockets.size : 0;
    const users = allUserIds().length;
    const today = allUsers().filter(u => Date.now() - u.since < 86400000).length;
    const blocks = [];
    const img = bannerSrc();
    if(img) blocks.push({ type: 'photo', photo: { type: 'photo', media: img } });
    blocks.push({ type: 'paragraph', text: { type: 'bold', text: `🚀 ${CONFIG.BOT_NAME} · PAIR CENTER` } });
    if(o.typing === 'hello'){
      blocks.push({ type: 'paragraph', text: `👋 Welcome,${CUR}` });
      return blocks;
    }
    blocks.push({ type: 'paragraph', text: ['👋 Welcome, ', { type: 'bold', text: name }, o.typing === 'name' ? CUR : '!'] });
    if(o.typing === 'name') return blocks;
    if(full || o.table){
      blocks.push({ type: 'table', is_bordered: true, cells: [
        [cell('Users'), cell(String(users), true)],
        [cell('Live sessions'), cell(String(live), true)],
        [cell('Your slots'), cell(`${used}/${capTxt(cap)}`, true)],
        [cell('Today'), cell(`+${today} users`, true)]
      ] });
    }
    const bullets = [
      ['🔗 ', 'PAIR', ' · link your WhatsApp'],
      ['📱 ', 'MANAGE', ' · your numbers & sessions'],
      ['💫 ', 'BUY', ' · get the bot base'],
      ['🆘 ', 'HELP', ' · support & reports']
    ];
    const nBullets = full ? bullets.length : (o.bullets || 0);
    bullets.slice(0, nBullets).forEach((b, i) => {
      const last = !full && i === nBullets - 1 && !o.footer;
      blocks.push({ type: 'paragraph', text: ['• ', b[0], { type: 'bold', text: b[1] }, b[2], last ? ` ${CUR}` : ''] });
    });
    if(full || o.footer){
      blocks.push({ type: 'paragraph', text: [`🎚 Access  `, { type: 'bold', text: roleOf(ctx) }, `\n👑 Owner  ${OWNER_HANDLE}`] });
      blocks.push({ type: 'paragraph', text: { type: 'italic', text: 'tap a button below 👇' } });
    }
    return blocks;
  }

  // Edits an existing message into the final home screen (buttons inside; inline keyboard as fallback)
  async function richRenderHome(ctx, chatId, msgId){
    const kbRows = homeKb(ctx).reply_markup.inline_keyboard;
    const base = richHomeBlocks(ctx, { full: true });
    try{
      await richApi('editMessageText', { chat_id: chatId, message_id: msgId, rich_message: richBody([...base, ...richButtonBlocks(kbRows)]) });
    }catch(e){
      if(/not modified/i.test(e.message || '')) return;
      console.log('[rich buttons→inline kb]', e.message);
      await richApi('editMessageText', { chat_id: chatId, message_id: msgId, rich_message: richBody(base), reply_markup: { inline_keyboard: kbRows } });
    }
  }

  async function sendHomeRichAnimated(ctx){
    ctx.sendChatAction('typing').catch(()=>{});
    const raw = [...String(ctx.from.first_name || ctx.from.username || 'friend')];
    // 1) first message: banner + title + typing cursor  (throws if rich messages are unsupported -> caller falls back)
    const first = await richApi('sendRichMessage', {
      chat_id: ctx.chat.id,
      rich_message: richBody(richHomeBlocks(ctx, { typing: 'hello' })),
      ...replyTo(ctx)
    });
    const chatId = ctx.chat.id, msgId = first.message_id;
    const edit = async (opts) => {
      try{ await richApi('editMessageText', { chat_id: chatId, message_id: msgId, rich_message: richBody(richHomeBlocks(ctx, opts)) }); }
      catch(e){
        const m = /retry after (\d+)/i.exec(e.message || '');
        if(m) await sleep(Number(m[1]) * 1000 + 200);
        else if(!/not modified/i.test(e.message || '')) console.log('[rich-type]', e.message);
      }
    };
    await sleep(500);
    // 2) the name is typed out
    const step = Math.max(1, Math.ceil(raw.length / 4));
    for(let i = step; i < raw.length; i += step){
      await edit({ typing: 'name', name: raw.slice(0, i).join('') });
      await sleep(450);
    }
    await edit({ name: raw.join('') }); await sleep(500);
    // 3) the table pops in
    await edit({ table: true }); await sleep(700);
    // 4) bullets write in one by one
    for(let n = 1; n <= 4; n++){ await edit({ table: true, bullets: n }); await sleep(550); }
    // 5) footer + buttons
    await edit({ table: true, bullets: 4, footer: true }); await sleep(450);
    await richRenderHome(ctx, chatId, msgId).catch(e => console.log('[rich-final]', e.message));
    return first;
  }

  // ===================================================================
  //  TEMPLATES
  // ===================================================================
  const T = {
    home: (ctx, opts = {}) => {
      const name = esc(ctx.from.first_name || ctx.from.username || 'friend');
      return homeFrames(ctx).full.replace('{NAME}', () => name);
    },

    gate: (list) => {
      const rows = list.map(c => `${c.joined ? '🟢' : '🔴'} ${esc(String(c.name).slice(0, 30))} — <i>${c.joined ? 'Joined' : 'Pending'}</i>`).join('\n');
      return `<b>⚠️ Join all required channels before using this bot.</b>\n\n<blockquote><b>📣 Required Channels</b>  ·  <b>🗄 Status</b>\n${rows}</blockquote>\n<i>Tap each button, join, then press “I have joined all”.</i>`;
    },

    pairAsk: (used, cap) => `${head('📲', 'Pair WhatsApp')}
Send your number with country code — digits only, no <code>+</code> or spaces.

<blockquote>Example  <code>234xxxxxxxxxx</code></blockquote>
🔑 Your code will be <b>CEASERMD</b> (auto-falls back to a random code if WhatsApp rejects it).
🎟 Slots: <b>${used}</b> used of <b>${capTxt(cap)}</b>

<i>Send /cancel to stop.</i>`,

    pairLimit: (n) => `${head('🚫', 'Pair limit reached')}
You've used <b>${n}/${MAX_PAIRS}</b> slots on this Telegram account.

Need more? Message ${esc(OWNER_HANDLE)}.`,

    pairWorking: (phone) => `${head('⏳', 'Generating your code')}
<blockquote>📱 <code>${esc(phone)}</code>
⌛ About 6 seconds…</blockquote>`,

    pairDone: (sessionName, phone, display) => `${head('🎉', 'Code ready')}
<blockquote>📱 Number  <code>${esc(phone)}</code>
🆔 Session  <code>${esc(sessionName)}</code></blockquote>
🔑 <b>Your code</b>
<code>${esc(display)}</code>

<b>How to link</b>
1️⃣ Open WhatsApp → <b>Settings</b>
2️⃣ <b>Linked Devices</b> → <b>Link a Device</b>
3️⃣ Tap <b>Link with phone number</b>
4️⃣ Enter the code above

⏱ <i>Expires in 60 seconds. If it fails, run /pair again.</i>`,

    pairFail: (err) => `${head('💥', 'Pairing failed')}
<blockquote>❌ <code>${esc(err)}</code></blockquote>
• Wait 10 seconds and try again
• Double-check the number
• A random fallback code is used automatically`,

    linked: (phone) => `${head('✅', 'WhatsApp linked')}
<blockquote>📱 <code>${esc(phone)}</code> is online.</blockquote>
Send <code>${esc(CONFIG.PREFIX)}menu</code> on WhatsApp to begin.`,

    mine: (list, cap) => list.length
      ? `${head('📱', `Your numbers · ${list.length}/${capTxt(cap)}`)}
<blockquote>${list.map((p, i) => `${i + 1}. <code>${esc(p.phone)}</code>  ${p.linked ? '🟢 linked' : '🟡 waiting'}  · ${esc(new Date(p.at).toLocaleDateString())}`).join('\n')}</blockquote>`
      : `${head('📭', 'No numbers yet')}
You haven't paired a WhatsApp number. Tap <b>Pair WhatsApp</b> to add one.`,

    help: (ctx) => `${head('📖', 'Command index')}
<blockquote>/start — open the home panel
/pair — link a WhatsApp number
/mysessions — your paired numbers (tap 🗑 to delete one)
/deletemine &lt;number&gt; — delete one of your paired numbers
/report — send an issue to the owner
/cancel — stop the current action</blockquote>${isOwnerTg(ctx) ? `
	    <b>🎖 Owner</b>
	<blockquote>/gstatus &lt;link&gt; — post link + thumbnail to all WhatsApp groups
	/status &lt;link&gt; — alias for /gstatus
	/broadcast — message all users
	/stats — live stats
/users — list everyone who has started the bot
/bb &lt;number&gt; — report + block on all sessions
/unbb &lt;number&gt; — unblock everywhere
/bblist — blocklist</blockquote>` : ''}${isMain(ctx) ? `
<b>👑 Main owner</b>
<blockquote>/downloadsession · /downloadallsessions
/deletesession &lt;name-or-phone&gt; — delete anyone's session
/addowner &lt;id&gt; · /delowner &lt;id&gt; · /owners</blockquote>` : ''}
📲 On WhatsApp use <code>${esc(CONFIG.PREFIX)}menu</code> for the full list.`,

    reportAsk: () => `${head('🚩', 'Report an issue')}
Describe the problem in one message.

<blockquote><i>Example: pairing code expires before I can type it</i></blockquote>
<i>Send /cancel to stop.</i>`,

    reportSent: (id) => `${head('✅', 'Report received')}
<blockquote>Ticket  <code>#${esc(id)}</code></blockquote>
Sent to ${esc(OWNER_HANDLE)}. They'll reach out if they need more info.`,

    gstatusDelayAsk: (cur) => `${head('⏱️', 'G-Status delay')}
How long should I wait between each group?
<blockquote>Now  <b>${esc(cur)}s</b> per group</blockquote>
Tap a speed below, or choose <b>Custom</b> and type any number (e.g. <code>0.5</code>).
<i>Very fast speeds can get a number rate-limited by WhatsApp.</i>`,

    gstatusLinkAsk: (d) => `${head('🖼️', 'Group status broadcast')}
<blockquote>⏱️ Delay  <b>${esc(d === undefined ? 1 : d)}s</b> per group</blockquote>
Send the link you want to post to every WhatsApp group on every live session.

<blockquote>Example  <code>https://example.com/promo</code></blockquote>
<i>The thumbnail is picked automatically from the link. /cancel to stop.</i>`,

    gstatusWorking: (link, groups) => `${head('📤', 'Posting group status')}
<blockquote>🔗 <code>${esc(link)}</code>
👥 Groups found  <b>${groups}</b></blockquote>
<i>Sending through every live WhatsApp session…</i>`,

    gstatusDone: (r) => `${head('✅', 'Group status complete')}
<blockquote>📤 Sent  <b>${r.sent}</b>
👥 Groups found  <b>${r.groups}</b>
🟢 Sessions used  <b>${r.sessions}</b>
⚠️ Failed  <b>${r.failed}</b></blockquote>${r.errors.length ? `
<b>Details</b>
<blockquote>${r.errors.slice(0, 5).map(e => `• ${esc(String(e).slice(0, 150))}`).join('\n')}</blockquote>` : ''}`,

    reportOwner: (r) => `${head('🚩', `New report #${r.id}`)}
<blockquote>👤 ${esc(r.username ? '@' + r.username : r.name || r.from)}
🆔 <code>${esc(r.from)}</code>
🕒 ${esc(new Date(r.at).toLocaleString())}</blockquote>
💬 ${esc(r.text)}`,

    replyAsk: (r) => `${head('↩️', `Reply to #${r.id}`)}
<blockquote>👤 ${esc(r.username ? '@' + r.username : r.name || r.from)}
🆔 <code>${esc(r.from)}</code></blockquote>
Send the message — it goes to <b>this person only</b>, nobody else.
<i>/cancel to stop.</i>`,

    replySent: (r) => `${head('✅', 'Reply sent')}
<blockquote>👤 ${esc(r.username ? '@' + r.username : r.name || r.from)}
🆔 <code>${esc(r.from)}</code></blockquote>
Only that one user received it.`,

    replyToUser: (r) => `${head('↩️', `Reply to your report #${r.id}`)}`,

    stats: () => {
      const tgPairs = Object.values(loadJSON(PAIRS_FILE, {})).reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0);
      const recent = sitePairs().slice(-5).reverse().map((p, i) => `${i + 1}. <code>${esc(p.phone)}</code> · ${esc(p.event)}`).join('\n');
      return `${head('📊', `${CONFIG.BOT_NAME} · Live stats`)}
<blockquote>🟢 Sessions live  <b>${globalActiveSockets.size}</b>
👥 Telegram users  <b>${allUserIds().length}</b>
🔗 Telegram pairs  <b>${tgPairs}</b>
🌐 Website pairs  <b>${sitePairs().length}</b>
🚫 Blocked numbers  <b>${loadBlocked().length}</b>
🎖 Co-owners  <b>${coOwners().length}</b>
🚩 Open reports  <b>${loadJSON(REPORTS_FILE, []).filter(r => r.status === 'open').length}</b>
🎟 User pair cap  <b>${MAX_PAIRS}</b> (owners unlimited)</blockquote>
${recent ? `<b>Latest website pairs</b>\n${recent}` : '<i>No website pairings yet.</i>'}`;
    },

    usersPanel: (page, perPage) => {
      const list = allUsers();
      const total = list.length;
      const pages = Math.max(1, Math.ceil(total / perPage));
      page = Math.min(Math.max(page, 0), pages - 1);
      const slice = list.slice(page * perPage, page * perPage + perPage);
      const rows = slice.map((u, i) => `${page * perPage + i + 1}. <code>${esc(u.id)}</code> ${u.username ? '· @' + esc(u.username) : '· <i>no username</i>'}${u.name ? ' · ' + esc(u.name) : ''} · ${esc(new Date(u.since).toLocaleDateString())}`).join('\n');
      return { text: `${head('👥', `Bot users · ${total}`)}
${total ? `<blockquote>${rows}</blockquote>\n<i>Page ${page + 1} of ${pages}</i>` : '<i>Nobody has started the bot yet.</i>'}`, page, pages };
    },

    bcAsk: () => `${head('📣', 'Broadcast')}
Send the message for every user of the bot. Basic HTML works: <code>&lt;b&gt;</code> <code>&lt;i&gt;</code> <code>&lt;code&gt;</code>.

<i>You'll get a preview before it goes out. /cancel to stop.</i>`,

    bcDone: (ok, total) => `${head('✅', 'Broadcast sent')}
<blockquote>📬 Delivered  <b>${ok}</b>
👥 Total users  <b>${total}</b></blockquote>`,

    bbPanel: () => {
      const list = loadBlocked();
      return `${head('🚫', 'BB · Report + Block')}
  Send a number, choose how many sessions to use, and they will all report first; after reporting finishes, they will all block it. New sessions pick up the list automatically.

<blockquote>🟢 Sessions live  <b>${activeSocks().length}</b>
🚫 Numbers on list  <b>${list.length}</b></blockquote>
${list.length ? list.slice(-8).reverse().map(b => `• <code>${esc(b.phone)}</code>`).join('\n') : '<i>List is empty.</i>'}`;
    },

    bbAsk: () => `${head('🚫', 'Block and report a number')}
Send the number with country code — digits only.

<blockquote>Example  <code>2347066248340</code></blockquote>
<i>/cancel to stop.</i>`,

    bbSessionsAsk: () => `${head('🧩', 'Sessions to use')}
How many live sessions should process this number?

<blockquote>Enter a whole number, or send <code>2</code> for the default.</blockquote>
<i>Those sessions report first; after all reports finish, they block. /cancel to stop.</i>`,

    bbReportAsk: () => `${head('🚩', 'Report count')}
How many report attempts should be made for this number?

<blockquote>Enter a whole number from <code>1</code> to <code>30</code>.</blockquote>
<i>/cancel to stop.</i>`,

    bbBlockAsk: () => `${head('🚫', 'Block count')}
How many block actions should be made for this number?

<blockquote>Enter a whole number from <code>1</code> to <code>30</code>.</blockquote>
<i>/cancel to stop.</i>`,

    unbbAsk: () => `${head('♻', 'Unblock a number')}
Send the number with country code — digits only.

<blockquote>Example  <code>2347066248340</code></blockquote>
<i>/cancel to stop.</i>`,

    unbbCountAsk: () => `${head('♻', 'Unblock count')}
How many unblock actions should be made for this number?

<blockquote>Enter a whole number from <code>1</code> to <code>30</code>.</blockquote>
<i>/cancel to stop.</i>`,

    unbbSessionsAsk: () => `${head('🧩', 'Sessions to use')}
How many live sessions should unblock this number?

<blockquote>Enter a whole number, or send <code>2</code> for the default.</blockquote>
<i>/cancel to stop.</i>`,

    bbResult: (phone, r) => `${head('🚫', 'BB complete')}
<blockquote>📱 Number  <code>${esc(phone)}</code>
🟢 Sessions reached  <b>${r.sessions}</b>${r.batches !== undefined ? `\n🧩 Batches used  <b>${r.batches}</b> (up to ${r.batchSize} sessions each)` : ''}
🚫 Blocks succeeded  <b>${r.blocked}</b>
♻ Unblocks completed  <b>${r.unblocked || 0}</b>
🚩 Reports succeeded  <b>${r.reported}</b>${r.unreported ? `\n⚪ Reports unavailable  <b>${r.unreported}</b>` : ''}
⚠️ Failed actions  <b>${r.failed}</b>${r.self ? `\n🙋 Skipped (own number)  <b>${r.self}</b>` : ''}
📊 Actions processed  <b>${r.processed}/${r.total}</b></blockquote>
${r.sessions === 0 ? '<i>No live sessions right now — saved, and it applies automatically as sessions come online.</i>\n' : ''}${r.noReportFn && r.reported === 0 ? '<i>This Baileys build has no report function yet — blocked only.</i>\n' : ''}${r.errors.length ? `<b>Details</b>\n<blockquote>${r.errors.slice(0, 6).map(e => `• ${esc(String(e).slice(0, 200))}`).join('\n')}</blockquote>\n` : ''}💾 Saved to the blocklist.`,

    ownersPanel: () => {
      const list = coOwners();
      return `${head('👥', 'Owners')}
<blockquote>👑 Main  <code>${esc(mainId() || 'not set')}</code>
${list.length ? list.map((o, i) => `🎖 ${i + 1}. <code>${esc(o.id)}</code>${o.name ? ' · ' + esc(o.name) : ''}`).join('\n') : '<i>No co-owners yet.</i>'}</blockquote>
Co-owners get: broadcast, stats, BB and unlimited pairs. They <b>cannot</b> download sessions.`;
    },

    askOwnerId: () => `${head('➕', 'Add co-owner')}
Send their Telegram numeric ID.

<i>They can get it from @userinfobot. /cancel to stop.</i>`
  };

  // ===================================================================
  //  KEYBOARDS
  // ===================================================================
  function homeKb(ctx){
    const rows = [
      [B.cb('🔗 Pair WhatsApp', 'pair', 'success'), B.cb('📱 My Numbers', 'mine', 'primary')],
      [B.cb(BASE_PRICE_STARS === 0 ? '📦 Download Base' : '💫 Buy Base', 'buy_base', 'success')],
      [B.cb('📖 Help', 'help', 'primary'), B.cb('🚩 Report', 'report', 'danger')]
    ];
    if(validChannelLink()) rows.push([B.url('📢 Channel', CONFIG.CHANNEL_LINK, 'primary')]);
    if(isOwnerTg(ctx)){
      rows.push([B.cb('🖼️ G-Status', 'gstatus', 'primary'), B.cb('📣 Broadcast', 'bc', 'primary')]);
      rows.push([B.cb('📊 Stats', 'stats', 'primary'), B.cb('👥 Bot Users', 'users', 'primary')]);
      rows.push([B.cb('🚫 BB · Report + Block', 'bb', 'danger')]);
    }
    if(isMain(ctx)){
      rows.push([B.cb('🔐 Sessions', 'sessions', 'danger'), B.cb('👥 Owners', 'owners', 'success')]);
    }
    return kb(rows);
  }

  // ===================================================================
  //  FORCE-JOIN  – CONFIG.REQUIRED_CHANNELS  (bot must be admin in each)
  // ===================================================================
  const joinedCache = new Map();
  const JOIN_TTL = 5 * 60 * 1000;
  const warnedChannels = new Set();
  const fjSleep = (ms) => new Promise(r => setTimeout(r, ms));

  // ┌──────────────────────────────────────────────────────────────┐
  // │  FORCE_JOIN / FORCE_JOIN_CHANNEL / FORCE_JOIN_GROUP          │
  // │  are read from the environment first. Separate entries with  │
  // │  commas; public links, @usernames, and private links with a  │
  // │  numeric chat id are supported.                              │
  // └──────────────────────────────────────────────────────────────┘
  const DEFAULT_F_JOIN = [
    'https://t.me/we_are_kurritians',
    'https://t.me/kurix_techs',
    'https://t.me/lordceaser_updates',
  ]; // Legacy fallback - bot MUST be admin in each

  const disabledJoinValue = (value) => ['none', 'false', '0', 'disable', 'off'].includes(String(value || '').trim().toLowerCase());
  function parseJoinValue(value){
    if(Array.isArray(value)) return value;
    if(value && typeof value === 'object') return [value];
    if(typeof value !== 'string') return [];
    const raw = value.trim();
    if(!raw) return [];
    if(disabledJoinValue(raw)) return [raw];
    if(raw.startsWith('[') || raw.startsWith('{')){
      try{
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [parsed];
      }catch(e){ /* fall through to comma-separated parsing */ }
    }
    return raw.split(',').map(s => s.trim()).filter(Boolean);
  }

  const F_JOIN = (() => {
    const envValue = process.env.FORCE_JOIN ?? process.env.FORCE_JOIN_CHANNEL ?? process.env.FORCE_JOIN_GROUP ?? process.env.VOICE_JOIN_CHANNEL ?? process.env.VOICE_JOIN_GROUP;
    if(envValue !== undefined){
      const parsed = parseJoinValue(envValue);
      return parsed.length === 1 && disabledJoinValue(parsed[0]) ? [] : parsed;
    }
    const configured = parseJoinValue(CONFIG.REQUIRED_CHANNELS);
    if(configured.length) return configured[0] && disabledJoinValue(configured[0]) ? [] : configured;
    return DEFAULT_F_JOIN;
  })();

  const requiredChannels = () => {
    let raw = CONFIG.REQUIRED_CHANNELS || [];
    // If it's a string (from .env FORCE_JOIN), split by comma
    if(typeof raw === 'string'){
      raw = raw.split(',').map(s => s.trim()).filter(Boolean);
    }
    // If env var is literally "none" or empty, disable force-join
    if(raw.length === 1 && ['none','false','0','disable','off'].includes(String(raw[0]).toLowerCase())) return [];
    return raw.map(x => String(x).trim()).filter(Boolean);
  };

  // turn any F_JOIN entry into { chat, link, name }
  function normJoin(e){
    const o = (e && typeof e === 'object') ? { ...e } : { link: String(e).trim() };
    let link = String(o.link || '').trim();
    let chat = o.chat || null;
    if(!chat && /^@\w+$/.test(link)){ chat = link; link = `https://t.me/${link.slice(1)}`; }
    if(!chat){
      const m = link.match(/t\.me\/(?!\+|joinchat\/)([A-Za-z0-9_]{4,})\/?(?:\?.*)?$/i);
      if(m) chat = '@' + m[1];
    }
    if(!link && chat && typeof chat === 'string' && chat.startsWith('@')) link = `https://t.me/${chat.slice(1)}`;
    if(!link && CONFIG.CHANNEL_LINK) link = CONFIG.CHANNEL_LINK;
    return { chat, link, name: o.name || '' };
  }
  const joinList = () => {
    const src = F_JOIN.length ? F_JOIN : requiredChannels();
    if(!src.length) return [];
    return src.map(normJoin).filter(c => c.chat || c.link);
  };

  const titleCache = new Map();
  async function nameOf(ch){
    if(ch.name) return ch.name;
    const key = String(ch.chat || ch.link);
    if(titleCache.has(key)) return titleCache.get(key);
    let t = key.replace(/^https?:\/\/t\.me\//i, '@');
    if(ch.chat){ try{ const c = await bot.telegram.getChat(ch.chat); t = c.title || t; }catch(e){} }
    titleCache.set(key, t);
    return t;
  }

  // full per-channel status for one user -> [{ chat, link, name, joined }]
  async function joinStatus(userId){
    // checked in parallel; if a channel can't be verified the user counts as NOT joined
    return Promise.all(joinList().map(async (ch) => {
      let joined = false;
      if(ch.chat){
        try{
          const m = await bot.telegram.getChatMember(ch.chat, userId);
          joined = ['member', 'administrator', 'creator'].includes(m.status) || (m.status === 'restricted' && m.is_member === true);
        }catch(e){
          const k = String(ch.chat);
          if(!warnedChannels.has(k)){ warnedChannels.add(k); console.log(`⚠️ [force-join] can't check ${k}: ${e.message} — make the bot an ADMIN there.`); }
        }
      }else{
        const k = String(ch.link);
        if(!warnedChannels.has(k)){ warnedChannels.add(k); console.log(`⚠️ [force-join] ${k} is a private invite link — add "chat: -100…" to its F_JOIN entry so it can be verified.`); }
      }
      return { ...ch, name: await nameOf(ch), joined };
    }));
  }

  async function missingChannels(userId, force = false){
    if(!joinList().length) return [];
    const missing = (await joinStatus(userId)).filter(c => !c.joined);
    if(!missing.length) joinedCache.set(userId, Date.now());
    return missing;
  }

  const gateKb = (list) => kb([
    ...list.filter(c => /^https?:\/\//i.test(c.link || '')).map(c => [c.joined
      ? B.url(`✅ ${String(c.name).slice(0, 40)}`, c.link, 'success')
      : B.url(`📣 ${String(c.name).slice(0, 40)}`, c.link, 'danger')]),
    [B.cb('✅ I have joined all', 'verify', 'success')]
  ]);

  // ---------- start banner (fixed UTF-8, no fire effect to avoid 400) ----------
  const FIRE_EFFECT = null; // disabled - was causing 400 Bad Request
  let startVideoId = null;
  const startVideo = () => {
    if(startVideoId) return startVideoId;
    const v = process.env.TG_VIDEO || CONFIG.TG_VIDEO || '';
    if(!v) return null;
    if(!/^https?:\/\//i.test(v) && fs.existsSync(v)) return { source: fs.createReadStream(v) };
    return v;                                   // URL or Telegram file_id
  };
  async function sendBanner(ctx, text, extra = {}, effect = false){
    // Ensure text is valid UTF-8, strip any bad bytes
    try{ text = Buffer.from(String(text), 'utf8').toString('utf8'); }catch{}
    // Remove any null bytes or invalid chars that cause 400
    text = String(text).replace(/\u0000/g, '').replace(/\x00/g, '');
    const base = { parse_mode: 'HTML', ...extra };
    const optSets = [base]; // no message_effect_id to avoid 400
    const attempts = [];
    if(startVideo()) attempts.push(o => ctx.replyWithVideo(startVideo(), { caption: text, supports_streaming: true, ...o }));
    if(CONFIG.TG_IMAGE) attempts.push(o => ctx.replyWithPhoto(CONFIG.TG_IMAGE, { caption: text, ...o }));
    attempts.push(o => ctx.reply(text, { link_preview_options: { is_disabled: true }, ...o }));
    for(const send of attempts){
      for(const o of optSets){
        try{
          const r = await send(o);
          if(r?.video?.file_id) startVideoId = r.video.file_id;
          return r;
        }catch(e){ console.log('[banner]', e.message); }
      }
    }
  }
  const replyTo = (ctx) => ctx.message ? { reply_parameters: { message_id: ctx.message.message_id, allow_sending_without_reply: true } } : {};
  const sendGate = (ctx, list) => sendBanner(ctx, T.gate(list), { ...replyTo(ctx), ...gateKb(list) }, true);

  // REMOVED Analyzing animation - direct start
  async function playStartAnimation(ctx){ return null; }

  // ===================================================================
  //  MIDDLEWARE: private only, logging, force-join gate
  // ===================================================================
  bot.use(async (ctx, next)=>{
    if(ctx.chat && ctx.chat.type !== 'private') return;
    if(!ctx.from) return next();
    console.log(`📩 [TG] @${ctx.from.username || ctx.from.first_name} → ${ctx.message?.text || ctx.callbackQuery?.data || 'update'}`);
    const isStart = /^\/start(@\w+)?(\s|$)/i.test(ctx.message?.text || '');
    if(ctx.callbackQuery?.data === 'verify' || (isOwnerTg(ctx) && process.env.OWNER_BYPASS_JOIN === 'true') || isStart){   // /start runs its own animation + gate
      if(rememberUser(ctx)) alertNewUser(ctx).catch(()=>{});
      return next();
    }
    const missing = await missingChannels(ctx.from.id);
    if(missing.length){
      if(ctx.callbackQuery) await ctx.answerCbQuery('Join the channels first 🔒', { show_alert: true }).catch(()=>{});
      await sendGate(ctx, await joinStatus(ctx.from.id));
      return;
    }
    if(rememberUser(ctx)) alertNewUser(ctx).catch(()=>{});
    return next();
  });

  if(!process.listenerCount('unhandledRejection')) process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', (e && e.message) || e));
  bot.catch((err, ctx)=> console.error(`[TG error] ${ctx?.updateType}:`, err.message));

  // ===================================================================
  //  STATE + GUARDS
  // ===================================================================
  const awaiting = new Map();          // userId -> current interactive step
  const bbPending = new Map();         // userId -> { phone, sessionCount, reportCount }
  const pendingBroadcast = new Map();
  const pendingReply = new Map();      // ownerId -> { targetId, reportId } (targeted reply to ONE reporter)
  const pairCooldown = new Map();
  const deny = async (ctx, msg) => {
    if(ctx.callbackQuery) await ctx.answerCbQuery(msg, { show_alert: true }).catch(()=>{});
    else await say(ctx, `⛔ <b>${esc(msg)}</b>`);
    return false;
  };
  const ownerOnly = async (ctx) => isOwnerTg(ctx) ? true : deny(ctx, 'Owners only');
  const mainOnly  = async (ctx) => isMain(ctx) ? true : deny(ctx, 'Main owner only');
  const argsOf = (ctx) => (ctx.message?.text || '').replace(/^\/\w+(@\w+)?\s*/i, '').trim();

  // ===================================================================
  //  HOME / START / HELP / CANCEL / VERIFY
  // ===================================================================
  async function sendHome(ctx){
    return sendBanner(ctx, T.home(ctx), { ...replyTo(ctx), ...homeKb(ctx) }, true);
  }

  bot.start(async (ctx)=>{
    awaiting.delete(ctx.from.id);
    try{
      const list = await joinStatus(ctx.from.id);
      if(list.some(c => !c.joined)){
        await sendGate(ctx, list);
      }else{
        joinedCache.set(ctx.from.id, Date.now());
        try{ await sendHomeRichAnimated(ctx); }
        catch(e){ console.log('[rich-start fallback]', e.message); await sendHomeAnimated(ctx); }
      }
    }catch(e){ console.error('/start', e.message); try{ await sendHome(ctx); }catch{} }
  });
  bot.action('home', async (ctx)=>{
    await ctx.answerCbQuery().catch(()=>{});
    awaiting.delete(ctx.from.id);
    const m = ctx.callbackQuery?.message;
    if(m){
      try{ await richRenderHome(ctx, m.chat.id, m.message_id); return; }
      catch(e){ if(/not modified/i.test(e.message || '')) return; console.log('[rich-home fallback]', e.message); }
    }
    await show(ctx, T.home(ctx), homeKb(ctx));
  });

  // ===================================================================
  //  BUY BASE  (Telegram Stars / XTR)
  //  Delivery happens only after Telegram sends a successful_payment update.
  // ===================================================================
  function basePayload(userId){ return `ceasermd-base:${userId}:${Date.now()}`; }
  async function notifyBaseInterest(ctx){
    await notifyOwner(`👀 <b>BASE INTEREST</b>\n<blockquote>👤 <code>${esc(ctx.from.id)}</code> · ${esc(ctx.from.username ? '@' + ctx.from.username : ctx.from.first_name || 'user')}\n📦 Clicked <b>${BASE_PRICE_STARS === 0 ? 'Download Base' : 'Buy Base'}</b>${BASE_PRICE_STARS ? `\n⭐ Price <b>${BASE_PRICE_STARS} Stars</b>` : '\n🆓 Free mode'}</blockquote>`);
  }
  async function deliverBaseBundle(ctx, intro){
    let archive;
    try{
      if(intro) await say(ctx, intro);
      archive = await makeBaseBundle();
      await ctx.replyWithDocument({ source: archive }, {
        caption: BASE_PRICE_STARS === 0
          ? '✅ Free download. Your CEASERMD base files are attached: index.js, package.json and Telegram.js.\n\nFor your ENV file, please DM the owner.'
          : `✅ Payment verified (${BASE_PRICE_STARS} Telegram Stars).\n\nYour CEASERMD base files are attached: index.js, package.json and Telegram.js.\n\nFor your ENV file, please DM ${OWNER_HANDLE}.`
      });
    }finally{
      if(archive){ try{ fs.unlinkSync(archive); }catch(e){} }
    }
  }
  async function sendBaseInvoice(ctx){
    if(BASE_PRICE_STARS === 0) return deliverBaseBundle(ctx, '📦 Preparing your free ZIP archive…');
    return ctx.replyWithInvoice({
      title: 'CEASERMD Bot Base',
      description: 'Pay with Telegram Stars to receive index.js, package.json and Telegram.js in a ZIP archive.',
      payload: basePayload(ctx.from.id),
      provider_token: '',
      currency: 'XTR',
      prices: [{ label: 'CEASERMD Bot Base', amount: BASE_PRICE_STARS }],
      start_parameter: 'ceasermd-base'
    });
  }
  bot.action('buy_base', async (ctx)=>{
    await ctx.answerCbQuery().catch(()=>{});
    await notifyBaseInterest(ctx).catch(()=>{});
    return sendBaseInvoice(ctx).catch(async e => {
      console.error('[base start]', e.message);
      await say(ctx, `❌ Base download failed: <code>${esc(e.message || e)}</code>\nPlease check that index.js, package.json and Telegram.js are in the project directory.`);
    });
  });
  bot.command('buybase', async (ctx)=>{
    await notifyBaseInterest(ctx).catch(()=>{});
    return sendBaseInvoice(ctx).catch(e => say(ctx, `❌ Base download failed: <code>${esc(e.message || e)}</code>`));
  });
  bot.on('pre_checkout_query', async (ctx)=>{
    const q = ctx.update.pre_checkout_query;
    const valid = q && String(q.invoice_payload || '').startsWith(`ceasermd-base:${q.from?.id}:`)
      && q.currency === 'XTR' && Number(q.total_amount) === BASE_PRICE_STARS;
    try{
      await ctx.answerPreCheckoutQuery(Boolean(valid), valid ? undefined : 'This invoice is no longer valid. Please start again.');
    }catch(e){ console.error('[base pre-checkout]', e.message); }
  });
  bot.on('successful_payment', async (ctx)=>{
    const payment = ctx.message?.successful_payment;
    const valid = payment
      && String(payment.invoice_payload || '').startsWith(`ceasermd-base:${ctx.from.id}:`)
      && payment.currency === 'XTR'
      && Number(payment.total_amount) === BASE_PRICE_STARS;
    if(!valid){
      console.error('[base payment] rejected payment update', payment?.invoice_payload || 'missing payload');
      return say(ctx, '❌ Payment verification failed. Please contact the owner before paying again.');
    }
    try{
      await deliverBaseBundle(ctx, '✅ Payment verified. Preparing your ZIP archive…');
      await notifyOwner(`💫 <b>BASE PURCHASE</b>\n<blockquote>👤 <code>${esc(ctx.from.id)}</code> · ${esc(ctx.from.username ? '@' + ctx.from.username : ctx.from.first_name || 'user')}\n⭐ Paid <b>${BASE_PRICE_STARS} Stars</b>\n🧾 Charge <code>${esc(payment.telegram_payment_charge_id || '')}</code></blockquote>`);
    }catch(e){
      console.error('[base delivery]', e.message);
      await say(ctx, `⚠️ Payment was verified, but delivery failed: <code>${esc(e.message || e)}</code>\nPlease DM ${esc(OWNER_HANDLE)} with your payment receipt.`);
    }
  });

  bot.command('help', (ctx)=> say(ctx, T.help(ctx), kb([backRow])));
  bot.action('help', async (ctx)=>{ await ctx.answerCbQuery().catch(()=>{}); await show(ctx, T.help(ctx), kb([backRow])); });

  bot.command('cancel', async (ctx)=>{
    const had = awaiting.delete(ctx.from.id);
    pendingBroadcast.delete(ctx.from.id);
    bbPending.delete(ctx.from.id);
    await say(ctx, had ? '✖ <b>Cancelled.</b>' : 'Nothing to cancel.', kb([backRow]));
  });

  // Verify -> re-check every channel -> straight into pairing
  bot.action('verify', async (ctx)=>{
    const list = await joinStatus(ctx.from.id);
    const missing = list.filter(c => !c.joined);
    if(missing.length){
      await ctx.answerCbQuery(`❌ Not verified — join ${missing.length} more channel${missing.length > 1 ? 's' : ''} first`, { show_alert: true }).catch(()=>{});
      try{                                       // refresh 🔴/🟢 statuses on the gate message
        const m = ctx.callbackQuery.message;
        const opts = { parse_mode: 'HTML', ...gateKb(list) };
        if(m.video || m.photo || m.animation) await ctx.editMessageCaption(T.gate(list), opts);
        else await ctx.editMessageText(T.gate(list), opts);
      }catch(e){}
      return;
    }
    joinedCache.set(ctx.from.id, Date.now());
    await ctx.answerCbQuery('✅ Verified — welcome in!').catch(()=>{});
    if(rememberUser(ctx)) alertNewUser(ctx).catch(()=>{});
    try{ await ctx.deleteMessage(); }catch(e){}
    await startPairFlow(ctx);
  });

  // ===================================================================
  //  PAIRING  (users: 3 max · owners: unlimited)
  // ===================================================================
  async function startPairFlow(ctx){
    const used = pairsFor(ctx.from.id).length;
    const cap = capFor(ctx);
    if(used >= cap) return show(ctx, T.pairLimit(used), kb([backRow]));
    awaiting.set(ctx.from.id, 'phone');
    return show(ctx, T.pairAsk(used, cap), kb([[B.cb('✖ Cancel', 'home', 'danger')]]));
  }

  bot.command('pair', async (ctx)=>{
    const arg = argsOf(ctx);
    if(!arg) return startPairFlow(ctx);
    awaiting.delete(ctx.from.id);
    return handlePairing(ctx, arg);
  });
  bot.action('pair', async (ctx)=>{ await ctx.answerCbQuery().catch(()=>{}); await startPairFlow(ctx); });

  function mineKb(ctx){
    const list = pairsFor(ctx.from.id);
    const rows = list.map(p => [B.cb(`🗑 Delete ${p.phone}`, `delmine:${p.sessionName}`, 'danger')]);
    rows.unshift([B.cb('🔗 Pair another', 'pair', 'success')]);
    rows.push(backRow);
    return kb(rows);
  }
  bot.command('mysessions', (ctx)=> say(ctx, T.mine(pairsFor(ctx.from.id), capFor(ctx)), mineKb(ctx)));
  bot.action('mine', async (ctx)=>{
    await ctx.answerCbQuery().catch(()=>{});
    await show(ctx, T.mine(pairsFor(ctx.from.id), capFor(ctx)), mineKb(ctx));
  });

  // ---- self-service delete (anyone can remove their OWN paired number) ----
  bot.command('deletemine', async (ctx)=>{
    const mine = pairsFor(ctx.from.id);
    if(!mine.length) return say(ctx, '📭 You have no paired numbers to delete.');
    const q = argsOf(ctx);
    if(!q) return say(ctx, '🗑 Usage: <code>/deletemine &lt;number-or-session&gt;</code>\nOr open /mysessions and tap 🗑 next to one.');
    const digits = q.replace(/\D/g, '');
    const pair = mine.find(p => p.sessionName === q || p.phone === digits);
    if(!pair) return say(ctx, '❌ That isn\'t one of your sessions. Check /mysessions.');
    await say(ctx, '🗑 <i>Deleting…</i>');
    await purgeSession(pair.sessionName);
    await say(ctx, `🗑 <b>Deleted</b> <code>${esc(pair.phone)}</code>.`, mineKb(ctx));
  });
  bot.action(/^delmine:(.+)$/, async (ctx)=>{
    await ctx.answerCbQuery().catch(()=>{});
    const name = ctx.match[1];
    const pair = pairsFor(ctx.from.id).find(p => p.sessionName === name);
    if(!pair) return show(ctx, '❌ That session isn\'t yours (or it\'s already gone).', mineKb(ctx));
    await show(ctx,
      `${head('🗑', 'Delete this session?')}\n<blockquote>📱 <code>${esc(pair.phone)}</code>\n🆔 <code>${esc(name)}</code></blockquote>This logs the number out of ${esc(CONFIG.BOT_NAME)} and can't be undone.`,
      kb([[B.cb('✅ Yes, delete it', `delmine_yes:${name}`, 'danger'), B.cb('✖ Cancel', 'mine', 'primary')]]));
  });
  bot.action(/^delmine_yes:(.+)$/, async (ctx)=>{
    await ctx.answerCbQuery('Deleting…').catch(()=>{});
    const name = ctx.match[1];
    const pair = pairsFor(ctx.from.id).find(p => p.sessionName === name);
    if(!pair) return show(ctx, '❌ That session isn\'t yours (or it\'s already gone).', mineKb(ctx));
    await purgeSession(name);
    await show(ctx, `${head('🗑', 'Session deleted')}\n<blockquote>📱 <code>${esc(pair.phone)}</code> removed.</blockquote>`, mineKb(ctx));
  });

  function onLinkedOnce(sessionName, cb){
    const evt = `linked:${sessionName}`;
    let timer;
    const handler = ()=>{ clearTimeout(timer); cb(); };
    timer = setTimeout(()=> sessionEvents.removeListener(evt, handler), 5 * 60 * 1000);
    sessionEvents.once(evt, handler);
  }

  async function handlePairing(ctx, rawPhone){
    const phone = String(rawPhone).replace(/\D/g, '');
    if(!/^\d{10,15}$/.test(phone)){
      return say(ctx, '❌ <b>Invalid number.</b>\nUse digits with country code, e.g. <code>2347066248340</code>');
    }
    const used = pairsFor(ctx.from.id).length;
    const cap = capFor(ctx);
    if(used >= cap) return say(ctx, T.pairLimit(used), kb([backRow]));
    if(!isOwnerTg(ctx)){
      const wait = 20000 - (Date.now() - (pairCooldown.get(ctx.from.id) || 0));
      if(wait > 0) return say(ctx, `⏳ Easy there — try again in <b>${Math.ceil(wait / 1000)}s</b>.`);
      pairCooldown.set(ctx.from.id, Date.now());
    }

    const status = await say(ctx, T.pairWorking(phone));
    const edit = (text, extra) => ctx.telegram.editMessageText(ctx.chat.id, status.message_id, undefined, text, { parse_mode: 'HTML', ...extra }).catch(()=>{});
    try{
      const { displayCode, sessionName } = await requestPairingWithCustomCode(phone);
      addPair(ctx.from.id, phone, sessionName);
      if(global.CeaserTelegram?.notifyPairing){
        global.CeaserTelegram.notifyPairing('code_ready', { phone, sessionName, telegramId: ctx.from.id }).catch(e => console.log('[pair->owner]', e.message));
      }
      onLinkedOnce(sessionName, ()=>{
        markLinked(ctx.from.id, sessionName);
        if(global.CeaserTelegram?.notifyPairing){
          global.CeaserTelegram.notifyPairing('linked', { phone, sessionName, telegramId: ctx.from.id }).catch(e => console.log('[linked->owner]', e.message));
        }
        ctx.telegram.sendMessage(ctx.chat.id, T.linked(phone), { parse_mode: 'HTML', ...kb([[B.cb('🏠 Home', 'home', 'primary')]]) }).catch(()=>{});
        setTimeout(()=> sweepBlocklist().catch(()=>{}), 5000);   // new session picks up the BB list
      });
      const r2 = [];
      if(validChannelLink()) r2.push(B.url('📢 Channel', CONFIG.CHANNEL_LINK, 'primary'));
      r2.push(B.cb('🔗 Pair another', 'pair', 'primary'));
      await edit(T.pairDone(sessionName, phone, displayCode), kb([[B.copy('📋 Copy Code', displayCode, 'success')], r2, backRow]));
    }catch(e){
      let msg = e.message || 'unknown error';
      if(msg.includes('Connection Closed')) msg = 'Connection closed — wait 10s';
      await edit(T.pairFail(msg), kb([[B.cb('🔄 Try again', 'pair', 'success')], backRow]));
    }
  }

  // ===================================================================
  //  OWNER GROUP STATUS  (link + thumbnail to every group on every live session)
  // ===================================================================
  function validHttpUrl(value){ return /^https?:\/\/\S+$/i.test(String(value || '').trim()); }
  const progressBar = (done, total, width = 14) => {
    const safeTotal = Math.max(Number(total) || 0, 0);
    const safeDone = Math.min(Math.max(Number(done) || 0, 0), safeTotal);
    const filled = safeTotal ? Math.round((safeDone / safeTotal) * width) : 0;
    return `[${'▓'.repeat(filled)}${'░'.repeat(Math.max(width - filled, 0))}] ${safeDone}/${safeTotal} (${safeTotal ? Math.round(safeDone / safeTotal * 100) : 0}%)`;
  };
  async function fallbackLinkPreview(link){
    try{
      const r = await fetch(link, { redirect: 'follow', headers: { 'user-agent': 'facebookexternalhit/1.1' } });
      if(!r.ok) return {};
      const html = (await r.text()).slice(0, 500000);
      const meta = (key) => {
        const re = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`, 'i');
        const m = html.match(re); return m && (m[1] || m[2]);
      };
      return { title: meta('og:title') || meta('twitter:title') || 'Shared link', body: meta('og:description') || meta('description') || '', image: meta('og:image') || meta('twitter:image') || null };
    }catch{ return {}; }
  }
  async function fallbackGroupStatus(sock, link, onProgress = async()=>{}, opts = {}){
    const delayMs = Number.isFinite(opts.delaySec) ? Math.round(opts.delaySec * 1000) : 1000;
    const groupMap = await sock.groupFetchAllParticipating();
    const entries = Object.entries(groupMap || {});
    if(!entries.length) throw new Error('No groups found on this session.');
    const preview = await fallbackLinkPreview(link);
    let ok = 0, fail = 0;
    await onProgress({ done: 0, total: entries.length, ok, fail, groupName: null });
    for(const [gid, group] of entries){
      const groupName = group?.subject || group?.name || gid;
      try{
        await sock.sendMessage(gid, {
          text: link,
          contextInfo: { externalAdReply: {
            title: preview.title || link,
            body: preview.body || 'Open link',
            mediaType: 1,
            thumbnailUrl: preview.image || undefined,
            sourceUrl: link,
            mediaUrl: link,
            renderLargerThumbnail: true,
            showAdAttribution: false
          }}
        });
        ok++;
      }catch(e){ console.log('Telegram fallback gstatus fail', gid, e.message); fail++; }
      await onProgress({ done: ok + fail, total: entries.length, ok, fail, groupName, jid: gid });
      if(delayMs > 0 && gid !== entries[entries.length - 1][0]) await sleep(delayMs);
    }
    return { total: entries.length, ok, fail };
  }
  const gsDelay = new Map();                       // owner id -> seconds between groups (default 1)
  const gsDelayOf = (id) => gsDelay.has(id) ? gsDelay.get(id) : 1;
  const parseDelay = (t) => { const v = Number(String(t).trim().replace(',', '.').replace(/s(ec(onds?)?)?$/i, '')); return (Number.isFinite(v) && v >= 0 && v <= 600) ? Math.round(v * 1000) / 1000 : null; };
  async function runGStatus(ctx, link, delaySec = gsDelayOf(ctx.from.id)){
    const live = activeSocks();
    let lastEdit = 0;
    const progress = await say(ctx, `${head('⏳', 'Group status broadcast')}
<blockquote>🔗 <code>${esc(link)}</code>
⏱️ Delay <b>${esc(delaySec)}s</b> per group
Preparing automatic thumbnails and finding groups…</blockquote>`);
    let total = 0, done = 0, sent = 0, failed = 0;
    const recent = [];
    const errors = [];
    const render = (sessionName, groupName, sessionDone, sessionTotal) => {
      const name = String(groupName || 'Preparing…').slice(0, 55);
      const state = sessionDone === 0 ? '⏳' : '✅';
      recent.push(`${state} ${esc(name)} <i>(${esc(sessionName)})</i>`);
      while(recent.length > 6) recent.shift();
      return `${head('⏳', 'Group status broadcast')}
<blockquote>🔗 <code>${esc(link)}</code>
${progressBar(done, total || sessionTotal)}
📤 Sent <b>${sent}</b> · ❌ Failed <b>${failed}</b>
🟢 Session <code>${esc(sessionName)}</code> · ${sessionDone}/${sessionTotal}</blockquote>
<b>Latest groups</b>
${recent.join('\n')}`;
    };
    for(const { name, sock } of live){
      let previousDone = 0, previousOk = 0, previousFail = 0;
      try{
        const postAll = typeof sharedGroupStatus === 'function' ? sharedGroupStatus : fallbackGroupStatus;
        await postAll(sock, link, async p=>{
          if(p.done === 0){ total += p.total; }
          else {
            done += p.done - previousDone;
            sent += p.ok - previousOk;
            failed += p.fail - previousFail;
            previousDone = p.done; previousOk = p.ok; previousFail = p.fail;
          }
          const now = Date.now();                                   // edit the progress card at most every 1.5s so Telegram never slows the sending
          if(p.done !== 0 && p.done < p.total && now - lastEdit < 1500) return;
          lastEdit = now;
          try{ await ctx.telegram.editMessageText(ctx.chat.id, progress.message_id, undefined, render(name, p.groupName, p.done, p.total), { parse_mode: 'HTML', link_preview_options: { is_disabled: true } }); }catch{}
        }, { delaySec });
      }catch(e){ errors.push(`${name}: ${e.message || e}`); }
    }
    await ctx.telegram.editMessageText(ctx.chat.id, progress.message_id, undefined, `${head('✅', 'Group status complete')}
<blockquote>🔗 <code>${esc(link)}</code>
📤 Sent <b>${sent}</b> of <b>${total}</b>
❌ Failed <b>${failed + errors.length}</b>
🟢 Sessions used <b>${live.length}</b></blockquote>${recent.length ? `
<b>Groups reached</b>
${recent.join('\n')}` : ''}${errors.length ? `
<b>Session errors</b>
<blockquote>${errors.slice(0, 5).map(e => esc(e)).join('\n')}</blockquote>` : ''}`, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...kb([backRow]) }).catch(()=>{});
  }
  function beginGStatus(ctx, link){
    if(link){
      if(!validHttpUrl(link)) return say(ctx, '❌ Send a complete HTTPS link, for example <code>https://example.com/promo</code>.');
      awaiting.delete(ctx.from.id);
      return runGStatus(ctx, link).catch(e => say(ctx, `❌ Group status failed: <code>${esc(e.message || e).slice(0, 200)}</code>`));
    }
    return showGStatusDelayMenu(ctx);
  }
  function showGStatusDelayMenu(ctx){
    awaiting.delete(ctx.from.id);
    const cur = gsDelayOf(ctx.from.id), tick = (v) => (cur === v ? '✅ ' : '') + v + 's';
    return show(ctx, T.gstatusDelayAsk(cur), kb([
      [B.cb(tick(0.5), 'gsd:0.5', 'primary'), B.cb(tick(1), 'gsd:1', 'primary'), B.cb(tick(2), 'gsd:2', 'primary'), B.cb(tick(3), 'gsd:3', 'primary')],
      [B.cb('✍️ Custom', 'gsd:custom', 'success')],
      [B.cb('✖ Cancel', 'home', 'danger')]
    ]));
  }
  function gstatusAskLink(ctx, delaySec){
    gsDelay.set(ctx.from.id, delaySec);
    awaiting.set(ctx.from.id, 'gstatus_link');
    return show(ctx, T.gstatusLinkAsk(delaySec), kb([[B.cb('⏱️ Change delay', 'gstatus', 'primary'), B.cb('✖ Cancel', 'home', 'danger')]]));
  }
  bot.action(/^gsd:(.+)$/, async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    await ctx.answerCbQuery().catch(()=>{});
    const v = ctx.match[1];
    if(v === 'custom'){
      awaiting.set(ctx.from.id, 'gstatus_delay');
      return show(ctx, `${head('✍️', 'Custom delay')}\nSend the seconds to wait between groups.\n<blockquote>Examples  <code>0.5</code>  ·  <code>1</code>  ·  <code>2.5</code></blockquote><i>/cancel to stop.</i>`, kb([[B.cb('◀ Back', 'gstatus', 'primary'), B.cb('✖ Cancel', 'home', 'danger')]]));
    }
    const d = parseDelay(v); if(d === null) return;
    return gstatusAskLink(ctx, d);
  });
  bot.command('gstatus', async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    return beginGStatus(ctx, argsOf(ctx));
  });
  bot.command('status', async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    return beginGStatus(ctx, argsOf(ctx));
  });
  bot.action('gstatus', async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    await ctx.answerCbQuery().catch(()=>{});
    return beginGStatus(ctx);
  });

  // ===================================================================
  //  REPORTS
  // ===================================================================
  async function submitReport(ctx, text){
    const r = addReport(ctx, text.slice(0, 1000));
    await say(ctx, T.reportSent(r.id), kb([backRow]));
    if(CONFIG.OWNER_TG_ID){
      try{
        await ctx.telegram.sendMessage(CONFIG.OWNER_TG_ID, T.reportOwner(r), {
          parse_mode: 'HTML',
          ...kb([[B.cb('↩️ Reply to this reporter', `rpl:${r.id}`, 'primary')]])
        });
      }
      catch(e){ console.log('[report->owner]', e.message); }
    }
  }

  // ---- targeted reply: goes to ONE reporter only, never a broadcast ----
  async function beginReply(ctx, r){
    if(!r) return say(ctx, '❌ Report not found. It may have been deleted.');
    pendingReply.set(ctx.from.id, { targetId: r.from, reportId: r.id });
    awaiting.set(ctx.from.id, 'reply_target');
    await say(ctx, T.replyAsk(r), kb([[B.cb('✖ Cancel', 'home', 'danger')]]));
  }
  bot.action(/^rpl:(.+)$/, async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    await ctx.answerCbQuery().catch(()=>{});
    const r = getReport(ctx.match[1]);
    await beginReply(ctx, r);
  });
  bot.command('reply', async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    const q = argsOf(ctx);
    const m = q && q.match(/^(\S+)\s+([\s\S]+)$/);
    if(!m) return say(ctx, '↩️ Usage: <code>/reply &lt;report-id-or-telegram-id&gt; &lt;message&gt;</code>\nOr tap "↩️ Reply to this reporter" on a report notification.');
    const [, idOrTgId, msg] = m;
    const r = getReport(idOrTgId);
    const targetId = r ? r.from : idOrTgId;
    try{
      await bot.telegram.sendMessage(targetId, msg, { parse_mode: 'HTML' });
      await say(ctx, r ? T.replySent(r) : `${head('✅', 'Reply sent')}\nOnly <code>${esc(targetId)}</code> received it.`);
    }catch(e){ await say(ctx, `❌ Couldn't deliver: <code>${esc(e.message).slice(0, 150)}</code>`); }
  });
  bot.command('report', async (ctx)=>{
    const inline = argsOf(ctx);
    if(inline) return submitReport(ctx, inline);
    awaiting.set(ctx.from.id, 'report');
    await say(ctx, T.reportAsk(), kb([[B.cb('✖ Cancel', 'home', 'danger')]]));
  });
  bot.action('report', async (ctx)=>{
    await ctx.answerCbQuery().catch(()=>{});
    awaiting.set(ctx.from.id, 'report');
    await show(ctx, T.reportAsk(), kb([[B.cb('✖ Cancel', 'home', 'danger')]]));
  });

  // ===================================================================
  //  OWNERS: BROADCAST + STATS
  // ===================================================================
  async function previewBroadcast(ctx, html){
    const n = allUserIds().length;
    pendingBroadcast.set(ctx.from.id, html);
    try{
      await say(ctx, `${head('👀', 'Preview')}\n<blockquote>${html}</blockquote>`,
        kb([[B.cb(`✅ Send to ${n} users`, 'bc_send', 'success'), B.cb('✖ Cancel', 'bc_cancel', 'danger')]]));
    }catch(e){
      pendingBroadcast.delete(ctx.from.id);
      await say(ctx, `❌ Couldn't render that as HTML: <code>${esc(e.message).slice(0, 150)}</code>\nClose your tags and try /broadcast again.`);
    }
  }
  bot.command('broadcast', async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    const inline = argsOf(ctx);
    if(inline) return previewBroadcast(ctx, inline);
    awaiting.set(ctx.from.id, 'broadcast');
    await say(ctx, T.bcAsk(), kb([[B.cb('✖ Cancel', 'home', 'danger')]]));
  });
  bot.action('bc', async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    await ctx.answerCbQuery().catch(()=>{});
    awaiting.set(ctx.from.id, 'broadcast');
    await show(ctx, T.bcAsk(), kb([[B.cb('✖ Cancel', 'home', 'danger')]]));
  });
  bot.action('bc_cancel', async (ctx)=>{
    pendingBroadcast.delete(ctx.from.id);
    await ctx.answerCbQuery('Cancelled').catch(()=>{});
    await show(ctx, '✖ <b>Broadcast cancelled.</b>', kb([backRow]));
  });
  bot.action('bc_send', async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    const html = pendingBroadcast.get(ctx.from.id);
    if(!html) return ctx.answerCbQuery('Nothing to send', { show_alert: true }).catch(()=>{});
    pendingBroadcast.delete(ctx.from.id);
    await ctx.answerCbQuery('Sending…').catch(()=>{});
    const ids = allUserIds();
    await show(ctx, `📣 <b>Sending to ${ids.length} users…</b>`);
    let ok = 0;
    for(const uid of ids){
      try{ await bot.telegram.sendMessage(uid, `${head('📣', 'Announcement')}\n${html}`, { parse_mode: 'HTML' }); ok++; }catch(e){}
      await sleep(120);
    }
    await say(ctx, T.bcDone(ok, ids.length), kb([backRow]));
  });

  const sendStats = async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    if(ctx.callbackQuery) await ctx.answerCbQuery().catch(()=>{});
    await show(ctx, T.stats(), kb([[B.cb('🔄 Refresh', 'stats', 'primary')], backRow]));
  };
  bot.command('stats', sendStats);
  bot.command('pairstats', sendStats);
  bot.action('stats', sendStats);

  // ===================================================================
  //  OWNERS: BOT USERS LIST  (everyone who has /start'd the bot)
  // ===================================================================
  const USERS_PER_PAGE = 15;
  function usersKb(page, pages){
    const nav = [];
    if(page > 0) nav.push(B.cb('◀ Prev', `users:${page - 1}`, 'primary'));
    if(page < pages - 1) nav.push(B.cb('Next ▶', `users:${page + 1}`, 'primary'));
    const rows = [];
    if(nav.length) rows.push(nav);
    rows.push([B.cb('🔄 Refresh', `users:${page}`, 'primary')], backRow);
    return kb(rows);
  }
  const sendUsers = async (ctx, page = 0)=>{
    if(!(await ownerOnly(ctx))) return;
    if(ctx.callbackQuery) await ctx.answerCbQuery().catch(()=>{});
    const { text, pages } = T.usersPanel(page, USERS_PER_PAGE);
    await show(ctx, text, usersKb(page, pages));
  };
  bot.command('users', (ctx)=> sendUsers(ctx, 0));
  bot.action('users', (ctx)=> sendUsers(ctx, 0));
  bot.action(/^users:(\d+)$/, (ctx)=> sendUsers(ctx, Number(ctx.match[1])));

  // ===================================================================
  //  OWNERS: BB  (report + block a number on ALL sessions)
  // ===================================================================
  function bbKb(){
    const rows = [[B.cb('🚫 Block a number', 'bb_ask', 'danger')]];
    loadBlocked().slice(-6).reverse().forEach(b => rows.push([B.cb(`♻ Unblock ${b.phone}`, `unbb:${b.phone}`, 'primary')]));
    rows.push(backRow);
    return kb(rows);
  }
  const countOf = (value) => {
    const n = Number(String(value).trim());
    return Number.isInteger(n) && n >= 1 && n <= 30 ? n : null;
  };
  const sessionCountOf = (value) => {
    const n = Number(String(value).trim());
    return Number.isInteger(n) && n >= 1 && n <= 100 ? n : null;
  };

  const chunkSessions = (sessions, size) => {
    const batches = [];
    for(let i = 0; i < sessions.length; i += size) batches.push(sessions.slice(i, i + size));
    return batches;
  };

  async function unblockOnSessions(sessions, phone, onError = ()=>{}){
    let ok = 0;
    for(const { name, sock } of sessions){
      try{
        await setBlock(sock, `${phone}@s.whatsapp.net`, 'unblock');
        appliedMap.get(sock)?.delete(phone);
        ok++;
      }catch(e){ onError(`${name} (unblock): ${e.message || e}`); }
      await sleep(350);
    }
    return ok;
  }

  async function doBB(ctx, ...args){
    try{ return await doBBInner(ctx, ...args); }
    catch(e){ console.error('[BB] failed:', e); try{ await say(ctx, `❌ <b>BB error</b>\n<code>${esc(String((e && e.message) || e)).slice(0, 200)}</code>`); }catch(_){} }
  }
  async function doBBInner(ctx, rawPhone, reportCount = 1, blockCount = 1, sessionLimit = 2){
    const phone = String(rawPhone).replace(/\D/g, '');
    if(!/^\d{8,15}$/.test(phone)) return say(ctx, '❌ <b>Invalid number.</b> Use digits with country code, e.g. <code>2347066248340</code>');
    reportCount = countOf(reportCount) || 1;
    blockCount = countOf(blockCount) || 1;
    sessionLimit = sessionCountOf(sessionLimit) || 2;
    const list = loadBlocked();
    if(!list.some(b => b.phone === phone)){ list.push({ phone, by: ctx.from.id, at: Date.now() }); saveJSON(BLOCK_FILE, list); }

    const sessions = activeSocks();
    const batches = chunkSessions(sessions, sessionLimit);
    // Each batch reports first, then performs complete block -> unblock cycles.
    // Every requested block has a matching unblock, including the final cycle.
    const unblockActions = blockCount;
    const total = sessions.length * (reportCount + blockCount + unblockActions);
    const res = { sessions: sessions.length, batches: batches.length, batchSize: sessionLimit, total, processed: 0, blocked: 0, unblocked: 0, reported: 0, unreported: 0, failed: 0, self: 0, noReportFn: false, errors: [] };
    const renderProgress = () => `${head('🚫', 'BB in progress')}\n<blockquote>📱 <code>${esc(phone)}</code>\n🧩 Session batches  <b>${batches.length}</b> × up to <b>${sessionLimit}</b> (${sessions.length} total)\n🚩 Reports requested  <b>${reportCount} × ${sessions.length} = ${reportCount * sessions.length}</b>\n🚫 Blocks requested  <b>${blockCount} × ${sessions.length} = ${blockCount * sessions.length}</b>\n♻ Unblocks requested  <b>${unblockActions} × ${sessions.length} = ${unblockActions * sessions.length}</b>\n\n${progressBar(res.processed, res.total)}\n✅ Reports succeeded  <b>${res.reported}</b>\n⚪ Reports unavailable  <b>${res.unreported}</b>\n🚫 Blocks succeeded  <b>${res.blocked}</b>\n♻ Unblocks succeeded  <b>${res.unblocked}</b>\n⚠️ Failed actions  <b>${res.failed}</b>\n🙋 Own-number skips  <b>${res.self}</b></blockquote>\n<i>Each batch reports first. Every block is immediately followed by its unblock.</i>`;
    const status = await say(ctx, renderProgress());
    let lastEdit = 0;
    const updateProgress = async () => {
      if(Date.now() - lastEdit < 1500 && res.processed < res.total) return;   // avoid Telegram flood limits
      lastEdit = Date.now();
      try{ await ctx.telegram.editMessageText(ctx.chat.id, status.message_id, undefined, renderProgress(), { parse_mode: 'HTML', link_preview_options: { is_disabled: true } }); }catch(e){}
    };
    const recordError = (message) => { res.failed++; res.errors.push(message); };

    for(const batch of batches){
      // Phase 1: all requested report attempts for this batch finish first.
      for(const { name, sock } of batch){
        for(let i = 0; i < reportCount; i++){
          try{
            const r = await reportOnSock(sock, phone);
            if(r.status === 'self') res.self++;
            else if(r.status === 'reported') res.reported++;
            else if(r.status === 'unreported') res.unreported++;
            if(r.noReportFn) res.noReportFn = true;
            if(r.reportErr) res.errors.push(`${name} (report): ${r.reportErr}`);
          }catch(e){ recordError(`${name} (report): ${e.message || e}`); }
          res.processed++;
          await updateProgress();
          await sleep(350);
        }
      }

      // Phase 2: block once across the batch, then unblock once across the
      // batch, repeating until every requested block/unblock cycle is complete.
      for(let cycle = 0; cycle < blockCount; cycle++){
        const okSocks = new Set();   // sessions whose block really worked this cycle
        for(const { name, sock } of batch){
          try{
            const r = await blockOnSock(sock, phone, false);
            if(r.status === 'self') res.self++;
            else { res.blocked++; okSocks.add(sock); }
          }catch(e){ recordError(`${name} (block ${cycle + 1}): ${e.message || e}`); }
          res.processed++;
          await updateProgress();
          await sleep(350);
        }
        for(const { name, sock } of batch){
          if(!okSocks.has(sock)){ res.processed++; continue; }   // block failed or own number: nothing to undo
          try{
            await setBlock(sock, `${phone}@s.whatsapp.net`, 'unblock');
            appliedMap.get(sock)?.delete(phone);
            res.unblocked++;
          }catch(e){ recordError(`${name} (unblock ${cycle + 1}): ${e.message || e}`); }
          res.processed++;
          await updateProgress();
          await sleep(350);
        }
      }
    }
    await ctx.telegram.editMessageText(ctx.chat.id, status.message_id, undefined, T.bbResult(phone, res), { parse_mode: 'HTML', ...kb([[B.cb('🚫 Block another', 'bb_ask', 'danger')], backRow]) }).catch(()=>{});
  }
  async function doUnBB(ctx, rawPhone, sessionLimit = 2){
    const phone = String(rawPhone).replace(/\D/g, '');
    if(!/^\d{8,15}$/.test(phone)) return say(ctx, '❌ <b>Invalid number.</b>');
    sessionLimit = sessionCountOf(sessionLimit) || 2;
    saveJSON(BLOCK_FILE, loadBlocked().filter(b => b.phone !== phone));
    // Use the same sequential batch behavior as BB; default batch size is two.
    let n = 0;
    for(const batch of chunkSessions(activeSocks(), sessionLimit)){
      for(const { sock } of batch){
        try{
          await setBlock(sock, `${phone}@s.whatsapp.net`, 'unblock');
          appliedMap.get(sock)?.delete(phone);
          n++;
        }catch(e){}
        await sleep(350);
      }
    }
    return n;
  }

  async function handleBBCommand(ctx){
    if(!(await ownerOnly(ctx))) return;
    const arg = argsOf(ctx);
    if(!arg){ awaiting.set(ctx.from.id, 'bb_phone'); return say(ctx, T.bbAsk(), kb([[B.cb('✖ Cancel', 'home', 'danger')]])); }
    awaiting.delete(ctx.from.id);
    doBB(ctx, arg); return;   // runs in the background, no Telegraf handler timeout
  }
  bot.command('bb', handleBBCommand);
  bot.command('bbcmd', handleBBCommand);
  bot.command('unbb', async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    const arg = argsOf(ctx);
    if(!arg){ awaiting.set(ctx.from.id, 'unbb_phone'); return say(ctx, T.unbbAsk(), kb([[B.cb('✖ Cancel', 'home', 'danger')]])); }
    const n = await doUnBB(ctx, arg);
    if(n !== undefined) await say(ctx, `♻ <b>Unblocked</b> <code>${esc(arg.replace(/\D/g, ''))}</code> on ${n} session(s) and removed from the list.`);
  });
  bot.command('bblist', async (ctx)=>{ if(await ownerOnly(ctx)) await say(ctx, T.bbPanel(), bbKb()); });
  bot.action('bb', async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    await ctx.answerCbQuery().catch(()=>{});
    await show(ctx, T.bbPanel(), bbKb());
  });
  bot.action('bb_ask', async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    await ctx.answerCbQuery().catch(()=>{});
    awaiting.set(ctx.from.id, 'bb_phone');
    await show(ctx, T.bbAsk(), kb([[B.cb('✖ Cancel', 'bb', 'danger')]]));
  });
  bot.action(/^unbb:(\d+)$/, async (ctx)=>{
    if(!(await ownerOnly(ctx))) return;
    await ctx.answerCbQuery('Unblocking…').catch(()=>{});
    await doUnBB(ctx, ctx.match[1]);
    await show(ctx, T.bbPanel(), bbKb());
  });

  // ===================================================================
  //  MAIN OWNER: CO-OWNERS (give someone owner access by Telegram ID)
  // ===================================================================
  const PUBLIC_CMDS = [
    { command: 'start',      description: '⚡ Open the pair center' },
    { command: 'pair',       description: '🔗 Link a WhatsApp number' },
    { command: 'buybase',    description: '💫 Buy the bot base with Stars' },
    { command: 'mysessions', description: '📱 Your paired numbers' },
    { command: 'deletemine', description: '🗑 Delete one of your paired numbers' },
    { command: 'help',       description: '📖 Command index' },
    { command: 'report',     description: '🚩 Report an issue to the owner' },
    { command: 'cancel',     description: '✖ Cancel current action' }
  ];
  const OWNER_CMDS = [
    ...PUBLIC_CMDS,
    { command: 'gstatus',  description: '🖼️ Owner: post link + thumbnail to all groups' },
    { command: 'status',   description: '🖼️ Owner: group status alias' },
    { command: 'broadcast', description: '📣 Owner: message all users' },
    { command: 'stats',     description: '📊 Owner: live stats' },
    { command: 'users',     description: '👥 Owner: list bot users' },
    { command: 'bb',        description: '🚫 Owner: report + block a number' },
    { command: 'bbcmd',     description: '🚫 Owner: BB command alias' },
    { command: 'unbb',      description: '♻ Owner: unblock a number' },
    { command: 'bblist',    description: '📋 Owner: blocklist' }
  ];
  const MAIN_CMDS = [
    ...OWNER_CMDS,
    { command: 'downloadsession',     description: '📦 Main: download one session' },
    { command: 'downloadallsessions', description: '🗃️ Main: download all sessions' },
    { command: 'deletesession',       description: '🗑 Main: delete anyone\'s session' },
    { command: 'addowner',            description: '➕ Main: add a co-owner' },
    { command: 'delowner',            description: '➖ Main: remove a co-owner' },
    { command: 'owners',              description: '👥 Main: list owners' }
  ];
  async function setCmds(id, cmds){
    try{ await bot.telegram.setMyCommands(cmds, { scope: { type: 'chat', chat_id: Number(id) } }); }catch(e){}
  }

  async function addCoOwner(ctx, id){
    id = String(id).replace(/\D/g, '');
    if(!/^\d{5,15}$/.test(id)) return say(ctx, '❌ That isn\'t a valid Telegram ID (numbers only).');
    if(id === mainId()) return say(ctx, '👑 That\'s already the main owner.');
    const list = coOwners();
    if(list.some(o => String(o.id) === id)) return say(ctx, '🎖 They\'re already a co-owner.', kb([[B.cb('👥 Owners', 'owners', 'primary')]]));
    let name = '';
    try{ name = (loadJSON(USERS_FILE, {})[id] || {}).name || ''; }catch(e){}
    list.push({ id, name, by: ctx.from.id, at: Date.now() });
    saveJSON(OWNERS_FILE, list);
    await setCmds(id, OWNER_CMDS);
    bot.telegram.sendMessage(id, `${head('🎖', 'Owner access granted')}\nYou now have owner tools. Send /start to open your panel.`, { parse_mode: 'HTML' }).catch(()=>{});
    return say(ctx, `✅ <b>Co-owner added</b> · <code>${esc(id)}</code>\nThey can broadcast, see stats, use BB and pair unlimited numbers.`, kb([[B.cb('👥 Owners', 'owners', 'primary')], backRow]));
  }
  async function removeCoOwner(id){
    id = String(id);
    saveJSON(OWNERS_FILE, coOwners().filter(o => String(o.id) !== id));
    try{ await bot.telegram.deleteMyCommands({ scope: { type: 'chat', chat_id: Number(id) } }); }catch(e){}
  }
  function ownersKb(){
    const rows = coOwners().slice(0, 8).map(o => [B.cb(`🗑 Remove ${o.id}`, `rmo:${o.id}`, 'danger')]);
    rows.unshift([B.cb('➕ Add co-owner', 'addowner', 'success')]);
    rows.push(backRow);
    return kb(rows);
  }

  bot.command('owners', async (ctx)=>{ if(await mainOnly(ctx)) await say(ctx, T.ownersPanel(), ownersKb()); });
  bot.command('addowner', async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    const arg = argsOf(ctx);
    if(!arg){ awaiting.set(ctx.from.id, 'addowner'); return say(ctx, T.askOwnerId(), kb([[B.cb('✖ Cancel', 'home', 'danger')]])); }
    return addCoOwner(ctx, arg);
  });
  bot.command('delowner', async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    const id = argsOf(ctx).replace(/\D/g, '');
    if(!id) return say(ctx, 'Usage: <code>/delowner &lt;id&gt;</code>');
    await removeCoOwner(id);
    await say(ctx, `🗑 Removed <code>${esc(id)}</code> from co-owners.`, kb([[B.cb('👥 Owners', 'owners', 'primary')]]));
  });
  bot.action('owners', async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    await ctx.answerCbQuery().catch(()=>{});
    await show(ctx, T.ownersPanel(), ownersKb());
  });
  bot.action('addowner', async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    await ctx.answerCbQuery().catch(()=>{});
    awaiting.set(ctx.from.id, 'addowner');
    await show(ctx, T.askOwnerId(), kb([[B.cb('✖ Cancel', 'owners', 'danger')]]));
  });
  bot.action(/^rmo:(\d+)$/, async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    await ctx.answerCbQuery('Removed').catch(()=>{});
    await removeCoOwner(ctx.match[1]);
    await show(ctx, T.ownersPanel(), ownersKb());
  });

  // ===================================================================
  //  MAIN OWNER ONLY: SESSION BACKUPS
  //  WhatsApp auth files are secrets - only CONFIG.OWNER_TG_ID can download them.
  // ===================================================================
  function sessionDirectories(){
    try{ return fs.readdirSync(CONFIG.SESSIONS_DIR, { withFileTypes: true }).filter(x => x.isDirectory()).map(x => x.name); }
    catch{ return []; }
  }
  function findSessionName(query){
    const dirs = sessionDirectories();
    const q = String(query || '').replace(/[^A-Za-z0-9_-]/g, '');
    if(!q) return null;
    if(dirs.includes(q)) return q;
    const hits = dirs.filter(n => n.startsWith(q + '-'));
    return hits.length === 1 ? hits[0] : null;
  }
  function makeArchive(name){
    return new Promise((resolve, reject)=>{
      const archive = path.join(os.tmpdir(), `ceasermd-${name || 'all'}-${Date.now()}.tar.gz`);
      execFile('tar', ['-czf', archive, '-C', CONFIG.SESSIONS_DIR, name || '.'], { timeout: 120000 }, (err)=> err ? reject(err) : resolve(archive));
    });
  }
  async function sendSessionArchive(ctx, query){
    const selected = query ? findSessionName(query) : null;
    if(query && !selected){
      return say(ctx, `❌ <b>Session not found</b> (or the phone matches several).\nAvailable: <code>${sessionDirectories().slice(0, 20).map(esc).join('</code>, <code>') || 'none'}</code>`);
    }
    const archive = await makeArchive(selected);
    try{
      const size = fs.statSync(archive).size;
      if(size > 49 * 1024 * 1024){
        return say(ctx, `⚠️ Archive is ${Math.round(size / 1024 / 1024)} MB — over Telegram's safe limit. Download sessions one at a time.`);
      }
      await ctx.replyWithDocument({ source: archive }, {
        caption: `🔐 ${CONFIG.BOT_NAME} session backup\n${selected ? `Session: ${selected}` : 'All sessions'}\nKeep private — contains WhatsApp login credentials.`
      });
    } finally { try{ fs.unlinkSync(archive); }catch(e){} }
  }
  async function runBackup(ctx, query){
    try{ await say(ctx, '📦 <i>Preparing private archive…</i>'); await sendSessionArchive(ctx, query); }
    catch(e){ await say(ctx, `❌ Backup failed: <code>${esc(e.message).slice(0, 200)}</code>`); }
  }

  bot.action('sessions', async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    await ctx.answerCbQuery().catch(()=>{});
    const dirs = sessionDirectories();
    const rows = dirs.filter(n => n.length <= 58).slice(0, 8).map(n => [B.cb(`📦 ${n}`, `dl:${n}`, 'primary'), B.cb('🗑', `admindel:${n}`, 'danger')]);
    if(dirs.length){
      rows.push([B.cb('🗃️ Download ALL', 'dl_all', 'danger')]);
      rows.push([B.cb('🗑 Delete ALL sessions', 'admindel_all', 'danger')]);
    }
    rows.push(backRow);
    await show(ctx, `${head('🔐', `Sessions · ${dirs.length}`)}\n${dirs.length ? 'Tap a session to download its private backup, or 🗑 to delete it.' : '<i>No session folders found.</i>'}${dirs.length > 8 ? `\n<i>Showing 8 of ${dirs.length} — use /downloadsession or /deletesession for the rest.</i>` : ''}`, kb(rows));
  });
  bot.action(/^admindel:(.+)$/, async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    await ctx.answerCbQuery().catch(()=>{});
    const name = ctx.match[1];
    await show(ctx,
      `${head('🗑', 'Delete this session?')}\n<blockquote>🆔 <code>${esc(name)}</code></blockquote>This logs it out, wipes its auth files, and removes it from whoever paired it. Can't be undone.`,
      kb([[B.cb('✅ Yes, delete it', `admindel_yes:${name}`, 'danger'), B.cb('✖ Cancel', 'sessions', 'primary')]]));
  });
  bot.action(/^admindel_yes:(.+)$/, async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    await ctx.answerCbQuery('Deleting…').catch(()=>{});
    const name = ctx.match[1];
    await purgeSession(name);
    await show(ctx, `${head('🗑', 'Session deleted')}\n<blockquote>🆔 <code>${esc(name)}</code></blockquote>`, kb([[B.cb('🔐 Sessions', 'sessions', 'primary')], backRow]));
  });
  bot.action('admindel_all', async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    await ctx.answerCbQuery().catch(()=>{});
    const dirs = sessionDirectories();
    if(!dirs.length) return show(ctx, '📭 No session folders found.', kb([backRow]));
    await show(ctx,
      `${head('🗑', `Delete ALL ${dirs.length} sessions?`)}\nThis logs out and wipes <b>every</b> paired WhatsApp number on the bot. Can't be undone.`,
      kb([[B.cb('✅ Yes, delete everything', 'admindel_all_yes', 'danger'), B.cb('✖ Cancel', 'sessions', 'primary')]]));
  });
  bot.action('admindel_all_yes', async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    await ctx.answerCbQuery('Deleting…').catch(()=>{});
    const dirs = sessionDirectories();
    for(const name of dirs) await purgeSession(name);
    await show(ctx, `${head('🗑', 'All sessions deleted')}\n<blockquote>Removed <b>${dirs.length}</b> session(s).</blockquote>`, kb([backRow]));
  });
  bot.command('deletesession', async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    const q = argsOf(ctx);
    if(!q) return say(ctx, '🗑 Usage: <code>/deletesession &lt;session-name-or-phone&gt;</code>\nOr open the 🔐 Sessions panel from /start.');
    const name = findSessionName(q) || (sessionDirectories().includes(q) ? q : null);
    if(!name) return say(ctx, `❌ <b>Session not found.</b>\nAvailable: <code>${sessionDirectories().slice(0, 20).map(esc).join('</code>, <code>') || 'none'}</code>`);
    await say(ctx, '🗑 <i>Deleting…</i>');
    await purgeSession(name);
    await say(ctx, `🗑 <b>Deleted session</b> <code>${esc(name)}</code>.`, kb([[B.cb('🔐 Sessions', 'sessions', 'primary')]]));
  });
  bot.action(/^dl:(.+)$/, async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    await ctx.answerCbQuery('Preparing…').catch(()=>{});
    await runBackup(ctx, ctx.match[1]);
  });
  bot.action('dl_all', async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    await ctx.answerCbQuery('Preparing…').catch(()=>{});
    if(!sessionDirectories().length) return say(ctx, '📭 No session folders found.');
    await runBackup(ctx, null);
  });
  bot.command('downloadsession', async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    const q = argsOf(ctx);
    if(!q) return say(ctx, '📦 Usage: <code>/downloadsession &lt;session-name-or-phone&gt;</code>\nOr open the 🔐 Sessions panel from /start.');
    await runBackup(ctx, q);
  });
  bot.command('downloadallsessions', async (ctx)=>{
    if(!(await mainOnly(ctx))) return;
    if(!sessionDirectories().length) return say(ctx, '📭 No session folders found.');
    await runBackup(ctx, null);
  });

  // ===================================================================
  //  FREE-TEXT ROUTER
  // ===================================================================
  bot.on('text', async (ctx)=>{
    const text = ctx.message.text || '';
    if(text.startsWith('/')) return;
    const mode = awaiting.get(ctx.from.id);
    if(!mode) return;

    if(mode === 'phone'){
      const phone = text.replace(/\D/g, '');
      if(!/^\d{10,15}$/.test(phone)) return say(ctx, '❌ That doesn\'t look right. Send digits with country code, e.g. <code>2347066248340</code>\n<i>/cancel to stop.</i>');
      awaiting.delete(ctx.from.id);
      return handlePairing(ctx, phone);
    }
    if(mode === 'report'){
      awaiting.delete(ctx.from.id);
      if(!text.trim()) return;
      return submitReport(ctx, text.trim());
    }
    if(mode === 'broadcast'){
      awaiting.delete(ctx.from.id);
      if(!isOwnerTg(ctx)) return;
      return previewBroadcast(ctx, text);
    }
    if(mode === 'reply_target'){
      awaiting.delete(ctx.from.id);
      const pending = pendingReply.get(ctx.from.id);
      pendingReply.delete(ctx.from.id);
      if(!isOwnerTg(ctx) || !pending) return;
      const r = getReport(pending.reportId);
      try{
        await bot.telegram.sendMessage(pending.targetId, text, { parse_mode: 'HTML' });
        await say(ctx, r ? T.replySent(r) : `${head('✅', 'Reply sent')}\nOnly <code>${esc(pending.targetId)}</code> received it.`, kb([backRow]));
      }catch(e){ await say(ctx, `❌ Couldn't deliver: <code>${esc(e.message).slice(0, 150)}</code>`); }
      return;
    }
    if(mode === 'gstatus_delay'){
      if(!isOwnerTg(ctx)){ awaiting.delete(ctx.from.id); return; }
      const d = parseDelay(text);
      if(d === null) return say(ctx, '❌ Send a number of seconds between 0 and 600, e.g. <code>0.5</code> or <code>1</code>.\n<i>/cancel to stop.</i>');
      gsDelay.set(ctx.from.id, d); awaiting.set(ctx.from.id, 'gstatus_link');
      return say(ctx, T.gstatusLinkAsk(d), kb([[B.cb('⏱️ Change delay', 'gstatus', 'primary'), B.cb('✖ Cancel', 'home', 'danger')]]));
    }
    if(mode === 'gstatus_link'){
      if(!isOwnerTg(ctx)){ awaiting.delete(ctx.from.id); return; }
      return beginGStatus(ctx, text.trim());
    }
    if(mode === 'bb_phone'){
      if(!isOwnerTg(ctx)){ awaiting.delete(ctx.from.id); return; }
      const phone = text.replace(/\D/g, '');
      if(!/^\d{8,15}$/.test(phone)) return say(ctx, '❌ Send digits with country code, e.g. <code>2347066248340</code>\n<i>/cancel to stop.</i>');
      bbPending.set(ctx.from.id, { phone });
      awaiting.set(ctx.from.id, 'bb_session_count');
      return say(ctx, T.bbSessionsAsk(), kb([[B.cb('✖ Cancel', 'home', 'danger')]]));
    }
    if(mode === 'bb_session_count'){
      const pending = bbPending.get(ctx.from.id);
      const count = sessionCountOf(text);
      if(!pending) { awaiting.delete(ctx.from.id); return say(ctx, '❌ The BB flow expired. Start again with /bb.'); }
      if(!count) return say(ctx, '❌ Enter a whole number of sessions from <code>1</code> to <code>100</code>.');
      pending.sessionCount = count;
      awaiting.set(ctx.from.id, 'bb_report_count');
      return say(ctx, T.bbReportAsk(), kb([[B.cb('✖ Cancel', 'home', 'danger')]]));
    }
    if(mode === 'bb_report_count'){
      const pending = bbPending.get(ctx.from.id);
      const count = countOf(text);
      if(!pending) { awaiting.delete(ctx.from.id); return say(ctx, '❌ The BB flow expired. Start again with /bb.'); }
      if(!count) return say(ctx, '❌ Enter a whole number from <code>1</code> to <code>30</code>.');
      pending.reportCount = count;
      awaiting.set(ctx.from.id, 'bb_block_count');
      return say(ctx, T.bbBlockAsk(), kb([[B.cb('✖ Cancel', 'home', 'danger')]]));
    }
    if(mode === 'bb_block_count'){
      const pending = bbPending.get(ctx.from.id);
      const count = countOf(text);
      if(!pending) { awaiting.delete(ctx.from.id); return say(ctx, '❌ The BB flow expired. Start again with /bb.'); }
      if(!count) return say(ctx, '❌ Enter a whole number from <code>1</code> to <code>30</code>.');
      awaiting.delete(ctx.from.id);
      bbPending.delete(ctx.from.id);
      doBB(ctx, pending.phone, pending.reportCount, count, pending.sessionCount || 2); return;
    }
    if(mode === 'unbb_phone'){
      if(!isOwnerTg(ctx)){ awaiting.delete(ctx.from.id); return; }
      const phone = text.replace(/\D/g, '');
      if(!/^\d{8,15}$/.test(phone)) return say(ctx, '❌ Send digits with country code, e.g. <code>2347066248340</code>\n<i>/cancel to stop.</i>');
      bbPending.set(ctx.from.id, { phone });
      awaiting.set(ctx.from.id, 'unbb_session_count');
      return say(ctx, T.unbbSessionsAsk(), kb([[B.cb('✖ Cancel', 'home', 'danger')]]));
    }
    if(mode === 'unbb_session_count'){
      const pending = bbPending.get(ctx.from.id);
      const count = sessionCountOf(text);
      if(!pending) { awaiting.delete(ctx.from.id); return say(ctx, '❌ The unblock flow expired. Start again with /unbb.'); }
      if(!count) return say(ctx, '❌ Enter a whole number of sessions from <code>1</code> to <code>100</code>.');
      pending.sessionCount = count;
      awaiting.set(ctx.from.id, 'unbb_count');
      return say(ctx, T.unbbCountAsk(), kb([[B.cb('✖ Cancel', 'home', 'danger')]]));
    }
    if(mode === 'unbb_count'){
      const pending = bbPending.get(ctx.from.id);
      const count = countOf(text);
      if(!pending) { awaiting.delete(ctx.from.id); return say(ctx, '❌ The unblock flow expired. Start again with /unbb.'); }
      if(!count) return say(ctx, '❌ Enter a whole number from <code>1</code> to <code>30</code>.');
      awaiting.delete(ctx.from.id);
      bbPending.delete(ctx.from.id);
      let n = 0;
      for(let i = 0; i < count; i++) n = Math.max(n, await doUnBB(ctx, pending.phone, pending.sessionCount || 2));
      return say(ctx, `♻ <b>Unblocked</b> <code>${esc(pending.phone)}</code> with <b>${count}</b> requested action(s) on ${n} session(s), and removed from the list.`);
    }
    if(mode === 'addowner'){
      if(!isMain(ctx)){ awaiting.delete(ctx.from.id); return; }
      awaiting.delete(ctx.from.id);
      return addCoOwner(ctx, text);
    }
  });

  // ===================================================================
  //  LAUNCH
  // ===================================================================
  bot.launch().catch(e => console.error('❌ Telegram failed:', e.message));

  (async ()=>{
    try{
      const me = await bot.telegram.getMe();
      console.log(`✅ TELEGRAM READY - @${me.username}`);
      console.log(`✅ User pair cap: ${MAX_PAIRS} · owners unlimited · Force-join: ${joinList().map(c => c.chat || c.link).join(', ') || 'none configured'}`);
      await bot.telegram.setMyCommands(PUBLIC_CMDS);
      if(CONFIG.OWNER_TG_ID) await setCmds(CONFIG.OWNER_TG_ID, MAIN_CMDS);
      for(const o of coOwners()) await setCmds(o.id, OWNER_CMDS);
    }catch(e){ console.log('[startup]', e.message); }
  })();

  process.once('SIGINT',  ()=> bot.stop('SIGINT'));
  process.once('SIGTERM', ()=> bot.stop('SIGTERM'));
}
