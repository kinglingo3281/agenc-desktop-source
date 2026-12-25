# Agent room downloads

Pick an agent in Settings > Market. Download its room before connecting its login. The button shows the bytes still needed. If the base job room is missing, Desktop gets it first. Downloading an image leaves the paid jobs switch and the selected login as they were.

Cancel keeps the partial download. Resume checks the saved bytes and requests the rest. A wrong size or checksum discards the bad download. After switching to another room, use Remove in Settings. Grok Build, OpenCode, Hermes Agent and Antigravity CLI share one image. Removing it removes the files for all four. Desktop protects the room used by the active login, including another login for the same image.

## Files and sizes

The release repository is `tetsuo-ai/agenc-desktop-releases`. The shared ACP room and Pi use `agent-rooms-v1`. Codex uses `agent-rooms-v2`. DeepSeek Harness has its own room under `agent-rooms-v3`. Claude Code uses `agent-rooms-v4` since Desktop 0.1.43. Never replace published assets. Earlier Desktop versions still download them by name.

Desktop ships one manifest per agent and CPU in `packaging/job-room-images/<agent>/<arch>.json`. It records the display name, fixed asset URL, size, SHA-256 and part to copy from the base. The kernel and complete system image pins live under `packaging/job-room-{agent,codex,acp,pi,dsh}`.

| Asset group | Agents | x86_64 download with base | aarch64 download with base |
| --- | --- | ---: | ---: |
| claude-code | Claude Code | 153 MB | 151 MB |
| codex | Codex | 104 MB | 106 MB |
| acp | Grok Build, OpenCode, Hermes Agent, Antigravity CLI | 321 MB | 300 MB |
| pi | Pi | 50 MB | 49 MB |
| dsh | DeepSeek Harness | 139 MB | 138 MB |

Settings rounds sizes to the nearest MiB and labels them MB. Each kernel matches the base kernel. Each SquashFS file has the same data as the base from byte 4096 through a long run of complete 1 MiB blocks. A delta contains the first 4096 bytes of the new image and everything after that shared run. No VM overlay or external patch program is needed.

Desktop checks the base root and a private copy of the kernel. It checks the delta, reconstructs the full root, then checks its size and SHA-256. Only then does it install the files and place the original manifest last. Each room keeps its own complete files. The VM checks its private copies again before boot. Removing a room leaves the base intact.

## Prepare a local release folder

Supply the verified builds in this layout. Each leaf contains the kernel, `rootfs.squashfs` and `manifest.json`. Input directories may be links to existing local builds.

```text
inputs/
  x86_64/{base,claude-code,codex,acp,pi,dsh}/
  aarch64/{base,claude-code,codex,acp,pi,dsh}/
```

Run this command from Desktop. Choose a new output folder.

```sh
python3 scripts/prepare-agent-room-release.py inputs ./local-room-files
```

To rebuild one group, supply the two base folders and the two image folders for that group. Use `--only <group> --write-pins` to generate new manifests under the group's tag in `packaging/job-room-images`. Without `--write-pins` the script checks the assets against those manifests.

The script verifies the input manifests, sizes and checksums. It writes and checks all ten deltas and sixteen release manifests in a full run before placing the output folder. It uses only local files.

```text
local-room-files/
  job-room-{claude-code,codex,acp,pi,dsh}-{x86_64,aarch64}.delta
  {claude-code,codex,grok,opencode,hermes,antigravity,pi,dsh}-{x86_64,aarch64}.json
```

The base files belong to the existing `job-room-v4` release. For local verification, `AGENC_AGENT_ROOM_FILES_URL` accepts an HTTP server bound to 127.0.0.1 or [::1]. It changes only where Desktop looks for the pinned asset. The server can handle HTTP Range for resume. If it returns the whole file, Desktop starts that file again.

To verify all sixteen installs, run the local release test from Desktop.

```sh
AGENC_ROOM_IMAGE_INPUTS="$PWD/inputs" AGENC_ROOM_IMAGE_RELEASE="$PWD/local-room-files" \
  node_modules/.bin/vitest run tests/fixtures/room-images/layout.test.ts
```

On Linux with KVM and an X11 display, the built-app proof takes the local x86_64 base, prepared release folder, built practice wallet CLI and an evidence folder.

```sh
tests/fixtures/room-images/practice.sh inputs/x86_64/base local-room-files ../protocol/packages/agenc-wallet/dist/cli.js ./evidence
```

The proof uses a fresh profile. Its image server interrupts the first delta transfer. Settings resumes it, and the proof checks the installed files against the shipping pins. The native Codex CLI then delivers a file to a practice buyer using a local model response. The final Settings step removes Codex after switching to Core.

## DeepSeek Harness

The dsh room pins `@deepseek-ai/dsh` 0.3.0-rc.2 and Node 24.22.3. The seller's existing dsh login stays on the host. The host checks the managed DeepSeek reference first, then the seller's shell. It rejects custom routes. The room starts `dsh acp` with telemetry off and a temporary home. Its OpenAI-compatible adapter sees only a placeholder and a loopback gateway. The host uses the DeepSeek Flash price and endpoints from the Hermes table.

`packaging/job-room-dsh/package.json` overrides five packages which the harness names in older releases: the client, core and server of the MCP library, fflate and tar. Remove an override once the harness itself names that release or a newer one. tar 8 has a different interface from tar 7. The harness uses tar only to download skill files for command line plugins. This room has no such plugin and no network. After a change run `npm install --package-lock-only --ignore-scripts` in that folder. The published images keep the packages they were built with until they are built again.

From Desktop on Linux, put the verified v4 files in both base folders. Fetch the locked archives once. The build step reads those archives offline, verifies each hash and runs no npm install scripts. Optional speech and office preview binaries are omitted.

```sh
for cpu in x86_64 aarch64; do
  python3 scripts/build-dsh-room-image.py "$cpu" vendor-dsh --fetch
done
for cpu in x86_64 aarch64; do
  python3 scripts/build-dsh-room-image.py "$cpu" vendor-dsh --build "inputs/$cpu/base" "inputs/$cpu/dsh"
  cmp "inputs/$cpu/dsh/manifest.json" "packaging/job-room-dsh/$cpu.json"
done
python3 scripts/prepare-agent-room-release.py inputs ./dsh-release --only dsh
python3 scripts/test-dsh-room-image.py
AGENC_ROOM_IMAGE_GROUP=dsh AGENC_ROOM_IMAGE_INPUTS="$PWD/inputs" AGENC_ROOM_IMAGE_RELEASE="$PWD/dsh-release" \
  node_modules/.bin/vitest run tests/fixtures/room-images/layout.test.ts
```

For a new build, review the new complete image manifests and copy them into `packaging/job-room-dsh` before using `--write-pins`. Choose an unused release tag.

On x86_64 Linux with KVM and bubblewrap, run both local model tests. They check ACP initialization, the Market MCP bridge, one greeting and a two-call file delivery. The practice buyer checks the file name, length and SHA-256. No account or network provider is required.

```sh
AGENC_DSH_NATIVE="$PWD/inputs/x86_64/dsh" \
  node_modules/.bin/vitest run src/main/market/jobRoom/acp/native.live.test.ts -t dsh
```
