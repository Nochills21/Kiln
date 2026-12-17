# Run Kiln on this computer (offline)

The desktop app runs Kiln's own model locally when two things are installed in `%APPDATA%\Kiln`:

| What | Where | From |
|---|---|---|
| llama.cpp server (MIT), Windows Vulkan build | `runtime\` | GitHub release; checksum verified |
| Kiln's model, a `.gguf` file | `models\` | `kiln-results.zip` from the training notebook |
| Docs passages, `kiln-docs.jsonl` (optional) | `models\` | the same zip; the installer copies it when it sits next to the model |

Install both with one command (PowerShell, from the Kiln folder):

```powershell
powershell -ExecutionPolicy Bypass -File desktop\scripts\install-local.ps1 -Model "$HOME\Downloads\kiln-results\kiln-360m-q8_0.gguf"
```

It ends by listing the GPUs llama.cpp can use; your Radeon should appear as a Vulkan device.

Then start the desktop app. It opens the offline chat and runs the model on your GPU. Nothing is sent over the network.

- **Use the hosted app instead:** click "Use Kiln online", or set `KILN_DESKTOP_ONLINE=1`.
- **Newer model:** run the script again with `-Model <new.gguf> -SkipRuntime`. The newest file in `models\` is used.

## Looking things up

When `kiln-docs.jsonl` is installed, Kiln searches about 9,000 passages before each answer. They come from the React, TypeScript, Vue and Svelte docs and the HTML standard, all permissively licensed and pinned to a commit. It adds the best three to the model's instructions and shows them under the reply as "Looked up: [1] …", with links to the exact source file. The search runs in memory (BM25, a few milliseconds per question) and never touches the network.

## How it works

`local-runtime.js` starts `llama-server` on `127.0.0.1` on a free port, with a random per-launch API key and all layers on the GPU (`-ngl 99`). The model's own chat template is read from the GGUF (`--jinja`).

The offline page talks to the model only through the main process (`preload-local.js` → IPC). It never learns the port or key, and its Content-Security-Policy blocks all network access. The hosted window keeps an empty preload, so the website can't reach the local model.
