interface ImportMetaEnv {
  /** Set by the preview workflows. Shows the preview label and adds noindex. */
  readonly PUBLIC_PREVIEW_LABEL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
