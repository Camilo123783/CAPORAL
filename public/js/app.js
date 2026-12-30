// ==========================================================================
// LA FONDA DEL CAPORAL - Client Application Controller
// Sesión de 24h, Persistencia Robusta, Mesero a Cargo + Apoyo y Respaldo Admin
// ==========================================================================

(function() {
  'use strict';

  // Storage Keys
  const TOKEN_KEY = 'caporal_auth_token';
  const EXPIRES_KEY = 'caporal_auth_expires';
  const USER_CACHE_KEY = 'caporal_auth_user';

  // Auth & Realtime State
  let authToken = null;
  let sessionExpiresAt = null;
  let socket = null;
  let selectedLoginUserId = null;
  let pendingSwitchUser = null;

  // App State
  let tables = [];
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

  // Sequential mutation queue (evita condiciones de carrera al tocar "+ Agregar" rápido)
  let mutationChain = Promise.resolve();

  // DOM Elements: Login
  const loginScreen = document.getElementById('loginScreen');
  const appContainer = document.getElementById('app');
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
  const headerOwnerDot = document.getElementById('headerOwnerDot');
  const headerOwnerName = document.getElementById('headerOwnerName');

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
  const btnShareReceiptWA = document.getElementById('btnShareReceiptWA');
  const btnConfirmPayAndFree = document.getElementById('btnConfirmPayAndFree');
  const btnCloseReceipt = document.getElementById('btnCloseReceipt');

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
      gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.05);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.05);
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
      gain.gain.setValueAtTime(0.12, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.18);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.18);
    } catch (e) {}
  }

  function vibrate(ms = 35) {
    if (navigator.vibrate) navigator.vibrate(ms);
  }

  function formatCOP(num) {
    return '$' + Number(num || 0).toLocaleString('es-CO');
  }

  function showToast(message) {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      toast.style.transition = 'all 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 2900);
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
    const next = mutationChain.then(taskFn, taskFn);
    mutationChain = next.catch(() => {});
    return next;
  }

  // ==========================================================================
  // Authenticated HTTP Helper & 1-Day Session Management
  // ==========================================================================

  async function authFetch(url, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }
    const response = await fetch(url, {
      ...options,
      headers,
      cache: 'no-store'
    });

    if (response.status === 401) {
      let body = null;
      try { body = await response.clone().json(); } catch (_) {}
      // Si el error viene de una validación de PIN secundaria (no sesión expirada), no desloguear
      if (body && body.code === 'AUTH_REQUIRED') {
        handleSessionExpired('Tu sesión expiró. Inicia sesión nuevamente.');
      }
    }

    return response;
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
    if (socket) {
      try { socket.disconnect(); } catch (_) {}
      socket = null;
    }
  }

  function closeAllModals() {
    [checkoutModal, userProfileModal, salesModal, outOfStockModal, backupPanelModal, resetAllConfirmModal]
      .forEach(m => { if (m) m.classList.remove('open'); });
  }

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
      users = data.users || [];
      if (!selectedLoginUserId && users.length > 0) {
        const lastSavedId = localStorage.getItem('caporal_user_id');
        const exists = users.find(u => u.id === lastSavedId);
        selectedLoginUserId = exists ? exists.id : users[0].id;
      }
      renderLoginUsersList();
    } catch (err) {
      loginUsersList.innerHTML = '<div class="text-center text-rose text-sm p-3">No se pudo conectar con el servidor. Recarga la página.</div>';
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
        btnLoginSubmit.disabled = false;
        btnLoginSubmit.textContent = '🔐 Ingresar al Sistema';
        return;
      }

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
    setupCurrentUserUI();
    connectAuthenticatedSocket();
    await syncStateFromServer();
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
          if (data.authenticated && data.user) {
            saveAuthSession(savedToken, data.expiresAt, data.user);
            await enterAuthenticatedApp();
            return;
          }
        } else if (res.status === 401) {
          // Solo cerrar sesión si el servidor rechaza explícitamente el token por vencido/inválido
          clearAuthSession();
          showLoginScreen();
          return;
        } else if (cachedUser) {
          // Si el servidor está despertando (502/503/504), NO pedir la clave de nuevo
          currentUser = cachedUser;
          await enterAuthenticatedApp();
          return;
        }
      } catch (err) {
        console.warn('Error temporal validando sesión (se mantiene sesión guardada):', err);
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

  // Verificar expiración de sesión cada minuto
  setInterval(() => {
    if (authToken && sessionExpiresAt && Date.now() >= sessionExpiresAt) {
      handleSessionExpired('Tu sesión de 1 día ha finalizado. Inicia sesión nuevamente.');
    }
  }, 60 * 1000);

  // ==========================================================================
  // Socket.IO Autenticado & Sincronización Persistente
  // ==========================================================================

  function connectAuthenticatedSocket() {
    if (socket) {
      try { socket.disconnect(); } catch (_) {}
      socket = null;
    }

    socket = io({
      auth: (cb) => cb({ token: authToken }),
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000
    });

    socket.on('connect', () => {
      syncStateFromServer();
    });

    socket.on('connect_error', async (err) => {
      if (err && err.message === 'AUTH_REQUIRED' && authToken) {
        // Verificar por HTTP si realmente expiró antes de sacar al usuario
        try {
          const res = await fetch('/api/auth/me', {
            headers: { 'Authorization': `Bearer ${authToken}` },
            cache: 'no-store'
          });
          if (res.status === 401) {
            handleSessionExpired('Tu sesión de 1 día expiró. Por favor vuelve a ingresar.');
          }
        } catch (_) {
          // Error temporal de red: no cerrar la sesión del dispositivo
        }
      }
    });

    socket.on('auth-expired', (data) => {
      handleSessionExpired((data && data.message) || 'Tu sesión expiró.');
    });

    socket.on('init-state', (data) => {
      applyFullState(data);
    });

    socket.on('phase-changed', (data) => {
      currentPhase = data.currentPhase;
      applyPhaseTheme(currentPhase);
      renderMenuCatalog();
      showToast(`🍽️ Menú cambiado a: ${currentPhase.toUpperCase()}`);
    });

    socket.on('table-updated', (updatedTable) => {
      applyUpdatedTable(updatedTable);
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
      if (data && data.table) {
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
      if (data.tables) {
        tables = data.tables;
        renderTablesView();
        if (activeTableId) {
          activeTableId = null;
          viewOrderDetail.style.display = 'none';
          viewTables.style.display = 'block';
          btnHeaderBack.style.display = 'none';
          headerOwnerBadge.style.display = 'none';
          headerTableTitle.textContent = 'Comandas en vivo';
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

  async function syncStateFromServer() {
    if (!authToken) return;
    try {
      const res = await authFetch('/api/state');
      if (!res.ok) return;
      const data = await res.json();
      applyFullState(data);
    } catch (err) {
      console.error('Error sincronizando estado:', err);
    }
  }

  function applyFullState(data) {
    if (!data) return;
    if (Array.isArray(data.tables)) tables = data.tables;
    if (data.menu) menu = data.menu;
    if (Array.isArray(data.users)) users = data.users;
    if (data.currentUser) currentUser = data.currentUser;
    if (data.sessionExpiresAt) sessionExpiresAt = data.sessionExpiresAt;
    if (data.currentPhase) currentPhase = data.currentPhase;
    if (Array.isArray(data.outOfStock)) outOfStock = data.outOfStock;
    if (typeof data.backupCount === 'number') backupCount = data.backupCount;

    setupCurrentUserUI();
    applyPhaseTheme(currentPhase);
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
      tables[idx] = updatedTable;
    } else {
      tables.push(updatedTable);
    }
    renderTablesView();
    if (activeTableId === updatedTable.id) {
      renderActiveTableOrder();
    }
    if (checkoutModal.classList.contains('open') && currentReceiptTableId === updatedTable.id) {
      updateReceiptCalculations();
    }
  }

  // Resincronizar cuando el celular despierta o vuelve a la pestaña
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && authToken) {
      if (sessionExpiresAt && Date.now() >= sessionExpiresAt) {
        handleSessionExpired('Tu sesión de 24 horas venció. Inicia sesión nuevamente.');
        return;
      }
      syncStateFromServer();
    }
  });

  window.addEventListener('online', () => {
    if (authToken) {
      showToast('🌐 Conexión restablecida. Sincronizando pedidos...');
      syncStateFromServer();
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
      userNameHeader.textContent = currentUser.name;
    }
    updateAdminControls();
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
            <span class="user-avatar-badge" style="background-color: ${color}; color: #0b0f19; font-weight: 800; display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 50%; font-size: 0.95rem;">
              ${initial}
            </span>
            <div>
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
      // Cerrar sesión anterior en el servidor de forma limpia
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

      saveAuthSession(data.token, data.expiresAt, data.user);
      userProfileModal.classList.remove('open');
      setupCurrentUserUI();
      connectAuthenticatedSocket();
      await syncStateFromServer();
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

  function applyPhaseTheme(phase) {
    activeCategory = 'ALL';
    searchQuery = '';
    if (menuSearchInput) menuSearchInput.value = '';
    if (btnClearMenuSearch) btnClearMenuSearch.style.display = 'none';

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
    vibrate(30);
    playBeep(650);
    const target = (currentPhase === 'desayuno') ? 'almuerzo' : 'desayuno';
    switchPhase(target);
  });

  async function switchPhase(phase) {
    try {
      const res = await authFetch('/api/phase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phase })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.currentPhase) {
          currentPhase = data.currentPhase;
          applyPhaseTheme(currentPhase);
          renderMenuCatalog();
        }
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
  // VIEW 1: RENDER TABLES (Mesero a Cargo en esquina superior derecha de tarjeta)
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
      const totalAmount = t.total || 0;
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
                <span>A cargo: ${waiter}</span>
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
  // VIEW 2: ACTIVE TABLE ORDER DETAIL & COLLABORATION ATTRIBUTION
  // ==========================================================================

  function openTableOrder(tableId) {
    vibrate(30);
    playBeep(600);
    activeTableId = tableId;
    activeCategory = 'ALL';
    searchQuery = '';
    if (menuSearchInput) menuSearchInput.value = '';
    if (btnClearMenuSearch) btnClearMenuSearch.style.display = 'none';

    viewTables.style.display = 'none';
    viewOrderDetail.style.display = 'block';
    btnHeaderBack.style.display = 'flex';

    renderActiveTableOrder();
    renderMenuCatalog();
    syncStateFromServer();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  btnHeaderBack.addEventListener('click', () => {
    vibrate(20);
    activeTableId = null;
    viewOrderDetail.style.display = 'none';
    viewTables.style.display = 'block';
    btnHeaderBack.style.display = 'none';
    headerOwnerBadge.style.display = 'none';
    headerTableTitle.textContent = 'Comandas en vivo';
    renderTablesView();
    syncStateFromServer();
  });

  function renderActiveTableOrder() {
    const table = tables.find(t => t.id === activeTableId);
    if (!table) return;

    const items = table.order || [];
    const hasOwner = Boolean(table.mesero && items.length > 0);
    const ownerName = hasOwner ? table.mesero : 'Sin asignar';
    const ownerColor = hasOwner ? (table.meseroColor || getUserColor(table.meseroId || table.mesero)) : '#64748b';
    const isHelpingOtherWaiter = Boolean(hasOwner && currentUser && table.mesero !== currentUser.name);

    headerTableTitle.textContent = `${table.name} (${table.salon === 'grande' ? 'S. Grande' : 'S. Pequeño'})`;
    orderViewTableName.textContent = table.name;
    orderViewSalonBadge.textContent = table.salon === 'grande' ? '🏛️ Salón Grande' : '🏡 Salón Pequeño';
    orderViewTotal.textContent = formatCOP(table.total || 0);

    // Mesero a cargo en esquina superior derecha (Header + Barra de Mesa)
    orderViewMesero.textContent = ownerName;
    orderViewOwnerAvatar.textContent = hasOwner ? ownerName.charAt(0).toUpperCase() : '?';
    orderViewOwnerAvatar.style.backgroundColor = ownerColor;
    orderViewHelperNote.style.display = isHelpingOtherWaiter ? 'inline-flex' : 'none';

    if (headerOwnerBadge) {
      headerOwnerBadge.style.display = 'inline-flex';
      headerOwnerName.textContent = ownerName;
      headerOwnerDot.style.backgroundColor = ownerColor;
    }

    const totalQty = items.reduce((s, it) => s + it.qty, 0);
    orderItemsCount.textContent = `${totalQty} productos`;

    if (items.length === 0) {
      orderItemsList.innerHTML = `
        <div class="text-center text-muted p-3">
          🍽️ Esta mesa no tiene productos todavía.<br>
          <span class="text-xs">Al agregar el primer plato quedarás a cargo de esta mesa.</span>
        </div>
      `;
    } else {
      orderItemsList.innerHTML = items.map(item => {
        const lineKey = item.lineId || item.id;
        const addedBy = item.addedBy || ownerName;
        const addedColor = item.addedByColor || getUserColor(item.addedById || addedBy);
        const isHelperItem = hasOwner && addedBy && addedBy !== table.mesero;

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
              <button class="qty-btn minus btn-order-minus" data-line-id="${escapeHtml(lineKey)}" data-id="${escapeHtml(item.id)}">−</button>
              <span class="qty-val">${item.qty}</span>
              <button class="qty-btn plus btn-order-plus" data-line-id="${escapeHtml(lineKey)}" data-id="${escapeHtml(item.id)}">+</button>
            </div>

            <div class="order-item-subtotal">
              ${formatCOP(item.price * item.qty)}
            </div>
          </div>
        `;
      }).join('');

      orderItemsList.querySelectorAll('.btn-order-plus').forEach(btn => {
        btn.addEventListener('click', () => {
          vibrate(20);
          playBeep(650);
          const lineId = btn.getAttribute('data-line-id');
          const itemId = btn.getAttribute('data-id');
          updateItemQty(lineId, itemId, 1);
        });
      });

      orderItemsList.querySelectorAll('.btn-order-minus').forEach(btn => {
        btn.addEventListener('click', () => {
          vibrate(20);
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

    enqueueMutation(async () => {
      try {
        const res = await authFetch(`/api/tables/${targetTableId}/item-qty`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lineId, itemId, delta })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          playBuzz();
          showToast(`❌ ${escapeHtml((data && data.error) || 'No se pudo actualizar la cantidad')}`);
          return;
        }
        if (data.table) {
          applyUpdatedTable(data.table);
        }
      } catch (err) {
        console.error(err);
        showToast('❌ Error de conexión al modificar el pedido.');
      }
    });
  }

  // ==========================================================================
  // MENU CATALOG (With Out-of-Stock handling)
  // ==========================================================================

  function renderMenuCatalog() {
    const activeMenuCategoryList = menu[currentPhase] || [];
    const allCount = activeMenuCategoryList.reduce((acc, cat) => acc + cat.items.length, 0);

    let pillsHTML = `<button class="cat-tab ${activeCategory === 'ALL' ? 'active' : ''}" data-cat-idx="-1">Todos (${allCount})</button>`;
    activeMenuCategoryList.forEach((cat, idx) => {
      const isSelected = (activeCategory === cat.category);
      pillsHTML += `
        <button class="cat-tab ${isSelected ? 'active' : ''}" data-cat-idx="${idx}">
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
          <p class="empty-catalog-text">No hay platos disponibles en esta categoría.</p>
        </div>
      `;
      return;
    }

    menuItemsGrid.innerHTML = filteredItems.map(item => {
      const isSoldOut = outOfStock.includes(item.id);
      return `
        <div class="product-add-card ${isSoldOut ? 'out-of-stock' : ''}" data-id="${item.id}" data-soldout="${isSoldOut}">
          <div class="product-add-info">
            <div class="product-add-title">${escapeHtml(item.name)}</div>
            ${item.desc ? `<div class="product-add-desc">${escapeHtml(item.desc)}</div>` : ''}
            <div class="product-add-price">${formatCOP(item.price)}</div>
          </div>
          <button class="btn-add-item btn-tap-add-catalog" data-id="${item.id}" data-name="${escapeHtml(item.name)}" data-price="${item.price}" data-soldout="${isSoldOut}">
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
          vibrate(70);
          showToast(`⚠️ ¡SE ACABÓ! "${escapeHtml(name)}" está agotado y no se puede pedir.`);
          return;
        }

        if (!e.target.closest('.btn-add-item')) {
          const btn = card.querySelector('.btn-tap-add-catalog');
          if (btn) btn.click();
        }
      });
    });

    menuItemsGrid.querySelectorAll('.btn-tap-add-catalog').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isSoldOut = btn.getAttribute('data-soldout') === 'true';
        const name = btn.getAttribute('data-name');

        if (isSoldOut) {
          playBuzz();
          vibrate(70);
          showToast(`⚠️ ¡SE ACABÓ! "${escapeHtml(name)}" está agotado y no se puede pedir.`);
          return;
        }

        vibrate(30);
        playBeep(620);
        const item = {
          id: btn.getAttribute('data-id'),
          name: name,
          price: Number(btn.getAttribute('data-price'))
        };
        addItemToActiveTable(item);
      });
    });
  }

  function addItemToActiveTable(item) {
    if (!activeTableId) return;
    const targetTableId = activeTableId;

    if (outOfStock.includes(item.id)) {
      playBuzz();
      vibrate(70);
      showToast(`⚠️ ¡SE ACABÓ! "${escapeHtml(item.name)}" está agotado.`);
      return;
    }

    enqueueMutation(async () => {
      try {
        const res = await authFetch(`/api/tables/${targetTableId}/item`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: item.id,
            name: item.name,
            price: item.price,
            qty: 1
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          playBuzz();
          showToast(`❌ ${escapeHtml((data && data.error) || 'No se pudo guardar el pedido')}`);
          return;
        }
        if (data.table) {
          applyUpdatedTable(data.table);
          const ownerNote = (currentUser && data.table.mesero && data.table.mesero !== currentUser.name)
            ? ` (apoyo a ${escapeHtml(data.table.mesero)})`
            : '';
          showToast(`✅ +1 ${escapeHtml(item.name)} guardado en ${escapeHtml(data.table.name)}${ownerNote}`);
        }
      } catch (err) {
        console.error(err);
        playBuzz();
        showToast('❌ Sin conexión: no se pudo guardar el plato. Intenta de nuevo.');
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
          <button class="btn-toggle-stock ${isOut ? 'sold-out' : 'available'}" data-id="${p.id}" data-name="${escapeHtml(p.name)}">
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
      const res = await authFetch('/api/out-of-stock/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId, itemName })
      });
      if (!res.ok) return;
      const data = await res.json();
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
    vibrate(35);
    playBeep(520);
    currentReceiptTableId = tableId;

    const table = tables.find(t => t.id === tableId);
    if (!table) return;

    receiptTableNum.textContent = table.name;
    receiptSalon.textContent = table.salon === 'grande' ? 'Salón Grande' : 'Salón Pequeño';
    receiptWaiter.textContent = table.mesero || (currentUser ? currentUser.name : 'Mesero');

    inputReceivedCash.value = '';
    displayCashChange.textContent = '$0';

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

    const received = Number(inputReceivedCash.value) || 0;
    if (received >= grandTotal && grandTotal > 0) {
      displayCashChange.textContent = formatCOP(received - grandTotal);
    } else {
      displayCashChange.textContent = '$0';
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

    let text = `🥩 *LA FONDA DEL CAPORAL*\n`;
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

    if (!confirm(`¿Confirmar cobro de ${formatCOP(grandTotal)} y liberar ${table.name}?`)) {
      return;
    }

    btnConfirmPayAndFree.disabled = true;
    try {
      const res = await authFetch(`/api/tables/${currentReceiptTableId}/close-bill`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentMethod: checkoutPaymentMethod
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        playBuzz();
        showToast(`❌ ${escapeHtml((data && data.error) || 'No se pudo cerrar la cuenta')}`);
        return;
      }

      if (data.table) {
        applyUpdatedTable(data.table);
      }
      checkoutModal.classList.remove('open');
      showToast(`✅ ${escapeHtml(table.name)} pagada, respaldada y liberada`);
      playBeep(750);

      if (activeTableId === currentReceiptTableId) {
        btnHeaderBack.click();
      }
    } catch (err) {
      console.error(err);
      showToast('❌ Error de conexión al cerrar la cuenta.');
    } finally {
      btnConfirmPayAndFree.disabled = false;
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
      const res = await authFetch('/api/sales');
      if (!res.ok) return;
      const salesList = await res.json();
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
      const res = await authFetch('/api/admin/closed-bills-backup');
      const data = await res.json();
      if (!res.ok || !data.success) {
        backupBillsList.innerHTML = `<div class="text-center text-rose p-3">${escapeHtml(data.error || 'No autorizado')}</div>`;
        return;
      }

      backupBillsCache = data.bills || [];
      backupCount = backupBillsCache.length;
      updateBackupBadge();

      backupStatTotal.textContent = formatCOP(data.totalAmount || 0);
      backupStatCount.textContent = data.count || 0;

      // Chips de resumen por método de pago y mesero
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

  if (btnOpenBackupPanel) {
    btnOpenBackupPanel.addEventListener('click', openBackupPanelModal);
  }
  if (btnOpenBackupFromSales) {
    btnOpenBackupFromSales.addEventListener('click', openBackupPanelModal);
  }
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
        const res = await authFetch('/api/admin/closed-bills-backup/reset', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          playBuzz();
          backupResetError.textContent = data.error || 'Clave incorrecta.';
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
        const res = await authFetch('/api/tables/reset-all', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        const data = await res.json();
        closeResetConfirmModal();

        if (!res.ok || !data.success) {
          showToast(`❌ ${escapeHtml((data && data.error) || 'No autorizado')}`);
          return;
        }

        if (data.tables) {
          tables = data.tables;
          renderTablesView();
          if (activeTableId) {
            activeTableId = null;
            viewOrderDetail.style.display = 'none';
            viewTables.style.display = 'block';
            btnHeaderBack.style.display = 'none';
            headerOwnerBadge.style.display = 'none';
            headerTableTitle.textContent = 'Comandas en vivo';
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

  // Iniciar verificación de sesión al cargar
  bootstrapAuth();

})();
