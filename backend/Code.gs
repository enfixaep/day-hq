/**
 * РЁС‚Р°Р± РґРЅСЏ (Day HQ) вЂ” РћР±Р»Р°С‡РЅС‹Р№ РјРѕСЃС‚ Google Apps Script + Telegram-Р±РѕС‚ 24/7
 * 1. Р§РёС‚Р°РµС‚ Рё Р°С‚РѕРјР°СЂРЅРѕ РѕР±РЅРѕРІР»СЏРµС‚ hq-state.json РЅР° Google Р”РёСЃРєРµ
 * 2. РќР° СЃС‚РѕСЂРѕРЅРµ СЃРµСЂРІРµСЂР° РїР°СЂСЃРёС‚ iCloud .ics (webcal://) Р±РµР· РѕС€РёР±РѕРє CORS (РєСЌС€ 15 РјРёРЅ)
 * 3. РџСЂРёРЅРёРјР°РµС‚ РІРµР±С…СѓРєРё РёР· Apple Shortcuts (action: "inbox.add")
 * 4. Р”РІСѓСЃС‚РѕСЂРѕРЅРЅРёР№ Telegram-Р±РѕС‚ (СЂР°Р±РѕС‚Р°РµС‚ 24/7 РІ РѕР±Р»Р°РєРµ Google, РґР°Р¶Рµ РєРѕРіРґР° РџРљ РІС‹РєР»СЋС‡РµРЅ!):
 *    - Р›СЋР±РѕРµ СЃРѕРѕР±С‰РµРЅРёРµ Р±РѕС‚Сѓ -> РјРіРЅРѕРІРµРЅРЅРѕ РїР°РґР°РµС‚ РІРѕ В«Р’С…РѕРґСЏС‰РёРµВ» PWA (СЃ РїСЂРµС„РёРєСЃРѕРј "! " -> СЃСЂР°Р·Сѓ РІ СЃР»РѕС‚ РЅР° РЎРµРіРѕРґРЅСЏ)
 *    - /today Рё /habits -> РїР»Р°РЅ РґРЅСЏ Рё РёРЅС‚РµСЂР°РєС‚РёРІРЅС‹Рµ inline-РєРЅРѕРїРєРё РѕС‚РјРµС‚РєРё РїСЂРёРІС‹С‡РµРє РїСЂСЏРјРѕ РІ Telegram
 *    - РђРІС‚Рѕ-РЅР°РїРѕРјРёРЅР°Р»РєРё Р·Р° ~15 РјРёРЅСѓС‚ РґРѕ РЅР°С‡Р°Р»Р° РєР°Р¶РґРѕРіРѕ СЃР»РѕС‚Р° Р·Р°РґР°С‡Рё
 *    - Р’РµС‡РµСЂРЅСЏСЏ РЅР°РїРѕРјРёРЅР°Р»РєР° РІ 21:30 РѕС‚РјРµС‚РёС‚СЊ РїСЂРёРІС‹С‡РєРё (СЃ РєРЅРѕРїРєР°РјРё РІ 1 С‚Р°Рї)
 */

// 1. ID С„Р°Р№Р»Р° hq-state.json РЅР° Google Р”РёСЃРєРµ:
const STATE_FILE_ID = 'YOUR_GOOGLE_DRIVE_STATE_FILE_ID';

// 2. Р’Р°С€ СЃРµРєСЂРµС‚РЅС‹Р№ РїР°СЂРѕР»СЊ/РєР»СЋС‡ РґР»СЏ PWA РЅР° iPhone Рё Apple Shortcuts:
const SECRET_KEY = 'CHANGE_ME_TO_YOUR_SECRET_PIN';

// 3. РќР°СЃС‚СЂРѕР№РєРё Telegram-Р±РѕС‚Р° (РѕС‚ @BotFather):
const TELEGRAM_BOT_TOKEN = ''; // РЅР°РїСЂРёРјРµСЂ: '123456789:AAH...'
const TELEGRAM_CHAT_ID = '';   // РІР°С€ С‡РёСЃР»РѕРІРѕР№ chat_id (РЅР°РїРёС€РёС‚Рµ Р±РѕС‚Сѓ /id РїРѕСЃР»Рµ РґРµРїР»РѕСЏ, С‡С‚РѕР±С‹ СѓР·РЅР°С‚СЊ РµРіРѕ, Р·Р°С‚РµРј РІРїРёС€РёС‚Рµ СЃСЋРґР°)
const WEB_APP_URL = '';        // URL СЌС‚РѕРіРѕ РІРµР±-РїСЂРёР»РѕР¶РµРЅРёСЏ (.../exec) вЂ” РЅСѓР¶РµРЅ С‚РѕР»СЊРєРѕ РґР»СЏ С„СѓРЅРєС†РёРё setupTelegramAndTriggers()

const TIMEZONE = 'Asia/Qyzylorda'; // РљР°СЂР°РіР°РЅРґР° (UTC+5)
const ICS_CACHE_SECONDS = 900;     // 15 РјРёРЅСѓС‚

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
  return JSON.parse(file.getBlob().getDataAsString('UTF-8'));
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
  const params = (e && e.parameter) || {};
  const rawBody = (e && e.postData && e.postData.contents) || '{}';
  let body = {};
  try {
    body = JSON.parse(rawBody);
  } catch (_) {
    return jsonResponse({ ok: false, error: 'Invalid JSON' });
  }

  // --- Р’РµС‚РєР° Рђ: Р’РµР±С…СѓРє РѕС‚ Telegram (update_id РїСЂРёСЃСѓС‚СЃС‚РІСѓРµС‚) ---
  if (typeof body.update_id === 'number' && TELEGRAM_BOT_TOKEN) {
    const expectedTgSecret = Utilities.base64EncodeWebSafe(TELEGRAM_BOT_TOKEN).slice(0, 20);
    if (params.tg === expectedTgSecret) {
      handleTelegramUpdate(body);
      return jsonResponse({ ok: true });
    }
  }

  // --- Р’РµС‚РєР° Р‘: Р—Р°РїСЂРѕСЃС‹ РѕС‚ PWA Рё Apple Shortcuts ---
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    if (!checkKey(body.key)) {
      return jsonResponse({ ok: false, error: 'РќРµРІРµСЂРЅС‹Р№ СЃРµРєСЂРµС‚РЅС‹Р№ РєР»СЋС‡' });
    }
    const current = readDriveState();

    // 1. Р’РµР±С…СѓРє Apple Shortcuts
    if (body.action === 'inbox.add') {
      const text = String(body.text || '').trim();
      if (!text) return jsonResponse({ ok: false, error: 'РџСѓСЃС‚РѕР№ С‚РµРєСЃС‚ Р·Р°РґР°С‡Рё' });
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

    // 2. РЎРёРЅС…СЂРѕРЅРёР·Р°С†РёСЏ СЃРѕСЃС‚РѕСЏРЅРёСЏ РёР· PWA
    if (body.action === 'push' && body.state) {
      const incoming = body.state;
      const urlChanged = (incoming.icsUrl || '') !== (current.icsUrl || '');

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

// ============================================================================
// TELEGRAM BOT & 24/7 REMINDER TRIGGERS
// ============================================================================

/**
 * Р—Р°РїСѓСЃС‚РёС‚Рµ СЌС‚Сѓ С„СѓРЅРєС†РёСЋ РћР”РРќ Р РђР— РІСЂСѓС‡РЅСѓСЋ РІ СЂРµРґР°РєС‚РѕСЂРµ Apps Script (Р’С‹РїРѕР»РЅРёС‚СЊ -> setupTelegramAndTriggers)
 * РїРѕСЃР»Рµ С‚РѕРіРѕ, РєР°Рє Р·Р°РїРѕР»РЅРёС‚Рµ TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID Рё WEB_APP_URL.
 */
function setupTelegramAndTriggers() {
  if (!TELEGRAM_BOT_TOKEN || !WEB_APP_URL) {
    throw new Error('Р—Р°РїРѕР»РЅРёС‚Рµ TELEGRAM_BOT_TOKEN Рё WEB_APP_URL РІРІРµСЂС…Сѓ Code.gs РїРµСЂРµРґ Р·Р°РїСѓСЃРєРѕРј.');
  }
  const tgSecret = Utilities.base64EncodeWebSafe(TELEGRAM_BOT_TOKEN).slice(0, 20);
  const hookUrl = WEB_APP_URL.trim() + '?tg=' + encodeURIComponent(tgSecret);

  tgApi('setWebhook', { url: hookUrl });
  tgApi('setMyCommands', {
    commands: [
      { command: 'today', description: 'РџР»Р°РЅ Рё РїР°СЂС‹ РЅР° СЃРµРіРѕРґРЅСЏ' },
      { command: 'habits', description: 'РћС‚РјРµС‚РёС‚СЊ РїСЂРёРІС‹С‡РєРё РєРЅРѕРїРєР°РјРё' },
      { command: 'inbox', description: 'РџРѕРєР°Р·Р°С‚СЊ РЅРµСЂР°Р·РѕР±СЂР°РЅРЅС‹Рµ РІС…РѕРґСЏС‰РёРµ' },
      { command: 'id', description: 'РџРѕРєР°Р·Р°С‚СЊ РјРѕР№ chat_id' },
    ],
  });

  // РџРµСЂРµСЃРѕР·РґР°С‘Рј С‚СЂРёРіРіРµСЂС‹ Р±РµР· РґСѓР±Р»РµР№
  ScriptApp.getProjectTriggers().forEach(function (t) {
    const fn = t.getHandlerFunction();
    if (fn === 'checkUpcomingSlotsTrigger' || fn === 'eveningHabitsReminderTrigger' || fn === 'morningSummaryFallbackTrigger') {
      ScriptApp.deleteTrigger(t);
    }
  });

  // 1) РљР°Р¶РґС‹Рµ 5 РјРёРЅСѓС‚ вЂ” РїСЂРѕРІРµСЂРєР° СЃР»РѕС‚РѕРІ, РґРѕ РєРѕС‚РѕСЂС‹С… РѕСЃС‚Р°Р»РѕСЃСЊ ~15 РјРёРЅСѓС‚
  ScriptApp.newTrigger('checkUpcomingSlotsTrigger').timeBased().everyMinutes(5).create();

  // 2) РљР°Р¶РґС‹Р№ РІРµС‡РµСЂ РІ 21:30 вЂ” РјСЏРіРєРѕРµ РЅР°РїРѕРјРёРЅР°РЅРёРµ СЃ РєРЅРѕРїРєР°РјРё РїСЂРёРІС‹С‡РµРє
  ScriptApp.newTrigger('eveningHabitsReminderTrigger')
    .timeBased()
    .inTimezone(TIMEZONE)
    .atHour(21)
    .nearMinute(30)
    .everyDays(1)
    .create();

  if (TELEGRAM_CHAT_ID) {
    tgSend(
      TELEGRAM_CHAT_ID,
      'вњ… *РЁС‚Р°Р± РґРЅСЏ РїРѕРґРєР»СЋС‡С‘РЅ Рє Telegram!*\n\n' +
        'вЂў РџСЂРѕСЃС‚Рѕ РЅР°РїРёС€Рё СЃСЋРґР° Р»СЋР±СѓСЋ РјС‹СЃР»СЊ вЂ” РѕРЅР° СЃСЂР°Р·Сѓ СѓР»РµС‚РёС‚ РІРѕ *Р’С…РѕРґСЏС‰РёРµ* PWA.\n' +
        'вЂў РќР°С‡РЅРё СЃРѕРѕР±С‰РµРЅРёРµ СЃ `! ` (РЅР°РїСЂРёРјРµСЂ, `! РџСЂРѕРІРµСЂРёС‚СЊ С‡РµСЂС‚С‘Р¶`) вЂ” Р·Р°РґР°С‡Р° СЃСЂР°Р·Сѓ РІСЃС‚Р°РЅРµС‚ РІ СЃРІРѕР±РѕРґРЅС‹Р№ СЃР»РѕС‚ *РЎРµРіРѕРґРЅСЏ*.\n' +
        'вЂў Р—Р° 15 РјРёРЅ РґРѕ РєР°Р¶РґРѕРіРѕ СЃР»РѕС‚Р° РїСЂРёРґС‘С‚ РЅР°РїРѕРјРёРЅР°РЅРёРµ, Р° РІ 21:30 вЂ” РєРЅРѕРїРєРё РїСЂРёРІС‹С‡РµРє.',
      null
    );
  }
}

function tgApi(method, payload) {
  if (!TELEGRAM_BOT_TOKEN) return null;
  const url = 'https://api.telegram.org/bot' + TELEGRAM_BOT_TOKEN + '/' + method;
  const resp = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  return JSON.parse(resp.getContentText('UTF-8'));
}

function tgSend(chatId, text, replyMarkup) {
  const payload = {
    chat_id: chatId,
    text: text,
    parse_mode: 'Markdown',
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  return tgApi('sendMessage', payload);
}

function buildHabitsKeyboard(state, todayIso) {
  const doneIds = (state.habitLogs && state.habitLogs[todayIso]) || [];
  const habits = (state.habits || []).filter(function (h) {
    return !h.hidden;
  });

  // РЎС‡РёС‚Р°РµРј РїСЂРѕРіСЂРµСЃСЃ Р·Р° РїРѕСЃР»РµРґРЅРёРµ 7 РґРЅРµР№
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
    const suffix = h.frequency === 'weekly' ? ' (' + c7 + '/' + h.targetPerWeek + ')' : ' (' + c7 + '/7)';
    return [
      {
        text: (isDone ? 'вњ… ' : 'в¬њ ') + h.title + suffix,
        callback_data: 'hab:' + h.id,
      },
    ];
  });
  return { inline_keyboard: inline_keyboard };
}

function detectTag(text) {
  const low = text.toLowerCase();
  if (low.indexOf('#Р·Р°Р»') !== -1 || low.indexOf('С‚СЂРµРЅРёСЂРѕРІ') !== -1) return 'Р—Р°Р»';
  if (low.indexOf('#Р»РёС‡РЅРѕРµ') !== -1) return 'Р›РёС‡РЅРѕРµ';
  if (low.indexOf('#Р±С‹С‚') !== -1 || low.indexOf('РєСѓРїРёС‚СЊ') !== -1) return 'Р‘С‹С‚';
  return 'РЈС‡С‘Р±Р°';
}

function handleTelegramUpdate(upd) {
  // 1) РќР°Р¶Р°С‚РёРµ inline-РєРЅРѕРїРєРё РїСЂРёРІС‹С‡РєРё
  if (upd.callback_query) {
    const cb = upd.callback_query;
    const chatId = String(cb.message.chat.id);
    if (TELEGRAM_CHAT_ID && chatId !== String(TELEGRAM_CHAT_ID)) return;

    const data = String(cb.data || '');
    if (data.indexOf('hab:') === 0) {
      const habitId = data.slice(4);
      const lock = LockService.getScriptLock();
      lock.waitLock(10000);
      try {
        const state = readDriveState();
        const todayIso = fmtISO(new Date());
        state.habitLogs = state.habitLogs || {};
        const cur = state.habitLogs[todayIso] || [];
        const idx = cur.indexOf(habitId);
        if (idx === -1) cur.push(habitId);
        else cur.splice(idx, 1);
        state.habitLogs[todayIso] = cur;
        state.revision = (state.revision || 1) + 1;
        state.updatedAt = new Date().toISOString();
        writeDriveState(state);

        tgApi('editMessageReplyMarkup', {
          chat_id: chatId,
          message_id: cb.message.message_id,
          reply_markup: buildHabitsKeyboard(state, todayIso),
        });
        tgApi('answerCallbackQuery', { callback_query_id: cb.id, text: 'РЎРѕС…СЂР°РЅРµРЅРѕ РІ РЁС‚Р°Р± РґРЅСЏ' });
      } finally {
        lock.releaseLock();
      }
    }
    return;
  }

  // 2) РћР±С‹С‡РЅРѕРµ С‚РµРєСЃС‚РѕРІРѕРµ СЃРѕРѕР±С‰РµРЅРёРµ / РєРѕРјР°РЅРґР°
  const msg = upd.message;
  if (!msg || !msg.text) return;
  const chatId = String(msg.chat.id);
  const text = String(msg.text).trim();

  if (text === '/id' || (!TELEGRAM_CHAT_ID && text === '/start')) {
    tgSend(chatId, 'Р’Р°С€ `TELEGRAM_CHAT_ID`: `' + chatId + '`\nР’РїРёС€РёС‚Рµ РµРіРѕ РІ `Code.gs` Рё Р·Р°РїСѓСЃС‚РёС‚Рµ `setupTelegramAndTriggers()`.', null);
    return;
  }

  if (TELEGRAM_CHAT_ID && chatId !== String(TELEGRAM_CHAT_ID)) {
    return; // Р—Р°С‰РёС‚Р°: С‡СѓР¶РёРµ Р°РєРєР°СѓРЅС‚С‹ РёРіРЅРѕСЂРёСЂСѓСЋС‚СЃСЏ
  }

  const todayIso = fmtISO(new Date());

  if (text === '/start' || text === '/today') {
    const state = readDriveState();
    const lessons = getLessonsFromIcs(state.icsUrl, false).lessons.filter(function (l) {
      return l.date === todayIso;
    });
    const tasks = (state.tasks || []).filter(function (t) {
      return t.date === todayIso;
    });
    const lines = ['рџ“‹ *РЁС‚Р°Р± РґРЅСЏ вЂ” ' + todayIso + '*'];
    if (lessons.length) {
      lines.push('\n*РџР°СЂС‹:*');
      lessons.forEach(function (l) {
        lines.push('вЂў `' + l.startTime + 'вЂ“' + l.endTime + '` ' + l.title);
      });
    }
    lines.push('\n*РЎР»РѕС‚С‹ Р·Р°РґР°С‡:*');
    if (!tasks.length) {
      lines.push('РќР° СЃРµРіРѕРґРЅСЏ СЃР»РѕС‚РѕРІ РїРѕРєР° РЅРµС‚.');
    } else {
      tasks.forEach(function (t) {
        lines.push((t.done ? 'вњ… ' : 'в¬њ ') + (t.startTime ? '`' + t.startTime + '` ' : '') + t.title);
      });
    }
    lines.push('\nР’С…РѕРґСЏС‰РёС… РЅРµ СЂР°Р·РѕР±СЂР°РЅРѕ: *' + ((state.inbox || []).length) + '*');
    tgSend(chatId, lines.join('\n'), null);
    return;
  }

  if (text === '/habits') {
    const state = readDriveState();
    tgSend(chatId, 'рџЋЇ *РџСЂРёРІС‹С‡РєРё РЅР° СЃРµРіРѕРґРЅСЏ (' + todayIso + ')*\nРќР°Р¶РјРё РєРЅРѕРїРєСѓ, С‡С‚РѕР±С‹ РѕС‚РјРµС‚РёС‚СЊ:', buildHabitsKeyboard(state, todayIso));
    return;
  }

  if (text === '/inbox') {
    const state = readDriveState();
    const inb = state.inbox || [];
    if (!inb.length) {
      tgSend(chatId, 'Р’С…РѕРґСЏС‰РёРµ С‡РёСЃС‚С‹ вњЁ', null);
      return;
    }
    const lines = ['рџ“Ґ *Р’С…РѕРґСЏС‰РёРµ (' + inb.length + '):*'];
    inb.slice(0, 15).forEach(function (i) {
      lines.push('вЂў ' + i.text);
    });
    tgSend(chatId, lines.join('\n'), null);
    return;
  }

  // Р—Р°РїРёСЃСЊ РЅРѕРІРѕР№ Р·Р°РґР°С‡Рё РёР· С‚РµРєСЃС‚Р°
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const state = readDriveState();
    const directToday = text.indexOf('! ') === 0 || text.indexOf('/addtoday ') === 0;
    const cleanText = directToday ? text.replace(/^(! |\/addtoday )/, '').trim() : text;
    if (!cleanText) return;
    const tag = detectTag(cleanText);

    if (directToday) {
      const task = {
        id: 'tsk-tg-' + new Date().getTime().toString(36),
        title: cleanText,
        tag: tag,
        date: todayIso,
        done: false,
        subtasks: [],
        createdAt: new Date().toISOString(),
      };
      state.tasks = (state.tasks || []).concat([task]);
      state.revision = (state.revision || 1) + 1;
      state.updatedAt = new Date().toISOString();
      writeDriveState(state);
      tgSend(chatId, 'рџ“Њ РџРѕСЃС‚Р°РІР»РµРЅРѕ РЅР° *РЎРµРіРѕРґРЅСЏ* [' + tag + ']:\n' + cleanText, null);
    } else {
      const item = {
        id: 'inb-tg-' + new Date().getTime().toString(36),
        text: cleanText,
        tag: tag,
        createdAt: new Date().toISOString(),
        source: 'shortcut',
      };
      state.inbox = [item].concat(state.inbox || []);
      state.revision = (state.revision || 1) + 1;
      state.updatedAt = new Date().toISOString();
      writeDriveState(state);
      tgSend(chatId, 'рџ“Ґ Р’Рѕ *Р’С…РѕРґСЏС‰РёРµ* [' + tag + ']:\n' + cleanText, null);
    }
  } finally {
    lock.releaseLock();
  }
}

/**
 * РўСЂРёРіРіРµСЂ РєР°Р¶РґС‹Рµ 5 РјРёРЅСѓС‚: РїСЂРёСЃС‹Р»Р°РµС‚ РїСѓС€ Р·Р° 10вЂ“18 РјРёРЅСѓС‚ РґРѕ РЅР°С‡Р°Р»Р° Р·Р°РїР»Р°РЅРёСЂРѕРІР°РЅРЅРѕРіРѕ СЃР»РѕС‚Р° Р·Р°РґР°С‡Рё.
 */
function checkUpcomingSlotsTrigger() {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const now = new Date();
  const todayIso = fmtISO(now);
  const nowHHMM = fmtHHMM(now);
  const partsNow = nowHHMM.split(':');
  const nowMins = Number(partsNow[0]) * 60 + Number(partsNow[1]);

  const state = readDriveState();
  const props = PropertiesService.getScriptProperties();

  (state.tasks || []).forEach(function (t) {
    if (t.date !== todayIso || t.done || !t.startTime) return;
    const sp = String(t.startTime).split(':');
    if (sp.length < 2) return;
    const startMins = Number(sp[0]) * 60 + Number(sp[1]);
    const diff = startMins - nowMins;

    if (diff >= 10 && diff <= 18) {
      const sentKey = 'rem_' + todayIso + '_' + t.id + '_' + t.startTime;
      if (!props.getProperty(sentKey)) {
        props.setProperty(sentKey, '1');
        tgSend(
          TELEGRAM_CHAT_ID,
          'вЏ° *Р§РµСЂРµР· ' + diff + ' РјРёРЅ (' + t.startTime + (t.endTime ? 'вЂ“' + t.endTime : '') + ')*\n' +
            t.title + ' В· _' + (t.tag || 'РЈС‡С‘Р±Р°') + '_',
          null
        );
      }
    }
  });
}

/**
 * РўСЂРёРіРіРµСЂ РІ 21:30: РјСЏРіРєРѕРµ РЅР°РїРѕРјРёРЅР°РЅРёРµ РѕС‚РјРµС‚РёС‚СЊ РїСЂРёРІС‹С‡РєРё Рё Р·Р°РєСЂС‹С‚СЊ РґРµРЅСЊ РїРµСЂРµРґ РІРµС‡РµСЂРЅРёРј РїРµСЂРµРЅРѕСЃРѕРј РІ 22:00.
 */
function eveningHabitsReminderTrigger() {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const state = readDriveState();
  const todayIso = fmtISO(new Date());
  const openTasks = (state.tasks || []).filter(function (t) {
    return t.date === todayIso && !t.done;
  });

  const header =
    'рџЊ™ *Р’РµС‡РµСЂРЅРёР№ С‡РµРє-РёРЅ (21:30)*\n' +
    (openTasks.length
      ? 'РћС‚РєСЂС‹С‚С‹С… СЃР»РѕС‚РѕРІ РЅР° СЃРµРіРѕРґРЅСЏ: *' + openTasks.length + '* (РІ 22:00 РЅРµРІС‹РїРѕР»РЅРµРЅРЅС‹Рµ РїРµСЂРµРЅРµСЃСѓС‚СЃСЏ РЅР° Р·Р°РІС‚СЂР°).\n\n'
      : 'Р’СЃРµ СЃР»РѕС‚С‹ РЅР° СЃРµРіРѕРґРЅСЏ Р·Р°РєСЂС‹С‚С‹! рџ‘Џ\n\n') +
    'РћС‚РјРµС‚СЊ РїСЂРёРІС‹С‡РєРё Р·Р° РґРµРЅСЊ РѕРґРЅРёРј РЅР°Р¶Р°С‚РёРµРј:';

  tgSend(TELEGRAM_CHAT_ID, header, buildHabitsKeyboard(state, todayIso));
}

// ============================================================================
// РџРђР РЎР•Р  Р РђРЎРџРРЎРђРќРРЇ РџРђР  iCloud (.ics)
// ============================================================================

function getLessonsFromIcs(icsUrl, forceRefresh) {
  if (!icsUrl || typeof icsUrl !== 'string' || !icsUrl.trim()) {
    return { lessons: [], updatedAt: new Date().toISOString() };
  }
  const cleanUrl = icsUrl.trim().replace(/^webcal:\/\//i, 'https://');
  const cache = CacheService.getScriptCache();
  const cacheKey = 'ics_v1_' + Utilities.base64EncodeWebSafe(cleanUrl).slice(0, 80);

  if (!forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached) return JSON.parse(cached);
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
