# Changelog / 変更履歴

## Unreleased

## 2.0.3
- (EN) In WSL, updating the indexes (Update Index, the daily automatic update, Version Check, Build Check and Command Center) now also updates the Windows arduino-cli's indexes, which are used for Windows ports. Only the WSL indexes were updated, so after Version Check suggested a newer platform, uploading or debugging through a Windows port failed because the Windows side did not know that version. The running daemons now also reload their indexes after a CLI fallback update.
- (JA) WSL で、インデックスの更新（Update Index、1 日 1 回の自動更新、バージョンチェック、Build Check、Command Center）のときに、Windows のポートで使う Windows 側の arduino-cli のインデックスも更新するようにしました。これまでは WSL 側だけを更新していたため、バージョンチェックで新しいプラットフォームに上げると、Windows 側がそのバージョンを知らず、Windows のポートでの書き込みやデバッグが失敗していました。CLI 実行で更新した場合も、動作中の daemon にインデックスを読み直させます。
- (EN) Fixed builds and other daemon operations using an outdated sketch.yaml (for example an old library version after editing the profile). The daemon kept the profile as first loaded when the file-change notification did not arrive, which happens for folders under `/mnt/c` in WSL. The extension now checks sketch.yaml's modification time before each use and reloads the profile when it changed.
- (JA) ビルドなど daemon を使う操作が、古い sketch.yaml の内容で行われる不具合を修正しました（プロファイルを編集しても、以前のライブラリのバージョンでビルドされるなど）。ファイルの変更の通知が届かない場合（WSL の `/mnt/c` 以下のフォルダーなど）、daemon が最初に読み込んだプロファイルを使い続けていました。使う前に毎回 sketch.yaml の更新日時を確かめ、変わっていればプロファイルを読み込み直します。
- (EN) "Copy to project /examples" no longer writes `sketch.project.yaml`. An example that ships its own `sketch.yaml` keeps it; the project's `sketch.yaml` is copied only when the example has none. arduino-cli never read `sketch.project.yaml`.
- (JA) 「プロジェクトの /examples にコピー」で `sketch.project.yaml` を作らないようにしました。例が自分の `sketch.yaml` を持っていればそれを使い、持っていない場合だけプロジェクトの `sketch.yaml` をコピーします。`sketch.project.yaml` は arduino-cli が読まないファイルでした。
- (EN) The daemons now notice platforms, tools, libraries and indexes changed outside the extension (Arduino IDE, a terminal arduino-cli) and reload them, checking at most every 3 seconds when used. Previously a platform installed that way stayed unknown until VS Code was reloaded; for example, in WSL the ch32rv ports (`ch32rv-hid://…`) on Windows did not appear after installing `ch32-riscv-ug:ch32rv` 0.29.0 on Windows.
- (JA) 拡張機能の外（Arduino IDE やターミナルの arduino-cli）でプラットフォーム・ツール・ライブラリ・インデックスが変わったことを daemon が検知し、読み込み直すようにしました（使うときに最大 3 秒に 1 回確認します）。これまではそのようにインストールしたプラットフォームを、VS Code を読み込み直すまで認識しませんでした。たとえば WSL で、Windows に `ch32-riscv-ug:ch32rv` 0.29.0 をインストールしても、Windows 側の ch32rv のポート（`ch32rv-hid://…`）が表示されませんでした。

## 2.0.2
- (EN) Debug now passes the selected port when asking arduino-cli for the debug configuration, so `{debug.port}` in the platform's settings is filled (for example `ch32rv:probe={debug.port}` selects the probe instead of relying on a single attached one).
- (JA) Debug で、デバッグ設定を arduino-cli から取得するときに選択中のポートを渡すようにしました。プラットフォームの設定の `{debug.port}` が埋まります（例: `ch32rv:probe={debug.port}` で、接続中の 1 台に頼らずプローブを指定できます）。
- (EN) In WSL, Debug now works with boards and probes attached to Windows: the sketch is built in WSL, and the upload, OpenOCD and GDB run on Windows. The Windows `gdb.exe` is driven by the Microsoft C/C++ debugger through a bridge that converts file paths between WSL and Windows. When the session ends, the Windows OpenOCD is shut down through GDB so it does not keep holding the probe. Previously Debug refused Windows ports in WSL.
- (JA) WSL で、Windows につないだボードやデバッグプローブでも Debug を使えるようにしました。ビルドは WSL で行い、書き込み・OpenOCD・GDB は Windows で実行します。Windows の `gdb.exe` は、WSL と Windows のファイルのパスを変換する中継を通して Microsoft C/C++ デバッガーから操作します。セッションの終了時は GDB 経由で Windows の OpenOCD を終了させ、プローブを握ったまま残らないようにしています。これまでは WSL では Windows のポートでの Debug を受け付けていませんでした。
- (EN) Debug with the Microsoft C/C++ debugger now starts the sketch from a reset, like the Arduino IDE, so a breakpoint in `loop()` is hit on the first iteration. Previously it attached to the already running sketch, and the breakpoint was only hit after some iterations. OpenOCD resets and halts the board before GDB connects (resetting after connecting, together with ESP's `monitor gdb_sync`, made the FreeRTOS threads vanish and the session fail with "Failed to find thread 1 for break event", or stopped the first continue with SIGINT), GDB connects in extended-remote mode, GDB settings run before connecting and the platform's monitor commands after (`postRemoteConnectCommands`).
- (JA) Microsoft C/C++ デバッガーでの Debug で、Arduino IDE と同じくリセットした状態からスケッチを開始するようにしました。`loop()` のブレークポイントで 1 周目から止まります。これまでは動作中のスケッチに途中から接続していたため、何周かしてから止まっていました。GDB が接続する前に OpenOCD がボードをリセットして停止させます（接続後のリセットと ESP の `monitor gdb_sync` により、FreeRTOS のスレッドが消えて「Failed to find thread 1 for break event」で失敗したり、最初の続行が SIGINT で止まったりしていました）。GDB は extended-remote で接続し、GDB の設定は接続前に、プラットフォームの monitor コマンドは接続後（`postRemoteConnectCommands`）に実行します。
- (EN) Debug with the Microsoft C/C++ debugger no longer adds a breakpoint in `setup()` (or the platform's breakpoint commands) behind the debugger's back; the stop there was shown as an exception ("Hit breakpoint 2 at 0x…"). Set breakpoints in VS Code instead: the sketch starts from a reset, so a breakpoint in `setup()` is hit. Cortex-Debug still stops at `setup()`.
- (JA) Microsoft C/C++ デバッガーでの Debug で、`setup()` のブレークポイント（とプラットフォームの設定にあるブレークポイントのコマンド）をデバッガーの管理外で追加しないようにしました。そこで止まると「例外が発生しました」（「Hit breakpoint 2 at 0x…」）と表示されていました。ブレークポイントは VS Code で置いてください。リセットした状態から開始するので、`setup()` 内のブレークポイントでも止まります。Cortex-Debug では従来どおり `setup()` で止まります。
- (EN) Board discovery (including platform discoveries such as ch32rv's) now starts in the background when a sketch workspace opens, for the local daemon and, in WSL, the Windows daemon. The first port list no longer waits for discovery to start.
- (JA) スケッチのあるワークスペースを開いたときに、ボードのディスカバリー（ch32rv などプラットフォームのディスカバリーを含む）をバックグラウンドで起動するようにしました。対象はローカルの daemon と、WSL では Windows 側の daemon です。最初のポート一覧でディスカバリーの起動を待たなくなります。

## 2.0.1
- (EN) Debug now passes the SVD file to the Microsoft C/C++ configuration as well (`svdPath`), so the Peripheral Viewer extension shows peripheral registers with cppdbg too. An SVD that the core names but does not ship is reported in the log instead of being written.
- (JA) Debug で、SVD ファイルを Microsoft C/C++ 用の構成にも渡すようにしました（`svdPath`）。cppdbg でも Peripheral Viewer 拡張機能で周辺レジスタを表示できます。コアが指定していても同梱されていない SVD は、構成に書かずにログで知らせます。
- (EN) Fixed Debug removing every Cortex-Debug entry from `launch.json` when Cortex-Debug is not installed; only the current profile's entry is removed now. A folder shared between Windows and WSL lost the entries created on the other side.
- (JA) Cortex-Debug が入っていない環境で Debug を実行すると、`launch.json` の Cortex-Debug 用の構成がすべて削除される不具合を修正しました。現在のプロファイルの構成だけを削除します。Windows と WSL で共有するフォルダーでは、もう一方で作った構成が消えていました。

## 2.0.0
- (EN) **Overview:** the extension now downloads and manages arduino-cli itself and talks to it as a background daemon over gRPC, and its code was rebuilt as modules under `src/`. The Wokwi integration was removed. Set `arduino-cli-wrapper.path` to keep using your own arduino-cli, and turn off `arduino-cli-wrapper.useDaemon` to run every command through the CLI as before.
- (JA) **概要:** arduino-cli を拡張機能が自動でダウンロード・管理し、バックグラウンドの daemon として gRPC で通信するようになりました。コードは `src/` 以下のモジュールとして作り直しました。Wokwi 連携は削除しました。自分の arduino-cli を使い続ける場合は `arduino-cli-wrapper.path` を設定し、従来どおりコマンドごとに CLI を実行したい場合は `arduino-cli-wrapper.useDaemon` を OFF にしてください。
- (EN) **Managed arduino-cli:** when `arduino-cli-wrapper.path` is empty (the new default), the latest official release is downloaded on first start, verified against the published SHA-256 checksums, and updated automatically once a day (`arduino-cli-wrapper.cliAutoUpdate`, or "Arduino CLI: Update arduino-cli"). In WSL the Windows `arduino-cli.exe` is managed too and kept under `%LOCALAPPDATA%\arduino-cli-wrapper\arduino-cli\`, where it starts much faster. Data directories are unchanged, so installed cores and libraries are reused.
- (JA) **arduino-cli の自動管理:** `arduino-cli-wrapper.path` が空欄（新しい既定）なら、初回起動時に最新の公式リリースをダウンロードし、公開されている SHA-256 で検証して使い、1 日 1 回自動で更新します（`arduino-cli-wrapper.cliAutoUpdate`、または「Arduino CLI: arduino-cli を更新」）。WSL では Windows 版 `arduino-cli.exe` も管理し、起動が速い Windows 側の `%LOCALAPPDATA%\arduino-cli-wrapper\arduino-cli\` に置きます。データの保存先は変わらないため、インストール済みのコアやライブラリはそのまま使えます。
- (EN) **arduino-cli daemon (gRPC):** compile, upload, serial monitor, board listing, index updates, Command Center core/library management, build properties and monitor settings go through a resident daemon (`arduino-cli-wrapper.useDaemon`, on by default), so indexes and profiles are not reloaded for every command. Output matches the CLI, and every operation falls back to the CLI when the daemon cannot be used. The library list is about 6 MB instead of 80 MB. The serial monitor runs in a VS Code terminal and applies baudrate and monitor-setting changes without reconnecting.
- (JA) **arduino-cli daemon (gRPC):** ビルド、書き込み、シリアルモニター、ボード一覧、インデックス更新、Command Center のコア／ライブラリ管理、ビルドプロパティとモニター設定の取得を、常駐する daemon 経由で行うようにしました（`arduino-cli-wrapper.useDaemon`、既定 ON）。コマンドごとにインデックスやプロファイルを読み直さなくなります。出力は CLI と同じ形で、daemon が使えない場合はどの操作も CLI 実行に切り替わります。ライブラリ一覧は約 80MB から約 6MB になりました。シリアルモニターは VS Code のターミナルで動き、ボーレートやモニター設定の変更を切断せずに反映します。
- (EN) **WSL:** Windows COM ports use a resident Windows-side daemon for port listing, monitor settings, the serial monitor and uploads, reached through a PowerShell relay. Listing Windows ports took about 12 seconds per call with `arduino-cli.exe`; it now takes milliseconds once the daemon is running (it starts in the background when the workspace opens).
- (JA) **WSL:** Windows の COM ポートのポート一覧・モニター設定・シリアルモニター・書き込みを、Windows 側に常駐させた daemon で行うようにしました（PowerShell で中継）。`arduino-cli.exe` では毎回約 12 秒かかっていたポート一覧が、daemon の起動後（ワークスペースを開いたときにバックグラウンドで起動）は数ミリ秒で取得できます。
- (EN) **Debug:** configurations now come from arduino-cli's debug information (the same as `arduino-cli debug --info`), so programmer-specific settings and `debug.additional_config` apply as in the CLI, and cores using the legacy `debug.server.openocd.script` (such as `ch32-riscv-ug:ch32rv`) get their OpenOCD script. Fixed cppdbg failing to connect to slow targets such as ESP32-P4 ("Remote replied unexpectedly to 'vMustReplyEmpty'"). Debug closes an open serial monitor before uploading, and explains the problem before starting when OpenOCD is not found or, in WSL, a Windows port is selected.
- (JA) **Debug:** 設定を arduino-cli のデバッグ情報（`arduino-cli debug --info` と同じ）から作るようにし、プログラマー別の設定や `debug.additional_config` を CLI と同じように反映します。旧形式の `debug.server.openocd.script` を使うコア（`ch32-riscv-ug:ch32rv` など）でも OpenOCD のスクリプトを渡します。ESP32-P4 など応答の遅いターゲットに cppdbg で接続できない不具合（「Remote replied unexpectedly to 'vMustReplyEmpty'」）を修正しました。書き込み前に開いているシリアルモニターを閉じ、OpenOCD が見つからない場合や WSL で Windows のポートを選んでいる場合は、開始前に理由と対処を表示します。
- (EN) **clang toolchains:** Inspector reads LLVM lld map files (for example `ch32-riscv-ug:ch32rv` 0.14+), Debug falls back to `llvm-objdump`, and the Source Backup source now compiles with clang.
- (JA) **clang ツールチェーン:** Inspector が LLVM lld の map ファイル（`ch32-riscv-ug:ch32rv` 0.14 以降など）を読めるようにし、Debug は `llvm-objdump` も使うようにしました。Source Backup が生成するソースも clang でコンパイルできるようにしました。
- (EN) **sketch.yaml:** library entries that pin a library already provided by an unpinned platform of the profile (for example `Arduino_RouterBridge` with `arduino:zephyr`) are flagged with a warning, because listing them freezes the version instead of following platform updates. Requires arduino-cli 1.6.0 or later and the daemon.
- (JA) **sketch.yaml:** 版を固定していないプラットフォームに含まれるライブラリ（例: `arduino:zephyr` の `Arduino_RouterBridge`）をプロファイルに書いている行に、警告を表示するようにしました。書くと版が固定され、コアの更新に追従しなくなるためです。arduino-cli 1.6.0 以降と daemon が必要です。
- (EN) **Upload Data:** offers to create the `data` folder when the sketch has none.
- (JA) **Upload Data:** スケッチに `data` フォルダーがない場合に、作成するかを確認するようにしました。
- (EN) **Command Center:** core titles use the latest release name, and library versions prefer stable releases over pre-releases.
- (JA) **Command Center:** コア名は最新リリースの名前を表示し、ライブラリの最新版はプレリリースより安定版を優先するようにしました。
- (EN) **Removed:** the Wokwi integration (`wokwi: true` profiles, `.wokwi/<profile>/` generation and the "Run in Wokwi" command). Existing `.wokwi/` folders are left untouched; use the Wokwi extension directly if needed.
- (JA) **削除:** Wokwi 連携（`wokwi: true` のプロファイル、`.wokwi/<profile>/` の自動生成、「wokwi で実行」コマンド）を削除しました。既存の `.wokwi/` フォルダーはそのまま残ります。必要な場合は Wokwi 拡張機能を直接利用してください。
- (EN) **Messages:** all notifications follow the Japanese/English setting; some were English only, and some Embed Assets messages and tooltips showed raw keys such as `embedAssetsNoAssets`.
- (JA) **メッセージ:** すべての通知を日本語と英語で切り替えるようにしました。英語のみの通知や、Embed Assets のメッセージやツールチップで `embedAssetsNoAssets` などのキー名が表示されていた箇所がありました。
- (EN) **Other fixes:** cancelling a command no longer leaves every later command refused with "Another command is running"; the copied sketch appears right away after "Copy to project /examples"; and the extension no longer warns after every build when the Microsoft C/C++ extension is not active in the current environment (for example only installed on the Windows side of WSL).
- (JA) **その他の修正:** コマンドをキャンセルすると以降のコマンドが「別のコマンドが実行中です」で実行できなくなる不具合、「プロジェクトの /examples にコピー」のあとコピーしたスケッチがすぐに表示されない不具合、現在の環境で Microsoft C/C++ 拡張機能が有効でない場合（WSL の Windows 側にだけ入っている場合など）にビルドのたびに警告が出ていた問題を修正しました。
- (EN) **Internal:** the single 14,000-line `extension.js` was split into modules under `src/` (CLI/daemon, features, UI, i18n, utilities) with unit tests.
- (JA) **内部構成:** 約 14,000 行の `extension.js` を `src/` 以下のモジュール（CLI／daemon、各機能、UI、メッセージ、共通処理）に分割し、ユニットテストを追加しました。

## 1.11.0
- (EN) Documented local VSIX packaging and manual Marketplace upload steps.
- (JA) ローカルでの VSIX 作成と Marketplace への手動アップロード手順を追記しました。
- (EN) Added a monitor settings status bar item and the `Arduino CLI: Monitor Settings` command. Settings such as data bits, parity, stop bits, DTR and RTS are read from `arduino-cli monitor --describe` (with the board FQBN so board-specific defaults apply), and only values that differ from the board default are passed to `--config`. Profiles' `port_config` entries other than `baudrate` are applied too, and the baudrate picker now lists the rates reported by the port monitor.
- (JA) ステータスバーにモニター設定項目と `Arduino CLI: モニター設定` コマンドを追加しました。データビット・パリティ・ストップビット・DTR・RTS などを `arduino-cli monitor --describe`（ボード固有の既定値を反映するため FQBN 付き）から取得し、ボードの既定値と異なる値だけを `--config` に渡します。プロファイルの `port_config` の `baudrate` 以外の項目も反映し、ボーレート選択にもポートモニターが報告する値を表示するようにしました。
- (EN) Fixed Windows host ports selected from WSL losing their protocol prefix (e.g. `wchlink://<serial>` was passed as `//<serial>`).
- (JA) WSL から選択した Windows ホストのポートで、プロトコル部分が欠落する不具合を修正しました（例: `wchlink://<serial>` が `//<serial>` として渡されていました）。
- (EN) Fixed "Failed to apply to sketch.yaml: cannot open …" when applying the sketch.yaml helper to a sketch that has no sketch.yaml yet (VS Code reports a missing file without an error code, so the file was never created).
- (JA) sketch.yaml がまだ無いスケッチで sketch.yaml ヘルパーを適用すると「sketch.yaml への反映に失敗しました: cannot open …」となる不具合を修正しました（VS Code は存在しないファイルをエラーコードなしで報告するため、新規作成に進めていませんでした）。

## 1.10.0
- (EN) Shared sketch.yaml creation/editing, version checks/updates, board catalogs and core version listings with published `arduino-sketch-tool` 1.1.0. Bulk updates protect unversioned cores and preserve local libraries, custom fields and unsaved edits. Library metadata prefers CLI-downloaded indexes, with direct official downloads as fallback.
- (JA) `sketch.yaml` の作成・編集、版チェック・更新、ボードカタログとコア版一覧を公開済みの `arduino-sketch-tool` 1.1.0 に共通化しました。版指定なしコアを一括更新から保護し、ローカルライブラリ・独自項目・未保存の編集を保持します。ライブラリ情報は CLI が取得したインデックスを優先し、読めない場合は公式インデックスを直接取得します。

## 1.9.6
- (EN) Replaced the extension's built-in asset embedding implementation with the published `embed-asset-tool` 1.0.0 package, so the VS Code command, pre-build generation, and diagnostics now share the same implementation as the standalone CLI.
- (JA) 拡張機能内蔵のアセット埋め込み実装を公開済みの `embed-asset-tool` 1.0.0 に置き換え、VS Code コマンド、コンパイル前生成、診断がスタンドアロン CLI と同じ実装を利用するようにしました。

## 1.9.5
- (EN) Removed the 50-file cap on the tree view's sketch search, so Refresh View now lists every sketch even in workspaces with a very large number of `.ino` files.
- (JA) ツリー表示のスケッチ検索にあった 50 ファイルの上限を撤廃し、`.ino` が非常に多いワークスペースでも Refresh View で全スケッチが表示されるようにしました。

## 1.9.4
- (EN) `.arduino-cli-flags` and the timezone macros now choose a safe build property by reading the platform's resolved `build.extra_flags` via `arduino-cli compile --show-properties` (cached per board): overwrite `build.extra_flags` when it is empty, otherwise append to `build.defines` (or to the existing `build.extra_flags` value), so non-empty platform flags such as ESP32's are no longer clobbered. `--show-properties` only runs when there is something to inject.
- (JA) `.arduino-cli-flags` とタイムゾーンマクロの注入先を、`arduino-cli compile --show-properties`（ボードごとにキャッシュ）で読み取ったプラットフォームの `build.extra_flags` を見て安全に選ぶようにしました。空なら `build.extra_flags` を上書き、非空なら `build.defines`（無ければ既存 `build.extra_flags` の値）へ追記するため、ESP32 など非空のプラットフォームフラグを壊さなくなりました。`--show-properties` は注入対象がある時のみ実行します。

## 1.9.3
- (EN) The sketch.yaml version report now adds grouped update buttons per platform ID and library name, so matching dependencies can be updated across profiles without applying every pending update.
- (JA) sketch.yaml バージョンレポートにプラットフォーム ID 別・ライブラリー名別の一括更新ボタンを追加し、すべての更新を適用せずに同じ依存関係だけをプロファイル横断で更新できるようにしました。

## 1.9.2
- (EN) Build Check now opens a dedicated selector panel before compiling, letting you choose which sketches to build and how to filter profiles — all without leaving the editor.
- (JA) ビルドチェック実行前に専用の選択パネルを表示するようにし、ビルド対象スケッチとプロファイル絞り込みをエディター内で設定できるようにしました。
- (EN) The sketch selector shows all sketches in a table with checkboxes. A folder-name filter narrows visible rows, and "Select Filtered" checks only matching sketches (deselecting all others first if they were all already checked).
- (JA) スケッチ選択テーブルでチェックボックスによる複数選択が可能です。フォルダ名フィルタで行を絞り込み、「フィルタ済みを選択」ボタンで一致するスケッチのみにチェックを絞り込めます（表示中が全選択済みの場合は全解除してから選択）。
- (EN) Profile filtering offers three modes: all profiles, default profile only, or direct multi-select from the list of all profile names collected across sketches.
- (JA) プロファイル絞り込みは「全プロファイル」「デフォルトのみ」「プロファイルを選択」の3択で、「プロファイルを選択」では全スケッチから収集したプロファイル名をチェックボックスで直接選択できます。

## 1.9.1
- (EN) Serial Monitor now launches the integrated terminal with the selected sketch directory as `cwd` (preferring the invoked sketch, then the last selected sketch), so monitor runs follow sketch context instead of always using the workspace root.
- (JA) シリアルモニター起動時の統合ターミナル `cwd` を選択中のスケッチフォルダー（呼び出し元のスケッチを優先し、無ければ最後に選択したスケッチ）に合わせるようにし、常にワークスペースルートで実行される挙動を改善しました。

## 1.9.0
- (EN) Dependency version checks now compare each platform's `platform_index_url` with the latest package URL and update it together with platform versions.
- (JA) 依存関係バージョン確認で各プラットフォームの `platform_index_url` も最新の package URL と比較し、プラットフォームのバージョン更新時に合わせて更新するようにしました。

## 1.8.9
- (EN) Build Check now runs the same pre-build generators as normal compile, so `assets_embed.h` and `sourcebackup_embed.h` / `sourcebackup_embed.cpp` are refreshed there as well.
- (JA) Build Check でも通常コンパイルと同じ事前生成処理を実行するようにし、`assets_embed.h` と `sourcebackup_embed.h` / `sourcebackup_embed.cpp` も更新されるようにしました。

## 1.8.8
- (EN) Added Source Backup support: the Arduino CLI tree now includes a `Source Backup` action that creates `.sourcebackupconfig`, and compile runs auto-generate `sourcebackup_embed.h` / `sourcebackup_embed.cpp` when that config exists.
- (JA) Source Backup を追加し、Arduino CLI ツリーから `Source Backup` で `.sourcebackupconfig` を作成できるようにしました。さらに設定ファイルが存在する場合はコンパイル時に `sourcebackup_embed.h` / `sourcebackup_embed.cpp` を自動生成します。
- (EN) Source Backup stores sketch files as a ZIP archive inside a single retained blob, emits manifest-style summary comments at the top of `sourcebackup_embed.cpp`, keeps generated files stable by default (`include_generated_at = false` and write-only-on-change), and includes `.sourcebackupconfig` itself in the backup set.
- (JA) Source Backup はスケッチ一式を単一 blob 内の ZIP として保持し、`sourcebackup_embed.cpp` の先頭に manifest 相当の要約コメントを出力するようにしました。既定では `include_generated_at = false` と内容差分がある場合のみ再書き込みすることで生成物の差分を安定化し、`.sourcebackupconfig` 自体もバックアップ対象へ含めます。
- (EN) Added restore-oriented helper APIs including `printRestoreUrl()` and `writeArchiveBase64WithInfoTo()`, which point users at the published Source Backup restore page.
- (JA) 公開済みの Source Backup 復元ページへ案内できるよう、`printRestoreUrl()` と `writeArchiveBase64WithInfoTo()` など復元向けヘルパー API を追加しました。

## 1.8.7
- (EN) Status bar items now appear only when the workspace contains at least one `.ino` file.
- (JA) ワークスペース内に `.ino` がある場合のみステータスバー項目を表示するようにしました。

## 1.8.6
- (EN) When auto-detection finds nothing, the extension no longer caches the miss so it re-checks common locations on every attempt.
- (JA) 自動検出で見つからなかった場合は結果をキャッシュせず、毎回既知パスを再検索するようにしました。

## 1.8.5
- (EN) On Windows, if arduino-cli is not found, the extension now searches common install locations (Arduino CLI MSI and Arduino IDE bundles) and uses the newest match for the session.
- (JA) Windows で arduino-cli が見つからない場合、Arduino CLI MSI / Arduino IDE の既知パスを自動検索し、最終更新日時が新しいものをそのセッションで使用するようにしました。
- (EN) When running in WSL, Windows-only operations now auto-detect `arduino-cli.exe` from common Windows install paths (including per-user Arduino IDE installs).
- (JA) WSL 環境では、Windows 側でのみ必要な操作に限り、`arduino-cli.exe` を既知の Windows インストール先（ユーザー別 Arduino IDE 含む）から自動検出するようにしました。
- (EN) WSL compilation continues to use the Linux `arduino-cli`; the Windows executable is only used for Windows-side workflows such as COM port operations.
- (JA) WSL でのコンパイルは Linux 側の `arduino-cli` を使い続け、Windows 側の実行ファイルは COM ポート等の Windows 専用処理に限定するようにしました。
- (EN) Upload now reuses the local build output folder by passing `--input-dir` when Local Build Path is enabled.
- (JA) ローカルビルドパス有効時は Upload でも `--input-dir` を渡し、`.build` のビルド成果物を再利用するようにしました。

## 1.8.4
- (EN) Added an inline "Open" action on Arduino CLI view projects so you can open the sketch’s main `.ino` directly from the tree.
- (JA) Arduino CLI ビューのプロジェクト行にインラインの「Open」アクションを追加し、ツリーから直接メイン `.ino` を開けるようにしました。

## 1.8.3
- (EN) Arduino CLI view profiles now show the profile's serial port next to the name; POSIX-style paths display only the last segment so `/dev/ttyACM0` becomes `ttyACM0`.
- (JA) Arduino CLI ビューのプロファイルに対応するシリアルポートを併記するようにし、`/dev/ttyACM0` などパス形式のポートは末尾要素（`ttyACM0`）だけを表示するようにしました。
- (EN) Added a local override file `.vscode/arduino-cli-wrapper.json` where you can define ordered glob rules (`sketch`/`profile`) to set per-profile ports/baudrates; a new command "Edit Local Port Rules" creates/opens the file and can add a rule from the current selection.
- (JA) `.vscode/arduino-cli-wrapper.json` にスケッチ/プロファイルの glob ルールを順番どおりに書いてポート/ボーレートを上書きできるようにし、現在の選択からルールを追加できる「ローカルポート設定を編集」コマンドでファイル作成・編集を行えるようにしました。
- (EN) The Arduino CLI view now includes a "Local Port Rules" wizard entry under Sketch.yaml Helper to edit rules with a GUI (add/reorder/delete, validate required port and sketch/profile).
- (JA) Arduino CLI ビューの先頭に「ローカルポート設定」ウィザードを追加し、Sketch.yaml Helper の下から GUI でルール追加・並べ替え・削除、必須項目チェックが行えるようにしました。

## 1.8.2
- (EN) Arduino CLI view projects are now sorted by their displayed label (workspace folder + project path) instead of the project name alone, so nested sketches appear in predictable path order.
- (JA) Arduino CLI ビューのプロジェクトをプロジェクト名単独ではなく「ワークスペースフォルダー名＋プロジェクトパス」の表示ラベルでソートするよう変更し、階層化されたスケッチがパス順で並ぶようにしました。

## 1.8.1
- (EN) Opening Serial Monitor from the Explorer tree now uses the selected profile's serial settings (port/baud) instead of the status bar port, matching Upload behavior.
- (JA) エクスプローラーツリーからシリアルモニターを開いた際にステータスバーではなく選択したプロファイルのシリアル設定（ポート／ボーレート）を適用するようにし、Upload と同じ動作に揃えました。

## 1.8.0
- (EN) All notification-based commands now expose a Cancel button; when you cancel, the extension forwards VS Code's cancellation token to every spawned `arduino-cli`/helper process and terminates it immediately so long-running compiles, uploads, Build Check, Inspector, etc. can stop safely.
- (JA) 通知ベースのすべてのコマンドにキャンセルボタンを追加し、キャンセル時は VS Code のキャンセルトークンをすべての `arduino-cli` / 補助プロセスへ伝播して即座に kill するため、コンパイル・アップロード・Build Check・Inspector など長時間処理を安全に停止できます。

## 1.7.7
- (EN) Upload Data now flashes ESP32 filesystem images to Windows-hosted `COM` ports even when you run the command from WSL: the image is still built on Linux, but the extension mirrors `arduino-cli.exe --show-properties` and calls `esptool.exe` on Windows automatically.
- (JA) Upload Data が WSL からでも Windows ホストの `COM` ポートへ直接書き込めるようになり、イメージ生成は Linux、フラッシュは Windows 側の `arduino-cli.exe --show-properties` と `esptool.exe` を自動呼び出しして処理します。
- (EN) Updated the Upload Data workflow to use the non-deprecated `esptool write-flash` command, eliminating warnings from recent esptool releases.
- (JA) 最新の esptool で非推奨となった `write_flash` を `write-flash` へ置き換え、Upload Data 実行時の警告を解消しました。

## 1.7.6
- (EN) Embed Assets only creates the base `assets/` folder when neither `assets/` nor an `assets_*` directory exists, preventing unused base folders from appearing when you manage bundles like `assets_wifi/` exclusively.
- (JA) `assets/` や `assets_` で始まるフォルダーが一つも無い場合だけベースの `assets/` を新規作成するように変更し、`assets_wifi/` など既存の束だけで運用しているスケッチに空フォルダーが増えないようにしました。
- (EN) `.assetsconfig` can now emit per-file timestamp and hash arrays via `[stamp]` (use `format = iso`, `format = unix`, or `format = iso, unix` to emit both) and `[hash]` (`sha256`/`sha1`/`md5`) sections, keeping every array aligned with the existing `*_file_count` output; each asset also exposes dedicated constants such as `assets_<bundle>_<file>_stamp_iso` that the arrays reference.
- (JA) `.assetsconfig` に `[stamp]`（`format = iso` / `unix` / `iso, unix` など）と `[hash]`（`sha256` / `sha1` / `md5`）セクションを追加し、既存の `*_file_count` に合わせたタイムスタンプ／ハッシュ配列をファイルごとに生成できるようにしました。各ファイルには `assets_<bundle>_<file>_stamp_iso` のような個別シンボルも出力され、配列はそれらを参照します。
- (EN) Inline comments inside `.assetsconfig` values (e.g., `format = iso ; comment`) are now stripped correctly, so sample configurations that document valid options continue to work out of the box.
- (JA) `.assetsconfig` の値に `format = iso ; コメント` のような行内コメントを書いても自動で切り落とすようにし、ドキュメント通りに記述した設定がそのまま動作するようにしました。

## 1.7.5
- (EN) Embed Assets now scans the base `assets/` folder plus every sketch folder whose name starts with `assets_`, generating `<folder>_embed.h` files and prefixing the exported arrays/symbols with that folder name so multiple bundles can coexist.
- (JA) アセット埋め込みがベースの `assets/` と `assets_` で始まる全フォルダーを対象にし、`<フォルダー名>_embed.h` とフォルダー名付きシンボルを出力することで複数束を並行して扱えるようにしました。
- (EN) Each assets folder can now include a `.assetsignore` file (gitignore syntax) to skip files and directories before they are embedded, supporting comments (`#`), directory rules (`foo/`), glob patterns (`*.psd`, `**/tmp/**`), and re-inclusion (`!important.bin`).
- (JA) 各アセットフォルダーに `.assetsignore` を置くと `.gitignore` 形式で除外を制御でき、コメント (`#`)、ディレクトリ指定 (`foo/`)、ワイルドカード (`*.psd`, `**/tmp/**`)、再包含 (`!important.bin`) などに対応して埋め込み対象を絞り込めます。
- (EN) Asset filenames that cannot form valid identifiers (e.g., emoji or CJK characters) now hash their paths to generate deterministic, unique symbols, while dashes/spaces are preserved as `_` instead of being dropped.
- (JA) 絵文字や日本語など識別子に使えないファイル名は、パスをハッシュ化した一意のシンボルへ自動変換し、ハイフン/スペースは削除せず `_` に置換することで黙って無視されたり重複してビルドエラーになる問題を解消しました。
- (EN) Added `.assetsconfig` (INI syntax) to control where headers are written, override the symbol prefix, toggle lightweight HTML/CSS/JS minify steps, and gzip selected files (with glob patterns, size thresholds, and custom suffixes) before embedding.
- (JA) `.assetsconfig`（INI 形式）を追加し、ヘッダー出力先ディレクトリやファイル名、シンボルプレフィックス、簡易 HTML/CSS/JS minify、glob/サイズ条件付き gzip 圧縮といった処理をアセット単位でカスタマイズできるようにしました。

## 1.7.4
- (EN) Refresh View now backfills missing `sketch.yaml` files by copying the closest parent version automatically (configurable via `arduino-cli-wrapper.autoCopySketchYaml`, enabled by default).
- (JA) Refresh View で検出したスケッチに `sketch.yaml` が無い場合、最も近い親フォルダーのファイルを自動コピーするようにしました（既定 ON／`arduino-cli-wrapper.autoCopySketchYaml` で切り替え可能）。
- (EN) Build Check now ignores sketch.yaml folders that do not contain any `.ino` files, avoiding unnecessary CLI runs on incomplete sketches.
- (JA) `.ino` ファイルが存在しない `sketch.yaml` フォルダーはビルドチェックの対象から除外し、不完全なスケッチで Arduino CLI を実行しないようにしました。
- (EN) Build Check processes sketches in a deterministic, case-insensitive sorted order so results remain consistent between runs.
- (JA) ビルドチェック対象のスケッチをケース非依存のソート順で処理し、実行ごとの順序が常に一定になるようにしました。

## 1.7.3
- (EN) Command Center cards now surface the exact `arduino-cli` invocation, making it easier to understand what will run before triggering a command.
- (JA) コマンドセンターの各カードに実行される `arduino-cli` コマンドを表示し、実行前に内容を把握できるようにしました。
- (EN) `arduino-cli upload` calls now always inject `--verbose` so upload progress stays visible regardless of the status bar verbosity toggle.
- (JA) ステータスバーの冗長出力設定に関係なく `arduino-cli upload` で必ず `--verbose` を付与し、アップロード処理の進行が常に確認できるようにしました。
- (EN) Added an Arduino CLI: Export Binaries command that runs compile with `--export-binaries --json`, placing build artifacts under `build/<target>/`.
- (JA) `--export-binaries` と `--json` を付与して `build/<target>/` に成果物を出力する "Arduino CLI: バイナリを出力" コマンドを追加しました。
- (EN) The Export Binaries flow now writes a `manifest.json` alongside the binaries, decoding `tools.esptool_py.upload.pattern_args`, copying any missing blobs (e.g., `boot_app0.bin`), and normalising FQBNs so board options (e.g., `PartitionScheme=minimal`) are stored separately from the core `vendor:arch:board` triplet.
- (JA) バイナリエクスポート時に `tools.esptool_py.upload.pattern_args` を解析した `manifest.json` を同フォルダーへ出力し、`boot_app0.bin` など不足しているバイナリを自動コピーしつつ、`PartitionScheme=minimal` のようなボードオプションを除いた基本の `vendor:arch:board` 形式で FQBN を正規化するようにしました。
- (EN) Added an Export All Binaries command that mirrors Build Check, removing existing `build/` folders and exporting binaries for every sketch.yaml profile in the workspace.
- (JA) Build Check と同様にワークスペース内の sketch.yaml 全プロファイルでバイナリを出力し、実行前に `build/` フォルダーを削除するコマンドを追加しました。

## 1.7.2
- (EN) Build Check and the sketch.yaml Version Check now trigger `arduino-cli update` right before they run so both commands always work with the latest core and library indexes.
- (JA) Build Check と sketch.yaml バージョンチェックの実行直前に `arduino-cli update` を必ず走らせ、常に最新のコア／ライブラリインデックスで処理するようにしました。
- (EN) The sketch.yaml Version Check also forces a fresh download of the board/library metadata JSON so the comparison always reflects the newest upstream definitions.
- (JA) sketch.yaml バージョンチェックではボード／ライブラリ用メタデータ JSON を毎回強制的に再取得し、常に最新の定義を基に比較できるようにしました。
- (EN) Added an Arduino CLI: Clean Cache command (runs `arduino-cli cache clean`) so you can purge cached index data without leaving VS Code.
- (JA) `arduino-cli cache clean` を実行する "Arduino CLI: キャッシュをクリア" コマンドを追加し、VS Code からキャッシュを手軽に削除できるようにしました。
- (EN) Introduced the Arduino CLI Command Center webview (Command palette & left tree) with a tabbed layout that lists every extension command alongside localized descriptions and run buttons.
- (JA) コマンドパレット／左ツリーから開ける Arduino CLI コマンドセンター Webview を追加し、全コマンドをローカライズされた解説と実行ボタン付きでタブ表示できるようにしました。
- (EN) The Command Center configuration tab now mirrors `arduino-cli config dump`, lets you add or delete `board_manager.additional_urls`, and refreshes the dump automatically after each change with a two-click confirmation to avoid accidental removals.
- (JA) コマンドセンターの設定タブで `arduino-cli config dump` の結果を表示し、`board_manager.additional_urls` の追加・削除・再読込を自動化しました。削除は二度押し確認に変更し、誤操作を防いでから一覧を再更新します。
- (EN) Added a Cores tab to the Command Center that runs `arduino-cli update` + `core search`/`core list`, shows installed/default versions with filters, and provides install/update/uninstall actions with version pickers.
- (JA) コマンドセンターにコアタブを追加し、`arduino-cli update` と `core search`/`core list` の結果から既定バージョンとインストール状況を表示、絞り込みやバージョン選択付きでインストール・更新・アンインストールを行えるようにしました。
- (EN) Added a Libraries tab to the Command Center that syncs `arduino-cli lib search/list`, explains default usage vs. sketch.yaml pinning, and exposes install/update/uninstall controls with filters and version pickers.
- (JA) コマンドセンターにライブラリタブを追加し、`arduino-cli lib search/list` の情報を基に既定バージョンとインストール状況を表示、sketch.yaml での指定を推奨する注意文やフィルター付きでインストール・更新・アンインストールを操作できるようにしました。
- (EN) Simplified the global commands in the Arduino CLI view by removing rarely used entries (List Boards / List All Boards / Run Command) since the new Command Center covers those workflows.
- (JA) Command Center 側で代替できるため、左メニュー上部のグローバルコマンドから「List Boards」「List All Boards」「Run Command」を削除してシンプルな構成にしました。

## 1.7.1
- (EN) Automatically re-run `arduino-cli update` before major commands when 24 hours have elapsed since the previous run, keeping cached package data fresh across sessions.
- (JA) 主要コマンドの実行前に前回から24時間経過していれば `arduino-cli update` を自動再実行し、セッションをまたいでもパッケージ情報を最新に保つようにしました。

## 1.7.0
- (EN) Build Check now shows a notification progress spinner for each profile compile so long-running builds surface activity in the bottom-right notification area. If another progress is already active the build-check run is aborted to avoid overlapping operations.
- (JA) ビルドチェック実行中に各プロファイルのコンパイルが長時間かかる場合、右下の通知プログレスを表示するようにしました。進行中の別コマンドがある場合は競合を避けるためビルドチェックを中断します。
- (EN) Refreshed the extension icon to match the latest branding update.
- (JA) 拡張機能アイコンを最新のブランド更新に合わせてリフレッシュしました。
- (EN) compile_commands.json now updates even when compilation fails by reconstructing entries from includes.cache and build.options.json so IntelliSense stays in sync after error builds.
- (JA) コンパイルが失敗した場合でも includes.cache と build.options.json からエントリを再構築して compile_commands.json を更新し、エラー発生時のビルド後も IntelliSense を最新状態に保つようにしました。

## 1.6.5
- (EN) Status bar Compile/Upload now respect the selected sketch/profile and will no longer show the project selection prompt when a profile is already chosen in the status bar. Falls back to the picker when no profile/sketch is selected.
- (JA) ステータスバーからの Compile／Upload 実行時に、ステータスバーで選択されているスケッチ／プロファイルを優先して使用するようにしました。プロファイルが表示されている場合は毎回プロジェクト選択ダイアログが表示されなくなります。未選択の場合は従来どおり選択画面が表示されます。

## 1.6.4
- (EN) assets_embed.h now exposes `assets_file_names`, `assets_file_data`, and `assets_file_sizes` arrays alongside individual symbols so virtual file system consumers can iterate assets without bespoke bookkeeping.
- (JA) assets_embed.h で個別シンボルに加えて `assets_file_names`・`assets_file_data`・`assets_file_sizes` の配列を出力し、仮想ファイルシステムなどが追加処理なしでアセット一覧を走査できるようにしました。

## 1.6.3
- (EN) Inspector adds a **Clean build (--clean)** toggle so you can opt into `--clean` compiles when needed; the default stays off and tree view shortcuts continue to run without `--clean`.
- (JA) インスペクターに **Clean build (--clean)** チェックを追加し、必要なときだけ `--clean` 付きで再コンパイルできるようにしました。既定は OFF で、ツリーからのショートカットも従来どおり `--clean` なしで実行されます。
- (EN) Added dedicated commands for `arduino-cli update` and `arduino-cli upgrade`; the extension now runs `arduino-cli update` automatically right after the first CLI version check in each session.
- (JA) `arduino-cli update` / `arduino-cli upgrade` の専用コマンドを追加し、セッション中に最初に CLI バージョン確認を行った直後に `arduino-cli update` を自動実行するようにしました。
- (EN) Status bar profile badge now shows `sketch/profile`, making it easy to see which sketch the active profile belongs to at a glance.
- (JA) ステータスバーのプロファイル表示を `スケッチ名/プロファイル名` 形式に変更し、どのスケッチに紐づくか一目で分かるようにしました。
- (EN) Removed automatic profile switching from the status bar; it now shows the last profile you picked, displays `Profile: Not set` while profile-capable sketches exist but nothing is selected, and no longer changes when you simply focus a different file.
- (JA) ステータスバーが編集中のファイルに合わせて勝手に切り替わらず、プロファイル対応スケッチがある場合は `Profile: 未選択` を表示して選択を促し、最後に明示的に選んだプロファイルだけを保持するようにしました。
- (EN) Saving `sketch.yaml` now refreshes the Arduino CLI view automatically so newly added profiles appear instantly.
- (JA) `sketch.yaml` を保存すると Arduino CLI ビューが自動更新され、新しく追加したプロファイルがすぐに反映されるようにしました。
- (EN) Selecting a profile from the status bar or Explorer now also applies its `port` and `port_config.baudrate`, keeping serial settings in sync.
- (JA) ステータスバーやエクスプローラーでプロファイルを切り替えると、`port` と `port_config.baudrate` も同時に反映されるようになり、シリアル設定が自動で同期されます。

## 1.6.2
- (EN) Inspector now replays the compiler with `-dM -E` to list active preprocessor defines, surfaces the results in a new Defines tab, and includes a copy button so you can grab the raw output instantly.
- (JA) インスペクターでコンパイラを `-dM -E` 付きで再実行し、有効なプリプロセッサー定義を新設の Defines タブに表示、ワンクリックでコピーできるボタンも追加しました。
- (EN) Inspector runs now show a progress notification in the status corner so you can track analysis just like compile and upload commands.
- (JA) インスペクター実行時に分析中であることを示す進行通知を右下へ追加し、コンパイルや書き込みと同様に状態を把握できるようにしました。
- (EN) Inspector now honors `.arduino-cli-flags`, mirroring compile so custom `build.extra_flags` are included in analysis builds.
- (JA) インスペクターでも `.arduino-cli-flags` を読み込み、コンパイルと同様にカスタム `build.extra_flags` を解析ビルドへ反映するようにしました。
- (EN) Every compile now adds timezone macros (`CLI_BUILD_TZ_*`) with the host’s IANA name, POSIX string, UTC offset, ISO offset, and display abbreviation so sketches can adjust behaviour without extra flags files.
- (JA) すべてのビルドでホスト環境の IANA 名・POSIX 形式・UTC オフセット・ISO オフセット・表示用略称を含む `CLI_BUILD_TZ_*` マクロを自動付与し、追加フラグなしでタイムゾーン情報を参照できるようにしました。
- (EN) Inspector now suppresses arduino-cli stdout/stderr on successful runs, only dumping the captured output if compilation or parsing fails so logs stay concise.
- (JA) インスペクター実行が成功した場合は arduino-cli の標準出力／標準エラーを表示せず、コンパイルや解析が失敗したときだけログを展開して端末出力を簡潔に保つようにしました。
- (EN) Added a setting ("Arduino CLI Wrapper › Inject Timezone Macros") to disable the automatic `CLI_BUILD_TZ_*` injection when you prefer to supply timezone flags manually.
- (JA) タイムゾーンフラグを手動管理したい場合に自動付与を止められる設定「Arduino CLI Wrapper › Inject Timezone Macros」を追加しました。

## 1.6.1
- (EN) Limited the Sketch.yaml helper board and library pickers to the first 50 matches so the webview stays responsive while filtering large catalogs, and ensured board rows select on the first click even with the truncated list.
- (JA) Sketch.yaml ヘルパーのボード／ライブラリ一覧表示を各50件までに制限し、大量候補を扱う際もフィルタリングが遅くならないようにするとともに、一覧を短縮表示していても最初のクリックでボードが選択されるようにしました。

## 1.6.0
- (EN) Delayed platform version fetching in the sketch.yaml helper so board selection no longer freezes; use the new "Fetch versions" button to load candidates on demand.
- (JA) Sketch.yaml ヘルパーでプラットフォーム版数の取得を任意実行に変更し、ボード選択時のフリーズを解消しました。必要なときは新設の「バージョン一覧を取得」ボタンで候補を読み込めます。
- (EN) Cached Arduino CLI release info and board/library metadata for three hours to avoid repeated downloads within the extension session.
- (JA) Arduino CLI の最新リリース情報とボード／ライブラリメタデータを 3 時間キャッシュし、拡張機能の実行中に同じファイルを繰り返し取得しないようにしました。
- (EN) Remembered successful arduino-cli readiness checks per executable so automatic command preflights run only once per session; manual version checks still force a fresh probe and WSL Windows checks keep their own state.
- (JA) 実行ファイルごとに arduino-cli の準備確認結果を記録し、自動プレフライトはセッション内で 1 度だけ実行されるようにしました。手動のバージョン確認は常に再チェックし、WSL での Windows CLI チェックは別管理です。

## 1.5.9
- (EN) Fixed the sketch.yaml helper truncating `platform_index_url` values so full HTTPS links now survive round trips.
- (JA) Sketch.yaml ヘルパーで `platform_index_url` が `https` までで切れてしまう問題を修正し、HTTPS URL 全体が保持されるようにしました。
- (EN) Preserved existing `libraries:` selections when editing FQBNS in the sketch.yaml helper so profile tweaks no longer wipe the list.
- (JA) Sketch.yaml ヘルパーで FQBN を編集しても既存の `libraries:` 選択が保持されるようにし、プロファイル調整でライブラリ一覧が消えないようにしました。

## 1.5.8
- (EN) Moved the Embed Assets action from the global tree section into each profile (listed above Upload Data) and now only create the `assets/` folder during manual runs; compile-time regeneration skips writing `assets_embed.h` when the folder is missing.
- (JA) 「アセットを埋め込む」をツリー上部から各プロファイルのアクション（Upload Data の直前）へ移し、`assets/` フォルダーの自動生成は手動実行時だけに限定しました。さらにコンパイル前の自動生成ではフォルダーがなければ `assets_embed.h` を作成せずに終了します。

## 1.5.7
- (EN) Sketch.yaml helper library entries now expose a version dropdown so you can pick historical releases and we update the embedded version accordingly, plus a repository link appears when one is available.
- (JA) Sketch.yaml ヘルパーのライブラリ項目に過去バージョンを選べるプルダウンを追加し、選択内容を埋め込むバージョンに反映するとともに、利用可能な場合はリポジトリへのリンクも表示するようにしました。
- (EN) Opening build_opt.h now forces a plain build-options editor and automatically escapes unescaped double quotes whenever you save the file so compiler flags stay valid.
- (JA) build_opt.h を開くと専用のビルドオプション用エディターに切り替わり、保存時にはエスケープされていない二重引用符を自動で `\"` に変換してビルドフラグが壊れないようにしました。
- (EN) Sketch.yaml helper now fetches board platform versions (preferring `platform_index_url` when present, otherwise falling back to the global Arduino package index) so you can pick a version from a dropdown and update the YAML instantly.
- (JA) Sketch.yaml ヘルパーでプラットフォームのバージョン一覧を取得し、`platform_index_url` が指定されていればその URL を優先、無ければ公式 package index から取得してプルダウンで選択・反映できるようにしました。

## 1.5.6
- (EN) .ino editors that include `arduino_secrets.h` now surface an inline action to open the secrets file or create it with fallback `#define` values extracted from the sketch.
- (JA) `arduino_secrets.h` を含む `.ino` エディターにシークレットファイルを開く / 作成するインラインアクションを追加し、スケッチのフォールバック `#define` から初期値を抽出してヘッダーを生成できるようにしました。
- (EN) The Examples browser preview now offers tabs for every file in the example folder (README, config headers, etc.) and the copy action pulls the entire folder into your workspace.
- (JA) サンプルブラウザーのプレビューで README や設定ファイルなど同一フォルダー内のファイルをタブ表示し、コピー操作でフォルダー配下を丸ごとワークスペースへ取り込めるようにしました。
- (EN) Added an “Embed Assets” command/tree entry that regenerates `assets_embed.h` from the sketch’s `assets/` directory and now auto-regenerates the header before compile whenever assets have changed.
- (JA) スケッチの `assets/` ディレクトリから `assets_embed.h` を再生成する「アセットを埋め込む」コマンド/ツリー項目を追加し、アセット変更時にはコンパイル前に自動でヘッダーを再生成するようにしました。
- (EN) Docs now focus on `arduino_secrets.h` for credential management and relegate `.arduino-cli-flags` to an extension-only, advanced workaround that is not generally recommended.
- (JA) ドキュメントで `arduino_secrets.h` を主軸とした機密情報管理を案内し、`.arduino-cli-flags` は本拡張専用の上級者向けワークアラウンドとして非推奨である旨を追記しました。
- (EN) Upload and Upload Data now show the same notification spinner while arduino-cli runs, making it clear that flashing is still in progress.
- (JA) Upload と Upload Data でも arduino-cli 実行中に通知プログレスを表示し、書き込み処理の継続が分かりやすくなりました。
- (EN) Commands launched while a progress notification is active now abort with a warning so concurrent operations cannot overlap.
- (JA) 進捗通知が表示されている間に別コマンドを起動すると警告して中断し、処理が重ならないようにしました。

## 1.5.5
- (EN) Compile commands that stream diagnostics now display a notification progress spinner (matching the port scan UI) so you can tell long-running builds are still working.
- (JA) 診断をストリームするコンパイル処理でポート検索と同じ通知プログレスを表示し、長時間のビルドが継続中であることを把握しやすくしました。
- (EN) Sketch folders can now include a `.arduino-cli-flags` file with one flag per line, automatically merged into `build.extra_flags` during compile so secrets like Wi-Fi credentials stay outside the source.
- (JA) スケッチフォルダーに 1 行 1 フラグで記述した `.arduino-cli-flags` を置くと、コンパイル時に `build.extra_flags` へ自動で連結されるため Wi-Fi 認証情報などをソースから分離できます。

## 1.5.4
- (EN) OTA uploads now add `--upload-field password` from the `ARDUINO_CLI_OTA_PASSWORD` environment variable whenever the selected port includes an IP address, masking the password in the Arduino Logs output.
- (JA) ポートに IP アドレスが含まれる OTA アップロード時に `ARDUINO_CLI_OTA_PASSWORD` 環境変数から取得した値で `--upload-field password` を付与し、Arduino Logs の出力では展開前の文字列を表示するようにしました。
- (EN) Selecting the serial port now shows a progress spinner (“Detecting serial ports…”) while Arduino CLI gathers connected boards, so you know the command is still working.
- (JA) シリアルポート選択時に「シリアルポートを検出しています…」の進捗表示を追加し、arduino-cli が接続中のボードを取得している最中であることが分かるようにしました。
- (EN) Added an “External programmer (JTAG/SWD/ISP)” option to the port picker so uploads can skip passing `-p` when you use non-serial programmers.
- (JA) ポート選択に「外部書き込み装置を使用 (JTAG/SWD/ISP など)」を追加し、シリアル以外の書き込み装置を使う場合に `-p` なしでアップロードできるようにしました。

## 1.5.3
- (EN) Examples browser now recognises library include paths that end with "src" and scans from the parent directory so bundled examples appear.
- (JA) サンプルブラウザーが "src" で終わるライブラリの include パスを親ディレクトリから探索し、同梱のサンプルを拾えるようにしました。

## 1.5.2
- (EN) Sketch.yaml helper now auto-selects dependent libraries whenever a library is explicitly added from the UI.
- (JA) スケッチ.yaml ヘルパーで UI からライブラリを明示的に追加した際に、依存ライブラリも自動で選択されるようにしました。
- (EN) Build Check now backfills diagnostics from stderr so fatal errors outside the workspace still count toward totals.
- (JA) ビルドチェックで JSON に診断が含まれない場合でも標準エラーを再解析し、ワークスペース外の致命的なエラーも件数に反映されるようにしました。
- (EN) Inspector diagnostics normalise "FATAL" severities to errors so missing headers and similar failures surface correctly.
- (JA) インスペクター診断で "FATAL" をエラーとして扱い、ヘッダー欠如などの致命的な失敗が正しくエラー表示されるようにしました。

## 1.5.1
- (EN) Compile commands and Build Check now report elapsed time (per profile) so you can spot slow configurations at a glance.
- (JA) コンパイル実行とビルドチェックで経過時間を表示し、各プロファイルの所要時間を確認できるようになりました。

## 1.5.0
- (EN) On WSL, the CLI version check now probes `arduino-cli.exe` on Windows and reports its version when available.
- (JA) WSL 環境では CLI バージョン確認時に Windows 側の `arduino-cli.exe` も検出し、利用可能な場合はバージョンを表示します。
- (EN) Serial port pickers on WSL now merge Windows-side ports discovered via `arduino-cli.exe board list` and label them as Windows hosts.
- (JA) WSL 環境のシリアルポート選択で Windows 側 `arduino-cli.exe board list` の結果も統合し、Windows ホストであることが判別できる表示にしました。
- (EN) Upload commands on WSL automatically switch to `arduino-cli.exe` when a COM* port is selected, converting sketch and build paths with `wslpath` before invoking the Windows CLI.
- (JA) WSL 環境で COM* ポートを選択した場合、自動的に `arduino-cli.exe` を用いたアップロードへ切り替え、`wslpath` でスケッチ／ビルドパスを Windows 形式に変換して実行します。
- (EN) Serial Monitor on WSL now detects COM* ports and launches `arduino-cli.exe monitor` directly so Windows-side devices stream correctly.
- (JA) WSL 環境のシリアルモニターは COM* ポート検出時に `arduino-cli.exe monitor` を実行し、Windows 側デバイスへそのまま接続できるようにしました。
- (EN) Upload Data and Debug commands now block when a COM* port is selected under WSL, guiding users to run them from Windows instead of attempting unsupported flows.
- (JA) WSL 環境で COM* ポートを選択した場合、Upload Data と Debug コマンドは Windows 側での実行を促すメッセージを表示し、処理を中断します。

## 1.4.3
- (EN) Debug command now mirrors Arduino IDE `debug_config` data (request type, OpenOCD server args, GDB command overrides, objdump/nm paths) so Cortex-Debug attaches cleanly without endless resets or missing tool errors.
- (JA) デバッグコマンドで Arduino IDE の `debug_config` (request 種別・OpenOCD サーバー引数・GDB コマンド上書き・objdump/nm のパスなど) を取り込み、Cortex-Debug がリセットループやツール未検出を起こさずにアタッチできるようにしました。
- (EN) Respect the Local Build Path setting during debug builds: when disabled, builds use Arduino CLI’s default location and the generated task now runs `arduino-cli compile --upload`; when enabled, tasks continue to target `.build/<sketch>-<profile>-debug`.
- (JA) デバッグビルドでもローカルビルドパス設定を尊重し、OFF の場合は Arduino CLI 既定のビルド先を使いつつ `arduino-cli compile --upload` タスクを生成、ON の場合は従来どおり `.build/<sketch>-<profile>-debug` を利用するようにしました。
- (EN) When falling back to the Microsoft C/C++ debugger, launch configurations now force `request: "launch"` and reuse the GDB connection details from `debug_config` so the attach prompt no longer appears.
- (JA) Microsoft C/C++ デバッガーへフォールバックする際に `request: "launch"` を強制し、`debug_config` の GDB 接続情報を引き継ぐことで「プロセスを選択してください」というダイアログが表示されなくなりました。
- (EN) If Cortex-Debug isn't installed, the generator now removes stale `cortex-debug` entries from launch.json so schema warnings disappear and only cppdbg remains.
- (JA) Cortex-Debug が未インストールの場合、launch.json から既存の `cortex-debug` エントリを自動削除し、スキーマ警告を解消したうえで cppdbg 設定だけを残すようにしました。
- (EN) Updated the cppdbg fallback to rely on VS Code's automatic `target remote` handling and dropped the default `monitor reset halt` / `monitor gdb_sync` pair so GDB no longer disconnects immediately when launching without Cortex-Debug.
- (JA) cppdbg フォールバックでは VS Code 側の `target remote` 処理に任せつつ既定の `monitor reset halt` / `monitor gdb_sync` を削除し、Cortex-Debug なしでも起動直後に GDB が切断されないようにしました。

## 1.4.2
- (EN) Added a Local Build Path setting that pins Arduino CLI build artifacts to `.build/<profile>` under each sketch and automatically appends `--build-path` to compile-related commands.
- (JA) スケッチ直下の `.build/<プロファイル>` にビルド成果物を保存するローカルビルドパス設定を追加し、コンパイル系コマンドへ自動的に `--build-path` を付与するようにしました。
- (EN) Workspace scanners now skip `.build` directories so generated artifacts stay out of pickers, reports, and example listings.
- (JA) `.build` ディレクトリをスキャン対象から除外し、生成物が選択肢やレポート、サンプル一覧に混ざらないようにしました。
- (EN) Inspector analysis now respects the Local Build Path setting so its temporary outputs live under `.build/<profile>` alongside other commands.
- (JA) インスペクター分析でもローカルビルドパス設定を反映し、他のコマンドと同様に `.build/<プロファイル>` 配下で一時ファイルを扱うようにしました。
- (EN) Inspector now renders `partitions.csv` as a structured table (with decimal sizes), shows the raw text for both `partitions.csv` and `sdkconfig`, and loads them automatically without extra clicks.
- (JA) インスペクターで `partitions.csv` をテーブル＋原文で表示し（サイズ欄に 10 進数を併記）、`sdkconfig` も含めて自動で開かれるようにしました。
- (EN) Inspector streams Arduino CLI output to the Arduino Logs channel and includes the captured text when analysis fails, making debugging `exit 1` errors easier.
- (JA) インスペクター実行中の Arduino CLI 出力を Arduino Logs チャンネルへ転送し、失敗時メッセージにも内容を含めることで `exit 1` などの原因を特定しやすくしました。

## 1.4.1
- (EN) Updated sketch picker to ignore `.ino` files located inside hidden directories so workspace scans stay focused on visible sketches.
- (JA) 隠しディレクトリ配下の `.ino` ファイルをスケッチ選択から除外し、ワークスペース検索が見えるスケッチに限定されるようにしました。

## 1.4.0
- (EN) Fixed compile_commands.json exports to overwrite matching directory/file entries so IntelliSense stays in sync after rebuilding with another profile.
- (JA) compile_commands.json の出力で directory / file が一致する既存エントリを上書きするようにし、別プロファイルで再ビルドした際も IntelliSense が最新状態を維持するようにしました。
- (EN) Added Wokwi integration for sketch.yaml profiles; compiling a Wokwi-enabled profile now produces `.wokwi/<profile>/wokwi.elf`, scaffolds default diagram/wokwi.toml files, and surfaces a "Run in Wokwi" command in the Arduino CLI tree.
- (JA) sketch.yaml のプロファイルで Wokwi を true にすると、ビルド後に `.wokwi/<profile>/wokwi.elf` を生成し、diagram.json / wokwi.toml を自動補完したうえで、Arduino CLI ツリーに「wokwiで実行」コマンドを追加します。
- (EN) Wokwi diagram scaffolding now seeds board-specific parts and connections based on the profile FQBN (UNO, MEGA, Nano, ESP32 S3 Box, M5Stack CoreS3, Seeed XIAO ESP32, generic ESP32).
- (JA) Wokwi 用の diagram.json ひな形が FQBN に応じて UNO / MEGA / Nano / ESP32 S3 Box / M5Stack CoreS3 / Seeed XIAO ESP32 / 汎用 ESP32 のレイアウトを自動配置するようになりました。

## 1.3.8
- (EN) Added a workspace-only warnings level that runs `--warnings all`, ignores library warnings outside the workspace, and publishes compile diagnostics to the Problems panel.
- (JA) `--warnings all` を内部で使いつつ、ワークスペース外のライブラリ警告を除外して問題タブへ診断を登録する「ワークスペースのみ」警告レベルを追加しました。
- (EN) Compile command exports now keep every source from the workspace and the Arduino CLI build path (not just generated .ino.cpp files) so IntelliSense picks up local headers and generated artifacts.
- (JA) compile_commands.json の生成で .ino.cpp だけでなくワークスペース内およびビルドパス内のソース/ヘッダーも含めるようにし、ローカルファイルや生成物を IntelliSense が認識できるようにしました。
- (EN) compile_commands.json entries generated from .ino.cpp now point back to the original .ino file so IntelliSense follows your sketch sources instead of temporary build outputs.
- (JA) compile_commands.json の .ino.cpp 由来エントリでは file を元の .ino へ書き換え、IntelliSense がビルド一時ファイルではなくスケッチ本体を参照するようにしました。
- (EN) compile_commands.json now stores only the filename in each file field to avoid leaking absolute paths and keep diffs stable across machines.
- (JA) compile_commands.json の file フィールドから絶対パスを排し、ファイル名だけを保存することで環境間の差異を抑えるようにしました。
- (EN) Inspector analysis now runs `arduino-cli compile --clean` so each report uses a pristine build.
- (JA) インスペクター分析で `arduino-cli compile --clean` を実行し、毎回クリーンな状態からビルドするようにしました。
- (EN) Inspector warnings now omit files outside the workspace from both counts and the Diagnostics tab.
- (JA) インスペクターの警告について、ワークスペース外のファイルは集計にも診断タブにも表示しないようにしました。
- (EN) Inspector diagnostics now let you open the reported location directly from the table.
- (JA) インスペクター診断の位置をクリックすると対象ファイルの該当行を開くようにしました。
- (EN) Build Check warning totals now ignore files outside the workspace.
- (JA) ビルドチェックの警告数でもワークスペース外のファイルを集計対象から除外しました。
- (EN) Inspector now brings the Arduino Logs terminal to the front when analysis runs.
- (EN) Added Clean Compile to the Arduino CLI tree so sketches can trigger clean builds from the sidebar.
- (JA) サイドバーの Arduino CLI ツリーにクリーンコンパイル項目を追加し、スケッチごとにクリーンビルドを実行できるようにしました。
- (JA) インスペクター実行時に Arduino Logs ターミナルが自動で前面に表示されるようにしました。
- (EN) Arduino Logs terminal now reopens and takes focus automatically when CLI commands run after being closed.
- (JA) CLI コマンド実行時に Arduino Logs 端末が閉じられていても自動で再表示し、フォーカスも合わせるようにしました。
- (EN) Auto-ran the Inspector analysis when the view opens with both sketch and profile preselected.
- (JA) スケッチとプロファイルを指定してインスペクターを開いた場合に、自動で分析を開始するようにしました。
- (EN) Made Inspector tab buttons adopt white text in dark mode to improve legibility.
- (JA) インスペクターのタブボタンをダークモードでは白字にし、視認性を向上させました。

## 1.3.7
- (EN) Updated Sketch.yaml Helper so changing boards refreshes the platform version from the newly selected board.
- (JA) Sketch.yaml Helper でボード変更時に新しいボードのプラットフォーム版数へ自動更新されるようにしました。
- (EN) Ensured Build Check runs `arduino-cli compile --clean` so every profile is built from a clean state.
- (JA) ビルドチェックで `arduino-cli compile --clean` を実行し、各プロファイルを常にクリーンな状態からビルドするようにしました。
- (EN) Closing the Sketch.yaml Helper window automatically after applying changes to align with expected workflow.
- (JA) Sketch.yaml Helper で変更を反映したあと、自動的にウインドウを閉じるようにし、想定フローに合わせました。
- (EN) Normalized sketch.yaml profiles after helper updates so profile internals stay compact while profiles and top-level keys remain separated.
- (JA) Sketch.yaml ヘルパーでの反映後に整形を行い、プロファイル内の空行を除去しつつプロファイル間とトップレベルとの区切りを統一しました。

## 1.3.6
- (EN) Added Build Check to the root of the Arduino CLI view for quick access.
- (JA) Arduino CLI ビューのルートにビルドチェックを追加し、すばやく実行できるようにしました。
- (EN) Localized Arduino CLI tree tooltips so hover text follows the locale while the visible labels stay in English.
- (JA) Arduino CLI ビューのツリー項目は英語表示のままにしつつ、マウスオーバー時のツールチップのみローカライズされるようにしました。
- (EN) Expanded Build Check pop-up guidance to explain how to resolve missing workspace or sketch.yaml situations.
- (JA) ビルドチェックのポップアップメッセージを詳細化し、ワークスペース未選択や sketch.yaml 未作成時の対処方法を案内するようにしました。

## 1.3.5
- (EN) Renamed commands for clarity: Check CLI Version, Check Sketch.yaml Versions, Sketch.yaml Profile Helper.
- (JA) コマンド名称を整理：Check CLI Version、Check Sketch.yaml Versions、Sketch.yaml Profile Helper。
- (EN) Running New Sketch now opens the generated .ino and launches the Sketch.yaml helper.
- (JA) New Sketch 実行後に生成された .ino を開き、Sketch.yaml Helper を起動するよう変更しました。

## 1.3.4
- (EN) Added a Check Sketch.yaml Versions command and webview that aggregates platform/library versions from each sketch.yaml, compares them with the published indexes, and lets you apply updates in place.
- (JA) Check Sketch.yaml Versions コマンドと集計ビューを追加。各 sketch.yaml のプラットフォーム/ライブラリー版数を公開インデックスと比較し、その場で更新できるようにしました。
- (EN) Added a status bar toggle to pick compile warning levels together with verbose mode (shows badges such as `all+V`).
- (JA) ステータスバーから警告レベルと verbose の組み合わせを切り替えられるトグルを追加しました（`all+V` などの短い表示）。
- (EN) Status bar tweaks: renamed Build to Compile, removed Boards/ListAll badges, and placed the warnings badge next to baud.
- (JA) ステータスバーを調整し、Build を Compile に改名・Boards/ListAll バッジを削除・警告バッジをボーレートの右隣に配置しました。
