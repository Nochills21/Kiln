# BitNet CPU runtime spike — reproducible Kiln benchmark

**Purpose:** measure the low-bit CPU runtime before integrating it into Kiln's default installation.  
**This is a reference-model experiment, not the Kiln release model.**

## Why this spike

The repository already has a local adapter that speaks the OpenAI-compatible `/v1/chat/completions` contract and rejects non-loopback endpoints. Microsoft's BitNet project provides a CPU inference runtime around `llama.cpp` and documents a server launcher that binds to `127.0.0.1`. This gives us a practical first bridge without writing our own low-bit matrix kernels.

Use `tiiuae/Falcon3-7B-Instruct-1.58bit` as the initial runtime reference because BitNet's current model list includes the I2_S path for this model class. It is not yet approved as Kiln's training base or redistributed artifact: its model card identifies TII Falcon License 2.0, describes it as mainly English, and does not provide a Kiln coding-agent score.

## 1. Build BitNet separately

Follow Microsoft's upstream install instructions and keep the BitNet checkout outside the Kiln repository. The upstream currently documents Python 3.10, CMake 3.22+, Clang 18+, and Visual Studio 2022 requirements for Windows.

```bash
git clone --recursive https://github.com/microsoft/BitNet.git
cd BitNet
```

Create the upstream Python environment and install its requirements:

```bash
conda create -n bitnet-cpp python=3.10
conda activate bitnet-cpp
pip install -r requirements.txt
```

Convert/build the reference model through the upstream setup script:

```bash
python setup_env.py --hf-repo tiiuae/Falcon3-7B-Instruct-1.58bit -q i2_s
```

The published official I2_S GGUF artifact is listed at **3.28 GB** on Hugging Face. Its page reports SHA-256 `612ab67d4c5fb77d9f810eb521eb4a477dae46df1a85ca501018490e2dac35c6`. That is the actual downloadable file size for this reference checkpoint, not the theoretical ternary lower bound. The 1.19 GB number for 6B ternary parameters is only an information-theory estimate; real packing, extra tensors, scales, alignment, and metadata can make files substantially larger.

The expected GGUF location in the upstream model-card example is:

```text
models/Falcon3-7B-1.58bit/ggml-model-i2_s.gguf
```

Do not check model weights or BitNet build artifacts into the Kiln repository.

## 2. Start the server on loopback

Start the upstream server with a conservative CPU profile:

```bash
python run_inference_server.py \
  --model models/Falcon3-7B-1.58bit/ggml-model-i2_s.gguf \
  --threads 2 \
  --ctx-size 2048 \
  --n-predict 128 \
  --host 127.0.0.1 \
  --port 8080
```

The server launcher calls the bundled `llama-server` binary. Keep the host bound to `127.0.0.1`; do not expose the model server to a LAN or public interface.

The native server process is usually `llama-server.exe` on Windows or `llama-server` on Linux/macOS. The Python launcher is not the model process. Use the native server PID for CPU/RAM sampling.

## 3. Run Kiln's runtime benchmark

From the Kiln repository root, with the BitNet server still running:

```bash
npm run benchmark:runtime -- \
  --model falcon3-7b-i2s \
  --base-url http://127.0.0.1:8080/v1 \
  --pid <LLAMA_SERVER_PID> \
  --repeat 3 \
  --prompt-chars 2048 \
  --max-tokens 128
```

The benchmark:

- sends streamed chat-completion requests only to the local endpoint;
- measures time-to-first-token and complete request time;
- reports exact tokens/second only when the server returns completion-token usage;
- otherwise reports stream-chunks/second as an explicitly approximate metric;
- samples the native model-server process for sampled peak RSS and CPU time when `--pid` is supplied;
- derives CPU seconds per 1,000 output tokens when process CPU time and exact completion-token usage are available;
- records CPU architecture, logical-core count, total system RAM, and model settings;
- writes a JSON report to `.kiln/benchmarks/inference-runtime-latest.json` by default.

On Windows, get the native process PID from Task Manager → Details. On Linux, `pgrep -n llama-server` can identify the latest server process; verify the PID before passing it. On macOS, the runtime probe uses `ps` for the process sample.

Each repeat varies the leading benchmark marker to reduce the chance that an identical full-prompt prefix cache makes later repeats look artificially faster. If the server omits streaming token usage, do not label stream-chunks/second as exact tokens/second. Keep the server and model constant and record the limitation in the comparison.

## 4. Benchmark end-to-end agent capability too

A fast text-generation benchmark is not proof that the model can operate Kiln. Also run the real agent loop:

```bash
npm run benchmark:local-agent -- \
  --models falcon3-7b-i2s \
  --base-url http://127.0.0.1:8080/v1 \
  --repeat 3
```

This passes tasks through Kiln's perception, planning, building, debugging, and verification orchestration. The checked-in three-task suite is only a smoke benchmark; it is not the 100+ task blind release gate. Use a larger held-out suite for any model-selection or v0.0.1 decision.

## 5. Test hardware tiers

Run the same model artifact, prompt size, output budget, and thread count on each device. Then repeat with a lower thread cap to see the energy/latency trade-off.

| Tier | Initial test class | Questions to answer |
|---|---|---|
| Low | 8 GB RAM; CPU-only; older 4-core device | Does the model load without swap storms? What is peak RSS? Is time-to-first-token usable? |
| Mid | 16 GB RAM; modern 6–8-core CPU or integrated GPU | Does more memory/context improve real task success without a large latency penalty? |
| High | 32 GB+ RAM and/or discrete GPU | Does GPU offload materially improve throughput and sustained agent task time? |

These are test buckets, not current hardware support claims. Publish actual CPU model, OS, RAM, thread count, context size, quantization format, and measured results for every run.

## 6. Candidate comparison plan

Use these runtime/model roles:

- **Falcon3 7B I2_S:** BitNet CPU-kernel reference.
- **Gemma 4 E4B mobile QAT:** mobile quantisation, effective-parameter and context-memory reference.
- **Qwen3.5-9B:** higher-capability hybrid-attention teacher/reference candidate.
- **Kiln 6B candidate:** the intended derivative or trained model; must use its own versioned weights for released inference.

The goal is not to select the model with the smallest download. Select the model that gives the best held-out coding-agent success at the lowest measured memory, CPU energy and latency, subject to licence and provenance requirements.

## 7. Interpretation and safety

- The reference model is not the Kiln release model.
- The BitNet benchmark does not prove that a future Kiln 6B checkpoint will match its quality or performance.
- The process RSS is the native server process only; it does not include every desktop app, OS cache, Kiln host process, or other background service.
- CPU usage and speed are a trade-off. A two-thread cap lowers the number of cores Kiln can occupy but may increase latency.
- Do not publish a device as supported until it completes repeated agent tasks and sustained-run testing without out-of-memory failures.
- No hosted fallback is permitted in the experiment or in the eventual strict-local release path.
