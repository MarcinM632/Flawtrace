// The benchmark started from the Accuracy panel: one run at a time, known tickets only, the budget kept in bounds,
// progress read from the eval log, the state kept across a restart. The eval process is a fake here.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const bench = require('../lib/benchmark-runner');

function fakeSpawn(calls) {
  return (cmd, args, opts) => {
    const c = new EventEmitter();
    c.killed = [];
    c.kill = (sig) => { c.killed.push(sig); setImmediate(() => c.emit('exit', 130)); };
    calls.push({ cmd, args, opts, child: c });
    return c;
  };
}

test('benchmark runner: one at a time, ticket check, budget clamp, stop, state kept', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-'));
  const calls = [];
  const r = bench.create({ app: '/app', dataDir, spawnImpl: fakeSpawn(calls), now: () => 1000 });
  assert.equal(r.state().running, false);
  assert.equal(r.state().run, null);

  assert.throws(() => r.start({ tickets: ['BENCH-9'] }), (e) => e.status === 400);
  assert.equal(calls.length, 0);

  const s = r.start({ tickets: ['bench-1', 'BENCH-3'], budget: 500 });
  assert.equal(s.running, true);
  assert.deepEqual(s.run.tickets, ['BENCH-1', 'BENCH-3']);
  assert.equal(s.run.budget, 20, 'budget capped at $20 per ticket');
  assert.deepEqual(calls[0].args.slice(1), ['--only', 'BENCH-1,BENCH-3', '--budget', '20']);
  assert.equal(calls[0].opts.cwd, '/app');
  assert.throws(() => r.start({ tickets: ['BENCH-2'] }), (e) => e.status === 409);

  fs.appendFileSync(path.join(dataDir, 'benchmark', 'last.log'), '10:00:01 Shop on http://127.0.0.1:1\n10:00:09 BENCH-1: running | static:done | $0.10\n');
  assert.match(r.state().run.progress, /^BENCH-1: running/);

  r.stop();
  await new Promise((ok) => setImmediate(ok));
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(calls[0].child.killed, ['SIGINT']);
  const after = r.state();
  assert.equal(after.running, false);
  assert.equal(after.run.stopped, true);
  assert.equal(after.run.ok, false);

  // A new instance (the app restarted) reads the last run; one cut off mid-way is marked as lost.
  const again = bench.create({ app: '/app', dataDir, spawnImpl: fakeSpawn([]) });
  assert.equal(again.state().run.code, 130);
  fs.writeFileSync(path.join(dataDir, 'benchmark', 'last.json'), JSON.stringify({ tickets: ['BENCH-2'], startedAt: 5, finishedAt: 0, code: null }));
  const lost = bench.create({ app: '/app', dataDir, spawnImpl: fakeSpawn([]) }).state().run;
  assert.equal(lost.lost, true);
  assert.equal(lost.ok, false);

  // The default is BENCH-2 at the default budget.
  const calls2 = [];
  const d = bench.create({ app: '/app', dataDir, spawnImpl: fakeSpawn(calls2) }).start({});
  assert.deepEqual(d.run.tickets, ['BENCH-2']);
  assert.equal(d.run.budget, bench.PER_TICKET_USD);
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('benchmark progress: the last meaningful line of the eval log', () => {
  assert.equal(bench.progressOf(''), '');
  assert.equal(bench.progressOf('npm noise\n12:01:02 BENCH-2: running | design:done | $1.20\nmore noise\n'), 'BENCH-2: running | design:done | $1.20');
  assert.equal(bench.progressOf('BENCH-2: done\nDetected 9/12 seeded defects, 1 false alarm\n'), 'Detected 9/12 seeded defects, 1 false alarm');
});
