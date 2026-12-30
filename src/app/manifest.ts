import type { MetadataRoute } from "next";
import colors from "../../public/brand/colors.json";
import { BRAND_PICTURES, PRODUCT_NAME } from "@/lib/brand";

/** Name, pictures and color for the home screen of an Android phone. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: PRODUCT_NAME,
    short_name: PRODUCT_NAME,
    start_url: "/",
    display: "browser",
    background_color: colors.roles.background.light,
    theme_color: colors.roles.background.light,
    icons: BRAND_PICTURES.homeScreen.flatMap(({ size, src }) =>
      (["any", "maskable"] as const).map((purpose) => ({ src, sizes: `${size}x${size}`, type: "image/png", purpose }))),
  };
}
