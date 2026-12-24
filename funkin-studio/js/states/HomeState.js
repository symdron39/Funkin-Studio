/* ============================================================
   states/HomeState.js — ホーム画面（最初に出る画面）
   ------------------------------------------------------------
   Haxe でいう MainMenuState。ボタンを押したら別の State へ switchTo するだけの、いちばん小さな見本。
   他の画面も基本はこの形:
     ① static id / template を決める
     ② create() でボタンを配線する
   ============================================================ */
/* ────────── このファイルの構造 ──────────
   import            … 使う機能を読み込む
   class HomeState
     static id       … 画面の名前（app.switchTo("home") で開く）
     static template … 画面の HTML（見た目を変えるときはここと CSS）
     create()        … 画面を作った直後に1回。ボタンなどの動きを配線する
                        ① 言語切り替え → ② メニュー3ボタン → ③ mod 読み込み → ④ 本体アセット取得の設定
     onShow()        … 画面が表示されるたびに呼ばれる

   画面の流れ:
     main.js（起動）→ home ─┬─ Animate Editor  → renderMenu（RenderMenuState.js）
                             ├─ Funkin' Editor  → funkinMenu（FunkinMenuState.js）
                             └─ その他          → otherMenu（OtherMenuState.js）
   親クラスの仕組み（this.root / this.listen など）は core/State.js、
   画面の切り替えは core/StateManager.js。

   CSS の場所（後ろほど優先）:
     base.css（土台） → layout.css（配置） → stage-editor.css（フォルダボタンの非表示だけ）
     → contributors.css（画面の出し分けだけ） → theme-navy.css（色・形・フォント）

   ★ デザインを変えるときの注意: id（#homeAnimate など）は下の JS が探すので、消したり名前を変えたりしない。
     class は見た目用（ただし .homeLang は「外を押したら閉じる」の判定にも使う）。
   ──────────────────────────────────── */
import { getIncludeOriginal, setIncludeOriginal } from "../services/ModExport.js";
import { isEnabled as isRemoteOn, setEnabled as setRemoteOn, refreshIndex, BRANCHES, getBranchMode, setBranch, reset as resetRemote } from "../services/FunkinAssets.js";
import { State } from "../core/State.js";

export class HomeState extends State {
  // 画面の名前
  static id = "home";
  // 画面の HTML。バッククォート ` ` で囲んだ1つの文字列で、中に <!-- --> のメモが書ける。
  // 画面の文章を変えると、英語表示の辞書（services/i18n*.js は文章の完全一致で翻訳）も直す必要がある。
  static template = `
    <!-- #studioHome: 画面全体（背景） -->
    <div id="studioHome" role="dialog" aria-modal="true">
      <!-- .welcome-inner: 中央の箱 -->
      <div class="welcome-inner">
        <!-- 1段目: タイトルと言語ボタン。ボタンの文字「Langage」は起動直後に JS が言語名へ書き換える -->
        <div class="homeTitleRow">
          <h1>Funkin' Studio</h1>
          <div class="homeLang">
            <button id="homeLangBtn" type="button" aria-label="Language" aria-haspopup="true">🌐 Langage</button>
            <div id="homeLangMenu" hidden>
              <button type="button" data-lang="ja">日本語</button><button type="button" data-lang="en">English</button>
            </div>
          </div>
        </div>
        <!-- 2段目: ひとこと -->
        <p class="tiny">今日は、何をしよう。</p>
        <!-- 3段目: メニューボタン（strong = 見出し、small = 説明） -->
        <div class="render-choices">
          <button id="homeAnimate" class="render-choice">
            <strong>Animate Editor</strong>
            <small>AnimateAtlas / Sparrow</small>
          </button>
          <button id="homeFunkin" class="render-choice">
            <strong>Funkin' Editor</strong>
            <small>Friday Night Funkin'のV-slice Engineに関するエディタ</small>
          </button>
          <button id="homeOther" class="render-choice">
            <strong>その他</strong>
            <small>注意事項や、クレジットなどが記載されています。</small>
          </button>
        </div>
        <!-- 4段目: mod 読み込み欄。.row = ボタン列、label = 設定の行、#homeModInfo = 読み込み結果 -->
        <div class="modLoader panel">
          <strong>mod を読み込む</strong>
          <small class="tiny">ここで読み込んだ mod は、すべてのエディタで共有されます（中身は必要になったときだけ読みます）。</small>
          <div class="row">
            <label class="fileBtn">zip（スマホ可）<input id="homeModZip" type="file" accept=".zip,application/zip" multiple hidden /></label>
            <label class="fileBtn stgDesktopOnly">フォルダ（PC）<input id="homeModDir" type="file" webkitdirectory multiple hidden /></label>
            <button id="homeModClear" type="button">空にする</button>
          </div>
          <label class="tiny" title="読み込んだ mod に無いキャラ・ステージ・ノートスタイル（と画像）を、FunkinCrew/Funkin.assets（GitHub）から必要な分だけ取得します。取得したものは書き出す zip には含めません"><input id="homeRemote" type="checkbox" /> mod に無い本体アセットを GitHub（Funkin.assets）から取得する</label>
          <label class="tiny" title="取得元のブランチ。自動 = mod が gameplay/ 配置（0.9）なら preview/public-playtest、そうでなければ main。main = 0.8 系の配置、preview/public-playtest = 0.9 プレビューの配置。変えると、前回取得したものを捨てて取り直します">取得するブランチ <select id="homeBranch"></select></label>
          <label class="tiny"><input id="homeModWhole" type="checkbox" /> 書き出し時に、読み込んだ元の mod 全体も zip に含める</label>
          <p id="homeModInfo" class="tiny">まだ読み込んでいません。</p>
        </div>
      </div>
    </div>`;

  // ======== create(): 上の HTML の部品に動きを付ける ========
  create() {
    // ---- ① 言語切り替え ----
    // 言語切り替え（ホームでは共通の HUD が隠れているので、ここにも置く。切り替えは app.i18n に任せる）
    const langBtn = this.root.querySelector("#homeLangBtn"),
      langMenu = this.root.querySelector("#homeLangMenu");
    // ボタンの文字を今の言語名にする
    const showLang = (lang) => (langBtn.textContent = "🌐 " + (lang === "en" ? "English" : "日本語"));
    showLang(this.app.i18n.lang);
    // 押すとメニューを開閉（stopPropagation = 親要素へクリックを伝えない）
    langBtn.onclick = (e) => {
      e.stopPropagation();
      langMenu.hidden = !langMenu.hidden;
    };
    // 日本語 / English を選んだら翻訳係に任せる
    langMenu.querySelectorAll("button").forEach((b) => (b.onclick = () => this.app.i18n.setLanguage(b.dataset.lang)));
    // 言語が変わった合図を受けて表示を更新（addDisposer = 画面破棄時に解除）
    this.addDisposer(
      this.app.events.on("language-changed", (lang) => {
        showLang(lang);
        langMenu.hidden = true;
      }),
    );
    // メニューの外を押したら閉じる
    this.listen(document, "pointerdown", (e) => {
      if (!langMenu.hidden && !e.target.closest(".homeLang")) langMenu.hidden = true;
    });
    // ---- ② メニューボタン → 別の画面へ（第2引数が行き先の id） ----
    this.goOnClick("#homeAnimate", "renderMenu");
    this.goOnClick("#homeFunkin", "funkinMenu");
    this.goOnClick("#homeOther", "otherMenu");
    // ---- ③ mod の読み込み（ws = 全エディタ共有の置き場 services/Workspace.js） ----
    // q() = この画面の中から要素を探す。info = 結果を書く場所
    const ws = this.app.workspace;
    const q = (id) => this.root.querySelector(id);
    const info = q("#homeModInfo");
    // 読み込み状況の文章を作り直す
    const render = () => {
      if (!ws.size) return (info.textContent = "まだ読み込んでいません。");
      const sm = ws.summary();
      info.textContent = `読み込み済み: ${ws.size} ファイル（${ws.names.join(", ") || "フォルダ"}）。ステージ ${sm.stages.length}・キャラ ${sm.characters.length}・noteStyle ${sm.noteStyles.length}・images ${sm.images}・scripts ${sm.scripts}`;
    };
    // mod の中身が変わるたびに render() する
    const off = this.app.events.on("workspace:changed", render);
    this.addDisposer(() => off());
    // zip を選んだ時: 1個ずつ読み込む（value を空にすると同じファイルを選び直せる）
    q("#homeModZip").onchange = async (e) => {
      const fs = [...e.target.files];
      e.target.value = "";
      info.textContent = "zip を開いています…";
      try {
        for (const f of fs) await ws.loadZip(f);
      } catch (err) {
        info.textContent = "zip を開けません: " + err.message;
      }
      render();
    };
    // フォルダを選んだ時: 一番上のフォルダ名を付けて登録
    q("#homeModDir").onchange = (e) => {
      const fs = [...e.target.files];
      e.target.value = "";
      const top = fs[0]?.webkitRelativePath?.split("/")[0];
      ws.add(fs, top);
      render();
    };
    // onShow() からも呼べるように覚えておく
    this._render = render;
    // ---- ④ 本体アセット取得の設定（services/FunkinAssets.js） ----
    refreshIndex(); // 本体アセットの一覧を新しくする（保存はしない。失敗しても同梱の一覧で動く）
    // ブランチの選択欄に項目を足し、変更されたら取り直す
    const br = q("#homeBranch");
    br.append(new Option("自動（読み込んだ mod の配置に合わせる）", "auto"));
    for (const b of BRANCHES) br.append(new Option(b.label, b.id));
    br.value = getBranchMode();
    br.onchange = () => {
      setBranch(br.value);
      resetRemote(this.app.workspace); // 前回のブランチから取得したものは捨てる
      this.app.noteStyles?.dropBuiltin?.();
      refreshIndex();
    };
    // チェックボックス2つと「空にする」ボタン。checked = 保存された設定を反映、onchange = 変更を保存
    q("#homeRemote").checked = isRemoteOn();
    q("#homeRemote").onchange = (e) => setRemoteOn(e.target.checked);
    q("#homeModWhole").checked = getIncludeOriginal();
    q("#homeModWhole").onchange = (e) => setIncludeOriginal(e.target.checked);
    q("#homeModClear").onclick = () => ws.clear();
    render();
  }
  // ホームに戻ってくるたびに、読み込み状況を最新にする
  onShow() {
    this._render?.();
  }
}
