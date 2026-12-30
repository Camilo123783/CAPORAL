// ==========================================================================
// LA FONDA DEL CAPORAL - Client Application Controller (v4 Auditada)
// Sesión 24h, UI Optimista Instantánea, Idempotencia Anti-Duplicados y Respaldo
// ==========================================================================

(function() {
  'use strict';

  // Storage Keys
  const TOKEN_KEY = 'caporal_auth_token';
  const EXPIRES_KEY = 'caporal_auth_expires';
  const USER_CACHE_KEY = 'caporal_auth_user';
  const STATE_PROOF_KEY = 'caporal_state_proof';
  const TABLES_CACHE_KEY = 'caporal_tables_cache_v5';
  const RESET_EPOCH_KEY = 'caporal_reset_epoch_v5';

  // Auth & Realtime State
  let authToken = null;
  let sessionExpiresAt = null;
  let stateProof = localStorage.getItem(STATE_PROOF_KEY) || null;
  let clientResetEpoch = Number(localStorage.getItem(RESET_EPOCH_KEY) || 0);
  let realtimeMode = 'socket'; // 'socket' | 'poll'
  let socket = null;
  let pollIntervalId = null;
  let selectedLoginUserId = null;
  let pendingSwitchUser = null;

  // App State
  let tables = [];
  try {
    const cachedTablesRaw = localStorage.getItem(TABLES_CACHE_KEY);
    if (cachedTablesRaw) {
      const parsed = JSON.parse(cachedTablesRaw);
      if (Array.isArray(parsed)) tables = parsed;
    }
  } catch (_) {}
  let menu = { desayuno: [], almuerzo: [] };
  let users = [];
  let currentUser = null;
  let currentPhase = 'almuerzo';
  let outOfStock = [];
  let backupBillsCache = [];
  let backupCount = 0;

  // Navigation & Filter State
  let activeSalon = 'grande';
  let activeTableId = null;
  let activeCategory = 'ALL';
  let searchQuery = '';
  let outOfStockSearchQuery = '';
  let backupSearchQuery = '';

  // Checkout State
  let checkoutPaymentMethod = 'Efectivo';
  let currentReceiptTableId = null;

  // Mutation Queue, Generation Counter & Anti-Bounce Protection
  let mutationChain = Promise.resolve();
  let pendingMutationsCount = 0;
  let clientMutationSeq = 0; // Evita que un poll viejo en vuelo sobrescriba un pedido recién hecho
  const lastAddTapByItem = new Map(); // itemId -> timestamp (evita doble toque accidental < 220ms)

  // DOM Elements: Login
  const loginScreen = document.getElementById('loginScreen');
  const appContainer = document.getElementById('app');
  const appHeader = document.querySelector('.app-header');
  const loginForm = document.getElementById('loginForm');
  const loginUsersList = document.getElementById('loginUsersList');
  const loginPinInput = document.getElementById('loginPinInput');
  const btnToggleLoginPin = document.getElementById('btnToggleLoginPin');
  const loginErrorMsg = document.getElementById('loginErrorMsg');
  const btnLoginSubmit = document.getElementById('btnLoginSubmit');

  // DOM Elements: Header
  const bodyEl = document.body;
  const headerTableTitle = document.getElementById('headerTableTitle');
  const btnHeaderBack = document.getElementById('btnHeaderBack');
  const btnPhaseToggle = document.getElementById('btnPhaseToggle');
  const phaseIcon = document.getElementById('phaseIcon');
  const phaseLabel = document.getElementById('phaseLabel');
  const phaseNextLabel = document.getElementById('phaseNextLabel');
  const headerOwnerBadge = document.getElementById('headerOwnerBadge');

  const btnUserProfile = document.getElementById('btnUserProfile');
  const userAvatar = document.getElementById('userAvatar');
  const userNameHeader = document.getElementById('userNameHeader');
  const btnOpenSales = document.getElementById('btnOpenSales');

  // Salon Tabs
  const tabSalonGrande = document.getElementById('tabSalonGrande');
  const tabSalonPequeno = document.getElementById('tabSalonPequeno');
  const countSalonGrande = document.getElementById('countSalonGrande');
  const countSalonPequeno = document.getElementById('countSalonPequeno');

  // Views
  const viewTables = document.getElementById('viewTables');
  const viewOrderDetail = document.getElementById('viewOrderDetail');
  const tablesGrid = document.getElementById('tablesGrid');

  // Order Detail
  const orderViewTableName = document.getElementById('orderViewTableName');
  const orderViewSalonBadge = document.getElementById('orderViewSalonBadge');
  const orderViewMesero = document.getElementById('orderViewMesero');
  const orderViewOwnerAvatar = document.getElementById('orderViewOwnerAvatar');
  const orderViewOwnerPill = document.getElementById('orderViewOwnerPill');
  const orderViewHelperNote = document.getElementById('orderViewHelperNote');
  const orderViewTotal = document.getElementById('orderViewTotal');
  const orderItemsCount = document.getElementById('orderItemsCount');
  const orderItemsList = document.getElementById('orderItemsList');
  const btnCheckoutTable = document.getElementById('btnCheckoutTable');

  // Menu Catalog
  const catalogPhaseBadge = document.getElementById('catalogPhaseBadge');
  const menuSearchInput = document.getElementById('menuSearchInput');
  const btnClearMenuSearch = document.getElementById('btnClearMenuSearch');
  const menuCategoriesScroll = document.getElementById('menuCategoriesScroll');
  const menuItemsGrid = document.getElementById('menuItemsGrid');

  // Out of Stock
  const btnOpenOutOfStockPanel = document.getElementById('btnOpenOutOfStockPanel');
  const badgeOutOfStockCount = document.getElementById('badgeOutOfStockCount');
  const outOfStockModal = document.getElementById('outOfStockModal');
  const btnCloseOutOfStockModal = document.getElementById('btnCloseOutOfStockModal');
  const outOfStockSearchInput = document.getElementById('outOfStockSearchInput');
  const outOfStockListContainer = document.getElementById('outOfStockListContainer');

  // Modals
  const checkoutModal = document.getElementById('checkoutModal');
  const userProfileModal = document.getElementById('userProfileModal');
  const salesModal = document.getElementById('salesModal');
  const backupPanelModal = document.getElementById('backupPanelModal');
  const resetAllConfirmModal = document.getElementById('resetAllConfirmModal');
  const appConfirmModal = document.getElementById('appConfirmModal');
  const appConfirmTitle = document.getElementById('appConfirmTitle');
  const appConfirmMessage = document.getElementById('appConfirmMessage');
  const appConfirmSummary = document.getElementById('appConfirmSummary');
  const btnAppConfirmAccept = document.getElementById('btnAppConfirmAccept');
  const btnAppConfirmCancel = document.getElementById('btnAppConfirmCancel');
  const btnCloseAppConfirmX = document.getElementById('btnCloseAppConfirmX');

  // User Switch & Session Elements
  const sessionExpiryText = document.getElementById('sessionExpiryText');
  const switchUserPinBox = document.getElementById('switchUserPinBox');
  const switchTargetUserName = document.getElementById('switchTargetUserName');
  const switchUserPinInput = document.getElementById('switchUserPinInput');
  const btnConfirmSwitchUser = document.getElementById('btnConfirmSwitchUser');
  const switchUserError = document.getElementById('switchUserError');
  const btnLogoutUser = document.getElementById('btnLogoutUser');

  // Backup Panel (Admin Camilo Only)
  const btnOpenBackupPanel = document.getElementById('btnOpenBackupPanel');
  const badgeBackupCount = document.getElementById('badgeBackupCount');
  const salesBackupShortcutWrap = document.getElementById('salesBackupShortcutWrap');
  const btnOpenBackupFromSales = document.getElementById('btnOpenBackupFromSales');
  const btnCloseBackupModal = document.getElementById('btnCloseBackupModal');
  const backupStatTotal = document.getElementById('backupStatTotal');
  const backupStatCount = document.getElementById('backupStatCount');
  const backupMetaSummary = document.getElementById('backupMetaSummary');
  const backupSearchInput = document.getElementById('backupSearchInput');
  const backupBillsList = document.getElementById('backupBillsList');
  const btnShareBackupWA = document.getElementById('btnShareBackupWA');
  const btnOpenResetBackupBox = document.getElementById('btnOpenResetBackupBox');
  const backupResetConfirmBox = document.getElementById('backupResetConfirmBox');
  const backupResetPinInput = document.getElementById('backupResetPinInput');
  const btnConfirmResetBackup = document.getElementById('btnConfirmResetBackup');
  const btnCancelResetBackup = document.getElementById('btnCancelResetBackup');
  const backupResetError = document.getElementById('backupResetError');

  // Checkout Receipt Elements
  const receiptTableNum = document.getElementById('receiptTableNum');
  const receiptSalon = document.getElementById('receiptSalon');
  const receiptWaiter = document.getElementById('receiptWaiter');
  const receiptItemsTbody = document.getElementById('receiptItemsTbody');
  const receiptGrandTotal = document.getElementById('receiptGrandTotal');
  const inputReceivedCash = document.getElementById('inputReceivedCash');
  const displayCashChange = document.getElementById('displayCashChange');
  const cashCalcRow = document.getElementById('cashCalcRow');
  const btnShareReceiptWA = document.getElementById('btnShareReceiptWA');
  const btnConfirmPayAndFree = document.getElementById('btnConfirmPayAndFree');
  const btnCloseReceipt = document.getElementById('btnCloseReceipt');

  // ==========================================================================
  // Sticky Header Offset Calculation (Responsive)
  // ==========================================================================

  function updateHeaderOffsetVar() {
    if (appHeader && appHeader.offsetHeight > 0) {
      document.documentElement.style.setProperty('--header-offset', appHeader.offsetHeight + 'px');
    }
  }
  window.addEventListener('resize', updateHeaderOffsetVar);

  // ==========================================================================
  // Audio, Haptic & Format Utilities
  // ==========================================================================

  let audioCtx = null;
  function playBeep(freq = 580) {
    try {
      if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.07, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.045);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.045);
    } catch (e) {}
  }

  function playBuzz() {
    try {
      if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(140, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.11, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.16);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.16);
    } catch (e) {}
  }

  function vibrate(ms = 25) {
    try {
      if (navigator.vibrate) navigator.vibrate(ms);
    } catch (_) {}
  }

  function formatCOP(num) {
    return '$' + Number(num || 0).toLocaleString('es-CO');
  }

  function generateOpId() {
    return 'op-' + Date.now() + '-' + Math.random().toString(36).slice(2, 9);
  }

  function saveStateProof(token) {
    if (token && typeof token === 'string') {
      stateProof = token;
      try { localStorage.setItem(STATE_PROOF_KEY, token); } catch (_) {}
    }
  }

  function persistLocalTablesCache() {
    try {
      localStorage.setItem(RESET_EPOCH_KEY, String(clientResetEpoch || 0));
      localStorage.setItem(TABLES_CACHE_KEY, JSON.stringify(tables));
    } catch (_) {}
  }

  let activeToasts = [];
  function showToast(message) {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    // Limitar máximo 3 toasts visibles para no saturar pantallas móviles
    while (activeToasts.length >= 3) {
      const oldest = activeToasts.shift();
      if (oldest && oldest.parentNode) oldest.remove();
    }

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = message;
    container.appendChild(toast);
    activeToasts.push(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      toast.style.transition = 'all 0.25s ease';
      setTimeout(() => {
        activeToasts = activeToasts.filter(t => t !== toast);
        if (toast.parentNode) toast.remove();
      }, 260);
    }, 2200);
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function getUserColor(nameOrId) {
    if (!nameOrId) return '#f59e0b';
    const found = users.find(u => u.id === nameOrId || u.name === nameOrId);
    return (found && found.color) ? found.color : '#f59e0b';
  }

  function isCamiloUser() {
    if (!currentUser) return false;
    return Boolean(
      currentUser.isAdmin ||
      currentUser.role === 'admin' ||
      currentUser.id === 'u1' ||
      (currentUser.name && currentUser.name.trim().toLowerCase().includes('camilo'))
    );
  }

  function enqueueMutation(taskFn) {
    pendingMutationsCount += 1;
    const run = async () => {
      try {
        await taskFn();
      } finally {
        pendingMutationsCount = Math.max(0, pendingMutationsCount - 1);
      }
    };
    const next = mutationChain.then(run, run);
    mutationChain = next.catch(() => {});
    return next;
  }

  // ==========================================================================
  // Authenticated HTTP Helper con Timeout y Reintento Idempotente
  // ==========================================================================

  async function authFetch(url, options = {}, timeoutMs = 9000) {
    const headers = Object.assign({}, options.headers || {});
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...options,
        headers,
        cache: 'no-store',
        signal: controller.signal
      });

      if (response.status === 401) {
        let body = null;
        try { body = await response.clone().json(); } catch (_) {}
        if (body && body.code === 'AUTH_REQUIRED') {
          handleSessionExpired('Tu sesión de 1 día expiró. Inicia sesión nuevamente.');
        }
      }

      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  // Ejecuta una petición POST mutadora con 1 reintento automático seguro usando el mismo opId
  async function authMutateWithRetry(url, payloadObj) {
    const bodyStr = JSON.stringify({
      ...payloadObj,
      stateProof: stateProof || undefined
    });

    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await authFetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: bodyStr
        }, 9000);
        const data = await res.json().catch(() => ({}));
        if (data && data.stateToken) {
          saveStateProof(data.stateToken);
        }
        // Si fue error 502/503/504 temporal en primer intento, reintentar una vez
        if (!res.ok && res.status >= 502 && attempt === 0) {
          await new Promise(r => setTimeout(r, 450));
          continue;
        }
        return { ok: res.ok, status: res.status, data };
      } catch (err) {
        lastErr = err;
        if (attempt === 0) {
          await new Promise(r => setTimeout(r, 450));
        }
      }
    }
    throw lastErr || new Error('Network error');
  }

  function readCookie(name) {
    const cookies = document.cookie ? document.cookie.split(';') : [];
    for (const c of cookies) {
      const idx = c.indexOf('=');
      if (idx === -1) continue;
      if (c.slice(0, idx).trim() === name) {
        return decodeURIComponent(c.slice(idx + 1).trim());
      }
    }
    return null;
  }

  function saveAuthSession(token, expiresAt, user) {
    authToken = token;
    sessionExpiresAt = expiresAt;
    currentUser = user;
    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(EXPIRES_KEY, String(expiresAt));
      localStorage.setItem(USER_CACHE_KEY, JSON.stringify(user));
      localStorage.setItem('caporal_user_id', user.id);
    } catch (_) {}
    const remainingSec = Math.max(60, Math.floor((expiresAt - Date.now()) / 1000));
    document.cookie = `caporal_session=${encodeURIComponent(token)}; Max-Age=${remainingSec}; Path=/; SameSite=Lax`;
  }

  function clearAuthSession() {
    authToken = null;
    sessionExpiresAt = null;
    currentUser = null;
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(EXPIRES_KEY);
      localStorage.removeItem(USER_CACHE_KEY);
    } catch (_) {}
    document.cookie = 'caporal_session=; Max-Age=0; Path=/; SameSite=Lax';
    stopRealtimeSync();
  }

  function closeAllModals() {
    [checkoutModal, userProfileModal, salesModal, outOfStockModal, backupPanelModal, resetAllConfirmModal, appConfirmModal]
      .forEach(m => { if (m) m.classList.remove('open'); });
    if (pendingConfirmResolver) {
      const resolve = pendingConfirmResolver;
      pendingConfirmResolver = null;
      resolve(false);
    }
  }

  // Modal de Confirmación Nativo del Programa (sin window.confirm del navegador)
  let pendingConfirmResolver = null;

  function showAppConfirm({ title, messageHtml, summaryHtml = '', confirmText = 'Confirmar', cancelText = 'Cancelar' }) {
    return new Promise((resolve) => {
      if (!appConfirmModal) {
        resolve(true);
        return;
      }
      if (pendingConfirmResolver) {
        pendingConfirmResolver(false);
      }
      pendingConfirmResolver = resolve;

      appConfirmTitle.textContent = title || '¿Confirmar acción?';
      appConfirmMessage.innerHTML = messageHtml || '';
      if (summaryHtml) {
        appConfirmSummary.innerHTML = summaryHtml;
        appConfirmSummary.style.display = 'flex';
      } else {
        appConfirmSummary.style.display = 'none';
      }
      btnAppConfirmAccept.textContent = confirmText;
      btnAppConfirmCancel.textContent = cancelText;

      vibrate(22);
      appConfirmModal.classList.add('open');
    });
  }

  function resolveAppConfirm(accepted) {
    if (appConfirmModal) {
      appConfirmModal.classList.remove('open');
    }
    if (pendingConfirmResolver) {
      const resolve = pendingConfirmResolver;
      pendingConfirmResolver = null;
      resolve(Boolean(accepted));
    }
  }

  if (btnAppConfirmAccept) {
    btnAppConfirmAccept.addEventListener('click', () => {
      vibrate(25);
      resolveAppConfirm(true);
    });
  }
  if (btnAppConfirmCancel) {
    btnAppConfirmCancel.addEventListener('click', () => {
      vibrate(15);
      resolveAppConfirm(false);
    });
  }
  if (btnCloseAppConfirmX) {
    btnCloseAppConfirmX.addEventListener('click', () => {
      vibrate(15);
      resolveAppConfirm(false);
    });
  }
  if (appConfirmModal) {
    appConfirmModal.addEventListener('click', (e) => {
      if (e.target === appConfirmModal) {
        resolveAppConfirm(false);
      }
    });
  }

  // Cerrar modales al tocar el fondo oscuro o presionar Escape
  [checkoutModal, userProfileModal, salesModal, outOfStockModal, backupPanelModal, resetAllConfirmModal]
    .forEach(modal => {
      if (!modal) return;
      modal.addEventListener('click', (e) => {
        if (e.target === modal) {
          modal.classList.remove('open');
        }
      });
    });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllModals();
    }
  });

  function showLoginScreen(errorText = '') {
    closeAllModals();
    appContainer.style.display = 'none';
    loginScreen.style.display = 'flex';
    loginPinInput.value = '';
    if (errorText) {
      loginErrorMsg.textContent = errorText;
      loginErrorMsg.style.display = 'block';
    } else {
      loginErrorMsg.style.display = 'none';
    }
    loadLoginUsers();
  }

  function handleSessionExpired(message) {
    clearAuthSession();
    showLoginScreen(message || 'Tu sesión de 24 horas venció. Vuelve a iniciar sesión.');
  }

  async function loadLoginUsers() {
    try {
      const res = await fetch('/api/auth/users', { cache: 'no-store' });
      const data = await res.json();
      if (data.realtimeMode) realtimeMode = data.realtimeMode;
      users = data.users || [];
      if (!selectedLoginUserId && users.length > 0) {
        const lastSavedId = localStorage.getItem('caporal_user_id');
        const exists = users.find(u => u.id === lastSavedId);
        selectedLoginUserId = exists ? exists.id : users[0].id;
      }
      renderLoginUsersList();
    } catch (err) {
      loginUsersList.innerHTML = '<div class="text-center text-rose text-sm p-3">No se pudo conectar con el servidor. Toca para reintentar.</div>';
      loginUsersList.onclick = () => {
        loginUsersList.onclick = null;
        loadLoginUsers();
      };
    }
  }

  function renderLoginUsersList() {
    if (!users.length) {
      loginUsersList.innerHTML = '<div class="text-center text-muted text-sm p-3">Sin usuarios disponibles</div>';
      return;
    }
    loginUsersList.innerHTML = users.map(u => {
      const isSelected = u.id === selectedLoginUserId;
      const initial = (u.name || 'U').charAt(0).toUpperCase();
      return `
        <button type="button" class="login-user-option ${isSelected ? 'selected' : ''}" data-id="${u.id}">
          <span class="login-user-left">
            <span class="login-user-avatar" style="background-color: ${u.color || '#f59e0b'};">${initial}</span>
            <span class="login-user-name">${escapeHtml(u.name)}</span>
          </span>
          <span class="login-user-check">${isSelected ? '✓ Seleccionado' : ''}</span>
        </button>
      `;
    }).join('');

    loginUsersList.querySelectorAll('.login-user-option').forEach(btn => {
      btn.addEventListener('click', () => {
        vibrate(15);
        selectedLoginUserId = btn.getAttribute('data-id');
        loginErrorMsg.style.display = 'none';
        renderLoginUsersList();
        loginPinInput.focus();
      });
    });
  }

  btnToggleLoginPin.addEventListener('click', () => {
    const isPass = loginPinInput.type === 'password';
    loginPinInput.type = isPass ? 'text' : 'password';
    btnToggleLoginPin.textContent = isPass ? '🙈' : '👁️';
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    loginErrorMsg.style.display = 'none';

    if (!selectedLoginUserId) {
      loginErrorMsg.textContent = 'Por favor selecciona tu usuario.';
      loginErrorMsg.style.display = 'block';
      return;
    }
    const pin = loginPinInput.value.trim();
    if (!pin) {
      loginErrorMsg.textContent = 'Ingresa tu clave de acceso.';
      loginErrorMsg.style.display = 'block';
      return;
    }

    btnLoginSubmit.disabled = true;
    btnLoginSubmit.textContent = 'Verificando...';

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: selectedLoginUserId, pin }),
        cache: 'no-store'
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        playBuzz();
        vibrate(60);
        loginErrorMsg.textContent = data.error || 'Clave incorrecta.';
        loginErrorMsg.style.display = 'block';
        loginPinInput.value = '';
        loginPinInput.focus();
        return;
      }

      if (data.realtimeMode) realtimeMode = data.realtimeMode;
      playBeep(720);
      vibrate(30);
      saveAuthSession(data.token, data.expiresAt, data.user);
      await enterAuthenticatedApp();
    } catch (err) {
      loginErrorMsg.textContent = 'Error de conexión con el servidor.';
      loginErrorMsg.style.display = 'block';
    } finally {
      btnLoginSubmit.disabled = false;
      btnLoginSubmit.textContent = '🔐 Ingresar al Sistema';
    }
  });

  async function enterAuthenticatedApp() {
    loginScreen.style.display = 'none';
    appContainer.style.display = 'flex';
    updateHeaderOffsetVar();
    setupCurrentUserUI();
    await syncStateFromServer(true);
    startRealtimeSync();
  }

  async function bootstrapAuth() {
    const savedToken = localStorage.getItem(TOKEN_KEY) || readCookie('caporal_session');
    const savedExpires = Number(localStorage.getItem(EXPIRES_KEY) || 0);
    let cachedUser = null;
    try {
      const rawUser = localStorage.getItem(USER_CACHE_KEY);
      if (rawUser) cachedUser = JSON.parse(rawUser);
    } catch (_) {}

    const hasUnexpiredLocal = Boolean(savedToken && (!savedExpires || savedExpires > Date.now()));

    if (hasUnexpiredLocal) {
      authToken = savedToken;
      sessionExpiresAt = savedExpires || (Date.now() + 24 * 60 * 60 * 1000);

      try {
        const res = await fetch('/api/auth/me', {
          headers: { 'Authorization': `Bearer ${savedToken}` },
          cache: 'no-store'
        });

        if (res.ok) {
          const data = await res.json();
          if (data.realtimeMode) realtimeMode = data.realtimeMode;
          if (data.authenticated && data.user) {
            saveAuthSession(savedToken, data.expiresAt, data.user);
            await enterAuthenticatedApp();
            return;
          }
        } else if (res.status === 401) {
          clearAuthSession();
          showLoginScreen();
          return;
        } else if (cachedUser) {
          currentUser = cachedUser;
          await enterAuthenticatedApp();
          return;
        }
      } catch (err) {
        if (cachedUser) {
          currentUser = cachedUser;
          await enterAuthenticatedApp();
          return;
        }
      }
    }

    clearAuthSession();
    showLoginScreen();
  }

  setInterval(() => {
    if (authToken && sessionExpiresAt && Date.now() >= sessionExpiresAt) {
      handleSessionExpired('Tu sesión de 1 día ha finalizado. Inicia sesión nuevamente.');
    }
  }, 60 * 1000);

  // ==========================================================================
  // Sincronización en Tiempo Real (Socket.IO + Polling Ligero para Serverless)
  // ==========================================================================

  function stopRealtimeSync() {
    if (socket) {
      try { socket.disconnect(); } catch (_) {}
      socket = null;
    }
    if (pollIntervalId) {
      clearInterval(pollIntervalId);
      pollIntervalId = null;
    }
  }

  function startPollingFallback(intervalMs = 4000) {
    if (pollIntervalId) clearInterval(pollIntervalId);
    pollIntervalId = setInterval(() => {
      if (document.visibilityState === 'visible' && authToken && pendingMutationsCount === 0) {
        syncStateFromServer(false);
      }
    }, intervalMs);
  }

  function startRealtimeSync() {
    stopRealtimeSync();

    // En plataformas serverless (ej. Vercel), usar polling limpio para no saturar conexiones con /socket.io/
    if (realtimeMode === 'poll' || typeof io === 'undefined') {
      startPollingFallback(3800);
      return;
    }

    socket = io({
      auth: (cb) => cb({ token: authToken, stateProof: stateProof || undefined }),
      reconnection: true,
      reconnectionAttempts: 4,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 5000
    });

    // Respaldo de sincronización periódica suave
    startPollingFallback(12000);

    socket.on('connect', () => {
      if (pendingMutationsCount === 0) {
        syncStateFromServer(false);
      }
    });

    socket.on('reconnect_failed', () => {
      // Si el servidor no soporta WebSockets persistentes, pasar a polling ligero sin bloquear la red
      try { socket.disconnect(); } catch (_) {}
      socket = null;
      startPollingFallback(4000);
    });

    socket.on('connect_error', async (err) => {
      if (err && err.message === 'AUTH_REQUIRED' && authToken) {
        try {
          const res = await fetch('/api/auth/me', {
            headers: { 'Authorization': `Bearer ${authToken}` },
            cache: 'no-store'
          });
          if (res.status === 401) {
            handleSessionExpired('Tu sesión de 1 día expiró. Por favor vuelve a ingresar.');
          }
        } catch (_) {}
      }
    });

    socket.on('auth-expired', (data) => {
      handleSessionExpired((data && data.message) || 'Tu sesión expiró.');
    });

    socket.on('init-state', (data) => {
      if (pendingMutationsCount === 0) {
        applyFullState(data);
      }
    });

    socket.on('phase-changed', (data) => {
      currentPhase = data.currentPhase;
      applyPhaseTheme(currentPhase);
      renderMenuCatalog();
      showToast(`🍽️ Menú cambiado a: ${currentPhase.toUpperCase()}`);
    });

    socket.on('table-updated', (updatedTable) => {
      if (pendingMutationsCount === 0) {
        applyUpdatedTable(updatedTable);
      }
    });

    socket.on('out-of-stock-changed', (data) => {
      outOfStock = data.outOfStock || [];
      updateOutOfStockCountBadge();
      renderMenuCatalog();
      if (outOfStockModal.classList.contains('open')) {
        renderOutOfStockModalList();
      }
      const statusText = data.isOut ? 'se ACABÓ 🚫' : 'está DISPONIBLE ✅';
      const extraMsg = (data.linkedAffected && data.linkedAffected.length > 0)
        ? ' (y sus porciones/variedades vinculadas)'
        : '';
      showToast(`📢 ${escapeHtml(data.itemName)}${extraMsg} ${statusText}`);
    });

    socket.on('bill-closed', (data) => {
      if (data && data.table && pendingMutationsCount === 0) {
        applyUpdatedTable(data.table);
      }
      if (data && data.sale) {
        showToast(`🧾 Cuenta cerrada en ${escapeHtml(data.sale.tableName)}: ${formatCOP(data.sale.total)}`);
        playBeep(700);
      }
    });

    socket.on('backup-updated', (data) => {
      if (!isCamiloUser()) return;
      if (typeof data.backupCount === 'number') {
        backupCount = data.backupCount;
        updateBackupBadge();
      }
      if (backupPanelModal && backupPanelModal.classList.contains('open')) {
        loadBackupPanelData();
      }
    });

    socket.on('all-tables-reset', (data) => {
      clientMutationSeq += 1;
      if (data && data.resetEpoch) {
        clientResetEpoch = Number(data.resetEpoch) || Date.now();
      } else {
        clientResetEpoch = Date.now();
      }
      if (data.tables) {
        tables = data.tables;
        persistLocalTablesCache();
        renderTablesView();
        if (activeTableId) {
          exitActiveTableToGrid();
        }
        if (salesModal && salesModal.classList.contains('open')) {
          openSalesModal();
        }
      }
      if (Array.isArray(data.outOfStock)) {
        outOfStock = data.outOfStock;
        updateOutOfStockCountBadge();
        renderMenuCatalog();
        if (outOfStockModal && outOfStockModal.classList.contains('open')) {
          renderOutOfStockModalList();
        }
      }
      showToast(`🔄 Mesas, caja visible y agotados restablecidos por ${escapeHtml(data.resetBy || 'Camilo')}`);
      playBeep(650);
    });
  }

  let isSyncingState = false;
  let isPushingBehindProof = false;

  async function pushStateProofToServer() {
    if (!authToken || !stateProof || isPushingBehindProof) return;
    isPushingBehindProof = true;
    try {
      const seqStart = clientMutationSeq;
      const res = await authFetch('/api/state/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stateProof })
      });
      if (res.ok) {
        const data = await res.json();
        if (pendingMutationsCount === 0 && clientMutationSeq === seqStart) {
          applyFullState(data);
        }
      }
    } catch (_) {
    } finally {
      isPushingBehindProof = false;
    }
  }

  async function syncStateFromServer(forceReconcile = false) {
    if (!authToken || isSyncingState) return;
    if (!forceReconcile && pendingMutationsCount > 0) return;

    const seqBeforeFetch = clientMutationSeq;
    isSyncingState = true;
    try {
      let res;
      if (stateProof) {
        res = await authFetch('/api/state/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stateProof })
        });
      } else {
        res = await authFetch('/api/state');
      }
      if (!res.ok) return;
      const data = await res.json();
      // CRÍTICO: Si el mesero agregó/modificó algo mientras esta petición estaba viajando, descartar esta respuesta vieja
      if (pendingMutationsCount > 0 || (!forceReconcile && clientMutationSeq !== seqBeforeFetch)) {
        return;
      }
      applyFullState(data);
    } catch (err) {
      // Silencioso en background para no interrumpir al mesero
    } finally {
      isSyncingState = false;
    }
  }

  function applyFullState(data) {
    if (!data) return;
    if (data.realtimeMode) realtimeMode = data.realtimeMode;

    const prevPhase = currentPhase;
    const menuWasEmpty = !menu.almuerzo.length && !menu.desayuno.length;

    const incomingEpoch = Number(data.resetEpoch) || 0;
    let serverIsBehind = false;

    if (incomingEpoch > clientResetEpoch) {
      // Hubo un reinicio general legítimo ejecutado por Camilo
      clientResetEpoch = incomingEpoch;
      if (Array.isArray(data.tables)) {
        tables = data.tables;
      }
    } else if (Array.isArray(data.tables)) {
      if (incomingEpoch < clientResetEpoch && clientResetEpoch > 0) {
        serverIsBehind = true;
      }
      // Fusión monotónica por revisión: NUNCA degradar una mesa ocupada con una versión vieja o en cero de un contenedor frío
      const localMap = new Map(tables.map(t => [t.id, t]));
      tables = data.tables.map(incT => {
        const locT = localMap.get(incT.id);
        if (!locT) return incT;

        const locRev = Number(locT.revision) || 0;
        const incRev = Number(incT.revision) || 0;
        const locHasItems = locT.status === 'busy' && Array.isArray(locT.order) && locT.order.length > 0;
        const incHasItems = incT.status === 'busy' && Array.isArray(incT.order) && incT.order.length > 0;

        if (locRev > incRev) {
          serverIsBehind = true;
          return locT;
        }
        if (locHasItems && !incHasItems && incRev === 0) {
          serverIsBehind = true;
          return locT;
        }
        return incT;
      });
    }

    if (!serverIsBehind && data.stateToken) {
      saveStateProof(data.stateToken);
    } else if (serverIsBehind && stateProof) {
      setTimeout(() => pushStateProofToServer(), 150);
    }

    persistLocalTablesCache();

    if (data.menu) menu = data.menu;
    if (Array.isArray(data.users)) users = data.users;
    if (data.currentUser) currentUser = data.currentUser;
    if (data.sessionExpiresAt) sessionExpiresAt = data.sessionExpiresAt;
    if (data.currentPhase) currentPhase = data.currentPhase;
    if (Array.isArray(data.outOfStock)) outOfStock = data.outOfStock;
    if (typeof data.backupCount === 'number') backupCount = data.backupCount;

    setupCurrentUserUI();
    if (prevPhase !== currentPhase || menuWasEmpty) {
      applyPhaseTheme(currentPhase, prevPhase !== currentPhase);
    }
    updateOutOfStockCountBadge();
    updateBackupBadge();
    renderTablesView();
    if (activeTableId) {
      renderActiveTableOrder();
      renderMenuCatalog();
    }
  }

  function applyUpdatedTable(updatedTable) {
    if (!updatedTable) return;
    const idx = tables.findIndex(t => t.id === updatedTable.id);
    if (idx !== -1) {
      const locRev = Number(tables[idx].revision) || 0;
      const incRev = Number(updatedTable.revision) || 0;
      if (incRev < locRev) {
        return;
      }
      tables[idx] = updatedTable;
    } else {
      tables.push(updatedTable);
    }
    persistLocalTablesCache();
    renderTablesView();
    if (activeTableId === updatedTable.id) {
      renderActiveTableOrder();
      updateCatalogQuantitiesInPlace();
    }
    if (checkoutModal.classList.contains('open') && currentReceiptTableId === updatedTable.id) {
      updateReceiptCalculations();
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && authToken) {
      if (sessionExpiresAt && Date.now() >= sessionExpiresAt) {
        handleSessionExpired('Tu sesión de 24 horas venció. Inicia sesión nuevamente.');
        return;
      }
      syncStateFromServer(false);
    }
  });

  window.addEventListener('online', () => {
    if (authToken) {
      showToast('🌐 Conexión restablecida. Sincronizando pedidos...');
      syncStateFromServer(true);
    }
  });

  // ==========================================================================
  // Perfil de Usuario, Permisos de Admin Camilo & Cambio de Usuario con Clave
  // ==========================================================================

  function updateAdminControls() {
    const showAdmin = isCamiloUser();
    const btnReset = document.getElementById('btnResetAllTables');
    const containerFooter = document.getElementById('camiloResetContainer');

    if (btnReset) btnReset.style.display = showAdmin ? 'inline-flex' : 'none';
    if (containerFooter) containerFooter.style.display = showAdmin ? 'flex' : 'none';
    if (btnOpenBackupPanel) btnOpenBackupPanel.style.display = showAdmin ? 'inline-flex' : 'none';
    if (salesBackupShortcutWrap) salesBackupShortcutWrap.style.display = showAdmin ? 'block' : 'none';

    if (!showAdmin && backupPanelModal) {
      backupPanelModal.classList.remove('open');
    }
  }

  function updateBackupBadge() {
    if (badgeBackupCount) {
      badgeBackupCount.textContent = backupCount;
    }
  }

  function setupCurrentUserUI() {
    if (!currentUser) return;
    if (userAvatar) {
      const initial = (currentUser.name || 'U').charAt(0).toUpperCase();
      userAvatar.textContent = initial;
      userAvatar.style.backgroundColor = currentUser.color || '#f59e0b';
    }
    if (userNameHeader) {
      const fullName = currentUser.name || '';
      const parenIdx = fullName.indexOf(' (');
      if (parenIdx !== -1) {
        const first = escapeHtml(fullName.slice(0, parenIdx));
        const extra = escapeHtml(fullName.slice(parenIdx));
        userNameHeader.innerHTML = `<span class="user-first-name">${first}</span><span class="user-extra-name">${extra}</span>`;
      } else {
        userNameHeader.textContent = fullName;
      }
    }
    updateAdminControls();
    updateHeaderOffsetVar();
  }

  function formatRemainingSession() {
    if (!sessionExpiresAt) return 'Sesión activa (24h)';
    const diffMs = Math.max(0, sessionExpiresAt - Date.now());
    const hrs = Math.floor(diffMs / (60 * 60 * 1000));
    const mins = Math.floor((diffMs % (60 * 60 * 1000)) / (60 * 1000));
    return `Sesión activa · vence en ${hrs}h ${mins}m`;
  }

  function renderUsersModalList() {
    const list = document.getElementById('usersSelectionList');
    if (sessionExpiryText) {
      sessionExpiryText.textContent = formatRemainingSession();
    }
    pendingSwitchUser = null;
    switchUserPinBox.style.display = 'none';
    switchUserPinInput.value = '';
    switchUserError.style.display = 'none';

    list.innerHTML = users.map(u => {
      const initial = (u.name || 'U').charAt(0).toUpperCase();
      const color = u.color || '#f59e0b';
      const isActive = currentUser && currentUser.id === u.id;
      return `
        <div class="user-choice-card ${isActive ? 'active' : ''}" data-id="${u.id}">
          <div class="user-choice-left">
            <span class="user-avatar-badge" style="background-color: ${color}; color: #0b0f19; font-weight: 800; display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 50%; font-size: 0.95rem; flex-shrink: 0;">
              ${initial}
            </span>
            <div class="min-w-0">
              <div class="user-choice-name">${escapeHtml(u.name)}</div>
            </div>
          </div>
          ${isActive ? '<span class="text-gold font-bold">✓ En uso</span>' : '<span class="text-xs text-muted">Cambiar 🔑</span>'}
        </div>
      `;
    }).join('');

    list.querySelectorAll('.user-choice-card').forEach(card => {
      card.addEventListener('click', () => {
        vibrate(20);
        const id = card.getAttribute('data-id');
        if (currentUser && currentUser.id === id) return;
        const selected = users.find(u => u.id === id);
        if (!selected) return;

        pendingSwitchUser = selected;
        switchTargetUserName.textContent = selected.name;
        switchUserPinInput.value = '';
        switchUserError.style.display = 'none';
        switchUserPinBox.style.display = 'block';
        switchUserPinInput.focus();
      });
    });
  }

  async function executeSwitchUser() {
    if (!pendingSwitchUser) return;
    const pin = switchUserPinInput.value.trim();
    if (!pin) {
      switchUserError.textContent = 'Ingresa la clave para cambiar de usuario.';
      switchUserError.style.display = 'block';
      return;
    }

    btnConfirmSwitchUser.disabled = true;
    btnConfirmSwitchUser.textContent = '...';
    switchUserError.style.display = 'none';

    try {
      const oldToken = authToken;
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: pendingSwitchUser.id, pin }),
        cache: 'no-store'
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        playBuzz();
        vibrate(60);
        switchUserError.textContent = data.error || 'Clave incorrecta.';
        switchUserError.style.display = 'block';
        switchUserPinInput.value = '';
        switchUserPinInput.focus();
        return;
      }

      if (oldToken) {
        fetch('/api/auth/logout', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${oldToken}` }
        }).catch(() => {});
      }

      if (data.realtimeMode) realtimeMode = data.realtimeMode;
      saveAuthSession(data.token, data.expiresAt, data.user);
      userProfileModal.classList.remove('open');
      setupCurrentUserUI();
      await syncStateFromServer(true);
      startRealtimeSync();
      if (activeTableId) {
        renderActiveTableOrder();
      }
      playBeep(700);
      showToast(`👤 Sesión cambiada a: ${escapeHtml(currentUser.name)}`);
    } catch (err) {
      switchUserError.textContent = 'Error de conexión.';
      switchUserError.style.display = 'block';
    } finally {
      btnConfirmSwitchUser.disabled = false;
      btnConfirmSwitchUser.textContent = 'Entrar';
    }
  }

  btnConfirmSwitchUser.addEventListener('click', executeSwitchUser);
  switchUserPinInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      executeSwitchUser();
    }
  });

  btnLogoutUser.addEventListener('click', async () => {
    vibrate(25);
    const tokenToClose = authToken;
    clearAuthSession();
    if (tokenToClose) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${tokenToClose}` }
      }).catch(() => {});
    }
    showLoginScreen();
  });

  btnUserProfile.addEventListener('click', () => {
    renderUsersModalList();
    userProfileModal.classList.add('open');
  });

  document.getElementById('btnCloseUserModal').addEventListener('click', () => {
    userProfileModal.classList.remove('open');
  });

  // ==========================================================================
  // Phase System (Desayuno vs Almuerzo)
  // ==========================================================================

  function applyPhaseTheme(phase, resetFilters = true) {
    if (resetFilters) {
      activeCategory = 'ALL';
      searchQuery = '';
      if (menuSearchInput) menuSearchInput.value = '';
      if (btnClearMenuSearch) btnClearMenuSearch.style.display = 'none';
    }

    if (phase === 'desayuno') {
      bodyEl.className = 'phase-desayuno';
      phaseIcon.textContent = '☕';
      phaseLabel.textContent = 'Desayuno';
      if (phaseNextLabel) phaseNextLabel.textContent = 'Almuerzo 🥩';
      catalogPhaseBadge.textContent = 'Carta de Desayuno';
    } else {
      bodyEl.className = 'phase-almuerzo';
      phaseIcon.textContent = '🥩';
      phaseLabel.textContent = 'Almuerzo';
      if (phaseNextLabel) phaseNextLabel.textContent = 'Desayuno ☀️';
      catalogPhaseBadge.textContent = 'Carta de Almuerzo';
    }
  }

  btnPhaseToggle.addEventListener('click', () => {
    vibrate(25);
    playBeep(650);
    const target = (currentPhase === 'desayuno') ? 'almuerzo' : 'desayuno';
    // Optimistic phase switch
    currentPhase = target;
    applyPhaseTheme(currentPhase, true);
    renderMenuCatalog();
    switchPhase(target);
  });

  async function switchPhase(phase) {
    try {
      const { ok, data } = await authMutateWithRetry('/api/phase', { phase });
      if (ok && data.currentPhase && data.currentPhase !== currentPhase) {
        currentPhase = data.currentPhase;
        applyPhaseTheme(currentPhase, true);
        renderMenuCatalog();
      }
    } catch (err) {
      console.error(err);
    }
  }

  // ==========================================================================
  // SALON SELECTOR (Salón Grande vs Salón Pequeño)
  // ==========================================================================

  tabSalonGrande.addEventListener('click', () => {
    vibrate(20);
    activeSalon = 'grande';
    tabSalonGrande.classList.add('active');
    tabSalonPequeno.classList.remove('active');
    renderTablesView();
  });

  tabSalonPequeno.addEventListener('click', () => {
    vibrate(20);
    activeSalon = 'pequeño';
    tabSalonPequeno.classList.add('active');
    tabSalonGrande.classList.remove('active');
    renderTablesView();
  });

  // ==========================================================================
  // VIEW 1: RENDER TABLES
  // ==========================================================================

  function renderTablesView() {
    const grandeTables = tables.filter(t => t.salon === 'grande');
    const pequenoTables = tables.filter(t => t.salon === 'pequeño');

    const busyGrande = grandeTables.filter(t => t.status === 'busy' && t.order && t.order.length > 0).length;
    const busyPequeno = pequenoTables.filter(t => t.status === 'busy' && t.order && t.order.length > 0).length;

    countSalonGrande.textContent = `${grandeTables.length} Mesas ${busyGrande > 0 ? `(${busyGrande} ocupadas)` : ''}`;
    countSalonPequeno.textContent = `${pequenoTables.length} Mesas ${busyPequeno > 0 ? `(${busyPequeno} ocupadas)` : ''}`;

    const currentSalonTables = (activeSalon === 'grande' ? grandeTables : pequenoTables)
      .slice()
      .sort((a, b) => a.id - b.id);

    tablesGrid.innerHTML = currentSalonTables.map(t => {
      const isBusy = t.status === 'busy' && t.order && t.order.length > 0;
      const totalAmount = (t.order || []).reduce((s, it) => s + (Number(it.price) * Number(it.qty)), 0);
      const itemCount = t.order ? t.order.reduce((s, it) => s + it.qty, 0) : 0;
      const waiter = t.mesero ? escapeHtml(t.mesero) : 'Sin asignar';
      const waiterColor = t.meseroColor || getUserColor(t.meseroId || t.mesero);
      const helpers = isBusy
        ? Array.from(new Set(t.order.map(it => it.addedBy).filter(n => n && n !== t.mesero)))
        : [];

      return `
        <article class="table-card ${isBusy ? 'busy' : 'free'}" data-id="${t.id}">
          <div class="table-card-top">
            <div class="table-name-badge">
              <span class="table-number">${escapeHtml(t.name)}</span>
              <span class="status-pill ${isBusy ? 'busy' : 'free'}">
                ${isBusy ? '● Ocupada' : '○ Libre'}
              </span>
            </div>
            ${isBusy ? `
              <span class="table-card-owner-badge" title="Mesero a cargo: ${waiter}">
                <span class="table-card-owner-dot" style="background-color: ${waiterColor};"></span>
                <span class="truncate-text">A cargo: ${waiter}</span>
              </span>
            ` : ''}
          </div>

          ${isBusy && helpers.length > 0 ? `
            <div class="table-card-helpers-line">
              🤝 Apoyo: ${helpers.map(h => escapeHtml(h)).join(', ')}
            </div>
          ` : ''}

          ${isBusy ? `
            <div class="table-total-row">
              <div>
                <span class="table-total-label">Total (${itemCount} productos):</span>
              </div>
              <strong class="table-total-val text-gold">${formatCOP(totalAmount)}</strong>
            </div>
          ` : `
            <div class="table-empty-hint">Mesa disponible para nuevos comensales</div>
          `}

          <div class="table-actions-row">
            <button class="btn-open-table btn-tap-open-table" data-id="${t.id}">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M12 5v14M5 12h14"></path>
              </svg>
              ${isBusy ? 'Ver / Agregar Platos' : 'Abrir Mesa y Pedir'}
            </button>
            ${isBusy ? `
              <button class="btn-quick-bill btn-tap-bill" data-id="${t.id}">
                🧾 Sacar Cuenta
              </button>
            ` : ''}
          </div>
        </article>
      `;
    }).join('');

    tablesGrid.querySelectorAll('.table-card').forEach(card => {
      card.addEventListener('click', () => {
        const id = parseInt(card.getAttribute('data-id'), 10);
        openTableOrder(id);
      });
    });

    tablesGrid.querySelectorAll('.btn-tap-bill').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = parseInt(btn.getAttribute('data-id'), 10);
        openCheckoutReceipt(id);
      });
    });
  }

  // ==========================================================================
  // VIEW 2: ACTIVE TABLE ORDER DETAIL & OPTIMISTIC UPDATES
  // ==========================================================================

  function openTableOrder(tableId) {
    vibrate(25);
    playBeep(600);
    activeTableId = tableId;
    activeCategory = 'ALL';
    searchQuery = '';
    if (menuSearchInput) menuSearchInput.value = '';
    if (btnClearMenuSearch) btnClearMenuSearch.style.display = 'none';

    viewTables.style.display = 'none';
    viewOrderDetail.style.display = 'block';
    btnHeaderBack.style.display = 'flex';
    bodyEl.classList.add('in-table-view');
    if (headerOwnerBadge) headerOwnerBadge.style.display = 'none';

    updateHeaderOffsetVar();
    renderActiveTableOrder();
    renderMenuCatalog();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function exitActiveTableToGrid() {
    activeTableId = null;
    viewOrderDetail.style.display = 'none';
    viewTables.style.display = 'block';
    btnHeaderBack.style.display = 'none';
    bodyEl.classList.remove('in-table-view');
    if (headerOwnerBadge) headerOwnerBadge.style.display = 'none';
    headerTableTitle.textContent = 'Comandas en vivo';
    updateHeaderOffsetVar();
    renderTablesView();
  }

  btnHeaderBack.addEventListener('click', () => {
    vibrate(20);
    exitActiveTableToGrid();
    if (pendingMutationsCount === 0) {
      syncStateFromServer(false);
    }
  });

  function recalculateLocalTableTotals(table) {
    const items = table.order || [];
    const sum = items.reduce((s, it) => s + (Number(it.price) * Number(it.qty)), 0);
    table.subtotal = sum;
    table.total = sum;
  }

  function renderActiveTableOrder() {
    const table = tables.find(t => t.id === activeTableId);
    if (!table) return;

    recalculateLocalTableTotals(table);

    const items = table.order || [];
    const hasProducts = items.length > 0;
    const ownerName = (hasProducts && table.mesero) ? table.mesero : null;
    const ownerColor = ownerName ? (table.meseroColor || getUserColor(table.meseroId || ownerName)) : '#64748b';
    const isHelpingOtherWaiter = Boolean(ownerName && currentUser && ownerName !== currentUser.name);

    headerTableTitle.textContent = `${table.name} (${table.salon === 'grande' ? 'S. Grande' : 'S. Pequeño'})`;
    orderViewTableName.textContent = table.name;
    orderViewSalonBadge.textContent = table.salon === 'grande' ? '🏛️ Salón Grande' : '🏡 Salón Pequeño';
    orderViewTotal.textContent = formatCOP(table.total || 0);

    // Mesero a cargo (asignado automáticamente al quien mete el primer producto mientras esté activa)
    if (ownerName) {
      orderViewMesero.textContent = ownerName;
      orderViewOwnerAvatar.textContent = ownerName.charAt(0).toUpperCase();
      orderViewOwnerAvatar.style.backgroundColor = ownerColor;
      if (orderViewOwnerPill) orderViewOwnerPill.classList.add('has-owner');
    } else {
      orderViewMesero.textContent = 'Sin asignar (libre)';
      orderViewOwnerAvatar.textContent = '○';
      orderViewOwnerAvatar.style.backgroundColor = '#475569';
      if (orderViewOwnerPill) orderViewOwnerPill.classList.remove('has-owner');
    }
    orderViewHelperNote.style.display = isHelpingOtherWaiter ? 'inline-flex' : 'none';

    // Habilitar/atenuar botón de Sacar Cuenta según si hay productos
    if (btnCheckoutTable) {
      btnCheckoutTable.classList.toggle('is-empty', !hasProducts);
    }

    const totalQty = items.reduce((s, it) => s + it.qty, 0);
    orderItemsCount.textContent = `${totalQty} ${totalQty === 1 ? 'producto' : 'productos'}`;

    if (!hasProducts) {
      orderItemsList.innerHTML = `
        <div class="text-center text-muted p-3">
          🍽️ Esta mesa está libre y no tiene productos todavía.<br>
          <span class="text-xs">El mesero que agregue el primer producto quedará asignado <strong>A cargo</strong> hasta cerrar la cuenta.</span>
        </div>
      `;
    } else {
      orderItemsList.innerHTML = items.map(item => {
        const lineKey = item.lineId || item.id;
        const addedBy = item.addedBy || ownerName || 'Mesero';
        const addedColor = item.addedByColor || getUserColor(item.addedById || addedBy);
        const isHelperItem = Boolean(ownerName && addedBy && addedBy !== ownerName);

        return `
          <div class="order-item-row" data-line-id="${escapeHtml(lineKey)}" data-id="${escapeHtml(item.id)}">
            <div class="order-item-info">
              <div class="order-item-name">${escapeHtml(item.name)}</div>
              <div class="order-item-meta-row">
                <span class="order-item-unit-price">${formatCOP(item.price)} c/u</span>
                <span class="item-waiter-badge ${isHelperItem ? 'helper' : 'owner'}">
                  <span class="item-waiter-dot" style="background-color: ${addedColor};"></span>
                  ${isHelperItem
                    ? `🤝 Agregado por ${escapeHtml(addedBy)}`
                    : `Por: ${escapeHtml(addedBy)}`}
                </span>
              </div>
            </div>

            <div class="qty-control-box">
              <button type="button" class="qty-btn minus btn-order-minus" data-line-id="${escapeHtml(lineKey)}" data-id="${escapeHtml(item.id)}" aria-label="Restar 1">−</button>
              <span class="qty-val">${item.qty}</span>
              <button type="button" class="qty-btn plus btn-order-plus" data-line-id="${escapeHtml(lineKey)}" data-id="${escapeHtml(item.id)}" aria-label="Sumar 1">+</button>
            </div>

            <div class="order-item-subtotal">
              ${formatCOP(item.price * item.qty)}
            </div>
          </div>
        `;
      }).join('');

      orderItemsList.querySelectorAll('.btn-order-plus').forEach(btn => {
        btn.addEventListener('click', () => {
          vibrate(18);
          playBeep(650);
          const lineId = btn.getAttribute('data-line-id');
          const itemId = btn.getAttribute('data-id');
          updateItemQty(lineId, itemId, 1);
        });
      });

      orderItemsList.querySelectorAll('.btn-order-minus').forEach(btn => {
        btn.addEventListener('click', () => {
          vibrate(18);
          playBeep(450);
          const lineId = btn.getAttribute('data-line-id');
          const itemId = btn.getAttribute('data-id');
          updateItemQty(lineId, itemId, -1);
        });
      });
    }
  }

  function updateItemQty(lineId, itemId, delta) {
    if (!activeTableId) return;
    const targetTableId = activeTableId;
    const table = tables.find(t => t.id === targetTableId);
    if (!table || !table.order) return;

    // 1. Actualización OPTIMISTA instantánea (0ms de espera visual)
    clientMutationSeq += 1;
    let idx = lineId ? table.order.findIndex(it => it.lineId === lineId) : -1;
    if (idx === -1 && itemId) {
      idx = table.order.findIndex(it => it.id === itemId);
    }
    if (idx === -1) return;

    table.order[idx].qty += delta;
    if (table.order[idx].qty <= 0) {
      table.order.splice(idx, 1);
    }
    if (table.order.length === 0) {
      table.status = 'free';
      table.mesero = null;
      table.meseroId = null;
      table.meseroColor = null;
      table.openedAt = null;
    }
    table.revision = (Number(table.revision) || 0) + 1;
    recalculateLocalTableTotals(table);
    persistLocalTablesCache();
    renderActiveTableOrder();
    updateCatalogQuantitiesInPlace();
    renderTablesView();

    // 2. Sincronización idempotente en segundo plano
    const opId = generateOpId();
    enqueueMutation(async () => {
      try {
        const { ok, data } = await authMutateWithRetry(`/api/tables/${targetTableId}/item-qty`, {
          lineId,
          itemId,
          delta,
          opId
        });
        if (!ok || !data.success) {
          playBuzz();
          showToast(`❌ ${escapeHtml((data && data.error) || 'No se pudo actualizar la cantidad')}`);
          await syncStateFromServer(true);
          return;
        }
        if (data.table && pendingMutationsCount <= 1) {
          applyUpdatedTable(data.table);
        }
      } catch (err) {
        console.error(err);
        playBuzz();
        showToast('❌ Error de red al actualizar cantidad. Verificando estado...');
        await syncStateFromServer(true);
      }
    });
  }

  // ==========================================================================
  // MENU CATALOG (Con Contador "En mesa" + UI Optimista Anti-Duplicados)
  // ==========================================================================

  function getQtyInActiveTable(itemId) {
    if (!activeTableId) return 0;
    const table = tables.find(t => t.id === activeTableId);
    if (!table || !Array.isArray(table.order)) return 0;
    return table.order
      .filter(it => it.id === itemId)
      .reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
  }

  // Actualiza solo los contadores "En mesa: X" sin reconstruir todo el DOM del menú
  function updateCatalogQuantitiesInPlace() {
    if (!menuItemsGrid) return;
    menuItemsGrid.querySelectorAll('.product-add-card').forEach(card => {
      const id = card.getAttribute('data-id');
      const qty = getQtyInActiveTable(id);
      const badge = card.querySelector('.product-in-table-badge');
      if (badge) {
        if (qty > 0) {
          badge.textContent = `En mesa: ${qty}`;
          badge.style.display = 'inline-flex';
          card.classList.add('in-current-order');
        } else {
          badge.style.display = 'none';
          card.classList.remove('in-current-order');
        }
      }
    });
  }

  function renderMenuCatalog() {
    const activeMenuCategoryList = menu[currentPhase] || [];
    const allCount = activeMenuCategoryList.reduce((acc, cat) => acc + cat.items.length, 0);

    let pillsHTML = `<button type="button" class="cat-tab ${activeCategory === 'ALL' ? 'active' : ''}" data-cat-idx="-1">Todos (${allCount})</button>`;
    activeMenuCategoryList.forEach((cat, idx) => {
      const isSelected = (activeCategory === cat.category);
      pillsHTML += `
        <button type="button" class="cat-tab ${isSelected ? 'active' : ''}" data-cat-idx="${idx}">
          ${escapeHtml(cat.category)} (${cat.items.length})
        </button>
      `;
    });
    menuCategoriesScroll.innerHTML = pillsHTML;

    menuCategoriesScroll.querySelectorAll('.cat-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        vibrate(15);
        const idx = parseInt(btn.getAttribute('data-cat-idx'), 10);
        if (idx === -1 || isNaN(idx) || !activeMenuCategoryList[idx]) {
          activeCategory = 'ALL';
        } else {
          activeCategory = activeMenuCategoryList[idx].category;
        }
        renderMenuCatalog();
      });
    });

    let filteredItems = [];
    activeMenuCategoryList.forEach(cat => {
      if (activeCategory === 'ALL' || activeCategory === cat.category) {
        cat.items.forEach(item => {
          if (searchQuery) {
            const q = searchQuery.toLowerCase().trim();
            if (!item.name.toLowerCase().includes(q) && !(item.desc || '').toLowerCase().includes(q)) {
              return;
            }
          }
          filteredItems.push({ ...item, category: cat.category });
        });
      }
    });

    if (filteredItems.length === 0) {
      menuItemsGrid.innerHTML = `
        <div class="empty-catalog-box">
          <span class="empty-catalog-icon">🍽️</span>
          <p class="empty-catalog-text">No hay platos disponibles en esta búsqueda.</p>
        </div>
      `;
      return;
    }

    menuItemsGrid.innerHTML = filteredItems.map(item => {
      const isSoldOut = outOfStock.includes(item.id);
      const qtyInTable = getQtyInActiveTable(item.id);
      return `
        <div class="product-add-card ${isSoldOut ? 'out-of-stock' : ''} ${qtyInTable > 0 ? 'in-current-order' : ''}" data-id="${item.id}" data-soldout="${isSoldOut}">
          <div class="product-add-info">
            <div class="product-title-row">
              <div class="product-add-title">${escapeHtml(item.name)}</div>
              <span class="product-in-table-badge" style="display: ${qtyInTable > 0 ? 'inline-flex' : 'none'};">En mesa: ${qtyInTable}</span>
            </div>
            ${item.desc ? `<div class="product-add-desc">${escapeHtml(item.desc)}</div>` : ''}
            <div class="product-add-price">${formatCOP(item.price)}</div>
          </div>
          <button type="button" class="btn-add-item btn-tap-add-catalog" data-id="${item.id}" data-name="${escapeHtml(item.name)}" data-price="${item.price}" data-soldout="${isSoldOut}">
            ${isSoldOut ? '🚫 Agotado' : '+ Agregar'}
          </button>
        </div>
      `;
    }).join('');

    menuItemsGrid.querySelectorAll('.product-add-card').forEach(card => {
      card.addEventListener('click', (e) => {
        const isSoldOut = card.getAttribute('data-soldout') === 'true';
        const titleEl = card.querySelector('.product-add-title');
        const name = titleEl ? titleEl.textContent : 'Este producto';

        if (isSoldOut) {
          playBuzz();
          vibrate(60);
          showToast(`⚠️ ¡SE ACABÓ! "${escapeHtml(name)}" está agotado y no se puede pedir.`);
          return;
        }

        if (!e.target.closest('.btn-add-item')) {
          const btn = card.querySelector('.btn-tap-add-catalog');
          if (btn) handleCatalogAddTap(btn);
        }
      });
    });

    menuItemsGrid.querySelectorAll('.btn-tap-add-catalog').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleCatalogAddTap(btn);
      });
    });
  }

  function handleCatalogAddTap(btn) {
    const isSoldOut = btn.getAttribute('data-soldout') === 'true';
    const id = btn.getAttribute('data-id');
    const name = btn.getAttribute('data-name');
    const price = Number(btn.getAttribute('data-price'));

    if (isSoldOut || outOfStock.includes(id)) {
      playBuzz();
      vibrate(60);
      showToast(`⚠️ ¡SE ACABÓ! "${escapeHtml(name)}" está agotado y no se puede pedir.`);
      return;
    }

    // Protección contra doble rebote táctil accidental (< 220ms en el mismo botón)
    const now = Date.now();
    const lastTap = lastAddTapByItem.get(id) || 0;
    if (now - lastTap < 220) {
      return;
    }
    lastAddTapByItem.set(id, now);

    // Confirmación visual instantánea en el propio botón
    btn.classList.add('just-added');
    const originalLabel = btn.textContent;
    btn.textContent = '✓ +1';
    setTimeout(() => {
      btn.classList.remove('just-added');
      if (btn.getAttribute('data-soldout') !== 'true') {
        btn.textContent = '+ Agregar';
      } else {
        btn.textContent = originalLabel;
      }
    }, 450);

    vibrate(22);
    playBeep(620);

    addItemToActiveTable({ id, name, price });
  }

  function addItemToActiveTable(item) {
    if (!activeTableId || !currentUser) return;
    const targetTableId = activeTableId;
    const table = tables.find(t => t.id === targetTableId);
    if (!table) return;

    // 1. Actualización OPTIMISTA INMEDIATA (el mesero ve el producto y quién queda A cargo al instante)
    clientMutationSeq += 1;
    if (!Array.isArray(table.order)) table.order = [];
    const wasTableEmpty = table.order.length === 0 || table.status !== 'busy';
    const waiterName = currentUser.name;
    const waiterId = currentUser.id;
    const waiterColor = currentUser.color || '#f59e0b';
    const lineId = `${item.id}__${waiterId}`;

    const existingLine = table.order.find(it =>
      it.lineId === lineId ||
      (it.id === item.id && (it.addedById ? it.addedById === waiterId : it.addedBy === waiterName))
    );

    if (existingLine) {
      existingLine.qty += 1;
    } else {
      table.order.push({
        lineId,
        id: item.id,
        name: item.name,
        price: Number(item.price),
        qty: 1,
        notes: '',
        addedBy: waiterName,
        addedById: waiterId,
        addedByColor: waiterColor,
        addedAt: new Date().toISOString()
      });
    }

    // Asignar automáticamente A CARGO al mesero que metió el primer producto
    table.status = 'busy';
    if (wasTableEmpty || !table.openedAt) {
      table.openedAt = new Date().toISOString();
    }
    if (wasTableEmpty || !table.mesero) {
      table.mesero = waiterName;
      table.meseroId = waiterId;
      table.meseroColor = waiterColor;
    }

    table.revision = (Number(table.revision) || 0) + 1;
    recalculateLocalTableTotals(table);
    persistLocalTablesCache();
    renderActiveTableOrder();
    updateCatalogQuantitiesInPlace();
    renderTablesView();

    // 2. Envío idempotente al servidor (con opId único y reintento seguro)
    const opId = generateOpId();
    enqueueMutation(async () => {
      try {
        const { ok, data } = await authMutateWithRetry(`/api/tables/${targetTableId}/item`, {
          id: item.id,
          name: item.name,
          price: item.price,
          qty: 1,
          opId
        });

        if (!ok || !data.success) {
          playBuzz();
          showToast(`❌ ${escapeHtml((data && data.error) || 'No se pudo guardar el pedido')}`);
          await syncStateFromServer(true);
          return;
        }

        // Solo reemplazar con estado del servidor cuando no hay más toques pendientes en cola
        if (data.table && pendingMutationsCount <= 1) {
          applyUpdatedTable(data.table);
        }
      } catch (err) {
        console.error(err);
        playBuzz();
        showToast('❌ Sin conexión con el servidor. Reintentando sincronización...');
        await syncStateFromServer(true);
      }
    });
  }

  menuSearchInput.addEventListener('input', (e) => {
    searchQuery = e.target.value.trim();
    btnClearMenuSearch.style.display = searchQuery ? 'flex' : 'none';
    renderMenuCatalog();
  });

  btnClearMenuSearch.addEventListener('click', () => {
    menuSearchInput.value = '';
    searchQuery = '';
    btnClearMenuSearch.style.display = 'none';
    renderMenuCatalog();
  });

  // ==========================================================================
  // OUT OF STOCK MANAGEMENT
  // ==========================================================================

  function updateOutOfStockCountBadge() {
    badgeOutOfStockCount.textContent = outOfStock.length;
  }

  btnOpenOutOfStockPanel.addEventListener('click', () => {
    vibrate(20);
    renderOutOfStockModalList();
    outOfStockModal.classList.add('open');
  });

  btnCloseOutOfStockModal.addEventListener('click', () => {
    outOfStockModal.classList.remove('open');
  });

  outOfStockSearchInput.addEventListener('input', (e) => {
    outOfStockSearchQuery = e.target.value.trim().toLowerCase();
    renderOutOfStockModalList();
  });

  function renderOutOfStockModalList() {
    const allCategories = (menu[currentPhase] || []);
    let allProducts = [];
    allCategories.forEach(cat => {
      cat.items.forEach(it => {
        allProducts.push({ ...it, category: cat.category });
      });
    });

    if (outOfStockSearchQuery) {
      allProducts = allProducts.filter(p =>
        p.name.toLowerCase().includes(outOfStockSearchQuery) ||
        p.category.toLowerCase().includes(outOfStockSearchQuery)
      );
    }

    if (allProducts.length === 0) {
      outOfStockListContainer.innerHTML = '<div class="text-center text-muted p-3">No hay productos que coincidan.</div>';
      return;
    }

    outOfStockListContainer.innerHTML = allProducts.map(p => {
      const isOut = outOfStock.includes(p.id);
      return `
        <div class="out-toggle-item ${isOut ? 'is-out' : ''}" data-id="${p.id}">
          <div class="out-toggle-info">
            <div class="out-toggle-name">${escapeHtml(p.name)}</div>
            <div class="out-toggle-cat">${escapeHtml(p.category)} • ${formatCOP(p.price)}</div>
          </div>
          <button type="button" class="btn-toggle-stock ${isOut ? 'sold-out' : 'available'}" data-id="${p.id}" data-name="${escapeHtml(p.name)}">
            ${isOut ? '🚫 AGOTADO' : '🟢 Disponible'}
          </button>
        </div>
      `;
    }).join('');

    outOfStockListContainer.querySelectorAll('.btn-toggle-stock').forEach(btn => {
      btn.addEventListener('click', () => {
        vibrate(25);
        const id = btn.getAttribute('data-id');
        const name = btn.getAttribute('data-name');
        toggleOutOfStock(id, name);
      });
    });
  }

  async function toggleOutOfStock(itemId, itemName) {
    try {
      const { ok, data } = await authMutateWithRetry('/api/out-of-stock/toggle', { itemId, itemName });
      if (!ok) return;
      outOfStock = data.outOfStock || [];
      updateOutOfStockCountBadge();
      renderOutOfStockModalList();
      renderMenuCatalog();
    } catch (err) {
      console.error(err);
    }
  }

  // ==========================================================================
  // SACAR LA CUENTA / CHECKOUT RECEIPT MODAL
  // ==========================================================================

  btnCheckoutTable.addEventListener('click', () => {
    if (activeTableId) {
      openCheckoutReceipt(activeTableId);
    }
  });

  function openCheckoutReceipt(tableId) {
    const table = tables.find(t => t.id === tableId);
    if (!table) return;

    if (!table.order || table.order.length === 0) {
      playBuzz();
      vibrate(40);
      showToast('⚠️ Agrega al menos un producto a la mesa antes de sacar la cuenta.');
      return;
    }

    vibrate(30);
    playBeep(520);
    currentReceiptTableId = tableId;

    receiptTableNum.textContent = table.name;
    receiptSalon.textContent = table.salon === 'grande' ? 'Salón Grande' : 'Salón Pequeño';
    receiptWaiter.textContent = table.mesero || (currentUser ? currentUser.name : 'Mesero');

    // Restablecer método de pago por defecto a Efectivo al abrir
    checkoutPaymentMethod = 'Efectivo';
    document.querySelectorAll('.pay-opt').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-method') === 'Efectivo');
    });
    if (cashCalcRow) cashCalcRow.style.display = 'flex';

    inputReceivedCash.value = '';
    displayCashChange.textContent = '$0';
    displayCashChange.classList.remove('text-rose');

    updateReceiptCalculations();
    checkoutModal.classList.add('open');
  }

  function updateReceiptCalculations() {
    const table = tables.find(t => t.id === currentReceiptTableId);
    if (!table) return;

    const items = table.order || [];
    receiptItemsTbody.innerHTML = items.map(it => {
      const isHelper = table.mesero && it.addedBy && it.addedBy !== table.mesero;
      return `
        <tr>
          <td class="text-left font-bold">${it.qty}</td>
          <td class="text-left">
            ${escapeHtml(it.name)}
            ${isHelper ? `<div class="text-xs" style="color:#7dd3fc;">🤝 Agregado por ${escapeHtml(it.addedBy)}</div>` : ''}
          </td>
          <td class="text-right">${formatCOP(it.price * it.qty)}</td>
        </tr>
      `;
    }).join('');

    const grandTotal = items.reduce((s, it) => s + (it.price * it.qty), 0);
    receiptGrandTotal.textContent = formatCOP(grandTotal);

    const rawVal = inputReceivedCash.value.trim();
    const received = Number(rawVal) || 0;
    if (!rawVal || received === 0) {
      displayCashChange.textContent = '$0';
      displayCashChange.classList.remove('text-rose');
    } else if (received >= grandTotal && grandTotal > 0) {
      displayCashChange.textContent = formatCOP(received - grandTotal);
      displayCashChange.classList.remove('text-rose');
    } else {
      displayCashChange.textContent = 'Faltan ' + formatCOP(grandTotal - received);
      displayCashChange.classList.add('text-rose');
    }
  }

  const btnReceiptCloseX = document.getElementById('btnReceiptCloseX');
  if (btnReceiptCloseX) {
    btnReceiptCloseX.addEventListener('click', () => {
      checkoutModal.classList.remove('open');
    });
  }

  document.querySelectorAll('.pay-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      vibrate(20);
      document.querySelectorAll('.pay-opt').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      checkoutPaymentMethod = btn.getAttribute('data-method');
      if (cashCalcRow) {
        cashCalcRow.style.display = checkoutPaymentMethod === 'Efectivo' ? 'flex' : 'none';
      }
    });
  });

  inputReceivedCash.addEventListener('input', () => {
    updateReceiptCalculations();
  });

  btnShareReceiptWA.addEventListener('click', () => {
    const table = tables.find(t => t.id === currentReceiptTableId);
    if (!table) return;

    const items = table.order || [];
    const grandTotal = items.reduce((s, it) => s + (it.price * it.qty), 0);
    const salonName = table.salon === 'grande' ? 'Salón Grande' : 'Salón Pequeño';

    let text = `*LA FONDA DEL CAPORAL*\n`;
    text += `📍 *${table.name.toUpperCase()}* (${salonName})\n`;
    text += `📅 *Fecha:* ${new Date().toLocaleString('es-CO')}\n`;
    text += `👤 *Mesero a cargo:* ${table.mesero || (currentUser ? currentUser.name : 'Mesero')}\n`;
    text += `--------------------------------\n`;

    items.forEach(it => {
      const helperTxt = (table.mesero && it.addedBy && it.addedBy !== table.mesero)
        ? ` _(agregó ${it.addedBy})_`
        : '';
      text += `${it.qty}x ${it.name}${helperTxt} - ${formatCOP(it.price * it.qty)}\n`;
    });

    text += `--------------------------------\n`;
    text += `💰 *TOTAL DE LA CUENTA:* ${formatCOP(grandTotal)}\n`;
    text += `💳 *Método de Pago:* ${checkoutPaymentMethod}\n`;
    text += `\n_¡Muchas gracias por su visita a La Fonda del Caporal!_`;

    const encoded = encodeURIComponent(text);
    window.open(`https://api.whatsapp.com/send?text=${encoded}`, '_blank');
  });

  btnConfirmPayAndFree.addEventListener('click', async () => {
    const table = tables.find(t => t.id === currentReceiptTableId);
    if (!table) return;

    const items = table.order || [];
    if (items.length === 0) {
      showToast('⚠️ Esta mesa no tiene productos para cobrar.');
      return;
    }
    const grandTotal = items.reduce((s, it) => s + (it.price * it.qty), 0);

    const confirmed = await showAppConfirm({
      title: `¿Cobrar y liberar ${table.name}?`,
      messageHtml: `La cuenta se guardará como pagada en <strong>${escapeHtml(checkoutPaymentMethod)}</strong> y <strong>${escapeHtml(table.name)}</strong> quedará libre para nuevos clientes.`,
      summaryHtml: `<span><strong>${escapeHtml(table.name)}</strong> · ${escapeHtml(checkoutPaymentMethod)}</span><strong class="text-gold" style="font-size:1.1rem;">${formatCOP(grandTotal)}</strong>`,
      confirmText: '✅ Sí, Cobrar y Liberar',
      cancelText: 'Cancelar'
    });

    if (!confirmed) {
      return;
    }

    const opId = generateOpId();
    clientMutationSeq += 1;
    btnConfirmPayAndFree.disabled = true;
    btnConfirmPayAndFree.textContent = 'Procesando cobro...';

    try {
      // Esperar que terminen mutaciones previas de platos antes de cerrar la cuenta
      await mutationChain;

      const { ok, data } = await authMutateWithRetry(`/api/tables/${currentReceiptTableId}/close-bill`, {
        paymentMethod: checkoutPaymentMethod,
        opId
      });

      if (!ok || !data.success) {
        playBuzz();
        showToast(`❌ ${escapeHtml((data && data.error) || 'No se pudo cerrar la cuenta')}`);
        return;
      }

      if (data.table) {
        applyUpdatedTable(data.table);
      }
      if (isCamiloUser()) {
        backupCount += 1;
        updateBackupBadge();
      }

      checkoutModal.classList.remove('open');
      showToast(`✅ ${escapeHtml(table.name)} pagada, respaldada y liberada`);
      playBeep(750);

      if (activeTableId === currentReceiptTableId) {
        exitActiveTableToGrid();
      }
    } catch (err) {
      console.error(err);
      showToast('❌ Error de conexión al cerrar la cuenta.');
    } finally {
      btnConfirmPayAndFree.disabled = false;
      btnConfirmPayAndFree.textContent = '✅ Pagar y Liberar Mesa';
    }
  });

  btnCloseReceipt.addEventListener('click', () => {
    checkoutModal.classList.remove('open');
  });

  // ==========================================================================
  // SALES & CASH REGISTER HISTORY
  // ==========================================================================

  btnOpenSales.addEventListener('click', () => {
    openSalesModal();
  });

  async function openSalesModal() {
    salesModal.classList.add('open');
    document.getElementById('salesDateHeader').textContent = new Date().toLocaleDateString('es-CO', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });
    updateAdminControls();

    try {
      const { ok, data } = await authMutateWithRetry('/api/sales/sync', {});
      if (!ok) return;
      const salesList = Array.isArray(data.sales) ? data.sales : [];
      const totalSales = salesList.reduce((acc, s) => acc + s.total, 0);

      document.getElementById('statSalesTotal').textContent = formatCOP(totalSales);
      document.getElementById('statSalesCount').textContent = salesList.length;

      const listContainer = document.getElementById('salesHistoryList');
      if (salesList.length === 0) {
        listContainer.innerHTML = '<div class="text-center text-muted p-3">No hay cuentas cerradas todavía hoy.</div>';
        return;
      }

      listContainer.innerHTML = salesList.map(s => {
        const helperLine = (s.helpers && s.helpers.length > 0)
          ? ` • Apoyo: ${s.helpers.map(escapeHtml).join(', ')}`
          : '';
        return `
          <div class="sale-record-card">
            <div class="sale-record-top">
              <strong>${escapeHtml(s.tableName)}</strong>
              <span class="text-gold font-bold">${formatCOP(s.total)}</span>
            </div>
            <div class="text-xs text-muted">
              ${new Date(s.closedAt).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })} •
              Pago: ${escapeHtml(s.paymentMethod)} • A cargo: ${escapeHtml(s.mesero || 'Mesero')}${helperLine}
            </div>
            <div class="text-xs text-slate mt-1">
              ${(s.order || []).map(it => {
                const byOther = s.mesero && it.addedBy && it.addedBy !== s.mesero;
                return `${it.qty}x ${escapeHtml(it.name)}${byOther ? ` (🤝 ${escapeHtml(it.addedBy)})` : ''}`;
              }).join(', ')}
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      console.error(err);
    }
  }

  document.getElementById('btnCloseSalesModal').addEventListener('click', () => {
    salesModal.classList.remove('open');
  });

  // ==========================================================================
  // PANEL OCULTO DE RESPALDO DE CUENTAS CERRADAS (EXCLUSIVO ADMIN CAMILO)
  // ==========================================================================

  function openBackupPanelModal() {
    if (!isCamiloUser()) {
      showToast('⚠️ Acceso denegado. Solo Admin Camilo puede ver este panel.');
      return;
    }
    vibrate(25);
    if (salesModal) salesModal.classList.remove('open');
    backupResetConfirmBox.style.display = 'none';
    backupResetPinInput.value = '';
    backupResetError.style.display = 'none';
    backupSearchInput.value = '';
    backupSearchQuery = '';
    backupPanelModal.classList.add('open');
    loadBackupPanelData();
  }

  async function loadBackupPanelData() {
    if (!isCamiloUser()) return;
    try {
      const { ok, data } = await authMutateWithRetry('/api/admin/closed-bills-backup', {});
      if (!ok || !data.success) {
        backupBillsList.innerHTML = `<div class="text-center text-rose p-3">${escapeHtml((data && data.error) || 'No autorizado')}</div>`;
        return;
      }

      backupBillsCache = data.bills || [];
      backupCount = backupBillsCache.length;
      updateBackupBadge();

      backupStatTotal.textContent = formatCOP(data.totalAmount || 0);
      backupStatCount.textContent = data.count || 0;

      const chips = [];
      Object.entries(data.byPayment || {}).forEach(([method, sum]) => {
        chips.push(`<span class="backup-chip">💳 ${escapeHtml(method)}: ${formatCOP(sum)}</span>`);
      });
      Object.entries(data.byWaiter || {}).forEach(([waiter, info]) => {
        chips.push(`<span class="backup-chip">👤 ${escapeHtml(waiter)}: ${info.count} (${formatCOP(info.total)})</span>`);
      });
      if (data.lastResetAt) {
        const resetTime = new Date(data.lastResetAt).toLocaleString('es-CO', {
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
        });
        chips.push(`<span class="backup-chip">🕒 Último reinicio: ${escapeHtml(resetTime)}</span>`);
      }
      backupMetaSummary.innerHTML = chips.join('');

      renderBackupBillsList();
    } catch (err) {
      console.error(err);
      backupBillsList.innerHTML = '<div class="text-center text-rose p-3">Error cargando el respaldo.</div>';
    }
  }

  function renderBackupBillsList() {
    let list = backupBillsCache.slice();
    if (backupSearchQuery) {
      const q = backupSearchQuery.toLowerCase();
      list = list.filter(b =>
        (b.tableName || '').toLowerCase().includes(q) ||
        (b.mesero || '').toLowerCase().includes(q) ||
        (b.closedBy || '').toLowerCase().includes(q) ||
        (b.paymentMethod || '').toLowerCase().includes(q) ||
        (b.order || []).some(it => (it.name || '').toLowerCase().includes(q) || (it.addedBy || '').toLowerCase().includes(q))
      );
    }

    if (list.length === 0) {
      backupBillsList.innerHTML = '<div class="text-center text-muted p-3">No hay cuentas cerradas registradas en el respaldo.</div>';
      return;
    }

    backupBillsList.innerHTML = list.map(b => {
      const closedTime = new Date(b.closedAt).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' });
      const salonTxt = b.salon === 'grande' ? 'Salón Grande' : 'Salón Pequeño';
      const helpersTxt = (b.helpers && b.helpers.length > 0)
        ? ` · 🤝 Apoyo: ${b.helpers.map(escapeHtml).join(', ')}`
        : '';

      return `
        <div class="backup-bill-card">
          <div class="backup-bill-top">
            <strong>${escapeHtml(b.tableName)} <span class="text-xs text-muted">(${salonTxt})</span></strong>
            <strong class="text-gold">${formatCOP(b.total)}</strong>
          </div>
          <div class="backup-bill-meta">
            🕒 ${closedTime} · 💳 ${escapeHtml(b.paymentMethod || 'Efectivo')}<br>
            👤 A cargo: <strong>${escapeHtml(b.mesero || 'Mesero')}</strong> · Cobró: ${escapeHtml(b.closedBy || b.mesero || 'Caja')}${helpersTxt}
          </div>
          <div class="backup-bill-items">
            ${(b.order || []).map(it => {
              const isHelper = b.mesero && it.addedBy && it.addedBy !== b.mesero;
              return `
                <div>
                  ${it.qty}x ${escapeHtml(it.name)} (${formatCOP(it.price * it.qty)})
                  ${isHelper ? `<span class="backup-item-helper-tag">· 🤝 agregó ${escapeHtml(it.addedBy)}</span>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }).join('');
  }

  if (btnOpenBackupPanel) btnOpenBackupPanel.addEventListener('click', openBackupPanelModal);
  if (btnOpenBackupFromSales) btnOpenBackupFromSales.addEventListener('click', openBackupPanelModal);
  if (btnCloseBackupModal) {
    btnCloseBackupModal.addEventListener('click', () => {
      backupPanelModal.classList.remove('open');
    });
  }
  if (backupSearchInput) {
    backupSearchInput.addEventListener('input', (e) => {
      backupSearchQuery = e.target.value.trim();
      renderBackupBillsList();
    });
  }

  if (btnShareBackupWA) {
    btnShareBackupWA.addEventListener('click', () => {
      const total = backupBillsCache.reduce((s, b) => s + (Number(b.total) || 0), 0);
      let text = `🔒 *RESPALDO DEL DÍA - LA FONDA DEL CAPORAL*\n`;
      text += `📅 ${new Date().toLocaleString('es-CO')}\n`;
      text += `🧾 *Cuentas cerradas:* ${backupBillsCache.length}\n`;
      text += `💰 *Total Respaldado:* ${formatCOP(total)}\n`;
      text += `--------------------------------\n`;
      backupBillsCache.forEach((b, idx) => {
        const t = new Date(b.closedAt).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' });
        text += `${idx + 1}. ${b.tableName} (${t}) - ${formatCOP(b.total)} [${b.paymentMethod}] · A cargo: ${b.mesero}\n`;
      });
      window.open(`https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`, '_blank');
    });
  }

  if (btnOpenResetBackupBox) {
    btnOpenResetBackupBox.addEventListener('click', () => {
      if (!isCamiloUser()) return;
      backupResetConfirmBox.style.display = 'block';
      backupResetPinInput.value = '';
      backupResetError.style.display = 'none';
      backupResetPinInput.focus();
    });
  }

  if (btnCancelResetBackup) {
    btnCancelResetBackup.addEventListener('click', () => {
      backupResetConfirmBox.style.display = 'none';
      backupResetPinInput.value = '';
      backupResetError.style.display = 'none';
    });
  }

  if (btnConfirmResetBackup) {
    btnConfirmResetBackup.addEventListener('click', async () => {
      if (!isCamiloUser()) return;
      const pin = backupResetPinInput.value.trim();
      if (!pin) {
        backupResetError.textContent = 'Ingresa tu clave de administrador.';
        backupResetError.style.display = 'block';
        return;
      }

      btnConfirmResetBackup.disabled = true;
      btnConfirmResetBackup.textContent = '...';
      backupResetError.style.display = 'none';

      try {
        const { ok, data } = await authMutateWithRetry('/api/admin/closed-bills-backup/reset', { pin });
        if (!ok || !data.success) {
          playBuzz();
          backupResetError.textContent = (data && data.error) || 'Clave incorrecta.';
          backupResetError.style.display = 'block';
          return;
        }

        backupResetConfirmBox.style.display = 'none';
        backupResetPinInput.value = '';
        await loadBackupPanelData();
        playBeep(650);
        showToast('🔒 Respaldo del día reiniciado por Admin Camilo.');
      } catch (err) {
        backupResetError.textContent = 'Error de conexión.';
        backupResetError.style.display = 'block';
      } finally {
        btnConfirmResetBackup.disabled = false;
        btnConfirmResetBackup.textContent = 'Confirmar';
      }
    });
  }

  // ==========================================================================
  // CONFIRMACIÓN REINICIAR TODAS LAS CUENTAS (EXCLUSIVO PARA CAMILO)
  // ==========================================================================

  const btnResetAllTables = document.getElementById('btnResetAllTables');
  const btnResetAllTablesFooter = document.getElementById('btnResetAllTablesFooter');
  const btnCloseResetConfirmModal = document.getElementById('btnCloseResetConfirmModal');
  const btnCancelResetAll = document.getElementById('btnCancelResetAll');
  const btnConfirmResetAll = document.getElementById('btnConfirmResetAll');

  function openResetConfirmModal() {
    if (!isCamiloUser()) {
      showToast('⚠️ Solo el usuario Camilo puede reiniciar las cuentas.');
      return;
    }
    vibrate(30);
    if (resetAllConfirmModal) resetAllConfirmModal.classList.add('open');
  }

  function closeResetConfirmModal() {
    if (resetAllConfirmModal) resetAllConfirmModal.classList.remove('open');
  }

  if (btnResetAllTables) btnResetAllTables.addEventListener('click', openResetConfirmModal);
  if (btnResetAllTablesFooter) btnResetAllTablesFooter.addEventListener('click', openResetConfirmModal);
  if (btnCloseResetConfirmModal) btnCloseResetConfirmModal.addEventListener('click', closeResetConfirmModal);
  if (btnCancelResetAll) btnCancelResetAll.addEventListener('click', closeResetConfirmModal);

  if (btnConfirmResetAll) {
    btnConfirmResetAll.addEventListener('click', async () => {
      if (!isCamiloUser()) {
        showToast('⚠️ Acción no autorizada.');
        closeResetConfirmModal();
        return;
      }

      btnConfirmResetAll.disabled = true;
      btnConfirmResetAll.textContent = 'Reiniciando...';

      try {
        clientMutationSeq += 1;
        await mutationChain;
        const { ok, data } = await authMutateWithRetry('/api/tables/reset-all', {});
        closeResetConfirmModal();

        if (!ok || !data.success) {
          showToast(`❌ ${escapeHtml((data && data.error) || 'No autorizado')}`);
          return;
        }

        if (data.resetEpoch) {
          clientResetEpoch = Number(data.resetEpoch) || Date.now();
        } else {
          clientResetEpoch = Date.now();
        }

        if (data.tables) {
          tables = data.tables;
          persistLocalTablesCache();
          renderTablesView();
          if (activeTableId) {
            exitActiveTableToGrid();
          }
        }
        if (Array.isArray(data.outOfStock)) {
          outOfStock = data.outOfStock;
          updateOutOfStockCountBadge();
          renderMenuCatalog();
          if (outOfStockModal && outOfStockModal.classList.contains('open')) {
            renderOutOfStockModalList();
          }
        }
        if (salesModal && salesModal.classList.contains('open')) {
          openSalesModal();
        }
        showToast('🔄 Mesas, caja visible y agotados reiniciados (Respaldo oculto protegido).');
        playBeep(650);
      } catch (err) {
        console.error(err);
        showToast('❌ Error al reiniciar el sistema.');
      } finally {
        btnConfirmResetAll.disabled = false;
        btnConfirmResetAll.innerHTML = `
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
            <path d="M3 3v5h5"/>
          </svg>
          Sí, Reiniciar Todo
        `;
      }
    });
  }

  // Registrar/actualizar Service Worker para limpiar cachés viejos en PWA/móviles
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').then(reg => {
        try { reg.update(); } catch (_) {}
      }).catch(() => {});
    });
  }

  bootstrapAuth();

})();
