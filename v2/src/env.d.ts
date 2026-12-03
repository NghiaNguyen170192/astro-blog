/// <reference path="../.astro/types.d.ts" />

interface ImportMetaEnv {
  /** Google AdSense publisher id (ca-pub-...). Unset: no ads. */
  readonly PUBLIC_ADSENSE_CLIENT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
