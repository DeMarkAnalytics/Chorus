// Reads a drawing and paints it. Each shape names its color role in data-role; its fill only helps drawing tools.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const SHAPES = ['path', 'rect', 'circle', 'ellipse', 'polygon'];
const KEPT = ['d', 'x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'points', 'fill-rule'];
// Notes of drawing tools, such as sodipodi:nodetypes, and what paint() writes anew. Anything else is refused:
// a stroke or a style would keep its old color after a swap, and an onclick would reach a public file.
const DROPPED = /^(?:fill|data-role|id|clip-rule|[\w-]+:[\w-]+)$/;
// The made files get a new <svg> element, so what these do in the drawing would be lost.
const LOST_WITH_HEAD = /\s(style|class|transform|fill-rule|stroke|opacity)\s*=/;

export function parseDrawing(text, name) {
  const fail = (why) => { throw new Error(`${name}: ${why}`); };
  const svg = text.replace(/<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/g, '').trim();
  const [, head, body] = /^<svg\b([^>]*)>([\s\S]*)<\/svg>$/.exec(svg) ?? fail('is not one <svg> element');
  const lost = LOST_WITH_HEAD.exec(head)?.[1];
  if (lost) fail(`has ${lost} on the <svg> element. Put it on the shapes, or flatten it`);
  const box = (/\sviewBox="([^"]+)"/.exec(head)?.[1] ?? fail('has no viewBox')).trim().split(/[\s,]+/).map(Number);
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) fail('has a viewBox that is not four numbers');
  const shapes = [];
  const rest = body.replace(/<([a-zA-Z]+)\b([^>]*?)\s*(?:\/>|>\s*<\/\1>)/g, (_, tag, attributes) => {
    if (!SHAPES.includes(tag)) fail(`has a <${tag}>. Use only ${SHAPES.join(', ')}; turn text into shapes`);
    const kept = [];
    let role;
    const unread = attributes.replace(/\s+([\w:-]+)="([^"<]*)"/g, (all, key, value) => {
      if (key === 'data-role') role = value;
      if (KEPT.includes(key)) kept.push(`${key}="${value}"`);
      return KEPT.includes(key) || DROPPED.test(key) ? '' : all;
    }).trim();
    if (unread) fail(`has a <${tag}> with something other than its shape and fill. Flatten or remove it: ${unread.slice(0, 60)}`);
    if (!role) fail(`has a <${tag}> without data-role`);
    shapes.push({ tag, role, attributes: kept.join(' ') });
    return '';
  });
  if (rest.trim()) fail(`has something that is not a plain shape: ${rest.trim().slice(0, 60)}`);
  if (!shapes.length) fail('has no shapes');
  return { name, box, shapes };
}

export const readDrawing = (file) => parseDrawing(readFileSync(file, 'utf8'), basename(file));

/** The shapes as SVG text. `colorOf` gives the color of a role. */
export const paint = ({ shapes }, colorOf) => shapes.map(({ tag, role, attributes }) => `<${tag} ${attributes} fill="${colorOf(role)}"/>`).join('');

export function svgFile(drawing, colorOf, size) {
  const px = size ? ` width="${size}" height="${size}"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg"${px} viewBox="${drawing.box.join(' ')}">${paint(drawing, colorOf)}</svg>\n`;
}
