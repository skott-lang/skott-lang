// Shiki theme reading the frozen --syn-* tokens (design-spec §3.2/§6.3): no hex
// here, so a token change repaints syntax everywhere. Scopes come from
// packages/transpiler/grammar/skott.tmLanguage.json (single grammar source).
export const synTheme = {
  name: 'skott-syn',
  type: 'dark',
  colors: {
    'editor.background': '#00000000',
    'editor.foreground': 'var(--color-syn-default)',
  },
  tokenColors: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: 'var(--color-syn-comment)', fontStyle: 'italic' } },
    { scope: ['keyword.control.contract', 'support.variable.property'], settings: { foreground: 'var(--color-syn-contract)', fontStyle: 'bold' } },
    { scope: ['entity.name.type', 'support.type', 'entity.name.class'], settings: { foreground: 'var(--color-syn-type)' } },
    { scope: ['string', 'string.quoted', 'constant.character'], settings: { foreground: 'var(--color-syn-str)' } },
    { scope: ['constant.numeric', 'constant.language'], settings: { foreground: 'var(--color-syn-num)' } },
    { scope: ['keyword', 'storage.type', 'storage.modifier', 'keyword.control', 'keyword.declaration', 'keyword.modifier'], settings: { foreground: 'var(--color-syn-kw)' } },
    { scope: ['entity.name.function', 'support.function'], settings: { foreground: 'var(--color-syn-fn)' } },
    { scope: ['meta.embedded'], settings: { foreground: 'var(--color-syn-str)' } },
    { scope: ['variable', 'meta', 'punctuation', 'keyword.operator', 'operator'], settings: { foreground: 'var(--color-syn-punct)' } },
    { scope: ['entity.name.tag', 'support.constant.property-value'], settings: { foreground: 'var(--color-syn-default)' } },
  ],
};
