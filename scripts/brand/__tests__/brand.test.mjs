import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { BRAND_DIR, DRAWINGS, buildBrand, makeBrandFiles } from '../build.mjs';
import { contrast, readColors, resolveColors } from '../colors.mjs';
import { parseDrawing } from '../drawing.mjs';
import { readIco } from '../ico.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
// Names of the product, old and new. When the product gets a new name, add it here.
const PRODUCT_NAMES = ['LineShaft', 'Chorus'];

const colorsFile = join(BRAND_DIR, 'colors.json');
const colors = readColors(colorsFile);
const list = JSON.parse(readFileSync(colorsFile, 'utf8'));
const read = (name) => readFileSync(join(BRAND_DIR, name));
const pixels = (picture) => sharp(picture).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

const copies = [];
function copyOfBrand() {
  const dir = mkdtempSync(join(tmpdir(), 'brand-'));
  copies.push(dir);
  cpSync(BRAND_DIR, dir, { recursive: true });
  return dir;
}
afterEach(() => copies.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const edit = (file, change) => {
  const before = readFileSync(file, 'utf8');
  const after = change(before);
  expect(after).not.toBe(before);
  writeFileSync(file, after);
};
const editDrawing = (dir, name, change) => edit(join(dir, 'source', `${name}.svg`), change);
const editColors = (dir, change) => edit(join(dir, 'colors.json'), (text) => {
  const next = JSON.parse(text);
  change(next);
  return JSON.stringify(next);
});
async function changedFiles(dir) {
  const names = await buildBrand(dir);
  return names.filter((n) => !readFileSync(join(dir, n)).equals(read(n))).sort();
}

async function largestDifference(a, b) {
  const [x, y] = [await pixels(a), await pixels(b)];
  expect(x.info).toMatchObject({ width: y.info.width, height: y.info.height });
  return x.data.reduce((most, value, i) => Math.max(most, Math.abs(value - y.data[i])), 0);
}

describe('colors.json', () => {
  const css = readFileSync(join(ROOT, 'src/app/globals.css'), 'utf8');
  const NOT_COLORS = ['radius'];

  it.each([':root', '.dark'])('has every color role that globals.css sets in %s', (selector) => {
    const block = css.match(new RegExp(`\\n\\s*${selector.replace('.', '\\.')} \\{([^}]*)\\}`))[1].replace(/\/\*[\s\S]*?\*\//g, '');
    const roles = [...block.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]).filter((r) => !NOT_COLORS.includes(r));
    expect(roles.length).toBeGreaterThan(20);
    expect(roles.filter((r) => !colors[r])).toEqual([]);
  });

  it('holds the main color once, and ten roles point to it', () => {
    const pointing = Object.entries(list.roles).filter(([, v]) => /^\{main-/.test(v.light) || /^\{main-/.test(v.dark)).map(([role]) => role);
    expect(pointing.sort()).toEqual([
      'chart-1', 'highlight-foreground', 'logo', 'logo-tile', 'primary', 'ring', 'ring-halo', 'sidebar-accent-foreground', 'sidebar-primary', 'sidebar-ring',
    ]);
    const values = Object.values(list.roles).flatMap((v) => [v.light, v.dark]);
    for (const main of Object.values(list.main)) expect(values.filter((v) => v.startsWith(main))).toEqual([]);
  });

  const families = Object.keys(colors).filter((r) => r.endsWith('-surface')).map((r) => r.slice(0, -'-surface'.length));
  it('has a surface, a text and a border color for each status and message', () => {
    expect(families.sort()).toEqual([
      'error', 'info', 'status-assigned', 'status-closed', 'status-done', 'status-in-progress', 'status-open', 'status-to-verify', 'success', 'warning',
    ]);
    for (const f of families) expect(colors).toMatchObject({ [`${f}-text`]: {}, [`${f}-border`]: {} });
  });

  const PAGES = ['background', 'card', 'secondary', 'accent'];
  const TEXT_PAIRS = [
    ...['foreground', 'muted-foreground', 'link'].flatMap((text) => PAGES.map((page) => [text, page])),
    ['destructive', 'background'], ['destructive', 'card'],
    ['primary-foreground', 'primary'], ['destructive-foreground', 'destructive'],
    ['sidebar-accent-foreground', 'sidebar-accent'], ['highlight-foreground', 'highlight'],
    ...families.map((f) => [`${f}-text`, `${f}-surface`]),
  ];
  it.each(TEXT_PAIRS)('%s on %s reaches 4.5 to 1 in light and dark', (text, surface) => {
    for (const theme of ['light', 'dark']) expect(contrast(colors[text][theme], colors[surface][theme]), theme).toBeGreaterThanOrEqual(4.5);
  });

  it('measures contrast as WCAG does', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrast('#767676', '#FFFFFF')).toBeCloseTo(4.54, 2);
    expect(() => contrast('#00000040', '#FFFFFF')).toThrow(/solid/);
  });

  it('refuses a missing value, a typing mistake and a pointer to nothing', () => {
    const main = { 'main-deep': '#0A1B2C' };
    expect(resolveColors({ main, roles: { a: { light: '{main-deep}40', dark: '#FFFFFF' } } })).toEqual({ a: { light: '#0A1B2C40', dark: '#FFFFFF' } });
    expect(() => resolveColors({ main, roles: { a: { light: '#FFFFFF' } } })).toThrow(/"a" has no valid dark value/);
    expect(() => resolveColors({ main, roles: { a: { light: '#FFF', dark: '#FFFFFF' } } })).toThrow(/"a" has no valid light value/);
    expect(() => resolveColors({ main, roles: { a: { light: '{main-deap}', dark: '#FFFFFF' } } })).toThrow(/points to "main-deap"/);
    expect(() => resolveColors({ main: { 'main-deep': '0A1B2C' }, roles: {} })).toThrow(/must look like/);
  });
});

describe('names', () => {
  it('no file, folder or role contains the product name, so a new name changes none of them', () => {
    const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const names = [BRAND_DIR, join(ROOT, 'scripts/brand')].flatMap((dir) => readdirSync(dir, { recursive: true }));
    names.push(...Object.keys(list.main), ...Object.keys(list.roles));
    expect(names.length).toBeGreaterThan(90);
    expect(names.filter((n) => PRODUCT_NAMES.some((p) => plain(n).includes(plain(p))))).toEqual([]);
  });
});

describe('the made files', () => {
  it('match the drawings and the color list, and nothing else is in the folder', async () => {
    const made = await makeBrandFiles();
    const expected = [...Object.keys(made), 'colors.json', 'source', ...DRAWINGS.map((d) => join('source', `${d}.svg`))];
    expect(readdirSync(BRAND_DIR, { recursive: true }).sort()).toEqual(expected.sort());
    for (const [name, content] of Object.entries(made)) {
      if (name.endsWith('.svg')) {
        expect(read(name).toString(), name).toBe(content);
        continue;
      }
      // Other processors round a pixel differently, so pictures are compared by what they show.
      const [now, then] = name.endsWith('.ico') ? [readIco(read(name)), readIco(content)].map((l) => l.map((p) => p.png)) : [[read(name)], [content]];
      expect(now.length, name).toBe(then.length);
      for (const i of now.keys()) expect(await largestDifference(now[i], then[i]), name).toBeLessThanOrEqual(3);
    }
  });

  it('have the size that their name says', async () => {
    const pictures = readdirSync(BRAND_DIR).filter((n) => n.endsWith('.png'));
    expect(pictures).toHaveLength(7);
    for (const name of pictures) {
      const [, width, height = width] = /-(\d+)(?:x(\d+))?\.png$/.exec(name);
      expect(await sharp(read(name)).metadata(), name).toMatchObject({ format: 'png', width: Number(width), height: Number(height) });
    }
    const icons = readIco(read('favicon.ico'));
    expect(icons.map((i) => i.size)).toEqual([16, 32, 48]);
    for (const { size, png } of icons) expect(await sharp(png).metadata()).toMatchObject({ format: 'png', width: size, height: size });
  });

  it('are full squares without transparent parts where a phone or a site cuts the corners', async () => {
    const tile = [1, 3, 5].map((i) => parseInt(colors['logo-tile'].light.slice(i, i + 2), 16));
    for (const name of ['home-screen-180.png', 'home-screen-192.png', 'home-screen-512.png', 'organization-500.png', 'chat-app-512.png', 'link-preview-1200x630.png']) {
      expect((await sharp(read(name)).metadata()).hasAlpha, name).toBe(false);
      expect([...(await pixels(read(name))).data.subarray(0, 3)], name).toEqual(tile);
    }
    // GitHub takes less than 1 MB.
    expect(read('organization-500.png').length).toBeLessThan(1_000_000);
  });

  it.each([192, 512])('home-screen-%i.png keeps the mark inside the circle that Android never cuts', async (size) => {
    const { data } = await pixels(read(`home-screen-${size}.png`));
    const outside = [];
    for (let i = 0; i < size * size; i++) {
      const distance = Math.hypot((i % size) + 0.5 - size / 2, Math.floor(i / size) + 0.5 - size / 2);
      if (distance > size * 0.4 && !data.subarray(4 * i, 4 * i + 3).equals(data.subarray(0, 3))) outside.push(i);
    }
    expect(outside).toEqual([]);
  });
});

describe('a swap', () => {
  const ALL = readdirSync(BRAND_DIR).filter((n) => /\.(svg|png|ico)$/.test(n)).sort();
  const having = (...parts) => ALL.filter((n) => parts.some((p) => n.startsWith(p)));

  it('changes nothing when nothing was swapped, also in a second run', async () => {
    const dir = copyOfBrand();
    expect(await changedFiles(dir)).toEqual([]);
    expect(await changedFiles(dir)).toEqual([]);
  });

  const SQUARE = '<rect x="150" y="150" width="200" height="200"';
  it.each([
    ['logo', having('logo-', 'link-preview'), `<svg viewBox="0 0 900 300">${SQUARE} data-role="logo"/></svg>`],
    ['name', having('name-'), `<svg viewBox="0 0 900 400">${SQUARE} data-role="logo"/></svg>`],
    ['mark', having('mark-'), `<svg viewBox="0 0 400 400">${SQUARE} data-role="logo"/></svg>`],
    ['icon', having('icon.svg', 'plugin', 'home-screen', 'organization', 'chat-app'), `<svg viewBox="0 0 500 500"><rect width="500" height="500" data-role="logo-tile"/>${SQUARE} data-role="logo-on-tile"/></svg>`],
    ['icon-small', having('icon-small', 'favicon', 'search-result'), `<svg viewBox="0 0 500 500"><rect width="500" height="500" data-role="logo-tile"/>${SQUARE} data-role="logo-on-tile"/></svg>`],
  ])('of the drawing %s changes every file made from it, and no other', async (name, files, drawing) => {
    const dir = copyOfBrand();
    editDrawing(dir, name, () => drawing);
    expect(await changedFiles(dir)).toEqual(files);
  });

  it('of the main color changes every file and role that uses it', async () => {
    const dir = copyOfBrand();
    editColors(dir, ({ main }) => Object.assign(main, { 'main-deep': '#5A1030', 'main-bright': '#F0A0C0' }));
    // The logo on dark is light, and the one-color files take the color of the text around them.
    expect(await changedFiles(dir)).toEqual(ALL.filter((n) => !/-on-dark|-one-color/.test(n)));
    for (const name of ALL.filter((n) => n.endsWith('.svg'))) expect(readFileSync(join(dir, name), 'utf8')).not.toContain(list.main['main-deep']);
    const next = readColors(join(dir, 'colors.json'));
    expect(next.primary).toEqual({ light: '#5A1030', dark: '#F0A0C0' });
    expect(next['ring-halo']).toEqual({ light: '#5A103040', dark: '#F0A0C055' });
  });

  it('is refused with a reason when the icon would need two versions, or lacks its tile', async () => {
    const dir = copyOfBrand();
    editColors(dir, ({ roles }) => { roles['logo-tile'].dark = '#000000'; });
    await expect(buildBrand(dir)).rejects.toThrow(/"logo-tile", so its light and dark value must be the same/);
    const other = copyOfBrand();
    editDrawing(other, 'icon', (svg) => svg.replace('data-role="logo-tile"', 'data-role="logo-dot"'));
    await expect(buildBrand(other)).rejects.toThrow(/exactly one shape with the role logo-tile/);
    const third = copyOfBrand();
    editDrawing(third, 'mark', (svg) => svg.replace('data-role="logo-dot"', 'data-role="dot"'));
    await expect(buildBrand(third)).rejects.toThrow(/role "dot", which colors\.json does not have/);
  });
});

describe('a drawing', () => {
  const drawing = (shapes, head = 'viewBox="0 0 10 10"') => parseDrawing(`<svg ${head}>${shapes}</svg>`, 'x.svg');

  it('may have a prolog, comments and closing tags, as drawing tools write them', () => {
    const text = '<?xml version="1.0"?>\n<!-- made by hand -->\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="4" data-role="logo" fill="red"></circle></svg>\n';
    expect(parseDrawing(text, 'x.svg').shapes).toEqual([{ tag: 'circle', role: 'logo', attributes: 'r="4"' }]);
  });

  it.each([
    ['a shape without a role', '<path d="M0 0"/>', /without data-role/],
    ['text', '<text data-role="logo">A</text>', /plain shape/],
    ['a group', '<g><path d="M0 0" data-role="logo"/></g>', /plain shape/],
    ['a picture', '<image href="a.png"/>', /<image>/],
    ['a stroke', '<path d="M0 0" data-role="logo" stroke="#000"/>', /paint or a transform/],
    ['no shapes', '', /no shapes/],
  ])('is refused with %s, because a new color would miss it', (_, shapes, reason) => {
    expect(() => drawing(shapes)).toThrow(reason);
  });

  it('is refused without a usable viewBox', () => {
    const shape = '<path d="M0 0" data-role="logo"/>';
    expect(() => drawing(shape, 'width="10"')).toThrow(/no viewBox/);
    expect(() => drawing(shape, 'viewBox="0 0 10"')).toThrow(/four numbers/);
    expect(() => parseDrawing('<div/>', 'x.svg')).toThrow(/one <svg>/);
  });
});
