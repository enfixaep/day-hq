/**
 * Штаб дня (Day HQ) — Автономный облачный мост Google Apps Script v8 (24/7 без ноутбука!)
 * - Мгновенный ИИ-разбор (Gemini Flash) для текста и ГОЛОСОВЫХ сообщений в Telegram и быстрого ввода в PWA:
 *   • События/встречи (стрижка, врач, поездки) -> в блок «По календарю» + прямая запись в iCloud Календарь (CalDAV)
 *   • Гибкие задачи -> в ближайшее свободное окно >= 60 мин между парами + дублирование в iCloud Календарь
 *   • Учебные сдачи -> во вкладку «Дедлайны» с разбивкой на подзадачи
 *   • Заметки с префиксом «? » -> в «Входящие» без постановки в слот
 * - Быстрые кнопки под каждым ответом в Telegram: На завтра / Во входящие / Удалить (удаляет и из iCloud!)
 * - Облачные триггеры 24/7: 06:00 утренняя сводка, каждые 5 мин пуш за 1 час, 21:30 привычки, 22:00 перенос гибких задач
 */

const STATE_FILE_ID = 'PASTE_YOUR_STATE_FILE_ID_HERE';
const CONFIG_FILE_ID = 'PASTE_YOUR_SERVER_CONFIG_FILE_ID_HERE';

const TIMEZONE = 'Asia/Qyzylorda'; // Караганда (UTC+5)
const TZ_OFFSET_MINS = 300;        // UTC+5 без перехода на летнее время
const ICS_CACHE_SECONDS = 900;     // 15 минут
const ICS_HORIZON_DAYS = 62;       // 2 месяца вперёд
const ICS_WARM_WINDOW_MS = 60 * 60 * 1000; // 60 минут для тёплого pull
const STATE_CACHE_KEY = 'hq_state_v1';
const REV_META_CACHE_KEY = 'hq_rev_meta_v1';
const STATE_CACHE_TTL_SEC = 600;
const STATE_CACHE_MAX_BYTES = 92000;
const SERVER_API_VERSION = 19;
const SERVER_BUILD_ID = 'dayhq-gas-v19-v3-rc3';
const SERVER_SCHEMA_VERSION = 2;
const SERVER_PROTOCOL_VERSION = 2;

function getServerConfig(skipCache) {
  const cache = CacheService.getScriptCache();
  if (!skipCache) {
    const cached = cache.get('hq_srv_cfg_v2');
    if (cached) return JSON.parse(cached);
  }
  const raw = DriveApp.getFileById(CONFIG_FILE_ID).getBlob().getDataAsString('UTF-8');
  const cfg = JSON.parse(raw);
  cache.put('hq_srv_cfg_v2', JSON.stringify(cfg), 3600);
  return cfg;
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0 && a.length > 0;
}

function checkKey(provided, cfg) {
  if (!cfg || !cfg.secretKey || typeof provided !== 'string') return false;
  return safeEq(provided.trim(), String(cfg.secretKey).trim());
}

function buildRevisionMeta(state) {
  return {
    revision: state.revision || 1,
    minSupportedRevision: state.minSupportedRevision || 1,
    updatedAt: state.updatedAt || null,
    pendingIcloudCount: Array.isArray(state.icloudPending) ? state.icloudPending.length : 0,
    deadLetterIcloudCount: Array.isArray(state.icloudDeadLetter) ? state.icloudDeadLetter.length : 0,
  };
}

function utf8ByteLength(str) {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

function getActiveCacheScopeKey() {
  try {
    const head = readV3HeadPointer();
    if (head && head.mode === 'v3') {
      return 'v3:' + String(head.generationId || '') + ':' + String(head.manifestSha256 || '');
    }
    if (head && head.mode === 'shadow') {
      const lag = readShadowLag();
      return (
        'sh:' +
        String(head.generationId || '') +
        ':' +
        String(head.revision || '') +
        (lag ? ':lag:' + String(lag.revision || '') : '')
      );
    }
  } catch (_) {
    return 'invalid:' + Date.now();
  }
  return 'legacy';
}

function cacheStateSnapshot(state, expectedScope) {
  if (!state || typeof CacheService === 'undefined') return;
  try {
    const liveScope = getActiveCacheScopeKey();
    if (expectedScope && expectedScope !== liveScope) return;
    try {
      const liveHead = readV3HeadPointer();
      if (
        liveHead &&
        liveHead.mode === 'v3' &&
        typeof liveHead.revision === 'number' &&
        typeof state.revision === 'number' &&
        state.revision < liveHead.revision
      ) {
        return;
      }
    } catch (_) {}
    const cache = CacheService.getScriptCache();
    cache.put(
      REV_META_CACHE_KEY,
      JSON.stringify({ scope: liveScope, data: buildRevisionMeta(state) }),
      STATE_CACHE_TTL_SEC
    );
    const wrapped = JSON.stringify({ scope: liveScope, data: state });
    if (wrapped.length * 2 < STATE_CACHE_MAX_BYTES || utf8ByteLength(wrapped) < STATE_CACHE_MAX_BYTES) {
      cache.put(STATE_CACHE_KEY, wrapped, STATE_CACHE_TTL_SEC);
    } else {
      cache.remove(STATE_CACHE_KEY);
    }
  } catch (_) {
    // CacheService is best-effort
  }
}

function readCachedRevisionMeta() {
  if (typeof CacheService === 'undefined') return null;
  try {
    const raw = CacheService.getScriptCache().get(REV_META_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (Object.prototype.hasOwnProperty.call(parsed, 'scope')) {
      if (parsed.scope !== getActiveCacheScopeKey()) return null;
      return parsed.data || null;
    }
    return getActiveCacheScopeKey() === 'legacy' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function readCachedState() {
  if (typeof CacheService === 'undefined') return null;
  try {
    const raw = CacheService.getScriptCache().get(STATE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (Object.prototype.hasOwnProperty.call(parsed, 'scope')) {
      if (parsed.scope !== getActiveCacheScopeKey()) return null;
      return parsed.data || null;
    }
    return getActiveCacheScopeKey() === 'legacy' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function readStateHot() {
  const cached = readCachedState();
  if (cached) return cached;
  const scopeBefore = getActiveCacheScopeKey();
  const fresh = readDriveState();
  if (getActiveCacheScopeKey() === scopeBefore) {
    cacheStateSnapshot(fresh, scopeBefore);
  }
  return fresh;
}

function isLessonsCacheWarm(state) {
  if (!state) return false;
  if (!state.icsUrl && !state.extraIcsUrl) return true;
  const ts = Date.parse(state.lessonsUpdatedAt || '');
  return !isNaN(ts) && Date.now() - ts < ICS_WARM_WINDOW_MS;
}

function fetchAllCompat(requests) {
  if (!Array.isArray(requests) || requests.length === 0) return [];
  if (requests.length === 1) {
    const r = requests[0];
    return [typeof r === 'string' ? UrlFetchApp.fetch(r) : UrlFetchApp.fetch(r.url, r)];
  }
  if (typeof UrlFetchApp !== 'undefined' && typeof UrlFetchApp.fetchAll === 'function') {
    return UrlFetchApp.fetchAll(requests);
  }
  return requests.map(function (r) {
    return typeof r === 'string' ? UrlFetchApp.fetch(r) : UrlFetchApp.fetch(r.url, r);
  });
}

const V3_HEAD_PROP_KEY = 'hq_v3_head_v1';
const V3_CUTOVER_MARKER_KEY = 'hq_v3_cutover_v1';
const V3_SHADOW_LAG_KEY = 'hq_v3_shadow_lag_v1';
const V3_INFLIGHT_CANDIDATES_KEY = 'hq_v3_inflight_v1';
const V3_INFLIGHT_CHUNK_PREFIX = 'hq_v3_inflight_p';
const V3_OWNED_FILES_KEY = 'hq_v3_owned_files_v1';
const V3_OWNED_CHUNK_PREFIX = 'hq_v3_owned_p';
const V3_OWNED_CHUNK_MAX_BYTES = 6500;
const V3_INFLIGHT_TTL_MS = 15 * 60 * 1000;
const V3_VALID_MODES = ['legacy', 'shadow', 'v3'];
const V3_GENERATIONS_FOLDER_NAME = 'DayHQ_V3_Generations';
const V3_STORAGE_SCHEMA_VERSION = 3;
const V3_MAX_PART_BYTES = 4500000;
const V3_OWNED_FILE_RE = /^gen-[a-z0-9]+-[a-z0-9]+\.[a-z0-9_.-]+\.json$/i;
const V3_MODULE_NAMES = ['planning', 'habits', 'calendar', 'memory', 'sync', 'core'];
const V3_MODULE_FIELDS = {
  planning: ['tasks', 'deadlines', 'inbox', 'routines', 'customEvents'],
  habits: ['habits', 'habitLogs', 'habitLogsUpdatedAt'],
  calendar: ['lessonsCache', 'lessonsUpdatedAt', 'gcalEventsCache', 'calendarUrlsUpdatedAt', 'icsUrl', 'extraIcsUrl', 'icsUrlUpdatedAt', 'extraIcsUrlUpdatedAt', 'icsUrls'],
  memory: ['memory', 'agentLogs'],
  sync: [
    'deletedIds',
    'deletedEpochs',
    'minSupportedRevision',
    'icloudPending',
    'icloudDeadLetter',
    'icloudInFlight',
    'processedOpIds',
    'processedTelegramUpdateIds',
    'confirmedRequests',
    'clientRevisions',
    'lastSyncMeta',
  ],
};

function computeSha256Hex(str) {
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(str),
    Utilities.Charset.UTF_8
  );
  let hex = '';
  for (let i = 0; i < digest.length; i++) {
    const b = digest[i] < 0 ? digest[i] + 256 : digest[i];
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex;
}

function canonicalJsonStringify(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) {
    return '[' + val.map(canonicalJsonStringify).join(',') + ']';
  }
  const keys = Object.keys(val).sort();
  return (
    '{' +
    keys
      .filter(function (k) { return val[k] !== undefined; })
      .map(function (k) { return JSON.stringify(k) + ':' + canonicalJsonStringify(val[k]); })
      .join(',') +
    '}'
  );
}

function deepCloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function splitStateV3(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('splitStateV3: state must be a non-null JSON object');
  }
  if (
    typeof state.version === 'number' &&
    state.version > SERVER_SCHEMA_VERSION
  ) {
    throw new Error('splitStateV3: unsupported state schema version ' + state.version);
  }
  const cloned = deepCloneJson(state);
  const parts = {
    planning: {},
    habits: {},
    calendar: {},
    memory: {},
    sync: {},
    core: {},
  };
  const fieldToModule = {};
  const modKeys = Object.keys(V3_MODULE_FIELDS);
  for (let mi = 0; mi < modKeys.length; mi++) {
    const mName = modKeys[mi];
    const fields = V3_MODULE_FIELDS[mName];
    for (let fi = 0; fi < fields.length; fi++) {
      fieldToModule[fields[fi]] = mName;
    }
  }
  const allKeys = Object.keys(cloned);
  for (let ki = 0; ki < allKeys.length; ki++) {
    const k = allKeys[ki];
    const targetMod = fieldToModule[k] || 'core';
    parts[targetMod][k] = cloned[k];
  }
  return parts;
}

function joinStateV3(parts) {
  if (!parts || typeof parts !== 'object' || Array.isArray(parts)) {
    throw new Error('joinStateV3: parts must be a non-null object');
  }
  for (let i = 0; i < V3_MODULE_NAMES.length; i++) {
    const mName = V3_MODULE_NAMES[i];
    if (
      !Object.prototype.hasOwnProperty.call(parts, mName) ||
      !parts[mName] ||
      typeof parts[mName] !== 'object' ||
      Array.isArray(parts[mName])
    ) {
      throw new Error('joinStateV3: missing or invalid module "' + mName + '"');
    }
  }
  const out = {};
  const owners = {};
  for (let i = 0; i < V3_MODULE_NAMES.length; i++) {
    const mName = V3_MODULE_NAMES[i];
    const modObj = deepCloneJson(parts[mName]);
    const keys = Object.keys(modObj);
    for (let ki = 0; ki < keys.length; ki++) {
      const k = keys[ki];
      if (Object.prototype.hasOwnProperty.call(owners, k)) {
        throw new Error(
          'joinStateV3: duplicate field owner for "' + k + '" (' + owners[k] + ' and ' + mName + ')'
        );
      }
      owners[k] = mName;
      out[k] = modObj[k];
    }
  }
  if (typeof out.version === 'number' && out.version > SERVER_SCHEMA_VERSION) {
    throw new Error('joinStateV3: unsupported state schema version ' + out.version);
  }
  return out;
}

function chunkArrayByUtf8Bytes(items, maxBytes) {
  const limit = Math.max(1024, Number(maxBytes) || V3_MAX_PART_BYTES);
  const arr = Array.isArray(items) ? items : [];
  const chunks = [];
  let cur = [];
  let curBytes = 2;
  for (let i = 0; i < arr.length; i++) {
    const itemBytes = utf8ByteLength(JSON.stringify(arr[i])) + 1;
    if (cur.length > 0 && curBytes + itemBytes > limit) {
      chunks.push(cur);
      cur = [arr[i]];
      curBytes = 2 + itemBytes;
    } else {
      cur.push(arr[i]);
      curBytes += itemBytes;
    }
  }
  if (cur.length > 0 || chunks.length === 0) chunks.push(cur);
  return chunks;
}

function unchunkArray(chunks) {
  const out = [];
  if (!Array.isArray(chunks)) return out;
  for (let i = 0; i < chunks.length; i++) {
    if (Array.isArray(chunks[i])) {
      for (let j = 0; j < chunks[i].length; j++) out.push(chunks[i][j]);
    }
  }
  return out;
}

function getStorageRootFolder() {
  const stateFile = DriveApp.getFileById(STATE_FILE_ID);
  if (stateFile && typeof stateFile.getParents === 'function') {
    const parents = stateFile.getParents();
    if (parents && parents.hasNext()) return parents.next();
  }
  throw new Error('Storage root folder not found for STATE_FILE_ID');
}

function getV3StorageFolder() {
  const root = getStorageRootFolder();
  return getOrCreateSubfolder(root, V3_GENERATIONS_FOLDER_NAME);
}

function readV3CutoverMarker() {
  if (typeof PropertiesService === 'undefined') return null;
  const raw = PropertiesService.getScriptProperties().getProperty(V3_CUTOVER_MARKER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return { active: true, corrupt: true };
  }
}

function setV3CutoverMarker(markerObj) {
  if (typeof PropertiesService === 'undefined') return;
  PropertiesService.getScriptProperties().setProperty(V3_CUTOVER_MARKER_KEY, JSON.stringify(markerObj));
}

function readShadowLag() {
  if (typeof PropertiesService === 'undefined') return null;
  const raw = PropertiesService.getScriptProperties().getProperty(V3_SHADOW_LAG_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return { revision: 0, corrupt: true };
  }
}

function setShadowLag(revision, reason) {
  if (typeof PropertiesService === 'undefined') return;
  PropertiesService.getScriptProperties().setProperty(
    V3_SHADOW_LAG_KEY,
    JSON.stringify({ revision: Number(revision || 0), reason: String(reason || 'pending'), at: new Date().toISOString() })
  );
}

function clearShadowLag() {
  if (typeof PropertiesService === 'undefined') return;
  try {
    PropertiesService.getScriptProperties().deleteProperty(V3_SHADOW_LAG_KEY);
  } catch (_) {}
}

function repairShadowMirrorIfLagged(state) {
  if (!state) return false;
  const head = readV3HeadPointer();
  if (!head || head.mode !== 'shadow') return false;
  const lag = readShadowLag();
  const stateRev = typeof state.revision === 'number' ? state.revision : 0;
  const headRev = typeof head.revision === 'number' ? head.revision : 0;
  if (!lag && stateRev <= headRev) return false;
  const candidate = prepareGeneration(state, head);
  verifyGeneration(candidate.manifestFileId, candidate.manifestSha256, state);
  commitGeneration(head, candidate, null, 'shadow');
  clearShadowLag();
  cacheStateSnapshot(state);
  return true;
}

function readInflightCandidates(strict) {
  if (typeof PropertiesService === 'undefined') return [];
  const allProps = PropertiesService.getScriptProperties().getProperties();
  const keys = Object.keys(allProps);
  const cutoff = Date.now() - V3_INFLIGHT_TTL_MS;
  const byGen = {};
  for (let ki = 0; ki < keys.length; ki++) {
    const k = keys[ki];
    if (k !== V3_INFLIGHT_CANDIDATES_KEY && k.indexOf(V3_INFLIGHT_CHUNK_PREFIX) !== 0) continue;
    let arr;
    try {
      arr = JSON.parse(allProps[k] || '[]');
    } catch (e) {
      if (strict) throw new Error('CORRUPT_INFLIGHT_REGISTRY: ' + k + ' (' + e + ')');
      continue;
    }
    if (!Array.isArray(arr)) {
      if (strict) throw new Error('CORRUPT_INFLIGHT_REGISTRY: ' + k + ' (not array)');
      continue;
    }
    for (let i = 0; i < arr.length; i++) {
      const c = arr[i];
      if (c && c.generationId && c.manifestFileId && Number(c.createdAtMs || 0) >= cutoff) {
        byGen[c.generationId] = c;
      }
    }
  }
  return Object.keys(byGen).map(function (gid) { return byGen[gid]; });
}

function writeInflightCandidatesSharded(list) {
  if (typeof PropertiesService === 'undefined') return;
  const props = PropertiesService.getScriptProperties();
  const allProps = props.getProperties();
  const oldKeys = Object.keys(allProps).filter(function (k) {
    return k === V3_INFLIGHT_CANDIDATES_KEY || k.indexOf(V3_INFLIGHT_CHUNK_PREFIX) === 0;
  });
  const chunks = [];
  let cur = [];
  for (let i = 0; i < list.length; i++) {
    cur.push(list[i]);
    if (utf8ByteLength(JSON.stringify(cur)) > V3_OWNED_CHUNK_MAX_BYTES) {
      const overflow = cur.pop();
      if (cur.length) chunks.push(cur);
      cur = [overflow];
    }
  }
  if (cur.length) chunks.push(cur);
  const writtenKeys = {};
  for (let ci = 0; ci < chunks.length; ci++) {
    const ck = V3_INFLIGHT_CHUNK_PREFIX + ci;
    props.setProperty(ck, JSON.stringify(chunks[ci]));
    writtenKeys[ck] = true;
  }
  for (let oi = 0; oi < oldKeys.length; oi++) {
    if (!writtenKeys[oldKeys[oi]]) {
      try {
        props.deleteProperty(oldKeys[oi]);
      } catch (_) {}
    }
  }
}

function registerInflightCandidate(candidate) {
  if (typeof PropertiesService === 'undefined' || !candidate || !candidate.manifestFileId) return;
  const list = readInflightCandidates(true).filter(function (c) {
    return c.generationId !== candidate.generationId;
  });
  list.push({
    generationId: candidate.generationId,
    manifestFileId: candidate.manifestFileId,
    manifestSha256: candidate.manifestSha256 || null,
    createdAtMs: Date.now(),
  });
  writeInflightCandidatesSharded(list);
}

function unregisterInflightCandidate(generationId) {
  if (typeof PropertiesService === 'undefined' || !generationId) return;
  const list = readInflightCandidates().filter(function (c) {
    return c.generationId !== generationId;
  });
  writeInflightCandidatesSharded(list);
}

function clearAllInflightCandidates() {
  writeInflightCandidatesSharded([]);
}

function readOwnedV3FileIds() {
  if (typeof PropertiesService === 'undefined') return {};
  const allProps = PropertiesService.getScriptProperties().getProperties();
  const keys = Object.keys(allProps);
  const map = {};
  for (let ki = 0; ki < keys.length; ki++) {
    const k = keys[ki];
    if (k !== V3_OWNED_FILES_KEY && k.indexOf(V3_OWNED_CHUNK_PREFIX) !== 0) continue;
    try {
      const arr = JSON.parse(allProps[k] || '[]');
      if (Array.isArray(arr)) {
        for (let i = 0; i < arr.length; i++) {
          if (arr[i]) map[String(arr[i])] = true;
        }
      }
    } catch (_) {}
  }
  return map;
}

function registerOwnedV3FileIds(ids) {
  if (typeof PropertiesService === 'undefined' || !Array.isArray(ids) || !ids.length) return;
  const props = PropertiesService.getScriptProperties();
  const allProps = props.getProperties();
  const existingMap = {};
  let maxShard = -1;
  const shardKeys = [];
  const pKeys = Object.keys(allProps);
  for (let ki = 0; ki < pKeys.length; ki++) {
    const k = pKeys[ki];
    if (k === V3_OWNED_FILES_KEY || k.indexOf(V3_OWNED_CHUNK_PREFIX) === 0) {
      if (k.indexOf(V3_OWNED_CHUNK_PREFIX) === 0) {
        const idx = Number(k.slice(V3_OWNED_CHUNK_PREFIX.length));
        if (!isNaN(idx) && idx > maxShard) maxShard = idx;
        shardKeys.push(k);
      }
      try {
        const arr = JSON.parse(allProps[k] || '[]');
        if (Array.isArray(arr)) {
          for (let i = 0; i < arr.length; i++) {
            if (arr[i]) existingMap[String(arr[i])] = true;
          }
        }
      } catch (_) {}
    }
  }
  const toAdd = [];
  for (let i = 0; i < ids.length; i++) {
    const sid = ids[i] ? String(ids[i]) : '';
    if (sid && !existingMap[sid]) {
      existingMap[sid] = true;
      toAdd.push(sid);
    }
  }
  if (!toAdd.length) return;

  let curIdx = maxShard >= 0 ? maxShard : 0;
  let curKey = V3_OWNED_CHUNK_PREFIX + curIdx;
  let curArr = [];
  if (allProps[curKey]) {
    try {
      const parsed = JSON.parse(allProps[curKey]);
      if (Array.isArray(parsed)) curArr = parsed;
    } catch (_) {}
  }

  for (let i = 0; i < toAdd.length; i++) {
    curArr.push(toAdd[i]);
    if (utf8ByteLength(JSON.stringify(curArr)) > V3_OWNED_CHUNK_MAX_BYTES) {
      const overflow = curArr.pop();
      props.setProperty(curKey, JSON.stringify(curArr));
      curIdx++;
      curKey = V3_OWNED_CHUNK_PREFIX + curIdx;
      curArr = [overflow];
    }
  }
  props.setProperty(curKey, JSON.stringify(curArr));
}

function unregisterOwnedV3FileIds(ids) {
  if (typeof PropertiesService === 'undefined' || !Array.isArray(ids) || !ids.length) return;
  const rmSet = {};
  for (let i = 0; i < ids.length; i++) {
    if (ids[i]) rmSet[String(ids[i])] = true;
  }
  const props = PropertiesService.getScriptProperties();
  const allProps = props.getProperties();
  const pKeys = Object.keys(allProps);
  for (let ki = 0; ki < pKeys.length; ki++) {
    const k = pKeys[ki];
    if (k !== V3_OWNED_FILES_KEY && k.indexOf(V3_OWNED_CHUNK_PREFIX) !== 0) continue;
    try {
      const arr = JSON.parse(allProps[k] || '[]');
      if (!Array.isArray(arr)) continue;
      const filtered = arr.filter(function (id) { return !rmSet[String(id)]; });
      if (filtered.length !== arr.length) {
        if (filtered.length === 0) props.deleteProperty(k);
        else props.setProperty(k, JSON.stringify(filtered));
      }
    } catch (_) {}
  }
}

function getExpectedV3GenId() {
  try {
    const h = readV3HeadPointer();
    return h && h.generationId ? h.generationId : null;
  } catch (_) {
    return null;
  }
}

function readV3HeadPointer() {
  if (typeof PropertiesService === 'undefined') return null;
  const raw = PropertiesService.getScriptProperties().getProperty(V3_HEAD_PROP_KEY);
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error('CORRUPT_V3_POINTER: ' + e);
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.mode) {
    throw new Error('CORRUPT_V3_POINTER: missing mode');
  }
  if (V3_VALID_MODES.indexOf(String(parsed.mode)) === -1) {
    throw new Error('INVALID_V3_MODE: ' + String(parsed.mode));
  }
  return parsed;
}

function getStorageHealthSummary() {
  try {
    const head = readV3HeadPointer();
    if (!head) {
      const marker = readV3CutoverMarker();
      if (marker && marker.active) {
        return { mode: 'v3', generationId: null, revision: marker.revision || null, readOnlyLocked: true, error: 'LOST_V3_POINTER_AFTER_CUTOVER' };
      }
      return { mode: 'legacy', generationId: null, revision: null, readOnlyLocked: false, lastVerifiedAt: null };
    }
    return {
      mode: head.mode,
      generationId: head.generationId || null,
      revision: typeof head.revision === 'number' ? head.revision : null,
      readOnlyLocked: Boolean(head.readOnlyLocked),
      lastVerifiedAt: head.updatedAt || null,
    };
  } catch (e) {
    return { mode: 'error', generationId: null, revision: null, readOnlyLocked: true, error: String(e).slice(0, 120) };
  }
}

function setV3HeadPointer(headObj) {
  const props = PropertiesService.getScriptProperties();
  const payload = JSON.stringify(headObj);
  props.setProperty(V3_HEAD_PROP_KEY, payload);
  const verifyRaw = props.getProperty(V3_HEAD_PROP_KEY);
  if (verifyRaw !== payload) {
    throw new Error('V3_POINTER_VERIFY_FAILED');
  }
  return headObj;
}

function prepareGeneration(state, parentHead) {
  const parts = splitStateV3(state);
  const folder = getV3StorageFolder();
  const genId = 'gen-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);

  let parentParts = {};
  if (parentHead && parentHead.manifestFileId) {
    try {
      const pmRaw = DriveApp.getFileById(parentHead.manifestFileId).getBlob().getDataAsString('UTF-8');
      const pm = JSON.parse(pmRaw);
      if (pm && pm.parts && typeof pm.parts === 'object') parentParts = pm.parts;
    } catch (_) {
      parentParts = {};
    }
  }

  const manifestParts = {};
  const writtenFileIds = [];
  const chunkLimit = Math.max(65536, V3_MAX_PART_BYTES - 65536);
  for (let i = 0; i < V3_MODULE_NAMES.length; i++) {
    const mName = V3_MODULE_NAMES[i];
    const partObj = parts[mName];
    const partJson = JSON.stringify(partObj);
    const byteLen = utf8ByteLength(partJson);
    const sha = computeSha256Hex(partJson);
    const prev = parentParts[mName];
    if (prev && prev.sha256 === sha && (prev.fileId || prev.baseFileId)) {
      manifestParts[mName] = Object.assign({}, prev, { reused: true });
      continue;
    }
    if (byteLen <= V3_MAX_PART_BYTES) {
      const fileName = genId + '.' + mName + '.json';
      const created = folder.createFile(fileName, partJson, MimeType.PLAIN_TEXT);
      const fid = created.getId();
      writtenFileIds.push(fid);
      manifestParts[mName] = {
        fileId: fid,
        sha256: sha,
        bytes: byteLen,
        reused: false,
      };
    } else {
      // Chunk large array fields into immutable UTF-8-bounded chunk files
      const baseObj = {};
      const arrayChunks = {};
      const pKeys = Object.keys(partObj);
      let chunkedAny = false;
      for (let ki = 0; ki < pKeys.length; ki++) {
        const fk = pKeys[ki];
        const fv = partObj[fk];
        if (Array.isArray(fv) && utf8ByteLength(JSON.stringify(fv)) > chunkLimit / 2) {
          for (let ei = 0; ei < fv.length; ei++) {
            if (utf8ByteLength(JSON.stringify(fv[ei])) > chunkLimit) {
              throw new Error('V3_SINGLE_ITEM_EXCEEDS_LIMIT: ' + mName + '.' + fk + '[' + ei + ']');
            }
          }
          const chunks = chunkArrayByUtf8Bytes(fv, chunkLimit);
          const chunkMeta = [];
          for (let ci = 0; ci < chunks.length; ci++) {
            const cJson = JSON.stringify(chunks[ci]);
            const cBytes = utf8ByteLength(cJson);
            const cSha = computeSha256Hex(cJson);
            const cFile = folder.createFile(
              genId + '.' + mName + '.' + fk + '.chunk' + ci + '.json',
              cJson,
              MimeType.PLAIN_TEXT
            );
            writtenFileIds.push(cFile.getId());
            chunkMeta.push({
              fileId: cFile.getId(),
              sha256: cSha,
              bytes: cBytes,
              count: chunks[ci].length,
            });
          }
          arrayChunks[fk] = chunkMeta;
          baseObj[fk] = [];
          chunkedAny = true;
        } else {
          baseObj[fk] = fv;
        }
      }
      const baseJson = JSON.stringify(baseObj);
      if (!chunkedAny || utf8ByteLength(baseJson) > V3_MAX_PART_BYTES) {
        throw new Error('V3_PART_SIZE_LIMIT_EXCEEDED: ' + mName + ' (' + byteLen + ' bytes)');
      }
      const baseSha = computeSha256Hex(baseJson);
      const baseFile = folder.createFile(genId + '.' + mName + '.json', baseJson, MimeType.PLAIN_TEXT);
      writtenFileIds.push(baseFile.getId());
      manifestParts[mName] = {
        chunked: true,
        baseFileId: baseFile.getId(),
        baseSha256: baseSha,
        arrayChunks: arrayChunks,
        sha256: sha,
        bytes: byteLen,
        reused: false,
      };
    }
  }

  const stateSha256 = computeSha256Hex(canonicalJsonStringify(state));
  const manifest = {
    storageSchemaVersion: V3_STORAGE_SCHEMA_VERSION,
    generationId: genId,
    parentGenerationId: (parentHead && parentHead.generationId) || null,
    stateSchemaVersion: typeof state.version === 'number' ? state.version : SERVER_SCHEMA_VERSION,
    revision: typeof state.revision === 'number' ? state.revision : 1,
    stateSha256: stateSha256,
    createdAt: new Date().toISOString(),
    parts: manifestParts,
  };
  const manifestJson = JSON.stringify(manifest, null, 2);
  const manifestSha = computeSha256Hex(manifestJson);
  const manifestFile = folder.createFile(genId + '.manifest.json', manifestJson, MimeType.PLAIN_TEXT);
  const manifestFileId = manifestFile.getId();

  const candidateObj = {
    generationId: genId,
    parentGenerationId: manifest.parentGenerationId,
    manifestFileId: manifestFileId,
    manifestSha256: manifestSha,
    stateSha256: stateSha256,
    revision: manifest.revision,
    manifest: manifest,
    writtenFileIds: writtenFileIds,
  };
  registerOwnedV3FileIds(writtenFileIds.concat([manifestFileId]));
  registerInflightCandidate(candidateObj);
  return candidateObj;
}

function verifyGeneration(manifestFileId, expectedSha256, expectedState) {
  const mRaw = DriveApp.getFileById(manifestFileId).getBlob().getDataAsString('UTF-8');
  const actualManifestSha = computeSha256Hex(mRaw);
  if (expectedSha256 && actualManifestSha !== expectedSha256) {
    throw new Error('V3_MANIFEST_SHA_MISMATCH');
  }
  const manifest = JSON.parse(mRaw);
  if (!manifest || !manifest.parts || typeof manifest.parts !== 'object') {
    throw new Error('V3_MANIFEST_INVALID');
  }
  const parts = {};
  for (let i = 0; i < V3_MODULE_NAMES.length; i++) {
    const mName = V3_MODULE_NAMES[i];
    const meta = manifest.parts[mName];
    if (!meta || !meta.sha256) {
      throw new Error('V3_MANIFEST_MISSING_PART: ' + mName);
    }
    if (meta.chunked) {
      if (!meta.baseFileId || !meta.baseSha256 || !meta.arrayChunks) {
        throw new Error('V3_MANIFEST_INVALID_CHUNKED_PART: ' + mName);
      }
      const bRaw = DriveApp.getFileById(meta.baseFileId).getBlob().getDataAsString('UTF-8');
      if (computeSha256Hex(bRaw) !== meta.baseSha256) {
        throw new Error('V3_PART_SHA_MISMATCH: ' + mName + '.base');
      }
      const assembled = JSON.parse(bRaw);
      const cfKeys = Object.keys(meta.arrayChunks);
      for (let fi = 0; fi < cfKeys.length; fi++) {
        const fk = cfKeys[fi];
        const cList = meta.arrayChunks[fk] || [];
        const loadedChunks = [];
        for (let ci = 0; ci < cList.length; ci++) {
          const cm = cList[ci];
          const cRaw = DriveApp.getFileById(cm.fileId).getBlob().getDataAsString('UTF-8');
          if (computeSha256Hex(cRaw) !== cm.sha256) {
            throw new Error('V3_PART_SHA_MISMATCH: ' + mName + '.' + fk + '.chunk' + ci);
          }
          loadedChunks.push(JSON.parse(cRaw));
        }
        assembled[fk] = unchunkArray(loadedChunks);
      }
      if (computeSha256Hex(JSON.stringify(assembled)) !== meta.sha256) {
        throw new Error('V3_PART_SHA_MISMATCH: ' + mName);
      }
      parts[mName] = assembled;
    } else {
      if (!meta.fileId) {
        throw new Error('V3_MANIFEST_MISSING_PART: ' + mName);
      }
      const pRaw = DriveApp.getFileById(meta.fileId).getBlob().getDataAsString('UTF-8');
      const pSha = computeSha256Hex(pRaw);
      if (pSha !== meta.sha256) {
        throw new Error('V3_PART_SHA_MISMATCH: ' + mName);
      }
      parts[mName] = JSON.parse(pRaw);
    }
  }
  const joined = joinStateV3(parts);
  if (expectedState !== undefined && expectedState !== null) {
    if (canonicalJsonStringify(joined) !== canonicalJsonStringify(expectedState)) {
      throw new Error('V3_JOIN_STATE_MISMATCH');
    }
  }
  return { ok: true, manifest: manifest, state: joined, manifestSha256: actualManifestSha };
}

function readGeneration(head) {
  if (!head || !head.manifestFileId) {
    throw new Error('V3_HEAD_INVALID');
  }
  const verified = verifyGeneration(head.manifestFileId, head.manifestSha256, null);
  return verified.state;
}

function commitGeneration(expectedHead, candidate, opId, targetMode) {
  const mode = targetMode || 'v3';
  if (V3_VALID_MODES.indexOf(mode) === -1) {
    throw new Error('INVALID_V3_MODE: ' + mode);
  }
  // Verify candidate manifest & parts BEFORE final head/mode/epoch check so concurrent rollback/edits are detected
  verifyGeneration(candidate.manifestFileId, candidate.manifestSha256, null);

  const curHead = readV3HeadPointer();
  if (curHead && curHead.readOnlyLocked) {
    throw new Error('V3_STORAGE_LOCKED: ' + (curHead.lockReason || 'integrity failure'));
  }
  if (opId && curHead && curHead.lastOpId && curHead.lastOpId === opId) {
    if (candidate && candidate.stateSha256 && curHead.lastPayloadSha256 && candidate.stateSha256 !== curHead.lastPayloadSha256) {
      throw new Error('OPID_DIVERGENT_PAYLOAD: opId=' + opId);
    }
    return curHead;
  }
  const expectedGen = (expectedHead && expectedHead.generationId) || null;
  const actualGen = (curHead && curHead.generationId) || null;
  if (expectedGen !== actualGen) {
    throw new Error('STALE_GENERATION_PARENT: expected=' + expectedGen + ' actual=' + actualGen);
  }
  const curEpoch = (curHead && typeof curHead.modeEpoch === 'number') ? curHead.modeEpoch : 1;
  if (expectedHead && typeof expectedHead.modeEpoch === 'number' && expectedHead.modeEpoch !== curEpoch) {
    throw new Error('STALE_MODE_EPOCH: expected=' + expectedHead.modeEpoch + ' actual=' + curEpoch);
  }
  if (expectedHead && curHead && expectedHead.mode && curHead.mode && expectedHead.mode !== curHead.mode && mode === expectedHead.mode) {
    throw new Error('STALE_STORAGE_MODE: expected=' + expectedHead.mode + ' actual=' + curHead.mode);
  }
  const nextEpoch = (curHead && curHead.mode && curHead.mode !== mode) ? curEpoch + 1 : curEpoch;
  const nextHead = {
    mode: mode,
    modeEpoch: nextEpoch,
    generationId: candidate.generationId,
    parentGenerationId: actualGen,
    manifestFileId: candidate.manifestFileId,
    manifestSha256: candidate.manifestSha256,
    lastPayloadSha256: candidate.stateSha256 || null,
    revision: candidate.revision,
    updatedAt: new Date().toISOString(),
    lastOpId: opId || null,
    previousHead: curHead
      ? {
          generationId: curHead.generationId,
          manifestFileId: curHead.manifestFileId,
          manifestSha256: curHead.manifestSha256,
          revision: curHead.revision,
        }
      : null,
    readOnlyLocked: false,
  };
  if (mode === 'v3') {
    if (curHead && curHead.mode === 'shadow' && readShadowLag()) {
      throw new Error('SHADOW_MIRROR_LAGGED: cannot cut over to v3 while shadow mirror is behind');
    }
    setV3CutoverMarker({
      active: true,
      generationId: nextHead.generationId,
      manifestFileId: nextHead.manifestFileId,
      manifestSha256: nextHead.manifestSha256,
      revision: nextHead.revision,
      at: nextHead.updatedAt,
    });
    // Re-check head immediately after writing cutover marker to catch interleaved rollback/mode change
    const postMarkerHead = readV3HeadPointer();
    const postGen = (postMarkerHead && postMarkerHead.generationId) || null;
    const postEpoch = (postMarkerHead && typeof postMarkerHead.modeEpoch === 'number') ? postMarkerHead.modeEpoch : 1;
    if (
      postGen !== actualGen ||
      postEpoch !== curEpoch ||
      (curHead && postMarkerHead && postMarkerHead.mode !== curHead.mode)
    ) {
      setV3CutoverMarker({
        active: Boolean(postMarkerHead && postMarkerHead.mode === 'v3'),
        restoredAt: new Date().toISOString(),
        revision: (postMarkerHead && postMarkerHead.revision) || null,
      });
      throw new Error('STALE_MODE_EPOCH_AFTER_MARKER');
    }
  }
  const committed = setV3HeadPointer(nextHead);
  if (mode === 'v3') {
    const postHeadMarker = readV3CutoverMarker();
    if (
      postHeadMarker &&
      typeof postHeadMarker.modeEpoch === 'number' &&
      postHeadMarker.modeEpoch > nextHead.modeEpoch &&
      postHeadMarker.rolledBackHead
    ) {
      setV3HeadPointer(postHeadMarker.rolledBackHead);
      throw new Error('STALE_MODE_EPOCH_DURING_HEAD_WRITE');
    }
  }
  unregisterInflightCandidate(candidate.generationId);
  return committed;
}

function exportBackupBundleReadOnly() {
  const head = readV3HeadPointer();
  let rawState = '';
  let parsedState = null;
  let sourceMode = 'legacy';
  if (head && head.mode === 'v3') {
    parsedState = readGeneration(head);
    rawState = JSON.stringify(parsedState, null, 2);
    sourceMode = 'v3';
  } else {
    const marker = readV3CutoverMarker();
    if (!head && marker && marker.active) {
      throw new Error('LOST_V3_POINTER_AFTER_CUTOVER');
    }
    const stateFile = DriveApp.getFileById(STATE_FILE_ID);
    rawState = stateFile.getBlob().getDataAsString('UTF-8');
    if (!rawState || !rawState.trim()) {
      throw new Error('EMPTY_STATE_FILE');
    }
    parsedState = JSON.parse(rawState);
    if (!parsedState || typeof parsedState !== 'object' || Array.isArray(parsedState)) {
      throw new Error('CORRUPT_STATE_JSON');
    }
    if (typeof parsedState.version === 'number' && parsedState.version > SERVER_SCHEMA_VERSION) {
      throw new Error('UNSUPPORTED_SCHEMA_VERSION: ' + parsedState.version);
    }
  }
  const propsOut = {};
  if (typeof PropertiesService !== 'undefined') {
    const allProps = PropertiesService.getScriptProperties().getProperties();
    const pKeys = Object.keys(allProps);
    for (let i = 0; i < pKeys.length; i++) {
      const k = pKeys[i];
      if (k.indexOf('snz_') === 0 || k === V3_HEAD_PROP_KEY || k === V3_CUTOVER_MARKER_KEY) {
        propsOut[k] = allProps[k];
      }
    }
  }
  return {
    exportedAt: new Date().toISOString(),
    sourceMode: sourceMode,
    generationId: head ? head.generationId || null : null,
    rawState: rawState,
    stateSha256: computeSha256Hex(rawState),
    revision: parsedState.revision || 1,
    schemaVersion: parsedState.version || SERVER_SCHEMA_VERSION,
    scriptProperties: propsOut,
    idSets: {
      tasks: (parsedState.tasks || []).map(function (x) { return x && x.id; }),
      customEvents: (parsedState.customEvents || []).map(function (x) { return x && x.id; }),
      deadlines: (parsedState.deadlines || []).map(function (x) { return x && x.id; }),
      habits: (parsedState.habits || []).map(function (x) { return x && x.id; }),
      inbox: (parsedState.inbox || []).map(function (x) { return x && x.id; }),
    },
  };
}

function verifyBackupRestoreBundle(bundle, candidateRawState) {
  if (!bundle || !bundle.rawState || !bundle.stateSha256) {
    throw new Error('INVALID_BACKUP_BUNDLE');
  }
  const actualSha = computeSha256Hex(candidateRawState);
  const bytesMatch = actualSha === bundle.stateSha256;
  const origObj = JSON.parse(bundle.rawState);
  const candObj = JSON.parse(candidateRawState);
  const deepMatch = canonicalJsonStringify(origObj) === canonicalJsonStringify(candObj);
  return {
    ok: bytesMatch && deepMatch,
    bytesMatch: bytesMatch,
    deepMatch: deepMatch,
    expectedSha256: bundle.stateSha256,
    actualSha256: actualSha,
  };
}

function rollbackV3ToLegacy(opId) {
  const rbLock = LockService.getScriptLock();
  if (!rbLock.tryLock(20000)) {
    throw new Error('ROLLBACK_LOCK_BUSY');
  }
  try {
    const head = readV3HeadPointer();
    if (!head || !head.manifestFileId) {
      throw new Error('NO_V3_HEAD_TO_ROLLBACK');
    }
    if (head.mode !== 'v3') {
      throw new Error('ROLLBACK_ONLY_ALLOWED_FROM_V3: current mode=' + head.mode);
    }
    const latestState = readGeneration(head);
    const stateFile = DriveApp.getFileById(STATE_FILE_ID);
    // Do NOT suppress read errors on STATE_FILE_ID
    const oldRaw = stateFile.getBlob().getDataAsString('UTF-8');
    if (oldRaw && oldRaw.trim()) {
      const oldParsed = JSON.parse(oldRaw);
      if (
        oldParsed &&
        typeof oldParsed.revision === 'number' &&
        typeof latestState.revision === 'number' &&
        oldParsed.revision > latestState.revision
      ) {
        throw new Error(
          'ROLLBACK_WOULD_OVERWRITE_NEWER_LEGACY: legacy=' + oldParsed.revision + ' v3=' + latestState.revision
        );
      }
    }

    // Mandatory verified backup copy BEFORE modifying STATE_FILE_ID
    if (oldRaw) {
      const rootFolder = getStorageRootFolder();
      const backupExpectedSha = computeSha256Hex(oldRaw);
      const backupFile = rootFolder.createFile(
        'hq-state-pre-rollback-' + Date.now() + '.json',
        oldRaw,
        MimeType.PLAIN_TEXT
      );
      const backupReadBack = DriveApp.getFileById(backupFile.getId()).getBlob().getDataAsString('UTF-8');
      if (computeSha256Hex(backupReadBack) !== backupExpectedSha) {
        throw new Error('ROLLBACK_BACKUP_VERIFY_FAILED');
      }
    }

    const legacyJson = JSON.stringify(latestState, null, 2);
    const expectedSha = computeSha256Hex(legacyJson);
    stateFile.setContent(legacyJson);
    const readBack = stateFile.getBlob().getDataAsString('UTF-8');
    if (computeSha256Hex(readBack) !== expectedSha) {
      throw new Error('ROLLBACK_VERIFY_SHA_MISMATCH');
    }

    // Re-check V3 head before switching mode to detect any interleaved newer V3 write
    const liveHead = readV3HeadPointer();
    if (!liveHead || liveHead.generationId !== head.generationId || liveHead.revision !== head.revision) {
      throw new Error('ROLLBACK_CONCURRENT_WRITE_DETECTED');
    }

    const nextEpoch = (typeof head.modeEpoch === 'number' ? head.modeEpoch : 1) + 1;
    const nextHead = Object.assign({}, head, {
      mode: 'legacy',
      modeEpoch: nextEpoch,
      generationId: 'legacy-rb-' + Date.now().toString(36),
      lastPayloadSha256: computeSha256Hex(canonicalJsonStringify(latestState)),
      updatedAt: new Date().toISOString(),
      lastOpId: opId || head.lastOpId || null,
      readOnlyLocked: false,
    });
    setV3CutoverMarker({
      active: false,
      rolledBackAt: new Date().toISOString(),
      revision: latestState.revision,
      modeEpoch: nextEpoch,
      rolledBackHead: nextHead,
    });
    setV3HeadPointer(nextHead);
    clearAllInflightCandidates();
    cacheStateSnapshot(latestState);
    return { ok: true, mode: 'legacy', revision: latestState.revision, sha256: expectedSha };
  } finally {
    rbLock.releaseLock();
  }
}

function gcUnreferencedV3Files(opts) {
  const execute = Boolean(opts && opts.apply === true);
  const head = readV3HeadPointer();
  if (!head) {
    const marker = readV3CutoverMarker();
    if (marker && marker.active) {
      throw new Error('GC_ABORTED_MISSING_HEAD_AFTER_CUTOVER');
    }
    return { ok: true, dryRun: !execute, candidates: [], trashed: 0, kept: 0 };
  }
  const folder = getV3StorageFolder();
  const referenced = {};
  function collectManifestStrict(manifestId, expectedSha, required) {
    if (!manifestId || !expectedSha) {
      if (required) throw new Error('GC_ABORTED_INCOMPLETE_HEAD: missing manifestFileId or manifestSha256');
      return;
    }
    if (referenced[manifestId]) return;
    let raw;
    try {
      raw = DriveApp.getFileById(manifestId).getBlob().getDataAsString('UTF-8');
    } catch (e) {
      if (required) throw new Error('GC_ABORTED_UNREADABLE_MANIFEST: ' + manifestId + ' (' + e + ')');
      return;
    }
    if (expectedSha && computeSha256Hex(raw) !== expectedSha) {
      if (required) throw new Error('GC_ABORTED_MANIFEST_SHA_MISMATCH: ' + manifestId);
      return;
    }
    const m = JSON.parse(raw);
    if (!m || !m.parts || typeof m.parts !== 'object') {
      if (required) throw new Error('GC_ABORTED_INVALID_MANIFEST: ' + manifestId);
      return;
    }
    referenced[manifestId] = true;
    const keys = Object.keys(m.parts);
    for (let i = 0; i < keys.length; i++) {
      const partMeta = m.parts[keys[i]];
      if (!partMeta) continue;
      if (partMeta.fileId) referenced[partMeta.fileId] = true;
      if (partMeta.baseFileId) referenced[partMeta.baseFileId] = true;
      if (partMeta.arrayChunks && typeof partMeta.arrayChunks === 'object') {
        const cfKeys = Object.keys(partMeta.arrayChunks);
        for (let fi = 0; fi < cfKeys.length; fi++) {
          const list = partMeta.arrayChunks[cfKeys[fi]] || [];
          for (let ci = 0; ci < list.length; ci++) {
            if (list[ci] && list[ci].fileId) referenced[list[ci].fileId] = true;
          }
        }
      }
    }
  }
  collectManifestStrict(head.manifestFileId, head.manifestSha256, true);
  if (head.parentGenerationId) {
    if (!head.previousHead || typeof head.previousHead !== 'object') {
      throw new Error('GC_ABORTED_MISSING_PREVIOUS_HEAD: parent=' + head.parentGenerationId);
    }
    collectManifestStrict(head.previousHead.manifestFileId, head.previousHead.manifestSha256, true);
  } else if (head.previousHead !== null && head.previousHead !== undefined) {
    collectManifestStrict(head.previousHead.manifestFileId, head.previousHead.manifestSha256, true);
  }
  const inflight = readInflightCandidates(true);
  for (let ii = 0; ii < inflight.length; ii++) {
    collectManifestStrict(inflight[ii].manifestFileId, inflight[ii].manifestSha256, true);
  }
  const ownedIds = readOwnedV3FileIds();
  const candidates = [];
  let trashed = 0;
  const trashedIds = [];
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    const fid = f.getId();
    const fname = typeof f.getName === 'function' ? String(f.getName() || '') : '';
    if (!V3_OWNED_FILE_RE.test(fname) || !ownedIds[fid]) continue;
    if (!referenced[fid]) {
      candidates.push({ id: fid, name: fname, file: f });
    }
  }
  if (execute && candidates.length > 0) {
    // Re-verify active head & inflight candidates immediately before trashing any file
    const liveHead = readV3HeadPointer();
    if (
      !liveHead ||
      liveHead.generationId !== head.generationId ||
      liveHead.manifestFileId !== head.manifestFileId ||
      liveHead.manifestSha256 !== head.manifestSha256
    ) {
      throw new Error('GC_ABORTED_HEAD_CHANGED');
    }
    const freshInflight = readInflightCandidates(true);
    for (let fi = 0; fi < freshInflight.length; fi++) {
      collectManifestStrict(freshInflight[fi].manifestFileId, freshInflight[fi].manifestSha256, true);
    }
    for (let ci = 0; ci < candidates.length; ci++) {
      const cand = candidates[ci];
      if (referenced[cand.id]) continue;
      cand.file.setTrashed(true);
      trashed++;
      trashedIds.push(cand.id);
    }
    unregisterOwnedV3FileIds(trashedIds);
  }
  return {
    ok: true,
    dryRun: !execute,
    candidates: candidates.map(function (c) { return { id: c.id, name: c.name }; }),
    trashed: trashed,
    kept: Object.keys(referenced).length,
  };
}

function readDriveState() {
  const head = readV3HeadPointer();
  if (!head) {
    const marker = readV3CutoverMarker();
    if (marker && marker.active) {
      throw new Error('LOST_V3_POINTER_AFTER_CUTOVER');
    }
  }
  if (head && head.mode === 'v3') {
    try {
      return readGeneration(head);
    } catch (e) {
      let liveHead = null;
      try {
        liveHead = readV3HeadPointer();
      } catch (_) {}
      // If a newer generation or mode switch superseded our read, never clobber or lock the newer head
      if (liveHead && (liveHead.generationId !== head.generationId || liveHead.mode !== head.mode)) {
        if (liveHead.mode === 'v3') {
          return readGeneration(liveHead);
        }
        // Switched to legacy/shadow: fall through to legacy read below
      } else {
        const msg = String(e || '');
        const isConfirmedIntegrity =
          /V3_MANIFEST_|V3_PART_SHA_MISMATCH|V3_JOIN_STATE_MISMATCH|Drive file not found|CORRUPT_V3_POINTER/.test(msg);
        if (isConfirmedIntegrity) {
          try {
            const checkAgain = readV3HeadPointer();
            if (checkAgain && checkAgain.generationId === head.generationId && checkAgain.mode === head.mode) {
              setV3HeadPointer(
                Object.assign({}, checkAgain, { readOnlyLocked: true, lockReason: msg.slice(0, 140) })
              );
            }
          } catch (_) {}
        }
        throw e;
      }
    }
  }
  const file = DriveApp.getFileById(STATE_FILE_ID);
  const raw = file.getBlob().getDataAsString('UTF-8');
  if (!raw || !raw.trim()) {
    throw new Error('EMPTY_STATE_FILE');
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('CORRUPT_STATE_JSON');
  }
  if (typeof parsed.version === 'number' && parsed.version > SERVER_SCHEMA_VERSION) {
    throw new Error('UNSUPPORTED_SCHEMA_VERSION: ' + parsed.version);
  }
  return parsed;
}

function writeDriveState(state, opts) {
  const options = opts || {};
  const head = readV3HeadPointer();
  if (!head) {
    const marker = readV3CutoverMarker();
    if (marker && marker.active) {
      throw new Error('LOST_V3_POINTER_AFTER_CUTOVER');
    }
  }
  if (head && head.readOnlyLocked) {
    throw new Error('V3_STORAGE_LOCKED: ' + (head.lockReason || 'integrity failure'));
  }
  if (head && (head.mode === 'v3' || head.mode === 'shadow')) {
    const payloadSha = computeSha256Hex(canonicalJsonStringify(state));
    if (options.expectedGenerationId && head.generationId !== options.expectedGenerationId) {
      throw new Error('STALE_GENERATION_PARENT: expected=' + options.expectedGenerationId + ' actual=' + head.generationId);
    }
    if (options.opId && head.lastOpId && head.lastOpId === options.opId) {
      if (head.lastPayloadSha256 && payloadSha !== head.lastPayloadSha256) {
        throw new Error('OPID_DIVERGENT_PAYLOAD: opId=' + options.opId);
      }
      if (head.mode === 'v3') {
        cacheStateSnapshot(readGeneration(head));
      }
      return;
    }
    if (typeof head.revision === 'number' && typeof state.revision === 'number') {
      if (state.revision < head.revision) {
        throw new Error('STALE_STATE_REVISION: incoming=' + state.revision + ' head=' + head.revision);
      }
      if (
        state.revision === head.revision &&
        head.lastPayloadSha256 &&
        payloadSha !== head.lastPayloadSha256 &&
        !options.allowSameRevision
      ) {
        throw new Error('STALE_STATE_REVISION: divergent payload at revision ' + state.revision);
      }
    }
  }
  if (head && head.mode === 'v3') {
    const candidate = prepareGeneration(state, head);
    verifyGeneration(candidate.manifestFileId, candidate.manifestSha256, state);
    commitGeneration(head, candidate, options.opId || null, 'v3');
    cacheStateSnapshot(state);
    return;
  }
  const file = DriveApp.getFileById(STATE_FILE_ID);
  file.setContent(JSON.stringify(state, null, 2));
  if (head && head.mode === 'shadow') {
    setShadowLag(state.revision || 1, 'pending');
    cacheStateSnapshot(state);
    const candidate = prepareGeneration(state, head);
    verifyGeneration(candidate.manifestFileId, candidate.manifestSha256, state);
    commitGeneration(head, candidate, options.opId || null, 'shadow');
    clearShadowLag();
  }
  cacheStateSnapshot(state);
}

function uid(prefix) {
  return prefix + '-' + new Date().getTime().toString(36) + '-' + Math.random().toString(36).slice(2, 5);
}

function stampFieldUpdatedAt(item, fields, nowIso) {
  if (!item || !Array.isArray(fields) || !fields.length) return;
  if (!item.fieldUpdatedAt || typeof item.fieldUpdatedAt !== 'object') {
    item.fieldUpdatedAt = {};
  }
  for (let i = 0; i < fields.length; i++) {
    item.fieldUpdatedAt[fields[i]] = nowIso;
  }
}

function enqueueCaldavOp(state, op) {
  if (!state || !op || !op.uid) return;
  state.icloudPending = mergeIcloudPending(state.icloudPending || [], [op]);
}

function recordServerDeletedId(state, id, nextRev) {
  if (!id) return;
  const rev = typeof nextRev === 'number' && !isNaN(nextRev) ? nextRev : (state.revision || 1) + 1;
  const list = Array.isArray(state.deletedIds) ? state.deletedIds.slice() : [];
  if (list.indexOf(id) === -1) list.push(id);
  if (list.length > 300) {
    state.minSupportedRevision = Math.max(state.minSupportedRevision || 1, rev);
    state.deletedIds = list.slice(-300);
  } else {
    state.deletedIds = list;
  }
  state.deletedEpochs =
    state.deletedEpochs && typeof state.deletedEpochs === 'object' ? state.deletedEpochs : {};
  state.deletedEpochs[id] = rev;
  const epochKeys = Object.keys(state.deletedEpochs);
  if (epochKeys.length > 600) {
    epochKeys.slice(0, epochKeys.length - 600).forEach(function (k) {
      delete state.deletedEpochs[k];
    });
  }
}

function recordConfirmedRequest(state, reqId, payload) {
  if (!reqId) return;
  const list = Array.isArray(state.confirmedRequestIds) ? state.confirmedRequestIds.slice() : [];
  const filtered = list.filter(function (x) { return x && x.id !== reqId; });
  filtered.push({
    id: reqId,
    at: new Date().toISOString(),
    mode: payload.mode || 'instant',
    usedAi: Boolean(payload.usedAi),
    results: payload.results || [],
    memorySaved: payload.memorySaved || [],
    memoryDeleted: payload.memoryDeleted || [],
  });
  state.confirmedRequestIds = filtered.slice(-100);
}

function getConfirmedRequest(state, reqId) {
  if (!reqId || !Array.isArray(state.confirmedRequestIds)) return null;
  for (let i = state.confirmedRequestIds.length - 1; i >= 0; i--) {
    if (state.confirmedRequestIds[i] && state.confirmedRequestIds[i].id === reqId) {
      return state.confirmedRequestIds[i];
    }
  }
  return null;
}

function isWelcomeDemoId(id) {
  const s = String(id || '');
  return s.indexOf('tsk-welcome-') === 0 || s.indexOf('ddl-welcome-') === 0;
}

function tsOf(it) {
  const ms = Date.parse((it && (it.updatedAt || it.createdAt)) || '');
  return isNaN(ms) ? 0 : ms;
}

function mergeEntityItem(sItem, cItem) {
  const sFieldTs = (sItem && sItem.fieldUpdatedAt) || {};
  const cFieldTs = (cItem && cItem.fieldUpdatedAt) || {};
  const hasFieldTs = Object.keys(sFieldTs).length > 0 || Object.keys(cFieldTs).length > 0;
  const sTs = tsOf(sItem);
  const cTs = tsOf(cItem);
  if (!hasFieldTs) {
    return sTs > cTs ? sItem : cItem;
  }
  const merged = Object.assign({}, sTs > cTs ? cItem : sItem, sTs > cTs ? sItem : cItem);
  const mergedFieldTs = Object.assign({}, sFieldTs);
  const keys = {};
  Object.keys(sItem || {}).forEach(function (k) { keys[k] = true; });
  Object.keys(cItem || {}).forEach(function (k) { keys[k] = true; });
  Object.keys(keys).forEach(function (k) {
    if (k === 'id' || k === 'createdAt' || k === 'updatedAt' || k === 'fieldUpdatedAt') return;
    const sf = Date.parse(sFieldTs[k] || '') || 0;
    const cf = Date.parse(cFieldTs[k] || '') || 0;
    if (sf || cf) {
      const clientWins = cf > sf || (cf === sf && cTs >= sTs);
      if (clientWins) {
        merged[k] = cItem[k];
        mergedFieldTs[k] = cFieldTs[k] || cItem.updatedAt || new Date().toISOString();
      } else {
        merged[k] = sItem[k];
        mergedFieldTs[k] = (sTs > sf ? sItem.updatedAt : sFieldTs[k]) || sItem.updatedAt || new Date().toISOString();
      }
    }
  });
  merged.updatedAt = new Date(Math.max(sTs, cTs) || Date.now()).toISOString();
  merged.fieldUpdatedAt = mergedFieldTs;
  return merged;
}

function mergeEntityArray(serverArr, clientArr, deletedMap, stripDemo) {
  const sList = Array.isArray(serverArr) ? serverArr : [];
  const cList = Array.isArray(clientArr) ? clientArr : [];
  const sMap = {};
  sList.forEach(function (it) {
    if (it && it.id) sMap[it.id] = it;
  });

  const out = [];
  const seen = {};

  cList.forEach(function (cItem) {
    if (!cItem || !cItem.id) return;
    if (deletedMap[cItem.id]) return;
    if (stripDemo && isWelcomeDemoId(cItem.id)) return;
    seen[cItem.id] = true;
    const sItem = sMap[cItem.id];
    if (!sItem) {
      out.push(cItem);
      return;
    }
    out.push(mergeEntityItem(sItem, cItem));
  });

  sList.forEach(function (sItem) {
    if (!sItem || !sItem.id) return;
    if (seen[sItem.id] || deletedMap[sItem.id]) return;
    if (stripDemo && isWelcomeDemoId(sItem.id)) return;
    out.push(sItem);
  });

  return out;
}

function doGet(e) {
  try {
    const cfg = getServerConfig(false);
    const params = (e && e.parameter) || {};
    if (!checkKey(params.key, cfg)) {
      return jsonResponse({ ok: false, error: 'Неверный секретный ключ' });
    }
    const state = readStateHot();

    if (params.action === 'health') {
      const triggers = ScriptApp.getProjectTriggers().map(function (t) {
        return {
          handler: t.getHandlerFunction(),
          source: String(t.getTriggerSource()),
          eventType: String(t.getEventType()),
        };
      });
      return jsonResponse({
        ok: true,
        version: SERVER_API_VERSION,
        buildId: SERVER_BUILD_ID,
        schemaVersion: SERVER_SCHEMA_VERSION,
        protocolVersion: SERVER_PROTOCOL_VERSION,
        reminderLeadMins: 60,
        reminderWindowMins: [35, 68],
        serverTime: fmtISO(new Date()) + ' ' + fmtHHMM(new Date()),
        timezone: TIMEZONE,
        revision: state.revision || 1,
        pendingIcloudCount: Array.isArray(state.icloudPending) ? state.icloudPending.length : 0,
        deadLetterIcloudCount: Array.isArray(state.icloudDeadLetter) ? state.icloudDeadLetter.length : 0,
        triggers: triggers,
        counts: {
          customEvents: (state.customEvents || []).length,
          tasks: (state.tasks || []).length,
          deadlines: (state.deadlines || []).length,
          inbox: (state.inbox || []).length,
          memory: (state.memory || []).length,
          habits: (state.habits || []).length,
        },
        integrations: {
          telegram: Boolean(cfg.telegramBotToken && cfg.telegramChatId),
          icloud: Boolean(cfg.icloudEmail && cfg.icloudAppPassword && cfg.icloudCalendarUrl),
          gemini: Boolean(cfg.geminiApiKey),
          geminiDiag: readGeminiDiag(),
        },
        storage: getStorageHealthSummary(),
      });
    }

    const forceIcs = params.forceRefreshIcs === '1' || params.forceRefreshIcs === 'true';
    const icsInfo =
      !forceIcs && isLessonsCacheWarm(state)
        ? { lessons: Array.isArray(state.lessonsCache) ? state.lessonsCache : [], updatedAt: state.lessonsUpdatedAt || '', stale: false }
        : getCombinedIcsLessons(state, forceIcs);
    return jsonResponse({
      ok: true,
      version: SERVER_API_VERSION,
      buildId: SERVER_BUILD_ID,
      schemaVersion: SERVER_SCHEMA_VERSION,
      protocolVersion: SERVER_PROTOCOL_VERSION,
      state: state,
      lessons: icsInfo.lessons,
      lessonsUpdatedAt: icsInfo.updatedAt,
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err.message || err) });
  }
}

function doPost(e) {
  const cfg = getServerConfig(false);
  const params = (e && e.parameter) || {};
  const rawBody = (e && e.postData && e.postData.contents) || '{}';
  let body = {};
  try {
    body = JSON.parse(rawBody);
  } catch (_) {
    return jsonResponse({ ok: false, error: 'Invalid JSON' });
  }

  // --- Ветка А: Вебхук от Telegram (прямой HTTP 200 без 302 редиректа + дедупликация update_id) ---
  if (typeof body.update_id === 'number' && cfg.telegramBotToken) {
    const expectedTgSecret = String(cfg.telegramWebhookSecret || '');
    if (expectedTgSecret.length >= 32 && safeEq(String(params.tg || ''), expectedTgSecret)) {
      const cache = CacheService.getScriptCache();
      const dedupKey = 'tg_upd_' + body.update_id;
      if (!cache.get(dedupKey)) {
        cache.put(dedupKey, '1', 21600);
        try {
          handleTelegramUpdate(body, cfg);
        } catch (tgErr) {
          Logger.log('Telegram handler error: ' + String(tgErr && tgErr.stack ? tgErr.stack : tgErr));
          cache.remove(dedupKey);
          notifyTelegramFailure(body, cfg);
        }
      }
      return HtmlService.createHtmlOutput('OK');
    }
  }

  // --- Ветка Б: Запросы от PWA и Apple Shortcuts ---
  if (!checkKey(body.key, cfg)) {
    return jsonResponse({ ok: false, error: 'Неверный секретный ключ' });
  }

  if (body.action === 'health') {
    const state = readDriveState();
    const triggers = ScriptApp.getProjectTriggers().map(function (t) {
      return {
        handler: t.getHandlerFunction(),
        source: String(t.getTriggerSource()),
        eventType: String(t.getEventType()),
      };
    });
    return jsonResponse({
      ok: true,
      version: SERVER_API_VERSION,
      buildId: SERVER_BUILD_ID,
      schemaVersion: SERVER_SCHEMA_VERSION,
      protocolVersion: SERVER_PROTOCOL_VERSION,
      reminderLeadMins: 60,
      reminderWindowMins: [35, 68],
      serverTime: fmtISO(new Date()) + ' ' + fmtHHMM(new Date()),
      timezone: TIMEZONE,
      revision: state.revision || 1,
      pendingIcloudCount: Array.isArray(state.icloudPending) ? state.icloudPending.length : 0,
      deadLetterIcloudCount: Array.isArray(state.icloudDeadLetter) ? state.icloudDeadLetter.length : 0,
      triggers: triggers,
      counts: {
        tasks: (state.tasks || []).length,
        customEvents: (state.customEvents || []).length,
        deadlines: (state.deadlines || []).length,
        inbox: (state.inbox || []).length,
        memory: (state.memory || []).length,
        habits: (state.habits || []).length,
      },
      integrations: {
        telegram: Boolean(cfg.telegramBotToken && cfg.telegramChatId),
        icloud: Boolean(cfg.icloudEmail && cfg.icloudAppPassword && cfg.icloudCalendarUrl),
        gemini: Boolean(cfg.geminiApiKey),
        geminiDiag: readGeminiDiag(),
      },
      storage: getStorageHealthSummary(),
    });
  }

  if (body.action === 'revision') {
    let meta = readCachedRevisionMeta();
    if (!meta) {
      const state = readStateHot();
      meta = buildRevisionMeta(state);
    }
    return jsonResponse({
      ok: true,
      version: SERVER_API_VERSION,
      buildId: SERVER_BUILD_ID,
      schemaVersion: SERVER_SCHEMA_VERSION,
      protocolVersion: SERVER_PROTOCOL_VERSION,
      revision: meta.revision,
      minSupportedRevision: meta.minSupportedRevision,
      updatedAt: meta.updatedAt,
      pendingIcloudCount: meta.pendingIcloudCount,
      deadLetterIcloudCount: meta.deadLetterIcloudCount,
    });
  }

  if (body.action === 'pull') {
    const forceIcs = Boolean(body.forceRefreshIcs);
    if (!forceIcs && typeof body.sinceRevision === 'number' && body.sinceRevision > 0) {
      let meta = readCachedRevisionMeta();
      if (!meta) {
        const fresh = readStateHot();
        meta = buildRevisionMeta(fresh);
      }
      if (meta.revision === body.sinceRevision && meta.minSupportedRevision <= body.sinceRevision) {
        return jsonResponse({
          ok: true,
          unchanged: true,
          version: SERVER_API_VERSION,
          buildId: SERVER_BUILD_ID,
          schemaVersion: SERVER_SCHEMA_VERSION,
          protocolVersion: SERVER_PROTOCOL_VERSION,
          revision: meta.revision,
          minSupportedRevision: meta.minSupportedRevision,
          updatedAt: meta.updatedAt,
          pendingIcloudCount: meta.pendingIcloudCount,
          deadLetterIcloudCount: meta.deadLetterIcloudCount,
        });
      }
    }
    const state = readStateHot();
    const icsInfo =
      !forceIcs && isLessonsCacheWarm(state)
        ? { lessons: Array.isArray(state.lessonsCache) ? state.lessonsCache : [], updatedAt: state.lessonsUpdatedAt || '', stale: false }
        : getCombinedIcsLessons(state, forceIcs);
    return jsonResponse({
      ok: true,
      version: SERVER_API_VERSION,
      buildId: SERVER_BUILD_ID,
      schemaVersion: SERVER_SCHEMA_VERSION,
      protocolVersion: SERVER_PROTOCOL_VERSION,
      state: state,
      lessons: icsInfo.lessons,
      lessonsUpdatedAt: icsInfo.updatedAt,
    });
  }

  if (body.action === 'config.setGeminiKey') {
    const newKey = typeof body.geminiApiKey === 'string' ? body.geminiApiKey.trim() : '';
    if (newKey.length < 20 || /\s/.test(newKey)) {
      return jsonResponse({ ok: false, error: 'Некорректный формат geminiApiKey' });
    }
    const cfgLock = LockService.getScriptLock();
    if (!cfgLock.tryLock(20000)) {
      return jsonResponse({ ok: false, error: 'Сервер занят, повторите', retry: true });
    }
    try {
      const cfgFile = DriveApp.getFileById(CONFIG_FILE_ID);
      const freshCfg = JSON.parse(cfgFile.getBlob().getDataAsString('UTF-8'));
      freshCfg.geminiApiKey = newKey;
      if (Array.isArray(body.geminiModels) && body.geminiModels.length) {
        freshCfg.geminiModels = body.geminiModels
          .map(function (m) { return String(m || '').trim(); })
          .filter(Boolean);
      }
      cfgFile.setContent(JSON.stringify(freshCfg, null, 2));
      const cfgCache = CacheService.getScriptCache();
      cfgCache.put('hq_srv_cfg_v2', JSON.stringify(freshCfg), 3600);
      cfgCache.remove('last_gemini_diag_v1');
      cfgCache.remove('tg_gemini_402_warn_v1');
      return jsonResponse({
        ok: true,
        updated: true,
        hasGeminiKey: true,
        models: freshCfg.geminiModels || ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
      });
    } finally {
      cfgLock.releaseLock();
    }
  }

  // Мгновенный ИИ-разбор: читаем снимок и вызываем Gemini ДО захвата блокировки (8.3)
  let preClassified = null;
  const isSmartAdd =
    (body.action === 'smart.add' || body.action === 'inbox.add') &&
    !Boolean(body.forceInbox) &&
    String(body.text || '').trim().indexOf('? ') !== 0;
  if (isSmartAdd) {
    const reqIdPre = body.requestId ? String(body.requestId).trim() : '';
    const reqCachePre = reqIdPre ? CacheService.getScriptCache() : null;
    if (!(reqIdPre && reqCachePre && reqCachePre.get('req_' + reqIdPre))) {
      const cleanPre = String(body.text || '').trim();
      if (cleanPre) {
        try {
          const snap = readStateHot();
          if (!getConfirmedRequest(snap, reqIdPre)) {
            preClassified = prepareIncomingClassification(snap, cfg, cleanPre, null, null, '');
          }
        } catch (_) {
          preClassified = null;
        }
      }
    }
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    return jsonResponse({ ok: false, error: 'Сервер занят, повторите', retry: true });
  }
  let locked = true;
  try {
    const current = readDriveState();

    if (body.action === 'icloud.retryFailed') {
      const dl = Array.isArray(current.icloudDeadLetter) ? current.icloudDeadLetter : [];
      const curPending = Array.isArray(current.icloudPending) ? current.icloudPending : [];
      let scoped = false;
      let filterSet = null;
      if (Object.prototype.hasOwnProperty.call(body, 'uids') && body.uids !== undefined) {
        if (!Array.isArray(body.uids)) {
          return jsonResponse({
            ok: false,
            error: 'Некорректный фильтр uids',
            retried: 0,
            retriedCount: 0,
            pendingCount: curPending.length,
            deadLetterCount: dl.length,
          });
        }
        if (body.uids.length === 0) {
          return jsonResponse({
            ok: true,
            retried: 0,
            retriedCount: 0,
            pendingCount: curPending.length,
            deadLetterCount: dl.length,
          });
        }
        filterSet = {};
        for (let fi = 0; fi < body.uids.length; fi++) {
          const rawUid = body.uids[fi];
          if (typeof rawUid !== 'string' || !rawUid.trim()) {
            return jsonResponse({
              ok: false,
              error: 'Некорректный фильтр uids',
              retried: 0,
              retriedCount: 0,
              pendingCount: curPending.length,
              deadLetterCount: dl.length,
            });
          }
          filterSet[rawUid.trim()] = true;
        }
        scoped = true;
      }

      const currentDeletedMap = {};
      (current.deletedIds || []).forEach(function (did) {
        if (did) currentDeletedMap[String(did)] = true;
      });
      const activePendingByUid = {};
      curPending.forEach(function (item) {
        if (item && item.uid) activePendingByUid[item.uid] = item;
      });

      const toRetry = [];
      const remainingDl = [];
      const retriedUidSet = {};
      let stateChanged = false;

      dl.forEach(function (item) {
        if (!item || !item.uid) return;
        if (scoped && !filterSet[item.uid]) {
          remainingDl.push(item);
          return;
        }
        // Newer pending op (e.g. DELETE) supersedes stale dead-letter entry
        if (activePendingByUid[item.uid]) {
          stateChanged = true;
          return;
        }
        // Stale dead-letter PUT must never cancel a newer DELETE
        if (item.op === 'put' && currentDeletedMap[item.uid]) {
          stateChanged = true;
          return;
        }
        toRetry.push(
          Object.assign({}, item, {
            opId: uid('calop-retry'),
            attempts: 0,
            nextRetryAt: 0,
            failedPermanently: false,
            needsIntervention: false,
            lastError: '',
          })
        );
        retriedUidSet[item.uid] = true;
        stateChanged = true;
      });

      const nextPending = [];
      curPending.forEach(function (item) {
        if (!item || !item.uid) return;
        if (scoped && !filterSet[item.uid]) {
          // Leave out-of-scope UIDs completely untouched (backoff, attempts, opId)
          nextPending.push(item);
          return;
        }
        if (item.op === 'put' && currentDeletedMap[item.uid]) {
          stateChanged = true;
          return;
        }
        nextPending.push(
          Object.assign({}, item, {
            failedPermanently: false,
            attempts: 0,
            nextRetryAt: 0,
          })
        );
        retriedUidSet[item.uid] = true;
        stateChanged = true;
      });

      if (stateChanged) {
        current.icloudPending = mergeIcloudPending(nextPending, toRetry);
        current.icloudDeadLetter = remainingDl;
        current.updatedAt = new Date().toISOString();
        writeDriveState(current, { allowSameRevision: true, expectedGenerationId: getExpectedV3GenId() });
      }
      lock.releaseLock();
      locked = false;

      const retriedUids = Object.keys(retriedUidSet);
      if (retriedUids.length > 0) {
        drainIcloudPendingWithLease(cfg, {
          respectBackoff: false,
          uidFilter: scoped ? filterSet : null,
        });
      }
      const after = readDriveState();
      return jsonResponse({
        ok: true,
        retried: retriedUids.length,
        retriedCount: retriedUids.length,
        pendingCount: (after.icloudPending || []).length,
        deadLetterCount: (after.icloudDeadLetter || []).length,
      });
    }

    // Мгновенный умный разбор (из PWA или Apple Shortcuts) + очередь CalDAV iCloud
    if (body.action === 'smart.add' || body.action === 'inbox.add') {
      const reqId = body.requestId ? String(body.requestId).trim() : '';
      const reqCache = reqId ? CacheService.getScriptCache() : null;
      const durableHit = getConfirmedRequest(current, reqId);
      if (durableHit) {
        if (reqCache) reqCache.put('req_' + reqId, '1', 21600);
        return jsonResponse({
          ok: true,
          mode: durableHit.mode || 'instant',
          deduped: true,
          usedAi: Boolean(durableHit.usedAi),
          results: durableHit.results || [],
          memorySaved: durableHit.memorySaved || [],
          memoryDeleted: durableHit.memoryDeleted || [],
          state: current,
          revision: current.revision,
          pendingIcloudCount: Array.isArray(current.icloudPending) ? current.icloudPending.length : 0,
        });
      }
      if (reqId && reqCache && reqCache.get('req_' + reqId)) {
        return jsonResponse({
          ok: true,
          mode: 'instant',
          deduped: true,
          results: [],
          state: current,
          revision: current.revision,
          pendingIcloudCount: Array.isArray(current.icloudPending) ? current.icloudPending.length : 0,
        });
      }

      const text = String(body.text || '').trim().slice(0, 4000);
      if (!text) return jsonResponse({ ok: false, error: 'Пустой текст' });
      const forceInbox = Boolean(body.forceInbox) || text.indexOf('? ') === 0;
      const cleanText = text.indexOf('? ') === 0 ? text.slice(2).trim() : text;

      if (forceInbox) {
        const item = {
          id: uid('inb'),
          text: cleanText,
          tag: detectTag(cleanText),
          createdAt: new Date().toISOString(),
          source: body.action === 'smart.add' ? 'pwa' : 'shortcut',
        };
        current.inbox = [item].concat(Array.isArray(current.inbox) ? current.inbox : []);
        current.revision = (current.revision || 1) + 1;
        current.updatedAt = new Date().toISOString();
        recordConfirmedRequest(current, reqId, { mode: 'inbox', usedAi: false, results: [item] });
        writeDriveState(current);
        if (reqId && reqCache) reqCache.put('req_' + reqId, '1', 21600);
        return jsonResponse({ ok: true, mode: 'inbox', usedAi: false, added: item, state: current });
      }

      const result = processIncomingInstant(
        current,
        cfg,
        cleanText,
        null,
        null,
        body.action === 'smart.add' ? 'PWA' : 'Shortcuts',
        '',
        preClassified,
        true // deferFlush: write state+queue under lock, flush CalDAV outside lock
      );
      recordConfirmedRequest(current, reqId, {
        mode: 'instant',
        usedAi: Boolean(result.usedAi),
        results: result.placed,
        memorySaved: result.memorySaved,
        memoryDeleted: result.memoryDeleted,
      });
      writeDriveState(current);
      if (reqId && reqCache) reqCache.put('req_' + reqId, '1', 21600);

      const pendingSnapshot = Array.isArray(current.icloudPending) ? current.icloudPending.slice() : [];
      lock.releaseLock();
      locked = false;

      let finalState = current;
      if (pendingSnapshot.length > 0) {
        drainIcloudPendingWithLease(cfg, {
          respectBackoff: true,
          maxPasses: 1,
          deferBackoffOnFirstFailure: true,
        });
        const latest = readStateHot();
        const stillPending = {};
        (latest.icloudPending || []).forEach(function (item) {
          if (item && item.uid) stillPending[item.uid] = true;
        });
        const stillDead = {};
        (latest.icloudDeadLetter || []).forEach(function (item) {
          if (item && item.uid) stillDead[item.uid] = true;
        });
        (result.placed || []).forEach(function (p) {
          const pUid = p.icloudUid || p.id;
          if (pUid && (p.op === 'delete' || ((p.kind === 'task' || p.kind === 'event') && p.startTime))) {
            if (!stillPending[pUid] && !stillDead[pUid]) {
              p.icloudOk = true;
              p.icloudStatus = 'in_calendar';
            } else {
              p.icloudOk = false;
              p.icloudStatus = 'pending_icloud';
            }
          }
        });
        finalState = latest;
      }

      return jsonResponse({
        ok: true,
        mode: 'instant',
        usedAi: Boolean(result.usedAi),
        results: result.placed,
        memorySaved: result.memorySaved,
        memoryDeleted: result.memoryDeleted,
        state: finalState,
        revision: finalState.revision,
        pendingIcloudCount: Array.isArray(finalState.icloudPending) ? finalState.icloudPending.length : 0,
      });
    }

    if (body.action === 'icloud.syncEvent' && body.event) {
      const ev = body.event;
      const putRes = icloudPutEvent(cfg, {
        uid: ev.icloudUid || uid('dhq-ev'),
        title: ev.title,
        date: ev.date,
        startTime: ev.startTime,
        endTime: ev.endTime,
        location: ev.location || '',
        description: ev.description || 'Добавлено через Штаб дня',
      });
      return jsonResponse(putRes);
    }

    if (body.action === 'icloud.deleteEvent' && body.icloudUid) {
      const delRes = icloudDeleteEvent(cfg, body.icloudUid);
      return jsonResponse(delRes);
    }

    if (body.action === 'gcal.sync') {
      const evs = Array.isArray(body.events) ? body.events : [];
      const nowIso = new Date().toISOString();
      current.gcalEventsCache = evs;
      current.gcalUpdatedAt = nowIso;
      current.revision = (current.revision || 1) + 1;
      current.updatedAt = nowIso;
      current.agentLogs = [
        {
          id: uid('log'),
          timestamp: nowIso,
          summary: 'Синхронизирован Google Календарь: ' + evs.length + ' событий',
        },
      ]
        .concat(Array.isArray(current.agentLogs) ? current.agentLogs : [])
        .slice(0, 25);
      writeDriveState(current);
      return jsonResponse({ ok: true, count: evs.length, revision: current.revision });
    }

    if (body.action === 'test.reminder') {
      if (!cfg.telegramBotToken || !cfg.telegramChatId) {
        return jsonResponse({ ok: false, error: 'Telegram-бот не настроен' });
      }
      const nowStr = fmtHHMM(new Date());
      const tgRes = tgSend(
        cfg.telegramBotToken,
        cfg.telegramChatId,
        '🔔 *Проверка уведомлений «Штаба дня» (' +
          nowStr +
          ')*\nАвтоматические напоминания за *1 час* до событий календаря, пар и слотов задач работают штатно.',
        null
      );
      return jsonResponse({ ok: Boolean(tgRes && tgRes.ok) });
    }

    if (body.action === 'push' && body.state) {
      const incoming = body.state;
      const nowIso = new Date().toISOString();
      const stripDemo = (current.revision || 1) > 2;

      // F3 / A4: Partition incoming opIds into already-confirmed vs new BEFORE applying restores
      const incomingOpIds = Array.isArray(body.opIds)
        ? body.opIds.map(String).filter(Boolean)
        : [];
      const prevConfirmedOps = Array.isArray(current.confirmedOpIds) ? current.confirmedOpIds : [];
      const prevRestoreHistory =
        current.confirmedRestoreHistory && typeof current.confirmedRestoreHistory === 'object'
          ? Object.assign({}, current.confirmedRestoreHistory)
          : {};
      const confirmedLookup = {};
      prevConfirmedOps.forEach(function (oid) { confirmedLookup[oid] = true; });
      Object.keys(prevRestoreHistory).forEach(function (oid) { confirmedLookup[oid] = true; });

      const alreadyConfirmedOpIds = [];
      const newOpIds = [];
      incomingOpIds.forEach(function (oid) {
        if (confirmedLookup[oid]) {
          alreadyConfirmedOpIds.push(oid);
        } else {
          newOpIds.push(oid);
        }
      });

      if (incomingOpIds.length > 0 && newOpIds.length === 0) {
        repairShadowMirrorIfLagged(current);
        const dedupState = Object.assign({}, current);
        delete dedupState.lessonsCache;
        delete dedupState.agentLogs;
        return jsonResponse({
          ok: true,
          deduped: true,
          version: SERVER_API_VERSION,
          buildId: SERVER_BUILD_ID,
          schemaVersion: SERVER_SCHEMA_VERSION,
          protocolVersion: SERVER_PROTOCOL_VERSION,
          revision: current.revision || 1,
          minSupportedRevision: Number(current.minSupportedRevision || 1),
          confirmedOpIds: incomingOpIds,
          state: dedupState,
        });
      }

      // A4 / P1 #3: Reject stale OR legacy (missing baseRevision) clients once tombstones have pruned
      const hasExplicitBase =
        body.baseRevision !== undefined &&
        body.baseRevision !== null &&
        body.baseRevision !== '' &&
        !isNaN(Number(body.baseRevision));
      const clientBaseRev = hasExplicitBase
        ? Number(body.baseRevision)
        : typeof incoming.revision === 'number'
        ? incoming.revision
        : 0;
      const minSupported = Number(current.minSupportedRevision || 1);
      if (minSupported > 1 && (!hasExplicitBase || clientBaseRev < minSupported)) {
        return jsonResponse({
          ok: false,
          code: 'STALE_REVISION',
          requireResync: true,
          minSupportedRevision: minSupported,
          serverRevision: current.revision || 1,
          error: 'Локальная база устарела. Сначала обновите данные с сервера.',
        });
      }

      const prevDeletedEpochs =
        current.deletedEpochs && typeof current.deletedEpochs === 'object'
          ? Object.assign({}, current.deletedEpochs)
          : {};
      const restoreHistoryPrunedBeforeRev = Number(current.restoreHistoryPrunedBeforeRev || 0);
      const restoredMap = {};
      const ignoredRestoredIds = [];
      const appliedRestoreBindings = {};

      const batchNewOpLookup = {};
      newOpIds.forEach(function (oid) {
        batchNewOpLookup[oid] = true;
      });
      const currentServerRev = Number(current.revision || 1);

      if (Array.isArray(body.restoredOps) && body.restoredOps.length > 0) {
        // Structured restore intents bound to (opId, entityId, deletedEpoch) (D11)
        body.restoredOps.forEach(function (intent) {
          if (!intent || typeof intent !== 'object') return;
          const rOpId = intent.opId ? String(intent.opId).trim() : '';
          const rEntityId = intent.entityId ? String(intent.entityId).trim() : '';
          if (!rOpId || !rEntityId) return;
          if (confirmedLookup[rOpId] || !batchNewOpLookup[rOpId]) {
            ignoredRestoredIds.push(rEntityId);
            return;
          }
          const curDelEpoch = prevDeletedEpochs[rEntityId];
          const hasIntentEpoch =
            typeof intent.deletedEpoch === 'number' && isFinite(intent.deletedEpoch);
          if (hasIntentEpoch) {
            if (
              intent.deletedEpoch > currentServerRev ||
              (hasExplicitBase && intent.deletedEpoch > clientBaseRev)
            ) {
              ignoredRestoredIds.push(rEntityId);
              return;
            }
          }
          if (typeof curDelEpoch === 'number') {
            if (hasIntentEpoch && intent.deletedEpoch < curDelEpoch) {
              ignoredRestoredIds.push(rEntityId);
              return;
            }
            if (!hasIntentEpoch && hasExplicitBase && clientBaseRev < curDelEpoch) {
              ignoredRestoredIds.push(rEntityId);
              return;
            }
          }
          restoredMap[rEntityId] = true;
          if (!appliedRestoreBindings[rOpId]) appliedRestoreBindings[rOpId] = [];
          if (appliedRestoreBindings[rOpId].indexOf(rEntityId) === -1) {
            appliedRestoreBindings[rOpId].push(rEntityId);
          }
        });
      } else {
        // Legacy unstructured restoredIds: refuse to lift tombstones in ambiguous mixed batches
        (body.restoredIds || []).forEach(function (rid) {
          if (!rid) return;
          const cleanRid = String(rid);
          if (
            hasExplicitBase &&
            typeof prevDeletedEpochs[cleanRid] === 'number' &&
            clientBaseRev < prevDeletedEpochs[cleanRid]
          ) {
            ignoredRestoredIds.push(cleanRid);
            return;
          }
          if (alreadyConfirmedOpIds.length > 0) {
            ignoredRestoredIds.push(cleanRid);
            return;
          }
          if (
            restoreHistoryPrunedBeforeRev > 0 &&
            typeof prevDeletedEpochs[cleanRid] === 'number' &&
            (!hasExplicitBase || clientBaseRev <= restoreHistoryPrunedBeforeRev)
          ) {
            ignoredRestoredIds.push(cleanRid);
            return;
          }
          restoredMap[cleanRid] = true;
          newOpIds.forEach(function (nid) {
            if (!appliedRestoreBindings[nid]) appliedRestoreBindings[nid] = [];
            if (appliedRestoreBindings[nid].indexOf(cleanRid) === -1) {
              appliedRestoreBindings[nid].push(cleanRid);
            }
          });
        });
      }

      const deletedMap = {};
      const combinedDeleted = []
        .concat(current.deletedIds || [])
        .concat(incoming.deletedIds || [])
        .concat(body.dismissedInboxIds || []);
      const cleanDeletedList = [];
      combinedDeleted.forEach(function (did) {
        if (!did || restoredMap[did] || deletedMap[did]) return;
        deletedMap[did] = true;
        cleanDeletedList.push(did);
      });

      const urlBase =
        body.calendarUrlsBase && typeof body.calendarUrlsBase === 'object'
          ? body.calendarUrlsBase
          : null;
      const srvIcs = typeof current.icsUrl === 'string' ? current.icsUrl : '';
      const cliIcs = typeof incoming.icsUrl === 'string' ? incoming.icsUrl : '';
      const srvExtra = typeof current.extraIcsUrl === 'string' ? current.extraIcsUrl : '';
      const cliExtra = typeof incoming.extraIcsUrl === 'string' ? incoming.extraIcsUrl : '';
      const icsDiffers = srvIcs !== cliIcs;
      const extraDiffers = srvExtra !== cliExtra;
      const bothUrlFieldsDiffer = icsDiffers && extraDiffers;
      const srvSharedUrlTs = Date.parse(current.calendarUrlsUpdatedAt || '') || 0;
      const cliSharedUrlTs = Date.parse(incoming.calendarUrlsUpdatedAt || '') || 0;
      const srvIcsTs = Date.parse(current.icsUrlUpdatedAt || '') || 0;
      const srvExtraTs = Date.parse(current.extraIcsUrlUpdatedAt || '') || 0;
      const cliIcsTs = Date.parse(incoming.icsUrlUpdatedAt || '') || 0;
      const cliExtraTs = Date.parse(incoming.extraIcsUrlUpdatedAt || '') || 0;
      const hasSrvPerUrlTs = Boolean(current.icsUrlUpdatedAt || current.extraIcsUrlUpdatedAt);
      const hasCliPerUrlTs = Boolean(incoming.icsUrlUpdatedAt || incoming.extraIcsUrlUpdatedAt);

      function makeUrlConflict(fieldKey, tsKey, localVal, remoteVal) {
        return {
          id: 'conf-settings-calendar-urls-' + fieldKey,
          entityType: 'settings',
          entityId: 'calendar-urls',
          entityTitle: 'Адреса календарей',
          field: fieldKey,
          localValue: localVal,
          remoteValue: remoteVal,
          localUpdatedAt: incoming[tsKey] || incoming.calendarUrlsUpdatedAt || nowIso,
          remoteUpdatedAt: current[tsKey] || current.calendarUrlsUpdatedAt || nowIso,
          detectedAt: nowIso,
        };
      }

      const calendarUrlConflicts = [];
      const hasExplicitUrlBase =
        Boolean(urlBase) &&
        (typeof urlBase.icsUrl === 'string' || typeof urlBase.extraIcsUrl === 'string');

      if (!hasExplicitUrlBase) {
        if (!hasCliPerUrlTs && hasSrvPerUrlTs) {
          if (
            bothUrlFieldsDiffer &&
            cliSharedUrlTs > 0 &&
            (cliSharedUrlTs > srvIcsTs || cliSharedUrlTs > srvExtraTs || cliSharedUrlTs === srvSharedUrlTs)
          ) {
            calendarUrlConflicts.push(makeUrlConflict('icsUrl', 'icsUrlUpdatedAt', cliIcs, srvIcs));
            calendarUrlConflicts.push(
              makeUrlConflict('extraIcsUrl', 'extraIcsUrlUpdatedAt', cliExtra, srvExtra)
            );
          } else if (
            hasExplicitBase &&
            clientBaseRev < currentServerRev &&
            (icsDiffers || extraDiffers) &&
            cliSharedUrlTs >= srvSharedUrlTs &&
            cliSharedUrlTs > 0
          ) {
            if (icsDiffers) {
              calendarUrlConflicts.push(makeUrlConflict('icsUrl', 'icsUrlUpdatedAt', cliIcs, srvIcs));
            }
            if (extraDiffers) {
              calendarUrlConflicts.push(
                makeUrlConflict('extraIcsUrl', 'extraIcsUrlUpdatedAt', cliExtra, srvExtra)
              );
            }
          }
        } else if (!hasSrvPerUrlTs && !hasCliPerUrlTs) {
          if (cliSharedUrlTs === srvSharedUrlTs && cliSharedUrlTs > 0 && (icsDiffers || extraDiffers)) {
            if (icsDiffers) {
              calendarUrlConflicts.push(makeUrlConflict('icsUrl', 'icsUrlUpdatedAt', cliIcs, srvIcs));
            }
            if (extraDiffers) {
              calendarUrlConflicts.push(
                makeUrlConflict('extraIcsUrl', 'extraIcsUrlUpdatedAt', cliExtra, srvExtra)
              );
            }
          } else if (
            hasExplicitBase &&
            clientBaseRev < currentServerRev &&
            bothUrlFieldsDiffer &&
            cliSharedUrlTs > srvSharedUrlTs
          ) {
            calendarUrlConflicts.push(makeUrlConflict('icsUrl', 'icsUrlUpdatedAt', cliIcs, srvIcs));
            calendarUrlConflicts.push(
              makeUrlConflict('extraIcsUrl', 'extraIcsUrlUpdatedAt', cliExtra, srvExtra)
            );
          }
        } else if (hasSrvPerUrlTs && hasCliPerUrlTs) {
          if (icsDiffers && cliIcsTs === srvIcsTs && cliIcsTs > 0) {
            calendarUrlConflicts.push(makeUrlConflict('icsUrl', 'icsUrlUpdatedAt', cliIcs, srvIcs));
          }
          if (extraDiffers && cliExtraTs === srvExtraTs && cliExtraTs > 0) {
            calendarUrlConflicts.push(
              makeUrlConflict('extraIcsUrl', 'extraIcsUrlUpdatedAt', cliExtra, srvExtra)
            );
          }
        } else if (!hasSrvPerUrlTs && hasCliPerUrlTs) {
          const minCliFieldTs = Math.min(cliIcsTs, cliExtraTs);
          if (
            icsDiffers &&
            cliIcsTs > 0 &&
            (cliIcsTs === srvSharedUrlTs || (cliIcsTs < srvSharedUrlTs && cliIcsTs > minCliFieldTs))
          ) {
            calendarUrlConflicts.push(makeUrlConflict('icsUrl', 'icsUrlUpdatedAt', cliIcs, srvIcs));
          }
          if (
            extraDiffers &&
            cliExtraTs > 0 &&
            (cliExtraTs === srvSharedUrlTs ||
              (cliExtraTs < srvSharedUrlTs && cliExtraTs > minCliFieldTs))
          ) {
            calendarUrlConflicts.push(
              makeUrlConflict('extraIcsUrl', 'extraIcsUrlUpdatedAt', cliExtra, srvExtra)
            );
          }
        }
      }

      function pickCalendarUrlField(fieldKey, tsKey) {
        const srvVal = typeof current[fieldKey] === 'string' ? current[fieldKey] : '';
        const cliVal = typeof incoming[fieldKey] === 'string' ? incoming[fieldKey] : '';
        const srvFieldTs = Date.parse(current[tsKey] || '') || 0;
        const cliFieldTs = Date.parse(incoming[tsKey] || '') || 0;
        if (srvVal === cliVal) {
          if (srvFieldTs > 0 || cliFieldTs > 0) {
            return {
              val: srvVal,
              ts: cliFieldTs > srvFieldTs ? incoming[tsKey] : current[tsKey],
            };
          }
          return {
            val: srvVal,
            ts: current[tsKey] || current.calendarUrlsUpdatedAt || undefined,
          };
        }
        if (urlBase && typeof urlBase[fieldKey] === 'string') {
          const baseVal = urlBase[fieldKey];
          const cliChanged = cliVal !== baseVal;
          const srvChanged = srvVal !== baseVal;
          const cliEff = cliFieldTs > 0 ? cliFieldTs : cliSharedUrlTs;
          const srvEff = srvFieldTs > 0 ? srvFieldTs : (hasSrvPerUrlTs ? 0 : srvSharedUrlTs);
          if (cliChanged && !srvChanged) {
            if (srvFieldTs > cliEff && cliEff > 0) {
              return { val: srvVal, ts: current[tsKey] || current.calendarUrlsUpdatedAt };
            }
            return { val: cliVal, ts: incoming[tsKey] || incoming.calendarUrlsUpdatedAt };
          }
          if (srvChanged && !cliChanged) {
            return { val: srvVal, ts: current[tsKey] || current.calendarUrlsUpdatedAt };
          }
          if (cliChanged && srvChanged) {
            if (cliEff === srvEff && cliEff > 0) {
              calendarUrlConflicts.push(makeUrlConflict(fieldKey, tsKey, cliVal, srvVal));
              return { val: srvVal, ts: current[tsKey] || current.calendarUrlsUpdatedAt };
            }
            if (cliEff > srvEff) {
              return { val: cliVal, ts: incoming[tsKey] || incoming.calendarUrlsUpdatedAt };
            }
            return { val: srvVal, ts: current[tsKey] || current.calendarUrlsUpdatedAt };
          }
        }
        if (srvFieldTs > 0 || cliFieldTs > 0) {
          const srvEff = srvFieldTs > 0 ? srvFieldTs : (hasSrvPerUrlTs ? 0 : srvSharedUrlTs);
          const cliEff = cliFieldTs > 0 ? cliFieldTs : (hasCliPerUrlTs ? 0 : cliSharedUrlTs);
          if (cliEff > srvEff) {
            return { val: cliVal, ts: incoming[tsKey] || incoming.calendarUrlsUpdatedAt };
          }
          if (srvEff > cliEff) {
            return { val: srvVal, ts: current[tsKey] || current.calendarUrlsUpdatedAt };
          }
          if (cliFieldTs > 0 && srvFieldTs === 0) {
            return { val: cliVal, ts: incoming[tsKey] };
          }
          return { val: srvVal, ts: current[tsKey] || current.calendarUrlsUpdatedAt };
        }
        if (cliSharedUrlTs > srvSharedUrlTs) {
          return { val: cliVal, ts: incoming.calendarUrlsUpdatedAt };
        }
        return { val: srvVal, ts: current.calendarUrlsUpdatedAt };
      }

      const pickedIcsUrl = pickCalendarUrlField('icsUrl', 'icsUrlUpdatedAt');
      const pickedExtraIcsUrl = pickCalendarUrlField('extraIcsUrl', 'extraIcsUrlUpdatedAt');

      if (calendarUrlConflicts.length > 0) {
        const conflictState = Object.assign({}, current);
        delete conflictState.lessonsCache;
        delete conflictState.agentLogs;
        return jsonResponse({
          ok: false,
          code: 'CALENDAR_URLS_CONFLICT',
          requireResync: true,
          version: SERVER_API_VERSION,
          buildId: SERVER_BUILD_ID,
          schemaVersion: SERVER_SCHEMA_VERSION,
          protocolVersion: SERVER_PROTOCOL_VERSION,
          revision: current.revision || 1,
          serverRevision: current.revision || 1,
          minSupportedRevision: Number(current.minSupportedRevision || 1),
          confirmedOpIds: [],
          conflicts: calendarUrlConflicts,
          state: conflictState,
          error: 'Конфликт адресов календарей: обновите данные с сервера и выберите нужную версию',
        });
      }
      const nextIcsUrl = pickedIcsUrl.val;
      const nextExtraIcsUrl = pickedExtraIcsUrl.val;
      const nextIcsUrlUpdatedAt = pickedIcsUrl.ts;
      const nextExtraIcsUrlUpdatedAt = pickedExtraIcsUrl.ts;
      const urlTsCandidates = [
        current.calendarUrlsUpdatedAt,
        incoming.calendarUrlsUpdatedAt,
        nextIcsUrlUpdatedAt,
        nextExtraIcsUrlUpdatedAt,
      ];
      let nextCalendarUrlsUpdatedAt = undefined;
      let maxCalendarUrlTs = 0;
      urlTsCandidates.forEach(function (iso) {
        if (typeof iso !== 'string' || !iso) return;
        const ms = Date.parse(iso) || 0;
        if (ms > maxCalendarUrlTs) {
          maxCalendarUrlTs = ms;
          nextCalendarUrlsUpdatedAt = iso;
        }
      });
      const urlChanged =
        nextIcsUrl !== (current.icsUrl || '') || nextExtraIcsUrl !== (current.extraIcsUrl || '');

      const mergedTasks = mergeEntityArray(current.tasks, incoming.tasks, deletedMap, stripDemo);
      const mergedCustomEvents = mergeEntityArray(
        current.customEvents,
        incoming.customEvents,
        deletedMap,
        stripDemo
      );
      const mergedDeadlines = mergeEntityArray(
        current.deadlines,
        incoming.deadlines,
        deletedMap,
        stripDemo
      ).sort(function (a, b) {
        return String(a.dueDate || '').localeCompare(String(b.dueDate || ''));
      });
      const mergedInbox = mergeEntityArray(current.inbox, incoming.inbox, deletedMap, stripDemo);
      const mergedHabits = mergeEntityArray(current.habits, incoming.habits, deletedMap, false);
      const mergedRoutines = mergeEntityArray(current.routines, incoming.routines, deletedMap, false);
      const mergedMemory = mergeEntityArray(current.memory, incoming.memory, deletedMap, false).slice(
        -MAX_MEMORY_FACTS
      );

      // Merge habitLogs per day using habitLogsUpdatedAt timestamps
      const srvHabLogs = current.habitLogs || {};
      const cliHabLogs = incoming.habitLogs || {};
      const srvHabTs = current.habitLogsUpdatedAt || {};
      const cliHabTs = incoming.habitLogsUpdatedAt || {};
      const mergedHabitLogs = {};
      const mergedHabitTs = {};
      const allDays = {};
      Object.keys(srvHabLogs).forEach(function (d) { allDays[d] = true; });
      Object.keys(cliHabLogs).forEach(function (d) { allDays[d] = true; });
      Object.keys(allDays).forEach(function (d) {
        const srvList = Array.isArray(srvHabLogs[d]) ? srvHabLogs[d] : [];
        const cliList = Array.isArray(cliHabLogs[d]) ? cliHabLogs[d] : [];
        const ids = {};
        srvList.concat(cliList).forEach(function (h) { ids[h] = true; });
        [srvHabTs, cliHabTs].forEach(function (m) {
          Object.keys(m).forEach(function (k) {
            if (k.indexOf(d + '|') === 0) ids[k.slice(d.length + 1)] = true;
          });
        });
        const day = [];
        Object.keys(ids).forEach(function (h) {
          const k = d + '|' + h;
          const s = Date.parse(srvHabTs[k] || '') || 0;
          const c = Date.parse(cliHabTs[k] || '') || 0;
          let on;
          if (s || c) on = c >= s ? cliList.indexOf(h) !== -1 : srvList.indexOf(h) !== -1;
          else {
            const sd = Date.parse(srvHabTs[d] || '') || 0;
            const cd = Date.parse(cliHabTs[d] || '') || 0;
            on = (cd >= sd ? cliList : srvList).indexOf(h) !== -1;
          }
          if (on) day.push(h);
          if (s || c) mergedHabitTs[k] = new Date(Math.max(s, c)).toISOString();
        });
        mergedHabitLogs[d] = day;
        const dayTs = Math.max(Date.parse(srvHabTs[d] || '') || 0, Date.parse(cliHabTs[d] || '') || 0);
        if (dayTs) mergedHabitTs[d] = new Date(dayTs).toISOString();
      });

      const mergedGcal = current.gcalEventsCache || [];

      const logMap = {};
      []
        .concat(current.agentLogs || [])
        .concat(incoming.agentLogs || [])
        .forEach(function (l) {
          if (l && l.id && !logMap[l.id]) logMap[l.id] = l;
        });
      const mergedLogs = Object.keys(logMap)
        .map(function (k) {
          return logMap[k];
        })
        .sort(function (a, b) {
          return String(b.timestamp || b.at || '').localeCompare(String(a.timestamp || a.at || ''));
        })
        .slice(0, 25);

      const icloudOps = computeIcloudDiffOps(current, {
        tasks: mergedTasks,
        customEvents: mergedCustomEvents,
        deletedIds: cleanDeletedList,
      });
      // Never allow incoming snapshot to overwrite server-managed icloudPending;
      // newer UID ops supersede any old dead-letter entries for the same UID (A3).
      const pendingIcloud = mergeIcloudPending(current.icloudPending || [], icloudOps);
      const supersededUids = {};
      icloudOps.forEach(function (op) {
        if (op && op.uid) supersededUids[op.uid] = true;
      });
      const nextDeadLetter = (current.icloudDeadLetter || []).filter(function (d) {
        return d && d.uid && !supersededUids[d.uid];
      });

      const nextRevision = (current.revision || 1) + 1;
      let nextMinSupported = Number(current.minSupportedRevision || 1);
      if (cleanDeletedList.length > 300) {
        nextMinSupported = Math.max(nextMinSupported, nextRevision);
      }

      const prevDeletedLookup = {};
      (current.deletedIds || []).forEach(function (d) {
        if (d) prevDeletedLookup[String(d)] = true;
      });
      const nextDeletedEpochs = Object.assign({}, prevDeletedEpochs);
      Object.keys(restoredMap).forEach(function (rid) {
        delete nextDeletedEpochs[rid];
      });
      (incoming.deletedIds || []).concat(body.dismissedInboxIds || []).forEach(function (did) {
        if (!did || restoredMap[did]) return;
        const cleanDid = String(did);
        if (!prevDeletedLookup[cleanDid]) {
          nextDeletedEpochs[cleanDid] = nextRevision;
        }
      });
      const epochKeys = Object.keys(nextDeletedEpochs);
      if (epochKeys.length > 600) {
        epochKeys.slice(0, epochKeys.length - 600).forEach(function (k) {
          delete nextDeletedEpochs[k];
        });
      }

      const nextRestoreHistory = Object.assign({}, prevRestoreHistory);
      Object.keys(appliedRestoreBindings).forEach(function (opKey) {
        nextRestoreHistory[opKey] = {
          restoredIds: appliedRestoreBindings[opKey],
          appliedAtRev: nextRevision,
        };
      });
      let nextRestoreHistoryPrunedBeforeRev = restoreHistoryPrunedBeforeRev;
      const restoreHistKeys = Object.keys(nextRestoreHistory);
      if (restoreHistKeys.length > 1000) {
        restoreHistKeys.slice(0, restoreHistKeys.length - 1000).forEach(function (k) {
          const entry = nextRestoreHistory[k];
          if (entry && typeof entry.appliedAtRev === 'number') {
            nextRestoreHistoryPrunedBeforeRev = Math.max(
              nextRestoreHistoryPrunedBeforeRev,
              entry.appliedAtRev
            );
          }
          delete nextRestoreHistory[k];
        });
      }

      const nextConfirmedOps = prevConfirmedOps.concat(newOpIds).slice(-500);

      // P2 #6: Preserve explicit empty habits array [] instead of falling back to current.habits
      const finalHabits =
        Array.isArray(incoming.habits) || Array.isArray(current.habits) ? mergedHabits : [];

      // B4: Preserve unknown server-side top-level fields (e.g. futureField) while updating known fields
      const mergedState = Object.assign({}, current, {
        version: incoming.version || current.version || 2,
        revision: nextRevision,
        minSupportedRevision: nextMinSupported,
        updatedAt: nowIso,
        icsUrl: nextIcsUrl,
        extraIcsUrl: nextExtraIcsUrl,
        icsUrlUpdatedAt: nextIcsUrlUpdatedAt,
        extraIcsUrlUpdatedAt: nextExtraIcsUrlUpdatedAt,
        calendarUrlsUpdatedAt: nextCalendarUrlsUpdatedAt,
        lessonsCache: current.lessonsCache || [],
        lessonsUpdatedAt: current.lessonsUpdatedAt,
        inbox: mergedInbox,
        tasks: mergedTasks,
        deadlines: mergedDeadlines,
        habits: finalHabits,
        habitLogs: mergedHabitLogs,
        habitLogsUpdatedAt: mergedHabitTs,
        customEvents: mergedCustomEvents,
        memory: mergedMemory,
        routines: mergedRoutines,
        deletedIds: cleanDeletedList.slice(-300),
        deletedEpochs: nextDeletedEpochs,
        gcalEventsCache: mergedGcal,
        gcalUpdatedAt: current.gcalUpdatedAt,
        icloudPending: pendingIcloud,
        icloudInFlight: current.icloudInFlight || {},
        icloudLastSyncedVersion: current.icloudLastSyncedVersion || {},
        icloudDeadLetter: nextDeadLetter,
        confirmedRequestIds: current.confirmedRequestIds || [],
        confirmedOpIds: nextConfirmedOps,
        confirmedRestoreHistory: nextRestoreHistory,
        restoreHistoryPrunedBeforeRev: nextRestoreHistoryPrunedBeforeRev,
        processedTelegramUpdateIds: current.processedTelegramUpdateIds || [],
        agentLogs: mergedLogs,
      });

      let icsInfo;
      if (urlChanged) {
        icsInfo = getCombinedIcsLessons(mergedState, true);
        mergedState.lessonsCache = icsInfo.lessons;
        mergedState.lessonsUpdatedAt = icsInfo.updatedAt;
      } else {
        icsInfo = {
          lessons: Array.isArray(mergedState.lessonsCache) ? mergedState.lessonsCache : [],
          updatedAt: mergedState.lessonsUpdatedAt || '',
          stale: false,
        };
      }

      writeDriveState(mergedState);
      lock.releaseLock();
      locked = false;
      let finalPushState = mergedState;
      if (pendingIcloud.length > 0) {
        drainIcloudPendingWithLease(cfg, { respectBackoff: true });
        finalPushState = readStateHot();
      }
      const responseState = Object.assign({}, finalPushState);
      delete responseState.lessonsCache;
      delete responseState.agentLogs;
      const pushResp = {
        ok: true,
        version: SERVER_API_VERSION,
        buildId: SERVER_BUILD_ID,
        schemaVersion: SERVER_SCHEMA_VERSION,
        protocolVersion: SERVER_PROTOCOL_VERSION,
        revision: finalPushState.revision || mergedState.revision,
        minSupportedRevision: finalPushState.minSupportedRevision || mergedState.minSupportedRevision,
        confirmedOpIds: incomingOpIds,
        state: responseState,
        inbox: finalPushState.inbox || mergedState.inbox,
        lessons: icsInfo.lessons,
        lessonsUpdatedAt: icsInfo.updatedAt,
      };
      if (ignoredRestoredIds.length > 0) {
        pushResp.ignoredRestoredIds = ignoredRestoredIds;
      }
      return jsonResponse(pushResp);
    }

    return jsonResponse({ ok: false, error: 'Неизвестное действие' });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err.message || err) });
  } finally {
    if (locked) lock.releaseLock();
  }
}

// ============================================================================
// ПРЯМАЯ ЗАПИСЬ И УДАЛЕНИЕ В ICLOUD КАЛЕНДАРЕ (CalDAV PUT / DELETE)
// ============================================================================

function localKaragandaToIcalUtc(dateIso, hhmm) {
  const dp = String(dateIso).split('-');
  const tp = String(hhmm).split(':');
  const utcMs =
    Date.UTC(Number(dp[0]), Number(dp[1]) - 1, Number(dp[2]), Number(tp[0]), Number(tp[1]), 0) -
    TZ_OFFSET_MINS * 60000;
  const d = new Date(utcMs);
  function p2(n) {
    return n < 10 ? '0' + n : '' + n;
  }
  return (
    d.getUTCFullYear() +
    p2(d.getUTCMonth() + 1) +
    p2(d.getUTCDate()) +
    'T' +
    p2(d.getUTCHours()) +
    p2(d.getUTCMinutes()) +
    '00Z'
  );
}

function escapeIcsText(s) {
  return String(s || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function parseRetryAfterMs(headers, nowMs) {
  if (!headers || typeof headers !== 'object') return 0;
  let raw = '';
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    if (String(keys[i]).toLowerCase() === 'retry-after') {
      raw = headers[keys[i]];
      break;
    }
  }
  if (Array.isArray(raw)) raw = raw[0] || '';
  const trimmed = String(raw || '').trim();
  if (!trimmed) return 0;
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1000;
  }
  const parsedMs = Date.parse(trimmed);
  if (!isNaN(parsedMs)) {
    const baseNow = typeof nowMs === 'number' && !isNaN(nowMs) ? nowMs : Date.now();
    return Math.max(0, parsedMs - baseNow);
  }
  return 0;
}

function interpretIcloudResponse(op, eventUid, resp, nowMs) {
  const code = resp.getResponseCode();
  if (op === 'delete') {
    if (code === 200 || code === 204 || code === 404 || code === 410) {
      return { ok: true, status: code };
    }
  } else if (code === 200 || code === 201 || code === 204) {
    return { ok: true, icloudUid: eventUid, status: code };
  }
  const headers = typeof resp.getAllHeaders === 'function' ? resp.getAllHeaders() : {};
  const retryAfterMs = parseRetryAfterMs(headers, nowMs);
  const errorKind =
    code === 401 || code === 403
      ? 'auth'
      : code === 429
      ? 'rate_limit'
      : code >= 400 && code < 500
      ? 'permanent'
      : 'transient';
  return {
    ok: false,
    status: code,
    errorKind: errorKind,
    retryAfterMs: retryAfterMs,
    error:
      op === 'delete'
        ? 'HTTP ' + code
        : (typeof resp.getContentText === 'function' ? resp.getContentText('UTF-8').slice(0, 200) : '') || 'HTTP ' + code,
  };
}

function buildIcloudPutRequest(cfg, ev) {
  if (!cfg || !cfg.icloudEmail || !cfg.icloudAppPassword || !cfg.icloudCalendarUrl) {
    return { ok: false, errorKind: 'permanent', error: 'iCloud CalDAV не настроен' };
  }
  if (!ev || !ev.date || !ev.startTime || !ev.endTime) {
    return { ok: false, errorKind: 'permanent', error: 'Нет даты или времени события' };
  }
  const sM = toMins(ev.startTime);
  const eM = toMins(ev.endTime);
  if (sM === null || eM === null || eM <= sM) {
    return { ok: false, errorKind: 'permanent', error: 'Некорректное время события (конец <= начала)' };
  }
  const eventUid = ev.uid || uid('dhq');
  const nowUtc = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const dtStart = localKaragandaToIcalUtc(ev.date, ev.startTime);
  const dtEnd = localKaragandaToIcalUtc(ev.date, ev.endTime);

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Day HQ//iCloud CalDAV//RU',
    'BEGIN:VEVENT',
    'UID:' + eventUid + '@dayhq.app',
    'DTSTAMP:' + nowUtc,
    'DTSTART:' + dtStart,
    'DTEND:' + dtEnd,
    'SUMMARY:' + escapeIcsText(ev.title),
    'DESCRIPTION:' + escapeIcsText(ev.description || 'Штаб дня'),
  ];
  if (ev.location) {
    lines.push('LOCATION:' + escapeIcsText(ev.location));
  }
  if (!ev.skipAlarms) {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:' + escapeIcsText(ev.title),
      'TRIGGER:-PT60M',
      'END:VALARM',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:' + escapeIcsText(ev.title),
      'TRIGGER:-PT15M',
      'END:VALARM'
    );
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');

  const baseUrl = String(cfg.icloudCalendarUrl).replace(/\/?$/, '/');
  const targetUrl = baseUrl + encodeURIComponent(eventUid) + '.ics';
  const authHeader = 'Basic ' + Utilities.base64Encode(cfg.icloudEmail + ':' + cfg.icloudAppPassword);
  return {
    ok: true,
    eventUid: eventUid,
    request: {
      url: targetUrl,
      method: 'put',
      contentType: 'text/calendar; charset=utf-8',
      headers: { Authorization: authHeader },
      payload: lines.join('\r\n'),
      muteHttpExceptions: true,
    },
  };
}

function buildIcloudDeleteRequest(cfg, eventUid) {
  if (!cfg || !cfg.icloudEmail || !cfg.icloudAppPassword || !cfg.icloudCalendarUrl || !eventUid) {
    return { ok: false, errorKind: 'permanent', error: 'Missing CalDAV config' };
  }
  const baseUrl = String(cfg.icloudCalendarUrl).replace(/\/?$/, '/');
  const targetUrl = baseUrl + encodeURIComponent(eventUid) + '.ics';
  const authHeader = 'Basic ' + Utilities.base64Encode(cfg.icloudEmail + ':' + cfg.icloudAppPassword);
  return {
    ok: true,
    eventUid: eventUid,
    request: {
      url: targetUrl,
      method: 'delete',
      headers: { Authorization: authHeader },
      muteHttpExceptions: true,
    },
  };
}

function icloudPutEvent(cfg, ev, nowMs) {
  const built = buildIcloudPutRequest(cfg, ev);
  if (!built.ok) return built;
  try {
    const resp = UrlFetchApp.fetch(built.request.url, built.request);
    return interpretIcloudResponse('put', built.eventUid, resp, nowMs);
  } catch (err) {
    return { ok: false, errorKind: 'transient', error: String(err.message || err) };
  }
}

function icloudDeleteEvent(cfg, eventUid, nowMs) {
  const built = buildIcloudDeleteRequest(cfg, eventUid);
  if (!built.ok) return built;
  try {
    const resp = UrlFetchApp.fetch(built.request.url, built.request);
    return interpretIcloudResponse('delete', built.eventUid, resp, nowMs);
  } catch (err) {
    return { ok: false, errorKind: 'transient', error: String(err.message || err) };
  }
}

function computeIcloudDiffOps(prevState, nextState) {
  const ops = [];
  const prevTasks = {};
  (prevState.tasks || []).forEach(function (t) { if (t && t.id) prevTasks[t.id] = t; });
  const nextTasks = {};
  (nextState.tasks || []).forEach(function (t) { if (t && t.id) nextTasks[t.id] = t; });

  Object.keys(nextTasks).forEach(function (id) {
    const nt = nextTasks[id];
    const pt = prevTasks[id];
    const hadSlot = Boolean(pt && pt.startTime && pt.endTime);
    const hasSlot = Boolean(nt.startTime && nt.endTime);
    // P1 #4: When time is removed while keeping task ID, delete old calendar slot
    if (!hasSlot) {
      if (hadSlot) {
        ops.push({ op: 'delete', uid: pt.icloudUid || nt.icloudUid || pt.id, opId: uid('calop') });
      }
      return;
    }
    const changed =
      !pt ||
      pt.title !== nt.title ||
      pt.date !== nt.date ||
      pt.startTime !== nt.startTime ||
      pt.endTime !== nt.endTime ||
      Boolean(pt.done) !== Boolean(nt.done);
    if (changed) {
      ops.push({
        op: 'put',
        opId: uid('calop'),
        uid: nt.icloudUid || nt.id,
        title: '▫️ ' + nt.title,
        date: nt.date,
        startTime: nt.startTime,
        endTime: nt.endTime,
        description: 'Слот задачи (' + (nt.tag || 'Учёба') + ') · Штаб дня',
        skipAlarms: Boolean(nt.done),
      });
    }
  });
  Object.keys(prevTasks).forEach(function (id) {
    if (!nextTasks[id]) {
      const pt = prevTasks[id];
      if (pt.startTime || pt.icloudUid) {
        ops.push({ op: 'delete', uid: pt.icloudUid || pt.id, opId: uid('calop') });
      }
    }
  });

  const prevEvs = {};
  (prevState.customEvents || []).forEach(function (e) { if (e && e.id) prevEvs[e.id] = e; });
  const nextEvs = {};
  (nextState.customEvents || []).forEach(function (e) { if (e && e.id) nextEvs[e.id] = e; });

  Object.keys(nextEvs).forEach(function (id) {
    const ne = nextEvs[id];
    const pe = prevEvs[id];
    const hadSlot = Boolean(pe && pe.startTime && pe.endTime);
    const hasSlot = Boolean(ne.startTime && ne.endTime);
    if (!hasSlot) {
      if (hadSlot) {
        ops.push({ op: 'delete', uid: pe.icloudUid || ne.icloudUid || pe.id, opId: uid('calop') });
      }
      return;
    }
    const changed =
      !pe ||
      pe.title !== ne.title ||
      pe.date !== ne.date ||
      pe.startTime !== ne.startTime ||
      pe.endTime !== ne.endTime ||
      (pe.location || '') !== (ne.location || '');
    if (changed) {
      ops.push({
        op: 'put',
        opId: uid('calop'),
        uid: ne.icloudUid || ne.id,
        title: ne.title,
        date: ne.date,
        startTime: ne.startTime,
        endTime: ne.endTime,
        location: ne.location || '',
        description: 'Событие · Штаб дня',
      });
    }
  });
  Object.keys(prevEvs).forEach(function (id) {
    if (!nextEvs[id]) {
      const pe = prevEvs[id];
      ops.push({ op: 'delete', uid: pe.icloudUid || pe.id, opId: uid('calop') });
    }
  });

  return ops;
}

const MAX_CALDAV_BATCH = 20;
const ICLOUD_LEASE_TTL_MS = 45000;

function mergeIcloudPending(existing, incoming) {
  const byUid = {};
  const order = [];
  (existing || []).forEach(function (item) {
    if (!item || !item.uid) return;
    if (!byUid[item.uid]) order.push(item.uid);
    byUid[item.uid] = Object.assign(
      { attempts: 0, version: 1, opId: item.opId || uid('calop'), nextRetryAt: 0, failedPermanently: false },
      item
    );
  });
  (incoming || []).forEach(function (item) {
    if (!item || !item.uid) return;
    const prev = byUid[item.uid];
    if (!prev) order.push(item.uid);
    const nextVersion = prev ? (Number(prev.version) || 1) + 1 : (Number(item.version) || 1);
    byUid[item.uid] = Object.assign({}, item, {
      opId: item.opId || uid('calop'),
      version: nextVersion,
      attempts: 0,
      nextRetryAt: 0,
      failedPermanently: false,
      enqueuedAt: item.enqueuedAt || new Date().toISOString(),
    });
  });
  // P1 #2: Never silently truncate beyond 100 distinct UIDs; preserve full queue
  return order.map(function (k) { return byUid[k]; });
}

function flushIcloudPendingQueue(cfg, queue, opts) {
  if (!cfg || !cfg.icloudEmail || !cfg.icloudAppPassword || !cfg.icloudCalendarUrl) {
    return { failedByUid: {}, doneUids: {}, deadLetterByUid: {}, sentByUid: {}, changed: false, remaining: (queue || []).length };
  }
  const nowMs = (opts && opts.nowMs) || Date.now();
  const batchLimit = (opts && opts.batchLimit) || MAX_CALDAV_BATCH;
  const respectBackoff = Boolean(opts && opts.respectBackoff);
  const deferBackoffOnFirstFailure = Boolean(opts && opts.deferBackoffOnFirstFailure);
  const uidFilter = opts && opts.uidFilter && typeof opts.uidFilter === 'object' ? opts.uidFilter : null;
  const failedByUid = {};
  const doneUids = {};
  const deadLetterByUid = {};
  const sentByUid = {};
  const giveUpTitles = [];
  let changed = false;
  let processed = 0;

  const eligible = [];
  (queue || []).forEach(function (item) {
    if (!item || !item.uid) return;
    if (uidFilter && !uidFilter[item.uid]) return;
    if (processed >= batchLimit) return;
    if (item.failedPermanently) return;
    if (respectBackoff && item.nextRetryAt && Number(item.nextRetryAt) > nowMs) return;

    processed++;
    sentByUid[item.uid] = item;
    eligible.push(item);
  });

  const builtEntries = [];
  const httpReqs = [];
  const immediateResults = {};
  eligible.forEach(function (item, idx) {
    const built =
      item.op === 'delete'
        ? buildIcloudDeleteRequest(cfg, item.uid)
        : buildIcloudPutRequest(cfg, item);
    if (!built.ok) {
      immediateResults[idx] = built;
    } else {
      builtEntries.push({ idx: idx, item: item, eventUid: built.eventUid });
      httpReqs.push(built.request);
    }
  });

  if (httpReqs.length > 0) {
    let responses = null;
    try {
      responses = fetchAllCompat(httpReqs);
    } catch (_) {
      responses = null;
    }
    builtEntries.forEach(function (entry, rIdx) {
      if (responses && responses[rIdx]) {
        immediateResults[entry.idx] = interpretIcloudResponse(
          entry.item.op === 'delete' ? 'delete' : 'put',
          entry.eventUid,
          responses[rIdx],
          nowMs
        );
      } else {
        immediateResults[entry.idx] =
          entry.item.op === 'delete'
            ? icloudDeleteEvent(cfg, entry.item.uid, nowMs)
            : icloudPutEvent(cfg, entry.item, nowMs);
      }
    });
  }

  eligible.forEach(function (item, idx) {
    const res = immediateResults[idx];

    if (res && res.ok) {
      doneUids[item.uid] = item.opId || true;
      changed = true;
    } else {
      const nextAttempts = (item.attempts || 0) + 1;
      const errKind = (res && res.errorKind) || 'transient';
      changed = true;
      if (errKind === 'auth' || errKind === 'permanent' || nextAttempts >= 5) {
        doneUids[item.uid] = item.opId || true;
        deadLetterByUid[item.uid] = Object.assign({}, item, {
          attempts: nextAttempts,
          failedPermanently: true,
          needsIntervention: errKind === 'auth',
          errorKind: errKind,
          lastStatus: (res && res.status) || 0,
          lastError: (res && res.error) || 'CalDAV error',
          deadLetteredAt: new Date(nowMs).toISOString(),
        });
        giveUpTitles.push(item.title || item.uid);
      } else if (deferBackoffOnFirstFailure && (item.attempts || 0) === 0) {
        failedByUid[item.uid] = Object.assign({}, item, {
          attempts: 0,
          nextRetryAt: 0,
          errorKind: errKind,
          lastStatus: (res && res.status) || 0,
          lastError: (res && res.error) || 'CalDAV error',
        });
      } else {
        const defaultBackoff =
          errKind === 'rate_limit'
            ? Math.max(120000, Number((res && res.retryAfterMs) || 0))
            : Math.min(3600000, 60000 * Math.pow(2, nextAttempts - 1));
        failedByUid[item.uid] = Object.assign({}, item, {
          attempts: nextAttempts,
          nextRetryAt: nowMs + defaultBackoff,
          errorKind: errKind,
          lastStatus: (res && res.status) || 0,
          lastError: (res && res.error) || 'CalDAV error',
        });
      }
    }
  });

  // Notification errors must NEVER interrupt CalDAV queue completion
  if (giveUpTitles.length > 0 && cfg.telegramBotToken && cfg.telegramChatId) {
    try {
      tgSend(
        cfg.telegramBotToken,
        cfg.telegramChatId,
        '⚠️ Не удалось синхронизировать с iCloud после 5 попыток: ' + giveUpTitles.slice(0, 3).join(', '),
        null
      );
    } catch (_) {
      // ignore Telegram failure
    }
  }
  return {
    failedByUid: failedByUid,
    doneUids: doneUids,
    deadLetterByUid: deadLetterByUid,
    sentByUid: sentByUid,
    changed: changed,
  };
}

function isSamePendingOp(currentItem, sentItem) {
  if (!currentItem || !sentItem) return true;
  if (currentItem.opId && sentItem.opId) {
    return currentItem.opId === sentItem.opId;
  }
  if (typeof currentItem.version === 'number' && typeof sentItem.version === 'number') {
    return currentItem.version === sentItem.version;
  }
  return (
    currentItem.op === sentItem.op &&
    currentItem.title === sentItem.title &&
    currentItem.date === sentItem.date &&
    currentItem.startTime === sentItem.startTime &&
    currentItem.endTime === sentItem.endTime
  );
}

function applyFlushResultToPending(currentQueue, flushRes) {
  const out = [];
  const doneUids = (flushRes && flushRes.doneUids) || {};
  const failedByUid = (flushRes && flushRes.failedByUid) || {};
  const sentByUid = (flushRes && flushRes.sentByUid) || {};

  (currentQueue || []).forEach(function (item) {
    if (!item || !item.uid) return;
    const sent = sentByUid[item.uid];
    // P1 #2: If a newer op B arrived while A was in flight, ALWAYS keep B untouched!
    if (sent && !isSamePendingOp(item, sent)) {
      out.push(item);
      return;
    }
    if (doneUids[item.uid]) {
      return;
    }
    if (failedByUid[item.uid]) {
      out.push(failedByUid[item.uid]);
    } else {
      out.push(item);
    }
  });
  return out;
}

function buildDesiredCaldavOpForUid(state, targetUid) {
  const tasks = state.tasks || [];
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (t && (t.icloudUid === targetUid || t.id === targetUid)) {
      if (t.startTime && t.endTime) {
        return {
          op: 'put',
          opId: uid('calop-rec'),
          uid: targetUid,
          title: '▫️ ' + t.title,
          date: t.date,
          startTime: t.startTime,
          endTime: t.endTime,
          description: 'Слот задачи (' + (t.tag || 'Учёба') + ') · Штаб дня',
          skipAlarms: Boolean(t.done),
        };
      }
      return { op: 'delete', opId: uid('calop-rec'), uid: targetUid };
    }
  }
  const evs = state.customEvents || [];
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i];
    if (e && (e.icloudUid === targetUid || e.id === targetUid)) {
      if (e.startTime && e.endTime) {
        return {
          op: 'put',
          opId: uid('calop-rec'),
          uid: targetUid,
          title: e.title,
          date: e.date,
          startTime: e.startTime,
          endTime: e.endTime,
          location: e.location || '',
          description: 'Событие · Штаб дня',
        };
      }
      return { op: 'delete', opId: uid('calop-rec'), uid: targetUid };
    }
  }
  return { op: 'delete', opId: uid('calop-rec'), uid: targetUid };
}

function drainIcloudPendingWithLease(cfg, opts) {
  if (!cfg || !cfg.icloudEmail || !cfg.icloudAppPassword || !cfg.icloudCalendarUrl) {
    return { ok: false, skipped: true, doneCount: 0, changed: false };
  }
  const respectBackoff = !(opts && opts.respectBackoff === false);
  const leaseTtlMs = (opts && opts.leaseTtlMs) || ICLOUD_LEASE_TTL_MS;
  const maxPasses = (opts && opts.maxPasses) || 3;
  const uidFilter = opts && opts.uidFilter && typeof opts.uidFilter === 'object' ? opts.uidFilter : null;
  let totalDone = 0;
  let anyChanged = false;

  for (let pass = 0; pass < maxPasses; pass++) {
    const nowMs = (opts && opts.nowMs) || Date.now();
    const claimed = [];
    const claimedLeases = {};

    // Phase A: Claim per-UID leases atomically under LockService
    const lockA = LockService.getScriptLock();
    if (!lockA.tryLock(10000)) {
      return { ok: false, busy: true, doneCount: totalDone, changed: anyChanged };
    }
    try {
      const state = readDriveState();
      const pending = Array.isArray(state.icloudPending) ? state.icloudPending : [];
      if (pending.length === 0) break;

      const inFlight =
        state.icloudInFlight && typeof state.icloudInFlight === 'object'
          ? Object.assign({}, state.icloudInFlight)
          : {};
      let leaseChanged = false;

      // Clean expired leases
      Object.keys(inFlight).forEach(function (u) {
        if (!inFlight[u] || Number(inFlight[u].leaseUntilMs || 0) <= nowMs) {
          delete inFlight[u];
          leaseChanged = true;
        }
      });

      for (let i = 0; i < pending.length && claimed.length < MAX_CALDAV_BATCH; i++) {
        const item = pending[i];
        if (!item || !item.uid || item.failedPermanently) continue;
        if (uidFilter && !uidFilter[item.uid]) continue;
        if (respectBackoff && item.nextRetryAt && Number(item.nextRetryAt) > nowMs) continue;
        if (inFlight[item.uid] && Number(inFlight[item.uid].leaseUntilMs || 0) > nowMs) {
          // Another active sender owns this UID right now — do not overlap!
          continue;
        }
        const leaseId = uid('lease');
        inFlight[item.uid] = {
          opId: item.opId || '',
          leaseId: leaseId,
          version: Number(item.version) || 1,
          startedAtMs: nowMs,
          leaseUntilMs: nowMs + leaseTtlMs,
        };
        claimed.push(item);
        claimedLeases[item.uid] = leaseId;
        leaseChanged = true;
      }

      if (leaseChanged) {
        state.icloudInFlight = inFlight;
        writeDriveState(state, { allowSameRevision: true, expectedGenerationId: getExpectedV3GenId() });
      }
    } finally {
      lockA.releaseLock();
    }

    if (claimed.length === 0) break;

    // Phase B: Execute external CalDAV HTTP calls OUTSIDE LockService
    const flushRes = flushIcloudPendingQueue(cfg, claimed, {
      respectBackoff: false,
      nowMs: nowMs,
      batchLimit: claimed.length,
      deferBackoffOnFirstFailure: Boolean(opts && opts.deferBackoffOnFirstFailure),
      uidFilter: uidFilter,
    });

    // Phase C: Commit results, release leases & reconcile expired-lease races under LockService
    let hasFollowUpForClaimedUid = false;
    const lockC = LockService.getScriptLock();
    if (lockC.tryLock(10000)) {
      try {
        const latest = readDriveState();
        const inFlight =
          latest.icloudInFlight && typeof latest.icloudInFlight === 'object'
            ? Object.assign({}, latest.icloudInFlight)
            : {};
        const lastSyncedVer =
          latest.icloudLastSyncedVersion && typeof latest.icloudLastSyncedVersion === 'object'
            ? Object.assign({}, latest.icloudLastSyncedVersion)
            : {};
        const reconcileOps = [];

        Object.keys(claimedLeases).forEach(function (u) {
          const ourLeaseId = claimedLeases[u];
          const curLease = inFlight[u];
          if (curLease && curLease.leaseId === ourLeaseId) {
            delete inFlight[u];
            if (flushRes.doneUids && flushRes.doneUids[u]) {
              const sentItem = flushRes.sentByUid && flushRes.sentByUid[u];
              lastSyncedVer[u] = Math.max(Number(lastSyncedVer[u] || 0), Number((sentItem && sentItem.version) || 1));
            }
          } else {
            // Lease expired/stolen while our HTTP call was in flight: reconcile remote to match latest state
            reconcileOps.push(buildDesiredCaldavOpForUid(latest, u));
          }
        });

        latest.icloudInFlight = inFlight;
        latest.icloudLastSyncedVersion = lastSyncedVer;
        latest.icloudPending = applyFlushResultToPending(latest.icloudPending, flushRes);
        if (reconcileOps.length > 0) {
          latest.icloudPending = mergeIcloudPending(latest.icloudPending, reconcileOps);
        }
        // Persist dead-letter entries across restarts (A3); remove any UID superseded by active pending ops
        const activePendingUids = {};
        (latest.icloudPending || []).forEach(function (p) {
          if (p && p.uid) activePendingUids[p.uid] = true;
        });
        const dlByUid = {};
        (latest.icloudDeadLetter || []).forEach(function (d) {
          if (d && d.uid && !activePendingUids[d.uid]) dlByUid[d.uid] = d;
        });
        const newDl = (flushRes && flushRes.deadLetterByUid) || {};
        Object.keys(newDl).forEach(function (u) {
          if (!activePendingUids[u]) dlByUid[u] = newDl[u];
        });
        latest.icloudDeadLetter = Object.keys(dlByUid).map(function (u) {
          return dlByUid[u];
        });

        // Check if a newer op arrived for any UID we just released (e.g. overlap-put / overlap-delete)
        const nowCheck = Date.now();
        (latest.icloudPending || []).forEach(function (p) {
          if (
            p &&
            p.uid &&
            (!uidFilter || uidFilter[p.uid]) &&
            claimedLeases[p.uid] &&
            !p.failedPermanently &&
            (!respectBackoff || !p.nextRetryAt || Number(p.nextRetryAt) <= nowCheck) &&
            (!flushRes.sentByUid || !flushRes.sentByUid[p.uid] || !isSamePendingOp(p, flushRes.sentByUid[p.uid]))
          ) {
            hasFollowUpForClaimedUid = true;
          }
        });

        writeDriveState(latest, { allowSameRevision: true, expectedGenerationId: getExpectedV3GenId() });
      } finally {
        lockC.releaseLock();
      }
    }

    totalDone += Object.keys(flushRes.doneUids || {}).length;
    if (flushRes.changed) anyChanged = true;
    if (!hasFollowUpForClaimedUid) break;
  }

  return { ok: true, changed: anyChanged, doneCount: totalDone };
}

/**
 * Independent CalDAV queue processor — runs regardless of Telegram configuration (P2 #13).
 */
function flushIcloudPendingStandalone(cfgOverride) {
  const cfg = cfgOverride || getServerConfig(false);
  return drainIcloudPendingWithLease(cfg, { respectBackoff: true, maxPasses: 1 });
}

// ============================================================================
// ИИ-РАЗБОР ТЕКСТА И ГОЛОСОВЫХ ЧЕРЕЗ GEMINI FLASH (CREATE / UPDATE / DELETE)
// ============================================================================

function normalizeCompareTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function titlesLookSame(a, b) {
  const na = normalizeCompareTitle(a);
  const nb = normalizeCompareTitle(b);
  if (!na || !nb) return false;
  return na === nb;
}

/** Дубль = то же название и близкое время (или у новой записи время не указано). */
function isSameSlot(existing, title, startTime) {
  if (!titlesLookSame(existing.title, title)) return false;
  const a = toMins(existing.startTime);
  const b = toMins(startTime);
  return a === null || b === null || Math.abs(a - b) <= 60;
}

function buildExistingItemsContext(state, todayIso) {
  const rows = [];
  (state.customEvents || []).forEach(function (e) {
    if (e.date >= todayIso) {
      rows.push([e.date + (e.startTime || ''), '[id=' + e.id + '] kind=event ' + e.date + ' ' + e.startTime + '-' + e.endTime + ' "' + e.title + '"']);
    }
  });
  (state.tasks || []).forEach(function (t) {
    if (!t.done && t.date >= todayIso) {
      rows.push([t.date + (t.startTime || ''), '[id=' + t.id + '] kind=task ' + t.date + ' ' + (t.startTime || '') + '-' + (t.endTime || '') + ' "' + t.title + '"']);
    }
  });
  (state.deadlines || []).forEach(function (d) {
    if (!d.done) rows.push([d.dueDate, '[id=' + d.id + '] kind=deadline до ' + d.dueDate + ' "' + d.title + '"']);
  });
  rows.sort(function (a, b) {
    return String(a[0]).localeCompare(String(b[0]));
  });
  return rows
    .slice(0, 30)
    .map(function (r) {
      return r[1];
    })
    .join('\n');
}

const MAX_MEMORY_FACTS = 250;
const MAX_PROMPT_MEMORY_FACTS = 40;

function buildMemoryContext(state, queryText) {
  const mem = Array.isArray(state.memory) ? state.memory : [];
  if (!mem.length) return '';
  let selected = mem;
  if (mem.length > MAX_PROMPT_MEMORY_FACTS) {
    const qWords = String(queryText || '')
      .toLowerCase()
      .split(/[^a-zа-яё0-9]+/i)
      .filter(function (w) { return w.length >= 3; });
    if (qWords.length) {
      const scored = mem.map(function (m, idx) {
        const hay = (String(m.key || '') + ' ' + String(m.fact || '')).toLowerCase();
        let score = 0;
        for (let wi = 0; wi < qWords.length; wi++) {
          if (hay.indexOf(qWords[wi]) !== -1) score += 1;
        }
        return { m: m, score: score, idx: idx };
      });
      scored.sort(function (a, b) {
        if (b.score !== a.score) return b.score - a.score;
        return b.idx - a.idx;
      });
      selected = scored.slice(0, MAX_PROMPT_MEMORY_FACTS).map(function (x) { return x.m; });
    } else {
      selected = mem.slice(-MAX_PROMPT_MEMORY_FACTS);
    }
  }
  return selected
    .map(function (m) {
      return '[' + (m.category || 'general') + '] ' + m.key + ': ' + m.fact;
    })
    .join('\n');
}

function applyMemoryUpdates(state, upserts, deletes, nowIso) {
  state.memory = Array.isArray(state.memory) ? state.memory : [];
  const saved = [];
  const deleted = [];
  const notFound = [];

  if (Array.isArray(deletes) && deletes.length) {
    deletes.forEach(function (q) {
      const nq = normalizeCompareTitle(q);
      if (!nq) return;
      let matched = false;
      state.memory = state.memory.filter(function (m) {
        const nk = normalizeCompareTitle(m.key);
        if (nk && nk === nq) {
          deleted.push(m.key);
          recordServerDeletedId(state, m.id);
          matched = true;
          return false;
        }
        return true;
      });
      if (!matched) notFound.push(String(q).trim());
    });
  }

  if (Array.isArray(upserts) && upserts.length) {
    upserts.forEach(function (u) {
      if (!u || !u.key || !u.fact) return;
      const keyStr = String(u.key).trim().slice(0, 60);
      const factStr = String(u.fact).trim().slice(0, 260);
      if (!keyStr || !factStr) return;
      const validCats = ['people', 'slang', 'study', 'places', 'habits', 'preferences'];
      const cat = validCats.indexOf(u.category) !== -1 ? u.category : 'preferences';
      const nKey = normalizeCompareTitle(keyStr);

      let updated = false;
      for (let i = 0; i < state.memory.length; i++) {
        if (normalizeCompareTitle(state.memory[i].key) === nKey) {
          state.memory[i].category = cat;
          state.memory[i].key = keyStr;
          state.memory[i].fact = factStr;
          state.memory[i].updatedAt = nowIso;
          updated = true;
          break;
        }
      }
      if (!updated) {
        state.memory.push({
          id: uid('mem'),
          category: cat,
          key: keyStr,
          fact: factStr,
          updatedAt: nowIso,
        });
      }
      saved.push({ category: cat, key: keyStr, fact: factStr });
    });
  }

  if (state.memory.length > MAX_MEMORY_FACTS) {
    state.memory = state.memory.slice(state.memory.length - MAX_MEMORY_FACTS);
  }
  return { saved: saved, deleted: deleted, notFound: notFound };
}

function readGeminiDiag() {
  try {
    const raw = CacheService.getScriptCache().get('last_gemini_diag_v1');
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writeGeminiDiag(diag) {
  try {
    CacheService.getScriptCache().put('last_gemini_diag_v1', JSON.stringify(diag), 21600);
  } catch (_) {}
}

function readTgDialogHistory() {
  try {
    const raw = CacheService.getScriptCache().get('tg_dialog_history_v1');
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function appendTgDialogHistory(role, content) {
  const clean = String(content || '').replace(/\s+/g, ' ').trim().slice(0, 220);
  if (!clean) return;
  try {
    const arr = readTgDialogHistory();
    arr.push({ role: role === 'bot' ? 'Бот' : 'Пользователь', text: clean });
    const trimmed = arr.slice(-6);
    CacheService.getScriptCache().put('tg_dialog_history_v1', JSON.stringify(trimmed), 2700);
  } catch (_) {}
}

function formatTgDialogHistoryText() {
  const arr = readTgDialogHistory();
  if (!arr.length) return '';
  return arr
    .slice(-4)
    .map(function (m) { return m.role + ': ' + String(m.text || '').slice(0, 140); })
    .join('\n');
}

function getTimeOfDayLabelRu(hour) {
  if (hour >= 5 && hour < 12) return 'утро';
  if (hour >= 12 && hour < 17) return 'день';
  if (hour >= 17 && hour < 22) return 'вечер';
  if (hour >= 22) return 'поздний вечер';
  return 'ночь';
}

function normalizeContextualItemTime(it, rawText, nowDate) {
  if (!it || it.op === 'delete' || !it.startTime || !rawText) return it;
  const low = String(rawText).toLowerCase();
  const todayIso = fmtISO(nowDate);
  if (it.date && it.date !== todayIso) return it;
  if (/(?:^|[\s,;(])(утр(?:ом|а)|ноч(?:ью|и)|завтра|послезавтра)(?=$|[\s,;.!?)])/i.test(low)) return it;
  // Respect explicit 24-hour / leading-zero time like "09:00" or "07:30"
  if (/(?:^|[\s,;(])(?:в|с)\s+0\d(?::\d{2})?(?=$|[\s,;.!?)])/i.test(low)) return it;
  const sm = toMins(it.startTime);
  if (sm === null) return it;
  const h1 = Math.floor(sm / 60);
  const m1 = sm % 60;
  if (h1 < 1 || h1 > 11) return it;
  const nowH = Number(Utilities.formatDate(nowDate, TIMEZONE, 'H'));
  const nowM = Number(Utilities.formatDate(nowDate, TIMEZONE, 'm'));
  const nowMins = nowH * 60 + nowM;
  const isNow = /(?:^|[\s,;(])сейчас(?=$|[\s,;.!?)])/i.test(low);
  const isEvening = /(?:^|[\s,;(])вечер(?:ом|а)(?=$|[\s,;.!?)])/i.test(low);
  const shouldShift = isEvening || ((isNow || sm < nowMins - 60) && (h1 + 12) * 60 + m1 >= nowMins - 90);
  if (!shouldShift) return it;

  const newStart = (h1 + 12) * 60 + m1;
  const em = toMins(it.endTime);
  let newEnd = null;
  if (em !== null) {
    const h2 = Math.floor(em / 60);
    const m2 = em % 60;
    if (h2 === 12 || (h2 === 0 && m2 === 0) || h2 === 24) {
      newEnd = 23 * 60 + 59;
    } else if (h2 >= 1 && h2 <= 11 && (h2 + 12) * 60 + m2 > newStart) {
      newEnd = Math.min(23 * 60 + 59, (h2 + 12) * 60 + m2);
    } else if (h2 >= 1 && h2 <= 5 && h1 + 12 >= 18) {
      newEnd = 23 * 60 + 59;
    } else if (em > newStart) {
      newEnd = em;
    } else {
      newEnd = Math.min(23 * 60 + 59, newStart + Math.max(30, em - sm));
    }
  }
  it.startTime = fromMins(newStart);
  if (newEnd !== null) it.endTime = fromMins(newEnd);
  return it;
}

function buildGeminiGenerationConfig(modelName) {
  const genCfg = {
    responseMimeType: 'application/json',
    maxOutputTokens: 1024,
  };
  const m = String(modelName || '').toLowerCase();
  if (/^gemini-2\.5-/.test(m)) {
    genCfg.thinkingConfig = { thinkingBudget: 0 };
  } else if (/^gemini-3\.(5-flash-lite|6-flash|1-flash-lite)|^gemini-3-flash/.test(m)) {
    genCfg.thinkingConfig = { thinkingLevel: 'minimal' };
  } else if (/^gemini-3\.8-flash|^gemini-4-|^gemini-3\.1-pro/.test(m)) {
    genCfg.thinkingConfig = { thinkingLevel: 'low' };
  }
  return genCfg;
}

function classifyWithGemini(cfg, text, audioBase64, audioMime, nowDate, busySummary, existingContext, lastItemText, replyText, memoryContext, dialogHistoryText) {
  if (!cfg || !cfg.geminiApiKey) return null;

  const todayIso = fmtISO(nowDate);
  const nowHHMM = fmtHHMM(nowDate);
  const nowHour = Number(Utilities.formatDate(nowDate, TIMEZONE, 'H'));
  const todLabel = getTimeOfDayLabelRu(nowHour);
  const dowNames = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
  const dowRu = dowNames[nowDate.getDay()];

  const sysPrompt =
    'ИИ-ассистент «Штаб дня» (Караганда, UTC+5). Сейчас: ' + todayIso + ' (' + dowRu + '), ' + nowHHMM + ' (' + todLabel + ').\n' +
    (memoryContext ? 'Память:\n' + memoryContext + '\n' : '') +
    (busySummary ? 'Занятость:\n' + busySummary + '\n' : '') +
    (existingContext ? 'Записи (id для update/delete):\n' + existingContext + '\n' : '') +
    (dialogHistoryText ? 'Диалог:\n' + dialogHistoryText + '\n' : '') +
    (lastItemText ? 'Последняя запись (для правок вдогонку):\n' + lastItemText + '\n' : '') +
    (replyText ? 'Ответ (reply) на:\n' + replyText + '\n' : '') +
    'Верни СТРОГО JSON:\n' +
    '{"transcript":"текст/расшифровка","reply":"краткий ответ на русском если вопрос/болтовня, иначе null","items":[{"op":"create|update|delete","targetId":"id или null","kind":"event|task|deadline|inbox","title":"Чистое короткое название с заглавной буквы без маркеров времени и слов сейчас/наверное","tag":"Учёба|Быт|Зал|Личное","date":"YYYY-MM-DD|null","startTime":"HH:MM|null","endTime":"HH:MM|null","durationMins":60,"size":"S|M|L","location":"место|null","subtasks":[]}],"memoryUpserts":[{"category":"people|slang|study|places|habits|preferences","key":"ключ","fact":"устойчивый факт"}],"memoryDeletes":["точный ключ"]}\n' +
    'Правила:\n' +
    '1. Время строго 24ч! Числа 1–12 без "утра" и ведущего нуля понимай по текущему часу (' + nowHHMM + ', ' + todLabel + '): вечером в 22:32 "с 10 до 12" -> 22:00–23:59; в 15:00 "в 7" -> 19:00; "завтра с 10"/"утром в 9"/"в 09:00" оставляй утром. Относительное ("через 30 минут", "сейчас на 2 часа") считай от ' + nowHHMM + '.\n' +
    '2. Вопросы/разговор -> items:[] + ответ в reply.\n' +
    '3. memoryUpserts — только устойчивые факты; memoryDeletes — точный ключ из Памяти.\n' +
    '4. Правка/отмена существующей записи -> op="update"/"delete" + targetId (при update сохраняй нетронутые поля).\n' +
    '5. kind: event (встречи/игры/поездки с временем), deadline (сдачи/рубежки/проекты), task (гибкие дела), inbox (явные идеи на потом).';

  const parts = [{ text: sysPrompt }];
  if (audioBase64 && audioMime) {
    parts.push({
      inline_data: {
        mime_type: audioMime,
        data: audioBase64,
      },
    });
    if (String(audioMime).indexOf('image/') === 0) {
      parts.push({
        text:
          'Разбери фото' +
          (text ? ' и подпись: ' + String(text) : '') +
          '. Извлеки задачи/события/дедлайны в JSON.',
      });
    } else {
      parts.push({ text: 'Расшифруй голосовое на русском и верни JSON.' });
    }
  } else {
    parts.push({ text: 'Сообщение: ' + String(text || '') });
  }

  const models =
    Array.isArray(cfg.geminiModels) && cfg.geminiModels.length
      ? cfg.geminiModels
      : ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];

  let lastErr = null;
  for (let i = 0; i < models.length; i++) {
    const modelName = String(models[i]).replace(/^models\//, '');
    const ep =
      'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(modelName) +
      ':generateContent?key=' +
      encodeURIComponent(cfg.geminiApiKey);
    const bodyObj = {
      contents: [{ role: 'user', parts: parts }],
      generationConfig: buildGeminiGenerationConfig(modelName),
    };
    try {
      const resp = UrlFetchApp.fetch(ep, {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify(bodyObj),
        muteHttpExceptions: true,
      });
      const code = resp.getResponseCode();
      if (code !== 200) {
        let reason = 'HTTP ' + code;
        try {
          const errJson = JSON.parse(resp.getContentText('UTF-8'));
          if (errJson && errJson.error && errJson.error.message) {
            reason = String(errJson.error.message).slice(0, 140);
          }
        } catch (_) {}
        lastErr = { ok: false, code: code, reason: reason, model: modelName, at: new Date().toISOString() };
        Logger.log('Gemini model ' + modelName + ' HTTP ' + code);
        if (code === 402 || code === 401 || code === 403) break;
        continue;
      }
      const data = JSON.parse(resp.getContentText('UTF-8'));
      const rawOut =
        data &&
        data.candidates &&
        data.candidates[0] &&
        data.candidates[0].content &&
        data.candidates[0].content.parts &&
        data.candidates[0].content.parts[0] &&
        data.candidates[0].content.parts[0].text;
      if (!rawOut) continue;
      const cleaned = rawOut.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      writeGeminiDiag({ ok: true, code: 200, model: modelName, at: new Date().toISOString() });
      const hasReply = parsed && typeof parsed.reply === 'string' && parsed.reply.trim().length > 0;
      if (
        parsed &&
        ((Array.isArray(parsed.items) && parsed.items.length > 0) ||
          (Array.isArray(parsed.memoryUpserts) && parsed.memoryUpserts.length > 0) ||
          (Array.isArray(parsed.memoryDeletes) && parsed.memoryDeletes.length > 0) ||
          hasReply)
      ) {
        return parsed;
      }
      // Valid 200 OK JSON with no actionable items/reply: stop immediately without burning fallback models
      return null;
    } catch (e) {
      lastErr = { ok: false, code: 0, reason: String(e).slice(0, 140), model: modelName, at: new Date().toISOString() };
      Logger.log('Gemini model ' + modelName + ' failed: ' + e);
    }
  }
  if (lastErr) writeGeminiDiag(lastErr);
  return null;
}

function buildCompactBusySummary(state, lessons, nowDate) {
  const lines = [];
  for (let d = 0; d < 3; d++) {
    const iso = fmtISO(addDaysDate(nowDate, d));
    const evs = [];
    (lessons || []).forEach(function (l) {
      if (l.date === iso) evs.push(l.startTime + '-' + l.endTime + ' ' + l.title);
    });
    (state.customEvents || []).forEach(function (c) {
      if (c.date === iso) evs.push(c.startTime + '-' + c.endTime + ' ' + c.title);
    });
    if (evs.length) {
      lines.push(iso + ': ' + evs.slice(0, 6).join(', '));
    }
  }
  return lines.join('\n');
}

/**
 * МГНОВЕННОЕ распределение входящего текста или голосового:
 * - event -> в customEvents («По календарю») + сдвиг гибких задач + сразу в iCloud Календарь
 * - task -> в ближайшее свободное окно (сегодня/завтра) + дублирование в iCloud Календарь
 * - deadline -> в deadlines с подзадачами
 * - inbox -> в inbox (если явно идея на потом)
 */
function prepareIncomingClassification(stateSnap, cfg, text, audioBase64, audioMime, replyText) {
  const now = new Date();
  const todayIso = fmtISO(now);
  const icsInfo = getCombinedIcsLessons(stateSnap, false);
  const lessons = icsInfo.lessons;
  const cache = CacheService.getScriptCache();
  const lastItemRaw = cache.get('last_hq_item_v1') || '';
  const busySummary = buildCompactBusySummary(stateSnap, lessons, now);
  const existingContext = buildExistingItemsContext(stateSnap, todayIso);
  const memoryContext = buildMemoryContext(stateSnap, text);
  const dialogHistoryText = formatTgDialogHistoryText();
  const aiRes = classifyWithGemini(
    cfg,
    text,
    audioBase64,
    audioMime,
    now,
    busySummary,
    existingContext,
    lastItemRaw,
    replyText || '',
    memoryContext,
    dialogHistoryText
  );
  return { aiRes: aiRes, icsInfo: icsInfo };
}

function processIncomingInstant(state, cfg, text, audioBase64, audioMime, sourceLabel, replyText, preClassified, deferFlush) {
  const now = new Date();
  const todayIso = fmtISO(now);
  const icsInfo = (preClassified && preClassified.icsInfo) || getCombinedIcsLessons(state, false);
  const lessons = icsInfo.lessons;
  state.lessonsCache = lessons;
  state.lessonsUpdatedAt = icsInfo.updatedAt;
  state.tasks = Array.isArray(state.tasks) ? state.tasks : [];
  state.customEvents = Array.isArray(state.customEvents) ? state.customEvents : [];
  state.deadlines = Array.isArray(state.deadlines) ? state.deadlines : [];
  state.inbox = Array.isArray(state.inbox) ? state.inbox : [];

  const cache = CacheService.getScriptCache();
  let aiRes;
  if (preClassified && Object.prototype.hasOwnProperty.call(preClassified, 'aiRes')) {
    aiRes = preClassified.aiRes;
  } else {
    const lastItemRaw = cache.get('last_hq_item_v1') || '';
    const busySummary = buildCompactBusySummary(state, lessons, now);
    const existingContext = buildExistingItemsContext(state, todayIso);
    const memoryContext = buildMemoryContext(state, text);
    const dialogHistoryText = formatTgDialogHistoryText();
    aiRes = classifyWithGemini(
      cfg,
      text,
      audioBase64,
      audioMime,
      now,
      busySummary,
      existingContext,
      lastItemRaw,
      replyText || '',
      memoryContext,
      dialogHistoryText
    );
  }

  let transcript = text || '';
  let items = [];
  let usedAi = false;
  let aiReply = '';
  let memChanges = { saved: [], deleted: [] };

  if (aiRes) {
    usedAi = true;
    transcript = aiRes.transcript || text || '';
    aiReply = typeof aiRes.reply === 'string' ? aiRes.reply.trim() : '';
    items = Array.isArray(aiRes.items) ? aiRes.items : [];
    items.forEach(function (it) {
      if (it && String(it.op || 'create').toLowerCase() === 'create') {
        normalizeContextualItemTime(it, transcript || text || '', now);
      }
    });
    memChanges = applyMemoryUpdates(
      state,
      aiRes.memoryUpserts || [],
      aiRes.memoryDeletes || [],
      now.toISOString()
    );
  } else if (text) {
    const fb = parseRussianItem(text, now.toISOString(), now);
    items = [
      {
        op: 'create',
        targetId: null,
        kind: fb.isDeadline ? 'deadline' : fb.startTime ? 'event' : 'task',
        title: fb.title,
        tag: fb.tag,
        date: fb.date,
        startTime: fb.startTime,
        endTime: fb.endTime,
        durationMins: 60,
        size: fb.size,
        location: null,
        subtasks: [],
      },
    ];
  } else {
    return { usedAi: false, transcript: '', placed: [], reply: '' };
  }

  const placed = [];

  items.forEach(function (it) {
    let op = String(it.op || 'create').toLowerCase();
    let targetId = it.targetId ? String(it.targetId).trim() : null;
    const kind = String(it.kind || 'task').toLowerCase();
    const title = String(it.title || text || 'Дело').trim();
    const tag = ['Учёба', 'Быт', 'Зал', 'Личное'].indexOf(it.tag) !== -1 ? it.tag : detectTag(title);
    const dur = Math.max(30, Math.min(240, Number(it.durationMins) || 60));

    // --- delete/update без найденной записи: ищем по названию, иначе ничего не меняем ---
    if (op === 'delete' || op === 'update') {
      const pool = state.customEvents.concat(state.tasks, state.deadlines);
      const byId = pool.filter(function (x) { return x.id === targetId; });
      if (!byId.length) {
        const sameName = pool.filter(function (x) {
          return !x.done && (x.date || x.dueDate) >= todayIso && titlesLookSame(x.title, title);
        });
        if (sameName.length !== 1) {
          placed.push({ op: 'not_found', kind: kind, title: title, wanted: op, matches: sameName.length });
          return;
        }
        targetId = sameName[0].id;
      }
    }

    // --- ОПЕРАЦИЯ DELETE: удаляем из state и iCloud ---
    if (op === 'delete' && targetId) {
      let removedTitle = title;
      let icUid = null;
      let found = false;

      state.customEvents = state.customEvents.filter(function (e) {
        if (e.id === targetId) {
          removedTitle = e.title;
          icUid = e.icloudUid || e.id;
          found = true;
          return false;
        }
        return true;
      });
      if (!found) {
        state.tasks = state.tasks.filter(function (t) {
          if (t.id === targetId) {
            removedTitle = t.title;
            icUid = t.icloudUid || t.id;
            found = true;
            return false;
          }
          return true;
        });
      }
      if (!found) {
        state.deadlines = state.deadlines.filter(function (d) {
          if (d.id === targetId) {
            removedTitle = d.title;
            found = true;
            return false;
          }
          return true;
        });
      }
      let delIcOk = false;
      if (icUid) {
        const delOp = { op: 'delete', opId: uid('calop'), uid: icUid };
        if (deferFlush) {
          enqueueCaldavOp(state, delOp);
        } else {
          const delRes = icloudDeleteEvent(cfg, icUid);
          if (delRes && delRes.ok) delIcOk = true;
          else enqueueCaldavOp(state, delOp);
        }
      }
      recordServerDeletedId(state, targetId);
      placed.push({
        op: 'delete',
        kind: kind,
        id: targetId,
        icloudUid: icUid || undefined,
        title: removedTitle,
        icloudOk: delIcOk,
        icloudStatus: icUid ? (delIcOk ? 'in_calendar' : 'pending_icloud') : 'saved_hq',
      });
      return;
    }

    // --- СТРАХОВКА ОТ ДУБЛЕЙ: если create совпадает по названию и дате с существующей записью -> делаем update! ---
    if (op === 'create' && (kind === 'event' || kind === 'task')) {
      const checkDay = it.date || todayIso;
      for (let ci = 0; ci < state.customEvents.length; ci++) {
        const ce = state.customEvents[ci];
        if (ce.date === checkDay && isSameSlot(ce, title, it.startTime)) {
          op = 'update';
          targetId = ce.id;
          break;
        }
      }
      if (op === 'create') {
        for (let ti = 0; ti < state.tasks.length; ti++) {
          const tk = state.tasks[ti];
          if (!tk.done && tk.date === checkDay && isSameSlot(tk, title, it.startTime)) {
            op = 'update';
            targetId = tk.id;
            break;
          }
        }
      }
    }

    // --- ОПЕРАЦИЯ UPDATE: обновляем запись на месте и перезаписываем тот же icloudUid в iCloud! ---
    if (op === 'update' && targetId) {
      let existingEv = null;
      let existingTask = null;
      let existingDl = null;
      state.customEvents.forEach(function (e) { if (e.id === targetId) existingEv = e; });
      state.tasks.forEach(function (t) { if (t.id === targetId) existingTask = t; });
      state.deadlines.forEach(function (d) { if (d.id === targetId) existingDl = d; });

      if (existingEv) {
        const oldRange = existingEv.date + ' ' + existingEv.startTime + '–' + existingEv.endTime;
        const updIso = now.toISOString();
        existingEv.title = title || existingEv.title;
        existingEv.date = it.date || existingEv.date;
        existingEv.startTime = it.startTime || existingEv.startTime;
        if (it.endTime) {
          existingEv.endTime = it.endTime;
        } else if (it.startTime) {
          const sm = toMins(existingEv.startTime);
          existingEv.endTime = fromMins(Math.min(23 * 60 + 55, (sm !== null ? sm : 600) + dur));
        }
        if (it.location) existingEv.location = it.location;
        existingEv.updatedAt = updIso;
        stampFieldUpdatedAt(existingEv, ['title', 'date', 'startTime', 'endTime', 'location'], updIso);
        const icUid = existingEv.icloudUid || existingEv.id;
        existingEv.icloudUid = icUid;
        const evUpdOp = {
          op: 'put',
          opId: uid('calop'),
          uid: icUid,
          title: existingEv.title,
          date: existingEv.date,
          startTime: existingEv.startTime,
          endTime: existingEv.endTime,
          location: existingEv.location || '',
          description: 'Событие (' + tag + ') · Штаб дня',
        };
        let evUpdOk = false;
        if (deferFlush) {
          enqueueCaldavOp(state, evUpdOp);
        } else {
          const icRes = icloudPutEvent(cfg, evUpdOp);
          if (icRes && icRes.ok) evUpdOk = true;
          else enqueueCaldavOp(state, evUpdOp);
        }
        placed.push({
          op: 'update',
          kind: 'event',
          id: existingEv.id,
          icloudUid: icUid,
          title: existingEv.title,
          tag: tag,
          date: existingEv.date,
          startTime: existingEv.startTime,
          endTime: existingEv.endTime,
          oldRange: oldRange,
          icloudOk: evUpdOk,
          icloudStatus: evUpdOk ? 'in_calendar' : 'pending_icloud',
        });
        return;
      }

      if (existingTask) {
        const oldRange = existingTask.date + ' ' + (existingTask.startTime || '') + '–' + (existingTask.endTime || '');
        const updIso = now.toISOString();
        existingTask.title = title || existingTask.title;
        existingTask.tag = tag || existingTask.tag;
        existingTask.date = it.date || existingTask.date;
        if (it.startTime) {
          existingTask.startTime = it.startTime;
          existingTask.endTime = it.endTime || fromMins(Math.min(23 * 60 + 55, (toMins(it.startTime) || 600) + dur));
        }
        existingTask.updatedAt = updIso;
        stampFieldUpdatedAt(existingTask, ['title', 'tag', 'date', 'startTime', 'endTime'], updIso);
        const icUid = existingTask.icloudUid || existingTask.id;
        existingTask.icloudUid = icUid;
        let tkUpdOk = false;
        if (existingTask.startTime && existingTask.endTime) {
          const tkUpdOp = {
            op: 'put',
            opId: uid('calop'),
            uid: icUid,
            title: '▫️ ' + existingTask.title,
            date: existingTask.date,
            startTime: existingTask.startTime,
            endTime: existingTask.endTime,
            description: 'Слот задачи (' + existingTask.tag + ') · Штаб дня',
          };
          if (deferFlush) {
            enqueueCaldavOp(state, tkUpdOp);
          } else {
            const icRes = icloudPutEvent(cfg, tkUpdOp);
            if (icRes && icRes.ok) tkUpdOk = true;
            else enqueueCaldavOp(state, tkUpdOp);
          }
        }
        placed.push({
          op: 'update',
          kind: 'task',
          id: existingTask.id,
          icloudUid: icUid,
          title: existingTask.title,
          tag: existingTask.tag,
          date: existingTask.date,
          startTime: existingTask.startTime,
          endTime: existingTask.endTime,
          oldRange: oldRange,
          icloudOk: tkUpdOk,
          icloudStatus: existingTask.startTime && existingTask.endTime ? (tkUpdOk ? 'in_calendar' : 'pending_icloud') : 'saved_hq',
        });
        return;
      }

      if (existingDl) {
        existingDl.title = title || existingDl.title;
        if (it.date) existingDl.dueDate = it.date;
        existingDl.updatedAt = now.toISOString();
        placed.push({
          op: 'update',
          kind: 'deadline',
          id: existingDl.id,
          title: existingDl.title,
          dueDate: existingDl.dueDate,
          size: existingDl.size,
        });
        return;
      }
    }

    // 1. Встреча / событие календаря (create)
    if (kind === 'event') {
      let targetDay = it.date || todayIso;
      let sTime = it.startTime;
      let eTime = it.endTime;

      if (!sTime) {
        const free = findFreeSlotCloud(state, lessons, targetDay, dur);
        if (free) {
          sTime = free.startTime;
          eTime = free.endTime;
        } else {
          targetDay = fmtISO(addDaysDate(parseIsoLocalDay(targetDay), 1));
          const tom = findFreeSlotCloud(state, lessons, targetDay, dur) || { startTime: '10:00', endTime: fromMins(600 + dur) };
          sTime = tom.startTime;
          eTime = tom.endTime;
        }
      } else if (!eTime) {
        const sm = toMins(sTime);
        eTime = fromMins(Math.min(23 * 60 + 55, (sm !== null ? sm : 600) + dur));
      }

      const evId = uid('cal');
      const evCalOp = {
        op: 'put',
        opId: uid('calop'),
        uid: evId,
        title: title,
        date: targetDay,
        startTime: sTime,
        endTime: eTime,
        location: it.location || '',
        description: 'Событие (' + tag + ') · Штаб дня',
      };
      let evIcOk = false;
      if (deferFlush) {
        enqueueCaldavOp(state, evCalOp);
      } else {
        const icloudRes = icloudPutEvent(cfg, evCalOp);
        if (icloudRes && icloudRes.ok) evIcOk = true;
        else enqueueCaldavOp(state, evCalOp);
      }

      const newEv = {
        id: evId,
        title: title,
        location: it.location || undefined,
        date: targetDay,
        startTime: sTime,
        endTime: eTime,
        source: 'manual',
        icloudUid: evId,
        icloudSyncStatus: evIcOk ? 'in_calendar' : 'pending_icloud',
        updatedAt: now.toISOString(),
      };
      state.customEvents.push(newEv);

      // Сдвигаем пересекающиеся гибкие задачи в соседние окна (+ обновляем их в iCloud через очередь!)
      const pStart = toMins(sTime);
      const pEnd = toMins(eTime);
      const shifted = [];
      if (pStart !== null && pEnd !== null) {
        const colliding = [];
        const kept = [];
        state.tasks.forEach(function (t) {
          if (t.date === targetDay && !t.done && t.startTime && t.endTime) {
            const ts = toMins(t.startTime);
            const te = toMins(t.endTime);
            if (ts !== null && te !== null && !(te <= pStart - 5 || ts >= pEnd + 5)) {
              colliding.push(t);
              return;
            }
          }
          kept.push(t);
        });
        state.tasks = kept;
        colliding.forEach(function (ct) {
          const shiftIso = now.toISOString();
          const cdur = Math.max(30, (toMins(ct.endTime) || 60) - (toMins(ct.startTime) || 0));
          const mv = findFreeSlotCloud(state, lessons, targetDay, cdur);
          if (mv) {
            ct.startTime = mv.startTime;
            ct.endTime = mv.endTime;
          } else {
            const nextD = fmtISO(addDaysDate(parseIsoLocalDay(targetDay), 1));
            const tomSlot = findFreeSlotCloud(state, lessons, nextD, cdur);
            ct.date = nextD;
            if (tomSlot) {
              ct.startTime = tomSlot.startTime;
              ct.endTime = tomSlot.endTime;
            }
          }
          ct.updatedAt = shiftIso;
          stampFieldUpdatedAt(ct, ['date', 'startTime', 'endTime'], shiftIso);
          if (ct.icloudUid && ct.startTime && ct.endTime) {
            const shiftOp = {
              op: 'put',
              opId: uid('calop'),
              uid: ct.icloudUid,
              title: '▫️ ' + ct.title,
              date: ct.date,
              startTime: ct.startTime,
              endTime: ct.endTime,
              description: 'Слот задачи (' + ct.tag + ') · Штаб дня',
            };
            if (deferFlush) {
              enqueueCaldavOp(state, shiftOp);
            } else {
              const sRes = icloudPutEvent(cfg, shiftOp);
              if (!sRes || !sRes.ok) enqueueCaldavOp(state, shiftOp);
            }
          }
          state.tasks.push(ct);
          shifted.push(ct.title + ' → ' + ct.date + ' ' + ct.startTime);
        });
      }

      placed.push({
        kind: 'event',
        id: evId,
        icloudUid: evId,
        title: title,
        tag: tag,
        date: targetDay,
        startTime: sTime,
        endTime: eTime,
        icloudOk: evIcOk,
        icloudStatus: evIcOk ? 'in_calendar' : 'pending_icloud',
        shifted: shifted,
      });
      return;
    }

    // 2. Учебный дедлайн
    if (kind === 'deadline') {
      const due = it.date || fmtISO(addDaysDate(now, 5));
      const size = ['S', 'M', 'L'].indexOf(it.size) !== -1 ? it.size : 'M';
      const subs =
        Array.isArray(it.subtasks) && it.subtasks.length
          ? it.subtasks.slice(0, 5).map(function (st) {
              return { id: uid('dsub'), title: String(st).trim(), done: false };
            })
          : generateDefaultSubtasksForDeadline(title, size);
      const dlId = uid('ddl');
      state.deadlines.push({
        id: dlId,
        title: title,
        dueDate: due,
        size: size,
        done: false,
        subtasks: subs,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });
      state.deadlines.sort(function (a, b) {
        return String(a.dueDate).localeCompare(String(b.dueDate));
      });
      placed.push({
        kind: 'deadline',
        id: dlId,
        title: title,
        dueDate: due,
        size: size,
        subtasksCount: subs.length,
      });
      return;
    }

    // 3. Явная парковка во входящие
    if (kind === 'inbox') {
      const inbId = uid('inb');
      state.inbox = [
        {
          id: inbId,
          text: title,
          tag: tag,
          createdAt: now.toISOString(),
          source: 'shortcut',
        },
      ].concat(state.inbox);
      placed.push({ kind: 'inbox', id: inbId, title: title, tag: tag });
      return;
    }

    // 4. Гибкая задача -> ближайший свободный слот (сегодня или завтра) + дубль в iCloud Календарь
    let taskDay = it.date || todayIso;
    let tStart = it.startTime;
    let tEnd = it.endTime;

    if (!tStart) {
      const free1 = findFreeSlotCloud(state, lessons, taskDay, dur);
      if (free1) {
        tStart = free1.startTime;
        tEnd = free1.endTime;
      } else {
        taskDay = fmtISO(addDaysDate(parseIsoLocalDay(taskDay), 1));
        const free2 = findFreeSlotCloud(state, lessons, taskDay, dur);
        if (free2) {
          tStart = free2.startTime;
          tEnd = free2.endTime;
        } else {
          tStart = undefined;
          tEnd = undefined;
        }
      }
    } else if (!tEnd) {
      const sm = toMins(tStart);
      if (sm !== null && sm <= 23 * 60 + 50) {
        tEnd = fromMins(Math.min(23 * 60 + 59, sm + dur));
      } else {
        tStart = undefined;
        tEnd = undefined;
      }
    }

    const taskId = uid('tsk');
    let icloudOk = false;
    let icloudStatus = 'saved_hq';
    const calOp = tStart && tEnd ? {
      op: 'put',
      opId: uid('calop'),
      uid: taskId,
      title: '▫️ ' + title,
      date: taskDay,
      startTime: tStart,
      endTime: tEnd,
      description: 'Слот задачи (' + tag + ') · Штаб дня',
    } : null;

    if (calOp) {
      if (deferFlush) {
        state.icloudPending = mergeIcloudPending(state.icloudPending || [], [calOp]);
        icloudStatus = 'pending_icloud';
      } else {
        const icRes = icloudPutEvent(cfg, calOp);
        if (icRes && icRes.ok) {
          icloudOk = true;
          icloudStatus = 'in_calendar';
        } else {
          state.icloudPending = mergeIcloudPending(state.icloudPending || [], [calOp]);
          icloudStatus = 'pending_icloud';
        }
      }
    }

    const newTask = {
      id: taskId,
      title: title,
      tag: tag,
      date: taskDay,
      startTime: tStart,
      endTime: tEnd,
      done: false,
      subtasks: [],
      icloudUid: tStart && tEnd ? taskId : undefined,
      icloudSyncStatus: icloudStatus,
      createdAt: now.toISOString(),
    };
    state.tasks.push(newTask);
    placed.push({
      kind: 'task',
      id: taskId,
      icloudUid: newTask.icloudUid,
      title: title,
      tag: tag,
      date: taskDay,
      startTime: tStart,
      endTime: tEnd,
      icloudOk: icloudOk,
      icloudStatus: icloudStatus,
    });
  });

  state.revision = (state.revision || 1) + 1;
  state.updatedAt = now.toISOString();

  // Сохраняем последний созданный/обновлённый элемент в кэш на 20 мин для голосовых правок вдогонку
  if (placed.length > 0) {
    const lastP = placed[placed.length - 1];
    if (lastP.op !== 'delete' && lastP.op !== 'not_found' && lastP.id) {
      const memLine =
        '[id=' + lastP.id + '] kind=' + lastP.kind + ' ' +
        (lastP.date || lastP.dueDate || '') + ' ' +
        (lastP.startTime ? lastP.startTime + '-' + (lastP.endTime || '') + ' ' : '') +
        '"' + lastP.title + '"';
      cache.put('last_hq_item_v1', memLine, 1200);
    }
  }

  const logParts = placed.map(function (p) {
    const pref = p.op === 'update' ? 'Обновлено: ' : p.op === 'delete' ? 'Удалено: ' : '';
    if (p.op === 'not_found') return 'Не найдено «' + p.title + '»';
    if (p.op === 'delete') return pref + '«' + p.title + '»';
    if (p.kind === 'event') return pref + 'Календарь ' + p.date + ' ' + p.startTime + '–' + p.endTime + ' «' + p.title + '»';
    if (p.kind === 'task') return pref + 'Слот ' + p.date + ' ' + p.startTime + '–' + p.endTime + ' «' + p.title + '»';
    if (p.kind === 'deadline') return pref + 'Дедлайн ' + p.dueDate + ' «' + p.title + '»';
    return 'Входящие «' + p.title + '»';
  });

  state.agentLogs = [
    {
      id: uid('alog'),
      timestamp: now.toISOString(),
      summary: (usedAi ? 'ИИ-разбор' : 'Авторазбор') + ' (' + (sourceLabel || 'Облако') + '): ' + placed.length + ' шт.',
      details: logParts.join('; '),
    },
  ].concat((state.agentLogs || []).slice(0, 24));

  if (!deferFlush) writeDriveState(state);
  return {
    usedAi: usedAi,
    transcript: transcript,
    placed: placed,
    reply: aiReply,
    memorySaved: memChanges.saved,
    memoryDeleted: memChanges.deleted,
    memoryNotFound: memChanges.notFound || [],
  };
}

// ============================================================================
// УСТАНОВКА ВЕБХУКА И ВСЕХ 4 ОБЛАЧНЫХ ТРИГГЕРОВ 24/7
// ============================================================================

function setupTelegramAndTriggers() {
  const cfg = getServerConfig(true);
  const webUrl = cfg.webAppUrl || ScriptApp.getService().getUrl();
  if (!cfg.telegramBotToken || !webUrl) {
    throw new Error('В hq-server-config.json должны быть заполнены telegramBotToken и webAppUrl.');
  }
  const tgSecret = String(cfg.telegramWebhookSecret || '');
  if (tgSecret.length < 32 || !cfg.telegramChatId) {
    throw new Error('Заполните telegramWebhookSecret (от 32 символов) и telegramChatId в hq-server-config.json.');
  }
  const hookUrl = String(webUrl).trim() + '?tg=' + encodeURIComponent(tgSecret);

  tgApi(cfg.telegramBotToken, 'setWebhook', { url: hookUrl });
  tgApi(cfg.telegramBotToken, 'setChatMenuButton', {
    menu_button: {
      type: 'web_app',
      text: 'Штаб дня',
      web_app: { url: 'https://enfixaep.github.io/day-hq/' },
    },
  });
  tgApi(cfg.telegramBotToken, 'setMyCommands', {
    commands: [
      { command: 'today', description: 'План и расписание на сегодня' },
      { command: 'memory', description: 'Показать всё, что бот запомнил о тебе' },
      { command: 'habits', description: 'Отметить привычки кнопками' },
      { command: 'plan', description: 'Разобрать остаток Входящих по слотам' },
      { command: 'inbox', description: 'Показать идеи во Входящих' },
    ],
  });

  ScriptApp.getProjectTriggers().forEach(function (t) {
    ScriptApp.deleteTrigger(t);
  });

  // 1) 06:00 каждое утро — короткая сводка дня + доразбор, если что-то оставалось
  ScriptApp.newTrigger('morningCloudTriageTrigger')
    .timeBased()
    .inTimezone(TIMEZONE)
    .atHour(6)
    .nearMinute(0)
    .everyDays(1)
    .create();

  // 2) Каждые 5 минут — пуш за 1 час до начала слота или события
  ScriptApp.newTrigger('checkUpcomingSlotsTrigger').timeBased().everyMinutes(5).create();

  // 3) 21:30 каждый вечер — напоминание отметить привычки кнопками в 1 тап
  ScriptApp.newTrigger('eveningHabitsReminderTrigger')
    .timeBased()
    .inTimezone(TIMEZONE)
    .atHour(21)
    .nearMinute(30)
    .everyDays(1)
    .create();

  // 4) 22:00 каждый вечер — перенос невыполненных ГИБКИХ задач на завтра (события календаря не трогаем!)
  ScriptApp.newTrigger('eveningCloudWrapTrigger')
    .timeBased()
    .inTimezone(TIMEZONE)
    .atHour(22)
    .nearMinute(0)
    .everyDays(1)
    .create();
}

// ============================================================================
// РЕЗЕРВНЫЙ РУССКИЙ ПАРСЕР (ЕСЛИ GEMINI НЕДОСТУПЕН) И ПОИСК СВОБОДНЫХ ОКОН
// ============================================================================

const RU_MONTHS_PARSE = {
  'январ': 0, 'феврал': 1, 'март': 2, 'апрел': 3, 'ма': 4, 'июн': 5,
  'июл': 6, 'август': 7, 'сентябр': 8, 'октябр': 9, 'ноябр': 10, 'декабр': 11
};

const RU_DOW_PARSE = [
  { re: /(?:^|[\s,;(])в\s+воскресень[ея](?=$|[\s,;.!?)])/i, dow: 0 },
  { re: /(?:^|[\s,;(])в\s+понедельник(?=$|[\s,;.!?)])/i, dow: 1 },
  { re: /(?:^|[\s,;(])во?\s+вторник(?=$|[\s,;.!?)])/i, dow: 2 },
  { re: /(?:^|[\s,;(])в\s+сред[уы](?=$|[\s,;.!?)])/i, dow: 3 },
  { re: /(?:^|[\s,;(])в\s+четверг(?=$|[\s,;.!?)])/i, dow: 4 },
  { re: /(?:^|[\s,;(])в\s+пятниц[уы](?=$|[\s,;.!?)])/i, dow: 5 },
  { re: /(?:^|[\s,;(])в\s+суббот[уы](?=$|[\s,;.!?)])/i, dow: 6 },
];

function toMins(hhmm) {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const m = hhmm.match(/^\s*(\d{1,2}):(\d{2})\s*$/);
  if (!m) return null;
  const h = Number(m[1]);
  const mn = Number(m[2]);
  if (h === 24 && mn === 0) return 1440;
  if (h >= 0 && h <= 23 && mn >= 0 && mn <= 59) return h * 60 + mn;
  return null;
}

function fromMins(m) {
  const c = Math.max(0, Math.min(23 * 60 + 59, Math.round(m)));
  const h = Math.floor(c / 60);
  const mn = c % 60;
  return (h < 10 ? '0' + h : '' + h) + ':' + (mn < 10 ? '0' + mn : '' + mn);
}

function addDaysDate(baseDate, days) {
  return new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + days, 12, 0, 0);
}

function parseIsoLocalDay(isoStr) {
  const p = String(isoStr).split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12, 0, 0);
}

function detectTag(text) {
  const low = String(text || '').toLowerCase();
  if (
    /(?:^|\s)#зал(?=$|\s)/i.test(low) ||
    low.indexOf('трениров') !== -1 ||
    low.indexOf('спорт') !== -1 ||
    low.indexOf('бег') !== -1
  ) return 'Зал';
  if (
    /(?:^|\s)#личное(?=$|\s)/i.test(low) ||
    low.indexOf('стриж') !== -1 ||
    low.indexOf('подстрич') !== -1 ||
    low.indexOf('пострич') !== -1 ||
    low.indexOf('врач') !== -1 ||
    low.indexOf('стоматолог') !== -1 ||
    low.indexOf('встреч') !== -1 ||
    low.indexOf('друз') !== -1 ||
    low.indexOf('кино') !== -1
  ) return 'Личное';
  if (
    /(?:^|\s)#быт(?=$|\s)/i.test(low) ||
    low.indexOf('купить') !== -1 ||
    low.indexOf('магазин') !== -1 ||
    low.indexOf('уборк') !== -1 ||
    low.indexOf('аптек') !== -1
  ) return 'Быт';
  return 'Учёба';
}

function parseRussianItem(rawText, createdAtIso, nowDate) {
  const text = String(rawText || '').trim();
  const low = text.toLowerCase();

  const reTomorrow = /(?:^|[\s,;(])завтра(?=$|[\s,;.!?)])/i;
  const reDayAfter = /(?:^|[\s,;(])послезавтра(?=$|[\s,;.!?)])/i;
  const reToday = /(?:^|[\s,;(])сегодня(?=$|[\s,;.!?)])/i;

  let refDay = parseIsoLocalDay(fmtISO(nowDate));
  let nowHour = Number(Utilities.formatDate(nowDate, TIMEZONE, 'H'));
  let nowMin = Number(Utilities.formatDate(nowDate, TIMEZONE, 'm'));
  if (createdAtIso) {
    const cDt = new Date(createdAtIso);
    if (!isNaN(cDt.getTime())) {
      const cHour = Number(Utilities.formatDate(cDt, TIMEZONE, 'H'));
      const cMin = Number(Utilities.formatDate(cDt, TIMEZONE, 'm'));
      const cIso = fmtISO(cDt);
      refDay = parseIsoLocalDay(cIso);
      nowHour = cHour;
      nowMin = cMin;
      if (cHour < 5 && reTomorrow.test(low)) {
        refDay = addDaysDate(refDay, -1);
      }
    }
  }
  const nowMins = nowHour * 60 + nowMin;

  let targetDateIso = null;
  if (reDayAfter.test(low)) {
    targetDateIso = fmtISO(addDaysDate(refDay, 2));
  } else if (reTomorrow.test(low)) {
    targetDateIso = fmtISO(addDaysDate(refDay, 1));
  } else if (reToday.test(low)) {
    targetDateIso = fmtISO(refDay);
  }

  if (!targetDateIso) {
    const dmMatch = low.match(/(?:^|[\s,;(])(\d{1,2})\s+(январ[яе]|феврал[яе]|март[ае]?|апрел[яе]|ма[яе]|июн[яе]|июл[яе]|август[ае]?|сентябр[яе]|октябр[яе]|ноябр[яе]|декабр[яе])(?=$|[\s,;.!?)])/i);
    if (dmMatch) {
      const dayNum = Number(dmMatch[1]);
      const mWord = dmMatch[2].toLowerCase();
      let monthIdx = -1;
      Object.keys(RU_MONTHS_PARSE).forEach(function (stem) {
        if (mWord.indexOf(stem) === 0) monthIdx = RU_MONTHS_PARSE[stem];
      });
      if (monthIdx !== -1) {
        let yr = nowDate.getFullYear();
        let cand = new Date(yr, monthIdx, dayNum, 12, 0, 0);
        if (cand.getTime() < nowDate.getTime() - 7 * 86400000) {
          cand = new Date(yr + 1, monthIdx, dayNum, 12, 0, 0);
        }
        targetDateIso = fmtISO(cand);
      }
    }
  }

  if (!targetDateIso) {
    const numDate = low.match(/\b(\d{1,2})\.(\d{2})(?:\.(\d{2,4}))?\b/);
    if (numDate) {
      const dd = Number(numDate[1]);
      const mm = Number(numDate[2]) - 1;
      let yy = numDate[3] ? Number(numDate[3]) : nowDate.getFullYear();
      if (yy < 100) yy += 2000;
      if (mm >= 0 && mm <= 11 && dd >= 1 && dd <= 31) {
        let cand = new Date(yy, mm, dd, 12, 0, 0);
        if (!numDate[3] && cand.getTime() < nowDate.getTime() - 7 * 86400000) {
          cand = new Date(yy + 1, mm, dd, 12, 0, 0);
        }
        targetDateIso = fmtISO(cand);
      }
    }
  }

  if (!targetDateIso) {
    for (let i = 0; i < RU_DOW_PARSE.length; i++) {
      if (RU_DOW_PARSE[i].re.test(low)) {
        const wantDow = RU_DOW_PARSE[i].dow;
        const base = parseIsoLocalDay(fmtISO(nowDate));
        let diff = (wantDow - base.getDay() + 7) % 7;
        if (diff === 0) diff = 7;
        targetDateIso = fmtISO(addDaysDate(base, diff));
        break;
      }
    }
  }

  const todayIsoNow = fmtISO(refDay);
  const targetIsToday = !targetDateIso || targetDateIso === todayIsoNow;
  const isMorning = /(?:^|[\s,;(])утр(?:ом|а)(?=$|[\s,;.!?)])/i.test(low);
  const isDay = /(?:^|[\s,;(])дн(?:ём|ем|я)(?=$|[\s,;.!?)])/i.test(low);
  const isEvening = /(?:^|[\s,;(])вечер(?:ом|а)(?=$|[\s,;.!?)])/i.test(low);
  const isNight = /(?:^|[\s,;(])ноч(?:ью|и)(?=$|[\s,;.!?)])/i.test(low);
  const isNow = /(?:^|[\s,;(])сейчас(?=$|[\s,;.!?)])/i.test(low);

  let explicitDurMins = null;
  const durMatch = low.match(
    /(?:^|[\s,;(])на\s+(полтора\s+часа|полчаса|час|(\d+(?:[.,]\d+)?)\s*(ч(?:ас(?:а|ов)?)?|мин(?:ут[уы]?)?))(?=$|[\s,;.!?)])/i
  );
  if (durMatch) {
    const rawDur = durMatch[1].toLowerCase();
    if (rawDur.indexOf('полтора') === 0) explicitDurMins = 90;
    else if (rawDur.indexOf('полчаса') === 0) explicitDurMins = 30;
    else if (rawDur === 'час') explicitDurMins = 60;
    else if (durMatch[2] && durMatch[3]) {
      const dVal = Number(String(durMatch[2]).replace(',', '.'));
      const dIsHours = String(durMatch[3]).indexOf('ч') === 0;
      if (!isNaN(dVal) && dVal > 0) {
        explicitDurMins = Math.max(15, Math.min(360, Math.round(dIsHours ? dVal * 60 : dVal)));
      }
    }
  }

  let startTime = null;
  let endTime = null;

  const rangeMatch = low.match(/(?:(?:^|\s)с\s+)?(\d{1,2})(?:[:.\s](\d{2}))?\s*(?:до|[-–—])\s*(\d{1,2})(?:[:.\s](\d{2}))?(?=$|[\s,;.!?)])/);
  if (rangeMatch && (/(?:^|\s)с\s+\d/.test(low) || low.indexOf(':') !== -1)) {
    const rawH1 = rangeMatch[1];
    const rawH2 = rangeMatch[3];
    const hasLeadingZero1 = /^0\d$/.test(rawH1);
    let h1 = Number(rawH1);
    const m1 = rangeMatch[2] ? Number(rangeMatch[2]) : 0;
    let h2 = Number(rawH2);
    const m2 = rangeMatch[4] ? Number(rangeMatch[4]) : 0;
    if (
      h1 >= 0 && h1 <= 23 &&
      m1 >= 0 && m1 <= 59 &&
      ((h2 >= 0 && h2 <= 23) || (h2 === 24 && m2 === 0)) &&
      m2 >= 0 && m2 <= 59
    ) {
      let startMins = h1 * 60 + m1;
      let endMins = h2 === 24 ? 23 * 60 + 59 : h2 * 60 + m2;

      if (isEvening && !isMorning && !hasLeadingZero1) {
        if (h1 >= 1 && h1 <= 11) h1 += 12;
        startMins = h1 * 60 + m1;
        if (h2 === 12 && h1 >= 13) endMins = 23 * 60 + 59;
        else if (h2 >= 1 && h2 <= 11) endMins = (h2 + 12) * 60 + m2;
      } else if (isDay && !isMorning && !hasLeadingZero1) {
        if (h1 >= 1 && h1 <= 6) h1 += 12;
        startMins = h1 * 60 + m1;
        if (h2 >= 1 && h2 <= 6) endMins = (h2 + 12) * 60 + m2;
      } else if (
        targetIsToday &&
        !isMorning &&
        !isNight &&
        !hasLeadingZero1 &&
        h1 >= 1 &&
        h1 <= 11 &&
        (isNow || startMins < nowMins - 60) &&
        (h1 + 12) * 60 + m1 >= nowMins - 90
      ) {
        h1 += 12;
        startMins = h1 * 60 + m1;
        if (h2 === 12 || (h2 === 0 && m2 === 0) || h2 === 24) {
          endMins = 23 * 60 + 59;
        } else if (h2 >= 1 && h2 <= 11 && (h2 + 12) * 60 + m2 > startMins) {
          endMins = (h2 + 12) * 60 + m2;
        } else if (h2 >= 1 && h2 <= 5 && h1 >= 18) {
          endMins = 23 * 60 + 59;
        }
      } else if (h1 >= 18 && h2 === 0 && m2 === 0) {
        endMins = 23 * 60 + 59;
      }

      if (endMins > startMins) {
        startTime = fromMins(startMins);
        endTime = fromMins(Math.min(23 * 60 + 59, endMins));
      }
    }
  }

  if (!startTime && !rangeMatch) {
    const atMatch = low.match(/(?:^|[\s,;(])в\s+(\d{1,2})(?:[:.\s](\d{2}))?(?:\s*ч(?:ас(?:а|ов)?)?)?(?=$|[\s,;.!?)])/i);
    if (atMatch) {
      const rawHh = atMatch[1];
      const hasLeadingZero = /^0\d$/.test(rawHh);
      let hh = Number(rawHh);
      const mm = atMatch[2] ? Number(atMatch[2]) : 0;
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        if (isEvening && !isMorning && !hasLeadingZero && hh >= 1 && hh <= 11) {
          hh += 12;
        } else if (isDay && !isMorning && !hasLeadingZero && hh >= 1 && hh <= 6) {
          hh += 12;
        } else if (
          targetIsToday &&
          !isMorning &&
          !isNight &&
          !hasLeadingZero &&
          hh >= 1 &&
          hh <= 11 &&
          (isNow || hh * 60 + mm < nowMins - 60) &&
          (hh + 12) * 60 + mm >= nowMins - 90
        ) {
          hh += 12;
        }
        const startM = hh * 60 + mm;
        const dur = explicitDurMins !== null ? explicitDurMins : 60;
        const endM = Math.min(23 * 60 + 59, startM + dur);
        if (endM - startM >= 5) {
          startTime = fromMins(startM);
          endTime = fromMins(endM);
        }
      }
    }
  }

  if (!startTime && !rangeMatch && targetIsToday) {
    const relMatch = low.match(
      /(?:^|[\s,;(])через\s+(полтора\s+часа|полчаса|час|(\d+(?:[.,]\d+)?)\s*(ч(?:ас(?:а|ов)?)?|мин(?:ут[уы]?)?))(?=$|[\s,;.!?)])/i
    );
    if (relMatch) {
      let delta = 0;
      const rw = relMatch[1].toLowerCase();
      if (rw.indexOf('полтора') === 0) delta = 90;
      else if (rw.indexOf('полчаса') === 0) delta = 30;
      else if (rw === 'час') delta = 60;
      else if (relMatch[2] && relMatch[3]) {
        const rVal = Number(String(relMatch[2]).replace(',', '.'));
        if (!isNaN(rVal) && rVal > 0) {
          delta = Math.round(String(relMatch[3]).indexOf('ч') === 0 ? rVal * 60 : rVal);
        }
      }
      if (delta > 0 && nowMins + delta <= 23 * 60 + 54) {
        const sM = nowMins + delta;
        const dur = explicitDurMins !== null ? explicitDurMins : 60;
        startTime = fromMins(sM);
        endTime = fromMins(Math.min(23 * 60 + 59, sM + dur));
      }
    } else if (isNow && explicitDurMins !== null && nowMins <= 23 * 60 + 54) {
      startTime = fromMins(nowMins);
      endTime = fromMins(Math.min(23 * 60 + 59, nowMins + explicitDurMins));
    }
  }

  const isDeadline =
    !startTime &&
    (/(?:^|[\s,;(])(дедлайн|сдать|сдача|защита|курсов|подача)/i.test(low) ||
      (/(?:^|[\s,;(])(к|до)\s+\d{1,2}(?=\s|\.)/i.test(low) && Boolean(targetDateIso)));

  let size = 'M';
  if (/(курсов|подача|макет|проект|планшет|серия)/i.test(low)) size = 'L';
  else if (/(реферат|тест|мелк|правк)/i.test(low)) size = 'S';

  let cleanTitle = text
    .replace(/(?:^|\s)#(учёба|учеба|зал|быт|личное)(?=$|\s)/gi, ' ')
    .replace(/(?:^|\s)(сегодня|завтра|послезавтра)\s+(?:(?:утром|днём|днем|вечером|ночью)\s+)?(?:с\s+\d{1,2}(?:[:.\s]\d{2})?\s*(?:до|[-–—])\s*\d{1,2}(?:[:.\s]\d{2})?|в\s+\d{1,2}(?:[:.\s]\d{2})?(?:\s*ч(?:ас(?:а|ов)?)?)?)(?=$|[\s,;.!?)])/gi, ' ')
    .replace(/(?:^|\s)(?:с\s+)?\d{1,2}(?:[:.\s]\d{2})?\s*(?:до|[-–—])\s*\d{1,2}(?:[:.\s]\d{2})?(?=$|[\s,;.!?)])/gi, function (m) {
      return m.toLowerCase().indexOf('с ') !== -1 || m.indexOf(':') !== -1 ? ' ' : m;
    })
    .replace(/(?:^|\s)в\s+\d{1,2}(?:[:.\s]\d{2})?(?:\s*ч(?:ас(?:а|ов)?)?)?(?=$|[\s,;.!?)])/gi, ' ')
    .replace(/(?:^|\s)через\s+(?:полтора\s+часа|полчаса|час|\d+(?:[.,]\d+)?\s*(?:ч(?:ас(?:а|ов)?)?|мин(?:ут[уы]?)?))(?=$|[\s,;.!?)])/gi, ' ')
    .replace(/(?:^|\s)на\s+(?:полтора\s+часа|полчаса|час|\d+(?:[.,]\d+)?\s*(?:ч(?:ас(?:а|ов)?)?|мин(?:ут[уы]?)?))(?=$|[\s,;.!?)])/gi, ' ')
    .replace(/(?:^|\s)(?:утром|днём|днем|вечером|ночью)(?=$|[\s,;.!?)])/gi, ' ')
    .replace(/^\s*(?:сейчас\s+я|я\s+сейчас|сейчас)\s+/i, '')
    .replace(/\s+(?:наверное|наверно|примерно|вроде)(?=$|[.!?,;])/gi, '')
    .replace(/^\s*(дедлайн\s*[:—-]?\s*)/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleanTitle) cleanTitle = text;
  cleanTitle = cleanTitle.charAt(0).toUpperCase() + cleanTitle.slice(1);

  return {
    title: cleanTitle,
    tag: detectTag(text),
    date: targetDateIso,
    startTime: startTime,
    endTime: endTime,
    isDeadline: isDeadline,
    size: size,
  };
}

function getAllBlockedBlocksForDay(state, lessonsList, dayIso, excludeTaskId) {
  const taskGcalIds = {};
  (state.tasks || []).forEach(function (t) {
    if (t.gcalEventId) taskGcalIds[t.gcalEventId] = true;
  });

  const blocks = [];
  const LESSON_BUF = 25;
  const TASK_BUF = 10;

  [lessonsList || [], state.gcalEventsCache || [], state.customEvents || []].forEach(function (arr) {
    arr.forEach(function (ev) {
      if (ev.date !== dayIso) return;
      if (ev.gcalEventId && taskGcalIds[ev.gcalEventId]) return;
      const s = toMins(ev.startTime);
      const e = toMins(ev.endTime);
      if (s !== null && e !== null) {
        if (e === s) return;
        const effEnd = e < s ? 1440 : e;
        blocks.push([Math.max(0, s - LESSON_BUF), effEnd + LESSON_BUF]);
      }
    });
  });

  (state.tasks || []).forEach(function (t) {
    if (t.date !== dayIso || t.done) return;
    if (excludeTaskId && t.id === excludeTaskId) return;
    const s = toMins(t.startTime);
    const e = toMins(t.endTime);
    if (s !== null && e !== null) {
      if (e === s) return;
      const effEnd = e < s ? 1440 : e;
      blocks.push([s, effEnd + TASK_BUF]);
    }
  });

  blocks.sort(function (a, b) {
    return a[0] - b[0];
  });

  const merged = [];
  blocks.forEach(function (iv) {
    if (!merged.length || iv[0] > merged[merged.length - 1][1]) {
      merged.push([iv[0], iv[1]]);
    } else {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], iv[1]);
    }
  });
  return merged;
}

function findFreeSlotCloud(state, lessonsList, dayIso, durationMins, excludeTaskId) {
  const dur = durationMins || 60;
  const now = new Date();
  const todayIso = fmtISO(now);
  let earliest = 8 * 60 + 30;
  if (dayIso === todayIso) {
    const nowParts = fmtHHMM(now).split(':');
    const curM = Number(nowParts[0]) * 60 + Number(nowParts[1]) + 15;
    if (curM > earliest) earliest = Math.ceil(curM / 15) * 15;
  }

  const latestEnd = 22 * 60 + 30;
  const merged = getAllBlockedBlocksForDay(state, lessonsList, dayIso, excludeTaskId);
  let cand = earliest;
  for (let i = 0; i < merged.length; i++) {
    const bStart = merged[i][0];
    const bEnd = merged[i][1];
    if (cand + dur > latestEnd) {
      return null;
    }
    if (cand + dur <= bStart) {
      return { startTime: fromMins(cand), endTime: fromMins(cand + dur) };
    }
    if (cand < bEnd) {
      cand = Math.ceil(bEnd / 15) * 15;
    }
  }
  if (cand + dur <= latestEnd) {
    return { startTime: fromMins(cand), endTime: fromMins(cand + dur) };
  }
  return null;
}

function generateDefaultSubtasksForDeadline(title, size) {
  if (size === 'S') return [];
  const low = title.toLowerCase();
  if (/(курсов|арх|план|разрез|фасад|коттедж|дом)/.test(low)) {
    return [
      { id: uid('dsub'), title: 'Собрать эскиз и проверить пропорции / оси', done: false },
      { id: uid('dsub'), title: 'Вычертить чистовые планы и разрез в AutoCAD / Revit', done: false },
      { id: uid('dsub'), title: 'Оформить подачу / лист в Illustrator', done: false },
    ];
  }
  if (/(макет)/.test(low)) {
    return [
      { id: uid('dsub'), title: 'Подготовить развёртки и закупить картон/ватман', done: false },
      { id: uid('dsub'), title: 'Нарезка деталей по размерам', done: false },
      { id: uid('dsub'), title: 'Склейка макета и фотофиксация', done: false },
    ];
  }
  return [
    { id: uid('dsub'), title: 'Собрать материалы и структуру', done: false },
    { id: uid('dsub'), title: 'Выполнить основную часть работы', done: false },
    { id: uid('dsub'), title: 'Финальная проверка перед сдачей', done: false },
  ];
}

function materializeRoutinesCloud(state, cfg, dateIsos) {
  const routines = Array.isArray(state.routines) ? state.routines : [];
  if (!routines.length) return 0;
  state.tasks = Array.isArray(state.tasks) ? state.tasks : [];
  const existingMap = {};
  state.tasks.forEach(function (t) {
    if (t && t.id) existingMap[t.id] = true;
  });
  const deletedMap = {};
  (state.deletedIds || []).forEach(function (d) {
    if (d) deletedMap[d] = true;
  });

  const nowIso = new Date().toISOString();
  let createdCount = 0;

  routines.forEach(function (r) {
    if (!r || !r.enabled || !Array.isArray(r.daysOfWeek) || !r.daysOfWeek.length) return;
    (dateIsos || []).forEach(function (dateIso) {
      const dow = parseIsoLocalDay(dateIso).getDay();
      if (r.daysOfWeek.indexOf(dow) === -1) return;
      const id = 'tsk-rt-' + r.id + '-' + dateIso;
      if (existingMap[id] || deletedMap[id]) return;
      existingMap[id] = true;
      const icRes = icloudPutEvent(cfg, {
        uid: id,
        title: '▫️ ' + r.title,
        date: dateIso,
        startTime: r.startTime,
        endTime: r.endTime,
        description: 'Рутина (' + (r.tag || 'Учёба') + ') · Штаб дня',
      });
      state.tasks.push({
        id: id,
        title: r.title,
        tag: r.tag || 'Учёба',
        date: dateIso,
        startTime: r.startTime,
        endTime: r.endTime,
        done: false,
        subtasks: [],
        routineId: r.id,
        icloudUid: icRes && icRes.ok ? icRes.icloudUid : id,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      createdCount++;
    });
  });

  return createdCount;
}

/**
 * Утренняя сводка дня (06:00) + доразбор, если что-то всё же лежало во Входящих (или по /plan).
 */
function runCloudTriageInternal(sendTelegramReport, skipInbox) {
  const cfg = getServerConfig(false);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const state = readDriveState();
    const now = new Date();
    const todayIso = fmtISO(now);
    const tomorrowIso = fmtISO(addDaysDate(now, 1));
    const icsInfo = getCombinedIcsLessons(state, false);
    const lessons = icsInfo.lessons;
    state.lessonsCache = lessons;
    state.lessonsUpdatedAt = icsInfo.updatedAt;
    materializeRoutinesCloud(state, cfg, [todayIso, tomorrowIso]);

    const pendingInbox = skipInbox ? [] : (state.inbox || []).slice();
    const startedAt = Date.now();
    let triagedCount = 0;
    if (pendingInbox.length > 0) {
      pendingInbox.forEach(function (item) {
        if (Date.now() - startedAt > 4 * 60 * 1000) return; // запас до лимита Apps Script в 6 минут
        state.inbox = state.inbox.filter(function (x) {
          return x.id !== item.id;
        });
        recordServerDeletedId(state, item.id);
        // processIncomingInstant сам пишет файл: на диске всегда лежат ещё не разобранные записи
        const r = processIncomingInstant(state, cfg, item.text, null, null, 'Авторазбор', '');
        triagedCount += (r.placed || []).length;
      });
    } else {
      state.revision = (state.revision || 1) + 1;
      state.updatedAt = now.toISOString();
      writeDriveState(state);
    }

    if (sendTelegramReport && cfg.telegramBotToken && cfg.telegramChatId) {
      const todayCal = lessons
        .filter(function (l) {
          return l.date === todayIso;
        })
        .concat(
          (state.customEvents || []).filter(function (c) {
            return c.date === todayIso;
          })
        )
        .sort(function (a, b) {
          return String(a.startTime || '99:99').localeCompare(String(b.startTime || '99:99'));
        });

      const todayTasks = (state.tasks || [])
        .filter(function (t) {
          return t.date === todayIso && !t.done;
        })
        .sort(function (a, b) {
          return String(a.startTime || '99:99').localeCompare(String(b.startTime || '99:99'));
        });

      const msgLines = ['☀️ *Штаб дня — план на ' + todayIso + '*'];
      if (triagedCount > 0) {
        msgLines.push('_Доразобрано из Входящих: ' + triagedCount + '_');
      }

      if (todayCal.length) {
        msgLines.push('\n*По календарю:*');
        todayCal.forEach(function (ev) {
          msgLines.push('📅 `' + ev.startTime + '–' + ev.endTime + '` ' + ev.title);
        });
      }

      msgLines.push('\n*Слоты задач на сегодня:*');
      if (!todayTasks.length) {
        msgLines.push('Гибких задач на сегодня нет.');
      } else {
        todayTasks.forEach(function (t) {
          const timePart = t.startTime ? '`' + t.startTime + (t.endTime ? '–' + t.endTime : '') + '` ' : '';
          msgLines.push('▫️ ' + timePart + t.title + ' _(' + (t.tag || 'Учёба') + ')_');
        });
      }

      const activeDls = (state.deadlines || []).filter(function (d) {
        return !d.done;
      });
      if (activeDls.length) {
        msgLines.push('\n📌 *Ближайшая сдача:* `' + activeDls[0].dueDate + '` — ' + activeDls[0].title);
      }

      const inboxCount = (state.inbox || []).length;
      if (inboxCount > 0) {
        msgLines.push('\n📥 *Во Входящих:* ' + inboxCount + ' _(команда /plan разберёт их)_');
      }

      tgSend(cfg.telegramBotToken, cfg.telegramChatId, msgLines.join('\n'), null);
    }

    return { triagedCount: triagedCount };
  } finally {
    lock.releaseLock();
  }
}

function runDailyBackupAndArchive() {
  try {
    if (typeof DriveApp === 'undefined' || !STATE_FILE_ID || STATE_FILE_ID.indexOf('PASTE_') === 0) return;
    const stateFile = DriveApp.getFileById(STATE_FILE_ID);
    if (!stateFile || typeof stateFile.getParents !== 'function') return;
    const parents = stateFile.getParents();
    if (!parents || !parents.hasNext()) return;
    const folder = parents.next();
    const state = readDriveState();
    const todayIso = fmtISO(new Date());
    const backupName = 'hq-state-backup-' + todayIso + '.json';
    const existing = folder.getFilesByName(backupName);
    const payload = JSON.stringify(state, null, 2);
    if (existing.hasNext()) {
      existing.next().setContent(payload);
    } else {
      folder.createFile(backupName, payload, MimeType.PLAIN_TEXT);
    }

    // Keep last 14 daily backups
    const allBackups = [];
    const it = folder.getFiles();
    while (it.hasNext()) {
      const f = it.next();
      const nm = f.getName();
      if (/^hq-state-backup-\d{4}-\d{2}-\d{2}\.json$/.test(nm)) {
        allBackups.push({ name: nm, file: f });
      }
    }
    allBackups.sort(function (a, b) {
      return b.name.localeCompare(a.name);
    });
    allBackups.slice(14).forEach(function (b) {
      try {
        b.file.setTrashed(true);
      } catch (_) {}
    });

    // Monthly 90-day archive of completed tasks & deadlines (8.6)
    const now = new Date();
    if (now.getDate() === 1 || (state.tasks || []).length > 250) {
      const cutoffIso = fmtISO(addDaysDate(now, -90));
      const lock = LockService.getScriptLock();
      if (lock.tryLock(10000)) {
        try {
          const live = readDriveState();
          const oldTasks = (live.tasks || []).filter(function (t) { return t.done && t.date < cutoffIso; });
          const oldDeadlines = (live.deadlines || []).filter(function (d) { return d.done && d.dueDate < cutoffIso; });
          if (oldTasks.length || oldDeadlines.length) {
            const archName = 'hq-archive-' + now.getFullYear() + '.json';
            let arch = { tasks: [], deadlines: [] };
            const archFiles = folder.getFilesByName(archName);
            if (archFiles.hasNext()) {
              try {
                arch = JSON.parse(archFiles.next().getBlob().getDataAsString('UTF-8'));
              } catch (_) {}
            }
            arch.tasks = (arch.tasks || []).concat(oldTasks);
            arch.deadlines = (arch.deadlines || []).concat(oldDeadlines);
            const archPayload = JSON.stringify(arch, null, 2);
            const archFiles2 = folder.getFilesByName(archName);
            if (archFiles2.hasNext()) archFiles2.next().setContent(archPayload);
            else folder.createFile(archName, archPayload, MimeType.PLAIN_TEXT);

            live.tasks = (live.tasks || []).filter(function (t) { return !(t.done && t.date < cutoffIso); });
            live.deadlines = (live.deadlines || []).filter(function (d) { return !(d.done && d.dueDate < cutoffIso); });
            live.revision = (live.revision || 1) + 1;
            live.updatedAt = now.toISOString();
            writeDriveState(live);
          }
        } finally {
          lock.releaseLock();
        }
      }
    }
  } catch (e) {
    Logger.log('runDailyBackupAndArchive error: ' + e);
  }
}

function pruneOldReminderKeys(todayIso) {
  try {
    const props = PropertiesService.getScriptProperties();
    const all = props.getProperties();
    const cutoffMs = Date.now() - 86400000;
    Object.keys(all).forEach(function (k) {
      const m = k.match(/^rem60_(\d{4}-\d{2}-\d{2})_/);
      if (m && m[1] < todayIso) {
        props.deleteProperty(k);
        return;
      }
      if (k.indexOf('snz_') === 0) {
        try {
          const parsed = JSON.parse(all[k] || '{}');
          if (!parsed.dueMs || parsed.dueMs < cutoffMs) {
            props.deleteProperty(k);
          }
        } catch (_) {
          props.deleteProperty(k);
        }
      }
    });
  } catch (e) {
    Logger.log('pruneOldReminderKeys error: ' + e);
  }
}

function morningCloudTriageTrigger() {
  runCloudTriageInternal(true, true); // идеи из «Входящих» разбираются только по команде /plan
  runDailyBackupAndArchive();
  pruneOldReminderKeys(fmtISO(new Date()));
}

/**
 * Вечерний перенос в 22:00: переносит ТОЛЬКО невыполненные гибкие задачи (события календаря не трогает!)
 * и обновляет их время в iCloud Календаре.
 */
function eveningCloudWrapTrigger() {
  const cfg = getServerConfig(false);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const state = readDriveState();
    const now = new Date();
    const todayIso = fmtISO(now);
    const tomorrowIso = fmtISO(addDaysDate(now, 1));
    const lessons = getCombinedIcsLessons(state, false).lessons;

    const moved = [];
    const doneTodayCount = (state.tasks || []).filter(function (t) {
      return t.date === todayIso && t.done;
    }).length;

    const nowMins = toMins(fmtHHMM(now));
    const calOps = [];
    const unscheduled = [];
    (state.tasks || []).forEach(function (t) {
      const endM = toMins(t.endTime || t.startTime);
      const stillAhead = t.date === todayIso && endM !== null && endM > nowMins;
      if (t.date <= todayIso && !t.done && !stillAhead) {
        const hadSlot = Boolean(t.startTime && t.endTime);
        const dur =
          t.startTime && t.endTime
            ? Math.max(30, (toMins(t.endTime) || 60) - (toMins(t.startTime) || 0))
            : 60;
        // P1 #4: Exclude moving task ID and find slot BEFORE mutating date/time
        const slot = findFreeSlotCloud(state, lessons, tomorrowIso, dur, t.id);
        const wrapIso = now.toISOString();
        t.updatedAt = wrapIso;
        stampFieldUpdatedAt(t, ['date', 'startTime', 'endTime'], wrapIso);
        if (slot) {
          t.date = tomorrowIso;
          t.startTime = slot.startTime;
          t.endTime = slot.endTime;
          t.icloudUid = t.icloudUid || t.id;
          calOps.push({
            op: 'put',
            opId: uid('calop'),
            uid: t.icloudUid,
            title: '▫️ ' + t.title,
            date: t.date,
            startTime: t.startTime,
            endTime: t.endTime,
            description: 'Слот задачи (' + (t.tag || 'Учёба') + ') · Штаб дня',
          });
          moved.push(t);
        } else {
          // Day is completely full: do NOT overlap! Leave unscheduled for review and remove old calendar slot.
          t.date = tomorrowIso;
          delete t.startTime;
          delete t.endTime;
          if (hadSlot) {
            calOps.push({ op: 'delete', opId: uid('calop'), uid: t.icloudUid || t.id });
          }
          unscheduled.push(t);
          moved.push(t);
        }
      }
    });
    if (calOps.length > 0) {
      state.icloudPending = mergeIcloudPending(state.icloudPending || [], calOps);
    }

    state.revision = (state.revision || 1) + 1;
    state.updatedAt = now.toISOString();
    state.agentLogs = [
      {
        id: uid('alog'),
        timestamp: now.toISOString(),
        summary: 'Вечерний итог (' + todayIso + '): перенесено на завтра — ' + moved.length,
        details: moved.length
          ? moved
              .map(function (m) {
                return (m.startTime || '--') + ' «' + m.title + '»';
              })
              .join('; ')
          : 'Все слоты дня закрыты без хвостов.',
      },
    ].concat((state.agentLogs || []).slice(0, 24));

    writeDriveState(state);

    if (cfg.telegramBotToken && cfg.telegramChatId) {
      const doneHabs = ((state.habitLogs && state.habitLogs[todayIso]) || []).length;
      const visHabs = (state.habits || []).filter(function (h) {
        return !h.hidden;
      }).length;
      const tomorrowCount = (state.tasks || []).filter(function (t) {
        return t.date === tomorrowIso && !t.done;
      }).length;

      const lines = [
        '🌙 *Вечерний итог (' + todayIso + ')*',
        '• Выполнено слотов сегодня: *' + doneTodayCount + '*',
        '• Привычки за день: *' + doneHabs + '/' + visHabs + '*',
        moved.length
          ? '• Перенесено гибких задач на завтра (' + tomorrowIso + '): *' + moved.length + '*'
          : '• Хвостов на сегодня не осталось ✨',
        unscheduled.length
          ? '• Без свободного слота (к разбору): *' + unscheduled.length + '*'
          : '',
        '• Всего слотов в плане на завтра: *' + tomorrowCount + '*',
      ].filter(Boolean);
      try {
        tgSend(cfg.telegramBotToken, cfg.telegramChatId, lines.join('\n'), null);
      } catch (_) {
        // ignore Telegram failure
      }
    }
  } finally {
    lock.releaseLock();
  }
  try {
    flushIcloudPendingStandalone(cfg);
  } catch (_) {
    // non-fatal
  }
}

// ============================================================================
// TELEGRAM API, ГОЛОСОВЫЕ И МГНОВЕННЫЙ ОБРАБОТЧИК С КНОПКАМИ УПРАВЛЕНИЯ
// ============================================================================

function tgApi(token, method, payload) {
  if (!token) return null;
  const url = 'https://api.telegram.org/bot' + token + '/' + method;
  const resp = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  return JSON.parse(resp.getContentText('UTF-8'));
}

function tgSend(token, chatId, text, replyMarkup) {
  const payload = {
    chat_id: chatId,
    text: text,
    parse_mode: 'Markdown',
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  const res = tgApi(token, 'sendMessage', payload);
  if (res && res.ok) return res;
  // Непарные _ * ` [ в тексте пользователя ломают Markdown: повторяем обычным текстом
  delete payload.parse_mode;
  payload.text = String(text).replace(/[*_`]/g, function (ch, i, str) {
    return /[A-Za-zА-Яа-яЁё0-9]/.test(str[i - 1] || '') && /[A-Za-zА-Яа-яЁё0-9]/.test(str[i + 1] || '') ? ch : '';
  });
  return tgApi(token, 'sendMessage', payload);
}

function downloadTelegramFileBase64(token, fileId) {
  const info = tgApi(token, 'getFile', { file_id: fileId });
  if (!info || !info.ok || !info.result || !info.result.file_path) return null;
  const fileUrl = 'https://api.telegram.org/file/bot' + token + '/' + info.result.file_path;
  const resp = UrlFetchApp.fetch(fileUrl, { muteHttpExceptions: true });
  if (resp.getResponseCode() !== 200) return null;
  return Utilities.base64Encode(resp.getBlob().getBytes());
}

function buildHabitsKeyboard(state, todayIso) {
  const doneIds = (state.habitLogs && state.habitLogs[todayIso]) || [];
  const habits = (state.habits || []).filter(function (h) {
    return !h.hidden;
  });

  const now = new Date();
  const last7 = [];
  for (let i = 0; i < 7; i++) {
    last7.push(fmtISO(new Date(now.getTime() - i * 86400000)));
  }

  const inline_keyboard = habits.map(function (h) {
    const isDone = doneIds.indexOf(h.id) !== -1;
    let c7 = 0;
    last7.forEach(function (d) {
      const arr = (state.habitLogs && state.habitLogs[d]) || [];
      if (arr.indexOf(h.id) !== -1) c7++;
    });
    const suffix =
      h.frequency === 'weekly' ? ' (' + c7 + '/' + h.targetPerWeek + ')' : ' (' + c7 + '/7)';
    return [
      {
        text: (isDone ? '✅ ' : '⬜ ') + h.title + suffix,
        callback_data: 'hab:' + todayIso + ':' + h.id,
      },
    ];
  });
  return { inline_keyboard: inline_keyboard };
}

function buildReminderKeyboard(kind, itemId) {
  if (!kind || !itemId) return null;
  if (kind === 'tk') {
    return {
      inline_keyboard: [
        [
          { text: '✅ Готово', callback_data: 'done:tk:' + itemId },
          { text: '⏰ +15 мин', callback_data: 'snz:tk:' + itemId },
        ],
        [{ text: '📅 На завтра', callback_data: 'mvt:tk:' + itemId }],
      ],
    };
  }
  if (kind === 'ev') {
    return {
      inline_keyboard: [
        [
          { text: '⏰ +15 мин', callback_data: 'snz:ev:' + itemId },
          { text: '📅 На завтра', callback_data: 'mvt:ev:' + itemId },
        ],
      ],
    };
  }
  return {
    inline_keyboard: [[{ text: '⏰ +15 мин', callback_data: 'snz:ls:' + itemId }]],
  };
}

function getOrCreateSubfolder(parentFolder, name) {
  const it = parentFolder.getFoldersByName(name);
  if (it && it.hasNext()) return it.next();
  return parentFolder.createFolder(name);
}

function savePortfolioPhotoToDrive(token, fileId, caption, state) {
  const info = tgApi(token, 'getFile', { file_id: fileId });
  if (!info || !info.ok || !info.result || !info.result.file_path) {
    return { ok: false, error: 'Не удалось получить файл из Telegram' };
  }
  const fileUrl = 'https://api.telegram.org/file/bot' + token + '/' + info.result.file_path;
  const resp = UrlFetchApp.fetch(fileUrl, { muteHttpExceptions: true });
  if (resp.getResponseCode() !== 200) {
    return { ok: false, error: 'Ошибка загрузки фото: HTTP ' + resp.getResponseCode() };
  }

  const stateFile = DriveApp.getFileById(STATE_FILE_ID);
  const parents = stateFile.getParents();
  if (!parents || !parents.hasNext()) {
    return { ok: false, error: 'Не найдена папка Штаба дня на Google Диске' };
  }
  const rootFolder = parents.next();
  const portfolioRoot = getOrCreateSubfolder(rootFolder, 'Портфолио');

  const cleanedCaption = String(caption || '')
    .replace(/(?:^|\s)#?портфолио(?=$|[\s:.,—-])/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let projectName = 'Общее';
  let noteSlug = '';
  if (cleanedCaption) {
    const split = cleanedCaption.split(/\s*[—–-]\s*|\n/);
    const cand = String(split[0] || '').trim().replace(/[\\/:*?"<>|]/g, '').slice(0, 48);
    if (cand) projectName = cand;
    if (split.length > 1) {
      noteSlug = String(split.slice(1).join(' ')).trim().replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
    }
  }

  const projFolder = getOrCreateSubfolder(portfolioRoot, projectName);
  const now = new Date();
  const stamp = fmtISO(now) + '_' + fmtHHMM(now).replace(':', '');
  const fileName = stamp + (noteSlug ? '_' + noteSlug.replace(/\s+/g, '_') : '') + '.jpg';
  const blob = resp.getBlob().setName(fileName);
  const created = projFolder.createFile(blob);

  if (state) {
    state.agentLogs = [
      {
        id: uid('alog'),
        timestamp: now.toISOString(),
        summary: 'Портфолио (' + projectName + '): ' + fileName,
        details: cleanedCaption || 'Сохранено фото из Telegram',
      },
    ].concat((state.agentLogs || []).slice(0, 24));
    state.revision = (state.revision || 1) + 1;
    state.updatedAt = now.toISOString();
    writeDriveState(state);
  }

  return {
    ok: true,
    folderName: projectName,
    fileName: fileName,
    fileUrl: typeof created.getUrl === 'function' ? created.getUrl() : '',
  };
}

function buildItemQuickActionsKeyboard(placedItem) {
  if (!placedItem || !placedItem.id) return null;
  const k = placedItem.kind === 'event' ? 'ev' : placedItem.kind === 'task' ? 'tk' : placedItem.kind === 'deadline' ? 'dl' : '';
  if (!k) return null;
  const row = [];
  if (k === 'ev' || k === 'tk') {
    row.push({ text: '📅 На завтра', callback_data: 'mvt:' + k + ':' + placedItem.id });
    row.push({ text: '↩️ Во входящие', callback_data: 'inb:' + k + ':' + placedItem.id });
  }
  row.push({ text: '🗑 Удалить', callback_data: 'del:' + k + ':' + placedItem.id });
  return { inline_keyboard: [row] };
}

function notifyTelegramFailure(upd, cfg) {
  try {
    const m = upd.message || (upd.callback_query && upd.callback_query.message);
    if (!m || !cfg.telegramChatId || String(m.chat.id) !== String(cfg.telegramChatId)) return;
    const what = upd.message && upd.message.text ? '\n«' + String(upd.message.text).slice(0, 300) + '»' : '';
    tgSend(cfg.telegramBotToken, cfg.telegramChatId, '⚠️ Не успел обработать, отправь ещё раз.' + what, null);
  } catch (e) {
    Logger.log('notifyTelegramFailure: ' + e);
  }
}

function isTelegramUpdateProcessed(state, updateId) {
  if (updateId === undefined || updateId === null) return false;
  const list = Array.isArray(state && state.processedTelegramUpdateIds)
    ? state.processedTelegramUpdateIds
    : [];
  return list.indexOf(Number(updateId)) !== -1 || list.indexOf(String(updateId)) !== -1;
}

function recordTelegramUpdateProcessed(state, updateId) {
  if (updateId === undefined || updateId === null || !state) return;
  const list = Array.isArray(state.processedTelegramUpdateIds)
    ? state.processedTelegramUpdateIds.slice()
    : [];
  const numId = Number(updateId);
  const key = isNaN(numId) ? String(updateId) : numId;
  if (list.indexOf(key) === -1) list.push(key);
  state.processedTelegramUpdateIds = list.slice(-200);
}

function handleTelegramUpdate(upd, cfg) {
  const token = cfg.telegramBotToken;
  const allowedChat = cfg.telegramChatId ? String(cfg.telegramChatId) : '';

  if (upd.callback_query) {
    const cb = upd.callback_query;
    const chatId = String(cb.message.chat.id);
    if (allowedChat && chatId !== allowedChat) return;

    const data = String(cb.data || '');
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    let locked = true;
    let postLockTgCalls = [];
    let needsCaldavDrain = false;
    try {
      const state = readDriveState();
      if (isTelegramUpdateProcessed(state, upd.update_id)) {
        postLockTgCalls.push({ method: 'answerCallbackQuery', payload: { callback_query_id: cb.id, text: 'Уже обработано' } });
      } else {
        const todayIso = fmtISO(new Date());

        if (data.indexOf('hab:') === 0 || data.indexOf('habc:') === 0) {
          const isConfirmedOld = data.indexOf('habc:') === 0;
          const rest = isConfirmedOld ? data.slice(5) : data.slice(4);
          const dateMatch = rest.match(/^(\d{4}-\d{2}-\d{2}):(.+)$/);

          // B3: Legacy hab:<id> button without date must NOT silently mutate today's log
          if (!isConfirmedOld && !dateMatch) {
            const kb = buildHabitsKeyboard(state, todayIso);
            postLockTgCalls.push(
              { method: 'editMessageReplyMarkup', payload: { chat_id: chatId, message_id: cb.message.message_id, reply_markup: kb } },
              {
                method: 'answerCallbackQuery',
                payload: {
                  callback_query_id: cb.id,
                  text: 'Кнопка устарела — обновил список привычек на ' + todayIso + ', нажми ещё раз',
                  show_alert: true,
                },
              }
            );
          } else {
            const targetDate = dateMatch ? dateMatch[1] : todayIso;
            const habitId = dateMatch ? dateMatch[2] : rest;

            // P2 #12: Stale button pressed after midnight must NOT silently mutate today's log
            if (!isConfirmedOld && dateMatch && targetDate !== todayIso) {
              const kbStale = {
                inline_keyboard: [
                  [
                    {
                      text: '✅ Отметить за ' + targetDate,
                      callback_data: 'habc:' + targetDate + ':' + habitId,
                    },
                  ],
                ].concat(buildHabitsKeyboard(state, todayIso).inline_keyboard),
              };
              postLockTgCalls.push(
                { method: 'editMessageReplyMarkup', payload: { chat_id: chatId, message_id: cb.message.message_id, reply_markup: kbStale } },
                {
                  method: 'answerCallbackQuery',
                  payload: {
                    callback_query_id: cb.id,
                    text: 'Кнопка за ' + targetDate + ' устарела. Подтвердите дату или отметьте за ' + todayIso,
                    show_alert: true,
                  },
                }
              );
            } else {
              state.habitLogs = state.habitLogs || {};
              const cur = Array.isArray(state.habitLogs[targetDate]) ? state.habitLogs[targetDate].slice() : [];
              const idx = cur.indexOf(habitId);
              if (idx === -1) cur.push(habitId);
              else cur.splice(idx, 1);
              state.habitLogs[targetDate] = cur;
              state.habitLogsUpdatedAt = state.habitLogsUpdatedAt || {};
              const habIso = new Date().toISOString();
              state.habitLogsUpdatedAt[targetDate] = habIso;
              state.habitLogsUpdatedAt[targetDate + '|' + habitId] = habIso;
              state.revision = (state.revision || 1) + 1;
              state.updatedAt = habIso;
              recordTelegramUpdateProcessed(state, upd.update_id);
              writeDriveState(state);

              const kbUpdated = buildHabitsKeyboard(state, targetDate);
              postLockTgCalls.push(
                { method: 'editMessageReplyMarkup', payload: { chat_id: chatId, message_id: cb.message.message_id, reply_markup: kbUpdated } },
                { method: 'answerCallbackQuery', payload: { callback_query_id: cb.id, text: 'Сохранено за ' + targetDate } }
              );
            }
          }
        } else {
          // Быстрые кнопки под добавленной записью и напоминаниями: done / snz / del / inb / mvt
          const parts = data.split(':');
          if (parts.length === 3 && parts[0] === 'done' && parts[1] === 'tk') {
            const itemId = parts[2];
            const nowIso = new Date().toISOString();
            let doneTitle = '';
            (state.tasks || []).forEach(function (t) {
              if (t.id === itemId) {
                t.done = true;
                t.doneAt = nowIso;
                t.updatedAt = nowIso;
                stampFieldUpdatedAt(t, ['done', 'doneAt'], nowIso);
                doneTitle = t.title;
                if (t.icloudUid && t.startTime && t.endTime) {
                  enqueueCaldavOp(state, {
                    op: 'put',
                    opId: uid('calop'),
                    uid: t.icloudUid,
                    title: '▫️ ' + t.title,
                    date: t.date,
                    startTime: t.startTime,
                    endTime: t.endTime,
                    description: 'Слот задачи (' + (t.tag || 'Учёба') + ') · Штаб дня',
                    skipAlarms: true,
                  });
                  needsCaldavDrain = true;
                }
              }
            });
            state.revision = (state.revision || 1) + 1;
            state.updatedAt = nowIso;
            recordTelegramUpdateProcessed(state, upd.update_id);
            writeDriveState(state);
            postLockTgCalls.push(
              { method: 'editMessageText', payload: { chat_id: chatId, message_id: cb.message.message_id, text: '✅ Выполнено: «' + (doneTitle || 'задача') + '»' } },
              { method: 'answerCallbackQuery', payload: { callback_query_id: cb.id, text: 'Отмечено выполненным' } }
            );
          } else if (parts.length === 3 && parts[0] === 'snz') {
            const kind = parts[1];
            const itemId = parts[2];
            let title = 'Напоминание';
            let startTime = '';
            let endTime = '';
            let label = 'Штаб дня';
            if (kind === 'tk') {
              (state.tasks || []).forEach(function (t) {
                if (t.id === itemId) {
                  title = t.title;
                  startTime = t.startTime || '';
                  endTime = t.endTime || '';
                  label = 'Слот · ' + (t.tag || 'Учёба');
                }
              });
            } else if (kind === 'ev') {
              (state.customEvents || []).forEach(function (e) {
                if (e.id === itemId) {
                  title = e.title;
                  startTime = e.startTime || '';
                  endTime = e.endTime || '';
                  label = 'Календарь';
                }
              });
            } else {
              (state.lessonsCache || []).forEach(function (l) {
                if (l.id === itemId) {
                  title = l.title;
                  startTime = l.startTime || '';
                  endTime = l.endTime || '';
                  label = 'Пара · iCloud';
                }
              });
            }
            const dueMs = Date.now() + 15 * 60000;
            const props = PropertiesService.getScriptProperties();
            props.setProperty(
              'snz_' + dueMs + '_' + kind + '_' + itemId,
              JSON.stringify({
                dueMs: dueMs,
                kind: kind,
                id: itemId,
                title: title,
                startTime: startTime,
                endTime: endTime,
                label: label,
              })
            );
            if (upd.update_id !== undefined && upd.update_id !== null) {
              recordTelegramUpdateProcessed(state, upd.update_id);
              writeDriveState(state);
            }
            postLockTgCalls.push(
              { method: 'editMessageText', payload: { chat_id: chatId, message_id: cb.message.message_id, text: '⏰ Напомню ещё раз через 15 минут: «' + title + '»' } },
              { method: 'answerCallbackQuery', payload: { callback_query_id: cb.id, text: 'Отложено на 15 мин' } }
            );
          } else if (parts.length === 3 && (parts[0] === 'del' || parts[0] === 'inb' || parts[0] === 'mvt')) {
            const act = parts[0];
            const kind = parts[1];
            const itemId = parts[2];

            if (act === 'del' || act === 'inb') {
              let titleRemoved = '';
              let tagRemoved = 'Учёба';
              let icUid = null;

              if (kind === 'ev') {
                state.customEvents = (state.customEvents || []).filter(function (e) {
                  if (e.id === itemId) {
                    titleRemoved = e.title;
                    icUid = e.icloudUid || e.id;
                    return false;
                  }
                  return true;
                });
              } else if (kind === 'tk') {
                state.tasks = (state.tasks || []).filter(function (t) {
                  if (t.id === itemId) {
                    titleRemoved = t.title;
                    tagRemoved = t.tag || 'Учёба';
                    icUid = t.icloudUid || t.id;
                    return false;
                  }
                  return true;
                });
              } else if (kind === 'dl') {
                state.deadlines = (state.deadlines || []).filter(function (d) {
                  if (d.id === itemId) {
                    titleRemoved = d.title;
                    return false;
                  }
                  return true;
                });
              }

              if (icUid) {
                enqueueCaldavOp(state, { op: 'delete', opId: uid('calop'), uid: icUid });
                needsCaldavDrain = true;
              }
              const nextRevDel = (state.revision || 1) + 1;
              recordServerDeletedId(state, itemId, nextRevDel);

              if (act === 'inb' && titleRemoved) {
                state.inbox = [
                  { id: uid('inb'), text: titleRemoved, tag: tagRemoved, createdAt: new Date().toISOString(), source: 'shortcut' },
                ].concat(state.inbox || []);
              }

              state.revision = nextRevDel;
              state.updatedAt = new Date().toISOString();
              recordTelegramUpdateProcessed(state, upd.update_id);
              writeDriveState(state);

              postLockTgCalls.push(
                {
                  method: 'editMessageText',
                  payload: {
                    chat_id: chatId,
                    message_id: cb.message.message_id,
                    text:
                      act === 'del'
                        ? '🗑 Удалено из Штаба дня и iCloud: «' + (titleRemoved || 'запись') + '»'
                        : '↩️ Перенесено во Входящие (и убрано из iCloud): «' + (titleRemoved || 'запись') + '»',
                  },
                },
                { method: 'answerCallbackQuery', payload: { callback_query_id: cb.id, text: 'Готово' } }
              );
            } else if (act === 'mvt') {
              const tomorrowIso = fmtISO(addDaysDate(new Date(), 1));
              const lessons = isLessonsCacheWarm(state)
                ? (Array.isArray(state.lessonsCache) ? state.lessonsCache : [])
                : getCombinedIcsLessons(state, false).lessons;
              const mvtIso = new Date().toISOString();
              let movedLabel = '';
              if (kind === 'ev') {
                (state.customEvents || []).forEach(function (e) {
                  if (e.id === itemId) {
                    e.date = tomorrowIso;
                    e.updatedAt = mvtIso;
                    stampFieldUpdatedAt(e, ['date'], mvtIso);
                    if (e.icloudUid) {
                      enqueueCaldavOp(state, {
                        op: 'put',
                        opId: uid('calop'),
                        uid: e.icloudUid,
                        title: e.title,
                        date: e.date,
                        startTime: e.startTime,
                        endTime: e.endTime,
                        location: e.location || '',
                        description: 'Событие · Штаб дня',
                      });
                      needsCaldavDrain = true;
                    }
                    movedLabel = e.title + ' → ' + e.date + ' ' + e.startTime + '–' + e.endTime;
                  }
                });
              } else if (kind === 'tk') {
                (state.tasks || []).forEach(function (t) {
                  if (t.id === itemId) {
                    const hadSlot = Boolean(t.startTime && t.endTime);
                    const dur = Math.max(30, (toMins(t.endTime) || 60) - (toMins(t.startTime) || 0));
                    const slot = findFreeSlotCloud(state, lessons, tomorrowIso, dur, t.id);
                    t.date = tomorrowIso;
                    t.updatedAt = mvtIso;
                    stampFieldUpdatedAt(t, ['date', 'startTime', 'endTime'], mvtIso);
                    if (slot) {
                      t.startTime = slot.startTime;
                      t.endTime = slot.endTime;
                      if (t.icloudUid) {
                        enqueueCaldavOp(state, {
                          op: 'put',
                          opId: uid('calop'),
                          uid: t.icloudUid,
                          title: '▫️ ' + t.title,
                          date: t.date,
                          startTime: t.startTime,
                          endTime: t.endTime,
                          description: 'Слот задачи · Штаб дня',
                        });
                        needsCaldavDrain = true;
                      }
                      movedLabel = t.title + ' → ' + t.date + ' ' + t.startTime + '–' + t.endTime;
                    } else {
                      delete t.startTime;
                      delete t.endTime;
                      if (hadSlot || t.icloudUid) {
                        enqueueCaldavOp(state, { op: 'delete', opId: uid('calop'), uid: t.icloudUid || t.id });
                        needsCaldavDrain = true;
                      }
                      movedLabel = t.title + ' → ' + t.date + ' (без слота)';
                    }
                  }
                });
              }
              state.revision = (state.revision || 1) + 1;
              state.updatedAt = mvtIso;
              recordTelegramUpdateProcessed(state, upd.update_id);
              writeDriveState(state);
              postLockTgCalls.push(
                {
                  method: 'editMessageText',
                  payload: {
                    chat_id: chatId,
                    message_id: cb.message.message_id,
                    text: '📅 Перенесено на завтра (и обновлено в iCloud):\n' + movedLabel,
                  },
                },
                { method: 'answerCallbackQuery', payload: { callback_query_id: cb.id, text: 'Перенесено на завтра' } }
              );
            }
          }
        }
      }
    } finally {
      if (locked) {
        lock.releaseLock();
        locked = false;
      }
    }
    if (needsCaldavDrain) {
      drainIcloudPendingWithLease(cfg, { respectBackoff: true, maxPasses: 1 });
    }
    postLockTgCalls.forEach(function (call) {
      tgApi(token, call.method, call.payload);
    });
    return;
  }

  const msg = upd.message;
  if (!msg) return;
  const chatId = String(msg.chat.id);
  const text = msg.text ? String(msg.text).trim() : '';

  if (text === '/id') {
    tgSend(token, chatId, 'Ваш `chat_id`: `' + chatId + '`', null);
    return;
  }

  if (allowedChat && chatId !== allowedChat) return;

  const todayIso = fmtISO(new Date());

  if (text === '/plan' || text === '/triage') {
    runCloudTriageInternal(true);
    return;
  }

  if (text === '/start' || text === '/today') {
    const state = readDriveState();
    const cal = getCombinedIcsLessons(state, false)
      .lessons.filter(function (l) {
        return l.date === todayIso;
      })
      .concat(
        (state.customEvents || []).filter(function (c) {
          return c.date === todayIso;
        })
      )
      .sort(function (a, b) {
        return String(a.startTime || '99:99').localeCompare(String(b.startTime || '99:99'));
      });
    const tasks = (state.tasks || [])
      .filter(function (t) {
        return t.date === todayIso;
      })
      .sort(function (a, b) {
        return String(a.startTime || '99:99').localeCompare(String(b.startTime || '99:99'));
      });
    const lines = ['📋 *Штаб дня — ' + todayIso + '*'];
    if (cal.length) {
      lines.push('\n*По календарю:*');
      cal.forEach(function (l) {
        lines.push('📅 `' + l.startTime + '–' + l.endTime + '` ' + l.title);
      });
    }
    lines.push('\n*Слоты задач:*');
    if (!tasks.length) {
      lines.push('На сегодня гибких слотов нет.');
    } else {
      tasks.forEach(function (t) {
        lines.push(
          (t.done ? '✅ ' : '⬜ ') +
            (t.startTime ? '`' + t.startTime + (t.endTime ? '–' + t.endTime : '') + '` ' : '') +
            t.title
        );
      });
    }
    lines.push('\n_Пиши текстом или отправляй голосовое — я сразу разложу и добавлю в iCloud Календарь._');
    tgSend(token, chatId, lines.join('\n'), null);
    return;
  }

  if (text === '/habits') {
    const state = readDriveState();
    tgSend(
      token,
      chatId,
      '🎯 *Привычки на сегодня (' + todayIso + ')*\nНажми кнопку, чтобы отметить:',
      buildHabitsKeyboard(state, todayIso)
    );
    return;
  }

  if (text === '/memory') {
    const state = readDriveState();
    const mem = Array.isArray(state.memory) ? state.memory : [];
    if (!mem.length) {
      tgSend(
        token,
        chatId,
        '🧠 *Память пока пуста (0/' +
          MAX_MEMORY_FACTS +
          ')*\nПросто скажи голосом или напиши: _«Запомни: рубежка — это каждые 8 недель»_, или общайся как обычно — я сам буду запоминать важные детали.',
        null
      );
      return;
    }
    const catLabels = {
      people: '👤 Люди',
      slang: '🗣 Сленг и термины',
      study: '🎓 Учёба и профиль',
      places: '📍 Места',
      habits: '⚡ Привычки и длительности',
      preferences: '⚙️ Предпочтения',
    };
    const grouped = {};
    mem.forEach(function (m) {
      const c = m.category || 'preferences';
      if (!grouped[c]) grouped[c] = [];
      grouped[c].push(m);
    });
    const mLines = ['🧠 *Моя память о тебе (' + mem.length + '/' + MAX_MEMORY_FACTS + '):*'];
    Object.keys(catLabels).forEach(function (ck) {
      if (grouped[ck] && grouped[ck].length) {
        mLines.push('\n*' + catLabels[ck] + ':*');
        grouped[ck].forEach(function (m) {
          mLines.push('• *' + m.key + '* — ' + m.fact);
        });
      }
    });
    mLines.push('\n_Чтобы добавить: «Запомни: ...» · Чтобы убрать: «Забудь про ...»_');
    tgSend(token, chatId, mLines.join('\n').slice(0, 3900), null);
    return;
  }

  if (text === '/inbox') {
    const state = readDriveState();
    const inb = state.inbox || [];
    if (!inb.length) {
      tgSend(token, chatId, 'Входящие чисты ✨\n_(Чтобы сохранить идею без слота, начни сообщение с `? `)_', null);
      return;
    }
    const lines = ['📥 *Входящие (' + inb.length + '):*'];
    inb.slice(0, 15).forEach(function (i) {
      lines.push('• ' + i.text);
    });
    tgSend(token, chatId, lines.join('\n'), null);
    return;
  }

  // --- ФОТО (ПОРТФОЛИО НА GOOGLE ДИСК ИЛИ GEMINI VISION), ГОЛОСОВОЕ ИЛИ ТЕКСТ ---
  let audioB64 = null;
  let audioMime = null;
  let inputText = text;
  let isPhotoInput = false;

  if (msg.photo && msg.photo.length > 0) {
    const bestPhoto = msg.photo[msg.photo.length - 1];
    const caption = String(msg.caption || '').trim();
    const isPortfolio = /(?:^|\s)#?портфолио(?=$|[\s:.,—-])/i.test(caption);
    if (isPortfolio) {
      tgApi(token, 'sendChatAction', { chat_id: chatId, action: 'upload_photo' });
      const lockPort = LockService.getScriptLock();
      lockPort.waitLock(15000);
      try {
        const stPort = readDriveState();
        const saved = savePortfolioPhotoToDrive(token, bestPhoto.file_id, caption, stPort);
        if (saved.ok) {
          tgSend(
            token,
            chatId,
            '🎨 *Сохранено в портфолио* (Google Диск)\n📁 Папка: *Портфолио / ' +
              saved.folderName +
              '*\n📄 Файл: `' +
              saved.fileName +
              '`' +
              (saved.fileUrl ? '\n🔗 ' + saved.fileUrl : ''),
            null
          );
        } else {
          tgSend(token, chatId, '⚠️ Не удалось сохранить в портфолио: ' + (saved.error || 'ошибка'), null);
        }
      } finally {
        lockPort.releaseLock();
      }
      return;
    }

    tgApi(token, 'sendChatAction', { chat_id: chatId, action: 'typing' });
    audioB64 = downloadTelegramFileBase64(token, bestPhoto.file_id);
    audioMime = 'image/jpeg';
    inputText = caption;
    isPhotoInput = true;
    if (!audioB64) {
      tgSend(token, chatId, '⚠️ Не удалось скачать фото. Попробуй ещё раз.', null);
      return;
    }
  } else if (msg.voice && msg.voice.file_id) {
    tgApi(token, 'sendChatAction', { chat_id: chatId, action: 'typing' });
    audioB64 = downloadTelegramFileBase64(token, msg.voice.file_id);
    audioMime = msg.voice.mime_type || 'audio/ogg';
    if (!audioB64) {
      tgSend(token, chatId, '⚠️ Не удалось скачать голосовое сообщение. Попробуй ещё раз.', null);
      return;
    }
  } else if (!inputText) {
    return;
  }

  // Явная парковка идеи без планирования через префикс "? "
  if (!audioB64 && inputText.indexOf('? ') === 0) {
    const lockInb = LockService.getScriptLock();
    lockInb.waitLock(15000);
    let inbAdded = null;
    try {
      const st = readDriveState();
      if (!isTelegramUpdateProcessed(st, upd.update_id)) {
        const cleanIdea = inputText.slice(2).trim();
        const item = {
          id: uid('inb-tg'),
          text: cleanIdea,
          tag: detectTag(cleanIdea),
          createdAt: new Date().toISOString(),
          source: 'shortcut',
        };
        st.inbox = [item].concat(st.inbox || []);
        st.revision = (st.revision || 1) + 1;
        st.updatedAt = new Date().toISOString();
        recordTelegramUpdateProcessed(st, upd.update_id);
        writeDriveState(st);
        inbAdded = cleanIdea;
      }
    } finally {
      lockInb.releaseLock();
    }
    if (inbAdded !== null) {
      tgSend(token, chatId, '💭 Сохранено во *Входящие* (без слота):\n' + inbAdded, null);
    }
    return;
  }

  const replyContext =
    msg.reply_to_message && msg.reply_to_message.text ? String(msg.reply_to_message.text).slice(0, 250) : '';
  let preClassifiedTg = null;
  try {
    const snapTg = readStateHot();
    if (isTelegramUpdateProcessed(snapTg, upd.update_id)) return;
    preClassifiedTg = prepareIncomingClassification(snapTg, cfg, inputText, audioB64, audioMime, replyContext);
  } catch (_) {
    preClassifiedTg = null;
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let res = null;
  let shouldDrainCaldav = false;
  let alreadyDone = false;
  try {
    const state = readDriveState();
    if (isTelegramUpdateProcessed(state, upd.update_id)) {
      alreadyDone = true;
    } else {
      res = processIncomingInstant(
        state,
        cfg,
        inputText,
        audioB64,
        audioMime,
        isPhotoInput ? 'Telegram-фото' : audioB64 ? 'Telegram-голос' : 'Telegram',
        replyContext,
        preClassifiedTg,
        true // deferFlush: release LockService before CalDAV & Telegram HTTP calls (B4)
      );
      recordTelegramUpdateProcessed(state, upd.update_id);
      writeDriveState(state);
      shouldDrainCaldav = Array.isArray(state.icloudPending) && state.icloudPending.length > 0;
    }
  } finally {
    lock.releaseLock();
  }

  if (alreadyDone || !res) return;

  if (shouldDrainCaldav) {
    drainIcloudPendingWithLease(cfg, {
      respectBackoff: true,
      maxPasses: 1,
      deferBackoffOnFirstFailure: true,
    });
    const latestAfterTg = readStateHot();
    const stillPendingTg = {};
    (latestAfterTg.icloudPending || []).forEach(function (item) {
      if (item && item.uid) stillPendingTg[item.uid] = true;
    });
    const stillDeadTg = {};
    (latestAfterTg.icloudDeadLetter || []).forEach(function (item) {
      if (item && item.uid) stillDeadTg[item.uid] = true;
    });
    (res.placed || []).forEach(function (p) {
      const pUid = p.icloudUid || p.id;
      if (pUid && (p.op === 'delete' || ((p.kind === 'task' || p.kind === 'event') && p.startTime))) {
        p.icloudOk = !stillPendingTg[pUid] && !stillDeadTg[pUid];
        p.icloudStatus = p.icloudOk ? 'in_calendar' : 'pending_icloud';
      }
    });
  }

  const hasMemChanges =
    (res.memorySaved && res.memorySaved.length > 0) ||
    (res.memoryDeleted && res.memoryDeleted.length > 0) ||
    (res.memoryNotFound && res.memoryNotFound.length > 0);

  if ((!res.placed || !res.placed.length) && !hasMemChanges) {
    if (res.reply) {
      appendTgDialogHistory('user', res.transcript || inputText);
      appendTgDialogHistory('bot', res.reply);
      tgSend(token, chatId, res.reply, null);
      return;
    }
    tgSend(token, chatId, '🤔 Не удалось распознать задачу. Попробуй чуть конкретнее.', null);
    return;
  }

  const replyLines = [];
  if (isPhotoInput) {
    replyLines.push('🖼 _Распознано с фото_\n');
  } else if (audioB64 && res.transcript) {
    replyLines.push('🎙 _«' + res.transcript + '»_\n');
  }
  if (res.reply) {
    replyLines.push(res.reply);
  }

  (res.placed || []).forEach(function (p) {
    const icBadge = p.icloudOk ? ' · ☁️ iCloud' : '';
    if (p.op === 'not_found') {
      replyLines.push(
        p.matches > 1
          ? '🤔 Нашёл несколько записей «' + p.title + '». Уточни дату или время.'
          : '🤔 Не нашёл «' + p.title + '», ничего не менял. Уточни название или дату.'
      );
    } else if (p.op === 'delete') {
      replyLines.push('🗑 *Удалено*' + icBadge + ':\n' + p.title);
    } else if (p.op === 'update' && p.kind === 'event') {
      replyLines.push(
        '✏️ *Обновлено в календаре* (`' + p.date + ' ' + p.startTime + '–' + p.endTime + '`' + icBadge + ')\n' +
          p.title
      );
    } else if (p.op === 'update' && p.kind === 'task') {
      replyLines.push(
        '✏️ *Обновлён слот* (`' + p.date + ' ' + p.startTime + '–' + p.endTime + '` · ' + p.tag + icBadge + ')\n' +
          p.title
      );
    } else if (p.op === 'update' && p.kind === 'deadline') {
      replyLines.push('✏️ *Обновлён дедлайн* (`до ' + p.dueDate + '`)\n' + p.title);
    } else if (p.kind === 'event') {
      replyLines.push(
        '📅 *В календарь* (`' + p.date + ' ' + p.startTime + '–' + p.endTime + '`' + icBadge + ')\n' +
          p.title
      );
      if (p.shifted && p.shifted.length) {
        replyLines.push('_Сдвинуто:_ ' + p.shifted.join(', '));
      }
    } else if (p.kind === 'task') {
      replyLines.push(
        '📌 *Слот задачи* (`' + p.date + ' ' + p.startTime + '–' + p.endTime + '` · ' + p.tag + icBadge + ')\n' +
          p.title
      );
    } else if (p.kind === 'deadline') {
      replyLines.push(
        '🎯 *Дедлайн* (`до ' + p.dueDate + '` · ' + p.size + ')\n' +
          p.title +
          (p.subtasksCount ? '\n_Разбито на ' + p.subtasksCount + ' шага_' : '')
      );
    } else {
      replyLines.push('📥 *Во входящие:* ' + p.title);
    }
  });

  if (res.memorySaved && res.memorySaved.length) {
    const mText = res.memorySaved
      .map(function (m) {
        return '• *' + m.key + '* — ' + m.fact;
      })
      .join('\n');
    replyLines.push('🧠 *Запомнил в долгую память:*\n' + mText);
  }
  if (res.memoryDeleted && res.memoryDeleted.length) {
    replyLines.push('🧹 *Удалил из памяти:* ' + res.memoryDeleted.join(', '));
  }
  if (res.memoryNotFound && res.memoryNotFound.length) {
    replyLines.push('🤔 *Не нашёл в памяти:* ' + res.memoryNotFound.join(', '));
  }

  if (!res.usedAi) {
    const gDiag = readGeminiDiag();
    if (gDiag && (gDiag.code === 402 || gDiag.code === 401 || gDiag.code === 403)) {
      const warnCache = CacheService.getScriptCache();
      if (!warnCache.get('tg_ai_warn_402_v1')) {
        warnCache.put('tg_ai_warn_402_v1', '1', 21600);
        replyLines.push(
          gDiag.code === 402
            ? '_⚠️ ИИ-режим временно недоступен (HTTP 402: закончились кредиты AI Studio). Сработал умный офлайн-разбор._'
            : '_⚠️ ИИ-режим временно недоступен (HTTP ' + gDiag.code + '). Сработал умный офлайн-разбор._'
        );
      }
    }
  }

  const finalText = replyLines.join('\n\n');
  appendTgDialogHistory('user', res.transcript || inputText);
  appendTgDialogHistory('bot', finalText);

  const kb =
    res.placed && res.placed.length === 1 && res.placed[0].op !== 'delete' && res.placed[0].op !== 'not_found'
      ? buildItemQuickActionsKeyboard(res.placed[0])
      : null;
  tgSend(token, chatId, finalText, kb);
}

/**
 * Автоматические уведомления в Telegram ЗА 1 ЧАС (~60 мин) до начала каждого события, пары или слота задачи.
 * Широкое окно 35..68 мин гарантирует 100% доставку даже при джиттере триггеров Google Apps Script,
 * а PropertiesService исключает повторную отправку.
 */
function retryUncertainSnooze(key, expectedClaimToken) {
  const k = String(key || '');
  if (k.indexOf('snz_') !== 0 || typeof PropertiesService === 'undefined') {
    return { ok: false, error: 'invalid_key' };
  }
  if (ACTIVE_SNZ_SEND_KEYS[k]) {
    return { ok: false, error: 'active_in_flight' };
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    return { ok: false, error: 'lock_busy' };
  }
  try {
    const props = PropertiesService.getScriptProperties();
    const raw = props.getProperty(k);
    if (!raw) return { ok: false, error: 'not_found' };
    const obj = JSON.parse(raw);
    if (!obj || obj.deliveryState !== 'uncertain') {
      return { ok: false, error: 'not_uncertain' };
    }
    if (obj.claimExpiresAt && Number(obj.claimExpiresAt) > Date.now()) {
      return { ok: false, error: 'lease_active' };
    }
    if (expectedClaimToken && obj.claimToken !== expectedClaimToken) {
      return { ok: false, error: 'claim_token_mismatch' };
    }
    delete obj.claimToken;
    delete obj.claimExpiresAt;
    obj.deliveryState = 'retry';
    props.setProperty(k, JSON.stringify(obj));
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

const ACTIVE_SNZ_SEND_KEYS = {};

function checkUpcomingSlotsTrigger() {
  const cfg = getServerConfig(false);
  // P2 #13: Always drain CalDAV queue independently of Telegram configuration
  try {
    flushIcloudPendingStandalone(cfg);
  } catch (_) {
    // non-fatal; keep reminders running
  }
  if (!cfg.telegramBotToken || !cfg.telegramChatId) return;
  const now = new Date();
  const todayIso = fmtISO(now);
  const tomorrowIso = fmtISO(addDaysDate(now, 1));
  const partsNow = fmtHHMM(now).split(':');
  const nowMins = Number(partsNow[0]) * 60 + Number(partsNow[1]);

  const state = readDriveState();
  const lessons = getCombinedIcsLessons(state, false).lessons;
  const props = PropertiesService.getScriptProperties();

  // 1. Проверяем отложенные напоминания (+15 мин Snooze) с защитой от дублей, сбоев записи и устаревших задач (D08/D09/Audit05)
  const SNZ_CLAIM_LEASE_MS = 60000;
  const MAX_SNZ_CLAIM_BATCH = 10;
  const dueSnoozes = [];
  const snzLock = LockService.getScriptLock();
  if (snzLock.tryLock(5000)) {
    try {
      const freshState = readDriveState();
      const liveTasksById = {};
      (freshState.tasks || []).forEach(function (t) {
        if (t && t.id) liveTasksById[String(t.id)] = t;
      });
      const liveEventsById = {};
      (freshState.customEvents || []).forEach(function (e) {
        if (e && e.id) liveEventsById[String(e.id)] = e;
      });
      const deletedLookup = {};
      (freshState.deletedIds || []).forEach(function (did) {
        if (did) deletedLookup[String(did)] = true;
      });
      const allProps = props.getProperties();
      const nowMs = Date.now();
      const propKeys = Object.keys(allProps);
      for (let pi = 0; pi < propKeys.length; pi++) {
        if (dueSnoozes.length >= MAX_SNZ_CLAIM_BATCH) break;
        const k = propKeys[pi];
        if (k.indexOf('snz_') !== 0) continue;

        // Separate corrupt JSON payload (safe to delete) from transient storage errors (must preserve for retry)
        let snz;
        try {
          snz = JSON.parse(allProps[k] || '{}');
          if (!snz || typeof snz !== 'object') throw new Error('Invalid snooze payload');
        } catch (_) {
          try {
            props.deleteProperty(k);
          } catch (__) {}
          continue;
        }

        if (!snz.dueMs || nowMs < snz.dueMs) continue;
        // Skip if actively sending in this execution or another worker is still in_flight / uncertain
        if (ACTIVE_SNZ_SEND_KEYS[k]) continue;
        // Active valid claim owned by another worker
        if (snz.claimToken && Number(snz.claimExpiresAt || 0) > nowMs) continue;
        if (snz.deliveryState === 'in_flight' || snz.deliveryState === 'uncertain') {
          if (snz.deliveryState !== 'uncertain') {
            try {
              props.setProperty(
                k,
                JSON.stringify(
                  Object.assign({}, snz, {
                    deliveryState: 'uncertain',
                    uncertainSince: snz.uncertainSince || nowMs,
                  })
                )
              );
            } catch (_) {}
          }
          continue;
        }

        const entityId = snz.id ? String(snz.id) : '';
        const kind = snz.kind || 'tk';
        let effectiveTitle = snz.title || 'Задача';
        let effectiveStart = snz.startTime || '';
        let effectiveEnd = snz.endTime || '';
        let effectiveLabel = snz.label || 'Штаб дня';

        if (kind === 'tk' && entityId) {
          const liveTask = liveTasksById[entityId];
          if (!liveTask || deletedLookup[entityId] || liveTask.done === true) {
            try {
              props.deleteProperty(k);
            } catch (_) {}
            continue;
          }
          if (liveTask.title) effectiveTitle = liveTask.title;
          if (liveTask.startTime) effectiveStart = liveTask.startTime;
          if (liveTask.endTime !== undefined) effectiveEnd = liveTask.endTime || '';
          if (liveTask.tag) effectiveLabel = 'Слот · ' + liveTask.tag;
        } else if (kind === 'ev' && entityId) {
          const liveEv = liveEventsById[entityId];
          if (!liveEv || deletedLookup[entityId]) {
            try {
              props.deleteProperty(k);
            } catch (_) {}
            continue;
          }
          if (liveEv.title) effectiveTitle = liveEv.title;
          if (liveEv.startTime) effectiveStart = liveEv.startTime;
          if (liveEv.endTime !== undefined) effectiveEnd = liveEv.endTime || '';
        }

        const claimToken = 'cl_' + nowMs + '_' + Math.random().toString(36).slice(2, 8);
        const claimedRecord = Object.assign({}, snz, {
          title: effectiveTitle,
          startTime: effectiveStart,
          endTime: effectiveEnd,
          label: effectiveLabel,
          claimToken: claimToken,
          claimExpiresAt: nowMs + SNZ_CLAIM_LEASE_MS,
          deliveryState: 'claimed',
          claimedAt: nowMs,
        });
        try {
          props.setProperty(k, JSON.stringify(claimedRecord));
          dueSnoozes.push({ key: k, snz: claimedRecord, claimToken: claimToken });
        } catch (_) {
          // Transient storage error during claim write: DO NOT delete property; retry on next tick
        }
      }
    } finally {
      snzLock.releaseLock();
    }
  }

  dueSnoozes.forEach(function (item) {
    // Verify we still hold a valid lease and transition ONLY this item to 'in_flight' right before HTTP send
    try {
      const preRaw = props.getProperty(item.key);
      if (!preRaw) return;
      const preObj = JSON.parse(preRaw);
      if (preObj.claimToken !== item.claimToken || Number(preObj.claimExpiresAt || 0) <= Date.now()) {
        return;
      }
      preObj.deliveryState = 'in_flight';
      props.setProperty(item.key, JSON.stringify(preObj));
    } catch (_) {
      return;
    }

    const snz = item.snz;
    const timeRange = snz.startTime
      ? ' (' + snz.startTime + (snz.endTime ? '–' + snz.endTime : '') + ')'
      : '';
    ACTIVE_SNZ_SEND_KEYS[item.key] = item.claimToken;
    let resSnz;
    try {
      resSnz = tgSend(
        cfg.telegramBotToken,
        cfg.telegramChatId,
        '⏰ *Повторное напоминание' +
          timeRange +
          '*\n' +
          (snz.title || 'Задача') +
          '\n_' +
          (snz.label || 'Штаб дня') +
          '_',
        buildReminderKeyboard(snz.kind, snz.id)
      );
    } catch (sendErr) {
      // Transport exception after initiating HTTP send has uncertain delivery outcome (Telegram may have accepted it).
      // Quarantine as 'uncertain' instead of auto-retrying blindly; manual retryUncertainSnooze() can reconcile.
      try {
        const rawUnc = props.getProperty(item.key);
        if (rawUnc) {
          const uncObj = JSON.parse(rawUnc);
          if (uncObj.claimToken === item.claimToken) {
            uncObj.deliveryState = 'uncertain';
            uncObj.uncertainSince = Date.now();
            props.setProperty(item.key, JSON.stringify(uncObj));
          }
        }
      } catch (_) {}
      throw sendErr;
    } finally {
      if (ACTIVE_SNZ_SEND_KEYS[item.key] === item.claimToken) {
        delete ACTIVE_SNZ_SEND_KEYS[item.key];
      }
    }
    const finLock = LockService.getScriptLock();
    const gotFinLock = finLock.tryLock(5000);
    try {
      const rawCur = props.getProperty(item.key);
      if (!rawCur) return;
      const curObj = JSON.parse(rawCur);
      if (resSnz && resSnz.ok) {
        if (curObj.claimToken === item.claimToken) {
          props.deleteProperty(item.key);
        }
      } else if (curObj.claimToken === item.claimToken) {
        // Confirmed transport failure (e.g. HTTP 503): release claim for retry on next tick
        delete curObj.claimToken;
        delete curObj.claimExpiresAt;
        curObj.deliveryState = 'retry';
        props.setProperty(item.key, JSON.stringify(curObj));
      }
    } catch (_) {
      // keep property intact on transient store failure
    } finally {
      if (gotFinLock) finLock.releaseLock();
    }
  });

  const itemsToCheck = [];

  function collectForDay(dayIso, dayOffsetMins) {
    (state.customEvents || []).forEach(function (e) {
      if (e.date === dayIso && e.startTime) {
        itemsToCheck.push({
          id: e.id,
          kind: 'ev',
          date: dayIso,
          title: e.title,
          location: e.location || '',
          startTime: e.startTime,
          endTime: e.endTime,
          offsetMins: dayOffsetMins,
          label: 'Календарь',
        });
      }
    });

    (state.tasks || []).forEach(function (t) {
      if (t.date === dayIso && !t.done && t.startTime) {
        itemsToCheck.push({
          id: t.id,
          kind: 'tk',
          date: dayIso,
          title: t.title,
          location: '',
          startTime: t.startTime,
          endTime: t.endTime,
          offsetMins: dayOffsetMins,
          label: 'Слот · ' + (t.tag || 'Учёба'),
        });
      }
    });

    (lessons || []).forEach(function (l) {
      if (l.date === dayIso && l.startTime && !l.isContinuation) {
        itemsToCheck.push({
          id: l.id,
          kind: 'ls',
          date: dayIso,
          title: l.title,
          location: l.location || '',
          startTime: l.startTime,
          endTime: l.endTime,
          offsetMins: dayOffsetMins,
          label: l.source === 'gcal' ? 'Google Календарь' : 'Пара · iCloud',
        });
      }
    });
  }

  collectForDay(todayIso, 0);
  if (nowMins >= 22 * 60 + 50) {
    collectForDay(tomorrowIso, 1440);
  }

  itemsToCheck.forEach(function (item) {
    const sp = String(item.startTime).split(':');
    if (sp.length < 2) return;
    const startMins = Number(sp[0]) * 60 + Number(sp[1]) + item.offsetMins;
    const diff = startMins - nowMins;

    // Целевое уведомление: за 1 час (окно 35..68 мин полностью защищает от задержек триггеров GAS)
    if (diff >= 35 && diff <= 68) {
      const sentKey = 'rem60_' + item.date + '_' + item.id + '_' + item.startTime;
      if (!props.getProperty(sentKey)) {
        const leadLabel = diff >= 53 && diff <= 67 ? 'Через ~1 час' : 'Через ' + diff + ' мин';
        const locPart = item.location ? '\n📍 ' + item.location : '';
        const sentRes = tgSend(
          cfg.telegramBotToken,
          cfg.telegramChatId,
          '⏰ *' +
            leadLabel +
            ' (' +
            item.startTime +
            (item.endTime ? '–' + item.endTime : '') +
            ')*\n' +
            item.title +
            locPart +
            '\n_' +
            item.label +
            '_',
          buildReminderKeyboard(item.kind, item.id)
        );
        if (sentRes && sentRes.ok) props.setProperty(sentKey, '1');
      }
    }
  });

  // CalDAV queue already drained via flushIcloudPendingStandalone(cfg) at top of trigger
}

function eveningHabitsReminderTrigger() {
  const cfg = getServerConfig(false);
  if (!cfg.telegramBotToken || !cfg.telegramChatId) return;
  const state = readDriveState();
  const todayIso = fmtISO(new Date());
  const openTasks = (state.tasks || []).filter(function (t) {
    return t.date === todayIso && !t.done;
  });

  const header =
    '🌙 *Вечерний чек-ин (' + todayIso + ', 21:30)*\n' +
    (openTasks.length
      ? 'Открытых гибких слотов на сегодня: *' +
        openTasks.length +
        '* (в 22:00 невыполненные перенесутся на завтра).\n\n'
      : 'Все слоты на сегодня закрыты! 👏\n\n') +
    'Отметь привычки за день одним нажатием:';

  tgSend(cfg.telegramBotToken, cfg.telegramChatId, header, buildHabitsKeyboard(state, todayIso));
}

// ============================================================================
// ПАРСЕР КАЛЕНДАРЕЙ iCloud / Google (.ics)
// ============================================================================

function makeIcsCacheKey(srcTag, cleanUrl) {
  const encoded =
    typeof Utilities !== 'undefined' && typeof Utilities.base64EncodeWebSafe === 'function'
      ? Utilities.base64EncodeWebSafe(cleanUrl)
      : Utilities.base64Encode(cleanUrl).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return 'ics_v2_' + srcTag + '_' + encoded.slice(0, 70);
}

function getCombinedIcsLessons(state, forceRefresh) {
  const saved = Array.isArray(state.lessonsCache) ? state.lessonsCache : [];
  let failed = false;
  const sources = [];
  if (state.icsUrl && typeof state.icsUrl === 'string' && state.icsUrl.trim()) {
    sources.push({ rawUrl: state.icsUrl, tag: 'icloud' });
  }
  if (state.extraIcsUrl && typeof state.extraIcsUrl === 'string' && state.extraIcsUrl.trim()) {
    sources.push({ rawUrl: state.extraIcsUrl, tag: 'gcal' });
  }
  if (sources.length === 0) {
    return { lessons: [], updatedAt: new Date().toISOString(), stale: false };
  }

  const cache = CacheService.getScriptCache();
  const resolved = {};
  const toFetch = [];

  sources.forEach(function (src) {
    const cleanUrl = src.rawUrl.trim().replace(/^webcal:\/\//i, 'https://');
    if (
      !/^https:\/\//i.test(cleanUrl) ||
      /^https:\/\/(localhost|127\.|10\.|192\.168\.|169\.254\.|\[::1\])/i.test(cleanUrl)
    ) {
      failed = true;
      resolved[src.tag] = saved.filter(function (l) {
        return (l.source || 'icloud') === src.tag;
      });
      return;
    }
    const cacheKey = makeIcsCacheKey(src.tag, cleanUrl);
    if (!forceRefresh) {
      const cached = cache.get(cacheKey);
      if (cached) {
        try {
          resolved[src.tag] = JSON.parse(cached).lessons || [];
          return;
        } catch (_) {}
      }
      if (cache.get(cacheKey + '_down')) {
        failed = true;
        resolved[src.tag] = saved.filter(function (l) {
          return (l.source || 'icloud') === src.tag;
        });
        return;
      }
    }
    toFetch.push({ tag: src.tag, cleanUrl: cleanUrl, cacheKey: cacheKey });
  });

  if (toFetch.length > 0) {
    const reqs = toFetch.map(function (item) {
      return { url: item.cleanUrl, muteHttpExceptions: true, followRedirects: true };
    });
    let resps = null;
    try {
      resps = fetchAllCompat(reqs);
    } catch (_) {
      resps = null;
    }
    toFetch.forEach(function (item, idx) {
      try {
        const resp = resps && resps[idx] ? resps[idx] : UrlFetchApp.fetch(item.cleanUrl, { muteHttpExceptions: true, followRedirects: true });
        if (resp.getResponseCode() >= 400) {
          cache.put(item.cacheKey + '_down', '1', 120);
          throw new Error('HTTP ' + resp.getResponseCode());
        }
        const icsText = resp.getContentText('UTF-8');
        const lessons = parseIcs16Days(icsText).map(function (ev) {
          ev.source = item.tag;
          return ev;
        });
        const payload = { lessons: lessons, updatedAt: new Date().toISOString() };
        try {
          cache.put(item.cacheKey, JSON.stringify(payload), ICS_CACHE_SECONDS);
        } catch (cErr) {
          Logger.log('ICS cache: ' + cErr);
        }
        resolved[item.tag] = lessons;
      } catch (err) {
        failed = true;
        cache.put(item.cacheKey + '_down', '1', 120);
        Logger.log('ICS ' + item.tag + ' недоступен, беру сохранённые пары: ' + err);
        resolved[item.tag] = saved.filter(function (l) {
          return (l.source || 'icloud') === item.tag;
        });
      }
    });
  }

  const all = (resolved.icloud || []).concat(resolved.gcal || []);
  all.sort(function (a, b) {
    return a.date === b.date ? a.startTime.localeCompare(b.startTime) : a.date.localeCompare(b.date);
  });
  return {
    lessons: all,
    updatedAt: failed ? state.lessonsUpdatedAt || '' : new Date().toISOString(),
    stale: failed,
  };
}

function getLessonsFromIcs(icsUrl, forceRefresh, sourceTag) {
  if (!icsUrl || typeof icsUrl !== 'string' || !icsUrl.trim()) {
    return { lessons: [], updatedAt: new Date().toISOString() };
  }
  const src = sourceTag || 'icloud';
  const cleanUrl = icsUrl.trim().replace(/^webcal:\/\//i, 'https://');
  if (
    !/^https:\/\//i.test(cleanUrl) ||
    /^https:\/\/(localhost|127\.|10\.|192\.168\.|169\.254\.|\[::1\])/i.test(cleanUrl)
  ) {
    throw new Error('Недопустимый URL календаря .ics');
  }
  const cache = CacheService.getScriptCache();
  const cacheKey = makeIcsCacheKey(src, cleanUrl);

  if (!forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached) return JSON.parse(cached);
  }

  // Пока источник лежит, не ждём его в каждом запросе: повтор не чаще раза в 2 минуты
  const downKey = cacheKey + '_down';
  if (!forceRefresh && cache.get(downKey)) throw new Error('.ics временно недоступен');
  let resp;
  try {
    resp = UrlFetchApp.fetch(cleanUrl, { muteHttpExceptions: true, followRedirects: true });
  } catch (err) {
    cache.put(downKey, '1', 120);
    throw err;
  }
  if (resp.getResponseCode() >= 400) {
    cache.put(downKey, '1', 120);
    throw new Error('Не удалось загрузить .ics: HTTP ' + resp.getResponseCode());
  }
  const icsText = resp.getContentText('UTF-8');
  const lessons = parseIcs16Days(icsText).map(function (item) {
    item.source = src;
    return item;
  });
  const payload = { lessons: lessons, updatedAt: new Date().toISOString() };
  try {
    cache.put(cacheKey, JSON.stringify(payload), ICS_CACHE_SECONDS);
  } catch (err) {
    Logger.log('ICS cache: ' + err); // лимит CacheService 100 КБ на значение
  }
  return payload;
}

function fmtISO(d) {
  return Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
}

function fmtHHMM(d) {
  return Utilities.formatDate(d, TIMEZONE, 'HH:mm');
}

const GAS_TZ_ALIASES = {
  'RUSSIAN STANDARD TIME': 'Europe/Moscow',
  'WEST ASIA STANDARD TIME': 'Asia/Qyzylorda',
  'CENTRAL ASIA STANDARD TIME': 'Asia/Almaty',
  'EASTERN STANDARD TIME': 'America/New_York',
  'CENTRAL STANDARD TIME': 'America/Chicago',
  'MOUNTAIN STANDARD TIME': 'America/Denver',
  'PACIFIC STANDARD TIME': 'America/Los_Angeles',
  'GMT STANDARD TIME': 'Europe/London',
  'W. EUROPE STANDARD TIME': 'Europe/Berlin',
  'CENTRAL EUROPEAN STANDARD TIME': 'Europe/Warsaw',
  'FLE STANDARD TIME': 'Europe/Kyiv',
  'TURKEY STANDARD TIME': 'Europe/Istanbul',
  'ARABIAN STANDARD TIME': 'Asia/Dubai',
  'EKATERINBURG STANDARD TIME': 'Asia/Yekaterinburg',
  'N. CENTRAL ASIA STANDARD TIME': 'Asia/Novosibirsk',
  'ASIA/AQTAY': 'Asia/Aqtau',
};

const GAS_TZ_OFFSETS = {
  UTC: 0,
  'ETC/UTC': 0,
  GMT: 0,
  'ASIA/QYZYLORDA': 300,
  'ASIA/ALMATY': 300,
  'ASIA/AQTOBE': 300,
  'ASIA/AQTAU': 300,
  'ASIA/AQTAY': 300,
  'ASIA/ORAL': 300,
  'ASIA/TASHKENT': 300,
  'ASIA/YEKATERINBURG': 300,
  'EUROPE/MOSCOW': 180,
  'EUROPE/MINSK': 180,
  'EUROPE/ISTANBUL': 180,
  'ASIA/DUBAI': 240,
  'ASIA/BISHKEK': 360,
  'ASIA/NOVOSIBIRSK': 420,
};

function unescapeIcsGas(val) {
  return String(val || '')
    .replace(/\\([\\,;nN])/g, function (_, ch) {
      return ch === 'n' || ch === 'N' ? ' ' : ch;
    })
    .trim();
}

function getGasTzOffsetMins(tzid, utcMs) {
  const upper = String(tzid || '').trim().toUpperCase();
  if (!upper) return TZ_OFFSET_MINS;
  if (upper === 'UTC' || upper === 'ETC/UTC' || upper === 'GMT') return 0;
  const canonical = GAS_TZ_ALIASES[upper] || String(tzid || '').trim();
  const canonicalUpper = canonical.toUpperCase();
  try {
    const formatted = Utilities.formatDate(new Date(utcMs), canonical, 'yyyy-MM-dd-HH-mm-ss');
    const p = String(formatted).split('-');
    if (p.length === 6) {
      const asUtc = Date.UTC(
        Number(p[0]),
        Number(p[1]) - 1,
        Number(p[2]),
        Number(p[3]) === 24 ? 0 : Number(p[3]),
        Number(p[4]),
        Number(p[5])
      );
      return Math.round((asUtc - utcMs) / 60000);
    }
  } catch (_) {
    // fall through to static fallback
  }
  if (typeof GAS_TZ_OFFSETS[canonicalUpper] === 'number') {
    return GAS_TZ_OFFSETS[canonicalUpper];
  }
  if (typeof GAS_TZ_OFFSETS[upper] === 'number') {
    return GAS_TZ_OFFSETS[upper];
  }
  return TZ_OFFSET_MINS;
}

function wallClockToUtcMsGas(y, m, d, hr, mn, sc, isUTC, tzid) {
  const naiveUtc = Date.UTC(y, m - 1, d, hr, mn, sc);
  if (isUTC) return naiveUtc;
  if (tzid) {
    const off1 = getGasTzOffsetMins(tzid, naiveUtc);
    const utc1 = naiveUtc - off1 * 60000;
    const off2 = getGasTzOffsetMins(tzid, utc1);
    return naiveUtc - off2 * 60000;
  }
  return naiveUtc - TZ_OFFSET_MINS * 60000;
}

function parseWallClockGas(raw, params) {
  const s = String(raw || '').trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const tzMatch = String(params || '').match(/(?:^|;)TZID=([^;]+)/i);
  return {
    y: Number(m[1]),
    m: Number(m[2]),
    d: Number(m[3]),
    hr: m[4] ? Number(m[4]) : 0,
    mn: m[5] ? Number(m[5]) : 0,
    sc: m[6] ? Number(m[6]) : 0,
    isUTC: m[7] === 'Z',
    isDateOnly: !m[4],
    tzid: tzMatch ? tzMatch[1].replace(/^"|"$/g, '').trim() : '',
  };
}

function parseIcsDt(raw, params) {
  const wc = parseWallClockGas(raw, params);
  if (!wc) return null;
  return new Date(wallClockToUtcMsGas(wc.y, wc.m, wc.d, wc.hr, wc.mn, wc.sc, wc.isUTC, wc.tzid));
}

function fromUtcMsToPlannerGas(utcMs) {
  const shifted = new Date(utcMs + TZ_OFFSET_MINS * 60000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = shifted.getUTCHours();
  const mm = shifted.getUTCMinutes();
  return {
    dateIso: y + '-' + m + '-' + d,
    mins: hh * 60 + mm,
    utcMs: utcMs,
  };
}

function fmtMins24Gas(mins) {
  if (mins === 1440) return '24:00';
  const clamped = Math.max(0, Math.min(23 * 60 + 59, mins));
  return String(Math.floor(clamped / 60)).padStart(2, '0') + ':' + String(clamped % 60).padStart(2, '0');
}

function addDaysIsoUtcGas(iso, deltaDays) {
  const p = String(iso).split('-');
  const dt = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + deltaDays));
  return (
    dt.getUTCFullYear() +
    '-' +
    String(dt.getUTCMonth() + 1).padStart(2, '0') +
    '-' +
    String(dt.getUTCDate()).padStart(2, '0')
  );
}

function emitIntervalSegmentsGas(out, ev, startUtcMs, endUtcMs, winStartIso, winEndIso) {
  const s = fromUtcMsToPlannerGas(startUtcMs);
  const e = fromUtcMsToPlannerGas(endUtcMs);
  const baseId = (ev.uid || ev.summary) + '-' + s.dateIso + '-' + fmtMins24Gas(s.mins);

  if (e.dateIso === s.dateIso) {
    if (s.dateIso >= winStartIso && s.dateIso <= winEndIso) {
      out.push({
        id: baseId,
        title: ev.summary,
        location: ev.location || undefined,
        date: s.dateIso,
        startTime: fmtMins24Gas(s.mins),
        endTime: fmtMins24Gas(e.mins),
        sourceUid: ev.uid || undefined,
      });
    }
    return;
  }

  let curDate = s.dateIso;
  let segIdx = 0;
  while (curDate <= e.dateIso) {
    let segStart;
    let segEnd;
    if (curDate === s.dateIso) {
      segStart = fmtMins24Gas(s.mins);
      segEnd = '24:00';
    } else if (curDate === e.dateIso) {
      if (e.mins === 0) break;
      segStart = '00:00';
      segEnd = fmtMins24Gas(e.mins);
    } else {
      segStart = '00:00';
      segEnd = '24:00';
    }
    if (curDate >= winStartIso && curDate <= winEndIso) {
      out.push({
        id: segIdx === 0 ? baseId : baseId + '-cont-' + curDate,
        title: ev.summary,
        location: ev.location || undefined,
        date: curDate,
        startTime: segStart,
        endTime: segEnd,
        sourceUid: ev.uid || undefined,
        isContinuation: segIdx > 0 ? true : undefined,
      });
    }
    segIdx++;
    curDate = addDaysIsoUtcGas(curDate, 1);
  }
}

function parseIcs16Days(icsText, windowStartOverride, daysAheadOverride) {
  if (!icsText || icsText.indexOf('BEGIN:VCALENDAR') === -1) return [];
  const normalized = icsText.replace(/\r+\n/g, '\n').replace(/\r/g, '\n');
  const unfolded = normalized.replace(/\n[ \t]/g, '');
  const lines = unfolded.split('\n');

  const events = [];
  let cur = null;
  let inValarm = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === 'BEGIN:VEVENT') {
      inValarm = false;
      cur = {
        uid: '',
        summary: 'Пара',
        location: '',
        dtstart: '',
        dtstartParams: '',
        dtend: '',
        dtendParams: '',
        rrule: '',
        exdates: [],
        exdateUtcMs: [],
        recurrenceId: '',
        recurrenceUtcMs: null,
        cancelled: false,
      };
      continue;
    }
    if (line === 'END:VEVENT') {
      inValarm = false;
      if (cur && cur.dtstart && !(cur.uid && /@dayhq\.app$/i.test(cur.uid))) events.push(cur);
      cur = null;
      continue;
    }
    if (line === 'BEGIN:VALARM') {
      if (cur) inValarm = true;
      continue;
    }
    if (line === 'END:VALARM') {
      inValarm = false;
      continue;
    }
    if (!cur || inValarm) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const left = line.slice(0, idx);
    const val = line.slice(idx + 1);
    const semi = left.indexOf(';');
    const prop = (semi === -1 ? left : left.slice(0, semi)).toUpperCase();
    const params = semi === -1 ? '' : left.slice(semi + 1);

    if (prop === 'UID') cur.uid = val.trim();
    else if (prop === 'SUMMARY') cur.summary = unescapeIcsGas(val) || 'Пара';
    else if (prop === 'LOCATION') cur.location = unescapeIcsGas(val);
    else if (prop === 'DTSTART') { cur.dtstart = val.trim(); cur.dtstartParams = params; }
    else if (prop === 'DTEND') { cur.dtend = val.trim(); cur.dtendParams = params; }
    else if (prop === 'RRULE') cur.rrule = val.trim();
    else if (prop === 'STATUS') cur.cancelled = val.trim().toUpperCase() === 'CANCELLED';
    else if (prop === 'RECURRENCE-ID') {
      const rdt = parseIcsDt(val, params);
      if (rdt) {
        cur.recurrenceId = fromUtcMsToPlannerGas(rdt.getTime()).dateIso;
        cur.recurrenceUtcMs = rdt.getTime();
      }
    }
    else if (prop === 'EXDATE') {
      val.split(',').forEach(function (p) {
        const trimmed = p.trim();
        const dateOnlyMatch = trimmed.match(/^(\d{4})(\d{2})(\d{2})$/);
        if (dateOnlyMatch) {
          cur.exdates.push(dateOnlyMatch[1] + '-' + dateOnlyMatch[2] + '-' + dateOnlyMatch[3]);
          return;
        }
        const dt = parseIcsDt(trimmed, params);
        if (dt) {
          cur.exdates.push(fromUtcMsToPlannerGas(dt.getTime()).dateIso);
          cur.exdateUtcMs.push(dt.getTime());
        }
      });
    }
  }

  const overridden = {};
  const overriddenUtc = {};
  events.forEach(function (ev) {
    if (ev.recurrenceId && ev.uid) overridden[ev.uid + '::' + ev.recurrenceId] = true;
    if (ev.recurrenceUtcMs !== null && ev.uid) overriddenUtc[ev.uid + '::' + ev.recurrenceUtcMs] = true;
  });

  const now = windowStartOverride ? parseIsoLocalDay(windowStartOverride) : new Date();
  const winStartIso = windowStartOverride || fmtISO(now);
  const spanDays = typeof daysAheadOverride === 'number' ? daysAheadOverride : ICS_HORIZON_DAYS;
  const winEndIso = addDaysIsoUtcGas(winStartIso, spanDays);
  const winStartMinus1Parts = addDaysIsoUtcGas(winStartIso, -1).split('-');
  const winStartMinus1 = new Date(Date.UTC(Number(winStartMinus1Parts[0]), Number(winStartMinus1Parts[1]) - 1, Number(winStartMinus1Parts[2])));
  const maxScanParts = addDaysIsoUtcGas(winEndIso, 1).split('-');
  const maxScan = new Date(Date.UTC(Number(maxScanParts[0]), Number(maxScanParts[1]) - 1, Number(maxScanParts[2])));
  const byDayMap = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  const out = [];

  events.forEach(function (ev) {
    if (ev.cancelled || ev.dtstart.indexOf('T') === -1) return;
    const startWc = parseWallClockGas(ev.dtstart, ev.dtstartParams);
    if (!startWc) return;
    const startUtcMs = wallClockToUtcMsGas(
      startWc.y,
      startWc.m,
      startWc.d,
      startWc.hr,
      startWc.mn,
      startWc.sc,
      startWc.isUTC,
      startWc.tzid
    );
    const eDt = ev.dtend ? parseIcsDt(ev.dtend, ev.dtendParams) : null;
    const durMs = eDt && eDt.getTime() >= startUtcMs ? eDt.getTime() - startUtcMs : 90 * 60000;

    if (!ev.rrule || ev.recurrenceId) {
      emitIntervalSegmentsGas(out, ev, startUtcMs, startUtcMs + durMs, winStartIso, winEndIso);
      return;
    }

    const parts = {};
    ev.rrule.split(';').forEach(function (kv) {
      const pair = kv.split('=');
      if (pair[0] && pair[1]) parts[pair[0].toUpperCase()] = pair[1].toUpperCase();
    });
    const freq = parts.FREQ;
    if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return;
    const interval = Math.max(1, Number(parts.INTERVAL || '1'));
    let untilUtcMs = Infinity;
    if (parts.UNTIL) {
      const uWc = parseWallClockGas(parts.UNTIL, ev.dtstartParams);
      if (uWc) {
        untilUtcMs = uWc.isDateOnly
          ? wallClockToUtcMsGas(uWc.y, uWc.m, uWc.d, 23, 59, 59, uWc.isUTC, uWc.tzid)
          : wallClockToUtcMsGas(uWc.y, uWc.m, uWc.d, uWc.hr, uWc.mn, uWc.sc, uWc.isUTC, uWc.tzid);
      }
    }
    const maxCount = parts.COUNT ? Number(parts.COUNT) : Infinity;

    const originDay = new Date(Date.UTC(startWc.y, startWc.m - 1, startWc.d));
    const hasByDay = Boolean(parts.BYDAY);
    const byDaySpecs = hasByDay
      ? parts.BYDAY.split(',')
          .map(function (token) {
            const m = token.trim().match(/^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/);
            if (!m) return null;
            return { ord: m[1] ? Number(m[1]) : null, dow: byDayMap[m[2]] };
          })
          .filter(function (x) { return x !== null; })
      : [];
    const byDays = hasByDay
      ? byDaySpecs.map(function (s) { return s.dow; })
      : [originDay.getUTCDay()];
    const byMonthDays = parts.BYMONTHDAY
      ? parts.BYMONTHDAY.split(',')
          .map(function (s) { return Number(s.trim()); })
          .filter(function (n) { return !isNaN(n) && Math.floor(n) === n && n !== 0; })
      : [];
    const originMonMs = originDay.getTime() - ((originDay.getUTCDay() + 6) % 7) * 86400000;

    const durLookbackDays = Math.min(366, Math.max(1, Math.ceil(Math.max(0, durMs) / 86400000) + 1));
    const winStartLookback = new Date(winStartMinus1.getTime() - (durLookbackDays - 1) * 86400000);
    const cursor = new Date(
      maxCount === Infinity && winStartLookback > originDay ? winStartLookback.getTime() : originDay.getTime()
    );
    let count = 0;
    while (cursor <= maxScan) {
      if (cursor >= originDay) {
        const cy = cursor.getUTCFullYear();
        const cm = cursor.getUTCMonth() + 1;
        const cd = cursor.getUTCDate();
        const cdow = cursor.getUTCDay();
        let hit = false;
        if (freq === 'DAILY') {
          const diffD = Math.round((cursor.getTime() - originDay.getTime()) / 86400000);
          hit = diffD >= 0 && diffD % interval === 0 && (!hasByDay || byDays.indexOf(cdow) !== -1);
        } else if (freq === 'WEEKLY') {
          if (byDays.indexOf(cdow) !== -1) {
            const curMonMs = cursor.getTime() - ((cdow + 6) % 7) * 86400000;
            const diffW = Math.round((curMonMs - originMonMs) / (7 * 86400000));
            hit = diffW >= 0 && diffW % interval === 0;
          }
        } else if (freq === 'MONTHLY') {
          const monthsDiff = (cy - startWc.y) * 12 + (cm - startWc.m);
          if (monthsDiff >= 0 && monthsDiff % interval === 0) {
            const dim = new Date(Date.UTC(cy, cm, 0)).getUTCDate();
            if (byMonthDays.length > 0) {
              hit = byMonthDays.some(function (d) {
                return d > 0 ? cd === d : dim + 1 + d === cd;
              });
            } else if (hasByDay && byDaySpecs.length > 0) {
              hit = byDaySpecs.some(function (spec) {
                if (spec.dow !== cdow) return false;
                if (spec.ord === null) return true;
                if (spec.ord > 0) return Math.floor((cd - 1) / 7) + 1 === spec.ord;
                return Math.floor((dim - cd) / 7) + 1 === -spec.ord;
              });
            } else {
              hit = cd === startWc.d;
            }
          }
        } else if (freq === 'YEARLY') {
          const yearsDiff = cy - startWc.y;
          hit = yearsDiff >= 0 && yearsDiff % interval === 0 && cm === startWc.m && cd === startWc.d;
        }

        if (hit) {
          const occStartUtcMs = wallClockToUtcMsGas(
            cy,
            cm,
            cd,
            startWc.hr,
            startWc.mn,
            startWc.sc,
            startWc.isUTC,
            startWc.tzid
          );
          if (occStartUtcMs > untilUtcMs) break;
          if (++count > maxCount) break;
          const occPlanner = fromUtcMsToPlannerGas(occStartUtcMs);
          const excluded =
            ev.exdateUtcMs.indexOf(occStartUtcMs) !== -1 ||
            ev.exdates.indexOf(occPlanner.dateIso) !== -1 ||
            Boolean(ev.uid && (overriddenUtc[ev.uid + '::' + occStartUtcMs] || overridden[ev.uid + '::' + occPlanner.dateIso]));
          if (!excluded) {
            emitIntervalSegmentsGas(out, ev, occStartUtcMs, occStartUtcMs + durMs, winStartIso, winEndIso);
          }
        }
      }
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  });

  out.sort(function (a, b) {
    return a.date === b.date ? a.startTime.localeCompare(b.startTime) : a.date.localeCompare(b.date);
  });
  return out;
}
