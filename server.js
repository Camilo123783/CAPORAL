const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const crypto = require("crypto");
const zlib = require("zlib");
const fs = require("fs");
const path = require("path");
const os = require("os");
const QRCode = require("qrcode");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST", "PUT", "DELETE"],
  },
});

const PORT = process.env.PORT || 3000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 1 día (24 horas)
const AUTH_SECRET =
  process.env.AUTH_SECRET || "caporal-fonda-del-caporal-auth-secret-2026-v1";
const IS_SERVERLESS = Boolean(
  process.env.VERCEL ||
  process.env.AWS_LAMBDA_FUNCTION_NAME ||
  process.env.NETLIFY,
);

// ==========================================================================
// Detección Automática de Directorio Escribible (Local / VPS / Vercel /tmp)
// ==========================================================================

const SEED_DIR = path.join(__dirname, "data");

function isDirectoryWritable(dirPath) {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    const probe = path.join(
      dirPath,
      `.write_probe_${process.pid}_${Date.now()}`,
    );
    fs.writeFileSync(probe, "ok", "utf8");
    fs.unlinkSync(probe);
    return true;
  } catch (_) {
    return false;
  }
}

function resolveWritableDataDir() {
  if (process.env.DATA_DIR) {
    const customDir = path.resolve(process.env.DATA_DIR);
    if (isDirectoryWritable(customDir)) return customDir;
  }
  if (!IS_SERVERLESS && isDirectoryWritable(SEED_DIR)) {
    return SEED_DIR;
  }
  const tmpFallback = path.join(os.tmpdir(), "caporal-data");
  if (isDirectoryWritable(tmpFallback)) {
    return tmpFallback;
  }
  return SEED_DIR;
}

const DATA_DIR = resolveWritableDataDir();

const TABLES_FILE = path.join(DATA_DIR, "tables.json");
const MENU_FILE = path.join(DATA_DIR, "menu.json");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const SALES_FILE = path.join(DATA_DIR, "sales.json");
const BACKUP_FILE = path.join(DATA_DIR, "closed_bills_backup.json");
const SESSIONS_FILE = path.join(DATA_DIR, "sessions.json");
const OUT_OF_STOCK_FILE = path.join(DATA_DIR, "outOfStock.json");
const LINKED_ITEMS_FILE = path.join(DATA_DIR, "linkedItems.json");
const PHASE_FILE = path.join(DATA_DIR, "phase.json");
const META_FILE = path.join(DATA_DIR, "meta.json");

function ensureSeedFile(filename) {
  const target = path.join(DATA_DIR, filename);
  const seed = path.join(SEED_DIR, filename);
  if (!fs.existsSync(target) && fs.existsSync(seed) && target !== seed) {
    try {
      fs.copyFileSync(seed, target);
    } catch (err) {
      console.warn(`Aviso copiando semilla ${filename}:`, err.message);
    }
  }
}

[
  "tables.json",
  "menu.json",
  "users.json",
  "sales.json",
  "outOfStock.json",
  "linkedItems.json",
  "phase.json",
].forEach(ensureSeedFile);

app.use(cors());
app.use(express.json({ limit: "2mb" }));

// Desactivar caché HTTP en todas las rutas de API
app.use("/api", (req, res, next) => {
  res.setHeader(
    "Cache-Control",
    "no-store, no-cache, must-revalidate, proxy-revalidate",
  );
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  next();
});

app.use(express.static(path.join(__dirname, "public")));

// ==========================================================================
// Persistencia Atómica Tolerante a Fallos (Nunca bloquea pedidos en memoria)
// ==========================================================================

function readJSONSafe(file, fallback = []) {
  const seedEquivalent = path.join(SEED_DIR, path.basename(file));
  const candidates = [file, `${file}.bak`];
  if (seedEquivalent !== file) {
    candidates.push(seedEquivalent);
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const raw = fs.readFileSync(candidate, "utf8");
        if (raw && raw.trim().length > 0) {
          return JSON.parse(raw);
        }
      }
    } catch (err) {
      console.warn(`Aviso leyendo ${candidate}:`, err.message);
    }
  }
  return fallback;
}

function writeJSONAtomic(file, data) {
  const payload = JSON.stringify(data, null, 2);
  const tmpFile = `${file}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  const bakFile = `${file}.bak`;

  try {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    if (fs.existsSync(file)) {
      try {
        const existing = fs.readFileSync(file, "utf8");
        if (existing && existing.trim().length > 0) {
          JSON.parse(existing);
          fs.writeFileSync(bakFile, existing, "utf8");
        }
      } catch (_) {}
    }

    const fd = fs.openSync(tmpFile, "w");
    try {
      fs.writeSync(fd, payload, 0, "utf8");
      // fsync es opcional: algunos sistemas de archivos cloud/virtuales lanzan EINVAL/EPERM
      try {
        fs.fsyncSync(fd);
      } catch (_) {}
    } finally {
      fs.closeSync(fd);
    }

    try {
      fs.renameSync(tmpFile, file);
    } catch (_) {
      fs.copyFileSync(tmpFile, file);
      try {
        fs.unlinkSync(tmpFile);
      } catch (__) {}
    }
    return true;
  } catch (err) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch (_) {}
    // Último intento directo o en os.tmpdir() sin bloquear la operación en memoria
    try {
      fs.writeFileSync(file, payload, "utf8");
      return true;
    } catch (err2) {
      console.warn(
        `⚠️ No se pudo escribir en disco (${path.basename(file)}): ${err2.message}. Se mantiene en memoria y respaldo firmado.`,
      );
      return false;
    }
  }
}

// ==========================================================================
// Estado en Memoria + Control de Versiones e Idempotencia
// ==========================================================================

let serverMeta = readJSONSafe(META_FILE, {
  resetEpoch: 0,
  backupResetEpoch: 0,
  phaseRev: 1,
  stockRev: 1,
});
if (
  !serverMeta ||
  typeof serverMeta !== "object" ||
  Array.isArray(serverMeta)
) {
  serverMeta = { resetEpoch: 0, backupResetEpoch: 0, phaseRev: 1, stockRev: 1 };
}

// Registro de operaciones procesadas (evita duplicados por doble clic o reintentos de red)
const processedOpIds = new Map(); // opId -> timestamp

function cleanOldOpIds() {
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const [k, ts] of processedOpIds.entries()) {
    if (ts < cutoff) processedOpIds.delete(k);
  }
}
setInterval(cleanOldOpIds, 5 * 60 * 1000).unref();

let menu = readJSONSafe(
  path.join(SEED_DIR, "menu.json"),
  readJSONSafe(MENU_FILE, { desayuno: [], almuerzo: [] }),
);
const DEFAULT_USERS = [
  {
    id: "u1",
    name: "Camilo (Admin)",
    role: "admin",
    color: "#f59e0b",
    icon: "",
    pin: "xx",
  },
  {
    id: "u2",
    name: "Cristian (Jefe de meseros)",
    role: "mesero",
    color: "#10b981",
    icon: "",
    pin: "69",
  },
  {
    id: "u3",
    name: "Ivan (Dario)",
    role: "mesero",
    color: "#38bdf8",
    icon: "",
    pin: "iv",
  },
  {
    id: "u4",
    name: "Mauricio (MegaMente)",
    role: "mesero",
    color: "#ec4899",
    icon: "",
    pin: "mm",
  },
  {
    id: "u5",
    name: "Lorena (MotoMami)",
    role: "mesero",
    color: "#a855f7",
    icon: "",
    pin: "lo",
  },
];
let users = readJSONSafe(
  path.join(SEED_DIR, "users.json"),
  readJSONSafe(USERS_FILE, DEFAULT_USERS),
);

users = users.map((u) => {
  const def = DEFAULT_USERS.find((d) => d.id === u.id);
  const isCamilo =
    u.id === "u1" || (u.name && u.name.trim().toLowerCase().includes("camilo"));
  let name = u.name;
  if (u.id === "u1" && name === "Camilo") {
    name = "Camilo (Admin)";
  }
  if (u.id === "u2" && name && name.includes("Alejito")) {
    name = "Cristian (Jefe de meseros)";
  }
  if (u.id === "u5" && name === "Lorena") {
    name = "Lorena (MotoMami)";
  }
  return {
    ...u,
    name: name || (def && def.name) || "Usuario",
    role: isCamilo ? "admin" : u.role || "mesero",
    pin: u.pin ? String(u.pin) : (def && def.pin) || "456",
  };
});

let linkedItems = readJSONSafe(
  path.join(SEED_DIR, "linkedItems.json"),
  readJSONSafe(LINKED_ITEMS_FILE, {}),
);
let outOfStock = readJSONSafe(OUT_OF_STOCK_FILE, []);
if (!Array.isArray(outOfStock)) outOfStock = [];

let sales = readJSONSafe(SALES_FILE, []);
if (!Array.isArray(sales)) sales = [];

let currentPhase =
  readJSONSafe(PHASE_FILE, { currentPhase: "almuerzo" }).currentPhase ||
  "almuerzo";

let closedBillsBackup = readJSONSafe(BACKUP_FILE, {
  bills: [],
  lastResetAt: null,
  lastResetBy: null,
});
if (Array.isArray(closedBillsBackup)) {
  closedBillsBackup = {
    bills: closedBillsBackup,
    lastResetAt: null,
    lastResetBy: null,
  };
}
if (!Array.isArray(closedBillsBackup.bills)) {
  closedBillsBackup.bills = [];
}

function normalizeTables(rawTables) {
  let list = Array.isArray(rawTables) ? rawTables : [];
  if (list.length === 0) {
    const seedTables = readJSONSafe(path.join(SEED_DIR, "tables.json"), []);
    list = Array.isArray(seedTables) ? seedTables : [];
  }
  return list.map((t) => {
    const rawOrder = Array.isArray(t.order) ? t.order : [];
    const normalizedOrder = rawOrder
      .filter((it) => it && Number(it.qty) > 0)
      .map((it, idx) => {
        let addedBy = it.addedBy || t.mesero || "Mesero";
        if (addedBy.includes("Alejito")) addedBy = "Cristian (Jefe de meseros)";
        const matchedUser = users.find(
          (u) => u.id === it.addedById || u.name === addedBy,
        );
        const addedById =
          it.addedById || (matchedUser ? matchedUser.id : "legacy");
        const lineId = it.lineId || `${it.id || "item-" + idx}__${addedById}`;
        return {
          ...it,
          lineId,
          price: Number(it.price) || 0,
          qty: Number(it.qty) || 1,
          addedBy: matchedUser ? matchedUser.name : addedBy,
          addedById,
          addedByColor:
            it.addedByColor || (matchedUser ? matchedUser.color : "#f59e0b"),
        };
      });

    const hasItems = normalizedOrder.length > 0;
    let rawOwner = hasItems
      ? t.mesero || normalizedOrder[0].addedBy || null
      : null;
    if (rawOwner && rawOwner.includes("Alejito"))
      rawOwner = "Cristian (Jefe de meseros)";
    const ownerUser = rawOwner
      ? users.find((u) => u.id === t.meseroId || u.name === rawOwner)
      : null;
    const ownerName = hasItems ? (ownerUser ? ownerUser.name : rawOwner) : null;

    return {
      id: Number(t.id),
      salon: t.salon,
      name: t.name,
      status: hasItems ? "busy" : "free",
      order: normalizedOrder,
      mesero: ownerName,
      meseroId: hasItems
        ? t.meseroId || (ownerUser ? ownerUser.id : null)
        : null,
      meseroColor: hasItems
        ? t.meseroColor || (ownerUser ? ownerUser.color : "#f59e0b")
        : null,
      openedAt: hasItems ? t.openedAt || new Date().toISOString() : null,
      lastClosedAt: t.lastClosedAt || null,
      updatedAt: t.updatedAt || null,
      updatedAtMs:
        Number(t.updatedAtMs) ||
        (t.updatedAt ? Date.parse(t.updatedAt) : 0) ||
        0,
      revision: Number(t.revision) || (hasItems ? 1 : 0),
      notes: hasItems ? t.notes || "" : "",
      tipPercent: hasItems ? Number(t.tipPercent) || 0 : 0,
    };
  });
}

let tables = normalizeTables(readJSONSafe(TABLES_FILE, []));
writeJSONAtomic(TABLES_FILE, tables);
writeJSONAtomic(BACKUP_FILE, closedBillsBackup);
writeJSONAtomic(META_FILE, serverMeta);

let sessions = readJSONSafe(SESSIONS_FILE, {});
if (!sessions || typeof sessions !== "object" || Array.isArray(sessions)) {
  sessions = {};
}

// ==========================================================================
// Token de Estado Firmado (Recuperación Automática ante Cold-Starts Cloud)
// ==========================================================================

function createSignedStateToken() {
  try {
    const activeOrTouchedTables = tables
      .filter(
        (t) =>
          (t.revision || 0) > 0 ||
          (t.status === "busy" && t.order && t.order.length > 0),
      )
      .map((t) => ({
        id: t.id,
        status: t.status,
        order: t.order,
        mesero: t.mesero,
        meseroId: t.meseroId,
        meseroColor: t.meseroColor,
        openedAt: t.openedAt,
        lastClosedAt: t.lastClosedAt || null,
        updatedAt: t.updatedAt || null,
        updatedAtMs: t.updatedAtMs || 0,
        revision: t.revision || 0,
        notes: t.notes || "",
      }));

    const snapshot = {
      resetEpoch: serverMeta.resetEpoch || 0,
      backupResetEpoch: serverMeta.backupResetEpoch || 0,
      phaseRev: serverMeta.phaseRev || 1,
      currentPhase,
      stockRev: serverMeta.stockRev || 1,
      outOfStock,
      tables: activeOrTouchedTables,
      sales: sales.slice(0, 120),
      backup: (closedBillsBackup.bills || []).slice(0, 180),
      backupLastResetAt: closedBillsBackup.lastResetAt || null,
      backupLastResetBy: closedBillsBackup.lastResetBy || null,
    };

    const compressed = zlib.deflateRawSync(
      Buffer.from(JSON.stringify(snapshot), "utf8"),
    );
    const b64 = compressed.toString("base64url");
    const sig = crypto
      .createHmac("sha256", AUTH_SECRET)
      .update(`st1.${b64}`)
      .digest("base64url");
    return `st1.${b64}.${sig}`;
  } catch (err) {
    console.warn("Aviso generando stateToken:", err.message);
    return null;
  }
}

function reconcileClientStateProof(stateProof) {
  if (
    !stateProof ||
    typeof stateProof !== "string" ||
    !stateProof.startsWith("st1.")
  ) {
    return false;
  }
  const parts = stateProof.split(".");
  if (parts.length !== 3) return false;
  const [, b64, sig] = parts;

  const expectedSig = crypto
    .createHmac("sha256", AUTH_SECRET)
    .update(`st1.${b64}`)
    .digest("base64url");
  const sigBuf = Buffer.from(sig, "utf8");
  const expBuf = Buffer.from(expectedSig, "utf8");
  if (
    sigBuf.length !== expBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expBuf)
  ) {
    return false;
  }

  let incoming = null;
  try {
    const raw = zlib
      .inflateRawSync(Buffer.from(b64, "base64url"))
      .toString("utf8");
    incoming = JSON.parse(raw);
  } catch (_) {
    return false;
  }
  if (!incoming || typeof incoming !== "object") return false;

  let changedTables = false;
  let changedSales = false;
  let changedBackup = false;
  let changedMeta = false;

  // 1. Reconciliar época de reinicio general
  const incResetEpoch = Number(incoming.resetEpoch) || 0;
  if (incResetEpoch > (serverMeta.resetEpoch || 0)) {
    serverMeta.resetEpoch = incResetEpoch;
    changedMeta = true;

    tables.forEach((t) => {
      if ((t.updatedAtMs || 0) <= incResetEpoch) {
        t.status = "free";
        t.order = [];
        t.mesero = null;
        t.meseroId = null;
        t.meseroColor = null;
        t.openedAt = null;
        t.notes = "";
        t.tipPercent = 0;
        t.updatedAtMs = incResetEpoch;
        changedTables = true;
      }
    });

    const prevLen = sales.length;
    sales = sales.filter((s) => (Date.parse(s.closedAt) || 0) > incResetEpoch);
    if (sales.length !== prevLen) changedSales = true;
  }

  // 2. Reconciliar época de reinicio del respaldo oculto (Camilo)
  const incBackupEpoch = Number(incoming.backupResetEpoch) || 0;
  if (incBackupEpoch > (serverMeta.backupResetEpoch || 0)) {
    serverMeta.backupResetEpoch = incBackupEpoch;
    closedBillsBackup.lastResetAt =
      incoming.backupLastResetAt || new Date(incBackupEpoch).toISOString();
    closedBillsBackup.lastResetBy = incoming.backupLastResetBy || "Camilo";
    closedBillsBackup.bills = (closedBillsBackup.bills || []).filter(
      (b) => (Date.parse(b.closedAt) || 0) > incBackupEpoch,
    );
    changedBackup = true;
    changedMeta = true;
  }

  // 3. Reconciliar fase y agotados
  if (
    (Number(incoming.phaseRev) || 0) > (serverMeta.phaseRev || 0) &&
    incoming.currentPhase
  ) {
    currentPhase = incoming.currentPhase;
    serverMeta.phaseRev = Number(incoming.phaseRev);
    writeJSONAtomic(PHASE_FILE, { currentPhase });
    changedMeta = true;
  }

  if (
    (Number(incoming.stockRev) || 0) > (serverMeta.stockRev || 0) &&
    Array.isArray(incoming.outOfStock)
  ) {
    outOfStock = incoming.outOfStock;
    serverMeta.stockRev = Number(incoming.stockRev);
    writeJSONAtomic(OUT_OF_STOCK_FILE, outOfStock);
    changedMeta = true;
  }

  // 4. Reconciliar cuentas cerradas en respaldo oculto y ventas
  if (Array.isArray(incoming.backup)) {
    for (const b of incoming.backup) {
      if (!b || !b.id) continue;
      const closedMs = Date.parse(b.closedAt) || 0;
      if (closedMs <= (serverMeta.backupResetEpoch || 0)) continue;
      if (!closedBillsBackup.bills.some((existing) => existing.id === b.id)) {
        closedBillsBackup.bills.push(b);
        changedBackup = true;
      }
    }
    if (changedBackup) {
      closedBillsBackup.bills.sort(
        (a, b) => (Date.parse(b.closedAt) || 0) - (Date.parse(a.closedAt) || 0),
      );
    }
  }

  if (Array.isArray(incoming.sales)) {
    for (const s of incoming.sales) {
      if (!s || !s.id) continue;
      const closedMs = Date.parse(s.closedAt) || 0;
      if (closedMs <= (serverMeta.resetEpoch || 0)) continue;
      if (!sales.some((existing) => existing.id === s.id)) {
        sales.push(s);
        changedSales = true;
      }
    }
    if (changedSales) {
      sales.sort(
        (a, b) => (Date.parse(b.closedAt) || 0) - (Date.parse(a.closedAt) || 0),
      );
    }
  }

  // 5. Reconciliar mesas activas por número de revisión (sin revivir cuentas ya cerradas)
  if (Array.isArray(incoming.tables)) {
    for (const incT of incoming.tables) {
      if (!incT || typeof incT.id !== "number") continue;
      const srvT = tables.find((t) => t.id === incT.id);
      if (!srvT) continue;

      const incRev = Number(incT.revision) || 0;
      const srvRev = Number(srvT.revision) || 0;
      const incUpdMs =
        Number(incT.updatedAtMs) ||
        (incT.updatedAt ? Date.parse(incT.updatedAt) : 0) ||
        0;

      if (
        incT.status === "busy" &&
        incUpdMs > 0 &&
        incUpdMs <= (serverMeta.resetEpoch || 0)
      ) {
        continue;
      }

      if (incRev > srvRev) {
        // Verificar que esta apertura de mesa no haya sido ya cerrada en el respaldo
        const wasClosedAlready =
          incT.status === "busy" &&
          incT.openedAt &&
          closedBillsBackup.bills.some(
            (b) => b.tableId === incT.id && b.openedAt === incT.openedAt,
          );
        if (wasClosedAlready) continue;

        const hasItems =
          incT.status === "busy" &&
          Array.isArray(incT.order) &&
          incT.order.length > 0;

        // Preservar platos agregados más recientemente en este contenedor (en caso de multi-instancia serverless)
        let mergedOrder = hasItems
          ? JSON.parse(JSON.stringify(incT.order))
          : [];
        if (
          hasItems &&
          srvT.status === "busy" &&
          Array.isArray(srvT.order) &&
          incUpdMs > 0
        ) {
          for (const srvItem of srvT.order) {
            const itemAddedMs = srvItem.addedAt
              ? Date.parse(srvItem.addedAt)
              : 0;
            if (
              itemAddedMs > incUpdMs &&
              !mergedOrder.some((m) => m.lineId === srvItem.lineId)
            ) {
              mergedOrder.push(srvItem);
            }
          }
        }

        const mergedExtra = hasItems && mergedOrder.length > incT.order.length;
        srvT.status = hasItems ? "busy" : "free";
        srvT.order = mergedOrder;
        srvT.mesero = hasItems
          ? srvT.mesero || incT.mesero || mergedOrder[0].addedBy || null
          : null;
        srvT.meseroId = hasItems
          ? srvT.meseroId || incT.meseroId || null
          : null;
        srvT.meseroColor = hasItems
          ? srvT.meseroColor || incT.meseroColor || "#f59e0b"
          : null;
        srvT.openedAt = hasItems ? srvT.openedAt || incT.openedAt : null;
        srvT.lastClosedAt = incT.lastClosedAt || srvT.lastClosedAt || null;
        srvT.updatedAt = mergedExtra
          ? new Date().toISOString()
          : incT.updatedAt || new Date().toISOString();
        srvT.updatedAtMs = mergedExtra ? Date.now() : incUpdMs || Date.now();
        srvT.revision = mergedExtra ? incRev + 1 : incRev;
        srvT.notes = hasItems ? incT.notes || "" : "";
        changedTables = true;
      }
    }
  }

  if (changedTables) writeJSONAtomic(TABLES_FILE, tables);
  if (changedSales) writeJSONAtomic(SALES_FILE, sales);
  if (changedBackup) writeJSONAtomic(BACKUP_FILE, closedBillsBackup);
  if (changedMeta) writeJSONAtomic(META_FILE, serverMeta);

  return changedTables || changedSales || changedBackup || changedMeta;
}

// ==========================================================================
// Autenticación y Sesiones de 24 Horas (Firmadas sin Estado)
// ==========================================================================

const revokedTokenIds = new Set();

function isAdminUser(user) {
  if (!user) return false;
  return (
    user.role === "admin" ||
    user.id === "u1" ||
    (user.name && user.name.trim().toLowerCase().includes("camilo"))
  );
}

function toSafeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    name: u.name,
    role: isAdminUser(u) ? "admin" : "mesero",
    color: u.color || "#f59e0b",
    icon: u.icon || "",
    isAdmin: isAdminUser(u),
  };
}

function parseCookieHeader(cookieHeader, name) {
  if (!cookieHeader) return null;
  const parts = String(cookieHeader).split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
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
    jti: crypto.randomBytes(8).toString("hex"),
  };
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = crypto
    .createHmac("sha256", AUTH_SECRET)
    .update(b64)
    .digest("base64url");
  return `cap1.${b64}.${sig}`;
}

function verifySignedToken(token) {
  if (!token || typeof token !== "string" || !token.startsWith("cap1."))
    return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [, b64, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", AUTH_SECRET)
    .update(b64)
    .digest("base64url");

  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    sigBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
    if (!payload || !payload.u || !payload.exp || payload.exp <= Date.now()) {
      return null;
    }
    if (payload.jti && revokedTokenIds.has(payload.jti)) {
      return null;
    }
    const userObj = users.find((u) => u.id === payload.u);
    if (!userObj) return null;
    return {
      token,
      jti: payload.jti || null,
      createdAt: payload.iat || Date.now(),
      expiresAt: payload.exp,
      user: toSafeUser(userObj),
    };
  } catch (_) {
    return null;
  }
}

function extractToken(req) {
  const authHeader = req.headers.authorization || "";
  if (authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  if (req.headers["x-auth-token"]) {
    return String(req.headers["x-auth-token"]).trim();
  }
  const cookieToken = parseCookieHeader(req.headers.cookie, "caporal_session");
  if (cookieToken) {
    return cookieToken;
  }
  return null;
}

function getValidSession(token) {
  if (!token) return null;
  const signed = verifySignedToken(token);
  if (signed) return signed;

  if (!sessions[token]) return null;
  const session = sessions[token];
  if (!session.expiresAt || session.expiresAt <= Date.now()) {
    delete sessions[token];
    writeJSONAtomic(SESSIONS_FILE, sessions);
    return null;
  }
  const userObj = users.find((u) => u.id === session.userId);
  if (!userObj) return null;
  return {
    token,
    expiresAt: session.expiresAt,
    createdAt: session.createdAt,
    user: toSafeUser(userObj),
  };
}

function requireAuth(req, res, next) {
  const token = extractToken(req);
  const valid = getValidSession(token);
  if (!valid) {
    return res.status(401).json({
      error: "Sesión requerida o expirada. Inicia sesión nuevamente.",
      code: "AUTH_REQUIRED",
    });
  }
  req.authSession = valid;
  req.authUser = valid.user;

  // Reconciliar automáticamente estado firmado si viene en el cuerpo de la petición
  if (req.body && req.body.stateProof) {
    reconcileClientStateProof(req.body.stateProof);
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.authUser || !isAdminUser(req.authUser)) {
    return res.status(403).json({
      error:
        "Acceso denegado. Solo el administrador Camilo puede realizar esta acción.",
      code: "ADMIN_ONLY",
    });
  }
  next();
}

function getTableTotal(order) {
  const total = (order || []).reduce(
    (sum, item) => sum + Number(item.price) * Number(item.qty),
    0,
  );
  return { subtotal: total, total };
}

function getTableWithTotals(table) {
  return {
    ...table,
    ...getTableTotal(table.order),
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
      if (iface.family === "IPv4" && !iface.internal) {
        if (iface.address.startsWith("192.168.56.")) continue;
        if (/wi-fi|wlan|wireless/i.test(name)) {
          return iface.address;
        }
        if (!isVirtual && !fallbackIp) {
          fallbackIp = iface.address;
        }
      }
    }
  }
  return fallbackIp || "localhost";
}

// ==========================================================================
// Lógica Central de Pedidos (Idempotente + Mesero a Cargo Automático)
// ==========================================================================

function addItemToTable(table, payload, authUser) {
  const { id, name, price, qty = 1, notes = "", opId } = payload;

  // Idempotencia: si esta operación exacta ya se procesó (ej. reintento de red), no duplicar
  if (opId && processedOpIds.has(opId)) {
    return {
      success: true,
      deduplicated: true,
      table: getTableWithTotals(table),
      stateToken: createSignedStateToken(),
    };
  }

  const itemId = id || "item-" + Date.now();
  const addQty = Math.max(1, Number(qty) || 1);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();

  if (outOfStock.includes(itemId)) {
    return {
      error: `El producto "${name}" está agotado y no se puede pedir.`,
      status: 400,
    };
  }

  const waiterName = authUser.name;
  const waiterId = authUser.id;
  const waiterColor = authUser.color || "#f59e0b";
  const lineId = `${itemId}__${waiterId}`;

  // Determinar si la mesa estaba libre (0 productos activos) ANTES de agregar este primer plato
  const wasTableEmpty =
    !table.order || table.order.length === 0 || table.status !== "busy";

  const existing = table.order.find(
    (it) =>
      it.lineId === lineId ||
      (it.id === itemId &&
        (it.addedById ? it.addedById === waiterId : it.addedBy === waiterName)),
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
      notes: notes || "",
      addedBy: waiterName,
      addedById: waiterId,
      addedByColor: waiterColor,
      addedAt: now,
    });
  }

  // REGLA DE MESERO A CARGO:
  // El mesero que asigna el PRIMER producto a la mesa queda automáticamente a cargo
  // durante toda la cuenta activa hasta que la cuenta se cierre (o quede vacía).
  table.status = "busy";
  if (wasTableEmpty || !table.openedAt) {
    table.openedAt = now;
  }
  if (wasTableEmpty || !table.mesero) {
    table.mesero = waiterName;
    table.meseroId = waiterId;
    table.meseroColor = waiterColor;
  }

  table.updatedAt = now;
  table.updatedAtMs = nowMs;
  table.revision = (Number(table.revision) || 0) + 1;

  if (opId) {
    processedOpIds.set(opId, nowMs);
  }

  writeJSONAtomic(TABLES_FILE, tables);

  const updatedTable = getTableWithTotals(table);
  const stateToken = createSignedStateToken();
  io.emit("table-updated", updatedTable);

  return { success: true, table: updatedTable, stateToken };
}

function updateTableItemQty(table, { lineId, itemId, delta, opId }, authUser) {
  if (opId && processedOpIds.has(opId)) {
    return {
      success: true,
      deduplicated: true,
      table: getTableWithTotals(table),
      stateToken: createSignedStateToken(),
    };
  }

  const numDelta = Number(delta);
  if (!numDelta || isNaN(numDelta)) {
    return { error: "Delta de cantidad inválido", status: 400 };
  }

  let itemIndex = -1;
  if (lineId) {
    itemIndex = table.order.findIndex((it) => it.lineId === lineId);
  }
  if (itemIndex === -1 && itemId) {
    itemIndex = table.order.findIndex((it) => it.id === itemId);
  }
  if (itemIndex === -1) {
    return { error: "Ítem no encontrado en la mesa", status: 404 };
  }

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();

  table.order[itemIndex].qty += numDelta;
  table.order[itemIndex].updatedBy = authUser.name;
  table.order[itemIndex].updatedAt = now;

  if (table.order[itemIndex].qty <= 0) {
    table.order.splice(itemIndex, 1);
  }

  // Si se eliminaron todos los productos, liberar la mesa y su mesero a cargo
  if (table.order.length === 0) {
    table.status = "free";
    table.openedAt = null;
    table.mesero = null;
    table.meseroId = null;
    table.meseroColor = null;
    table.notes = "";
    table.tipPercent = 0;
  }

  table.updatedAt = now;
  table.updatedAtMs = nowMs;
  table.revision = (Number(table.revision) || 0) + 1;

  if (opId) {
    processedOpIds.set(opId, nowMs);
  }

  writeJSONAtomic(TABLES_FILE, tables);

  const updatedTable = getTableWithTotals(table);
  const stateToken = createSignedStateToken();
  io.emit("table-updated", updatedTable);

  return { success: true, table: updatedTable, stateToken };
}

function resetActiveDay(authUser) {
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();

  serverMeta.resetEpoch = nowMs;
  serverMeta.stockRev = (serverMeta.stockRev || 1) + 1;
  writeJSONAtomic(META_FILE, serverMeta);

  tables.forEach((t) => {
    t.status = "free";
    t.order = [];
    t.mesero = null;
    t.meseroId = null;
    t.meseroColor = null;
    t.openedAt = null;
    t.notes = "";
    t.tipPercent = 0;
    t.updatedAt = now;
    t.updatedAtMs = nowMs;
    t.revision = (Number(t.revision) || 0) + 1;
  });
  writeJSONAtomic(TABLES_FILE, tables);

  sales = [];
  writeJSONAtomic(SALES_FILE, sales);

  outOfStock = [];
  writeJSONAtomic(OUT_OF_STOCK_FILE, outOfStock);

  const tablesWithTotals = getAllTablesWithTotals();

  io.emit("all-tables-reset", {
    resetEpoch: serverMeta.resetEpoch || 0,
    tables: tablesWithTotals,
    sales: [],
    outOfStock: [],
    resetBy: authUser.name,
  });

  io.emit("out-of-stock-changed", {
    outOfStock: [],
    itemName: "Todos los productos",
    isOut: false,
    isReset: true,
  });

  return tablesWithTotals;
}

// ==========================================================================
// RUTAS DE AUTENTICACIÓN (Públicas)
// ==========================================================================

app.get("/api/auth/users", (req, res) => {
  res.json({
    appName: "LA FONDA DEL CAPORAL",
    realtimeMode: IS_SERVERLESS ? "poll" : "socket",
    users: users.map(toSafeUser),
  });
});

app.post("/api/auth/login", (req, res) => {
  const { userId, pin } = req.body || {};
  if (
    !userId ||
    pin === undefined ||
    pin === null ||
    String(pin).trim() === ""
  ) {
    return res
      .status(400)
      .json({ error: "Selecciona un usuario e ingresa la clave." });
  }

  const user = users.find((u) => u.id === userId);
  if (!user) {
    return res.status(404).json({ error: "Usuario no encontrado." });
  }

  const expectedPin = String(user.pin || "")
    .trim()
    .toLowerCase();
  if (String(pin).trim().toLowerCase() !== expectedPin) {
    return res
      .status(401)
      .json({ error: "Clave incorrecta. Intenta de nuevo." });
  }

  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const token = signSessionToken(user.id, now, expiresAt);

  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    "Set-Cookie",
    `caporal_session=${encodeURIComponent(token)}; Max-Age=${maxAgeSec}; Path=/; SameSite=Lax`,
  );

  res.json({
    success: true,
    token,
    expiresAt,
    ttlMs: SESSION_TTL_MS,
    realtimeMode: IS_SERVERLESS ? "poll" : "socket",
    user: toSafeUser(user),
  });
});

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({
    authenticated: true,
    user: req.authUser,
    expiresAt: req.authSession.expiresAt,
    realtimeMode: IS_SERVERLESS ? "poll" : "socket",
  });
});

app.post("/api/auth/logout", (req, res) => {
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
  res.setHeader(
    "Set-Cookie",
    "caporal_session=; Max-Age=0; Path=/; SameSite=Lax",
  );
  res.json({ success: true });
});

// ==========================================================================
// REST APIs PROTEGIDAS (Requieren Sesión Válida)
// ==========================================================================

function buildFullStatePayload(authUser, authSession) {
  const payload = {
    appName: "LA FONDA DEL CAPORAL",
    realtimeMode: IS_SERVERLESS ? "poll" : "socket",
    resetEpoch: serverMeta.resetEpoch || 0,
    backupResetEpoch: serverMeta.backupResetEpoch || 0,
    tables: getAllTablesWithTotals(),
    menu,
    users: users.map(toSafeUser),
    currentUser: authUser,
    sessionExpiresAt: authSession.expiresAt,
    currentPhase,
    outOfStock,
    stateToken: createSignedStateToken(),
    activeTime: new Date().toLocaleTimeString("es-CO"),
  };

  if (isAdminUser(authUser)) {
    payload.backupCount = closedBillsBackup.bills.length;
  }
  return payload;
}

app.get("/api/state", requireAuth, (req, res) => {
  res.json(buildFullStatePayload(req.authUser, req.authSession));
});

// Endpoint de sincronización/reconciliación con prueba de estado firmada
app.post("/api/state/sync", requireAuth, (req, res) => {
  res.json(buildFullStatePayload(req.authUser, req.authSession));
});

app.get("/api/out-of-stock", requireAuth, (req, res) => {
  res.json(outOfStock);
});

app.post("/api/out-of-stock/toggle", requireAuth, (req, res) => {
  const { itemId, itemName } = req.body || {};
  if (!itemId) return res.status(400).json({ error: "itemId requerido" });

  const idx = outOfStock.indexOf(itemId);
  let isOut = false;
  const itemsToUpdate = [itemId];

  if (linkedItems && linkedItems[itemId]) {
    linkedItems[itemId].forEach((linkedId) => {
      if (!itemsToUpdate.includes(linkedId)) {
        itemsToUpdate.push(linkedId);
      }
    });
  }

  if (idx !== -1) {
    itemsToUpdate.forEach((id) => {
      const p = outOfStock.indexOf(id);
      if (p !== -1) outOfStock.splice(p, 1);
    });
    isOut = false;
  } else {
    itemsToUpdate.forEach((id) => {
      if (!outOfStock.includes(id)) outOfStock.push(id);
    });
    isOut = true;
  }

  serverMeta.stockRev = (serverMeta.stockRev || 1) + 1;
  writeJSONAtomic(OUT_OF_STOCK_FILE, outOfStock);
  writeJSONAtomic(META_FILE, serverMeta);

  io.emit("out-of-stock-changed", {
    outOfStock,
    itemId,
    itemName: itemName || "Producto",
    linkedAffected: itemsToUpdate.filter((id) => id !== itemId),
    isOut,
  });

  res.json({
    success: true,
    outOfStock,
    isOut,
    itemsToUpdate,
    stateToken: createSignedStateToken(),
  });
});

app.get("/api/info", requireAuth, async (req, res) => {
  const ip = getNetworkIp();
  const networkUrl = `http://${ip}:${PORT}`;
  let qrDataUrl = "";
  try {
    qrDataUrl = await QRCode.toDataURL(networkUrl, {
      margin: 2,
      width: 280,
      color: { dark: "#0f172a", light: "#ffffff" },
    });
  } catch (err) {}

  res.json({
    appName: "LA FONDA DEL CAPORAL",
    ip,
    port: PORT,
    networkUrl,
    qrDataUrl,
  });
});

app.post("/api/phase", requireAuth, (req, res) => {
  const { phase } = req.body || {};
  if (phase === "desayuno" || phase === "almuerzo") {
    currentPhase = phase;
  } else {
    currentPhase = currentPhase === "desayuno" ? "almuerzo" : "desayuno";
  }
  serverMeta.phaseRev = (serverMeta.phaseRev || 1) + 1;
  writeJSONAtomic(PHASE_FILE, { currentPhase });
  writeJSONAtomic(META_FILE, serverMeta);
  io.emit("phase-changed", { currentPhase });
  res.json({
    success: true,
    currentPhase,
    stateToken: createSignedStateToken(),
  });
});

app.post("/api/phase/toggle", requireAuth, (req, res) => {
  currentPhase = currentPhase === "desayuno" ? "almuerzo" : "desayuno";
  serverMeta.phaseRev = (serverMeta.phaseRev || 1) + 1;
  writeJSONAtomic(PHASE_FILE, { currentPhase });
  writeJSONAtomic(META_FILE, serverMeta);
  io.emit("phase-changed", { currentPhase });
  res.json({
    success: true,
    currentPhase,
    stateToken: createSignedStateToken(),
  });
});

app.post("/api/tables/:id/item", requireAuth, (req, res) => {
  const tableId = parseInt(req.params.id, 10);
  const table = tables.find((t) => t.id === tableId);
  if (!table) return res.status(404).json({ error: "Mesa no encontrada" });

  const { name, price } = req.body || {};
  if (!name || price === undefined) {
    return res.status(400).json({ error: "Nombre y precio son requeridos" });
  }

  const result = addItemToTable(table, req.body, req.authUser);
  if (result.error) {
    return res.status(result.status || 400).json({ error: result.error });
  }

  res.json(result);
});

app.post("/api/tables/:id/item-qty", requireAuth, (req, res) => {
  const tableId = parseInt(req.params.id, 10);
  const table = tables.find((t) => t.id === tableId);
  if (!table) return res.status(404).json({ error: "Mesa no encontrada" });

  const result = updateTableItemQty(table, req.body || {}, req.authUser);
  if (result.error) {
    return res.status(result.status || 400).json({ error: result.error });
  }

  res.json(result);
});

app.put("/api/tables/:id/settings", requireAuth, (req, res) => {
  const tableId = parseInt(req.params.id, 10);
  const table = tables.find((t) => t.id === tableId);
  if (!table) return res.status(404).json({ error: "Mesa no encontrada" });

  const { tipPercent, notes } = req.body || {};
  if (tipPercent !== undefined) table.tipPercent = Number(tipPercent);
  if (notes !== undefined) table.notes = notes;
  const nowMs = Date.now();
  table.updatedAt = new Date(nowMs).toISOString();
  table.updatedAtMs = nowMs;
  table.revision = (Number(table.revision) || 0) + 1;

  writeJSONAtomic(TABLES_FILE, tables);

  const updatedTable = getTableWithTotals(table);
  io.emit("table-updated", updatedTable);
  res.json({
    success: true,
    table: updatedTable,
    stateToken: createSignedStateToken(),
  });
});

// Cerrar Cuenta, Guardar en Ventas + Respaldo Oculto y Liberar Mesa
app.post("/api/tables/:id/close-bill", requireAuth, (req, res) => {
  const tableId = parseInt(req.params.id, 10);
  const table = tables.find((t) => t.id === tableId);
  if (!table) return res.status(404).json({ error: "Mesa no encontrada" });

  const { paymentMethod = "Efectivo", opId } = req.body || {};
  if (opId && processedOpIds.has(opId)) {
    return res.json({
      success: true,
      deduplicated: true,
      table: getTableWithTotals(table),
      stateToken: createSignedStateToken(),
    });
  }

  if (!table.order || table.order.length === 0) {
    return res
      .status(400)
      .json({ error: "Esta mesa no tiene productos para cobrar." });
  }

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const total = table.order.reduce(
    (sum, item) => sum + Number(item.price) * Number(item.qty),
    0,
  );
  const ownerName = table.mesero || req.authUser.name;
  const helpers = Array.from(
    new Set(
      table.order
        .map((it) => it.addedBy)
        .filter((name) => name && name !== ownerName),
    ),
  );

  const saleRecord = {
    id: "sale-" + nowMs + "-" + crypto.randomBytes(2).toString("hex"),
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
    closedAt: now,
  };

  sales.unshift(saleRecord);
  writeJSONAtomic(SALES_FILE, sales);

  closedBillsBackup.bills.unshift(JSON.parse(JSON.stringify(saleRecord)));
  writeJSONAtomic(BACKUP_FILE, closedBillsBackup);

  // Liberar mesa y su mesero a cargo
  table.status = "free";
  table.order = [];
  table.mesero = null;
  table.meseroId = null;
  table.meseroColor = null;
  table.openedAt = null;
  table.lastClosedAt = now;
  table.notes = "";
  table.tipPercent = 0;
  table.updatedAt = now;
  table.updatedAtMs = nowMs;
  table.revision = (Number(table.revision) || 0) + 1;

  if (opId) {
    processedOpIds.set(opId, nowMs);
  }

  writeJSONAtomic(TABLES_FILE, tables);

  const updatedTable = { ...table, subtotal: 0, tip: 0, total: 0 };
  const stateToken = createSignedStateToken();

  io.emit("table-updated", updatedTable);
  io.emit("bill-closed", { sale: saleRecord, table: updatedTable });
  emitToAdmins("backup-updated", {
    backupCount: closedBillsBackup.bills.length,
    latestSale: saleRecord,
  });

  res.json({
    success: true,
    sale: saleRecord,
    table: updatedTable,
    stateToken,
  });
});

app.get("/api/sales", requireAuth, (req, res) => {
  res.json(sales);
});

app.post("/api/sales/sync", requireAuth, (req, res) => {
  res.json({ sales, stateToken: createSignedStateToken() });
});

app.post("/api/tables/reset-all", requireAuth, requireAdmin, (req, res) => {
  const tablesWithTotals = resetActiveDay(req.authUser);
  res.json({
    success: true,
    resetEpoch: serverMeta.resetEpoch || 0,
    tables: tablesWithTotals,
    sales: [],
    outOfStock: [],
    backupPreserved: true,
    backupCount: closedBillsBackup.bills.length,
    stateToken: createSignedStateToken(),
  });
});

// ==========================================================================
// PANEL OCULTO DE RESPALDO DE CUENTAS CERRADAS (EXCLUSIVO ADMIN CAMILO)
// ==========================================================================

function buildBackupResponse() {
  const bills = closedBillsBackup.bills || [];
  const totalAmount = bills.reduce((sum, b) => sum + (Number(b.total) || 0), 0);

  const byPayment = {};
  const byWaiter = {};

  bills.forEach((b) => {
    const pm = b.paymentMethod || "Efectivo";
    byPayment[pm] = (byPayment[pm] || 0) + (Number(b.total) || 0);

    const w = b.mesero || "Sin asignar";
    if (!byWaiter[w]) {
      byWaiter[w] = { count: 0, total: 0 };
    }
    byWaiter[w].count += 1;
    byWaiter[w].total += Number(b.total) || 0;
  });

  return {
    success: true,
    bills,
    count: bills.length,
    totalAmount,
    byPayment,
    byWaiter,
    lastResetAt: closedBillsBackup.lastResetAt,
    lastResetBy: closedBillsBackup.lastResetBy,
    stateToken: createSignedStateToken(),
  };
}

app.get(
  "/api/admin/closed-bills-backup",
  requireAuth,
  requireAdmin,
  (req, res) => {
    res.json(buildBackupResponse());
  },
);

app.post(
  "/api/admin/closed-bills-backup",
  requireAuth,
  requireAdmin,
  (req, res) => {
    res.json(buildBackupResponse());
  },
);

app.post(
  "/api/admin/closed-bills-backup/reset",
  requireAuth,
  requireAdmin,
  (req, res) => {
    const { pin } = req.body || {};
    const adminRecord = users.find((u) => u.id === req.authUser.id);
    const expectedPin = String((adminRecord && adminRecord.pin) || "xx")
      .trim()
      .toLowerCase();

    if (!pin || String(pin).trim().toLowerCase() !== expectedPin) {
      return res.status(401).json({
        error:
          "Clave incorrecta. Debes ingresar tu clave de administrador (Camilo) para reiniciar el respaldo.",
      });
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const previousCount = closedBillsBackup.bills.length;

    serverMeta.backupResetEpoch = nowMs;
    writeJSONAtomic(META_FILE, serverMeta);

    closedBillsBackup = {
      bills: [],
      lastResetAt: now,
      lastResetBy: req.authUser.name,
    };
    writeJSONAtomic(BACKUP_FILE, closedBillsBackup);

    emitToAdmins("backup-updated", {
      backupCount: 0,
      resetBy: req.authUser.name,
      wasReset: true,
    });

    res.json({
      success: true,
      clearedCount: previousCount,
      lastResetAt: closedBillsBackup.lastResetAt,
      lastResetBy: closedBillsBackup.lastResetBy,
      stateToken: createSignedStateToken(),
    });
  },
);

// ==========================================================================
// Socket.IO Autenticado en Tiempo Real
// ==========================================================================

io.use((socket, next) => {
  const token =
    (socket.handshake.auth && socket.handshake.auth.token) ||
    (socket.handshake.headers && socket.handshake.headers["x-auth-token"]) ||
    parseCookieHeader(
      socket.handshake.headers && socket.handshake.headers.cookie,
      "caporal_session",
    );
  const valid = getValidSession(token);
  if (!valid) {
    return next(new Error("AUTH_REQUIRED"));
  }
  // Si el dispositivo trae un stateProof firmado (ej. tras reinicio del contenedor), restaurarlo ANTES de emitir init-state
  if (socket.handshake.auth && socket.handshake.auth.stateProof) {
    reconcileClientStateProof(socket.handshake.auth.stateProof);
  }
  socket.authToken = token;
  socket.authUser = valid.user;
  socket.sessionExpiresAt = valid.expiresAt;
  next();
});

function verifySocketActive(socket) {
  const valid = getValidSession(socket.authToken);
  if (!valid) {
    socket.emit("auth-expired", {
      message: "Tu sesión de 24 horas ha expirado. Inicia sesión nuevamente.",
    });
    socket.disconnect(true);
    return null;
  }
  socket.authUser = valid.user;
  return valid.user;
}

io.on("connection", (socket) => {
  const authUser = verifySocketActive(socket);
  if (!authUser) return;

  const initPayload = {
    resetEpoch: serverMeta.resetEpoch || 0,
    backupResetEpoch: serverMeta.backupResetEpoch || 0,
    tables: getAllTablesWithTotals(),
    menu,
    users: users.map(toSafeUser),
    currentUser: authUser,
    sessionExpiresAt: socket.sessionExpiresAt,
    currentPhase,
    outOfStock,
    stateToken: createSignedStateToken(),
  };
  if (isAdminUser(authUser)) {
    initPayload.backupCount = closedBillsBackup.bills.length;
  }

  socket.emit("init-state", initPayload);

  socket.on("switch-phase", (data) => {
    if (!verifySocketActive(socket)) return;
    if (data && (data.phase === "desayuno" || data.phase === "almuerzo")) {
      currentPhase = data.phase;
    } else {
      currentPhase = currentPhase === "desayuno" ? "almuerzo" : "desayuno";
    }
    serverMeta.phaseRev = (serverMeta.phaseRev || 1) + 1;
    writeJSONAtomic(PHASE_FILE, { currentPhase });
    writeJSONAtomic(META_FILE, serverMeta);
    io.emit("phase-changed", { currentPhase });
  });

  socket.on("table-add-item", (data) => {
    const user = verifySocketActive(socket);
    if (!user || !data || !data.item) return;
    const table = tables.find((t) => t.id === Number(data.tableId));
    if (!table) return;

    addItemToTable(
      table,
      {
        id: data.item.id,
        name: data.item.name,
        price: data.item.price,
        qty: data.qty || 1,
        notes: data.notes || "",
        opId: data.opId,
      },
      user,
    );
  });

  socket.on("table-qty-change", (data) => {
    const user = verifySocketActive(socket);
    if (!user || !data) return;
    const table = tables.find((t) => t.id === Number(data.tableId));
    if (!table) return;

    updateTableItemQty(
      table,
      {
        lineId: data.lineId,
        itemId: data.itemId,
        delta: data.delta,
        opId: data.opId,
      },
      user,
    );
  });

  socket.on("reset-all-tables", () => {
    const user = verifySocketActive(socket);
    if (!user || !isAdminUser(user)) return;
    resetActiveDay(user);
  });
});

// Iniciar servidor HTTP/Socket.IO si se ejecuta directamente (local, Render, Railway, VPS)
if (require.main === module) {
  server.listen(PORT, async () => {
    const ip = getNetworkIp();
    const localUrl = `http://localhost:${PORT}`;
    const networkUrl = `http://${ip}:${PORT}`;

    console.log("\n======================================================");
    console.log("       LA FONDA DEL CAPORAL - SISTEMA DE COMANDAS      ");
    console.log("======================================================");
    console.log(`💻 Computadora: ${localUrl}`);
    console.log(`📱 Celular:     ${networkUrl}`);
    console.log(`💾 Datos en:    ${DATA_DIR}`);
    console.log(`⏰ Fase actual: ${currentPhase.toUpperCase()} (Manual)`);
    console.log(`🔐 Acceso:      Inicio de sesión obligatorio (24 horas)`);
    console.log("------------------------------------------------------");
    try {
      const qr = await QRCode.toString(networkUrl, {
        type: "terminal",
        small: true,
      });
      console.log(qr);
    } catch (e) {}
    console.log("======================================================\n");
  });
}

// Exportar Express app para compatibilidad nativa con Vercel Serverless
module.exports = app;
