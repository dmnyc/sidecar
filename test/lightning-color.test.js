'use strict';

// The zap strike's bolt is a fine yellow line, on the panel and on a web page, so a zap looks
// like the same event everywhere: pale on a dark theme or page, a stronger lemon on a light one,
// where the pale one is lost. It used to take each theme's --gold, which
// on the light themes is a dark accent ink and drew the bolt brown, blue, green or black.
// Film Noir, which has no color at all, strikes in white. Every yellow bolt has a thin white
// core down its middle, drawn on top of it rather than as an edge beneath.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const js = strip(fs.readFileSync(path.join(ROOT, 'sidepanel.js'), 'utf8'));
const css = strip(fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8'));
const page = strip(fs.readFileSync(path.join(ROOT, 'content.js'), 'utf8'));

test('the panel strikes in pale yellow, lemon on light themes, white in Film Noir', () => {
  const strike = js.slice(js.indexOf('function lightningStrike()'));
  const body = strike.slice(0, strike.indexOf('\n  }\n'));
  assert.match(body, /path\.setAttribute\('stroke', mono \? '#FFFFFF' : LIGHT_THEMES\.has\(theme\) \? '#FFD600' : '#FFE763'\);/);
  assert.doesNotMatch(body, /var\(--gold\)|var\(--amber\)/, 'a theme token would draw the bolt in that theme\'s ink');
  assert.match(css, /\.lightning-svg \{[^}]*drop-shadow\(0 0 4px rgba\(255, 214, 0, 0\.5\)\)/);
  // The white core is drawn on top of the yellow, not beneath it as an edge.
  assert.match(body, /svg\.appendChild\(path\);\s*if \(!mono\) \{\s*const core = path\.cloneNode\(\);\s*core\.setAttribute\('stroke', '#FFFFFF'\);/);
});

test('the page strikes in the same yellows, by how dark the page is', () => {
  assert.match(page, /const stroke = monoBolt \? '#ffffff' : pageIsDark\(\) \? '#FFE763' : '#FFD600';/);
  assert.match(page, /'rgba\(255,214,0,\.65\)'/);
  assert.match(page, /svg\.append\(p\);\s*if \(!monoBolt\) \{\s*const core = p\.cloneNode\(\);\s*core\.setAttribute\('stroke', '#ffffff'\);/);
  assert.doesNotMatch(page, /stroke', '#fff8e7'/, 'no wide white edge under the bolt');
});

test('a page is dark or light by its own background, and light when that cannot be told', () => {
  const at = page.indexOf('function pageIsDark()');
  const fn = page.slice(at, page.indexOf('\n  }\n', at) + 4);
  const dark = (body, root) => new Function('document', 'getComputedStyle', fn + ' return pageIsDark();')(
    { body: { c: body }, documentElement: { c: root } }, (el) => ({ backgroundColor: el.c }));
  const none = 'rgba(0, 0, 0, 0)';
  assert.equal(dark('rgb(20, 20, 24)', none), true);
  assert.equal(dark('rgb(255, 255, 255)', 'rgb(0, 0, 0)'), false, 'the body is what is seen');
  assert.equal(dark(none, 'rgb(10, 10, 10)'), true, 'a clear body shows the root');
  assert.equal(dark(none, none), false);
  assert.equal(dark('oklch(0.2 0 0)', none), false);
});
