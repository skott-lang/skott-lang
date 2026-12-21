/* E09-S01 probe 7 C shim (authored for SPK-STDNET): increments a u32.
   Pure, stateless, no pointers/IO/threads: the axiom in main.rt
   (requires x < 4294967295, ensures result == x+1) holds on every call. */
#include <stdint.h>

uint32_t probe_inc(uint32_t x) { return x + 1u; }
