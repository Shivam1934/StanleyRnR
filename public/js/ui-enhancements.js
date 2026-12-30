/* ==========================================================================
   Stanley RnR — Shared UI Enhancements
   Respects prefers-reduced-motion across all animations.
   ========================================================================== */
(function () {
  const prefersReducedMotion = () =>
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Toast Notifications ---------- */
  window.showToast = function (message, type = 'success') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const styles = {
      success: { bg: '#0F2544', border: '#E2B13C', icon: '✓' },
      error:   { bg: '#991B1B', border: '#FCA5A5', icon: '!' },
      warning: { bg: '#92400E', border: '#FCD34D', icon: '⚠' },
      info:    { bg: '#1B3B6F', border: '#93C5FD', icon: 'i' },
    };
    const cfg = styles[type] || styles.success;

    const el = document.createElement('div');
    el.className = 'rnr-toast flex items-start gap-2.5 px-4 py-3 rounded-xl text-white text-sm font-medium shadow-lg border-l-4';
    el.style.backgroundColor = cfg.bg;
    el.style.borderLeftColor = cfg.border;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');

    const icon = document.createElement('span');
    icon.className = 'inline-flex items-center justify-center w-5 h-5 rounded-full bg-white/15 text-xs font-bold flex-shrink-0 mt-0.5';
    icon.textContent = cfg.icon;

    const text = document.createElement('span');
    text.className = 'flex-1 leading-snug';
    text.textContent = message;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.className = 'text-white/70 hover:text-white text-xs font-bold ml-2';
    closeBtn.textContent = '×';
    closeBtn.onclick = () => el.remove();

    el.appendChild(icon);
    el.appendChild(text);
    el.appendChild(closeBtn);
    container.appendChild(el);

    setTimeout(() => {
      if (el.parentNode) {
        el.style.opacity = '0';
        el.style.transition = 'opacity 0.2s ease';
        setTimeout(() => el.remove(), 220);
      }
    }, 4200);
  };

  /* ---------- API Fetch Helper ---------- */
  window.apiFetch = async function (url, options = {}) {
    const opts = { ...options };
    opts.headers = opts.headers || {};
    if (!(opts.body instanceof FormData) && !opts.headers['Content-Type']) {
      opts.headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, opts);
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok) {
      const msg = (data && data.error && data.error.message) || `Request failed (${res.status})`;
      throw new Error(msg);
    }
    return data;
  };

  /* ---------- Demo Role Switcher & Logout ---------- */
  window.switchDemoRole = async function (role) {
    if (!role) return;
    try {
      const res = await window.apiFetch('/api/v1/auth/demo-switch', {
        method: 'POST',
        body: JSON.stringify({ role }),
      });
      window.location.href = res.redirect || '/feed';
    } catch (e) {
      window.showToast(e.message, 'error');
    }
  };

  window.logoutUser = async function () {
    try {
      await window.apiFetch('/api/v1/auth/logout', { method: 'POST' });
    } catch {}
    window.location.href = '/login';
  };

  /* ---------- Mobile Sidebar Drawer ---------- */
  window.toggleSidebar = function (force) {
    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    if (!sidebar || !backdrop) return;
    const isOpen = !sidebar.classList.contains('-translate-x-full');
    const shouldOpen = typeof force === 'boolean' ? force : !isOpen;
    sidebar.classList.toggle('-translate-x-full', !shouldOpen);
    backdrop.classList.toggle('hidden', !shouldOpen);
    document.body.classList.toggle('overflow-hidden', shouldOpen && window.innerWidth < 1024);
  };

  /* ---------- Lightweight Confetti Burst ---------- */
  window.launchConfetti = function (durationMs = 1700) {
    if (prefersReducedMotion()) return;

    let canvas = document.getElementById('rnr-confetti-canvas');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.id = 'rnr-confetti-canvas';
      document.body.appendChild(canvas);
    }
    const ctx = canvas.getContext('2d');
    const w = (canvas.width = window.innerWidth);
    const h = (canvas.height = window.innerHeight);

    const colors = ['#E2B13C', '#C8941A', '#0F2544', '#1B3B6F', '#10B981', '#FDE68A', '#FFFFFF'];
    const particles = Array.from({ length: 80 }, () => ({
      x: w * 0.5 + (Math.random() - 0.5) * w * 0.4,
      y: h * 0.25 + (Math.random() - 0.5) * 40,
      vx: (Math.random() - 0.5) * 9,
      vy: Math.random() * -8 - 3,
      size: Math.random() * 6 + 4,
      color: colors[Math.floor(Math.random() * colors.length)],
      rotation: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 0.2,
      shape: Math.random() > 0.4 ? 'rect' : 'circle',
    }));

    const start = performance.now();
    function frame(now) {
      const elapsed = now - start;
      ctx.clearRect(0, 0, w, h);
      const alpha = Math.max(0, 1 - elapsed / durationMs);
      ctx.globalAlpha = alpha;
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.24;
        p.rotation += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.fillStyle = p.color;
        if (p.shape === 'rect') {
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size * 0.55);
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, p.size / 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      if (elapsed < durationMs) {
        requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, w, h);
        canvas.remove();
      }
    }
    requestAnimationFrame(frame);
  };

  /* ---------- Trigger celebration after redirect ---------- */
  window.flagCelebration = function (msg) {
    try {
      sessionStorage.setItem('rnr_celebrate', msg || 'Celebration!');
    } catch {}
  };

  /* ---------- Count-up Stat Animation ---------- */
  function runCountUps() {
    const els = document.querySelectorAll('[data-countup]');
    if (!els.length) return;

    const format = (val, prefix, suffix) =>
      `${prefix}${Math.round(val).toLocaleString('en-IN')}${suffix}`;

    const animate = (el) => {
      const target = Number(el.getAttribute('data-countup')) || 0;
      const prefix = el.getAttribute('data-prefix') || '';
      const suffix = el.getAttribute('data-suffix') || '';

      if (prefersReducedMotion() || target === 0) {
        el.textContent = format(target, prefix, suffix);
        return;
      }

      const duration = 700;
      const start = performance.now();
      function step(now) {
        const progress = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        el.textContent = format(target * eased, prefix, suffix);
        if (progress < 1) requestAnimationFrame(step);
        else el.textContent = format(target, prefix, suffix);
      }
      requestAnimationFrame(step);
    };

    if ('IntersectionObserver' in window) {
      const obs = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              animate(entry.target);
              obs.unobserve(entry.target);
            }
          });
        },
        { threshold: 0.2 }
      );
      els.forEach((el) => obs.observe(el));
    } else {
      els.forEach(animate);
    }
  }

  /* ---------- Lazy Reveal for Department / Progress Bars ---------- */
  function initLazyBars() {
    const bars = document.querySelectorAll('[data-bar-width]');
    if (!bars.length) return;

    const reveal = (el) => {
      const width = el.getAttribute('data-bar-width') || '0%';
      requestAnimationFrame(() => {
        el.style.width = width;
      });
    };

    if ('IntersectionObserver' in window && !prefersReducedMotion()) {
      const obs = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              reveal(entry.target);
              obs.unobserve(entry.target);
            }
          });
        },
        { threshold: 0.15 }
      );
      bars.forEach((el) => {
        el.style.width = '0%';
        obs.observe(el);
      });
    } else {
      bars.forEach(reveal);
    }
  }

  /* ---------- Inline Form Validation Helper ---------- */
  window.setFieldError = function (inputEl, message) {
    if (!inputEl) return;
    inputEl.classList.add('rnr-input-invalid');
    inputEl.setAttribute('aria-invalid', 'true');
    let err = inputEl.parentElement.querySelector('.rnr-field-error');
    if (!err) {
      err = document.createElement('div');
      err.className = 'rnr-field-error';
      inputEl.parentElement.appendChild(err);
    }
    err.textContent = message;
  };

  window.clearFieldError = function (inputEl) {
    if (!inputEl) return;
    inputEl.classList.remove('rnr-input-invalid');
    inputEl.removeAttribute('aria-invalid');
    const err = inputEl.parentElement.querySelector('.rnr-field-error');
    if (err) err.remove();
  };

  /* ---------- Keyboard Escape closes mobile drawer ---------- */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') window.toggleSidebar(false);
  });

  /* ---------- Client-side i18n helper ---------- */
  window.t = function (key, fallback) {
    if (window.__I18N__ && Object.prototype.hasOwnProperty.call(window.__I18N__, key)) {
      return window.__I18N__[key];
    }
    return fallback !== undefined ? fallback : key;
  };

  /* ---------- Language Selector (Unified API + Cookie + Reload Current Page) ---------- */
  window.changeLanguage = async function (langCode) {
    try {
      const langMap = {
        'en-US': 'en-US',
        'en-GB': 'en-GB',
        'hi': 'hi',
        'hi-IN': 'hi',
        'fr': 'fr',
        'fr-FR': 'fr',
        'es': 'es',
        'es-ES': 'es',
        'de': 'de',
        'de-DE': 'de',
      };
      const selectedLang = langMap[langCode] || 'en-US';
      try { localStorage.setItem('rnr_language', selectedLang); } catch {}
      document.cookie = 'stanley_lang=' + encodeURIComponent(selectedLang) + '; path=/; max-age=31536000; SameSite=Lax';
      document.cookie = 'lang=' + encodeURIComponent(selectedLang) + '; path=/; max-age=31536000; SameSite=Lax';
      try {
        await window.apiFetch('/api/v1/preferences/language', {
          method: 'POST',
          body: JSON.stringify({ lang: selectedLang }),
        });
      } catch (apiErr) {
        // Fallback: cookie already set above, reload still applies language
      }
      const url = new URL(window.location.href);
      url.searchParams.delete('lang');
      window.location.href = url.toString();
    } catch (e) {
      console.error('Failed to change language:', e);
      if (typeof window.showToast === 'function') window.showToast(e.message || 'Language switch failed', 'error');
    }
  };

  /* ---------- Boot ---------- */
  document.addEventListener('DOMContentLoaded', () => {
    runCountUps();
    initLazyBars();

    try {
      const msg = sessionStorage.getItem('rnr_celebrate');
      if (msg) {
        sessionStorage.removeItem('rnr_celebrate');
        window.launchConfetti();
        window.showToast(msg, 'success');
      }
    } catch {}
  });
})();
