/**
 * Cloud Sync & Google Drive Storage Engine — منصة MISS/ NERMEEN SAAD
 *
 * - Persists all platform data locally (instant load & offline support)
 * - Syncs all changes across all devices automatically via Google Apps Script + Google Drive
 * - Uploads PDFs, Videos (including large >25MB files via Drive v3 Resumable Upload),
 *   InstaPay receipts, logos, and backgrounds directly to Google Drive
 * - Automatically converts any pasted Google Drive link into an embedded preview + guarded download link
 */
(function () {
  const LS_DB_KEY = 'miss_nermeen_db_cache_v1';
  const LS_SESSION_KEY = 'miss_nermeen_session_v1';
  const LS_CLOUD_CFG_KEY = 'miss_nermeen_cloud_cfg_v1';
  const LS_VERSION_KEY = 'miss_nermeen_db_version_v1';

  const PERSISTENT_STATE_KEYS = [
    'adminCredentials',
    'subscriptionConfig',
    'securityConfig',
    'securityViolations',
    'lockedAccounts',
    'deviceBindings',
    'activeSessions',
    'branding',
    'curriculum',
    'pdfs',
    'videos',
    'exams',
    'pdfExamSubmissions',
    'alerts',
    'students',
    'instaPayReceipts',
    'regRequests',
    'passwordResets',
    'accounts'
  ];

  // Files <= 22 MB use direct Apps Script base64 upload; larger files use Drive v3 Resumable Upload
  const DIRECT_UPLOAD_MAX_BYTES = 22 * 1024 * 1024;

  const cloudMeta = {
    scriptUrl: '',
    apiKey: '',
    pollIntervalMs: 15000,
    remoteVersion: 0,
    lastSyncedAt: 0,
    isSyncing: false,
    isConnected: false,
    folders: null,
    pollTimer: null,
    pendingSaveTimer: null
  };

  /* ------------------------------------------------------------------------ */
  /* Configuration Loader (config.js + localStorage + ?cloud= share link)     */
  /* ------------------------------------------------------------------------ */

  function loadCloudConfig() {
    const fileCfg = window.PLATFORM_CLOUD_CONFIG || {};
    let savedCfg = {};
    try {
      savedCfg = JSON.parse(localStorage.getItem(LS_CLOUD_CFG_KEY) || '{}') || {};
    } catch (e) {}

    // Support one-click shareable URL: ?cloud=<base64-url> or ?scriptUrl=<url>
    try {
      const params = new URLSearchParams(window.location.search);
      let urlFromParam = '';
      if (params.get('cloud')) {
        try {
          urlFromParam = atob(params.get('cloud'));
        } catch (e) {
          urlFromParam = decodeURIComponent(params.get('cloud'));
        }
      } else if (params.get('scriptUrl')) {
        urlFromParam = params.get('scriptUrl');
      }
      if (urlFromParam && urlFromParam.startsWith('https://script.google.com/')) {
        savedCfg.scriptUrl = urlFromParam.trim();
        if (params.get('key')) savedCfg.apiKey = params.get('key').trim();
        localStorage.setItem(LS_CLOUD_CFG_KEY, JSON.stringify(savedCfg));
        // Clean the URL so students see a neat link
        const cleanUrl = window.location.origin + window.location.pathname + window.location.hash;
        window.history.replaceState({}, document.title, cleanUrl);
      }
    } catch (e) {}

    cloudMeta.scriptUrl = (savedCfg.scriptUrl || fileCfg.scriptUrl || '').trim();
    cloudMeta.apiKey = (savedCfg.apiKey || fileCfg.apiKey || '').trim();
    cloudMeta.pollIntervalMs = Number(fileCfg.pollIntervalMs || 15000);
    cloudMeta.remoteVersion = Number(localStorage.getItem(LS_VERSION_KEY) || 0);
  }

  function saveCloudConfig(scriptUrl, apiKey) {
    cloudMeta.scriptUrl = String(scriptUrl || '').trim();
    cloudMeta.apiKey = String(apiKey || '').trim();
    localStorage.setItem(LS_CLOUD_CFG_KEY, JSON.stringify({
      scriptUrl: cloudMeta.scriptUrl,
      apiKey: cloudMeta.apiKey
    }));
  }

  function hasCloudBackend() {
    return Boolean(cloudMeta.scriptUrl && cloudMeta.scriptUrl.startsWith('https://script.google.com/'));
  }

  /* ------------------------------------------------------------------------ */
  /* Sync Status Indicator UI                                                 */
  /* ------------------------------------------------------------------------ */

  function updateSyncBadgeUI(status, detailText) {
    const pill = document.getElementById('cloud-sync-status-pill');
    const textEl = document.getElementById('cloud-sync-status-text');
    const dotEl = document.getElementById('cloud-sync-status-dot');
    if (!pill || !textEl || !dotEl) return;

    const map = {
      connected: {
        dot: 'bg-emerald-400',
        cls: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200',
        label: detailText || 'متزامن مع Google Drive'
      },
      syncing: {
        dot: 'bg-amber-400 animate-pulse',
        cls: 'bg-amber-500/15 border-amber-400/40 text-amber-200',
        label: detailText || 'جاري المزامنة...'
      },
      offline: {
        dot: 'bg-rose-400',
        cls: 'bg-rose-500/15 border-rose-400/40 text-rose-200',
        label: detailText || 'غير متصل (محفوظ محلياً)'
      },
      local: {
        dot: 'bg-sky-400',
        cls: 'bg-slate-800 border-slate-600 text-slate-300',
        label: detailText || 'حفظ محلي (اربط Google Drive للمزامنة)'
      }
    };

    const cfg = map[status] || map.local;
    pill.className = `inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-[11px] font-bold transition cursor-pointer ${cfg.cls}`;
    dotEl.className = `w-2 h-2 rounded-full ${cfg.dot}`;
    textEl.textContent = cfg.label;
  }

  /* ------------------------------------------------------------------------ */
  /* Local Persistence Helpers (State + Session)                              */
  /* ------------------------------------------------------------------------ */

  function extractPersistableState(stateObj) {
    const out = {};
    PERSISTENT_STATE_KEYS.forEach((k) => {
      if (stateObj[k] !== undefined) {
        out[k] = stateObj[k];
      }
    });
    return out;
  }

  function applyCloudDataToState(stateObj, dataObj) {
    if (!dataObj || typeof dataObj !== 'object') return;
    PERSISTENT_STATE_KEYS.forEach((k) => {
      if (dataObj[k] !== undefined) {
        stateObj[k] = dataObj[k];
      }
    });
    // Ensure currentUser stays consistent with updated student record if logged in
    if (stateObj.currentUser && stateObj.currentUser.studentCode && Array.isArray(stateObj.students)) {
      const updatedSt = stateObj.students.find(
        (s) => String(s.code).toUpperCase() === String(stateObj.currentUser.studentCode).toUpperCase()
      );
      if (updatedSt) {
        stateObj.currentUser.grade = updatedSt.grade;
        stateObj.currentUser.cleanName = updatedSt.name;
        if (Array.isArray(updatedSt.allowedSubjects)) {
          stateObj.currentUser.allowedSubjects = updatedSt.allowedSubjects.slice();
        }
      }
    }
  }

  function saveStateLocally(stateObj) {
    try {
      const snapshot = extractPersistableState(stateObj);
      localStorage.setItem(LS_DB_KEY, JSON.stringify(snapshot));
    } catch (err) {
      console.warn('LocalStorage quota warning:', err);
    }
  }

  function loadStateLocally(stateObj) {
    try {
      const raw = localStorage.getItem(LS_DB_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        applyCloudDataToState(stateObj, parsed);
        return true;
      }
    } catch (e) {}
    return false;
  }

  function saveSessionLocally(stateObj) {
    try {
      localStorage.setItem(LS_SESSION_KEY, JSON.stringify({
        role: stateObj.role,
        isTeacherAuthenticated: stateObj.isTeacherAuthenticated,
        currentUser: stateObj.currentUser,
        activeStudentCode: stateObj.activeStudentCode
      }));
    } catch (e) {}
  }

  function loadSessionLocally(stateObj) {
    try {
      const raw = localStorage.getItem(LS_SESSION_KEY);
      if (!raw) return;
      const sess = JSON.parse(raw);
      if (sess && sess.currentUser) {
        stateObj.currentUser = sess.currentUser;
        stateObj.activeStudentCode = sess.activeStudentCode || stateObj.activeStudentCode;
        stateObj.isTeacherAuthenticated = Boolean(sess.isTeacherAuthenticated);
        stateObj.role = (sess.role === 'teacher' && !stateObj.isTeacherAuthenticated) ? 'student' : (sess.role || 'student');
      }
    } catch (e) {}
  }

  /* ------------------------------------------------------------------------ */
  /* Google Apps Script HTTP Client (CORS-safe text/plain POST + GET)         */
  /* ------------------------------------------------------------------------ */

  async function gasGet(action, extraParams = {}) {
    if (!hasCloudBackend()) throw new Error('لم يتم ربط رابط Google Apps Script بعد.');
    const url = new URL(cloudMeta.scriptUrl);
    url.searchParams.set('action', action);
    if (cloudMeta.apiKey) url.searchParams.set('apiKey', cloudMeta.apiKey);
    Object.keys(extraParams).forEach((k) => url.searchParams.set(k, extraParams[k]));
    url.searchParams.set('_t', String(Date.now()));

    const res = await fetch(url.toString(), {
      method: 'GET',
      redirect: 'follow'
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'خطأ غير متوقع من السيرفر');
    return data;
  }

  async function gasPost(payload) {
    if (!hasCloudBackend()) throw new Error('لم يتم ربط رابط Google Apps Script بعد.');
    const body = Object.assign({}, payload);
    if (cloudMeta.apiKey) body.apiKey = cloudMeta.apiKey;

    // IMPORTANT: text/plain avoids CORS preflight OPTIONS which Google Apps Script rejects
    const res = await fetch(cloudMeta.scriptUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'خطأ أثناء الحفظ على Google Drive');
    return data;
  }

  /* ------------------------------------------------------------------------ */
  /* Sync Operations (Pull, Poll, Push Full State, Atomic Student Actions)    */
  /* ------------------------------------------------------------------------ */

  async function pullFromCloud(stateObj, silent = false) {
    if (!hasCloudBackend()) {
      updateSyncBadgeUI('local');
      return false;
    }
    if (cloudMeta.isSyncing) return false;
    cloudMeta.isSyncing = true;
    if (!silent) updateSyncBadgeUI('syncing', 'جاري تحميل أحدث البيانات...');

    try {
      const resp = await gasGet('getState');
      if (resp.folders) cloudMeta.folders = resp.folders;

      if (resp.empty || !resp.data) {
        // First time ever connecting to this Google Drive -> seed with current state!
        const seeded = await gasPost({
          action: 'saveState',
          data: extractPersistableState(stateObj)
        });
        cloudMeta.remoteVersion = Number(seeded.version || 1);
        localStorage.setItem(LS_VERSION_KEY, String(cloudMeta.remoteVersion));
        cloudMeta.isConnected = true;
        cloudMeta.lastSyncedAt = Date.now();
        updateSyncBadgeUI('connected');
        return true;
      }

      applyCloudDataToState(stateObj, resp.data);
      saveStateLocally(stateObj);
      cloudMeta.remoteVersion = Number(resp.version || 1);
      localStorage.setItem(LS_VERSION_KEY, String(cloudMeta.remoteVersion));
      cloudMeta.isConnected = true;
      cloudMeta.lastSyncedAt = Date.now();
      updateSyncBadgeUI('connected');

      if (typeof window.onCloudHydrated === 'function') window.onCloudHydrated();
      if (typeof window.applyPlatformBranding === 'function') window.applyPlatformBranding();
      if (typeof window.renderAll === 'function') window.renderAll();
      return true;
    } catch (err) {
      console.warn('Cloud pull failed:', err);
      cloudMeta.isConnected = false;
      updateSyncBadgeUI('offline', 'تعذر الاتصال بالسحابة (يعمل محلياً)');
      return false;
    } finally {
      cloudMeta.isSyncing = false;
    }
  }

  async function checkForRemoteUpdates(stateObj) {
    if (!hasCloudBackend() || cloudMeta.isSyncing || document.hidden) return;
    // Do not interrupt active quiz timer UI if a quiz is currently open
    const quizModal = document.getElementById('modal-quiz-engine');
    if (quizModal && !quizModal.classList.contains('hidden')) return;

    try {
      const check = await gasGet('checkVersion');
      if (!check.empty && Number(check.version || 0) !== Number(cloudMeta.remoteVersion || 0)) {
        await pullFromCloud(stateObj, true);
      } else {
        cloudMeta.isConnected = true;
        updateSyncBadgeUI('connected');
      }
    } catch (e) {
      updateSyncBadgeUI('offline', 'غير متصل بالسحابة');
    }
  }

  async function pushStateToCloud(stateObj, reasonLabel = '') {
    saveStateLocally(stateObj);
    saveSessionLocally(stateObj);

    if (!hasCloudBackend()) {
      updateSyncBadgeUI('local');
      return { ok: true, localOnly: true };
    }

    updateSyncBadgeUI('syncing', reasonLabel || 'جاري حفظ التعديلات على Drive...');
    try {
      const resp = await gasPost({
        action: 'saveState',
        data: extractPersistableState(stateObj)
      });
      cloudMeta.remoteVersion = Number(resp.version || cloudMeta.remoteVersion + 1);
      localStorage.setItem(LS_VERSION_KEY, String(cloudMeta.remoteVersion));
      if (resp.folders) cloudMeta.folders = resp.folders;
      cloudMeta.isConnected = true;
      cloudMeta.lastSyncedAt = Date.now();
      updateSyncBadgeUI('connected', 'تم الحفظ والمزامنة ✓');
      return resp;
    } catch (err) {
      console.warn('Cloud push failed:', err);
      updateSyncBadgeUI('offline', 'فشل الرفع للسحابة (محفوظ محلياً)');
      if (typeof window.showToast === 'function') {
        window.showToast('تم الحفظ على جهازك، لكن تعذر الاتصال بـ Google Drive الآن.', 'amber');
      }
      return { ok: false, error: err.message };
    }
  }

  async function pushStudentAction(stateObj, subAction, payload) {
    saveStateLocally(stateObj);
    saveSessionLocally(stateObj);

    if (!hasCloudBackend()) {
      updateSyncBadgeUI('local');
      return { ok: true, localOnly: true };
    }

    updateSyncBadgeUI('syncing', 'جاري مزامنة البيانات...');
    try {
      const resp = await gasPost({
        action: 'studentAction',
        subAction: subAction,
        payload: payload,
        fallbackData: extractPersistableState(stateObj)
      });
      if (resp.data) {
        applyCloudDataToState(stateObj, resp.data);
        saveStateLocally(stateObj);
      }
      cloudMeta.remoteVersion = Number(resp.version || cloudMeta.remoteVersion + 1);
      localStorage.setItem(LS_VERSION_KEY, String(cloudMeta.remoteVersion));
      cloudMeta.isConnected = true;
      cloudMeta.lastSyncedAt = Date.now();
      updateSyncBadgeUI('connected', 'تمت المزامنة ✓');
      if (typeof window.renderAll === 'function') window.renderAll();
      return resp;
    } catch (err) {
      console.warn('Student action sync failed:', err);
      updateSyncBadgeUI('offline', 'محفوظ محلياً (تعذر الاتصال)');
      return { ok: false, error: err.message };
    }
  }

  async function syncSecurityEventToCloud(stateObj, violationObj, lockEntry) {
    saveStateLocally(stateObj);
    saveSessionLocally(stateObj);

    if (!hasCloudBackend()) {
      return { ok: true, localOnly: true };
    }

    try {
      const resp = await gasGet('getState');
      if (resp.folders) cloudMeta.folders = resp.folders;

      const baseData = (!resp.empty && resp.data && typeof resp.data === 'object')
        ? Object.assign({}, resp.data)
        : extractPersistableState(stateObj);

      const remoteViolations = Array.isArray(baseData.securityViolations) ? baseData.securityViolations.slice() : [];
      if (violationObj && violationObj.id) {
        if (!remoteViolations.some((v) => v && v.id === violationObj.id)) {
          remoteViolations.unshift(violationObj);
        }
      }
      baseData.securityViolations = remoteViolations.slice(0, 150);

      const remoteLocks = (baseData.lockedAccounts && typeof baseData.lockedAccounts === 'object' && !Array.isArray(baseData.lockedAccounts))
        ? Object.assign({}, baseData.lockedAccounts)
        : {};
      if (lockEntry && lockEntry.studentCode) {
        const lockKey = String(lockEntry.studentCode).trim().toUpperCase();
        remoteLocks[lockKey] = lockEntry;
      }
      baseData.lockedAccounts = remoteLocks;

      stateObj.securityViolations = baseData.securityViolations;
      stateObj.lockedAccounts = baseData.lockedAccounts;
      saveStateLocally(stateObj);

      const saved = await gasPost({
        action: 'saveState',
        data: baseData
      });
      cloudMeta.remoteVersion = Number(saved.version || cloudMeta.remoteVersion + 1);
      localStorage.setItem(LS_VERSION_KEY, String(cloudMeta.remoteVersion));
      if (saved.folders) cloudMeta.folders = saved.folders;
      cloudMeta.isConnected = true;
      cloudMeta.lastSyncedAt = Date.now();
      return { ok: true, version: cloudMeta.remoteVersion };
    } catch (err) {
      console.warn('Security event sync failed (kept locally):', err);
      return { ok: false, error: err.message };
    }
  }

  async function syncDeviceSessionToCloud(stateObj, studentCode, bindingObj, sessionObj, violationObj, lockEntry) {
    saveStateLocally(stateObj);
    saveSessionLocally(stateObj);

    if (!hasCloudBackend()) {
      return { ok: true, localOnly: true };
    }

    const codeUpper = String(studentCode || '').trim().toUpperCase();
    try {
      const resp = await gasGet('getState');
      if (resp.folders) cloudMeta.folders = resp.folders;

      const baseData = (!resp.empty && resp.data && typeof resp.data === 'object')
        ? Object.assign({}, resp.data)
        : extractPersistableState(stateObj);

      const remoteBindings = (baseData.deviceBindings && typeof baseData.deviceBindings === 'object' && !Array.isArray(baseData.deviceBindings))
        ? Object.assign({}, baseData.deviceBindings)
        : {};
      if (codeUpper && bindingObj && typeof bindingObj === 'object') {
        remoteBindings[codeUpper] = bindingObj;
      }
      baseData.deviceBindings = remoteBindings;

      const remoteSessions = (baseData.activeSessions && typeof baseData.activeSessions === 'object' && !Array.isArray(baseData.activeSessions))
        ? Object.assign({}, baseData.activeSessions)
        : {};
      if (codeUpper) {
        if (sessionObj && typeof sessionObj === 'object') {
          remoteSessions[codeUpper] = sessionObj;
        } else if (sessionObj === null) {
          delete remoteSessions[codeUpper];
        }
      }
      baseData.activeSessions = remoteSessions;

      if (violationObj && violationObj.id) {
        const remoteViolations = Array.isArray(baseData.securityViolations) ? baseData.securityViolations.slice() : [];
        if (!remoteViolations.some((v) => v && v.id === violationObj.id)) {
          remoteViolations.unshift(violationObj);
        }
        baseData.securityViolations = remoteViolations.slice(0, 150);
        stateObj.securityViolations = baseData.securityViolations;
      }

      if (lockEntry && lockEntry.studentCode) {
        const remoteLocks = (baseData.lockedAccounts && typeof baseData.lockedAccounts === 'object' && !Array.isArray(baseData.lockedAccounts))
          ? Object.assign({}, baseData.lockedAccounts)
          : {};
        remoteLocks[String(lockEntry.studentCode).trim().toUpperCase()] = lockEntry;
        baseData.lockedAccounts = remoteLocks;
        stateObj.lockedAccounts = baseData.lockedAccounts;
      }

      stateObj.deviceBindings = baseData.deviceBindings;
      stateObj.activeSessions = baseData.activeSessions;
      saveStateLocally(stateObj);

      const saved = await gasPost({
        action: 'saveState',
        data: baseData
      });
      cloudMeta.remoteVersion = Number(saved.version || cloudMeta.remoteVersion + 1);
      localStorage.setItem(LS_VERSION_KEY, String(cloudMeta.remoteVersion));
      if (saved.folders) cloudMeta.folders = saved.folders;
      cloudMeta.isConnected = true;
      cloudMeta.lastSyncedAt = Date.now();
      return { ok: true, version: cloudMeta.remoteVersion };
    } catch (err) {
      console.warn('Device session sync failed (kept locally):', err);
      return { ok: false, error: err.message };
    }
  }

  async function syncPdfExamSubmissionToCloud(stateObj, submissionObj) {
    saveStateLocally(stateObj);
    saveSessionLocally(stateObj);

    if (!hasCloudBackend()) {
      updateSyncBadgeUI('local');
      return { ok: true, localOnly: true };
    }

    updateSyncBadgeUI('syncing', 'جاري رفع ومزامنة حل الامتحان...');
    try {
      const resp = await gasGet('getState');
      if (resp.folders) cloudMeta.folders = resp.folders;

      const baseData = (!resp.empty && resp.data && typeof resp.data === 'object')
        ? Object.assign({}, resp.data)
        : extractPersistableState(stateObj);

      const list = Array.isArray(baseData.pdfExamSubmissions) ? baseData.pdfExamSubmissions.slice() : [];
      if (submissionObj && submissionObj.examId && submissionObj.studentCode) {
        const subCodeUpper = String(submissionObj.studentCode).trim().toUpperCase();
        const filtered = list.filter((s) => !(
          s &&
          (s.id === submissionObj.id ||
            (s.examId === submissionObj.examId &&
             String(s.studentCode || '').trim().toUpperCase() === subCodeUpper &&
             s.status !== 'graded'))
        ));
        filtered.unshift(submissionObj);
        baseData.pdfExamSubmissions = filtered;
      } else {
        baseData.pdfExamSubmissions = list;
      }

      stateObj.pdfExamSubmissions = baseData.pdfExamSubmissions;
      saveStateLocally(stateObj);

      const saved = await gasPost({
        action: 'saveState',
        data: baseData
      });
      cloudMeta.remoteVersion = Number(saved.version || cloudMeta.remoteVersion + 1);
      localStorage.setItem(LS_VERSION_KEY, String(cloudMeta.remoteVersion));
      if (saved.folders) cloudMeta.folders = saved.folders;
      cloudMeta.isConnected = true;
      cloudMeta.lastSyncedAt = Date.now();
      updateSyncBadgeUI('connected', 'تم إرسال حل الامتحان ✓');
      return { ok: true, version: cloudMeta.remoteVersion };
    } catch (err) {
      console.warn('PDF exam submission cloud sync failed (kept locally):', err);
      updateSyncBadgeUI('offline', 'تم حفظ الحل محلياً (تعذر الاتصال)');
      return { ok: false, error: err.message };
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Google Drive Link Helpers (Auto-Embed PDFs, Videos & Images)             */
  /* ------------------------------------------------------------------------ */

  function extractGoogleDriveFileId(url) {
    if (!url || typeof url !== 'string') return '';
    const clean = url.trim();
    const patterns = [
      /drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,})/,
      /drive\.google\.com\/open\?[^#]*id=([a-zA-Z0-9_-]{10,})/,
      /drive\.google\.com\/uc\?[^#]*id=([a-zA-Z0-9_-]{10,})/,
      /docs\.google\.com\/(?:document|presentation|spreadsheets|file)\/d\/([a-zA-Z0-9_-]{10,})/,
      /lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]{10,})/
    ];
    for (const rx of patterns) {
      const m = clean.match(rx);
      if (m && m[1]) return m[1];
    }
    return '';
  }

  function getDrivePreviewUrl(url) {
    const id = extractGoogleDriveFileId(url);
    return id ? `https://drive.google.com/file/d/${id}/preview` : '';
  }

  function getDriveDownloadUrl(url) {
    const id = extractGoogleDriveFileId(url);
    return id ? `https://drive.google.com/uc?export=download&id=${id}` : url;
  }

  function getDriveImageUrl(url) {
    const id = extractGoogleDriveFileId(url);
    return id ? `https://lh3.googleusercontent.com/d/${id}` : url;
  }

  /* ------------------------------------------------------------------------ */
  /* Google Drive File Upload (Base64 <= 22MB + Resumable Upload > 22MB)      */
  /* ------------------------------------------------------------------------ */

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('تعذر قراءة الملف من الجهاز'));
      reader.readAsDataURL(file);
    });
  }

  function compressImageToDataUrl(file, maxWidth = 1400, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const objUrl = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(objUrl);
        let w = img.width;
        let h = img.height;
        if (w > maxWidth) {
          h = Math.round((h * maxWidth) / w);
          w = maxWidth;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        resolve(canvas.toDataURL(mime, quality));
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        readFileAsBase64(file).then(resolve).catch(reject);
      };
      img.src = objUrl;
    });
  }

  function uploadViaResumableUrl(uploadUrl, file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', uploadUrl, true);
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && typeof onProgress === 'function') {
          const pct = Math.min(98, Math.round((ev.loaded / ev.total) * 100));
          onProgress(pct, (ev.loaded / (1024 * 1024)).toFixed(1), (ev.total / (1024 * 1024)).toFixed(1));
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const parsed = JSON.parse(xhr.responseText || '{}');
            if (parsed.id) {
              resolve(parsed);
              return;
            }
          } catch (e) {}
          reject(new Error('تم الرفع لكن تعذر قراءة معرّف الملف من Google Drive'));
        } else {
          reject(new Error(`فشل الرفع المباشر إلى Google Drive (HTTP ${xhr.status})`));
        }
      };

      xhr.onerror = () => {
        reject(new Error('تعذر إتمام الرفع المباشر للملف الكبير من المتصفح.'));
      };

      xhr.send(file);
    });
  }

  async function uploadFileToGoogleDrive(file, folderKey, onProgress) {
    if (!file) throw new Error('لم يتم اختيار ملف');
    const sizeMB = (file.size / (1024 * 1024)).toFixed(1);

    if (!hasCloudBackend()) {
      // Offline / not-yet-configured fallback
      if (folderKey === 'images') {
        const compressed = await compressImageToDataUrl(file);
        return { ok: true, localFallback: true, imageUrl: compressed, previewUrl: compressed, downloadUrl: compressed };
      }
      throw new Error('اربط المنصة بحساب Google Drive أولاً من "إعدادات السحابة" لرفع الملفات الكبيرة ومشاركتها مع كل الأجهزة.');
    }

    // Small/Medium files (<= 22 MB): direct base64 upload via Apps Script (100% CORS-free)
    if (file.size <= DIRECT_UPLOAD_MAX_BYTES) {
      if (typeof onProgress === 'function') onProgress(20, '0', sizeMB);
      const base64Data = folderKey === 'images' && file.size > 1.5 * 1024 * 1024
        ? await compressImageToDataUrl(file)
        : await readFileAsBase64(file);

      if (typeof onProgress === 'function') onProgress(55, (file.size / (2 * 1024 * 1024)).toFixed(1), sizeMB);
      const res = await gasPost({
        action: 'uploadFile',
        folder: folderKey,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        base64Data: base64Data
      });
      if (typeof onProgress === 'function') onProgress(100, sizeMB, sizeMB);
      if (res.folders) cloudMeta.folders = res.folders;
      return res;
    }

    // LARGE files (> 22 MB — e.g. 50MB to 2GB videos or huge PDFs): Drive v3 Resumable Upload
    if (typeof onProgress === 'function') onProgress(5, '0', sizeMB);
    const session = await gasPost({
      action: 'createResumableUpload',
      folder: folderKey,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      fileSize: file.size,
      origin: window.location.origin
    });

    if (!session.uploadUrl) {
      const err = new Error('تعذر تهيئة الرفع المباشر للملف الكبير. يمكنك رفعه مباشرة في مجلد Google Drive ولصق الرابط هنا.');
      err.folderUrl = session.folderUrl || (cloudMeta.folders && cloudMeta.folders[folderKey]) || '';
      throw err;
    }

    const uploaded = await uploadViaResumableUrl(session.uploadUrl, file, onProgress);
    const finalized = await gasPost({
      action: 'finalizeDriveFile',
      fileId: uploaded.id
    });
    if (typeof onProgress === 'function') onProgress(100, sizeMB, sizeMB);
    return finalized;
  }

  async function deleteDriveFileIfAny(fileId) {
    if (!fileId || !hasCloudBackend()) return;
    try {
      await gasPost({ action: 'deleteDriveFile', fileId });
    } catch (e) {}
  }

  async function createCloudBackup(stateObj) {
    if (!hasCloudBackend()) throw new Error('اربط Google Drive أولاً لإنشاء نسخة احتياطية سحابية.');
    return await gasPost({
      action: 'createBackup',
      data: extractPersistableState(stateObj)
    });
  }

  async function testCloudConnection(scriptUrl, apiKey) {
    const prevUrl = cloudMeta.scriptUrl;
    const prevKey = cloudMeta.apiKey;
    cloudMeta.scriptUrl = String(scriptUrl || '').trim();
    cloudMeta.apiKey = String(apiKey || '').trim();
    try {
      const res = await gasGet('ping');
      if (res.folders) cloudMeta.folders = res.folders;
      return res;
    } catch (err) {
      cloudMeta.scriptUrl = prevUrl;
      cloudMeta.apiKey = prevKey;
      throw err;
    }
  }

  function buildShareableCloudLink() {
    if (!hasCloudBackend()) return window.location.origin + window.location.pathname;
    const encoded = btoa(cloudMeta.scriptUrl);
    const keyPart = cloudMeta.apiKey ? `&key=${encodeURIComponent(cloudMeta.apiKey)}` : '';
    return `${window.location.origin}${window.location.pathname}?cloud=${encodeURIComponent(encoded)}${keyPart}`;
  }

  /* ------------------------------------------------------------------------ */
  /* Initialization & Polling Lifecycle                                       */
  /* ------------------------------------------------------------------------ */

  function startSyncLifecycle(stateObj) {
    loadCloudConfig();
    loadStateLocally(stateObj);
    loadSessionLocally(stateObj);

    if (hasCloudBackend()) {
      pullFromCloud(stateObj, false);
      if (cloudMeta.pollTimer) clearInterval(cloudMeta.pollTimer);
      cloudMeta.pollTimer = setInterval(() => {
        checkForRemoteUpdates(stateObj);
      }, cloudMeta.pollIntervalMs);

      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && hasCloudBackend()) {
          checkForRemoteUpdates(stateObj);
        }
      });
      window.addEventListener('online', () => {
        if (hasCloudBackend()) pullFromCloud(stateObj, true);
      });
    } else {
      updateSyncBadgeUI('local');
    }
  }

  window.CloudSync = {
    meta: cloudMeta,
    hasCloudBackend,
    loadCloudConfig,
    saveCloudConfig,
    saveStateLocally,
    saveSessionLocally,
    startSyncLifecycle,
    pullFromCloud,
    pushStateToCloud,
    pushStudentAction,
    syncSecurityEventToCloud,
    syncDeviceSessionToCloud,
    syncPdfExamSubmissionToCloud,
    uploadFileToGoogleDrive,
    deleteDriveFileIfAny,
    createCloudBackup,
    testCloudConnection,
    buildShareableCloudLink,
    extractGoogleDriveFileId,
    getDrivePreviewUrl,
    getDriveDownloadUrl,
    getDriveImageUrl,
    updateSyncBadgeUI
  };
})();
