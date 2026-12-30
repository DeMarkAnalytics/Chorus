import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_DIR, BRAND_DIR, DRAWINGS, buildBrand, makeBrandFiles, updateApp } from '../build.mjs';
import { contrast, readColors, resolveColors } from '../colors.mjs';
import { parseDrawing } from '../drawing.mjs';
import { readIco } from '../ico.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
// Names of the product: the one of today, and earlier ones. Add a name here when it is replaced.
const PRODUCT_NAMES = [JSON.parse(readFileSync(join(BRAND_DIR, 'identity.json'), 'utf8')).name, 'LineShaft', 'Chorus'];

const colorsFile = join(BRAND_DIR, 'colors.json');
const colors = readColors(colorsFile);
const list = JSON.parse(readFileSync(colorsFile, 'utf8'));
const read = (name) => readFileSync(join(BRAND_DIR, name));
const pixels = (picture) => sharp(picture).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

const folders = [];
function newFolder() {
  const dir = mkdtempSync(join(tmpdir(), 'brand-'));
  folders.push(dir);
  return dir;
}
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

async function largestDifference(a, b) {
  const [x, y] = [await pixels(a), await pixels(b)];
  expect(x.info).toMatchObject({ width: y.info.width, height: y.info.height });
  return x.data.reduce((most, value, i) => Math.max(most, Math.abs(value - y.data[i])), 0);
}

describe('colors.json', () => {
  const css = readFileSync(join(ROOT, 'src/app/globals.css'), 'utf8');
  const block = (start) => {
    const [, body] = new RegExp(`\\n\\s*${start.replace('.', '\\.')} \\{([^}]*)\\}`).exec(css);
    return Object.fromEntries([...body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
  };

  it.each([[':root', 'light', ['radius']], ['.dark', 'dark', []]])('has the same roles and values as %s in globals.css', (selector, theme, notColors) => {
    const values = Object.fromEntries(Object.entries(block(selector)).filter(([name]) => !notColors.includes(name)));
    expect(values).toEqual(Object.fromEntries(Object.entries(colors).map(([role, value]) => [role, value[theme]])));
  });

  it('has a class name for each role in globals.css', () => {
    const classes = Object.fromEntries(Object.entries(block('@theme inline')).filter(([name]) => name.startsWith('color-')));
    expect(classes).toEqual(Object.fromEntries(Object.keys(colors).map((role) => [`color-${role}`, `var(--${role})`])));
  });

  it('has ten roles that point to the main color, so that it is changed in one place', () => {
    const pointing = (theme) => Object.keys(list.roles).filter((role) => list.roles[role][theme].startsWith('{main-'));
    expect(pointing('light')).toEqual(expect.arrayContaining([
      'primary', 'ring', 'ring-halo', 'sidebar-primary', 'sidebar-ring', 'sidebar-accent-foreground', 'logo', 'logo-tile', 'highlight-foreground',
    ]));
    expect(pointing('dark')).toEqual(expect.arrayContaining([
      'primary', 'ring', 'ring-halo', 'sidebar-primary', 'sidebar-ring', 'chart-1', 'logo-tile', 'highlight-foreground',
    ]));
  });

  const surfaces = Object.keys(colors).filter((r) => r.endsWith('-surface')).map((r) => r.slice(0, -'-surface'.length));
  const icons = surfaces.filter((s) => s.startsWith('icon-'));
  const families = surfaces.filter((s) => !icons.includes(s));
  it('has a surface, a text and a border color for each status and message', () => {
    expect(families.sort()).toEqual([
      'error', 'info', 'status-assigned', 'status-closed', 'status-done', 'status-in-progress', 'status-open', 'status-to-verify', 'success', 'warning',
    ]);
    for (const f of families) expect(colors).toMatchObject({ [`${f}-text`]: {}, [`${f}-border`]: {} });
  });

  it('has eight pairs for the icons of projects and people, and a color for each kind of item', () => {
    expect(icons).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `icon-${n}`));
    expect(Object.keys(colors).filter((r) => r.startsWith('kind-'))).toEqual(['kind-idea', 'kind-proposal', 'kind-task', 'kind-document']);
  });

  const PAGES = ['background', 'card', 'secondary', 'accent'];
  const TEXT_PAIRS = [
    ...['foreground', 'muted-foreground', 'link'].flatMap((text) => PAGES.map((page) => [text, page])),
    ['destructive', 'background'], ['destructive', 'card'],
    ['primary-foreground', 'primary'], ['destructive-foreground', 'destructive'],
    ['sidebar-accent-foreground', 'sidebar-accent'], ['highlight-foreground', 'highlight'],
    ...surfaces.map((s) => [`${s}-text`, `${s}-surface`]),
    ...['idea', 'proposal', 'task', 'document'].map((kind) => [`kind-${kind}`, 'card']),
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
  const PNGS = readdirSync(BRAND_DIR).filter((n) => n.endsWith('.png'));

  it('match the drawings and the color list, and nothing else but the name and the links is in the folder', async () => {
    const made = await makeBrandFiles();
    const expected = [...Object.keys(made), 'colors.json', 'identity.json', 'source', ...DRAWINGS.map((d) => join('source', `${d}.svg`))];
    expect(readdirSync(BRAND_DIR, { recursive: true }).sort()).toEqual(expected.sort());
    for (const [name, content] of Object.entries(made)) {
      if (name.endsWith('.svg')) {
        expect(read(name).toString(), name).toBe(content);
        continue;
      }
      // Other processors round a pixel differently, so pictures are compared by what they show.
      const pngsIn = (file) => (name.endsWith('.ico') ? readIco(file).map((p) => p.png) : [file]);
      const [now, then] = [pngsIn(read(name)), pngsIn(content)];
      expect(now.length, name).toBe(then.length);
      for (const i of now.keys()) expect(await largestDifference(now[i], then[i]), name).toBeLessThanOrEqual(3);
    }
  });

  it('come out the same in a second run of the command', async () => {
    const dir = newFolder();
    cpSync(BRAND_DIR, dir, { recursive: true });
    const names = await buildBrand(dir);
    const first = names.map((n) => readFileSync(join(dir, n)));
    await buildBrand(dir);
    expect(names.filter((n, i) => !readFileSync(join(dir, n)).equals(first[i]))).toEqual([]);
  });

  it('have the size that their name says', async () => {
    for (const name of PNGS) {
      const [, width, height = width] = /-(\d+)(?:x(\d+))?\.png$/.exec(name);
      expect(await sharp(read(name)).metadata(), name).toMatchObject({ format: 'png', width: Number(width), height: Number(height) });
    }
    const icons = readIco(read('favicon.ico'));
    expect(icons.map((i) => i.size)).toEqual([16, 32, 48]);
    for (const { size, png } of icons) expect(await sharp(png).metadata()).toMatchObject({ format: 'png', width: size, height: size });
  });

  it('are full squares without transparent parts where a phone or a site cuts the corners', async () => {
    const tile = [1, 3, 5].map((i) => parseInt(colors['logo-tile'].light.slice(i, i + 2), 16));
    for (const name of PNGS.filter((n) => !n.startsWith('search-result'))) {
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
  // A small brand of its own, so that these tests hold for every future brand too.
  const shape = (role, x = 100) => `<rect x="${x}" y="100" width="200" height="200" data-role="${role}"/>`;
  const svg = (...shapes) => `<svg viewBox="0 0 500 500">${shapes.join('')}</svg>`;
  const tile = '<rect width="500" height="500" rx="90" data-role="logo-tile"/>';
  const drawings = {
    logo: svg(shape('logo'), shape('logo-dot', 320)), name: svg(shape('logo')), mark: svg(shape('logo')),
    icon: svg(tile, shape('logo-on-tile')), 'icon-small': svg(tile, shape('logo-on-tile')),
  };
  const white = { light: '#FFFFFF', dark: '#FFFFFF' };
  const palette = (deep) => ({
    main: { 'main-deep': deep },
    roles: { logo: { light: '{main-deep}', dark: '#FFFFFF' }, 'logo-dot': { light: '#FFB020', dark: '#FFB020' }, 'logo-tile': { light: '{main-deep}', dark: '{main-deep}' }, 'logo-on-tile': white },
  });
  const make = (changedDrawings = {}, colorList = palette('#102030')) => {
    const dir = newFolder();
    mkdirSync(join(dir, 'source'));
    for (const [name, text] of Object.entries({ ...drawings, ...changedDrawings })) writeFileSync(join(dir, 'source', `${name}.svg`), text);
    writeFileSync(join(dir, 'colors.json'), JSON.stringify(colorList));
    return makeBrandFiles(dir);
  };
  async function changedFiles(...swap) {
    const [before, after] = [await make(), await make(...swap)];
    expect(Object.keys(after)).toEqual(Object.keys(before));
    return Object.keys(before).filter((n) => !Buffer.from(before[n]).equals(Buffer.from(after[n]))).sort();
  }

  it.each([
    ['logo', ['link-preview-1200x630.png', 'logo-on-dark.svg', 'logo-on-light.svg', 'logo-one-color.svg'], svg(shape('logo', 50))],
    ['name', ['name-on-dark.svg', 'name-on-light.svg', 'name-one-color.svg'], svg(shape('logo', 50))],
    ['mark', ['mark-on-dark.svg', 'mark-on-light.svg', 'mark-one-color.svg'], svg(shape('logo', 50))],
    ['icon', ['chat-app-512.png', 'home-screen-180.png', 'home-screen-192.png', 'home-screen-512.png', 'icon.svg', 'organization-500.png', 'plugin.svg'], svg(tile, shape('logo-on-tile', 50))],
    ['icon-small', ['favicon.ico', 'icon-small.svg', 'search-result-96.png'], svg(tile, shape('logo-on-tile', 50))],
  ])('of the drawing %s changes every file made from it, and no other', async (name, files, drawing) => {
    expect(await changedFiles({ [name]: drawing })).toEqual(files);
  });

  it('of the main color changes every file that uses it', async () => {
    // Here the logo on dark is white, and the one-color files take the color of the text around them.
    const without = ['logo', 'name', 'mark'].flatMap((n) => [`${n}-on-dark.svg`, `${n}-one-color.svg`]);
    const all = Object.keys(await make());
    expect(await changedFiles({}, palette('#5A1030'))).toEqual(all.filter((n) => !without.includes(n)).sort());
  });

  it('is refused with a reason when the icon would need two versions, lacks its tile, uses an unknown color or is broken', async () => {
    const twoTiles = palette('#102030');
    twoTiles.roles['logo-tile'].dark = '#000000';
    await expect(make({}, twoTiles)).rejects.toThrow(/"logo-tile", so its light and dark value must be the same/);
    await expect(make({ icon: svg(shape('logo-on-tile')) })).rejects.toThrow(/exactly one shape with the role logo-tile/);
    await expect(make({ mark: svg(shape('dot')) })).rejects.toThrow(/role "dot", which colors\.json does not have/);
    await expect(make({ mark: svg(shape('logo').replace('/>', ' x="1"/>')) })).rejects.toThrow(/mark-on-light\.svg is not a valid picture/);
    await expect(make({ icon: svg(tile).replace('500 500"', '500 400"') })).rejects.toThrow(/must be square/);
  });
});

describe('the app', () => {
  it('has the browser icon of the brand', () => {
    expect(readFileSync(join(APP_DIR, 'favicon.ico')).equals(read('favicon.ico'))).toBe(true);
  });

  const appCopy = () => {
    const [brand, app] = [newFolder(), newFolder()];
    cpSync(BRAND_DIR, brand, { recursive: true });
    cpSync(join(APP_DIR, 'globals.css'), join(app, 'globals.css'));
    return { brand, app, css: () => readFileSync(join(app, 'globals.css'), 'utf8') };
  };

  it('gets new colors and a new icon from the command, and nothing else changes', () => {
    const { brand, app, css } = appCopy();
    const before = css();
    updateApp(brand, app);
    expect(css()).toBe(before);
    writeFileSync(join(brand, 'colors.json'), JSON.stringify({ ...list, main: { ...list.main, 'main-deep': '#5A1030' } }));
    writeFileSync(join(brand, 'favicon.ico'), 'new');
    updateApp(brand, app);
    expect(css()).toContain('--primary: #5A1030;');
    expect(css().replaceAll('#5A1030', list.main['main-deep'])).toBe(before);
    expect(readFileSync(join(app, 'favicon.ico'), 'utf8')).toBe('new');
  });

  it('refuses a style sheet without the marks', () => {
    const { brand, app, css } = appCopy();
    writeFileSync(join(app, 'globals.css'), css().replace('brand:build dark:', 'dark:'));
    expect(() => updateApp(brand, app)).toThrow(/needs the mark "brand:build dark:"/);
  });
});

describe('a drawing', () => {
  const drawing = (shapes, head = 'viewBox="0 0 10 10"') => parseDrawing(`<svg ${head}>${shapes}</svg>`, 'x.svg');

  it('may have a prolog, comments and closing tags, as drawing tools write them', () => {
    const text = '<?xml version="1.0"?>\n<!-- made by hand -->\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="4" data-role="logo" fill="red"></circle></svg>\n';
    expect(parseDrawing(text, 'x.svg').shapes).toEqual([{ tag: 'circle', role: 'logo', attributes: 'r="4"' }]);
  });

  it('loses the notes that drawing tools leave on a shape', () => {
    const { shapes } = drawing('<path id="p1" sodipodi:nodetypes="cc" fill-rule="evenodd" clip-rule="evenodd" d="M0 0" data-role="logo"/>', 'fill="none" viewBox="0 0 10 10"');
    expect(shapes).toEqual([{ tag: 'path', role: 'logo', attributes: 'fill-rule="evenodd" d="M0 0"' }]);
  });

  it.each([
    ['a shape without a role', '<path d="M0 0"/>', /without data-role/],
    ['text', '<text data-role="logo">A</text>', /plain shape/],
    ['a group', '<g><path d="M0 0" data-role="logo"/></g>', /plain shape/],
    ['a picture', '<image href="a.png"/>', /<image>/],
    ['a stroke', '<path d="M0 0" data-role="logo" stroke="#000"/>', /other than its shape and fill.*stroke/],
    ['a style', '<path d="M0 0" data-role="logo" style = "fill:red"/>', /other than its shape and fill/],
    ['a fill in single quotes', `<path d="M0 0" data-role="logo" fill='#000'/>`, /other than its shape and fill/],
    ['a script', '<path d="M0 0" data-role="logo" onclick="alert(1)"/>', /other than its shape and fill/],
    ['no shapes', '', /no shapes/],
  ])('is refused with %s', (_, shapes, reason) => {
    expect(() => drawing(shapes)).toThrow(reason);
  });

  it('is refused without a usable <svg> element', () => {
    const shape = '<path d="M0 0" data-role="logo"/>';
    expect(() => drawing(shape, 'width="10"')).toThrow(/no viewBox/);
    expect(() => drawing(shape, 'viewBox="0 0 10"')).toThrow(/four numbers/);
    expect(() => drawing(shape, 'viewBox="0 0 10 10" fill-rule="evenodd"')).toThrow(/fill-rule on the <svg>/);
    expect(() => parseDrawing('<div/>', 'x.svg')).toThrow(/one <svg>/);
  });
});
