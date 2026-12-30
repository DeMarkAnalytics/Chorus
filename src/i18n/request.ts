// src/i18n/request.ts
// Server-side i18n configuration for next-intl

import { getRequestConfig } from 'next-intl/server';
import { cookies } from 'next/headers';
import { locales, defaultLocale, type Locale } from './config';
import { withProductName } from './product-name';

export default getRequestConfig(async () => {
  // Read locale from cookie (set by client-side LocaleProvider)
  const cookieStore = await cookies();
  const cookieLocale = cookieStore.get('chorus-locale')?.value;
  const locale: Locale =
    cookieLocale && locales.includes(cookieLocale as Locale)
      ? (cookieLocale as Locale)
      : defaultLocale;

  return {
    locale,
    messages: withProductName((await import(`../../messages/${locale}.json`)).default),
  };
});
