'use strict';
// Where each panel sits in its image. The words are on the left and the panels on the right, the last
// one in front. There is no browser window in the picture, so one set serves Chrome, whose panel is on
// the right, and Firefox, whose sidebar is on the left.

const manifest = require('./manifest.json');

const TEXT_LEFT = 80;
// By how many panels an image has: each one's width and its distance from the right edge, back to front.
const PLACES = {
  1: [{ w: 344, right: 130 }],
  2: [{ w: 310, right: 326, dim: true }, { w: 344, right: 72 }],
  3: [{ w: 290, right: 416 }, { w: 310, right: 236 }, { w: 330, right: 48 }],
};
const TEXT_WIDTH = { 1: 640, 2: 500, 3: 460 };

function slotsFor(image) {
  const { canvas, panel } = manifest;
  return PLACES[image.panels.length].map((p, i) => {
    const h = Math.round(p.w * panel.height / panel.width);
    return { role: image.panels[i], x: canvas.width - p.right - p.w, y: Math.round((canvas.height - h) / 2), w: p.w, h, dim: !!p.dim };
  });
}
const textBox = (image) => ({ x: TEXT_LEFT, w: TEXT_WIDTH[image.panels.length] });

module.exports = { manifest, slotsFor, textBox };
