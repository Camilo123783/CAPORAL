const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const QRCode = require('qrcode');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'DELETE']
  }
});

const PORT = process.env.PORT || 3000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 1 día (24 horas)
const AUTH_SECRET = process.env.AUTH_SECRET || 'caporal-fonda-del-caporal-auth-secret-2026-v1';

// Directorio de datos (soporta variable DATA_DIR para discos persistentes en hosting)
const SEED_DIR = path.join(__dirname, 'data');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : SEED_DIR;

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const TABLES_FILE = path.join(DATA_DIR, 'tables.json');
const MENU_FILE = path.join(DATA_DIR, 'menu.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SALES_FILE = path.join(DATA_DIR, 'sales.json');
const BACKUP_FILE = path.join(DATA_DIR, 'closed_bills_backup.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const OUT_OF_STOCK_FILE = path.join(DATA_DIR, 'outOfStock.json');
const LINKED_ITEMS_FILE = path.join(DATA_DIR, 'linkedItems.json');
const PHASE_FILE = path.join(DATA_DIR, 'phase.json');

// Copiar archivos semilla si se usa un DATA_DIR externo vacío
function ensureSeedFile(filename) {
  const target = path.join(DATA_DIR, filename);
  const seed = path.join(SEED_DIR, filename);
  if (!fs.existsSync(target) && fs.existsSync(seed) && target !== seed) {
    try {
      fs.copyFileSync(seed, target);
    } catch (err) {
      console.error(`Error copiando semilla ${filename}:`, err);
    }
  }
}

['tables.json', 'menu.json', 'users.json', 'sales.json', 'outOfStock.json', 'linkedItems.json', 'phase.json'].forEach(ensureSeedFile);

app.use(cors());
app.use(express.json());

// Evitar caché HTTP en todas las rutas de API (crítico para celulares y persistencia)
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

// ==========================================================================
// Persistencia Atómica y Segura con Recuperación Automática (.bak)
// ==========================================================================

function readJSONSafe(file, fallback = []) {
  const candidates = [file, `${file}.bak`];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const raw = fs.readFileSync(candidate, 'utf8');
        if (raw && raw.trim().length > 0) {
          const parsed = JSON.parse(raw);
          if (candidate !== file) {
            console.warn(`⚠️ Recuperado ${path.basename(file)} desde respaldo .bak`);
            writeJSONAtomic(file, parsed);
          }
          return parsed;
        }
      }
    } catch (err) {
      console.error(`Error leyendo ${candidate}:`, err.message);
    }
  }
  return fallback;
}

function writeJSONAtomic(file, data) {
  const payload = JSON.stringify(data, null, 2);
  const tmpFile = `${file}.tmp.${process.pid}.${Date.now()}`;
  const bakFile = `${file}.bak`;

  try {
    // Guardar copia de respaldo del archivo anterior válido antes de reemplazar
    if (fs.existsSync(file)) {
      try {
        const existing = fs.readFileSync(file, 'utf8');
        if (existing && existing.trim().length > 0) {
          JSON.parse(existing); // Validar que no esté corrupto antes de respaldar
          fs.writeFileSync(bakFile, existing, 'utf8');
        }
      } catch (_) {}
    }

    // Escribir y sincronizar al disco en archivo temporal
    const fd = fs.openSync(tmpFile, 'w');
    try {
      fs.writeSync(fd, payload, 0, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    // Reemplazo atómico (con fallback seguro en Windows ante bloqueos momentáneos)
    try {
      fs.renameSync(tmpFile, file);
    } catch (renameErr) {
      fs.copyFileSync(tmpFile, file);
      try { fs.unlinkSync(tmpFile); } catch (_) {}
    }
    return true;
  } catch (err) {
    console.error(`❌ Error crítico guardando ${file}:`, err);
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch (_) {}
    return false;
  }
}

// ==========================================================================
// Estado en Memoria Sincronizado con Disco
// ==========================================================================

let menu = readJSONSafe(MENU_FILE, { desayuno: [], almuerzo: [] });
let users = readJSONSafe(USERS_FILE, [
  { id: 'u1', name: 'Camilo', role: 'admin', color: '#f59e0b', icon: '', pin: '456' },
  { id: 'u2', name: 'Cristian (Jefe de meseros)', role: 'mesero', color: '#10b981', icon: '', pin: '456' },
  { id: 'u3', name: 'Ivan (Dario)', role: 'mesero', color: '#38bdf8', icon: '', pin: '456' },
  { id: 'u4', name: 'Mauricio (MegaMente)', role: 'mesero', color: '#ec4899', icon: '', pin: '456' },
  { id: 'u5', name: 'Lorena', role: 'mesero', color: '#a855f7', icon: '', pin: '456' }
]);

// Asegurar rol admin en Camilo, clave por defecto 456 y nombre actualizado de u2
users = users.map(u => {
  const isCamilo = u.id === 'u1' || (u.name && u.name.trim().toLowerCase().includes('camilo'));
  let name = u.name;
  if (u.id === 'u2' && name && name.includes('Alejito')) {
    name = 'Cristian (Jefe de meseros)';
  }
  return {
    ...u,
    name,
    role: isCamilo ? 'admin' : (u.role || 'mesero'),
    pin: u.pin ? String(u.pin) : '456'
  };
});

let linkedItems = readJSONSafe(LINKED_ITEMS_FILE, {});
let outOfStock = readJSONSafe(OUT_OF_STOCK_FILE, []);
let sales = readJSONSafe(SALES_FILE, []);
let currentPhase = readJSONSafe(PHASE_FILE, { currentPhase: 'almuerzo' }).currentPhase || 'almuerzo';

// Respaldo oculto de cuentas cerradas del día (SOLO CAMILO)
let closedBillsBackup = readJSONSafe(BACKUP_FILE, {
  bills: [],
  lastResetAt: null,
  lastResetBy: null
});
if (Array.isArray(closedBillsBackup)) {
  closedBillsBackup = { bills: closedBillsBackup, lastResetAt: null, lastResetBy: null };
}
if (!Array.isArray(closedBillsBackup.bills)) {
  closedBillsBackup.bills = [];
}
if (!fs.existsSync(BACKUP_FILE)) {
  writeJSONAtomic(BACKUP_FILE, closedBillsBackup);
}

// Normalizar mesas cargadas desde disco y asegurar integridad de pedidos existentes
function normalizeTables(rawTables) {
  let list = Array.isArray(rawTables) ? rawTables : [];
  if (list.length === 0) {
    const seedTables = readJSONSafe(path.join(SEED_DIR, 'tables.json'), []);
    list = Array.isArray(seedTables) ? seedTables : [];
  }
  return list.map(t => {
    const rawOrder = Array.isArray(t.order) ? t.order : [];
    const normalizedOrder = rawOrder
      .filter(it => it && Number(it.qty) > 0)
      .map((it, idx) => {
        const addedBy = it.addedBy || t.mesero || 'Mesero';
        const matchedUser = users.find(u => u.id === it.addedById || u.name === addedBy);
        const addedById = it.addedById || (matchedUser ? matchedUser.id : 'legacy');
        const lineId = it.lineId || `${it.id || 'item-' + idx}__${addedById}`;
        return {
          ...it,
          lineId,
          price: Number(it.price) || 0,
          qty: Number(it.qty) || 1,
          addedBy,
          addedById,
          addedByColor: it.addedByColor || (matchedUser ? matchedUser.color : '#f59e0b')
        };
      });

    const hasItems = normalizedOrder.length > 0;
    const ownerName = hasItems ? (t.mesero || normalizedOrder[0].addedBy || 'Mesero') : null;
    const ownerUser = ownerName ? users.find(u => u.id === t.meseroId || u.name === ownerName) : null;

    return {
      ...t,
      status: hasItems ? 'busy' : 'free',
      order: normalizedOrder,
      mesero: ownerName,
      meseroId: hasItems ? (t.meseroId || (ownerUser ? ownerUser.id : null)) : null,
      meseroColor: hasItems ? (t.meseroColor || (ownerUser ? ownerUser.color : '#f59e0b')) : null,
      openedAt: hasItems ? (t.openedAt || new Date().toISOString()) : null,
      notes: hasItems ? (t.notes || '') : '',
      tipPercent: hasItems ? (Number(t.tipPercent) || 0) : 0
    };
  });
}

let tables = normalizeTables(readJSONSafe(TABLES_FILE, []));
writeJSONAtomic(TABLES_FILE, tables);

// Sesiones activas (duración 24 horas) persistidas en disco
let sessions = readJSONSafe(SESSIONS_FILE, {});
if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) {
  sessions = {};
}

function purgeExpiredSessions() {
  const now = Date.now();
  let changed = false;
  for (const token of Object.keys(sessions)) {
    if (!sessions[token] || !sessions[token].expiresAt || sessions[token].expiresAt <= now) {
      delete sessions[token];
      changed = true;
    }
  }
  if (changed) {
    writeJSONAtomic(SESSIONS_FILE, sessions);
  }
}
purgeExpiredSessions();
setInterval(purgeExpiredSessions, 15 * 60 * 1000);

// ==========================================================================
// Helpers de Autenticación, Permisos y Cálculos
// ==========================================================================

function isAdminUser(user) {
  if (!user) return false;
  return (
    user.role === 'admin' ||
    user.id === 'u1' ||
    (user.name && user.name.trim().toLowerCase().includes('camilo'))
  );
}

function toSafeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    name: u.name,
    role: isAdminUser(u) ? 'admin' : 'mesero',
    color: u.color || '#f59e0b',
    icon: u.icon || '',
    isAdmin: isAdminUser(u)
  };
}

// Tokens revocados explícitamente al hacer "Cerrar Sesión"
const revokedTokenIds = new Set();

function parseCookieHeader(cookieHeader, name) {
  if (!cookieHeader) return null;
  const parts = String(cookieHeader).split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function signSessionToken(userId, createdAt, expiresAt) {
  const payload = {
    u: userId,
    iat: createdAt,
    exp: expiresAt,
    jti: crypto.randomBytes(8).toString('hex')
  };
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(b64).digest('base64url');
  return `cap1.${b64}.${sig}`;
}

function verifySignedToken(token) {
  if (!token || typeof token !== 'string' || !token.startsWith('cap1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, b64, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', AUTH_SECRET).update(b64).digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (!payload || !payload.u || !payload.exp || payload.exp <= Date.now()) {
      return null;
    }
    if (payload.jti && revokedTokenIds.has(payload.jti)) {
      return null;
    }
    const userObj = users.find(u => u.id === payload.u);
    if (!userObj) return null;
    return {
      token,
      jti: payload.jti || null,
      createdAt: payload.iat || Date.now(),
      expiresAt: payload.exp,
      user: toSafeUser(userObj)
    };
  } catch (_) {
    return null;
  }
}

function extractToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.headers['x-auth-token']) {
    return String(req.headers['x-auth-token']).trim();
  }
  const cookieToken = parseCookieHeader(req.headers.cookie, 'caporal_session');
  if (cookieToken) {
    return cookieToken;
  }
  return null;
}

function getValidSession(token) {
  if (!token) return null;

  // 1. Verificar token firmado sin estado (sobrevive reinicios, sleep de hosting y múltiples instancias)
  const signed = verifySignedToken(token);
  if (signed) return signed;

  // 2. Fallback por compatibilidad con sesiones previas en disco
  if (!sessions[token]) return null;
  const session = sessions[token];
  if (!session.expiresAt || session.expiresAt <= Date.now()) {
    delete sessions[token];
    writeJSONAtomic(SESSIONS_FILE, sessions);
    return null;
  }
  const userObj = users.find(u => u.id === session.userId);
  if (!userObj) return null;
  return {
    token,
    expiresAt: session.expiresAt,
    createdAt: session.createdAt,
    user: toSafeUser(userObj)
  };
}

function requireAuth(req, res, next) {
  const token = extractToken(req);
  const valid = getValidSession(token);
  if (!valid) {
    return res.status(401).json({
      error: 'Sesión requerida o expirada. Inicia sesión nuevamente.',
      code: 'AUTH_REQUIRED'
    });
  }
  req.authSession = valid;
  req.authUser = valid.user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.authUser || !isAdminUser(req.authUser)) {
    return res.status(403).json({
      error: 'Acceso denegado. Solo el administrador Camilo puede realizar esta acción.',
      code: 'ADMIN_ONLY'
    });
  }
  next();
}

function getTableTotal(order) {
  const total = (order || []).reduce((sum, item) => sum + (Number(item.price) * Number(item.qty)), 0);
  return { subtotal: total, total };
}

function getTableWithTotals(table) {
  return {
    ...table,
    ...getTableTotal(table.order)
  };
}

function getAllTablesWithTotals() {
  return tables.map(getTableWithTotals);
}

function emitToAdmins(eventName, payload) {
  for (const [, s] of io.sockets.sockets) {
    if (s.authUser && isAdminUser(s.authUser)) {
      s.emit(eventName, payload);
    }
  }
}

function getNetworkIp() {
  const interfaces = os.networkInterfaces();
  let fallbackIp = null;

  for (const name of Object.keys(interfaces)) {
    const isVirtual = /virtual|vbox|vmware|docker|loopback|pseudo/i.test(name);
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        if (iface.address.startsWith('192.168.56.')) continue;
        if (/wi-fi|wlan|wireless/i.test(name)) {
          return iface.address;
        }
        if (!isVirtual && !fallbackIp) {
          fallbackIp = iface.address;
        }
      }
    }
  }
  return fallbackIp || 'localhost';
}

// ==========================================================================
// Lógica Central de Pedidos (Persistencia + Mesero a Cargo + Colaboración)
// ==========================================================================

function addItemToTable(table, payload, authUser) {
  const { id, name, price, qty = 1, notes = '' } = payload;
  const itemId = id || ('item-' + Date.now());
  const addQty = Math.max(1, Number(qty) || 1);
  const now = new Date().toISOString();

  if (outOfStock.includes(itemId)) {
    return { error: `El producto "${name}" está agotado y no se puede pedir.`, status: 400 };
  }

  const waiterName = authUser.name;
  const waiterId = authUser.id;
  const waiterColor = authUser.color || '#f59e0b';
  const lineId = `${itemId}__${waiterId}`;

  // Mantener separado el plato si lo agregó un mesero diferente al que ya pidió el mismo plato
  const existing = table.order.find(it =>
    it.lineId === lineId ||
    (it.id === itemId && (it.addedById ? it.addedById === waiterId : it.addedBy === waiterName))
  );

  if (existing) {
    existing.qty += addQty;
    if (notes) existing.notes = notes;
    existing.updatedBy = waiterName;
    existing.updatedAt = now;
  } else {
    table.order.push({
      lineId,
      id: itemId,
      name,
      price: Number(price),
      qty: addQty,
      notes: notes || '',
      addedBy: waiterName,
      addedById: waiterId,
      addedByColor: waiterColor,
      addedAt: now
    });
  }

  // REGLA DE COLABORACIÓN:
  // Si la mesa estaba libre (sin mesero asignado), el que abre queda a cargo.
  // Si YA tiene un mesero a cargo (Mesero 1) y otro mesero (Mesero 2) ayuda agregando un plato,
  // la mesa SE MANTIENE a cargo del Mesero 1 y el plato queda marcado como agregado por Mesero 2.
  const hadOwner = Boolean(table.mesero && table.status === 'busy');
  table.status = 'busy';
  if (!table.openedAt) {
    table.openedAt = now;
  }
  if (!hadOwner || !table.mesero) {
    table.mesero = waiterName;
    table.meseroId = waiterId;
    table.meseroColor = waiterColor;
  }
  table.updatedAt = now;

  const saved = writeJSONAtomic(TABLES_FILE, tables);
  if (!saved) {
    return { error: 'No se pudo guardar el pedido en el servidor.', status: 500 };
  }

  const updatedTable = getTableWithTotals(table);
  io.emit('table-updated', updatedTable);
  return { success: true, table: updatedTable };
}

function updateTableItemQty(table, { lineId, itemId, delta }, authUser) {
  const numDelta = Number(delta);
  if (!numDelta || isNaN(numDelta)) {
    return { error: 'Delta de cantidad inválido', status: 400 };
  }

  let itemIndex = -1;
  if (lineId) {
    itemIndex = table.order.findIndex(it => it.lineId === lineId);
  }
  if (itemIndex === -1 && itemId) {
    itemIndex = table.order.findIndex(it => it.id === itemId);
  }
  if (itemIndex === -1) {
    return { error: 'Ítem no encontrado en la mesa', status: 404 };
  }

  const now = new Date().toISOString();
  table.order[itemIndex].qty += numDelta;
  table.order[itemIndex].updatedBy = authUser.name;
  table.order[itemIndex].updatedAt = now;

  if (table.order[itemIndex].qty <= 0) {
    table.order.splice(itemIndex, 1);
  }

  if (table.order.length === 0) {
    table.status = 'free';
    table.openedAt = null;
    table.mesero = null;
    table.meseroId = null;
    table.meseroColor = null;
    table.notes = '';
    table.tipPercent = 0;
  }
  table.updatedAt = now;

  const saved = writeJSONAtomic(TABLES_FILE, tables);
  if (!saved) {
    return { error: 'Error guardando la actualización en disco.', status: 500 };
  }

  const updatedTable = getTableWithTotals(table);
  io.emit('table-updated', updatedTable);
  return { success: true, table: updatedTable };
}

function resetActiveDay(authUser) {
  tables.forEach(t => {
    t.status = 'free';
    t.order = [];
    t.mesero = null;
    t.meseroId = null;
    t.meseroColor = null;
    t.openedAt = null;
    t.notes = '';
    t.tipPercent = 0;
    t.updatedAt = new Date().toISOString();
  });
  writeJSONAtomic(TABLES_FILE, tables);

  // Reiniciar caja visible del día (NO toca closedBillsBackup — el respaldo oculto queda intacto)
  sales = [];
  writeJSONAtomic(SALES_FILE, sales);

  // Restablecer productos agotados
  outOfStock = [];
  writeJSONAtomic(OUT_OF_STOCK_FILE, outOfStock);

  const tablesWithTotals = getAllTablesWithTotals();

  io.emit('all-tables-reset', {
    tables: tablesWithTotals,
    sales: [],
    outOfStock: [],
    resetBy: authUser.name
  });

  io.emit('out-of-stock-changed', {
    outOfStock: [],
    itemName: 'Todos los productos',
    isOut: false,
    isReset: true
  });

  return tablesWithTotals;
}

// ==========================================================================
// RUTAS DE AUTENTICACIÓN (Públicas)
// ==========================================================================

// Lista pública de usuarios (sin PIN) para la pantalla de inicio de sesión
app.get('/api/auth/users', (req, res) => {
  res.json({
    appName: 'LA FONDA DEL CAPORAL',
    users: users.map(toSafeUser)
  });
});

// Inicio de sesión con usuario + clave (duración 1 día / 24h)
app.post('/api/auth/login', (req, res) => {
  const { userId, pin } = req.body || {};
  if (!userId || pin === undefined || pin === null || String(pin).trim() === '') {
    return res.status(400).json({ error: 'Selecciona un usuario e ingresa la clave.' });
  }

  const user = users.find(u => u.id === userId);
  if (!user) {
    return res.status(404).json({ error: 'Usuario no encontrado.' });
  }

  const expectedPin = String(user.pin || '456').trim();
  if (String(pin).trim() !== expectedPin) {
    return res.status(401).json({ error: 'Clave incorrecta. Intenta de nuevo.' });
  }

  purgeExpiredSessions();

  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const token = signSessionToken(user.id, now, expiresAt);

  // Guardar también cookie de 24 horas en el navegador del dispositivo
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    'Set-Cookie',
    `caporal_session=${encodeURIComponent(token)}; Max-Age=${maxAgeSec}; Path=/; SameSite=Lax`
  );

  res.json({
    success: true,
    token,
    expiresAt,
    ttlMs: SESSION_TTL_MS,
    user: toSafeUser(user)
  });
});

// Verificar sesión activa
app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({
    authenticated: true,
    user: req.authUser,
    expiresAt: req.authSession.expiresAt
  });
});

// Cerrar sesión
app.post('/api/auth/logout', (req, res) => {
  const token = extractToken(req);
  if (token) {
    const verified = verifySignedToken(token);
    if (verified && verified.jti) {
      revokedTokenIds.add(verified.jti);
    }
    if (sessions[token]) {
      delete sessions[token];
      writeJSONAtomic(SESSIONS_FILE, sessions);
    }
  }
  res.setHeader('Set-Cookie', 'caporal_session=; Max-Age=0; Path=/; SameSite=Lax');
  res.json({ success: true });
});

// ==========================================================================
// REST APIs PROTEGIDAS (Requieren Sesión Válida)
// ==========================================================================

app.get('/api/state', requireAuth, (req, res) => {
  const payload = {
    appName: 'LA FONDA DEL CAPORAL',
    tables: getAllTablesWithTotals(),
    menu,
    users: users.map(toSafeUser),
    currentUser: req.authUser,
    sessionExpiresAt: req.authSession.expiresAt,
    currentPhase,
    outOfStock,
    activeTime: new Date().toLocaleTimeString('es-CO')
  };

  if (isAdminUser(req.authUser)) {
    payload.backupCount = closedBillsBackup.bills.length;
  }

  res.json(payload);
});

app.get('/api/out-of-stock', requireAuth, (req, res) => {
  res.json(outOfStock);
});

app.post('/api/out-of-stock/toggle', requireAuth, (req, res) => {
  const { itemId, itemName } = req.body;
  if (!itemId) return res.status(400).json({ error: 'itemId requerido' });

  const idx = outOfStock.indexOf(itemId);
  let isOut = false;
  const itemsToUpdate = [itemId];

  if (linkedItems && linkedItems[itemId]) {
    linkedItems[itemId].forEach(linkedId => {
      if (!itemsToUpdate.includes(linkedId)) {
        itemsToUpdate.push(linkedId);
      }
    });
  }

  if (idx !== -1) {
    itemsToUpdate.forEach(id => {
      const p = outOfStock.indexOf(id);
      if (p !== -1) outOfStock.splice(p, 1);
    });
    isOut = false;
  } else {
    itemsToUpdate.forEach(id => {
      if (!outOfStock.includes(id)) outOfStock.push(id);
    });
    isOut = true;
  }
  writeJSONAtomic(OUT_OF_STOCK_FILE, outOfStock);

  io.emit('out-of-stock-changed', {
    outOfStock,
    itemId,
    itemName: itemName || 'Producto',
    linkedAffected: itemsToUpdate.filter(id => id !== itemId),
    isOut
  });

  res.json({ success: true, outOfStock, isOut, itemsToUpdate });
});

app.get('/api/info', requireAuth, async (req, res) => {
  const ip = getNetworkIp();
  const networkUrl = `http://${ip}:${PORT}`;
  let qrDataUrl = '';
  try {
    qrDataUrl = await QRCode.toDataURL(networkUrl, {
      margin: 2,
      width: 280,
      color: { dark: '#0f172a', light: '#ffffff' }
    });
  } catch (err) {}

  res.json({
    appName: 'LA FONDA DEL CAPORAL',
    ip,
    port: PORT,
    networkUrl,
    qrDataUrl
  });
});

// Phase switch API (100% Manual: Desayuno <-> Almuerzo)
app.post('/api/phase', requireAuth, (req, res) => {
  const { phase } = req.body;
  if (phase === 'desayuno' || phase === 'almuerzo') {
    currentPhase = phase;
  } else {
    currentPhase = (currentPhase === 'desayuno') ? 'almuerzo' : 'desayuno';
  }
  writeJSONAtomic(PHASE_FILE, { currentPhase });
  io.emit('phase-changed', { currentPhase });
  res.json({ success: true, currentPhase });
});

app.post('/api/phase/toggle', requireAuth, (req, res) => {
  currentPhase = (currentPhase === 'desayuno') ? 'almuerzo' : 'desayuno';
  writeJSONAtomic(PHASE_FILE, { currentPhase });
  io.emit('phase-changed', { currentPhase });
  res.json({ success: true, currentPhase });
});

// Agregar / Actualizar ítem en Mesa
app.post('/api/tables/:id/item', requireAuth, (req, res) => {
  const tableId = parseInt(req.params.id, 10);
  const table = tables.find(t => t.id === tableId);
  if (!table) return res.status(404).json({ error: 'Mesa no encontrada' });

  const { name, price } = req.body || {};
  if (!name || price === undefined) {
    return res.status(400).json({ error: 'Nombre y precio son requeridos' });
  }

  const result = addItemToTable(table, req.body, req.authUser);
  if (result.error) {
    return res.status(result.status || 400).json({ error: result.error });
  }

  res.json(result);
});

// Actualizar cantidad de ítem en Mesa (+1 / -1 / eliminar)
app.post('/api/tables/:id/item-qty', requireAuth, (req, res) => {
  const tableId = parseInt(req.params.id, 10);
  const table = tables.find(t => t.id === tableId);
  if (!table) return res.status(404).json({ error: 'Mesa no encontrada' });

  const result = updateTableItemQty(table, req.body || {}, req.authUser);
  if (result.error) {
    return res.status(result.status || 400).json({ error: result.error });
  }

  res.json(result);
});

// Actualizar notas / configuración de Mesa
app.put('/api/tables/:id/settings', requireAuth, (req, res) => {
  const tableId = parseInt(req.params.id, 10);
  const table = tables.find(t => t.id === tableId);
  if (!table) return res.status(404).json({ error: 'Mesa no encontrada' });

  const { tipPercent, notes } = req.body || {};
  if (tipPercent !== undefined) table.tipPercent = Number(tipPercent);
  if (notes !== undefined) table.notes = notes;
  table.updatedAt = new Date().toISOString();

  writeJSONAtomic(TABLES_FILE, tables);

  const updatedTable = getTableWithTotals(table);
  io.emit('table-updated', updatedTable);
  res.json({ success: true, table: updatedTable });
});

// Cerrar Cuenta, Guardar en Ventas + Respaldo Oculto y Liberar Mesa
app.post('/api/tables/:id/close-bill', requireAuth, (req, res) => {
  const tableId = parseInt(req.params.id, 10);
  const table = tables.find(t => t.id === tableId);
  if (!table) return res.status(404).json({ error: 'Mesa no encontrada' });

  if (!table.order || table.order.length === 0) {
    return res.status(400).json({ error: 'Esta mesa no tiene productos para cobrar.' });
  }

  const { paymentMethod = 'Efectivo' } = req.body || {};
  const total = table.order.reduce((sum, item) => sum + (Number(item.price) * Number(item.qty)), 0);
  const ownerName = table.mesero || req.authUser.name;
  const helpers = Array.from(new Set(
    table.order
      .map(it => it.addedBy)
      .filter(name => name && name !== ownerName)
  ));

  const saleRecord = {
    id: 'sale-' + Date.now() + '-' + crypto.randomBytes(2).toString('hex'),
    tableId: table.id,
    tableName: table.name,
    salon: table.salon,
    order: JSON.parse(JSON.stringify(table.order)),
    total,
    paymentMethod,
    mesero: ownerName,
    meseroId: table.meseroId || req.authUser.id,
    helpers,
    closedBy: req.authUser.name,
    closedById: req.authUser.id,
    openedAt: table.openedAt,
    closedAt: new Date().toISOString()
  };

  // 1. Guardar en ventas visibles del día
  sales.unshift(saleRecord);
  writeJSONAtomic(SALES_FILE, sales);

  // 2. Guardar copia protegida en el PANEL OCULTO DE RESPALDO (solo reiniciable por Camilo)
  closedBillsBackup.bills.unshift(JSON.parse(JSON.stringify(saleRecord)));
  writeJSONAtomic(BACKUP_FILE, closedBillsBackup);

  // 3. Liberar mesa solo después de persistir las ventas y el respaldo
  table.status = 'free';
  table.order = [];
  table.mesero = null;
  table.meseroId = null;
  table.meseroColor = null;
  table.openedAt = null;
  table.notes = '';
  table.tipPercent = 0;
  table.updatedAt = new Date().toISOString();

  writeJSONAtomic(TABLES_FILE, tables);

  const updatedTable = { ...table, subtotal: 0, tip: 0, total: 0 };
  io.emit('table-updated', updatedTable);
  io.emit('bill-closed', { sale: saleRecord, table: updatedTable });
  emitToAdmins('backup-updated', {
    backupCount: closedBillsBackup.bills.length,
    latestSale: saleRecord
  });

  res.json({ success: true, sale: saleRecord, table: updatedTable });
});

// Historial de Ventas del Día
app.get('/api/sales', requireAuth, (req, res) => {
  res.json(sales);
});

// Reiniciar Mesas, Ventas Visibles y Agotados (Solo Admin CAMILO - NO borra el respaldo oculto)
app.post('/api/tables/reset-all', requireAuth, requireAdmin, (req, res) => {
  const tablesWithTotals = resetActiveDay(req.authUser);
  res.json({
    success: true,
    tables: tablesWithTotals,
    sales: [],
    outOfStock: [],
    backupPreserved: true,
    backupCount: closedBillsBackup.bills.length
  });
});

// ==========================================================================
// PANEL OCULTO DE RESPALDO DE CUENTAS CERRADAS (EXCLUSIVO ADMIN CAMILO)
// ==========================================================================

app.get('/api/admin/closed-bills-backup', requireAuth, requireAdmin, (req, res) => {
  const bills = closedBillsBackup.bills || [];
  const totalAmount = bills.reduce((sum, b) => sum + (Number(b.total) || 0), 0);

  const byPayment = {};
  const byWaiter = {};

  bills.forEach(b => {
    const pm = b.paymentMethod || 'Efectivo';
    byPayment[pm] = (byPayment[pm] || 0) + (Number(b.total) || 0);

    const w = b.mesero || 'Sin asignar';
    if (!byWaiter[w]) {
      byWaiter[w] = { count: 0, total: 0 };
    }
    byWaiter[w].count += 1;
    byWaiter[w].total += (Number(b.total) || 0);
  });

  res.json({
    success: true,
    bills,
    count: bills.length,
    totalAmount,
    byPayment,
    byWaiter,
    lastResetAt: closedBillsBackup.lastResetAt,
    lastResetBy: closedBillsBackup.lastResetBy
  });
});

app.post('/api/admin/closed-bills-backup/reset', requireAuth, requireAdmin, (req, res) => {
  const { pin } = req.body || {};
  const adminRecord = users.find(u => u.id === req.authUser.id);
  const expectedPin = String((adminRecord && adminRecord.pin) || '456').trim();

  if (!pin || String(pin).trim() !== expectedPin) {
    return res.status(401).json({
      error: 'Clave incorrecta. Debes ingresar tu clave de administrador (Camilo) para reiniciar el respaldo.'
    });
  }

  const previousCount = closedBillsBackup.bills.length;
  closedBillsBackup = {
    bills: [],
    lastResetAt: new Date().toISOString(),
    lastResetBy: req.authUser.name
  };
  writeJSONAtomic(BACKUP_FILE, closedBillsBackup);

  emitToAdmins('backup-updated', {
    backupCount: 0,
    resetBy: req.authUser.name,
    wasReset: true
  });

  res.json({
    success: true,
    clearedCount: previousCount,
    lastResetAt: closedBillsBackup.lastResetAt,
    lastResetBy: closedBillsBackup.lastResetBy
  });
});

// ==========================================================================
// Socket.IO Autenticado en Tiempo Real
// ==========================================================================

io.use((socket, next) => {
  const token = (socket.handshake.auth && socket.handshake.auth.token) ||
                (socket.handshake.headers && socket.handshake.headers['x-auth-token']) ||
                parseCookieHeader(socket.handshake.headers && socket.handshake.headers.cookie, 'caporal_session');
  const valid = getValidSession(token);
  if (!valid) {
    return next(new Error('AUTH_REQUIRED'));
  }
  socket.authToken = token;
  socket.authUser = valid.user;
  socket.sessionExpiresAt = valid.expiresAt;
  next();
});

function verifySocketActive(socket) {
  const valid = getValidSession(socket.authToken);
  if (!valid) {
    socket.emit('auth-expired', { message: 'Tu sesión de 24 horas ha expirado. Inicia sesión nuevamente.' });
    socket.disconnect(true);
    return null;
  }
  socket.authUser = valid.user;
  return valid.user;
}

io.on('connection', (socket) => {
  const authUser = verifySocketActive(socket);
  if (!authUser) return;

  const initPayload = {
    tables: getAllTablesWithTotals(),
    menu,
    users: users.map(toSafeUser),
    currentUser: authUser,
    sessionExpiresAt: socket.sessionExpiresAt,
    currentPhase,
    outOfStock
  };
  if (isAdminUser(authUser)) {
    initPayload.backupCount = closedBillsBackup.bills.length;
  }

  socket.emit('init-state', initPayload);

  socket.on('switch-phase', (data) => {
    if (!verifySocketActive(socket)) return;
    if (data && (data.phase === 'desayuno' || data.phase === 'almuerzo')) {
      currentPhase = data.phase;
    } else {
      currentPhase = (currentPhase === 'desayuno') ? 'almuerzo' : 'desayuno';
    }
    writeJSONAtomic(PHASE_FILE, { currentPhase });
    io.emit('phase-changed', { currentPhase });
  });

  socket.on('table-add-item', (data) => {
    const user = verifySocketActive(socket);
    if (!user || !data || !data.item) return;
    const table = tables.find(t => t.id === Number(data.tableId));
    if (!table) return;

    addItemToTable(table, {
      id: data.item.id,
      name: data.item.name,
      price: data.item.price,
      qty: data.qty || 1,
      notes: data.notes || ''
    }, user);
  });

  socket.on('table-qty-change', (data) => {
    const user = verifySocketActive(socket);
    if (!user || !data) return;
    const table = tables.find(t => t.id === Number(data.tableId));
    if (!table) return;

    updateTableItemQty(table, {
      lineId: data.lineId,
      itemId: data.itemId,
      delta: data.delta
    }, user);
  });

  socket.on('reset-all-tables', () => {
    const user = verifySocketActive(socket);
    if (!user || !isAdminUser(user)) return;
    resetActiveDay(user);
  });
});

// Start Server
server.listen(PORT, async () => {
  const ip = getNetworkIp();
  const localUrl = `http://localhost:${PORT}`;
  const networkUrl = `http://${ip}:${PORT}`;

  console.log('\n======================================================');
  console.log('       LA FONDA DEL CAPORAL - SISTEMA DE COMANDAS      ');
  console.log('======================================================');
  console.log(`💻 Computadora: ${localUrl}`);
  console.log(`📱 Celular:     ${networkUrl}`);
  console.log(`💾 Datos en:    ${DATA_DIR}`);
  console.log(`⏰ Fase actual: ${currentPhase.toUpperCase()} (Manual)`);
  console.log(`🔐 Acceso:      Inicio de sesión obligatorio (24 horas)`);
  console.log('------------------------------------------------------');
  try {
    const qr = await QRCode.toString(networkUrl, { type: 'terminal', small: true });
    console.log(qr);
  } catch (e) {}
  console.log('======================================================\n');
});
