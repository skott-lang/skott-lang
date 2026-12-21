#!/usr/bin/env python3
"""SPK2 fine-tune inference (E04-S06 AC1 eval input).

Loads the base model + LoRA adapter (fp16, sdpa; QLoRA 4-bit when
--qlora) and emits, per input pair/case, the model's top-10 lemma
pick as one JSON line: {key, lemmas[]}. Input rows carry either
{goal, tactic} (pairs) or {goalSignature, failingGoal, tactic}
(AC3a cases); the key echoes `file`+`declaration` when present,
else the `id` (cases) — score-spk2.mjs joins on goal text, so the
exact key is informational.

Usage:
  python3 predict-spk2.py --base Qwen/Qwen2.5-1.5B-Instruct \
    --adapter /data/bulk/spk2/ckpt/checkpoint-200 \
    --input heldout-pairs.jsonl --out predictions.jsonl [--limit N]
"""
import argparse
import json
import re
import sys


def parse_lemmas(text, valid):
    out = []
    for tok in re.findall(r"[A-Za-z_][\w'-]*(?:\.[A-Za-z_][\w'-]*)*", text or ""):
        if tok in valid and tok not in out:
            out.append(tok)
        if len(out) >= 10:
            break
    return out


def main():
    parser = argparse.ArgumentParser(description="SPK2 adapter lemma predictions")
    parser.add_argument("--base", required=True)
    parser.add_argument("--adapter", required=True)
    parser.add_argument("--input", required=True, help="pairs.jsonl or spk2-cases.jsonl")
    parser.add_argument("--out", required=True)
    parser.add_argument("--lemma-index", default="", help="optional name set to filter picks")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--qlora", action="store_true")
    parser.add_argument("--max-new-tokens", type=int, default=80)
    args = parser.parse_args()

    valid = None
    if args.lemma_index:
        valid = set()
        with open(args.lemma_index, encoding="utf8") as fh:
            for line in fh:
                if line.strip():
                    valid.add(json.loads(line)["name"])
    rows = []
    with open(args.input, encoding="utf8") as fh:
        for line in fh:
            if line.strip():
                rows.append(json.loads(line))
    if args.limit > 0:
        rows = rows[: args.limit]
    if not rows:
        print("[predict-spk2] empty input", file=sys.stderr)
        sys.exit(2)

    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

    quant = None
    if args.qlora:
        quant = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                                    bnb_4bit_compute_dtype=torch.float16, bnb_4bit_use_double_quant=True)
    tokenizer = AutoTokenizer.from_pretrained(args.base)
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    model = AutoModelForCausalLM.from_pretrained(
        args.base, quantization_config=quant, torch_dtype=torch.float16,
        attn_implementation="sdpa", device_map="auto")
    model = PeftModel.from_pretrained(model, args.adapter)
    model.eval()

    with open(args.out, "w", encoding="utf8") as out:
        for row in rows:
            goal = (row.get("goal") or row.get("goalSignature") or (row.get("failingGoal") or [""])[0] or "").strip()
            tactic = row.get("tactic") or "grind"
            prompt = f"Goal:\n{goal}\nTactic: {tactic}\nLemmas:"
            ids = tokenizer(prompt, return_tensors="pt")["input_ids"].to("cuda")
            with torch.no_grad():
                generated = model.generate(ids, max_new_tokens=args.max_new_tokens, do_sample=False,
                                           pad_token_id=tokenizer.pad_token_id)
            text = tokenizer.decode(generated[0][ids.shape[1]:], skip_special_tokens=True)
            rec = {"file": row.get("file"), "declaration": row.get("declaration"), "goal": row.get("goal"),
                   "id": row.get("id"), "lemmas": parse_lemmas(text, valid) if valid is not None else
                   [t for t in dict.fromkeys(re.findall(r"[A-Za-z_][\w'-]*(?:\.[A-Za-z_][\w'-]*)*", text))][:10]}
            out.write(json.dumps(rec) + "\n")
            out.flush()
    print(f"[predict-spk2] wrote {len(rows)} predictions to {args.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
