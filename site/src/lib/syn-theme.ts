// Custom Shiki theme built from the --syn-* tokens (css/tokens.css / global.css @theme).
// Dark-only (§11): disc-ramp hues + the single cold accent, all ≥4.5:1 on the code backing.
import type { ThemeRegistrationAny } from 'shiki';

export const synTheme: ThemeRegistrationAny = {
  name: 'skott-syn',
  type: 'dark',
  colors: {
    'editor.background': '#0A0E14',
    'editor.foreground': '#EDEFF5',
  },
  tokenColors: [
    { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#9AA5BC', fontStyle: 'italic' } },
    { scope: ['keyword', 'storage.type', 'storage.modifier', 'keyword.control'], settings: { foreground: '#FFA24D' } },
    { scope: ['entity.name.function', 'support.function'], settings: { foreground: '#EDEFF5' } },
    { scope: ['entity.name.type', 'support.type', 'entity.name.class'], settings: { foreground: '#FFCB8A' } },
    { scope: ['string', 'string.quoted'], settings: { foreground: '#FFE9D2' } },
    { scope: ['constant.numeric', 'constant.language'], settings: { foreground: '#FF8C42' } },
    { scope: ['variable', 'meta', 'punctuation', 'operator', 'keyword.operator'], settings: { foreground: '#9AA5BC' } },
    { scope: ['entity.name.tag', 'support.constant.property-value'], settings: { foreground: '#A9C7F5' } },
    { scope: ['support.variable.property', 'entity.other.attribute-name'], settings: { foreground: '#A9C7F5', fontStyle: 'bold' } },
  ],
};
