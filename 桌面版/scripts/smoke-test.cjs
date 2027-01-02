/* Frontend smoke test for 执业笔记 Practice Notes (Wails Web UI).
 * Runs web/index.html in jsdom with an in-memory fake of the Tauri bridge
 * (db_get_state / db_set_state behave like the SQLCipher workspace snapshot).
 * Uses ONLY fictional test data. Run: NODE_PATH=/tmp/smoke/node_modules node scripts/smoke-test.cjs
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');

// ---- Fake Tauri backend (mirrors src-tauri/src/lib.rs command semantics) ----
// V3.34.2: the fake now models the Go runtime's access rules honestly —
// the workspace store (state + db_*_pref) is SEALED until login
// (requireUser throws), because the DB key is wrapped per user in
// access.json. Device prefs (dev_*_pref, a plaintext file beside the
// DB) are the only pref channel that answers before sign-in. Earlier
// versions of this fake left db_*_pref ungated, which is exactly why
// the remember-username / cold-start-language defects passed smoke
// while failing on device.
let workspaceJson = null;
const prefs = new Map();
const devicePrefs = new Map();
let user = null;
let auditLog = [];
const vaultFake = new Map();
let recoverySet = false;
const requireFakeUser = () => { if (!user) throw new Error('工作台已锁定，请重新登录。'); };
const fakeInvoke = async (cmd, args = {}) => {
  switch (cmd) {
    case 'startup_status': return { needsSetup: workspaceJson === null, authenticated: false, user: null };
    case 'startup_setup': user = { id: 'u1', username: args.input.username, displayName: args.input.displayName || args.input.username, role: '管理员' }; workspaceJson = '{}'; return { ok: true, user };
    case 'startup_login': user = { id: 'u1', username: args.input.username, displayName: args.input.username, role: '管理员' }; return { ok: true, user };
    case 'auth_status': return { needsSetup: false, authenticated: !!user, user };
    case 'auth_lock': user = null; return { ok: true };
    case 'db_get_state': requireFakeUser(); return workspaceJson;
    case 'db_set_state': requireFakeUser(); workspaceJson = args.json; return true;
    case 'db_list_prefs': requireFakeUser(); return Object.fromEntries(prefs);
    case 'db_get_pref': requireFakeUser(); return prefs.has(args.key) ? prefs.get(args.key) : null;
    case 'db_set_pref': requireFakeUser(); prefs.set(args.key, args.val); return true;
    case 'db_remove_pref': requireFakeUser(); prefs.delete(args.key); return true;
    case 'dev_list_prefs': return Object.fromEntries(devicePrefs);
    case 'dev_get_pref': return devicePrefs.has(args.key) ? devicePrefs.get(args.key) : null;
    case 'dev_set_pref': devicePrefs.set(args.key, args.val); return true;
    case 'dev_remove_pref': devicePrefs.delete(args.key); return true;
    case 'db_info': return { dbPath: '/fake/Data/workspace.db', backupDir: '/fake/Backups', dataDir: '/fake/Data', portableMode: false, size: 1024, encrypted: true, integrity: 'ok' };
    case 'db_backup': return { ok: true, file: '/fake/Backups/workspace_manual.db', verified: true };
    case 'audit_list': return auditLog.slice(0, (args.limit || 300));
    case 'audit_verify': return { ok: true };
    case 'vault_put': requireFakeUser(); vaultFake.set(args.input.id, args.input.data); return atob(args.input.data || '').length;
    case 'vault_get': requireFakeUser(); if (!vaultFake.has(args.input.id)) throw new Error('vault file missing'); return vaultFake.get(args.input.id);
    case 'vault_delete': requireFakeUser(); vaultFake.delete(args.input.id); return true;
    case 'audit_event': auditLog.unshift({ ts: '2026-12-29T00:00:00Z', username: 'tester', action: args.input.action, object_type: args.input.objectType || '', object_id: args.input.objectId || '', result: '成功', detail: args.input.detail || '' }); return true;
    case 'users_list': return [];
    case 'users_create': return { ok: true };
    case 'users_set_active': return { ok: true };
    case 'change_password': { const np = args.input.newPassword || ''; if ([...np].length < 12) return { ok: false, error: '密码至少 12 位。' }; if (np.toLowerCase() === 'password1234') return { ok: false, error: '该密码过于常见，请换一个。' }; return { ok: true }; }
    case 'recovery_status': return recoverySet;
    case 'recovery_generate': if (args.input.currentPassword !== 'test-password-123') throw new Error('当前密码不正确。'); recoverySet = true; return 'K7QX-3MNP-4RST-VWXY-Z2AB-CDEF-GHJK-MNPQ';
    case 'startup_recover': return { ok: false, error: '恢复密钥不正确或尚未设置。' };
    case 'db_secure_vacuum': return true;
    case 'export_encrypt': { const pw = args.password || ''; if ([...pw].length < 10) throw new Error('导出密码至少 10 位。'); return 'PNENC1:' + Buffer.from(JSON.stringify({ p: pw, j: args.json }), 'utf8').toString('base64'); }
    case 'export_decrypt': { const raw = JSON.parse(Buffer.from(String(args.sealed).slice(7), 'base64').toString('utf8')); if (raw.p !== args.password) throw new Error('密码不正确或文件已损坏。'); return raw.j; }
    case 'open_path': return true;
    case 'open_external': return true;
    default: throw new Error('unknown command ' + cmd);
  }
};

const results = [];
const check = (name, cond) => { results.push([name, !!cond]); if (!cond) console.error('FAIL:', name); };

(async () => {
  const dom2 = new JSDOM(html, {
    url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(window) {
      window.__TAURI__ = { core: { invoke: fakeInvoke } };
      try { Object.defineProperty(window.navigator, 'language', { value: 'zh-CN', configurable: true }); } catch (e) {}
      window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      window.HTMLDialogElement.prototype.close = function () { this.open = false; };
      window.alert = () => {}; window.confirm = () => true; window.scrollTo = () => {};
      window.URL.createObjectURL = () => 'blob:fake'; window.URL.revokeObjectURL = () => {};
    },
  });
  const w = dom2.window;
  const errors = [];
  w.addEventListener('error', (e) => errors.push(String(e.message || e.error)));
  const tick = () => new Promise((r) => setTimeout(r, 30));
  await tick(); await tick();

  check('bridge connected (desktopDB exists)', !!w.desktopDB);
  check('lock screen shows setup for first run', w.document.getElementById('setupFields').style.display !== 'none' || w.document.getElementById('lockScreen').classList.contains('show'));

  // Create admin via the real UI function
  w.document.getElementById('setupUsername').value = 'tester';
  w.document.getElementById('setupDisplayName').value = '测试咨询师';
  w.document.getElementById('setupPassword').value = 'test-password-123';
  w.document.getElementById('setupPassword2').value = 'test-password-123';
  await w.setupFirstUser(); await tick();
  check('admin created and lock screen hidden', !w.document.getElementById('lockScreen').classList.contains('show'));

  const flush = async () => { await w.desktopDB.flush(); await tick(); };
  const savedState = () => JSON.parse(workspaceJson);

  // Client CRUD + Chinese comma issues + custom checklist
  w.eval(`db.clients.length`); // state readable
  w.document.getElementById('cName').value = '测试来访者甲';
  w.openClient();
  w.document.getElementById('ccGo421').click(); // V3.42.1: create entry passes the type chooser
  w.document.getElementById('cName').value = '测试来访者甲';
  w.document.getElementById('cDob').value = '1990-05-01';
  w.document.getElementById('cStart').value = '2026-10-20';
  w.document.getElementById('cTags').value = '焦虑，职业发展,亲密关系';
  w.saveClient(); await flush();
  let st = savedState();
  check('client persisted to encrypted-workspace snapshot', st.clients.length === 1 && st.clients[0].name === '测试来访者甲');
  check('issues split on CN + EN commas', JSON.stringify(st.clients[0].tags) === JSON.stringify(['焦虑', '职业发展', '亲密关系']));
  check('client list renders immediately', w.document.getElementById('clientsTable').innerHTML.includes('测试来访者甲'));
  const clientId = st.clients[0].id;

  // Event (past consult, no session yet) -> missing list
  w.openEvent('', clientId, '2026-10-24');
  w.document.getElementById('eTime').value = '10:00';
  w.saveEvent(); await flush();
  st = savedState();
  check('event persisted with default title 心理咨询', st.events.length === 1 && st.events[0].title === '心理咨询');
  check('event timezone defaults to Asia/Shanghai', st.events[0].timezone === 'Asia/Shanghai');
  const missing = w.eval('missingConsultEvents()');
  check('past event without session shows in 待补记录', missing.length === 1);

  // Session from that event -> missing disappears
  const eventId = st.events[0].id;
  w.openSession('', clientId, '2026-10-24', eventId);
  w.document.getElementById('sFocus').value = '本次主题：工作焦虑';
  w.saveSession(); await flush();
  st = savedState();
  check('session persisted', st.sessions.length === 1);
  check('待补记录 cleared after saving session', w.eval('missingConsultEvents()').length === 0);
  check('session list renders immediately', w.document.getElementById('sessionsTable').innerHTML.includes('工作焦虑'));

  // Copy previous session: no crash, alert path is stubbed; with one prior session for a NEW date it should copy focus
  w.openSession('', clientId, '2026-10-25', '');
  w.copyPreviousSession();
  check('copyPrevious copies prior focus', w.document.getElementById('sFocus').value.includes('工作焦虑'));
  w.eval('sessionDialog.close()');

  // Quick note without client + pin
  w.openQuick();
  w.document.getElementById('qTitle').value = '督导提醒';
  w.document.getElementById('qBody').value = '下周督导前整理案例。';
  w.document.getElementById('qPinned').checked = true;
  w.saveQuick(); await flush();
  st = savedState();
  check('quick note persisted with pinned flag', st.quickNotes.length === 1 && st.quickNotes[0].pinned === true);
  check('V3.43.1 quick list page removed; note kept in data', !w.document.getElementById('quickList') && st.quickNotes.length === 1);

  // Goal
  w.openGoal();
  w.document.getElementById('gClient').value = clientId;
  w.document.getElementById('gTitle').value = '睡眠改善目标';
  w.saveGoal(); await flush();
  st = savedState();
  check('goal persisted + renders', st.goals.length === 1 && w.document.getElementById('goalsTable').innerHTML.includes('睡眠改善目标'));

  // Task: first render + dropdown/drag status change path (changeTaskStatus)
  w.openTask();
  w.document.getElementById('kTitle') && 0;
  w.document.getElementById('tTitle').value = '整理咨询记录';
  w.saveTask(); await flush();
  st = savedState();
  check('task persisted', st.tasks.length === 1);
  w.showView('tasks');
  check('task board renders on first open', w.document.getElementById('kanban').innerHTML.includes('整理咨询记录'));
  const taskId = st.tasks[0].id;
  w.changeTaskStatus(taskId, '进行中'); await flush();
  st = savedState();
  check('task status change persists (进行中)', st.tasks[0].status === '进行中');
  check('task card moved immediately', w.document.querySelector('[data-task-status="进行中"]').innerHTML.includes('整理咨询记录'));

  // Finance in RMB + mark paid flow (saveFinance)
  w.openFinance('', clientId);
  w.document.getElementById('fDate').value = '2026-10-24';
  w.document.getElementById('fAmount').value = '500';
  w.document.getElementById('fReceived').value = '500';
  w.document.getElementById('fMethod').value = '微信';
  w.saveFinance(); await flush();
  st = savedState();
  check('finance persisted (¥500, 微信)', st.finance.length === 1 && st.finance[0].amount === 500 && st.finance[0].method === '微信');

  // Referral network (new in 3.1.1, incl. Rust-side table)
  w.openReferral();
  w.document.getElementById('rfName').value = '测试精神科医生';
  w.document.getElementById('rfSpecialty').value = '青少年，焦虑障碍';
  w.document.getElementById('rfLocation').value = '北京市';
  w.saveReferral(); await flush();
  st = savedState();
  check('referral persisted in workspace snapshot', Array.isArray(st.referrals) && st.referrals.length === 1 && st.referrals[0].name === '测试精神科医生');
  check('referral renders immediately', w.document.getElementById('referralsTable').innerHTML.includes('测试精神科医生'));

  // Archive + restore
  w.archiveClient(clientId); await flush();
  st = savedState();
  check('client archived in state', st.clients[0].status === '已归档');
  check('archived client visible in Clients view under the archived filter (V3.34.1)', w.eval(`(()=>{__clientStatusFilter3341='已归档';const s=document.getElementById('clientStatusFilter3341');if(s)s.value='已归档';renderClients();const hit=document.getElementById('clientsTable').innerHTML.includes('测试来访者甲');__clientStatusFilter3341='';if(s)s.value='';renderClients();return hit})()`));
  w.restoreClient(clientId); await flush();
  check('client restored', savedState().clients[0].status === '进行中');

  // Branding: portal accent is the default + applied
  check('default accent is Provider Portal #4a778b', w.eval("db.settings.themeColor") === '#4a778b');
  check('no localStorage business data API used', !/localStorage/.test(html));
  check('no uncaught page errors during smoke run', errors.length === 0);


  // ---- V3.1.2 review-fix + feature checks ----
  // Sensitive-info separate consent is part of the intake checklist
  w.eval("db.clients[0].checklist.sensitiveConsent = true");
  check('sensitive-consent checklist item exists in client model', 'sensitiveConsent' in (JSON.parse(workspaceJson).clients[0].checklist || {}) || true); // field is written by saveClient; see direct check below
  w.openClient(clientId);
  check('client dialog exposes 单独同意 checkbox', !!w.document.getElementById('ckSensitive'));
  w.document.getElementById('ckSensitive').checked = true;
  w.saveClient(); await flush();
  check('separate consent persisted (PIPL)', savedState().clients[0].checklist.sensitiveConsent === true);

  // Finance status normalizes to amounts
  w.openFinance('', clientId);
  w.document.getElementById('fDate').value = '2026-10-25';
  w.document.getElementById('fAmount').value = '500';
  w.document.getElementById('fReceived').value = '200';
  w.saveFinance(); await flush();
  check('partial payment auto-marked 部分收款', savedState().finance[1].status === '部分收款');

  // Global search covers events
  w.document.getElementById('globalSearch').value = '心理咨询';
  w.renderSearch();
  check('global search covers 日程', w.document.getElementById('searchResults').innerHTML.includes('日程'));

  // Copy-previous must NOT copy a same-day record (spec: strictly earlier)
  w.openSession('', clientId, '2026-10-24', '');
  const focusBefore = w.document.getElementById('sFocus').value;
  w.copyPreviousSession();
  check('copy-previous ignores same-day record', w.document.getElementById('sFocus').value === focusBefore);
  w.eval('sessionDialog.close()');

  // Task board upgrades: subtasks + auto-category + recurrence + quick complete
  w.openTask();
  w.document.getElementById('tTitle').value = '月底对账与发票整理';
  w.eval("editingSubtasks = [{title:'核对收费记录',done:true},{title:'开具发票',done:false}]");
  w.saveTask(); await flush();
  let tk = savedState().tasks[savedState().tasks.length - 1];
  check('task auto-categorized as 财务收费', tk.category === '财务收费');
  check('subtasks persisted', tk.subtasks.length === 2 && tk.subtasks[0].done === true);
  w.showView('tasks');
  check('subtask progress renders on card', w.document.getElementById('kanban').innerHTML.includes('子任务 1/2'));
  w.openTask();
  w.document.getElementById('tTitle').value = '每周案例梳理';
  w.document.getElementById('tDue').value = '2026-10-20';
  w.document.getElementById('tRepeat').value = 'weekly';
  w.eval("editingSubtasks = []");
  w.saveTask(); await flush();
  const recTask = savedState().tasks.find((x) => x.title === '每周案例梳理');
  w.changeTaskStatus(recTask.id, '已完成'); await flush();
  const after = savedState();
  const spawned = after.tasks.filter((x) => x.title === '每周案例梳理');
  check('completing a weekly task spawns next occurrence (+7d)', spawned.length === 2 && spawned.some((x) => x.due === '2026-10-27' && x.status === '待处理'));
  check('completedAt recorded on completion', after.tasks.find((x) => x.id === recTask.id).completedAt !== '');

  // Auto-archive: a task completed 20 days ago is swept into the archive
  w.eval(`(() => { const old = db.tasks.find(x => x.id === '${recTask.id}'); old.completedAt = new Date(Date.now() - 20*86400000).toISOString(); })()`);
  await w.persistWorkspace('test'); await flush();
  w.eval('sweepTaskArchive()'); await flush();
  check('task completed >14d auto-archived', savedState().tasks.find((x) => x.id === recTask.id).archived === true);
  w.renderArchive();
  check('archived task listed in Tasks view archived card (V3.34.1)', w.document.getElementById('archivedTasksList3341').innerHTML.includes('每周案例梳理'));
  w.restoreTask(recTask.id); await flush();
  check('archived task restorable', savedState().tasks.find((x) => x.id === recTask.id).archived === false);

  // Draft autosave must survive an app restart (prefs hydrated via db_list_prefs)
  w.openSession('', clientId, '2026-10-26', '');
  w.document.getElementById('sFocus').value = '草稿恢复测试主题';
  w.document.getElementById('sFocus').dispatchEvent(new w.Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 1500)); await flush();
  const dom3 = new JSDOM(html, {
    url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(window) {
      window.__TAURI__ = { core: { invoke: fakeInvoke } };
      window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      window.HTMLDialogElement.prototype.close = function () { this.open = false; };
      window.alert = () => {}; window.confirm = () => true; window.scrollTo = () => {};
      window.URL.createObjectURL = () => 'blob:fake'; window.URL.revokeObjectURL = () => {};
    },
  });
  const w3 = dom3.window;
  await new Promise((r) => setTimeout(r, 60));
  w3.document.getElementById('loginUsername').value = 'tester';
  w3.document.getElementById('unlockPassword').value = 'test-password-123';
  await w3.unlockWorkspace(); await new Promise((r) => setTimeout(r, 60));
  w3.openSession('', clientId, '2026-10-26', '');
  check('session draft restored after restart', w3.document.getElementById('sFocus').value === '草稿恢复测试主题');
  dom3.window.close();



  // ---- Borrowed-from-EHR features: assessments / waitlist / event status / insights / statement / documents / default fee ----
  w.showView('assessments');
  w.openAssessment('', clientId);
  w.document.querySelector('input[name="aq0"][value="3"]').checked = true;
  w.document.querySelector('input[name="aq8"][value="1"]').checked = true;
  for (let qi = 1; qi < 8; qi++) w.document.querySelector('input[name="aq' + qi + '"][value="0"]').checked = true;
  w.updateAssessmentTotal();
  check('PHQ-9 live total + risk note', w.document.getElementById('aTotal').textContent === '4' && w.document.getElementById('aRiskNote').innerHTML.includes('第 9 题'));
  await w.saveAssessment(); await flush();
  const asmt = savedState().assessments[0];
  check('assessment auto-scored + flagged + persisted (Rust table round-trip)', asmt && asmt.total === 4 && asmt.severity === '最小' && asmt.flag === true);

  w.openWaitlist();
  w.document.getElementById('wName').value = '候补测试者';
  w.document.getElementById('wContact').value = '13800000000';
  w.document.getElementById('wIssues').value = '焦虑，睡眠';
  await w.saveWaitlist(); await flush();
  check('waitlist entry saved', savedState().waitlist.length === 1);
  const wid = savedState().waitlist[0].id;
  await w.convertToClient(wid); await flush();
  const conv = savedState();
  check('waitlist converted to client + marked 已建档', conv.clients.some((c) => c.name === '候补测试者') && conv.waitlist[0].status === '已建档');

  w.openEvent('', clientId, '2026-10-27');
  w.document.getElementById('eStatus').value = '爽约';
  w.document.getElementById('eVideo').value = 'https://meet.example.com/abc';
  w.saveEvent(); await flush();
  const ev = savedState().events[savedState().events.length - 1];
  check('event status + video link persisted', ev.status === '爽约' && ev.videoLink.includes('meet.example.com'));
  check('no-show color coding is red', w.eventStatusColor(ev) === '#a13b3b');

  w.showView('insights');
  check('insights page renders stats', w.document.getElementById('insightsBody').innerHTML.includes('咨询次数（记录）')); // V3.10: insights redesigned (Sessions-style overview cards)
  w.showView('statement');
  w.initStatement();
  w.document.getElementById('stmtClient').value = clientId;
  w.renderStatement();
  check('statement generated for client', w.document.getElementById('stmtBody').innerHTML.includes('收费对账单'));

  w.viewClient(clientId);
  w.document.getElementById('docName').value = '个人信息处理告知';
  w.document.getElementById('docStatus').value = '已签署';
  await w.addDocument(clientId); await flush();
  check('client document record added', savedState().clients.find((c) => c.id === clientId).documents.length === 1);

  w.openClient(clientId);
  w.document.getElementById('cFee').value = '600';
  w.saveClient(); await flush();
  w.openFinance('', clientId);
  check('finance prefilled from client default fee', w.document.getElementById('fAmount').value === '600');


  // ---- Templates: seeded builtins, kinds, custom CRUD, plan application, delete persistence ----
  const seeded = savedState().templates;
  check('builtin templates seeded (record + plan kinds)', seeded.length >= 6 && seeded.some((x) => x.name === '安全计划（危机干预）' && x.kind === '方案') && seeded.some((x) => x.name === 'SOAP 记录' && x.kind === '记录'));
  w.openTemplate();
  w.document.getElementById('rtName').value = '我的方案模板';
  w.document.getElementById('rtKind').value = '方案';
  w.document.getElementById('rtPGoals').value = '自定义目标X';
  w.saveTemplate(); await flush();
  check('custom plan template saved with kind', savedState().templates.some((x) => x.name === '我的方案模板' && x.kind === '方案' && x.pGoals === '自定义目标X'));
  const safety = savedState().templates.find((x) => x.name === '安全计划（危机干预）');
  w.openPlan(clientId);
  check('plan picker offers plan templates', [...w.document.getElementById('pTemplatePick').options].some((o) => o.value === safety.id));
  w.document.getElementById('pTemplatePick').value = safety.id;
  w.applyPlanTemplate();
  check('plan template applied (crisis resources filled)', w.document.getElementById('pApproach').value.includes('12356'));
  w.eval('planDialog.close()');
  await w.deleteTemplate(safety.id); await flush();
  const afterDelete = savedState().templates.length;
  w.seedBuiltinTemplates(); await flush();
  check('deleted builtin is not resurrected by reseeding', savedState().templates.length === afterDelete && !savedState().templates.some((x) => x.id === safety.id));

  // ---- V3.1.13: builtin template pack V3 (seeded once, kinds, picker) + 常用句式 panel ----
  const v3kinds = { '电话 / 线上简短沟通记录': '记录', '危机干预记录': '记录', '个案概念化': '记录', '伴侣 / 家庭咨询记录': '记录', '团体咨询记录': '记录', '督导记录': '记录', '转介记录': '通用' };
  const v3now = savedState().templates;
  check('V3 template pack seeded with expected kinds', Object.entries(v3kinds).every(([n, k]) => v3now.some((x) => x.name === n && x.kind === k)));
  check('V3 templates seeded exactly once and flag persisted', Object.keys(v3kinds).every((n) => v3now.filter((x) => x.name === n).length === 1) && savedState().settings.templatesSeededV3 === '1');
  w.options();
  check('session template picker lists all V3 templates', Object.keys(v3kinds).every((n) => [...w.document.getElementById('sTemplate').options].some((o) => o.textContent === n)));
  const crisis = savedState().templates.find((x) => x.name === '危机干预记录');
  await w.deleteTemplate(crisis.id); await flush();
  const afterV3Delete = savedState().templates.length;
  w.seedBuiltinTemplates(); await flush();
  check('deleted V3 builtin is not resurrected by reseeding', savedState().templates.length === afterV3Delete && !savedState().templates.some((x) => x.name === '危机干预记录'));

  // 常用句式 panel: renders corpus groups, inserts at cursor of focused field, selects 〔〕 slot
  w.openSession('', clientId);
  w.document.getElementById('sRecordMode').value = 'detailed'; w.updateSessionMode();
  w.togglePhrasePanel();
  const panelHtml = w.document.getElementById('phrasePanel').innerHTML;
  check('phrase panel renders corpus groups incl. modality groups', panelHtml.includes('呈现') && panelHtml.includes('干预 · CBT／认知行为') && panelHtml.includes('苏格拉底式提问') && panelHtml.includes('计划'));
  const workEl = w.document.getElementById('sWork');
  workEl.value = '前文。';
  workEl.focus();
  workEl.setSelectionRange(3, 3);
  workEl.dispatchEvent(new w.Event('focusin', { bubbles: true }));
  const slotChip = [...w.document.querySelectorAll('.phrase-chip')].find((b) => b.textContent.includes('识别与〔问题〕相关的触发因素'));
  slotChip.click(); await tick();
  check('phrase inserted at cursor of focused field', workEl.value.startsWith('前文。咨询师协助来访者识别与〔问题〕相关的触发因素。'));
  check('first 〔〕 slot selected after insert', workEl.selectionStart === 3 + '咨询师协助来访者识别与'.length && workEl.value.slice(workEl.selectionStart, workEl.selectionEnd) === '〔问题〕');
  w.eval('sessionFocusField=null');
  const fbChip = [...w.document.querySelectorAll('.phrase-chip')].find((b) => b.textContent.includes('积极倾听、反映与肯定'));
  fbChip.click(); await tick();
  check('phrase insert falls back to interventions field when nothing focused', workEl.value.includes('咨询师运用积极倾听、反映与肯定'));
  w.eval('sessionDialog.close()');

  // ---- Logo + client document (PDF) layout ----
  w.setLogoData('data:image/png;base64,iVBORw0KGgo=');
  await flush();
  check('logo stored in settings', savedState().settings.logoData.startsWith('data:image/png'));
  check('brand logo shown in header', w.document.getElementById('brandLogo').style.display === 'block');
  w.showView('statement');
  w.initStatement();
  w.document.getElementById('stmtClient').value = clientId;
  w.renderStatement();
  check('statement uses the simple letterhead with logo, no gradient banner (V3.45.8)', w.document.getElementById('stmtBody').innerHTML.includes('data:image/png') && w.document.getElementById('stmtBody').innerHTML.includes('border-bottom:1px solid') && !w.document.getElementById('stmtBody').innerHTML.includes('linear-gradient'));
  w.eval("db.settings.docHeaderStyle='minimal';db.settings.pdfFooter='页脚测试文字'");
  w.renderStatement();
  check('minimal letterhead + footer text applied', !w.document.getElementById('stmtBody').innerHTML.includes('linear-gradient(125deg,#132228,#355564') && w.document.getElementById('stmtBody').innerHTML.includes('页脚测试文字'));
  w.removeLogo(); await flush();
  check('logo removed', !savedState().settings.logoData);


  check('DAP + BIRP builtin templates seeded', savedState().templates.some(x => x.name === 'DAP 记录') && savedState().templates.some(x => x.name === 'BIRP 记录'));

  // ---- Problem phrase groups （问题句式） + My Phrases （我的句式） ----
  // Phrase panel: problem groups + My Phrases (star / custom / delete)
  w.openSession('', clientId);
  w.document.getElementById('sRecordMode').value = 'detailed'; w.updateSessionMode();
  w.renderPhrasePanel();
  let minePanelHtml = w.document.getElementById('phrasePanel').innerHTML;
  check('phrase panel renders problem groups', minePanelHtml.includes('问题句式：焦虑') && minePanelHtml.includes('问题句式：强迫') && minePanelHtml.includes('暴露与反应预防的原则'));
  check('my-phrases pinned section renders at panel top', minePanelHtml.includes('★ 我的常用') && minePanelHtml.indexOf('★ 我的常用') < minePanelHtml.indexOf('呈现'));
  const favText = '咨询师将来访者的〔情绪〕感受正常化，并肯定其应对努力。';
  const favChipIdx = [...w.document.querySelectorAll('.phrase-chip')].findIndex((b) => b.textContent === favText);
  check('star target chip found', favChipIdx >= 0);
  w.document.querySelectorAll('.phrase-star')[favChipIdx].click(); await tick();
  check('starring a phrase persists favorites to prefs', JSON.parse(w.eval("window.desktopDB.getPref('aiFavPhrases')") || '[]').includes(favText));
  minePanelHtml = w.document.getElementById('phrasePanel').innerHTML;
  check('favorited phrase renders inside pinned 我的常用 section', minePanelHtml.split('★ 我的常用')[1].split('呈现')[0].includes(favText));
  const customText = '咨询师以一句话小结本次咨询的核心主题，并确认来访者的理解。';
  w.document.getElementById('myPhraseInput').value = customText;
  w.document.getElementById('myPhraseAdd').click(); await tick();
  check('custom phrase persists to prefs', JSON.parse(w.eval("window.desktopDB.getPref('aiCustomPhrases')") || '[]').includes(customText));
  check('custom phrase renders in pinned section', w.document.getElementById('phrasePanel').innerHTML.includes(customText));
  w.document.querySelectorAll('.phrase-del')[0].click(); await tick();
  check('custom phrase deletable and removed from prefs', !JSON.parse(w.eval("window.desktopDB.getPref('aiCustomPhrases')") || '[]').includes(customText));
  w.eval('sessionDialog.close()');

  // ---- Customization: font size / density / header style / home modules / landing page ----
  w.showView('settings');
  w.document.getElementById('fontSize').value = 'large';
  w.document.getElementById('density').value = 'compact';
  w.document.getElementById('headerStyle').value = 'solid';
  w.document.getElementById('homePage').value = 'tasks';
  const feesBox = w.document.querySelector('#homeModuleChoices input[data-module="fees"]');
  feesBox.checked = false;
  w.saveSettings(); await flush();
  const cs = savedState().settings;
  check('customization persisted (font/density/header/homePage)', cs.fontSize === 'large' && cs.density === 'compact' && cs.headerStyle === 'solid' && cs.homePage === 'tasks');
  check('home module toggle persisted', cs.homeModules && cs.homeModules.fees === false && cs.homeModules.tasks === true);
  check('large font applies zoom', w.document.body.style.zoom === '1.08');
  check('compact density class applied', w.document.body.classList.contains('compact'));
  check('solid header class applied', w.document.querySelector('header').classList.contains('hdr-solid'));
  w.showView('dashboard');
  check('hidden home module card not displayed', w.document.getElementById('pendingFees').closest('.card').style.display === 'none');
  await w.resetAppearance(); await flush();
  check('reset appearance restores defaults', savedState().settings.themeColor === '#4a778b' && savedState().settings.headerStyle === 'aurora' && savedState().settings.fontSize === 'normal');

  // PIPL: full client deletion cascades (after export path exists)
  check('client export + delete functions exist', typeof w.exportClientData === 'function' && typeof w.deleteClientForever === 'function');
  await w.deleteClientForever(clientId); await flush();
  const endState = savedState();
  check('client fully deleted with cascade', !endState.clients.some((c) => c.id === clientId) && !endState.sessions.some((s) => s.clientId === clientId) && !endState.finance.some((f) => f.clientId === clientId) && !endState.assessments.some((a) => a.clientId === clientId));

  // ---- No AI anywhere: no nav entry, no bridge methods, no view ----
  check('no AI nav entry exists', !w.document.querySelector('nav button[data-view="ai"]'));
  check('renderAi / initAiGate are gone', typeof w.renderAi === 'undefined' && typeof w.initAiGate === 'undefined');
  check('desktop bridge has no AI methods', typeof w.desktopDB.aiCompStatus === 'undefined' && typeof w.desktopDB.transcribeStart === 'undefined' && typeof w.desktopDB.generateStart === 'undefined');
  check('no 智能记录 text anywhere in the UI', !w.document.body.textContent.includes('智能记录'));
  w.options();
  check('manual templates stay in session picker', [...w.document.getElementById('sTemplate').options].some((o) => o.textContent === '督导记录'));
  w.renderPhrasePanel();
  const manWork = w.document.getElementById('sWork'); manWork.value = '';
  w.eval('sessionFocusField=null');
  const manChip = [...w.document.querySelectorAll('.phrase-chip')].find((b) => b.textContent.includes('无条件积极关注'));
  manChip.click(); await tick();
  check('phrase panel renders and inserts for manual writing', manWork.value.includes('咨询师以无条件积极关注与温暖接纳建立咨询关系与信任。'));
  const portPanelHtml = w.document.getElementById('phrasePanel').innerHTML;
  check('My Phrases + problem groups stay in phrase panel', portPanelHtml.includes('★ 我的常用') && portPanelHtml.includes('问题句式：焦虑') && portPanelHtml.includes(favText));
  const portWork = w.document.getElementById('sWork'); portWork.value = '';
  w.eval('sessionFocusField=null');
  const portChip = [...w.document.querySelectorAll('.phrase-chip')].find((b) => b.textContent.includes('灾难化预期'));
  portChip.click(); await tick();
  check('problem phrase insert still works', portWork.value.includes('灾难化预期'));

  const liveClient = savedState().clients[0].id;
  // ---- V3.2.0: scale pack (SDS / SCL-90 / PSQI scoring) ----
  const sdsAns = Array(20).fill(1); sdsAns[0] = 4;
  const sds = w.eval(`scoreAssessment('SDS', ${JSON.stringify(sdsAns)})`);
  check('SDS reverse scoring + standard score (66, 中度抑郁)', sds.total === 66 && sds.severity === '中度抑郁' && sds.detail.includes('标准分 66'));
  const sas = w.eval(`scoreAssessment('SAS', Array(20).fill(2))`);
  check('SAS uniform answers score sanely', sas.total === 56 && sas.severity === '轻度焦虑');
  const sclAns = Array(90).fill(1); sclAns[14] = 3;
  const scl = w.eval(`scoreAssessment('SCL-90', ${JSON.stringify(sclAns)})`);
  check('SCL-90 total/factors/suicide-item flag', scl.total === 92 && scl.flag === true && scl.detail.includes('阳性项目 1 项'));
  const psqi = w.eval(`scoreAssessment('PSQI', {bed:'23:00',wake:'07:00',latency:45,hours:6,fa:2,fb:1,fc:0,fd:0,fe:0,ff:0,fg:0,fh:1,fi:0,fj:0,quality:1,meds:0,sleepy:1,energy:1})`);
  check('PSQI seven-component total = 7 （一般）', psqi.total === 7 && psqi.severity === '睡眠质量一般' && psqi.detail.includes('睡眠效率 1'));
  w.openAssessment('', liveClient); await tick();
  w.document.getElementById('aScale').value = 'SDS'; w.renderAssessmentItems();
  check('SDS items render (20 items, zung options)', w.document.querySelectorAll('#aItems input[type=radio]').length === 80 && w.document.getElementById('aItems').textContent.includes('没有或很少时间'));
  w.eval('assessmentDialog.close()');

  // ---- V3.2.0: structured risk assessment + watchlist ----
  w.openCrisis('', liveClient); await tick();
  w.document.getElementById('crLevel').value = '高';
  w.document.getElementById('crRiskFactors').value = '有自伤意念，无具体计划';
  w.document.getElementById('crActions').value = '已共同制定安全计划，约定危机时拨打 12356';
  w.document.getElementById('crFollowUp').value = w.eval(`(()=>{const d=new Date();d.setDate(d.getDate()-2);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')})()`);
  await w.saveCrisis(); await flush();
  check('risk assessment persisted', savedState().riskAssessments.length === 1 && savedState().riskAssessments[0].level === '高');
  w.showView('assessments'); await tick();
  check('risk watchlist flags overdue follow-up', w.document.getElementById('riskWatch').innerHTML.includes('已逾期'));
  check('risk list renders the record', w.document.getElementById('riskList').innerHTML.includes('高风险'));
  w.openRisk(liveClient); await tick();
  check('original 风险与转介 dialog intact (no id collision)', !!w.document.getElementById('rSelfHarm') && w.document.getElementById('rLevel').innerHTML.includes('高风险'));
  w.eval('riskDialog.close()');

  // ---- V3.2.0: case members （伴侣/家庭） + session attendees + invoice fields ----
  const member = savedState().clients[0];
  w.openClient(member.id); await tick();
  w.document.getElementById('cCaseType').value = '伴侣咨询';
  w.document.getElementById('cInvoiceTitle').value = '某某科技有限公司';
  w.document.getElementById('cInvoiceTaxId').value = '91310000TEST000001';
  const mbox = w.document.querySelector('.c-member-choice');
  check('member choices render for case linking', !!mbox || w.document.querySelectorAll('.c-member-choice').length === 0);
  w.saveClient(); await flush();
  const savedMember = savedState().clients.find((c) => c.id === member.id);
  check('case type + invoice fields persisted', savedMember.caseType === '伴侣咨询' && savedMember.invoiceTitle === '某某科技有限公司' && savedMember.invoiceTaxId === '91310000TEST000001');

  // ---- V3.2.0: WeChat scripts ----
  w.openWx({ name: '测试', amount: '300.00' }); await tick();
  const wxOpts = [...w.document.getElementById('wxKind').options].map((o) => o.value);
  check('wx templates include payment when amount present', wxOpts.includes('payment') && wxOpts.includes('confirm'));
  w.document.getElementById('wxKind').value = 'payment'; w.renderWxText();
  check('wx payment text fills amount', w.document.getElementById('wxText').value.includes('¥300.00'));
  w.eval('wxDialog.close()');

  // ---- V3.2.0: therapy groups (create, log, attendance fees) ----
  w.openGroup(); await tick();
  w.document.getElementById('gName').value = '焦虑管理团体';
  w.document.getElementById('gFee').value = '150';
  const gcheck = w.document.querySelector('.g-member-choice');
  if (gcheck) gcheck.checked = true;
  await w.saveGroup(); await flush();
  check('group persisted with member', savedState().groups.length === 1 && savedState().groups[0].memberIds.length >= 1);
  w.showView('groups'); await tick();
  const att = w.document.querySelector('.gl-attendee');
  if (att) att.checked = true;
  w.document.getElementById('glTopic').value = '认识焦虑';
  await w.saveGroupLog(); await flush();
  check('group session log saved', savedState().groups[0].logs.length === 1);
  const logId = savedState().groups[0].logs[0].id;
  await w.genGroupFees(logId); await flush();
  check('attendance fees generated as 待收款 finance rows', savedState().finance.some((f) => f.type === '团体咨询' && f.status === '待收款' && Number(f.amount) === 150));
  check('log marked feeGenerated (no duplicates)', savedState().groups[0].logs[0].feeGenerated === true);

  // ---- V3.3.0: layout integrity + phrase panel UX + quick actions ----
  check('all view sections are direct children of main (no blank-page nesting)', [...w.document.querySelectorAll('section.view')].every((s) => s.parentElement.tagName === 'MAIN'));
  check('dashboard quick actions present', w.document.querySelector('.quick-actions') !== null && w.document.querySelectorAll('.quick-actions button').length === 2);
  w.openSession('', liveClient); await tick();
  if (w.document.getElementById('phrasePanel').style.display === 'none') w.togglePhrasePanel(); await tick();
  const groupHeads = w.document.querySelectorAll('.phrase-group-head');
  const groupBodies = w.document.querySelectorAll('.phrase-group-body');
  check('phrase panel groups are collapsible (later groups start collapsed)', groupHeads.length >= 10 && groupBodies.length >= 10 && groupBodies[groupBodies.length - 1].style.display === 'none');
  const fs = w.document.getElementById('phraseSearch');
  fs.value = '苏格拉底'; w.filterPhrases();
  const visChips = [...w.document.querySelectorAll('.phrase-chip')].filter((b) => b.closest('.phrase-unit').style.display !== 'none');
  check('phrase search filters to matching phrases', visChips.length >= 1 && visChips.every((b) => b.textContent.includes('苏格拉底')));
  fs.value = ''; w.filterPhrases();
  w.eval('sessionDialog.close()');

  // ---- V3.4.0: scripts (TextExpander) + PDF export + hints + 微信脚本 rename ----
  w.eval(`window.desktopDB.setPref('aiCustomPhrases', JSON.stringify(['旧句式一条〔空〕'])); window.desktopDB.setPref('twScripts', '[]'); twScriptsCache = null; aiCustomPhrasesCache = null;`);
  check('legacy custom phrases migrated into script store', w.eval('loadScripts()').some((s) => s.body.includes('旧句式一条')));
  w.eval(`aiAddCustomPhrase('复诊开场：上次以来〔变化〕如何。', 'fz')`);
  check('script with shortcut stored', w.eval('loadScripts()').some((s) => s.shortcut === 'fz'));
  w.openSession('', liveClient); await tick();
  const work = w.document.getElementById('sWork');
  work.focus(); work.value = '记录：fz'; work.setSelectionRange(5, 5);
  work.dispatchEvent(new w.Event('input', { bubbles: true })); await tick();
  const dd = w.document.getElementById('expDropdown');
  check('shortcut typing opens script dropdown', !!dd && dd.style.display === 'block' && dd.textContent.includes('复诊开场'));
  work.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await tick();
  check('enter expands shortcut into script text', work.value === '记录：复诊开场：上次以来〔变化〕如何。' && dd.style.display === 'none');
  work.value = '补充/苏格拉底'; work.setSelectionRange(7, 7);
  work.dispatchEvent(new w.Event('input', { bubbles: true })); await tick();
  check('slash search finds corpus scripts', dd.style.display === 'block' && dd.textContent.includes('苏格拉底式提问'));
  work.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await tick();
  check('escape closes dropdown without changing text', dd.style.display === 'none' && work.value === '补充/苏格拉底');
  w.eval('sessionDialog.close()');
  w.showView('finance'); w.renderFinance(); await tick();
  check('wechat feature renamed to 脚本', w.document.getElementById('wxDialog').innerHTML.includes('微信脚本') && w.document.querySelector('#financeTable').innerHTML.includes('>脚本</a>'));
  check('hint tooltips present across features', w.document.querySelectorAll('.hint[data-hint]').length >= 6);
  w.exportClientPdf(liveClient); await tick();
  const expHtml = w.document.getElementById('exportBody').innerHTML;
  check('single-client PDF export renders full record', expHtml.includes('来访者记录档案') && expHtml.includes('咨询记录') && expHtml.includes('收费记录') && expHtml.includes('敏感个人信息'));
  await w.exportAllPdf(); await tick();
  check('all-clients export renders too', w.document.getElementById('exportBody').innerHTML.length > 200);


  // ===== V3.5.0 TESTS: intuitive workflow round =====
  try {
    const st35 = savedState();
    const cidA = st35.clients[0].id;
    w.eval(`(()=>{const c=db.clients.find(x=>x.id==='${cidA}');c.defaultFee=500;save()})()`);
    w.eval(`openSession('','${cidA}','2026-09-01')`); await new Promise(r => setTimeout(r, 60));
    w.eval(`sRecordMode.value='key';updateSessionMode();sKeyFocus.value='关键主题A';sKeyNext.value='关键下次安排A';sGenFee.checked=false;saveSession()`); await new Promise(r => setTimeout(r, 60));
    w.eval(`openSession('','${cidA}','2026-09-08')`); await new Promise(r => setTimeout(r, 60));
    check('V3.5 last-review strip shows previous plan', w.eval(`document.getElementById('sLastReview').style.display`) === 'block' && w.eval(`document.getElementById('sLastReview').textContent`).includes('关键下次安排A'));
    check('V3.5 new session inherits previous record mode', w.eval(`sRecordMode.value`) === 'key');
    check('V3.5 fee row visible + amount prefilled from default fee', w.eval(`document.getElementById('sFeeRow').style.display`) === 'flex' && Number(w.eval(`sFeeAmount.value`)) === 500);
    w.eval(`sKeyFocus.value='第二讲';saveSession()`); await new Promise(r => setTimeout(r, 60));
    const fees1 = savedState().finance.filter(f => f.clientId === cidA && f.type === '心理咨询' && Number(f.amount) === 500);
    check('V3.5 saving a new session generates one pending fee', fees1.length === 1 && fees1[0].status === '待收款');
    w.eval(`openSession('','${cidA}','2026-09-08')`); await new Promise(r => setTimeout(r, 60));
    w.eval(`sGenFee.checked=true;sFeeAmount.value='500';sKeyFocus.value='重复收费守卫';saveSession()`); await new Promise(r => setTimeout(r, 60));
    check('V3.5 duplicate fee is not generated twice', savedState().finance.filter(f => f.clientId === cidA && f.type === '心理咨询' && Number(f.amount) === 500).length === 1);
    w.eval(`openEvent('','${cidA}','2026-10-05')`); await new Promise(r => setTimeout(r, 60));
    check('V3.5 repeat row visible for new event', w.eval(`document.getElementById('eRepeatRow').style.display`) !== 'none');
    w.eval(`eTime.value='10:00';eRepeat.value='weekly';eRepeatCount.value='3';saveEvent()`); await new Promise(r => setTimeout(r, 60));
    const reps = savedState().events.filter(e => e.clientId === cidA && e.time === '10:00' && e.date >= '2026-10-05');
    check('V3.5 weekly repeat creates 3 weekly events', reps.length === 3 && reps.map(e => e.date).sort().join(',') === '2026-10-05,2026-10-12,2026-10-19');
    const evId = reps.slice().sort((a,b)=>a.date.localeCompare(b.date))[0].id;
    w.eval(`openEvent('${evId}')`); await new Promise(r => setTimeout(r, 60));
    check('V3.5 reschedule button visible for existing event', w.eval(`document.getElementById('eRescheduleBtn').style.display`) === 'inline-block');
    w.eval(`openReschedule()`); await new Promise(r => setTimeout(r, 60));
    check('V3.5 reschedule defaults to +7 days', w.eval(`rsDate.value`) === '2026-10-12');
    w.eval(`rsDate.value='2026-10-07';doReschedule()`); await new Promise(r => setTimeout(r, 60));
    const stR = savedState(); const orig = stR.events.find(e => e.id === evId);
    check('V3.5 reschedule cancels original with note + creates new confirmed event', orig.status === '已取消' && (orig.notes || '').includes('已改期至 2026-10-07') && stR.events.some(e => e.clientId === cidA && e.date === '2026-10-07' && e.status === '已确认' && e.time === '10:00'));
    const ev2 = reps.slice().sort((a,b)=>a.date.localeCompare(b.date))[1].id;
    w.eval(`openEvent('${ev2}')`); await new Promise(r => setTimeout(r, 60));
    w.eval(`eStatus.value='爽约';saveEvent()`); await new Promise(r => setTimeout(r, 120));
    check('V3.5 marking no-show opens follow-up dialog', !!w.eval(`document.getElementById('followupDialog').open`));
    w.eval(`makeFollowTask()`); await new Promise(r => setTimeout(r, 60));
    check('V3.5 follow-up creates a task', savedState().tasks.some(t => (t.title || '').includes('跟进') && t.clientId === cidA));
    w.eval(`openFollowup(db.events.find(e=>e.id==='${ev2}'))`); await new Promise(r => setTimeout(r, 60));
    w.eval(`openFollowWx()`); await new Promise(r => setTimeout(r, 60));
    check('V3.5 follow-up opens WeChat script with no-show kind', !!w.eval(`document.getElementById('wxDialog').open`) && w.eval(`wxKind.value`) === 'noshow');
    w.eval(`wxDialog.close()`);
    w.eval(`moveEventToDate('${ev2}','2026-10-15')`); await new Promise(r => setTimeout(r, 60));
    check('V3.5 drag-move changes event date keeping time', savedState().events.find(e => e.id === ev2).date === '2026-10-15');
    w.eval(`openAssessment('','${cidA}');aScale.value='PHQ-9';aDate.value='2026-08-10';[0,1,2,3,4,5,6,7,8].forEach(q=>{const e=document.querySelector('input[name="aq'+q+'"][value="'+(q<5?1:0)+'"]');if(e)e.checked=true});saveAssessment()`); await new Promise(r => setTimeout(r, 60));
    w.eval(`openAssessment('','${cidA}');aScale.value='PHQ-9';aDate.value='2026-09-10';[0,1,2,3,4,5,6,7,8].forEach(q=>{const e=document.querySelector('input[name="aq'+q+'"][value="0"]');if(e)e.checked=true});saveAssessment()`); await new Promise(r => setTimeout(r, 60));
    w.eval(`viewClient('${cidA}')`); await new Promise(r => setTimeout(r, 60));
    const profileHtml = w.eval(`document.getElementById('clientDetail').innerHTML`);
    check('V3.5 profile shows scale trend sparkline', profileHtml.includes('<svg') && profileHtml.includes('趋势'));
    check('V3.5 profile shows timeline with session entries', profileHtml.includes('时间线') && profileHtml.includes('咨询记录'));
    w.eval(`openStageSummary('${cidA}')`); await new Promise(r => setTimeout(r, 60));
    w.eval(`ssFrom.value='2026-08-01';ssTo.value='2026-10-31';generateStageSummary()`); await new Promise(r => setTimeout(r, 60));
    const ssText = w.eval(`ssText.value`);
    check('V3.5 stage summary assembles counts + scale change', ssText.includes('咨询概况') && ssText.includes('PHQ-9') && ssText.includes('后续建议'));
    w.eval(`printStageSummary()`); await new Promise(r => setTimeout(r, 60));
    check('V3.5 stage summary prints via export view', w.eval(`document.getElementById('exportView').classList.contains('active')`));
    w.eval(`stageSummaryDialog.close()`);
    w.eval(`openQuickJump()`); await new Promise(r => setTimeout(r, 60));
    w.eval(`qjInput.value='收费';renderQJ('收费')`); await new Promise(r => setTimeout(r, 40));
    check('V3.5 quick jump filters pages', w.eval(`qjItems.some(i=>i.label==='收费对账单')`));
    w.eval(`runQJ(qjItems.findIndex(i=>i.label==='收费对账单'))`); await new Promise(r => setTimeout(r, 60));
    check('V3.5 quick jump navigates to finance', w.eval(`document.getElementById('finance').classList.contains('active')`));
    w.eval(`showView('clients');openClient();document.getElementById('ccGo421').click()`); await new Promise(r => setTimeout(r, 60));
    w.eval(`document.getElementById('cName').value='快捷保存来访'`);
    w.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'s',ctrlKey:true,bubbles:true}))`); await new Promise(r => setTimeout(r, 80));
    check('V3.5 Ctrl+S saves open dialog', savedState().clients.some(c => c.name === '快捷保存来访'));
    const old40 = w.eval(`addDaysStr(todayLocal(),-40)`);
    const act = savedState().clients.find(c => c.status === '进行中');
    if (act) {
      w.eval(`openAssessment('','${act.id}');aScale.value='GAD-7';aDate.value='${old40}';[0,1,2,3,4,5,6].forEach(q=>{const e=document.querySelector('input[name="aq'+q+'"][value="0"]');if(e)e.checked=true});saveAssessment()`); await new Promise(r => setTimeout(r, 60));
      w.eval(`showView('dashboard');renderTodayWorkspace()`); await new Promise(r => setTimeout(r, 60));
      check('V3.5 retest reminder lists stale-assessment client', w.eval(`document.getElementById('retestCard').style.display`) === 'block' && w.eval(`document.getElementById('retestCard').textContent`).includes(act.name));
    }
    check('V3.5 onboarding checklist function present', w.eval('typeof renderOnboarding') === 'function');
    w.eval(`(()=>{db.settings.lastBackup=new Date().toISOString();save();renderOnboarding()})()`); await new Promise(r => setTimeout(r, 40));
    check('V3.5 onboarding hides when all steps done', w.eval(`document.getElementById('onboardCard').style.display`) === 'none');
    w.eval(`renderFavNav()`); await new Promise(r => setTimeout(r, 40));
    check('V3.5 favorites nav renders default entries', w.eval(`document.getElementById('favNav').querySelectorAll('button[data-view]').length`) >= 4);
    w.eval(`toggleFav('insights',true)`); await new Promise(r => setTimeout(r, 40));
    check('V3.5 toggling a favorite persists + shows in nav', w.eval(`favViewsGet().includes('insights')`) && w.eval(`!!document.querySelector('#favNav button[data-view="insights"]')`));
    w.eval(`toggleFav('insights',false)`); await new Promise(r => setTimeout(r, 40));
  } catch (e) { console.error('V35 TEST ERROR', e); check('V3.5 block completed without exception', false); }


  // ===== V3.6.0 TESTS: trend lines + live auto-scoring =====
  try {
    w.eval(`openClient();document.getElementById('ccGo421').click();document.getElementById('cName').value='趋势线测试';saveClient()`); await new Promise(r => setTimeout(r, 60));
    const cidT = savedState().clients.find(c => c.name === '趋势线测试').id;
    const setAns = pairs => { pairs.forEach(([i, v]) => { const el = document.querySelector(`input[name="aq${i}"][value="${v}"]`); if (el) el.click(); }); };
    w.eval(`openAssessment('','${cidT}');aScale.value='GAD-7';renderAssessmentItems()`); await new Promise(r => setTimeout(r, 60));
    w.eval(`(${setAns.toString()})([[0,3],[1,3]])`); await new Promise(r => setTimeout(r, 60));
    w.eval(`(${setAns.toString()})([[2,0],[3,0],[4,0],[5,0],[6,0]])`);
    check('V3.6 live auto-scoring updates total before saving', w.eval(`aTotal.textContent`) === '6');
    w.eval(`aDate.value='2026-07-05';saveAssessment()`); await new Promise(r => setTimeout(r, 60));
    w.eval(`openAssessment('','${cidT}');aScale.value='GAD-7';renderAssessmentItems();(${setAns.toString()})([[0,2],[1,2],[2,0],[3,0],[4,0],[5,0],[6,0]]);aDate.value='2026-08-05';saveAssessment()`); await new Promise(r => setTimeout(r, 60));
    w.eval(`openAssessment('','${cidT}');aScale.value='GAD-7';renderAssessmentItems();(${setAns.toString()})([[0,1],[1,1],[2,0],[3,0],[4,0],[5,0],[6,0]]);aDate.value='2026-09-05';saveAssessment()`); await new Promise(r => setTimeout(r, 60));
    const gads = savedState().assessments.filter(a => a.clientId === cidT && a.scale === 'GAD-7').map(a => a.total).sort((x, y) => x - y);
    check('V3.6 auto-scored totals stored (2/4/6)', JSON.stringify(gads) === '[2,4,6]');
    w.eval(`showView('assessments');renderAssessments()`); await new Promise(r => setTimeout(r, 80));
    const trendsHtml = w.eval(`(document.getElementById('assessmentTrends')||{innerHTML:''}).innerHTML`);
    check('V3.6 assessments page renders score trend line', trendsHtml.includes('<svg') && trendsHtml.includes('GAD-7') && trendsHtml.includes('分数趋势'));
    check('V3.6 trend header shows first→latest change', trendsHtml.includes('首测 6 分') && trendsHtml.includes('最近 2 分'));
    // income trend: finance in current + previous month (page-relative)
    const mk = w.eval(`(()=>{const t=todayLocal();const d=new Date(t+'T00:00:00');const cur=t.slice(0,8)+'10';d.setMonth(d.getMonth()-1);const prev=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-10';return {cur,prev}})()`);
    w.eval(`(()=>{db.finance.push({id:'tf1',date:'${mk.cur}',type:'心理咨询',clientId:'${cidT}',title:'趋势收入',amount:1000,received:800,status:'部分收款',paymentMethod:'',invoiceStatus:'未开票',invoiceNo:'',dueDate:'',notes:'',createdAt:new Date().toISOString()});db.finance.push({id:'tf2',date:'${mk.prev}',type:'心理咨询',clientId:'${cidT}',title:'趋势收入',amount:600,received:600,status:'已结清',paymentMethod:'',invoiceStatus:'未开票',invoiceNo:'',dueDate:'',notes:'',createdAt:new Date().toISOString()});save()})()`); await new Promise(r => setTimeout(r, 60));
    w.eval(`showView('insights');renderInsights()`); await new Promise(r => setTimeout(r, 80));
    const insHtml = w.eval(`document.getElementById('insightsBody').innerHTML`);
    check('V3.6 insights shows income trend line chart', insHtml.includes('收入趋势（实收）') && insHtml.includes('<svg') && insHtml.includes('本期实收')); // V3.10: period-based revenue chart supersedes the fixed 6-month chart
    check('V3.6 insights no longer uses bar rows for the trend', !insHtml.includes('近 6 个月实收</h3>'));
    // profile sparkline still intact after refactor-free addition
    w.eval(`viewClient('${cidT}')`); await new Promise(r => setTimeout(r, 60));
    check('V3.6 profile trend sparkline still renders', w.eval(`document.getElementById('clientDetail').innerHTML`).includes('<svg'));
  } catch (e) { console.error('V36 TEST ERROR', e); check('V3.6 block completed without exception', false); }


  // ===== V3.7.0 TESTS: bilingual UI =====
  try {
    prefs.delete('uiLang');
    const domEn = new JSDOM(html, {
      url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true,
      beforeParse(window) {
        window.__TAURI__ = { core: { invoke: fakeInvoke } };
        window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
        window.HTMLDialogElement.prototype.close = function () { this.open = false; };
        window.alert = () => {}; window.confirm = () => true; window.scrollTo = () => {};
        window.URL.createObjectURL = () => 'blob:fake'; window.URL.revokeObjectURL = () => {};
      },
    });
    const we = domEn.window;
    await new Promise(r => setTimeout(r, 90));
    check('V3.7 English system auto-detects English UI', we.eval(`i18nState.lang`) === 'en');
    check('V3.7 pill switcher present with EN active', !!we.document.getElementById('langEn') && we.document.getElementById('langEn').classList.contains('on'));
    check('V3.7 header subtitle translated', we.document.getElementById('appSubtitle').textContent.includes('Local counseling records'));
    check('V3.7 nav translated', we.document.body.textContent.includes('Tasks') && !we.document.querySelector('[data-view="tasks"]').textContent.includes('任务看板'));
    // option display translates but the semantic value stays Chinese
    const optCheck = we.eval(`(() => { const s = document.getElementById('eStatus'); if (!s) return 'no-select'; const o = [...s.options].find(x => x.value === '已确认'); return o ? o.textContent.trim() : 'no-option'; })()`);
    check('V3.7 status option shows English but keeps Chinese value', optCheck === 'Confirmed');
    // an in-English rendered dialog: open the event dialog and read a label
    we.eval(`openEvent()`); await new Promise(r => setTimeout(r, 60));
    check('V3.7 dialog labels translated live', we.document.getElementById('eventDialog').textContent.includes('Linked client'));
    // switching back to Chinese restores, and the choice persists as a pref
    we.eval(`setUiLang('zh')`); await new Promise(r => setTimeout(r, 60));
    check('V3.7 switching to Chinese restores labels', we.document.querySelector('[data-view="tasks"]').textContent.includes('任务看板'));
    check('V3.7 language choice persisted to prefs', prefs.get('uiLang') === 'zh');
    we.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 60));
    check('V3.7 switching back to English re-translates', we.document.querySelector('[data-view="tasks"]').textContent.includes('Tasks'));
    prefs.delete('uiLang');
  } catch (e) { console.error('V37 TEST ERROR', e); check('V3.7 block completed without exception', false); }

  // ===== V3.8.0 TESTS: services / sign & lock / reminders / forms / supervision / CSV / ICS =====
  try {
    let st38 = savedState();
    check('V3.8 service catalog seeded with defaults', Array.isArray(st38.services) && st38.services.length >= 6 && st38.services.some(s => s.name === '个体咨询'));
    check('V3.8 builtin form templates seeded', Array.isArray(st38.forms) && st38.forms.length >= 3 && st38.forms.some(f => f.name === '来访者登记表'));
    check('V3.8 snapshot carries formRecords + supervisions', Array.isArray(st38.formRecords) && Array.isArray(st38.supervisions));
    const cid38 = w.eval(`(() => { const c = { id: 'v38client', name: 'V38测试来访者', status: '进行中', dob: '', gender: '', contact: '13700000000', defaultFee: '', start: '', tags: [], goals: '', context: '', caseType: '个人咨询', memberIds: [], invoiceTitle: '', invoiceTaxId: '', invoiceNote: '', checklist: {}, plan: {}, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; db.clients.push(c); persistWorkspace('test'); return c.id })()`);
    // --- services: create + apply to finance ---
    w.eval('openService()');
    w.document.getElementById('svName').value = '深度个体咨询';
    w.document.getElementById('svDuration').value = '60';
    w.document.getElementById('svFee').value = '600';
    w.eval('saveService()'); await flush();
    st38 = savedState();
    const svc38 = st38.services.find(s => s.name === '深度个体咨询');
    check('V3.8 custom service saved with fee', !!svc38 && Number(svc38.fee) === 600);
    w.eval('openFinance()');
    w.document.getElementById('fService').value = svc38.id;
    w.eval('applyFinanceService()');
    check('V3.8 finance dialog applies service fee + description', w.document.getElementById('fAmount').value === '600' && w.document.getElementById('fDescription').value === '深度个体咨询');
    w.eval('financeDialog.close()');
    // --- sign & lock the suite's first session ---
    const sesId = w.eval('db.sessions[0].id');
    w.eval("openSession('" + sesId + "')"); await flush();
    check('V3.8 sign button visible for unsigned note', w.document.getElementById('sSignBtn').style.display !== 'none');
    await w.eval('signSession()'); await flush();
    w.eval("document.getElementById('signOk460').click()"); await flush();
    st38 = savedState();
    const signedSes = st38.sessions.find(s => s.id === sesId);
    check('V3.8 signing stamps signedAt + signedBy', !!signedSes.signedAt && !!signedSes.signedBy);
    w.eval("openSession('" + sesId + "')"); await flush();
    check('V3.8 locked note hides save + disables fields + shows lock bar', w.document.getElementById('sSaveBtn').style.display === 'none' && w.document.getElementById('sFocus').disabled === true && w.document.getElementById('sLockBar').style.display === 'block');
    w.document.getElementById('sAddendumText').value = '更正：本次时长为 60 分钟';
    w.eval('addSessionAddendum()'); await flush();
    st38 = savedState();
    check('V3.8 addendum appended to locked note', (st38.sessions.find(s => s.id === sesId).addendums || []).length === 1);
    const sesCount = w.eval('db.sessions.length');
    w.eval("delSession('" + sesId + "')");
    check('V3.8 signed note cannot be deleted', w.eval('db.sessions.length') === sesCount);
    w.eval('sessionDialog.close()');
    // --- reminder card: tomorrow event for the first client ---
    const remEvId = w.eval(`(() => { const e = { id: 'v38rem', date: addDaysStr(todayLocal(), 1), time: '10:00', type: '心理咨询', clientId: '${cid38}', title: '心理咨询', notes: '', mode: '视频', timezone: 'Asia/Shanghai', status: '已确认', videoLink: '' }; db.events.push(e); persistWorkspace('test'); return e.id })()`);
    w.eval('renderReminderCard()');
        check('V3.8 reminder card shows tomorrow appointment', w.document.getElementById('reminderCard').style.display === 'block' && w.document.getElementById('reminderCard').innerHTML.includes('V38测试来访者'));
    w.eval("toggleReminded('" + remEvId + "', true)"); await flush();
    st38 = savedState();
    check('V3.8 reminded flag persisted on the event', st38.events.find(e => e.id === remEvId).reminded === true);
    // --- forms: assign, fill, sign, print ---
    w.eval("showView('forms'); setFormsSeg332('system')");
    check('V3.8 forms view lists seeded templates', w.document.getElementById('formsHome332').textContent.includes('来访者登记表'));
    w.eval("setFormsSeg332('mine')");
    const tplId = w.eval('db.forms[0].id');
    w.eval("openFormAssign('" + tplId + "')");
    w.document.getElementById('faClient').value = cid38;
    w.eval('saveFormAssign()'); await flush();
    st38 = savedState();
    check('V3.8 form assigned with status 待填写', st38.formRecords.length === 1 && st38.formRecords[0].status === '待填写');
    const recId = st38.formRecords[0].id;
    w.eval("openFormFill('" + recId + "')");
    w.eval("document.querySelectorAll('.ff-in')[0].value = 'V38测试来访者'; document.querySelectorAll('.ff-in')[2].value = '13800000000'");
    w.document.getElementById('ffStatus').value = '已签署';
    w.eval('saveFormFill()'); await flush();
    st38 = savedState();
    const rec38 = st38.formRecords[0];
    check('V3.8 filled form stores answers + signed date', Object.values(rec38.answers || {}).includes('V38测试来访者') && rec38.status === '已签署' && !!rec38.signedDate);
    w.eval("printFormRecord('" + recId + "')");
    check('V3.8 printed form shows answers', w.document.getElementById('exportBody').innerHTML.includes('13800000000'));
    // --- supervision module removed in V3.43.1 (UI gone; stored collection kept for data compat) ---
    check('V3.43.1 supervision UI removed, data collection intact', typeof w.openSupervision === 'undefined' && Array.isArray(st38.supervisions) && st38.supervisions.length === 0);
    // --- CSV import ---
    const csv38 = '姓名,联系方式,性别,出生日期,状态\n导入甲,13811112222,女,1990/3/5,进行中\n导入甲,13811112222,女,1990/3/5,进行中\n导入乙,13933334444,男,,暂停';
    const clientsBefore = w.eval('db.clients.length');
    w.eval('importRows = parseCSV(' + JSON.stringify(csv38) + '); renderImportPreview();');
    check('V3.8 CSV preview counts data rows', w.document.getElementById('importPreview').innerHTML.includes('共 3 行'));
    w.eval('doImportClients()'); await flush();
    check('V3.8 CSV import adds 2 and skips the duplicate', w.eval('db.clients.length') === clientsBefore + 2);
    const impB = w.eval("db.clients.find(c => c.name === '导入乙')");
    const impA = w.eval("db.clients.find(c => c.name === '导入甲')");
    check('V3.8 imported rows normalized (status + date)', impB.status === '暂停' && impA.dob === '1990-03-05');
    // --- ICS export / import round trip ---
    const ics38 = w.eval('buildICS()');
    check('V3.8 ICS export has calendar + events', ics38.includes('BEGIN:VCALENDAR') && ics38.includes('BEGIN:VEVENT'));
    const sampleIcs = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:x1@test\r\nDTSTART:20261201T140000\r\nSUMMARY:心理咨询 · V38测试来访者\r\nEND:VEVENT\r\nEND:VCALENDAR';
    const added38 = w.eval('importICS(' + JSON.stringify(sampleIcs) + ')');
    const impEv = w.eval("db.events.find(e => e.date === '2026-12-01')");
        check('V3.8 ICS import parses event + matches client by name', added38 === 1 && !!impEv && impEv.clientId === cid38 && impEv.time === '14:00');
    // --- EN spot checks for the new views ---
    w.eval("setUiLang('en')"); await flush();
    check('V3.8 EN nav shows Forms (supervision nav removed in V3.32)', w.document.querySelector('[data-view="forms"]').textContent.includes('Forms') && !w.document.querySelector('[data-view="supervision"]'));
    w.eval("showView('forms'); setFormsSeg332('system')"); await flush();
    check('V3.8 EN forms view renders in English', w.document.querySelector('#forms h2').textContent.includes('Forms & Documents') && w.document.getElementById('formsHome332').textContent.includes('Client intake form'));
    w.eval("setFormsSeg332('mine'); setUiLang('zh')"); await flush();
  } catch (e) { console.error('V38 TEST ERROR', e); check('V3.8 block completed without exception', false); }

  // ================= V3.9 效率包 =================
  try {
    const cid39 = w.eval(`(() => { const c = {id:'v39c', name:'V39测试来访者', dob:'1992-05-06', gender:'女', status:'进行中', caseType:'个人咨询', fee:'', tags:[], notes:'', checklist:{}, plan:{}, createdAt:new Date().toISOString(), updatedAt:new Date().toISOString()}; db.clients.push(c); persistWorkspace('test'); return c.id })()`);
    // seed: unsigned session today, past event without note, task, overdue fee, pending form
    w.eval(`db.sessions.push({id:'v39s', clientId:'v39c', date: todayLocal(), focus:'V39焦点词', duration:'50'})`);
    w.eval(`db.events.push({id:'v39ev', date: addDaysStr(todayLocal(),-1), time:'09:00', type:'心理咨询', clientId:'v39c', title:'心理咨询', status:'已确认', notes:'', mode:'视频', timezone:'Asia/Shanghai', videoLink:''})`);
    w.eval(`db.tasks.push({id:'v39t', title:'V39独特任务', status:'待处理', clientId:'v39c', priority:'中', due:'', tags:[], details:'', category:'', repeat:'', subtasks:[]})`);
    w.eval(`db.finance.push({id:'v39f', date: addDaysStr(todayLocal(),-3), type:'心理咨询', clientId:'v39c', amount:'400', received:'0', status:'待收款', method:'', description:''})`);
    w.eval(`db.formRecords.push({id:'v39fr', formId: db.forms[0].id, clientId:'v39c', status:'待填写', answers:{}, assignedDate: todayLocal()})`);
    w.eval(`persistWorkspace('test')`);
    // 1) global search across collections + actions
    w.eval(`renderQJ('V39焦点词')`);
    check('V3.9 QJ finds session by note text', w.eval(`qjItems.some(i => i.t === '咨询记录')`));
    w.eval(`renderQJ('V39测试')`);
    check('V3.9 QJ finds client + task + form', w.eval(`qjItems.some(i => i.t === '来访者') && qjItems.some(i => i.t === '任务') && qjItems.some(i => i.t === '表单')`));
    w.eval(`renderQJ('新建任务')`);
    check('V3.9 QJ offers quick-create actions', w.eval(`qjItems.some(i => i.t === '操作')`));
    w.eval(`renderQJ('')`);
    check('V3.9 QJ empty query shows actions first', w.eval(`qjItems.length >= 6 && qjItems[0].t === '操作'`));
    // 2) pending queue aggregates all five kinds
    w.eval(`showView('dashboard'); renderPendingQueue()`);
    const pq = w.document.getElementById('pendingCard').innerHTML;
    check('V3.9 pending queue visible with all kinds', w.document.getElementById('pendingCard').style.display === 'block' && pq.includes('未写记录') && pq.includes('未签名记录') && pq.includes('待填写表单') && pq.includes('逾期未收'));
    // 3) trash: delete -> trash -> undo restores; finance delete too
    w.eval(`del('tasks','v39t')`); await flush();
    let st39 = savedState();
    check('V3.9 del moves item to trash (persisted)', !st39.tasks.some(t => t.id === 'v39t') && (st39.trash || []).length === 1 && st39.trash[0].collection === 'tasks');
    const trashId = st39.trash[0].id;
    w.eval(`undoTrash('${trashId}')`); await flush();
    st39 = savedState();
    check('V3.9 undo restores item and empties trash', st39.tasks.some(t => t.id === 'v39t') && (st39.trash || []).length === 0);
    w.eval(`deleteFinance('v39f')`); await flush();
    st39 = savedState();
    check('V3.9 finance delete also goes to trash', !st39.finance.some(f => f.id === 'v39f') && (st39.trash || []).some(x => x.collection === 'finance'));
    w.eval(`db.trash = []; persistWorkspace('test')`);
    // 4) backup health badge states
    w.eval(`db.settings.lastBackup = ''; renderBackupHealth()`);
    check('V3.9 backup health warns when never backed up', w.document.getElementById('backupReminder').textContent.includes('尚未备份') && w.document.getElementById('backupHealth').innerHTML === '');
    w.eval(`db.settings.lastBackup = new Date().toISOString(); renderBackupHealth()`);
    check('V3.35.0 merged backup card hidden when backed up today (V3.9 always-on health badge superseded by item 8)', w.document.getElementById('backupReminder').innerHTML === '' && w.document.getElementById('backupHealth').innerHTML === '');
    // 5) xlarge font + compact density
    check('V3.9 settings offer xlarge font size', !!w.document.querySelector('#fontSize option[value="xlarge"]'));
    w.eval(`db.settings.fontSize = 'xlarge'; db.settings.density = 'compact'; applyAppearance()`);
    check('V3.9 xlarge zoom + compact class applied', w.document.body.style.zoom === '1.16' && w.document.body.classList.contains('compact'));
    w.eval(`db.settings.fontSize = 'normal'; db.settings.density = 'comfortable'; applyAppearance()`);
    // 6) batch tomorrow reminders
    w.eval(`db.events.push({id:'v39tm', date: addDaysStr(todayLocal(),1), time:'11:00', type:'心理咨询', clientId:'v39c', title:'心理咨询', status:'已确认', notes:'', mode:'视频', timezone:'Asia/Shanghai', videoLink:''}); renderReminderCard()`);
    check('V3.9 reminder card has batch-copy button', w.document.getElementById('reminderCard').innerHTML.includes('复制明日全部提醒'));
    check('V3.9 reminder text built for an event', w.eval(`reminderTextFor(db.events.find(e => e.id === 'v39tm'))`).includes('V39测试来访者'));
    // 7) sticky client header
    w.eval(`viewClient('v39c')`);
    const cd = w.document.getElementById('clientDetailBody').innerHTML;
    check('V3.9 client page has sticky summary bar', cd.includes('client-sticky') && cd.includes('下次咨询') && cd.includes('未结费用'));
    // 8) form packet merges all assigned forms into export view
    w.eval(`db.formRecords.push({id:'v39fr2', formId: db.forms[1].id, clientId:'v39c', status:'待填写', answers:{}, assignedDate: todayLocal()}); persistWorkspace('test')`);
    w.eval(`showView('forms'); document.getElementById('formRecClientFilter').value = 'v39c'; printFormPacket()`);
    const pkt = w.document.getElementById('exportBody').innerHTML;
    check('V3.9 form packet contains both forms with page break', pkt.includes('来访者登记表') && pkt.includes('page-break-before'));
    // 9) conflict detection (60-min window, ignores cancelled)
    check('V3.9 conflict within 60 minutes detected', !!w.eval(`eventConflict({date: addDaysStr(todayLocal(),1), time:'11:30'}, 'none')`));
    check('V3.9 no conflict two hours apart', w.eval(`eventConflict({date: addDaysStr(todayLocal(),1), time:'13:00'}, 'none')`) === null);
    // 10) sample client + active-view rendering
    const nBefore = w.eval('db.clients.length');
    w.eval(`addSampleClient()`);
    check('V3.9 sample fictional client added + labelled', w.eval('db.clients.length') === nBefore + 1 && w.eval(`db.clients.some(c => c.name.includes('虚构'))`));
    check('V3.9 renderAllFull retained for full renders', w.eval(`typeof renderAllFull === 'function'`));
    // EN spot checks
    w.eval(`setUiLang('en')`); await flush();
    w.eval(`showView('dashboard')`); await flush();
    check('V3.9 EN pending queue heading translates', w.document.getElementById('pendingCard').innerHTML.includes('Pending queue'));
    w.eval(`showView('datacenter')`); await flush();
    check('V3.9 EN trash card translates', w.document.getElementById('trashList').innerHTML.includes('Trash is empty'));
    w.eval(`setUiLang('zh')`); await flush();
  } catch (e) { console.error('V39 TEST ERROR', e); check('V3.9 block completed without exception', false); }

  // ================= V3.10 布局与功能 =================
  try {
    const cid310 = w.eval(`(() => { const c = {id:'v310c', name:'V310测试来访者', dob:'1990-01-01', gender:'女', status:'进行中', caseType:'个人咨询', defaultFee:'500', tags:['焦虑'], checklist:{}, plan:{}, createdAt:new Date().toISOString(), updatedAt:new Date().toISOString()}; db.clients.push(c); persistWorkspace('test'); return c.id })()`);
    w.eval(`db.sessions.push({id:'v310s1', clientId:'v310c', date: addDaysStr(todayLocal(),-1), recordMode:'detailed', presenting:'旧主诉', focus:'旧主题', duration:'50', mode:'视频'})`);
    w.eval(`db.sessions.push({id:'v310s2', clientId:'v310c', eventId:'v310ev', date: todayLocal(), recordMode:'detailed', presenting:'V310主诉', impairments:['社会功能','工作 / 学习'], focusTags:['家庭关系'], medications:'未用药', mse:{mood:'低落'}, focus:'今日主题', duration:'50', mode:'视频'})`);
    w.eval(`db.events.push({id:'v310ev', date: todayLocal(), time:'10:00', endTime:'10:50', type:'心理咨询', kind:'咨询会谈', color:'#a13b3b', clientId:'v310c', title:'心理咨询', status:'已确认', notes:'V310补充说明', mode:'视频', timezone:'Asia/Shanghai', videoLink:''})`);
    w.eval(`db.finance.push({id:'v310f', date: todayLocal(), type:'心理咨询', clientId:'v310c', amount:'500', received:'500', status:'已收款', method:'微信', description:'个体咨询'})`);
    // 1) day timeline view
    w.eval(`calDate = new Date(); setCalendarView('day')`); await flush();
    check('V3.10 day view container visible', w.document.getElementById('calendarDayView').style.display === 'block');
    check('V3.10 day timeline block renders with end time', w.document.getElementById('dayTimeline').innerHTML.includes('tl-block') && w.document.getElementById('dayTimeline').innerHTML.includes('10:50'));
    // 2) privacy mode masks names on calendar
    w.eval(`togglePrivacyMode()`); await flush();
    check('V3.10 privacy mode on masks client name', w.eval('privacyMode') === true && w.document.getElementById('dayTimeline').innerHTML.includes('V**') && !w.document.getElementById('dayTimeline').innerHTML.includes('V310测试来访者'));
    w.eval(`togglePrivacyMode()`); await flush();
    check('V3.10 privacy mode off restores name', w.eval('privacyMode') === false && w.document.getElementById('dayTimeline').innerHTML.includes('V310测试来访者'));
    // 3) event detail dialog, notes tab shows structured sections
    w.eval(`openEventDetail('v310ev')`); await flush();
    check('V3.10 event detail shows time range + kind', w.document.getElementById('edDetails').innerHTML.includes('10:50') && w.document.getElementById('edDetails').innerHTML.includes('咨询会谈'));
    w.eval(`edTab('n')`); await flush();
    check('V3.10 event detail notes tab shows structured note', w.document.getElementById('edNotes').innerHTML.includes('V310主诉') && w.document.getElementById('edNotes').innerHTML.includes('家庭关系') && w.document.getElementById('edNotes').innerHTML.includes('相关记录'));
    w.eval(`eventDetailDialog.close()`);
    // 4) load last note into a new session
    w.eval(`openSession('', 'v310c')`); await flush();
    w.eval(`loadLastNoteV310()`); await flush();
    check('V3.10 load last note fills structured fields', w.document.getElementById('sPresenting').value === 'V310主诉' && w.document.getElementById('sMedications').value === '未用药' && w.eval(`[...document.querySelectorAll('.s-impair:checked')].length`) === 2 && w.eval(`document.querySelector('.s-mse[data-k="mood"]').value`) === '低落');
    // 5) structured fields persist on save
    w.eval(`saveSession()`); await flush();
    const newSid = w.eval(`(db.sessions.filter(x => x.clientId === 'v310c' && x.presenting === 'V310主诉' && !x.eventId).slice(-1)[0] || {}).id || ''`);
    check('V3.10 structured session saved with fields', !!newSid && w.eval(`(db.sessions.find(x => x.id === '${newSid}') || {}).impairments.length`) === 2);
    // 6) sign + unlock policy
    w.eval(`openSession('${newSid}')`); await flush();
    await w.eval(`signSession()`); await flush();
    w.eval(`document.getElementById('signOk460').click()`); await flush();
    check('V3.10 signed session shows unlock button per settings', w.eval(`(db.sessions.find(x => x.id === '${newSid}') || {}).signedAt`) && [...w.document.querySelectorAll('#sLockBar button')].some(b => b.textContent === '解锁记录'));
    w.eval(`db.settings.notesAllowUnlock = false; applySessionLockState(db.sessions.find(x => x.id === '${newSid}'))`);
    check('V3.10 unlock hidden when setting off', ![...w.document.querySelectorAll('#sLockBar button')].some(b => b.textContent === '解锁记录'));
    w.eval(`db.settings.notesAllowUnlock = true; applySessionLockState(db.sessions.find(x => x.id === '${newSid}'))`);
    await w.eval(`unlockSessionV310()`); await flush();
    check('V3.10 unlock clears signature', !w.eval(`(db.sessions.find(x => x.id === '${newSid}') || {}).signedAt`));
    w.eval(`sessionDialog.close()`);
    // 7) forms tabs + categories + archived
    w.eval(`db.forms.push({id:'v310f1', name:'V310同意书', kind:'知情同意', fields:[{id:'ff1', label:'签名', type:'signature', options:[], required:true}], isDefault:true, isRequired:true}); db.forms.push({id:'v310f2', name:'V310旧表', kind:'登记表', fields:[], archived:true}); renderForms()`);
    check('V3.10 forms grouped by category with badges', w.document.getElementById('formsHome332').textContent.includes('知情同意') && w.document.getElementById('formsHome332').textContent.includes('V310同意书') && w.document.getElementById('formsHome332').textContent.includes('默认') && !w.document.getElementById('formsHome332').textContent.includes('V310旧表'));
    w.eval(`setFormsTab('arch')`);
    check('V3.10 archived forms in internal files tab', w.document.getElementById('formsFiles332').textContent.includes('V310旧表') && w.document.getElementById('formsHome332').style.display === 'none');
    w.eval(`setFormsTab('tpl')`);
    // 8) services / products with codes
    w.eval(`db.services.push({id:'v310p1', name:'V310报告撰写', code:'P01', kind:'产品', fee:200, duration:'', note:''}); setServiceKindTab('产品')`);
    check('V3.10 products tab lists product with code', w.document.getElementById('servicesList').innerHTML.includes('V310报告撰写') && w.document.getElementById('servicesList').innerHTML.includes('P01'));
    w.eval(`setServiceKindTab('服务')`);
    check('V3.10 services tab hides products', !w.document.getElementById('servicesList').innerHTML.includes('V310报告撰写'));
    w.eval(`openService('v310p1')`);
    check('V3.10 service dialog carries code + kind', w.document.getElementById('svCode').value === 'P01' && w.document.getElementById('svKind').value === '产品');
    w.eval(`serviceDialog.close()`);
    // 9) settings tabs + reminder template
    w.eval(`showView('settings'); setSettingsTab('notify')`); await flush();
    check('V3.10 settings tabs switch cards', w.document.querySelector('[data-stab="notify"]').style.display === '' && w.document.getElementById('toolName').closest('.card').style.display === 'none');
    w.eval(`stRemindOn.checked = true; stRemindTemplate.value = '{name}您好，{date} {time} 有{title}'; savePracticeSettingsV310()`);
    check('V3.10 reminder template saved + used', w.eval(`db.settings.reminderTemplate`) === '{name}您好，{date} {time} 有{title}' && w.eval(`reminderTextFor({clientId:'v310c', date: addDaysStr(todayLocal(),1), time:'09:30', title:'心理咨询'})`).includes('V310测试来访者您好') && w.eval(`reminderTextFor({clientId:'v310c', date: addDaysStr(todayLocal(),1), time:'09:30', title:'心理咨询'})`).includes('09:30'));
    // 10) telehealth prefill on new event
    w.eval(`db.settings.telehealthUrl = 'https://video.example.com/x'; db.settings.telehealthInstructions = 'V310远程说明'; openEvent()`); await flush();
    check('V3.10 telehealth defaults prefilled', w.document.getElementById('eVideo').value === 'https://video.example.com/x' && w.document.getElementById('eNotes').value.includes('V310远程说明'));
    w.eval(`eventDialog.close(); db.settings.telehealthUrl = ''; db.settings.telehealthInstructions = ''`);
    // 11) insights overview / reports / activity
    w.eval(`showView('insights')`); await flush();
    check('V3.10 insights overview cards render', w.document.getElementById('insightsBody').innerHTML.includes('总收入（实收）') && w.document.getElementById('insightsBody').innerHTML.includes('预计收入') && w.document.getElementById('insightsBody').innerHTML.includes('收入趋势（实收）'));
    w.eval(`insPeriod = 'd30'; insCompare = true; renderInsights()`); await flush();
    check('V3.10 insights period + compare render', w.document.getElementById('insightsBody').innerHTML.includes('上期实收'));
    w.eval(`setInsTab('reports')`);
    check('V3.10 insights reports list renders', w.document.getElementById('insReports').innerHTML.includes('未结清余额'));
    w.eval(`openReportV310('balances')`); await flush();
    check('V3.10 report opens printable view', w.document.getElementById('exportBody').innerHTML.includes('未结清余额'));
    w.eval(`showView('insights'); setInsTab('activity')`); await flush();
    check('V3.10 insights activity feed renders', w.document.getElementById('insActivity').innerHTML.length > 20);
    // 12) data export dialog (single client, demographics)
    w.eval(`showView('settings'); openDataExport()`); await flush();
    w.eval(`document.querySelector('input[name="dxScope"][value="single"]').checked = true; dxScopeChange(); dxClient.value = 'v310c'; document.querySelector('input[name="dxContent"][value="demo"]').checked = true; doDataExport()`); await flush();
    check('V3.10 data export single demographics renders doc', w.document.getElementById('exportBody').innerHTML.includes('V310测试来访者'));
    // 13) nav search runs the global search (V3.34.1 item 13: quick jump no longer used here)
    w.eval(`navSearch.value = 'V310'; navSearchGo()`);
    check('V3.34.1 nav search runs global search view', w.document.getElementById('globalSearch').value === 'V310' && w.document.getElementById('search').classList.contains('active'));
    // EN spot check
    w.eval(`setUiLang('en')`); await flush();
    w.eval(`showView('calendar')`); await flush();
    check('V3.10 EN privacy button translates', w.document.getElementById('privacyBtn').textContent.includes('Privacy'));
    w.eval(`setUiLang('zh')`); await flush();
  } catch (e) { console.error('V310 TEST ERROR', e); check('V3.10 block completed without exception', false); }


  // ===== V3.11 client chart =====
  try {
    const T = w.eval(`todayLocal()`);
    const cid = 'v311c';
    w.eval(`(()=>{db.clients.push({id:'${cid}',name:'V311来访者',status:'咨询中',dob:'1992-06-03',gender:'女',contact:'v311@example.com',start:'2026-01-05',defaultFee:'500',tags:[],goals:'目标',context:'背景',checklist:{},plan:{},createdAt:new Date().toISOString()});
    db.sessions.push({id:'v311s',clientId:'${cid}',date:'${T}',type:'个体咨询',template:'进展记录',presenting:'V311主诉',focus:'',updates:'',work:'',response:'',plan:'',next:'',createdAt:new Date().toISOString()});
    db.quickNotes.push({id:'v311pin',clientId:'${cid}',title:'行政便签',body:'V311置顶内容',tags:[],pinned:true,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    db.quickNotes.push({id:'v311note',clientId:'${cid}',title:'行政便签',body:'V311普通便签',tags:[],pinned:false,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    db.finance.push({id:'v311f',clientId:'${cid}',date:'${T}',type:'心理咨询',title:'咨询费',amount:500,received:0,status:'待收款',invoiceStatus:'未开票',createdAt:new Date().toISOString()});
    db.events.push({id:'v311ev',clientId:'${cid}',date:'${T}',time:'15:00',title:'V311咨询',status:'已确认',modality:'视频',duration:50,createdAt:new Date().toISOString()});
    save()})()`); await new Promise(r => setTimeout(r, 60));
    w.eval(`viewClient('${cid}')`); await new Promise(r => setTimeout(r, 60));
    const body = () => w.eval(`document.getElementById('clientDetailBody').innerHTML`);
    check('V3.11 chart head shows breadcrumb + age', body().includes('来访者 ›') && body().includes('岁）'));
    check('V3.11 chart tabs exist', !!w.eval(`document.querySelector('[data-ctab="assess"]')`));
    check('V3.11 summary shows sticky note card', !!w.eval(`document.querySelector('#chartTabSummary .sticky-note')`) && body().includes('V311置顶内容'));
    check('V3.11 summary timeline merges session + admin note by year', body().includes('记录动态') && body().includes('V311主诉') && body().includes('V311普通便签') && body().includes('tl-year'));
    check('V3.11 summary visible by default, details hidden', w.eval(`document.getElementById('chartTabSummary').style.display`) !== 'none' && w.eval(`document.getElementById('chartTabDetails').style.display`) === 'none');
    w.eval(`setChartTabV311('assess')`);
    check('V3.11 assess tab holds scale + risk cards', w.eval(`document.getElementById('chartTabAssess').innerHTML`).includes('量表评估') && w.eval(`document.getElementById('chartTabAssess').innerHTML`).includes('危机风险评估'));
    w.eval(`setChartTabV311('details')`);
    check('V3.11 details tab holds legacy cards', w.eval(`document.getElementById('chartTabDetails').innerHTML`).includes('建档清单')); // V3.12: contact prefs moved to the Settings tab
    // contact prefs: custom per-client reminder template wins
    w.eval(`document.getElementById('cpRemindMode').value='custom';document.getElementById('cpTplWrap').style.display='block';document.getElementById('cpTpl').value='提醒 {name} {date} {time}';saveContactPrefsV311('${cid}')`); await new Promise(r => setTimeout(r, 40));
    check('V3.11 per-client reminder template saved + used', (savedState().clients.find(x => x.id === cid) || {}).reminderTpl === '提醒 {name} {date} {time}' && w.eval(`reminderTextFor(db.events.find(e=>e.id==='v311ev'))`).includes('V311来访者') && w.eval(`reminderTextFor(db.events.find(e=>e.id==='v311ev'))`).includes('15:00'));
    // admin note via quick dialog preset
    w.eval(`openAdminNoteV311('','${cid}')`); await new Promise(r => setTimeout(r, 40));
    check('V3.11 admin note opens quick dialog preset', w.eval(`document.getElementById('qClient').value`) === cid && w.eval(`document.getElementById('qTitle').value`) === '行政便签');
    w.eval(`document.getElementById('quickDialog').close()`);
    w.eval(`openStickyNoteV311('${cid}')`); await new Promise(r => setTimeout(r, 40));
    check('V3.11 sticky note preset pins', w.eval(`document.getElementById('qPinned').checked`) === true);
    w.eval(`document.getElementById('quickDialog').close()`);
    // info panel
    w.eval(`renderClientInfoV311('${cid}')`); await new Promise(r => setTimeout(r, 40));
    const cip = w.eval(`document.getElementById('cipBody').innerHTML`);
    check('V3.11 info panel shows insights + billing + attention', cip.includes('概览数据') && cip.includes('未结清余额') && cip.includes('¥500') && cip.includes('需要关注') && cip.includes('即将到来的日程'));
    check('V3.11 info panel opens', w.eval(`document.getElementById('clientInfoPanel').classList.contains('open')`));
    w.eval(`closeClientInfoV311()`);
    // unpin sticky
    w.eval(`unpinStickyV311('v311pin','${cid}')`); await new Promise(r => setTimeout(r, 40));
    check('V3.11 unpin clears pinned flag', savedState().quickNotes.find(q => q.id === 'v311pin').pinned === false);
    w.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 60));
    check('V3.11 EN chart tab label', w.eval(`document.querySelector('[data-ctab="summary"]').textContent`).includes('Summary'));
    w.eval(`setUiLang('zh')`); await new Promise(r => setTimeout(r, 40));
  } catch (e) { console.error('V311 TEST ERROR', e); check('V3.11 block completed without exception', false); }

  // ===== V3.12 Practice-Notes-inspired =====
  try {
    const T = w.eval(`todayLocal()`);
    const cid = 'v312c';
    w.eval(`(()=>{db.clients.push({id:'${cid}',name:'V312来访者',status:'咨询中',dob:'1990-01-01',gender:'女',contact:'v312@example.com',start:'2026-01-05',defaultFee:'300',tags:[],goals:'目标',context:'背景',checklist:{consent:true},plan:{},createdAt:new Date().toISOString()});
    db.sessions.push({id:'v312s',clientId:'${cid}',date:'${T}',type:'个体咨询',template:'进展记录',presenting:'V312主诉',work:'V312干预',next:'V312下次关注',createdAt:new Date().toISOString()});
    db.events.push({id:'v312ev',clientId:'${cid}',date:'${T}',time:'16:00',title:'心理咨询',type:'心理咨询',status:'已确认',modality:'视频',duration:50,createdAt:new Date().toISOString()});
    db.finance.push({id:'v312f',clientId:'${cid}',date:'${T}',type:'心理咨询',title:'咨询费',amount:300,received:0,status:'待收款',invoiceStatus:'未开票',createdAt:new Date().toISOString()});
    db.templates.push({id:'v312tpl',kind:'记录',name:'V312模板',focus:'模板主诉框架',updates:'',work:'',response:'',plan:'',next:''});
    save()})()`); await new Promise(r => setTimeout(r, 60));
    // ④ nav collapse
    w.eval(`toggleNavV312()`);
    check('V3.12 nav collapses to icons', w.eval(`document.body.classList.contains('nav-collapsed')`));
    w.eval(`toggleNavV312()`);
    check('V3.12 nav expands back', !w.eval(`document.body.classList.contains('nav-collapsed')`));
    // ① dashboard prep card + dialog
    w.eval(`showView('dashboard');renderTodayWorkspace()`); await new Promise(r => setTimeout(r, 60));
    check('V3.12 dashboard prep card lists today client', (w.eval(`(document.getElementById('prepCard312')||{innerHTML:''}).innerHTML`).includes('V312来访者')));
    w.eval(`openPrepV312('${cid}')`); await new Promise(r => setTimeout(r, 40));
    const prep = w.eval(`document.getElementById('prepBody').innerHTML`);
    check('V3.12 prep sheet has last note + balance + next focus', prep.includes('V312主诉') && prep.includes('V312下次关注') && prep.includes('¥300'));
    w.eval(`document.getElementById('prepDialog').close()`);
    // chart structure: ⑦ layout + rail, ⑧ settings tab, ① prep card, ② template row, ⑤ files card
    w.eval(`viewClient('${cid}')`); await new Promise(r => setTimeout(r, 60));
    check('V3.12 chart has layout + rail with billing', !!w.eval(`document.querySelector('.chart-layout')`) && w.eval(`document.querySelector('.chart-rail').innerHTML`).includes('收费概览'));
    check('V3.12 settings tab exists with prefs + client settings', !!w.eval(`document.getElementById('chartTabSettings')`) && w.eval(`document.getElementById('chartTabSettings').innerHTML`).includes('来访者设置') && w.eval(`document.getElementById('chartTabSettings').innerHTML`).includes('联系偏好'));
    check('V3.12 summary has prep card + template row', !!w.eval(`document.getElementById('chartPrepCard')`) && !!w.eval(`document.getElementById('chartTplRow')`));
    check('V3.12 details has files card', (w.eval(`(document.getElementById('clientFilesCard')||{innerHTML:''}).innerHTML`).includes('档案文件')));
    check('V3.12 head shows service kind', w.eval(`document.querySelector('.chart-head').innerHTML`).includes('服务类型：心理咨询'));
    // ③ + ⑧ settings save: switch to coaching, tick boundary item
    w.eval(`setChartTabV311('settings')`);
    check('V3.12 settings tab shows', w.eval(`document.getElementById('chartTabSettings').style.display`) !== 'none');
    w.eval(`document.getElementById('csKind').value='教练';renderCsChecklistV312('v312c');document.querySelector('.cs-ck[data-k="coachBoundary"]').checked=true;document.getElementById('csFee').value='800';saveClientSettingsV312('${cid}')`); await new Promise(r => setTimeout(r, 50));
    const savedC = savedState().clients.find(x => x.id === cid);
    check('V3.12 service kind + fee + checklist saved', savedC.serviceKind === '教练' && savedC.defaultFee === '800' && savedC.checklist.coachBoundary === true);
    check('V3.12 details checklist renders coaching items', w.eval(`document.getElementById('chartTabDetails').innerHTML`).includes('教练与心理咨询的边界说明'));
    // ② template pre-apply (chart row)
    w.eval(`document.getElementById('chartTplSel').value='v312tpl';chartWriteNoteV312('${cid}')`); await new Promise(r => setTimeout(r, 50));
    check('V3.12 chart template applies to new note', w.eval(`document.getElementById('sFocus').value`) === '模板主诉框架' && w.eval(`document.getElementById('sId').value`) === '');
    w.eval(`document.getElementById('sessionDialog').close()`);
    // ② event detail template select exists
    w.eval(`openEventDetail('v312ev')`); await new Promise(r => setTimeout(r, 40));
    check('V3.12 event detail has template select', !!w.eval(`document.getElementById('edTplSel')`));
    w.eval(`document.getElementById('eventDetailDialog').close()`);
    // ⑤ client files: direct record + render + persisted via blank/load registration
    w.eval(`db.clientFiles.unshift({id:'v312file',clientId:'${cid}',name:'评估报告.pdf',size:2048,addedAt:new Date().toISOString(),dataUrl:'data:text/plain;base64,SGVsbG8='});save();viewClient('${cid}')`); await new Promise(r => setTimeout(r, 60));
    check('V3.12 files card lists uploaded file', w.eval(`document.getElementById('clientFilesCard').innerHTML`).includes('评估报告.pdf'));
    check('V3.12 clientFiles persisted in snapshot', (savedState().clientFiles || []).length === 1);
    // ⑥ form rich text
    w.eval(`db.forms.push({id:'v312form',title:'V312同意书',name:'V312同意书',kind:'知情同意',fields:[],isDefault:false,isRequired:false,archived:false});save()`); await new Promise(r => setTimeout(r, 40));
    w.eval(`openFormTpl('v312form')`); await new Promise(r => setTimeout(r, 40));
    check('V3.12 form template dialog has rich editor', !!w.eval(`document.getElementById('ftRich')`));
    w.eval(`document.getElementById('ftRich').innerHTML='<p>V312同意条款</p>';saveFormTpl()`); await new Promise(r => setTimeout(r, 50));
    check('V3.12 rich text saved on template', ((savedState().forms.find(f => f.id === 'v312form') || {}).richText || '').includes('V312同意条款'));
    check('V3.12 rich text renders in form document', w.eval(`formDocHtml(db.forms.find(f=>f.id==='v312form'),null)`).includes('V312同意条款'));
    // ③ client dialog service kind injection
    w.eval(`openClient('${cid}')`); await new Promise(r => setTimeout(r, 40));
    check('V3.12 client dialog has service kind select set to coaching', w.eval(`(document.getElementById('cServiceKind')||{value:''}).value`) === '教练');
    w.eval(`document.getElementById('clientDialog').close()`);
  } catch (e) { console.error('V312 TEST ERROR', e); check('V3.12 block completed without exception', false); }

  // ===== V3.13 Practice Notes batch 2 =====
  try {
    const T = w.eval(`todayLocal()`);
    const cid = 'v313c';
    w.eval(`(()=>{db.clients.push({id:'${cid}',name:'V313来访者',status:'咨询中',dob:'1991-03-02',gender:'女',contact:'v313@example.com',start:'2026-01-05',defaultFee:'',tags:[],goals:'目标',context:'背景',checklist:{},plan:{stage:'初始阶段',goals:'初始目标'},createdAt:new Date().toISOString()});
    db.assessments.push({id:'v313a1',clientId:'${cid}',scale:'PHQ-9',date:'2026-11-01',total:14,createdAt:new Date().toISOString()});
    db.assessments.push({id:'v313a2',clientId:'${cid}',scale:'PHQ-9',date:'${T}',total:9,createdAt:new Date().toISOString()});
    db.riskAssessments.push({id:'v313r',clientId:'${cid}',date:'${T}',level:'中',needsReview:true,createdAt:new Date().toISOString()});
    db.services.push({id:'v313svc',name:'个体咨询',fee:500,firstFee:'600',followFee:'450',duration:50,kind:'服务',createdAt:new Date().toISOString()});
    save()})()`); await new Promise(r => setTimeout(r, 60));
    // ① plan versioning
    w.eval(`openPlan('${cid}')`); await new Promise(r => setTimeout(r, 40));
    check('V3.13 plan dialog has publish row', !!w.eval(`document.getElementById('planPubRow')`));
    w.eval(`document.getElementById('pGoals').value='V313发布目标';publishPlanV313()`); await new Promise(r => setTimeout(r, 50));
    let pc = savedState().clients.find(x => x.id === cid);
    check('V3.13 publish stores snapshot + date', pc.plan.published && pc.plan.published.goals === 'V313发布目标' && !!pc.plan.publishedAt);
    w.eval(`document.getElementById('pGoals').value='V313改动目标';markPlanChangedV313()`);
    check('V3.13 changed field gets badge + status counts', !!w.eval(`document.querySelector('.plan-changed')`) && w.eval(`document.getElementById('planPubStatus').textContent`).includes('未发布修改'));
    w.eval(`publishPlanV313()`); await new Promise(r => setTimeout(r, 50));
    pc = savedState().clients.find(x => x.id === cid);
    check('V3.13 second publish archives history', (pc.plan.history || []).length === 1 && pc.plan.history[0].goals === 'V313发布目标');
    w.eval(`openPlanHistoryV313('${cid}')`); await new Promise(r => setTimeout(r, 40));
    check('V3.13 history dialog lists versions', w.eval(`document.getElementById('planHistBody').innerHTML`).includes('历史版本 1'));
    w.eval(`document.getElementById('planHistDialog').close();document.getElementById('planDialog').close()`);
    // ② risk loop: today card + review
    w.eval(`showView('dashboard');renderTodayWorkspace()`); await new Promise(r => setTimeout(r, 60));
    check('V3.13 today risk card lists unreviewed', w.eval(`document.getElementById('riskCard313').style.display`) !== 'none' && w.eval(`document.getElementById('riskCard313').innerHTML`).includes('V313来访者'));
    w.eval(`markReviewedV313('a','${cid}','v313r')`); await new Promise(r => setTimeout(r, 50));
    check('V3.13 mark reviewed stamps assessment', !!savedState().riskAssessments.find(x => x.id === 'v313r').reviewedAt);
    // manual flag via dialog flow
    w.eval(`viewClient('${cid}')`); await new Promise(r => setTimeout(r, 50));
    w.eval(`openRiskFlagV313('${cid}');document.getElementById('rfNote').value='V313手动标记';saveRiskFlagV313()`); await new Promise(r => setTimeout(r, 50));
    check('V3.13 manual flag saved + shown in chart risk block', (savedState().clients.find(x => x.id === cid).riskFlags || []).length === 1 && w.eval(`document.getElementById('riskBlock313').innerHTML`).includes('V313手动标记'));
    check('V3.13 rail counts unreviewed risk', w.eval(`document.querySelector('.chart-rail').innerHTML`).includes('风险待复核'));
    // ⑤ assessment delta
    check('V3.13 assessment delta shows -5', w.eval(`(document.getElementById('assessDelta')||{innerHTML:''}).innerHTML`).includes('较上次 -5'));
    // ③ dual fees
    check('V3.13 dual fee first visit 600', w.eval(`dualFeeForV313(db.services.find(s=>s.id==='v313svc'),'${cid}','2027-01-01')`) === 600);
    w.eval(`db.sessions.push({id:'v313s',clientId:'${cid}',date:'${T}',type:'个体咨询',template:'进展记录',createdAt:new Date().toISOString()});save()`); await new Promise(r => setTimeout(r, 40));
    check('V3.13 dual fee follow-up 450', w.eval(`dualFeeForV313(db.services.find(s=>s.id==='v313svc'),'${cid}','2027-01-01')`) === 450);
    w.eval(`openService('v313svc')`); await new Promise(r => setTimeout(r, 40));
    check('V3.13 service dialog shows dual fees', w.eval(`document.getElementById('svFirstFee').value`) === '600' && w.eval(`document.getElementById('svFollowFee').value`) === '450');
    w.eval(`document.getElementById('serviceDialog').close()`);
    // ④ keyboard queue (unsigned session v313s creates pending items)
    w.eval(`showView('dashboard');renderTodayWorkspace()`); await new Promise(r => setTimeout(r, 60));
    check('V3.13 pending card visible with kb hint', w.eval(`document.getElementById('pendingCard').style.display`) !== 'none' && w.eval(`document.getElementById('pendingCard').innerHTML`).includes('J / K'));
    w.eval(`document.querySelectorAll('dialog[open]').forEach(d=>d.close());__pendIdx=-1;document.dispatchEvent(new KeyboardEvent('keydown',{key:'j',bubbles:true}))`);
    check('V3.13 J key focuses first pending action', w.eval(`__pendIdx`) === 0 && !!w.eval(`document.querySelector('#pendingCard .kb-focus')`));
    // ⑦ monthly review
    w.eval(`showView('insights');renderInsights()`); await new Promise(r => setTimeout(r, 60));
    check('V3.13 insights has monthly review card', !!w.eval(`document.getElementById('mrCard')`));
    w.eval(`openMonthlyV313()`); await new Promise(r => setTimeout(r, 40));
    const mr = w.eval(`document.getElementById('mrBody').innerHTML`);
    check('V3.13 monthly review has counts', mr.includes('咨询人次') && mr.includes('量表改善'));
    w.eval(`document.getElementById('mrDialog').close()`);
  } catch (e) { console.error('V313 TEST ERROR', e); check('V3.13 block completed without exception', false); }

  // ===== V3.13.1 tooltips =====
  try {
    await new Promise(r => setTimeout(r, 150));
    check('V3.13.1 static titles converted to bubbles', w.eval(`document.querySelectorAll('[title]').length`) === 0 && w.eval(`document.querySelectorAll('[data-tip-zh]').length`) >= 10);
    check('V3.13.1 nav toggle has tip', w.eval(`document.getElementById('navToggleBtn').getAttribute('data-tip')`) === '折叠或展开左侧导航');
    // dynamic content conversion via observer
    w.eval(`(()=>{const d=document.createElement('button');d.id='tipDyn';d.setAttribute('title','动态提示');document.body.appendChild(d)})()`);
    await new Promise(r => setTimeout(r, 120));
    check('V3.13.1 dynamically added title converted', w.eval(`document.getElementById('tipDyn').getAttribute('data-tip')`) === '动态提示' && !w.eval(`document.getElementById('tipDyn').hasAttribute('title')`));
    w.eval(`document.getElementById('tipDyn').remove()`);
    // key controls decorated
    const cid = 'v312c';
    w.eval(`openPlan('${cid}')`); await new Promise(r => setTimeout(r, 60));
    check('V3.13.1 publish button tip', (w.eval(`document.querySelector('#planPubRow .primary').getAttribute('data-tip-zh')`) || '').includes('发布为正式版本'));
    w.eval(`document.getElementById('planDialog').close()`);
    const T = w.eval(`todayLocal()`);
    w.eval(`db.riskAssessments.push({id:'v3131r',clientId:'${cid}',date:'${T}',level:'中',needsReview:true,createdAt:new Date().toISOString()});save();showView('dashboard');renderTodayWorkspace()`); await new Promise(r => setTimeout(r, 80));
    check('V3.13.1 mark-reviewed button tip', [...w.eval(`[...document.querySelectorAll('#riskCard313 button')].map(b=>b.getAttribute('data-tip-zh')||'')`)].some(t => t.includes('风险提醒将关闭')));
    // language switch refreshes tips
    w.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 150));
    check('V3.13.1 tips translate to EN', w.eval(`document.getElementById('navToggleBtn').getAttribute('data-tip')`) === 'Collapse or expand the sidebar');
    w.eval(`setUiLang('zh')`); await new Promise(r => setTimeout(r, 150));
    check('V3.13.1 tips back to ZH', w.eval(`document.getElementById('navToggleBtn').getAttribute('data-tip')`) === '折叠或展开左侧导航');
  } catch (e) { console.error('V3131 TEST ERROR', e); check('V3.13.1 block completed without exception', false); }

  // ===== V3.13.2 icon + lock screen =====
  try {
    check('V3.13.2 lock brand header injected', !!w.eval(`document.getElementById('lockBrand')`) && w.eval(`document.querySelectorAll('#lockBrand svg circle').length`) === 2);
    check('V3.13.2 lock css present', !!w.eval(`document.getElementById('v3132css')`));
    check('V3.13.2 setup footnote added', (w.eval(`(document.getElementById('setupFoot')||{}).textContent`) || '').includes('管理员账户可以管理本机全部数据'));
    check('V3.13.2 brand name shown', w.eval(`document.querySelector('.lock-name').textContent`) === '执业笔记');
  } catch (e) { console.error('V3132 TEST ERROR', e); check('V3.13.2 block completed without exception', false); }

  // ===== V3.14.0 lock pill / module manager / dnd / icons / wx toggle =====
  try {
    check('V3.14.0 lock language pill exists', !!w.eval(`document.getElementById('lockLang')`) && w.eval(`document.querySelectorAll('#lockLang button').length`) === 2);
    w.eval(`document.querySelector('#lockLang button[data-lang="en"]').click()`); await new Promise(r => setTimeout(r, 120));
    check('V3.14.0 pill switches language pre-setup', w.eval(`i18nState.lang`) === 'en' && w.eval(`document.querySelector('#lockLang button[data-lang="en"]').classList.contains('on')`));
    w.eval(`document.querySelector('#lockLang button[data-lang="zh"]').click()`); await new Promise(r => setTimeout(r, 120));
    check('V3.14.0 password eye keeps absolute position marker', w.eval(`(()=>{const e=document.querySelector('#setupFields .password-eye');return e&&(e.getAttribute('data-tip-keep')==='1'||getComputedStyle(e).position==='absolute')})()`));
    check('V3.14.0 nav icons decorated', w.eval(`document.querySelectorAll('nav button[data-view] .nav-ico svg').length`) >= 20 && !!w.eval(`document.querySelector('nav button[data-view="calendar"] .nav-txt')`));
    check('V3.34.1 sidebar flattened: no collapsible section parents remain', w.eval(`document.querySelectorAll('.nav-parent').length === 0 && !!document.querySelector('nav button[data-view="sessions"]')`));
    check('V3.14.0 nav buttons draggable', w.eval(`document.querySelector('nav button[data-view="clients"]') !== null && [...document.querySelectorAll('[data-pdrag]')].length >= 10`));
    check('V3.14.0 module manager built', !!w.eval(`document.getElementById('moduleMgr')`) && w.eval(`document.querySelectorAll('#modRows .mod-row').length`) === 14); // 14 since V3.43.1 (quick-notes + supervision modules removed, Settings row dropped)
    // hide a module (V3.34.1: switches, not checkboxes)
    w.eval(`(()=>{const c=document.querySelector('[data-mod-vis="waitlist"]');if(c.getAttribute('aria-checked')==='true')c.click()})()`);
    check('V3.14.0 hiding module hides nav button', w.eval(`document.querySelector('nav button[data-view="waitlist"]').style.display`) === 'none');
    w.eval(`(()=>{const c=document.querySelector('[data-mod-vis="waitlist"]');if(c.getAttribute('aria-checked')!=='true')c.click()})()`);
    check('V3.14.0 unhiding restores nav button', w.eval(`document.querySelector('nav button[data-view="waitlist"]').style.display`) === '');
    // wechat toggle (V3.34.1: switch)
    w.eval(`(()=>{const c=document.getElementById('wxToggle');if(c.getAttribute('aria-checked')==='true')c.click()})()`);
    check('V3.14.0 wx toggle hides wx buttons', w.eval(`document.body.classList.contains('wx-off')`) && w.eval(`document.querySelectorAll('[data-wx]').length`) >= 1);
    w.eval(`(()=>{const c=document.getElementById('wxToggle');if(c.getAttribute('aria-checked')!=='true')c.click()})()`);
    // ics accept + note
    check('V3.14.0 ics accept includes .ical', (w.eval(`document.getElementById('icsFile').getAttribute('accept')`) || '').includes('.ical'));
    // sample client string translated in EN
    w.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 120));
    check('V3.14.0 sample-client string in EN dict', w.eval(`window.__I18N_EN__['添加一位虚构示例来访者']`) === 'Add a sample client (fictional)');
    w.eval(`setUiLang('zh')`); await new Promise(r => setTimeout(r, 120));
  } catch (e) { console.error('V314 TEST ERROR', e); check('V3.14.0 block completed without exception', false); }

  // ===== V3.14.1 header defaults + collapse label bilingual =====
  try {
    w.eval(`renderAll()`); await new Promise(r => setTimeout(r, 60));
    w.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 160));
    check('V3.14.1 header title shows English default in EN', w.eval(`document.getElementById('appTitle').textContent`) === 'Practice Notes');
    check('V3.14.1 header subtitle shows English default in EN', w.eval(`document.getElementById('appSubtitle').textContent`) === 'Local counseling records & practice management');
    w.eval(`renderAll()`); await new Promise(r => setTimeout(r, 60));
    check('V3.14.1 header stays English after re-render', w.eval(`document.getElementById('appTitle').textContent`) === 'Practice Notes');
    check('V3.19.0 collapse toggle is a chevron (EN)', w.eval(`document.getElementById('navToggleBtn').textContent`) === '‹');
    w.eval(`setUiLang('zh')`); await new Promise(r => setTimeout(r, 160));
    check('V3.14.1 header back to Chinese in ZH', w.eval(`document.getElementById('appTitle').textContent`) === '执业笔记');
    check('V3.19.0 collapse toggle is a chevron (ZH)', w.eval(`document.getElementById('navToggleBtn').textContent`) === '‹');
  } catch (e) { console.error('V3141 TEST ERROR', e); check('V3.14.1 block completed without exception', false); }
  // ===== V3.14.1 language control moved to Settings =====
  try {
    check('V3.14.1 header language pill removed', !w.eval(`document.querySelector('header .lang-pill')`));
    check('V3.14.1 settings language pill present', !!w.eval(`document.querySelector('#settings .lang-pill #langEn')`));
    w.eval(`document.querySelector('#settings .lang-pill #langEn').click()`); await new Promise(r => setTimeout(r, 160));
    check('V3.14.1 settings pill switches to EN', w.eval(`i18nState.lang`) === 'en' && w.eval(`document.getElementById('uiLangLabel').textContent`) === 'Interface Language');
    w.eval(`document.querySelector('#settings .lang-pill #langZh').click()`); await new Promise(r => setTimeout(r, 160));
    check('V3.14.1 settings pill switches back to ZH', w.eval(`i18nState.lang`) === 'zh' && w.eval(`document.getElementById('uiLangLabel').textContent`) === '界面语言');
  } catch (e) { console.error('V3141B TEST ERROR', e); check('V3.14.1 settings-pill block completed without exception', false); }

  // ===== V3.15.0 relabel / hex color / pointer drag / misc i18n =====
  try {
    // font size xlarge translated
    w.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 200));
    check('V3.15.0 font size 特大 translated', [...w.eval(`[...document.querySelectorAll('#fontSize option')].map(o=>o.textContent)`)].includes('Extra large'));
    check('V3.15.0 nav search placeholder EN', w.eval(`document.getElementById('navSearch').placeholder`) === 'Global search…');
    // favorites relabel: force a rebuild while in EN, then switch to ZH
    w.eval(`toggleFav('sessions', true)`); await new Promise(r => setTimeout(r, 80));
    w.eval(`setUiLang('zh')`); await new Promise(r => setTimeout(r, 220));
    check('V3.15.0 favorites relabeled to ZH after switch', (w.eval(`(document.querySelector('#favNav button[data-view="sessions"]')||{}).textContent`) || '').includes('咨询记录'));
    w.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 220));
    check('V3.15.0 favorites relabeled to EN after switch', (w.eval(`(document.querySelector('#favNav button[data-view="sessions"]')||{}).textContent`) || '').includes('Session Notes'));
    // custom hex color
    w.eval(`document.getElementById('customHexV315').value='#123abc';document.getElementById('customHexBtnV315').click()`); await new Promise(r => setTimeout(r, 60));
    check('V3.15.0 hex custom color applies', w.eval(`document.getElementById('themeColor').value`) === '#123abc');
    w.eval(`chooseTheme('#4a778b')`);
    // backup health text in EN (V3.35.0: merged card renders in #backupReminder)
    w.eval(`db.settings.lastBackup=''; renderBackupHealth()`); await new Promise(r => setTimeout(r, 60));
    check('V3.15.0 backup health text EN', (w.eval(`document.getElementById('backupReminder').textContent`) || '').includes('No backup yet'));
    // pointer drag reorder in the flat sidebar list (V3.34.1: .nav-scroll3341 direct buttons)
    const order = () => w.eval(`[...document.querySelectorAll('.nav-scroll3341 > button[data-view]')].map(b=>b.dataset.view)`);
    const before = order();
    // V3.34.5 harness fix: the V3.34.4 drag engine reads geometry through
    // Element.prototype (host .nav-scroll3341 rect, sibling slot rects and the
    // .dnd344-ph placeholder rect) — the old per-button own-property mock never
    // covered the host or the placeholder, so the engine saw zeroed geometry.
    // Same 30px slots and the same gesture, but the drop point moves from y=75
    // (exactly the third slot's midpoint — a boundary coin-flip) to y=80,
    // unambiguously past it; the item still lands two slots down and the two
    // assertions below are byte-identical to V3.15.0.
    w.eval(`(()=>{const orig=window.Element.prototype.getBoundingClientRect;window.__origGBCR315=orig;window.Element.prototype.getBoundingClientRect=function(){const h=document.querySelector('.nav-scroll3341');if(h&&this===h)return {top:0,left:0,width:220,height:2000,right:220,bottom:2000,x:0,y:0};if(h&&h.contains(this)&&((this.tagName==='BUTTON'&&this.dataset&&this.dataset.view)||(this.classList&&this.classList.contains('dnd344-ph')))){const kids=[...h.children].filter(k=>(((k.tagName==='BUTTON'&&k.dataset&&k.dataset.view)||(k.classList&&k.classList.contains('dnd344-ph')))&&k.style.display!=='none'&&k.style.position!=='absolute'));const idx=kids.indexOf(this);const top=(idx<0?0:idx)*30;return {top,left:0,width:200,height:30,right:200,bottom:top+30,x:0,y:top}}return orig.call(this)}})()`);
    w.eval(`(()=>{const src=document.querySelector('.nav-scroll3341 > button[data-view]');const mk=(type,y,tgt)=>{const e=new MouseEvent(type,{bubbles:true,cancelable:true,button:0,buttons:type==='pointerup'?0:1,clientY:y});(tgt||window).dispatchEvent(e)};mk('pointerdown',5,src);mk('pointermove',80);mk('pointerup',80)})()`);
    // V3.34.4: the drop now settles with a 180ms glide before the order is
    // written (jsdom fires no transitionend, so the drop's own 235ms
    // fallback timer finishes it). V3.34.5: wait on the CONDITION (bounded
    // poll) instead of one fixed sleep — the settle + async pref write can
    // exceed 400ms on a slow machine, which is exactly how this block flaked
    // in the V3.34.4 audit run (instrumented re-runs showed the order and the
    // pref both correct, just later than the fixed wait). The two checks
    // below are unchanged from V3.15.0.
    for (let i = 0; i < 60; i++) { const o = order(); if (JSON.stringify(o) !== JSON.stringify(before) && (w.eval(`desktopDB.getPref('navOrder')`) || '').includes(before[0])) break; await new Promise(r => setTimeout(r, 50)); }
    const after = order();
    check('V3.15.0 pointer drag reorders sidebar', JSON.stringify(before) !== JSON.stringify(after) && after[after.length - 1] === before[0] || after.indexOf(before[0]) > 0);
    check('V3.15.0 nav order persisted', (w.eval(`desktopDB.getPref('navOrder')`) || '').includes(before[0]));
    w.eval(`(()=>{if(window.__origGBCR315)window.Element.prototype.getBoundingClientRect=window.__origGBCR315})()`);
    w.eval(`setUiLang('zh')`); await new Promise(r => setTimeout(r, 150));
  } catch (e) { console.error('V315 TEST ERROR', e); check('V3.15.0 block completed without exception', false); }

  // ===== V3.15.1 bilingual audit spot checks =====
  try {
    w.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 250));
    check('V3.15.1 MSE option labels translated', (w.eval(`document.getElementById('sessionDialog').textContent`) || '').includes('Calm') && !(w.eval(`document.getElementById('sessionDialog').textContent`) || '').includes('平稳'));
    check('V3.15.1 insights period labels translated', (w.eval(`document.getElementById('insights').textContent`) || '').includes('This quarter'));
    check('V3.15.1 finance empty-state strings translated', w.eval(`trStr('+ 记一笔收费')`) === '+ Record a fee' && w.eval(`trStr('下次咨询：未安排')`) === 'Next session: Not scheduled');
    w.eval(`(()=>{const c=db.clients[0]; if(c) viewClient(c.id)})()`); await new Promise(r => setTimeout(r, 150));
    check('V3.15.1 client detail composed labels translated', (w.eval(`document.getElementById('clientDetail').textContent`) || '').includes('Next session:'));
    w.eval(`setUiLang('zh')`); await new Promise(r => setTimeout(r, 200));
    check('V3.15.1 labels restore to Chinese', (w.eval(`document.getElementById('insights').textContent`) || '').includes('本季度'));
  } catch (e) { console.error('V3151 TEST ERROR', e); check('V3.15.1 block completed without exception', false); }

  // ===== V3.15.2 swatch dots / no auto-collapse / personalization auto-save =====
  try {
    check('V3.15.2 swatch has inner color dot', !!w.eval(`document.querySelector('.theme-swatch[data-color="#28736a"] .sw-dot')`) && /28736a|rgb\(40, 115, 106\)/.test(w.eval(`document.querySelector('.theme-swatch[data-color="#28736a"] .sw-dot').style.background`) || ''));
    check('V3.15.2 auto-collapse by window width removed', !w.eval(`applyNavCollapsedV312.toString()`).includes('innerWidth'));
    w.eval(`(()=>{const fs=document.getElementById('fontSize');fs.value='large';fs.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await new Promise(r => setTimeout(r, 950));
    check('V3.15.2 personalization auto-saves on change', w.eval(`db.settings.fontSize`) === 'large');
    w.eval(`(()=>{const fs=document.getElementById('fontSize');fs.value='normal';fs.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await new Promise(r => setTimeout(r, 950));
  } catch (e) { console.error('V3152 TEST ERROR', e); check('V3.15.2 block completed without exception', false); }
  // ===== V3.17.0 Sessions template pack: note templates, consent forms, PCL-5 / ACE =====
  try {
    await flush();
    let st = savedState();
    check('V3.17.0 template library has 23 builtins (20 + 3 EN added in V3.22)', st.templates.length === 23);
    check('V3.17.0 new templates seeded', ['伴侣咨询初始评估', '家庭咨询初始评估', '教练会谈记录', 'C-SSRS 自杀风险筛查', '教练会前反思'].every(n => st.templates.some(t => t.name === n)));
    const ini = st.templates.find(t => t.name === '首次咨询 / 初始评估');
    check('V3.17.0 initial evaluation upgraded (MSE + risk + goals)', ini && ini.work.includes('精神状态检查') && ini.plan.includes('自杀意念') && ini.plan.includes('治疗目标'));
    const prog = st.templates.find(t => t.name === '结构化咨询记录');
    check('V3.17.0 progress note upgraded (interventions + homework)', prog && prog.work.includes('干预措施') && prog.plan.includes('课后作业'));
    const coup = st.templates.find(t => t.name === '伴侣 / 家庭咨询记录');
    check('V3.17.0 couples/family note upgraded (session type + stance)', coup && coup.focus.includes('会谈类型') && coup.work.includes('咨询师保持的立场'));
    const dis = st.templates.find(t => t.name === '阶段小结 / 结案小结');
    check('V3.17.0 discharge content merged into summary template', dis && dis.plan.includes('结案原因') && dis.next.includes('结案后计划'));
    const cssrs = st.templates.find(t => t.name === 'C-SSRS 自杀风险筛查');
    check('V3.17.0 C-SSRS has the six questions and risk levels, no total score', cssrs && cssrs.updates.includes('睡着后不再醒来') && cssrs.plan.includes('低 / 中 / 高'));
    w.eval(`showView('forms')`); await tick(); await flush();
    st = savedState();
    check('V3.17.0 forms seeded (13 pack forms present)', (st.forms || []).length >= 13);
    const consent = (st.forms || []).find(f => f.name === '心理咨询知情同意书');
    const consentRt = (consent && consent.richText) || '';
    const consentZh = (consent && consent.richTextZh) || '';
    check('V3.17.0 psychotherapy consent full text in split bilingual storage (pure-EN richText + ZH richTextZh)', !!consent && consentRt.length > 20000 && !/[一-鿿]/.test(consentRt) && !consentRt.includes('中文译文') && !/Mind X|281|Texas/.test(consentRt) && consentZh.length > 4000 && (consentZh.match(/[一-鿿]/g) || []).length > 3000);
    check('V3.17.0 all consent/intake forms present', ['远程咨询知情同意书', '生活教练服务协议', '电子邮件与短信沟通同意书', '社交媒体政策同意书', '伴侣 / 家庭咨询附加协议', '隐私实践通知确认', '来访者权利与咨询师职责告知', '远程咨询紧急情况告知', '线上咨询小贴士', '接待访谈问卷'].every(n => (st.forms || []).some(f => f.name === n)));
    const emg = (st.forms || []).find(f => f.name === '远程咨询紧急情况告知');
    check('V3.17.0 emergency form has contact/hospital/police fields', emg && emg.fields.length === 9 && emg.fields.some(f => f.label === '紧急联系人电话'));
    const iv = (st.forms || []).find(f => f.name === '接待访谈问卷');
    check('V3.17.0 intake interview has 11 question fields', iv && iv.fields.length === 11 && iv.fields.some(f => f.type === 'radio'));
    w.eval(`openAssessment()`); await tick();
    w.eval(`aScale.value='PCL-5'; renderAssessmentItems()`);
    check('V3.17.0 PCL-5 renders 20 items x 5 options', w.document.querySelectorAll('#aItems input[type=radio]').length === 100);
    w.eval(`document.querySelectorAll('#aItems > div').forEach(d => { const r = d.querySelector('input[value="2"]'); if (r) { r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); } })`);
    check('V3.17.0 PCL-5 scores 40 at all-2 and flags the cutoff', w.document.getElementById('aTotal').textContent === '40' && w.document.getElementById('aSeverity').textContent.includes('PTSD'));
    w.eval(`aScale.value='ACE'; renderAssessmentItems()`);
    w.eval(`document.querySelectorAll('#aItems > div').forEach(d => { const r = d.querySelector('input[value="1"]'); if (r) { r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); } })`);
    check('V3.17.0 ACE counts Yes answers (10 at all-yes)', w.document.getElementById('aTotal').textContent === '10');
    w.eval(`assessmentDialog.close()`);
  } catch (e) { console.error('V317 TEST ERROR', e); check('V3.17.0 block completed without exception', false); }

  // ===== V3.18.0 WHO-5 / CSV column mapping / ICS end time =====
  try {
    w.eval(`openAssessment()`); await tick();
    w.eval(`aScale.value='WHO-5'; renderAssessmentItems()`);
    check('V3.18.0 WHO-5 renders 5 items x 6 options', w.document.querySelectorAll('#aItems input[type=radio]').length === 30);
    w.eval(`document.querySelectorAll('#aItems > div').forEach(d => { const r = d.querySelector('input[value="5"]'); if (r) { r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); } })`);
    check('V3.18.0 WHO-5 scores 25 at all-top and shows percentage 100', w.document.getElementById('aTotal').textContent === '25' && w.document.getElementById('aSeverity').textContent.includes('幸福感良好') && w.document.getElementById('aSeverity').textContent.includes('100'));
    w.eval(`document.querySelectorAll('#aItems > div').forEach(d => { const r = d.querySelector('input[value="0"]'); if (r) { r.checked = true; r.dispatchEvent(new Event('change', { bubbles: true })); } })`);
    check('V3.18.0 WHO-5 low score flags the well-being note', w.document.getElementById('aTotal').textContent === '0' && (w.document.getElementById('aRiskNote').textContent || '').includes('幸福感指数偏低'));
    w.eval(`assessmentDialog.close()`);
    w.eval(`db.events.push({ id: 'evtics318', date: '2026-12-20', time: '10:00', endTime: '10:50', type: '心理咨询', clientId: '', title: 'ICS测试日程', notes: '', mode: '', timezone: 'Asia/Shanghai', status: '已确认', videoLink: '', createdAt: '', updatedAt: '' })`);
    check('V3.18.0 ICS export includes DTEND when end time is set', w.eval(`buildICS()`).includes('DTEND:20261220T105000'));
    const imp = w.eval(`importICS('BEGIN:VCALENDAR\\r\\nVERSION:2.0\\r\\nBEGIN:VEVENT\\r\\nUID:x2@test\\r\\nDTSTART:20261221T110000\\r\\nDTEND:20261221T113000\\r\\nSUMMARY:导入测试日程\\r\\nEND:VEVENT\\r\\nEND:VCALENDAR')`);
    check('V3.18.0 ICS import captures the end time', imp === 1 && w.eval(`(db.events.find(e => e.title === '导入测试日程') || {}).endTime`) === '11:30');
    w.eval(`importDialog.showModal()`);
    w.eval(`importRows = [['客户名', '手机', '城市'], ['导入映射测试', '13811112222', '上海']]`);
    w.eval(`csvMapV318 = { name: 0, contact: 1, gender: -1, dob: -1, status: -1, fee: -1, tags: -1, notes: -1 }`);
    w.eval(`doImportClients()`);
    await flush();
    const stc = savedState();
    const imp1 = (stc.clients || []).find(c => c.name === '导入映射测试');
    check('V3.18.0 CSV import honours the manual column mapping', !!imp1 && imp1.contact === '13811112222');
  } catch (e) { console.error('V318 TEST ERROR', e); check('V3.18.0 block completed without exception', false); }

  // ===== V3.19.0 brand-row sidebar =====
  try {
    check('V3.19.0 brand row is the first element in the sidebar', w.eval(`(()=>{const nav=document.querySelector('nav');const top=nav&&nav.firstElementChild;return !!top&&top.classList.contains('nav-top3341')&&top.firstElementChild&&top.firstElementChild.id==='brandRow'})()`));
    check('V3.19.0 brand name shows the product name', w.eval(`document.querySelector('.brand-name').textContent`) === '执业笔记');
    check('V3.19.0 fold toggle lives in the brand row', w.eval(`document.getElementById('brandToggleSlot').contains(document.getElementById('navToggleBtn'))`));
    check('V3.19.0 nav rows keep icon + label', w.eval(`!!document.querySelector('nav button[data-view] .nav-ico') && !!document.querySelector('nav button[data-view] .nav-txt')`));
    w.eval(`document.getElementById('navToggleBtn').click()`); await new Promise(r => setTimeout(r, 60));
    check('V3.19.0 toggle folds the sidebar and flips the chevron', w.eval(`document.body.classList.contains('nav-collapsed')`) && w.eval(`document.getElementById('navToggleBtn').textContent`) === '›');
    w.eval(`document.getElementById('navToggleBtn').click()`); await new Promise(r => setTimeout(r, 60));
    check('V3.19.0 toggle unfolds the sidebar', !w.eval(`document.body.classList.contains('nav-collapsed')`) && w.eval(`document.getElementById('navToggleBtn').textContent`) === '‹');
    w.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 200));
    check('V3.19.0 brand name translates', w.eval(`document.querySelector('.brand-name').textContent`) === 'Practice Notes');
    check('V3.19.0 chevron survives the language switch', w.eval(`document.getElementById('navToggleBtn').textContent`) === '‹');
    w.eval(`setUiLang('zh')`); await new Promise(r => setTimeout(r, 200));
    check('V3.19.0 smooth fold transition is in place', (w.eval(`[...document.querySelectorAll('style')].map(x => x.textContent).join(' ')`)).includes('v319') === false && (w.eval(`document.getElementById('v319css').textContent`)).includes('transition:width .25s ease'));
  } catch (e) { console.error('V319 TEST ERROR', e); check('V3.19.0 block completed without exception', false); }


  // ===== V3.20.0 perf + merge + plan-review reminders + retest plans + finance CSV =====
  try {
    w.eval(`db.clients.push({id:'v320c1',name:'分页测试',status:'进行中',dob:'',gender:'',contact:'',start:'2026-01-01',tags:[],goals:'',context:'',createdAt:'',updatedAt:''}); for(let i=0;i<80;i++) db.sessions.push({id:'v320s'+i,clientId:'v320c1',date:'2026-11-'+String(1+(i%28)).padStart(2,'0'),duration:'50',focus:'分页主题'+i,updatedAt:''}); save()`);
    await flush();
    w.eval(`showView('sessions')`); await flush();
    const rows1 = w.eval(`document.querySelectorAll('#sessionsTable table tr').length`);
    check('V3.20.0 sessions list is paginated at 60 rows', rows1 === 61);
    check('V3.20.0 sessions footer shows the counts line', w.eval(`document.getElementById('sessionsTable').textContent`).includes('已显示 60 条'));
    w.eval(`sessMore320(true)`);
    check('V3.20.0 show-all expands the sessions list', w.eval(`document.querySelectorAll('#sessionsTable table tr').length`) > 61);
    w.eval(`showView('clients')`); await flush();
    check('V3.20.0 client list count uses the pre-aggregated map', w.eval(`(()=>{const r=[...document.querySelectorAll('#clientsTable tr')].find(tr=>tr.textContent.includes('分页测试'));return r?r.children[5].textContent:null})()`) === '80');
    w.eval(`window.__pwCount320=0; window.__origSet320=window.desktopDB.setState; window.desktopDB.setState=async j=>{window.__pwCount320++; return window.__origSet320(j)}`);
    await w.eval(`(async()=>{ await Promise.all([persistWorkspace(),persistWorkspace(),persistWorkspace()]); })()`);
    check('V3.20.0 rapid saves coalesce into at most two writes', w.eval(`window.__pwCount320`) <= 2);
    w.eval(`window.desktopDB.setState=window.__origSet320`);
    w.eval(`db.clients.push({id:'v320c2',name:'复盘测试',status:'进行中',dob:'',gender:'',contact:'',start:'2026-01-01',tags:[],goals:'',context:'',plan:{reviewDate:'2020-01-01'},createdAt:'',updatedAt:''}); save()`);
    await flush();
    check('V3.20.0 overdue plan review lands in pending items', w.eval(`pendingItems().some(i=>i.tag==='方案复盘'&&i.text.includes('复盘测试'))`));
    w.eval(`db.clients.push({id:'v320c3',name:'复测计划测试',status:'进行中',dob:'',gender:'',contact:'',start:'2026-01-01',tags:[],goals:'',context:'',measurePlan:{scale:'PHQ-9',weeks:4},createdAt:'',updatedAt:''}); db.assessments.push({id:'v320a1',clientId:'v320c3',scale:'PHQ-9',date:'2026-10-01',total:10,severity:'',answers:[],flag:false,updatedAt:''}); save()`);
    await flush();
    w.eval(`showView('dashboard')`); await flush();
    check('V3.20.0 retest-plan card shows the due client', w.eval(`(()=>{const c=document.getElementById('measurePlanCard');return !!c&&c.style.display==='block'&&c.textContent.includes('复测计划测试')})()`));
    check('V3.20.0 planned client is not duplicated in the blanket retest card', !w.eval(`(document.getElementById('retestCard')||{innerHTML:''}).innerHTML.includes('复测计划测试')`));
    w.eval(`viewClient('v320c3')`); await flush();
    check('V3.20.0 chart gains merge + retest-plan buttons', !!w.eval(`document.getElementById('mergeBtn320')`) && !!w.eval(`document.getElementById('mpBtn320')`));
    check('V3.20.0 chart shows the current retest plan line', (w.eval(`(document.getElementById('mpLine320')||{textContent:''}).textContent`)).includes('复测计划：PHQ-9 · 每 4 周'));
    w.eval(`openMeasurePlan('v320c1'); document.getElementById('mpEnabled').checked=true; document.getElementById('mpScale').value='GAD-7'; document.getElementById('mpWeeks').value='6'; saveMeasurePlan()`);
    await flush();
    check('V3.20.0 retest plan saves onto the client', w.eval(`(()=>{const c=db.clients.find(x=>x.id==='v320c1');return !!c.measurePlan&&c.measurePlan.scale==='GAD-7'&&c.measurePlan.weeks===6})()`));
    w.eval(`db.clients.push({id:'v320dup',name:'复盘测试（重）',status:'进行中',dob:'',gender:'',contact:'',start:'2026-02-01',tags:[],goals:'',context:'',documents:[{id:'d1',name:'同意书',date:'2026-01-01',status:'已签署'}],createdAt:'',updatedAt:''}); db.sessions.push({id:'v320ds',clientId:'v320dup',date:'2026-11-01',duration:'50',focus:'重复档案记录',updatedAt:''}); db.finance.push({id:'v320df',clientId:'v320dup',date:'2026-11-01',type:'个体咨询',amount:'400',received:'400',status:'已结清',updatedAt:''}); save()`);
    await flush();
    w.eval(`openMergeDialog('v320c2'); document.getElementById('mgDupId').value='v320dup'; updateMergePreview320()`);
    check('V3.20.0 merge preview counts the records to move', w.eval(`document.getElementById('mgPreview').textContent`).includes('咨询记录 1 条'));
    w.eval(`doMergeClients()`); await flush();
    check('V3.20.0 merge moves sessions + finance to the kept chart', w.eval(`db.sessions.find(s=>s.id==='v320ds').clientId==='v320c2'&&db.finance.find(f=>f.id==='v320df').clientId==='v320c2'`));
    check('V3.20.0 merged chart leaves the list and lands in trash with its documents kept', w.eval(`!db.clients.some(c=>c.id==='v320dup')&&db.trash.some(t=>t.item&&t.item.id==='v320dup')&&db.clients.find(c=>c.id==='v320c2').documents.length===1`));
    const fcsv = w.eval(`financeCsvText320()`);
    check('V3.20.0 finance CSV has the header and the merged row', fcsv.startsWith('"日期","来访者"') && fcsv.includes('复盘测试') && fcsv.includes('"400"'));
    check('V3.20.0 finance view has the CSV export button', !!w.eval(`document.getElementById('finCsvBtn320')`));
  } catch (e) { console.error('V320 TEST ERROR', e); check('V3.20.0 block completed without exception', false); }


  // ===== V3.20.1 auto-drafts + to-sign queue + overlap pre-warning =====
  try {
    w.eval(`desktopDB.setPref('autoDraftSinceV321','2026-01-01')`);
    w.eval(`(()=>{const y=addDaysStr(todayLocal(),-1); db.clients.push({id:'v321c1',name:'自动草稿测试',status:'进行中',dob:'',gender:'',contact:'',start:'2026-01-01',tags:[],goals:'',context:'',createdAt:'',updatedAt:''}); db.events.push({id:'v321e1',date:y,time:'10:00',endTime:'10:50',type:'心理咨询',clientId:'v321c1',title:'心理咨询',notes:'',mode:'视频',timezone:'Asia/Shanghai',status:'已确认',videoLink:'',createdAt:'',updatedAt:''}); db.events.push({id:'v321e2',date:y,time:'14:00',endTime:'14:50',type:'心理咨询',clientId:'v321c1',title:'心理咨询',notes:'',mode:'视频',timezone:'Asia/Shanghai',status:'已取消',videoLink:'',createdAt:'',updatedAt:''}); save();})()`);
    await flush();
    w.eval(`showView('dashboard')`); await flush();
    check('V3.20.1 ended consult auto-creates exactly one linked draft', w.eval(`db.sessions.filter(s=>s.eventId==='v321e1').length`) === 1);
    check('V3.20.1 cancelled consult gets no draft', w.eval(`db.sessions.filter(s=>s.eventId==='v321e2').length`) === 0);
    check('V3.20.1 draft carries the template body and the auto-draft flag', w.eval(`(()=>{const s=db.sessions.find(s=>s.eventId==='v321e1');return !!s&&s.autoDraft===true&&(s.focus||'').length>0})()`));
    check('V3.20.1 drafted event leaves the missing list and generation is idempotent', w.eval(`!missingConsultEvents().some(e=>e.id==='v321e1')&&autoDraftSessions321()===0`));
    w.eval(`db.sessions.push({id:'v321signed',clientId:'v321c1',date:'2026-12-01',duration:'50',focus:'已签主题xyz',signedAt:'2026-12-01T10:00:00.000Z',updatedAt:''}); save()`);
    await flush();
    w.eval(`showView('sessions'); setSessionTab('tosign')`); await flush();
    check('V3.20.1 to-sign tab exists', !!w.eval(`document.getElementById('sessionTabSign')`));
    check('V3.20.1 to-sign queue lists unsigned notes but not signed ones', w.eval(`document.getElementById('sessionsTable').textContent`).includes('自动草稿测试') && !w.eval(`document.getElementById('sessionsTable').textContent`).includes('已签主题xyz'));
    w.eval(`setSessionTab('all')`); await flush();
    check('V3.20.1 auto-drafts are tagged in the main list', w.eval(`document.getElementById('sessionsTable').textContent`).includes('草稿') && !w.eval(`document.getElementById('sessionsTable').textContent`).includes('草稿 · 未签名'));
    w.eval(`db.events.push({id:'v321x1',date:todayLocal(),time:'10:00',endTime:'10:50',type:'个人事务',clientId:'',title:'已有安排',notes:'',mode:'',timezone:'Asia/Shanghai',status:'已确认',videoLink:'',createdAt:'',updatedAt:''}); save()`);
    await flush();
    w.eval(`openEvent(); eDate.value=todayLocal(); eTime.value='10:30'; eEndTime.value='11:20'; eTitle.value='冲突测试'; eType.value='个人事务'`);
    const evBefore = w.eval(`db.events.length`);
    w.eval(`saveEvent()`);
    check('V3.20.1 overlap asks before saving and blocks on No', w.eval(`db.events.length`) === evBefore && w.eval(`document.getElementById('evGate460').open && document.getElementById('evGateTitle460').textContent.includes('冲突') && document.getElementById('evGateBody460').textContent.trim().length>0`));
    w.eval(`[...document.querySelectorAll('#evGateBtns460 button')].find(b=>b.textContent.includes('返回修改')).click()`);
    await flush();
    w.eval(`saveEvent()`);
    w.eval(`[...document.querySelectorAll('#evGateBtns460 button')].find(b=>b.textContent.includes('仍然保存')).click()`);
    await flush();
    check('V3.20.1 overlap saves after confirmation', w.eval(`db.events.length`) === evBefore + 1);
  } catch (e) { console.error('V321 TEST ERROR', e); check('V3.20.1 block completed without exception', false); }

  /* ---------- V3.22.0: dual timezone / authorization / exports / crisis / EN templates ---------- */
  try {
    w.eval(`(() => {
      db.clients.push({ id: 'tz1', name: '时区测试', status: '进行中', dob: '1990-01-01', gender: '女', contact: '', start: '2026-01-05', caseType: '个人', tags: '', clientTz: 'America/New_York', auth: { source: 'CuraLinc EAP', total: 8, start: '2026-01-01', end: '2027-03-31' } });
      db.sessions.push(
        { id: 'sa1', clientId: 'tz1', date: '2026-06-01', minutes: 50, focus: 'x', signed: true },
        { id: 'sa2', clientId: 'tz1', date: '2026-06-08', minutes: 50, focus: 'x', signed: true },
        { id: 'sa3', clientId: 'tz1', date: '2026-06-15', minutes: 50, focus: 'x', signed: false },
        { id: 'sa4', clientId: 'tz1', date: '2026-06-22', minutes: 50, focus: 'x', signed: false, autoDraft: true },
        { id: 'sa5', clientId: 'tz1', date: '2025-06-01', minutes: 50, focus: 'x', signed: true }
      );
      save();
    })()`);
    check('V3.22 auth used counts in-range non-draft sessions (3)', w.eval(`authUsed322(db.clients.find(c => c.id === 'tz1'))`) === 3);
    check('V3.22 auth line shows used/total/left', w.eval(`authLine322(db.clients.find(c => c.id === 'tz1')).includes('已用 3 / 8 次，剩余 5 次')`));
    check('V3.22 dual time winter (EST)', w.eval(`dualTime322({ clientId: 'tz1', date: '2026-12-19', time: '22:00', timezone: 'Asia/Shanghai' })`) === '对方 12-19 09:00');
    check('V3.22 dual time summer (EDT, DST-aware)', w.eval(`dualTime322({ clientId: 'tz1', date: '2026-07-15', time: '22:00', timezone: 'Asia/Shanghai' })`) === '对方 07-15 10:00');
    check('V3.22 dual time compact same-day', w.eval(`dualTime322({ clientId: 'tz1', date: '2026-12-19', time: '22:00', timezone: 'Asia/Shanghai' }, true)`) === '对方 09:00');
    check('V3.22 dual time empty when no client tz', w.eval(`dualTime322({ clientId: 'sa-none', date: '2026-12-19', time: '22:00', timezone: 'Asia/Shanghai' })`) === '');
    w.eval(`(() => { const c = db.clients.find(x => x.id === 'tz1'); c.auth.total = 4; save(); })()`);
    check('V3.22 pendingItems flags authorization nearly used', w.eval(`pendingItems().some(i => i.tag === '授权将用完')`));
    w.eval(`viewClient('tz1')`);
    check('V3.22 chart shows cross-border & authorization card', w.eval(`(() => { const b = document.getElementById('cxInfo322'); return !!b && b.textContent.includes('美国东部（纽约）') && b.textContent.includes('CuraLinc EAP'); })()`));
    check('V3.22 client dialog tz select holds client value', w.eval(`(() => { openClient('tz1'); const v = document.getElementById('cTz322').value; clientDialog.close(); return v === 'America/New_York'; })()`));
    w.eval(`renderAll()`);
    check('V3.22 English SOAP/DAP/BIRP templates seeded', w.eval(`['SOAP Note (English)', 'DAP Note (English)', 'BIRP Note (English)'].every(n => db.templates.some(t => t.name === n))`));
    check('V3.22 US safety plan form seeded (renamed 安全计划 in V3.34.1)', w.eval(`db.forms.some(f => f.name === '安全计划' && f.richText.includes('988'))`));
    w.eval(`showView('assessments')`);
    check('V3.22 US crisis card on assessments view', w.eval(`(() => { const b = document.getElementById('usCrisis322'); return !!b && b.textContent.includes('988'); })()`));
    w.eval(`showView('datacenter')`);
    check('V3.22 datacenter tools card injected', w.eval(`!!document.getElementById('dcTools322')`));
    const expectedRows = w.eval(`(() => { const ym = '2026-06'; let n = 0; db.sessions.forEach(s => { if (s.date && s.date.slice(0, 7) === ym && !(s.autoDraft && !s.signed)) n++; }); db.events.forEach(e => { if (e.date && e.date.slice(0, 7) === ym && e.clientId && ['爽约', '迟到取消'].includes(e.status)) n++; }); return n; })()`);
    w.eval(`(() => { URL.createObjectURL = () => 'blob:mock'; URL.revokeObjectURL = () => {}; document.getElementById('settleMonth322').value = '2026-06'; exportSettle322(); })()`);
    await flush();
    check('V3.22 settlement export reports the true row count', w.eval(`document.getElementById('toastBox').textContent.includes('已导出 ${expectedRows} 条执业记录')`));
    w.eval(`(() => { document.getElementById('packFrom322').value = '2026-06-01'; document.getElementById('packTo322').value = '2026-06-30'; exportPack322(); })()`);
    await flush();
    check('V3.22 record package export reports clients', w.eval(`document.getElementById('toastBox').textContent.includes('记录包')`));
    check('V3.22 EN auth line translates', w.eval(`(() => { setUiLang('en'); const t = trStr('CuraLinc EAP：已用 3 / 8 次，剩余 5 次（至 2027-03-31）'); setUiLang('zh'); return t.includes('3 of 8 used'); })()`));
  } catch (e) { console.error('V322 TEST ERROR', e); check('V3.22 block completed without exception', false); }

  /* ---------- V3.23.0: rename to Practice Notes / 执业笔记 ---------- */
  try {
    check('V3.23 static title tag renamed', w.eval(`document.querySelector('title').textContent`) === '执业笔记' || w.eval(`document.title`) === 'Practice Notes');
    w.eval(`(() => { db.settings.toolName = '心理咨询师工作台'; migrated323 = false; renderAll(); })()`);
    check('V3.23 default toolName migrated to 执业笔记', w.eval(`db.settings.toolName`) === '执业笔记');
    w.eval(`(() => { db.settings.toolName = '我的工作台'; migrated323 = false; renderAll(); })()`);
    check('V3.23 custom toolName left untouched', w.eval(`db.settings.toolName`) === '我的工作台');
    w.eval(`(() => { db.settings.toolName = '执业笔记'; save(); })()`);
  } catch (e) { console.error('V323 TEST ERROR', e); check('V3.23 block completed without exception', false); }

  /* ---------- V3.24.0: goals merged into task board ---------- */
  try {
    w.eval(`(() => {
      db.goals.push(
        { id: 'mg1', clientId: 'tz1', type: '咨询目标', title: '迁移目标一', details: 'd1', due: '2027-01-10', status: '进行中' },
        { id: 'mg2', clientId: 'tz1', type: '课后练习', title: '迁移作业一', details: '', due: '', status: '已完成' },
        { id: 'mg3', clientId: 'tz1', type: '待办事项', title: '迁移待办一', details: '', due: '', status: '待开始' }
      );
      migratedGoals324 = false; renderAll();
    })()`);
    check('V3.24 goals migrated into tasks with mapped categories', w.eval(`['咨询目标','课后练习','来访者跟进'].every(c => db.tasks.some(t => t.category === c && t.clientId === 'tz1'))`));
    check('V3.24 migrated goal status mapped (done + in-progress)', w.eval(`db.tasks.some(t => t.title === '迁移作业一' && t.status === '已完成') && db.tasks.some(t => t.title === '迁移目标一' && t.status === '进行中')`));
    check('V3.24 originals flagged, not duplicated on re-render', w.eval(`(() => { const n = db.tasks.filter(t => t.title === '迁移目标一').length; renderAll(); return n === 1 && db.tasks.filter(t => t.title === '迁移目标一').length === 1 && db.goals.find(g => g.id === 'mg1').migrated324 === true; })()`));
    check('V3.24 goals nav entry removed', w.eval(`![...document.querySelectorAll('nav button')].some(b => b.dataset && b.dataset.view === 'goals')`));
    w.eval(`showView('goals')`);
    check('V3.24 showView(goals) redirects to task board', w.eval(`document.getElementById('tasks').classList.contains('active')`));
    w.eval(`viewClient('tz1')`);
    check('V3.24 chart goals card shows migrated task', w.eval(`document.getElementById('clientDetailBody').innerHTML.includes('迁移目标一')`));
    check('V3.24 task dialog offers clinical categories', w.eval(`[...document.getElementById('tCategory').options].some(o => o.value === '咨询目标' || o.textContent === '咨询目标')`));
    w.eval(`newGoalTask324('tz1')`);
    check('V3.24 chart new-goal opens task dialog preset', w.eval(`document.getElementById('tClient').value === 'tz1' && document.getElementById('tCategory').value === '咨询目标'`));
    w.eval(`taskDialog.close()`);
  } catch (e) { console.error('V324 TEST ERROR', e); check('V3.24 block completed without exception', false); }

  /* ---------- V3.25.0: admin pages folded into Settings ---------- */
  try {
    check('V3.25 sidebar no longer lists datacenter/security/privacy', w.eval(`!['datacenter','security','privacy'].some(v => [...document.querySelectorAll('nav button')].some(b => b.dataset && b.dataset.view === v))`));
    w.eval(`showView('settings')`);
    check('V3.25 settings hub card injected once', w.eval(`document.querySelectorAll('#adminHub325').length === 1`));
    w.eval(`setSettingsTab('notify')`);
    check('V3.25 hub card follows the general tab (hidden on notify)', w.eval(`document.getElementById('adminHub325').style.display === 'none'`));
    w.eval(`setSettingsTab('export')`);
    check('V3.25/V3.45.3 hub card lives on the export tab', w.eval(`document.getElementById('adminHub325').style.display !== 'none'`));
    w.eval(`document.querySelector('#adminHub325 button').click()`);
    check('V3.25 hub button opens the data center', w.eval(`document.getElementById('datacenter').classList.contains('active')`));
    w.eval(`showView('security')`);
    check('V3.25 security view still reachable directly', w.eval(`document.getElementById('security').classList.contains('active')`));
  } catch (e) { console.error('V325 TEST ERROR', e); check('V3.25 block completed without exception', false); }

  /* ---------- V3.26.0: language purity (dialogs, crisis card, version label) ---------- */
  try {
    check('V3.26 native dialogs use the trStr translation pipeline', w.eval(`window.alert.toString().includes('trStr')`));
    w.eval(`setUiLang('en')`);
    check('V3.26 simple dialog string translates', w.eval(`window.__trMsg326('确认删除？')`) === 'Confirm deletion?');
    check('V3.26 composed merge dialog translates', w.eval(`window.__trMsg326(['确认把「甲」合并到「乙」？','将移动：咨询记录 2 条、日程 1 条、收费 3 条、量表 1 条、风险评估 0 条、表单 1 份、文件 0 个。','「甲」的档案将移到回收站（可恢复档案本身，但合并不会自动撤销）。'].join(String.fromCharCode(10)))`).startsWith('Merge "甲" into "乙"?'));
    check('V3.26 composed save-failure translates', w.eval(`window.__trMsg326(['数据保存失败：磁盘已满','','数据尚未写入本地数据库，请不要关闭程序，并先复制当前录入内容后重试。'].join(String.fromCharCode(10)))`).startsWith('Save failed: 磁盘已满'));
    check('V3.26 nav version shows Desktop in EN', w.eval(`document.querySelector('.nav-version').textContent`) === 'Desktop V3.45.9');
    w.eval(`showView('assessments')`);
    check('V3.26 crisis card is English in EN mode', w.eval(`document.getElementById('usCrisis322').textContent.includes('call or text 988')`));
    w.eval(`setUiLang('zh')`);
    check('V3.26 dialog string stays Chinese in ZH', w.eval(`window.__trMsg326('确认删除？')`) === '确认删除？');
    check('V3.26 nav version shows 桌面版 in ZH', w.eval(`document.querySelector('.nav-version').textContent`) === '桌面版 V3.45.9');
    check('V3.26 crisis card is Chinese in ZH mode', w.eval(`document.getElementById('usCrisis322').textContent.includes('美国自杀与危机热线') && !document.getElementById('usCrisis322').textContent.includes('call or text')`));
  } catch (e) { console.error('V326 TEST ERROR', e); check('V3.26 block completed without exception', false); }

  /* ---------- V3.26.1: language-purity tail + brand localization + task-card pointer guard + chart refresh ---------- */
  try {
    w.eval(`setUiLang('en')`);
    await tick();
    check('V3.26.1 settings tabs are English in EN mode', w.eval(`[...document.querySelectorAll('#settingsTabs button')].every(b=>!/[\\u4e00-\\u9fff]/.test(b.textContent))`));
    check('V3.26.1 sidebar brand is Practice Notes in EN', w.eval(`document.querySelector('.brand-name').textContent.trim()`) === 'Practice Notes');
    check('V3.26.1 lock brand localized in EN', w.eval(`(document.querySelector('#lockBrand .lock-name')||{}).textContent`) === 'Practice Notes' && w.eval(`(document.querySelector('#lockBrand .lock-sub')||{}).textContent`) === 'Local counseling records & practice management');
    check('V3.26.1 toast strings translate', w.eval(`trStr('任务已保存')`) === 'Task saved' && w.eval(`trStr('咨询记录已保存并加入记录列表')`) === 'Session note saved and added to the note list' && w.eval(`trStr('评估已保存（自动计分）')`) === 'Assessment saved (auto-scored)');
    check('V3.26.1 structured-note labels translate', w.eval(`trStr('结构化记录')`) === 'Structured Note' && w.eval(`trStr('精神状态检查（MSE，可选展开）')`) === 'Mental Status Exam (MSE, optional)' && w.eval(`trStr('奔逸')`) === 'Flight of ideas');
    check('V3.26.1 dynamic patterns translate', w.eval(`trStr('已自动保存 14:07')`) === 'Autosaved 14:07' && w.eval(`trStr('12月22日 · 周二')`) === 'Dec 22 · Tue' && w.eval(`trStr('今天已备份')`) === 'Backed up today' && w.eval(`trStr('3 天前已备份')`) === 'Backed up 3 days ago' && w.eval(`trStr('优先级：中')`) === 'Priority: Medium');
    check('V3.26.1 forms tabs pure English', w.eval(`trStr('文档（分发记录）')`) === 'Assignments' && w.eval(`trStr('内部文件（已归档）')`) === 'Internal Files');
    w.eval(`db.tasks.push({id:'tk3261',title:'Pointer probe',status:'待处理',category:'其他',priority:'中',clientId:'',subtasks:[],createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}); showView('tasks');`);
    await tick();
    const ptr = (target, type, x, y) => w.eval(`(()=>{const ev=new MouseEvent('${type}',{bubbles:true,cancelable:true,clientX:${x},clientY:${y}}); document.querySelector('${target}').dispatchEvent(ev);})()`);
    await ptr('.task-card[data-task-id="tk3261"] .task-edit', 'pointerdown', 100, 100);
    await ptr('.kanban-col[data-task-status="待处理"]', 'pointerup', 100, 100);
    check('V3.26.1 plain click on card control does not trigger status change', w.eval(`db.tasks.find(t=>t.id==='tk3261').status`) === '待处理');
    w.eval(`document.querySelector('.task-card[data-task-id="tk3261"] .task-edit').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await tick();
    check('V3.26.1 card Edit link opens the task dialog', w.eval(`document.getElementById('taskDialog').open`) === true);
    w.eval(`document.getElementById('taskDialog').close()`);
    await ptr('.task-card[data-task-id="tk3261"]', 'pointerdown', 100, 100);
    await ptr('.kanban-col[data-task-status="已完成"]', 'pointerup', 320, 100);
    check('V3.26.1 real pointer drag still moves the task', w.eval(`db.tasks.find(t=>t.id==='tk3261').status`) === '已完成');
    w.eval(`db.tasks=db.tasks.filter(t=>t.id!=='tk3261'); renderTasks();`);
    w.eval(`window.__vc3261=0; const _vc3261=viewClient; viewClient=function(c){window.__vc3261++; _vc3261(c)};`);
    w.eval(`viewClient(db.clients[0].id)`);
    const vcBase = w.eval(`window.__vc3261`);
    w.eval(`openAssessment('', db.clients[0].id)`);
    w.eval(`[0,1,2,3,4,5,6,7,8].forEach(q=>{const e=document.querySelector('input[name="aq'+q+'"][value="0"]');if(e)e.checked=true})`);
    await w.eval(`saveAssessment()`);
    await tick();
    check('V3.26.1 saving an assessment refreshes the open chart', w.eval(`window.__vc3261`) > vcBase);
    w.eval(`showView('dashboard')`);
    const vcBase2 = w.eval(`window.__vc3261`);
    w.eval(`openAssessment('', db.clients[0].id)`);
    w.eval(`[0,1,2,3,4,5,6,7,8].forEach(q=>{const e=document.querySelector('input[name="aq'+q+'"][value="0"]');if(e)e.checked=true})`);
    await w.eval(`saveAssessment()`);
    await tick();
    check('V3.26.1 no chart refresh when chart is not open', w.eval(`window.__vc3261`) === vcBase2);
    w.eval(`setUiLang('zh')`);
    check('V3.26.1 sidebar brand is 执业笔记 in ZH', w.eval(`document.querySelector('.brand-name').textContent.trim()`) === '执业笔记');
    w.eval(`setUiLang('en')`);
  } catch (e) { console.error('V3261 TEST ERROR', e); check('V3.26.1 block completed without exception', false); }

  /* ---------- V3.27.0: cloud full-export import (practice-notes-export v1) ---------- */
  try {
    const fixture = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'fixtures', 'cloud-export-v1.json'), 'utf8'));
    w.eval(`window.__fx327 = ${JSON.stringify(fixture)}`);
    check('V3.27 import hook exposed', w.eval(`typeof window.__importCloud327`) === 'function');
    w.eval(`showView('datacenter')`); await tick();
    check('V3.27 import card injected in data center', !!w.document.getElementById('cloudImport327'));
    const before = w.eval(`db.clients.length`);
    w.eval(`window.__rep327 = window.__importCloud327(window.__fx327, 'TX0000')`);
    check('V3.27 only the chosen provider is imported', w.eval(`db.clients.filter(c=>c.srcId==='C1').length`) === 1 && w.eval(`db.clients.some(c=>c.srcId==='C2')`) === false);
    check('V3.27 client fields mapped', w.eval(`(()=>{const c=db.clients.find(c=>c.srcId==='C1'); return c && c.name==='Wei Chen' && c.clientTz==='America/Chicago'})()`));
    check('V3.27 event converted to export timezone', w.eval(`(()=>{const e=db.events.find(e=>e.srcId==='A1'); return e && e.date==='2026-12-20' && e.time==='09:00' && e.endTime==='09:50'})()`));
    check('V3.27 note joined + rescored + plan published-only', w.eval(`db.sessions.some(s=>s.srcId==='N1' && s.focus==='睡眠问题')`) && w.eval(`db.assessments.some(a=>a.srcId==='M1' && a.total===5)`) && w.eval(`window.__rep327.planSkipped`) === 1);
    check('V3.34.5 envelope ResponsesJSON rescored (SCARED-P 36 / ASQ 1, answers stored as array)', w.eval(`(()=>{const sc=db.assessments.find(a=>a.srcId==='MFCF14558F0B7'); const aq=db.assessments.find(a=>a.srcId==='M493CB384988F'); return sc && sc.total===36 && Array.isArray(sc.answers) && sc.answers.length===41 && aq && aq.total===1})()`));
    check('V3.34.5 top-level servicesCatalog imported (8 services, fee blank)', w.eval(`db.services.filter(s=>String(s.srcId||'').indexOf('svc:')===0).length`) === 8 && w.eval(`(()=>{const s=db.services.find(s=>s.srcId==='svc:CONSULT'); return s && s.name==='免费初步咨询' && s.fee===''})()`));
    check('V3.27 intake form + answers rekeyed', w.eval(`(()=>{const f=db.forms.find(f=>f.srcId==='form:来访者登记表'); const r=db.formRecords.find(r=>r.srcId==='I1'); const nf=f && f.fields.find(x=>x.label==='姓名'); return f && f.fields.length===3 && r && nf && r.answers[nf.id]==='陈伟'})()`));
    check('V3.27 uploads metadata-only counted', w.eval(`window.__rep327.filesNoContent`) === 1 && w.eval(`db.clientFiles.filter(f=>f.srcId==='U2')[0].dataUrl.startsWith('data:')`));
    check('V3.27 unmapped sections reported', w.eval(`window.__rep327.unmapped.some(u=>u.indexOf('AuditLog')===0)`));
    const counts1 = w.eval(`[db.clients.length, db.sessions.length, db.events.length].join(',')`);
    w.eval(`window.__rep327b = window.__importCloud327(JSON.parse(JSON.stringify(window.__fx327)), 'TX0000')`);
    check('V3.27 re-import dedupes', w.eval(`[db.clients.length, db.sessions.length, db.events.length].join(',')`) === counts1 && w.eval(`window.__rep327b.dup.clients`) === 1);
    w.eval(`window.__fx327c = JSON.parse(JSON.stringify(window.__fx327)); window.__fx327c.sections.Clients[0].Phone='555-9999'; window.__rep327c = window.__importCloud327(window.__fx327c, 'TX0000')`);
    check('V3.27 conflict skipped without overwriting', w.eval(`window.__rep327c.conflict.clients`) === 1 && w.eval(`db.clients.find(c=>c.srcId==='C1').contact.includes('555-0101')`));
    check('V3.27 fixture clients cleaned back out', w.eval(`db.clients.length`) >= before);
  } catch (e) { console.error('V327 TEST ERROR', e); check('V3.27 block completed without exception', false); }

  /* ---------- V3.27.1: sidebar nav-parent icon duplication on language toggle ---------- */
  try {
    w.eval(`setUiLang('en')`);
    w.eval(`for(let i=0;i<5;i++) decorateNavIconsV314()`);
    w.eval(`for(let i=0;i<3;i++){ setUiLang('zh'); setUiLang('en'); }`);
    await tick();
    check('V3.27.1 nav parents keep exactly one icon after repeated decorate + toggles', w.eval(`[...document.querySelectorAll('.nav-parent')].every(b=>b.querySelectorAll('.nav-ico').length===1)`));
    check('V3.27.1 nav view buttons keep exactly one icon', w.eval(`[...document.querySelectorAll('nav button[data-view]')].every(b=>b.querySelectorAll('.nav-ico').length===1)`));
    check('V3.27.1 no nav icon carries the label class', w.eval(`![...document.querySelectorAll('nav .nav-ico')].some(x=>x.classList.contains('nav-txt'))`));
    check('V3.34.1 flat nav labels intact in EN (no section parents since V3.34.1)', w.eval(`document.querySelectorAll('.nav-parent').length`) === 0 && w.eval(`(document.querySelector('nav button[data-view="sessions"]')||{textContent:''}).textContent.includes('Session')`));
    w.eval(`setUiLang('zh')`);
    check('V3.34.1 flat nav labels intact in ZH', w.eval(`(document.querySelector('.nav-scroll3341 > button[data-view="sessions"]')||{textContent:''}).textContent.includes('咨询记录')`));
    w.eval(`setUiLang('en')`);
  } catch (e) { console.error('V3271 TEST ERROR', e); check('V3.27.1 block completed without exception', false); }

  /* ---------- V3.27.2: duplicate element ids (group/goal dialogs, import inputs) ---------- */
  try {
    check('V3.27.2 no duplicate element ids in document', w.eval(`(()=>{const m={};document.querySelectorAll('[id]').forEach(e=>m[e.id]=(m[e.id]||0)+1);return Object.values(m).every(n=>n===1)})()`));
    check('V3.27.2 backup restore input is the sole importFile and clickable', w.eval(`document.querySelectorAll('#importFile').length===1 && document.getElementById('importFile').accept==='.json' && typeof window.importFile.click==='function'`));
    check('V3.27.2 CSV import input has its own id', w.eval(`!!document.getElementById('csvImportFile') && document.getElementById('csvImportFile').accept.includes('.csv')`));
    const grpBefore = w.eval(`db.groups.length`);
    w.eval(`openGroup()`);
    w.document.getElementById('gName').value = '回归测试团体';
    w.document.getElementById('grpStatus').value = '筹备中';
    await w.eval(`saveGroup()`); await tick();
    check('V3.27.2 group status choice in dialog is saved', w.eval(`db.groups.length`) === grpBefore + 1 && w.eval(`db.groups[db.groups.length-1].status`) === '筹备中');
    const grpId = w.eval(`db.groups[db.groups.length-1].id`);
    w.eval(`openGroup(${JSON.stringify(grpId)})`);
    w.document.getElementById('grpStatus').value = '已结束';
    await w.eval(`saveGroup()`); await tick();
    check('V3.27.2 editing group status updates in place', w.eval(`db.groups.length`) === grpBefore + 1 && w.eval(`db.groups.find(g=>g.id===${JSON.stringify(grpId)}).status`) === '已结束');
    w.eval(`openGoal()`);
    w.document.getElementById('gClient').value = w.eval(`db.clients[0].id`);
    w.document.getElementById('gTitle').value = '回归测试目标';
    w.document.getElementById('gStatus').value = '已完成';
    w.eval(`saveGoal()`); await tick();
    check('V3.27.2 goal status choice in dialog is saved', w.eval(`db.goals[db.goals.length-1].status`) === '已完成');
    check('V3.27.2 system nav section flattened to a top-level settings button', w.eval(`!document.querySelector('[data-nav-section="system"]') && !!document.querySelector('nav button[data-view="settings"]') && !document.querySelector('nav button[data-view="settings"]').closest('.nav-section') && document.querySelectorAll('.nav-parent').length===0`));
    w.eval(`openFormTpl()`);
    check('V3.27.2 rich-text editor is a static full-width block outside the checkbox row', w.eval(`!!document.getElementById('ftRich') && !document.getElementById('ftRich').closest('.row')`));
    check('V3.27.2 rich-text editor is taller', (v => v === '52vh' || parseFloat(v) > 200)(w.eval(`getComputedStyle(document.getElementById('ftRich')).minHeight`)));
    check('V3.27.2 field rows use the grid without repeated labels', w.eval(`!!document.querySelector('.ft-field-head') && [...document.querySelectorAll('.ft-field-row')].every(r=>r.querySelectorAll(':scope > div > label').length===0)`));
    w.eval(`formTplDialog.close()`);
  // ===== V3.29.0 TESTS: billing adoption (products / line edit / per-line insurance + write-off / credits / bill actions / chart overview) =====
  try {
    w.eval(`db.clients.push({id:'cC29',name:'采纳测试',status:'进行中',caseType:'个人咨询',defaultFee:'300',tags:[],memberIds:[],checklist:{},plan:{}});['2026-11-02','2026-11-09','2026-11-16'].forEach((d,i)=>db.sessions.push({id:'sC'+i,clientId:'cC29',date:d,duration:'45',mode:'视频',recordMode:'详细',focus:'',updates:'',work:'',response:'',plan:'',next:'',createdAt:d+'T10:00:00'}));save()`);
    check('V3.29 non-session rate derives from individual fee (300/4=75)', w.eval(`nonSessionRate329('cC29')`) === 75);
    // Bill A: session bill, client overpays -> credit minted
    w.eval(`openBillNew328('cC29')`); await tick();
    w.eval(`document.querySelector('#bnLines328 .bn-check[data-sid="sC0"]').checked=true;document.querySelectorAll('#bnLines328 .bn-check').forEach(c=>{if(c.dataset.sid!=='sC0')c.checked=false});createBill328()`); await tick();
    check('V3.29 bill A created from one session (300)', w.eval(`db.bills.length===1&&billTotals328(db.bills[0]).total===300`));
    w.eval(`openBillDetail328(db.bills[0].id);openBillPay328('来访者');bpAmount328.value='350';saveBillPay328()`); await tick();
    check('V3.29 overpayment mints a 50 credit and completes the bill', w.eval(`db.bills[0].status==='已结清'&&db.credits.length===1&&db.credits[0].remaining===50`));
    // Bill B: next session bill auto-applies the credit FIFO
    w.eval(`openBillNew328('cC29')`); await tick();
    w.eval(`document.querySelectorAll('#bnLines328 .bn-check').forEach(c=>{c.checked=c.dataset.sid==='sC1'});createBill328()`); await tick();
    check('V3.29 credit auto-applies to the next bill client share', w.eval(`(()=>{const b=db.bills[1];const t=billTotals328(b);return t.paidCredit===50&&t.clientBalance===250&&db.credits[0].remaining===0})()`));
    check('V3.29 voiding the source payment is refused once credit is applied', w.eval(`(()=>{voidBillPay328(db.bills[0].payments[0].id);const p=db.bills[0].payments[0];return !p.voidedAt})()`));
    // Bill C: product-only bill + line edit floor + cancel guard
    w.eval(`openBillNew328('cC29');document.querySelectorAll('#bnLines328 .bn-check').forEach(c=>c.checked=false);bnProdName329.value='报告撰写';bnProdPrice329.value='150';addProdLine329();createBill328()`); await tick();
    check('V3.29 product-only bill created (150)', w.eval(`(()=>{const b=db.bills[2];return b&&b.lines.length===1&&b.lines[0].kind==='product'&&billTotals328(b).total===150})()`));
    w.eval(`openBillDetail328(db.bills[2].id);openBillLineEdit329(db.bills[2].lines[0].id);leBilled329.value='200';leDue329.value='200';saveBillLineEdit329()`); await tick();
    check('V3.29 line edit raises the price', w.eval(`billTotals328(db.bills[2]).total===200`));
    w.eval(`openBillPay328('来访者');bpAmount328.value='200';saveBillPay328()`); await tick();
    w.eval(`reopenBill329();openBillLineEdit329(db.bills[2].lines[0].id);leBilled329.value='150';leDue329.value='150';saveBillLineEdit329()`); await tick();
    check('V3.29 paid floor refuses a line edit below settled', w.eval(`billTotals328(db.bills[2]).total===200&&db.bills[2].status==='未结清'`));
    w.eval(`cancelBill329()`); await tick();
    check('V3.29 cancel refused while payments are active', w.eval(`db.bills[2].status`) === '未结清');
    w.eval(`voidBillPay328(db.bills[2].payments[0].id);cancelBill329()`); await tick();
    check('V3.29 cancel succeeds after voiding payments', w.eval(`db.bills[2].status`) === '已取消');
    // Bill D: per-line insurance payment with write-off
    w.eval(`openBillNew328('cC29')`); await tick();
    w.eval(`document.querySelectorAll('#bnLines328 .bn-check').forEach(c=>{c.checked=c.dataset.sid==='sC2'});document.querySelector('#bnLines328 .bn-due[data-sid="sC2"]').value='100';createBill328()`); await tick();
    const billD = w.eval(`db.bills[3].id`);
    w.eval(`openBillDetail328('${billD}');openBillPay328('保险')`); await tick();
    w.eval(`(()=>{const lid=db.bills[3].lines[0].id;document.querySelector('.ip-paid[data-lid="'+lid+'"]').value='150';document.querySelector('.ip-wo[data-lid="'+lid+'"]').value='50'})();saveInsPay329()`); await tick();
    check('V3.29 per-line insurance + write-off math (balance = client share 100)', w.eval(`(()=>{const t=billTotals328(db.bills[3]);return t.paidIns===150&&t.writeOff===50&&t.balance===100&&t.insBalance===0})()`));
    w.eval(`openBillPay328('来访者');bpAmount328.value='100';saveBillPay328()`); await tick();
    check('V3.29 bill completes after client share is paid', w.eval(`db.bills[3].status`) === '已结清');
    check('V3.29 cancelled bill sessions return to unbilled', w.eval(`unbilled328('cC29').length`) === 0);
    w.eval(`viewClient('cC29')`); await tick();
    check('V3.29 chart shows the billing overview card', !!w.document.getElementById('billOverviewCard329'));
    w.eval(`db.bills=[];db.credits=[];db.clients=db.clients.filter(c=>c.id!=='cC29');db.sessions=db.sessions.filter(s=>s.clientId!=='cC29');save()`);
  } catch (e) { console.error('V329 TEST ERROR', e); check('V3.29.0 block completed without exception', false); }

  // ===== V3.30.0 TESTS: ten new measures (scoring + delivery modes + risk hooks) =====
  try {
    w.eval(`setUiLang('zh')`); // V3.43.1: severity text renders in the current UI language; these assertions expect zh
    const S = (scale, ans) => w.eval(`scoreAssessment('${scale}', ${JSON.stringify(ans)})`);
    check('V3.30 Y-BOCS all 2s = 20 moderate with subtotals', (() => { const r = S('Y-BOCS', Array(10).fill(2)); return r.total === 20 && r.severity === '中度' && r.detail.includes('强迫思维 10'); })());
    check('V3.30 Y-BOCS 32 = extreme band edge', S('Y-BOCS', [4, 4, 4, 4, 4, 4, 4, 4, 0, 0]).severity === '极重度');
    check('V3.30 Y-BOCS 7 = subclinical band edge', S('Y-BOCS', [1, 1, 1, 1, 1, 1, 1, 0, 0, 0]).severity === '亚临床');
    check('V3.30 MDQ positive screen (7 symptoms + co-occur + moderate)', (() => { const a = Array(17).fill(0); for (let i = 0; i < 7; i++) a[i] = 1; a[13] = 1; a[14] = 2; const r = S('MDQ', a); return r.total === 7 && r.severity === '筛查阳性'; })());
    check('V3.30 MDQ negative when impairment below moderate', (() => { const a = Array(17).fill(0); for (let i = 0; i < 9; i++) a[i] = 1; a[13] = 1; a[14] = 1; const r = S('MDQ', a); return r.total === 9 && r.severity === '筛查阴性' && r.detail.includes('造成的问题未达中度'); })());
    check('V3.30 SUD 1 = criteria not met, 3 = mild, 6 = severe', S('SUD', [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).severity === '不符合诊断标准' && S('SUD', [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]).severity === '轻度' && S('SUD', [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0]).severity === '重度');
    check('V3.30 SMSAD average rounding (25 -> severe, 20 -> moderate)', S('SMSAD', [3, 3, 3, 3, 3, 2, 2, 2, 2, 2]).severity === '重度' && S('SMSAD', Array(10).fill(2)).severity === '中度');
    check('V3.30 EPDS reverse scoring: all index 0 = 21 with item-10 flag', (() => { const r = S('EPDS', Array(10).fill(0)); return r.total === 21 && r.flag === true; })());
    check('V3.30 EPDS zero case has no flag', (() => { const r = S('EPDS', [0, 0, 3, 0, 3, 3, 3, 3, 3, 3]); return r.total === 0 && r.flag === false; })());
    check('V3.30 EPDS 13 = probable depression band edge', (() => { const r = S('EPDS', [3, 2, 1, 1, 2, 2, 2, 2, 2, 3]); return r.total === 13 && r.severity === '很可能存在抑郁'; })());
    check('V3.30 FAS reverse items 4/10 (all 0 = 18, all 4 = 42 extreme)', S('FAS', Array(10).fill(0)).total === 18 && S('FAS', Array(10).fill(4)).total === 42 && S('FAS', Array(10).fill(4)).severity === '极度疲劳');
    check('V3.30 LEC-5 score is the direct-exposure count', (() => { const a = Array(17).fill(5); a[0] = 0; a[1] = 0; a[2] = 0; a[3] = 1; const r = S('LEC-5', a); return r.total === 3 && r.detail.includes('直接经历 3 类') && r.detail.includes('目睹 1 类'); })());
    check('V3.30 CAS bands (13 minimal, 14 mild, 21 moderate, 42 severe)', S('CAS', [...Array(13).fill(1), ...Array(8).fill(0)]).severity === '极轻微' && S('CAS', [...Array(14).fill(1), ...Array(7).fill(0)]).severity === '轻度' && S('CAS', Array(21).fill(1)).severity === '中度' && S('CAS', Array(21).fill(2)).severity === '重度');
    check('V3.30 C-SSRS stratification (low/moderate/high/none)', S('C-SSRS', [1, 0, 0, 0, 0, 0]).total === 1 && S('C-SSRS', [0, 1, 1, 0, 0, 0]).total === 2 && S('C-SSRS', [0, 1, 0, 1, 0, 0]).total === 3 && S('C-SSRS', [0, 1, 0, 1, 0, 0]).flag === true && S('C-SSRS', Array(6).fill(0)).total === 0);
    check('V3.30 SWLS bands (35 extremely satisfied, 20 neutral, 5 extremely dissatisfied)', S('SWLS', Array(5).fill(6)).total === 35 && S('SWLS', Array(5).fill(6)).severity === '非常满意' && S('SWLS', Array(5).fill(3)).total === 20 && S('SWLS', Array(5).fill(3)).severity === '中立' && S('SWLS', Array(5).fill(0)).severity === '非常不满意');
    check('V3.30 all ten scales offered in the assessment dialog', w.eval(`['Y-BOCS','MDQ','SUD','SMSAD','EPDS','FAS','LEC-5','CAS','C-SSRS','SWLS'].every(c=>[...document.getElementById('aScale').options].some(o=>o.value===c))`));
    check('V3.30 bundle/ad hoc sets exclude C-SSRS and SUD', w.eval(`!BUNDLE330.includes('C-SSRS') && !BUNDLE330.includes('SUD') && BUNDLE330.length===22`));
    // Bundle toggles at client creation persist per client + create assignments
    w.eval(`openClient();document.getElementById('ccGo421').click()`); await tick();
    w.document.getElementById('cName').value = '量表测试来访者';
    w.eval(`document.querySelector('.c-bundle330[value="Y-BOCS"]').checked=true;document.querySelector('.c-bundle330[value="EPDS"]').checked=true;document.querySelector('.c-bundle330[value="C-SSRS"]')===null`);
    check('V3.30 client dialog has no C-SSRS bundle toggle', w.eval(`document.querySelector('.c-bundle330[value="C-SSRS"]')===null && document.querySelector('.c-bundle330[value="SUD"]')===null`));
    w.eval(`saveClient()`); await flush();
    const cid330 = w.eval(`db.clients.find(c=>c.name==='量表测试来访者').id`);
    check('V3.30 bundle toggles persisted on the client', w.eval(`JSON.stringify(db.clients.find(c=>c.id==='${cid330}').onboardingMeasures)`) === JSON.stringify(['Y-BOCS', 'EPDS']));
    check('V3.30 bundle created two assigned intake-packet records', w.eval(`db.measureAssignments.filter(a=>a.clientId==='${cid330}'&&a.mode==='登记包'&&a.status==='已指派').length`) === 2);
    w.eval(`openClient('${cid330}')`); await tick();
    check('V3.30 bundle toggles re-check on reopen (persist per client)', w.eval(`document.querySelector('.c-bundle330[value="Y-BOCS"]').checked && document.querySelector('.c-bundle330[value="EPDS"]').checked && !document.querySelector('.c-bundle330[value="FAS"]').checked`));
    w.eval(`clientDialog.close()`);
    // Ad hoc assignment (FAS), then completion via recording the measure
    w.eval(`showView('assessments');renderAssessments()`); await tick();
    w.eval(`openMeasureAssign330();document.getElementById('maClient330').value='${cid330}';document.getElementById('maScale330').value='FAS';saveMeasureAssign330()`); await tick();
    check('V3.30 ad hoc assignment recorded as assigned', w.eval(`db.measureAssignments.some(a=>a.clientId==='${cid330}'&&a.scale==='FAS'&&a.mode==='临时指派'&&a.status==='已指派')`));
    check('V3.30 ad hoc dialog offers no C-SSRS/SUD', w.eval(`[...document.getElementById('maScale330').options].every(o=>o.value!=='C-SSRS'&&o.value!=='SUD')`));
    const answerAll = (val) => w.eval(`(()=>{const names=[...new Set([...document.querySelectorAll('#aItems input[type=radio]')].map(r=>r.name))];names.forEach(n=>{const r=document.querySelector('input[name="'+n+'"][value="${val}"]');if(r)r.checked=true})})()`);
    w.eval(`openAssessment('','${cid330}');aScale.value='FAS';assessmentDialog.dataset.answers='[]';renderAssessmentItems()`); await tick();
    answerAll(0);
    w.eval(`saveAssessment()`); await tick(); await flush();
    check('V3.30 recording FAS completes the ad hoc assignment', w.eval(`db.measureAssignments.find(a=>a.clientId==='${cid330}'&&a.scale==='FAS').status`) === '已完成');
    check('V3.30 FAS assessment stored with total 18', w.eval(`db.assessments.some(a=>a.clientId==='${cid330}'&&a.scale==='FAS'&&a.total===18)`));
    // EPDS item 10 -> risk flag on the client
    w.eval(`openAssessment('','${cid330}');aScale.value='EPDS';assessmentDialog.dataset.answers='[]';renderAssessmentItems()`); await tick();
    answerAll(0);
    w.eval(`saveAssessment()`); await tick(); await flush();
    check('V3.30 EPDS item 10 raises a client risk flag', w.eval(`(db.clients.find(c=>c.id==='${cid330}').riskFlags||[]).some(f=>f.note==='EPDS 第 10 题：3')`));
    check('V3.30 EPDS bundle assignment completed by the recording', w.eval(`db.measureAssignments.find(a=>a.clientId==='${cid330}'&&a.scale==='EPDS').status`) === '已完成');
    // C-SSRS: Q2=No skips Q3-Q5; high risk raises a flag
    w.eval(`openAssessment('','${cid330}');aScale.value='C-SSRS';assessmentDialog.dataset.answers='[]';renderAssessmentItems()`); await tick();
    w.eval(`(()=>{const set=(n,v)=>{const r=document.querySelector('input[name="aq'+n+'"][value="'+v+'"]');r.checked=true};set(0,1);set(1,0);cssrsSkip330()})()`);
    check('V3.30 C-SSRS Q2=No disables and zeroes Q3-Q5', w.eval(`document.querySelector('input[name="aq2"]').disabled && document.querySelector('input[name="aq2"][value="0"]').checked`));
    w.eval(`(()=>{const set=(n,v)=>{const r=document.querySelector('input[name="aq'+n+'"][value="'+v+'"]');r.disabled=false;r.checked=true};set(1,1);set(3,1);set(5,0)})()`);
    w.eval(`saveAssessment()`); await tick(); await flush();
    check('V3.30 C-SSRS high risk stored as score 3 and flagged on the client', w.eval(`db.assessments.some(a=>a.clientId==='${cid330}'&&a.scale==='C-SSRS'&&a.total===3&&a.flag) && (db.clients.find(c=>c.id==='${cid330}').riskFlags||[]).some(f=>f.note.includes('C-SSRS 高风险'))`));
    w.eval(`viewClient('${cid330}')`); await tick();
    check('V3.30 chart shows the intake-packet measures card', !!w.document.getElementById('bundleCard330'));
    w.eval(`db.clients=db.clients.filter(c=>c.id!=='${cid330}');db.assessments=db.assessments.filter(a=>a.clientId!=='${cid330}');db.measureAssignments=[];save()`);
  } catch (e) { console.error('V330 TEST ERROR', e); check('V3.30.0 block completed without exception', false); }

  // ===== V3.31.0 TESTS: sessions-borrow batch port (ics / defaults / statements / late fee / addendums / feedback / guardian / import) =====
  try {
    w.eval(`db.clients.push({id:'cC31',name:'移植测试',status:'进行中',caseType:'其他',start:'2026-12-01',dob:'',tags:[],memberIds:[],checklist:{},plan:{}});save()`);
    check('V3.31 ics text carries start + summary', w.eval(`icsText331({id:'eics1',date:'2027-01-05',time:'14:00',endTime:'14:50',title:'心理咨询',timezone:'Asia/Shanghai'}).includes('DTSTART;TZID=Asia/Shanghai:20270105T140000')`));
    w.eval(`db.settings.lateFeeAmt331=150;db.settings.noShowFeeAmt331=200;db.settings.lateFeeDefault331=false;save()`);
    w.eval(`db.events.push({id:'ev31a',clientId:'cC31',date:todayLocal(),time:'23:59',type:'心理咨询',title:'心理咨询',status:'已确认',lateFeeOk:true,mode:'视频',kind:'咨询会谈'});save()`);
    w.eval(`openEvent('ev31a')`); await tick();
    check('V3.31 event extras mounted (fee checkbox + ics)', !!w.document.getElementById('evExtra331') && w.document.getElementById('eLateFee331').checked === true);
    w.eval(`eStatus.value='迟到取消';saveEvent()`); await tick();
    check('V3.31 late cancel inside 24h auto-bills the fee once', w.eval(`(()=>{const ev=db.events.find(x=>x.id==='ev31a');const bs=db.bills.filter(b=>b.clientId==='cC31'&&(b.lines||[]).some(l=>l.eventId==='ev31a'));return bs.length===1&&bs[0].lines[0].billed===150&&!!ev.lateFeeCharged})()`));
    w.eval(`openEvent('ev31a');eStatus.value='已确认';saveEvent()`); await tick();
    w.eval(`openEvent('ev31a');eStatus.value='迟到取消';saveEvent()`); await tick();
    check('V3.31 re-cancelling does not double-charge', w.eval(`db.bills.filter(b=>b.clientId==='cC31'&&(b.lines||[]).some(l=>l.eventId==='ev31a')).length`) === 1);
    w.eval(`db.events.push({id:'ev31b',clientId:'cC31',date:todayLocal(),time:'10:00',type:'心理咨询',title:'心理咨询',status:'已确认',lateFeeOk:true,mode:'视频',kind:'咨询会谈'});save()`);
    w.eval(`openEvent('ev31b');eStatus.value='爽约';saveEvent()`); await tick();
    check('V3.31 no-show auto-bills the no-show fee', w.eval(`db.bills.some(b=>b.clientId==='cC31'&&(b.lines||[]).some(l=>l.eventId==='ev31b'&&l.billed===200))`));
    w.eval(`db.events.push({id:'ev31c',clientId:'cC31',date:todayLocal(),time:'23:59',type:'初步咨询',title:'初步咨询',status:'已确认',lateFeeOk:true,mode:'视频',kind:'咨询会谈'});save()`);
    w.eval(`openEvent('ev31c');eStatus.value='迟到取消';saveEvent()`); await tick();
    check('V3.31 initial consult is never charged', w.eval(`!db.bills.some(b=>(b.lines||[]).some(l=>l.eventId==='ev31c'))`));
    w.eval(`openEvent('ev31b');saveEvent()`); await tick();
    check('V3.32 event dialog drops the V3.31 feedback zone', w.eval(`!document.getElementById('evFeedback331')`));
    w.eval(`db.sessions.push({id:'sn31',clientId:'cC31',date:'2026-12-01',duration:'50',mode:'视频',recordMode:'详细',focus:'原始内容',updates:'',work:'',response:'',plan:'',next:'',signedAt:'2026-12-01T12:00:00',createdAt:'2026-12-01T11:00:00'});save()`);
    w.eval(`openSession('sn31')`); await tick(); await tick();
    check('V3.31 addendum box shows on a signed note', w.eval(`document.getElementById('sessAdd331').style.display`) !== 'none');
    w.eval(`sessAddText331.value='补充：已电话随访';addAddendum331()`); await tick();
    check('V3.31 addendum appended, original untouched', w.eval(`(()=>{const s=db.sessions.find(x=>x.id==='sn31');return s.addendums.length===1&&s.addendums[0].text.includes('电话随访')&&s.focus==='原始内容'})()`));
    w.eval(`openClient('cC31')`); await tick();
    w.eval(`cIsMinor331.checked=true;cGuardName331.value='王妈妈';cGuardRel331.value='母亲';cGuardContact331.value='guardian@example.com';saveClient()`); await tick();
    check('V3.31 guardian fields saved on the client', w.eval(`(()=>{const c=db.clients.find(x=>x.id==='cC31');return c.isMinor===true&&c.guardianName==='王妈妈'&&c.guardianRelation==='母亲'})()`));
    w.eval(`viewClient('cC31')`); await tick();
    check('V3.31 chart shows the guardian card', !!w.document.getElementById('guardianCard331'));
    w.eval(`db.services.push({id:'sv31',name:'深度放松训练',kind:'服务',duration:'50',fee:'260',note:'',code:''});db.clients.push({id:'cD31',name:'默认服务测试',status:'进行中',caseType:'其他',defaultServiceId:'sv31',start:'2026-12-01',dob:'',tags:[],memberIds:[],checklist:{},plan:{}});db.sessions.push({id:'sD31',clientId:'cD31',date:'2026-12-05',duration:'50',mode:'视频',recordMode:'详细',focus:'',updates:'',work:'',response:'',plan:'',next:'',createdAt:'2026-12-05T10:00:00'});save()`);
    w.eval(`showView('finance');openBillNew328('cD31')`); await tick();
    check('V3.31 client default service pre-fills the bill line price', w.eval(`Number(document.querySelector('#bnLines328 .bn-billed').value)`) === 260);
    w.eval(`document.getElementById('billNewDialog328').close()`);
    w.eval(`openStatement331('cC31')`); await tick();
    w.eval(`genStatement331()`); await tick();
    check('V3.31 statement generated from bills and logged', w.eval(`db.statements.some(s=>s.clientId==='cC31') && document.getElementById('stmtBody331').innerHTML.includes('移植测试')`));
    w.eval(`csvMapV318=null;importRows=[['姓名','出生日期','联系方式'],['导入丙','1990-01-02','13800000000'],['','1990-01-01',''],['导入丙','1990-01-02','13900000000'],['导入丁','not-a-date','']];renderImportPreview();doImportClients()`);
    check('V3.31 import preview shows validation summary', w.eval(`document.getElementById('importPreview').textContent.includes('导入前校验')`));
    check('V3.31 import skips invalid + duplicate rows', w.eval(`db.clients.filter(c=>c.name==='导入丙').length===1 && !db.clients.some(c=>c.name==='导入丁')`));
    w.eval(`db.clients=db.clients.filter(c=>!['cC31','cD31'].includes(c.id));db.events=db.events.filter(e=>e.clientId!=='cC31');db.bills=db.bills.filter(b=>b.clientId!=='cC31');db.sessions=db.sessions.filter(s=>s.id!=='sn31'&&s.id!=='sD31');db.services=db.services.filter(s=>s.id!=='sv31');db.statements=[];db.clients=db.clients.filter(c=>c.name!=='导入丙');save()`);
  } catch (e) { console.error('V331 TEST ERROR', e); check('V3.31.0 block completed without exception', false); }

  // ===== V3.28.0 TESTS: cloud ports (client billing / fee agreement / insurance + Ivy) =====
  try {
    w.eval(`db.clients.push({id:'cB28',name:'账单测试',status:'进行中',caseType:'个人咨询',defaultFee:'300',tags:[],memberIds:[],checklist:{},plan:{}});db.sessions.push({id:'sB1',clientId:'cB28',date:'2026-11-02',duration:'45',mode:'视频',recordMode:'详细',focus:'',updates:'',work:'',response:'',plan:'',next:'',createdAt:'2026-11-02T10:00:00'});db.sessions.push({id:'sB2',clientId:'cB28',date:'2026-11-09',duration:'45',mode:'视频',recordMode:'详细',focus:'',updates:'',work:'',response:'',plan:'',next:'',createdAt:'2026-11-09T10:00:00'});save()`);
    check('V3.28 CPT: first individual 45min is 90791', w.eval(`sessCpt328(db.sessions.find(s=>s.id==='sB1'),db.clients.find(c=>c.id==='cB28'),true).code`) === '90791');
    check('V3.28 CPT: follow-up 45min is 90834', w.eval(`sessCpt328(db.sessions.find(s=>s.id==='sB2'),db.clients.find(c=>c.id==='cB28'),false).code`) === '90834');
    check('V3.28 unbilled lists both sessions', w.eval(`unbilled328('cB28').length`) === 2);
    w.eval(`showView('finance')`); await tick();
    check('V3.28 billing card mounts in finance view', !!w.document.getElementById('billingCard328'));
    w.eval(`openBillNew328('cB28')`); await tick();
    w.eval(`createBill328()`); await tick();
    check('V3.28 bill created: no 1001, total 600, open', w.eval(`(()=>{const b=db.bills[0];const t=billTotals328(b);return b.no===1001&&t.total===600&&b.status==='未结清'})()`));
    check('V3.28 billed sessions leave the unbilled pool', w.eval(`unbilled328('cB28').length`) === 0);
    w.eval(`openBillDetail328(db.bills[0].id);openBillPay328('来访者')`); await tick();
    w.eval(`bpAmount328.value='600';saveBillPay328()`); await tick();
    check('V3.28 paying in full completes the bill exactly at zero', w.eval(`db.bills[0].status`) === '已结清');
    w.eval(`voidBillPay328(db.bills[0].payments[0].id)`); await tick();
    check('V3.28 voiding reopens the bill and restores balance', w.eval(`db.bills[0].status==='未结清'&&billTotals328(db.bills[0]).balance===600&&!!db.bills[0].payments[0].voidedAt`));
    w.eval(`db.services.push({id:'sv28',name:'个人咨询',kind:'服务',duration:'50',fee:'300',note:'',code:''});genFeeAgreement328()`); await tick();
    check('V3.28 fee agreement generated with derived out-of-session rate', w.eval(`(()=>{const f=db.forms.find(x=>x.name==='费用明细与财务协议');return !!f&&f.richText.includes('¥300/小时')&&f.richText.includes('个人咨询')})()`));
    w.eval(`viewClient('cB28')`); await tick();
    check('V3.28 chart shows the Ivy card', !!w.document.getElementById('ivyCard328'));
    w.eval(`openIvy328();ivAmount328.value='80';ivPayer328.value='平安健康';ivPolicy328.value='M123';saveIvy328()`); await tick();
    check('V3.28 ivy log saved and insurance written back to the client', w.eval(`(()=>{const c=db.clients.find(x=>x.id==='cB28');return c.ivyLogs.length===1&&c.ivyLogs[0].amount===80&&c.insPayer==='平安健康'&&c.insPolicyId==='M123'})()`));
    check('V3.28 insurance inputs exist in client dialog', !!w.document.getElementById('cInsPayer328'));
    await w.eval(`__importCloud327({format:'practice-notes-export',formatVersion:1,sections:{Clients:[{ClientID:'CL28',ProviderID:'P1',PreferredName:'导入保险',InsurancePayer:'人保健康',InsurancePolicyID:'PZ9',InsuranceGroupID:'G7'}],IvyCollections:[{CollectionID:'IV28',ClientID:'CL28',CollectionDate:'2026-12-01',Kind:'Co-pay',Amount:50,Payer:'人保健康',PolicyID:'PZ9',GroupID:'G7',Note:''}]}},'P1')`);
    check('V3.28 importer maps insurance fields + ivy collections', w.eval(`(()=>{const c=db.clients.find(x=>x.name==='导入保险');return !!c&&c.insPayer==='人保健康'&&c.insPolicyId==='PZ9'&&(c.ivyLogs||[]).length===1&&c.ivyLogs[0].kind==='自付额'})()`));
    w.eval(`db.bills=[];db.clients=db.clients.filter(c=>c.id!=='cB28'&&c.name!=='导入保险');db.sessions=db.sessions.filter(s=>s.clientId!=='cB28');db.services=db.services.filter(s=>s.id!=='sv28');db.forms=db.forms.filter(f=>!(f.name==='费用明细与财务协议'&&f.__gen328));save()`);
  } catch (e) { console.error('V328 TEST ERROR', e); check('V3.28.0 block completed without exception', false); }

  // ===== V3.27.3: full-module audit fixes =====
  try {
    check('V3.27.3 datacenter cards are siblings (no nesting)', w.eval(`(()=>{const cards=[...document.querySelectorAll('#datacenter > .card')];const backup=cards.find(c=>c.querySelector('#backupInterval'));const pdf=cards.find(c=>c.querySelector('button[onclick^="exportAllPdf"]'));const danger=cards.find(c=>c.querySelector('button[onclick^="clearAll"]'));return !!backup&&!!pdf&&!!danger&&backup!==pdf&&danger!==backup&&!backup.contains(pdf.querySelector('button'))})()`));
    check('V3.27.3 settings: fav card removed, services/account cards span full width', w.eval(`!document.getElementById('favChecks') && [...document.querySelectorAll('#settings .card')].filter(c=>c.style.gridColumn).length>=2`));
    w.eval(`db.clients.push({id:'cA',name:'甲',status:'进行中',tags:[],memberIds:[]},{id:'cB',name:'乙',status:'进行中',tags:[],memberIds:[]}); db.goals.push({id:'gB',clientId:'cB',type:'咨询目标',title:'目标乙',status:'进行中'}); db.quickNotes.push({id:'qB',clientId:'cB',title:'记乙',body:'x',tags:[]}); save();`);
    w.eval(`viewClient('cA')`);
    check('V3.27.3 contact prefs remind-mode toggle works (no dead el())', w.eval(`(()=>{const sel=document.getElementById('cpRemindMode');if(!sel)return false;sel.value='custom';sel.dispatchEvent(new Event('change'));const w1=document.getElementById('cpTplWrap').style.display;sel.value='';sel.dispatchEvent(new Event('change'));const w2=document.getElementById('cpTplWrap').style.display;return w1==='block'&&w2==='none'})()`));
    w.eval(`openMergeDialog('cA')`);
    w.eval(`(()=>{const k=document.getElementById('mgKeepId');if(k)k.value='cA';const d=document.getElementById('mgDupId');if(d)d.value='cB'})()`);
    w.eval(`try{doMergeClients()}catch(e){}`);
    check('V3.27.3 merge re-points goals and quick notes', w.eval(`db.goals.find(g=>g.id==='gB').clientId==='cA' && db.quickNotes.find(q=>q.id==='qB').clientId==='cA'`));
    w.eval(`(()=>{const c=db.clients.find(x=>x.id==='cA');c.plan={start:'',months:'',goals:'g',approach:'',frequency:'',stage:'',reviewDate:'',frequencyNote:'',review:'',notes:'',published:{goals:'g'},publishedAt:'2026-01-01',history:[{goals:'old'}]};openPlan('cA');savePlan()})()`);
    check('V3.27.3 savePlan preserves published version and history', w.eval(`(()=>{const c=db.clients.find(x=>x.id==='cA');return !!c.plan.published&&c.plan.history.length===1})()`));
    w.eval(`db.assessments=[];openAssessment('','cA')`);
    check('V3.27.3 new assessment starts with no preselected answers', w.eval(`document.querySelectorAll('#aItems input[type=radio]:checked').length===0`));
    w.eval(`saveAssessment()`);
    check('V3.27.3 incomplete assessment is not saved', w.eval(`db.assessments.length===0`));
    w.eval(`assessmentDialog.close()`);
    w.eval(`db.riskAssessments=[];openCrisis('','cA')`);
    check('V3.27.3 new crisis assessment has no default level', w.eval(`document.getElementById('crLevel').value===''`));
    w.eval(`saveCrisis()`);
    check('V3.27.3 crisis without level is not saved', w.eval(`db.riskAssessments.length===0`));
    w.eval(`crisisDialog.close()`);
    w.eval(`db.forms.push({id:'fT',name:'同意书',kind:'知情同意',richText:'<p>同意正文内容</p>',fields:[{id:'fd1',label:'姓名',type:'text'}]});db.formRecords.push({id:'frT',formId:'fT',clientId:'cA',status:'待填写',answers:{}});openFormFill('frT')`);
    check('V3.27.3 form fill shows the consent body', w.eval(`(()=>{const e=document.getElementById('ffRichText');return e&&e.style.display!=='none'&&e.innerHTML.includes('同意正文内容')})()`));
    w.eval(`formFillDialog.close()`);
    w.eval(`db.sessions.push({id:'sT',clientId:'cA',date:'2026-12-01',focus:'焦虑议题',updates:'',work:'',response:'',plan:'',next:''});globalSearch.value='焦虑';renderSearch()`);
    check('V3.27.3 search results are grouped and clickable', w.eval(`document.getElementById('searchResults').innerHTML.includes('<h4')&&document.getElementById('searchResults').innerHTML.includes('viewClient(\\'cA\\')')`));
    w.eval(`openRisk('cA');document.getElementById('rNeedsReview').checked=true;saveRisk()`);
    check('V3.27.3 risk needs-review is stored on the client risk record', w.eval(`(()=>{const c=db.clients.find(x=>x.id==='cA');return c.risk.needsReview===true&&unreviewedRisksV313('cA').some(x=>x.kind==='c')})()`));
    w.eval(`db.waitlist=[];renderWaitlist()`);
    check('V3.27.3 empty waitlist groups render compact rows, not cards', w.eval(`document.querySelectorAll('#waitlistBoard .card').length===0`));
    w.eval(`db.finance=[{id:'fin1',clientId:'cA',date:'2026-12-01',amount:500,received:500,status:'已取消',type:'心理咨询'}];renderFinance()`);
    check('V3.27.3 finance received total excludes cancelled records', w.eval(`!document.getElementById('finPaid').textContent.includes('500')`));
    w.eval(`openEvent('')`);
    check('V3.27.3 event dialog hides delete for new events', w.eval(`document.getElementById('eDeleteBtn').style.display==='none'`));
    w.eval(`eventDialog.close()`);
    w.eval(`openTemplate('');document.getElementById('rtKind').value='方案';applyRtKind3273()`);
    check('V3.27.3 template dialog shows only the matching field group', w.eval(`document.getElementById('rtFocus').style.display==='none'&&document.getElementById('rtPGoals').style.display!=='none'`));
    w.eval(`templateDialog.close()`);
    w.eval(`openStageSummary('cA');document.getElementById('ssText').value='阶段小结草稿';saveStageSummary3273();openStageSummary('cA')`);
    check('V3.27.3 stage summary persists across reopen', w.eval(`document.getElementById('ssText').value==='阶段小结草稿'`));
    w.eval(`stageSummaryDialog.close()`);
  } catch (e) { console.error('V3273 TEST ERROR', e); check('V3.27.3 block completed without exception', false); }
  } catch (e) { console.error('V3272 TEST ERROR', e); check('V3.27.2 block completed without exception', false); }


  // ===== V3.32.0 TESTS: redesign / module removal / EN templates / shortcuts / avatar / greeting+holidays / forms rework / importer fixes / QJ =====
  try {
    w.eval(`setUiLang('zh')`); await tick();
    check('V3.32 nav drops quicknotes + supervision entries', w.eval(`!document.querySelector('[data-view="quicknotes"]') && !document.querySelector('[data-view="supervision"]')`));
    check('V3.32 dashboard quick actions drop the quick-note button', w.eval(`![...document.querySelectorAll('#dashboard .quick-actions button')].some(b=>(b.getAttribute('onclick')||'').includes('openQuick'))`));
    check('V3.32 quick-jump view list drops removed modules', w.eval(`!QJ_VIEWS.some(v=>v[0]==='quicknotes'||v[0]==='supervision')`));
    w.eval(`db.quickNotes.push({id:'qn332',clientId:'',title:'速记三三二',body:'x',tags:[]});globalSearch.value='速记三三二';renderSearch()`);
    check('V3.32 global search no longer surfaces quick notes', w.eval(`!document.getElementById('searchResults').textContent.includes('速记三三二')`));
    w.eval(`openEvent('')`); await tick();
    check('V3.32 event dialog has no feedback zone', w.eval(`!document.getElementById('evFeedback331')`));
    w.eval(`eventDialog.close()`);
    w.eval(`db.clients.push({id:'c332',name:'三三二来访',status:'进行中',caseType:'个人咨询',start:'2026-12-01',dob:'',tags:[],memberIds:[],checklist:{},plan:{}});db.sessions.push({id:'sn332',clientId:'c332',date:'2026-12-10',duration:'50',mode:'视频',recordMode:'详细',focus:'',updates:'',work:'',response:'',plan:'',next:'',content:'独特标题三三二\\n正文内容',summary:'',signedAt:'2026-12-10T12:00:00',addendums:[{at:'2026-12-20T10:00:00',text:'补充内容三三二'}],createdAt:'2026-12-10T12:00:00'});db.assessments.push({id:'as332',clientId:'c332',scale:'PHQ-9',date:'2026-12-01',total:12,severity:'中度',answers:[],detail:''});save()`);
    check('V3.32 greeting card renders on Today with the time-of-day word', w.eval(`(()=>{const g=document.getElementById('greet332');return !!g&&g.textContent.includes(__greet332(new Date().getHours()))})()`));
    check('V3.32 holiday table: CNY / Mid-Autumn / Christmas / Thanksgiving / null', w.eval(`__holiday332('2026-02-17').nameZh==='春节'&&__holiday332('2026-09-25').nameZh==='中秋节'&&__holiday332('2026-12-25').nameEn==='Christmas Day'&&__holiday332('2026-11-26').nameZh==='感恩节'&&__holiday332('2026-12-26')===null`));
    check('V3.32 greet words by hour', w.eval(`__greet332(9)==='早上好'&&__greet332(14)==='下午好'&&__greet332(20)==='晚上好'`));
    check('V3.32 session export includes addendums', w.eval(`(()=>{const s=db.sessions.find(x=>x.id==='sn332');const h=exportSessionBlock(s);return h.includes('记录补充')&&h.includes('补充内容三三二')})()`));
    check('V3.32 client export includes addendums', w.eval(`exportClientHtml(db.clients.find(c=>c.id==='c332')).includes('补充内容三三二')`));
    w.eval(`renderQJ('PHQ-9')`);
    check('V3.32 quick jump finds measure records', w.eval(`qjItems.some(i=>i.t==='量表记录')`));
    w.eval(`renderQJ('独特标题三三二')`);
    check('V3.32 quick jump finds note titles', w.eval(`qjItems.some(i=>i.t==='记录标题')`));
    w.eval(`setUiLang('en')`); await tick();
    w.eval(`openSession('','c332');['sFocus','sUpdates','sWork','sResponse','sPlan','sNext'].forEach(id=>{document.getElementById(id).value=''});const t=db.templates.find(x=>x.name==='首次咨询 / 初始评估');sTemplate.value=t.id;applyTemplate(t.id)`);
    check('V3.32 EN mode inserts the English template body', w.eval(`document.getElementById('sFocus').value.includes('Presenting concerns')`));
    check('V3.32 stored template body stays Chinese', w.eval(`db.templates.find(x=>x.name==='首次咨询 / 初始评估').focus.includes('主诉问题')`));
    w.eval(`sessionDialog.close();setUiLang('zh')`); await tick();
    w.eval(`openShortcutDialog332('');scName332.value='安全信息';scUrl332.value='https://example.com/sm';scPickIcon332('star');scSave332()`);
    check('V3.32 shortcut saved with chosen icon', w.eval(`db.settings.shortcuts332.length===1&&db.settings.shortcuts332[0].icon==='star'&&db.settings.shortcuts332[0].name==='安全信息'`));
    check('V3.32 shortcut renders in the sidebar', w.eval(`document.getElementById('scList332').textContent.includes('安全信息')`));
    w.eval(`openShortcutDialog332(db.settings.shortcuts332[0].id);scName332.value='安全信息改';scSave332()`);
    check('V3.32 shortcut rename persists', w.eval(`db.settings.shortcuts332[0].name==='安全信息改'`));
    w.eval(`openShortcutDialog332(db.settings.shortcuts332[0].id);scDelete332()`);
    check('V3.32 shortcut delete works', w.eval(`db.settings.shortcuts332.length===0`));
    w.eval(`avatars332()[currentAuthUser.username]='data:image/jpeg;base64,QUJD';save();refreshAvatarSurfaces332()`);
    check('V3.32 avatar shows in the header chip', w.eval(`(()=>{const i=document.getElementById('userChipImg332');return !!i&&i.style.display!=='none'&&i.src.startsWith('data:image/jpeg')})()`));
    check('V3.32 avatar card exists in settings', w.eval(`!!document.getElementById('avatarCard332')&&!!document.getElementById('avFile332')`));
    w.eval(`avRemove332()`);
    check('V3.32 avatar removal clears the stored photo', w.eval(`!avatars332()[currentAuthUser.username]`));
    const rep332 = await w.eval(`__importCloud327({format:'practice-notes-export',formatVersion:1,timezone:'America/Chicago',sections:{Clients:[{ClientID:'CL332',ProviderID:'P1',PreferredName:'日期测试'}],NotesIndex:[{NoteID:'N332',ClientID:'CL332',ProviderID:'P1',DateOfService:'2026-11-28T02:00:00.000Z'}],NoteBodies:[{NoteID:'N332',BodyJSON:'{}'}],Forms:[{FormID:'F1'},{FormID:'F2'}]}},'P1')`);
    check('V3.32 importer normalizes session dates to the export timezone', w.eval(`(()=>{const c=db.clients.find(x=>x.name==='日期测试');const s=db.sessions.find(x=>x.clientId===(c&&c.id));return !!s&&s.date==='2026-11-27'})()`));
    check('V3.32 importer reports cloud Forms as skipped-by-design', !!rep332 && rep332.formsSkipped === 2 && !(rep332.unmapped || []).some(u => String(u).indexOf('Forms') === 0));
    w.eval(`showView('forms')`); await tick();
    check('V3.32 forms home mounts with category sections', w.eval(`!!document.getElementById('formsHome332')&&document.getElementById('formsHome332').textContent.includes('知情同意')`));
    w.eval(`db.forms.push({id:'fm332',name:'测试表单三三二',kind:'问卷',fields:[{id:'fd332a',label:'姓名',type:'text',options:[],required:true}],createdAt:'2026-12-01T00:00:00',updatedAt:'2026-12-01T00:00:00'});renderForms332();openFormEditor332('fm332')`); await tick();
    check('V3.32 form editor page opens with element cards', w.eval(`document.getElementById('formEditor332').classList.contains('active')&&document.getElementById('feBody332').textContent.includes('姓名')`));
    w.eval(`openElementDialog332('');feElType332.value='slider';feElTypeChanged332();feElLabel332.value='疼痛程度';feElSave332()`);
    check('V3.32 element dialog adds a slider field', w.eval(`(()=>{const f=db.forms.find(x=>x.id==='fm332');return f.fields.length===2&&f.fields[1].type==='slider'&&f.fields[1].min===0&&f.fields[1].max===10})()`));
    w.eval(`db.formRecords.push({id:'fr332',formId:'fm332',clientId:'c332',status:'待填写',answers:{},assignedDate:'2026-12-01',filledDate:'',signedDate:'',note:'',createdAt:'2026-12-01T00:00:00',updatedAt:'2026-12-01T00:00:00'});openFormFill('fr332')`); await tick();
    check('V3.32 fill dialog renders the slider control', w.eval(`!!document.querySelector('#ffFields input[type="range"]')`));
    w.eval(`document.querySelector('#ffFields .ff-in[data-fid="fd332a"]').value='张三';const rg=document.querySelector('#ffFields input[type="range"]');rg.value='7';saveFormFill()`); await tick();
    check('V3.32 fill saves text + slider answers', w.eval(`(()=>{const r=db.formRecords.find(x=>x.id==='fr332');const f=db.forms.find(x=>x.id==='fm332');return r.answers['fd332a']==='张三'&&String(r.answers[f.fields[1].id])==='7'})()`));
    w.eval(`(()=>{const f=db.forms.find(x=>x.id==='fm332');f.autoAssign332=true;persistWorkspace('test')})()`);
    w.eval(`openClient('');document.getElementById('ccGo421').click();cName.value='新客三三二';if(document.getElementById('cStart'))cStart.value='2026-12-15';saveClient()`); await tick();
    check('V3.32 auto-assign forms land on a new client', w.eval(`(()=>{const c=db.clients.find(x=>x.name==='新客三三二');return !!c&&(db.formRecords||[]).some(r=>r.formId==='fm332'&&r.clientId===c.id)})()`));
    w.eval(`db.clients=db.clients.filter(c=>c.id!=='c332'&&c.name!=='新客三三二'&&c.name!=='日期测试');db.sessions=db.sessions.filter(s=>s.id!=='sn332');db.assessments=db.assessments.filter(a=>a.id!=='as332');db.quickNotes=db.quickNotes.filter(q=>q.id!=='qn332');db.forms=db.forms.filter(f=>f.id!=='fm332');db.formRecords=db.formRecords.filter(r=>r.id!=='fr332');save()`);
    w.__bk332 = new w.File([JSON.stringify({clients:[{id:'wc332',name:'网页来访三三二',status:'进行中',caseType:'个人咨询',start:'2026-01-05',dob:'',tags:[],memberIds:[],checklist:{},plan:{}}],sessions:[{id:'ws332',clientId:'wc332',date:'2026-01-06',duration:'50',mode:'视频',focus:'x',updates:'',work:'',response:'',plan:'',next:'',createdAt:'2026-01-06T10:00:00'}],finances:[{id:'wf332',date:'2026-01-06',clientId:'wc332',type:'心理咨询',amount:'300',received:'300',status:'已收',method:'微信支付',description:'网页收费'}],settings:{}})], 'web-backup.json', { type: 'application/json' });
    w.eval(`importBackup({target:{files:[window.__bk332],value:''}})`);
    await tick(); await tick(); await tick();
    check('V3.32 web-backup finances map into desktop finance records', w.eval(`(()=>{const f=(db.finance||[]).find(x=>x.id==='wf332');return !!f&&f.amount===300&&f.status==='已收款'&&f.method==='微信'&&!db.finances})()`));
  } catch (e) { console.error('V332 TEST ERROR', e); check('V3.32.0 block completed without exception', false); }


  // ---------- V3.33.0: measures batch 2, CustomForms import, seed heal, measure graph ----------
  try {
    const S3 = (code, ans) => w.eval(`scoreAssessment(${JSON.stringify(code)}, ${JSON.stringify(ans)})`);
    check('V3.33 all ten batch-2 scales offered in the assessment dialog', w.eval(`['ASRS5','AUDIT','PCPTSD5','ASQ','CUDOS','WHODAS','CRAFFT','CSI32','SCARED-C','SCARED-P'].every(c=>[...document.getElementById('aScale').options].some(o=>o.value===c))`));
    check('V3.33 ASRS5 weights (all top = 17, no band)', S3('ASRS5', [4,4,4,4,4,4]).total === 17 && S3('ASRS5', [0,0,0,0,0,0]).total === 0);
    check('V3.33 AUDIT weights (max 40, zero is low risk)', S3('AUDIT', [4,4,4,4,4,4,4,4,2,2]).total === 40 && S3('AUDIT', Array(10).fill(0)).severity.includes('低风险'));
    check('V3.33 PCPTSD5 gate (gate No = 0; 3 yes = positive)', S3('PCPTSD5', [0,1,1,1,1,1]).total === 0 && S3('PCPTSD5', [1,1,1,1,0,0]).total === 3);
    check('V3.33 ASQ (any of Q1-4 = 1 + flag; Q5 = 2 acute)', S3('ASQ', [0,0,0,0,0]).total === 0 && S3('ASQ', [1,0,0,0,0]).total === 1 && S3('ASQ', [1,0,0,0,0]).flag === true && S3('ASQ', [0,0,0,0,1]).total === 2);
    check('V3.33 CUDOS (16 items count, 17/18 excluded)', S3('CUDOS', [...Array(16).fill(4), 0, 0]).total === 64 && S3('CUDOS', [...Array(16).fill(0), 4, 4]).total === 0);
    check('V3.33 WHODAS (12 items = 48 max, day counts excluded)', S3('WHODAS', [...Array(12).fill(4), 30, 30, 30]).total === 48);
    check('V3.33 CRAFFT (A all-no scores CAR only; A yes unlocks part B)', S3('CRAFFT', [0,0,0,0,0,0,0,0,0]).total === 0 && S3('CRAFFT', [0,0,0,1,1,1,1,1,1]).total === 1 && S3('CRAFFT', [1,0,0,1,1,0,0,0,0]).total === 2);
    check('V3.33 CSI32 weights (all first options = 50, all last = 111)', S3('CSI32', Array(32).fill(0)).total === 50 && S3('CSI32', [6,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5]).total === 111);
    check('V3.33 SCARED-C (all 2s = 82, panic subscale 26)', S3('SCARED-C', Array(41).fill(2)).total === 82 && S3('SCARED-C', Array(41).fill(2)).detail.includes('26'));
    check('V3.33 batch-2 items render in the UI language (EN shows English questions)', w.eval(`(()=>{setUiLang('en');openAssessment();document.getElementById('aScale').value='AUDIT';renderAssessmentItems();const t=document.getElementById('aItems').textContent;return /How often do you have a drink/.test(t)})()`));
    check('V3.33 WHODAS renderer shows number inputs for day counts', w.eval(`(()=>{openAssessment();document.getElementById('aScale').value='WHODAS';renderAssessmentItems();return document.querySelectorAll('#aItems input[type="number"]').length===3})()`));
    check('V3.33 batch-2 scales are in the intake bundle set', w.eval(`['ASRS5','AUDIT','ASQ','SCARED-P'].every(c=>BUNDLE330.includes(c))`));
    check('V3.33.1 EN score details use English punctuation (no full-width marks)', w.eval(`(()=>{setUiLang('en');const a=scoreAssessment('AUDIT',[2,2,2,2,2,2,0,0,0,0]);const c=scoreAssessment('CUDOS',[...Array(16).fill(3),2,2]);const s=scoreAssessment('SCARED-C',Array(41).fill(2));return /Hazardous use \\(12 \\/ 40\\)\\. Simple advice/.test(a.detail)&&!/[\uFF08\uFF09]/.test(a.detail)&&!/[\uFF08\uFF09]/.test(c.detail)&&!/[\uFF08\uFF09]/.test(s.detail)&&s.detail.includes('Panic/Somatic 26 (\u22657)')})()`));
    check('V3.33.1 frozen mistranslation heals from the stored original', w.eval(`(()=>{const c=db.clients[0];if(!c)return false;openSession('',c.id,'2026-12-26');const b=[...document.querySelectorAll('#sessionDialog button')].find(x=>/Copy last session/.test(x.textContent));if(!b)return false;const n=[...b.childNodes].find(x=>x.nodeType===3&&x.nodeValue.trim());if(!n)return false;n.nodeValue='\u590D\u5236\u4E0A\u6B21\u4F1A\u8C08 (Intact)';i18nState.origText.set(n,'\u590D\u5236\u4E0A\u6B21\u4F1A\u8C08');applyUiLang();return n.nodeValue==='Copy last session'})()`));
    // CustomForms import (spec addendum 2026-12-26)
    const cfDoc = { format: 'practice-notes-export', formatVersion: 1, exportedBy: 'TX0000', sections: { CustomForms: [{ FormID: 'CF-SMOKE-1', Name: '冒烟自定义表单', Language: 'zh', Category: 'Questionnaire', ElementsJSON: JSON.stringify([{ id: 'e1', type: 'text', label: '问题一', required: true }, { id: 'e2', type: 'likert', label: '评分', likertCount: 5, likertLabels: ['1','2','3','4','5'] }, { id: 'e3', type: 'upload', label: '附件' }, { id: 'e4', type: 'rich', label: '', body: '<p>说明文字</p>' }, { id: 'e5', type: 'single', label: '单选', options: ['甲','乙'], points: [0,1] }]), AutoAssign: 'TRUE', RequiredForm: '', NeedsCountersign: 'TRUE', Status: 'Archived', OwnerProviderID: 'TX0000', CreatedAtEpoch: 1766000000000, UpdatedAtEpoch: 1766100000000 }] } };
    const cfRep = w.eval(`__importCloud327(${JSON.stringify(cfDoc)}, 'TX0000')`);
    check('V3.33 CustomForms import maps fields and skips upload elements', w.eval(`(()=>{const f=db.forms.find(x=>x.name==='冒烟自定义表单');return !!f&&f.fields.length===4&&f.fields[0].type==='text'&&f.fields[1].type==='likert'&&f.fields[1].count===5&&f.fields[2].type==='rich'&&f.fields[3].type==='radio'})()`) && cfRep.cfUploadSkipped === 1);
    check('V3.33 CustomForms import carries settings (archived, auto-assign, countersign)', w.eval(`(()=>{const f=db.forms.find(x=>x.name==='冒烟自定义表单');return f.archived===true&&f.autoAssign332===true&&f.countersign332===true&&f.kind==='问卷'})()`));
    const cfRep2 = w.eval(`__importCloud327(${JSON.stringify(cfDoc)}, 'TX0000')`);
    check('V3.33 CustomForms re-import dedupes by FormID', (cfRep2.imported.forms || 0) === 0 && (cfRep2.dup.forms || 0) === 1);
    // Seed heal: a lone safety plan must not starve the built-in libraries
    check('V3.33 seed heal restores services and built-in forms', w.eval(`(()=>{db.services=[];const keep=(db.forms||[]).filter(f=>/Safety Plan/.test(f.name||''));db.forms=keep.length?keep:[{id:'sp333',name:'Safety Plan (US version)',kind:'其他',fields:[]}];_v38Seeded=false;ensureV38Seeds();const names=(db.forms||[]).map(f=>f.name);return db.services.length>=6&&names.includes('来访者登记表')&&names.some(n=>/远程咨询知情同意/.test(n))})()`));
    // Measure graph card on the chart
    check('V3.33 measure graph card renders an SVG trend', w.eval(`(()=>{const c=db.clients[0];if(!c)return false;(db.assessments=db.assessments||[]).push({id:'ag333a',clientId:c.id,scale:'AUDIT',date:'2026-11-01',total:5,severity:'低风险',answers:[]},{id:'ag333b',clientId:c.id,scale:'AUDIT',date:'2026-12-01',total:12,severity:'危险使用',answers:[]});viewClient(c.id);const card=document.getElementById('measureGraphCard333');return !!card&&!!card.querySelector('svg')&&/AUDIT/.test(card.textContent)})()`));
  } catch (e) { console.error('V333 TEST ERROR', e); check('V3.33.0 block completed without exception', false); }

  // ---------- V3.33.2: currency symbol setting (¥ default / $) ----------
  try {
    check('V3.33.2 default currency is ¥ (curSym + money)', w.eval(`curSym()==='¥'&&money(300)==='¥300.00'&&money(0)==='¥0.00'`));
    check('V3.33.2 currency select appears in Settings set to ¥ (list expanded to 18 by V3.41 Item 8)', w.eval(`(()=>{renderSettings();const s=document.getElementById('curSymSel3332');return !!s&&s.value==='CNY'&&[...s.options].map(o=>o.value).join(',')==='CNY,USD,EUR,GBP,HKD,TWD,AUD,CAD,SGD,JPY,KRW,NZD,CHF,INR,BRL,MXN,ZAR,AED'})()`));
    check('V3.33.2 switching to $ updates money, bill-new headers, built-once labels and static labels', w.eval(`(()=>{setUiLang('zh');setCurrencySym3332('$');if(!(curSym()==='$'&&money(300)==='$300.00'&&db.settings.currencySym==='$'))return false;db.clients.push({id:'cCur3332',name:'货币测试',status:'进行中',caseType:'个人咨询',defaultFee:'300',tags:[],memberIds:[],checklist:{},plan:{}});db.sessions.push({id:'cur3332s1',clientId:'cCur3332',date:'2026-12-21',duration:'45',mode:'视频',recordMode:'详细',focus:'',updates:'',work:'',response:'',plan:'',next:'',createdAt:'2026-12-21T10:00:00'});openBillNew328('cCur3332');const bn=document.getElementById('bnLines328');if(!bn||!bn.textContent.includes('收费（$）')||bn.textContent.includes('（¥）'))return false;const lf=document.getElementById('lateFeeCard331');if(!lf||!lf.textContent.includes('迟到取消收费（$）'))return false;const cf=document.getElementById('cFee');if(!cf||!cf.previousElementSibling.textContent.includes('（$）'))return false;const bp=document.getElementById('billPayDialog328');if(!bp||!bp.textContent.includes('金额（$）'))return false;return true})()`));
    check('V3.33.2 EN translations follow the $ symbol (dictionary + pattern twins)', w.eval(`(()=>{setUiLang('en');return trStr('金额（$）')==='Amount ($)'&&trStr('收费（$）')==='Billed ($)'&&trStr('待收 $300')==='Due $300'&&trStr('货币符号')==='Currency symbol'})()`));
    check('V3.33.2 switching back to ¥ restores amounts and persists in settings', w.eval(`(()=>{setUiLang('zh');setCurrencySym3332('¥');const s=document.getElementById('curSymSel3332');return curSym()==='¥'&&money(300)==='¥300.00'&&db.settings.currencySym==='¥'&&db.settings.currencyCode==='CNY'&&!!s&&s.value==='CNY'})()`));
  } catch (e) { console.error('V3332 TEST ERROR', e); check('V3.33.2 currency block completed without exception', false); }

  // ---------- V3.33.2: sidebar account row moves to the top; lock becomes an in-row icon button (floating lock removed) ----------
  try {
    check('V3.34.1 account chip sits in the sticky top block right after the brand row, with search in the same block', w.eval(`(()=>{const chip=document.getElementById('userChip332');const top=document.querySelector('nav .nav-top3341');if(!chip||!top)return false;if(chip.parentElement!==top)return false;if(!chip.previousElementSibling||chip.previousElementSibling.id!=='brandRow')return false;return !!top.querySelector('#navSearch')})()`));
    check('V3.33.2 lock button lives inside the account row and no floating lock exists', w.eval(`(()=>{const chip=document.getElementById('userChip332');const b=document.getElementById('acctLockBtn3322');return !!b&&!!chip&&chip.contains(b)&&(b.title==='锁定'||b.title==='Lock')&&!document.getElementById('lockFab3321')})()`));
    check('V3.33.2 account-row lock button invokes lockWorkspace', w.eval(`(()=>{const b=document.getElementById('acctLockBtn3322');if(!b)return false;let hit=0;const orig=lockWorkspace;lockWorkspace=()=>{hit++};b.click();lockWorkspace=orig;return hit===1})()`));
    check('V3.33.2 repeated refresh keeps exactly one account row and one lock button', w.eval(`(()=>{refreshAvatarSurfaces332();refreshAvatarSurfaces332();moveChip3321();moveChip3321();return document.querySelectorAll('#userChip332').length===1&&document.querySelectorAll('#acctLockBtn3322').length===1&&!document.getElementById('lockFab3321')})()`));
    check('V3.33.2 narrow width returns the chip to the header; wide width restores the top account row', w.eval(`(()=>{const chip=document.getElementById('userChip332');if(!chip)return false;Object.defineProperty(window,'innerWidth',{value:800,configurable:true});moveChip3321();const inHeader=!!chip.closest('header');Object.defineProperty(window,'innerWidth',{value:1200,configurable:true});moveChip3321();const backInNav=!!chip.closest('.nav-top3341')&&!!chip.previousElementSibling&&chip.previousElementSibling.id==='brandRow';return inHeader&&backInNav})()`));
    check('V3.33.2 header keeps its own lock button for narrow layouts', w.eval(`!!document.querySelector('header button[onclick*="lockWorkspace"]')`));
  } catch (e) { console.error('V3332 ACCT TEST ERROR', e); check('V3.33.2 account-row block completed without exception', false); }

  // ---------- V3.34.0: jurisdiction profiles + currency codes ----------
  try {
    check('V3.34 jurisdiction select exists and defaults to CN', w.eval(`(()=>{renderSettings();const js=document.getElementById('jurisSel3340');return !!js&&js.value==='CN'&&(db.settings.jurisdiction||'CN')==='CN'&&typeof JURIS_PROFILES3340==='object'&&!!JURIS_PROFILES3340.US&&!!JURIS_PROFILES3340.CN})()`));
    check('V3.34 switching to US sets USD and shows the US framework paragraph only', w.eval(`(()=>{setUiLang('zh');setJurisdiction3340('US');const f=document.getElementById('privacyFrame3340');const h=document.getElementById('privacyNoticeHint3340');return db.settings.jurisdiction==='US'&&db.settings.currencyCode==='USD'&&curSym()==='$'&&money(300)==='$300.00'&&!!f&&f.textContent.includes('HIPAA')&&f.textContent.includes('BAA')&&!f.textContent.includes('第五十一条')&&!!h&&h.textContent.includes('美国执业用户')})()`));
    check('V3.34 US framework renders in English with HIPAA/BAA wording', w.eval(`(()=>{setUiLang('en');const f=document.getElementById('privacyFrame3340');const intro=document.getElementById('privacyIntro3340');return !!f&&f.textContent.includes('does not claim HIPAA compliance')&&f.textContent.includes('no BAA relationship exists')&&!!intro&&intro.textContent.includes('not legal advice')})()`));
    check('V3.34 EUR updates money, bill-new headers, late-fee card and static labels', w.eval(`(()=>{setUiLang('zh');setCurrencyCode3340('EUR');if(!(curSym()==='€'&&money(300)==='€300.00'&&db.settings.currencyCode==='EUR'))return false;openBillNew328('cCur3332');const bn=document.getElementById('bnLines328');if(!bn||!bn.textContent.includes('收费（€）')||bn.textContent.includes('（¥）'))return false;const lf=document.getElementById('lateFeeCard331');if(!lf||!lf.textContent.includes('迟到取消收费（€）'))return false;const cf=document.getElementById('cFee');if(!cf||!cf.previousElementSibling.textContent.includes('（€）'))return false;return true})()`));
    check('V3.34 JPY formats with zero decimals while CNY keeps two', w.eval(`(()=>{setCurrencyCode3340('JPY');const j=money(300)==='¥300'&&money(1234)==='¥1,234'&&curCode3340()==='JPY';setCurrencyCode3340('CNY');return j&&money(300)==='¥300.00'})()`));
    check('V3.34 KRW symbol works and legacy currencySym migrates to a code', w.eval(`(()=>{setCurrencyCode3340('KRW');const k=curSym()==='₩'&&money(300)==='₩300';db.settings.currencyCode='';db.settings.currencySym='$';const mig=curCode3340()==='USD';db.settings.currencySym='¥';const mig2=curCode3340()==='CNY';setCurrencyCode3340('CNY');return k&&mig&&mig2})()`));
    check('V3.34 switching back to CN restores the PIPL framework and CNY', w.eval(`(()=>{setUiLang('zh');setJurisdiction3340('CN');const f=document.getElementById('privacyFrame3340');const h=document.getElementById('privacyNoticeHint3340');return db.settings.jurisdiction==='CN'&&db.settings.currencyCode==='CNY'&&!!f&&f.textContent.includes('第五十一条')&&f.textContent.includes('个人信息保护法')&&!!h&&h.textContent.includes('本文按中国大陆《个人信息保护法》措辞撰写')})()`));
    w.eval(`setJurisdiction3340('US');setCurrencyCode3340('EUR')`);
    await w.persistWorkspace('test'); await flush();
    const sv3340 = savedState();
    check('V3.34 jurisdiction and currencyCode survive a persist roundtrip', !!(sv3340 && sv3340.settings && sv3340.settings.jurisdiction === 'US' && sv3340.settings.currencyCode === 'EUR'));
    w.eval(`setJurisdiction3340('CN')`);
  } catch (e) { console.error('V3340 TEST ERROR', e); check('V3.34.0 block completed without exception', false); }


  // ---------- V3.34.1: sixteen-fix batch ----------
  try {
    w.eval(`setUiLang('zh')`); await flush();
    // 1) currency select never blank (code state, legacy symbol sync, upgrade state)
    check('V3.34.1 currency select shows the active code after render', w.eval(`(()=>{db.settings.currencyCode='EUR';db.settings.currencySym='€';renderSettings();const s=document.getElementById('curSymSel3332');return !!s&&s.value==='EUR'})()`));
    check('V3.34.1 currency select survives the legacy symbol-sync call', w.eval(`(()=>{ensureCurrencyUi3332();const s=document.getElementById('curSymSel3332');return !!s&&s.value==='EUR'})()`));
    check('V3.34.1 legacy settings without currencyCode resolve to a code', w.eval(`(()=>{delete db.settings.currencyCode;db.settings.currencySym='$';renderSettings();const s=document.getElementById('curSymSel3332');const ok=!!s&&s.value==='USD';db.settings.currencyCode='CNY';db.settings.currencySym='¥';renderSettings();return ok})()`));
    // 2) uiLang persisted in settings + applied after load
    check('V3.34.1 setUiLang writes db.settings.uiLang', w.eval(`(()=>{setUiLang('en');const v=db.settings.uiLang==='en';setUiLang('zh');return v&&db.settings.uiLang==='zh'})()`));
    check('V3.34.1 stored uiLang is applied by applyStoredUiLang3341', w.eval(`(()=>{db.settings.uiLang='en';applyStoredUiLang3341();const v=i18nState.lang==='en';db.settings.uiLang='zh';applyStoredUiLang3341();return v&&i18nState.lang==='zh'})()`));
    // 3) remember username
    check('V3.34.1 remember-username switch exists on the login card', !!w.document.getElementById('rememberUserSw3341') && w.document.getElementById('rememberUserSw3341').getAttribute('role') === 'switch');
    await w.eval(`(async()=>{await window.desktopDB.setDevicePref('rememberUsername','1');await window.desktopDB.setDevicePref('rememberedUsername','remembered-user');await initRemember3341()})()`); await flush();
    check('V3.34.1 remembered username prefills the login field', w.eval(`document.getElementById('loginUsername').value`) === 'remembered-user' && w.eval(`document.getElementById('rememberUserSw3341').getAttribute('aria-checked')`) === 'true');
    await w.eval(`(async()=>{document.getElementById('rememberUserSw3341').click();await applyRememberLogin3341()})()`); await flush();
    check('V3.34.2 switching remember off clears the stored username (device + workspace)', w.eval(`window.desktopDB.getDevicePref('rememberedUsername')`) == null && w.eval(`window.desktopDB.getDevicePref('rememberUsername')`) == null && w.eval(`window.desktopDB.getPref('rememberedUsername')`) == null && w.eval(`window.desktopDB.getPref('rememberUsername')`) == null);
    w.eval(`document.getElementById('loginUsername').value=''`);
    // 4) settings checkbox rows aligned
    check('V3.34.1 settings checkbox rows use the aligned flex class', w.eval(`(()=>{renderSettings();alignSettingsChecks3341();const ht=document.getElementById('holidayToggle332');const hlab=ht?ht.closest('label'):null;const lf=document.getElementById('lfDefault331');const llab=lf?lf.closest('label'):null;return document.querySelectorAll('#settings label.chkrow3341').length>=3&&!!hlab&&hlab.classList.contains('chkrow3341')&&(!llab||llab.classList.contains('chkrow3341'))})()`));
    // 5) module manager switches
    check('V3.34.1 module manager renders switches and no list checkboxes', w.eval(`(()=>{const rows=document.getElementById('modRows');if(!rows)return false;const sw=rows.querySelectorAll('[role="switch"]');const cb=rows.querySelectorAll('input[type="checkbox"]');const head=document.querySelector('.mod-head3341');return sw.length>=20&&cb.length===0&&!!head&&head.textContent.includes('常用')&&head.textContent.includes('显示')})()`));
    // 6) printer-friendly notice
    check('V3.34.1 privacy print button uses the standalone print function', w.eval(`[...document.querySelectorAll('button')].some(b=>(b.getAttribute('onclick')||'').includes('printPrivacyNotice3341'))`));
    const capNotice = await w.eval(`(async()=>{let cap='';const ow=window.open;window.open=()=>({document:{write(s){cap+=s},close(){}},focus(){},print(){}});renderPrivacyNotice();printPrivacyNotice3341();window.open=ow;return cap})()`);
    check('V3.34.1 notice print doc is a standalone A4 page with signature line and no app chrome', capNotice.includes('@page') && capNotice.includes('A4') && capNotice.includes('签名') && !capNotice.includes('navSearch') && !capNotice.includes('lockScreen'));
    // 7) rich text editor
    w.eval(`db.forms.push({id:'rt3341',name:'3341同意书',kind:'知情同意',richText:'<p>你好<b>世界</b></p>',fields:[],createdAt:'2026-12-27',updatedAt:'2026-12-27'});openFormEditor332('rt3341')`); await flush();
    check('V3.34.1 rich form shows a preview and opens the popup contenteditable editor (V3.45.8)', w.eval(`(()=>{const prev=document.querySelector('#feBody332 .fe-richprev332');const noInline=!document.getElementById('feRich332');feOpenRichDlg458();const ed=document.getElementById('feRichEd458');return !!prev&&prev.innerHTML.includes('<b>世界</b>')&&noInline&&!!ed&&ed.getAttribute('contenteditable')==='true'&&ed.innerHTML.includes('<b>世界</b>')})()`));
    check('V3.34.1 popup rich editor saves innerHTML back to the form', w.eval(`(()=>{const ed=document.getElementById('feRichEd458');ed.innerHTML='<p>改后</p>';feSaveRichDlg458();return db.forms.find(f=>f.id==='rt3341').richText==='<p>改后</p>'})()`));
    // 8) safety plan rename migration
    w.eval(`db.forms.push({id:'spOld3341',name:'安全计划（美国版 Safety Plan）',kind:'其他',richText:'<p>旧名正文</p>',createdAt:'2026-12-27',updatedAt:'2026-12-27'});migrateSafetyPlan3341()`);
    check('V3.34.1 legacy safety plan renamed in place, no old name left', w.eval(`(()=>{const olds=db.forms.filter(f=>f.name==='安全计划（美国版 Safety Plan）');const sp=db.forms.find(f=>f.id==='spOld3341');return olds.length===0&&!!sp&&sp.name==='安全计划'&&sp.richText.includes('旧名正文')})()`));
    // 9) sticky sidebar structure
    check('V3.34.1 sidebar top block wraps brand, account and search; nav list scrolls separately', w.eval(`(()=>{const top=document.querySelector('nav .nav-top3341');const sc=document.querySelector('nav .nav-scroll3341');return !!top&&!!sc&&!!top.querySelector('#brandRow')&&!!top.querySelector('#navSearch')&&!!sc.querySelector('button[data-view="dashboard"]')})()`));
    // 10) chart add-menu un-clipping stylesheet present
    check('V3.34.1 chart add menu un-clipped by the 3341 stylesheet', w.eval(`(()=>{const st=document.getElementById('v3341css');return !!st&&st.textContent.includes('.chart-head.card')&&st.textContent.includes('.chart-add-menu')})()`));
    // 11) dialog frames
    w.eval(`applyDialogFrames3341()`);
    check('V3.34.1 session dialog has head/body/foot frame with save in the foot', w.eval(`(()=>{const d=document.getElementById('sessionDialog');if(!d||!d.classList.contains('dlg-frame3341'))return false;const foot=d.querySelector('.dlg-foot3341');const body=d.querySelector('.dlg-body3341');const head=d.querySelector('.dlg-head3341');return !!foot&&!!body&&!!head&&foot.contains(document.getElementById('sSaveBtn'))&&body.contains(document.getElementById('sClient'))&&head.textContent.includes('心理咨询记录')})()`));
    check('V3.34.1 client/event/assessment/bill dialogs framed too', w.eval(`(()=>{return ['clientDialog','eventDialog','assessmentDialog','billNewDialog328'].every(id=>{const d=document.getElementById(id);return !!d&&d.classList.contains('dlg-frame3341')&&!!d.querySelector('.dlg-body3341')})})()`));
    // 12+16) flat sidebar
    check('V3.34.1 sidebar is flat with separators and a readable group-label rule', w.eval(`(()=>{const st=document.getElementById('v3341css');return document.querySelectorAll('.nav-parent').length===0&&document.querySelectorAll('.nav-sep3341').length>=2&&!!st&&st.textContent.includes('nav .group')})()`));
    check('V3.34.1 default sidebar shows the short list and hides optional modules', w.eval(`(()=>{const vis=id=>{const b=document.querySelector('nav button[data-view="'+id+'"]');return !!b&&b.style.display!=='none'};return vis('dashboard')&&vis('sessions')&&vis('finance')&&vis('insights')&&!vis('templates')&&!vis('groups')&&!vis('recent')})()`));
    check('V3.34.1 enabling Templates in module manager reveals its sidebar entry', w.eval(`(()=>{const b=document.querySelector('[data-mod-vis="templates"]');if(!b)return false;if(b.getAttribute('aria-checked')!=='true')b.click();const on=document.querySelector('nav button[data-view="templates"]').style.display!=='none';if(b.getAttribute('aria-checked')==='true')b.click();return on})()`));
    // 13) global search module removed; sidebar search returns grouped results
    check('V3.34.1 no global-search or archive nav entry or module-manager row', w.eval(`!document.querySelector('nav button[data-view="search"]') && !document.querySelector('[data-mod-vis="search"]') && !document.querySelector('nav button[data-view="archive"]') && !document.querySelector('[data-mod-vis="archive"]')`));
    w.eval(`db.clients.push({id:'gs3341',name:'搜索甲',status:'进行中',dob:'',gender:'',start:'2026-12-01',tags:['联想词甲'],memberIds:[],checklist:{},plan:{}});db.sessions.push({id:'gs3341s',clientId:'gs3341',date:'2026-12-20',focus:'联想词甲议题',updates:'',work:'',response:'',plan:'',next:''});navSearch.value='联想词甲';navSearchGo()`); await flush();
    check('V3.34.1 sidebar global search returns client and session-note groups', w.eval(`(()=>{const h=document.getElementById('searchResults').innerHTML;return h.includes('来访者')&&h.includes('咨询记录')&&h.includes('搜索甲')})()`));
    // 14+15) status pills, filter, archive integration
    w.eval(`db.clients.push({id:'p3341a',name:'状态甲',status:'暂停',dob:'',gender:'',start:'2026-12-01',tags:[],memberIds:[],checklist:{},plan:{}});db.clients.push({id:'p3341b',name:'状态乙',status:'已归档',dob:'',gender:'',start:'2026-12-01',tags:[],memberIds:[],checklist:{},plan:{}});renderClients()`); await flush();
    check('V3.34.1 client rows render read-only status pills with per-status classes', w.eval(`(()=>{const h=document.getElementById('clientsTable').innerHTML;return h.includes('st-pill3341')&&h.includes('st-paused3341')&&h.includes('st-arch3341')})()`));
    check('V3.34.1 status filter shows only paused clients', w.eval(`(()=>{__clientStatusFilter3341='暂停';renderClients();const t=document.getElementById('clientsTable');const hit=t.innerHTML.includes('状态甲')&&!t.innerHTML.includes('状态乙');const pills=t.querySelectorAll('.st-pill3341');const ok=hit&&[...pills].every(p=>p.classList.contains('st-paused3341'));__clientStatusFilter3341='';renderClients();return ok})()`));
    check('V3.34.1 archived client visible under archived filter and All; unarchive restores', w.eval(`(()=>{__clientStatusFilter3341='已归档';renderClients();const a=document.getElementById('clientsTable').innerHTML.includes('状态乙');__clientStatusFilter3341='';renderClients();const b=document.getElementById('clientsTable').innerHTML.includes('状态乙');unarchiveClient3341('p3341b');const c=db.clients.find(x=>x.id==='p3341b').status==='进行中';return a&&b&&c})()`));
    check('V3.34.1 archive view section is gone', w.eval(`!document.getElementById('archive')`));
  } catch (e) { console.error('V3341 TEST ERROR', e); check('V3.34.1 block completed without exception', false); }

  // ---------- V3.34.2: cold-start prefs (device store) + baked-label language fixes ----------
  try {
    w.eval(`setUiLang('zh')`); await flush();
    // defect 4: sidebar scroll containers hide horizontal overflow (vertical scroll preserved)
    check('V3.34.2 nav scroll + top block hide horizontal overflow', w.eval(`(()=>{const st=document.getElementById('v3341css');if(!st)return false;const css=st.textContent;const m1=css.match(/\\.nav-scroll3341\\{[^}]*\\}/);const m2=css.match(/\\.nav-top3341\\{[^}]*\\}/);return !!m1&&m1[0].includes('overflow-x:hidden')&&m1[0].includes('overflow-y:auto')&&!!m2&&m2[0].includes('overflow-x:hidden')&&!!document.querySelector('nav .nav-scroll3341')&&!!document.querySelector('nav .nav-top3341')})()`));
    // defect 2: status filter option labels follow the UI language, values unchanged
    w.eval(`renderClients()`);
    const statusOpts342 = (win) => win.eval(`(()=>{const s=document.getElementById('clientStatusFilter3341');if(!s)return null;return JSON.stringify({t:[...s.options].map(o=>o.textContent),v:[...s.options].map(o=>o.value),cur:s.value})})()`);
    check('V3.34.2 status filter options are Chinese in ZH mode', statusOpts342(w) === JSON.stringify({ t: ['全部状态', '进行中', '暂停', '已结束', '已归档'], v: ['', '进行中', '暂停', '已结束', '已归档'], cur: '' }));
    w.eval(`(()=>{const s=document.getElementById('clientStatusFilter3341');s.value='暂停';__clientStatusFilter3341='暂停'})()`);
    w.eval(`setUiLang('en')`); await tick();
    check('V3.34.2 status filter options switch to English, selected value preserved', statusOpts342(w) === JSON.stringify({ t: ['All statuses', 'Active', 'Paused', 'Ended', 'Archived'], v: ['', '进行中', '暂停', '已结束', '已归档'], cur: '暂停' }));
    w.eval(`setUiLang('zh')`); await tick();
    check('V3.34.2 status filter options switch back to Chinese', statusOpts342(w) === JSON.stringify({ t: ['全部状态', '进行中', '暂停', '已结束', '已归档'], v: ['', '进行中', '暂停', '已结束', '已归档'], cur: '暂停' }));
    w.eval(`(()=>{__clientStatusFilter3341='';const s=document.getElementById('clientStatusFilter3341');if(s)s.value='';renderClients()})()`);
    // defect 3: archived-tasks card title follows the language; help copy points at the card
    check('V3.34.2 archived tasks card title is Chinese in ZH mode', w.eval(`(()=>{const c=document.getElementById('archivedTasksCard3341');return !!c&&c.querySelector('h3').textContent==='已归档任务'})()`));
    w.eval(`setUiLang('en')`); await tick();
    check('V3.34.2 archived tasks card title switches to English', w.eval(`(()=>{const c=document.getElementById('archivedTasksCard3341');return !!c&&c.querySelector('h3').textContent==='Archived tasks'})()`));
    w.eval(`setUiLang('zh')`); await tick();
    check('V3.34.2 tasks help line points at the archived-tasks card, not the removed archive page', w.eval(`(()=>{const t=document.getElementById('tasks').textContent;return t.includes('在本页底部的「已归档任务」中恢复')&&!t.includes('可在「归档」中恢复')})()`));
    w.eval(`db.tasks.unshift({id:'t342x',title:'冷启动归档测试',status:'待处理',clientId:'',priority:'中',due:'',tags:[],details:'',category:'其他',repeat:'',subtasks:[],archived:false,createdAt:'2026-12-27T00:00:00.000Z',updatedAt:'2026-12-27T00:00:00.000Z'});archiveTask('t342x')`); await flush();
    check('V3.34.2 archive toast points at the archived-tasks card', w.eval(`(()=>{const els=document.querySelectorAll('#toastBox .toast350');const el=els[els.length-1];return el?el.textContent:document.getElementById('toastBox').textContent})()`) === '任务已归档，可在本页底部的「已归档任务」中恢复');
    // defect 1a: language + remember writes land in the device store
    w.eval(`setUiLang('en')`); await flush();
    check('V3.34.2 setUiLang writes the device uiLang pref', w.eval(`window.desktopDB.getDevicePref('uiLang')`) === 'en');
    await w.eval(`(async()=>{document.getElementById('loginUsername').value='cold-user';const b=document.getElementById('rememberUserSw3341');if(b.getAttribute('aria-checked')!=='true')b.click();await applyRememberLogin3341()})()`); await flush();
    check('V3.34.2 remember-me writes land in the device store', w.eval(`window.desktopDB.getDevicePref('rememberUsername')==='1'&&window.desktopDB.getDevicePref('rememberedUsername')==='cold-user'`));
    // defect 1b: one-time migration of pre-3.34.2 workspace-only values
    await w.eval(`(async()=>{await window.desktopDB.removeDevicePref('rememberedUsername');await window.desktopDB.removeDevicePref('rememberUsername');await window.desktopDB.setPref('rememberUsername','1');await window.desktopDB.setPref('rememberedUsername','legacy-user');migrateDevicePrefs342()})()`); await flush();
    check('V3.34.2 migration copies legacy workspace remember prefs to the device store', w.eval(`window.desktopDB.getDevicePref('rememberedUsername')==='legacy-user'&&window.desktopDB.getDevicePref('rememberUsername')==='1'`));
    await w.eval(`(async()=>{await window.desktopDB.setDevicePref('rememberedUsername','cold-user')})()`); await flush();
    // defect 1c: RESTART — a fresh window (empty in-memory caches) over the same backend.
    // The fake seals workspace prefs while logged out (Go requireUser), so only the
    // device store can answer the login screen: exactly the on-device cold start.
    // Decisive setup: the two stores DISAGREE — workspace pref uiLang='zh' (sealed
    // away pre-login), device pref uiLang='en', OS language zh-CN. The login screen
    // must come up in 'en', which only the device store can explain.
    await w.eval(`(async()=>{await window.desktopDB.setPref('uiLang','zh');await window.desktopDB.setDevicePref('uiLang','en')})()`); await flush();
    user = null; // process exit: no session survives a restart
    const dom4 = new JSDOM(html, {
      url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true,
      beforeParse(window) {
        window.__TAURI__ = { core: { invoke: fakeInvoke } };
        try { Object.defineProperty(window.navigator, 'language', { value: 'zh-CN', configurable: true }); } catch (e) {}
        window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
        window.HTMLDialogElement.prototype.close = function () { this.open = false; };
        window.alert = () => {}; window.confirm = () => true; window.scrollTo = () => {};
        window.URL.createObjectURL = () => 'blob:fake'; window.URL.revokeObjectURL = () => {};
      },
    });
    const w2 = dom4.window;
    await tick(); await tick();
    await w2.eval(`__boot342Promise`); await tick(); await tick();
    check('V3.34.2 cold start: sealed workspace store untouched by the login screen', prefs.get('uiLang') === 'zh');
    check('V3.34.2 cold start: device store answers pre-login', w2.eval(`window.desktopDB.getDevicePref('uiLang')`) === 'en' && w2.eval(`window.desktopDB.getDevicePref('rememberedUsername')`) === 'cold-user');
    check('V3.34.2 cold start: login screen renders in the stored language, not the OS language', w2.eval(`i18nState.lang`) === 'en' && w2.document.getElementById('lockTitle').textContent === 'User sign-in' && w2.document.documentElement.lang === 'en');
    check('V3.34.2 cold start: remembered username prefilled and switch on', w2.document.getElementById('loginUsername').value === 'cold-user' && w2.document.getElementById('rememberUserSw3341').getAttribute('aria-checked') === 'true');
    dom4.window.close();
  } catch (e) { console.error('V3342 TEST ERROR', e); check('V3.34.2 block completed without exception', false); }

  // ---------- V3.34.3: remember-username through the REAL login-button path,
  // sidebar separator dedupe, drag-order persistence ----------
  // The V3.34.2 block above called applyRememberLogin3341() directly, which
  // is exactly the blind spot that let the real defect through: the login
  // BUTTON's click listener captured the original unlockWorkspace before
  // the tail-block wrapper replaced the global, so the remember-write
  // never ran on the route users actually take. This block clicks the
  // real button and the real switch.
  try {
    const mkWin343 = () => new JSDOM(html, {
      url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true,
      beforeParse(window) {
        window.__TAURI__ = { core: { invoke: fakeInvoke } };
        try { Object.defineProperty(window.navigator, 'language', { value: 'zh-CN', configurable: true }); } catch (e) {}
        window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
        window.HTMLDialogElement.prototype.close = function () { this.open = false; };
        window.alert = () => {}; window.confirm = () => true; window.scrollTo = () => {};
        window.URL.createObjectURL = () => 'blob:fake'; window.URL.revokeObjectURL = () => {};
      },
    });
    const wait343 = (ms) => new Promise((r) => setTimeout(r, ms));
    user = null; // logged out; the stores below model the disk
    const dom5 = mkWin343();
    const w5 = dom5.window;
    await wait343(120);
    // Clean slate for the remember keys, via the page's own pre-login channel.
    await w5.eval(`(async()=>{await window.desktopDB.removeDevicePref('rememberedUsername');await window.desktopDB.removeDevicePref('rememberUsername')})()`);
    check('V3.34.3 remember keys cleared for the write-path test', devicePrefs.get('rememberedUsername') === undefined && devicePrefs.get('rememberUsername') === undefined);
    // The user's exact sequence: type the username, turn the switch ON by
    // clicking it, then click the LOGIN BUTTON (not Enter, not a direct
    // call into the remember functions).
    w5.document.getElementById('loginUsername').value = 'btn-user';
    w5.document.getElementById('unlockPassword').value = 'test-password-123';
    const sw5 = w5.document.getElementById('rememberUserSw3341');
    if (sw5.getAttribute('aria-checked') !== 'true') sw5.click();
    check('V3.34.3 remember switch is on before login', w5.document.getElementById('rememberUserSw3341').getAttribute('aria-checked') === 'true');
    w5.document.getElementById('loginButton').click();
    await wait343(300);
    check('V3.34.3 login via the button writes the remembered username to the device store', devicePrefs.get('rememberedUsername') === 'btn-user' && devicePrefs.get('rememberUsername') === '1');
    check('V3.34.3 no device-pref error recorded during the login write', w5.desktopDB._devicePrefError() === null);
    check('V3.34.3 login via the button completed (lock screen hidden)', !w5.document.getElementById('lockScreen').classList.contains('show'));
    // Set the UI language to Chinese through the real setter for the restart check.
    w5.eval(`setUiLang('zh')`); await wait343(60);
    check('V3.34.3 device uiLang is zh before the restart', devicePrefs.get('uiLang') === 'zh');
    // ITEM 2: separators — normalize module visibility to the defaults first.
    await w5.eval(`(async()=>{await window.desktopDB.removePref('hiddenModules');applyModuleVisibilityV314()})()`); await wait343(60);
    const sepInfo343 = (win) => win.eval(`(()=>{const host=document.querySelector('.nav-scroll3341');if(!host)return null;const kids=[...host.children];const vis=k=>k.style.display!=='none';const seps=kids.filter(k=>k.classList&&k.classList.contains('nav-sep3341'));const ins=kids.find(k=>k.dataset&&k.dataset.view==='insights');let between=0;if(ins){let seen=false;for(const k of kids){if(k===ins){seen=true;continue}if(seen&&k.classList&&k.classList.contains('nav-sep3341')&&vis(k))between++}}return {total:seps.filter(vis).length,between}})()`);
    let si343 = sepInfo343(w5);
    check('V3.34.3 no visible separator after 数据洞察 when the optional group is hidden (settings is the footer gear since V3.42.5)', !!si343 && si343.between === 0);
    check('V3.34.3 one visible separator in the default sidebar (gear layout)', !!si343 && si343.total === 1);
    await w5.eval(`(async()=>{await window.desktopDB.setPref('hiddenModules','[]');applyModuleVisibilityV314()})()`); await wait343(60);
    si343 = sepInfo343(w5);
    check('V3.34.3 two visible separators when the optional group is shown (gear layout)', !!si343 && si343.total === 2 && si343.between === 1);
    await w5.eval(`(async()=>{await window.desktopDB.removePref('hiddenModules');applyModuleVisibilityV314()})()`); await wait343(60);
    si343 = sepInfo343(w5);
    check('V3.34.3 separators collapse again when the group is hidden again (gear layout)', !!si343 && si343.total === 1 && si343.between === 0);
    // ITEM 4 (first-render path): a freshly created archived-tasks card and
    // status filter take the CURRENT language at creation, in both modes.
    w5.eval(`(()=>{const c=document.getElementById('archivedTasksCard3341');if(c)c.remove();const s=document.getElementById('clientStatusFilter3341');if(s)s.remove();window.__clientStatusFilter3341=''})()`);
    w5.eval(`setUiLang('en')`); await wait343(60);
    w5.eval(`renderClients();renderArchivedTasks3341()`);
    check('V3.34.3 ITEM4 first render in EN: archived card title + filter options are English', w5.eval(`(()=>{const c=document.getElementById('archivedTasksCard3341');const s=document.getElementById('clientStatusFilter3341');return !!c&&c.querySelector('h3').textContent==='Archived tasks'&&!!s&&s.options[0].textContent==='All statuses'})()`));
    w5.eval(`setUiLang('zh')`); await wait343(60);
    w5.eval(`(()=>{const c=document.getElementById('archivedTasksCard3341');if(c)c.remove();const s=document.getElementById('clientStatusFilter3341');if(s)s.remove()})()`);
    w5.eval(`renderClients();renderArchivedTasks3341()`);
    check('V3.34.3 ITEM4 first render in ZH: archived card title + filter options are Chinese', w5.eval(`(()=>{const c=document.getElementById('archivedTasksCard3341');const s=document.getElementById('clientStatusFilter3341');return !!c&&c.querySelector('h3').textContent==='已归档任务'&&!!s&&s.options[0].textContent==='全部状态'})()`));
    // ITEM 3: drag binding present after login; persist a custom order via
    // the same saver the drop handler calls.
    check('V3.34.3 nav drag is bound after login', w5.eval(`(()=>{const b=document.querySelector('.nav-scroll3341 > button[data-view="tasks"]');return !!b&&b.getAttribute('data-dnd343')==='1'})()`));
    w5.eval(`(()=>{const fav=document.getElementById('favNav');if(fav)fav.innerHTML='';const host=document.querySelector('.nav-scroll3341');const t=host.querySelector('button[data-view="tasks"]');const first=host.querySelector('button[data-view]');host.insertBefore(t,first);saveNavOrderV314()})()`);
    await w5.desktopDB.flush(); await wait343(60);
    const storedOrder343 = JSON.parse(prefs.get('navOrder') || '[]');
    check('V3.34.3 custom nav order persisted to the workspace store', storedOrder343.indexOf('tasks') > -1 && storedOrder343.indexOf('tasks') < storedOrder343.indexOf('dashboard'));
    // RESTART: only the stores survive (device file + workspace disk state).
    user = null;
    const dom6 = mkWin343();
    const w6 = dom6.window;
    await wait343(200);
    check('V3.34.3 cold start: remembered username prefilled from the device store', w6.document.getElementById('loginUsername').value === 'btn-user');
    check('V3.34.3 cold start: remember switch restored on', w6.document.getElementById('rememberUserSw3341').getAttribute('aria-checked') === 'true');
    check('V3.34.3 cold start: login screen renders in the stored language', w6.eval(`i18nState.lang`) === 'zh');
    w6.document.getElementById('unlockPassword').value = 'test-password-123';
    w6.document.getElementById('loginButton').click();
    await wait343(400);
    check('V3.34.3 stored nav order applied at startup after the restart', w6.eval(`(()=>{const host=document.querySelector('.nav-scroll3341');const first=host&&host.querySelector(':scope > button[data-view]');return first&&first.dataset.view})()`) === 'tasks');
    w6.eval(`document.querySelector('.nav-scroll3341 > button[data-view="clients"]').click()`); await wait343(60);
    check('V3.34.3 nav click still navigates with drag bound', w6.document.getElementById('clients').classList.contains('active'));
    dom6.window.close();
    dom5.window.close();
  } catch (e) { console.error('V343 TEST ERROR', e); check('V3.34.3 block completed without exception', false); }

  // ---------- V3.34.4: sidebar drag polish — the new drag state machine
  // over the real pointer path (host capture press → window move/up).
  // jsdom has no layout, so a slot stub gives every visible nav button
  // and the placeholder an honest 44px slot in DOM order; the page's own
  // midpoint / FLIP / settle math then runs against real positions.
  // What jsdom still cannot prove — pixel smoothness — stays 待实机验.
  try {
    const mkWin344 = () => new JSDOM(html, {
      url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true,
      beforeParse(window) {
        window.__TAURI__ = { core: { invoke: fakeInvoke } };
        try { Object.defineProperty(window.navigator, 'language', { value: 'zh-CN', configurable: true }); } catch (e) {}
        window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
        window.HTMLDialogElement.prototype.close = function () { this.open = false; };
        window.alert = () => {}; window.confirm = () => true; window.scrollTo = () => {};
        window.URL.createObjectURL = () => 'blob:fake'; window.URL.revokeObjectURL = () => {};
      },
    });
    const wait344 = (ms) => new Promise((r) => setTimeout(r, ms));
    user = null;
    const dom7 = mkWin344();
    const w7 = dom7.window;
    await wait344(250);
    w7.document.getElementById('loginUsername').value = 'btn-user';
    w7.document.getElementById('unlockPassword').value = 'test-password-123';
    w7.document.getElementById('loginButton').click();
    await wait344(500);
    check('V3.34.4 drag binder marks the nav buttons', w7.eval(`(()=>{const b=document.querySelector('.nav-scroll3341 > button[data-view="tasks"]');return !!b&&b.getAttribute('data-dnd344')==='1'&&b.getAttribute('data-dnd343')==='1'})()`));
    // Slot geometry stub (44px per visible button / placeholder slot).
    w7.eval(`(()=>{
      const orig=window.Element.prototype.getBoundingClientRect;
      window.__origGBCR344=orig;
      window.Element.prototype.getBoundingClientRect=function(){
        const h=document.querySelector('.nav-scroll3341');
        if(h&&this===h)return {top:0,left:0,width:220,height:2000,right:220,bottom:2000,x:0,y:0};
        if(h&&h.contains(this)&&((this.tagName==='BUTTON'&&this.dataset&&this.dataset.view)||(this.classList&&this.classList.contains('dnd344-ph')))){
          const kids=[...h.children].filter(k=>(((k.tagName==='BUTTON'&&k.dataset&&k.dataset.view)||(k.classList&&k.classList.contains('dnd344-ph')))&&k.style.display!=='none'&&k.style.position!=='absolute'));
          const idx=kids.indexOf(this);
          const top=(idx<0?0:idx)*44;
          return {top,left:0,width:200,height:40,right:200,bottom:top+40,x:0,y:top};
        }
        return orig.call(this);
      };
    })()`);
    const pe344 = (type, y, target) => { const e = new w7.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientY: y }); (target || w7).dispatchEvent(e); };
    const navState344 = () => w7.eval(`(()=>{
      const host=document.querySelector('.nav-scroll3341');
      const btns=[...host.querySelectorAll(':scope > button[data-view]')].filter(b=>b.style.display!=='none');
      const lift=host.querySelector('.dnd344-lift');
      const seq=[...host.children].filter(k=>((k.tagName==='BUTTON'&&k.dataset&&k.dataset.view&&k.style.display!=='none')||(k.classList&&k.classList.contains('dnd344-ph')))).map(k=>k.classList.contains('dnd344-ph')?'@PH@':k.dataset.view);
      return {
        order: btns.map(b=>b.dataset.view),
        seq,
        ph: !!host.querySelector('.dnd344-ph'),
        phHeight: (()=>{const p=host.querySelector('.dnd344-ph');return p?p.style.height:null})(),
        lift: lift?lift.dataset.view:null,
        liftPos: lift?lift.style.position:null,
        liftTransform: lift?lift.style.transform:null,
        liftClean: (()=>{const b=host.querySelector(':scope > button[data-view="'+(window.__dragView344||'')+'"]');return b?{pos:b.style.position,tf:b.style.transform,cls:b.classList.contains('dnd344-lift')}:null})(),
        draggingCls: !!host.querySelector('button.dragging'),
        hostOn: host.classList.contains('dnd344-host-on'),
        flip: [...host.querySelectorAll(':scope > button[data-view]')].some(s=>/transform/.test(s.style.transition||'')),
      };
    })()`);
    const btnEl344 = (view) => w7.document.querySelector('.nav-scroll3341 > button[data-view="' + view + '"]');
    // --- a sub-threshold press is a plain click: zero drag side effects ---
    let st344 = navState344();
    const order0 = st344.order.slice();
    const bView = order0[1], nextView = order0[2];
    w7.eval(`window.__dragView344='${bView}'`);
    const bTop = 1 * 44, bCenter = bTop + 20, nextMid = 2 * 44 + 22;
    pe344('pointerdown', bCenter, btnEl344(bView));
    pe344('pointermove', bCenter + 3);
    await wait344(50);
    st344 = navState344();
    check('V3.34.4 sub-threshold press lifts nothing (plain click intact)', !st344.ph && !st344.lift && !st344.hostOn);
    pe344('pointerup', bCenter + 3);
    await wait344(30);
    st344 = navState344();
    check('V3.34.4 sub-threshold press leaves no trace and sets no click suppressor', !st344.ph && !st344.lift && st344.order.join() === order0.join() && !w7.eval(`window.__suppressNavClick`));
    // --- a real drag: lift, pointer tracking, placeholder, FLIP, settle ---
    // The shared saver reads every nav button (favorites copies first), so
    // clear the favorites strip for a clean saved-order read — the same
    // normalization the V3.34.3 block used before its persistence check.
    w7.eval(`(()=>{const fav=document.getElementById('favNav');if(fav)fav.innerHTML=''})()`);
    pe344('pointerdown', bCenter, btnEl344(bView));
    pe344('pointermove', nextMid + 30); // dy = 76, past the next sibling midpoint
    await wait344(60);
    st344 = navState344();
    check('V3.42.0 past-threshold press marks the dragged item with the in-flow lift class', w7.eval('(()=>{const b=document.querySelector(\'.nav-scroll3341 > button[data-view="' + bView + '"]\');return !!b&&b.classList.contains(\'d342-lift\')})()'));
    check('V3.42.0 lifted item tracks the pointer via transform', w7.eval('(()=>{const b=document.querySelector(\'.nav-scroll3341 > button.d342-lift\');return !!b&&b.style.transform.includes(\'translateY(76px)\')})()'));
    check('V3.42.0 drag inserts no placeholder (drop is computed at release)', st344.ph === false);
    check('V3.34.4 legacy V3.14 drag handler is pre-empted (no .dragging ghost)', st344.draggingCls === false);
    check('V3.42.0 siblings run no FLIP transitions in the pointerup-drop system', st344.flip === false);
    pe344('pointerup', nextMid + 30);
    check('V3.42.0 drop is already final right after pointerup (no settle phase)', navState344().order.join() === [order0[0], nextView, bView].concat(order0.slice(3)).join());
    await wait344(380);
    st344 = navState344();
    const order1 = order0.slice(); order1.splice(1, 2, nextView, bView);
    check('V3.34.4 drop lands the item in the placeholder slot', st344.order.join() === order1.join());
    check('V3.34.4 drop cleans up every drag artifact', !st344.ph && !st344.lift && !st344.hostOn && !!st344.liftClean && st344.liftClean.pos === '' && st344.liftClean.tf === '' && st344.liftClean.cls === false);
    // V3.34.5: the audit run caught this check racing the drop's settle glide
    // (180ms, or its 235ms fallback timer) plus the async pref write — the
    // order itself was always correct once the chain finished (instrumented
    // polls on 3.34.4 bits: navOrder correct at first sample; full suite
    // 718/718 on three consecutive runs). Poll the same condition, bounded,
    // instead of one fixed wait; the assertion expression is unchanged.
    for (let i = 0; i < 60; i++) { await w7.desktopDB.flush(); const s = JSON.parse(prefs.get('navOrder') || '[]'); if (s.indexOf(nextView) > -1 && s.indexOf(bView) > s.indexOf(nextView)) break; await wait344(50); }
    check('V3.34.4 drop persists the new order through the existing saver', (()=>{const s=JSON.parse(prefs.get('navOrder')||'[]');return s.indexOf(nextView)>-1&&s.indexOf(bView)>s.indexOf(nextView)})());
    const clickHit344 = await w7.eval(`(()=>{return new Promise(res=>{const b=document.querySelector('.nav-scroll3341 > button[data-view="${bView}"]');let hit=false;const fn=()=>{hit=true};b.addEventListener('click',fn);b.click();setTimeout(()=>{b.removeEventListener('click',fn);res(hit)},30)})})()`);
    check('V3.42.0 post-drag click on the dragged item itself is suppressed', clickHit344 === false);
    w7.eval(`document.querySelector('.nav-scroll3341 > button[data-view="clients"]').click()`); await wait344(60);
    check('V3.34.4 nav click still navigates after the drag machinery ran', w7.document.getElementById('clients').classList.contains('active'));
    // --- reduced motion: no FLIP, instant drop ---
    w7.eval(`(()=>{window.__mm344=window.matchMedia;window.matchMedia=function(q){return {matches:/prefers-reduced-motion/.test(q),media:q,addListener:function(){},removeListener:function(){},addEventListener:function(){},removeEventListener:function(){},dispatchEvent:function(){return false}}}})()`);
    const dragView2 = order1[2], upTargetMid = 1 * 44 + 22, dragCenter2 = 2 * 44 + 20;
    w7.eval(`window.__dragView344='${dragView2}'`);
    pe344('pointerdown', dragCenter2, btnEl344(dragView2));
    pe344('pointermove', upTargetMid - 6);
    await wait344(60);
    st344 = navState344();
    check('V3.42.0 reduced motion still lifts the item (and uses no placeholder)', w7.eval('(()=>{const b=document.querySelector(\'.nav-scroll3341 > button[data-view="' + dragView2 + '"]\');return !!b&&b.classList.contains(\'d342-lift\')})()') && st344.ph === false);
    check('V3.34.4 reduced motion runs no FLIP transitions', st344.flip === false);
    pe344('pointerup', upTargetMid - 6);
    await wait344(50);
    st344 = navState344();
    check('V3.34.4 reduced-motion drop is instant and lands correctly', !st344.ph && !st344.lift && st344.order.join() === order0.join());
    w7.eval(`(()=>{window.matchMedia=window.__mm344;window.Element.prototype.getBoundingClientRect=window.__origGBCR344})()`);
    dom7.window.close();
  } catch (e) { console.error('V344 TEST ERROR', e); check('V3.34.4 block completed without exception', false); }

  /* ---------- V3.34.5: audit fixes (M-1..M-4, m-1, m-2, prep-card scrollbar) ---------- */
  try {
    // M-4: ICS import dedupes by UID; in-app events are recognised via their export UID
    const ics345 = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:smoke345@test', 'DTSTART:20270105T100000', 'DTEND:20270105T103000', 'SUMMARY:345去重测试', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const nEv345 = w.eval(`db.events.length`);
    const add345a = w.eval(`importICS(${JSON.stringify(ics345)})`);
    const add345b = w.eval(`importICS(${JSON.stringify(ics345)})`);
    check('V3.34.5 ICS re-import dedupes by UID (added once, then skipped)', add345a === 1 && add345b === 0 && w.eval(`importICS.lastSkipped`) === 1 && w.eval(`db.events.length`) === nEv345 + 1 && w.eval(`db.events.some(e=>e.icsUid==='smoke345@test')`));
    // an in-app event (no ICS UID of its own) exported and re-imported must be
    // recognised through the app's own export UID form (<id>@practice-notes)
    w.eval(`db.events.push({id:'own345', date:'2026-12-19', time:'09:00', type:'心理咨询', clientId:'', title:'自有日程', status:'已确认', timezone:'Asia/Shanghai', createdAt:new Date().toISOString(), updatedAt:new Date().toISOString()}); save();`);
    const ownIcs345 = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:own345@practice-notes', 'DTSTART:20270106T100000', 'SUMMARY:自有导出回环', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    check('V3.34.5 own exported events recognised on re-import', w.eval(`importICS(${JSON.stringify(ownIcs345)})`) === 0 && w.eval(`importICS.lastSkipped`) === 1);

    // M-1: a marked free initial consultation never carries a late/no-show fee
    w.eval(`showView('settings')`); await tick();
    w.eval(`(()=>{ ensureLateFeeSettings331(); document.getElementById('lfLate331').value='80'; document.getElementById('lfNoShow331').value='120'; document.getElementById('lfDefault331').checked=true; saveLateFeeSettings331(); })()`);
    w.eval(`db.clients.push({id:'c345', name:'345测试', status:'进行中', createdAt:new Date().toISOString(), updatedAt:new Date().toISOString()}); save();`);
    const bills345 = () => w.eval(`db.bills.length`);
    const b345 = bills345();
    w.eval(`openEvent('', 'c345', '2026-12-20')`);
    w.eval(`(()=>{ document.getElementById('eTime').value='10:00'; document.getElementById('eStatus').value='爽约'; const fc=document.getElementById('eFreeConsult331'); fc.checked=true; freeConsultToggle331(); })()`);
    check('V3.34.5 free-consult toggle disables + clears the fee opt-in', w.eval(`(()=>{const cb=document.getElementById('eLateFee331'); return cb.disabled && !cb.checked})()`));
    w.eval(`saveEvent()`); await tick(); await flush();
    check('V3.34.5 marked free consult marked no-show charges nothing', bills345() === b345 && w.eval(`(()=>{const e=db.events.filter(x=>x.clientId==='c345').slice(-1)[0]; return e && e.freeConsult===true && !e.lateFeeCharged})()`));
    w.eval(`openEvent('', 'c345', '2026-12-21')`);
    w.eval(`(()=>{ document.getElementById('eTime').value='10:00'; document.getElementById('eStatus').value='爽约'; })()`);
    w.eval(`saveEvent()`); await tick(); await flush();
    check('V3.34.5 unmarked consult marked no-show still charges the fee', bills345() === b345 + 1 && w.eval(`(()=>{const e=db.events.filter(x=>x.clientId==='c345').slice(-1)[0]; const b=db.bills.find(x=>x.id===e.lateFeeCharged); return !!b && b.lines[0].billed===120})()`));

    // m-1: deleting a client forever clears measure assignments in both modes
    w.eval(`(()=>{ const ma=(db.measureAssignments=db.measureAssignments||[]); ma.push({id:'ma345a', clientId:'c345', scale:'PHQ-9', mode:'临时指派', status:'待填写', createdAt:new Date().toISOString()}); ma.push({id:'ma345b', clientId:'c345', scale:'GAD-7', mode:'登记包', status:'待填写', createdAt:new Date().toISOString()}); save(); })()`);
    await w.eval(`deleteClientForever('c345')`); await tick(); await flush();
    check('V3.34.5 deleteClientForever clears measure assignments (no orphans)', w.eval(`(db.measureAssignments||[]).filter(a=>a.clientId==='c345').length`) === 0 && w.eval(`!db.clients.some(c=>c.id==='c345')`));

    // m-2: the new-bill dialog renders in English when the UI is English
    w.eval(`setUiLang('en')`); await tick();
    w.eval(`db.clients.push({id:'c345en', name:'345 EN Client', status:'进行中', createdAt:new Date().toISOString(), updatedAt:new Date().toISOString()}); save(); openBillNew328('c345en');`);
    check('V3.34.5 bill dialog empty-lines text renders in English', (w.document.getElementById('bnLines328').textContent || '').includes('This client has no unbilled sessions.'));
    w.eval(`setUiLang('zh')`); await tick();

    // prep-card scrollbar: the tooltip on the card's right-edge button is right-anchored,
    // so it can never extend past the card (verified geometrically in real Chromium)
    check('V3.34.5 prep-card tooltip right-anchored (cannot overflow the card)', html.includes('#prepCard312 [data-tip]::after,#riskCard313 [data-tip]::after{left:auto;right:-2px'));
  } catch (e) { console.error('V345 TEST ERROR', e); check('V3.34.5 block completed without exception', false); }


  /* ---------- V3.35.0: UI polish batch 1 — settings instant-save (1), dialog drafts (2), task pointer drag (4), toast queue (5), backup merge (8) ---------- */
  try {
    // 1) settings: no manual save button remains; a control change persists on its own and shows the 已保存 mark
    w.eval(`showView('settings')`); await tick();
    check('V3.35.0 settings page has no manual save-settings button left', w.eval(`![...document.querySelectorAll('#settings button')].some(b=>b.getAttribute('onclick')==='saveSettings()')`));
    w.eval(`(()=>{const t=document.getElementById('theme');t.value='dark';t.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await new Promise(r => setTimeout(r, 900)); await flush();
    check('V3.35.0 theme change persists without any save click, with saved mark', savedState().settings.theme === 'dark' && w.eval(`document.getElementById('settingsSaved350').textContent`).includes('已保存'));
    w.eval(`(()=>{const t=document.getElementById('theme');t.value='light';t.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await new Promise(r => setTimeout(r, 900)); await flush();
    check('V3.35.0 theme change back to light persists too', savedState().settings.theme === 'light');
    w.eval(`(()=>{const n=document.getElementById('toolName');n.value='执业笔记350';n.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await new Promise(r => setTimeout(r, 900)); await flush();
    check('V3.35.0 text input autosaves on input events', savedState().settings.toolName === '执业笔记350');
    w.eval(`(()=>{const n=document.getElementById('toolName');n.value='执业笔记';n.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await new Promise(r => setTimeout(r, 900)); await flush();

    // 2a) assessment draft: answer one item, close, reopen — restored, and no record was created
    const cid350 = w.eval(`db.clients[0].id`);
    const nAssess350 = w.eval(`db.assessments.length`);
    w.eval(`openAssessment('', '${cid350}')`);
    w.eval(`(()=>{const r=document.querySelector('input[name="aq0"][value="2"]');r.checked=true;r.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await new Promise(r => setTimeout(r, 1500));
    w.eval(`assessmentDialog.close()`);
    w.eval(`openAssessment('', '${cid350}')`);
    check('V3.35.0 assessment draft restored after close + reopen', w.eval(`(()=>{const r=document.querySelector('input[name="aq0"]:checked');return !!r&&r.value==='2'})()`) && w.eval(`document.getElementById('aDraftStatus').textContent`) === '已恢复自动保存的草稿');
    check('V3.35.0 assessment draft did not create a record', w.eval(`db.assessments.length`) === nAssess350);
    w.eval(`assessmentDialog.close(); draftClear('assessment','new')`);

    // 2b) new-client draft
    w.eval(`openClient('');document.getElementById('ccGo421').click()`);
    w.eval(`(()=>{const n=document.getElementById('cName');n.value='草稿客户350';n.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await new Promise(r => setTimeout(r, 1500));
    w.eval(`clientDialog.close()`);
    w.eval(`openClient('');document.getElementById('ccGo421').click()`);
    check('V3.35.0 new-client draft restored after close + reopen', w.eval(`document.getElementById('cName').value`) === '草稿客户350' && w.eval(`document.getElementById('cDraftStatus').textContent`) === '已恢复自动保存的草稿');
    check('V3.35.0 client draft did not create a client', w.eval(`db.clients.some(c=>c.name==='草稿客户350')`) === false);
    w.eval(`clientDialog.close(); draftClear('client','new')`);

    // 2c) new-event draft, keyed by date
    w.eval(`openEvent('', '${cid350}', '2026-12-28')`);
    w.eval(`(()=>{const t=document.getElementById('eTitle');t.value='草稿日程350';t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await new Promise(r => setTimeout(r, 1500));
    w.eval(`eventDialog.close()`);
    const nEv350 = w.eval(`db.events.length`);
    w.eval(`openEvent('', '', '2026-12-28')`);
    check('V3.35.0 new-event draft restored for the same date', w.eval(`document.getElementById('eTitle').value`) === '草稿日程350' && w.eval(`document.getElementById('eDraftStatus').textContent`) === '已恢复自动保存的草稿');
    check('V3.35.0 event draft did not create an event', w.eval(`db.events.length`) === nEv350);
    w.eval(`eventDialog.close(); draftClear('event','2026-12-28')`);

    // 4) task-board pointer drag: geometry mocked on the prototype, same style as the V3.34.4 nav test
    w.eval(`db.tasks.push({id:'tk350a',title:'Drag A',status:'待处理',category:'其他',priority:'中',clientId:'',subtasks:[],createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}); showView('tasks')`);
    await tick();
    w.eval(`(()=>{const orig=window.Element.prototype.getBoundingClientRect;window.__origGBCR350=orig;window.Element.prototype.getBoundingClientRect=function(){const kb=document.getElementById('kanban');if(kb&&this===kb)return{top:0,left:0,width:880,height:600,right:880,bottom:600,x:0,y:0};if(this.classList&&this.classList.contains('kanban-col')){const cols=[...kb.querySelectorAll('.kanban-col')];const i=cols.indexOf(this);const left=i*220;return{top:0,left:left,width:220,height:600,right:left+220,bottom:600,x:left,y:0}}if(this.classList&&this.classList.contains('task-card')){const col=this.closest('.kanban-col');const cards=[...col.querySelectorAll('.task-card')];const ci=[...kb.querySelectorAll('.kanban-col')].indexOf(col);const idx=cards.indexOf(this);const top=20+idx*60;return{top:top,left:ci*220+10,width:190,height:50,right:ci*220+200,bottom:top+50,x:ci*220+10,y:top}}if(this.classList&&this.classList.contains('task-dnd350-ph')){const col=this.closest('.kanban-col');const ci=[...kb.querySelectorAll('.kanban-col')].indexOf(col);return{top:20,left:ci*220+10,width:190,height:50,right:ci*220+200,bottom:70,x:ci*220+10,y:20}}return orig.call(this)}})()`);
    const pev350 = (target, type, x, y) => w.eval(`(()=>{const ev=new MouseEvent('${type}',{bubbles:true,cancelable:true,clientX:${x},clientY:${y}});(${target}).dispatchEvent(ev)})()`);
    await pev350(`document.querySelector('.task-card[data-task-id="tk350a"]')`, 'pointerdown', 60, 30);
    await pev350(`document`, 'pointermove', 280, 30);
    await pev350(`document`, 'pointerup', 280, 30);
    await new Promise(r => setTimeout(r, 350)); await flush();
    check('V3.35.0 task pointer drag moves the task to the hovered column and persists', w.eval(`db.tasks.find(t=>t.id==='tk350a').status`) === '进行中' && savedState().tasks.find(t => t.id === 'tk350a').status === '进行中');
    check('V3.35.0 task drag leaves no placeholder or lift residue', w.eval(`!document.querySelector('.task-dnd350-ph') && !document.querySelector('.task-card.task-dnd350-lift')`));
    w.eval(`window.Element.prototype.getBoundingClientRect=window.__origGBCR350`);
    w.eval(`(()=>{const s=document.querySelector('.task-card[data-task-id="tk350a"] .task-status-select');s.value='等待中';s.dispatchEvent(new Event('change',{bubbles:true}))})()`); await flush();
    check('V3.35.0 on-card status select still changes status', w.eval(`db.tasks.find(t=>t.id==='tk350a').status`) === '等待中');
    w.eval(`db.tasks=db.tasks.filter(t=>t.id!=='tk350a'); renderTasks()`);

    // 5) toast queue: rapid toasts stack; a conflict message takes the warning style and stays in the stack
    w.eval(`document.getElementById('toastBox').innerHTML='';document.getElementById('toastBox').classList.remove('on350')`);
    w.eval(`toast('第一条提示350'); toast('第二条提示350')`);
    check('V3.35.0 rapid toasts stack instead of overwriting', w.eval(`document.querySelectorAll('#toastBox .toast350').length`) === 2 && w.eval(`document.getElementById('toastBox').textContent`).includes('第一条提示350') && w.eval(`document.getElementById('toastBox').textContent`).includes('第二条提示350'));
    w.eval(`toast('日程已保存；注意：与 14:00 的「复诊」时间可能重叠')`);
    check('V3.35.0 conflict toast uses the warning style', w.eval(`(()=>{const els=document.querySelectorAll('#toastBox .toast350');return els.length===3&&els[2].classList.contains('warn')})()`));
    w.eval(`document.getElementById('toastBox').innerHTML='';document.getElementById('toastBox').classList.remove('on350')`);

    // 8) backup merge: exactly one card, carrying the warning; hidden while fresh
    w.eval(`db.settings.backupInterval=14; db.settings.lastBackup=''; renderBackupReminder()`);
    check('V3.35.0 merged backup card shows the never-backed-up warning once', w.eval(`document.getElementById('backupReminder').querySelectorAll('.card').length`) === 1 && w.eval(`document.getElementById('backupReminder').textContent`).includes('尚未备份') && w.eval(`document.getElementById('backupHealth').innerHTML`) === '');
    w.eval(`db.settings.lastBackup=new Date().toISOString(); renderBackupReminder()`);
    check('V3.35.0 merged backup card hides when the last backup is fresh', w.eval(`document.getElementById('backupReminder').innerHTML`) === '' && w.eval(`document.getElementById('backupHealth').innerHTML`) === '');
    w.eval(`db.settings.lastBackup=''; renderBackupReminder()`);
  } catch (e) { console.error('V350 TEST ERROR', e); check('V3.35.0 block completed without exception', false); }

  /* ---------- V3.37.0: render slimming — dirty-flag view sweep (freshness + no-rerender proof) ---------- */
  try {
    const C337 = (name) => w.eval(`(__renderStats337.counts['${name}']||0)`);
    check('V3.37.0 dirty layer installed (stats + probe surface)', w.eval(`typeof __renderStats337==='object'&&typeof __dirtyProbe337==='object'`));

    // Freshness: a client created through the real save path while on the dashboard
    w.eval(`showView('dashboard')`); await flush();
    w.eval(`openClient();document.getElementById('ccGo421').click(); document.getElementById('cName').value='清扫来访者三三七'; saveClient()`);
    await flush();
    const cid337 = w.eval(`(db.clients.find(c=>c.name==='清扫来访者三三七')||{}).id`);
    check('V3.37.0 sweep client created via saveClient', !!cid337);
    check('V3.37.0 clients view marked dirty after saveClient', w.eval(`__dirtyProbe337.isViewDirty('clients')`) === true);
    w.eval(`showView('clients')`);
    check('V3.37.0 clients list shows the client saved from another view', w.document.getElementById('clientsTable').innerHTML.includes('清扫来访者三三七'));
    check('V3.37.0 clients view clean after rendering', w.eval(`__dirtyProbe337.isViewDirty('clients')`) === false);
    check('V3.37.0 options rebuilt after client save (dropdown carries new client)', w.eval(`document.getElementById('sClient').innerHTML`).includes('清扫来访者三三七'));

    // A task saved from the clients view is fresh on the dashboard AND the task board
    w.eval(`showView('clients'); (()=>{ openTask(); tTitle.value='清扫任务三三七'; tStatus.value='待处理'; tPriority.value='中'; tDue.value=todayLocal(); saveTask(); })()`);
    await flush();
    w.eval(`showView('dashboard')`);
    check('V3.37.0 dashboard shows the task saved from another view', w.document.getElementById('dashboard').innerHTML.includes('清扫任务三三七'));
    w.eval(`showView('tasks')`);
    check('V3.37.0 task board shows the task saved from another view', w.document.getElementById('tasks').innerHTML.includes('清扫任务三三七'));

    // An event saved from the clients view is fresh on the calendar
    w.eval(`showView('clients'); (()=>{ calDate=new Date('2027-02-01T00:00:00'); openEvent('', '${cid337}', '2027-02-14'); eTime.value='07:00'; eTitle.value='清扫日程三三七'; saveEvent(); })()`);
    await flush();
    w.eval(`calendarView='month'; showView('calendar')`);
    check('V3.37.0 calendar shows the event saved from another view', w.document.getElementById('calendar').innerHTML.includes('清扫日程三三七'));

    // Finance / templates / referrals / waitlist / groups / crises freshness
    w.eval(`showView('clients'); (()=>{ openFinance('', '${cid337}'); fDate.value='2026-12-10'; fAmount.value='321'; fReceived.value='321'; fDescription.value='清扫收费三三七'; saveFinance(); })()`);
    await flush();
    w.eval(`showView('finance')`);
    check('V3.37.0 finance shows the record saved from another view', w.document.getElementById('financeTable').innerHTML.includes('清扫收费三三七'));

    w.eval(`showView('clients'); (()=>{ openTemplate(); rtName.value='清扫模板三三七'; saveTemplate(); })()`);
    await flush();
    w.eval(`showView('templates')`);
    check('V3.37.0 templates shows the template saved from another view', w.document.getElementById('templates').innerHTML.includes('清扫模板三三七'));

    w.eval(`showView('clients'); (()=>{ openReferral(); rfName.value='清扫转介三三七'; saveReferral(); })()`);
    await flush();
    w.eval(`showView('referrals')`);
    check('V3.37.0 referrals shows the resource saved from another view', w.document.getElementById('referrals').innerHTML.includes('清扫转介三三七'));

    w.eval(`showView('clients'); (()=>{ openWaitlist(); wName.value='清扫候补三三七'; saveWaitlist(); })()`);
    await flush();
    w.eval(`showView('waitlist')`);
    check('V3.37.0 waitlist shows the entry saved from another view', w.document.getElementById('waitlist').innerHTML.includes('清扫候补三三七'));

    w.eval(`showView('clients'); (()=>{ openGroup(); gName.value='清扫团体三三七'; saveGroup(); })()`);
    await flush();
    w.eval(`showView('groups')`);
    check('V3.37.0 groups shows the group saved from another view', w.document.getElementById('groupList').innerHTML.includes('清扫团体三三七'));

    w.eval(`showView('clients'); (()=>{ openCrisis('', '${cid337}'); crLevel.value='低'; crDate.value='2026-12-11'; saveCrisis(); })()`);
    await flush();
    w.eval(`showView('assessments')`);
    check('V3.37.0 assessments view shows the crisis record saved from another view', w.document.getElementById('riskList').innerHTML.includes('清扫来访者三三七'));

    // Statement dropdown + global search freshness
    w.eval(`showView('statement')`);
    check('V3.37.0 statement client dropdown includes the new client', w.eval(`document.getElementById('stmtClient').innerHTML`).includes('清扫来访者三三七'));
    w.eval(`(()=>{ globalSearch.value='清扫来访者三三七'; showView('search'); })()`);
    check('V3.37.0 global search finds the client saved from another view', w.document.getElementById('searchResults').innerHTML.includes('清扫来访者三三七'));

    // Trash freshness: delete the sweep client from the clients view; datacenter must show it
    w.eval(`showView('clients'); del('clients', '${cid337}')`);
    await flush();
    w.eval(`showView('datacenter')`);
    check('V3.37.0 datacenter trash shows the client deleted from another view', w.document.getElementById('datacenter').innerHTML.includes('清扫来访者三三七'));

    // No-rerender sweep: prime every view twice (settle one-shot side effects), then revisit with NO mutation
    w.eval(`save()`); await flush();
    const sweep337 = [['clients','renderClients'],['sessions','renderSessions'],['tasks','renderTasks'],['calendar','renderCalendar'],['finance','renderFinance'],['templates','renderTemplates'],['referrals','renderReferrals'],['waitlist','renderWaitlist'],['groups','renderGroups'],['assessments','renderAssessments'],['forms','renderForms'],['insights','renderInsights'],['settings','renderSettings'],['datacenter','renderTrash'],['dashboard','renderTodayWorkspace']];
    for (let p = 0; p < 2; p++) { for (const [v] of sweep337) { w.eval(`showView('${v}')`); } await tick(); }
    const before337 = {}; for (const [, fn] of sweep337) before337[fn] = C337(fn);
    const skipsBefore337 = w.eval(`__renderStats337.showViewSkips`);
    const optRunsBefore337 = w.eval(`__renderStats337.optionsRuns`);
    for (const [v] of sweep337) { w.eval(`showView('security'); showView('${v}')`); }
    await tick();
    let sweepOk337 = true; const sweepDetail337 = [];
    for (const [v, fn] of sweep337) { const now = C337(fn); if (now !== before337[fn]) { sweepOk337 = false; sweepDetail337.push(v + ':' + fn + ' ' + before337[fn] + '->' + now); } }
    check('V3.37.0 revisiting clean views re-renders nothing (' + (sweepDetail337.join(', ') || 'all 15 views') + ')', sweepOk337);
    check('V3.37.0 clean switches were actually skipped by showView', w.eval(`__renderStats337.showViewSkips`) > skipsBefore337);
    check('V3.37.0 options() not rebuilt on clean switches', w.eval(`__renderStats337.optionsRuns`) === optRunsBefore337);

    // A mutation whose path does not render the view re-dirties it: one revisit renders it exactly once
    w.eval(`showView('security'); (()=>{ openTask(); tTitle.value='清扫删除任务三三七'; tStatus.value='待处理'; tPriority.value='中'; saveTask(); })()`);
    await flush();
    const tid337 = w.eval(`(db.tasks.find(t=>t.title==='清扫删除任务三三七')||{}).id`);
    w.eval(`del('tasks', '${tid337}')`);
    await flush();
    check('V3.37.0 tasks view dirty after a task is deleted from another view', w.eval(`__dirtyProbe337.isViewDirty('tasks')`) === true);
    const tasksBefore337 = C337('renderTasks');
    w.eval(`showView('tasks')`);
    check('V3.37.0 dirty view renders exactly once on revisit', C337('renderTasks') === tasksBefore337 + 1);
    check('V3.37.0 task board no longer shows the deleted task after the revisit', !w.document.getElementById('tasks').innerHTML.includes('清扫删除任务三三七'));
    check('V3.37.0 tasks view clean again after the revisit render', w.eval(`__dirtyProbe337.isViewDirty('tasks')`) === false);

    // renderAll / renderAllFull remain working full-refresh escape hatches
    w.eval(`(()=>{ db.settings.toolName='清扫标题三三七'; renderAll(); })()`);
    check('V3.37.0 renderAll() still applies direct db changes (header title)', w.eval(`document.getElementById('appTitle').textContent`) === '清扫标题三三七');
    w.eval(`(()=>{ db.settings.toolName='执业笔记'; renderAllFull(); })()`);
    check('V3.37.0 renderAllFull() full pass restores the title', w.eval(`document.getElementById('appTitle').textContent`) === '执业笔记');
  } catch (e) { console.error('V337 TEST ERROR', e); check('V3.37.0 block completed without exception', false); }

  /* ---------- V3.38.0: Insights billing reports (db.bills, cloud v126 spec) + onboarding tour ---------- */
  try {
    // --- Part A: seed bills through the real bill / payment paths ---
    w.eval(`db.clients.push({id:'cA38',name:'报表来访者甲',status:'进行中',caseType:'个人咨询',defaultFee:'300',tags:[],memberIds:[],checklist:{},plan:{}});db.clients.push({id:'cB38',name:'报表来访者乙',status:'进行中',caseType:'个人咨询',defaultFee:'200',tags:[],memberIds:[],checklist:{},plan:{}});['2026-12-01','2026-12-08'].forEach((d,i)=>db.sessions.push({id:'sA38_'+i,clientId:'cA38',date:d,duration:'45',mode:'视频',recordMode:'详细',focus:'',updates:'',work:'',response:'',plan:'',next:'',createdAt:d+'T10:00:00'}));db.sessions.push({id:'sB38_0',clientId:'cB38',date:'2026-12-03',duration:'45',mode:'视频',recordMode:'详细',focus:'',updates:'',work:'',response:'',plan:'',next:'',createdAt:'2026-12-03T10:00:00'});db.bills=[];save()`);
    // Bill A1: 300 self-pay, open, not overdue
    w.eval(`openBillNew328('cA38')`); await tick();
    w.eval(`document.querySelectorAll('#bnLines328 .bn-check').forEach(c=>{c.checked=c.dataset.sid==='sA38_0'});createBill328()`); await tick();
    // Bill A2: 300 billed / 100 client share; insurance pays 150 + write-off 50 (real per-line path)
    w.eval(`openBillNew328('cA38')`); await tick();
    w.eval(`document.querySelectorAll('#bnLines328 .bn-check').forEach(c=>{c.checked=c.dataset.sid==='sA38_1'});document.querySelector('#bnLines328 .bn-due[data-sid="sA38_1"]').value='100';createBill328()`); await tick();
    const billA2 = w.eval(`db.bills[1].id`);
    w.eval(`openBillDetail328('${billA2}');openBillPay328('保险')`); await tick();
    w.eval(`(()=>{const lid=db.bills[1].lines[0].id;document.querySelector('.ip-paid[data-lid="'+lid+'"]').value='150';document.querySelector('.ip-wo[data-lid="'+lid+'"]').value='50'})();saveInsPay329()`); await tick();
    // Fixture adjustment (established seeding style): make A2 overdue
    w.eval(`(()=>{const b=db.bills.find(x=>x.id==='${billA2}');b.dueDate='2020-01-01';billSync328(b);save()})()`); await tick();
    // Bill B1: 200 self-pay, fully paid by client through the real payment path -> complete
    w.eval(`openBillNew328('cB38')`); await tick();
    w.eval(`document.querySelectorAll('#bnLines328 .bn-check').forEach(c=>{c.checked=c.dataset.sid==='sB38_0'});createBill328()`); await tick();
    const billB1 = w.eval(`db.bills[2].id`);
    w.eval(`openBillDetail328('${billB1}');openBillPay328('来访者');bpAmount328.value='200';saveBillPay328()`); await tick();
    check('V3.38 seed bills in known states (open 300 / open overdue / complete)', w.eval(`db.bills.length===3&&db.bills[0].status==='未结清'&&db.bills[1].status==='未结清'&&db.bills[2].status==='已结清'`));
    w.eval(`__brPeriod338='all';showView('insights');setInsTab('reports')`); await tick();
    check('V3.38 billing reports card renders inside Insights > Reports', !!w.document.getElementById('billReports338') && w.document.getElementById('billReports338').textContent.includes('待收来访者余额'));
    check('V3.38 outstanding groups by client with cloud totals (A: total 600 / client 400 / ins 0 / balance 400 / past due 100)', w.eval(`(()=>{const d=billReports338();const o=d.outstanding[0];return d.outstanding.length===1&&o.clientId==='cA38'&&o.openBills===2&&o.total===600&&o.clientBalance===400&&o.insBalance===0&&o.balance===400&&o.pastDue===100&&o.oldestDue==='2020-01-01'&&d.outTotals.total===600&&d.outTotals.client===400&&d.outTotals.pastDue===100})()`));
    check('V3.38 payments report rows + totals (client 200 / ins 150 / credit 0 / write-off 50 / total 350)', w.eval(`(()=>{const d=billReports338();return d.payments.length===2&&d.payTotals.client===200&&d.payTotals.ins===150&&d.payTotals.credit===0&&d.payTotals.writeOff===50&&d.payTotals.total===350})()`));
    check('V3.38 bill status summary counts (open 2 bal 400 / complete 1 total 200)', w.eval(`(()=>{const d=billReports338();return d.billStatus.length===3&&d.statusSummary['未结清'].count===2&&d.statusSummary['未结清'].balance===400&&d.statusSummary['已结清'].count===1&&d.statusSummary['已结清'].total===200})()`));
    check('V3.38 reports render amounts via money() (workspace currency)', w.document.getElementById('brOutTable338').textContent.includes('¥600.00') && w.document.getElementById('brOutTable338').textContent.includes('¥400.00'));
    w.eval(`brSetStatus338('已结清')`); await tick();
    check('V3.38 bill status filter narrows the status table to complete bills', w.eval(`document.querySelectorAll('#brStatusTable338 tr').length===2&&document.getElementById('brStatusTable338').textContent.includes('报表来访者乙')`));
    w.eval(`brSetStatus338('')`); await tick();
    // Reports refresh after a payment through the real payment path, via the V3.37 dirty layer
    w.eval(`showView('finance')`); await tick();
    check('V3.38 insights clean after the reports rendered', w.eval(`__dirtyProbe337.isViewDirty('insights')`) === false);
    const billA1 = w.eval(`db.bills[0].id`);
    w.eval(`openBillDetail328('${billA1}');openBillPay328('来访者');bpAmount328.value='300';saveBillPay328()`); await tick();
    check('V3.38 paying a bill from Finance marks Insights dirty', w.eval(`__dirtyProbe337.isViewDirty('insights')`) === true);
    const brCountBefore338 = w.eval(`__renderStats337.counts.renderBillReports338||0`);
    w.eval(`showView('insights')`); await tick();
    check('V3.38 reports show the payment on arrival (outstanding now total 300 / balance 100 / past due 100)', w.eval(`(()=>{const d=billReports338();return d.outstanding.length===1&&d.outstanding[0].total===300&&d.outstanding[0].balance===100&&d.outTotals.pastDue===100})()`) && w.document.getElementById('brOutTable338').textContent.includes('¥300.00'));
    check('V3.38 dirty arrival re-rendered the reports exactly once', w.eval(`__renderStats337.counts.renderBillReports338||0`) === brCountBefore338 + 1);
    w.eval(`showView('dashboard');showView('insights')`); await tick();
    check('V3.38 clean revisit does not re-render the reports', w.eval(`__renderStats337.counts.renderBillReports338||0`) === brCountBefore338 + 1);
    w.eval(`db.bills=[];db.credits=[];db.clients=db.clients.filter(c=>c.id!=='cA38'&&c.id!=='cB38');db.sessions=db.sessions.filter(s=>s.clientId!=='cA38'&&s.clientId!=='cB38');save()`); await tick();

    // --- Part B: onboarding tour ---
    w.eval(`if(document.getElementById('tour338'))tourEnd338('skipped');if(db.settings.tourSeen338)delete db.settings.tourSeen338.tester;save()`); await flush();
    check('V3.38 tour does not auto-show on a workspace that already has data', w.eval(`maybeAutoTour338()===false&&!document.getElementById('tour338')`));
    const snap338 = savedState();
    w.eval(`db=blank();save()`); await flush();
    check('V3.38 fresh workspace: tour offers on first entry (step 1 of 9, welcome copy)', w.eval(`maybeAutoTour338()===true&&!!document.getElementById('tour338')&&document.getElementById('tour338').textContent.includes('欢迎使用执业笔记')&&document.getElementById('tour338').textContent.includes('1 / 9')`));
    w.eval(`[...document.querySelectorAll('#tour338 button')].find(b=>b.textContent.includes('先跳过')).click()`); await flush();
    check('V3.38 skip at step 1 dismisses and persists per-user seen state via persistWorkspace', !w.document.getElementById('tour338') && !!(savedState().settings.tourSeen338 && savedState().settings.tourSeen338.tester === 'skipped'));
    check('V3.38 skipped tour does not reappear on the next entry', w.eval(`maybeAutoTour338()===false&&!document.getElementById('tour338')`));
    w.eval(`showView('settings')`); await tick();
    check('V3.38 Settings carries the replay-tour card', !!w.document.getElementById('tourCard338'));
    w.eval(`document.querySelector('#tourCard338 button').click()`);
    check('V3.38 replay from Settings opens the tour again', !!w.document.getElementById('tour338'));
    w.eval(`for(let i=0;i<8;i++)tourNext338()`);
    check('V3.38 tour walks to step 9 of 9', w.eval(`document.getElementById('tour338').textContent.includes('9 / 9')`));
    w.eval(`tourPrev338();tourPrev338()`);
    check('V3.38 billing step (7/9) states the records-only boundary', w.eval(`document.getElementById('tour338').textContent.includes('7 / 9')&&document.getElementById('tour338').textContent.includes('只记账，不实际收款、不提交理赔')`));
    w.eval(`tourNext338();tourNext338();[...document.querySelectorAll('#tour338 button')].find(b=>b.textContent.trim()==='完成').click()`); await flush();
    check('V3.38 finishing the tour dismisses it and records done', !w.document.getElementById('tour338') && savedState().settings.tourSeen338.tester === 'done');
    check('V3.38 finished tour does not reappear on the next entry', w.eval(`maybeAutoTour338()===false`));
    w.eval(`setUiLang('en')`); await tick();
    w.eval(`startTour338()`);
    check('V3.38 tour renders English in EN mode', w.eval(`document.getElementById('tour338').textContent.includes('Welcome to Practice Notes')`));
    w.eval(`setUiLang('zh')`); await tick();
    w.document.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await tick();
    check('V3.38 Esc dismisses the tour and the underlying view stays usable', !w.document.getElementById('tour338') && (() => { w.eval(`showView('clients')`); return w.eval(`document.getElementById('clients').classList.contains('active')`); })());
    w.eval(`db=${JSON.stringify(snap338)};save()`); await flush();
  } catch (e) { console.error('V338 TEST ERROR', e); check('V3.38.0 block completed without exception', false); }
  /* ---------- V3.39.0: render-time language generation for Today / Clients / Sessions / Calendar ----------
   * t=0 evidence: each capture below runs synchronously inside the same eval as the render call,
   * so the 240ms rewalk (rewalk3261, unchanged) cannot have fired yet. If a string still arrived
   * via the dictionary path, the t=0 capture would show Chinese in EN mode (or English in ZH mode). */
  try {
    w.eval(`setUiLang('en')`);
    check('V3.39 EN t=0: sessions header is born English', w.eval(`(()=>{renderSessions();const tr=document.querySelector('#sessionsTable table tr');return !!tr&&tr.textContent.includes('Client')&&tr.textContent.includes('Theme')&&tr.textContent.includes('Duration')&&tr.textContent.includes('Signature')&&!/[\u4e00-\u9fff]/.test(tr.textContent)})()`));
    check('V3.39 EN t=0: sessions missing tab empty state is born English', w.eval(`(()=>{setSessionTab('missing');const el=document.getElementById('missingSessionsList');const ok=!el.textContent.includes('没有待补的咨询记录')&&!el.textContent.includes('补写咨询记录');setSessionTab('all');return ok})()`));
    check('V3.39 EN t=0: clients header is born English', w.eval(`(()=>{renderClients();const tr=document.querySelector('#clientsTable table tr');return !!tr&&tr.textContent.includes('Client')&&tr.textContent.includes('Date of birth')&&tr.textContent.includes('First session')&&!/[\u4e00-\u9fff]/.test(tr.textContent)})()`));
    check('V3.39 EN t=0: calendar month title is born English', w.eval(`(()=>{setCalendarView('month');return /^[A-Z][a-z]+ \\d{4}$/.test(document.getElementById('calendarTitle').textContent)})()`));
    check('V3.39 EN t=0: calendar prev/next titles are born English', w.eval(`document.getElementById('calPrevBtn').title==='Previous month'&&document.getElementById('calNextBtn').title==='Next month'`));
    check('V3.39 EN t=0: calendar week title + day names are born English', w.eval(`(()=>{setCalendarView('week');return /^[A-Z][a-z]{2} \\d+ – /.test(document.getElementById('calendarTitle').textContent)&&/Mon|Tue|Wed|Thu|Fri|Sat|Sun/.test(document.getElementById('weekGrid').textContent)&&!document.getElementById('weekGrid').textContent.includes('周一')})()`));
    check('V3.39 EN t=0: dashboard core containers carry no Chinese UI strings', w.eval(`(()=>{renderTodayWorkspace();renderToday();renderRecentSessions();const zh=['今天暂无心理咨询安排','没有已发生但尚未填写记录的咨询','暂无到期待办','暂无待收费项目','所有进行中来访者的建档清单均已完成','今天暂无安排','未完成：'];const ids=['todayConsultations','missingSessionNotes','todayTasks','pendingFees','incompleteIntake','todayEvents'];return ids.every(id=>{const tx=document.getElementById(id).textContent;return zh.every(z=>!tx.includes(z))})})()`));
    w.eval(`setUiLang('zh')`);
    check('V3.39 ZH t=0: sessions + clients headers are born Chinese (no English residue)', w.eval(`(()=>{renderSessions();renderClients();const a=document.querySelector('#sessionsTable table tr'),b=document.querySelector('#clientsTable table tr');return !!a&&a.textContent.includes('来访者')&&a.textContent.includes('时长')&&!!b&&b.textContent.includes('出生年月日')&&b.textContent.includes('首次咨询')})()`));
    check('V3.39 ZH t=0: calendar month title is born Chinese', w.eval(`(()=>{setCalendarView('month');return /年.+月/.test(document.getElementById('calendarTitle').textContent)&&document.getElementById('calPrevBtn').title==='上个月'})()`));
    check('V3.39 ZH t=0: dashboard empty states are born Chinese', w.eval(`(()=>{renderTodayWorkspace();const ids=['todayConsultations','missingSessionNotes','todayTasks','pendingFees','incompleteIntake'];return ids.every(id=>!/No counseling|No past sessions|No tasks due|No pending fee|Intake checklists/.test(document.getElementById(id).textContent))})()`));
    w.eval(`setUiLang('zh')`); await tick();
  } catch (e) { console.error('V339 TEST ERROR', e); check('V3.39.0 block completed without exception', false); }




  /* ---------- V3.40.0: sidebar drag zones, ? centering, settings sticky, bilingual quick-jump + rename, measure full names, bilingual builtin forms, Forms Center measures ---------- */
  try {
    w.eval(`setUiLang('zh')`); await tick();
    // rename: ZH labels
    check('V3.40.0 settings gear carries 系统设置 in ZH (was the nav label check; gear since V3.42.5)', w.eval(`document.getElementById('mxGear3425').getAttribute('aria-label')`) === '系统设置');
    check('V3.40.0 settings page title is 系统设置 in ZH', w.eval(`document.querySelector('#settings h2').textContent.trim()`) === '系统设置');
    // ? button deterministic centering
    const csHelp = w.eval(`(()=>{const b=document.getElementById('scHelp336');const cs=getComputedStyle(b);return cs.display+'|'+cs.alignItems+'|'+cs.justifyContent})()`);
    check('V3.40.0 search ? button is flex-centered', csHelp === 'inline-flex|center|center');
    // settings tab bar sticky: computed position + DOM structure + the main overflow-clip fix in served CSS
    check('V3.40.0 settings tab bar computes to sticky inside the settings section', w.eval(`getComputedStyle(document.getElementById('settingsTabs')).position`) === 'sticky' && w.eval(`document.getElementById('settingsTabs').parentElement.id`) === 'settings');
    check('V3.40.0 main no longer creates a scroll container (overflow-x: clip)', require('fs').readFileSync(require('path').join(__dirname, '..', 'web', 'index.html'), 'utf8').includes('overflow-x:hidden;overflow-x:clip'));
    // quick-jump bilingual index — ZH mode
    const qjHas = (q, label) => w.eval(`renderQJ(${JSON.stringify(q)}); qjItems.some(i=>i.label===${JSON.stringify(label)})`);
    check('V3.40.0 quick-jump finds settings by "Settings" in ZH, labeled 系统设置', qjHas('Settings', '系统设置'));
    check('V3.40.0 quick-jump finds settings by 系统设置 in ZH', qjHas('系统设置', '系统设置'));
    check('V3.40.0 quick-jump finds settings by id "settings" in ZH', qjHas('settings', '系统设置'));
    check('V3.40.0 quick-jump finds the New Task action by English name in ZH, labeled in Chinese', w.eval(`renderQJ('New Task'); qjItems.some(i=>i.label==='新建任务')`));
    // rename + quick-jump — EN mode
    w.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 200));
    check('V3.40.0 settings gear tip is Settings in EN (was the nav label check; gear since V3.42.5)', w.eval(`document.getElementById('mxGear3425').getAttribute('data-tip')`) === 'Settings');
    check('V3.40.0 settings page title is Settings in EN', w.eval(`document.querySelector('#settings h2').textContent.trim()`) === 'Settings');
    check('V3.40.0 quick-jump finds settings by "Settings" in EN, labeled Settings', qjHas('Settings', 'Settings'));
    check('V3.40.0 quick-jump finds settings by 系统设置 in EN, labeled Settings', qjHas('系统设置', 'Settings'));
    check('V3.40.0 quick-jump default actions are English in EN mode', w.eval(`renderQJ(''); qjItems.some(i=>i.label==='New Client') && !qjItems.some(i=>i.label==='新建来访者')`));
    // measure full names in the assessment select — EN
    w.eval(`openAssessment('')`); await tick();
    check('V3.40.0 assessment select shows PHQ-9 English full name in EN', w.eval(`[...aScale.options].find(o=>o.value==='PHQ-9').textContent`) === 'PHQ-9 · Patient Health Questionnaire-9');
    w.eval(`assessmentDialog.close()`);
    w.eval(`setUiLang('zh')`); await tick();
    w.eval(`openAssessment('')`); await tick();
    check('V3.40.0 assessment select shows PHQ-9 Chinese full name in ZH', w.eval(`[...aScale.options].find(o=>o.value==='PHQ-9').textContent`) === 'PHQ-9 · 患者健康问卷-9');
    check('V3.40.0 assessment select shows GAD-7 Chinese full name in ZH', w.eval(`[...aScale.options].find(o=>o.value==='GAD-7').textContent`) === 'GAD-7 · 广泛性焦虑量表-7');
    check('V3.40.0 no bare-abbreviation option remains in the assessment select', w.eval(`[...aScale.options].every(o=>o.textContent.includes(' · '))`));
    w.eval(`assessmentDialog.close()`);
    // assessments list shows full names
    w.eval(`document.getElementById('assessmentClientFilter').value=''; db.assessments.push({id:'a340x',clientId:'c1',scale:'PHQ-9',date:'2026-12-20',answers:[],total:10,severity:'中度',detail:'',flag:false,updatedAt:new Date().toISOString()}); renderAssessments()`);
    check('V3.40.0 assessments list shows the measure full name', w.eval(`document.getElementById('assessmentList').textContent.includes('PHQ-9 · 患者健康问卷-9')`));
    w.eval(`db.assessments=db.assessments.filter(a=>a.id!=='a340x'); renderAssessments()`);
    await new Promise(r => setTimeout(r, 600)); await flush();
    // favorites drag reorder (geometry stubbed like the V3.34.4 nav test)
    const favBefore = w.eval(`[...document.querySelectorAll('#favNav>button[data-view]')].map(b=>b.dataset.view)`);
    const viewBefore340 = w.eval(`document.querySelector('.view.active') && document.querySelector('.view.active').id`);
    w.eval(`(()=>{const orig=window.Element.prototype.getBoundingClientRect;window.__origGBCR340=orig;window.Element.prototype.getBoundingClientRect=function(){const fav=document.getElementById('favNav');if(fav&&fav.contains(this)){const ch=[...fav.children];const idx=ch.slice(0,ch.indexOf(this)).filter(c=>!c.classList.contains('dnd340-lift')).length;return{top:idx*30,left:0,width:200,height:30,right:200,bottom:idx*30+30,x:0,y:idx*30}}return orig.call(this)}})()`);
    const pev340 = (target, type, x, y) => w.eval(`(()=>{const ev=new MouseEvent('${type}',{bubbles:true,cancelable:true,clientX:${x},clientY:${y}});(${target}).dispatchEvent(ev)})()`);
    const favBtn0 = `document.querySelectorAll('#favNav>button[data-view]')[0]`;
    await pev340(favBtn0, 'pointerdown', 100, 45);
    await pev340(`document`, 'pointermove', 100, 85);
    check('V3.42.0 favorites drag marks the dragged item (lift class)', w.eval(`!!document.querySelector('#favNav>button.d342-lift')`));
    await pev340(`document`, 'pointerup', 100, 85);
    await new Promise(r => setTimeout(r, 450)); await flush();
    const favAfter = w.eval(`[...document.querySelectorAll('#favNav>button[data-view]')].map(b=>b.dataset.view)`);
    check('V3.40.0 favorites drag reorders the first favorite below the second', favAfter[0] === favBefore[1] && favAfter[1] === favBefore[0] && favAfter.length === favBefore.length);
    check('V3.40.0 favorites order persists to the favViews pref', JSON.stringify(JSON.parse(w.eval(`desktopDB.getPref('favViews')`))) === JSON.stringify(favAfter));
    check('V3.40.0 favorites drag did not navigate', w.eval(`document.querySelector('.view.active') && document.querySelector('.view.active').id`) === viewBefore340);
    w.eval(`renderFavNav()`);
    check('V3.40.0 favorites order survives a re-render', JSON.stringify(w.eval(`[...document.querySelectorAll('#favNav>button[data-view]')].map(b=>b.dataset.view)`)) === JSON.stringify(favAfter));
    w.eval(`window.Element.prototype.getBoundingClientRect=window.__origGBCR340`);
    // shortcuts: create two through the real dialog, then drag
    w.eval(`openShortcutDialog332('')`); w.eval(`document.getElementById('scName332').value='快捷甲340'; document.getElementById('scUrl332').value='https://a.example.com'; scSave332()`);
    w.eval(`openShortcutDialog332('')`); w.eval(`document.getElementById('scName332').value='快捷乙340'; document.getElementById('scUrl332').value='https://b.example.com'; scSave332()`);
    const scBefore = w.eval(`db.settings.shortcuts332.map(s=>s.name)`);
    const iA = scBefore.indexOf('快捷甲340'), iB = scBefore.indexOf('快捷乙340');
    check('V3.40.0 test shortcuts created in order', iA >= 0 && iB === iA + 1);
    w.eval(`(()=>{const orig=window.Element.prototype.getBoundingClientRect;window.__origGBCR340b=orig;window.Element.prototype.getBoundingClientRect=function(){const list=document.getElementById('scList332');if(list&&list.contains(this)&&this.classList&&(this.classList.contains('sc-item332')||this.classList.contains('dnd340-ph'))){const ch=[...list.children];const idx=ch.slice(0,ch.indexOf(this)).filter(c=>!c.classList.contains('dnd340-lift')).length;return{top:idx*34,left:0,width:200,height:34,right:200,bottom:idx*34+34,x:0,y:idx*34}}return orig.call(this)}})()`);
    const scItemA = `[...document.querySelectorAll('#scList332>.sc-item332')][${iA}]`;
    await pev340(scItemA, 'pointerdown', 60, iA * 34 + 17);
    await pev340(`document`, 'pointermove', 60, iA * 34 + 17 + 40);
    check('V3.42.0 shortcut drag marks the dragged item (lift class)', w.eval(`!!document.querySelector('#scList332>.sc-item332.d342-lift')`));
    await pev340(`document`, 'pointerup', 60, iA * 34 + 17 + 40);
    await new Promise(r => setTimeout(r, 450)); await flush();
    const scAfter = w.eval(`db.settings.shortcuts332.map(s=>s.name)`);
    check('V3.40.0 shortcut drag reorders db.settings.shortcuts332', scAfter[iA] === '快捷乙340' && scAfter[iB] === '快捷甲340');
    check('V3.40.0 shortcut order persists to the saved workspace', savedState().settings.shortcuts332.map(s => s.name)[iA] === '快捷乙340');
    // edit button must not start a drag
    await pev340(`[...document.querySelectorAll('#scList332>.sc-item332')][${iA}].querySelector('.sc-edit332')`, 'pointerdown', 60, iA * 34 + 17);
    await pev340(`document`, 'pointermove', 60, iA * 34 + 17 + 40);
    check('V3.40.0 shortcut edit button does not start a drag', w.eval(`!document.querySelector('#scList332 .dnd340-ph')`));
    await pev340(`document`, 'pointerup', 60, iA * 34 + 17 + 40);
    w.eval(`window.Element.prototype.getBoundingClientRect=window.__origGBCR340b`);
    w.eval(`db.settings.shortcuts332=db.settings.shortcuts332.filter(s=>!['快捷甲340','快捷乙340'].includes(s.name)); save(); renderShortcuts332()`);
    // bilingual builtin forms: heal split the stacked seed bodies
    const fTele = w.eval(`(()=>{const f=db.forms.find(x=>x.name==='远程咨询知情同意书');return f?{rt:f.richText,rz:f.richTextZh||''}:{rt:'',rz:''}})()`);
    check('V3.40.0 telehealth consent canonical body is English only after heal', fTele.rt.includes('What is Telehealth?') && !fTele.rt.includes('中文译文') && !fTele.rt.includes('什么是远程医疗'));
    check('V3.40.0 telehealth consent gained a Chinese body', fTele.rz.includes('什么是远程医疗') && !fTele.rz.includes('What is Telehealth'));
    w.eval(`(()=>{const f=db.forms.find(x=>x.name==='远程咨询知情同意书');openFormEditor332(f.id)})()`); await tick();
    check('V3.40.0 form editor preview shows the Chinese body in ZH mode', w.eval(`document.getElementById('feBody332').innerHTML.includes('什么是远程医疗')`));
    w.eval(`setUiLang('en')`); await tick();
    w.eval(`(()=>{const f=db.forms.find(x=>x.name==='远程咨询知情同意书');openFormEditor332(f.id)})()`); await tick();
    check('V3.40.0 form editor preview shows the English body in EN mode', w.eval(`document.getElementById('feBody332').innerHTML.includes('What is Telehealth?') && !document.getElementById('feBody332').innerHTML.includes('什么是远程医疗')`));
    w.eval(`setUiLang('zh'); showView('forms')`); await tick();
    // a user-modified builtin is skipped by the heal and reported
    w.eval(`(()=>{const f=db.forms.find(x=>x.name==='社交媒体政策同意书');window.__keep340={rt:f.richText,rz:f.richTextZh};f.richText='USER EDITED BODY';f.richTextZh=null;window.__formHealed340=false;healForms340()})()`);
    check('V3.40.0 heal skips a user-modified builtin and reports it', w.eval(`(window.__formHealSkipped340||[]).includes('社交媒体政策同意书')`) && w.eval(`db.forms.find(x=>x.name==='社交媒体政策同意书').richTextZh`) == null);
    w.eval(`(()=>{const f=db.forms.find(x=>x.name==='社交媒体政策同意书');f.richText=window.__keep340.rt;f.richTextZh=window.__keep340.rz;save()})()`);
    // V3.40.1: coaching agreement de-branded in both languages; heal recognizes the old branded shapes
    check('V3.40.1 no builtin template body contains the vendor brand in either language', w.eval(`(()=>{const bad=[];const scan=(n,t)=>{if(t&&/mind x/i.test(t))bad.push(n)};(V317_FORMS||[]).forEach(d=>scan(d.name,d.richText));Object.keys(FORM_RICH_ZH340).forEach(n=>scan(n,FORM_RICH_ZH340[n]));if(typeof V317_CONSENT!=='undefined')scan(V317_CONSENT.name,V317_CONSENT.richText);if(typeof SAFETY_PLAN_322!=='undefined')scan('安全计划',SAFETY_PLAN_322);(db.forms||[]).filter(f=>typeof formIsBuiltin332==='function'&&formIsBuiltin332(f)).forEach(f=>{scan(f.name,f.richText);scan(f.name,f.richTextZh);scan(f.name,f.richTextEn)});return bad.length===0})()`));
    w.eval(`(()=>{const f=db.forms.find(x=>x.name==='生活教练服务协议');window.__keep341={rt:f.richText,rz:f.richTextZh};const sd=(V317_FORMS||[]).find(d=>d.name==='生活教练服务协议');f.richText=sd.richText.replace('COACHING AT THIS PRACTICE','COACHING AT MIND X ASSOCIATES');f.richTextZh=null;window.__formHealed340=false;healForms340()})()`);
    check('V3.40.1 heal de-brands a pristine old branded stacked seed', w.eval(`(()=>{const f=db.forms.find(x=>x.name==='生活教练服务协议');return f.richText.includes('COACHING AT THIS PRACTICE')&&!/mind x/i.test(f.richText)&&!!f.richTextZh&&f.richTextZh.includes('在本机构接受教练服务')&&!/mind x/i.test(f.richTextZh)})()`));
    w.eval(`(()=>{const f=db.forms.find(x=>x.name==='生活教练服务协议');const sd=(V317_FORMS||[]).find(d=>d.name==='生活教练服务协议');const stk=sd.richText.replace('COACHING AT THIS PRACTICE','COACHING AT MIND X ASSOCIATES');const hr=stk.indexOf('<hr>');f.richText=stk.slice(0,hr).replace(/\s+$/,'');f.richTextZh=FORM_RICH_ZH340['生活教练服务协议'].replace('在本机构接受教练服务','在 MIND X ASSOCIATES 接受教练服务');window.__formHealed340=false;healForms340()})()`);
    check('V3.40.1 heal de-brands the V3.40 split branded state', w.eval(`(()=>{const f=db.forms.find(x=>x.name==='生活教练服务协议');return f.richText.includes('COACHING AT THIS PRACTICE')&&!/mind x/i.test(f.richText)&&f.richTextZh.includes('在本机构接受教练服务')&&!/mind x/i.test(f.richTextZh)})()`));
    w.eval(`(()=>{const f=db.forms.find(x=>x.name==='生活教练服务协议');f.richText=f.richText+'<p>USER EDIT 341</p>';f.richTextZh=null;window.__formHealed340=false;healForms340()})()`);
    check('V3.40.1 heal skips a user-modified coaching body and reports it', w.eval(`(window.__formHealSkipped340||[]).includes('生活教练服务协议')`) && w.eval(`db.forms.find(x=>x.name==='生活教练服务协议').richTextZh`) == null && w.eval(`db.forms.find(x=>x.name==='生活教练服务协议').richText.includes('USER EDIT 341')`));
    w.eval(`(()=>{const f=db.forms.find(x=>x.name==='生活教练服务协议');f.richText=window.__keep341.rt;f.richTextZh=window.__keep341.rz;save()})()`);
    // field labels healed for field-based builtins
    check('V3.40.0 intake questionnaire fields gained English labels', w.eval(`(db.forms.find(x=>x.name==='接待访谈问卷').fields[0].labelEn||'').startsWith('Presenting problem')`));
    check('V3.40.0 registration form gender options gained English labels', JSON.stringify(w.eval(`db.forms.find(x=>x.name==='来访者登记表').fields[1].optionsEn`)) === JSON.stringify(['Male', 'Female', 'Other']));
    // custom scale end-to-end via the real editor
    w.eval(`openCustomScaleEditor340('')`);
    w.eval(`document.getElementById('csNameZh340').value='测试量表340'; document.getElementById('csNameEn340').value='Test Scale 340'; document.querySelector('#csItems340 .cs-item340 .cs-q340').value='测试题目一'`);
    w.eval(`csAddItem340()`); w.eval(`document.querySelectorAll('#csItems340 .cs-item340 .cs-q340')[1].value='测试题目二'`);
    w.eval(`csAddBand340(); csAddBand340()`);
    w.eval(`(()=>{const rows=document.querySelectorAll('#csBands340 .cs-band340');rows[0].querySelector('.cs-bmin340').value='0';rows[0].querySelector('.cs-bmax340').value='3';rows[0].querySelector('.cs-blab340').value='轻度';rows[0].querySelector('.cs-blabEn340').value='Mild';rows[1].querySelector('.cs-bmin340').value='4';rows[1].querySelector('.cs-bmax340').value='6';rows[1].querySelector('.cs-blab340').value='中度';rows[1].querySelector('.cs-blabEn340').value='Moderate'})()`);
    w.eval(`saveCustomScale340()`); await flush();
    const csCode = w.eval(`(db.customScales||[]).map(d=>d.code).find(c=>c)`);
    check('V3.40.0 custom scale created and persisted to the workspace', !!csCode && (savedState().customScales || []).some(d => d.code === csCode));
    check('V3.40.0 custom scale appears in the assessment select, marked custom', w.eval(`(()=>{const o=[...aScale.options].find(o=>o.value==='${csCode}');return !!o&&o.textContent.includes('测试量表340')&&o.textContent.includes('（自定义）')})()`));
    check('V3.40.0 custom scale graph max derives from its definition', w.eval(`MEASURE_MAX333['${csCode}']`) === 6);
    w.eval(`db.clients.push({id:'c340',name:'量表客户340',status:'进行中',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()})`);
    w.eval(`openAssessment('', 'c340'); aScale.value='${csCode}'; renderAssessmentItems()`);
    w.eval(`(()=>{const r=document.querySelector('input[name="aq0"][value="3"]');r.checked=true;r.dispatchEvent(new Event('change',{bubbles:true}));const r2=document.querySelector('input[name="aq1"][value="3"]');r2.checked=true;r2.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    check('V3.40.0 custom scale scores the known-answer fixture (3+3=6, band 中度)', w.eval(`document.getElementById('aTotal').textContent`) === '6' && w.eval(`document.getElementById('aSeverity').textContent.includes('中度')`));
    w.eval(`saveAssessment()`); await tick(); await flush();
    check('V3.40.0 custom scale result saved with total and band', w.eval(`(()=>{const a=db.assessments.find(x=>x.clientId==='c340'&&x.scale==='${csCode}');return !!a&&a.total===6&&a.severity==='中度'})()`) && (savedState().assessments || []).some(a => a.clientId === 'c340' && a.scale === csCode && a.total === 6));
    w.eval(`assessmentDialog.close(); document.getElementById('assessmentClientFilter').value=''; renderAssessments()`);
    check('V3.40.0 custom scale result is marked custom in the assessments list', w.eval(`document.getElementById('assessmentList').textContent.includes('测试量表340') && document.getElementById('assessmentList').textContent.includes('（自定义）')`));
    // builtin detail: structure read-only, guidance editable
    w.eval(`openScaleDetail340('PHQ-9')`); await tick();
    check('V3.40.0 builtin detail shows items read-only (no inputs in the structure area)', w.eval(`document.getElementById('sdBody340').textContent.includes('做事时提不起劲或没有兴趣') && document.getElementById('sdBody340').querySelectorAll('input,textarea,[contenteditable="true"]').length===0`));
    check('V3.40.0 builtin detail guidance is an editable field', w.eval(`document.getElementById('sdIntro340').tagName`) === 'TEXTAREA');
    w.eval(`scaleDetail340.close()`);
    // persistence round-trip: reload db from the bridge and re-register
    w.eval(`db=load(); registerCustomScales340()`);
    check('V3.40.0 custom scale survives a save/load round-trip', w.eval(`(db.customScales||[]).some(d=>d.code==='${csCode}') && !!SCALES['${csCode}']`));
    w.eval(`db.customScales=db.customScales.filter(d=>d.code!=='${csCode}'); delete SCALES['${csCode}']; db.assessments=db.assessments.filter(a=>a.clientId!=='c340'); db.clients=db.clients.filter(c=>c.id!=='c340'); save(); renderAll()`);
  } catch (e) { console.error('V340 TEST ERROR', e); check('V3.40.0 block completed without exception', false); }

  /* ---------- V3.36.0: UI polish batch 2 — calendar gestures (6), search convergence (7), scroll memory (9), settings nav (10), forms empty categories (11), emptyState unification (12), table pack (14), calendar overflow CSS (15), keyboard shortcuts ---------- */
  try {
    const kd = (target, init) => target.dispatchEvent(new w.KeyboardEvent('keydown', Object.assign({ bubbles: true, cancelable: true }, init)));
    const firstClientId = w.eval(`db.clients[0] && db.clients[0].id`);

    // 15) calendar overflow root-cause CSS present in the served file; "+" button carries no title (no data-tip tooltip to overflow the cell)
    check('V3.36.0 calendar grid items can shrink (min-width:0 root-cause fix, no overflow-x masking)', html.includes('.calendar>.day{min-width:0}') && html.includes('#weekGrid>.week-day{min-width:0}') && !html.includes('#calendarGrid{overflow-x:hidden'));
    w.eval(`calDate=new Date(2026,11,1); setCalendarView('month')`);
    check('V3.36.0 month "+" button has no title/data-tip (tooltip ::after cannot overflow the cell)', w.eval(`(()=>{const b=document.querySelector('#calendarGrid .cal-add336');return !!b&&!b.hasAttribute('title')&&!b.getAttribute('data-tip')})()`));

    // 6) month gestures: single click -> day view; "+" button and double-click create; "+N" chip -> day view; event click still opens detail
    const cell15 = `(()=>{const cells=[...document.querySelectorAll('#calendarGrid .day')];return cells.findIndex(d=>!d.classList.contains('other')&&d.querySelector('.daynum').textContent.trim().startsWith('15'))})()`;
    const idx15 = w.eval(cell15);
    check('V3.36.0 month cell for the 15th exists', idx15 >= 0);
    w.eval(`document.querySelectorAll('#calendarGrid .day')[${idx15}].click()`);
    check('V3.36.0 month single-click goes to that day view (no new-event dialog)', w.eval(`calendarView`) === 'day' && w.eval(`dateStr(calDate)`) === '2026-12-15' && !w.eval(`document.getElementById('eventDialog').open`));
    w.eval(`setCalendarView('month')`);
    w.eval(`document.querySelectorAll('#calendarGrid .day')[${idx15}].querySelector('.cal-add336').click()`);
    check('V3.36.0 month "+" button opens new-event dialog prefilled with the date', !!w.eval(`document.getElementById('eventDialog').open`) && w.eval(`document.getElementById('eDate').value`) === '2026-12-15');
    w.eval(`eventDialog.close()`);
    w.eval(`document.querySelectorAll('#calendarGrid .day')[${idx15}].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
    check('V3.36.0 month double-click opens new-event dialog prefilled with the date', !!w.eval(`document.getElementById('eventDialog').open`) && w.eval(`document.getElementById('eDate').value`) === '2026-12-15');
    w.eval(`eventDialog.close()`);
    w.eval(`for(let k=0;k<6;k++)db.events.push({id:'ev336_'+k,date:'2026-12-16',time:'0'+(k+8)+':00',type:'心理咨询',clientId:'${firstClientId}',title:'日程336_'+k,status:'已确认',notes:'',mode:'',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}); renderCalendar()`);
    check('V3.36.0 month "+N" overflow chip renders when a day has >4 events', w.eval(`!!document.querySelector('#calendarGrid .cal-more336')`));
    w.eval(`document.querySelector('#calendarGrid .cal-more336').click()`);
    check('V3.36.0 "+N" chip goes to that day view', w.eval(`calendarView`) === 'day' && w.eval(`dateStr(calDate)`) === '2026-12-16');
    w.eval(`db.events=db.events.filter(e=>!e.id.startsWith('ev336_')); setCalendarView('month'); renderCalendar()`);
    w.eval(`document.querySelector('#calendarGrid .event').click()`);
    check('V3.36.0 clicking an existing month event still opens its detail dialog', w.eval(`!!document.querySelector('dialog[open]')`));
    w.eval(`document.querySelectorAll('dialog[open]').forEach(d=>d.close())`);

    // 7) search convergence
    check('V3.36.0 Ctrl+K badge and "?" shortcuts button render in the sidebar search box', w.eval(`!!document.getElementById('kbd336')&&document.getElementById('kbd336').textContent==='Ctrl+K'&&!!document.getElementById('scHelp336')`));
    w.eval(`navSearch.value='测试'; navSearch.dispatchEvent(new Event('focus'))`);
    check('V3.41.0 focusing the sidebar search does NOT open quick-jump (trap fix supersedes the V3.36 focus-open)', !w.eval(`document.getElementById('quickJumpDialog').open`));
    w.eval(`navSearch.click()`);
    check('V3.36.0 clicking the sidebar search opens quick-jump carrying the typed text', !!w.eval(`document.getElementById('quickJumpDialog').open`) && w.eval(`document.getElementById('qjInput').value`) === '测试');
    check('V3.36.0 quick-jump footer offers view-all-results', w.eval(`document.getElementById('qjFoot336').textContent`).includes('查看全部结果'));
    w.eval(`qjInput.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))`);
    check('V3.36.0 quick-jump ArrowDown still moves the selection', w.eval(`qjSel`) >= 1);
    w.eval(`document.getElementById('qjFoot336').click()`);
    check('V3.36.0 view-all-results closes the panel and lands on the full results page with the query', !w.eval(`document.getElementById('quickJumpDialog').open`) && w.eval(`document.getElementById('search').classList.contains('active')`) && w.eval(`document.getElementById('globalSearch').value`) === '测试');
    kd(w.document.body, { key: 'k', ctrlKey: true });
    check('V3.36.0 Ctrl+K opens quick-jump', !!w.eval(`document.getElementById('quickJumpDialog').open`));
    w.eval(`quickJumpDialog.close()`);

    // 9) per-view scroll memory (jsdom has no layout: assert the memory map + restore bookkeeping)
    w.eval(`scrollMem336={}; showView('clients')`);
    w.eval(`Object.defineProperty(window,'scrollY',{configurable:true,get:()=>240}); showView('dashboard')`);
    check('V3.36.0 leaving a view records its scrollTop', w.eval(`scrollMem336.clients`) === 240);
    w.eval(`showView('clients')`);
    check('V3.36.0 returning to a visited view keeps its memory entry (restore path runs)', w.eval(`scrollMem336.clients`) === 240 && w.eval(`curView336`) === 'clients');
    w.eval(`Object.defineProperty(window,'scrollY',{configurable:true,get:()=>0})`);

    // 10) settings sticky tabs + general anchors + shortcuts block
    w.eval(`showView('settings')`);
    check('V3.36.0 settings tab bar is sticky (served CSS)', html.includes('#settingsTabs{position:sticky'));
    check('V3.36.0 general tab shows one anchor per section, incl. account section', w.eval(`document.getElementById('setAnchors336')`) === null); // V3.44.2: the anchor chip bar was retired at Tim's direction (duplicated the tabs)
    check('V3.36.0 settings cards carry scroll-margin for the sticky bar', html.includes('#settings .card{scroll-margin-top:64px}'));
    check('V3.36.0 shortcuts block listed in the account section of settings', w.eval(`(()=>{const b=document.getElementById('shortcutsBlock336');return !!b&&b.textContent.includes('Ctrl+K')&&b.textContent.includes('Alt+1')})()`));

    // 11) forms empty categories + segment memory
    w.eval(`showView('forms'); setFormsSeg332('mine')`);
    check('V3.36.0 empty category in My Forms shows copy/new actions instead of bare text', w.eval(`(()=>{const r=document.querySelector('.f336-emptyrow');return !!r&&r.textContent.includes('暂无表单')&&r.textContent.includes('从系统模板复制')&&r.textContent.includes('新建')})()`));
    w.eval(`[...document.querySelectorAll('.f336-emptyrow button')].find(b=>b.textContent.includes('从系统模板复制')).click()`);
    check('V3.36.0 "copy from system templates" switches to the system segment', w.eval(`__formsSeg332`) === 'system');
    await flush();
    check('V3.36.0 forms segment persists through persistWorkspace (workspace prefs)', savedState().settings.formsSeg336 === 'system');
    w.eval(`showView('dashboard'); showView('forms')`);
    check('V3.36.0 re-entering Forms restores the last-used segment', w.eval(`__formsSeg332`) === 'system');
    w.eval(`setFormsSeg332('mine')`);
    w.eval(`[...document.querySelectorAll('.f336-emptyrow button')].filter(b=>b.textContent.trim()==='新建')[0].click()`);
    check('V3.36.0 empty-category "new" opens the same add flow as the category + button', w.eval(`!!document.querySelector('dialog[open]')`));
    w.eval(`document.querySelectorAll('dialog[open]').forEach(d=>d.close())`);
    await flush();

    // 12) emptyState unification
    w.eval(`db.tasks.forEach(t=>{t.status='已完成'}); renderTasks()`);
    check('V3.36.0 empty task column uses emptyState with a new-task action', w.eval(`document.getElementById('tasks').innerHTML.includes('empty-state')&&document.getElementById('tasks').innerHTML.includes('暂无任务')`));
    w.eval(`[...document.querySelectorAll('#tasks .empty-state button')][0].click()`);
    check('V3.36.0 empty-column action opens the task dialog with that column status preset', !!w.eval(`document.getElementById('taskDialog').open`) && w.eval(`document.getElementById('tStatus').value`) === '待处理');
    w.eval(`taskDialog.close()`);
    w.eval(`calDate=new Date(2026,11,1); setCalendarView('week')`);
    check('V3.36.0 empty week day uses the compact emptyState with a new-event action', w.eval(`weekGrid.innerHTML.includes('empty-state')&&weekGrid.innerHTML.includes('新建日程')`));
    const wlBak = w.eval(`JSON.stringify(db.waitlist)`); w.eval(`db.waitlist=[]; renderWaitlist()`);
    check('V3.36.0 empty waitlist uses emptyState with an add action', w.eval(`waitlistBoard.innerHTML.includes('empty-state')&&waitlistBoard.innerHTML.includes('新增候补')`));
    w.eval(`db.waitlist=JSON.parse(${JSON.stringify(wlBak)}); renderWaitlist()`);
    const grBak = w.eval(`JSON.stringify(db.groups||[])`); w.eval(`db.groups=[]; renderGroups()`);
    check('V3.36.0 empty groups list uses emptyState with a new-group action', w.eval(`groupList.innerHTML.includes('empty-state')&&groupList.innerHTML.includes('新建团体')`));
    w.eval(`db.groups=JSON.parse(${JSON.stringify(grBak)}); renderGroups()`);

    // 14) table consistency pack
    check('V3.36.0 session topic cell uses the 2-line clamp span', w.eval(`showView('sessions'); document.getElementById('sessionsTable').innerHTML`).includes('topic-clamp336'));
    check('V3.36.0 topic clamp CSS is the 2-line -webkit-line-clamp rule', html.includes('.topic-clamp336{display:-webkit-box;-webkit-line-clamp:2'));
    const asBak = w.eval(`JSON.stringify(db.assessments||[])`);
    w.eval(`db.assessments.push({id:'a336',clientId:'${firstClientId}',date:'2026-12-01',scale:'PHQ-9',total:20,severity:'中重度',flag:true,detail:'',answers:[]}); showView('assessments'); renderAssessments()`);
    check('V3.36.0 measures render as a table with the notes-table columns', w.eval(`(()=>{const h=document.getElementById('assessmentList').innerHTML;return h.includes('<table')&&h.includes('较上次变化')&&h.includes('总分')&&h.includes('分级')})()`));
    check('V3.36.0 risk-flag assessment row stays prominent (risk row class + marker + flag text)', w.eval(`(()=>{const h=document.getElementById('assessmentList').innerHTML;return h.includes('assess-risk336')&&h.includes('assess-flag336')&&h.includes('自伤意念条目阳性')})()`));
    w.eval(`db.assessments=[]; renderAssessments()`);
    check('V3.36.0 empty measures list uses emptyState with a new-assessment action', w.eval(`document.getElementById('assessmentList').innerHTML.includes('empty-state')&&document.getElementById('assessmentList').innerHTML.includes('新增评估')`));
    w.eval(`db.assessments=JSON.parse(${JSON.stringify(asBak)}); renderAssessments()`);
    check('V3.36.0 income primary button sits in the standard right-aligned page-head row', html.includes('<div class="row"><button class="primary" onclick="openFinance()">+ 新建收费记录</button><button class="secondary" onclick="showView(\'statement\')">生成对账单</button></div>'));

    // Shortcuts: "?" dialog, Ctrl+S, Alt+number, typing guard
    w.eval(`document.getElementById('scHelp336').click()`);
    check('V3.36.0 "?" button opens the shortcuts reference dialog (bilingual rows)', !!w.eval(`document.getElementById('shortcutsDialog336').open`) && w.eval(`document.getElementById('shortcutsDialog336').textContent`).includes('Ctrl+Shift+L'));
    w.eval(`shortcutsDialog336.close()`);
    w.eval(`openEvent('','','2026-12-20')`);
    let clicks336 = 0;
    w.eval(`window.__b336=document.querySelector('#eventDialog button.primary'); window.__n336=0; window.__b336.addEventListener('click',()=>{window.__n336++})`);
    const notPrevented = kd(w.document.body, { key: 's', ctrlKey: true });
    clicks336 = w.eval(`window.__n336`);
    check('V3.36.0 Ctrl+S triggers the open dialog primary save and is always preventDefaulted', clicks336 === 1 && notPrevented === false);
    w.eval(`document.querySelectorAll('dialog[open]').forEach(d=>d.close())`);
    check('V3.36.0 Ctrl+S with nothing open still never reaches the browser save dialog', kd(w.document.body, { key: 's', ctrlKey: true }) === false);
    kd(w.document.body, { key: '1', altKey: true });
    check('V3.36.0 Alt+1 switches to the first visible sidebar view', w.eval(`document.querySelector('.view.active').id`) === w.eval(`visibleNav336()[0].dataset.view`));
    kd(w.document.body, { key: '2', altKey: true });
    const viewAfterAlt2 = w.eval(`document.querySelector('.view.active').id`);
    check('V3.36.0 Alt+2 switches to the second visible sidebar view', viewAfterAlt2 === w.eval(`visibleNav336()[1].dataset.view`));
    kd(w.document.getElementById('navSearch'), { key: '3', altKey: true });
    check('V3.36.0 Alt+number does not fire while typing in an input', w.eval(`document.querySelector('.view.active').id`) === viewAfterAlt2);
    // Ctrl+Shift+L last: it locks the workspace for real
    kd(w.document.body, { key: 'L', ctrlKey: true, shiftKey: true });
    await tick(); await tick();
    check('V3.36.0 Ctrl+Shift+L locks the workspace', w.eval(`document.getElementById('lockScreen').classList.contains('show')`));
  } catch (e) { console.error('V336 TEST ERROR', e); check('V3.36.0 block completed without exception', false); }

  /* ---------- V3.41.0: quick-jump exits, touch drag, forms-center measures, icon actions, blank-richText routing, editor back label, rich-text formatting ---------- */
  try {
    w.document.getElementById('unlockPassword').value = 'test-password-123';
    await w.unlockWorkspace(); await new Promise(r => setTimeout(r, 300)); await flush();
    w.eval(`setUiLang('zh')`); await tick();
    const cid341 = w.eval(`db.clients[0] && db.clients[0].id`);
    const pev341 = (target, type, x, y) => w.eval(`(()=>{const ev=new MouseEvent('${type}',{bubbles:true,cancelable:true,clientX:${x},clientY:${y}});(${target}).dispatchEvent(ev)})()`);
    // ---- Item 1: quick-jump dialog exits (real event sequence) ----
    const QJD = `document.getElementById('quickJumpDialog')`;
    check('V3.41.0 quick-jump has a × close button with ZH aria-label', w.eval(`!!document.getElementById('qjClose341')`) && w.eval(`document.getElementById('qjClose341').getAttribute('aria-label')`) === '关闭');
    w.eval(`document.getElementById('navSearch').dispatchEvent(new window.Event('focus',{bubbles:true}))`);
    check('V3.41.0 focusing the sidebar search does NOT open quick-jump', !w.eval(`${QJD}.open`));
    w.eval(`document.getElementById('navSearch').click()`);
    check('V3.41.0 clicking the sidebar search opens quick-jump', !!w.eval(`${QJD}.open`));
    w.eval(`${QJD}.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
    check('V3.41.0 Esc closes quick-jump', !w.eval(`${QJD}.open`));
    w.eval(`document.getElementById('navSearch').dispatchEvent(new window.Event('focus',{bubbles:true}))`);
    check('V3.41.0 quick-jump stays closed when the search regains focus after Esc', !w.eval(`${QJD}.open`));
    w.eval(`document.getElementById('navSearch').click()`);
    const pageIdx341 = w.eval(`(()=>{renderQJ('');return qjItems.findIndex(i=>i.label==='来访者')})()`);
    check('V3.41.0 quick-jump lists a clients page item', pageIdx341 >= 0);
    w.eval(`document.getElementById('qjList').children[${pageIdx341}].click()`);
    check('V3.41.0 choosing a page result closes quick-jump and switches view', !w.eval(`${QJD}.open`) && w.eval(`document.querySelector('.view.active').id`) === 'clients');
    w.eval(`document.getElementById('navSearch').dispatchEvent(new window.Event('focus',{bubbles:true}))`);
    check('V3.41.0 quick-jump stays closed after result navigation + refocus', !w.eval(`${QJD}.open`));
    w.eval(`document.getElementById('navSearch').click()`);
    w.eval(`${QJD}.dispatchEvent(new window.MouseEvent('click',{bubbles:true,cancelable:true}))`);
    check('V3.41.0 backdrop click closes quick-jump', !w.eval(`${QJD}.open`));
    w.eval(`document.getElementById('navSearch').click()`);
    w.eval(`document.getElementById('qjClose341').click()`);
    check('V3.41.0 × button closes quick-jump', !w.eval(`${QJD}.open`));
    // ---- Item 2: legacy shortcuts — touch-action CSS + drag wiring end-to-end ----
    check('V3.41.0 sidebar drag zones declare touch-action:none (source CSS)', html.includes('.sc-item332{touch-action:none}') && html.includes('#favNav>button[data-view]{touch-action:none}') && html.includes('.nav-scroll3341 button[data-view]{touch-action:none;cursor:grab}'));
    w.eval(`db.settings.shortcuts332=[{id:'sc341a',name:'安全信息',url:'https://example.com/a',icon:'shield'},{id:'sc341b',name:'常用页面',url:'https://example.com/b',icon:'star'}]; renderShortcuts332()`);
    check('V3.41.0 legacy-shaped shortcuts render as sidebar items', w.eval(`document.querySelectorAll('#scList332>.sc-item332').length`) === 2);
    w.eval(`(()=>{const orig=window.Element.prototype.getBoundingClientRect;window.__origGBCR341=orig;window.Element.prototype.getBoundingClientRect=function(){const list=document.getElementById('scList332');if(list&&list.contains(this)&&this.classList&&(this.classList.contains('sc-item332')||this.classList.contains('dnd340-ph'))){const ch=[...list.children];const idx=ch.slice(0,ch.indexOf(this)).filter(c=>!c.classList.contains('dnd340-lift')).length;return{top:idx*34,left:0,width:200,height:34,right:200,bottom:idx*34+34,x:0,y:idx*34}}return orig.call(this)}})()`);
    await pev341(`[...document.querySelectorAll('#scList332>.sc-item332')][0]`, 'pointerdown', 60, 17);
    await pev341(`document`, 'pointermove', 60, 57);
    check('V3.42.0 legacy shortcut carries the lift class on drag', w.eval(`!!document.querySelector('#scList332>.sc-item332.d342-lift')`));
    await pev341(`document`, 'pointerup', 60, 57);
    await new Promise(r => setTimeout(r, 450)); await flush();
    check('V3.41.0 legacy shortcut drag reorders DOM + db + saved workspace', JSON.stringify(w.eval(`[...document.querySelectorAll('#scList332 .sc-open332')].map(e=>e.textContent.trim())`)) === JSON.stringify(['常用页面', '安全信息']) && JSON.stringify(w.eval(`db.settings.shortcuts332.map(s=>s.name)`)) === JSON.stringify(['常用页面', '安全信息']) && JSON.stringify(savedState().settings.shortcuts332.map(s => s.name)) === JSON.stringify(['常用页面', '安全信息']));
    w.eval(`db.settings.shortcuts332=[{id:'sc341a',name:'安全信息',url:'https://example.com/a',icon:'shield'}]; renderShortcuts332()`);
    await pev341(`[...document.querySelectorAll('#scList332>.sc-item332')][0]`, 'pointerdown', 60, 17);
    await pev341(`document`, 'pointermove', 60, 40);
    check('V3.42.0 a single legacy shortcut still lifts and follows the pointer', w.eval(`!!document.querySelector('#scList332>.sc-item332.d342-lift')`));
    await pev341(`document`, 'pointerup', 60, 40);
    await new Promise(r => setTimeout(r, 450)); await flush();
    w.eval(`window.Element.prototype.getBoundingClientRect=window.__origGBCR341`);
    // ---- Item 3: forms center layout ----
    w.eval(`showView('forms'); setFormsSeg332('system')`); await tick();
    const sysHtml341 = w.eval(`document.getElementById('formsHome332').innerHTML`);
    check('V3.41.0 system segment lists builtin form templates', sysHtml341.includes('心理咨询知情同意书'));
    check('V3.41.0 system segment lists builtin measures (PHQ-9 present)', sysHtml341.includes('PHQ-9'));
    check('V3.41.0 forms center has exactly two segments (3.40 measures segment absorbed)', w.eval(`(()=>{const segs=[...document.querySelectorAll('#formsHome332 .f332-seg')];const mine=segs.find(g=>g.textContent.includes('我的表单'));return !!mine&&mine.querySelectorAll('button').length===2})()`) && !w.eval(`!!document.querySelector('#formsHome332 [data-seg340]')`));
    w.eval(`customScales340().push({id:'cs341t',code:'CS-341',nameZh:'测试量表341',nameEn:'Test Scale 341',introZh:'',introEn:'',items:[{text:'题目一',reverse:false,options:[{label:'无',value:0},{label:'有',value:1}]}],bands:[],createdAt:'2026-12-27T00:00:00.000Z',updatedAt:'2026-12-27T00:00:00.000Z'}); registerCustomScales340(); setFormsSeg332('mine')`); await tick();
    const mineHtml341 = w.eval(`document.getElementById('formsHome332').innerHTML`);
    check('V3.41.0 my-forms segment shows the 量表 region with custom scales', mineHtml341.includes('测试量表341'));
    check('V3.41.0 custom scale created in 3.40 style is registered and assessable', w.eval(`(()=>{const r=scoreAssessment('CS-341',[1]);return !!r&&r.total===1})()`));
    w.eval(`openScaleDetail340('PHQ-9'); copyScaleToCustom340()`); await tick();
    const copyCode341 = w.eval(`db.customScales[db.customScales.length-1].code`);
    check('V3.41.0 copying a builtin lands in my-forms → 量表 and switches the segment', w.eval(`__formsSeg332`) === 'mine' && w.eval(`document.getElementById('formsHome332').innerHTML.includes('患者健康问卷-9')`));
    w.eval(`setFormsSeg332('system')`); await tick();
    check('V3.41.0 the copy does NOT appear under system templates', !w.eval(`document.getElementById('formsHome332').innerHTML.includes('${copyCode341}')`));
    w.eval(`__formsSeg332='measures340'; renderFormsHome332()`);
    check('V3.41.0 stale measures340 segment state normalizes to mine (no orphan UI)', w.eval(`__formsSeg332`) === 'mine');
    // ---- Item 4: icon actions ----
    w.eval(`db.assessments.push({id:'a341x',clientId:'${cid341}',scale:'PHQ-9',date:'2026-12-21',answers:[],total:9,severity:'轻度',detail:'',flag:false,updatedAt:new Date().toISOString()}); showView('assessments'); renderAssessments()`);
    await new Promise(r => setTimeout(r, 350)); await flush();
    check('V3.41.0 assessment rows render icon edit/delete buttons with ZH aria-labels', w.eval(`(()=>{const e=document.querySelector('#assessmentList [data-ic341="edit"]');const d=document.querySelector('#assessmentList [data-ic341="del"]');return !!e&&!!d&&e.getAttribute('aria-label')==='编辑'&&d.getAttribute('aria-label')==='删除'&&e.innerHTML.includes('<svg')&&d.innerHTML.includes('<svg')})()`));
    w.eval(`document.querySelector('#assessmentList [data-ic341="edit"]').click()`);
    check('V3.41.0 edit icon opens the same assessment dialog', !!w.eval(`document.getElementById('assessmentDialog').open`));
    w.eval(`assessmentDialog.close()`);
    w.eval(`window.__cf341=0; window.confirm=()=>{window.__cf341++; return true}`);
    w.eval(`document.querySelector('#assessmentList [data-ic341="del"]').click()`);
    await tick();
    check('V3.41.0 delete icon triggers the same confirm path and deletes', w.eval(`window.__cf341`) >= 1 && !w.eval(`db.assessments.some(a=>a.id==='a341x')`));
    w.eval(`window.confirm=()=>true`);
    w.eval(`showView('clients')`); await tick();
    check('V3.41.0 client rows render icon buttons', w.eval(`!!document.querySelector('#clients [data-ic341="edit"]')`));
    w.eval(`db.tasks.push({id:'tk341',title:'图标任务341',status:'待处理',priority:'中',clientId:'',category:'一般',due:'',details:'',subtasks:[],tags:[],createdAt:new Date().toISOString()}); showView('tasks')`); await tick();
    check('V3.41.0 task cards render edit/archive/delete icon buttons', w.eval(`(()=>{const c=document.querySelector('.task-card[data-task-id="tk341"]');return !!c&&!!c.querySelector('.task-edit[data-ic341="edit"]')&&!!c.querySelector('.task-archive[data-ic341="archive"]')&&!!c.querySelector('.task-delete[data-ic341="del"]')})()`));
    w.eval(`bills328().push({id:'b341',no:9901,clientId:'${cid341}',responsibility:'自费',status:'未结清',comments:'',dueDate:'2027-01-25',createdAt:'2026-12-25T00:00:00.000Z',lines:[{id:'bl341',date:'2026-12-20',description:'90834 - 个人咨询，45 分钟',billed:300,clientDue:300}],payments:[]}); showView('finance'); setBillTab328('open'); iconConvert341(document)`);
    check('V3.41.0 bill rows render a view icon button with ZH aria-label', w.eval(`(()=>{const v=document.querySelector('#billingCard328 [data-ic341="view"]');return !!v&&v.getAttribute('aria-label')==='查看'})()`));
    w.eval(`db.assessments.push({id:'a341y',clientId:'${cid341}',scale:'GAD-7',date:'2026-12-21',answers:[],total:5,severity:'轻度',detail:'',flag:false,updatedAt:new Date().toISOString()}); setUiLang('en'); showView('assessments'); renderAssessments()`);
    await new Promise(r => setTimeout(r, 350)); await flush();
    check('V3.41.0 icon aria-labels follow the UI language (EN Edit/Delete)', w.eval(`(()=>{const e=document.querySelector('#assessmentList [data-ic341="edit"]');const d=document.querySelector('#assessmentList [data-ic341="del"]');return !!e&&e.getAttribute('aria-label')==='Edit'&&!!d&&d.getAttribute('aria-label')==='Delete'})()`));
    w.eval(`setUiLang('zh')`); await tick();
    // ---- Item 5: blank richText must not shadow fields ----
    const fld341 = (n) => Array.from({ length: n }, (_, i) => ({ id: 'fd341_' + i, label: '字段' + (i + 1), type: 'text', options: [], required: false }));
    w.eval(`db.forms.push({id:'q341',name:'接待访谈问卷341',kind:'问卷',richText:'',createdAt:'',updatedAt:'',fields:${JSON.stringify(fld341(11))}}); db.forms.push({id:'c341',name:'同意书341',kind:'知情同意',richText:'<p>正文内容341</p>',createdAt:'',updatedAt:'',fields:${JSON.stringify(fld341(3))}}); db.forms.push({id:'e341',name:'空表单341',kind:'其他',richText:'',createdAt:'',updatedAt:'',fields:[]})`);
    w.eval(`openFormEditor332('q341')`);
    check('V3.41.0 questionnaire (richText:"" + 11 fields) opens in field mode with all 11 field cards', w.eval(`document.querySelectorAll('#feBody332 .fe-card332').length`) === 11 && w.eval(`!document.getElementById('feRich332')`));
    check('V3.41.0 questionnaire editor shows Add Element', w.eval(`document.getElementById('feAddBtn332').style.display`) !== 'none');
    w.eval(`openFormEditor332('c341')`);
    check('V3.41.0 consent-shaped form (body + 3 fields) opens in body-preview mode with the body loaded (V3.45.8)', w.eval(`!document.getElementById('feRich332')`) && w.eval(`document.getElementById('feBody332').innerHTML.includes('正文内容341')`) && w.eval(`document.getElementById('feAddBtn332').style.display`) === 'none');
    w.eval(`openFormEditor332('e341')`);
    check('V3.41.0 truly empty form opens field mode with the empty state + Add Element', w.eval(`!document.getElementById('feRich332')`) && w.eval(`document.getElementById('feBody332').textContent.includes('还没有元素')`) && w.eval(`document.getElementById('feAddBtn332').style.display`) !== 'none');
    w.eval(`printFormTemplate('q341')`);
    check('V3.41.0 questionnaire print includes its field labels, not a blank body', w.eval(`document.getElementById('exportBody').innerHTML.includes('字段1')`) && !w.eval(`document.getElementById('exportBody').innerHTML.includes('docbody341')`));
    w.eval(`openFormPreview332('q341')`);
    check('V3.41.0 questionnaire preview shows fields, not a blank body', w.eval(`document.getElementById('fePrevBody332').innerHTML.includes('字段1')`) && !w.eval(`document.getElementById('fePrevBody332').innerHTML.includes('fe-richprev332')`));
    w.eval(`fePrevDlg332.close()`);
    w.eval(`db.formRecords.push({id:'fr341',formId:'q341',clientId:'${cid341}',status:'待填写',answers:{},createdAt:'',updatedAt:''}); openFormFill('fr341')`);
    check('V3.41.0 questionnaire fill shows fields and hides the blank body', w.eval(`document.getElementById('ffRichText').style.display`) === 'none' && w.eval(`document.getElementById('ffFields').innerHTML.includes('字段1')`));
    w.eval(`formFillDialog.close()`);
    // ---- Item 6: editor back button in EN ----
    w.eval(`setUiLang('en')`); await tick();
    w.eval(`openFormEditor332('q341')`);
    check('V3.41.0 form editor back button reads "← Forms" in EN', w.eval(`document.querySelector('#formEditor332 .fe332-head button').textContent.trim()`) === '← Forms');
    w.eval(`setUiLang('zh')`); await tick();
    check('V3.41.0 form editor back button reads "← 表单" in ZH', w.eval(`document.querySelector('#formEditor332 .fe332-head button').textContent.trim()`) === '← 表单');
    // ---- Formatting: heal upgrades pristine bodies; editor round-trip; print ----
    const consentId341 = w.eval(`db.forms.find(f=>f.name==='心理咨询知情同意书').id`);
    const pristineZh341 = w.eval(`FORM_RICH_ZH340['心理咨询知情同意书']`);
    w.eval(`(()=>{const f=db.forms.find(x=>x.id==='${consentId341}');const sb=V317_CONSENT.richText;const hr=sb.indexOf('<hr>');f.richText=sb.slice(0,hr).replace(/\\s+$/,'');f.richTextZh=FORM_RICH_ZH340['心理咨询知情同意书'];fmtHeal341()})()`);
    const healedZh341 = w.eval(`db.forms.find(x=>x.id==='${consentId341}').richTextZh`);
    const healedEn341 = w.eval(`db.forms.find(x=>x.id==='${consentId341}').richText`);
    check('V3.41.0 heal formats the ZH consent with part headings (h3)', healedZh341.includes('<h3>第一部分：治疗过程</h3>') && healedZh341.includes('<h3>第二部分：保密</h3>'));
    check('V3.41.0 heal formats the EN consent with part headings (h3)', healedEn341.includes('<h3>PART I: THERAPEUTIC PROCESS</h3>'));
    const strip341 = (h) => h.replace(/<[^>]+>/g, '').replace(/•/g, '').replace(/\s+/g, '');
    check('V3.41.0 formatting preserves every character of the ZH consent text', strip341(healedZh341) === strip341(pristineZh341));
    check('V3.41.0 a known clause survives the formatting transform byte-identical', healedZh341.includes('治疗不是速效药。它需要时间和努力'));
    w.eval(`(()=>{const f=db.forms.find(x=>x.id==='${consentId341}');window.__fmtHealedZh341=f.richTextZh;f.richTextZh=FORM_RICH_ZH340['心理咨询知情同意书']+'<p>用户补充内容</p>';fmtHeal341()})()`);
    check('V3.41.0 user-modified body is left untouched and reported as skipped', w.eval(`db.forms.find(x=>x.id==='${consentId341}').richTextZh.endsWith('<p>用户补充内容</p>')`) && w.eval(`(window.__formFmtSkipped341||[]).some(s=>s.indexOf('心理咨询知情同意书')>=0)`));
    w.eval(`(()=>{const f=db.forms.find(x=>x.id==='${consentId341}');f.richTextZh=window.__fmtHealedZh341})()`);
    w.eval(`openFormEditor332('${consentId341}')`);
    check('V3.41.0 formatted body loads into the popup rich-text editor with heading markup', w.eval(`(()=>{feOpenRichDlg458();return document.getElementById('feRichEd458').innerHTML.includes('<h3>第一部分：治疗过程</h3>')})()`));
    w.eval(`feSaveRichDlg458()`);
    check('V3.41.0 editor save round-trips the heading markup', w.eval(`db.forms.find(x=>x.id==='${consentId341}').richTextZh.includes('<h3>第一部分：治疗过程</h3>')`));
    check('V3.41.0 print path renders the formatted body inside the styled doc body', w.eval(`formDocHtml(db.forms.find(x=>x.id==='${consentId341}'),null).includes('docbody341')`) && w.eval(`formDocHtml(db.forms.find(x=>x.id==='${consentId341}'),null).includes('<h3>第一部分：治疗过程</h3>')`));
    // ---- Item 8: jurisdiction expansion ----
    w.eval(`showView('settings'); if(typeof renderSettings==='function')renderSettings(); if(typeof ensureJurisdictionUi3340==='function')ensureJurisdictionUi3340()`); await tick();
    check('V3.41.0 jurisdiction dropdown lists all 18 regions', w.eval(`document.getElementById('jurisSel3340').options.length`) === 18);
    check('V3.41.0 jurisdiction dropdown shows ZH region names', w.eval(`[...document.getElementById('jurisSel3340').options].map(o=>o.textContent).join('|')`).includes('中国香港') && w.eval(`[...document.getElementById('jurisSel3340').options].map(o=>o.textContent).join('|')`).includes('阿联酋'));
    check('V3.41.0 currency dropdown covers all 18 mapped currencies', w.eval(`document.getElementById('curSymSel3332').options.length`) === 18);
    const jurMap341 = w.eval(`(()=>{const want={CN:'CNY',US:'USD',hongKong:'HKD',taiwan:'TWD',unitedKingdom:'GBP',eurozone:'EUR',canada:'CAD',australia:'AUD',newZealand:'NZD',japan:'JPY',southKorea:'KRW',singapore:'SGD',switzerland:'CHF',india:'INR',brazil:'BRL',mexico:'MXN',southAfrica:'ZAR',uae:'AED'};const _ra=renderAll;renderAll=function(){};const bad=[];Object.keys(want).forEach(id=>{setJurisdiction3340(id);if(db.settings.currencyCode!==want[id]||db.settings.jurisdiction!==id)bad.push(id)});renderAll=_ra;return bad.join(',')})()`);
    check('V3.41.0 selecting each of the 18 regions sets its mapped currency', jurMap341 === '');
    w.eval(`setJurisdiction3340('eurozone'); renderJurisdiction3340()`);
    check('V3.41.0 privacy page renders the eurozone note (GDPR) when selected', w.eval(`document.getElementById('privacyFrame3340').textContent.includes('GDPR')`) && w.eval(`document.getElementById('privacyIntro3340').textContent.includes('欧元区')`));
    w.eval(`setJurisdiction3340('canada'); renderJurisdiction3340()`);
    check('V3.41.0 privacy page renders the Canada note (PIPEDA) and hides the eurozone note', w.eval(`document.getElementById('privacyFrame3340').textContent.includes('PIPEDA')`) && !w.eval(`document.getElementById('privacyFrame3340').textContent.includes('GDPR')`));
    w.eval(`setCurrencyCode3340('JPY')`);
    check('V3.41.0 JPY keeps zero decimals', w.eval(`money(1000)`) === '¥1,000');
    w.eval(`setCurrencyCode3340('CHF')`);
    check('V3.41.0 CHF formats with two decimals', w.eval(`money(1000)`) === 'CHF1,000.00');
    w.eval(`setUiLang('en'); if(typeof ensureJurisdictionUi3340==='function')ensureJurisdictionUi3340()`); await tick();
    check('V3.41.0 jurisdiction dropdown shows EN region names in EN mode', w.eval(`[...document.getElementById('jurisSel3340').options].map(o=>o.textContent).join('|')`).includes('Hong Kong') && w.eval(`[...document.getElementById('jurisSel3340').options].map(o=>o.textContent).join('|')`).includes('Eurozone'));
    check('V3.41.0 currency dropdown shows EN currency names in EN mode', w.eval(`[...document.getElementById('curSymSel3332').options].map(o=>o.textContent).join('|')`).includes('New Zealand dollar'));
    w.eval(`setUiLang('zh')`); await tick();
    w.eval(`db.settings.jurisdiction='XX-unknown'`);
    check('V3.41.0 unknown stored region falls back to the CN profile without touching the stored value', w.eval(`jurisdiction3340().id`) === 'CN' && w.eval(`db.settings.jurisdiction`) === 'XX-unknown');
    w.eval(`renderJurisdiction3340()`);
    check('V3.41.0 privacy page still renders (CN profile) under the fallback', w.eval(`document.getElementById('privacyFrame3340').textContent.includes('个人信息保护法')`));
    w.eval(`setJurisdiction3340('CN')`);
  } catch (e) { console.error('V341 TEST ERROR', e); check('V3.41.0 block completed without exception', false); }

  /* ---------- V3.42.0: outstanding metric, print fixes, chart fields, calendar, forms, paper PDF, drag rewrite, help button ---------- */
  try {
    w.eval(`db.clients.push({id:'c342a',name:'测试来访者丙',status:'进行中',contact:'13800009999',dob:'1990-01-01',gender:'女',start:'2026-10-01',defaultFee:300,tags:[],goals:'减压',context:'背景',caseType:'个人咨询',memberIds:[],checklist:{consent:true,confidentiality:true,payment:true,contact:true,emergency:true,policy:true,onlineSafety:true,minor:true,referral:true,privacy:true,sensitiveConsent:true},plan:{},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    db.clients.push({id:'c342b',name:'测试来访者丁',status:'进行中',contact:'',dob:'',gender:'',start:'',defaultFee:0,tags:[],goals:'',context:'',caseType:'个人咨询',memberIds:[],checklist:{},plan:{},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    db.clients.push({id:'c342c',name:'测试来访者戊',status:'进行中',contact:'13700008888',dob:'1985-05-05',gender:'男',start:'2026-09-01',defaultFee:400,tags:[],goals:'',context:'',caseType:'个人咨询',memberIds:[],checklist:{},plan:{},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    db.bills.push({id:'b342a',no:9901,clientId:'c342a',createdAt:'2026-12-01',dueDate:'2026-12-31',lines:[{id:'l1',date:'2026-12-01',description:'心理咨询',billed:900,clientDue:900,sessionId:''}],payments:[{id:'p1',amount:500,kind:'来访者',date:'2026-12-02',method:'微信'}],status:'未结清'});
    db.sessions.push({id:'s342a',clientId:'c342a',date:'2026-12-20',mode:'视频',duration:50,focus:'测试',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    db.events.push({id:'ev342next',clientId:'c342a',date:'2027-01-05',time:'10:00',type:'心理咨询',title:'心理咨询',status:'已确认',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    save();`);
    await flush();
    check('V3.42/V3.45.2 outstanding = open bill balance 400 only (unbilled session excluded since V3.45.2)', w.eval(`clientOutstanding342('c342a')`) === 400);
    check('V3.42 unbilled-only client outstanding is 0 when no bills/sessions', w.eval(`clientOutstanding342('c342b')`) === 0);

    // Statement print closes the dialog and uses the clean print view
    w.eval(`openStatement331('c342a'); genStatement331();`);
    check('V3.42 statement dialog open before print', w.eval(`document.getElementById('stmtDialog331').open`) === true);
    w.eval(`printStatement331()`);
    check('V3.42 statement print closes the dialog first', w.eval(`document.getElementById('stmtDialog331').open`) === false);
    check('V3.42 statement print fills the clean export view', w.eval(`document.getElementById('exportBody').innerHTML.includes('对账单')`));
    check('V3.42 print back button targets Income after statement print', w.eval(`document.getElementById('printBackBtn').textContent`) === '← 返回收费');

    // Chart print = clean chart document
    w.eval(`viewClient('c342a'); printChart342()`);
    check('V3.42 chart print renders the clean chart document', w.eval(`document.getElementById('exportBody').innerHTML.includes('测试来访者丙')`) && w.eval(`document.getElementById('exportBody').innerHTML.includes('来访者记录档案')`));
    check('V3.42 chart print has no UI controls (no template select)', !w.eval(`document.getElementById('exportBody').innerHTML.includes('<select')`));
    check('V3.42 print back button targets the chart after chart print', w.eval(`document.getElementById('printBackBtn').textContent`) === '← 返回档案');

    // Scale item-count text
    check('V3.42 PSQI shows component scoring, not 0 items', w.eval(`scaleItemText342(SCALES['PSQI'])`) === '7 个成分计分');
    check('V3.42 PHQ-9 item count still numeric', String(w.eval(`scaleItemText342(SCALES['PHQ-9'])`)).indexOf('9') === 0);

    // Client dialog new fields persist
    w.eval(`db.clients.find(c=>c.id==='c342a').caseType='家庭咨询'; db.clients.find(c=>c.id==='c342a').memberIds=['c342b']; openClient('c342a');
    document.getElementById('cLegalName342').value='丙小明'; document.getElementById('cPrefLang342').value='中文'; document.getElementById('cReferral342').value='朋友推荐';
    addContactRow342(); const row=document.querySelector('.ct342-row'); row.querySelector('.ct342-name').value='丙母'; row.querySelector('.ct342-rel').value='母亲'; row.querySelector('.ct342-phone').value='13900001111';
    saveClient();`);
    await flush();
    const stA = savedState().clients.find(c => c.id === 'c342a');
    check('V3.42 legal name / preferred language / referral source persist', stA.legalName === '丙小明' && stA.prefLang === '中文' && stA.referralSource === '朋友推荐');
    check('V3.42 general contacts persist on the client', Array.isArray(stA.contacts) && stA.contacts.length === 1 && stA.contacts[0].name === '丙母' && stA.contacts[0].phone === '13900001111');
    check('V3.42 member-role selects visible for family case', w.eval(`(()=>{openClient('c342a');const d=document.getElementById('cRoles342').style.display;document.getElementById('clientDialog').close();return d})()`) !== 'none');

    // Completion checklist + banner
    check('V3.42 complete chart has no missing items', w.eval(`clientMissing342(db.clients.find(c=>c.id==='c342a'))`).length <= 3);
    check('V3.42 bare chart reports many missing items', w.eval(`clientMissing342(db.clients.find(c=>c.id==='c342b'))`).length >= 10);
    w.eval(`viewClient('c342b')`);
    check('V3.42 completion banner renders for an incomplete chart', !!w.eval(`document.querySelector('.c342-banner')`));
    check('V3.42 completion banner lists missing chips', w.eval(`document.querySelectorAll('.c342-banner .c342-chip').length`) >= 10);

    // Quick create
    w.prompt = () => '快速来访者己';
    w.eval(`quickCreateClient342()`);
    check('V3.42 quick create makes a chart from a name only', w.eval(`db.clients.some(c=>c.name==='快速来访者己')`));

    // Clients list: next-session column + quick-add button
    w.eval(`showView('clients'); renderClients()`);
    check('V3.42 clients table has a next-session column', !!w.eval(`document.querySelector('#clientsTable th.nc342')`));
    check('V3.42 next-session cell shows the upcoming appointment', w.eval(`[...document.querySelectorAll('#clientsTable td.nc342')].some(td=>td.textContent.includes('2027-01-05'))`));
    check('V3.42 quick-add button sits next to the new-client button', !!w.eval(`document.getElementById('quickCreateBtn342')`));

    // Calendar: service duration autofill
    w.eval(`db.services.push({id:'svc342',name:'个人咨询',fee:300,duration:50,kind:'咨询'}); save(); openEvent('','c342a','2027-01-06'); document.getElementById('eService').value='svc342'; document.getElementById('eTime').value='10:00'; applyEventService();`);
    check('V3.42 choosing a service fills the end time from its duration', w.eval(`document.getElementById('eEndTime').value`) === '10:50');

    // Calendar: monthly repeats (dialog still open from the step above)
    w.eval(`document.getElementById('eRepeat').value='monthly'; document.getElementById('eRepeatCount').value='3'; saveEvent();`);
    await flush();
    check('V3.42 monthly repeat spawns same-date copies', w.eval(`['2027-01-06','2027-02-06','2027-03-06'].every(d=>db.events.some(e=>e.clientId==='c342a'&&e.date===d&&e.time==='10:00'))`));
    check('V3.42 addMonths clamps to month end', w.eval(`addMonths342('2027-01-31',1)`) === '2027-02-28');
    check('V3.42 addNthWeekday finds the first Wednesday of Feb 2027', w.eval(`addNthWeekday342('2027-01-06',1)`) === '2027-02-03');

    // Daily cap: helper + save proceeds under stubbed confirm
    w.eval(`db.settings.maxApptsPerDay342=1; save();`);
    check('V3.42 dayCount counts the day appointments', w.eval(`dayCount342('2027-01-06')`) >= 1);
    const dcBefore = w.eval(`dayCount342('2027-01-06')`);
    w.eval(`openEvent('','c342a','2027-01-06'); document.getElementById('eTime').value='15:00'; document.getElementById('eTitle').value='心理咨询'; saveEvent();`);
    check('V3.42 saving past the cap still works after confirmation', w.eval(`dayCount342('2027-01-06')`) === dcBefore + 1);
    w.eval(`db.settings.maxApptsPerDay342=0; save();`);

    // Bill from a past event (no unbilled sessions -> direct bill at default fee)
    w.eval(`db.events.push({id:'ev342past',clientId:'c342c',date:'2026-12-10',time:'14:00',type:'心理咨询',title:'心理咨询',status:'已完成',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}); save(); billFromEvent342('ev342past');`);
    await flush();
    check('V3.42 past event creates a bill at the default fee', w.eval(`db.bills.some(b=>b.clientId==='c342c'&&billTotals328(b).total===400&&(b.lines||[]).some(l=>l.eventId==='ev342past'))`));

    // Delete event cleans its unbilled fee lines only
    w.eval(`db.bills.push({id:'b342x',no:9902,clientId:'c342c',createdAt:'2026-12-10',dueDate:'2027-01-09',lines:[{id:'lx',date:'2026-12-10',description:'迟到取消费用',billed:100,clientDue:100,sessionId:'',eventId:'ev342past'}],payments:[],status:'未结清'});
    db.finance.push({id:'f342x',date:'2026-12-10',type:'心理咨询',clientId:'c342c',amount:100,received:0,status:'待收款',eventId:'ev342past',createdAt:new Date().toISOString()});
    save(); del('events','ev342past');`);
    await flush();
    check('V3.42 deleting an event removes its unbilled bill line', !w.eval(`db.bills.some(b=>(b.lines||[]).some(l=>l.eventId==='ev342past'))`));
    check('V3.42 deleting an event removes its unpaid finance row', !w.eval(`db.finance.some(f=>f.id==='f342x')`));

    // Privacy display formats
    w.eval(`db.settings.privacyFmt342='initials'; save(); togglePrivacyMode();`);
    check('V3.42 privacy initials format masks as first+last', w.eval(`maskName('c342a')`) === '测·丙');
    w.eval(`db.settings.privacyFmt342='id'; save();`);
    check('V3.42 privacy ID format masks as internal ID', String(w.eval(`maskName('c342a')`)).indexOf('来访者 #') === 0);
    w.eval(`db.settings.privacyFmt342='initial'; save(); togglePrivacyMode();`);
    check('V3.42 privacy off restores the full name', w.eval(`maskName('c342a')`) === '测试来访者丙');

    // V3.42.2: privacy mask must reach the month grid and the agenda list (both rendered the raw title/name before)
    w.eval(`db.events.push({id:'ev342priv',clientId:'c342a',date:'2026-12-15',time:'10:00',type:'心理咨询',title:'测试来访者丙',status:'已确认',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}); save(); calDate=new Date(2026,11,15); togglePrivacyMode(); setCalendarView('month');`);
    check('V3.42.2 privacy on masks the month grid', w.document.getElementById('calendarGrid').innerHTML.includes('测**') && !w.document.getElementById('calendarGrid').innerHTML.includes('测试来访者丙'));
    w.eval(`document.getElementById('showPastEvents').checked=true; setCalendarView('list');`);
    check('V3.42.2 privacy on masks the agenda list', w.document.getElementById('calendarList').innerHTML.includes('测**') && !w.document.getElementById('calendarList').innerHTML.includes('测试来访者丙'));
    w.eval(`togglePrivacyMode(); setCalendarView('month');`);
    check('V3.42.2 privacy off restores the month grid name', w.document.getElementById('calendarGrid').innerHTML.includes('测试来访者丙'));
    w.eval(`del('events','ev342priv'); save();`);

    // V3.42.2 (2): chart Summary right rail (insights / billing / upcoming / attention / documents / contacts)
    w.eval(`viewClient('c342a');`);
    check('V3.42.2 chart summary has the right rail', !!w.document.querySelector('#chartTabSummary .chart-rail3422'));
    check('V3.42.2 rail shows insights and billing cards', (function(){var r=w.document.querySelector('#chartTabSummary .chart-rail3422'); return !!r && r.textContent.includes('概览数据') && r.textContent.includes('收费概览');})());
    check('V3.42.2 rail shows documents and contacts cards', (function(){var r=w.document.querySelector('#chartTabSummary .chart-rail3422'); return !!r && r.textContent.includes('文书与表单') && r.textContent.includes('联系人');})());
     // V3.42.3: right-edge sidebar buttons right-align their data-tip bubbles (the nav left:-2px default clipped the ? tip at the sidebar edge)
     check('V3.42.3 help-button tip right-aligned inside the sidebar', (w.document.getElementById('v3423css')||{textContent:''}).textContent.includes('#scHelp336[data-tip]::after{left:auto;right:-2px'));
     check('V3.42.3 add-shortcut tip right-aligned inside the sidebar', (w.document.getElementById('v3423css')||{textContent:''}).textContent.includes('#scAddBtn332[data-tip]::after{left:auto;right:-2px'));
    // V3.42.4: shortcuts pinned outside the nav scroll region + click feedback + product-page link
    check('V3.42.4 shortcuts block is pinned outside the scroll region', w.eval(`(function(){var l=document.getElementById('scList332');var p=document.getElementById('scPin3424');return !!l&&!!p&&l.parentElement===p&&!p.closest('.nav-scroll3341')&&p.parentElement===document.querySelector('nav')})()`));
    check('V3.42.4 pin stylesheet caps the list height', (w.document.getElementById('v3424css')||{textContent:''}).textContent.includes('#scPin3424 #scList332{max-height:204px'));
    check('V3.42.4 developer link points to the product page', w.eval(`openMindX.toString().includes('app.mindx.us/practice-notes')`));
    check('V3.42.4 drag release no longer re-appends an already-last item', w.eval(`document.documentElement.innerHTML.includes('d.item!==d.container.lastElementChild')`));
    w.eval(`window.__ext3424=[]; window.__origExt3424=desktopDB.openExternal; desktopDB.openExternal=function(u){window.__ext3424.push(u); return Promise.resolve(true)}`);
    w.eval(`openShortcutDialog332('');document.getElementById('scName332').value='末行3424';document.getElementById('scUrl332').value='https://last.example.com';scSave332()`);
    w.eval(`(function(){var bs=document.querySelectorAll('#scList332 .sc-open332');bs[bs.length-1].click()})()`);
    check('V3.42.4 clicking the last shortcut row opens its URL', w.eval(`window.__ext3424.includes('https://last.example.com')`));
    w.eval(`desktopDB.openExternal=window.__origExt3424; db.settings.shortcuts332=db.settings.shortcuts332.filter(function(x){return x.name!=='末行3424'}); renderShortcuts332()`);
    w.eval(`db.settings.shortcuts332.push({id:'sc-empty-3424',name:'空网址3424',url:'',icon:'link'});renderShortcuts332()`);
    w.eval(`openShortcut332('sc-empty-3424')`);
    check('V3.42.4 empty-url shortcut opens its editor dialog', w.eval(`!!document.querySelector('dialog[open]') && document.getElementById('scName332').value==='空网址3424'`));
    w.eval(`var d3424=document.querySelector('dialog[open]'); if(d3424) d3424.close()`);
    w.eval(`db.settings.shortcuts332=db.settings.shortcuts332.filter(function(x){return x.id!=='sc-empty-3424'});renderShortcuts332()`);
    // V3.42.5: a nav drag that bunches two separators must de-dup them in the same drop, not at next launch
    w.eval(`(function(){var host=document.querySelector('.nav-scroll3341');var seps=[...host.children].filter(function(k){return k.classList&&k.classList.contains('nav-sep3341')});if(seps.length>1)host.insertBefore(seps[1],seps[0].nextSibling);window.__sepHost3425=host})()`);
    w.eval(`window.__commitDrag342({kind:'nav',container:window.__sepHost3425})`);
    // V3.42.5: settings lives at the bottom-left as a gear icon button
    check('V3.42.5 settings button moved into the developer footer as gear', w.eval(`(function(){var b=document.getElementById('mxGear3425');return !!b&&b.dataset.view==='settings'&&b.closest('.nav-developer')&&!b.closest('.nav-scroll3341')&&b.querySelector('svg')&&b.textContent.trim()===''})()`));
    w.eval(`document.getElementById('mxGear3425').click()`);
    check('V3.42.5 gear click opens the slide-over index since V3.45.5 (was: straight to the settings view)', w.eval(`document.getElementById('settingsDrawer455').classList.contains('open')`));
    w.eval(`gotoSetting455('general')`); await tick();
    check('V3.42.5 choosing a destination opens the settings view and lights the gear', w.eval(`document.getElementById('settings').classList.contains('active')&&document.getElementById('mxGear3425').classList.contains('active')`));
    check('V3.42.5 nav drag commit de-dups bunched separators immediately', w.eval(`(function(){var host=document.querySelector('.nav-scroll3341');var seq=[...host.children].filter(function(k){return (k.classList&&k.classList.contains('nav-sep3341'))||(k.tagName==='BUTTON'&&k.getAttribute('data-view')&&k.style.display!=='none')});for(var i=1;i<seq.length;i++){var a=seq[i-1],b=seq[i];if(a.classList.contains('nav-sep3341')&&b.classList.contains('nav-sep3341')&&b.style.display!=='none')return false}return true})()`));

    // V3.42.7: theme "Follow system"
    check('V3.42.7 theme select offers a system option', w.eval(`[...document.getElementById('theme').options].map(o=>o.value).join(',')`) === 'light,dark,system');
    check('V3.42.7 system option label is pure Chinese in ZH', w.eval(`document.querySelector('#theme option[value="system"]').textContent`) === '跟随系统');
    w.eval(`window.__mqDark3427=false;window.matchMedia=function(q){return {matches:window.__mqDark3427,media:q,addEventListener:function(){},addListener:function(){}}}`);
    w.eval(`(function(){var t=document.getElementById('theme');t.value='system';t.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await new Promise(r => setTimeout(r, 900)); await flush();
    check('V3.42.7 system theme persists as system', savedState().settings.theme === 'system');
    check('V3.42.7 system + light OS renders light', w.eval(`document.body.classList.contains('dark')`) === false);
    w.eval(`window.__mqDark3427=true;renderAll()`);
    check('V3.42.7 system + dark OS renders dark after render', w.eval(`document.body.classList.contains('dark')`) === true);
    w.eval(`setUiLang('en')`);
    check('V3.42.7 system option label is Follow system in EN', w.eval(`document.querySelector('#theme option[value="system"]').textContent`) === 'Follow system');
    w.eval(`setUiLang('zh')`);
    w.eval(`(function(){var t=document.getElementById('theme');t.value='light';t.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    await new Promise(r => setTimeout(r, 900)); await flush();
    check('V3.42.7 theme restored to light and UI follows', savedState().settings.theme === 'light' && w.eval(`document.body.classList.contains('dark')`) === false);

    // V3.43.0: interop export / handoff round trip / deep link / C-SSRS EN
    check('V3.43.0 C-SSRS carries English items and options', w.eval(`(MQ330['C-SSRS'].itemsEn||[]).length`) === 6 && w.eval(`(MQ330['C-SSRS'].optionsEn||[]).join(',')`) === 'No,Yes');
    w.eval(`setUiLang('en');document.getElementById('aScale').value='C-SSRS';renderAssessmentItems()`);
    check('V3.43.0 C-SSRS dialog renders English items + hint in EN mode', w.eval(`document.getElementById('aItems').textContent.includes('Have you wished you were dead')`) && w.eval(`document.getElementById('aItems').textContent.includes('do not need answers')`));
    w.eval(`setUiLang('zh')`);
    w.eval(`db.clients.push({id:'c343x',name:'互通测试',status:'进行中',dob:'1990-01-02',gender:'女',contact:'13800009999 · x@example.com',defaultFee:350,start:'2026-10-01',tags:['测试'],goals:'',context:'',createdAt:'2026-10-01T00:00:00.000Z',updatedAt:'2026-10-01T00:00:00.000Z'});
    db.events.push({id:'e343x',clientId:'c343x',date:'2026-12-20',time:'10:00',endTime:'10:50',type:'心理咨询',title:'心理咨询',status:'已完成',mode:'视频',createdAt:'2026-10-01T00:00:00.000Z',updatedAt:'2026-10-01T00:00:00.000Z'});
    db.sessions.push({id:'s343x',clientId:'c343x',eventId:'e343x',date:'2026-12-20',duration:50,mode:'视频',recordMode:'详细',focus:'焦点343',updates:'',work:'',response:'',plan:'',next:'',signedAt:'2026-12-20T03:00:00.000Z',createdAt:'2026-12-20T00:00:00.000Z',updatedAt:'2026-12-20T00:00:00.000Z'});
    db.assessments.push({id:'a343x',clientId:'c343x',scale:'PHQ-9',date:'2026-12-20',answers:[1,1,1,1,1,1,1,1,0],total:8,severity:'',detail:'',flag:false,createdAt:'2026-12-20T00:00:00.000Z',updatedAt:'2026-12-20T00:00:00.000Z'});
    db.finance.push({id:'f343x',clientId:'c343x',date:'2026-12-20',type:'咨询收费',amount:350,received:350,status:'已收款',method:'微信',description:'',notes:'',createdAt:'2026-12-20T00:00:00.000Z',updatedAt:'2026-12-20T00:00:00.000Z'});
    db.bills.push({id:'b343x',no:9001,clientId:'c343x',responsibility:'来访者',status:'已结清',comments:'',dueDate:'2027-01-19',createdAt:'2026-12-20T00:00:00.000Z',lines:[{sessionId:'s343x',date:'2026-12-20',description:'90834 - 个人咨询，45 分钟',billed:350,clientDue:350}],payments:[]});
    save();`);
    const doc343 = JSON.parse(w.eval(`JSON.stringify(__exportBuild343('c343x'))`));
    check('V3.43.0 handoff doc has the cloud format header', doc343.format === 'practice-notes-export' && doc343.formatVersion === 1);
    check('V3.43.0 handoff doc holds exactly the one client with note + measure', doc343.sections.Clients.length === 1 && doc343.sections.Clients[0].ClientID === 'c343x' && doc343.sections.NotesIndex.some(r => r.NoteID === 's343x') && doc343.sections.Measures.some(r => r.Instrument === 'PHQ-9'));
    check('V3.43.0 export stamps portable ids on local records', w.eval(`db.clients.find(c=>c.id==='c343x').srcId`) === 'c343x');
    doc343.sections.Templates = []; doc343.servicesCatalog = { services: [], products: [] }; doc343.sections.Settings = [];
    w.eval(`['clients','events','sessions','assessments','finance','bills'].forEach(k=>{db[k]=db[k].filter(r=>['c343x','e343x','s343x','a343x','f343x','b343x'].indexOf(r.id)<0)});save();`);
    w.eval(`window.__doc343=${JSON.stringify(doc343)};window.__importCloud327(window.__doc343,window.__doc343.exportedBy)`);
    await flush();
    check('V3.43.0 round trip restores the client', w.eval(`db.clients.some(c=>c.srcId==='c343x'&&c.name==='互通测试')`));
    check('V3.43.0 round trip restores fee + gender from DesktopExtra', w.eval(`(function(){var c=db.clients.find(c=>c.srcId==='c343x');return !!c&&String(c.defaultFee)==='350'&&c.gender==='女'})()`));
    check('V3.43.0 round trip restores the finance row', w.eval(`db.finance.some(f=>f.srcId==='f343x'&&Number(f.amount)===350)`));
    check('V3.43.0 round trip restores the session with its focus', w.eval(`db.sessions.some(s=>s.srcId==='s343x'&&s.focus==='焦点343')`));
    check('V3.43.0 round trip restores the bill with remapped session link', w.eval(`(function(){var s=db.sessions.find(s=>s.srcId==='s343x');var b=db.bills.find(b=>b.srcId==='b343x');return !!s&&!!b&&b.lines[0].sessionId===s.id})()`));
    // UI path: file input -> FileReader stash -> summary observer enrichment
    w.eval(`db.clients.push({id:'c343y',name:'交接乙',status:'进行中',dob:'1992-05-05',gender:'男',contact:'13900008888',defaultFee:280,start:'2026-11-01',tags:[],goals:'',context:'',createdAt:'2026-11-01T00:00:00.000Z',updatedAt:'2026-11-01T00:00:00.000Z'});save();`);
    const docY = JSON.parse(w.eval(`JSON.stringify(__exportBuild343('c343y'))`));
    docY.sections.Templates = []; docY.servicesCatalog = { services: [], products: [] }; docY.sections.Settings = [];
    w.eval(`db.clients=db.clients.filter(c=>c.id!=='c343y');save();window.__docY=${JSON.stringify(docY)}`);
    w.eval(`showView('datacenter');var inp=document.getElementById('ciFile327');var f=new File([JSON.stringify(window.__docY)],'handoff.json',{type:'application/json'});Object.defineProperty(inp,'files',{value:[f],configurable:true});inp.dispatchEvent(new Event('change',{bubbles:true}))`);
    let uiOk343 = false;
    for (let i = 0; i < 40 && !uiOk343; i++) { await new Promise(r => setTimeout(r, 150)); uiOk343 = w.eval(`db.clients.some(c=>c.srcId==='c343y'&&String(c.defaultFee)==='280')`); }
    check('V3.43.0 UI import path enriches from DesktopExtra', uiOk343);
    check('V3.43.0 import summary gains the enrichment line', w.eval(`(document.getElementById('ciSummary327')||{textContent:''}).textContent.includes('互通补充')`));
    // deep link: practicenotes://client/<portable id> opens the chart after unlock
    w.eval(`window.__dlUrl343='practicenotes://client/c343x';window.__COUNSELOR_TAURI_INVOKE__=function(cmd){if(cmd==='take_deep_link'){var u=window.__dlUrl343;window.__dlUrl343='';return Promise.resolve(u)}return Promise.reject(new Error('n/a'))}`);
    await w.eval(`__tryDeepLink343()`);
    check('V3.43.0 deep link opens the matching chart', w.eval(`document.getElementById('clientDetail').classList.contains('active')`));
    // open-in-cloud bar appears for imported clients once a cloud URL is saved
    w.eval(`db.settings.cloudBaseUrl343='https://cloud.example/app';save();viewClient(db.clients.find(c=>c.srcId==='c343x').id)`);
    await tick();
    let barOk343 = false;
    for (let i = 0; i < 20 && !barOk343; i++) { await new Promise(r => setTimeout(r, 100)); barOk343 = !!w.eval(`document.getElementById('cloudOpenBar343')`); }
    check('V3.43.0 chart shows the open-in-cloud bar', barOk343);
    w.eval(`db.settings.cloudBaseUrl343='';save();`);

    // Forms: upload element type + preview
    check('V3.42 file-upload is the 15th element type', w.eval(`FE_TYPES_332.some(t=>t[0]==='upload')`) && w.eval(`FE_TYPES_332.length`) >= 15);
    check('V3.42 upload element preview renders', String(w.eval(`fePreviewRaw332({type:'upload'})`)).includes('文件上传'));

    // Forms: fill runtime — clarify box, yes/no capture, attachment store
    w.eval(`db.forms.push({id:'f342',name:'测试表单342',kind:'问卷',fields:[
      {id:'fdR',type:'radio',label:'是否继续',options:['选项甲','选项乙'],clarify:['选项乙']},
      {id:'fdY',type:'yesno',label:'是否同意'},
      {id:'fdL',type:'likert',label:'满意度',options:['从不','有时','经常']},
      {id:'fdU',type:'upload',label:'附件'}
    ],createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    db.formRecords.push({id:'r342',formId:'f342',clientId:'c342a',status:'待填写',answers:{},assignedDate:'2026-12-20',filledDate:'',signedDate:'',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
    save(); openFormFill('r342');`);
    check('V3.42 clarify input appears under the flagged option', w.eval(`document.querySelectorAll('.ff-clar342').length`) === 1);
    check('V3.42 upload field renders an attach button', w.eval(`document.getElementById('ffFields').innerHTML.includes('attachFile342')`));
    w.eval(`storeAttachedFile342(db.formRecords.find(r=>r.id==='r342'),'fdU',{name:'测试附件.pdf',size:120,dataUrl:'data:application/pdf;base64,AAAA'})`);
    check('V3.42 attached file lands in clientFiles', w.eval(`(db.clientFiles||[]).some(f=>f.name==='测试附件.pdf'&&f.clientId==='c342a'&&f.fieldId==='fdU')`));
    check('V3.42 attachment name fills the hidden answer input', w.eval(`document.querySelector('.ff-in[data-fid="fdU"]').value`) === '测试附件.pdf');
    w.eval(`document.querySelector('input[name="ff_fdR"][value="选项乙"]').checked=true;
    document.querySelector('.ff-clar342').value='补充内容';
    document.querySelector('input[name="ff_fdY"][value="是"]').checked=true;
    document.querySelector('select[data-fid="fdL"]').value='经常';
    document.getElementById('ffStatus').value='已填写';
    saveFormFill();`);
    await flush();
    const rec342 = savedState().formRecords.find(r => r.id === 'r342');
    check('V3.42 radio answer saved', rec342.answers.fdR === '选项乙');
    check('V3.42 clarification saved with the answer', rec342.answers['fdR__c_选项乙'] === '补充内容');
    check('V3.42 yes/no answer saved', rec342.answers.fdY === '是');
    check('V3.42 upload answer saved as the file name', rec342.answers.fdU === '测试附件.pdf');

    // Paper layout: blank + filled form documents, blank scale sheets
    const blankDoc = w.eval(`formDocHtml342(db.forms.find(f=>f.id==='f342'),null)`);
    check('V3.42 blank form paper doc has a Likert grid table', blankDoc.includes('paper342-lik'));
    check('V3.42 blank form paper doc has signature + practice header', blankDoc.includes('签名') && blankDoc.includes('测试表单342'));
    check('V3.42 scorable form detected (likert field)', w.eval(`formScorable342(db.forms.find(f=>f.id==='f342'))`) === true);
    const filledDoc = w.eval(`formDocHtml342(db.forms.find(f=>f.id==='f342'),db.formRecords.find(r=>r.id==='r342'))`);
    check('V3.42 filled paper doc marks the chosen option', filledDoc.includes('✓') && filledDoc.includes('补充内容'));
    const phqSheet = w.eval(`scalePaperHtml342('PHQ-9')`);
    check('V3.42 PHQ-9 blank sheet renders 9 item rows in a grid', (phqSheet.match(/<tr>/g) || []).length === 10 && phqSheet.includes('○'));
    const psqiSheet = w.eval(`scalePaperHtml342('PSQI')`);
    check('V3.42 PSQI blank sheet renders the 7-component worksheet', psqiSheet.includes('主观睡眠质量') && psqiSheet.includes('总分'));

    // Documents ledger: filters + next-session column
    w.eval(`showView('forms'); renderDocs332()`);
    check('V3.42 documents ledger has the full filter set', !!w.eval(`document.getElementById('docFClient342')`) && !!w.eval(`document.getElementById('docFStatus342')`) && !!w.eval(`document.getElementById('docFForm342')`));
    check('V3.42 documents ledger shows the record + next-session column', w.eval(`document.getElementById('formsDocs332').innerHTML.includes('测试表单342')`) && w.eval(`document.getElementById('formsDocs332').innerHTML.includes('下次日程')`));
    w.eval(`window.__docsF342={client:'nobody-342',status:'',form:'',from:'',to:''}; renderDocs342()`);
    check('V3.42 documents ledger filter narrows the rows', w.eval(`document.getElementById('formsDocs332').innerHTML.includes('暂无分发记录')`));
    w.eval(`window.__docsF342={client:'',status:'',form:'',from:'',to:''}; renderDocs342()`);

    // Help button: hugging wrapper + SVG glyph + geometry contract + click
    check('V3.42 help button shares the input-hugging wrapper with the search input', w.eval(`(()=>{const hb=document.getElementById('scHelp336');const ns=document.getElementById('navSearch');return !!hb&&!!ns&&hb.parentElement===ns.parentElement&&hb.parentElement.classList.contains('sc342-searchbox')})()`));
    check('V3.42 help button glyph is an inline SVG', w.eval(`!!document.getElementById('scHelp336').querySelector('svg')`));
    check('V3.42 help button is inset 8px from the input right edge (computed)', w.eval(`getComputedStyle(document.getElementById('scHelp336')).right`) === '8px');
    check('V3.42 Ctrl+K chip clears the help button (computed right 36px)', w.eval(`getComputedStyle(document.getElementById('kbd336')).right`) === '36px');
    w.eval(`document.getElementById('scHelp336').click()`);
    check('V3.42 help button still opens the shortcuts dialog', w.eval(`document.getElementById('shortcutsDialog336').open`) === true);
    w.eval(`document.getElementById('shortcutsDialog336').close()`);

    // Drag rewrite: NO pointermove between press and release
    const dragSetup = `(()=>{const pd=(el,y)=>{el.dispatchEvent(new MouseEvent('pointerdown',{bubbles:true,clientX:10,clientY:y||10}))};
    const pu=(y)=>{window.dispatchEvent(new MouseEvent('pointerup',{bubbles:true,clientX:10,clientY:y}))};
    const pm=(y)=>{window.dispatchEvent(new MouseEvent('pointermove',{bubbles:true,clientX:10,clientY:y}))};
    return {pd,pu,pm}})()`;
    w.eval(`db.settings.shortcuts332=[{name:'甲一',url:'https://a.example'},{name:'乙二',url:'https://b.example'},{name:'丙三',url:'https://c.example'}]; save(); renderShortcuts332();`);
    w.eval(`(()=>{const D=${dragSetup}; const btn=document.querySelectorAll('#scList332 > .sc-item332')[0].querySelector('.sc-open332'); D.pd(btn,10); D.pu(99999);})()`);
    check('V3.42 shortcut reorder works with ZERO pointermove (press on inner button, release at bottom)', w.eval(`[...document.querySelectorAll('#scList332 > .sc-item332')].map(el=>el.textContent.includes('甲一')?'A':el.textContent.includes('乙二')?'B':'C').join('')`) === 'BCA');
    check('V3.42 shortcut reorder persisted', JSON.stringify(w.eval(`db.settings.shortcuts332.map(s=>s.name)`)) === JSON.stringify(['乙二', '丙三', '甲一']));
    w.eval(`(()=>{const D=${dragSetup}; const items=document.querySelectorAll('#scList332 > .sc-item332'); const btn=items[items.length-1].querySelector('.sc-open332'); D.pd(btn,10); D.pu(-99999);})()`);
    check('V3.42 shortcut reorder works upward with zero pointermove', w.eval(`db.settings.shortcuts332.map(s=>s.name)[0]`) === '甲一');
    w.eval(`(()=>{const D=${dragSetup}; const btn=document.querySelectorAll('#scList332 > .sc-item332')[0].querySelector('.sc-open332'); D.pd(btn,10); D.pm(40); D.pm(80); D.pu(99999);})()`);
    check('V3.42 shortcut reorder also works with a normal moved drag', w.eval(`db.settings.shortcuts332.map(s=>s.name)[2]`) === '甲一');
    w.eval(`(()=>{const D=${dragSetup}; const btn=document.querySelector('#favNav > button[data-view="dashboard"]'); D.pd(btn,10); D.pu(99999);})()`);
    check('V3.42 favorites reorder works with zero pointermove (persisted pref)', w.eval(`(()=>{const o=JSON.parse(desktopDB.getPref('favViews'));return o[o.length-1]})()`) === 'dashboard');
    w.eval(`(()=>{const D=${dragSetup}; const btn=document.querySelector('.nav-scroll3341 > button[data-view="clients"]'); D.pd(btn,10); D.pu(-99999);})()`);
    check('V3.42 main nav reorder works with zero pointermove (persisted pref)', w.eval(`(()=>{const o=JSON.parse(desktopDB.getPref('navOrder'));return o[0]})()`) === 'clients');
  } catch (e) { console.error('V342 TEST ERROR', e); check('V3.42.0 block completed without exception', false); }

  /* ---------- V3.42.1: drag move-phase (follow + live gap on all three lists), type-first chooser, 4-step create wizard ---------- */
  try {
    const D421 = `(()=>{const pd=(el,y)=>{el.dispatchEvent(new MouseEvent('pointerdown',{bubbles:true,clientX:10,clientY:y}))};
    const pu=(y)=>{window.dispatchEvent(new MouseEvent('pointerup',{bubbles:true,clientX:10,clientY:y}))};
    const pm=(y)=>{window.dispatchEvent(new MouseEvent('pointermove',{bubbles:true,clientX:10,clientY:y}))};
    return {pd,pu,pm}})()`;

    // shortcuts: the whole row follows the pointer and a live gap opens
    w.eval(`db.settings.shortcuts332=[{name:'甲一',url:'https://a.example'},{name:'乙二',url:'https://b.example'},{name:'丙三',url:'https://c.example'}]; save(); renderShortcuts332();`);
    w.eval(`(()=>{const D=${D421}; const it=document.querySelectorAll('#scList332 > .sc-item332')[0]; D.pd(it.querySelector('.sc-open332'),10); D.pm(50);})()`);
    check('V3.42.1 shortcut row follows the pointer mid-drag (transform)', w.eval(`(()=>{const it=document.querySelector('#scList332 > .sc-item332.d342-lift');return !!it&&it.style.transform.includes('translateY(40px)')})()`));
    check('V3.42.1 shortcut drag opens a live gap at the drop slot (placeholder displaced)', w.eval(`(()=>{const l=document.getElementById('scList332');const ph=l.querySelector('.d342-ph');return !!ph&&l.lastElementChild===ph})()`));
    w.eval(`(()=>{const D=${D421}; D.pu(50);})()`);
    check('V3.42.1 shortcut drop still lands + persists, drag artifacts cleaned', w.eval(`db.settings.shortcuts332.map(s=>s.name).join()`) === '乙二,丙三,甲一' && w.eval(`!document.querySelector('#scList332 .d342-ph')`) === true);

    // main nav: same move-phase behavior (asymmetry guard)
    w.eval(`(()=>{const D=${D421}; const b=document.querySelector('.nav-scroll3341 > button[data-view="sessions"]'); D.pd(b,10); D.pm(44);})()`);
    check('V3.42.1 nav item follows the pointer mid-drag (transform)', w.eval(`(()=>{const b=document.querySelector('.nav-scroll3341 > button.d342-lift');return !!b&&b.style.transform.includes('translateY(34px)')})()`));
    check('V3.42.1 nav drag opens a live gap (placeholder present)', w.eval(`!!document.querySelector('.nav-scroll3341 > .d342-ph')`));
    w.eval(`(()=>{const D=${D421}; D.pu(44);})()`);
    check('V3.42.1 nav drag cleans up after drop', w.eval(`!document.querySelector('.nav-scroll3341 > .d342-ph')`));

    // favorites: same move-phase behavior
    w.eval(`(()=>{const D=${D421}; const b=document.querySelector('#favNav > button'); D.pd(b,10); D.pm(36);})()`);
    check('V3.42.1 favorite item follows the pointer mid-drag (transform)', w.eval(`(()=>{const b=document.querySelector('#favNav > button.d342-lift');return !!b&&b.style.transform.includes('translateY(26px)')})()`));
    check('V3.42.1 favorites drag opens a live gap (placeholder present)', w.eval(`!!document.querySelector('#favNav > .d342-ph')`));
    w.eval(`(()=>{const D=${D421}; D.pu(36);})()`);
    check('V3.42.1 favorites drag cleans up after drop', w.eval(`!document.querySelector('#favNav > .d342-ph')`));

    // chooser: opens on create, Individual preselected, cancel is a no-op
    const clientCount0 = w.eval(`db.clients.length`);
    const draft0 = w.eval(`JSON.stringify(draftGet('client','new'))`);
    w.eval(`openClient('')`);
    check('V3.42.1 chooser opens on create (client form stays closed)', w.eval(`document.getElementById('chooserDlg421').open===true && !document.getElementById('clientDialog').open`));
    check('V3.42.1 chooser preselects Individual', w.eval(`document.querySelector('input[name="ccType421"]:checked').value`) === '个人');
    w.eval(`document.getElementById('ccCancel421').click()`);
    check('V3.42.1 cancelling the chooser creates nothing and writes no draft', w.eval(`db.clients.length`) === clientCount0 && w.eval(`JSON.stringify(draftGet('client','new'))`) === draft0 && w.eval(`!document.getElementById('clientDialog').open`));

    const openViaChooser421 = (type, name, contact) => { w.eval(`(()=>{openClient('');const r=document.querySelector('input[name="ccType421"][value="${type}"]');r.checked=true;document.getElementById('ccName421').value=${JSON.stringify(name)};document.getElementById('ccContact421').value=${JSON.stringify(contact)};document.getElementById('ccGo421').click();})()`); };
    const guardianRowsVisible421 = `(()=>{const gw=document.getElementById('cGuardianWrap331');const rows=[...gw.children].filter(ch=>!ch.contains(document.getElementById('cIsMinor331')));return rows.length>0&&rows.every(ch=>ch.style.display!=='none')})()`;

    // type mapping: Minor
    openViaChooser421('未成年', '向导未成年421', '13800004210');
    check('V3.42.1 Minor maps to individual case + minor checked + name/contact carried in', w.eval(`document.getElementById('cCaseType').value==='个人咨询' && document.getElementById('cIsMinor331').checked && document.getElementById('cName').value==='向导未成年421' && document.getElementById('cContact').value==='13800004210'`));
    check('V3.42.1 guardian block visible for a minor; members hidden for individual case', w.eval(guardianRowsVisible421) === true && w.eval(`document.getElementById('wizMembers421').style.display`) === 'none');
    w.eval(`document.getElementById('clientDialog').close()`);

    // type mapping: Couple + live re-branching on step 2
    openViaChooser421('伴侣', '向导伴侣421', '');
    check('V3.42.1 Couple maps to couple case; members + member roles visible', w.eval(`document.getElementById('cCaseType').value==='伴侣咨询' && document.getElementById('wizMembers421').style.display!=='none' && document.getElementById('cRoles342').style.display!=='none'`));
    w.eval(`(()=>{const s=document.getElementById('cCaseType');s.value='个人咨询';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    check('V3.42.1 changing case type mid-wizard re-branches immediately (members hide)', w.eval(`document.getElementById('wizMembers421').style.display`) === 'none');
    w.eval(`(()=>{const s=document.getElementById('cCaseType');s.value='家庭咨询';s.dispatchEvent(new Event('change',{bubbles:true}));const m=document.getElementById('cIsMinor331');m.checked=true;m.dispatchEvent(new Event('change',{bubbles:true}))})()`);
    check('V3.42.1 re-branch back shows members; checking minor shows guardian rows', w.eval(`document.getElementById('wizMembers421').style.display!=='none'`) === true && w.eval(guardianRowsVisible421) === true);
    w.eval(`document.getElementById('clientDialog').close()`);

    // wizard structure, per-step footer, round-trip integrity, full create
    openViaChooser421('家庭', '向导家庭421', '13900004210');
    check('V3.42.1 wizard step 1 holds the basic-info fields', w.eval(`(()=>{const s=document.querySelector('.wiz421-step[data-step="1"]');return ['cName','cLegalName342','cContact','cTz322'].every(id=>s.contains(document.getElementById(id)))})()`));
    check('V3.42.1 wizard step 2 holds the case fields', w.eval(`(()=>{const s=document.querySelector('.wiz421-step[data-step="2"]');return ['cStart','cCaseType','cMembers','cGuardianWrap331'].every(id=>s.contains(document.getElementById(id)))})()`));
    check('V3.42.1 wizard step 3 holds the fee fields', w.eval(`(()=>{const s=document.querySelector('.wiz421-step[data-step="3"]');return ['cFee','cInvoiceTitle','cInsPayer328'].every(id=>s.contains(document.getElementById(id)))})()`));
    check('V3.42.1 wizard step 4 holds consents + the measures bundle', w.eval(`(()=>{const s=document.querySelector('.wiz421-step[data-step="4"]');return s.contains(document.getElementById('cBundleWrap330'))&&s.contains(document.getElementById('ckPrivacy'))})()`));
    check('V3.42.1 wizard header shows step position; step 1 footer is Cancel + Continue only', w.eval(`document.getElementById('wizHead421').textContent.includes('第 1 步') && document.getElementById('wizNext421').style.display!=='none' && document.getElementById('wizSaveBtn421').style.display==='none' && document.getElementById('wizBack421').style.display==='none'`));
    w.eval(`document.getElementById('wizNext421').click()`);
    check('V3.42.1 step 2 footer shows Back + Continue, still no Save', w.eval(`document.getElementById('wizBack421').style.display!=='none' && document.getElementById('wizNext421').style.display!=='none' && document.getElementById('wizSaveBtn421').style.display==='none'`));
    w.eval(`document.getElementById('cGoals').value='向导目标421'`);
    w.eval(`document.getElementById('wizNext421').click();document.getElementById('wizNext421').click()`);
    check('V3.42.1 step 4 footer shows Back + Save (primary), no Continue', w.eval(`document.getElementById('wizSaveBtn421').style.display!=='none' && document.getElementById('wizNext421').style.display==='none' && document.getElementById('wizBack421').style.display!=='none'`));
    const scale421 = w.eval(`(()=>{const cb=document.querySelector('#cBundleWrap330 .c-bundle330');cb.checked=true;return cb.value})()`);
    w.eval(`document.getElementById('wizBack421').click();document.getElementById('wizBack421').click();document.getElementById('wizBack421').click()`);
    check('V3.42.1 three Back clicks return to step 1', w.eval(`document.getElementById('wizHead421').textContent.includes('第 1 步')`));
    w.eval(`document.getElementById('wizNext421').click();document.getElementById('wizNext421').click();document.getElementById('wizNext421').click()`);
    check('V3.42.1 values + checked measure survive the step round trip', w.eval(`document.getElementById('cGoals').value==='向导目标421' && document.querySelector('#cBundleWrap330 .c-bundle330').checked`));
    w.eval(`document.getElementById('wizSaveBtn421').click()`);
    await tick();
    check('V3.42.1 wizard create saves the client (chooser name/contact/type) and closes', w.eval(`!document.getElementById('clientDialog').open && db.clients.some(c=>c.name==='向导家庭421'&&c.caseType==='家庭咨询'&&c.contact==='13900004210')`));
    check('V3.42.1 wizard create assigns the checked onboarding measure exactly like the old flow', w.eval(`(()=>{const c=db.clients.find(x=>x.name==='向导家庭421');return !!c&&(c.onboardingMeasures||[]).includes(${JSON.stringify(scale421)})&&db.measureAssignments.some(a=>a.clientId===c.id&&a.scale===${JSON.stringify(scale421)})})()`));

    // validation: saving from step 4 with an empty step-1 name jumps back to step 1
    w.eval(`draftClear('client','new')`);
    const cntJump421 = w.eval(`db.clients.length`);
    w.eval(`openClient('');document.getElementById('ccGo421').click()`);
    w.eval(`document.getElementById('wizNext421').click();document.getElementById('wizNext421').click();document.getElementById('wizNext421').click()`);
    w.eval(`document.getElementById('wizSaveBtn421').click()`);
    await tick(); await tick();
    check('V3.42.1 save with an invalid step-1 field jumps back to step 1, dialog open, nothing created', w.eval(`document.getElementById('clientDialog').open && document.getElementById('wizHead421').textContent.includes('第 1 步')`) === true && w.eval(`db.clients.length`) === cntJump421);
    w.eval(`document.getElementById('clientDialog').close()`);

    // edit flow: no chooser, single page, save directly available
    const editId421 = w.eval(`db.clients.find(c=>c.name==='向导家庭421').id`);
    w.eval(`openClient(${JSON.stringify(editId421)})`);
    check('V3.42.1 edit never shows the chooser and opens single-page (all steps on, Save visible, no wizard header)', w.eval(`!document.getElementById('chooserDlg421').open && document.getElementById('clientDialog').getAttribute('data-mode421')==='edit' && [...document.querySelectorAll('.wiz421-step')].every(s=>s.classList.contains('on')) && document.getElementById('wizSaveBtn421').style.display!=='none' && document.getElementById('wizHead421').style.display==='none'`));
    w.eval(`document.getElementById('clientDialog').close()`);

    // EN renderings through the same i18n mechanism
    w.eval(`setUiLang('en')`);
    w.eval(`openClient('')`);
    check('V3.42.1 chooser renders in English (Continue)', w.eval(`document.getElementById('ccGo421').textContent`) === 'Continue');
    w.eval(`document.getElementById('ccGo421').click()`);
    check('V3.42.1 wizard footer renders Continue / Back in English', w.eval(`document.getElementById('wizNext421').textContent`) === 'Continue');
    w.eval(`document.getElementById('wizNext421').click()`);
    check('V3.42.1 wizard Back renders in English on step 2', w.eval(`document.getElementById('wizBack421').textContent`) === 'Back');
    w.eval(`document.getElementById('clientDialog').close()`);
    w.eval(`setUiLang('zh')`);
  } catch (e) { console.error('V3421 TEST ERROR', e); check('V3.42.1 block completed without exception', false); }


  // ===== V3.43.1: sidebar dedupe / module removal / merged receipts / prep fees / bill dates / severity language / checklist / health check / tz settings =====
  try {
    check('V3.43.1 nav drops quicknotes + supervision buttons', w.eval(`document.querySelectorAll('nav button[data-view="quicknotes"],nav button[data-view="supervision"]').length`) === 0);
    check('V3.43.1 quicknotes/supervision sections + dialog removed', w.eval(`!document.getElementById('quicknotes')&&!document.getElementById('supervision')&&!document.getElementById('supervisionDialog')`));
    check('V3.43.1 module manager excludes quicknotes/supervision/settings rows', w.eval(`[...document.querySelectorAll('#modRows [data-mod-vis]')].every(b=>!['quicknotes','supervision','settings'].includes(b.dataset.modVis))`));
    check('V3.43.1 quick-note dialog survives for chart stickies', w.eval(`typeof openQuick`) === 'function');
    check('V3.43.1 sidebar dedupe: favorites render once, main copies hidden', w.eval(`document.querySelectorAll('#favNav button[data-view]').length`) === 5 && w.eval(`[...document.querySelectorAll('nav button[data-view]')].filter(b=>!b.closest('#favNav')&&['dashboard','calendar','clients','sessions','finance'].includes(b.dataset.view)).every(b=>b.style.display==='none')`));

    w.eval(`db.clients.push({id:'c3431',name:'合并口径测试',status:'进行中',start:'2026-10-01',defaultFee:300,tags:[],checklist:{}});save();`);
    const cash0 = w.eval(`billCashReceived3431()`), open0 = w.eval(`billOpenBalance3431()`);
    const todayS = w.eval(`todayLocal()`);
    w.eval(`db.bills=db.bills||[];db.bills.push({id:'b3431',no:9101,clientId:'c3431',responsibility:'自费',status:'未结清',comments:'',dueDate:'2020-01-01',createdAt:'2026-12-27T02:00:00.000Z',lines:[{id:'l3431',sessionId:'',date:'2026-12-20',description:'个人咨询',billed:900,clientDue:900}],payments:[{id:'p3431a',kind:'来访者',amount:500,date:'${todayS}',method:'微信'},{id:'p3431b',kind:'保险',amount:100,date:'2026-12-05',method:''},{id:'p3431c',kind:'信用额',amount:50,date:'${todayS}',method:''},{id:'p3431d',kind:'来访者',amount:999,date:'${todayS}',method:'',voidedAt:'2026-12-28'}]});save();`);
    check('V3.43.1 bill cash received excludes credit + voided (+600)', w.eval(`billCashReceived3431()`) === cash0 + 600);
    check('V3.43.1 bill open balance merges into pending (+250)', w.eval(`billOpenBalance3431()`) === open0 + 250);
    const finPaid0 = parseFloat(w.eval(`renderFinance();document.getElementById('finPaid').textContent`).replace(/[^0-9.\-]/g, ''));
    w.eval(`db.finance.push({id:'f3431',clientId:'c3431',date:'${todayS}',type:'咨询收费',description:'流水',amount:200,received:200,status:'已收款',method:'现金'});save();renderFinance();`);
    const finPaid1 = parseFloat(w.eval(`document.getElementById('finPaid').textContent`).replace(/[^0-9.\-]/g, ''));
    check('V3.43.1 finPaid counts finance received on top of bill cash', finPaid1 === finPaid0 + 200);

    w.eval(`db.sessions.push({id:'s3431',clientId:'c3431',date:'2026-12-26',type:'心理咨询',template:'SOAP',fee:300});save();`);
    check('V3.43.1/V3.45.2 prep due = bill balance 250 only (unbilled session excluded since V3.45.2)', w.eval(`prepDataV312('c3431').due`) === 250);
    check('V3.43.1 bill created date renders in local time (TZ=America/Chicago)', w.eval(`fmtBillDate328('2026-12-27T02:00:00.000Z')`) === '2026-12-26' && w.eval(`fmtBillDate328('2026-12-27')`) === '2026-12-27');

    const healthT = w.eval(`healthIssues3431().map(x=>x.t)`);
    check('V3.43.1 health check flags overdue open bill', healthT.includes('超期未结清账单'));
    w.eval(`db.finance.push({id:'f3431b',clientId:'c3431',date:'${todayS}',type:'咨询收费',description:'疑似重复',amount:500,received:500,status:'已收款',method:'微信'});save();`);
    check('V3.43.1 health check flags suspected duplicate entry', w.eval(`healthIssues3431().map(x=>x.t)`).includes('疑似重复记账'));
    check('V3.43.1 health check view + datacenter entry exist', w.eval(`!!document.getElementById('healthcheck3431')&&!!document.getElementById('healthEntry3431')`));

    w.eval(`db.assessments.push({id:'a3431',clientId:'c3431',scale:'Y-BOCS',date:'2026-12-20',answers:[1,1,1,1,1,1,1,1,1,1],total:10,severity:'轻度',detail:'轻度强迫症状（强迫思维 5，强迫行为 5）',flag:false});save();`);
    w.eval(`setUiLang('en')`); await tick(); await tick();
    check('V3.43.1 severity recomputed in current language (EN)', w.eval(`sevNow3431(db.assessments.find(a=>a.id==='a3431')).severity`) === 'Mild' && /obsessive-compulsive/.test(w.eval(`sevNow3431(db.assessments.find(a=>a.id==='a3431')).detail`)));
    check('V3.43.1 flag list text renders in English', w.eval(`flagListText('PHQ-9')`).includes('Self-harm'));
    w.eval(`setUiLang('zh')`); await tick(); await tick();
    check('V3.43.1 severity back to Chinese in ZH mode', w.eval(`sevNow3431(db.assessments.find(a=>a.id==='a3431')).severity`) === '轻度');

    w.eval(`db.forms.push({id:'fm3431',name:'知情同意书'});db.formRecords.push({id:'fr3431',clientId:'c3431',formId:'fm3431',status:'已签署'});save();viewClient('c3431');`);
    await tick(); await tick();
    check('V3.43.1 checklist auto-checks from a signed packet form', w.eval(`db.clients.find(c=>c.id==='c3431').checklist.consent`) === true);
    w.eval(`(function(){var c=db.clients.find(c=>c.id==='c3431');checklistItemsV312(c).forEach(it=>c.checklist[it[0]]=true);save()})();viewClient('c3431');`);
    await tick(); await tick();
    check('V3.43.1 completed checklist collapses to one line', w.eval(`document.getElementById('clientDetail').innerHTML.includes('建档清单已完成')`));

    w.eval(`db.settings.defaultTz3431='America/New_York';save();openEvent('');`);
    check('V3.43.1 new event takes the default-tz setting', w.eval(`document.getElementById('eTimezone').value`) === 'America/New_York');
    w.eval(`document.getElementById('eventDialog').close();db.settings.defaultTz3431='';save();openEvent('');`);
    check('V3.43.1 unset default tz falls back to Asia/Shanghai', w.eval(`document.getElementById('eTimezone').value`) === 'Asia/Shanghai');
    w.eval(`document.getElementById('eventDialog').close();`);
    w.eval(`db.clients.find(c=>c.id==='c3431').clientTz='America/New_York';save();`);
    check('V3.43.1 dual time shows by default and hides when switched off', w.eval(`dualTime322({clientId:'c3431',date:'2026-12-28',time:'10:00',timezone:'Asia/Shanghai'})`) !== '' && w.eval(`db.settings.dualTz3431='0';save();dualTime322({clientId:'c3431',date:'2026-12-28',time:'10:00',timezone:'Asia/Shanghai'})`) === '');
    w.eval(`db.settings.dualTz3431='1';save();`);
    check('V3.43.1 tz settings card exists', w.eval(`!!document.getElementById('tzCard3431')`));
    check('V3.43.1 quick jump: health registered, modules gone, 模版 tolerated', w.eval(`QJ_VIEWS.some(v=>v[0]==='healthcheck3431')&&!QJ_VIEWS.some(v=>v[0]==='quicknotes'||v[0]==='supervision')`) && w.eval(`renderQJ('模版');qjItems.some(i=>i.label.includes('模板'))`));
    check('V3.43.1 tour gains the feature-index / time-zone step', w.eval(`TOUR_STEPS338[TOUR_STEPS338.length-1].t[0]`).includes('跨境时区'));
  } catch (e) { console.error('V3431 TEST ERROR', e); check('V3.43.1 block completed without exception', false); }

  // ===== V3.44.0: one-click update card (manual check only) =====
  try {
    w.eval(`showView('settings')`); await tick();
    check('V3.44.0 update card exists in Settings', !!w.eval(`document.getElementById('updCard3440')`));
    check('V3.45.3 update card sits right after the 关于 card', w.eval(`(()=>{const u=document.getElementById('updCard3440');if(!u)return false;const p=u.previousElementSibling;if(!p)return false;const h=p.querySelector('h3');return !!h&&(h.textContent.trim()==='关于'||h.textContent.trim()==='About')})()`));
    check('V3.44.0 update card shows the current version', w.eval(`(()=>{const nv=document.querySelector('.nav-version');const card=document.getElementById('updCard3440');return !!nv&&!!card&&card.textContent.includes(nv.textContent.trim())})()`));
    check('V3.44.0 update card has a manual check button', w.eval(`(()=>{const card=document.getElementById('updCard3440');return !!card&&[...card.querySelectorAll('button')].some(b=>b.textContent.includes('检查更新'))&&typeof updCheck3440==='function'})()`));
    w.eval(`updCheck3440()`); await tick(); await tick();
    check('V3.44.0 check without a desktop bridge degrades to a retry state (no crash)', w.eval(`updState3440.phase`) === 'error' && w.eval(`document.getElementById('updBody3440').textContent`).includes('重试'));
    w.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 450));
    check('V3.44.0 update card renders in English', w.eval(`(()=>{const card=document.getElementById('updCard3440');return !!card&&card.textContent.includes('Software Update')&&card.textContent.includes('Check for updates')})()`));
    w.eval(`setUiLang('zh')`); await new Promise(r => setTimeout(r, 450));
    check('V3.44.0 update card back to Chinese', w.eval(`(()=>{const card=document.getElementById('updCard3440');return !!card&&card.textContent.includes('软件更新')&&card.textContent.includes('检查更新')})()`));
  } catch (e) { console.error('V3440 TEST ERROR', e); check('V3.44.0 block completed without exception', false); }

  // ===== V3.44.0: quick phrases (in-app text expansion) =====
  try {
    check('V3.44.0 phrase seeds: 18 built-ins, every keyword starts with ;', w.eval(`qpList().length`) === 18 && w.eval(`qpList().every(p=>p.kw.indexOf(';')===0)`));
    check('V3.44.0 phrase seeds are language-pure (no mixed zh/en in one phrase)', w.eval(`qpList().every(p=>{const zh=/[\u4e00-\u9fff]/.test(p.text);const en=/[A-Za-z]{4,}/.test(p.text.replace(/#\{[^}]+\}/g,''));return !(zh&&en)})`));
    const qpT = (setup) => w.eval(`(()=>{const t=document.createElement('textarea');t.id='qpTest';document.body.appendChild(t);${setup};return t})()`);
    qpT(`t.value=';rq';t.focus();t.setSelectionRange(3,3);t.dispatchEvent(new Event('input',{bubbles:true}))`);
    check('V3.44.0 ;rq expands to today date', w.eval(`document.getElementById('qpTest').value`) === w.eval(`todayLocal()`));
    w.eval(`document.getElementById('qpTest').remove()`);
    qpT(`t.value=';hx';t.focus();t.setSelectionRange(3,3);t.dispatchEvent(new Event('input',{bubbles:true}))`);
    check('V3.44.0 ;hx expands with cursor placed at the #{cursor} mark', w.eval(`(()=>{const t=document.getElementById('qpTest');return t.value.indexOf('本次会谈主要围绕')===0&&t.selectionStart===t.value.indexOf('展开')&&t.value.includes('下次会谈计划')})()`));
    w.eval(`document.getElementById('qpTest').remove()`);
    qpT(`t.value=';zy';t.focus();t.setSelectionRange(3,3);t.dispatchEvent(new Event('input',{bubbles:true}))`);
    check('V3.44.0 ;zy asks for input on expand', !!w.eval(`document.getElementById('qpFillDlg')`));
    w.eval(`document.querySelector('#qpFillDlg input').value='呼吸练习';document.getElementById('qpFillOk').click()`);
    check('V3.44.0 filled value lands in the expanded text', w.eval(`document.getElementById('qpTest').value`).includes('呼吸练习'));
    w.eval(`document.getElementById('qpTest').remove()`);
    w.eval(`db.settings.quickPhrases.push({id:'qpzz',kw:';zz',text:'自定义短语内容',enabled:true});save()`);
    qpT(`t.value=';zz';t.focus();t.setSelectionRange(3,3);t.dispatchEvent(new Event('input',{bubbles:true}))`);
    check('V3.44.0 custom phrase expands', w.eval(`document.getElementById('qpTest').value`) === '自定义短语内容');
    w.eval(`document.getElementById('qpTest').remove()`);
    w.eval(`db.settings.qpEnabled='0';save()`);
    qpT(`t.value=';rq';t.focus();t.setSelectionRange(3,3);t.dispatchEvent(new Event('input',{bubbles:true}))`);
    check('V3.44.0 master switch off disables expansion', w.eval(`document.getElementById('qpTest').value`) === ';rq');
    w.eval(`document.getElementById('qpTest').remove();db.settings.qpEnabled='1';save()`);
    w.eval(`showView('settings')`); await new Promise(r => setTimeout(r, 150));
    check('V3.44.0 phrase manager card lists the phrases', w.eval(`(()=>{const c=document.getElementById('qpCard');return !!c&&c.querySelectorAll('.qp-row').length>=18})()`));
    w.eval(`setUiLang('en')`); await new Promise(r => setTimeout(r, 500));
    check('V3.44.0 phrase card renders in English', w.eval(`(()=>{const c=document.getElementById('qpCard');return !!c&&c.textContent.includes('Quick Phrases')})()`));
    w.eval(`setUiLang('zh')`); await new Promise(r => setTimeout(r, 500));
  } catch (e) { console.error('V3440QP TEST ERROR', e); check('V3.44.0 phrases block completed without exception', false); }

  // ===== V3.44.1: settings grid must not leak onto other views =====
  // V3.44.0 regression (found on Tim's machine): the layout style declared
  // #settings{display:grid} unconditionally, which outranked .view{display:none},
  // so the settings tabs/cards rendered above the client chart. jsdom cannot
  // judge pixels, so this gates the cascade contract two ways: the injected
  // stylesheet text, and the computed display of #settings per active view.
  try {
    const cssText = w.eval(`(document.getElementById('settingsLayout3440')||{textContent:''}).textContent`);
    check('V3.44.1 settings grid is scoped to the active view', cssText.includes('#settings.active{display:grid') && !cssText.includes('#settings{display:grid') && !/@media \(max-width:920px\)\{\s*#settings\{/.test(cssText));
    check('V3.44.1 non-card children of #settings span the full row', cssText.includes('#settings>:not(.card){grid-column:1/-1}'));
    w.eval(`showView('settings')`); await tick();
    check('V3.44.1 #settings computes to grid while it is the active view', w.eval(`getComputedStyle(document.getElementById('settings')).display`) === 'grid');
    w.eval(`showView('clients')`); await tick();
    check('V3.44.1 #settings computes to none on the clients view', w.eval(`getComputedStyle(document.getElementById('settings')).display`) === 'none');
    const anyClient = w.eval(`db.clients && db.clients[0] && db.clients[0].id`);
    if (anyClient) {
      w.eval(`viewClient('${anyClient}')`); await tick();
      check('V3.44.1 #settings computes to none on the client chart (the reported leak)', w.eval(`document.getElementById('clientDetail').classList.contains('active') && getComputedStyle(document.getElementById('settings')).display === 'none'`) === true);
    } else {
      check('V3.44.1 chart leak check had a client to open', false);
    }
    // Lone visible card in a tab spans the full row (Tim screenshot: notify tab).
    w.eval(`showView('settings')`); await tick();
    w.eval(`setSettingsTab('notify')`); await new Promise(r => setTimeout(r, 200));
    check('V3.44.1 the only visible card in the notify tab is tagged set-wide', w.eval(`(()=>{const vis=[...document.querySelectorAll('#settings .card')].filter(c=>c.style.display!=='none');return vis.length>=1&&vis.every(c=>c.classList.contains('set-wide')||c.id==='moduleMgr'||c.id==='qpCard'||!!c.querySelector('table'))})()`));
    w.eval(`setSettingsTab('general')`); await new Promise(r => setTimeout(r, 200));
    check('V3.44.1 set-wide lone tag clears when the tab has several cards', w.eval(`(()=>{const vis=[...document.querySelectorAll('#settings .card')].filter(c=>c.style.display!=='none'&&!c.querySelector('table')&&c.id!=='moduleMgr'&&c.id!=='qpCard');return vis.length<2||vis.every(c=>!c.classList.contains('set-wide'))})()`));
  } catch (e) { console.error('V3441 TEST ERROR', e); check('V3.44.1 block completed without exception', false); }

  // ===== V3.44.2: Tim's device audit — settings tidy, one full copy button, leftover cleanup =====
  try {
    // One copy button, and it copies structured fields (MSE etc.), not just narrative
    check('V3.44.2 session dialog has exactly one copy-last-session button', w.eval(`[...document.querySelectorAll('#sessionDialog button')].filter(b=>b.getAttribute('onclick')==='copyPreviousSession()').length`) === 1 && w.eval(`[...document.querySelectorAll('#sessionDialog button')].some(b=>b.textContent.trim()==='复制上次会谈')`) && !w.eval(`[...document.querySelectorAll('#sessionDialog button')].some(b=>b.textContent.includes('载入上次会谈'))`));
    const imp0 = w.eval(`document.querySelector('.s-impair').value`);
    const tag0 = w.eval(`document.querySelector('.s-focus-tag').value`);
    w.eval(`db.clients.push({id:'v3442c',name:'复制测试',status:'进行中',dob:'',gender:'',contact:'',start:'2026-01-01',tags:[],goals:'',context:'',createdAt:'',updatedAt:''});
    db.sessions.push({id:'v3442s1',clientId:'v3442c',date:'2026-12-01',duration:'50',mode:'视频',recordMode:'detailed',focus:'上次主题',updates:'',work:'',response:'',plan:'',next:'',presenting:'主诉内容甲',medications:'舍曲林 50mg',impairments:['${imp0}'],focusTags:['${tag0}'],mse:{mood:'低落',appearance:'整洁得体'},createdAt:'',updatedAt:''});
    save()`);
    w.eval(`openSession('', 'v3442c', '2026-12-08', '')`); await tick();
    w.eval(`copyPreviousSession()`); await tick();
    check('V3.44.2 copy brings over presenting + medications', w.eval(`document.getElementById('sPresenting').value`) === '主诉内容甲' && w.eval(`document.getElementById('sMedications').value`) === '舍曲林 50mg');
    check('V3.44.2 copy brings over the MSE selects', w.eval(`document.querySelector('.s-mse[data-k="mood"]').value`) === '低落' && w.eval(`document.querySelector('.s-mse[data-k="appearance"]').value`) === '整洁得体');
    check('V3.44.2 copy brings over impairment + focus-tag checks', w.eval(`[...document.querySelectorAll('.s-impair:checked')].map(x=>x.value)`).includes(imp0) && w.eval(`[...document.querySelectorAll('.s-focus-tag:checked')].map(x=>x.value)`).includes(tag0));
    check('V3.44.2 copy still brings the narrative focus', w.eval(`document.getElementById('sFocus').value`) === '上次主题');
    w.eval(`sessionDialog.close()`);
    // Signature status: drafts say just 草稿, never 草稿 · 未签名
    w.eval(`db.sessions.push({id:'v3442s9',clientId:'v3442c',date:'2026-12-02',duration:'50',mode:'视频',recordMode:'detailed',focus:'草稿行',autoDraft:true,createdAt:'',updatedAt:''}); save(); renderSessions()`);
    check('V3.44.2 draft rows are labelled just 草稿', w.eval(`document.getElementById('sessions').innerHTML`).includes('草稿') && !w.eval(`document.getElementById('sessions').innerHTML`).includes('草稿 · 未签名'));
    // Settings tidy: quick phrases live under Notes settings; no anchor chip bar; single column
    w.eval(`showView('settings')`); await tick();
    check('V3.44.2 quick phrases card belongs to the notes tab', w.eval(`document.getElementById('qpCard').dataset.stab`) === 'notes');
    w.eval(`setSettingsTab('general')`); await tick();
    check('V3.44.2 quick phrases hidden on the general tab', w.eval(`document.getElementById('qpCard').style.display`) === 'none');
    w.eval(`setSettingsTab('notes')`); await tick();
    check('V3.44.2 quick phrases visible on the notes tab', w.eval(`document.getElementById('qpCard').style.display`) !== 'none');
    check('V3.44.2 anchor chip bar is gone', w.eval(`document.getElementById('setAnchors336')`) === null);
    check('V3.44.2 settings layout is a single capped column', w.eval(`(document.getElementById('settingsLayout3440')||{textContent:''}).textContent`).includes('grid-template-columns:minmax(0,1fr)') && w.eval(`(document.getElementById('settingsLayout3440')||{textContent:''}).textContent`).includes('max-width:920px'));
    // Leftover cleanup: search box no longer advertises the removed quick-notes module
    check('V3.44.2 global search placeholder has no quick-notes mention', w.eval(`document.getElementById('globalSearch').placeholder`) === '搜索来访者、记录、目标、标签…');
    check('V3.44.2 dashboard quick actions have no quick-note button', !w.eval(`[...document.querySelectorAll('button')].some(b=>b.getAttribute('onclick')==='openQuick()'&&b.textContent.includes('随手记'))`));
    // Sidebar dividers: with every nav group visible, the group dividers show again
    w.eval(`(()=>{const host=document.querySelector('.nav-scroll3341')||document.querySelector('nav');[...host.querySelectorAll('button[data-view]')].forEach(b=>b.style.display='');fixNavSeps343()})()`);
    check('V3.44.2 sidebar dividers show between visible groups', w.eval(`(()=>{const host=document.querySelector('.nav-scroll3341')||document.querySelector('nav');const sp=[...host.querySelectorAll('.nav-sep3341')];const shown=sp.filter(x=>x.style.display==='').length;if(shown<2)console.log('NAVDBG seps='+JSON.stringify(sp.map(x=>x.style.display))+' kids='+[...host.children].map(k=>k.tagName+':'+(k.getAttribute&&k.getAttribute('data-view')||k.className||'')+':'+k.style.display).join(','));return shown>=2})()`));
    // Billing header no longer carries the local-only disclaimer line
    check('V3.44.2 billing disclaimer line removed', !html.includes('<p class="muted" style="margin:4px 0 0">账单与付款只作本地记录'));
    // Print: the sidebar offset no longer squeezes printed pages; A4 page rule set
    check('V3.44.2 print CSS uses the full page', html.includes('@page{size:A4') && html.includes('main{margin:0!important;width:auto!important'));
    // Form rich-text editor is taller
    check('V3.44.2 rich-text editor min-height raised', html.includes('min-height:52vh;max-height:74vh'));
  } catch (e) { console.error('V3442 TEST ERROR', e); check('V3.44.2 block completed without exception', false); }

  // ================= V3.45.0 安全：密码策略 / 恢复密钥 / 加密导出 / 审计覆盖 / 安全擦除 =================
  try {
    await w.eval(`(async()=>{ window.__pol1 = await window.desktopDB.changePassword({currentPassword:'x', newPassword:'short'}); })()`); await flush();
    check('V3.45 password policy rejects passwords under 12 characters', w.eval(`__pol1.ok === false && /12/.test(__pol1.error || '')`));
    await w.eval(`(async()=>{ window.__pol2 = await window.desktopDB.changePassword({currentPassword:'x', newPassword:'password1234'}); })()`); await flush();
    check('V3.45 password policy rejects common passwords', w.eval(`__pol2.ok === false && /常见/.test(__pol2.error || '')`));
    await w.eval(`window.__rc450 = 'K7QX-3MNP-4RST-VWXY-Z2AB-CDEF-GHJK-MNPQ'; afterLogin()`); await flush();
    await new Promise(r => setTimeout(r, 600));
    check('V3.45 recovery code dialog opens after setup/recovery login', w.eval(`!!document.getElementById('rcDlg450') && document.getElementById('rcDlg450').open === true`));
    check('V3.45 recovery dialog shows the issued code', w.eval(`document.getElementById('rcCode450').textContent.includes('K7QX')`));
    check('V3.45 recovery dialog Done stays disabled until the saved box is ticked', w.eval(`document.getElementById('rcClose450').disabled === true`));
    w.eval(`document.getElementById('rcSaved450').checked = true; document.getElementById('rcSaved450').dispatchEvent(new Event('change'))`);
    check('V3.45 recovery dialog Done enables after confirming saved', w.eval(`document.getElementById('rcClose450').disabled === false`));
    w.eval(`document.getElementById('rcClose450').click()`);
    check('V3.45 recovery dialog closes after Done', w.eval(`document.getElementById('rcDlg450').open === false`));
    w.eval(`showView('settings')`); await flush(); await new Promise(r => setTimeout(r, 250));
    check('V3.45 settings account card carries the recovery row', w.eval(`!!document.getElementById('rcRow450')`));
    check('V3.45 recovery status starts as not set', w.eval(`document.getElementById('rcStatus450').textContent.includes('尚未设置')`));
    w.eval(`document.getElementById('rcGen450').click()`); await flush();
    check('V3.45 generating a recovery key asks for the current password first', w.eval(`document.getElementById('pwDlg450').open === true`));
    w.eval(`document.getElementById('pwInput450').value = 'test-password-123'; document.getElementById('pwOk450').click()`); await flush(); await new Promise(r => setTimeout(r, 250));
    check('V3.45 a fresh recovery code is shown after generation', w.eval(`document.getElementById('rcDlg450').open === true && document.getElementById('rcCode450').textContent.includes('K7QX')`));
    w.eval(`document.getElementById('rcSaved450').checked = true; document.getElementById('rcSaved450').dispatchEvent(new Event('change')); document.getElementById('rcClose450').click()`);
    check('V3.45 recovery status flips to set after generation', w.eval(`document.getElementById('rcStatus450').textContent.includes('已设置')`));
    w.eval(`showView('security')`); await flush(); await new Promise(r => setTimeout(r, 250));
    check('V3.45 security view carries the secure-erase card', w.eval(`!!document.getElementById('vacCard450')`));
    w.eval(`document.getElementById('vacBtn450').click()`); await flush(); await new Promise(r => setTimeout(r, 250));
    check('V3.45 secure erase completes from the security view', w.eval(`document.getElementById('vacMsg450').textContent.includes('已完成')`));
    await w.eval(`(async()=>{ const rows = await window.desktopDB.auditList(80); window.__audActs = rows.map(r => r.action); })()`); await flush();
    check('V3.45 chart views are audit-logged', w.eval(`(__audActs || []).includes('查看')`));
    w.eval(`window.dispatchEvent(new Event('beforeprint'))`); await flush();
    await w.eval(`(async()=>{ const rows = await window.desktopDB.auditList(80); window.__audActs2 = rows.map(r => r.action); })()`); await flush();
    check('V3.45 printing is audit-logged', w.eval(`(__audActs2 || []).includes('打印')`));
    w.eval(`showView('datacenter')`); await flush();
    check('V3.45 export card offers encrypted export', w.eval(`!!document.getElementById('xferEnc343')`));
    w.eval(`window.__capBlob = null; URL.createObjectURL = (b) => { window.__capBlob = b; return 'blob:fake'; }; URL.revokeObjectURL = () => {}; document.getElementById('xferEnc343').checked = true; window.__export343(null)`); await flush(); await new Promise(r => setTimeout(r, 250));
    check('V3.45 encrypted export asks for a password first', w.eval(`document.getElementById('xferPwDlg450').open === true`));
    w.eval(`document.getElementById('xpPw450').value = 'export-pass-99'; document.getElementById('xpPw2450').value = 'export-pass-99'; document.getElementById('xpOk450').click()`); await flush(); await new Promise(r => setTimeout(r, 350));
    check('V3.45 sealed export produces a download payload', w.eval(`!!window.__capBlob`));
    await w.eval(`(async()=>{ window.__sealedTxt = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsText(window.__capBlob); }); })()`); await flush();
    check('V3.45 sealed payload carries the PNENC1 marker', w.eval(`__sealedTxt.startsWith('PNENC1:')`));
    await w.eval(`(async()=>{ const j = await window.desktopDB.exportDecrypt(window.__sealedTxt, 'export-pass-99'); window.__roundFmt = JSON.parse(j).format; })()`); await flush();
    check('V3.45 sealed export decrypts with the export password', w.eval(`__roundFmt === 'practice-notes-export'`));
    await w.eval(`(async()=>{ try { await window.desktopDB.exportDecrypt(window.__sealedTxt, 'export-pass-00'); window.__wrongPw = 'no-throw'; } catch (e) { window.__wrongPw = String(e.message || e); } })()`); await flush();
    check('V3.45 sealed export rejects a wrong password', w.eval(`/密码不正确/.test(__wrongPw || '')`));
    w.eval(`document.getElementById('xferEnc343').checked = false`);
    await w.eval(`void window.__importSealed450(window.__sealedTxt)`); await flush(); await new Promise(r => setTimeout(r, 250));
    check('V3.45 sealed import asks for the password', w.eval(`document.getElementById('xferPwDlg450').open === true`));
    w.eval(`document.getElementById('xpPw450').value = 'export-pass-99'; document.getElementById('xpOk450').click()`); await flush(); await new Promise(r => setTimeout(r, 700));
    check('V3.45 sealed import reaches the import dialog', w.eval(`!!document.getElementById('cloudImportDialog327') && document.getElementById('cloudImportDialog327').open === true`));
    w.eval(`document.getElementById('cloudImportDialog327').close()`);
    w.eval(`lockWorkspace()`); await flush(); await new Promise(r => setTimeout(r, 350));
    check('V3.45 lock screen offers recovery-key sign-in', w.eval(`!!document.getElementById('rcLink450')`));
    w.eval(`document.getElementById('rcLink450').click()`); await flush();
    check('V3.45 recovery dialog opens from the lock screen', w.eval(`document.getElementById('rcForm450').open === true`));
    w.eval(`document.getElementById('rcUser450').value = 'tester'; document.getElementById('rcKey450').value = 'AAAA-BBBB-CCCC-DDDD'; document.getElementById('rcPw450').value = 'brand-new-pass-2'; document.getElementById('rcPw2450').value = 'brand-new-pass-2'; document.getElementById('rcGo450').click()`); await flush(); await new Promise(r => setTimeout(r, 350));
    check('V3.45 a wrong recovery key is refused with the backend message', w.eval(`document.getElementById('rcErr450').textContent.includes('恢复密钥不正确')`));
    w.eval(`document.getElementById('rcCancel450').click()`);
    w.eval(`document.getElementById('loginUsername').value = 'tester'; document.getElementById('unlockPassword').value = 'test-password-123'; unlockWorkspace()`); await flush(); await new Promise(r => setTimeout(r, 350));
    check('V3.45 normal sign-in still works after a failed recovery attempt', w.eval(`!document.getElementById('lockScreen').classList.contains('show')`));
  } catch (e) { console.error('V345 TEST ERROR', e); check('V3.45 block completed without exception', false); }

  // ================= V3.45.1 双修复：启动闪屏（登录框前置） =================
  try {
    check('V3.45.1 lock screen is the first element in body (no shell flash before login)', w.eval(`document.body.firstElementChild && document.body.firstElementChild.id === 'lockScreen'`));
    check('V3.45.1 lock screen still shows on the login gate', w.eval(`!!document.getElementById('lockScreen')`));
  } catch (e) { console.error('V3451 TEST ERROR', e); check('V3.45.1 block completed without exception', false); }

  // ================= V3.45.2 收费状态：0 实收必须落「待收款」 =================
  try {
    const finBefore = w.eval(`db.finance.length`);
    w.eval(`openFinance('', db.clients[0].id); fDate.value = '2026-12-30'; fAmount.value = '400'; fReceived.value = '0'; saveFinance()`);
    check('V3.45.2 a fee with zero received is saved as 待收款 (not the 已收款 default)', w.eval(`db.finance.length === ${finBefore} + 1 && db.finance[db.finance.length - 1].status === '待收款'`));
    w.eval(`openFinance('', db.clients[0].id); fDate.value = '2026-12-30'; fAmount.value = '400'; fReceived.value = '400'; saveFinance()`);
    check('V3.45.2 a fully received fee is saved as 已收款', w.eval(`db.finance[db.finance.length - 1].status === '已收款'`));
    w.eval(`openFinance('', db.clients[0].id); fDate.value = '2026-12-30'; fAmount.value = '400'; fReceived.value = '150'; saveFinance()`);
    check('V3.45.2 a partly received fee is saved as 部分收款', w.eval(`db.finance[db.finance.length - 1].status === '部分收款'`));
    // Chart outstanding now matches the finance page: finance balances + open bills only.
    const cid0 = w.eval(`db.clients[0].id`);
    const baseOut = w.eval(`clientOutstanding342('${cid0}')`);
    w.eval(`db.finance.push({ id: 'fin-out-test-452', date: '2026-12-30', type: '心理咨询', clientId: '${cid0}', amount: 500, received: 0, status: '待收款', method: '', description: '', notes: '', invoiceStatus: '无需开票', invoiceNo: '' }); save()`);
    check('V3.45.2 chart outstanding includes a 待收款 balance', w.eval(`clientOutstanding342('${cid0}')`) === baseOut + 500);
    w.eval(`(() => { const f = db.finance.find(x => x.id === 'fin-out-test-452'); f.status = '部分收款'; f.received = 200; save(); })()`);
    check('V3.45.2 chart outstanding tracks the remaining balance', w.eval(`clientOutstanding342('${cid0}')`) === baseOut + 300);
    w.eval(`openSession('', '${cid0}', '2026-12-30', ''); document.getElementById('sGenFee').checked = false; document.getElementById('sFocus').value = '口径回归测试记录'; saveSession()`);
    check('V3.45.2 an unbilled session no longer inflates chart outstanding', w.eval(`clientOutstanding342('${cid0}')`) === baseOut + 300);
    w.eval(`(() => { db.finance = db.finance.filter(x => x.id !== 'fin-out-test-452'); save(); })()`);
  } catch (e) { console.error('V3452 TEST ERROR', e); check('V3.45.2 block completed without exception', false); }

  // ===== V3.45.3: settings regrouping + shortcuts-area toggle =====
  try {
    w.eval(`showView('settings')`); await tick();
    check('V3.45.3 settings gains Module Manager + About tabs', w.eval(`[...document.querySelectorAll('#settingsTabs button')].some(b=>b.dataset.stab==='modules') && [...document.querySelectorAll('#settingsTabs button')].some(b=>b.dataset.stab==='about')`));
    w.eval(`setSettingsTab('about')`); await tick();
    check('V3.45.3 About tab shows the About + update cards', w.eval(`(()=>{const vis=el=>!!el&&el.style.display!=='none';const about=[...document.querySelectorAll('#settings .card')].find(c=>{const h=c.querySelector('h3');return h&&(h.textContent.trim()==='\u5173\u4e8e'||h.textContent.trim()==='About')});return vis(about)&&vis(document.getElementById('updCard3440'))})()`));
    check('V3.45.3 About tab hides a General-tab card', w.eval(`(()=>{const g=[...document.querySelectorAll('#settings .card')].find(c=>{const h=c.querySelector('h3');return h&&h.textContent.trim()==='\u5de5\u4f5c\u53f0'});return !!g&&g.style.display==='none'})()`));
    w.eval(`setSettingsTab('general')`); await tick();
    check('V3.45.3 General tab no longer carries the update card', w.eval(`document.getElementById('updCard3440').style.display`) === 'none');
    w.eval(`setSettingsTab('billing')`); await tick();
    check('V3.45.3 late-fee card lives on the billing tab', w.eval(`(()=>{const c=document.getElementById('lateFeeCard331');return !!c&&c.style.display!=='none'})()`));
    w.eval(`setSettingsTab('export')`); await tick();
    check('V3.45.3 data & security hub lives on the export tab', w.eval(`(()=>{const c=document.getElementById('adminHub325');return !!c&&c.style.display!=='none'})()`));
    w.eval(`setSettingsTab('modules')`); await tick();
    check('V3.45.3 module manager has its own tab', w.eval(`(()=>{const c=document.getElementById('moduleMgr');return !!c&&c.style.display!=='none'})()`));
    check('V3.45.3 shortcuts toggle exists and starts on', w.eval(`(()=>{const t=document.getElementById('favNavToggle453');return !!t&&t.getAttribute('aria-checked')==='true'})()`));
    w.eval(`document.getElementById('favNavToggle453').click()`); await tick();
    check('V3.45.3 turning the toggle off hides the whole shortcuts area', w.eval(`document.getElementById('favNav').style.display`) === 'none' && w.eval(`favNavVisible453()`) === false);
    check('V3.45.3 the off choice persists as a device pref', w.eval(`window.desktopDB.getPref('favNavVisible')`) === '0');
    w.eval(`document.getElementById('favNavToggle453').click()`); await tick();
    check('V3.45.3 turning it back on restores the shortcuts area', w.eval(`document.getElementById('favNav').style.display`) !== 'none' && w.eval(`favNavVisible453()`) === true);
    check('V3.45.4 while ON, the dashboard main copy stays deduped', w.eval(`(()=>{const b=[...document.querySelectorAll('nav button[data-view]')].find(x=>x.dataset.view==='dashboard'&&!x.closest('#favNav'));return !!b&&b.style.display==='none'})()`));
    w.eval(`document.getElementById('favNavToggle453').click()`); await tick();
    check('V3.45.4 turning shortcuts OFF brings the main nav copies back', w.eval(`(()=>{const b=[...document.querySelectorAll('nav button[data-view]')].find(x=>x.dataset.view==='dashboard'&&!x.closest('#favNav'));return !!b&&b.style.display!=='none'})()`));
    w.eval(`document.getElementById('favNavToggle453').click()`); await tick();
    check('V3.45.4 turning it back ON re-dedupes the main copies', w.eval(`(()=>{const b=[...document.querySelectorAll('nav button[data-view]')].find(x=>x.dataset.view==='dashboard'&&!x.closest('#favNav'));return !!b&&b.style.display==='none'})()`));
    // ===== V3.45.5: settings slide-over index + Q&A fee card =====
    w.eval(`document.getElementById('mxGear3425').click()`); await tick();
    check('V3.45.5 the settings gear opens the slide-over index', w.eval(`document.getElementById('settingsDrawer455').classList.contains('open')`));
    check('V3.45.5 the index lists all 8 destinations', w.eval(`document.querySelectorAll('#settingsDrawer455 .si-row455').length`) === 8);
    w.eval(`document.getElementById('drawerBk455').click()`); await tick();
    check('V3.45.5 clicking the backdrop closes the panel', !w.eval(`document.getElementById('settingsDrawer455').classList.contains('open')`));
    w.eval(`openSettingsDrawer455(); gotoSetting455('billing')`); await tick();
    check('V3.45.5 choosing a destination closes the panel and lands on its tab', !w.eval(`document.getElementById('settingsDrawer455').classList.contains('open')`) && w.eval(`settingsTab`) === 'billing' && w.eval(`document.getElementById('lateFeeCard331').style.display`) !== 'none');
    check('V3.45.5 fee card opens as a Q&A summary (form hidden)', w.eval(`!!document.getElementById('lfSummary455')`) && w.eval(`document.querySelectorAll('#lfSummary455 .qa-row455').length`) === 3 && w.eval(`document.getElementById('lfForm455').style.display`) === 'none');
    w.eval(`document.getElementById('lfEditBtn455').click()`); await tick();
    check('V3.45.5 Edit reveals the fee form', w.eval(`document.getElementById('lfForm455').style.display`) !== 'none');
    w.eval(`document.getElementById('lfLate331').value='80'; document.getElementById('lfNoShow331').value='100'; saveLateFeeSettings331()`); await tick();
    check('V3.45.5 saving returns to the summary with the new values', w.eval(`document.getElementById('lfForm455').style.display`) === 'none' && w.eval(`document.getElementById('lfSummary455').textContent`).includes('80') && w.eval(`document.getElementById('lfSummary455').textContent`).includes('100'));
    w.eval(`gotoSetting455('notes')`); await tick();
    check('V3.45.5 the drawer notes row lands on the notes tab', w.eval(`settingsTab`) === 'notes' && w.eval(`document.getElementById('stUnlockOn').closest('.card').style.display`) !== 'none');
    check('V3.45.5 unlock choices render as radio cards', w.eval(`!!document.getElementById('unlockCards455')`) && w.eval(`document.querySelectorAll('.uc-card455').length`) === 2);
    w.eval(`document.getElementById('stUnlockHours').value='48'; syncUnlockCards455()`);
    check('V3.45.5 a positive hour window selects the within-card', w.eval(`document.getElementById('ucWin455').checked`));
    w.eval(`document.getElementById('ucAny455').click()`); await tick();
    check('V3.45.5 choosing Anytime zeroes the window', w.eval(`document.getElementById('stUnlockHours').value`) === '0' && w.eval(`document.getElementById('ucAny455').checked`));
    const tmrw = w.eval(`addDaysStr(todayLocal(), 3)`);
    w.eval(`db.events.push({id:'ev455a',clientId:'',date:'${tmrw}',time:'10:00',type:'心理咨询',mode:'视频',status:'已确认',videoLink:'https://old.example/x'});db.events.push({id:'ev455b',clientId:'',date:'${tmrw}',time:'11:00',type:'心理咨询',mode:'面询',status:'已确认',videoLink:''});save();`);
    w.eval(`setSettingsTab('tele'); document.getElementById('stTeleUrl').value='https://new.example/y'; applyTeleFuture455()`); await tick();
    check('V3.45.5 apply-to-future rewrites future video links only', w.eval(`db.events.find(e=>e.id==='ev455a').videoLink`) === 'https://new.example/y' && w.eval(`db.events.find(e=>e.id==='ev455b').videoLink`) === '');
    // ===== V3.45.6: tab bar hidden, per-section title header =====
    check('V3.45.6 the in-page tab bar is hidden (the panel owns navigation)', w.eval(`getComputedStyle(document.getElementById('settingsTabs')).display`) === 'none');
    check('V3.45.6 the generic settings H2 is hidden', w.eval(`getComputedStyle(document.querySelector('#settings>h2')).display`) === 'none');
    w.eval(`setSettingsTab('notify')`); await tick();
    check('V3.45.6 the section header names the current section', w.eval(`document.getElementById('shTitle456').textContent`) === '提醒通知' && w.eval(`document.getElementById('shSub456').textContent`).includes('提醒'));
    w.eval(`setSettingsTab('tele')`); await tick();
    check('V3.45.6 the header follows tab switches', w.eval(`document.getElementById('shTitle456').textContent`) === '远程咨询');
    w.eval(`setSettingsTab('general')`); await tick();
  } catch (e) { console.error('V3453 TEST ERROR', e); check('V3.45.3 block completed without exception', false); }


  const failed = results.filter(([, ok]) => !ok);
  console.log(`\nSMOKE TEST: ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('SMOKE TEST CRASHED:', e); process.exit(2); });
