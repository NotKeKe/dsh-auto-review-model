# @local/dsh-auto-review-model

讓 **Auto review**（完全權限 ＋ AI 逐呼叫檢核的權限模式）的審查模型可以自己指定。

- 套件名稱：`@local/dsh-auto-review-model`
- 形態：host + client 的 Cordis bundle（`dsh.bundle` + `dsh.client`）
- 原始碼：本目錄（以 `link:` 安裝進 profile，**不可搬移或刪除**）

## 問題

`@deepseek-ai/dsh-experimental-auto-review` 在每個工具呼叫執行前，用**當前 session 的模型**再問一次模型來決定放行：

```js
// dsh-experimental-auto-review/lib/index.js
ctx.llm.stream({ provider: header.config.provider,
                 model:    header.config.model, ... })
```

provider 與 model 直接取自 `session.requestHeader().config`，套件本身沒有 config schema、Web 設定頁也沒有對應欄位，所以想換審查模型，只能連整場對話的模型一起換掉。

## 怎麼調

### 1. GUI：Plugins 頁的表單（主要入口）

側欄 **插件 → 已安裝 → Auto review model**，頁面裡有：

- `Provider` / `Model` / `推理強度` / `輸出預算（maxTokens）` 四個欄位，留空＝跟隨 session；
- **快速選擇模型**：從與輸入框同一個 Host 模型目錄（DSH 0.2.3+ 是 `ctx.remote.models.catalog()`，0.2.2 及更早是 `ctx.remote.session.modelCatalog()`；見下方「版本相容」）列出所有 provider 的模型，點一下只會填入兩個欄位；
- 「跟隨 session」一鍵清空 route；
- **測試**區塊：`檢查設定` 會把目前的欄位跟模型目錄比對（純前端、不呼叫模型、不花 token），`複製 /review-model test` 把真測試指令放進剪貼簿；
- 一個 **儲存** 按鈕 —— 只有儲存會寫入。

寫入走官方 settings 表單管線：表單 → `remote.settings.mutate` → `configEditor` → profile 的 `cordis.patch.yml`。四個欄位都是 **volatile**，所以存檔後 Loader 直接把值提交給正在跑的這一列，**不會重載插件、也不用重啟**。

### 2. `/review-model test`：真的打一次模型

```text
/review-model test                     # 測目前生效的路線（設定值，未設定就測跟隨 session 的那顆）
/review-model test <model>             # 測候選 model（provider 用設定的或 session 的）
/review-model test <provider> <model>  # 兩個都指定
```

它會組一個與 reviewer 同形狀的請求（`REVIEW_POLICY` ＋ `ENVIRONMENT`/`PROJECT_INSTRUCTIONS`/`FILTERED_HISTORY`/`PENDING_ACTION`，樣本動件是唯讀的 `git status`），真的送給該路線，然後回報：

- **耗時** 與（adapter 有回報時）**input/output token 數**；
- 模型回的決策 JSON，以及是否符合「唯讀 git status＝low/allow」的預期；
- 協議不合法（JSON 被截斷、`risk`/`decision` 不對、`high` 卻 allow…）或串流以 `max-tokens` / `error` 結束時，明確說明原因並附原始文字；
- 失敗時提醒：**真實審查是 fail-closed**，所以這條路線若真的上線，對應的工具呼叫會被擋下。

探針期間本套件的改寫會**暫停**（`probing` 只覆蓋同步派送那一瞬），所以測的是你指定的那一條路線，而不是被設定值蓋掉的那條。

> 這是真的模型呼叫，會花一點 token（樣本很短，通常在一千 in / 數十 out 的量級）。

### 3. `/review-model`（其餘指令）

```text
/review-model                       # 看目前生效的審查模型
/review-model list                  # 列出所有 provider
/review-model list opencode-go      # 列出該 provider 的模型
/review-model <model>               # 只換 model，provider 跟隨 session
/review-model <provider> <model>    # provider 與 model 都指定
/review-model off                   # 取消指定，回到跟隨 session
```

設定前會用 `llm.resolveModelInfo()` 驗證 provider/model 真的存在，打錯字不會寫入。

### 4. 直接改 profile 設定

`~/.dsh/profiles/desktop/cordis.patch.yml`：

```yaml
- id: auto-review-model
  config:
    model: <model>              # 只換 model，provider 跟隨 session
    provider: <provider>        # 選填；要和 model 一起給
    reasoningEffort: low        # 選填，交給 adapter 的推理強度
    maxTokens: 8192             # 選填，reviewer 的輸出預算
```

- **`maxTokens`**：auto-review 自己不設輸出預算，遇到超長的 `PENDING_ACTION` 可能把 decision JSON 截斷，導致 `Auto review of tool ... failed ... Unterminated string in JSON`。調大 `maxTokens` 是本 bundle 支援的解法。
- **`reasoningEffort`**：reviewer 目前沿用 adapter 預設推理強度；調低可以把輸出預算留給最後的 JSON。
- 只給 `reasoningEffort` / `maxTokens` 而不給 model 也可以，等於「模型照舊，只調參數」。

## 機制

本 bundle 掛在 `llm/stream` waterfall 上，**只**攔截 reviewer 那一次請求，改寫 provider/model 後重新送進 `ctx.llm.stream`。其餘請求（agent 主請求、mneme 摘要、session title、compaction、subagent……）完全不受影響。

辨識分兩層，**順序很重要**：

| 層級 | 條件 | 對應版本 |
| --- | --- | --- |
| 1（主要） | `purpose === 'auto-review'` | DSH 0.2.2+（該版由 `classifyRisk` 明確標記） |
| 2（回退） | 沒有 `sessionId`、沒有 `purpose`、`system` 以 `REVIEW_POLICY` 開頭、第一個 user text block 以 `ENVIRONMENT` 開頭 | 較舊版本（reviewer 是手組呼叫） |

> **為什麼要兩層**：0.2.2 幫 reviewer 請求加上了 `sessionId` 與 `purpose: "auto-review"`，只靠「沒有 sessionId」的形狀辨識會突然全部失效——實際發生過，症狀是「設定看起來生效、但其實一直用 session 模型審查」。

若上游同時改掉 marker 與 policy 首行，本 bundle 會停止改寫、安靜退回「跟隨 session 模型」——不會讓 Auto review 壞掉。

**只能靠 `sessionId` 不存在來辨識是危險的**，mneme 等輔助呼叫同樣沒有 sessionId；所以回退那層還要求 policy 與輸入首行都相符。

## 版本相容（DSH 0.2.2 ↔ 0.3.0）

DSH 0.2.3-alpha.3 把模型目錄從 session 搬到部署層級的 `models` Remote namespace（見套件內 `docs/upgrade-guide/v0.2.3-alpha.3/models-remote`）：

| DSH 版本 | 讀哪個 API | 審查請求辨識 |
| --- | --- | --- |
| 0.3.0（本機驗證 0.3.0-rc.3） | `ctx.remote.models.catalog()` | `purpose === 'auto-review'` |
| 0.2.3 – 0.3.x | `ctx.remote.models.catalog()` | `purpose === 'auto-review'` |
| 0.2.2 | `ctx.remote.session.modelCatalog()` | `purpose === 'auto-review'` |
| 0.2.2 之前（有 `session.modelCatalog` 的版本） | `ctx.remote.session.modelCatalog()` | 形狀回退 |

瀏覽器端 `loadCatalog` 會**先試新 API、再退回舊 API**：在新版 `remote.session.modelCatalog()` 已經不存在（呼叫會得到「沒有這個方法」），舊版則沒有 `remote.models`。

⚠️ 這裡有一個陷阱：`remote.models` 在新版是 **Cordis 子服務**（`dsh-api-gateway` 的 `$mount` 會把它掛成 `remote.<namespace>`）。不能把它放進 `inject` —— Cordis 會讓整個插件停在「等注入的服務」而不執行 `apply`，於是舊版連設定頁都看不到。因此新版服務用不要求注入的 **`ctx.get('remote.models')`** 取得；舊 API 仍走已注入的 `ctx.remote.session`。`inject` 保持不變（`remote`、`remote.session`），兩代都能完成 `apply`。

## 驗證

```sh
node verify.mjs          # host：route 規則、兩層辨識、0.2.2 形狀改寫、volatile 提交、命令、計數、探針六種回應
node verify-client.mjs   # client：bundle 註冊、頁面渲染、模型選擇器、檢查設定五種判定、新舊模型目錄 API 兩代相容
```

`verify.mjs` 其中一段直接吃真的 schemastery：`Config` 轉成 `volatileForm` 所需的圖、每個欄位都能 `new z(field.toJSON())` 往返、`updateVolatile()`（Loader 存檔時做的事）之後下一次 review 立刻看到新值。探針那幾段用腳本化的 chunk 串流驗證：正常決策、JSON 被截斷、`max-tokens` 結束、`error` 結束、派送直接拋錯，以及參數過多被拒（且不呼叫模型）。

### 怎麼確認「真的」交給了指定的模型

設定頁與 provider 後台都分不出「reviewer 請求」和「session 請求」，所以本 bundle 自己記帳。在對話框執行：

```text
/review-model
```

會多一行，例如：

```text
本次載入以來：已改寫 12 次審查請求；最後一次 19:58:04 → opencode-go-free/hy4-flash-free
```

- **有這行且次數在增加** → 攔截確實在真實審查上生效，且寫的就是實際送出的 route。
- **顯示「還沒有攔到任何 reviewer 請求」** → 辨識沒命中（版本改壞了），或這個 session 不在 Auto review 模式。
- 免費模型（`*-free`）在 OpenCode 後台通常**不會出現在用量/計費**，所以別用後台有沒有 hy4 來判斷。

實機驗證（2026-11-24，本機 desktop profile）：

1. 非法 config → 列在 `plugin_manager` 顯示 `fiberPhase: failed`，工具照樣執行（壞設定只讓本 bundle 下線，不鎖死 Auto review）。
2. 合法 config（`opencode-go / deepseek-v4-pro`，刻意不同於 session 的 `deepseek-v4.1-flash`）→ 列 `active`，後續工具呼叫的 Auto review 正常放行。
3. 還原成「不指定」。

## Vendored 依賴

`node_modules/@deepseek-ai/{schemastery,cosmokit}` 是從 DSH 安裝目錄（`resources/app.asar`）原樣複製的同版本 runtime（schemastery 3.18.4、cosmokit 1.8.5，MIT）。原因：`link:` 安裝的套件不會取得 profile 的 `node_modules`，但 host 需要真正的 schemastery 才能宣告 volatile `Config`——那正是 settings 表單的來源。兩者靠 `Symbol.for(...)` 協議跨副本互通，所以複製不會破壞 volatile 語意。

## 已知限制

- **上游文字耦合**：辨識靠 `REVIEW_POLICY` / `ENVIRONMENT` 兩個首行，上游改字就會失效（失效是安全的，退回原行為）。
- **不是「每個呼叫都重問」的替代品**：Reviewer 仍然每次呼叫都打一次模型，本 bundle 只換路線，不減少呼叫次數。
- **設錯模型會擋工具**：reviewer 失敗是 fail-closed。挑模型時請確認該 provider 下真的存在，且能輸出結構化 JSON。斜線命令與 GUI 都不走 Auto review，所以隨時可以用 `/review-model off` 或表單清空救回。
- **PTC / 子代理沿用同一組設定**：所有被 Auto review 攔到的呼叫都用同一個審查模型。
- **GUI 需要重啟一次**：client 模組圖在 Host 啟動時快取套件 metadata（`ClientModuleLoader.pkgMeta`，快取到重啟），所以第一次加上 `dsh.client` 之後要重啟 DSH 桌面版，Plugins 頁才會出現這頁。

## 候選審查模型（opencode-go，2026-11 目錄）

Reviewer 只讀 policy ＋待審動作，輸出是一小段 JSON，所以便宜、能守 JSON 協議的模型就夠。價格是每百萬 token（input/output，取自 `@earendil-works/pi-ai` 的內建目錄）：

| model | 名稱 | input | output | 備註 |
| --- | --- | --- | --- | --- |
| `muse-spark-1.2-contributor` | Muse Spark 1.2 Contributor | 0.1 | 0.2 | 目錄中最便宜 |
| `mimo-v2.6-flash` | MiMo-V2.6-Flash | 0.14 | 0.28 | 便宜且 reasoning |
| `qwen3.8-flash` | Qwen3.8 Flash | 0.15 | 0.47 | |
| `glm-5.3-flash` | GLM-5.3-Flash | 0.15 | 0.5 | |
| `deepseek-v4.1-flash` | DeepSeek V4.1 Flash | 0.15 | 0.6 | 目前 session 用的就是這顆 |
| `deepseek-v4-pro` | DeepSeek V4 Pro (New) | 0.66 | 1.98 | 判斷力優先時的選擇 |

## 目錄落後時：自己宣告一條路由

DSH 的 pi-ai 模型目錄是打包時產生的，gateway 上新模型會比它早出現（例如 `hy4-flash-free`）。想在這種模型上跑 reviewer：

1. 先確認 gateway 真的有（`/models` 是公開的，不需要金鑰）：
   `https://opencode.ai/inference/go/openai/v1/models`
2. 在 profile 的 `llm-pi-ai` 多宣告一條**新路由**（不要動 `opencode-go` 的 `models`，那會整組替換掉它 29 個模型；`modelOverrides` 也不接受目錄沒有的 id）：

```yaml
- id: llm-pi-ai
  config:
    providers:
      opencode-go:
        apiKeyEnv: OPENCODE_GO_API_KEY
      opencode-go-free:
        displayName: OpenCode Go (free)
        apiKeyEnv: OPENCODE_GO_API_KEY
        api: openai-completions
        baseURL: https://opencode.ai/inference/go/openai/v1
        compat:
          supportsStore: false
          supportsStrictMode: true
          maxTokensField: max_tokens
        models:
          - id: hy4-flash-free
            name: Hy4 flash Free
            contextWindow: 1048576
            maxTokens: 65536
            input: [text, image]
            reasoningEfforts:
              off: none
              high: high
```

3. reviewer 指過去（provider 一定要一起指定，否則 model 會用 session 的 provider 去解析）：

```yaml
- id: auto-review-model
  config:
    provider: opencode-go-free
    model: hy4-flash-free
```

宣告式路由同樣會出現在模型選單，所以也能拿它當 session 模型。

## 開發備註

- **改 `lib/client.js` 不用重啟**：`dsh-client-hmr` 每 500 ms stat-poll 每個圖列的 bundle，變了就呼叫 `clientModules.rebuilt(id)`，並經 `/plugins/events` SSE 通知瀏覽器換掉那個模組；重開 Plugins 頁即可看到新程式。
- **改 `package.json` 的 `dsh.client` 要重啟 host**：`ClientModuleLoader.pkgMeta` 會把「這個套件不是 client 套件」的判定快取到重啟。
- **client plugin 取用 `ctx.remote.*` 要連根段一起 inject**：陣列要同時寫 `"remote"` 與 `"remote.session"`；只寫後者會在存取 `ctx.remote` 時丟 `cannot get property "remote" without inject`（官方 ui-model-selection / ui-plugin-manager 也都是兩個都列）。
- 頁面掛在 `plugins.bundle.config`，`key` 是套件名；表單 namespace 是 **loader 行 id**（`auto-review-model`），不是套件名。

## 移除

在側欄「插件 → 已安裝」關閉 `Auto review model` 的列，或移除這個 bundle 依賴（`pnpm remove @local/dsh-auto-review-model`）。移除後 Auto review 回到跟隨 session 模型。
