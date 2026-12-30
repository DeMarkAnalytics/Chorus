import identity from "../../public/brand/identity.json";

/** The product name as people read it. Commands, settings and packages have names of their own. */
export const PRODUCT_NAME: string = identity.name;

/** `repository` and `docs` are behind the GitHub and Docs buttons, `sourceCode` is what the license notice offers. */
export const BRAND_LINKS = identity.links;
