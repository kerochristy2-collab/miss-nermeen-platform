/**
 * PWA Registration & Mobile Install Helper — منصة MISS/ NERMEEN SAAD
 * Supports Android/Desktop Chrome native install prompt + iOS Safari Add-to-Home-Screen guide.
 */
(function () {
  let deferredInstallPrompt = null;

  function isStandaloneMode() {
    return (
      Boolean(window.AndroidSecurityBridge) ||
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true
    );
  }

  function isIOSDevice() {
    return /iphone|ipad|ipod/i.test(window.navigator.userAgent || '');
  }

  function updateInstallButtonsVisibility() {
    const topBtn = document.getElementById('pwa-install-topbar-btn');
    const banner = document.getElementById('pwa-install-banner');
    const installed = isStandaloneMode();

    if (installed) {
      if (topBtn) topBtn.classList.add('hidden');
      if (banner) banner.classList.add('hidden');
      return;
    }

    // Show install button when native prompt is ready OR on mobile devices (including iOS)
    if (topBtn) {
      topBtn.classList.remove('hidden');
    }

    const dismissed = localStorage.getItem('miss_nermeen_pwa_banner_dismissed');
    if (banner && !dismissed && (deferredInstallPrompt || isIOSDevice())) {
      banner.classList.remove('hidden');
    }
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    updateInstallButtonsVisibility();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    updateInstallButtonsVisibility();
    if (typeof window.showToast === 'function') {
      window.showToast('تم تثبيت تطبيق منصة MISS/ NERMEEN SAAD على جهازك بنجاح!', 'emerald');
    }
  });

  window.triggerPwaInstall = async function () {
    if (isStandaloneMode()) {
      if (typeof window.showToast === 'function') {
        window.showToast('التطبيق مثبّت بالفعل على جهازك!', 'emerald');
      }
      return;
    }

    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      updateInstallButtonsVisibility();
      if (choice && choice.outcome === 'accepted' && typeof window.showToast === 'function') {
        window.showToast('جاري إضافة اختصار المنصة إلى الشاشة الرئيسية...', 'emerald');
      }
      return;
    }

    // Fallback: open clear visual Arabic install guide modal (for iOS Safari / other browsers)
    const modal = document.getElementById('modal-pwa-install-guide');
    if (modal) {
      const iosBox = document.getElementById('pwa-guide-ios');
      const androidBox = document.getElementById('pwa-guide-android');
      if (iosBox && androidBox) {
        if (isIOSDevice()) {
          iosBox.classList.remove('hidden');
          androidBox.classList.add('hidden');
        } else {
          iosBox.classList.remove('hidden');
          androidBox.classList.remove('hidden');
        }
      }
      modal.classList.remove('hidden');
    }
  };

  window.dismissPwaBanner = function () {
    localStorage.setItem('miss_nermeen_pwa_banner_dismissed', '1');
    const banner = document.getElementById('pwa-install-banner');
    if (banner) banner.classList.add('hidden');
  };

  // Register Service Worker & enable seamless OTA auto-reload on updates
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    const hadControllerAtBoot = Boolean(navigator.serviceWorker.controller);
    let swRegRef = null;
    let lastSwUpdateCheckAt = 0;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadControllerAtBoot) return;
      if (window.state && window.state.activeQuiz) return;
      try {
        const lastReload = Number(sessionStorage.getItem('miss_nermeen_sw_ota_reloaded') || 0);
        if (lastReload && (Date.now() - lastReload) < 15000) return;
        sessionStorage.setItem('miss_nermeen_sw_ota_reloaded', String(Date.now()));
      } catch (e) {}
      window.location.reload();
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js')
        .then((reg) => {
          swRegRef = reg;
          lastSwUpdateCheckAt = Date.now();
          try { reg.update(); } catch (e) {}
        })
        .catch((err) => {
          console.warn('Service Worker registration skipped:', err);
        });
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && swRegRef && (Date.now() - lastSwUpdateCheckAt) >= 60000) {
        lastSwUpdateCheckAt = Date.now();
        try { swRegRef.update(); } catch (e) {}
      }
    });
  }

  // Handle PWA shortcut deep links (#curriculum, #pdfs, #videos, #exams)
  function applyHashTabIfAny() {
    const hash = (location.hash || '').replace('#', '').trim();
    if (['curriculum', 'pdfs', 'videos', 'exams', 'alerts', 'parents'].includes(hash)) {
      if (typeof window.switchMainTab === 'function') {
        window.switchMainTab(hash);
      }
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    updateInstallButtonsVisibility();
    setTimeout(applyHashTabIfAny, 150);
  });
  window.addEventListener('hashchange', applyHashTabIfAny);
})();
