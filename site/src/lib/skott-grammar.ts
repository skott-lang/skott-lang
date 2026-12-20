// Minimal TextMate grammar registering the `skott` language with Shiki.
// Scopes map onto the frozen syn-theme tokenColors (syn-* tokens).
import type { LanguageRegistration } from 'shiki';

export const skottGrammar: LanguageRegistration = {
  name: 'skott',
  scopeName: 'source.skott',
  repository: {},
  patterns: [
    { match: '//.*$', name: 'comment.line.double-slash.skott' },
    { match: '"([^"\\\\]|\\\\.)*"', name: 'string.quoted.double.skott' },
    { match: '\\b(requires|ensures|old)\\b', name: 'keyword.control.skott' },
    { match: '\\b(fn|mut|record|impl|switch|let|return)\\b', name: 'storage.type.skott' },
    { match: '\\b\\d+(\\.\\d+)?\\b', name: 'constant.numeric.skott' },
    { match: '\\b[A-Z][A-Za-z0-9_]*\\b', name: 'entity.name.type.skott' },
    { match: '\\b[A-Za-z_][A-Za-z0-9_]*(?=\\()', name: 'entity.name.function.skott' },
    { match: '[{}();,:]', name: 'punctuation.skott' },
  ],
};
