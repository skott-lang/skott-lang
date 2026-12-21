/* E07-S04 (mirrors E07-S03 round 2): stub libskott_json reporting
 * ABI version 999. Only skott_json_abi_version is exported: the
 * load-only harness touches nothing else, so a wrapper that skips
 * its load-time check returns 999 and prints LOAD_OK instead of
 * failing -- which is exactly what test/load-level.test.sh asserts
 * against. Build: cc -shared -fPIC -o libskott_json_stub999.so stub_abi999.c */
unsigned skott_json_abi_version(void) { return 999u; }
