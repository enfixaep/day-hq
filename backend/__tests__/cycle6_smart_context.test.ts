import { describe, expect, it } from 'vitest';
import { createGasEnv } from './helpers/gasEnv';
import { parseNaturalRussianTask } from '../../src/lib/nlp';

describe('Cycle 6 — Smart Contextual Time Understanding & Smarter Telegram Bot (v18)', () => {
  const NIGHT_NOW_ISO = '2026-12-29T22:32:00+05:00'; // 22:32 in Asia/Qyzylorda
  const NIGHT_NOW = new Date(NIGHT_NOW_ISO);

  const AFTERNOON_NOW_ISO = '2026-12-29T15:00:00+05:00'; // 15:00 in Asia/Qyzylorda
  const AFTERNOON_NOW = new Date(AFTERNOON_NOW_ISO);

  const MORNING_NOW_ISO = '2026-12-29T10:00:00+05:00'; // 10:00 in Asia/Qyzylorda
  const MORNING_NOW = new Date(MORNING_NOW_ISO);

  const MIDDAY_NOW_ISO = '2026-12-29T14:10:00+05:00'; // 14:10 in Asia/Qyzylorda
  const MIDDAY_NOW = new Date(MIDDAY_NOW_ISO);

  describe('Exact screenshot reproducer (22:32 -> "с 10 до 12" means 22:00–23:59, not 10:00–12:00)', () => {
    it('parses "сейчас я играю в пабг с владом с 10 до 12 наверное" as 22:00–23:59 in TS and GAS', () => {
      const msg = 'сейчас я играю в пабг с владом с 10 до 12 наверное';
      const tsRes = parseNaturalRussianTask(msg, NIGHT_NOW_ISO);
      const env = createGasEnv({ now: NIGHT_NOW.getTime() });
      const gasRes = env.ctx.parseRussianItem(msg, NIGHT_NOW_ISO, NIGHT_NOW);

      expect(tsRes.startTime).toBe('22:00');
      expect(tsRes.endTime).toBe('23:59');
      expect(gasRes.startTime).toBe('22:00');
      expect(gasRes.endTime).toBe('23:59');
      expect(gasRes.title.toLowerCase()).not.toContain('с 10 до 12');
      expect(gasRes.title.toLowerCase()).not.toContain('наверное');
      expect(gasRes.title.toLowerCase()).not.toMatch(/^сейчас\s/);
      expect(gasRes.title.toLowerCase()).toContain('пабг');
    });
  });

  describe('Conversational Russian AM/PM disambiguation across times of day', () => {
    it('maps "в 7" and "с 7 до 9" at 15:00 to evening 19:00–20:00 and 19:00–21:00', () => {
      const env = createGasEnv({ now: AFTERNOON_NOW.getTime() });

      const ts1 = parseNaturalRussianTask('сходить в зал в 7', AFTERNOON_NOW_ISO);
      const g1 = env.ctx.parseRussianItem('сходить в зал в 7', AFTERNOON_NOW_ISO, AFTERNOON_NOW);
      expect(ts1.startTime).toBe('19:00');
      expect(ts1.endTime).toBe('20:00');
      expect(g1.startTime).toBe('19:00');
      expect(g1.endTime).toBe('20:00');

      const ts2 = parseNaturalRussianTask('встреча с 7 до 9', AFTERNOON_NOW_ISO);
      const g2 = env.ctx.parseRussianItem('встреча с 7 до 9', AFTERNOON_NOW_ISO, AFTERNOON_NOW);
      expect(ts2.startTime).toBe('19:00');
      expect(ts2.endTime).toBe('21:00');
      expect(g2.startTime).toBe('19:00');
      expect(g2.endTime).toBe('21:00');
    });

    it('maps "с 2 до 4" and "в 3 созвон" at 10:00 to afternoon 14:00–16:00 and 15:00–16:00', () => {
      const env = createGasEnv({ now: MORNING_NOW.getTime() });

      const ts1 = parseNaturalRussianTask('встреча с 2 до 4', MORNING_NOW_ISO);
      const g1 = env.ctx.parseRussianItem('встреча с 2 до 4', MORNING_NOW_ISO, MORNING_NOW);
      expect(ts1.startTime).toBe('14:00');
      expect(ts1.endTime).toBe('16:00');
      expect(g1.startTime).toBe('14:00');
      expect(g1.endTime).toBe('16:00');

      const ts2 = parseNaturalRussianTask('в 3 созвон', MORNING_NOW_ISO);
      const g2 = env.ctx.parseRussianItem('в 3 созвон', MORNING_NOW_ISO, MORNING_NOW);
      expect(ts2.startTime).toBe('15:00');
      expect(ts2.endTime).toBe('16:00');
      expect(g2.startTime).toBe('15:00');
      expect(g2.endTime).toBe('16:00');
    });

    it('keeps "завтра с 10 до 12" as morning 10:00–12:00, and respects explicit "вечером", "утром", and leading "09:"', () => {
      const envNight = createGasEnv({ now: NIGHT_NOW.getTime() });
      const tsTom = parseNaturalRussianTask('завтра с 10 до 12', NIGHT_NOW_ISO);
      const gTom = envNight.ctx.parseRussianItem('завтра с 10 до 12', NIGHT_NOW_ISO, NIGHT_NOW);
      expect(tsTom.startTime).toBe('10:00');
      expect(tsTom.endTime).toBe('12:00');
      expect(gTom.startTime).toBe('10:00');
      expect(gTom.endTime).toBe('12:00');

      const tsEve = parseNaturalRussianTask('завтра вечером с 8 до 10', NIGHT_NOW_ISO);
      const gEve = envNight.ctx.parseRussianItem('завтра вечером с 8 до 10', NIGHT_NOW_ISO, NIGHT_NOW);
      expect(tsEve.startTime).toBe('20:00');
      expect(tsEve.endTime).toBe('22:00');
      expect(gEve.startTime).toBe('20:00');
      expect(gEve.endTime).toBe('22:00');

      const envAft = createGasEnv({ now: AFTERNOON_NOW.getTime() });
      expect(parseNaturalRussianTask('утром в 9', AFTERNOON_NOW_ISO).startTime).toBe('09:00');
      expect(envAft.ctx.parseRussianItem('утром в 9', AFTERNOON_NOW_ISO, AFTERNOON_NOW).startTime).toBe('09:00');
      expect(parseNaturalRussianTask('в 09:00', AFTERNOON_NOW_ISO).startTime).toBe('09:00');
      expect(envAft.ctx.parseRussianItem('в 09:00', AFTERNOON_NOW_ISO, AFTERNOON_NOW).startTime).toBe('09:00');
    });
  });

  describe('Relative time expressions ("через ...", "сейчас ... на 2 часа")', () => {
    it('resolves relative offsets and explicit durations accurately at 14:10', () => {
      const env = createGasEnv({ now: MIDDAY_NOW.getTime() });

      const ts1 = parseNaturalRussianTask('созвон через 30 минут', MIDDAY_NOW_ISO);
      const g1 = env.ctx.parseRussianItem('созвон через 30 минут', MIDDAY_NOW_ISO, MIDDAY_NOW);
      expect([ts1.startTime, ts1.endTime]).toEqual(['14:40', '15:40']);
      expect([g1.startTime, g1.endTime]).toEqual(['14:40', '15:40']);

      const ts2 = parseNaturalRussianTask('прогулка через полчаса на 2 часа', MIDDAY_NOW_ISO);
      const g2 = env.ctx.parseRussianItem('прогулка через полчаса на 2 часа', MIDDAY_NOW_ISO, MIDDAY_NOW);
      expect([ts2.startTime, ts2.endTime]).toEqual(['14:40', '16:40']);
      expect([g2.startTime, g2.endTime]).toEqual(['14:40', '16:40']);

      const ts3 = parseNaturalRussianTask('чай через час', MIDDAY_NOW_ISO);
      const g3 = env.ctx.parseRussianItem('чай через час', MIDDAY_NOW_ISO, MIDDAY_NOW);
      expect([ts3.startTime, ts3.endTime]).toEqual(['15:10', '16:10']);
      expect([g3.startTime, g3.endTime]).toEqual(['15:10', '16:10']);

      const ts4 = parseNaturalRussianTask('сейчас рисую макет на 2 часа', MIDDAY_NOW_ISO);
      const g4 = env.ctx.parseRussianItem('сейчас рисую макет на 2 часа', MIDDAY_NOW_ISO, MIDDAY_NOW);
      expect([ts4.startTime, ts4.endTime]).toEqual(['14:10', '16:10']);
      expect([g4.startTime, g4.endTime]).toEqual(['14:10', '16:10']);
    });
  });

  describe('GAS Gemini payload, diagnostics (402), Q&A reply, and post-AI sanity guard', () => {
    it('does not send deprecated temperature and includes time-of-day rules + dialog history in prompt', () => {
      let capturedBody: any = null;
      const env = createGasEnv({
        now: NIGHT_NOW.getTime(),
        onFetch: (url, opts) => {
          if (url.includes('generativelanguage.googleapis.com')) {
            capturedBody = JSON.parse(opts.payload || '{}');
            return {
              code: 200,
              body: JSON.stringify({
                candidates: [
                  {
                    content: {
                      parts: [{ text: JSON.stringify({ items: [], reply: 'Завтра ты свободен с 14:00 до 18:00.' }) }],
                    },
                  },
                ],
              }),
            };
          }
          return null;
        },
      });

      const res = env.ctx.classifyWithGemini(
        env.cfg,
        'когда я завтра свободен?',
        null,
        null,
        NIGHT_NOW,
        '',
        '',
        '',
        '',
        '',
        'Пользователь: привет\nБот: готов помочь'
      );

      expect(capturedBody).not.toBeNull();
      expect(capturedBody.generationConfig.temperature).toBeUndefined();
      const promptText = capturedBody.contents[0].parts[0].text;
      expect(promptText).toContain('вечер');
      expect(promptText).toContain('22:00');
      expect(promptText).toContain('привет');
      expect(res.reply).toBe('Завтра ты свободен с 14:00 до 18:00.');
    });

    it('sends Gemini Q&A reply directly in handleTelegramUpdate without creating a junk task', () => {
      const env = createGasEnv({
        now: NIGHT_NOW.getTime(),
        onFetch: (url) => {
          if (url.includes('generativelanguage.googleapis.com')) {
            return {
              code: 200,
              body: JSON.stringify({
                candidates: [
                  {
                    content: {
                      parts: [{ text: JSON.stringify({ items: [], reply: 'Завтра ты свободен с 14:00 до 18:00.' }) }],
                    },
                  },
                ],
              }),
            };
          }
          return null;
        },
      });

      env.ctx.handleTelegramUpdate(
        { update_id: 9901, message: { chat: { id: 99999 }, text: 'когда я завтра свободен?' } },
        env.cfg
      );
      expect(env.getState().tasks).toHaveLength(0);
      expect(env.getState().customEvents).toHaveLength(0);
      expect(env.tgCalls.some((c) => c.payload?.text?.includes('Завтра ты свободен с 14:00 до 18:00.'))).toBe(true);
    });

    it('records 402 diagnostics in health, falls back to 22:00–23:59, and appends throttled 402 notice in Telegram', () => {
      const env = createGasEnv({
        now: NIGHT_NOW.getTime(),
        onFetch: (url) => {
          if (url.includes('generativelanguage.googleapis.com')) {
            return {
              code: 402,
              body: JSON.stringify({ error: { code: 402, message: 'Your prepayment credits are depleted.' } }),
            };
          }
          return null;
        },
      });

      env.ctx.handleTelegramUpdate(
        { update_id: 9902, message: { chat: { id: 99999 }, text: 'сейчас я играю в пабг с владом с 10 до 12 наверное' } },
        env.cfg
      );

      expect(env.getState().customEvents).toHaveLength(1);
      expect(env.getState().customEvents[0].startTime).toBe('22:00');
      expect(env.getState().customEvents[0].endTime).toBe('23:59');
      expect(env.tgCalls.some((c) => String(c.payload?.text || '').includes('402'))).toBe(true);

      const health = JSON.parse(
        env.ctx.doPost({ postData: { contents: JSON.stringify({ action: 'health', key: env.cfg.secretKey }) } }).getContent()
      );
      expect(health.version).toBe(19);
      expect(health.buildId).toBe('dayhq-gas-v19-v3-hardened');
      expect(health.integrations.geminiDiag.code).toBe(402);

      // Second message within 6h should NOT repeat the 402 notice spam
      const tgBefore = env.tgCalls.length;
      env.ctx.handleTelegramUpdate(
        { update_id: 9903, message: { chat: { id: 99999 }, text: 'с 10 до 11 читаю' } },
        env.cfg
      );
      const newMsgs = env.tgCalls.slice(tgBefore).map((c) => String(c.payload?.text || '')).join('\n');
      expect(newMsgs).not.toContain('402');
    });

    it('post-AI guard normalizeContextualItemTime corrects 10:00–12:00 to 22:00–23:59 when now is 22:32', () => {
      const env = createGasEnv({ now: NIGHT_NOW.getTime() });
      const aiItem = {
        op: 'create',
        kind: 'event',
        title: 'Пабг с Владом',
        date: '2026-12-29',
        startTime: '10:00',
        endTime: '12:00',
      };
      env.ctx.normalizeContextualItemTime(aiItem, 'сейчас я играю в пабг с владом с 10 до 12 наверное', NIGHT_NOW);
      expect(aiItem.startTime).toBe('22:00');
      expect(aiItem.endTime).toBe('23:59');

      // Explicit morning or tomorrow MUST NOT be shifted
      const morningItem = { op: 'create', kind: 'event', title: 'Утро', date: '2026-12-29', startTime: '10:00', endTime: '12:00' };
      env.ctx.normalizeContextualItemTime(morningItem, 'утром с 10 до 12', NIGHT_NOW);
      expect(morningItem.startTime).toBe('10:00');

      const tomItem = { op: 'create', kind: 'event', title: 'Завтра', date: '2026-12-30', startTime: '10:00', endTime: '12:00' };
      env.ctx.normalizeContextualItemTime(tomItem, 'завтра с 10 до 12', NIGHT_NOW);
      expect(tomItem.startTime).toBe('10:00');
    });

    it('v19: uses 2 default models with per-model thinkingLevel (minimal/low), maxOutputTokens=1024, and stops on 200 OK', () => {
      const calls: Array<{ url: string; genCfg: Record<string, unknown> }> = [];
      const env = createGasEnv({
        now: NIGHT_NOW.getTime(),
        onFetch: (url, opts) => {
          if (url.includes('generativelanguage.googleapis.com')) {
            const body = JSON.parse(opts.payload || '{}');
            calls.push({ url, genCfg: body.generationConfig });
            if (calls.length === 1) {
              return { code: 429, body: JSON.stringify({ error: { code: 429, message: 'Quota' } }) };
            }
            return {
              code: 200,
              body: JSON.stringify({
                candidates: [{ content: { parts: [{ text: JSON.stringify({ items: [], reply: 'Ок!' }) }] } }],
              }),
            };
          }
          return null;
        },
      });

      const res = env.ctx.classifyWithGemini(env.cfg, 'привет', null, null, NIGHT_NOW, '', '', '', '', '', '');
      expect(res.reply).toBe('Ок!');
      expect(calls).toHaveLength(2);
      expect(calls[0].url).toContain('gemini-3.5-flash-lite');
      expect(calls[0].genCfg.maxOutputTokens).toBe(1024);
      expect((calls[0].genCfg.thinkingConfig as Record<string, unknown>)?.thinkingLevel).toBe('minimal');
      expect(calls[0].genCfg.temperature).toBeUndefined();
      expect(calls[1].url).toContain('gemini-3.8-flash');
      expect((calls[1].genCfg.thinkingConfig as Record<string, unknown>)?.thinkingLevel).toBe('low');

      // On HTTP 200 with empty items & null reply, MUST stop after 1 call (no fallback spam)
      let emptyCalls = 0;
      const env2 = createGasEnv({
        now: NIGHT_NOW.getTime(),
        onFetch: (url) => {
          if (url.includes('generativelanguage.googleapis.com')) {
            emptyCalls++;
            return {
              code: 200,
              body: JSON.stringify({
                candidates: [{ content: { parts: [{ text: JSON.stringify({ items: [], reply: null }) }] } }],
              }),
            };
          }
          return null;
        },
      });
      const res2 = env2.ctx.classifyWithGemini(env2.cfg, '...', null, null, NIGHT_NOW, '', '', '', '', '', '');
      expect(res2).toBeNull();
      expect(emptyCalls).toBe(1);
    });

    it('v19: buildMemoryContext caps at 40 facts and prioritizes query-matching facts', () => {
      const env = createGasEnv({ now: NIGHT_NOW.getTime() });
      const memory = Array.from({ length: 65 }, (_, i) => ({
        id: 'm' + i,
        category: 'people',
        key: i === 2 ? 'Влад' : 'Факт' + i,
        fact: i === 2 ? 'Друг по пабгу' : 'Обычный факт номер ' + i,
      }));
      const out = env.ctx.buildMemoryContext({ memory }, 'играю в пабг с владом');
      const lines = out.split('\n').filter(Boolean);
      expect(lines).toHaveLength(40);
      expect(lines[0]).toContain('Влад');
    });

    it('v19: processIncomingInstant works without preClassified (audioBase64 fix)', () => {
      const env = createGasEnv({
        now: NIGHT_NOW.getTime(),
        onFetch: (url) => {
          if (url.includes('generativelanguage.googleapis.com')) {
            return {
              code: 200,
              body: JSON.stringify({
                candidates: [{ content: { parts: [{ text: JSON.stringify({ items: [], reply: 'Принято' }) }] } }],
              }),
            };
          }
          return null;
        },
      });
      const res = env.ctx.processIncomingInstant(env.getState(), env.cfg, 'привет', null, null, 'TG', '', null, true);
      expect(res.usedAi).toBe(true);
      expect(res.reply).toBe('Принято');
    });

    it('v19: doPost config.setGeminiKey validates auth, updates config, clears diag, and never echoes key', () => {
      const env = createGasEnv({ now: NIGHT_NOW.getTime() });
      const bad = JSON.parse(
        env.ctx.doPost({ postData: { contents: JSON.stringify({ action: 'config.setGeminiKey', key: 'wrong', geminiApiKey: 'AQ.ValidTestKey1234567890' }) } }).getContent()
      );
      expect(bad.ok).toBe(false);

      const newKey = 'AQ.ValidNewFreeTierKey1234567890';
      const ok = JSON.parse(
        env.ctx.doPost({
          postData: {
            contents: JSON.stringify({
              action: 'config.setGeminiKey',
              key: env.cfg.secretKey,
              geminiApiKey: newKey,
              geminiModels: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
            }),
          },
        }).getContent()
      );
      expect(ok.ok).toBe(true);
      expect(ok.updated).toBe(true);
      expect(JSON.stringify(ok)).not.toContain(newKey);
      expect(env.cfg.geminiApiKey).toBe(newKey);
    });
  });
});
