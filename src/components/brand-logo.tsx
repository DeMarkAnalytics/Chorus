import { BRAND_PICTURES, PRODUCT_NAME } from "@/lib/brand";
import { cn } from "@/lib/utils";

interface BrandLogoProps {
  /** `logo` is the mark with the name, `mark` the shape alone. */
  kind?: "logo" | "mark";
  /** Sets the height, at least 24 px. The width follows. */
  className?: string;
}

/** The logo for light and for dark. The hidden one is not read out either. */
export function BrandLogo({ kind = "logo", className }: BrandLogoProps) {
  const { onLight, onDark } = BRAND_PICTURES[kind];
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={onLight} alt={PRODUCT_NAME} className={cn("w-auto dark:hidden", className)} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={onDark} alt={PRODUCT_NAME} className={cn("hidden w-auto dark:block", className)} />
    </>
  );
}
