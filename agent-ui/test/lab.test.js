// The test lab (lab/README.md): what can be checked without Docker or Atlassian.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { adf, PAGES } = require('../scripts/lab');

test('lab: user stories become Atlassian Document Format with headings and plain paragraphs', () => {
  const d = adf('# Title: Login\n\n**Given** I am on the login page\n## Errors:\nnone');
  assert.strictEqual(d.type, 'doc');
  assert.deepStrictEqual(d.content.map((n) => n.type), ['heading', 'paragraph', 'heading', 'paragraph']);
  assert.strictEqual(d.content[1].content[0].text, 'Given I am on the login page');
  assert.strictEqual(d.content[0].attrs.level, 2);
});

test('lab: the Confluence cart page keeps the contradiction with the Jira story on purpose', () => {
  const cart = PAGES.find((p) => /cart/i.test(p.title));
  assert.match(cart.html, /1 to 20/);
});

test('lab: every published port of the Toolshop lab is bound to 127.0.0.1 only', () => {
  const yml = fs.readFileSync(path.join(__dirname, '..', '..', 'lab', 'docker-compose.toolshop.yml'), 'utf8');
  const ports = [...yml.matchAll(/ports:\s*\[([^\]]+)\]/g)].map((m) => m[1]);
  assert.ok(ports.length >= 3);
  for (const p of ports) assert.match(p, /^"127\.0\.0\.1:\d+:\d+"$/);
});
