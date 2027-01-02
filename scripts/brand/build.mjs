// brand:build: makes every brand file from the five drawings in source/ and colors.json. See docs/BRAND.md.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { readColors } from './colors.mjs';
import { paint, readDrawing, svgFile } from './drawing.mjs';
import { makeIco } from './ico.mjs';
import { withColors } from './styles.mjs';

export const BRAND_DIR = fileURLToPath(new URL('../../public/brand/', import.meta.url));
export const APP_DIR = fileURLToPath(new URL('../../src/app/', import.meta.url));
export const DRAWINGS = ['logo', 'name', 'mark', 'icon', 'icon-small'];

const TILE = 'logo-tile';
// Android may cut a home screen picture to a circle of 80 % of its width. At 92 % the mark stays inside.
const ANDROID_SCALE = 0.92;
// The middle square of the link preview is 630 px, and some sites show only that.
const LINK_PREVIEW = { width: 1200, height: 630, logoWidth: 534, logoHeight: 315 };

const png = (svg) => sharp(Buffer.from(svg)).png({ compressionLevel: 9 });

/** Makes all files in memory: file name -> content. */
export async function makeBrandFiles(dir = BRAND_DIR) {
  const colors = readColors(join(dir, 'colors.json'));
  const drawings = Object.fromEntries(DRAWINGS.map((d) => [d, readDrawing(join(dir, 'source', `${d}.svg`))]));
  const { icon, 'icon-small': iconSmall } = drawings;

  const inTheme = (theme) => (role) => (Object.hasOwn(colors, role) ? colors[role] : fail(`a drawing uses the role "${role}", which colors.json does not have`))[theme];
  // The icon and the pictures exist once, for light and dark places alike.
  const onTile = (role) => {
    const light = inTheme('light')(role);
    if (light !== inTheme('dark')(role)) fail(`the icon uses "${role}", so its light and dark value must be the same`);
    return light;
  };
  const logoOnTile = (role) => onTile(role === 'logo' ? 'logo-on-tile' : role);

  for (const d of [icon, iconSmall]) {
    if (d.box[2] !== d.box[3]) fail(`${d.name} must be square`);
    if (d.shapes.filter((s) => s.role === TILE).length !== 1) fail(`${d.name} needs exactly one shape with the role ${TILE}`);
  }

  // Fits a drawing into a w x h box in the middle of a picture that is filled with the tile color.
  const onFullTile = (drawing, colorOf, width, height, w, h) => png(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${onTile(TILE)}"/>`
    + `<svg x="${(width - w) / 2}" y="${(height - h) / 2}" width="${w}" height="${h}" viewBox="${drawing.box.join(' ')}">${paint(drawing, colorOf)}</svg></svg>`,
  ).removeAlpha().toBuffer();
  const iconWithoutTile = { ...icon, shapes: icon.shapes.filter((s) => s.role !== TILE) };
  const square = (size, scale = 1) => onFullTile(iconWithoutTile, onTile, size, size, size * scale, size * scale);
  const smallIcon = (size) => png(svgFile(iconSmall, onTile, size)).toBuffer();

  const files = {};
  for (const kind of ['logo', 'name', 'mark']) {
    files[`${kind}-on-light.svg`] = svgFile(drawings[kind], inTheme('light'));
    files[`${kind}-on-dark.svg`] = svgFile(drawings[kind], inTheme('dark'));
    files[`${kind}-one-color.svg`] = svgFile(drawings[kind], () => 'currentColor');
  }
  files['icon.svg'] = svgFile(icon, onTile);
  files['icon-small.svg'] = svgFile(iconSmall, onTile);
  files['plugin.svg'] = svgFile(icon, onTile, 256);
  files['favicon.ico'] = makeIco(await Promise.all([16, 32, 48].map(async (size) => ({ size, png: await smallIcon(size) }))));
  files['search-result-96.png'] = await smallIcon(96);
  files['home-screen-180.png'] = await square(180);
  files['home-screen-192.png'] = await square(192, ANDROID_SCALE);
  files['home-screen-512.png'] = await square(512, ANDROID_SCALE);
  files['organization-500.png'] = await square(500);
  files['chat-app-512.png'] = await square(512);

  const { width, height, logoWidth, logoHeight } = LINK_PREVIEW;
  files[`link-preview-${width}x${height}.png`] = await onFullTile(drawings.logo, logoOnTile, width, height, logoWidth, logoHeight);
  // A mistake in a drawing, such as an attribute that is there twice, would otherwise only show in a browser.
  for (const [file, content] of Object.entries(files).filter(([n]) => n.endsWith('.svg'))) {
    await sharp(Buffer.from(content)).metadata().catch((error) => fail(`${file} is not a valid picture. Check its drawing: ${error.message}`));
  }
  return files;
}

function fail(why) {
  throw new Error(why);
}

export async function buildBrand(dir = BRAND_DIR) {
  const files = await makeBrandFiles(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return Object.keys(files);
}

/** Puts the colors and the browser icon into the app. A trial with a copy of the folder leaves the app alone. */
export function updateApp(dir = BRAND_DIR, app = APP_DIR) {
  const styles = join(app, 'globals.css');
  writeFileSync(styles, withColors(readFileSync(styles, 'utf8'), readColors(join(dir, 'colors.json'))));
  copyFileSync(join(dir, 'favicon.ico'), join(app, 'favicon.ico'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ? resolve(process.argv[2]) : BRAND_DIR;
  try {
    const names = await buildBrand(dir);
    process.stdout.write(`Made ${names.length} files in ${dir}\n`);
    if (relative(BRAND_DIR, dir) === '') {
      updateApp();
      process.stdout.write('Updated src/app/globals.css and src/app/favicon.ico\n');
    }
  } catch (error) {
    process.stderr.write(`brand:build: ${error.message}\n`);
    process.exitCode = 1;
  }
}
