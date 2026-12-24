/* ============================================================
   animate/template.js — Animate Editor の画面（Adobe Animate 風）
   ------------------------------------------------------------
     上 : ツールバー
     中 : ステージ（左） + ライブラリ / プロパティ（右。狭い画面では重ねて表示）
     下 : タイムライン（フレームラベル + レイヤー）
   ============================================================ */
export const template = `
<main id="animateWorkspace" class="ae" data-side="library">
  <div class="ae-bar">
    <button type="button" data-act="files">📁 ファイル</button>
    <button type="button" id="export" class="primary">💾 保存</button>
    <span class="ae-sep"></span>
    <button type="button" data-act="first" title="最初へ">⏮</button>
    <button type="button" data-act="prev" title="前のフレーム ( , )">◀</button>
    <button type="button" data-act="play" title="再生 (Enter)">▶</button>
    <button type="button" data-act="next" title="次のフレーム ( . )">▶|</button>
    <label class="ae-check"><input type="checkbox" data-opt="loopLabel" checked />ラベル内ループ</label>
    <label class="ae-check"><input type="checkbox" data-opt="onion" />オニオンスキン</label>
    <span class="ae-sep"></span>
    <button type="button" data-act="fit" title="全体表示">全体表示</button>
    <span class="ae-grow"></span>
    <button type="button" data-act="showLibrary">ライブラリ</button>
    <button type="button" data-act="showProps">プロパティ</button>
  </div>

  <div class="ae-files" data-part="files">
    <div class="studio-file-content">
      <label>アトラス画像 (PNG)</label><input id="png" type="file" accept="image/png,image/webp" multiple />
      <label>spritemap JSON</label><input id="mapfile" type="file" accept=".json,application/json" multiple />
      <label>Animation JSON</label><input id="animfile" type="file" accept=".json,application/json" />
      <button type="button" id="load" class="primary">読み込み / 更新</button>
    </div>
  </div>

  <div class="ae-main">
    <div class="ae-stageWrap">
      <div class="ae-crumbs" data-part="crumbs"></div>
      <canvas id="anStage"></canvas>
      <div class="ae-status" id="status" aria-live="polite">📁 ファイルから Animation.json / spritemap を読み込んでください。</div>
    </div>
    <aside class="ae-side">
      <div class="ae-tabs">
        <button type="button" data-tab="library">ライブラリ</button>
        <button type="button" data-tab="props">プロパティ</button>
        <button type="button" data-act="closeSide" title="閉じる">✕</button>
      </div>
      <div class="ae-pane" data-pane="library">
        <div class="ae-row">
          <button type="button" data-lib="symbols">シンボル</button>
          <button type="button" data-lib="parts">パーツ</button>
          <input type="search" data-part="search" placeholder="検索" />
        </div>
        <div class="ae-row" data-only="symbols">
          <button type="button" data-act="newSymbol">＋ 新規</button>
          <button type="button" data-act="dupSymbol">複製</button>
          <button type="button" data-act="renameSymbol">名前変更</button>
          <button type="button" data-act="deleteSymbol">削除</button>
        </div>
        <div class="ae-row" data-only="parts">
          <button type="button" data-act="checkAll">全選択</button>
          <button type="button" data-act="checkNone">解除</button>
          <button type="button" data-act="partsZip" class="primary">ZIP保存</button>
          <button type="button" data-act="partPng">PNG保存</button>
        </div>
        <details data-only="parts">
          <summary>ZIPから復元</summary>
          <p class="tiny">ZIP保存した画像を編集して ZIP に戻すと、変更したパーツだけを差し替えます。</p>
          <input id="zipfile" type="file" accept=".zip,application/zip" />
          <button type="button" id="anRestoreZip">ZIPから復元</button>
        </details>
        <div class="ae-row">
          <button type="button" data-act="place" class="primary">ステージに配置</button>
          <label class="ae-check" title="配置先のキーフレームが複数のアニメにまたがるとき、今のラベルの区間だけに分けます"><input type="checkbox" data-opt="labelOnly" checked />今のラベルだけに配置</label>
        </div>
        <p class="tiny">サムネイルをステージやタイムラインへドラッグしても配置できます。</p>
        <div class="ae-lib" data-part="lib"></div>
      </div>
      <div class="ae-pane" data-pane="props" data-part="props"></div>
    </aside>
  </div>

  <div class="ae-timeline">
    <div class="ae-bar ae-tlbar">
      <button type="button" data-act="addLayer">＋レイヤー</button>
      <button type="button" data-act="removeLayer">レイヤー削除</button>
      <button type="button" data-act="layerUp">▲</button>
      <button type="button" data-act="layerDown">▼</button>
      <span class="ae-sep"></span>
      <button type="button" data-act="insertKey" title="F6">◆ キー追加</button>
      <button type="button" data-act="blankKey" title="F7">◇ 空キー</button>
      <button type="button" data-act="clearKey" title="Shift+F6">キー削除</button>
      <button type="button" data-act="insertFrame" title="F5">＋コマ</button>
      <button type="button" data-act="removeFrame" title="Shift+F5">−コマ</button>
      <button type="button" data-act="copyKey">キーをコピー</button>
      <button type="button" data-act="pasteKey">貼り付け</button>
      <span class="ae-sep"></span>
      <button type="button" data-act="addLabel">🏷 ラベル追加</button>
      <button type="button" data-act="addAnimation">＋アニメ</button>
      <button type="button" data-act="renameLabel">ラベル名変更</button>
      <button type="button" data-act="deleteLabel">ラベル削除</button>
      <span class="ae-grow"></span>
      <span class="ae-readout" data-part="readout"></span>
    </div>
    <canvas data-part="tl"></canvas>
  </div>
</main>
`;
