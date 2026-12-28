/**
 * Platform Intellectual Property & Anti-Capture Security Shield
 * منصة MISS/ NERMEEN SAAD — درع حماية الملكية الفكرية الشامل (v7.3)
 *
 * Layers:
 * 1. Global & Stage-scoped dynamic forensic watermarks (dense tiled diagonal canvas + roaming live badge)
 * 2. 0ms Instant Blackout Privacy Curtain on PrintScreen, Meta+Shift hotkey, 3-finger touch, focus loss, DevTools, Print, or Screen Capture APIs
 * 3. Protected Fullscreen Stage Wrapper (prevents raw video/iframe fullscreen that drops watermarks)
 * 4. Keyboard, Mouse, Touch, Clipboard, Print, PiP, AirPlay, MediaRecorder & captureStream lockdown
 * 5. DOM Tamper Watchdog + Option 2 Anti-Account-Sharing (1 Mobile + 1 Desktop + Single Active Session)
 * 6. Native Android FLAG_SECURE App-Only Gate + Mandatory Update Lock + Guest Fullscreen Login Gate
 */
(function () {
  const LS_STRIKES_KEY = 'miss_nermeen_ip_strikes_v1';
  const LS_DEVICE_LOCK_KEY = 'miss_nermeen_ip_device_lock_v1';
  const LS_V71_RECOVERY_KEY = 'miss_nermeen_v71_tamper_reset_done';
  const LS_LOCAL_DEVICE_ID_KEY = 'miss_nermeen_local_device_id_v1';
  const LS_LOCAL_SESSION_KEY = 'miss_nermeen_local_session_v1';
  const CURRENT_WEB_VERSION = '7.4';
  const DEFAULT_MIN_ANDROID_VERSION_CODE = 4;
  const DEFAULT_MIN_ANDROID_VERSION_NAME = '1.0.3';
  const DEFAULT_EXTERNAL_FALLBACK_APK_URL = 'https://github.com/kerochristy2-collab/miss-nermeen-platform/raw/main/miss-nermeen-secure-app.apk';
  const SS_WEB_RELOAD_GUARD_KEY = 'miss_nermeen_web_ota_reloaded_ver';

  const DEFAULT_SECURITY_CONFIG = {
    strictIpLock: true,
    blockScreenshots: true,
    blurOnFocusLoss: true,
    dynamicWatermark: true,
    blockDevTools: true,
    blockScreenCaptureApi: true,
    requireStudentLoginForContent: true,
    requireMobileAppForStudents: true,
    blockDesktopBrowsersForStudents: false,
    androidAppDownloadUrl: './miss-nermeen-secure-app.apk',
    enforceMinAppVersion: true,
    minAndroidAppVersionCode: DEFAULT_MIN_ANDROID_VERSION_CODE,
    minAndroidAppVersionName: DEFAULT_MIN_ANDROID_VERSION_NAME,
    androidExternalFallbackApkUrl: DEFAULT_EXTERNAL_FALLBACK_APK_URL,
    enforceDeviceBinding: true,
    maxMobileDevicesPerStudent: 1,
    maxDesktopDevicesPerStudent: 1,
    enforceSingleActiveSession: true,
    maxSessionSwitchesPerHour: 4,
    watermarkOpacity: 0.07,
    watermarkProfileVersion: 2,
    maxStrikesBeforeLock: 5,
    exemptTeacherAdmin: true
  };

  let stateRef = null;
  let initialized = false;
  let isInternalDomUpdate = false;
  let blackoutActive = false;
  let currentBlackoutOpts = null;
  let lastWatermarkKey = '';
  let lastWatermarkDataUrl = '';
  let lastViolationStamp = {};
  let devToolsConsecutiveHits = 0;
  let hasStaticAppGateAtInit = false;
  let hasStaticGuestGateAtInit = false;
  let hasStaticUpdateGateAtInit = false;
  let remoteAppManifest = null;
  let lastManifestFetchAt = 0;
  let manifestFetchInFlight = false;
  let manifestPollTimer = null;
  let roamTimer = null;
  let clockTimer = null;
  let watchdogTimer = null;
  let focusPollTimer = null;
  let instantCurtainTimer = null;
  let blurCheckTimer = null;
  let mutationObserver = null;
  let nativePrintFn = null;
  let filePickerGraceUntil = 0;
  let lastMetaKeyAt = 0;

  const sessionStamp = Math.random().toString(36).slice(2, 8).toUpperCase();
  const activeStages = new Map(); // wrapperId -> { title, roamTimer, clockTimer }

  const isMacPlatform = /macintosh|mac os x|macintel/i.test(navigator.userAgent || navigator.platform || '');
  const isTouchDevice = Boolean(
    ('ontouchstart' in window) ||
    (navigator.maxTouchPoints && navigator.maxTouchPoints > 0)
  );

  let desktopBaseline = {
    outerW: window.outerWidth || 0,
    outerH: window.outerHeight || 0,
    innerW: window.innerWidth || 0,
    innerH: window.innerHeight || 0,
    dpr: window.devicePixelRatio || 1
  };

  /* ------------------------------------------------------------------------ */
  /* State & Config Helpers                                                   */
  /* ------------------------------------------------------------------------ */

  function ensureSecurityState(stateObj) {
    if (!stateObj || typeof stateObj !== 'object') return;
    if (!stateObj.securityConfig || typeof stateObj.securityConfig !== 'object') {
      stateObj.securityConfig = Object.assign({}, DEFAULT_SECURITY_CONFIG);
    } else {
      const prevProfileVer = Number(stateObj.securityConfig.watermarkProfileVersion || 0);
      stateObj.securityConfig = Object.assign({}, DEFAULT_SECURITY_CONFIG, stateObj.securityConfig);
      // One-time migration from legacy harsh watermark opacity (0.24) to eye-friendly default (0.07)
      if (prevProfileVer < 2) {
        if (Number(stateObj.securityConfig.watermarkOpacity || 0) >= 0.16) {
          stateObj.securityConfig.watermarkOpacity = DEFAULT_SECURITY_CONFIG.watermarkOpacity;
        }
        stateObj.securityConfig.watermarkProfileVersion = 2;
      }
    }
    if (!Array.isArray(stateObj.securityViolations)) {
      stateObj.securityViolations = [];
    }
    if (!stateObj.lockedAccounts || typeof stateObj.lockedAccounts !== 'object' || Array.isArray(stateObj.lockedAccounts)) {
      stateObj.lockedAccounts = {};
    }
    if (!stateObj.deviceBindings || typeof stateObj.deviceBindings !== 'object' || Array.isArray(stateObj.deviceBindings)) {
      stateObj.deviceBindings = {};
    }
    if (!stateObj.activeSessions || typeof stateObj.activeSessions !== 'object' || Array.isArray(stateObj.activeSessions)) {
      stateObj.activeSessions = {};
    }
  }

  function getConfig() {
    if (stateRef) ensureSecurityState(stateRef);
    return (stateRef && stateRef.securityConfig) ? stateRef.securityConfig : DEFAULT_SECURITY_CONFIG;
  }

  function isAdminExempt() {
    if (!stateRef) return false;
    const cfg = getConfig();
    return Boolean(
      stateRef.role === 'teacher' &&
      stateRef.isTeacherAuthenticated === true &&
      cfg.exemptTeacherAdmin !== false
    );
  }

  function isInsideSecureNativeApp() {
    try {
      if (
        window.AndroidSecurityBridge &&
        typeof window.AndroidSecurityBridge.setSecure === 'function' &&
        (typeof window.AndroidSecurityBridge.isNativeSecureApp !== 'function' ||
          window.AndroidSecurityBridge.isNativeSecureApp() === true)
      ) {
        return true;
      }
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.securityShield) {
        return true;
      }
    } catch (e) {}
    return false;
  }

  function isMobileOrTabletBrowser() {
    try {
      const ua = navigator.userAgent || '';
      if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet|Silk|Kindle|HarmonyOS/i.test(ua)) {
        return true;
      }
      if (navigator.userAgentData && navigator.userAgentData.mobile === true) {
        return true;
      }
      if (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1) {
        return true;
      }
      const minScreen = Math.min(
        (window.screen && window.screen.width) || 9999,
        (window.screen && window.screen.height) || 9999
      );
      if (window.matchMedia) {
        if (window.matchMedia('(hover: none) and (pointer: coarse)').matches) {
          return true;
        }
        if (window.matchMedia('(pointer: coarse)').matches && minScreen <= 1024) {
          return true;
        }
      }
    } catch (e) {}
    return false;
  }

  function isBlockedByAppOnlyPolicy() {
    if (isAdminExempt()) return false;
    if (isInsideSecureNativeApp()) return false;
    const cfg = getConfig();
    if (cfg.blockDesktopBrowsersForStudents === true) return true;
    return cfg.requireMobileAppForStudents !== false && isMobileOrTabletBrowser();
  }

  function isBlockedByGuestGate() {
    if (isAdminExempt()) return false;
    const cfg = getConfig();
    if (cfg.requireStudentLoginForContent === false) return false;
    if (!stateRef) return true;
    return Boolean(
      stateRef.role === 'student' &&
      !(stateRef.currentUser && stateRef.currentUser.studentCode)
    );
  }

  function compareSemver(a, b) {
    const pa = String(a || '').trim().replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '').trim().replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i += 1) {
      const na = pa[i] || 0;
      const nb = pb[i] || 0;
      if (na > nb) return 1;
      if (na < nb) return -1;
    }
    return 0;
  }

  function getInstalledNativeAppInfo() {
    if (!isInsideSecureNativeApp()) {
      return {
        isNative: false,
        versionCode: 0,
        versionName: '',
        supportsInAppUpdate: false
      };
    }

    const bridge = window.AndroidSecurityBridge || null;
    const ua = navigator.userAgent || '';
    let versionName = '';
    try {
      if (bridge && typeof bridge.getAppVersion === 'function') {
        versionName = String(bridge.getAppVersion() || '').trim();
      }
    } catch (e) {}
    if (!versionName) {
      const mName = ua.match(/MissNermeenSecureApp\/([0-9.]+)/i);
      if (mName) versionName = mName[1];
    }

    let versionCode = 0;
    try {
      if (bridge && typeof bridge.getVersionCode === 'function') {
        versionCode = Number(bridge.getVersionCode() || 0);
      }
    } catch (e) {}
    if (!versionCode) {
      const mCode = ua.match(/\(vc:(\d+)\)/i);
      if (mCode) versionCode = Number(mCode[1] || 0);
    }
    if (!versionCode && versionName) {
      const legacyMap = { '1.0': 1, '1.0.0': 1, '1.0.1': 2, '1.0.2': 3, '1.0.3': 4 };
      if (legacyMap[versionName]) versionCode = legacyMap[versionName];
    }

    let supportsInAppUpdate = false;
    try {
      supportsInAppUpdate = Boolean(
        bridge &&
        typeof bridge.supportsInAppUpdate === 'function' &&
        bridge.supportsInAppUpdate() === true &&
        typeof bridge.startInAppUpdate === 'function'
      );
    } catch (e) {}

    return {
      isNative: true,
      versionCode,
      versionName,
      supportsInAppUpdate
    };
  }

  function getEffectiveAppUpdatePolicy() {
    const cfg = getConfig();
    const rm = (remoteAppManifest && typeof remoteAppManifest === 'object') ? remoteAppManifest : null;

    const cfgMinCode = Math.max(0, Number(cfg.minAndroidAppVersionCode || DEFAULT_MIN_ANDROID_VERSION_CODE));
    const cfgMinName = String(cfg.minAndroidAppVersionName || DEFAULT_MIN_ANDROID_VERSION_NAME).trim();
    const remoteMinRaw = rm
      ? Math.max(
          Number(rm.minSupportedVersionCode || 0),
          rm.forceUpdate === true ? Number(rm.latestVersionCode || 0) : 0
        )
      : 0;
    const minVersionCode = Math.max(cfgMinCode, remoteMinRaw);

    let minVersionName = cfgMinName;
    if (rm && rm.minSupportedVersionName && remoteMinRaw >= cfgMinCode) {
      minVersionName = String(rm.minSupportedVersionName).trim();
    } else if (rm && rm.forceUpdate === true && rm.latestVersionName && remoteMinRaw >= cfgMinCode) {
      minVersionName = String(rm.latestVersionName).trim();
    }

    const latestVersionCode = Math.max(minVersionCode, Number((rm && rm.latestVersionCode) || 0), cfgMinCode);
    const latestVersionName = (rm && rm.latestVersionName && compareSemver(rm.latestVersionName, minVersionName) >= 0)
      ? String(rm.latestVersionName).trim()
      : minVersionName;

    return {
      enforced: Boolean(cfg.enforceMinAppVersion !== false || (rm && rm.forceUpdate === true)),
      minVersionCode,
      minVersionName,
      latestVersionCode,
      latestVersionName,
      apkUrl: String((rm && rm.apkUrl) || cfg.androidAppDownloadUrl || DEFAULT_SECURITY_CONFIG.androidAppDownloadUrl).trim(),
      externalFallbackApkUrl: String((rm && rm.externalFallbackApkUrl) || cfg.androidExternalFallbackApkUrl || DEFAULT_EXTERNAL_FALLBACK_APK_URL).trim(),
      releaseNotes: String((rm && rm.releaseNotes) || 'تم إيقاف الإصدار القديم لحين التحديث. يتم التحديث مباشرة على نفس النسخة بدون حذف التطبيق أو فقدان بياناتك.').trim(),
      webVersion: String((rm && rm.webVersion) || CURRENT_WEB_VERSION).trim()
    };
  }

  function isBlockedByOutdatedAppPolicy() {
    if (isAdminExempt()) return false;
    const installed = getInstalledNativeAppInfo();
    if (!installed.isNative) return false;
    const policy = getEffectiveAppUpdatePolicy();
    if (!policy.enforced) return false;
    if (policy.minVersionCode > 0 && installed.versionCode > 0) {
      return installed.versionCode < policy.minVersionCode;
    }
    if (policy.minVersionName && installed.versionName) {
      return compareSemver(installed.versionName, policy.minVersionName) < 0;
    }
    return true;
  }

  async function checkRemoteVersionManifest(forceCheck) {
    const now = Date.now();
    if (manifestFetchInFlight) return remoteAppManifest;
    if (!forceCheck && lastManifestFetchAt && (now - lastManifestFetchAt) < 30000) {
      return remoteAppManifest;
    }
    manifestFetchInFlight = true;
    lastManifestFetchAt = now;
    try {
      const res = await fetch(`./app-version.json?t=${now}`, { cache: 'no-store' });
      if (!res || !res.ok) return remoteAppManifest;
      const data = await res.json();
      if (!data || typeof data !== 'object') return remoteAppManifest;
      remoteAppManifest = data;

      const remoteWebVer = String(data.webVersion || '').trim();
      if (remoteWebVer && compareSemver(remoteWebVer, CURRENT_WEB_VERSION) > 0) {
        const activeQuizRunning = Boolean(stateRef && stateRef.activeQuiz);
        let alreadyReloadedVer = '';
        try {
          alreadyReloadedVer = String(sessionStorage.getItem(SS_WEB_RELOAD_GUARD_KEY) || '');
        } catch (e) {}
        if (!activeQuizRunning && alreadyReloadedVer !== remoteWebVer) {
          try {
            sessionStorage.setItem(SS_WEB_RELOAD_GUARD_KEY, remoteWebVer);
          } catch (e) {}
          try {
            if ('caches' in window && typeof caches.keys === 'function') {
              const keys = await caches.keys();
              await Promise.all(keys.map((k) => caches.delete(k)));
            }
          } catch (e) {}
          if (
            window.AndroidSecurityBridge &&
            typeof window.AndroidSecurityBridge.clearWebCacheAndReload === 'function'
          ) {
            window.AndroidSecurityBridge.clearWebCacheAndReload();
          } else {
            window.location.reload();
          }
          return remoteAppManifest;
        }
      }

      if (stateRef) sync(stateRef);
    } catch (e) {
    } finally {
      manifestFetchInFlight = false;
    }
    return remoteAppManifest;
  }

  function triggerNativeOrFallbackAppUpdate() {
    const installed = getInstalledNativeAppInfo();
    const policy = getEffectiveAppUpdatePolicy();
    if (
      installed.supportsInAppUpdate &&
      window.AndroidSecurityBridge &&
      typeof window.AndroidSecurityBridge.startInAppUpdate === 'function'
    ) {
      window.AndroidSecurityBridge.startInAppUpdate(policy.apkUrl);
      return 'in_app';
    }
    try {
      window.location.href = policy.externalFallbackApkUrl;
    } catch (e) {
      window.open(policy.externalFallbackApkUrl, '_blank', 'noopener');
    }
    return 'external_fallback';
  }

  function getIdentity() {
    const user = stateRef && stateRef.currentUser ? stateRef.currentUser : null;
    const rawCode = (user && user.studentCode) || (stateRef && stateRef.activeStudentCode) || '';
    const code = String(rawCode || '').trim().toUpperCase();
    const cleanName = (user && (user.cleanName || user.name)) || 'زائر غير مسجل';
    const role = (stateRef && stateRef.role) || 'student';
    return {
      code: code || 'GUEST',
      hasCode: Boolean(code),
      name: String(cleanName).replace(/[<>]/g, '').trim() || 'طالب',
      role
    };
  }

  function getStrikeMap() {
    try {
      const raw = localStorage.getItem(LS_STRIKES_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function saveStrikeMap(map) {
    try {
      localStorage.setItem(LS_STRIKES_KEY, JSON.stringify(map));
    } catch (e) {}
  }

  function getStrikeCount(codeOverride) {
    const key = codeOverride || getIdentity().code;
    const map = getStrikeMap();
    return Number(map[key] || 0);
  }

  function setStrikeCount(codeKey, val) {
    const map = getStrikeMap();
    map[codeKey] = Math.max(0, Number(val || 0));
    saveStrikeMap(map);
  }

  function getLocalDeviceLock() {
    try {
      const raw = localStorage.getItem(LS_DEVICE_LOCK_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function setLocalDeviceLock(lockObj) {
    try {
      if (lockObj) {
        localStorage.setItem(LS_DEVICE_LOCK_KEY, JSON.stringify(lockObj));
      } else {
        localStorage.removeItem(LS_DEVICE_LOCK_KEY);
      }
    } catch (e) {}
  }

  function isCurrentAccountLocked() {
    if (isAdminExempt()) return false;
    ensureSecurityState(stateRef);
    const id = getIdentity();
    if (id.hasCode && stateRef && stateRef.lockedAccounts && stateRef.lockedAccounts[id.code]) {
      return true;
    }
    const devLock = getLocalDeviceLock();
    if (devLock && !id.hasCode && devLock.code === 'GUEST') {
      return true;
    }
    return false;
  }

  function getLockRecordForCurrentUser() {
    ensureSecurityState(stateRef);
    const id = getIdentity();
    if (id.hasCode && stateRef && stateRef.lockedAccounts && stateRef.lockedAccounts[id.code]) {
      return stateRef.lockedAccounts[id.code];
    }
    const devLock = getLocalDeviceLock();
    if (devLock && !id.hasCode && devLock.code === 'GUEST') {
      return devLock;
    }
    return null;
  }

  function getDeviceSummary() {
    const ua = navigator.userAgent || '';
    if (/iphone|ipad|ipod/i.test(ua)) return 'iOS Mobile';
    if (/android/i.test(ua)) return 'Android';
    if (/windows/i.test(ua)) return 'Windows PC';
    if (/macintosh|mac os/i.test(ua)) return 'Mac';
    if (/linux/i.test(ua)) return 'Linux';
    return 'Browser';
  }

  function getBrowserShortName() {
    const ua = navigator.userAgent || '';
    if (/edg\//i.test(ua)) return 'Edge';
    if (/opr\/|opera/i.test(ua)) return 'Opera';
    if (/firefox/i.test(ua)) return 'Firefox';
    if (/chrome|crios/i.test(ua)) return 'Chrome';
    if (/safari/i.test(ua)) return 'Safari';
    return 'Browser';
  }

  function getCurrentDeviceDescriptor() {
    try {
      if (
        window.AndroidSecurityBridge &&
        typeof window.AndroidSecurityBridge.getHardwareDeviceId === 'function'
      ) {
        const hwId = String(window.AndroidSecurityBridge.getHardwareDeviceId() || '').trim();
        if (hwId) {
          let modelName = 'Android';
          if (typeof window.AndroidSecurityBridge.getDeviceModel === 'function') {
            const rawModel = String(window.AndroidSecurityBridge.getDeviceModel() || '').trim();
            if (rawModel) modelName = rawModel;
          }
          return {
            deviceId: hwId,
            slot: 'mobile',
            label: `${modelName} (تطبيق أندرويد)`,
            uaShort: modelName
          };
        }
      }
    } catch (e) {}

    let webId = '';
    try {
      webId = String(localStorage.getItem(LS_LOCAL_DEVICE_ID_KEY) || '').trim();
      if (!webId) {
        webId = `WEB-${Date.now().toString(36).toUpperCase().slice(-4)}${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
        localStorage.setItem(LS_LOCAL_DEVICE_ID_KEY, webId);
      }
    } catch (e) {
      webId = `WEB-${sessionStamp}`;
    }

    const slot = isMobileOrTabletBrowser() ? 'mobile' : 'desktop';
    const label = isInsideSecureNativeApp()
      ? `${getDeviceSummary()} (تطبيق أندرويد)`
      : `${getDeviceSummary()} • ${getBrowserShortName()}`;

    return {
      deviceId: webId,
      slot,
      label,
      uaShort: getDeviceSummary()
    };
  }

  function getLocalSessionRecord() {
    try {
      const raw = localStorage.getItem(LS_LOCAL_SESSION_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return (parsed && typeof parsed === 'object' && parsed.sessionToken) ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function setLocalSessionRecord(rec) {
    try {
      if (rec && rec.sessionToken) {
        localStorage.setItem(LS_LOCAL_SESSION_KEY, JSON.stringify(rec));
      } else {
        localStorage.removeItem(LS_LOCAL_SESSION_KEY);
      }
    } catch (e) {}
  }

  function clearLocalSessionRecord() {
    setLocalSessionRecord(null);
  }

  function appendAntiShareViolation(stObj, typeCode, typeLabel, studentCode, studentName, role, contentTitle, deviceLabel) {
    ensureSecurityState(stObj);
    const now = Date.now();
    const vio = {
      id: `vio-${now}-${Math.random().toString(36).slice(2, 6)}`,
      studentCode: String(studentCode || 'GUEST').toUpperCase(),
      studentName: studentName || 'طالب',
      role: role || 'student',
      type: typeCode,
      typeLabel: typeLabel || typeCode,
      contentTitle: contentTitle || 'تسجيل الدخول',
      timestamp: now,
      device: deviceLabel || getDeviceSummary(),
      hardStrike: false
    };
    stObj.securityViolations.unshift(vio);
    if (stObj.securityViolations.length > 150) {
      stObj.securityViolations = stObj.securityViolations.slice(0, 150);
    }
    updateAdminViolationsBadge();
    return vio;
  }

  function authorizeAndBindStudentDevice(stateObj, studentAcc) {
    const stObj = stateObj || stateRef;
    if (!stObj) return { allowed: true, exempt: true };
    ensureSecurityState(stObj);

    if (!studentAcc || studentAcc.role !== 'student' || !studentAcc.studentCode) {
      return { allowed: true, exempt: true };
    }

    const codeUpper = String(studentAcc.studentCode).trim().toUpperCase();
    const stuName = studentAcc.cleanName || studentAcc.name || codeUpper;
    const cfg = stObj.securityConfig || DEFAULT_SECURITY_CONFIG;
    const now = Date.now();
    const currentDev = getCurrentDeviceDescriptor();

    if (stObj.lockedAccounts[codeUpper]) {
      return {
        allowed: false,
        reason: 'ACCOUNT_LOCKED',
        message: 'هذا الحساب مقفول حالياً بسبب مخالفات الأمان أو محاولات مشاركة الحساب. يرجى التواصل مع الأدمن لإعادة التفعيل.'
      };
    }

    if (!stObj.deviceBindings[codeUpper] || typeof stObj.deviceBindings[codeUpper] !== 'object') {
      stObj.deviceBindings[codeUpper] = {
        devices: [],
        policy: 'default',
        failedDeviceAttempts: 0,
        lastResetAt: 0
      };
    }
    const binding = stObj.deviceBindings[codeUpper];
    if (!Array.isArray(binding.devices)) binding.devices = [];

    if (cfg.enforceDeviceBinding !== false) {
      const existingDev = binding.devices.find((d) => d && d.deviceId === currentDev.deviceId);
      if (!existingDev) {
        const policy = binding.policy || 'default';
        const mobCount = binding.devices.filter((d) => d && d.slot === 'mobile').length;
        const deskCount = binding.devices.filter((d) => d && d.slot === 'desktop').length;
        const maxMob = Math.max(0, Number(cfg.maxMobileDevicesPerStudent != null ? cfg.maxMobileDevicesPerStudent : 1));
        const maxDesk = Math.max(0, Number(cfg.maxDesktopDevicesPerStudent != null ? cfg.maxDesktopDevicesPerStudent : 1));

        let rejectReason = '';
        if (policy === '1-any') {
          if (binding.devices.length >= 1) rejectReason = 'TOTAL_LIMIT';
        } else if (policy === '2-any') {
          if (binding.devices.length >= 2) rejectReason = 'TOTAL_LIMIT';
        } else {
          if (currentDev.slot === 'mobile' && mobCount >= maxMob) rejectReason = 'MOBILE_LIMIT';
          else if (currentDev.slot === 'desktop' && deskCount >= maxDesk) rejectReason = 'DESKTOP_LIMIT';
        }

        if (rejectReason) {
          binding.failedDeviceAttempts = Number(binding.failedDeviceAttempts || 0) + 1;
          const boundNames = binding.devices.map((d) => d.label || d.deviceId).join(' ، ');
          const vio = appendAntiShareViolation(
            stObj,
            'ACCOUNT_SHARING_DEVICE_LIMIT',
            'محاولة فتح الحساب من جهاز إضافي غير مصرح به',
            codeUpper,
            stuName,
            'student',
            `${currentDev.label} (المربوط حالياً: ${boundNames || 'غير محدد'})`,
            currentDev.label
          );

          let lockEntry = null;
          if (binding.failedDeviceAttempts >= 3) {
            lockEntry = {
              studentCode: codeUpper,
              studentName: stuName,
              lockedAt: now,
              strikes: binding.failedDeviceAttempts,
              reason: `ACCOUNT_SHARING_DEVICE_LIMIT (${currentDev.label})`
            };
            stObj.lockedAccounts[codeUpper] = lockEntry;
          }

          if (window.CloudSync && typeof window.CloudSync.syncDeviceSessionToCloud === 'function') {
            window.CloudSync.syncDeviceSessionToCloud(stObj, codeUpper, binding, undefined, vio, lockEntry);
          }

          let msg = `تم بلوغ الحد الأقصى للأجهزة المسموح بها لهذا الحساب (${boundNames}). تواصل مع الأدمن إذا كنت تحتاج لتغيير جهازك.`;
          if (rejectReason === 'MOBILE_LIMIT') {
            msg = `عذراً، هذا الحساب مربوط بالفعل بهاتف آخر (${boundNames}). يُسمح بهاتف واحد فقط + جهاز كمبيوتر واحد منعاً لمشاركة الاشتراكات — إذا غيّرت هاتفك اطلب من الأدمن "فك ربط الأجهزة".`;
          } else if (rejectReason === 'DESKTOP_LIMIT') {
            msg = `عذراً، هذا الحساب مربوط بالفعل بجهاز كمبيوتر/لابتوب آخر (${boundNames}). يُسمح بكمبيوتر واحد + هاتف واحد فقط منعاً لمشاركة الاشتراكات — لو احتجت تغيير الجهاز تواصل مع الأدمن.`;
          }
          if (lockEntry) {
            msg += ' (تم إيقاف الحساب مؤقتاً لتكرار المحاولة).';
          }
          return {
            allowed: false,
            reason: rejectReason,
            message: msg,
            boundDevices: binding.devices
          };
        }

        binding.devices.push({
          deviceId: currentDev.deviceId,
          slot: currentDev.slot,
          label: currentDev.label,
          boundAt: now,
          lastSeenAt: now
        });
        binding.failedDeviceAttempts = 0;
      } else {
        existingDev.label = currentDev.label;
        existingDev.lastSeenAt = now;
        binding.failedDeviceAttempts = 0;
      }
    }

    const prevSess = stObj.activeSessions[codeUpper];
    let switchTimestamps = (prevSess && Array.isArray(prevSess.switchTimestamps))
      ? prevSess.switchTimestamps.filter((ts) => (now - Number(ts || 0)) < 3600000)
      : [];
    let kickedOtherDevice = '';

    if (cfg.enforceSingleActiveSession !== false && prevSess && prevSess.deviceId && prevSess.deviceId !== currentDev.deviceId) {
      kickedOtherDevice = prevSess.deviceLabel || prevSess.deviceId;
      switchTimestamps.push(now);
      const maxSwitches = Math.max(2, Number(cfg.maxSessionSwitchesPerHour || 4));
      if (switchTimestamps.length > maxSwitches) {
        const vioSwitch = appendAntiShareViolation(
          stObj,
          'ACCOUNT_SHARING_SWITCH_ABUSE',
          `تبديل سريع متكرر بين الأجهزة (${switchTimestamps.length}/${maxSwitches} خلال ساعة)`,
          codeUpper,
          stuName,
          'student',
          `${kickedOtherDevice} -> ${currentDev.label}`,
          currentDev.label
        );
        const lockEntry = {
          studentCode: codeUpper,
          studentName: stuName,
          lockedAt: now,
          strikes: switchTimestamps.length,
          reason: `ACCOUNT_SHARING_SWITCH_ABUSE (${switchTimestamps.length}/hr)`
        };
        stObj.lockedAccounts[codeUpper] = lockEntry;
        if (window.CloudSync && typeof window.CloudSync.syncDeviceSessionToCloud === 'function') {
          window.CloudSync.syncDeviceSessionToCloud(stObj, codeUpper, binding, null, vioSwitch, lockEntry);
        }
        return {
          allowed: false,
          reason: 'SWITCH_ABUSE',
          message: 'تم إيقاف الحساب مؤقتاً للاشتباه في مشاركة الاشتراك بسبب التبديل المتكرر بين جهازين خلال وقت قصير. يرجى مراجعة الأدمن.'
        };
      }
    }

    const sessionToken = `SES-${now.toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const nextSess = {
      sessionToken,
      deviceId: currentDev.deviceId,
      deviceLabel: currentDev.label,
      slot: currentDev.slot,
      issuedAt: now,
      lastActiveAt: now,
      switchTimestamps
    };
    stObj.activeSessions[codeUpper] = nextSess;
    setLocalSessionRecord({
      studentCode: codeUpper,
      deviceId: currentDev.deviceId,
      sessionToken,
      issuedAt: now
    });

    if (window.CloudSync && typeof window.CloudSync.syncDeviceSessionToCloud === 'function') {
      window.CloudSync.syncDeviceSessionToCloud(stObj, codeUpper, binding, nextSess, null, null);
    }

    return {
      allowed: true,
      device: currentDev,
      sessionToken,
      kickedOtherDevice
    };
  }

  function checkActiveStudentSessionIntegrity(stateObj) {
    const stObj = stateObj || stateRef;
    if (!stObj || isAdminExempt()) return { valid: true };
    if (stObj.role !== 'student' || !stObj.currentUser || !stObj.currentUser.studentCode) {
      return { valid: true };
    }
    ensureSecurityState(stObj);

    const cfg = stObj.securityConfig || DEFAULT_SECURITY_CONFIG;
    const codeUpper = String(stObj.currentUser.studentCode).trim().toUpperCase();
    const localSess = getLocalSessionRecord();
    const binding = stObj.deviceBindings[codeUpper];
    const remoteSess = stObj.activeSessions[codeUpper];
    const currentDev = getCurrentDeviceDescriptor();

    if (binding && binding.lastResetAt && localSess && Number(localSess.issuedAt || 0) < Number(binding.lastResetAt)) {
      return {
        valid: false,
        reason: 'DEVICE_UNBOUND',
        message: 'تم فك ربط أجهزتك من قِبل الأدمن. يرجى إعادة تسجيل الدخول من جديد.'
      };
    }

    if (
      cfg.enforceDeviceBinding !== false &&
      binding &&
      Array.isArray(binding.devices) &&
      binding.devices.length > 0 &&
      !binding.devices.some((d) => d && d.deviceId === currentDev.deviceId)
    ) {
      return {
        valid: false,
        reason: 'DEVICE_UNBOUND',
        message: 'هذا الجهاز غير مسجل ضمن الأجهزة المصرح بها للحساب. يرجى إعادة تسجيل الدخول.'
      };
    }

    if (cfg.enforceSingleActiveSession !== false && remoteSess && remoteSess.sessionToken) {
      if (!localSess || localSess.studentCode !== codeUpper || localSess.sessionToken !== remoteSess.sessionToken) {
        return {
          valid: false,
          reason: 'CONCURRENT_SESSION_KICK',
          message: `تم تسجيل خروجك تلقائياً لأن الحساب فُتح على جهازك الآخر (${remoteSess.deviceLabel || 'جهاز آخر'}) — يُسمح بجلسة واحدة نشطة فقط في نفس الوقت.`
        };
      }
    }

    return { valid: true };
  }

  function resetStudentDeviceBindings(stateObj, studentCode) {
    const stObj = stateObj || stateRef;
    if (!stObj) return;
    ensureSecurityState(stObj);
    const codeUpper = String(studentCode || '').trim().toUpperCase();
    if (!codeUpper) return;
    const prevPolicy = (stObj.deviceBindings[codeUpper] && stObj.deviceBindings[codeUpper].policy) || 'default';
    stObj.deviceBindings[codeUpper] = {
      devices: [],
      policy: prevPolicy,
      failedDeviceAttempts: 0,
      lastResetAt: Date.now()
    };
    if (stObj.activeSessions && stObj.activeSessions[codeUpper]) {
      delete stObj.activeSessions[codeUpper];
    }
    const lockRec = stObj.lockedAccounts && stObj.lockedAccounts[codeUpper];
    if (lockRec && String(lockRec.reason || '').indexOf('ACCOUNT_SHARING') !== -1) {
      delete stObj.lockedAccounts[codeUpper];
    }
    const localSess = getLocalSessionRecord();
    if (localSess && localSess.studentCode === codeUpper) {
      clearLocalSessionRecord();
    }
    updateAdminViolationsBadge();
  }

  function setStudentDevicePolicy(stateObj, studentCode, policy) {
    const stObj = stateObj || stateRef;
    if (!stObj) return;
    ensureSecurityState(stObj);
    const codeUpper = String(studentCode || '').trim().toUpperCase();
    if (!codeUpper) return;
    const validPolicy = ['default', '1-any', '2-any'].includes(policy) ? policy : 'default';
    if (!stObj.deviceBindings[codeUpper] || typeof stObj.deviceBindings[codeUpper] !== 'object') {
      stObj.deviceBindings[codeUpper] = {
        devices: [],
        policy: validPolicy,
        failedDeviceAttempts: 0,
        lastResetAt: 0
      };
    } else {
      stObj.deviceBindings[codeUpper].policy = validPolicy;
    }
  }

  function getCurrentActiveContentTitle() {
    const checkModal = (modalId, titleId, fallback) => {
      const m = document.getElementById(modalId);
      if (m && !m.classList.contains('hidden')) {
        const t = document.getElementById(titleId);
        return (t && t.textContent.trim()) || fallback;
      }
      return '';
    };
    return (
      checkModal('modal-video-player', 'video-modal-title', 'فيديو شرح') ||
      checkModal('modal-pdf-viewer', 'pdf-modal-title', 'ملف PDF') ||
      checkModal('modal-content-viewer', 'viewer-title', 'ملخص / مراجعة') ||
      checkModal('modal-quiz-engine', 'quiz-title', 'امتحان إلكتروني') ||
      'تصفح المنصة'
    );
  }

  function formatTimestampClock() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function formatTimestampDateTime() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function notifyToast(msg, color) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, color || 'rose');
    }
  }

  function isEditableTarget(target) {
    if (!target) return false;
    const el = target.nodeType === 3 ? target.parentElement : target;
    if (!el || typeof el.closest !== 'function') return false;
    const editable = el.closest('input, textarea, select, [contenteditable="true"]');
    if (!editable) return false;
    if (editable.closest('.hidden')) return false;
    return true;
  }

  /* ------------------------------------------------------------------------ */
  /* Multi-Layer Dynamic Watermark Rendering                                  */
  /* ------------------------------------------------------------------------ */

  function generateWatermarkDataUrl(forceRefresh) {
    const cfg = getConfig();
    const id = getIdentity();
    const dateMinute = formatTimestampDateTime();
    const opacity = Math.min(0.25, Math.max(0.03, Number(cfg.watermarkOpacity != null ? cfg.watermarkOpacity : 0.07)));
    const key = `${id.name}|${id.code}|${dateMinute}|${opacity.toFixed(3)}|${sessionStamp}`;
    if (!forceRefresh && key === lastWatermarkKey && lastWatermarkDataUrl) {
      return lastWatermarkDataUrl;
    }

    const canvas = document.createElement('canvas');
    canvas.width = 500;
    canvas.height = 310;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((-24 * Math.PI) / 180);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Gentle neutral forensic watermark: comfortable on the eyes across both light PDFs and dark videos
    ctx.font = '600 12px Cairo, Tajawal, sans-serif';
    ctx.strokeStyle = `rgba(15, 23, 42, ${Math.min(0.14, opacity * 0.45)})`;
    ctx.lineWidth = 0.8;
    ctx.strokeText(`${id.name} • ${id.code}`, 0, -10);
    ctx.fillStyle = `rgba(148, 163, 184, ${Math.min(0.28, opacity * 1.15)})`;
    ctx.fillText(`${id.name} • ${id.code}`, 0, -10);

    ctx.font = '500 10px Cairo, Tajawal, sans-serif';
    ctx.fillStyle = `rgba(148, 163, 184, ${Math.min(0.22, opacity * 0.85)})`;
    ctx.fillText(`MISS/ NERMEEN SAAD • ${dateMinute} • ${sessionStamp}`, 0, 10);

    ctx.restore();
    try {
      lastWatermarkDataUrl = canvas.toDataURL('image/png');
      lastWatermarkKey = key;
    } catch (e) {
      lastWatermarkDataUrl = '';
    }
    return lastWatermarkDataUrl;
  }

  function pickCalmRoamCoords() {
    const zones = [
      { top: 10, left: 6 },
      { top: 10, left: 58 },
      { top: 84, left: 6 },
      { top: 84, left: 58 },
      { top: 46, left: 4 },
      { top: 46, left: 62 }
    ];
    const z = zones[Math.floor(Math.random() * zones.length)];
    return {
      top: Math.max(6, Math.min(88, z.top + Math.floor(Math.random() * 6) - 2)),
      left: Math.max(3, Math.min(68, z.left + Math.floor(Math.random() * 8) - 2))
    };
  }

  function ensureShieldDomElements() {
    if (!document.body) return;
    isInternalDomUpdate = true;
    try {
      // 1. Global tiled diagonal watermark overlay
      let globalLayer = document.getElementById('ip-global-watermark-layer');
      if (!globalLayer) {
        globalLayer = document.createElement('div');
        globalLayer.id = 'ip-global-watermark-layer';
        globalLayer.setAttribute('aria-hidden', 'true');
        globalLayer.style.cssText = [
          'position:fixed',
          'inset:0',
          'pointer-events:none',
          'z-index:9990',
          'background-repeat:repeat',
          'user-select:none',
          '-webkit-user-select:none'
        ].join(';');
        document.body.appendChild(globalLayer);
      } else {
        globalLayer.style.position = 'fixed';
        globalLayer.style.inset = '0';
        globalLayer.style.pointerEvents = 'none';
        globalLayer.style.zIndex = '9990';
        globalLayer.style.backgroundRepeat = 'repeat';
      }

      // 2. Global roaming forensic badge
      let roamBadge = document.getElementById('ip-roaming-watermark');
      if (!roamBadge) {
        roamBadge = document.createElement('div');
        roamBadge.id = 'ip-roaming-watermark';
        roamBadge.setAttribute('aria-hidden', 'true');
        document.body.appendChild(roamBadge);
      }

      // 3. Instant Blackout Privacy Curtain
      let blackoutEl = document.getElementById('ip-blackout-shield');
      if (!blackoutEl) {
        blackoutEl = document.createElement('div');
        blackoutEl.id = 'ip-blackout-shield';
        blackoutEl.setAttribute('role', 'alertdialog');
        blackoutEl.setAttribute('aria-modal', 'true');
        document.body.appendChild(blackoutEl);
      }
      blackoutEl.style.zIndex = '2147483645';
    } finally {
      isInternalDomUpdate = false;
    }
  }

  function updateGlobalWatermarkVisuals() {
    ensureShieldDomElements();
    const cfg = getConfig();
    const exempt = isAdminExempt();
    const showWm = !exempt && cfg.dynamicWatermark !== false;
    const opacity = Math.min(0.25, Math.max(0.03, Number(cfg.watermarkOpacity != null ? cfg.watermarkOpacity : 0.07)));
    const badgeOpacity = Math.min(0.65, Math.max(0.28, opacity * 4.5));

    const globalLayer = document.getElementById('ip-global-watermark-layer');
    const roamBadge = document.getElementById('ip-roaming-watermark');

    isInternalDomUpdate = true;
    try {
      if (globalLayer) {
        if (showWm) {
          const dataUrl = generateWatermarkDataUrl(false);
          globalLayer.style.display = 'block';
          globalLayer.style.visibility = 'visible';
          globalLayer.style.opacity = '1';
          if (dataUrl) {
            globalLayer.style.backgroundImage = `url("${dataUrl}")`;
          }
        } else {
          globalLayer.style.display = 'none';
        }
      }

      if (roamBadge) {
        if (showWm) {
          const id = getIdentity();
          roamBadge.style.display = 'inline-flex';
          roamBadge.style.visibility = 'visible';
          roamBadge.style.opacity = badgeOpacity.toFixed(2);
          roamBadge.className = 'fixed pointer-events-none select-none z-[9991] items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-900/30 text-slate-300/80 border border-slate-400/20 font-mono text-[9px] font-semibold backdrop-blur-[1px] transition-all duration-1000';
          roamBadge.innerHTML = `<i class="fa-solid fa-shield-halved text-slate-400/75 text-[8px]"></i><span>${escapeHtml(id.name)} | ${escapeHtml(id.code)} | <span class="ip-live-clock">${formatTimestampClock()}</span></span>`;
        } else {
          roamBadge.style.display = 'none';
        }
      }
    } finally {
      isInternalDomUpdate = false;
    }
  }

  function moveGlobalRoamBadge() {
    const roamBadge = document.getElementById('ip-roaming-watermark');
    if (!roamBadge || isAdminExempt() || getConfig().dynamicWatermark === false) return;
    const pos = pickCalmRoamCoords();
    isInternalDomUpdate = true;
    try {
      roamBadge.style.top = `${pos.top}%`;
      roamBadge.style.left = `${pos.left}%`;
    } finally {
      isInternalDomUpdate = false;
    }
  }

  function attachStageWatermark(wrapperId, contentTitle) {
    const stageEl = document.getElementById(wrapperId);
    if (!stageEl) return;

    detachStageWatermark(wrapperId);
    stageEl.classList.add('ip-protected-stage');
    stageEl.dataset.ipStageAttached = '1';

    const cfg = getConfig();
    const exempt = isAdminExempt();
    const id = getIdentity();
    const dataUrl = generateWatermarkDataUrl(true);
    const opacity = Math.min(0.25, Math.max(0.03, Number(cfg.watermarkOpacity != null ? cfg.watermarkOpacity : 0.07)));
    const badgeOpacity = Math.min(0.65, Math.max(0.28, opacity * 4.5));

    isInternalDomUpdate = true;
    try {
      // Stage blackout cover (active inside fullscreen mode too)
      const stageBlackout = document.createElement('div');
      stageBlackout.className = 'ip-stage-blackout-cover';
      stageBlackout.innerHTML = `
        <div class="text-center p-6 max-w-md space-y-3">
          <div class="w-16 h-16 rounded-2xl bg-rose-600/20 border border-rose-500 text-rose-400 flex items-center justify-center text-2xl mx-auto">
            <i class="fa-solid fa-shield-halved"></i>
          </div>
          <h4 class="text-lg font-black text-white">تم إخفاء المحتوى لحماية الملكية الفكرية</h4>
          <p class="text-xs text-slate-300 font-semibold">يتم حجب العرض تلقائياً عند مغادرة النافذة أو عند أي محاولة تصوير أو تسجيل للشاشة.</p>
        </div>
      `;
      stageEl.appendChild(stageBlackout);

      if (!exempt && cfg.dynamicWatermark !== false) {
        // Stage-scoped tile & badge render ONLY in fullscreen via CSS to avoid double-overlapping with the global layer
        const tileLayer = document.createElement('div');
        tileLayer.className = 'ip-stage-tile-wm';
        tileLayer.setAttribute('aria-hidden', 'true');
        tileLayer.style.cssText = [
          'position:absolute',
          'inset:0',
          'pointer-events:none',
          'z-index:25',
          'background-repeat:repeat',
          'user-select:none',
          '-webkit-user-select:none',
          dataUrl ? `background-image:url("${dataUrl}")` : ''
        ].filter(Boolean).join(';');
        stageEl.appendChild(tileLayer);

        const roamPill = document.createElement('div');
        roamPill.className = 'ip-stage-roam-wm';
        roamPill.setAttribute('aria-hidden', 'true');
        roamPill.style.cssText = [
          'position:absolute',
          'top:8%',
          'left:6%',
          'pointer-events:none',
          'z-index:28',
          `opacity:${badgeOpacity.toFixed(2)}`,
          'user-select:none',
          '-webkit-user-select:none',
          'transition:top 1s ease,left 1s ease'
        ].join(';');
        roamPill.innerHTML = `
          <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-900/35 border border-slate-400/20 text-slate-300/80 font-mono text-[9px] font-semibold">
            <i class="fa-solid fa-lock text-slate-400/75 text-[8px]"></i>
            <span>${escapeHtml(id.name)} | ${escapeHtml(id.code)} | <span class="ip-stage-clock">${formatTimestampClock()}</span> | ${sessionStamp}</span>
          </span>
        `;
        stageEl.appendChild(roamPill);

        const stageRoamTimer = setInterval(() => {
          if (!roamPill.isConnected || isAdminExempt()) return;
          const pos = pickCalmRoamCoords();
          isInternalDomUpdate = true;
          try {
            roamPill.style.top = `${pos.top}%`;
            roamPill.style.left = `${pos.left}%`;
          } finally {
            isInternalDomUpdate = false;
          }
        }, 9000);

        const stageClockTimer = setInterval(() => {
          const clk = roamPill.querySelector('.ip-stage-clock');
          if (clk) clk.textContent = formatTimestampClock();
        }, 1000);

        activeStages.set(wrapperId, {
          title: contentTitle || getCurrentActiveContentTitle(),
          roamTimer: stageRoamTimer,
          clockTimer: stageClockTimer
        });
      } else {
        activeStages.set(wrapperId, {
          title: contentTitle || getCurrentActiveContentTitle(),
          roamTimer: null,
          clockTimer: null
        });
      }
    } finally {
      isInternalDomUpdate = false;
    }
  }

  function detachStageWatermark(wrapperId) {
    const info = activeStages.get(wrapperId);
    if (info) {
      if (info.roamTimer) clearInterval(info.roamTimer);
      if (info.clockTimer) clearInterval(info.clockTimer);
      activeStages.delete(wrapperId);
    }
    const stageEl = document.getElementById(wrapperId);
    if (stageEl) {
      isInternalDomUpdate = true;
      try {
        delete stageEl.dataset.ipStageAttached;
        stageEl.querySelectorAll('.ip-stage-tile-wm, .ip-stage-roam-wm, .ip-stage-blackout-cover').forEach((n) => n.remove());
      } finally {
        isInternalDomUpdate = false;
      }
    }
  }

  function toggleProtectedFullscreen(wrapperId) {
    const el = document.getElementById(wrapperId);
    if (!el) return;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl === el) {
      if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      return;
    }
    if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => {});
    } else if (el.webkitRequestFullscreen) {
      el.webkitRequestFullscreen();
    } else {
      notifyToast('المتصفح الحالي لا يدعم وضع ملء الشاشة المحمي.', 'amber');
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Instant Blackout Curtain & Media Kill Switch                             */
  /* ------------------------------------------------------------------------ */

  function killActiveMedia(destroyIframeSources) {
    document.querySelectorAll('video, audio').forEach((media) => {
      try {
        if (!media.paused) media.pause();
        if (!media.muted) {
          media.dataset.ipMutedByShield = '1';
          media.muted = true;
        }
      } catch (e) {}
    });

    document.querySelectorAll('#modal-video-player iframe, #modal-pdf-viewer iframe, .ip-protected-stage iframe').forEach((frame) => {
      try {
        const src = frame.getAttribute('src') || '';
        if (src.includes('youtube')) {
          frame.contentWindow && frame.contentWindow.postMessage(
            JSON.stringify({ event: 'command', func: 'pauseVideo', args: '' }),
            '*'
          );
        }
        if (destroyIframeSources) {
          if (src && src !== 'about:blank') {
            frame.dataset.protectedSrc = src;
            frame.setAttribute('src', 'about:blank');
          }
        } else {
          frame.style.visibility = 'hidden';
        }
      } catch (e) {}
    });
  }

  function restoreProtectedMedia() {
    document.querySelectorAll('video, audio').forEach((media) => {
      try {
        if (media.dataset.ipMutedByShield === '1') {
          media.muted = false;
          delete media.dataset.ipMutedByShield;
        }
      } catch (e) {}
    });

    if (isCurrentAccountLocked()) return;

    document.querySelectorAll('#modal-video-player iframe, #modal-pdf-viewer iframe, .ip-protected-stage iframe').forEach((frame) => {
      try {
        frame.style.visibility = '';
        if (frame.dataset.protectedSrc) {
          frame.setAttribute('src', frame.dataset.protectedSrc);
          delete frame.dataset.protectedSrc;
        }
      } catch (e) {}
    });
  }

  function renderBlackoutContent() {
    ensureShieldDomElements();
    const blackoutEl = document.getElementById('ip-blackout-shield');
    if (!blackoutEl) return;

    const locked = isCurrentAccountLocked();
    const lockRecord = getLockRecordForCurrentUser();
    const id = getIdentity();
    const cfg = getConfig();
    const maxStrikes = Math.max(1, Number(cfg.maxStrikesBeforeLock || 5));
    const strikes = getStrikeCount();
    const opts = currentBlackoutOpts || {};

    const title = locked
      ? 'تم إيقاف الحساب / الجهاز مؤقتاً بسبب مخالفات حماية المحتوى'
      : (opts.title || 'تم تعتيم الشاشة لحماية الملكية الفكرية');

    const detail = locked
      ? `تم الوصول إلى الحد الأقصى للمخالفات (${maxStrikes}/${maxStrikes}) أو رصد محاولات تصوير/تسجيل متكررة. تواصل مع إدارة منصة MISS/ NERMEEN SAAD لإعادة التفعيل.`
      : (opts.detail || 'لقطات الشاشة وتسجيل الفيديو وأدوات المطورين محظورة نهائياً داخل المنصة.');

    const reasonText = (locked && lockRecord && lockRecord.reason) ? lockRecord.reason : (opts.code || 'IP_PROTECTION');

    isInternalDomUpdate = true;
    try {
      blackoutEl.className = 'fixed inset-0 flex items-center justify-center p-4 bg-slate-950 backdrop-blur-2xl text-white select-none';
      blackoutEl.innerHTML = `
        <div class="max-w-lg w-full rounded-3xl bg-slate-900 border-2 ${locked ? 'border-rose-500' : 'border-amber-400/60'} shadow-2xl p-6 sm:p-8 text-center space-y-5">
          <div class="w-20 h-20 rounded-2xl mx-auto flex items-center justify-center text-3xl ${locked ? 'bg-rose-600/20 text-rose-400 border border-rose-500/50' : 'bg-amber-500/15 text-amber-300 border border-amber-400/40'}">
            <i class="fa-solid ${locked ? 'fa-user-lock' : 'fa-shield-halved'}"></i>
          </div>

          <div class="space-y-2">
            <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-black ${locked ? 'bg-rose-500/20 text-rose-300' : 'bg-amber-500/20 text-amber-200'}">
              <i class="fa-solid fa-triangle-exclamation"></i>
              <span>تنبيه حماية الملكية الفكرية — MISS/ NERMEEN SAAD</span>
            </span>
            <h2 class="text-xl sm:text-2xl font-black text-white leading-snug">${escapeHtml(title)}</h2>
            <p class="text-xs sm:text-sm text-slate-300 leading-relaxed">${escapeHtml(detail)}</p>
          </div>

          <div class="rounded-2xl bg-slate-950/90 border border-slate-800 p-4 text-xs space-y-2">
            <div class="flex items-center justify-between text-slate-300">
              <span>المستخدم المسجل:</span>
              <span class="font-extrabold text-amber-300">${escapeHtml(id.name)} (${escapeHtml(id.code)})</span>
            </div>
            <div class="flex items-center justify-between text-slate-300">
              <span>عداد المخالفات المسجلة:</span>
              <span class="font-mono font-black ${strikes >= maxStrikes ? 'text-rose-400' : 'text-amber-300'}">${strikes} / ${maxStrikes}</span>
            </div>
            <div class="flex items-center justify-between text-slate-400 text-[11px]">
              <span>رمز الحدث الأمني:</span>
              <span class="font-mono">${escapeHtml(reasonText)} • ${sessionStamp}</span>
            </div>
          </div>

          <div class="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-1">
            ${!locked ? `
              <button type="button" id="ip-blackout-dismiss-btn" class="w-full sm:w-auto px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-sm shadow-lg transition flex items-center justify-center gap-2">
                <i class="fa-solid fa-check-circle"></i>
                <span>لقد فهمت — العودة للمنصة</span>
              </button>
            ` : `
              <button type="button" id="ip-blackout-admin-btn" class="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs shadow-lg transition flex items-center justify-center gap-2">
                <i class="fa-solid fa-user-shield"></i>
                <span>دخول الأدمن لفك القفل</span>
              </button>
            `}
          </div>
          <p class="text-[11px] text-slate-400 font-semibold">جميع محاولات النسخ أو التصوير أو تسجيل الشاشة يتم تسجيلها تلقائياً بكود الطالب.</p>
        </div>
      `;

      const dismissBtn = document.getElementById('ip-blackout-dismiss-btn');
      if (dismissBtn) {
        dismissBtn.onclick = () => dismissBlackout();
      }
      const adminBtn = document.getElementById('ip-blackout-admin-btn');
      if (adminBtn) {
        adminBtn.onclick = () => {
          if (typeof window.requestTeacherAccess === 'function') {
            window.requestTeacherAccess();
          }
        };
      }
    } finally {
      isInternalDomUpdate = false;
    }
  }

  function isProtectedViewerOpen() {
    return ['#modal-video-player', '#modal-pdf-viewer', '#modal-content-viewer', '#modal-quiz-engine'].some((sel) => {
      const el = document.querySelector(sel);
      return Boolean(el && !el.classList.contains('hidden'));
    });
  }

  function enableInstantCurtain() {
    if (isAdminExempt() || !document.body) return;
    if (instantCurtainTimer) {
      clearTimeout(instantCurtainTimer);
      instantCurtainTimer = null;
    }
    ensureShieldDomElements();
    renderBlackoutContent();
    killActiveMedia(false);
    isInternalDomUpdate = true;
    try {
      document.body.classList.add('ip-instant-curtain');
    } finally {
      isInternalDomUpdate = false;
    }
  }

  function clearInstantCurtain() {
    if (instantCurtainTimer) {
      clearTimeout(instantCurtainTimer);
      instantCurtainTimer = null;
    }
    if (!document.body || blackoutActive) return;
    isInternalDomUpdate = true;
    try {
      document.body.classList.remove('ip-instant-curtain');
    } finally {
      isInternalDomUpdate = false;
    }
    restoreProtectedMedia();
  }

  function activateBlackout(opts) {
    if (isAdminExempt()) return;
    ensureShieldDomElements();
    if (instantCurtainTimer) {
      clearTimeout(instantCurtainTimer);
      instantCurtainTimer = null;
    }

    const options = opts || {};
    currentBlackoutOpts = options;
    blackoutActive = true;

    const lockedAlready = isCurrentAccountLocked();
    killActiveMedia(Boolean(options.hardStrike || lockedAlready));

    if (options.hardStrike && (document.fullscreenElement || document.webkitFullscreenElement)) {
      if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    }

    isInternalDomUpdate = true;
    try {
      document.body.classList.add('ip-screen-blackout');
      document.body.classList.remove('ip-instant-curtain');
    } finally {
      isInternalDomUpdate = false;
    }

    if (options.record !== false && options.code) {
      recordViolation(
        options.code,
        options.title || options.code,
        options.contentTitle || getCurrentActiveContentTitle(),
        Boolean(options.hardStrike)
      );
    }

    renderBlackoutContent();
  }

  function dismissBlackout() {
    if (instantCurtainTimer) {
      clearTimeout(instantCurtainTimer);
      instantCurtainTimer = null;
    }
    if (blurCheckTimer) {
      clearTimeout(blurCheckTimer);
      blurCheckTimer = null;
    }
    if (isAdminExempt()) {
      blackoutActive = false;
      currentBlackoutOpts = null;
      isInternalDomUpdate = true;
      try {
        document.body.classList.remove('ip-screen-blackout', 'ip-instant-curtain');
      } finally {
        isInternalDomUpdate = false;
      }
      restoreProtectedMedia();
      return;
    }

    if (isCurrentAccountLocked()) {
      renderBlackoutContent();
      notifyToast('هذا الحساب مقفول حالياً. يرجى التواصل مع الأدمن.', 'rose');
      return;
    }

    if (document.hidden) {
      notifyToast('أعد التركيز على نافذة المنصة أولاً.', 'amber');
      return;
    }

    if (getConfig().blockDevTools !== false && isDockedDevToolsDetected()) {
      notifyToast('يرجى إغلاق أدوات المطورين (DevTools) أولاً للعودة إلى المنصة.', 'rose');
      return;
    }

    blackoutActive = false;
    currentBlackoutOpts = null;
    isInternalDomUpdate = true;
    try {
      document.body.classList.remove('ip-screen-blackout', 'ip-instant-curtain');
    } finally {
      isInternalDomUpdate = false;
    }
    restoreProtectedMedia();
  }

  /* ------------------------------------------------------------------------ */
  /* Violation Logging, Strike Tracking & Auto-Lockout                        */
  /* ------------------------------------------------------------------------ */

  function updateAdminViolationsBadge() {
    const badge = document.getElementById('admin-violations-badge');
    if (!badge || !stateRef) return;
    ensureSecurityState(stateRef);
    badge.textContent = String(stateRef.securityViolations.length || 0);
  }

  function recordViolation(typeCode, typeLabel, contentTitle, isHardStrike) {
    if (!stateRef || isAdminExempt()) return;
    ensureSecurityState(stateRef);

    const now = Date.now();
    const rateKey = `${typeCode}:${getIdentity().code}`;
    if (lastViolationStamp[rateKey] && (now - lastViolationStamp[rateKey]) < 2500) {
      return;
    }
    lastViolationStamp[rateKey] = now;

    const id = getIdentity();
    const violationObj = {
      id: `vio-${now}-${Math.random().toString(36).slice(2, 6)}`,
      studentCode: id.code,
      studentName: id.name,
      role: id.role,
      type: typeCode,
      typeLabel: typeLabel || typeCode,
      contentTitle: contentTitle || getCurrentActiveContentTitle(),
      timestamp: now,
      device: getDeviceSummary(),
      hardStrike: Boolean(isHardStrike)
    };

    stateRef.securityViolations.unshift(violationObj);
    if (stateRef.securityViolations.length > 150) {
      stateRef.securityViolations = stateRef.securityViolations.slice(0, 150);
    }

    let lockEntry = null;
    if (isHardStrike) {
      const nextStrikes = getStrikeCount(id.code) + 1;
      setStrikeCount(id.code, nextStrikes);

      const maxStrikes = Math.max(1, Number(getConfig().maxStrikesBeforeLock || 5));
      if (nextStrikes >= maxStrikes) {
        lockEntry = {
          studentCode: id.code,
          studentName: id.name,
          lockedAt: now,
          strikes: nextStrikes,
          reason: `${typeCode} (${nextStrikes}/${maxStrikes})`
        };
        if (id.hasCode) {
          stateRef.lockedAccounts[id.code] = lockEntry;
        } else {
          setLocalDeviceLock({ code: 'GUEST', lockedAt: now, reason: lockEntry.reason });
        }
        killActiveMedia(true);
      }
    }

    updateAdminViolationsBadge();

    if (window.CloudSync && typeof window.CloudSync.syncSecurityEventToCloud === 'function') {
      window.CloudSync.syncSecurityEventToCloud(stateRef, violationObj, lockEntry);
    } else if (window.CloudSync && typeof window.CloudSync.saveStateLocally === 'function') {
      window.CloudSync.saveStateLocally(stateRef);
    }
  }

  function unlockAccount(code) {
    if (!stateRef) return;
    ensureSecurityState(stateRef);
    const cleanCode = String(code || '').trim().toUpperCase();
    if (cleanCode && stateRef.lockedAccounts[cleanCode]) {
      delete stateRef.lockedAccounts[cleanCode];
    }
    setStrikeCount(cleanCode || 'GUEST', 0);
    const devLock = getLocalDeviceLock();
    if (!cleanCode || cleanCode === 'GUEST' || (devLock && devLock.code === cleanCode)) {
      setLocalDeviceLock(null);
    }
    if (blackoutActive && !isCurrentAccountLocked()) {
      dismissBlackout();
    }
    updateAdminViolationsBadge();
  }

  function clearViolations() {
    if (!stateRef) return;
    ensureSecurityState(stateRef);
    stateRef.securityViolations = [];
    updateAdminViolationsBadge();
  }

  /* ------------------------------------------------------------------------ */
  /* Zero-False-Positive DevTools & Tamper Detection                          */
  /* ------------------------------------------------------------------------ */

  function isDockedDevToolsDetected() {
    if (isTouchDevice || window.innerWidth < 768 || (window.outerWidth || 0) < 900) {
      return false;
    }
    const dpr = window.devicePixelRatio || 1;
    const outerW = window.outerWidth || 0;
    const outerH = window.outerHeight || 0;
    const innerW = window.innerWidth || 0;
    const innerH = window.innerHeight || 0;

    const sameOuter = Math.abs(outerW - desktopBaseline.outerW) <= 6 &&
      Math.abs(outerH - desktopBaseline.outerH) <= 6 &&
      dpr === desktopBaseline.dpr;

    const suddenShrink = sameOuter && (
      (desktopBaseline.innerW - innerW >= 220) ||
      (desktopBaseline.innerH - innerH >= 220)
    );

    const isNonFractionalDpr = Math.abs(dpr - Math.round(dpr)) < 0.05;
    const wideGap = (outerW > 0 && outerH > 0 && dpr === desktopBaseline.dpr && isNonFractionalDpr) && (
      (outerW - innerW > 460) ||
      (outerH - innerH > 460)
    );

    return Boolean(suddenShrink || wideGap);
  }

  function checkDevToolsLoop() {
    if (isAdminExempt() || getConfig().blockDevTools === false) {
      devToolsConsecutiveHits = 0;
      return;
    }
    if (isDockedDevToolsDetected()) {
      devToolsConsecutiveHits += 1;
      if (devToolsConsecutiveHits >= 2 && (!blackoutActive || (currentBlackoutOpts && currentBlackoutOpts.code !== 'DEVTOOLS_OPEN'))) {
        activateBlackout({
          code: 'DEVTOOLS_OPEN',
          title: 'تم رصد فتح أدوات المطورين (DevTools)',
          detail: 'أغلق أدوات المطورين / فحص العناصر فوراً؛ استخدامها محظور لحماية ملفات وفيديوهات المنصة.',
          hardStrike: true,
          contentTitle: getCurrentActiveContentTitle()
        });
      }
    } else {
      devToolsConsecutiveHits = 0;
    }
  }

  function verifyDomIntegrity() {
    if (isAdminExempt() || isInternalDomUpdate || !document.body) return;
    const cfg = getConfig();
    let tampered = false;

    const blackoutEl = document.getElementById('ip-blackout-shield');
    if (!blackoutEl) {
      tampered = true;
    } else {
      const bcs = window.getComputedStyle(blackoutEl);
      if (blackoutActive && (bcs.display === 'none' || bcs.visibility === 'hidden' || Number(bcs.opacity) < 0.9)) {
        tampered = true;
      }
    }

    const curtainHidingBody = blackoutActive ||
      document.body.classList.contains('ip-screen-blackout') ||
      document.body.classList.contains('ip-instant-curtain');

    if (isBlockedByOutdatedAppPolicy() && hasStaticUpdateGateAtInit) {
      if (!document.body.classList.contains('ip-update-gate-active')) {
        isInternalDomUpdate = true;
        try {
          document.body.classList.add('ip-update-gate-active');
        } finally {
          isInternalDomUpdate = false;
        }
        tampered = true;
      }
      const updGateEl = document.getElementById('app-update-required-gate');
      if (!updGateEl) {
        tampered = true;
      } else if (!curtainHidingBody) {
        const ugs = window.getComputedStyle(updGateEl);
        if (ugs.display === 'none' || ugs.visibility === 'hidden' || Number(ugs.opacity) < 0.9) {
          isInternalDomUpdate = true;
          try {
            document.body.classList.add('ip-update-gate-active');
          } finally {
            isInternalDomUpdate = false;
          }
          tampered = true;
        }
      }
    } else if (isBlockedByAppOnlyPolicy() && hasStaticAppGateAtInit) {
      if (!document.body.classList.contains('ip-app-gate-active')) {
        isInternalDomUpdate = true;
        try {
          document.body.classList.add('ip-app-gate-active');
        } finally {
          isInternalDomUpdate = false;
        }
        tampered = true;
      }
      const appGateEl = document.getElementById('mobile-app-required-gate');
      if (!appGateEl) {
        tampered = true;
      } else if (!curtainHidingBody) {
        const ags = window.getComputedStyle(appGateEl);
        if (ags.display === 'none' || ags.visibility === 'hidden' || Number(ags.opacity) < 0.9) {
          isInternalDomUpdate = true;
          try {
            document.body.classList.add('ip-app-gate-active');
          } finally {
            isInternalDomUpdate = false;
          }
          tampered = true;
        }
      }
    } else if (isBlockedByGuestGate() && hasStaticGuestGateAtInit) {
      if (!document.body.classList.contains('ip-guest-gate-active')) {
        isInternalDomUpdate = true;
        try {
          document.body.classList.add('ip-guest-gate-active');
        } finally {
          isInternalDomUpdate = false;
        }
        tampered = true;
      }
      const guestGateEl = document.getElementById('guest-fullscreen-gate');
      if (!guestGateEl) {
        tampered = true;
      } else if (!curtainHidingBody) {
        const ggs = window.getComputedStyle(guestGateEl);
        if (ggs.display === 'none' || ggs.visibility === 'hidden' || Number(ggs.opacity) < 0.9) {
          isInternalDomUpdate = true;
          try {
            document.body.classList.add('ip-guest-gate-active');
          } finally {
            isInternalDomUpdate = false;
          }
          tampered = true;
        }
      }
    }

    if (cfg.dynamicWatermark !== false) {
      const globalLayer = document.getElementById('ip-global-watermark-layer');
      const roamBadge = document.getElementById('ip-roaming-watermark');
      if (!globalLayer || !roamBadge) {
        tampered = true;
      } else {
        const gcs = window.getComputedStyle(globalLayer);
        const rcs = window.getComputedStyle(roamBadge);
        if (gcs.display === 'none' || gcs.visibility === 'hidden' || Number(gcs.opacity) < 0.05 || !globalLayer.style.backgroundImage) {
          tampered = true;
        }
        if (rcs.display === 'none' || rcs.visibility === 'hidden' || Number(rcs.opacity) < 0.05) {
          tampered = true;
        }
      }
    }

    // Check active modal stages (tile & roam stage layers render only during protected fullscreen to avoid double-overlap)
    const activeFsEl = document.fullscreenElement || document.webkitFullscreenElement;
    activeStages.forEach((info, wrapperId) => {
      const stageEl = document.getElementById(wrapperId);
      if (!stageEl || !stageEl.isConnected || stageEl.dataset.ipStageAttached !== '1') return;
      const parentModal = stageEl.closest('[id^="modal-"]');
      if (parentModal && parentModal.classList.contains('hidden')) return;
      if (cfg.dynamicWatermark !== false) {
        const tile = stageEl.querySelector('.ip-stage-tile-wm');
        const roam = stageEl.querySelector('.ip-stage-roam-wm');
        if (!tile || !roam) {
          tampered = true;
        } else if (activeFsEl === stageEl) {
          const tcs = window.getComputedStyle(tile);
          const mcs = window.getComputedStyle(roam);
          if (tcs.display === 'none' || tcs.visibility === 'hidden' || Number(tcs.opacity) < 0.05) {
            tampered = true;
          }
          if (mcs.display === 'none' || mcs.visibility === 'hidden' || Number(mcs.opacity) < 0.05) {
            tampered = true;
          }
        }
      }
      stageEl.querySelectorAll('.ip-iframe-shield').forEach((shield) => {
        const scs = window.getComputedStyle(shield);
        if (scs.display === 'none' || scs.visibility === 'hidden' || scs.pointerEvents === 'none') {
          tampered = true;
        }
      });
    });

    if (tampered) {
      updateGlobalWatermarkVisuals();
      activeStages.forEach((info, wrapperId) => {
        const stageEl = document.getElementById(wrapperId);
        if (stageEl && stageEl.isConnected) {
          attachStageWatermark(wrapperId, info.title);
        }
      });
      activateBlackout({
        code: 'DOM_TAMPER',
        title: 'تم رصد محاولة التلاعب بدرع الحماية أو إزالة العلامة المائية',
        detail: 'محاولة إخفاء العلامة المائية أو تعديل عناصر الحماية تُعد مخالفة جسيمة وتُعرض الحساب للإيقاف الفوري.',
        hardStrike: true,
        contentTitle: getCurrentActiveContentTitle()
      });
      return;
    }

    // Active Picture-in-Picture watchdog
    if (document.pictureInPictureElement) {
      if (document.exitPictureInPicture) {
        document.exitPictureInPicture().catch(() => {});
      }
      activateBlackout({
        code: 'PIP_ATTEMPT',
        title: 'وضع صورة داخل صورة (PiP) محظور',
        detail: 'ممنوع فصل نافذة الفيديو عن المشغل المحمي بالعلامة المائية.',
        hardStrike: true,
        contentTitle: getCurrentActiveContentTitle()
      });
      return;
    }

    // Detect active screen-recording / screenshot browser extension overlays injected into the page
    if (cfg.blockScreenCaptureApi !== false && !blackoutActive) {
      const activeExtNode = detectActiveCaptureExtensionOverlay();
      if (activeExtNode) {
        enableInstantCurtain();
        activateBlackout({
          code: 'CAPTURE_EXTENSION_ACTIVE',
          title: 'تم رصد أداة أو إضافة تصوير/تسجيل شاشة نشطة',
          detail: 'يرجى إغلاق أو تعطيل إضافات التصوير وتسجيل الشاشة في المتصفح (مثل Loom / Screencastify / Awesome Screenshot / Nimbus) ثم إعادة المحاولة.',
          hardStrike: false,
          record: true,
          contentTitle: getCurrentActiveContentTitle()
        });
      }
    }
  }

  function detectActiveCaptureExtensionOverlay() {
    try {
      const selectors = [
        '#nsc_capture_canvas',
        '[id*="awesome-screenshot"]',
        '[class*="awesome-screenshot"]',
        '[id*="nimbus-screenshot"]',
        '[id*="screencastify"]',
        '[id*="screenity"]',
        '[id*="gofullpage"]',
        '[id*="fireshot"]',
        '[id*="screen-recorder-overlay"]',
        'loom-record-controls',
        '[data-loom-recording="true"]'
      ];
      for (let i = 0; i < selectors.length; i += 1) {
        const el = document.querySelector(selectors[i]);
        if (!el) continue;
        const cs = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        if (cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity || 1) > 0.05 && (rect.width > 10 || rect.height > 10)) {
          return el;
        }
      }
    } catch (e) {}
    return null;
  }

  function hardenMediaAttributes() {
    const exempt = isAdminExempt();
    document.querySelectorAll('img, video').forEach((el) => {
      if (!exempt) {
        el.setAttribute('draggable', 'false');
      } else {
        el.removeAttribute('draggable');
      }
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Event Handlers & Browser API Hardening                                   */
  /* ------------------------------------------------------------------------ */

  function handleKeyEvent(e) {
    if (isAdminExempt()) return;
    const cfg = getConfig();
    const key = String(e.key || '').toLowerCase();
    const code = String(e.code || '');
    const keyCode = e.keyCode || 0;

    // 1. Screenshot & Screen-Recording key combinations:
    //    PrintScreen / Snapshot / Alt+PrintScreen / Win+PrintScreen / Win+Shift+S /
    //    Windows Game Bar & Recorder (Win+G, Win+Alt+R, Win+Alt+G, Win+Alt+PrintScreen) /
    //    macOS Screenshot & Recorder (Cmd+Shift+3/4/5/6) / Browser Capture (Ctrl+Shift+S/X/E/5)
    const isPrintScreen = key === 'printscreen' || key === 'snapshot' || code === 'PrintScreen' || keyCode === 44;
    const isWinSnip = e.metaKey && e.shiftKey && key === 's';
    const isWinGameBar = !isMacPlatform && e.metaKey && (
      key === 'g' ||
      (e.altKey && (key === 'r' || key === 'g' || isPrintScreen))
    );
    const isMacShot = e.metaKey && e.shiftKey && ['3', '4', '5', '6'].includes(key);
    const isCtrlShiftShot = e.ctrlKey && e.shiftKey && ['s', 'x', 'e', '5'].includes(key);

    if (cfg.blockScreenshots !== false && (isPrintScreen || isWinSnip || isWinGameBar || isMacShot || isCtrlShiftShot)) {
      enableInstantCurtain();
      e.preventDefault();
      e.stopPropagation();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText('⛔ محتوى محمي بحقوق الملكية الفكرية — منصة MISS/ NERMEEN SAAD — ممنوع التصوير أو النسخ').catch(() => {});
      }
      activateBlackout({
        code: isWinGameBar ? 'SCREEN_RECORD_KEY' : 'SCREENSHOT_KEY',
        title: isWinGameBar
          ? 'تم حظر محاولة تشغيل مسجل الشاشة (Screen Recording)'
          : 'تم حظر محاولة التقاط لقطة شاشة (Screenshot)',
        detail: 'التقاط الصور أو تسجيل الفيديو للشاشة محظور نهائياً داخل المنصة وتم تسجيل المحاولة بكود الحساب.',
        hardStrike: true,
        contentTitle: getCurrentActiveContentTitle()
      });
      return;
    }

    // Pre-emptive 0ms curtain on OS capture modifiers BEFORE the OS intercepts the final key:
    // - Windows/Linux: pressing Meta (Win key), Meta+Shift, Meta+Alt, or Alt+PrintScreen
    // - macOS: pressing Cmd+Shift or Cmd+Alt
    if (cfg.blockScreenshots !== false) {
      const isMetaKey = key === 'meta' || key === 'os' || code === 'MetaLeft' || code === 'MetaRight';
      const isPreemptiveCombo = (!isMacPlatform && (isMetaKey || e.metaKey)) ||
        (e.metaKey && (e.shiftKey || e.altKey)) ||
        (e.altKey && isPrintScreen);
      if (e.type === 'keydown' && isPreemptiveCombo) {
        if (isMetaKey || e.metaKey) lastMetaKeyAt = Date.now();
        enableInstantCurtain();
      } else if (e.type === 'keyup' && document.body && document.body.classList.contains('ip-instant-curtain') && !blackoutActive && !e.metaKey) {
        if (instantCurtainTimer) clearTimeout(instantCurtainTimer);
        instantCurtainTimer = setTimeout(() => {
          instantCurtainTimer = null;
          if (document.hasFocus() && !document.hidden) {
            clearInstantCurtain();
          }
        }, 650);
      }
    }

    if (e.type !== 'keydown') return;

    // 2. DevTools & View-Source shortcuts
    const isF12 = key === 'f12' || keyCode === 123;
    const isCtrlShiftDev = e.ctrlKey && e.shiftKey && ['i', 'j', 'c', 'k'].includes(key);
    const isMacDev = e.metaKey && e.altKey && ['i', 'j', 'c', 'u'].includes(key);
    const isViewSource = (e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'u';

    if (cfg.blockDevTools !== false && (isF12 || isCtrlShiftDev || isMacDev || isViewSource)) {
      enableInstantCurtain();
      e.preventDefault();
      e.stopPropagation();
      activateBlackout({
        code: 'DEVTOOLS_ATTEMPT',
        title: 'أدوات المطورين وفحص المصدر محظورة',
        detail: 'ممنوع فتح أدوات المطورين أو عرض الكود المصدري للمنصة لحماية الملفات والفيديوهات.',
        hardStrike: true,
        contentTitle: getCurrentActiveContentTitle()
      });
      return;
    }

    // 3. Print / Save as PDF shortcuts
    if ((e.ctrlKey || e.metaKey) && key === 'p') {
      enableInstantCurtain();
      e.preventDefault();
      e.stopPropagation();
      activateBlackout({
        code: 'PRINT_ATTEMPT',
        title: 'الطباعة والحفظ كـ PDF محظوران نهائياً',
        detail: 'ممنوع طباعة أي صفحة أو ملخص أو امتحان من المنصة لحماية حقوق الملكية الفكرية.',
        hardStrike: true,
        contentTitle: getCurrentActiveContentTitle()
      });
      return;
    }

    if (cfg.strictIpLock === false) return;

    // 4. Save page shortcut (Ctrl+S / Cmd+S)
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 's') {
      e.preventDefault();
      e.stopPropagation();
      notifyToast('ممنوع حفظ صفحات أو ملفات المنصة على الجهاز!', 'rose');
      recordViolation('SAVE_ATTEMPT', 'محاولة حفظ صفحة المنصة (Ctrl+S)', getCurrentActiveContentTitle(), false);
      return;
    }

    // 5. Copy / Cut / Select All outside editable fields
    if ((e.ctrlKey || e.metaKey) && ['c', 'x', 'a'].includes(key)) {
      if (!isEditableTarget(e.target) && !isEditableTarget(document.activeElement)) {
        e.preventDefault();
        e.stopPropagation();
        notifyToast('ممنوع تحديد أو نسخ المحتوى المحمي بحقوق الملكية الفكرية!', 'rose');
      }
    }
  }

  function installBrowserGuards() {
    // Capture-phase keyboard guards
    document.addEventListener('keydown', handleKeyEvent, true);
    document.addEventListener('keyup', handleKeyEvent, true);

    // Mobile 3-finger screenshot gesture trap
    const handleMultiTouchCapture = (e) => {
      if (isAdminExempt() || getConfig().blockScreenshots === false) return;
      if (e.touches && e.touches.length >= 3) {
        enableInstantCurtain();
        e.preventDefault();
        e.stopPropagation();
        activateBlackout({
          code: 'MOBILE_GESTURE_CAPTURE',
          title: 'تم رصد إيماءة تصوير شاشة باللمس (3 أصابع)',
          detail: 'محاولة التقاط لقطة شاشة بإيماءة اللمس محظورة وتم تسجيلها بكود الحساب.',
          hardStrike: true,
          contentTitle: getCurrentActiveContentTitle()
        });
      }
    };
    document.addEventListener('touchstart', handleMultiTouchCapture, { capture: true, passive: false });
    document.addEventListener('touchmove', handleMultiTouchCapture, { capture: true, passive: false });

    // Context menu, copy, cut, dragstart, selectstart
    document.addEventListener('contextmenu', (e) => {
      if (isAdminExempt() || getConfig().strictIpLock === false) return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
    }, true);

    document.addEventListener('selectstart', (e) => {
      if (isAdminExempt() || getConfig().strictIpLock === false) return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
    }, true);

    document.addEventListener('dragstart', (e) => {
      if (isAdminExempt() || getConfig().strictIpLock === false) return;
      e.preventDefault();
    }, true);

    const handleClipboardBlock = (e) => {
      if (isAdminExempt() || getConfig().strictIpLock === false) return;
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.clipboardData) {
        try {
          e.clipboardData.setData('text/plain', '⛔ ممنوع النسخ — محتوى محمي بحقوق الملكية الفكرية — منصة MISS/ NERMEEN SAAD');
        } catch (err) {}
      }
      notifyToast('ممنوع نسخ المحتوى العلمي بدون تصريح من الأدمن!', 'rose');
      recordViolation('COPY_ATTEMPT', 'محاولة نسخ أو قص نص محمي', getCurrentActiveContentTitle(), false);
    };
    document.addEventListener('copy', handleClipboardBlock, true);
    document.addEventListener('cut', handleClipboardBlock, true);

    // Print lockdown (window.print + beforeprint)
    nativePrintFn = typeof window.print === 'function' ? window.print.bind(window) : null;
    try {
      window.print = function () {
        if (isAdminExempt()) {
          if (nativePrintFn) return nativePrintFn();
          return;
        }
        enableInstantCurtain();
        activateBlackout({
          code: 'PRINT_ATTEMPT',
          title: 'الطباعة والحفظ كـ PDF محظوران نهائياً',
          detail: 'تم حظر طلب الطباعة لحماية الملكية الفكرية لملفات ومذكرات المنصة.',
          hardStrike: true,
          contentTitle: getCurrentActiveContentTitle()
        });
      };
    } catch (e) {}

    window.addEventListener('beforeprint', () => {
      if (isAdminExempt()) return;
      enableInstantCurtain();
      activateBlackout({
        code: 'PRINT_ATTEMPT',
        title: 'الطباعة والحفظ كـ PDF محظوران نهائياً',
        detail: 'ممنوع طباعة صفحات المنصة لحماية الملكية الفكرية.',
        hardStrike: true,
        contentTitle: getCurrentActiveContentTitle()
      });
    });

    // Screen Capture API (navigator.mediaDevices.getDisplayMedia + legacy navigator.getDisplayMedia)
    if (navigator.mediaDevices) {
      const origGetDisplayMedia = typeof navigator.mediaDevices.getDisplayMedia === 'function'
        ? navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices)
        : null;
      const guardedGetDisplayMedia = function () {
        if (!isAdminExempt() && getConfig().blockScreenCaptureApi !== false) {
          enableInstantCurtain();
          activateBlackout({
            code: 'SCREEN_CAPTURE_API',
            title: 'تم حظر محاولة تسجيل الشاشة',
            detail: 'رصد النظام محاولة استخدام واجهة التقاط أو مشاركة الشاشة (Screen Recording API).',
            hardStrike: true,
            contentTitle: getCurrentActiveContentTitle()
          });
          return Promise.reject(new DOMException('Screen recording is permanently disabled on this platform.', 'NotAllowedError'));
        }
        return origGetDisplayMedia
          ? origGetDisplayMedia.apply(navigator.mediaDevices, arguments)
          : Promise.reject(new DOMException('Not supported', 'NotSupportedError'));
      };
      try {
        navigator.mediaDevices.getDisplayMedia = guardedGetDisplayMedia;
      } catch (err) {
        try {
          Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
            configurable: true,
            value: guardedGetDisplayMedia
          });
        } catch (err2) {}
      }

      if (typeof MediaDevices !== 'undefined' && MediaDevices.prototype && typeof MediaDevices.prototype.getDisplayMedia === 'function') {
        try {
          Object.defineProperty(MediaDevices.prototype, 'getDisplayMedia', {
            configurable: true,
            value: guardedGetDisplayMedia
          });
        } catch (err) {}
      }

      if (typeof window.CaptureController === 'function') {
        const NativeCaptureController = window.CaptureController;
        try {
          window.CaptureController = new Proxy(NativeCaptureController, {
            construct(target, args, newTarget) {
              if (!isAdminExempt() && getConfig().blockScreenCaptureApi !== false) {
                enableInstantCurtain();
                activateBlackout({
                  code: 'SCREEN_CAPTURE_API',
                  title: 'تم حظر محاولة تسجيل الشاشة',
                  detail: 'واجهة التحكم بتسجيل الشاشة معطلة نهائياً على المنصة.',
                  hardStrike: true,
                  contentTitle: getCurrentActiveContentTitle()
                });
                throw new DOMException('Screen recording is permanently disabled on this platform.', 'NotAllowedError');
              }
              return Reflect.construct(target, args, newTarget);
            }
          });
        } catch (err) {}
      }

      if (typeof navigator.getDisplayMedia === 'function') {
        try {
          navigator.getDisplayMedia = guardedGetDisplayMedia;
        } catch (err) {}
      }

      if (typeof navigator.mediaDevices.getUserMedia === 'function') {
        const origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        const guardedGetUserMedia = function (constraints) {
          if (!isAdminExempt() && getConfig().blockScreenCaptureApi !== false && constraints && typeof constraints === 'object') {
            const vCfg = constraints.video;
            const srcStr = vCfg && typeof vCfg === 'object'
              ? String(
                vCfg.chromeMediaSource ||
                vCfg.mediaSource ||
                (vCfg.mandatory && vCfg.mandatory.chromeMediaSource) ||
                ''
              ).toLowerCase()
              : '';
            if (/^(screen|desktop|window|application|tab)$/.test(srcStr)) {
              enableInstantCurtain();
              activateBlackout({
                code: 'SCREEN_CAPTURE_API',
                title: 'تم حظر محاولة تسجيل الشاشة',
                detail: 'رصد النظام محاولة التقاط الشاشة أو النوافذ عبر واجهة الوسائط.',
                hardStrike: true,
                contentTitle: getCurrentActiveContentTitle()
              });
              return Promise.reject(new DOMException('Screen recording is permanently disabled on this platform.', 'NotAllowedError'));
            }
          }
          return origGetUserMedia.apply(navigator.mediaDevices, arguments);
        };
        try {
          navigator.mediaDevices.getUserMedia = guardedGetUserMedia;
        } catch (err) {
          try {
            Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
              configurable: true,
              value: guardedGetUserMedia
            });
          } catch (err2) {}
        }
      }
    }

    // captureStream & mozCaptureStream lockdown on <video> and <canvas>
    const guardCaptureStreamMethod = (Proto, methodName) => {
      if (!Proto || !Proto.prototype || typeof Proto.prototype[methodName] !== 'function') return;
      const origFn = Proto.prototype[methodName];
      Proto.prototype[methodName] = function () {
        if (!isAdminExempt() && getConfig().blockScreenCaptureApi !== false) {
          enableInstantCurtain();
          activateBlackout({
            code: 'STREAM_CAPTURE_API',
            title: 'تم حظر محاولة التقاط بث الفيديو أو الشاشة',
            detail: 'ممنوع سحب بث الفيديو أو عناصر العرض لحماية الملكية الفكرية.',
            hardStrike: true,
            contentTitle: getCurrentActiveContentTitle()
          });
          throw new DOMException('Stream capture disabled on protected platform', 'SecurityError');
        }
        return origFn.apply(this, arguments);
      };
    };
    if (typeof HTMLVideoElement !== 'undefined') {
      guardCaptureStreamMethod(HTMLVideoElement, 'captureStream');
      guardCaptureStreamMethod(HTMLVideoElement, 'mozCaptureStream');
      if (HTMLVideoElement.prototype && typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function') {
        const origReqPiP = HTMLVideoElement.prototype.requestPictureInPicture;
        HTMLVideoElement.prototype.requestPictureInPicture = function () {
          if (!isAdminExempt()) {
            enableInstantCurtain();
            activateBlackout({
              code: 'PIP_ATTEMPT',
              title: 'وضع صورة داخل صورة (PiP) محظور',
              detail: 'ممنوع فصل نافذة الفيديو عن المشغل المحمي بالعلامة المائية.',
              hardStrike: true,
              contentTitle: getCurrentActiveContentTitle()
            });
            return Promise.reject(new DOMException('Picture-in-Picture is disabled on protected platform.', 'NotAllowedError'));
          }
          return origReqPiP.apply(this, arguments);
        };
      }
    }
    if (typeof HTMLCanvasElement !== 'undefined') {
      guardCaptureStreamMethod(HTMLCanvasElement, 'captureStream');
      guardCaptureStreamMethod(HTMLCanvasElement, 'mozCaptureStream');
    }

    // MediaRecorder lockdown
    if (typeof window.MediaRecorder === 'function') {
      const NativeMediaRecorder = window.MediaRecorder;
      window.MediaRecorder = new Proxy(NativeMediaRecorder, {
        construct(target, args, newTarget) {
          if (!isAdminExempt() && getConfig().blockScreenCaptureApi !== false) {
            enableInstantCurtain();
            activateBlackout({
              code: 'MEDIA_RECORDER_API',
              title: 'تم حظر محاولة تسجيل الشاشة أو الوسائط',
              detail: 'أداة تسجيل الوسائط (MediaRecorder) معطلة نهائياً على المنصة لحماية المحتوى.',
              hardStrike: true,
              contentTitle: getCurrentActiveContentTitle()
            });
            throw new DOMException('MediaRecorder disabled on protected platform', 'SecurityError');
          }
          return Reflect.construct(target, args, newTarget);
        }
      });
    }

    // Picture-in-Picture lockdown
    document.addEventListener('enterpictureinpicture', (e) => {
      if (isAdminExempt()) return;
      enableInstantCurtain();
      if (document.exitPictureInPicture) {
        document.exitPictureInPicture().catch(() => {});
      }
      if (e.target && typeof e.target.pause === 'function') {
        try { e.target.pause(); } catch (err) {}
      }
      activateBlackout({
        code: 'PIP_ATTEMPT',
        title: 'وضع صورة داخل صورة (PiP) محظور',
        detail: 'ممنوع فصل نافذة الفيديو عن المشغل المحمي بالعلامة المائية.',
        hardStrike: true,
        contentTitle: getCurrentActiveContentTitle()
      });
    }, true);

    // Fullscreen enforcement: prevent bare <video>/<iframe> fullscreen dropping watermark
    const onFullscreenChange = () => {
      if (isAdminExempt()) return;
      const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (fsEl && !fsEl.classList.contains('ip-protected-stage')) {
        if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
        notifyToast('استخدم زر "ملء الشاشة المحمي" فقط للحفاظ على طبقة الحماية والعلامة المائية!', 'amber');
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);

    // Allow legitimate file upload dialogs (e.g. InstaPay receipt or PDF exam submission) without false blur blackout
    document.addEventListener('click', (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      if (!isProtectedViewerOpen()) {
        const fileInput = target.closest('input[type="file"]');
        const fileLabel = target.closest('label[for]');
        let pointsToFile = Boolean(fileInput);
        if (!pointsToFile && fileLabel) {
          const forEl = document.getElementById(fileLabel.getAttribute('for') || '');
          pointsToFile = Boolean(forEl && forEl.tagName === 'INPUT' && forEl.type === 'file');
        }
        if (pointsToFile) {
          filePickerGraceUntil = Date.now() + 25000;
        }
      }
    }, true);

    const isFilePickerAllowedNow = () => {
      if (isProtectedViewerOpen()) return false;
      if (filePickerGraceUntil && Date.now() < filePickerGraceUntil) return true;
      const curActive = document.activeElement;
      return Boolean(curActive && curActive.tagName === 'INPUT' && curActive.type === 'file');
    };

    // Focus loss & tab switch blackout (0ms synchronous curtain, Iframe-safe + file-picker safe)
    document.addEventListener('visibilitychange', () => {
      if (isAdminExempt() || getConfig().blurOnFocusLoss === false) return;
      if (document.hidden) {
        enableInstantCurtain();
        activateBlackout({
          code: 'TAB_HIDDEN',
          title: 'تم حجب المحتوى عند إخفاء نافذة المنصة',
          detail: 'للحفاظ على الملكية الفكرية، يتوقف العرض وتُعتّم الشاشة تلقائياً عند التبديل لتطبيق أو تبويب آخر.',
          hardStrike: false,
          record: false,
          contentTitle: getCurrentActiveContentTitle()
        });
      }
    });

    const handleImmediateHide = () => {
      if (isAdminExempt() || getConfig().blurOnFocusLoss === false) return;
      enableInstantCurtain();
      activateBlackout({
        code: 'PAGE_HIDE',
        title: 'تم حجب المحتوى لحمايته',
        detail: 'تم إيقاف العرض مؤقتاً عند مغادرة الصفحة.',
        hardStrike: false,
        record: false
      });
    };
    window.addEventListener('pagehide', handleImmediateHide);
    document.addEventListener('freeze', handleImmediateHide);

    window.addEventListener('blur', () => {
      if (isAdminExempt() || getConfig().blurOnFocusLoss === false) return;
      if (isFilePickerAllowedNow()) return;

      enableInstantCurtain();
      if (blurCheckTimer) clearTimeout(blurCheckTimer);
      blurCheckTimer = setTimeout(() => {
        blurCheckTimer = null;
        if (isAdminExempt() || getConfig().blurOnFocusLoss === false) {
          clearInstantCurtain();
          return;
        }
        // Check top-level document focus FIRST: document.hasFocus() stays true when clicking
        // inside a child video/PDF iframe, and turns false immediately when switching to an
        // external app (Snipping Tool, OBS, taskbar, extension popup, or another window).
        if (!document.hasFocus() || document.hidden) {
          const recentMeta = lastMetaKeyAt && (Date.now() - lastMetaKeyAt) < 1800;
          activateBlackout({
            code: recentMeta ? 'OS_CAPTURE_OVERLAY' : 'WINDOW_BLUR',
            title: recentMeta
              ? 'تم حجب المحتوى للاشتباه بأداة تصوير/تسجيل على النظام'
              : 'تم تعتيم الشاشة لحماية المحتوى عند فقدان التركيز',
            detail: 'تم حجب المحتوى تلقائياً لانتقال التركيز خارج المنصة (حماية ضد أدوات القص والتصوير والتسجيل الخارجية).',
            hardStrike: false,
            record: recentMeta,
            contentTitle: getCurrentActiveContentTitle()
          });
          return;
        }
        const ae = document.activeElement;
        if (
          ae &&
          ae.tagName === 'IFRAME' &&
          ae.closest('#modal-video-player, #modal-pdf-viewer') &&
          !document.hidden
        ) {
          // User clicked inside our own authorized video/PDF viewer iframe while window still has OS focus
          clearInstantCurtain();
          return;
        }
        clearInstantCurtain();
      }, 24);
    });

    window.addEventListener('focus', () => {
      filePickerGraceUntil = 0;
      if (!blackoutActive && document.hasFocus() && !document.hidden) {
        clearInstantCurtain();
      }
    });

    // Update desktop baseline cleanly on genuine user window resizes or DPR zoom changes
    window.addEventListener('resize', () => {
      const dpr = window.devicePixelRatio || 1;
      const outerW = window.outerWidth || 0;
      const outerH = window.outerHeight || 0;
      if (
        dpr !== desktopBaseline.dpr ||
        Math.abs(outerW - desktopBaseline.outerW) > 6 ||
        Math.abs(outerH - desktopBaseline.outerH) > 6
      ) {
        desktopBaseline = {
          outerW,
          outerH,
          innerW: window.innerWidth || 0,
          innerH: window.innerHeight || 0,
          dpr
        };
      }
    });

    // Clickjacking guard
    try {
      if (window.top !== window.self) {
        activateBlackout({
          code: 'CLICKJACKING_FRAME',
          title: 'يُمنع تشغيل المنصة داخل إطار خارجي',
          detail: 'افتح رابط منصة MISS/ NERMEEN SAAD الرسمي مباشرة.',
          hardStrike: false,
          record: false
        });
      }
    } catch (err) {
      activateBlackout({
        code: 'CLICKJACKING_FRAME',
        title: 'يُمنع تشغيل المنصة داخل إطار خارجي',
        detail: 'افتح رابط منصة MISS/ NERMEEN SAAD الرسمي مباشرة.',
        hardStrike: false,
        record: false
      });
    }
  }

  function startWatchdogs() {
    if (roamTimer) clearInterval(roamTimer);
    roamTimer = setInterval(moveGlobalRoamBadge, 9000);

    if (clockTimer) clearInterval(clockTimer);
    clockTimer = setInterval(() => {
      if (isAdminExempt()) return;
      document.querySelectorAll('#ip-roaming-watermark .ip-live-clock').forEach((el) => {
        el.textContent = formatTimestampClock();
      });
      // Refresh canvas tile when minute changes
      const dataUrl = generateWatermarkDataUrl(false);
      const globalLayer = document.getElementById('ip-global-watermark-layer');
      if (globalLayer && dataUrl && globalLayer.style.backgroundImage !== `url("${dataUrl}")`) {
        isInternalDomUpdate = true;
        try {
          globalLayer.style.backgroundImage = `url("${dataUrl}")`;
        } finally {
          isInternalDomUpdate = false;
        }
      }
    }, 1000);

    // Fast focus-loss polling: catches switching to OBS / Snipping Tool / browser extensions
    // even when keyboard/mouse focus was inside a cross-origin video or PDF iframe
    if (focusPollTimer) clearInterval(focusPollTimer);
    focusPollTimer = setInterval(() => {
      if (isAdminExempt() || blackoutActive || getConfig().blurOnFocusLoss === false) return;
      if (filePickerGraceUntil && Date.now() < filePickerGraceUntil && !isProtectedViewerOpen()) return;
      const curActive = document.activeElement;
      if (!isProtectedViewerOpen() && curActive && curActive.tagName === 'INPUT' && curActive.type === 'file') return;
      if (document.hidden || !document.hasFocus()) {
        enableInstantCurtain();
        activateBlackout({
          code: document.hidden ? 'TAB_HIDDEN' : 'WINDOW_BLUR',
          title: 'تم تعتيم الشاشة لحماية المحتوى عند فقدان التركيز',
          detail: 'تم حجب المحتوى تلقائياً لانتقال التركيز خارج المنصة (حماية ضد أدوات القص والتصوير والتسجيل الخارجية).',
          hardStrike: false,
          record: false,
          contentTitle: getCurrentActiveContentTitle()
        });
      }
    }, 250);

    if (watchdogTimer) clearInterval(watchdogTimer);
    watchdogTimer = setInterval(() => {
      checkDevToolsLoop();
      verifyDomIntegrity();
    }, 1200);

    if (mutationObserver) mutationObserver.disconnect();
    let tamperCheckTimer = null;
    if (document.body && typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(() => {
        if (isInternalDomUpdate || isAdminExempt() || tamperCheckTimer) return;
        tamperCheckTimer = setTimeout(() => {
          tamperCheckTimer = null;
          if (!isInternalDomUpdate && !isAdminExempt()) {
            verifyDomIntegrity();
          }
        }, 150);
      });
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden']
      });
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Public Lifecycle API                                                     */
  /* ------------------------------------------------------------------------ */

  function sync(stateObj) {
    if (stateObj) stateRef = stateObj;
    if (!stateRef) return;
    ensureSecurityState(stateRef);

    const exempt = isAdminExempt();
    const cfg = getConfig();
    const updateGateBlocked = isBlockedByOutdatedAppPolicy();
    const appGateBlocked = !updateGateBlocked && isBlockedByAppOnlyPolicy();
    const guestGateBlocked = !updateGateBlocked && !appGateBlocked && isBlockedByGuestGate();
    const updateGatePresent = Boolean(document.getElementById('app-update-required-gate'));
    const appGatePresent = Boolean(document.getElementById('mobile-app-required-gate'));
    const guestGatePresent = Boolean(document.getElementById('guest-fullscreen-gate'));
    const policy = getEffectiveAppUpdatePolicy();
    const installedApp = getInstalledNativeAppInfo();
    const apkUrl = String(cfg.androidAppDownloadUrl || './miss-nermeen-secure-app.apk').trim() || './miss-nermeen-secure-app.apk';
    const id = getIdentity();

    isInternalDomUpdate = true;
    try {
      document.body.classList.toggle('ip-shield-active', !exempt && cfg.strictIpLock !== false);
      document.body.classList.toggle('content-protected', !exempt);
      document.body.classList.toggle('ip-update-gate-active', updateGateBlocked && updateGatePresent);
      document.body.classList.toggle('ip-app-gate-active', appGateBlocked && appGatePresent);
      document.body.classList.toggle('ip-guest-gate-active', guestGateBlocked && guestGatePresent);

      ['view-curriculum', 'view-pdfs', 'view-videos', 'view-exams'].forEach((secId) => {
        const el = document.getElementById(secId);
        if (el) el.classList.toggle('protected-content', !exempt);
      });

      const appDlBtn = document.getElementById('mobile-app-gate-download-btn');
      if (appDlBtn) appDlBtn.setAttribute('href', apkUrl);
      const guestDlBtn = document.getElementById('guest-gate-android-btn');
      if (guestDlBtn) guestDlBtn.setAttribute('href', apkUrl);

      if (updateGatePresent) {
        const curVerEl = document.getElementById('app-update-gate-current-ver');
        if (curVerEl) {
          curVerEl.textContent = installedApp.isNative
            ? (installedApp.versionName ? `v${installedApp.versionName}${installedApp.versionCode ? ` (#${installedApp.versionCode})` : ''}` : 'إصدار قديم')
            : '--';
        }
        const latVerEl = document.getElementById('app-update-gate-latest-ver');
        if (latVerEl) {
          latVerEl.textContent = `v${policy.latestVersionName}${policy.minVersionCode ? ` (#${policy.minVersionCode}+)` : ''}`;
        }
        const notesEl = document.getElementById('app-update-gate-notes');
        if (notesEl) {
          notesEl.textContent = policy.releaseNotes;
        }
        const hintEl = document.getElementById('app-update-gate-mode-hint');
        if (hintEl) {
          hintEl.innerHTML = installedApp.supportsInAppUpdate
            ? '<i class="fa-solid fa-circle-check text-emerald-400 ml-1"></i>يتم التحديث مباشرة على نفس النسخة المثبّتة داخل التطبيق بدون حذف التطبيق أو فقدان بياناتك.'
            : '<i class="fa-solid fa-circle-info text-amber-300 ml-1"></i>إصدارك أقدم من التحديث المباشر — اضغط تحديث وسيفتح المتصفح لتثبيت النسخة الجديدة مباشرة فوق نفس التطبيق بدون حذفه.';
        }
        const fbLink = document.getElementById('app-update-gate-fallback-link');
        if (fbLink) {
          fbLink.setAttribute('href', policy.externalFallbackApkUrl);
        }
      }

      const appStatusEl = document.getElementById('mobile-app-gate-account-status');
      if (appStatusEl) {
        if (id.hasCode) {
          appStatusEl.innerHTML = `<i class="fa-solid fa-user-lock text-rose-400 ml-1"></i>حساب الطالب المسجل <span class="text-amber-300 font-black">${escapeHtml(id.name)}</span> (<span class="font-mono text-amber-200">${escapeHtml(id.code)}</span>) مقفول داخل متصفح الموبايل لمنع السكرين شوت والتسجيل نهائياً — افتح نفس حسابك من داخل <b>تطبيق المنصة المحمي (APK)</b> فقط.`;
        } else {
          appStatusEl.innerHTML = `<i class="fa-solid fa-mobile-screen-button text-amber-300 ml-1"></i>المحتوى محمي نهائياً: لا يُسمح للزائر ولا لحسابات الطلاب المسجلة بفتح المنصة من متصفح الموبايل (Chrome / Safari) لتفادي لقطات الشاشة. استخدم تطبيق المنصة الرسمي.`;
        }
      }

      if (updateGateBlocked || appGateBlocked) {
        [
          'modal-content-viewer',
          'modal-pdf-viewer',
          'modal-video-player',
          'modal-quiz-engine',
          'modal-submit-pdf-exam',
          'modal-auth'
        ].forEach((mId) => {
          const modalEl = document.getElementById(mId);
          if (modalEl && !modalEl.classList.contains('hidden')) {
            modalEl.classList.add('hidden');
          }
        });
      }
    } finally {
      isInternalDomUpdate = false;
    }

    const maxStrikes = Math.max(1, Number(cfg.maxStrikesBeforeLock || 5));
    if (!exempt && id.hasCode && !stateRef.lockedAccounts[id.code] && getStrikeCount(id.code) >= maxStrikes) {
      setStrikeCount(id.code, 0);
    }

    hardenMediaAttributes();
    updateGlobalWatermarkVisuals();
    updateAdminViolationsBadge();

    try {
      if (window.AndroidSecurityBridge && typeof window.AndroidSecurityBridge.setSecure === 'function') {
        window.AndroidSecurityBridge.setSecure(!exempt);
      }
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.securityShield) {
        window.webkit.messageHandlers.securityShield.postMessage({ secure: !exempt });
      }
    } catch (bridgeErr) {}

    if (exempt) {
      if (instantCurtainTimer) {
        clearTimeout(instantCurtainTimer);
        instantCurtainTimer = null;
      }
      if (blurCheckTimer) {
        clearTimeout(blurCheckTimer);
        blurCheckTimer = null;
      }
      isInternalDomUpdate = true;
      try {
        document.body.classList.remove('ip-screen-blackout', 'ip-instant-curtain', 'ip-update-gate-active', 'ip-app-gate-active', 'ip-guest-gate-active');
      } finally {
        isInternalDomUpdate = false;
      }
      if (blackoutActive) {
        blackoutActive = false;
        currentBlackoutOpts = null;
        restoreProtectedMedia();
      }
    } else if (isCurrentAccountLocked()) {
      activateBlackout({
        code: 'ACCOUNT_LOCKED',
        title: 'تم إيقاف الحساب / الجهاز مؤقتاً بسبب مخالفات حماية المحتوى',
        detail: 'تجاوزت الحد الأقصى لمخالفات الملكية الفكرية. يرجى التواصل مع إدارة منصة MISS/ NERMEEN SAAD.',
        hardStrike: false,
        record: false
      });
    } else if (blackoutActive && currentBlackoutOpts && currentBlackoutOpts.code === 'ACCOUNT_LOCKED') {
      dismissBlackout();
    }
  }

  function init(stateObj) {
    stateRef = stateObj;
    ensureSecurityState(stateRef);

    hasStaticAppGateAtInit = Boolean(document.getElementById('mobile-app-required-gate'));
    hasStaticGuestGateAtInit = Boolean(document.getElementById('guest-fullscreen-gate'));
    hasStaticUpdateGateAtInit = Boolean(document.getElementById('app-update-required-gate'));

    // One-time auto-recovery from stale GUEST DOM_TAMPER locks triggered by mismatched/cached HTML
    try {
      if (localStorage.getItem(LS_V71_RECOVERY_KEY) !== '1') {
        const devLock = getLocalDeviceLock();
        if (devLock && devLock.code === 'GUEST' && String(devLock.reason || '').indexOf('DOM_TAMPER') !== -1) {
          setLocalDeviceLock(null);
          setStrikeCount('GUEST', 0);
        } else if (
          getStrikeCount('GUEST') > 0 &&
          Array.isArray(stateRef.securityViolations) &&
          stateRef.securityViolations.some((v) => v && v.type === 'DOM_TAMPER')
        ) {
          setStrikeCount('GUEST', 0);
        }
        localStorage.setItem(LS_V71_RECOVERY_KEY, '1');
      }
    } catch (e) {}

    if (!initialized) {
      initialized = true;
      ensureShieldDomElements();
      installBrowserGuards();
      startWatchdogs();
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          checkRemoteVersionManifest(false);
        }
      });
      if (manifestPollTimer) clearInterval(manifestPollTimer);
      manifestPollTimer = setInterval(() => {
        checkRemoteVersionManifest(false);
      }, 300000);
    }

    sync(stateRef);
    moveGlobalRoamBadge();
    checkRemoteVersionManifest(true);
  }

  window.PlatformSecurityShield = {
    DEFAULT_SECURITY_CONFIG,
    CURRENT_WEB_VERSION,
    init,
    sync,
    ensureSecurityState,
    isAdminExempt,
    isInsideSecureNativeApp,
    isMobileOrTabletBrowser,
    isBlockedByAppOnlyPolicy,
    isBlockedByOutdatedAppPolicy,
    isBlockedByGuestGate,
    isCurrentAccountLocked,
    getInstalledNativeAppInfo,
    getEffectiveAppUpdatePolicy,
    checkRemoteVersionManifest,
    triggerNativeOrFallbackAppUpdate,
    getCurrentDeviceDescriptor,
    authorizeAndBindStudentDevice,
    checkActiveStudentSessionIntegrity,
    clearLocalSessionRecord,
    resetStudentDeviceBindings,
    setStudentDevicePolicy,
    attachStageWatermark,
    detachStageWatermark,
    toggleProtectedFullscreen,
    activateBlackout,
    dismissBlackout,
    unlockAccount,
    clearViolations,
    getStrikeCount
  };
})();
