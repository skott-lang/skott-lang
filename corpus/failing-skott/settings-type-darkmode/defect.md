# settings-type-darkmode

Injected type defect into corpus/programs/dev/settings_parser.skott line 54: replace "settings.DarkMode = value == \"yes\" || value == \"true\"" with "settings.DarkMode = value".

Build: bazel build //tests/skott_e03s09/settings-type-darkmode:settings_type_darkmode_unproved on r38 as skott, compiler rev 3237c1496bb7566637d2bacf51c67d8c984d4e56 (transpiled locally by @skott-lang/transpiler).
