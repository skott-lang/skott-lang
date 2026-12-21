#!/usr/bin/env python3
"""Generate corpus/failing/ and corpus/failing-heldout/ (E01-S06, SPK4).

For each case below: apply one line-level edit to the cached original
(~/.cache/skott/originals/<rev>/rattle/tests/first_programs/<prog>/src/main.rt),
rsync the mutated file into the skott-owned pinned-tree copy on r38
(tests/skott_s3/<prog>/src/main.rt, same mechanics as scripts/r38-gate.sh),
build as user `skott` with nice/taskset, and capture the verbatim compiler
error block. Writes per case: edit.json ({file,line,old,new} against the
cached original), compiler.txt (verbatim compiler text), defect.md
(injected-defect description), expected.json ({code,file,line,column,
columnUnit}); labels (code) come from the injected defect's class, the
coordinates from the compiler text -- never from any parser.

Usage: python3 scripts/gen-failing-corpus.py [case-id ...]   (default: all)
Env: SKOTT_R38_HOST (default 192.168.1.40), SKOTT_REV override.
"""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REV = os.environ.get(
    "SKOTT_REV", "3237c1496bb7566637d2bacf51c67d8c984d4e56"
)
HOST = os.environ.get("SKOTT_R38_HOST", "192.168.1.40")
CACHE = Path.home() / ".cache/skott/originals" / REV / "rattle/tests/first_programs"
GATE = "/data/skott-run/skott-gate"
COLUMN_UNIT = "codepoint"  # measured on r38, see docs/gates/M0-spk4.md

CODES = {
    "parse": "RATTLE-PARSE",
    "type": "RATTLE-TYPE-BORROW",
    "proof": "RATTLE-PROOF-OBLIGATION",
    "link": "RATTLE-BUILD-LINK",
}
# (set, program, case_id, class, old_line, new_text, occurrence, description)
CASES = [
    # ---- dev: bank ----
    ("failing", "bank", "bank-parse-main", "parse",
     "fn main() -> Result<(), Box<dyn std::error::Error>> {",
     "fn main() -> Result<(), Box<dyn std::error::Error>> ( {", 0,
     "Replace the opening brace of main with '( {' (syntax error at the brace)."),
    ("failing", "bank", "bank-type-div", "type",
     '    format!("{}.{:02}", cents / 100, cents % 100)',
     '    format!("{}.{:02}", cents / true, cents % 100)', 0,
     "Divide u64 cents by bool true (type mismatch in dollars)."),
    ("failing", "bank", "bank-proof-open", "proof",
     "    fn open(&mut self, owner: &str, cents: u64) -> u32 {",
     "    fn open(&mut self, owner: &str, cents: u64) -> u32\n        ensures { result \u2264 1 }\n    {", 0,
     "Add a false ensures (result <= 1) to Bank::open, which returns the account count."),
    # ---- dev: fraction_arithmetic ----
    ("failing", "fraction_arithmetic", "fraction-parse-gcd", "parse",
     "fn gcd(a: i64, b: i64) -> i64 {",
     "fn gcd(a: i64, b: i64) -> i64", 0,
     "Drop the opening brace of gcd (missing-brace syntax error)."),
    ("failing", "fraction_arithmetic", "fraction-type-mod", "type",
     "    if b == 0 { a.abs() } else { gcd(b, a % b) }",
     "    if b == 0 { a.abs() } else { gcd(b, a % true) }", 0,
     "Take i64 a modulo bool true (type mismatch in gcd)."),
    ("failing", "fraction_arithmetic", "fraction-proof-gcd", "proof",
     "fn gcd(a: i64, b: i64) -> i64 {",
     "fn gcd(a: i64, b: i64) -> i64\n    ensures { result \u2261 pos 0 }\n{", 0,
     "Add a false ensures (result == 0) to gcd, which returns nonzero values."),
    # ---- dev: grades ----
    ("failing", "grades", "grades-type-best", "type",
     "        let best = student.scores.iter().max().unwrap();",
     "        let best: bool = student.scores.iter().max().unwrap();", 0,
     "Annotate best as bool while max() yields &u32 (type mismatch)."),
    ("failing", "grades", "grades-link-dupmain", "link",
     "fn main() {",
     "fn main() {}\nfn main() {", 0,
     "Define main twice (duplicate-definition build error)."),
    ("failing", "grades", "grades-parse-grade", "parse",
     "    fn grade(&self) -> Grade {",
     "    fn grade(&self) -> Grade", 0,
     "Drop the opening brace of Student::grade (missing-brace syntax error)."),
    # ---- dev: meter_ring_buffer ----
    ("failing", "meter_ring_buffer", "meter-proof-amount", "proof",
     "    fn amount(&self) -> u32;",
     "    fn amount(&self) -> u32\n        ensures { result \u2264 1 };", 0,
     "Add a false trait ensures (result <= 1) to Measure::amount; Reading::amount returns liters."),
    ("failing", "meter_ring_buffer", "meter-type-total", "type",
     "        let total: u32 = self.items.iter().map(|item| item.amount()).sum();",
     "        let total: bool = self.items.iter().map(|item| item.amount()).sum();", 0,
     "Annotate total as bool while sum() yields u32 (type mismatch)."),
    ("failing", "meter_ring_buffer", "meter-parse-main", "parse",
     "fn main() {",
     "fn main( {", 0,
     "Replace main's parameter list with '( {' (syntax error)."),
    # ---- dev: rpn ----
    ("failing", "rpn", "rpn-type-plus", "type",
     "            Token::Plus => left + right,",
     "            Token::Plus => left + true,", 0,
     "Add bool true to i64 left (type mismatch in evaluate)."),
    ("failing", "rpn", "rpn-proof-tokenize", "proof",
     "fn tokenize(input: &str) -> Result<Vec<Token>, String> {",
     "fn tokenize(input: &str) -> Result<Vec<Token>, String>\n    ensures { result \u2261 Ok(vec![]) }\n{", 0,
     "Add a false ensures (result == Ok(vec![])) to tokenize."),
    ("failing", "rpn", "rpn-link-nomain", "link",
     "fn main() {",
     "fn not_main() {", 0,
     "Rename main to not_main (link-step error: no main defined; compiler gives no span)."),
    # ---- dev: search_tree ----
    ("failing", "search_tree", "search-proof-height", "proof",
     "    fn height(&self) -> usize {",
     "    fn height(&self) -> usize\n        ensures { result \u2264 1 }\n    {", 0,
     "Add a false ensures (result <= 1) to Node::height (trees here are taller)."),
    ("failing", "search_tree", "search-parse-main", "parse",
     "fn main() {",
     "fn main( {", 0,
     "Replace main's parameter list with '( {' (syntax error)."),
    ("failing", "search_tree", "search-type-current", "type",
     "        let mut current = &self.root;",
     "        let mut current = &mut self.root;", 0,
     "Bind current as &mut while contains() rebinds it as & (type/borrow mismatch)."),
    # ---- dev: settings_parser ----
    ("failing", "settings_parser", "settings-parse-match", "parse",
     "        match key.trim() {",
     "        match key.trim() (", 0,
     "Replace the match block's opening brace with '(' (syntax error)."),
    ("failing", "settings_parser", "settings-type-darkmode", "type",
     '            "dark_mode" => settings.dark_mode = value == "yes" || value == "true",',
     '            "dark_mode" => settings.dark_mode = value,', 0,
     "Assign &str value to bool dark_mode (type mismatch)."),
    ("failing", "settings_parser", "settings-link-dupmain", "link",
     "fn main() {",
     "fn main() {}\nfn main() {", 0,
     "Define main twice (duplicate-definition build error)."),
    # ---- dev: shapes ----
    ("failing", "shapes", "shapes-type-total", "type",
     "    let total: f64 = shapes.iter().map(|s| s.area()).sum();",
     "    let total: bool = shapes.iter().map(|s| s.area()).sum();", 0,
     "Annotate total as bool while sum() yields f64 (type mismatch)."),
    ("failing", "shapes", "shapes-parse-trait", "parse",
     "trait Shape {",
     "trait Shape", 0,
     "Drop the opening brace of trait Shape (missing-brace syntax error)."),
    ("failing", "shapes", "shapes-link-dupmain", "link",
     "fn main() {",
     "fn main() {}\nfn main() {", 0,
     "Define main twice (duplicate-definition build error)."),
    # ---- dev: todo ----
    ("failing", "todo", "todo-link-dupmain", "link",
     "fn main() {",
     "fn main() {}\nfn main() {", 0,
     "Define main twice (duplicate-definition build error)."),
    ("failing", "todo", "todo-proof-apply", "proof",
     "        pub fn apply(&mut self, command: Command) -> Result<(), &'static str> {",
     "        pub fn apply(&mut self, command: Command) -> Result<(), &'static str>\n            ensures { result \u2261 Ok(tt) }\n        {", 0,
     "Add a false ensures (result == Ok(tt)) to List::apply, which also returns Err."),
    ("failing", "todo", "todo-type-done", "type",
     '                    self.tasks.get_mut(index).ok_or("no such task")?.done = true;',
     '                    self.tasks.get_mut(index).ok_or("no such task")?.done = 1;', 0,
     "Assign integer 1 to bool done (type mismatch)."),
    # ---- dev: word_frequency ----
    ("failing", "word_frequency", "wordfreq-parse-main", "parse",
     "fn main() {",
     "fn main( {", 0,
     "Replace main's parameter list with '( {' (syntax error)."),
    ("failing", "word_frequency", "wordfreq-type-letters", "type",
     "    let letters: usize = words.iter().map(|w| w.len()).sum();",
     "    let letters: bool = words.iter().map(|w| w.len()).sum();", 0,
     "Annotate letters as bool while sum() yields usize (type mismatch)."),
    ("failing", "word_frequency", "wordfreq-link-nomain", "link",
     "fn main() {",
     "fn not_main() {", 0,
     "Rename main to not_main (link-step error: no main defined; compiler gives no span)."),
    # ---- held-out (frozen; never used to write or tune the parser) ----
    ("failing-heldout", "bowling_night", "bowling-parse-main", "parse",
     "fn main() {",
     "fn main( {", 0,
     "Replace main's parameter list with '( {' (syntax error)."),
    ("failing-heldout", "dungeon_crawl", "dungeon-type-isalive", "type",
     "    fn is_alive(&self) -> bool {",
     "    fn is_alive(&self) -> u32 {", 0,
     "Declare is_alive -> u32 while its body yields bool (type mismatch)."),
    ("failing-heldout", "library_loans", "library-link-dupmain", "link",
     "fn main() {",
     "fn main() {}\nfn main() {", 0,
     "Define main twice (duplicate-definition build error)."),
    ("failing-heldout", "matrix_product", "matrix-parse-main", "parse",
     "fn main() -> Result<(), String> {",
     "fn main() -> Result<(), String> ( {", 0,
     "Replace main's opening brace with '( {' (syntax error)."),
    ("failing-heldout", "maze", "maze-type-grid", "type",
     "    let mut grid: Grid = MAZE.iter().map(|line| line.chars().collect()).collect();",
     "    let mut grid: bool = MAZE.iter().map(|line| line.chars().collect()).collect();", 0,
     "Annotate grid as bool while the collect() yields Grid (type mismatch)."),
    ("failing-heldout", "prime_explorer", "prime-link-nomain", "link",
     "fn main() {",
     "fn not_main() {", 0,
     "Rename main to not_main (link-step error: no main defined; compiler gives no span)."),
    ("failing-heldout", "sequences", "sequences-proof-gcd", "proof",
     "fn gcd(a: u64, b: u64) -> u64 {",
     "fn gcd(a: u64, b: u64) -> u64\n    ensures { result \u2264 1 }\n{", 0,
     "Add a false ensures (result <= 1) to gcd, which returns larger values."),
    ("failing-heldout", "tic_tac_toe", "tictactoe-type-marks", "type",
     "            let marks: Vec<&str> = row",
     "            let marks: Vec<bool> = row", 0,
     "Annotate marks as Vec<bool> while the row collects &str marks (type mismatch)."),
    ("failing-heldout", "weekly_timesheet", "weekly-proof-paid", "proof",
     "    fn paid_minutes(&self) -> u32 {",
     "    fn paid_minutes(&self) -> u32\n        ensures { result \u2264 1 }\n    {", 0,
     "Add a false ensures (result <= 1) to paid_minutes (entries exceed one minute)."),
    ("failing-heldout", "game_of_life", "life-proof-population", "proof",
     "    fn population(&self) -> usize {",
     "    fn population(&self) -> usize\n        ensures { result \u2264 1 }\n    {", 0,
     "Add a false ensures (result <= 1) to population (worlds hold more cells)."),
]


def ssh(args, input_text=None, timeout=600):
    cmd = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
           "-o", "LogLevel=ERROR", f"skott@{HOST}"] + args
    return subprocess.run(cmd, input=input_text, capture_output=True,
                          text=True, timeout=timeout)


def remote_build(program, target, mutated_path):
    """Copy mutated main.rt into the skott-owned tree copy and bazel-build."""
    setup = (
        f"cd {GATE}/work/src/rattle && d=tests/skott_s3/{program} && "
        f"if [ ! -f $d/BUILD.bazel ]; then rm -rf $d; mkdir -p $d/src; "
        f"cp tests/first_programs/{program}/BUILD.bazel tests/first_programs/{program}/expected.txt $d/ 2>/dev/null || cp tests/first_programs/{program}/BUILD.bazel $d/; "
        f"printf '\\nload(\"//bazel:rules.bzl\", \"rattle_binary\")\\nrattle_binary(name = \"{program}_unproved\", proved = False, deps = [\"//library/std\"])\\n' >> $d/BUILD.bazel; fi"
    )
    r0 = ssh(["bash", "-s"], input_text=setup + "\n", timeout=120)
    if r0.returncode != 0:
        raise RuntimeError(f"remote setup failed for {program}: {(r0.stdout or '') + (r0.stderr or '')}")
    dest = f"{GATE}/work/src/rattle/tests/skott_s3/{program}/src/main.rt"
    r = subprocess.run(
        ["scp", "-o", "BatchMode=yes", "-o", "LogLevel=ERROR", str(mutated_path),
         f"skott@{HOST}:{dest}"], capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise RuntimeError(f"scp to r38 failed for {program}: {r.stderr}")
    script = (
        f"cd {GATE}/work/src/rattle && export HOME={GATE}/home && "
        f"nice -n 15 taskset -c 0-23 /data/skott/toolchain/bin/bazel "
        f"--output_user_root={GATE}/bazel-root build "
        f"'//tests/skott_s3/{program}:{target}' 2>&1"
    )
    r = ssh(["bash", "-s"], input_text=script + "\n", timeout=900)
    return r.returncode, (r.stdout or "") + (r.stderr or "")


def extract_block(log):
    """Verbatim compiler error block: first 'error:' line through 'found N errors'."""
    lines = log.split("\n")
    start = next((i for i, l in enumerate(lines) if l.startswith("error:")), None)
    if start is None:
        return None
    end = start
    for i in range(start, len(lines)):
        if re.match(r"found \d+ errors?$", lines[i].strip()):
            end = i
            break
        end = i
    else:
        # spanless link error: keep just the error line(s) before bazel prose
        end = start
        while end + 1 < len(lines) and not re.match(r"^(Target|ERROR|INFO|Use )", lines[end + 1]):
            end += 1
    return "\n".join(lines[start:end + 1]).rstrip("\n") + "\n"


def check_class(cls, block):
    if cls == "proof":
        return "has goals that proofs/" in block
    if cls == "link":
        return ("already taken" in block
                or "must be defined in the crate's root" in block
                or "doesn't implement `Termination`" in block)
    if cls == "parse":
        return bool(re.search(r"^error: (expected|this brace is never closed)", block, re.M))
    if cls == "type":
        # Require a genuine type/borrow marker (mirrors the parser's type
        # leg in 3237c149.ts classify): a bare non-proof `error:` — e.g. a
        # misfired injection producing a parse error — must NOT pass as type.
        if "has goals that proofs/" in block:
            return False
        if "doesn't implement `Termination`" in block:
            return False  # link class, not type
        message = next((l[len("error: "):] for l in block.splitlines()
                        if l.startswith("error: ")), "")
        return bool(
            re.match(r"expected `[^`]+`, found ", message)
            or "doesn't implement" in message
            or "has no method" in message
            or "no field" in message
            or "visible field" in message
            or "can't be indexed" in message
            or "is not in scope" in message
            or "nothing named" in message
            or "not in scope" in message
            or re.match(r"this (function|call) takes \d+ arguments", message)
        )
    return False


def expected_coords(cls, block):
    """(file, line, column) from the compiler text; link-step errors are spanless."""
    if cls == "proof":
        m = re.search(r"has goals that proofs/ doesn't answer\n\s*--> \S+:(\d+):(\d+)", block)
    else:
        m = re.search(r"--> \S+:(\d+):(\d+)", block)
    if not m:
        return "src/main.rt", None, None
    return "src/main.rt", int(m.group(1)), int(m.group(2))


def main():
    only = set(sys.argv[1:])
    cases = [c for c in CASES if not only or c[2] in only]
    if not cases:
        print("no cases selected", file=sys.stderr)
        return 2
    tmp = Path("/tmp/skott-failing-gen")
    tmp.mkdir(exist_ok=True)
    for (root, prog, case_id, cls, old, new, occ, desc) in cases:
        orig_path = CACHE / prog / "src" / "main.rt"
        lines = orig_path.read_text().split("\n")
        hits = [i for i, l in enumerate(lines) if l == old]
        if len(hits) <= occ:
            print(f"FAIL {case_id}: old line not found (occ {occ}): {old!r}", file=sys.stderr)
            return 1
        idx = hits[occ]
        mutated = lines[:idx] + new.split("\n") + lines[idx + 1:]
        mut_path = tmp / f"{case_id}.rt"
        mut_path.write_text("\n".join(mutated))
        target = prog if cls == "proof" else f"{prog}_unproved"
        rc, log = remote_build(prog, target, mut_path)
        block = extract_block(log)
        if rc == 0 or block is None or not check_class(cls, block):
            print(f"FAIL {case_id}: rc={rc} class-marker mismatch for {cls}", file=sys.stderr)
            print("--- log excerpt ---\n" + "\n".join(
                l for l in log.split("\n") if l.startswith("error:") or "-->" in l or "goal " in l)[:3000], file=sys.stderr)
            return 1
        file_, line_no, col_no = expected_coords(cls, block)
        case_dir = ROOT / "corpus" / root / case_id
        case_dir.mkdir(parents=True, exist_ok=True)
        (case_dir / "edit.json").write_text(json.dumps([{
            "file": f"rattle/tests/first_programs/{prog}/src/main.rt",
            "line": idx + 1, "old": old, "new": new,
        }], indent=2, ensure_ascii=False) + "\n")
        (case_dir / "compiler.txt").write_text(block)
        (case_dir / "defect.md").write_text(
            f"# {case_id}\n\n{desc}\n\nBuild: `bazel build //tests/skott_s3/{prog}:{target}` "
            f"on r38 as skott, compiler rev {REV}.\n")
        (case_dir / "expected.json").write_text(json.dumps({
            "code": CODES[cls], "file": file_, "line": line_no,
            "column": col_no, "columnUnit": COLUMN_UNIT,
        }, indent=2) + "\n")
        print(f"OK {case_id} rc={rc} line={line_no} col={col_no}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
