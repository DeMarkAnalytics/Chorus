// Reads a drawing and paints it. Each shape names its color role in data-role; its fill only helps drawing tools.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const SHAPES = ['path', 'rect', 'circle', 'ellipse', 'polygon'];
// Paint in one of these would keep its old color after a swap.
const OTHER_PAINT = /\s(?:style|class|stroke|filter|mask|clip-path|opacity|fill-opacity|transform)=/;

export function parseDrawing(text, name) {
  const fail = (why) => { throw new Error(`${name}: ${why}`); };
  const svg = text.replace(/<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/g, '').trim();
  const [, head, body] = /^<svg\b([^>]*)>([\s\S]*)<\/svg>$/.exec(svg) ?? fail('is not one <svg> element');
  const box = (/\sviewBox="([^"]+)"/.exec(head)?.[1] ?? fail('has no viewBox')).trim().split(/[\s,]+/).map(Number);
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) fail('has a viewBox that is not four numbers');
  const shapes = [];
  const rest = body.replace(/<([a-zA-Z]+)\b([^>]*?)\s*(?:\/>|>\s*<\/\1>)/g, (_, tag, attributes) => {
    if (!SHAPES.includes(tag)) fail(`has a <${tag}>. Use only ${SHAPES.join(', ')}; turn text into shapes`);
    if (OTHER_PAINT.test(attributes)) fail(`has a <${tag}> with paint or a transform next to its fill. Flatten it first`);
    const role = /\sdata-role="([^"]+)"/.exec(attributes)?.[1] ?? fail(`has a <${tag}> without data-role`);
    shapes.push({ tag, role, attributes: attributes.replace(/\s(?:data-role|fill)="[^"]*"/g, '').trim() });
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
