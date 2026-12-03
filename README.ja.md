# Arduino CLI Wrapper (VS Code 拡張機能)

[English README](README.md)

Arduino CLI を VS Code の「コマンドパレット」「ステータスバー」「エクスプローラー」から操作できます。arduino-cli のダウンロードと管理を拡張機能が行い、バックグラウンドの daemon と gRPC で通信します。カラー付きの疑似ターミナルにログを集約し、sketch.yaml のプロファイルに対応し、ビルドのたびに IntelliSense を最新の状態に保ちます。

![拡張機能の全体ビュー](images/main.png)

*エクスプローラービューからスケッチやプロファイル、各種操作をワンクリックで実行できます。*

## コンセプト

この拡張機能は、Arduino IDE の内部で呼び出されている Arduino CLI を VS Code から直接扱えるようにし、IDE と同等以上の操作性を目指しています。Arduino CLI が備えるプロファイル機能を活用すると、`sketch.yaml` にプラットフォームやライブラリのバージョンを明示してプロジェクトごとに切り替え管理できます。IDE では複数バージョンの使い分けが難しかった部分ですが、拡張機能では編集ヘルパーや最新バージョンとの差分チェックを通じて初心者でも簡単に扱えます。

エディタとして VS Code を活用しているため、マイクロソフト製 C/C++ 拡張機能と連携し、ビルド結果を IntelliSense や診断情報（エラー・警告）へ即座に反映します。生成される `compile_commands.json` も常に最新の状態に保たれ、強力な C/C++ コーディング支援を受けられます。また、Arduino IDE の既定が `none` となっているワーニング設定に対し、ワークスペース内のファイルだけを対象にする独自の「workspace (all*)」モードを追加し、ノイズの多い外部ライブラリの警告を抑制します。

さらに ESP32 向けの `data/` フォルダー書き込み機能や、map ファイルなどを解析する Inspector など IDE にはないユーティリティも搭載。Arduino CLI をこれから学ぶ人にも、プロフェッショナルな開発フローを求める人にも便利な環境を提供します。

## クイックスタート

1) Arduino CLI の準備
- **インストール不要です。** 設定 `arduino-cli-wrapper.path` が空欄（既定）なら、初回起動時に拡張機能が最新の arduino-cli を公式配布元からダウンロードし、SHA-256 を検証して使います。以後は 1 日 1 回新しい版を確認して自動更新します（設定 `arduino-cli-wrapper.cliAutoUpdate` で停止可能、「Arduino CLI: arduino-cli を更新」で手動更新）。
- ボードやライブラリの保存先は arduino-cli の既定（`~/.arduino15` など）のままなので、既存の環境や Arduino IDE でインストールしたコアをそのまま利用できます。
- 自分でインストールした arduino-cli を使う場合は、設定 `arduino-cli-wrapper.path` に `arduino-cli` やフルパスを指定してください。インストール方法:
  - Windows: インストーラー https://downloads.arduino.cc/arduino-cli/arduino-cli_latest_Windows_64bit.msi または `winget install ArduinoSA.CLI`
  - Linux: `curl -fsSL https://raw.githubusercontent.com/arduino/arduino-cli/master/install.sh | BINDIR=~/.local/bin sh`
  - macOS: `brew update && brew install arduino-cli`
    - その他のインストール方法は公式ドキュメント https://arduino.github.io/arduino-cli/latest/installation/ を参照してください。

### 推奨 VS Code 拡張機能

この拡張機能は `extensionPack` で以下の VS Code 拡張機能を推奨しています。開発体験を高めるため、用途に応じてインストールしてください。

- **C/C++ (ms-vscode.cpptools)** – IntelliSense、コード補完、既定の `cppdbg` デバッガーなど、C/C++ 言語を扱うのに必須となる基本機能を提供します。Arduino CLI Wrapper を使う場合は常に導入しておくことをおすすめします。
- **Cortex-Debug (marus25.cortex-debug)** – レジスタやペリフェラルビュー、メモリマップ表示など高度なハードウェアデバッグ機能を備えています。本格的なデバッグを行う場合に導入してください。簡易的なデバッグしか行わない、あるいはデバッグ機能を使わない場合は必須ではありません。

2) スケッチフォルダーを開く
- `.ino` を含むフォルダーを開くと、Compile/Upload/Monitor と、プロファイル（または FQBN）、ポート、ボーレート、モニター設定、警告レベルがステータスバーに表示されます。

3) コンパイル / 書き込み / モニタ
- コンパイル: 「Arduino CLI: Compile Sketch」または Compile をクリック。
- 書き込み: 「Arduino CLI: Upload Sketch」または Upload をクリック。先にポートを選択してください（プロファイル使用時でも `-p` で明示指定）。
- モニタ: 「Arduino CLI: Monitor Serial」または Monitor をクリック。ボーレートは既定 115200 です。ボーレートとその他のモニター設定（DTR、RTS、パリティなど）はステータスバーから変更でき、接続中でも反映されます。
  - シリアルプロッターが必要な場合は、VS Code の [Teleplot](https://marketplace.visualstudio.com/items?itemName=teleplot.teleplot) などお好みの拡張機能をご利用ください。

ヒント:
- `.ino` が複数あるときは選択ダイアログが出ます。アクティブな `.ino` エディターがあれば優先されます。
- FQBN を自動取得できない場合は手入力できます。

### `arduino_secrets.h` の管理

`.ino` ファイルに `#include "arduino_secrets.h"` が含まれている場合、インクルード行の上にインラインアクションを表示します。既存ファイルがあればワンクリックで開き、未作成ならフォールバックの `#define` 行を抽出して初期値付きのヘッダーを生成するため、Wi-Fi 認証情報などをソース本体から容易に切り離せます。

## arduino-cli daemon (gRPC) との連携

拡張機能は arduino-cli を `arduino-cli daemon` としてバックグラウンドで起動し、gRPC で通信します（設定 `arduino-cli-wrapper.useDaemon`、既定 ON）。

- **対象:** ビルド、書き込み、シリアルモニター、ボード一覧、インデックス更新、Command Center のコア／ライブラリ管理、ビルドプロパティの取得、モニター設定の取得。
- **利点:** インデックスやプロファイルを毎回読み直さないため繰り返しの操作が軽く、ライブラリ一覧の取得も大幅に小さく速くなります。シリアルモニターは VS Code のターミナル内で直接動き、ボーレートやモニター設定を接続したまま変更できます。
- **互換性:** 出力やエラーの表示は CLI と同じ形にそろえています。daemon が起動できない場合や未対応の引数がある場合は、自動的に従来の CLI 実行に切り替わります。
- **WSL:** Windows の COM ポートについては、ポート一覧・モニター設定・シリアルモニター・書き込みを Windows 側に常駐させた daemon で行います。WSL からは直接接続できないため、PowerShell で中継します。daemon はワークスペースを開いたときにバックグラウンドで起動します。Upload Data と、Windows 側の daemon が使えない場合は Windows 版 `arduino-cli.exe` を実行します。この daemon で初めて書き込むときは、Windows 側にプロファイルのコアやツールをインストールすることがあり、その進捗はログに表示されます。
- **設定ファイルの変更:** Command Center で追加 URL を変更すると daemon を再起動して新しい設定を読み込みます。`sketch.yaml` を変更した場合は、プロファイルの情報を読み直します。
- **トラブル時:** 設定 `arduino-cli-wrapper.useDaemon` を OFF にすると、すべての操作が従来の CLI 実行に戻ります。

## WSL を使ったビルド高速化ガイド

Windows 上で Arduino CLI のコンパイルが遅いときは、WSL (Windows Subsystem for Linux) に Linux 環境を作り、ビルドだけを高速な Linux 上で行う構成が便利です。この拡張機能は WSL 上で動いていることを自動で判定し、コンパイルには WSL 側の `arduino-cli` を使いつつ、書き込みやモニターでは Windows につないだボード（`COM` ポート）をそのまま使えるため、シリアルポートを WSL へ転送する必要がありません。手順は次のとおりです。

1. **WSL と Linux ディストリビューションをインストール**
   ```powershell
   # PowerShell (管理者) で実行
   wsl --update
   wsl --install -d Ubuntu-24.04
   wsl --set-default-version 2
   ```
   インストール後、初回起動でユーザー名とパスワードを設定します。既に WSL を利用している場合はこのステップをスキップできます。

2. **Arduino CLI の準備(通常は不要)**
   - 設定 `arduino-cli-wrapper.path` が空欄(既定)なら、拡張機能が WSL 用の `arduino-cli` と、Windows のポートを扱うための Windows 版 `arduino-cli.exe` の両方を自動でダウンロードして管理します。Windows 版は起動を速くするため Windows 側の `%LOCALAPPDATA%\arduino-cli-wrapper\arduino-cli\` に置きます。
   - 自分でインストールした CLI を使う場合は、WSL 内で次のようにインストールし、`arduino-cli-wrapper.path` に `arduino-cli` を指定してください(この場合、Windows 側の `arduino-cli.exe` も Windows の PATH や Arduino IDE 同梱版から自動検出します)。
   ```bash
   # WSL (Ubuntu) ターミナル内
   curl -fsSL https://raw.githubusercontent.com/arduino/arduino-cli/master/install.sh | BINDIR=~/.local/bin sh
   ```

3. **VS Code から WSL リモートへ接続**
   - VS Code のコマンドパレットから “Remote-WSL: 新しいウィンドウで開く” を選び、Ubuntu 環境を開きます。
   - この拡張機能を WSL 側にもインストールします (初回起動時に VS Code から確認ダイアログが出ます)。
   - 設定 `arduino-cli-wrapper.path` が空の場合は、拡張機能が管理する `arduino-cli` を利用します。自分の CLI を使う場合は `arduino-cli` やフルパス (`/usr/local/bin/arduino-cli` など) を入力してください。

4. **WSL 上でビルドする**
   - WSL 上のワークスペースで `.ino` を含むフォルダーを開きます。
   - 「Arduino CLI: Compile Sketch」を実行すると、WSL の `arduino-cli` が使用されます。ビルド成果物は Linux のファイルシステム上 (例: `/home/<user>/.arduino15/...`) に作成されます。

5. **書き込み / モニターで Windows のポートを使う**
   - ポート一覧には Windows の `COM` ポートも（Windows のポートとして）表示されます。選択すると、書き込み・モニター・モニター設定は Windows 側の arduino-cli daemon で行います（上の「arduino-cli daemon (gRPC) との連携」を参照）。WSL でシリアルポートを設定する必要はありません。

6. **Upload Data / Debug の注意点**
   - Upload Data も WSL から Windows の `COM` ポートへ書き込めます。WSL 内でファイルシステムイメージを生成し、Windows 側では `arduino-cli.exe --show-properties` と `esptool.exe` を自動で実行して転送するため、`usbipd` でのデバイス転送は不要です。
   - 「Arduino CLI: Debug」は、Windows につないだボードやデバッグプローブにも対応しています。ビルドは WSL で行い、書き込み・OpenOCD・GDB は Windows で実行します（Windows の `gdb.exe` は、ファイルのパスを変換する小さな中継を通して WSL から操作します）。プロファイルに必要なツールは Windows 側の daemon がインストールします。この場合 Cortex-Debug は使いません。`usbipd-win` でボードやプローブを WSL に接続し、すべて WSL 内でデバッグすることもできます。その場合は Linux 側で USB デバイスを開く権限も必要です。OpenOCD に同梱の udev ルールを入れてください（例: `sudo cp <openocd>/share/openocd/contrib/60-openocd.rules /etc/udev/rules.d/ && sudo udevadm control --reload-rules && sudo udevadm trigger`）。入れていないと OpenOCD が `LIBUSB_ERROR_ACCESS` で失敗します。

7. **トラブルシューティング**
   - arduino-cli の最新版が `?` と表示された場合は、GitHub API のレート制限に達した可能性があります。しばらく時間を空けて再試行してください。
   - COM ポートが表示されないときは、Windows 側でボードが正しく認識されているか (デバイスマネージャー) を確認し、必要であればドライバーを再インストールしてください。

これらの手順を踏むことで、コンパイルは WSL の高速な Linux 環境で実行しつつ、Windows につないだボードへそのまま書き込み・モニターできるハイブリッド運用が可能になります。

## 上級者向けカスタマイズ

### オプション: `.arduino-cli-flags`（本拡張機能専用）

コンパイル毎に追加の `build.extra_flags` を自動注入する必要がある場合のみ、スケッチと同じフォルダーに `.arduino-cli-flags` を置けます。**この仕組みは Arduino CLI Wrapper 専用で、他の IDE や拡張機能からは一切認識されません。まずは `arduino_secrets.h` など汎用的な方法で管理し、それでも不足するケースに限って利用する上級者向けのエスケープ手段として扱ってください。**

- 1 行につき 1 個のフラグを書きます（例: `-DWIFI_SSID="MySSID"`）。
- `#` または `//` で始まる行と空行は無視されます。
- 有効な行はスペース区切りで連結され、プラットフォームの `build.extra_flags`（`arduino-cli compile --show-properties` でボードごとに 1 回読み取り）を確認して、入れ先のビルドプロパティを自動的に選びます。
  - `build.extra_flags` が**空**の場合（例: 旧来の AVR）は `build.extra_flags` を上書きします。
  - `build.extra_flags` が**非空**で（例: ESP32）プラットフォームに `build.defines` 枠がある場合は `build.defines` へ追記します。
  - それ以外の場合はプラットフォームの既存 `build.extra_flags` の値に末尾追記します。
  - 非空のいずれの場合もプラットフォーム側のフラグは上書きせず保持するため、ESP32 などのビルドを壊しません。
- `--show-properties` を取得できない場合は、安全でない上書きを避けるため注入をスキップします（警告を出力します）。
- 既に設定、タスク、コマンドパレットなどで `build.extra_flags` を指定している場合はそちらが優先され、ファイルは読み込まれません。

ドットから始まるファイル名のため既定では隠しファイルとして扱われます。認証情報がコミットに含まれないよう、必要に応じて `.gitignore` へ追加してください（本拡張の `.gitignore` には既にエントリを用意済みです）。

また、設定 **Arduino CLI Wrapper › Inject Timezone Macros** を有効にすると（既定は無効）、ビルド環境のタイムゾーンをコードから参照できるよう、ビルド時に次のプリプロセッサーマクロを追加します（入れ先は `.arduino-cli-flags` と同じ判定で選びます）。

- `CLI_BUILD_TZ_IANA` – `Asia/Tokyo` のような IANA タイムゾーン ID。
- `CLI_BUILD_TZ_POSIX` – newlib の `TZ` 変数へ設定できる POSIX 形式（例: `JST-9` や `PST8PDT,M3.2.0/2,M11.1.0/2`）。
- `CLI_BUILD_TZ_OFFSET_SEC` – 現在の UTC オフセット（秒）。
- `CLI_BUILD_TZ_OFFSET_ISO` – `+09:00` 形式の ISO ライクなオフセット文字列。
- `CLI_BUILD_TZ_ABBR` – `JST` や `PST/PDT` など画面表示向けの略称。

## 日常操作と UI

### コマンドパレットから始める（初心者ガイド）

**Ctrl+Shift+P**（macOS は **Cmd+Shift+P**）でコマンドパレットを開き、「Arduino CLI」と入力するとよく使うコマンドが並びます。主なものは次のとおりです。

- **Command Center** – コマンドの一覧、`arduino-cli config` を扱う設定（ボードマネージャーの追加 URL を含む）、コア管理、ライブラリ管理（インストール・更新・削除と絞り込み付き）の 4 つのタブを備えた Webview を開きます。拡張機能でできることを一度に俯瞰するのに最適です。
- **CLI バージョン確認** – `arduino-cli` がインストールされているかチェックします。未設定なら手順付きのガイドが表示されます。
- **インデックスを更新 (Update Index)** – `arduino-cli update` でボード／ライブラリのインデックスを更新します。拡張機能も 24 時間に 1 回まで自動で実行します。
- **コア/ライブラリをアップグレード (Upgrade Cores/Libraries)** – `arduino-cli upgrade` を実行し、インストール済みのプラットフォームやライブラリを最新化します。
- **Board Details** – 現在選択中のプロファイル/FQBN の詳細情報を表示し、使用しているボード設定を再確認できます。
- **Compile Sketch / Clean Compile / Upload Sketch** – 日常的なビルド／書き込みコマンドです。Clean Compile は `--clean` 付きで再ビルドし、IntelliSense の includePath を更新します。
- **Export Binaries / Export All Binaries** – `--export-binaries` 付きでビルドし、ファームウェアのファイルをスケッチの `build/` フォルダーにコピーします。選択中のスケッチ、またはワークスペース内のすべてのスケッチとプロファイルが対象です。
- **Build Check** – `sketch.yaml` 内の全プロファイルをまとめてビルドし、警告とエラーを一覧に集約します。
- **Debug** – プロファイルごとのデバッグ設定を自動生成してデバッグを開始します（詳しくは「デバッグを始める（上級者向け）」を参照）。

### ステータスバー

- `$(tools) Compile`: 現在のフォルダー内の `.ino` をコンパイル
- `$(cloud-upload) Upload`: 現在のフォルダー内の `.ino` を書き込み
- `$(pulse) Monitor`: シリアルモニタを開く
- `$(circuit-board) <FQBN/Profile>`:
  - ステータスバー／コマンド／Arduino CLI ツリーで最後に選んだプロファイルを表示します。プロファイル未選択でも `sketch.yaml` が存在する場合は `Profile: 未選択` を表示し、「Arduino CLI: Set Profile」で選択できます。`sketch.yaml` が無い場合は FQBN を表示し、「Arduino CLI: Set FQBN」で変更可能。
- `$(plug) <Port>`: 現在のシリアルポート（クリックで変更）。JTAG/SWD/ISP などの書き込み装置で書き込む場合は **外部書き込み装置を使用 (JTAG/SWD/ISP など)** を選ぶと、`-p` を付けずにアップロードできます。
- `$(watch) <Baud>`: 現在のボーレート（クリックで変更）
- `$(settings-gear) <モニター設定>`: DTR/RTS など、ボーレート以外のモニター設定（クリックで変更。選択肢はポートのモニターから取得し、開いているモニターにも切断せずに反映します）
- `$(megaphone) <Warnings>`: 警告レベル/verbose のバッジ（クリックで組み合わせを選択）

`.ino` がないワークスペースではステータスバー項目は非表示です。FQBN/Port/Baud はワークスペースごとに保存され、再起動後も保持されます。

### エクスプローラー ビュー

- エクスプローラーに「Arduino CLI」ビューを追加。
- スケッチフォルダーを一覧表示し、`sketch.yaml` があればプロファイルも表示。
- プロジェクト/プロファイルごとのアクション: Compile / Export Binaries / Clean Compile / Upload / Monitor / Debug / Embed Assets / Source Backup / Upload Data / Sketch.yaml Helper / Open Examples / Inspect。
- 先頭にグローバルアクション: Command Center / CLI Version / Sketch.yaml Helper / Local Port Rules / Open Inspector / Sketch.yaml Versions / Export All Binaries / Build Check / New Sketch / Refresh View。
- Refresh View で `sketch.yaml` のないスケッチフォルダーを見つけると、いちばん近い親フォルダーの `sketch.yaml` をコピーします（設定 `arduino-cli-wrapper.autoCopySketchYaml` で無効化できます）。
- スケッチ項目はワークスペースからの相対パスで表示され、ノードは既定で展開状態です。

## ビルドとアップロードの基本

- **Compile Sketch** – 選択したスケッチをビルドします。複数の `.ino` がある場合はダイアログで選べます。`sketch.yaml` があればプロファイルを自動で適用、ない場合は保存済みの FQBN を使います。
- **Clean Compile** – `--clean` オプション付きでクリーンビルドを実行し、IntelliSense の includePath も初期化した上で再計算します。ライブラリを入れ替えた後に便利です。
- **ローカルビルドパス（設定）** – 設定「Arduino CLI Wrapper › Local Build Path」を有効にすると `--build-path` を自動付与し、`.build/<プロファイル>` 配下にビルド成果物を保存します。Compile / Upload / Inspector などの出力をスケッチ内にまとめて管理できます。
- **Upload Sketch** – コンパイルしてそのまま書き込みます。ポートが未設定ならその場で選択でき、必要に応じてシリアルモニタを自動で閉じたり再オープンしたりします。
- **OTA 書き込み（ネットワーク経由）** – 選択したポートに IP アドレスが含まれる場合は OTA 転送とみなし、`--upload-field password=$ARDUINO_CLI_OTA_PASSWORD` を自動付与します。CLI 実行時に環境変数を展開します（パスワード不要なら未設定のままで問題ありません）。Arduino Logs には展開前の `$ARDUINO_CLI_OTA_PASSWORD` をそのまま表示し、平文のパスワードは残りません。
- **Build Check** – `sketch.yaml` に定義したすべてのプロファイルを `--warnings all` でビルドし、警告とエラーの集計結果を表示します。リグレッションチェックに最適です。

## スケッチ管理とユーティリティ

### スケッチ管理をラクにするツール

- **Sketch.yaml Helper** – Web ビューでボード/プラットフォーム/ライブラリを確認しながら `sketch.yaml` を編集できます。手打ちが不安なときにおすすめです。
- **sketch.yaml バージョン確認** – 各プロファイルをカタログ情報と比較し、依存関係ごと・名前ごと・全体で更新できます。版指定なしコアは一括更新しません。比較処理はコアのインストール不要ですが、拡張機能では後続のビルドに備え、チェック開始時に `arduino-cli update` を実行してコア・ライブラリのインデックスを更新します。
- **New Sketch** – 新しいスケッチフォルダーを作成し、生成した `.ino` を開いてヘルパーも同時に起動します。ゼロから環境を整えるのにぴったりです。

![Sketch.yaml Helper の画面](images/sketch.yaml_helper.png)

*Sketch.yaml Helper でボードやライブラリを GUI で編集できます。*

![Sketch.yaml バージョン比較](images/sketch.yaml_versions.png)

*現在のバージョンと公開版との差分を確認し、その場で更新できます。*

### CLI・CI でも同じ設定管理を利用する

作成・編集・バージョン比較には公開済みの [arduino-sketch-tool](https://www.npmjs.com/package/arduino-sketch-tool)（[ソースコード](https://github.com/tanakamasayuki/ArduinoSketchToolJs)）を利用しています。VS Code を使わない環境でも `npx arduino-sketch-tool --help` で同じ管理機能を使えます。CI の再現性を確保する場合は `npx --yes arduino-sketch-tool@1.1.0 --help` のようにツール自身の版も固定してください。具体的な操作は同ツールの初心者・上級者ガイドを参照してください。ビルド・書き込みは引き続き `arduino-cli` が担当します。

Helper は既存のスケッチ／プロファイルを起点に編集し、新規スケッチでは選んだボードのコア版と取得先 URL を固定した YAML を作成します。既存の `platform_index_url`、`dir:`、`dependency:`、独自項目を保持します。開発用の版指定なしコアは自動更新から除外し、公開版に切り替える場合は Helper の版選択で具体的な版を選びます。カタログのオプションはカタログ収録版の情報であり、指定中のコア版と一致しない場合は注意を表示します。

ボード名とオプションは [arduino-cli-helper の実測カタログ](https://github.com/tanakamasayuki/arduino-cli-helper) を使います。全ボードを調べる生成処理に時間がかかるため、新しいコアの公開直後は収録版と差が出る場合があります。ライブラリは設定された Arduino CLI の `directories.data` にある `library_index.json` を優先し、ファイルの変更を検知して読み直します。読めない場合は公式インデックスを直接取得する方法へ切り替え、注意を表示します。版チェックは先に `arduino-cli update` を実行するので、その後のインデックスを比較に使います。Helper で最新のライブラリを確認したい場合も、先に「Arduino CLI: Update」を実行してください。

別のボードを選ぶと、既存と同様にボード名から生成した名前のプロファイルを追加します。同じボードでオプションを変える場合は元のプロファイルを編集します。ボード検索の再表示で編集中の内容は保持されます。YAML 欄から明示的に削除した項目は、反映時にも削除されます。

Helper・版チェックでは未保存の `sketch.yaml` もエディターの内容を対象にし、元から未保存の文書は自動保存しません。Helper を開いた後や版レポートの取得後に対象設定が変わった場合は反映を止めるので、Helper を開き直すかレポートを再取得してください。アンカー／エイリアスやフロー形式を使うプロファイルの構造編集、英数字・`_`・`.`・`-` 以外を含む名前のプロファイル編集など、共有モジュールが安全に扱えない YAML はエラーで通知します。ビルド・書き込み用のプロファイル選択は従来どおりディスク上の設定を読み、更新機能の検証が他のプロファイルの利用を妨げないようにしています。

**キャッシュの注意:** YAML の版を変更しても Arduino CLI 側のインデックスは更新されません。古いインデックスを参照すると新しい版が見つからずビルドが失敗することがあります。特に CI でキャッシュを復元する場合は、最初に、または版更新前後に `arduino-cli update` を実行してください。このコマンドでコアとライブラリ両方のインデックスを更新できます。最新版への更新後に全プロファイルをビルドすることで互換性を検証でき、自動コミットは利用者の判断で行います。

### サンプルを素早く探す

- **Browse Examples** – インストール済みのコアやライブラリが提供するサンプルスケッチをツリー表示します。Arduino IDE と違い、開く前に内容をプレビューでき、ビュー上部のタブで `.ino` や README など同じフォルダー内のファイルを切り替えながら確認し、そのままフォルダー配下を丸ごとプロジェクトへコピーできます。
- **名前やフォルダーで絞り込み** – クイックフィルターでファイル名・フォルダー名を入力すると、目的のサンプルだけを表示できます。
- **本文テキストでの検索** – 内蔵の grep モードに切り替えると、ソース内の文字列で絞り込めます（例: `rgb` と入力して RGB LED を扱うサンプルを一気に探す）。
- **ワンクリックで編集開始** – プレビューで内容を確認したら、そのままエディターで開いて自分のプロジェクト向けに書き換えられます。

![Examples ビュー](images/examples.png)

*サンプルのプレビューや文字列検索を VS Code 内で完結できます。*

### ツール連携と細かな操作

- **Monitor Serial** – VS Code のターミナルでシリアルモニターを開きます（既定 115200）。入力した文字は Enter で 1 行ずつ送信し、Ctrl+C またはターミナルを閉じると終了します。sketch.yaml のプロファイルを選択している場合は、そのボードのモニター既定値を使います。DTR、RTS、パリティなど、ポートのモニターが提供する設定は **Monitor Settings**（またはステータスバー）から変更できます。
- **Configure IntelliSense** – ビルドを走らせずに `.vscode/c_cpp_properties.json` を再生成し、最新のコンパイルフラグをエディタに反映します。
- **Run Command** – UI にないオプションを試したいときに、任意の引数を `arduino-cli` へ直接渡せます。
- **Inspector** – ビルド後に生成される map ファイルやセクションサイズを解析し、メモリ使用量を一目で把握できます。クリーンビルドが必要なときは **Clean build (--clean)** チェックを有効にしてください。既定では OFF なので手早い確認では既存ビルドを再利用します。
- **ステータスバーのトグル** – 警告レベル（`none` / `workspace` / `default` / `more` / `all`）と `--verbose` の ON/OFF をワンクリックで切替できます。バッジ表記（例: `all+V`）ですぐに状態が分かります。
- **Include Order Lint** – `.ino` の中で M5GFX 系ヘッダーより前に FS 系ヘッダーを書いた場合に警告を表示し、実行時のトラブルを未然に防ぎます。

### ローカルポート設定（ワークスペースごとにポートを固定したいとき）

- コマンドパレットまたは Command Center／エクスプローラービュー上部の「Local Port Rules」からウィザードを開き、`.vscode/arduino-cli-wrapper.json` を GUI で編集できます。
- ルールは上から順に評価され、`sketch`（ワークスペース相対パスの glob）と `profile`（プロファイル名の glob）のどちらかを指定、`port` は必須、`baud` は任意です。空欄のフィールドは保存時に省略されます。
- 例:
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
- 既存の `sketch.yaml` に書かれた `port`/`baud` よりもローカル設定が優先され、チームで共有したくない個人用ポート設定を安全に管理できます。

![Inspector の画面](images/inspector.png)

*Inspector を使えばメモリマップやセクションごとのサイズを可視化できます。*

すべてのコマンド結果は ANSI カラー付きの疑似ターミナルにまとめて表示され、Arduino CLI の実行内容をそのまま確認できます。

## プロファイルとデータ書き込み

### Upload Data (ESP32)

- スケッチ直下に `data/` フォルダーが必要です。スケッチに `#include <LittleFS.h>` または `#include <SPIFFS.h>` を含めてください。フォルダーがない場合は、作成するかを確認します。
- `mklittlefs` または `mkspiffs` でイメージを生成し、`esptool` で SPIFFS パーティションに書き込みます。
- `arduino-cli compile --show-properties` の結果からツールや速度を取得し、ビルド出力中の `partitions.csv` を解析してオフセット/サイズを特定します。
- フラッシュ前にシリアルモニタを閉じ、完了後に自動で再オープンします。
- WSL で動作している場合でも、Windows の `COM` ポートを選択すると Windows 側で `arduino-cli.exe --show-properties` と `esptool.exe` を自動実行して転送するため、Linux でビルドしつつ Windows ドライバーで書き込むハイブリッド構成を保てます。

#### アセットを埋め込むか、data イメージを使うか

アセット生成には公開済みの [`embed-asset-tool`](https://www.npmjs.com/package/embed-asset-tool) パッケージを使用しています。このパッケージは単独の CLI としても利用でき、拡張機能の手動コマンド、コンパイル前の再生成、診断も同じパッケージ API を利用します。

手早く扱いたいだけなら **Arduino CLI: アセットを埋め込む** が便利です。Arduino CLI エクスプローラーの各プロファイル欄（Upload Data の直前）からコマンドを呼び出し、スケッチ直下の `assets/` もしくは `assets_` で始まる任意のフォルダー（例: `assets_wifi/` や `assets_ui/`）にファイルを置けば、各ファイルを `PROGMEM` のバイト配列と長さ定数に展開した `<フォルダー名>_embed.h` を再生成します。出力される配列やシンボル（`assets_wifi_file_names` など）もフォルダー名ごとに分かれるため、複数のアセット束を並行して使えます。ベースの `assets/` も `assets_` で始まるフォルダーも一つも無い場合だけ、手動コマンド実行時に `assets/` を初期作成しますが、コンパイル前の自動再生成では元フォルダーが無いときにヘッダーを作らず終了するため、意図せず復活することはありません。フォルダー内に `.assetsignore` を配置すると `.gitignore` 同様の書式で除外を制御でき（`# コメント`、`foo/`、`*.psd`、`**/tmp/**`、`!important.bin` など）、必要なファイルだけを埋め込めます。日本語や絵文字などシンボル名に使えないファイルでも、パスをハッシュ化した一意の識別子に自動変換するため安全に取り込めます。

さらに制御したい場合は `.assetsconfig` を同じフォルダーに置き、INI 形式で生成場所や圧縮手順を指定します。例:

```
[general]
dir = ../                ; ヘッダー出力先ディレクトリ (assets からの相対 PATH, 空欄でも ../ )
header_name = wifi.h     ; 出力ファイル名（ディレクトリ部分は dir 側で指定）
prefix = wifi_assets     ; シンボルのプレフィックス（既定はフォルダー名）

[minify]
enable = true
html = true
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
format = iso, unix    ; iso / unix / カンマで複数指定可、空欄=無効

[hash]
algorithms = sha256, md5
```

`dir` は assets からの相対パスで、空欄や未設定なら `../`（= スケッチルート）に出力します。`header_name` はファイル名のみ指定し、`dir` と組み合わせて保存先を決めます。minify は軽量な正規表現ベースの実装なので複雑な構文には非対応ですが、空白やコメントを素早く削る用途には十分です。`write_output_file` を有効にする場合は `output_dir` を `.assetsignore` に追加しておくと、生成された中間ファイルが次回の埋め込み対象に混ざらず安心です。minify → gzip の順で処理し、`patterns`（glob、カンマ区切り）と `min_size` に一致したファイルに `suffix` を付けて圧縮結果を埋め込みます。`.assetsconfig` / `.assetsignore` 自身は自動的に出力対象から除外されます。

`[stamp]` セクションを追加すると各ファイルのタイムスタンプ配列を出力できます。`format = iso` で ISO 8601 文字列、`format = unix` で符号なしの Unix 秒を `assets_wifi_stamp_iso[...]` や `assets_wifi_stamp_unix[...]` のように `assets_wifi_file_count` と同じ長さで用意するため、既存の `assets_wifi_file_names[...]` と添え字で突き合わせられます。`format = iso, unix` のようにカンマ区切りで複数指定すれば両方の配列を同時に生成できます。また各ファイルごとに `assets_wifi_index_html_stamp_iso` のような個別シンボルも宣言され、配列はそれらを参照するだけなので用途に応じて好きな方を利用できます。`[hash]` では `sha256` / `sha1` / `md5` をカンマ区切りで列挙すると、指定したアルゴリズムごとに `assets_<bundle>_hash_<algo>[...]` 配列を生成し、各ファイルにも `assets_wifi_index_html_hash_sha256` のようなシンボルが出力されます。スタンプ同様に配列はファイル順へ揃います。

ただし埋め込んだバイト列はそのままファームウェアサイズに加算されるため、ファイルが大きいと upload/OTA のたびに転送時間が延び、パーティション上限にも届きやすくなります。

一方 **Arduino CLI: Upload Data** は初回に `data/` からファイルシステムイメージを転送する手間があるものの、以降はスケッチを書き換えても data 側を再送する必要がなく、OTA でもファームウェアを肥大化させません。サイズが大きい、頻繁に更新する、あるいは OTA での運用を想定している場合は data フォルダー方式を選び、軽量なセットだけを手軽に配布したいときに埋め込みを使い分けるのがおすすめです。

#### Source Backup を埋め込む

- スケッチの `.ino` と同じ場所に `.sourcebackupconfig` を置いたときだけ有効化します。
- Arduino CLI ツリーの `Source Backup` を押すと、未作成時は `.sourcebackupconfig` を自動生成して開きます。
- 現在の assets 自動再生成と同じく、コンパイル前に `sourcebackup_embed.h` と `sourcebackup_embed.cpp` を自動生成します。
- 保存本体は base64 ではなく圧縮済みの `zip` バイナリをファームに保持します。
- 抽出ツールがバイナリから確実に見つけられるよう、複数のグローバルへ分散せず `sourcebackup::blob` / `sourcebackup::blob_len` という単一 blob を保持します。
- `retain = true` のときは、スケッチ側で直接参照しなくてもリンク時のガベージコレクションで落ちにくくするため、生成される `.cpp` に `sourcebackup::isValid()` を静的初期化時に呼び出し、その結果を volatile フラグへ保持する内部用の自動参照オブジェクトも出力します。
- 解析や base64 出力のヘルパー関数は blob 本体と分離し、未使用ならリンカ最適化で削除されてもよい設計にします。
- manifest には、生成時点で拡張機能がすでに把握している情報だけを入れます。Source Backup のためだけに追加の `arduino-cli` コマンドは実行しません。
- 既定では広めにファイルを含め、サイズが気になる場合は除外設定を足して削る運用を想定します。
- Markdown ドキュメント（`*.md`）は、通常はファームウェア再現性に直接関与しないため既定では含めません。README や作業メモも一緒に残したい場合だけ `include.patterns` へ明示的に追加してください。

生成される API は次の通りです。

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

実運用では、常時出力するよりも、起動時に特定の GPIO 状態を見て Source Backup を吐き出す形が便利です。例えば、ブート時に特定ピンが Low のときだけ出力するなら次のように書けます。

```cpp
pinMode(kBackupTriggerPin, INPUT_PULLUP);
delay(10);
if (digitalRead(kBackupTriggerPin) == LOW) {
  sourcebackup::writeArchiveBase64WithInfoTo(Serial);
}
```

利用方法のまとまった例は、以下の companion examples リポジトリにもあります。
https://github.com/tanakamasayuki/vscode-arduino-cli-wrapper-examples/tree/main/03_source-backup

生成される blob は、固定ヘッダーに続いて manifest JSON と zip 本体を並べる形式です。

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

`.sourcebackupconfig` では次のように生成内容を調整できます。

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

### sketch.yaml とプロファイル

- `sketch.yaml` があるときはプロファイルを優先。ない場合は FQBN を使用します。
  - ひな形を作るには「Sketch.yaml Helper」でボードやライブラリを選択し、「sketch.yaml に反映」でスケッチフォルダーに作成してください。
- ステータスバーの FQBN 表示は、プロファイルがあればプロファイル名に切り替わります。「Arduino CLI: Set Profile」で変更できます。
- 「Sketch.yaml Helper」では、選択したプロファイルの FQBN やライブラリ、プラットフォーム情報の確認と反映ができます。

## デバッグを始める（上級者向け）

- **Debug** – 選択したプロファイルについて、Arduino CLI がボード向けに解決したデバッグ情報（`arduino-cli debug --info` と同じ。プログラマー別の設定も含む）からタスクと起動構成を生成し、デバッグを開始します。Cortex-Debug が入っていれば `cortex-debug`、なければ Microsoft C/C++ デバッガー（`cppdbg`）を使います。
  - Arduino IDE も機能が豊富な `cortex-debug` を使っているため、可能であれば `cortex-debug` のインストールをおすすめします。

### 手順

1. **プロファイルと環境を整える。** デバッグするプロファイルを選び、シリアルポート（または **外部書き込み装置**）とローカルビルドパス設定を確認しておくと、生成されるタスクがハードウェアと一致します。
2. **「Arduino CLI: Debug」を実行する。** 対象スケッチとプロファイルを選ぶと、`.vscode/` に 2 つのファイルを書き込みます。
   - `tasks.json` に **Arduino: Debug Build & Upload …** タスクが追加されます。デバッグ用オプション（`-Og -g3`）でビルドして書き込みます。ローカルビルドパス設定とプロファイルも反映されます。
   - `launch.json` に Cortex-Debug 用（拡張機能がある場合）と Microsoft C/C++ 用の構成が追加されます。OpenOCD / GDB の設定は Arduino CLI から取り込みます。

   続けてデバッグを開始します。事前タスクがビルドと書き込みを行い、OpenOCD と GDB が起動して、リセットした状態からスケッチを実行します。Cortex-Debug では `setup()`（`thb setup`）で停止します。Microsoft C/C++ デバッガーでは、止めたい場所にブレークポイントを置いてください（`setup()` 内でも止まります）。シリアルモニターを開いている場合は、書き込みのため先に閉じます。初回はデバッグ用オプションで全体を再ビルドするため時間がかかります。VS Code に「preLaunchTask … を待機しています」と表示されても、「そのままデバッグする」を押さずに待ってください。
3. **構成を最新に保つ。** ハードウェアやプロファイルを切り替えたとき、コアやツールを更新したときは、もう一度「Arduino CLI: Debug」を実行してください。タスクと起動構成を作り直して新しいセッションを開始します。
4. **生成済みの設定を活用する。** 前回から変更がない場合は、Run and Debug ビューや **F5** からデバッグを開始できます。
5. **必要に応じてカスタマイズする。** 生成された `launch.json` は編集できます（コマンドの追加、別の SVD への切り替えなど）。同じ名前の構成は次回の実行で置き換わるため、大きく変更する場合は別の名前で保存してください。

必要な環境とヒント:
- OpenOCD がデバッグプローブを開ける必要があります。OpenOCD を同梱せず `PATH` 上のものを使う前提のコアもあります（例: `ch32-riscv-ug:ch32rv` は MounRiver Studio 付属の WCH 版 OpenOCD が必要）。開始前に確認し、見つからない場合は対処方法を表示します。`PATH` に追加する（追加後は VS Code を再起動）か、プラットフォームの `platform.local.txt` で `debug.server.openocd.path` を指定してください。
- WSL では、Windows のポートのボードやプローブは Windows のツールで、`usbipd` で WSL に接続したものは Linux のツールでデバッグします。WSL ガイドの手順 6 を参照してください。
- VS Code が「Unable to start debugging」としか表示しない場合は、ターミナルパネルの **Arduino: Debug Build & Upload …** タスクの出力を確認してください。書き込みに失敗すると、デバッグは開始されません。
- 周辺レジスタの表示には、コアが指定する SVD ファイル（`debug.svd_file`）を使います。Cortex-Debug は自身で表示します。Microsoft C/C++ デバッガーの場合は Peripheral Viewer 拡張機能（`mcu-debug.peripheral-viewer`）を入れてください。構成に書き込んだ `svdPath` を読み取って表示します。チップによっては SVD を同梱していないコアもあり（esp32 4.0.0 の ESP32-P4、`ch32-riscv-ug:ch32rv` など）、その場合はログに表示します。
- プローブを接続したまま **Compile Sketch** や **Upload Sketch** を実行しても問題ありません。

## IntelliSense と開発支援

### IntelliSense

- ビルド中にコンパイラ出力（`-I` / `-isystem` / `-iprefix`）を解析し、`.vscode/c_cpp_properties.json`（`Arduino` 構成）を更新します。ビルドの最中は新規パスの追加のみ行い、ビルド完了時に未使用および存在しないパスを削除して最終的に整理します。
- クリーンビルドでは先に includePath を空にし、その後に検出パスのみを追加します。
- ESP32 系（esp32/xtensa-esp32/riscv32-esp-elf）では `c17` / `c++23` を優先します。
- 「Configure IntelliSense」でビルドせずに includePath を計算し、`c_cpp_properties.json` を作成できます。

### clangd や CMake Tools で compile_commands.json を使う

clangd や CMake Tools、VS Code の C/C++ 拡張機能を compile_commands モードで使う場合は、この拡張機能が自動で出力するファイルを指定してください。

1. 「Arduino CLI: Compile Sketch」で一度ビルドを実行します。ビルドが完了すると情報を収集できます。
2. ワークスペース直下の `.vscode/compile_commands.json` を参照します。ビルドするたびに自動で上書きされ、常に最新の内容になります。
3. ファイルにはスケッチフォルダー内のソースだけでなく、ビルドディレクトリ内で生成されたファイルのコマンドも含まれています。
4. 一時的な `.ino.cpp` から生成されたエントリは元の `.ino` 名に戻し、`file` 列はファイル名だけを保持します。異なる PC やワークスペースでも差分が発生しにくくなります。

clangd などの設定で `<ワークスペース>/.vscode/compile_commands.json` を指定すれば、Arduino CLI が使ったコンパイルフラグをそのまま取り込めます。特別な手作業は不要です。

## 設定

- `arduino-cli-wrapper.path`: `arduino-cli` 実行ファイルのパス。空欄（既定）なら拡張機能が管理する arduino-cli を使用
- `arduino-cli-wrapper.useDaemon`: arduino-cli を daemon として起動し gRPC で通信（既定: ON）。OFF にすると従来どおりコマンドごとに arduino-cli を起動
- `arduino-cli-wrapper.cliAutoUpdate`: 拡張機能が管理する arduino-cli を 1 日 1 回確認して自動更新（既定: ON）
- `arduino-cli-wrapper.additionalArgs`: すべての呼び出しに付与する追加引数（配列）
- `arduino-cli-wrapper.localBuildPath`: `--build-path` を自動で `.build/<プロファイル>` に設定し、ビルド成果物をプロジェクト直下にまとめます
- `arduino-cli-wrapper.verbose`: コンパイル/書き込み時に `--verbose` を付与（ステータスバーのトグルと同期）
- `arduino-cli-wrapper.compileWarnings`: `arduino-cli compile` に渡す警告レベル (`--warnings`) を指定（ステータスバーのトグルと同期）
- `arduino-cli-wrapper.injectTimezoneMacros`: ホストのタイムゾーンを表す `CLI_BUILD_TZ_*` マクロをビルドと Inspector に追加（既定: OFF）
- `arduino-cli-wrapper.autoCopySketchYaml`: Refresh View で `sketch.yaml` のないスケッチフォルダーを見つけたとき、いちばん近い親フォルダーの `sketch.yaml` をコピー（既定: ON）
- `arduino-cli-wrapper.lint.m5gfxIncludes`: Include 順チェックで M5GFX 系として扱うヘッダー一覧
- `arduino-cli-wrapper.lint.fsIncludes`: Include 順チェックで FS 系として扱うヘッダー一覧

## Include 順リント

- 対象はワークスペース内の `.ino` ファイルです。
- `arduino-cli-wrapper.lint.m5gfxIncludes` で指定したヘッダーの後に、`arduino-cli-wrapper.lint.fsIncludes` に含めたヘッダーを記述するとエラー診断を表示します。
- 既定値で主要な M5GFX / FS ヘッダーをカバーしています。プロジェクトに応じて設定から追加・削除できます。
- ドキュメントの変更や設定の更新を検知して診断を再評価します。

## 要件

- VS Code 1.84.0 以降
- インターネット接続（初回の arduino-cli ダウンロード時。`arduino-cli-wrapper.path` を指定する場合は不要）
- WSL: Windows 側の daemon への中継に Windows PowerShell（Windows に標準搭載）を使います

## トラブルシューティング

- 実行ファイルが見つからない: `arduino-cli-wrapper.path` を空欄にして拡張機能が管理する arduino-cli を使うか、フルパスを設定してください。
- ボードが検出されない: ケーブル/ドライバー/ポートを確認し、「Arduino CLI: List Connected Boards」で確認してください。
- CLI と動きが違う: 設定 `arduino-cli-wrapper.useDaemon` を OFF にすると、すべての操作を CLI で実行するので比較できます。
- Upload Data: `data/` が存在するか、スケッチに `SPIFFS.h` または `LittleFS.h` を含めているか確認してください。
- Debug: 「デバッグを始める（上級者向け）」の「必要な環境とヒント」を参照してください。

## Third-Party Notices

- Highlight.js (core, cpp grammar, VS2015 theme) (c) 2006-2023 highlight.js authors, BSD-3-Clause. License: https://github.com/highlightjs/highlight.js/blob/main/LICENSE
- arduino-cli の gRPC 定義 (`proto/cc/arduino/cli/`) (c) ARDUINO SA, Apache-2.0. Source: https://github.com/arduino/arduino-cli/tree/master/rpc
- `google/rpc/status.proto` (c) Google LLC, Apache-2.0.
- @grpc/grpc-js, @grpc/proto-loader (c) gRPC authors, Apache-2.0、protobufjs (c) Daniel Wirtz, BSD-3-Clause、yaml (c) Eemeli Aro, ISC（npm 依存パッケージ）。

## リリース手順

VSIX をローカルで作成し、Visual Studio Marketplace の管理画面から手動でアップロードします。以下はリポジトリのルートで実行します。

1. 作業ツリーに未コミットの変更がなく、`CHANGELOG.md` の `## Unreleased` に変更が書かれていることを確認します（変更履歴は英語、日本語の順で記載します）。lock どおりに依存を導入し、チェックを実行します。

   ```sh
   npm ci
   npm run check
   ```

   `package-lock.json` が `package.json` と合っていないと `npm ci` が失敗し、`npm test` も同じ点を確認します。依存の追加や更新は `npm install <パッケージ>` で行い（`.npmrc` によりバージョンは完全に固定されます）、`package.json` と `package-lock.json` を一緒にコミットします。

2. `npm version` でバージョンを上げます。

   ```sh
   npm version patch   # minor / major / 2.1.0 なども指定できます
   ```

   `package.json` と `package-lock.json` のバージョンを書き換え、`CHANGELOG.md` の `## Unreleased` の下にその版の見出しを追加し（`Unreleased` にためた変更がその版の内容になります）、`vX.Y.Z` としてコミットしてタグ `vX.Y.Z` を作ります。`## Unreleased` に変更がない場合や、未コミットの変更がある場合は、何も変えずに止まります。準備ができたら `git push --follow-tags` で push します。

3. vsce のバージョンとパッケージ対象ファイルを確認し、VSIX を作成します。

   ```sh
   npx @vscode/vsce --version
   npx @vscode/vsce ls
   npx @vscode/vsce package
   ```

   `ls` で実行時に必要なモジュールや HTML が含まれ、不要なファイルが除外されていることを確認します。対象ファイルは `.vscodeignore` で調整します。`package` は `vscode-arduino-cli-wrapper-<version>.vsix` を生成します。

4. [Publisher 管理画面（tanakamasayuki）](https://marketplace.visualstudio.com/manage/publishers/tanakamasayuki) にサインインし、対象拡張の更新操作から生成した VSIX をアップロードします。公開後に Marketplace に表示されるバージョンを確認します。

## ライセンス

CC0 1.0 Universal (Public Domain Dedication)。詳細は `LICENSE` を参照してください。
