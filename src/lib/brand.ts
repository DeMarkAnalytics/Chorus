import identity from "../../public/brand/identity.json";

/** The product name as people read it. Commands, settings and packages have names of their own. */
export const PRODUCT_NAME: string = identity.name;

/** `repository` and `docs` are behind the GitHub and Docs buttons, `sourceCode` is what the license notice offers. */
export const BRAND_LINKS = identity.links;

/** Addresses of the files in public/brand/. */
export const BRAND_PICTURES = {
  logo: { onLight: "/brand/logo-on-light.svg", onDark: "/brand/logo-on-dark.svg" },
  mark: { onLight: "/brand/mark-on-light.svg", onDark: "/brand/mark-on-dark.svg" },
  /** For 16 to 48 px, the same in light and dark. */
  icon: "/brand/icon-small.svg",
  homeScreenApple: "/brand/home-screen-180.png",
  homeScreen: [192, 512].map((size) => ({ size, src: `/brand/home-screen-${size}.png` })),
  linkPreview: { url: "/brand/link-preview-1200x630.png", width: 1200, height: 630 },
};
