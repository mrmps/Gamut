# Local voice (SUP-1964 spike)

The **Local** voice provider runs open speech models on the machine that runs the API, with nothing sent to a vendor. Dictation, read-aloud and voice mode (the chained engine: speech-to-text, then the agent, then text-to-speech) all work with it. Nothing is bundled: an admin picks models in Settings → Voice and the app downloads them.

## How it fits the existing seams

| Seam | Local's part |
| --- | --- |
| `VOICE_PROVIDERS` / `getVoiceProvider()` | `local` → `LocalVoiceProvider` (`src/shared/lib/voice/local/local-provider.ts`). "Configured" means a speech-to-text model is downloaded; it needs no key, so `BaseVoiceProvider`'s key fields became optional. |
| `SttProtocol` + renderer STT registry | Protocol `local` → `LocalSttAdapter` (`src/renderer/lib/voice/providers/local/`), a `WebSocketSttAdapter` on the app's own socket `/api/voice/local/stt` (`src/main/local-voice-socket.ts`). The token from `/api/voice/token` is one-time, one minute, in AppState. |
| TTS | `getTtsSynthesis()`: the existing HTTP transport (`POST /api/voice/tts`, 24 kHz PCM streamed as it is generated). Nothing new in the renderer. A voice id names its model (`pocket-tts:bria`), so picking a voice picks the model. |
| Voice mode | The provider reports the `chained` engine, so the existing chained conversation adapter drives it. |
| Chat voice notes | `transcribeAudio`: WAV only for now (see open items). |
| Settings UI | `VoiceProviderOption.managesModels` shows `LocalVoiceModels` (download, progress, cancel, delete, which model dictates) in place of the API-key field. |
| Capability | Server capability `canRunVoiceModels`: every desktop build including the Mac App Store, and web deployments; not Cloudflare. The renderer asks `offersLocalVoiceModels()`. |
| Lifecycle | `LocalVoiceService` registers the download `Task` and stops the worker at shutdown. |

### The worker

The models run in `voice-worker.ts`, a process of its own, never the main process: sherpa-onnx decodes synchronously. The desktop app starts it as an Electron **utility process** (`src/main/voice-worker-launcher.ts`, installed by `src/main/index.ts`); the web server **forks** it. Shared code never imports Electron. It is started with `--expose-gc`, and collects after each session, because sherpa frees streams only from GC finalizers.

The worker also unpacks downloaded archives: bzip2 in JavaScript is CPU work (about 12 MB/s). A whole-file transcription is fed a second at a time and yields between steps, so live dictation is not held up.

Things the spike found the hard way:
- **Electron refuses N-API external buffers.** sherpa's `readWave` and TTS output use them unless told not to (`enableExternalBuffer: false`). Plain Node accepts them, so only Electron showed it: TTS returned an empty 200.
- **The first word of a stream gets mangled** ("Hello there" heard as "There") unless the encoder has some silence first. New streams get 0.3 s of it.
- **ONNX Runtime refuses external weights outside the model folder**, symlinks included.

## Downloads

`model-download.ts` follows the Ollama pull: a `Task` on `taskManager()`, progress in a strong AppState namespace, cancel. The archive is hashed while it streams and refused unless it matches the catalog's SHA-256 (taken from GitHub's asset digests). The worker unpacks it (plain files and folders only), and the `installed.json` marker is written last. Models live in `<dataDir>/voice-models/<id>/`.

The catalog (`catalog.ts`): Nemotron English and Nemotron 3.5 (about 40 languages) for speech-to-text; Pocket TTS (default) and Supertonic 3 for speech. Each entry lists its size, languages and licence, which the picker shows.

## Opportunistic GPU (Linux x64 + NVIDIA)

The npm package is CPU-only. sherpa-onnx's CUDA 13 build of the same version works with the npm addon placed beside its libraries. The GPU work was measured on the GPU box (3× RTX PRO 6000 Blackwell, Threadripper PRO 9965WX):

- **The int8 models we ship are slower on CUDA than on the CPU.** Their quantized ops have no CUDA kernels.
- **An fp16 Nemotron encoder makes the GPU pay.** It is converted with depthwise convs rewritten as 2-D convs. It decodes a 560 ms chunk in about 9.5 ms, against 60–64 ms on the CPU with 2 threads: 52–59x realtime against about 8x.
- **TTS is slower on the GPU** (it generates step by step with batch size 1), so speech always runs on the CPU.
- **A missing or partial cuDNN can abort the process or hang a call forever.** CUDA itself missing, or no driver, falls back to the CPU cleanly.

So the app uses the GPU only when all of these hold:
1. the NVIDIA driver is loaded;
2. a GPU runtime sits in `<dataDir>/voice-runtime/cuda/`;
3. the dictation model's folder has `encoder.gpu.onnx`;
4. a throwaway probe process loads the model on CUDA, decodes 3 s within 90 s, and takes at most 30 ms per chunk.

The probe runs beside a CPU worker, so nobody waits on it. Once it passes, the next request that finds the worker idle swaps it for a GPU one.

What the spike did not build:
- **Downloading the GPU runtime.** It is about 1.1 GB compressed (ORT CUDA, cuBLAS, cuDNN), plus 1.1 GB for the fp16 encoder.
- **Producing the fp16 encoder.** The conversion scripts are in the GPU experiment's notes (`dw2d.py`, `tofp16.py`).

On the box, both were put in place by hand.

## Verified

| Where | What ran | Result |
| --- | --- | --- |
| macOS dev Electron (M5 Max) | Download and install of Nemotron EN + Pocket through Settings; dictation (fake mic); read-aloud preview; **voice mode with an agent** ("What is the capital of France" → agent → spoken "The capital of France is Paris.") | STT about 9x realtime; TTS first audio 270 ms warm (680 ms cold, including the model load) |
| macOS, Mac App Store config, sandboxed | `mas-dev` target of `electron-builder.mas.cjs`: own bundle id, no URL scheme, ad-hoc signed with the App Sandbox entitlements (the local identity is not in the Store profile) | Models download into the container; the native library loads in the sandboxed utility process; dictation through the UI and the socket; TTS 155 ms warm |
| Linux web server (`node dist/web/server.mjs`), CPU | Downloads; dictation socket; TTS; the web UI in Chromium over an SSH tunnel | TTS first audio 460–530 ms warm |
| Linux web server, GPU | Probe passed (9.4 ms per chunk); the worker swapped to CUDA (2.7 GB of GPU memory); same transcripts; the UI reports the GPU | |
| Linux Electron (`electron .` on Xvfb, Ubuntu 24.04) | Downloads through Settings (51 s for both models); dictation through the UI; the GPU probe in a utility process (13 ms per chunk), then a swap to CUDA | Transcripts identical on the CPU and the GPU |

Not verified:
- a real microphone (all runs used Chromium's fake capture device);
- Windows (x64 and ARM);
- voice mode in the sandboxed build (that build had no bundled VM, so no agent).

The App Sandbox needs two signing details that the Store build already has: a team-prefixed app group in the app's own entitlements (Electron's Mach port rendezvous), and helpers with only `app-sandbox` + `inherit`.

## Open items

- Where models download from (sherpa's GitHub releases today), and how an air-gapped install gets them. Re-packing as `.tar.zst` would also make unpacking several times faster than bzip2.
- Compressed voice notes: the host has no decoder, so local transcription takes WAV only.
- The issue's other steps: the dashboard `SpeechRecognition` adapter, the agents' audio endpoint, and a CI job that runs the real models.
- The runtime line in Settings shows the worker as it was when the page loaded; it does not update after a swap to the GPU.
- A real-model test in CI. The unit tests here cover the adapter, the catalog, WAV decoding, capabilities and registries.
