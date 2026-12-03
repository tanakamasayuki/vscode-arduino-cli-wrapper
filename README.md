# Arduino CLI Wrapper (VS Code Extension)

[日本語READMEはこちら](README.ja.md)

VS Code extension to run Arduino CLI from the command palette, status bar, and an Explorer view. It downloads and manages arduino-cli for you, talks to it as a background daemon over gRPC, streams colored logs to a pseudo terminal, supports sketch.yaml profiles, and keeps IntelliSense in sync with every build.

![Arduino CLI Wrapper overview](images/main.png)

*The Explorer view keeps sketches, profiles, and common actions together so you can launch tasks with a click.*

## Concept

This extension brings the Arduino CLI—normally invoked under the hood of the Arduino IDE—into VS Code so you can reach feature parity (and more) without leaving your editor. By leaning on Arduino CLI profiles, you can pin different versions of platforms and libraries per project through `sketch.yaml`, something that is hard to maintain inside the IDE alone. The helper UIs guide you through editing those profiles and even compare them with the latest releases to suggest upgrades.

Because you are already working inside VS Code, the extension connects build results with the Microsoft C/C++ extension: include paths, IntelliSense, diagnostics, and the generated `compile_commands.json` all stay in sync with each compile. You also get a workspace-focused warnings mode that filters out noise from third-party cores (addressing the IDE’s `none` default), plus exclusive utilities such as the ESP32 data uploader and the Inspector for analysing map and artifact files.

The goal is to make Arduino CLI approachable for beginners while unlocking the advanced workflows—multiple dependency versions, rich IntelliSense, and build automation—that seasoned users expect.

## Quick Start

1) Arduino CLI
- **No installation needed.** When `arduino-cli-wrapper.path` is empty (the default), the extension downloads the latest arduino-cli from the official distribution on first start, verifies its SHA-256 checksum, and uses it. It then checks for a newer release once a day and updates automatically (turn off with `arduino-cli-wrapper.cliAutoUpdate`; update manually with "Arduino CLI: Update arduino-cli").
- Boards and libraries stay in arduino-cli's default data directory (such as `~/.arduino15`), so cores installed earlier or by the Arduino IDE keep working.
- To use an arduino-cli you installed yourself, set `arduino-cli-wrapper.path` to `arduino-cli` or a full path. Installation options:
  - Windows: installer https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Windows_64bit.msi or `winget install ArduinoSA.CLI`
  - Linux: `curl -fsSL https://raw.githubusercontent.com/arduino/arduino-cli/master/install.sh | BINDIR=~/.local/bin sh`
  - macOS: `brew update && brew install arduino-cli`
    - See the official installation guide for additional options: https://arduino.github.io/arduino-cli/latest/installation/

### Recommended VS Code extensions

This extension declares an `extensionPack` so you can pull in the supporting tooling with one click. Install the extensions that match your workflow:

- **C/C++ (ms-vscode.cpptools)** – Delivers IntelliSense, navigation, and the default `cppdbg` debugger. It is part of a standard C/C++ environment, so we strongly encourage having it installed alongside this wrapper.
- **Cortex-Debug (marus25.cortex-debug)** – Adds advanced hardware-debug tooling such as register, peripheral, and memory views. Recommended when you rely on the debugger; optional if you only need lightweight or no debugging.

2) Open a sketch folder
- When a folder contains `.ino`, the status bar shows Compile/Upload/Monitor plus Profile (or FQBN), Port, Baud, Monitor Settings and Warnings.

3) Compile / Upload / Monitor
- Build: run "Arduino CLI: Compile Sketch" or click Compile.
- Upload: run "Arduino CLI: Upload Sketch" or click Upload. Select the serial port first; the extension passes `-p` explicitly even when using profiles.
- Monitor: run "Arduino CLI: Monitor Serial" or click Monitor. Baudrate defaults to 115200; it and the other monitor settings (DTR, RTS, parity, ...) can be changed from the status bar, even while connected.
  - Need a serial plotter? Install a VS Code extension such as [Teleplot](https://marketplace.visualstudio.com/items?itemName=teleplot.teleplot) or any preferred tool.

Tips:
- If multiple `.ino` files exist, a picker appears to choose one. If an `.ino` editor is active, it is preferred.
- If the FQBN cannot be inferred, you can enter one manually.

### Manage `arduino_secrets.h`

When an `.ino` file contains `#include "arduino_secrets.h"` the editor now shows an inline action directly above the include. Click it to open the secrets header if it already exists, or generate it on the spot when missing. The generator copies any fallback `#define` lines from the sketch's `#else` block so the new header starts with the same defaults, helping you move Wi-Fi credentials into an untracked file with a single click.

## arduino-cli daemon (gRPC)

The extension starts arduino-cli in the background as `arduino-cli daemon` and talks to it over gRPC (setting `arduino-cli-wrapper.useDaemon`, on by default).

- **Covered:** compile, upload, serial monitor, board listing, index updates, Command Center core/library management, build property lookups and monitor settings.
- **Benefits:** indexes and profiles are not reloaded for every command, so repeated operations are lighter, and the library list is much smaller and faster to fetch. The serial monitor runs directly in a VS Code terminal and baudrate or monitor settings can be changed while connected.
- **Compatibility:** output and errors are shaped like the CLI's. When the daemon cannot start or an argument is not supported, the extension automatically runs the CLI as before.
- **WSL:** for Windows COM ports, port listing, monitor settings, the serial monitor and uploads use a resident Windows-side daemon, reached through a PowerShell relay (WSL cannot connect to it directly). It starts in the background when the workspace opens. Upload Data, and any operation while the Windows daemon is unavailable, run the Windows `arduino-cli.exe`. The first upload through it may install the profile's platform and tools on the Windows side; progress is shown in the log.
- **Configuration changes:** editing additional URLs in the Command Center restarts the daemon so the new settings apply; editing `sketch.yaml` reloads profile information.
- **Troubleshooting:** turn off `arduino-cli-wrapper.useDaemon` to run every operation through the CLI again.

## Speeding up builds with WSL

If Arduino CLI builds feel slow on Windows, you can offload compilation to a Linux environment by using WSL (Windows Subsystem for Linux). This extension automatically detects that you are running inside WSL, uses the Linux `arduino-cli` for compile tasks, and still reaches boards connected to Windows (`COM` ports) for upload/monitor, so you do not have to forward serial ports into WSL. Follow the steps below.

1. **Install WSL and a Linux distribution**
   ```powershell
   # PowerShell (Admin)
   wsl --update
   wsl --install -d Ubuntu-24.04
   wsl --set-default-version 2
   ```
   Complete the first boot prompt by setting your Linux username and password. Skip this step if you already have WSL installed.

2. **Arduino CLI (usually nothing to do)**
   - When `arduino-cli-wrapper.path` is empty (the default), the extension downloads and manages both the WSL `arduino-cli` and the Windows `arduino-cli.exe` used for Upload / Monitor. The Windows binary is stored on the Windows side under `%LOCALAPPDATA%\arduino-cli-wrapper\arduino-cli\` because it starts much faster there.
   - To use your own CLI instead, install it inside WSL as below and set `arduino-cli-wrapper.path` to `arduino-cli` (the Windows `arduino-cli.exe` is then detected from the Windows PATH or the Arduino IDE bundle).
   ```bash
   # Inside your WSL terminal (Ubuntu)
   curl -fsSL https://raw.githubusercontent.com/arduino/arduino-cli/master/install.sh | BINDIR=~/.local/bin sh
   ```

3. **Connect VS Code to WSL**
   - From the command palette select **Remote-WSL: New Window**, choose Ubuntu, and let VS Code reopen in WSL mode.
   - Install this extension in the WSL environment when prompted.
   - Leave `arduino-cli-wrapper.path` empty to use the extension-managed `arduino-cli`, or set `arduino-cli` or a full path to use your own.

4. **Compile on Linux**
   - Open your sketch folder while connected to WSL and run **Arduino CLI: Compile Sketch**. Linux-side build outputs (e.g. under `/home/<user>/.arduino15/`) are created automatically.

5. **Upload / Monitor reach Windows ports**
   - Port lists include the Windows `COM` ports (labelled as Windows ports). When one is selected, Upload, Monitor and monitor settings run against the Windows-side arduino-cli daemon (see "arduino-cli daemon (gRPC)" above), so no serial configuration inside WSL is required.

6. **Upload Data and Debug notes**
   - Upload Data bridges both sides automatically: the filesystem image is built inside WSL, and when a Windows `COM` port is selected the extension runs `arduino-cli.exe --show-properties` and `esptool.exe` on Windows to program the board—no `usbipd` forwarding is required.
   - `Arduino CLI: Debug` works with boards and probes attached to Windows too: the sketch is built in WSL, and the upload, OpenOCD and GDB run on Windows (the Windows `gdb.exe` is driven from WSL through a small bridge that converts file paths). The Windows-side daemon installs the tools the profile needs. Cortex-Debug is not used in this mode. You can also attach the board or probe to WSL with `usbipd-win` and debug entirely inside WSL; Linux then needs permission to open the USB device: install the udev rules shipped with OpenOCD (for example `sudo cp <openocd>/share/openocd/contrib/60-openocd.rules /etc/udev/rules.d/ && sudo udevadm control --reload-rules && sudo udevadm trigger`), otherwise OpenOCD fails with `LIBUSB_ERROR_ACCESS`.

7. **Troubleshooting tips**
   - If the latest arduino-cli version shows as `?`, the GitHub API rate limit was probably exceeded; retry later.
   - If a `COM` port does not appear, confirm that Windows detects the board in Device Manager and reinstall drivers when necessary.

With this hybrid setup you get the best of both worlds: fast Linux-based builds and direct access to boards connected to Windows.

## Advanced customization

### Optional: `.arduino-cli-flags` (extension-only)

If you must inject extra `build.extra_flags` on every compile, you can place an `.arduino-cli-flags` file next to the sketch. **This feature is unique to Arduino CLI Wrapper and other IDEs or extensions will ignore it, so we recommend managing secrets and overrides via `arduino_secrets.h` or standard configuration first.** Treat it as an advanced escape hatch for experienced users who already understand the build pipeline.

- Write one flag per line, for example `-DWIFI_SSID="MySSID"`.
- Lines starting with `#` or `//`, as well as blank lines, are ignored.
- The remaining flags are joined with spaces and injected into a build property chosen by inspecting the platform's resolved `build.extra_flags` (read once per board via `arduino-cli compile --show-properties`):
  - If `build.extra_flags` is **empty** (e.g. classic AVR), the flags overwrite `build.extra_flags`.
  - If `build.extra_flags` is **non-empty** (e.g. ESP32) and the platform exposes a `build.defines` slot, the flags are appended to `build.defines`.
  - Otherwise the flags are appended to the platform's existing `build.extra_flags` value.
  - In every non-empty case the platform's own flags are preserved rather than overwritten, so builds such as ESP32 are not broken.
- If `--show-properties` cannot be read, build-flag injection is skipped (a warning is logged) rather than risking an unsafe overwrite.
- If you already provide `build.extra_flags` via settings, tasks, or the command palette, that configuration takes precedence and the file is skipped.

Because the filename starts with a dot it stays hidden by default. Add it to source control ignore lists (the extension’s `.gitignore` already contains an entry) so credentials never leak into commits.

In addition, when **Arduino CLI Wrapper › Inject Timezone Macros** is enabled (off by default), the extension adds the following preprocessor macros to every compile so sketches can use the build host’s timezone without touching `.arduino-cli-flags` (they go into the same build property chosen as described above).

- `CLI_BUILD_TZ_IANA` – IANA timezone identifier such as `Asia/Tokyo`.
- `CLI_BUILD_TZ_POSIX` – POSIX expression suitable for newlib’s `TZ` (e.g. `JST-9` or `PST8PDT,M3.2.0/2,M11.1.0/2`).
- `CLI_BUILD_TZ_OFFSET_SEC` – Current UTC offset in seconds.
- `CLI_BUILD_TZ_OFFSET_ISO` – ISO-style offset string such as `+09:00`.
- `CLI_BUILD_TZ_ABBR` – Short label for UI surfaces, for example `JST` or `PST/PDT`.

## Everyday operations and UI

### Getting started with commands (Command Palette)

Press **Ctrl+Shift+P** (or **Cmd+Shift+P** on macOS) and type “Arduino CLI:” to see the most common commands. Highlights:

- **Command Center** – Launches the dedicated webview with four tabs: a command overview, a configuration view for `arduino-cli config` (including additional board manager URLs), and management panels for cores and for libraries (with install/update/uninstall buttons and filters). This is the fastest way to explore everything the extension exposes.
- **Check CLI Version** – Confirms that `arduino-cli` is installed and reachable. If it is missing, the extension shows a friendly setup guide.
- **Update Index** – Runs `arduino-cli update` to refresh board and library metadata. The extension also runs it automatically at most once every 24 hours.
- **Upgrade Cores/Libraries** – Executes `arduino-cli upgrade` so installed platforms and libraries pick up the latest releases from the refreshed index.
- **Board Details** – Shows the technical info for the currently selected profile/FQBN, making it easy to verify you picked the right board package.
- **Compile Sketch / Clean Compile / Upload Sketch** – Everyday build and upload automation. Clean Compile rebuilds with `--clean`, refreshing IntelliSense include paths so swapped libraries or platforms are reflected immediately.
- **Export Binaries / Export All Binaries** – Compile with `--export-binaries` to copy the firmware files into the sketch's `build/` folder, for the selected sketch or for every sketch and profile in the workspace.
- **Build Check** – Runs through every profile declared in `sketch.yaml`, compiling each with full warnings and presenting a consolidated summary of errors and warnings.
- **Debug** – Generates profile-aware debug configurations and starts a session; see “Debug your sketch (advanced)” for the full walkthrough before running it the first time.

### Status bar

- `$(tools) Compile`: compiles the `.ino` in the current workspace folder
- `$(cloud-upload) Upload`: uploads the `.ino` in the current workspace folder
- `$(pulse) Monitor`: opens the serial monitor
- `$(circuit-board) <FQBN/Profile>`:
   - Shows the profile you last selected via "Arduino CLI: Set Profile" or the Arduino CLI tree. If no profile is recorded but any `sketch.yaml` exists, it displays `Profile: Not set` and opens the profile picker. When no profile-enabled sketches are found, it falls back to the current FQBN and lets you change it via "Arduino CLI: Set FQBN".
- `$(plug) <Port>`: shows current serial port (click to change). Pick **External programmer (JTAG/SWD/ISP)** when you flash through a dedicated programmer so uploads skip passing `-p`.
- `$(watch) <Baud>`: shows current baudrate (click to change)
- `$(settings-gear) <Monitor settings>`: shows monitor settings other than the baudrate, such as DTR/RTS (click to change; the list comes from the port's monitor, and changes apply to an open monitor without reconnecting)
- `$(megaphone) <Warnings>`: shows compile warnings/verbose badge (click to pick combinations)

Status bar items are hidden when the workspace has no `.ino` files. FQBN/Port/Baud are stored per workspace and persist across restarts.

### Explorer view

- Adds an "Arduino CLI" view under Explorer.
- Lists detected sketch folders; shows profiles from `sketch.yaml` when available.
- Per project/profile actions: Compile, Export Binaries, Clean Compile, Upload, Monitor, Debug, Embed Assets, Source Backup, Upload Data, Sketch.yaml Helper, Open Examples, Inspect.
- Global actions at the top: Command Center, CLI Version, Sketch.yaml Helper, Local Port Rules, Open Inspector, Sketch.yaml Versions, Export All Binaries, Build Check, New Sketch, Refresh View.
- When Refresh View finds a sketch folder without `sketch.yaml`, it copies the closest parent `sketch.yaml` into it (turn off with `arduino-cli-wrapper.autoCopySketchYaml`).
- Sketch items display workspace-relative paths, and nodes are expanded by default.

## Build and upload fundamentals

- **Compile Sketch** – Builds the selected sketch. If the folder contains several `.ino` files, a picker helps you choose the right one. Profiles from `sketch.yaml` are applied automatically; otherwise the saved FQBN is used.
- **Clean Compile** – Runs the same build with `--clean`, resets IntelliSense include paths, and is handy when switching libraries or boards.
- **Local Build Path (setting)** – Turn on **Arduino CLI Wrapper › Local Build Path** to pass `--build-path` automatically and store build outputs in `.build/<profile>` under each sketch, keeping artifacts local for Compile, Upload, Inspector, and more.
- **Upload Sketch** – Compiles and uploads in one go. You will be prompted for a serial port if one is not already selected, and the monitor is closed/reopened as needed so the port stays free.
- **OTA uploads (network ports)** – If the selected port looks like an IP address, the extension assumes an OTA transfer and injects `--upload-field password=$ARDUINO_CLI_OTA_PASSWORD`. The actual CLI call expands the environment variable (leave it empty when no password is required) while the Arduino Logs channel keeps the literal `$ARDUINO_CLI_OTA_PASSWORD` string so credentials never appear in clear text.
- **Build Check** – Compiles every profile defined in `sketch.yaml` with full warnings (`--warnings all`), then shows a summary of warnings and errors so you can spot regressions quickly.

## Sketch management and utilities

### Keep sketches organised

- **Sketch.yaml Helper** – Opens a helper view where you can review or update board packages, platforms, and libraries without editing YAML by hand.
- **Check Sketch.yaml Versions** – Compares profiles with catalog metadata and updates dependencies individually, by name, or together. Unversioned cores are protected from bulk updates. Comparison needs no installed cores, but the extension runs `arduino-cli update` before checking as a precaution for subsequent builds, refreshing both core and library indexes.
- **New Sketch** – Creates a fresh sketch folder, opens the generated `.ino`, and launches the helper so you can configure profiles immediately.

![Sketch.yaml Helper webview](images/sketch.yaml_helper.png)

*Use the Sketch.yaml Helper to edit profiles without touching raw YAML.*

![Sketch.yaml version comparison](images/sketch.yaml_versions.png)

*See which platforms and libraries have updates pending and apply them in place.*

### Use the same configuration management in CLI and CI

Creation, editing and version comparisons use the published [arduino-sketch-tool](https://www.npmjs.com/package/arduino-sketch-tool) ([source code](https://github.com/tanakamasayuki/ArduinoSketchToolJs)). Run `npx arduino-sketch-tool --help` outside VS Code; pin the tool with `npx --yes arduino-sketch-tool@1.1.0 --help` in reproducible CI workflows. See its beginner and advanced guides for commands. Arduino CLI continues to handle builds and uploads.

The Helper edits the current sketch/profile or creates a new profile with a pinned core version and project index URL. It retains existing `platform_index_url`, `dir:`, `dependency:` and custom fields. Bulk updates exclude unversioned development cores; select a specific version in the Helper to switch to a published core explicitly. Board options describe the catalog snapshot, with a notice when its core version differs from the configured version.

Board names and options use the [arduino-cli-helper catalog](https://github.com/tanakamasayuki/arduino-cli-helper), captured by querying installed cores. Generating this catalog for all boards takes time, so its snapshot can lag a newly published core. Libraries prefer `library_index.json` under the configured Arduino CLI `directories.data`; changes to that file invalidate the cache. If it cannot be read, the extension uses the official index downloaded directly and displays a warning. Version Check first runs `arduino-cli update` and compares with the refreshed index. Run "Arduino CLI: Update" before opening the Helper when you need current library releases.

Choosing a different board prepares an additional profile named after that board, preserving the existing workflow. Option changes on the same board edit the original profile. Redisplaying board search results retains in-progress edits. Fields explicitly deleted from the YAML textarea are also removed on apply.

For the Helper and version checks, open editor buffers take precedence over disk. Documents that were already dirty remain unsaved. If YAML changes after opening the Helper or retrieving a version report, reopen the Helper or refresh the report before applying changes. Structural edits of anchored/aliased or flow-style profiles, and edits of profile names containing characters other than letters, digits, underscore, dot or dash, report errors through the shared module. Build/upload profile selection continues to read the on-disk configuration independently of management validation, so unrelated incomplete profiles do not block selection.

**Index caches:** Changing YAML pins does not refresh Arduino CLI indexes. Stale indexes can cause builds to fail because a newer version is missing. Especially after restoring CI caches, run `arduino-cli update` at the start or before/after changing pins. This refreshes both core and library indexes. Updating pins and compiling every profile can check compatibility with current releases; committing these changes remains a user decision.

### Explore examples quickly

- **Browse Examples** – Opens a tree of every example sketch exposed by your installed cores and libraries. Unlike the Arduino IDE, you can preview the source before opening it in the editor, switch between the `.ino`, README, and other files via tabs above the viewer, and copy the entire example folder into your project with a click.
- **Filter by name or folder** – Use the quick filter box to narrow the list by file or directory names when you already know what you are looking for.
- **Search inside sketches** – Switch to the built-in grep mode to filter examples by the text they contain (for instance, type `rgb` to find examples that manipulate RGB LEDs or look for a specific function call).
- **Open with one click** – Once the preview matches what you need, open it directly in the editor and start adapting it to your project.

![Examples browser with preview and search](images/examples.png)

*Browse, filter, and preview Arduino examples without leaving VS Code.*

### Fine-tune your tooling

- **Monitor Serial** – Opens the serial monitor in a VS Code terminal (default 115200 baud). Typed text is sent line by line when you press Enter; press Ctrl+C or close the terminal to quit. When a sketch.yaml profile is selected, the profile's board settings are used for monitor defaults. Use **Monitor Settings** (or the status bar) to change DTR, RTS, parity and other settings reported by the port's monitor.
- **Configure IntelliSense** – Regenerates `.vscode/c_cpp_properties.json` using the latest compiler flags without running a build.
- **Run Command** – Lets you pass custom arguments straight to `arduino-cli` when you need an advanced flag that the UI does not expose.
- **Inspector** – Examines the generated map file, ELF sections, and other build artifacts so you can understand memory usage at a glance. Use the **Clean build (--clean)** toggle when you need a fresh compile; it defaults to off so quick inspections reuse the existing build.
- **Status controls in the status bar** – Toggle warning levels (`none`, `workspace`, `default`, `more`, `all`) and the `--verbose` switch. The badge (for example `all+V`) updates instantly.
- **Include Order Lint** – Watches `.ino` files and warns if filesystem headers appear before M5GFX headers, catching a common runtime pitfall.
- **Local Port Rules** – Open the wizard from Command Center, the Arduino CLI explorer header, or the command palette entry “Local Port Rules” to edit `.vscode/arduino-cli-wrapper.json`. Define ordered glob rules (workspace-relative `sketch` and `profile` globs) with a required `port` and optional `baud`; rules are matched top-down, and empty fields are omitted on save. Local rules override any `port`/`baud` in `sketch.yaml`, keeping per-developer port choices out of version control.
  ```json
  {
    "ports": [
      { "sketch": "temp/assetsTest/**", "profile": "*", "port": "COM7", "baud": 921600 },
      { "profile": "esp32-*", "port": "/dev/ttyACM0", "baud": 921600 },
      { "sketch": "temp/test/**", "port": "/dev/ttyUSB0" }
    ],
    "defaultBaud": 115200
  }
  ```

![Inspector analysing build artifacts](images/inspector.png)

*Run the Inspector after a build to review memory usage and section breakdowns.*

All command logs are unified in a dedicated pseudo terminal with ANSI colors so you can follow the exact CLI invocation.

## Profiles and data flashing

### Upload Data (ESP32)

- Requires a `data/` folder under your sketch directory and an ESP32 filesystem include in the sketch (`#include <LittleFS.h>` or `#include <SPIFFS.h>`). If the folder is missing, the command offers to create it.
- Builds an image via `mklittlefs` or `mkspiffs` and flashes it with `esptool` to the SPIFFS partition.
- Reads tool paths and upload speed from `arduino-cli compile --show-properties` and parses `partitions.csv` in the build output to find offset/size.
- Closes an open serial monitor before flashing and reopens it after.
- When running inside WSL, the extension automatically captures `arduino-cli.exe --show-properties` on Windows and launches `esptool.exe` there whenever the selected port is a Windows `COM`, so you can keep building under Linux while flashing over the native driver stack.

#### Embed assets or upload a data image?

Asset generation is provided by the published [`embed-asset-tool`](https://www.npmjs.com/package/embed-asset-tool) package, which can also run as a standalone CLI. The extension uses the same package API for manual commands, pre-build regeneration, and diagnostics.

**Arduino CLI: Embed Assets** is the quickest option: open the Arduino CLI explorer, use the `Embed Assets` action in the profile section (it appears above `Upload Data`), drop files under `assets/` or any sketch-root folder whose name starts with `assets_` (for example `assets_wifi/` or `assets_ui/`), and the extension regenerates `<folder>_embed.h` with a `PROGMEM` byte array and length constant for each file. Each header reuses the folder name for the exported arrays and symbols (`assets_wifi_file_names`, etc.) so multiple asset bundles can coexist. If neither the base `assets/` nor any `assets_*` folder exists yet, the manual action bootstraps `assets/` for you; compile-time auto-regeneration continues to skip headers when their source folder doesn't exist so builds no longer recreate them unexpectedly. Add a `.assetsignore` file inside each assets folder to skip files or directories with gitignore-style rules (e.g., use `# comment`, `foo/`, `*.psd`, `**/tmp/**`, `!important.bin`), and the generator will only embed the files you keep. Unicode or symbol-heavy filenames are still embedded; the extension hashes those paths to create valid, unique C++ identifiers automatically.

Need more control? Drop an `.assetsconfig` file next to `.assetsignore` and describe how the folder should be processed using the INI-style sections shown below:

```
[general]
# Relative directory (from assets/) where the generated header is written
dir = ../
# Filename for the generated header (directory comes from dir)
header_name = assets_generated.h
# Optional symbol prefix; defaults to the folder name
prefix = assets_wifi

[minify]
enable = true      ; master switch
html = true        ; html/css/js toggles
css = true
js = true
keep_comments = false
write_output_file = false
output_dir = .assets_minified

[gzip]
enable = true
patterns = **/*.html, **/*.css, **/*.js
min_size = 256
suffix = .gz

[stamp]
format = iso, unix

[hash]
algorithms = sha256, md5
```

`dir` is resolved relative to the assets folder (blank entries fall back to `../`, which targets the sketch root), while `header_name` only controls the filename. The minifier is lightweight and regex-based—great for trimming whitespace/comments from small bundles, but not a full parser—so keep `keep_comments = true` if you rely on tricky constructs. If you enable `write_output_file`, remember to add the specified `output_dir` to `.assetsignore` so those intermediate files don’t get embedded on the next run. When gzip is enabled, files that match `patterns` (glob, comma separated) and exceed `min_size` bytes are minified first and then compressed; the generated filename appends `suffix`. Both `.assetsconfig` and `.assetsignore` are excluded from the embed output automatically.

The optional `[stamp]` section emits file timestamps next to every asset: specify `format = iso`, `format = unix`, or combine them with commas (e.g., `format = iso, unix`) to output both arrays. Each format produces a dedicated array (for example `assets_wifi_stamp_iso[...]`) that matches the existing `assets_wifi_file_count` length, so you can line up entries with the base `assets_wifi_file_names[...]` array. Every file also declares individual constants such as `assets_wifi_index_html_stamp_iso` or `assets_wifi_index_html_stamp_unix`, and the arrays reference those symbols directly so you can choose whichever style is more convenient. Use `[hash]` when you need content digests; list any combination of `sha256`, `sha1`, or `md5` in `algorithms` and the generator will produce both per-file constants (`assets_wifi_index_html_hash_sha256`, …) and one `assets_<bundle>_hash_<algo>[...]` array per algorithm, again aligned with the file list.

The trade-off is size: every embedded byte becomes part of the sketch binary. Large media files make the firmware heavier, so each upload or OTA update takes longer, and you can run into partition limits.

**Arduino CLI: Upload Data** takes the opposite approach. You upload a filesystem image from `data/` once, but afterward the sketch can be rebuilt or flashed without re-sending those files, keeping OTA and serial uploads small. For large or frequently changing assets—especially with OTA workflows—prefer the data image so the firmware stays lean. Reserve Embed Assets for lightweight bundles where the convenience outweighs the extra firmware size.

#### Embed a source backup

- Opt-in via a `.sourcebackupconfig` file placed next to the sketch `.ino`.
- Use the `Source Backup` action in the Arduino CLI tree to create `.sourcebackupconfig` automatically when the sketch does not have one yet.
- Auto-generate `sourcebackup_embed.h` and `sourcebackup_embed.cpp` before compile, similar to the current assets regeneration flow.
- Store the backup payload as a compressed `zip` archive in firmware; do not store it as base64.
- Emit a single retained blob (`sourcebackup::blob` / `sourcebackup::blob_len`) rather than several unrelated globals, so post-build extraction tools can find it reliably from the binary image.
- When `retain = true`, the generated `.cpp` also emits an internal auto-reference object that calls `sourcebackup::isValid()` during static initialization and stores the result in a volatile flag, so link-time garbage collection is less likely to discard the blob even if your sketch never references it directly.
- Keep helper functions separate from the retained blob so unused helpers can still be removed by the linker.
- Record only context that the extension already knows at generation time (for example profile, FQBN, port, baud, timestamps, file hashes); it does not launch extra `arduino-cli` commands just to enrich the manifest.
- Default to a broad include set and let users trim it through exclude rules when firmware size becomes a concern.
- Markdown documents (`*.md`) are not included by default because they usually do not affect firmware reproducibility; add them explicitly to `include.patterns` when you want project notes or READMEs preserved in the backup.

The generated API looks like this:

```cpp
namespace sourcebackup {

extern const uint8_t blob[];
extern const size_t blob_len;

struct View {
  const uint8_t* manifest;
  uint32_t manifest_len;
  const uint8_t* archive;
  uint32_t archive_len;
  uint16_t version;
  uint16_t flags;
  bool valid;
};

bool parse(View& out);
bool isValid();

const uint8_t* manifestPtr();
uint32_t manifestLength();

const uint8_t* archivePtr();
uint32_t archiveLength();

bool writeRawTo(Print& out);
bool writeBlobBase64To(Print& out);
bool writeArchiveBase64To(Print& out);
bool printRestoreUrl(Print& out);
bool writeArchiveBase64WithInfoTo(Print& out);

}  // namespace sourcebackup
```

For field recovery, a startup-time GPIO trigger is often more practical than always printing the archive. For example, you can only emit the backup when a specific pin is held low during boot:

```cpp
pinMode(kBackupTriggerPin, INPUT_PULLUP);
delay(10);
if (digitalRead(kBackupTriggerPin) == LOW) {
  sourcebackup::writeArchiveBase64WithInfoTo(Serial);
}
```

See the companion example project for a full usage sample:
https://github.com/tanakamasayuki/vscode-arduino-cli-wrapper-examples/tree/main/03_source-backup

The generated blob uses one fixed header followed by the manifest JSON and the zip payload:

```text
[magic "SRCBAK1\\0" 8B]
[schema_version u16]
[flags u16]
[manifest_len u32]
[archive_len u32]
[header_crc32 u32]
[manifest bytes]
[zip bytes]
[payload_crc32 u32]
```

Use `.sourcebackupconfig` to tune the generated files:

```ini
dir = ./
header_name = sourcebackup_embed.h
source_name = sourcebackup_embed.cpp
prefix = sourcebackup

[include]
patterns = *.ino, *.pde, *.c, *.cc, *.cpp, *.cxx, *.h, *.hh, *.hpp, *.hxx, *.ipp, *.tpp, *.S, *.asm, sketch.yaml, arduino-cli.yaml, .sourcebackupconfig, .vscode/extensions.json, .vscode/settings.json, data/**, assets/**, assets_*/**

[exclude]
patterns = .git/**, .github/**, .vscode/launch.json, .vscode/tasks.json, build/**, .build/**, dist/**, .sourcebackup/**, sourcebackup_embed.h, sourcebackup_embed.cpp, *_embed.h, *.bin, *.hex, *.elf, *.map, *.o, *.a, *.so, *.d, *.tmp, *.log, .DS_Store, Thumbs.db

[archive]
format = zip
compression = deflate

[embed]
retain = true
progmem = true
align = 4
section = .rodata.sourcebackup

[manifest]
enable = true
include_profile = true
include_fqbn = true
include_port = true
include_baud = true
include_generated_at = false
hash = sha256

[helpers]
emit_parse = true
emit_base64 = true
emit_raw = true
```

### sketch.yaml and Profiles

- When `sketch.yaml` exists, compile/upload use profiles; otherwise FQBN is used.
  - To bootstrap a `sketch.yaml`, select your board and libraries in the Helper, then use "Apply to sketch.yaml" to create the file in your sketch folder.
- The status bar FQBN indicator switches to a profile name if profiles exist. Use "Arduino CLI: Set Profile" to change it.
- "Sketch.yaml Helper" shows a helper UI to inspect/apply FQBN, libraries, and platform info for a selected profile.

## Debug your sketch (advanced)

- **Debug** – Generates matching tasks and launch configurations for the selected profile from the debugger information that Arduino CLI resolves for the board (the same as `arduino-cli debug --info`, including programmer-specific settings), then starts the session. If Cortex-Debug is installed it launches a `cortex-debug` session; otherwise it uses the Microsoft C/C++ debugger (`cppdbg`).

### Step-by-step workflow

1. **Pick the profile and environment.** Select the profile you want to debug and check the serial port (or choose **External programmer**) and the Local Build Path setting so the generated tasks line up with your hardware.
2. **Run “Arduino CLI: Debug”.** Choose the sketch and profile when prompted. The command writes two files under `.vscode/`:
   - `tasks.json` gains **Arduino: Debug Build & Upload …**, which builds with debug options (`-Og -g3`) and uploads. It honours the Local Build Path setting and the profile.
   - `launch.json` gains a Cortex-Debug entry (if that extension is installed) and a Microsoft C/C++ entry, with the OpenOCD and GDB settings taken from Arduino CLI.

   The command then starts the session: the pre-launch task builds and uploads, OpenOCD and GDB start, and the sketch runs from a reset. Cortex-Debug stops at `setup()` (`thb setup`); with the Microsoft C/C++ debugger, set a breakpoint where you want to stop (a breakpoint in `setup()` is hit too). An open serial monitor is closed first so the upload can use the port. The first run rebuilds everything with debug options, so it takes noticeably longer; if VS Code shows “Waiting for preLaunchTask …”, just wait (do not press **Debug Anyway**).
3. **Keep configurations fresh.** Rerun **Arduino CLI: Debug** whenever you change hardware, switch profiles, or update cores and tools; it regenerates the tasks and launch settings and starts a new session.
4. **Reuse the generated setup.** When nothing has changed, start debugging from the Run and Debug view or with **F5**.
5. **Customise if needed.** You can edit the generated `launch.json` (for example to add commands or point to a different SVD file). Entries with the same name are replaced on the next run, so keep heavily customised configurations under a different name.

Requirements and tips:
- OpenOCD must be able to open the probe. Some cores do not ship OpenOCD and expect one on `PATH` (for example `ch32-riscv-ug:ch32rv`, which needs WCH's OpenOCD from MounRiver Studio). The command checks this before starting and tells you how to fix it: add OpenOCD to `PATH` (restart VS Code afterwards) or set `debug.server.openocd.path` in the platform's `platform.local.txt`.
- In WSL, a board or probe on a Windows port is debugged with the Windows tools, and a board attached to WSL with `usbipd` with the Linux tools; see step 6 of the WSL guide.
- If VS Code only reports “Unable to start debugging”, check the output of the **Arduino: Debug Build & Upload …** task in the Terminal panel; a failed upload stops the session before it starts.
- Peripheral registers come from the SVD file named by the core (`debug.svd_file`). Cortex-Debug shows them itself; with the Microsoft C/C++ debugger, install the Peripheral Viewer extension (`mcu-debug.peripheral-viewer`), which reads the `svdPath` written to the configuration. Some cores do not ship an SVD for every chip (for example ESP32-P4 in esp32 4.0.0, or `ch32-riscv-ug:ch32rv`); the log says so.
- Leaving the probe connected while running **Compile Sketch** or **Upload Sketch** is safe.

## IntelliSense and developer tooling

### IntelliSense

- During builds, the extension parses compiler lines (`-I`, `-isystem`, `-iprefix`) and updates `.vscode/c_cpp_properties.json` (configuration `Arduino`). While the build runs, it only appends newly discovered paths to minimize churn; when the build finishes, it prunes unused and non-existent entries.
- Clean builds reset `includePath` first, then add only discovered paths.
- For ESP32 family (esp32/xtensa-esp32/riscv32-esp-elf), it prefers `c17` / `c++23`.
- "Configure IntelliSense" computes include paths and writes `c_cpp_properties.json` without triggering a build.

### compile_commands.json for clangd and CMake Tools

If you use tools such as clangd, CMake Tools, or the VS Code C/C++ extension in "use compile commands" mode, you can point them at the file generated by this extension.

1. Run **Arduino CLI: Compile Sketch** at least once so the build output is available.
2. The wrapper writes `.vscode/compile_commands.json` next to your workspace root. Each time you build, the file is refreshed automatically.
3. Every command from the Arduino CLI build and from your workspace sources is included—headers in the sketch folder, generated sources under the build directory, and more.
4. Entries produced from temporary `.ino.cpp` files are rewritten to the original `.ino` filename, and the `file` column only keeps the file name (no absolute paths). This keeps diffs stable when the workspace lives in different locations.

Point clangd or other tools to `<workspace>/.vscode/compile_commands.json` and they will pick up the same flags the Arduino CLI used, without extra configuration.

## Settings

- `arduino-cli-wrapper.path`: Path to the `arduino-cli` executable. Leave empty (default) to use the extension-managed arduino-cli
- `arduino-cli-wrapper.useDaemon`: Run arduino-cli as a daemon and talk to it over gRPC (default: on). Turn off to start arduino-cli for every command as before
- `arduino-cli-wrapper.cliAutoUpdate`: Check the managed arduino-cli once a day and update it automatically (default: on)
- `arduino-cli-wrapper.additionalArgs`: Extra arguments appended to every invocation (array)
- `arduino-cli-wrapper.localBuildPath`: Forces `--build-path` to `.build/<profile>` inside the sketch so build artifacts stay alongside the project
- `arduino-cli-wrapper.verbose`: Adds `--verbose` to compile/upload (mirrors the status bar toggle)
- `arduino-cli-wrapper.compileWarnings`: Warning level passed to `arduino-cli compile` (`--warnings`, mirrors the status bar toggle)
- `arduino-cli-wrapper.injectTimezoneMacros`: Add the `CLI_BUILD_TZ_*` macros for the host timezone to every compile and Inspector run (default: off)
- `arduino-cli-wrapper.autoCopySketchYaml`: When Refresh View finds a sketch folder without `sketch.yaml`, copy the closest parent `sketch.yaml` into it (default: on)
- `arduino-cli-wrapper.lint.m5gfxIncludes`: Header list treated as M5GFX family for include-order linting
- `arduino-cli-wrapper.lint.fsIncludes`: Header list treated as filesystem-related for include-order linting

## Include Order Lint

- Applies to `.ino` files in the workspace.
- When an M5GFX header (from `arduino-cli-wrapper.lint.m5gfxIncludes`) appears before a filesystem header (from `arduino-cli-wrapper.lint.fsIncludes`) in the same translation unit, the extension emits an error diagnostic.
- The default header lists cover the common M5GFX and filesystem headers; customize them per project via the settings above.
- Diagnostics refresh automatically as documents change or when the settings are updated.

## Requirements

- VS Code 1.84.0+
- Internet access for the first arduino-cli download (not needed when `arduino-cli-wrapper.path` is set)
- WSL: Windows PowerShell (built into Windows) is used to reach the Windows-side daemon

## Troubleshooting

- Executable not found: leave `arduino-cli-wrapper.path` empty to use the managed arduino-cli, or set a full path.
- Board not detected: check cable/driver/port, and run "Arduino CLI: List Connected Boards".
- Something behaves differently from the CLI: turn off `arduino-cli-wrapper.useDaemon` to run every operation through the CLI and compare.
- Upload Data: ensure `data/` exists and the sketch includes `SPIFFS.h` or `LittleFS.h`.
- Debug: see “Requirements and tips” under “Debug your sketch (advanced)”.

## Third-Party Notices

- Highlight.js (core, cpp grammar, VS2015 theme) (c) 2006-2023 the highlight.js authors, BSD-3-Clause. [License](https://github.com/highlightjs/highlight.js/blob/main/LICENSE)
- arduino-cli gRPC definitions (`proto/cc/arduino/cli/`) (c) ARDUINO SA, Apache-2.0. [Source](https://github.com/arduino/arduino-cli/tree/master/rpc)
- `google/rpc/status.proto` (c) Google LLC, Apache-2.0.
- @grpc/grpc-js, @grpc/proto-loader (c) gRPC authors, Apache-2.0; protobufjs (c) Daniel Wirtz, BSD-3-Clause; yaml (c) Eemeli Aro, ISC (npm dependencies).

## Release procedure

Build a VSIX locally, then upload it manually through the Visual Studio Marketplace management page. Run the commands below from the repository root.

1. Make sure the working tree is clean and `## Unreleased` in `CHANGELOG.md` lists the changes (English entry first, then Japanese). Install dependencies exactly as locked and run the checks.

   ```sh
   npm ci
   npm run check
   ```

   `npm ci` fails when `package-lock.json` does not match `package.json`, and `npm test` checks the same. Add or update dependencies with `npm install <package>` (`.npmrc` pins the exact version) and commit `package.json` together with `package-lock.json`.

2. Raise the version with `npm version`.

   ```sh
   npm version patch   # or minor / major / 2.1.0
   ```

   This updates the version in `package.json` and `package-lock.json`, adds the version heading below `## Unreleased` in `CHANGELOG.md` (the entries collected there become the release's entries), commits as `vX.Y.Z` and creates the tag `vX.Y.Z`. It stops without changing anything when `## Unreleased` has no entries or the working tree has uncommitted changes. Push with `git push --follow-tags` when ready.

3. Check the vsce version and packaged file list, then build the VSIX.

   ```sh
   npx @vscode/vsce --version
   npx @vscode/vsce ls
   npx @vscode/vsce package
   ```

   Use `ls` to confirm that required runtime modules and HTML files are included and unnecessary files are excluded. Adjust `.vscodeignore` as needed. `package` produces `vscode-arduino-cli-wrapper-<version>.vsix`.

4. Sign in to the [publisher management page (tanakamasayuki)](https://marketplace.visualstudio.com/manage/publishers/tanakamasayuki) and upload the generated VSIX through the existing extension's update action. After publication, confirm the version shown in Marketplace.

## License

CC0 1.0 Universal (Public Domain Dedication). See `LICENSE`.
