#!/usr/bin/env python3
"""SPK2 lemma-pick fine-tune (E04-S06 AC1): QLoRA/LoRA SFT on
(goal, tactic) -> lemmas pairs, on the E04-S04 base model
(Qwen/Qwen2.5-1.5B-Instruct, <=3B, Apache-2.0).

Hardware contract (r141): RTX 2080 Super 8 GB, Turing (sm_75):
fp16 only, no bf16, sdpa attention (flash-attention unsupported).
QLoRA: 4-bit NF4 + double quant, fp16 compute; plain LoRA loads
fp16. HF_HOME and checkpoints live under /data/bulk/spk2 (set
HF_HOME in the launch line; --out must be under /data/bulk when
--require-bulk is passed, which the launch line does).

Split guard (fail closed): pairs whose file is under a held-out
crate from pairs.manifest.json are dropped from training, and any
leak after filtering aborts with exit 2. The training pool is the
manifest's complement; with --limit a deterministic prefix of the
shuffled training pool is used (smoke runs).

Resumable: checkpoints are written by Trainer every
--save-steps; re-running with --resume auto resumes from the last
checkpoint-* under --out. Wall clock: --wall-clock-seconds
(default 3 days) stops training cleanly via a Trainer callback
(control.should_training_stop) so the last checkpoint stands.

Usage (r141, detached):
  HF_HOME=/data/bulk/spk2/hf-cache nohup \
  /data/skott-run/jeeves-train/venv/bin/python train-spk2.py \
    --data /data/bulk/spk2/data/pairs.jsonl \
    --manifest /data/bulk/spk2/data/pairs.manifest.json \
    --base Qwen/Qwen2.5-1.5B-Instruct --out /data/bulk/spk2/ckpt \
    --fp16 --qlora --require-bulk --resume auto \
    > /data/bulk/spk2/logs/train.log 2>&1 &
"""
import argparse
import hashlib
import json
import os
import random
import sys
import time

HELD_OUT_PREFIXES = ("tests/programs/", "examples/")


def held_out_crate(file):
    """Held-out crate dir for a tree-relative file path, or None."""
    if file.startswith("tests/programs/"):
        return "/".join(file.split("/")[:3])
    if file.startswith("examples/"):
        return "/".join(file.split("/")[:2])
    return None


def is_held_out(file, held_out_crates):
    crate = held_out_crate(file)
    return crate is not None and crate in set(held_out_crates)


def _prefix_crate_independent(file):
    """Held-out crate derived by raw path segments, independently of
    held_out_crate/is_held_out, so the post-filter leak check below
    does not reuse the filter's own predicate."""
    seg = file.split("/")
    if len(seg) >= 3 and seg[0] == "tests" and seg[1] == "programs":
        return "/".join(seg[:3])
    if len(seg) >= 2 and seg[0] == "examples":
        return "/".join(seg[:2])
    return None


def filter_train_pairs(pairs, held_out_crates):
    """Training pool = manifest complement. Returns (kept, dropped)."""
    held = set(held_out_crates)
    kept = [p for p in pairs if not is_held_out(p.get("file", ""), held)]
    dropped = len(pairs) - len(kept)
    kept_crates = {_prefix_crate_independent(p.get("file", "")) for p in kept}
    leaks = kept_crates & held
    if leaks:
        raise ValueError(f"split guard leak: held-out crates in train pool: {sorted(leaks)}")
    return kept, dropped


def verify_pairs_against_manifest(data_bytes, manifest):
    """Fail closed (ValueError) unless --data bytes/count match the manifest."""
    expected_sha = manifest.get("pairsSha256")
    if not isinstance(expected_sha, str) or len(expected_sha) != 64:
        raise ValueError("manifest pairsSha256 missing/invalid — cannot bind --data to the committed manifest")
    actual_sha = hashlib.sha256(data_bytes).hexdigest()
    if actual_sha != expected_sha:
        raise ValueError(f"pairs sha256 {actual_sha} != manifest {expected_sha} (stale/wrong --data file; refusing to train)")
    count = sum(1 for line in data_bytes.decode("utf8").splitlines() if line.strip())
    expected_count = manifest.get("pairCount")
    if not isinstance(expected_count, int) or count != expected_count:
        raise ValueError(f"pair count {count} != manifest pairCount {expected_count} (refusing to train)")
    return actual_sha


def load_or_create_box_start(out_dir, now=None):
    """Return the persisted 3-day box start epoch under --out.

    First launch writes box-start.json; every resume reuses it, so
    the deadline (start + --wall-clock-seconds) is never extended
    by relaunching. Corrupt state fails closed (ValueError)."""
    if now is None:
        now = time.time()
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "box-start.json")
    if os.path.exists(path):
        with open(path, encoding="utf8") as fh:
            data = json.load(fh)
        start = data.get("boxStartEpoch")
        if not isinstance(start, (int, float)):
            raise ValueError(f"corrupt box-start.json at {path}: boxStartEpoch missing")
        return float(start)
    with open(path, "w", encoding="utf8") as fh:
        json.dump({"boxStartEpoch": now}, fh)
    return float(now)


def format_example(pair):
    goal = (pair.get("goal") or pair.get("declaration") or "").strip()
    tactic = pair.get("tactic") or "grind"
    lemmas = ", ".join(pair.get("lemmas") or [])
    prompt = f"Goal:\n{goal}\nTactic: {tactic}\nLemmas:"
    return prompt, " " + lemmas if lemmas else ""


class DeadlineCallback:
    """TrainerCallback-compatible wall-clock stop (duck-typed import)."""

    def __init__(self, deadline):
        self.deadline = deadline

    def on_step_end(self, args, state, control, **kwargs):
        if time.time() >= self.deadline:
            print(f"[train-spk2] wall-clock deadline reached at step {state.global_step}; stopping cleanly", file=sys.stderr)
            control.should_training_stop = True
        return control


def fail(message, code=2):
    print(f"[train-spk2] {message}", file=sys.stderr)
    sys.exit(code)


def main():
    parser = argparse.ArgumentParser(description="SPK2 QLoRA/LoRA fine-tune on (goal, lemmas) pairs")
    parser.add_argument("--data", required=True, help="pairs.jsonl (generated, uncommitted)")
    parser.add_argument("--manifest", required=True, help="pairs.manifest.json (held-out crates, rev)")
    parser.add_argument("--base", default="Qwen/Qwen2.5-1.5B-Instruct", help="E04-S04 base model (<=3B)")
    parser.add_argument("--out", required=True, help="checkpoint dir (under /data/bulk/spk2)")
    parser.add_argument("--fp16", action="store_true", help="fp16 (Turing; bf16 is never used)")
    parser.add_argument("--qlora", action="store_true", help="4-bit NF4 QLoRA; without it, fp16 LoRA")
    parser.add_argument("--require-bulk", action="store_true", help="fail unless --out is under /data/bulk/")
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument("--seq-len", type=int, default=512)
    parser.add_argument("--batch-size", type=int, default=4)
    parser.add_argument("--grad-accum", type=int, default=4)
    parser.add_argument("--max-steps", type=int, default=-1, help="-1 = full epochs pass")
    parser.add_argument("--epochs", type=float, default=1.0)
    parser.add_argument("--limit", type=int, default=0, help="smoke subset size after shuffle (0 = all)")
    parser.add_argument("--save-steps", type=int, default=200)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--wall-clock-seconds", type=int, default=3 * 24 * 3600)
    parser.add_argument("--resume", default="", help="'auto' resumes last checkpoint under --out")
    args = parser.parse_args()

    if not args.fp16:
        fail("--fp16 is required (Turing GPU: fp16 only, no bf16)")
    if args.require_bulk and not os.path.abspath(args.out).startswith("/data/bulk/"):
        fail(f"--out {args.out} is not under /data/bulk/")

    try:
        with open(args.manifest, encoding="utf8") as fh:
            manifest = json.load(fh)
    except Exception as exc:
        print(f"[train-spk2] cannot read manifest {args.manifest}: {exc}", file=sys.stderr)
        sys.exit(2)
    held_out = manifest.get("heldOutCrates")
    if not isinstance(held_out, list) or not held_out:
        fail("manifest heldOutCrates missing/empty — split guard cannot run (fail closed)")

    try:
        with open(args.data, "rb") as fh:
            data_bytes = fh.read()
    except Exception as exc:
        print(f"[train-spk2] cannot read data {args.data}: {exc}", file=sys.stderr)
        sys.exit(2)
    try:
        verify_pairs_against_manifest(data_bytes, manifest)
    except Exception as exc:
        print(f"[train-spk2] manifest binding failed: {exc}", file=sys.stderr)
        sys.exit(2)
    pairs = []
    try:
        for line in data_bytes.decode("utf8").splitlines():
            if line.strip():
                pairs.append(json.loads(line))
    except Exception as exc:
        print(f"[train-spk2] cannot parse data {args.data}: {exc}", file=sys.stderr)
        sys.exit(2)
    if not pairs:
        fail("empty pairs file")
    try:
        train_pairs, dropped = filter_train_pairs(pairs, held_out)
    except ValueError as exc:
        print(f"[train-spk2] {exc}", file=sys.stderr)
        sys.exit(2)
    if not train_pairs:
        fail("split guard dropped every pair (fail closed)")
    rng = random.Random(args.seed)
    rng.shuffle(train_pairs)
    if args.limit > 0:
        train_pairs = train_pairs[: args.limit]
    print(f"[train-spk2] pairs={len(pairs)} held-out-dropped={dropped} train={len(train_pairs)} base={args.base} qlora={args.qlora}", file=sys.stderr)

    try:
        import torch
        from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
        from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, Trainer, TrainingArguments
        from transformers.trainer_callback import TrainerCallback
    except Exception as exc:
        print(f"[train-spk2] training deps unavailable: {type(exc).__name__}: {exc}", file=sys.stderr)
        sys.exit(1)

    if not torch.cuda.is_available():
        fail("CUDA unavailable — refusing CPU fallback for the SPK2 training run", 1)

    class _Deadline(TrainerCallback):
        def on_step_end(self, targs, state, control, **kwargs):
            return DeadlineCallback(deadline).on_step_end(targs, state, control, **kwargs)

    try:
        box_start = load_or_create_box_start(args.out)
    except Exception as exc:
        print(f"[train-spk2] cannot load/create box start: {exc}", file=sys.stderr)
        sys.exit(2)
    deadline = box_start + args.wall_clock_seconds
    print(f"[train-spk2] box start={box_start} deadline={deadline} (persisted under --out; resumes never extend it)", file=sys.stderr)
    tokenizer = AutoTokenizer.from_pretrained(args.base)
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    quant = None
    if args.qlora:
        quant = BitsAndBytesConfig(
            load_in_4bit=True, bnb_4bit_quant_type="nf4",
            bnb_4bit_compute_dtype=torch.float16, bnb_4bit_use_double_quant=True,
        )
    model = AutoModelForCausalLM.from_pretrained(
        args.base, quantization_config=quant, torch_dtype=torch.float16,
        attn_implementation="sdpa", device_map="auto",
    )
    model.config.use_cache = False
    if args.qlora:
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
    lora = LoraConfig(r=16, lora_alpha=32, lora_dropout=0.05, bias="none", task_type="CAUSAL_LM",
                      target_modules=["q_proj", "k_proj", "v_proj", "o_proj"])
    model = get_peft_model(model, lora)
    model.print_trainable_parameters()

    def encode(pair):
        prompt, completion = format_example(pair)
        full = tokenizer(prompt + completion, truncation=True, max_length=args.seq_len)["input_ids"]
        return {"input_ids": full, "labels": list(full), "attention_mask": [1] * len(full)}

    features = [encode(p) for p in train_pairs]

    def collate(batch):
        maxlen = max(len(b["input_ids"]) for b in batch)
        pad = tokenizer.pad_token_id
        input_ids, labels, attention_mask = [], [], []
        for b in batch:
            n = maxlen - len(b["input_ids"])
            input_ids.append(b["input_ids"] + [pad] * n)
            labels.append(b["labels"] + [-100] * n)
            attention_mask.append(b["attention_mask"] + [0] * n)
        return {
            "input_ids": torch.tensor(input_ids, dtype=torch.long),
            "labels": torch.tensor(labels, dtype=torch.long),
            "attention_mask": torch.tensor(attention_mask, dtype=torch.long),
        }

    targs = TrainingArguments(
        output_dir=args.out,
        per_device_train_batch_size=args.batch_size,
        gradient_accumulation_steps=args.grad_accum,
        learning_rate=args.lr,
        num_train_epochs=args.epochs,
        max_steps=args.max_steps,
        save_steps=args.save_steps,
        save_strategy="steps",
        logging_steps=10,
        fp16=True,
        bf16=False,
        seed=args.seed,
        report_to=[],
        remove_unused_columns=False,
    )
    resume_from = None
    if args.resume == "auto":
        ckpts = []
        if os.path.isdir(args.out):
            for name in os.listdir(args.out):
                if name.startswith("checkpoint-") and name[len("checkpoint-"):].isdigit():
                    ckpts.append((int(name[len("checkpoint-"):]), os.path.join(args.out, name)))
        if ckpts:
            ckpts.sort()
            resume_from = ckpts[-1][1]
            print(f"[train-spk2] resuming from {resume_from}", file=sys.stderr)
    trainer = Trainer(model=model, args=targs, train_dataset=features, data_collator=collate, callbacks=[_Deadline()])
    started = time.time()
    trainer.train(resume_from_checkpoint=resume_from)
    result = {
        "base": args.base, "qlora": bool(args.qlora), "fp16": True,
        "pairs_total": len(pairs), "held_out_dropped": dropped, "train_pairs": len(train_pairs),
        "limit": args.limit, "max_steps": args.max_steps,
        "compiler_rev": manifest.get("compilerRev"), "pairs_sha256": manifest.get("pairsSha256"),
        "seconds": round(time.time() - started, 1), "ok": True,
    }
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "train-result.json"), "w", encoding="utf8") as fh:
        json.dump(result, fh, indent=2)
    print("TRAIN_RESULT " + json.dumps(result))


if __name__ == "__main__":
    main()
