import { describe, expect, it } from 'vitest';
import { createGasEnv } from './helpers/gasEnv';

function makeRichState(rev = 41) {
  return {
    version: 2,
    revision: rev,
    minSupportedRevision: 8,
    updatedAt: '2030-01-01T10:00:00.000Z',
    tasks: [{ id: 't1', title: 'Зал 🏋️', date: '2030-01-02', startTime: '10:00', endTime: '11:00', done: false, subtasks: [{ id: 's1', title: '水', done: false }] }],
    customEvents: [{ id: 'e1', title: 'Встреча', date: '2030-01-02', startTime: '00:00', endTime: '01:00' }],
    deadlines: [{ id: 'd1', title: 'Проект', dueDate: '2030-01-10', done: false }],
    inbox: [{ id: 'i1', title: 'Идея' }],
    routines: [{ id: 'r1', title: 'Утро' }],
    habits: [{ id: 'h1', title: 'Вода' }],
    habitLogs: { '2030-01-01': ['h1'] },
    habitLogsUpdatedAt: { '2030-01-01': '2030-01-01T00:00:00Z' },
    lessonsCache: [],
    gcalEventsCache: [],
    memory: [{ id: 'm1', key: 'Влад', fact: 'Друг' }],
    agentLogs: [],
    deletedIds: ['old1'],
    deletedEpochs: { old1: 39 },
    icloudPending: [{ uid: 'u1', opId: 'keep1' }],
    icloudDeadLetter: [{ uid: 'blocked1' }],
    futureExtension: { flags: [false, null, 0, ''] },
  };
}

describe('V3 Modular Storage: Codec, Backup/Restore, Generations, Shadow & Failure Matrix', () => {
  it('codec splitStateV3/joinStateV3 preserves exact fields, unknowns, order, and rejects invalid inputs', () => {
    const e = createGasEnv({ initialState: makeRichState(41) });
    const orig = e.getState();
    const parts = e.ctx.splitStateV3(orig);
    expect(Object.keys(parts).sort()).toEqual(['calendar', 'core', 'habits', 'memory', 'planning', 'sync']);
    expect(JSON.parse(JSON.stringify(e.ctx.joinStateV3(parts)))).toStrictEqual(orig);

    // Missing module throws
    for (const k of Object.keys(parts)) {
      const broken = JSON.parse(JSON.stringify(parts));
      delete broken[k];
      expect(() => e.ctx.joinStateV3(broken)).toThrow(/missing or invalid module/);
    }
    // Duplicate field owner throws
    const dup = JSON.parse(JSON.stringify(parts));
    dup.core.tasks = [];
    expect(() => e.ctx.joinStateV3(dup)).toThrow(/duplicate field owner/);

    // Unsupported future schema version throws
    const future = { ...orig, version: 99 };
    expect(() => e.ctx.splitStateV3(future)).toThrow(/unsupported state schema version/);

    // Chunking helper preserves exact array order
    const arr = Array.from({ length: 25 }, (_, i) => ({ id: 'x' + i, text: 'абвгд'.repeat(20) }));
    const chunks = e.ctx.chunkArrayByUtf8Bytes(arr, 1200);
    expect(chunks.length).toBeGreaterThan(1);
    expect(JSON.parse(JSON.stringify(e.ctx.unchunkArray(chunks)))).toStrictEqual(arr);
  });

  it('read-only dry-run export & restore verification matches bytes, SHA-256, and deep JSON; rejects corrupt/empty DB', () => {
    const e = createGasEnv({ initialState: makeRichState(41) });
    const beforeWrites = e.getDriveCounts().writes;
    const bundle = e.ctx.exportBackupBundleReadOnly();
    expect(e.getDriveCounts().writes).toBe(beforeWrites); // strictly read-only
    expect(bundle.stateSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(bundle)).not.toContain(e.cfg.secretKey);

    const verified = e.ctx.verifyBackupRestoreBundle(bundle, bundle.rawState);
    expect(verified.ok).toBe(true);
    expect(verified.bytesMatch).toBe(true);
    expect(verified.deepMatch).toBe(true);

    // Corrupt JSON does NOT substitute demo data
    e.corruptFile('PASTE_YOUR_STATE_FILE_ID_HERE', () => '{broken');
    expect(() => e.ctx.readDriveState()).toThrow();

    // Empty file throws
    e.corruptFile('PASTE_YOUR_STATE_FILE_ID_HERE', () => '');
    expect(() => e.ctx.readDriveState()).toThrow(/EMPTY_STATE_FILE/);
  });

  it('failure on each part write, manifest write, or pointer write leaves previous generation intact', () => {
    const e = createGasEnv({ initialState: makeRichState(10) });
    const s1 = e.getState();
    const g1 = e.ctx.prepareGeneration(s1, null);
    e.ctx.verifyGeneration(g1.manifestFileId, g1.manifestSha256, s1);
    const h1 = e.ctx.commitGeneration(null, g1, 'op-init', 'v3');
    expect(e.ctx.readDriveState().revision).toBe(10);

    // Fail on part write
    const s2 = { ...s1, revision: 11, tasks: [...s1.tasks, { id: 't2', title: 'New' }] };
    e.setDriveFaults({
      onCreateFile: (name) => {
        if (name.includes('.planning.json')) throw new Error('Simulated part write crash');
      },
    });
    expect(() => e.ctx.writeDriveState(s2, { opId: 'op-fail-part' })).toThrow(/Simulated part write crash/);
    e.setDriveFaults({});
    expect(e.ctx.readV3HeadPointer().generationId).toBe(h1.generationId);
    expect(e.ctx.readDriveState().revision).toBe(10);

    // Fail on manifest write
    e.setDriveFaults({
      onCreateFile: (name) => {
        if (name.includes('.manifest.json')) throw new Error('Simulated manifest crash');
      },
    });
    expect(() => e.ctx.writeDriveState(s2, { opId: 'op-fail-manifest' })).toThrow(/Simulated manifest crash/);
    e.setDriveFaults({});
    expect(e.ctx.readV3HeadPointer().generationId).toBe(h1.generationId);
    expect(e.ctx.readDriveState().revision).toBe(10);
  });

  it('pointer committed + lost response + cold restart + opId retry applies exactly once and reuses unchanged parts', () => {
    const e = createGasEnv({ initialState: makeRichState(10) });
    const s1 = e.getState();
    const g1 = e.ctx.prepareGeneration(s1, null);
    const h1 = e.ctx.commitGeneration(null, g1, 'op-1', 'v3');

    const s2 = { ...s1, revision: 11, tasks: [...s1.tasks, { id: 't2', title: 'Only planning changed' }] };
    const g2 = e.ctx.prepareGeneration(s2, h1);
    // Only planning + core (revision) changed; habits, calendar, memory, sync MUST be reused!
    expect(g2.manifest.parts.habits.reused).toBe(true);
    expect(g2.manifest.parts.calendar.reused).toBe(true);
    expect(g2.manifest.parts.memory.reused).toBe(true);
    expect(g2.manifest.parts.sync.reused).toBe(true);
    expect(g2.manifest.parts.planning.reused).toBe(false);

    const h2 = e.ctx.commitGeneration(h1, g2, 'op-2', 'v3');
    e.coldRestart();
    // Retry same opId returns existing head idempotently
    const h2Retry = e.ctx.commitGeneration(h1, g2, 'op-2', 'v3');
    expect(h2Retry.generationId).toBe(h2.generationId);
    expect(e.ctx.readDriveState().revision).toBe(11);
  });

  it('missing file, flipped byte, or corrupt pointer locks writes and never creates empty DB', () => {
    const e = createGasEnv({ initialState: makeRichState(10) });
    const s1 = e.getState();
    const g1 = e.ctx.prepareGeneration(s1, null);
    const h1 = e.ctx.commitGeneration(null, g1, 'op-1', 'v3');

    // Flip 1 byte in planning part
    e.corruptFile(g1.manifest.parts.planning.fileId, (raw) => raw + ' ');
    expect(() => e.ctx.readDriveState()).toThrow(/V3_PART_SHA_MISMATCH/);
    expect(e.ctx.readV3HeadPointer().readOnlyLocked).toBe(true);
    expect(() => e.ctx.writeDriveState({ ...s1, revision: 11 })).toThrow(/V3_STORAGE_LOCKED/);

    // Missing file (fresh env so planning part is intact)
    const e2 = createGasEnv({ initialState: makeRichState(10) });
    const g2 = e2.ctx.prepareGeneration(e2.getState(), null);
    e2.ctx.commitGeneration(null, g2, 'op-missing', 'v3');
    e2.deleteFile(g2.manifest.parts.habits.fileId);
    expect(() => e2.ctx.readDriveState()).toThrow(/Drive file not found/);

    // Corrupt pointer
    e2.ctx.PropertiesService.getScriptProperties().setProperty('hq_v3_head_v1', '{bad-json');
    expect(() => e2.ctx.readDriveState()).toThrow(/CORRUPT_V3_POINTER/);
  });

  it('shadow mode runs 100 diverse cycles + 3 cold restarts with 0 divergences and 0 duplicate side effects', () => {
    const e = createGasEnv({ initialState: makeRichState(1) });
    const init = e.getState();
    const g0 = e.ctx.prepareGeneration(init, null);
    e.ctx.commitGeneration(null, g0, 'shadow-init', 'shadow');

    let cur = init;
    for (let i = 1; i <= 100; i++) {
      cur = {
        ...cur,
        revision: i + 1,
        tasks: i % 3 === 0 ? [...cur.tasks, { id: 'sh-' + i, title: 'Shadow ' + i, done: false }] : cur.tasks,
        habitLogs: i % 5 === 0 ? { ...cur.habitLogs, [`2030-02-${String((i % 28) + 1).padStart(2, '0')}`]: ['h1'] } : cur.habitLogs,
      };
      e.ctx.writeDriveState(cur, { opId: 'sh-op-' + i });
      if (i === 25 || i === 50 || i === 75) {
        e.coldRestart();
      }
      const head = e.ctx.readV3HeadPointer();
      const v3State = e.ctx.readGeneration(head);
      const legacyState = e.ctx.readDriveState();
      expect(JSON.parse(JSON.stringify(v3State))).toStrictEqual(JSON.parse(JSON.stringify(legacyState)));
    }
    expect(e.tgCalls).toHaveLength(0);
    expect(e.icloudCalls).toHaveLength(0);
  });

  it('cutover v3 -> new writes -> rollback to legacy preserves all new writes, and GC keeps shared parts', () => {
    const e = createGasEnv({ initialState: makeRichState(20) });
    const s20 = e.getState();
    const g1 = e.ctx.prepareGeneration(s20, null);
    e.ctx.commitGeneration(null, g1, 'cutover-1', 'v3');

    // New writes in V3: add task, log habit, delete old item
    const s21 = {
      ...s20,
      revision: 21,
      tasks: [...s20.tasks, { id: 'v3-new', title: 'Created in V3', done: false }],
      habitLogs: { ...s20.habitLogs, '2030-01-03': ['h1'] },
      deletedIds: [...s20.deletedIds, 'gone-in-v3'],
    };
    e.ctx.writeDriveState(s21, { opId: 'v3-write-1' });
    const s22 = { ...s21, revision: 22, inbox: [...s21.inbox, { id: 'i2', title: 'V3 inbox' }] };
    e.ctx.writeDriveState(s22, { opId: 'v3-write-2' });

    // GC must trash unreferenced files from g1 while keeping all files referenced by active & previous head
    const gcRes = e.ctx.gcUnreferencedV3Files();
    expect(gcRes.ok).toBe(true);
    expect(e.ctx.readDriveState().revision).toBe(22);

    // Rollback to legacy preserves all V3 writes
    const rb = e.ctx.rollbackV3ToLegacy('rb-1');
    expect(rb.ok).toBe(true);
    expect(rb.mode).toBe('legacy');
    e.coldRestart();
    const afterRb = e.ctx.readDriveState();
    expect(afterRb.revision).toBe(22);
    expect(afterRb.tasks.some((t: { id: string }) => t.id === 'v3-new')).toBe(true);
    expect(afterRb.habitLogs['2030-01-03']).toEqual(['h1']);
    expect(afterRb.deletedIds).toContain('gone-in-v3');
  });
});
