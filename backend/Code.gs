/**
 * РЁС‚Р°Р± РґРЅСЏ (Day HQ) вЂ” РћР±Р»Р°С‡РЅС‹Р№ РјРѕСЃС‚ Google Apps Script
 * 1. Р§РёС‚Р°РµС‚ Рё Р°С‚РѕРјР°СЂРЅРѕ РѕР±РЅРѕРІР»СЏРµС‚ hq-state.json РЅР° Google Р”РёСЃРєРµ
 * 2. РќР° СЃС‚РѕСЂРѕРЅРµ СЃРµСЂРІРµСЂР° РїР°СЂСЃРёС‚ iCloud .ics (webcal://) Р±РµР· РѕС€РёР±РѕРє CORS (РєСЌС€ 15 РјРёРЅ)
 * 3. РџСЂРёРЅРёРјР°РµС‚ РІРµР±С…СѓРєРё РёР· Apple Shortcuts (action: "inbox.add")
 */

// ID РІР°С€РµРіРѕ С„Р°Р№Р»Р° hq-state.json РІ РїР°РїРєРµ "Day HQ (РЁС‚Р°Р± РґРЅСЏ)" РЅР° Google Р”РёСЃРєРµ (СѓР¶Рµ СЃРѕР·РґР°РЅ):
const STATE_FILE_ID = 'YOUR_GOOGLE_DRIVE_STATE_FILE_ID';

// Р—РђР”РђР™РўР• РЎР’РћР™ РЎР•РљР Р•РўРќР«Р™ РљР›Р®Р§ / РџРђР РћР›Р¬ (РІРІРµРґС‘С‚Рµ РµРіРѕ РѕРґРёРЅ СЂР°Р· РІ PWA РЅР° iPhone, РѕРЅ СЃРѕС…СЂР°РЅРёС‚СЃСЏ РІ РЎРІСЏР·РєРµ РєР»СЋС‡РµР№ iCloud):
const SECRET_KEY = 'CHANGE_ME_TO_YOUR_SECRET_PIN';

const TIMEZONE = 'Asia/Qyzylorda'; // РљР°СЂР°РіР°РЅРґР° (UTC+5)
const ICS_CACHE_SECONDS = 900; // 15 РјРёРЅСѓС‚

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function checkKey(provided) {
  if (!SECRET_KEY || SECRET_KEY === 'CHANGE_ME_TO_YOUR_SECRET_PIN') {
    throw new Error('РЎРЅР°С‡Р°Р»Р° Р·Р°РјРµРЅРёС‚Рµ SECRET_KEY РІ Code.gs РЅР° СЃРІРѕР№ РїР°СЂРѕР»СЊ/РєР»СЋС‡.');
  }
  return typeof provided === 'string' && provided.trim() === SECRET_KEY;
}

function readDriveState() {
  const file = DriveApp.getFileById(STATE_FILE_ID);
  const raw = file.getBlob().getDataAsString('UTF-8');
  return JSON.parse(raw);
}

function writeDriveState(state) {
  const file = DriveApp.getFileById(STATE_FILE_ID);
  file.setContent(JSON.stringify(state, null, 2));
}

function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    if (!checkKey(params.key)) {
      return jsonResponse({ ok: false, error: 'РќРµРІРµСЂРЅС‹Р№ СЃРµРєСЂРµС‚РЅС‹Р№ РєР»СЋС‡' });
    }
    const state = readDriveState();
    const icsInfo = getLessonsFromIcs(state.icsUrl, false);
    return jsonResponse({
      ok: true,
      state: state,
      lessons: icsInfo.lessons,
      lessonsUpdatedAt: icsInfo.updatedAt,
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err.message || err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!checkKey(body.key)) {
      return jsonResponse({ ok: false, error: 'РќРµРІРµСЂРЅС‹Р№ СЃРµРєСЂРµС‚РЅС‹Р№ РєР»СЋС‡' });
    }

    const current = readDriveState();

    // 1. Р’РµР±С…СѓРє РґР»СЏ Apple Shortcuts: {"key":"...", "action":"inbox.add", "text":"РљСѓРїРёС‚СЊ РІР°С‚РјР°РЅ Рђ1", "tag":"РЈС‡С‘Р±Р°"}
    if (body.action === 'inbox.add') {
      const text = String(body.text || '').trim();
      if (!text) {
        return jsonResponse({ ok: false, error: 'РџСѓСЃС‚РѕР№ С‚РµРєСЃС‚ Р·Р°РґР°С‡Рё' });
      }
      const item = {
        id: 'inb-sc-' + new Date().getTime().toString(36),
        text: text,
        tag: body.tag || 'Р‘С‹С‚',
        createdAt: new Date().toISOString(),
        source: 'shortcut',
      };
      current.inbox = [item].concat(Array.isArray(current.inbox) ? current.inbox : []);
      current.revision = (current.revision || 1) + 1;
      current.updatedAt = new Date().toISOString();
      writeDriveState(current);
      return jsonResponse({ ok: true, added: item, revision: current.revision });
    }

    // 2. РЎРёРЅС…СЂРѕРЅРёР·Р°С†РёСЏ СЃРѕСЃС‚РѕСЏРЅРёСЏ РёР· PWA (action === 'push')
    if (body.action === 'push' && body.state) {
      const incoming = body.state;
      const urlChanged = (incoming.icsUrl || '') !== (current.icsUrl || '');

      // РЎРѕС…СЂР°РЅСЏРµРј РІС…РѕРґСЏС‰РёРµ, РґРѕР±Р°РІР»РµРЅРЅС‹Рµ С‡РµСЂРµР· Apple Shortcuts / Antigravity РїРѕРєР° С‚РµР»РµС„РѕРЅ Р±С‹Р» РѕС„Р»Р°Р№РЅ
      const incomingIds = {};
      (incoming.inbox || []).forEach(function (i) {
        incomingIds[i.id] = true;
      });
      const preservedServerInbox = (current.inbox || []).filter(function (srvItem) {
        return (
          !incomingIds[srvItem.id] &&
          (srvItem.source === 'shortcut' || srvItem.source === 'agent') &&
          srvItem.createdAt > (incoming.updatedAt || '')
        );
      });

      incoming.inbox = preservedServerInbox.concat(incoming.inbox || []);
      incoming.revision = Math.max((current.revision || 1) + 1, incoming.revision || 1);
      incoming.updatedAt = new Date().toISOString();

      const icsInfo = getLessonsFromIcs(incoming.icsUrl, urlChanged);
      incoming.lessonsCache = icsInfo.lessons;
      incoming.lessonsUpdatedAt = icsInfo.updatedAt;

      writeDriveState(incoming);
      return jsonResponse({
        ok: true,
        revision: incoming.revision,
        lessons: icsInfo.lessons,
        lessonsUpdatedAt: icsInfo.updatedAt,
      });
    }

    return jsonResponse({ ok: false, error: 'РќРµРёР·РІРµСЃС‚РЅРѕРµ РґРµР№СЃС‚РІРёРµ' });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Р—Р°РіСЂСѓР¶Р°РµС‚ Рё РїР°СЂСЃРёС‚ iCloud .ics РЅР° 16 РґРЅРµР№ РІРїРµСЂС‘Рґ (СЃ РєСЌС€РёСЂРѕРІР°РЅРёРµРј РЅР° 15 РјРёРЅСѓС‚).
 */
function getLessonsFromIcs(icsUrl, forceRefresh) {
  if (!icsUrl || typeof icsUrl !== 'string' || !icsUrl.trim()) {
    return { lessons: [], updatedAt: new Date().toISOString() };
  }
  const cleanUrl = icsUrl.trim().replace(/^webcal:\/\//i, 'https://');
  const cache = CacheService.getScriptCache();
  const cacheKey = 'ics_v1_' + Utilities.base64EncodeWebSafe(cleanUrl).slice(0, 80);

  if (!forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }
  }

  const resp = UrlFetchApp.fetch(cleanUrl, { muteHttpExceptions: true, followRedirects: true });
  if (resp.getResponseCode() >= 400) {
    throw new Error('РќРµ СѓРґР°Р»РѕСЃСЊ Р·Р°РіСЂСѓР·РёС‚СЊ .ics: HTTP ' + resp.getResponseCode());
  }
  const icsText = resp.getContentText('UTF-8');
  const lessons = parseIcs16Days(icsText);
  const payload = { lessons: lessons, updatedAt: new Date().toISOString() };
  cache.put(cacheKey, JSON.stringify(payload), ICS_CACHE_SECONDS);
  return payload;
}

function fmtISO(d) {
  return Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');
}

function fmtHHMM(d) {
  return Utilities.formatDate(d, TIMEZONE, 'HH:mm');
}

function parseIcsDt(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const yr = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const dy = Number(m[3]);
  const hr = m[4] ? Number(m[4]) : 0;
  const mn = m[5] ? Number(m[5]) : 0;
  const sc = m[6] ? Number(m[6]) : 0;
  if (m[7] === 'Z') {
    return new Date(Date.UTC(yr, mo, dy, hr, mn, sc));
  }
  return new Date(yr, mo, dy, hr, mn, sc);
}

function parseIcs16Days(icsText) {
  if (!icsText || icsText.indexOf('BEGIN:VCALENDAR') === -1) return [];
  const normalized = icsText.replace(/\r+\n/g, '\n').replace(/\r/g, '\n');
  const unfolded = normalized.replace(/\n[ \t]/g, '');
  const lines = unfolded.split('\n');

  const events = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === 'BEGIN:VEVENT') {
      cur = { uid: '', summary: 'РџР°СЂР°', location: '', dtstart: '', dtend: '', rrule: '', exdates: [] };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (cur && cur.dtstart) events.push(cur);
      cur = null;
      continue;
    }
    if (!cur) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const left = line.slice(0, idx);
    const val = line.slice(idx + 1);
    const semi = left.indexOf(';');
    const prop = (semi === -1 ? left : left.slice(0, semi)).toUpperCase();

    if (prop === 'UID') cur.uid = val.trim();
    else if (prop === 'SUMMARY') cur.summary = val.replace(/\\,/g, ',').replace(/\\n/gi, ' ').trim();
    else if (prop === 'LOCATION') cur.location = val.replace(/\\,/g, ',').replace(/\\n/gi, ' ').trim();
    else if (prop === 'DTSTART') cur.dtstart = val.trim();
    else if (prop === 'DTEND') cur.dtend = val.trim();
    else if (prop === 'RRULE') cur.rrule = val.trim();
    else if (prop === 'EXDATE') {
      val.split(',').forEach(function (p) {
        const dt = parseIcsDt(p);
        if (dt) cur.exdates.push(fmtISO(dt));
      });
    }
  }

  const now = new Date();
  const winStartIso = fmtISO(now);
  const endWindow = new Date(now.getTime() + 16 * 86400000);
  const winEndIso = fmtISO(endWindow);
  const byDayMap = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  const out = [];

  events.forEach(function (ev) {
    if (ev.dtstart.indexOf('T') === -1) return;
    const sDt = parseIcsDt(ev.dtstart);
    if (!sDt) return;
    const eDt = ev.dtend ? parseIcsDt(ev.dtend) : new Date(sDt.getTime() + 90 * 60000);
    const dur = eDt && eDt > sDt ? eDt.getTime() - sDt.getTime() : 90 * 60000;
    const sHHMM = fmtHHMM(sDt);
    const eHHMM = fmtHHMM(new Date(sDt.getTime() + dur));

    if (!ev.rrule) {
      const dIso = fmtISO(sDt);
      if (dIso >= winStartIso && dIso <= winEndIso) {
        out.push({
          id: (ev.uid || ev.summary) + '-' + dIso + '-' + sHHMM,
          title: ev.summary,
          location: ev.location || undefined,
          date: dIso,
          startTime: sHHMM,
          endTime: eHHMM,
        });
      }
      return;
    }

    const parts = {};
    ev.rrule.split(';').forEach(function (kv) {
      const pair = kv.split('=');
      if (pair[0] && pair[1]) parts[pair[0].toUpperCase()] = pair[1].toUpperCase();
    });
    const freq = parts.FREQ;
    if (freq !== 'WEEKLY' && freq !== 'DAILY') return;
    const interval = Math.max(1, Number(parts.INTERVAL || '1'));
    const untilDt = parts.UNTIL ? parseIcsDt(parts.UNTIL) : null;
    const untilIso = untilDt ? fmtISO(untilDt) : '9999-12-31';
    const byDays = parts.BYDAY
      ? parts.BYDAY.split(',').map(function (d) {
          return byDayMap[d.slice(-2)];
        })
      : [sDt.getDay()];

    const originDay = new Date(sDt.getFullYear(), sDt.getMonth(), sDt.getDate());
    const originMon = new Date(originDay);
    originMon.setDate(originMon.getDate() - ((originDay.getDay() + 6) % 7));

    for (let d = 0; d <= 16; d++) {
      const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate() + d);
      const curIso = fmtISO(cursor);
      if (cursor < originDay || curIso > untilIso) continue;
      let hit = false;
      if (freq === 'DAILY') {
        const diffD = Math.round((cursor.getTime() - originDay.getTime()) / 86400000);
        hit = diffD >= 0 && diffD % interval === 0;
      } else if (byDays.indexOf(cursor.getDay()) !== -1) {
        const curMon = new Date(cursor);
        curMon.setDate(curMon.getDate() - ((cursor.getDay() + 6) % 7));
        const diffW = Math.round((curMon.getTime() - originMon.getTime()) / (7 * 86400000));
        hit = diffW >= 0 && diffW % interval === 0;
      }
      if (hit && ev.exdates.indexOf(curIso) === -1) {
        out.push({
          id: (ev.uid || ev.summary) + '-' + curIso + '-' + sHHMM,
          title: ev.summary,
          location: ev.location || undefined,
          date: curIso,
          startTime: sHHMM,
          endTime: eHHMM,
        });
      }
    }
  });

  out.sort(function (a, b) {
    return a.date === b.date ? a.startTime.localeCompare(b.startTime) : a.date.localeCompare(b.date);
  });
  return out;
}
