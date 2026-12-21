#!/usr/bin/env python3
"""Measured QLoRA fit probe (E04-S04 AC1).

Loads one HF model in 4-bit NF4, attaches a LoRA adapter, and runs a
short measured training pass (default 20 steps, seq len 1024,
batch 1, gradient checkpointing, sdpa attention) on synthetic text,
because no licensed training dataset exists yet (see
jeeves/train/data/LICENSES.csv). Records three VRAM peaks —
torch.cuda.max_memory_allocated, torch.cuda.max_memory_reserved,
and a background-thread sampled nvidia-smi peak (every 0.25 s
during training) — and `peak_vram_bytes_largest`, the largest of
the three, which is the number a fit verdict must use. Prints one
JSON line at the end. An OOM (or any other failure)
exits non-zero with the error logged — the caller records the
candidate as excluded by measurement, never as fitting.

Turing (sm_75) notes: bitsandbytes 4-bit works; flash-attention
does not, so attention is sdpa. No model weights are saved by this
probe (save is opt-in via --save-adapter).

Usage:
    python3 qlora-probe.py --model Qwen/Qwen2.5-1.5B-Instruct \
        [--steps 20] [--seq-len 1024] [--batch-size 1] [--lr 1e-4]
"""
import argparse
import json
import subprocess
import sys
import threading
import time


def gpu_memory_mib():
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=30, check=True,
        )
        return int(out.stdout.strip().splitlines()[0])
    except Exception as exc:  # nvidia-smi is best-effort telemetry only
        print(f"[qlora-probe] nvidia-smi unavailable: {exc}", file=sys.stderr)
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, help="HF repo id of the safetensors model")
    parser.add_argument("--steps", type=int, default=20)
    parser.add_argument("--seq-len", type=int, default=1024)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument("--save-adapter", default="", help="optional output dir for the LoRA adapter")
    args = parser.parse_args()

    result = {
        "model": args.model, "steps": args.steps, "seq_len": args.seq_len,
        "batch_size": args.batch_size, "lr": args.lr, "ok": False,
        "peak_vram_bytes": None, "peak_allocated_bytes": None,
        "peak_reserved_bytes": None, "peak_nvidia_smi_mib": None,
        "peak_vram_bytes_largest": None,
        "gpu_used_mib_start": None,
        "gpu_used_mib_end": None, "seconds": None, "error": None,
    }
    started = time.time()
    try:
        import torch
        from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
        from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

        if not torch.cuda.is_available():
            raise RuntimeError("CUDA is not available; QLoRA fit cannot be measured")
        result["gpu_used_mib_start"] = gpu_memory_mib()
        result["torch"] = torch.__version__
        result["cuda"] = torch.version.cuda
        result["gpu"] = torch.cuda.get_device_name(0)

        bnb = BitsAndBytesConfig(
            load_in_4bit=True, bnb_4bit_quant_type="nf4",
            bnb_4bit_compute_dtype=torch.float16, bnb_4bit_use_double_quant=True,
        )
        tokenizer = AutoTokenizer.from_pretrained(args.model)
        model = AutoModelForCausalLM.from_pretrained(
            args.model, quantization_config=bnb, torch_dtype=torch.float16,
            attn_implementation="sdpa", device_map="auto",
        )
        model.config.use_cache = False
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
        lora = LoraConfig(r=16, lora_alpha=32, lora_dropout=0.05, bias="none",
                          task_type="CAUSAL_LM",
                          target_modules=["q_proj", "k_proj", "v_proj", "o_proj"])
        model = get_peft_model(model, lora)
        model.print_trainable_parameters()

        # Synthetic fixed text matched to seq_len; the merge-fit signal is
        # VRAM/time, not loss (no licensed dataset yet).
        sample = ("The skott compiler checks a project file. " * 64)[: args.seq_len * 4]
        ids = tokenizer(sample, return_tensors="pt", truncation=True,
                        max_length=args.seq_len)["input_ids"].repeat(args.batch_size, 1)
        if tokenizer.pad_token_id is not None:
            ids = ids.to("cuda")
        optimizer = torch.optim.AdamW(
            (p for p in model.parameters() if p.requires_grad), lr=args.lr)

        # Sampled nvidia-smi peak: background thread every 0.25 s for
        # the whole run (start snapshot alone can miss a mid-step spike).
        smi_peak = {"mib": None}
        stop_smi = threading.Event()

        def sample_smi():
            while not stop_smi.is_set():
                mib = gpu_memory_mib()
                if mib is not None and (smi_peak["mib"] is None or mib > smi_peak["mib"]):
                    smi_peak["mib"] = mib
                stop_smi.wait(0.25)

        sampler = threading.Thread(target=sample_smi, daemon=True)
        sampler.start()
        torch.cuda.reset_peak_memory_stats()
        model.train()
        last_loss = None
        for step in range(args.steps):
            optimizer.zero_grad(set_to_none=True)
            out = model(input_ids=ids, labels=ids)
            out.loss.backward()
            optimizer.step()
            last_loss = float(out.loss.detach().cpu())
        stop_smi.set()
        sampler.join(timeout=5)
        result["last_loss"] = last_loss
        result["peak_vram_bytes"] = torch.cuda.max_memory_allocated()
        result["peak_allocated_bytes"] = result["peak_vram_bytes"]
        result["peak_reserved_bytes"] = torch.cuda.max_memory_reserved()
        result["peak_nvidia_smi_mib"] = smi_peak["mib"]
        peaks = [p for p in (result["peak_allocated_bytes"], result["peak_reserved_bytes"],
                             None if smi_peak["mib"] is None else smi_peak["mib"] * 1024 * 1024) if p is not None]
        result["peak_vram_bytes_largest"] = max(peaks) if peaks else None
        if args.save_adapter:
            model.save_pretrained(args.save_adapter)
            result["saved_adapter"] = args.save_adapter
        result["ok"] = True
    except Exception as exc:  # recorded, then non-zero exit: excluded by measurement
        import traceback
        traceback.print_exc()
        result["error"] = f"{type(exc).__name__}: {exc}"
        try:
            import torch
            if torch.cuda.is_available():
                result["peak_vram_bytes"] = torch.cuda.max_memory_allocated()
                result["peak_allocated_bytes"] = result["peak_vram_bytes"]
                result["peak_reserved_bytes"] = torch.cuda.max_memory_reserved()
                peaks = [p for p in (result["peak_allocated_bytes"], result["peak_reserved_bytes"]) if p is not None]
                result["peak_vram_bytes_largest"] = max(peaks) if peaks else None
        except Exception:
            pass
    result["gpu_used_mib_end"] = gpu_memory_mib()
    result["seconds"] = round(time.time() - started, 1)
    print("QLORA_RESULT " + json.dumps(result))
    sys.exit(0 if result["ok"] else 1)


if __name__ == "__main__":
    main()
