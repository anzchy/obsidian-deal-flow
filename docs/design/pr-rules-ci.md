# PR 规则的 CI 检查(验证记录单独 PR + 统一 squash)

目的:保留「实施者写代码」与「验证者写记录」分开的证据。实施者不能自己出 `Shipped` 记录;真机记录单独提交,并带 `Validated-by`(见 `docs/feature-ledger.md`「防止验收被悄悄放宽」)。

- 脚本:`scripts/ci/check-pr-rules.mjs`(Node,零依赖,不联网)。本地运行:`npm run check:pr`(默认比较 `origin/main...HEAD`)。
- 测试:`scripts/ci/check-pr-rules.test.mjs`(`node --test`),在临时目录 `git init` 夹具仓库。由新增的 `npm run test:scripts` 运行,`npm run check` 包含它(任务书提到的 `test:skills` 在本仓库不存在,所以新开这个入口)。
- Workflow:`.github/workflows/pr-rules.yml`(job `pr-rules`)、`.github/workflows/check.yml`(job `check`)。

## 分类(按 `git diff --name-status -z <base>...<head>` 的改动路径;重命名与复制的新旧两个路径都算)

| 分类 | 条件 | 结果 |
|---|---|---|
| `validation-record` | 所有路径都在 `docs/validation/**` 或 `docs/feature-ledger.md`,且至少一个在 `docs/validation/**` | 按验证记录 PR 检查 |
| `code` | 有这两处之外的路径,且没有 `docs/validation/**` | 按代码 PR 检查 |
| `mixed` | 既有 `docs/validation/**`,又有账簿之外的其它路径 | **违规**:拆成两个 PR |
| `ledger-only` | 没有改动,或只改了 `docs/feature-ledger.md` | 允许,但账簿行不得升为 `Shipped` |

## 规则

| # | 适用 | 规则 | 违规时提示 |
|---|---|---|---|
| R1 | mixed | 不允许 | 代码 PR 先 squash 合并;验证记录 PR 随后开,记录里引用代码 PR 的 squash 提交号 |
| R2 | validation-record | 每个提交(不含合并提交)带非空的 `Validated-by:` trailer | 用 `git commit --amend --trailer "Validated-by: <角色> run=<运行 ID>"` 补上 |
| R3 | validation-record | `docs/validation/**` 下的改动文件都是 `.md` | 截图等放外部或改成 Markdown 描述 |
| R4 | mixed | 出现 `src/`、`tests/`、`scripts/`、`.claude/`、`.github/` 时给更明确的信息 | 这些属于代码 PR |
| R5 | code | 任何提交都不带 `Validated-by` trailer | 那是验证者的标志;去掉,或把记录挪到验证记录 PR |
| R6 | 全部 | 账簿任一行的状态变成 `Shipped`(之前不是)→ 只能在 `validation-record` PR,且同一 PR 新增或修改了 `docs/validation/**` | 升级 `Shipped` 走验证记录 PR |
| R7 | 全部 | 账簿改了但无法解析(有 `ID` 列、没有 `状态` 列、却有某格是状态值的表;功能表里列数与表头不同的行;ID 重复;找不到任何功能表)→ 失败(fail-closed) | 修好表格 |
| R8 | 全部 | 提交信息里看起来像 `Validated-by` 但不是合格 trailer 的行(`Validated by:`、`validated-by:`、写在正文里而不在末尾 trailer 块)→ 失败 | 改成末尾 trailer 块里的 `Validated-by: …` |
| R9 | 全部 | PR 带标签 `rules-exempt` → 整体通过,输出醒目的「已豁免」;原因必须写进 PR 描述 | — |

实现细节:
- trailer 用 `git interpret-trailers --parse --no-divider` 逐个提交解析(`--no-divider` 与 git 解析提交信息的方式一致:正文里的 `---` 不截断)。不用正则猜 trailer;R8 的「看起来像」检测用宽松正则 `^\s*validated[\s_-]*by\s*[:=]`(不区分大小写),只用来**发现**写错的形态:这类行的数量多于合格 trailer(键名大小写完全是 `Validated-by`)的数量,就判违规。
- 提交列表用 `git log --no-merges <base>..<head>`:在 CI 里 checkout 的是 PR 头提交,但如果 PR 分支合并过 main,合并提交不是实施者或验证者写的内容,不参与 R2/R5。
- 账簿:只有 `docs/feature-ledger.md` 在改动里才解析;对 base 与 head 各解析一次(`git show <ref>:docs/feature-ledger.md`,不存在当作空)。表头同时有 `ID` 与 `状态` 列的 Markdown 表是功能表,列位置以表头为准;没有 `ID` 列的表(状态枚举表、写法表)跳过;有 `ID` 列而没有 `状态` 列的表(真实账簿里的「不做」表:`ID | 能力 | 决定 | 来源`)只要没有任何一格是状态值(`Shipped`/`Partial`/`Stub`/`Absent`/`Unknown` 开头)就跳过,否则当作状态列丢了而失败。任务书原话是「表头找不到 ID 或状态列就失败」,照字面做会让每个改账簿的 PR 都失败,所以收窄成这样;有一条测试直接解析仓库里的真实账簿,防止账簿格式变化后 CI 全红。状态值去掉反引号与空白后以 `Shipped` 开头即视为 `Shipped`(`Shipped（仅表格视图）` 这种错误写法也按 Shipped 处理,宁严勿松)。
- 输出:人类可读列表;环境变量 `GITHUB_ACTIONS=true` 时同时输出 `::error file=…::` / `::warning::` 注解。退出码 0 通过、1 有违规、2 用法错误(参数不对、ref 不存在)。

## Workflow

- `pr-rules.yml`:`pull_request`(opened、synchronize、reopened、edited、labeled、unlabeled);`permissions: contents: read`;不用 `pull_request_target`;checkout PR 头提交(`ref: github.event.pull_request.head.sha`,`fetch-depth: 0`),不用 GitHub 合成的合并提交;`--base origin/<base_ref> --head HEAD`;标签与 base_ref 都经环境变量传入 `run:`,不直接插值。
- `check.yml`:`pull_request` 与对 `main` 的 `push`;`npm ci` → `npm run check` → `node scripts/sync-agents.mjs --check`。
- Node 版本:仓库原来没有 `engines` 与 `.nvmrc`;新增 `.nvmrc` 写 `22`(本机开发用 22.x,依赖里最严的要求是 vite 的 `^20.19.0 || >=22.12.0`)。两个 workflow 都用 `node-version-file: .nvmrc`,`check` 用 setup-node 的 npm 缓存。
- 第三方 action 按提交 SHA 固定,注释写版本号:`actions/checkout` v7.0.1、`actions/setup-node` v7.2.0(SHA 用 `gh api repos/<owner>/<repo>/git/ref/tags/<tag>` 取得,两个都是指向提交的轻量标签)。不用 `secrets`。
- 测试的平台依赖:现有 vitest 测试只用 `os.tmpdir()`,没有依赖 macOS 的部分,CI 里不跳过任何测试。

## 已知限制

- **不能强制**:仓库是私有、免费个人计划,没有分支保护与规则集,红色检查挡不住合并。强制靠流程:`AGENTS.md` 写明合并前必须看到 `pr-rules` 与 `check` 通过(`gh pr checks <n>`),调度者不得合并红色 PR。只允许 squash 的仓库设置由调度者在本 PR 合并后用 `gh api` 设置。
- **豁免标签无权限控制**:任何有写权限的人都能加 `rules-exempt`;脚本不判断是谁加的。`AGENTS.md` 写明只有用户可以加。
- **`Validated-by` 只能查有没有**:查不出是不是真由验证者写的,也查不出 `run=` 指向的运行是否存在。
- **squash 的提交信息在合并时才组成**:脚本检查的是 PR 里的各个提交,不是合并后 main 上的那个提交。GitHub 对多提交 PR 的默认 squash 信息是「* 各提交标题 + 正文」的列表,只有最后一个提交的 `Validated-by` 落在末尾 trailer 块里,其余都变成正文(用本脚本对 main 上的 #46、#49 跑一遍,会报 `validated-by-malformed`)。合并验证记录 PR 时,由调度者把 `Validated-by` 整理到提交信息末尾的 trailer 块,这一步脚本管不到。
- 本地 hook 不做(可被 `--no-verify` 绕过,AI 会话也不一定装);本地以 `npm run check:pr` 手动运行。
- 「对应账簿行的状态/限制措辞」:验证记录 PR 可以改账簿,脚本不核对改的是不是与记录对应的那几行。

## 与 #50 的关系

#50 是本规则之前已存在的混合 PR(代码与验证记录在一起)。它早于本规则,**以 rebase-and-merge 合并,不用本规则追溯**。如果它的 `pr-rules` 检查显示为红,这是预期的,不代表要拆分它;怎么合并由调度者决定。
