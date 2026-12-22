#!/usr/bin/env node
// Builds a benchmark application (the shop, or the desk) as a real git repository:
//   origin/shop.git  bare repo with branch develop (shop/base) and feature/BENCH-3-discount-codes (shop/change on top)
//   app/             a checkout of the feature branch: this is the shop that runs as the test environment
//   node eval/build-shop.js [outDir] [shop|desk]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const HERE = __dirname;
const BRANCH = 'feature/BENCH-3-discount-codes';
/** Each application: the feature branch with its change on top of develop, and the two commit messages. */
const APPS = {
  shop: { branch: BRANCH, base: 'Shop: catalogue, accounts, cart and orders', change: 'BENCH-3 discount codes in the cart' },
  desk: { branch: 'feature/BENCH-5-status-filter', base: 'Desk: purchase requests with approval', change: 'BENCH-5 requests by status, with a total' },
};
const GIT_ID = ['-c', 'user.name=Shop Dev', '-c', 'user.email=dev@shop.test', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
const git = (cwd, ...a) => execFileSync('git', [...GIT_ID, ...a], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name), d = path.join(to, e.name);
    if (e.isDirectory()) copyTree(s, d); else fs.writeFileSync(d, fs.readFileSync(s)); // a fresh mtime: a copy keeps the source mtime on Windows, and git then misses a same-size change
  }
}

function build(outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-shop-')), name = 'shop') {
  const spec = APPS[name];
  fs.rmSync(outDir, { recursive: true, force: true });
  const origin = path.join(outDir, 'origin', name + '.git');
  const work = path.join(outDir, 'work');
  const app = path.join(outDir, 'app');
  fs.mkdirSync(origin, { recursive: true }); fs.mkdirSync(work, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'develop');
  git(work, 'init', '-q', '-b', 'develop');
  copyTree(path.join(HERE, name, 'base'), work);
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', spec.base);
  git(work, 'remote', 'add', 'origin', origin);
  git(work, 'push', '-q', 'origin', 'develop');
  git(work, 'checkout', '-q', '-b', spec.branch);
  copyTree(path.join(HERE, name, 'change'), work);
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', spec.change);
  git(work, 'push', '-q', 'origin', spec.branch);
  fs.rmSync(work, { recursive: true, force: true });
  git(outDir, 'clone', '-q', '--branch', spec.branch, origin, 'app');
  return { outDir, origin, app, name, branch: spec.branch, originUrl: 'file:///' + origin.split(path.sep).join('/').replace(/^\/+/, '') };
}

/** The shop with the change, as plain files and no git: what a shared demo runs (cloud/demo-shop.js). */
function buildApp(dir, name = 'shop') {
  fs.rmSync(dir, { recursive: true, force: true });
  copyTree(path.join(HERE, name, 'base'), dir);
  copyTree(path.join(HERE, name, 'change'), dir);
  return dir;
}

/**
 * The shop as the tickets ask, with every seeded defect fixed (shop/fixed on top of the change): the reference a test
 * is checked against. A good test of a defect fails on buildApp() and passes here (eval/autotest-check.js).
 */
function buildFixed(dir, name = 'shop') {
  buildApp(dir, name);
  copyTree(path.join(HERE, name, 'fixed'), dir);
  return dir;
}

module.exports = { build, buildApp, buildFixed, APPS, BRANCH };

if (require.main === module) {
  const r = build(process.argv[2] ? path.resolve(process.argv[2]) : undefined, process.argv[3]);
  console.log('Origin: ' + r.originUrl + '\nTo run: node ' + path.join(r.app, 'server.js'));
}
