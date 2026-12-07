# PR 规则的 CI 检查(验证记录单独 PR + 统一 squash)

目的:保留「实施者写代码」与「验证者写记录」分开的证据。实施者不能自己出 `Shipped` 记录;真机记录单独提交,并带 `Validated-by`(见 `docs/feature-ledger.md`「防止验收被悄悄放宽」)。

- 脚本:`scripts/ci/check-pr-rules.mjs`(Node,零依赖,不联网)。本地运行:`npm run check:pr`(默认比较 `origin/main...HEAD`)。
- 测试:`scripts/ci/check-pr-rules.test.mjs`(`node --test`),在临时目录 `git init` 夹具仓库。由 `npm run test:scripts` 运行;`npm run check` 依次跑 `test:scripts` 与 main 上已有的 `test:skills`(`.claude/skills/**` 的测试)。
- 合并后的事后检查:`scripts/ci/check-main-trailer.mjs`(测试 `check-main-trailer.test.mjs`),见下面「squash 之后的 trailer」。
- 合并辅助:`scripts/ci/squash-merge.mjs`(`npm run merge:pr -- <n>`,测试 `squash-merge.test.mjs`,假 `gh` 在 `scripts/ci/fixtures/`),见「GitHub 对 squash 正文的硬换行」。
- Workflow:`.github/workflows/pr-rules.yml`(job `pr-rules`)、`.github/workflows/check.yml`(job `check`)、`.github/workflows/main-trailer.yml`(job `main-trailer`,push 到 main 后运行)。

## 威胁模型

这套检查防的是 **AI 实施者无意中或偷懒绕过规则**(比如顺手在代码 PR 里把账簿行改成 `Shipped`、把记录和代码一起提交、忘了或写错 `Validated-by`),**不防恶意构造**。所以:

- 正常写法的漏检算缺陷,要修。
- 需要刻意藏起来的写法(HTML 注释、引用块里的表、重复的表头列、不成对的修饰),**不去解析,看到就失败**(`ledger-unparseable`)。
- 再加一道不看结构的兜底:账簿原文里整词 `Shipped`(不区分大小写)的出现次数。不是验证记录 PR、次数变多了、而表格解析又没认出任何升级 → 违规 `ledger-shipped-count`。这样解析器没认出的写法(HTML 表格等)只要新写了 `Shipped`,也会被拦。
- **兜底覆盖面**:兜底只是第二道,主防线是表格解析本身。兜底触发的条件是三者同时成立:PR 不是验证记录 PR、账簿原文整词 `Shipped`(不区分大小写)的次数比 merge-base 多、表格解析没认出任何升级。它**拦得住**的是「代码 PR(或只改账簿的 PR)里新增了解析器没认出的 Shipped 字样」;**拦不住**的有两种:(a)同时删掉另一处含 Shipped 的文字,次数持平或减少;(b)验证记录 PR 本来就不做计数。第 3 轮之前,「说明表后不空行直接跟标题和新功能表」会让新表被吞进说明表,配合 (a) 或 (b) 就能漏检。现在表体遇到第一行不含 `|` 的行就结束,表体里再出现分隔行或孤立的表格行都失败,说明表的每一行也要校验;测试覆盖的是「说明表 + 标题 + 新功能表」不空行、两张表直接粘连、表格被一行正文切开、LF/CRLF 混用这几种写法,它们的新表都会被认出或直接失败,不再依赖兜底。剩下需要兜底的,是解析器有意不认的写法(如 HTML 表格);更刻意的构造按威胁模型不追。
- 代价:**代码 PR 里新增一句含 `Shipped` 的说明文字也会被拦**,需要改写措辞,或请用户加 `rules-exempt` 并在 PR 描述写明原因。用 main 上所有改过账簿的提交试跑,代码提交没有一个被兜底误拦;只有最初建账簿的那个提交会触发(它本来就是 mixed)。

## 分类(按 `git diff --raw -z --no-abbrev <base>...<head>`,即 merge-base 到 head 的改动路径;重命名的新旧两个路径都算)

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
| R2 | validation-record | 不得含合并提交(合并提交带进来的内容查不到是谁写的);至少有一个提交;每个提交带非空的 `Validated-by:` trailer | 合并改成 `git rebase origin/main`;缺 trailer 用 `git commit --amend --trailer "Validated-by: <角色> run=<运行 ID>"` 补上 |
| R3 | validation-record | `docs/validation/**` 下的改动文件都是 `.md` | 截图等放外部或改成 Markdown 描述 |
| R4 | mixed | 出现 `src/`、`tests/`、`scripts/`、`.claude/`、`.github/` 时给更明确的信息 | 这些属于代码 PR |
| R5 | 除 validation-record 外的全部(code、ledger-only、空 PR、mixed) | 任何提交(含合并提交)都不带 `Validated-by` trailer | 那是验证者的标志;去掉,或把记录挪到验证记录 PR |
| R6 | 全部 | 账簿任一行的状态变成 `Shipped`(之前不是)→ 只能在 `validation-record` PR,且同一 PR 里至少有一份**内容是新的**记录:head 中该文件的 blob 在 merge-base 的 `docs/validation/` 里从没出现过。纯改名、复制旧记录、删除都不算 | 升级 `Shipped` 走验证记录 PR,附新的真机记录 |
| R7 | 全部 | 账簿改了但无法可靠解析 → 失败(fail-closed),见下面「账簿」 | 修好表格 |
| R10 | 除 validation-record 外 | 账簿原文整词 `Shipped` 的次数比 merge-base 多,而表格解析没认出任何升级 → `ledger-shipped-count` | 是升级就走验证记录 PR;是说明文字就改写措辞,或由用户加 `rules-exempt` |
| R8 | 全部 | 提交信息里看起来像 `Validated-by` 但不是合格 trailer 的行(`Validated by:`、`validated-by:`、写在正文里而不在末尾 trailer 块)→ 失败 | 改成末尾 trailer 块里的 `Validated-by: …` |
| R9 | 全部 | PR 带标签 `rules-exempt` → 整体通过,输出醒目的「已豁免」;原因必须写进 PR 描述 | — |
| R11 | validation-record | PR 描述(`--pr-body-file`)非空(`pr-body-empty`);把「占位标题 + 空行 + 描述」交给 `git interpret-trailers --parse --no-divider`,必须解析出非空 `Validated-by`(`pr-body-trailer-missing`);解析出的**最后一个** trailer 必须是 `Validated-by`(`pr-body-trailer-not-last`);不得有值为空或写错形态的 `Validated-by` 行(`pr-body-trailer-malformed`) | 描述最后一段写 `Validated-by: <角色> run=<运行 ID>`,之后什么都不放 |
| R12 | validation-record | 所有非合并提交的作者邮箱(不区分大小写)只有一个(`multiple-authors`);任何提交信息里都不得有 `Co-authored-by:`(`co-authored-by-in-validation`,AI 工具常默认加上);不依赖描述,本地也检查 | 由同一位作者重新提交;用 `git commit --amend` 去掉 `Co-authored-by` |
| R14 | validation-record(警告:其它分类) | 验证记录 PR:描述最后一段(trailer 块)的每个**原始物理行**按**码点**(不是字节;行首缩进、冒号后多余空格都算)超过 `MAX_TRAILER_LINE` = 72,或 git 解析后的 `Validated-by` 超过 72 → `pr-body-trailer-too-long`;`Validated-by` 带缩进续行 → `pr-body-trailer-folded`。其它分类里过长的 trailer 只**警告** | 缩短到 ≤ 72 个字符、写成一行,细节写进上面的正文。见「GitHub 对 squash 正文的硬换行」 |
| R13 | 除 validation-record 外 | PR 描述的 trailer 块里不得有 `Validated-by`(键名不区分大小写;`Validated by:`、`Validated_by:` 这类写法 git 不会解析成 trailer,在 main 上也不是真 trailer,所以不算;只在正文中提到也不算)(`pr-body-validated-by-outside-validation`);描述为空只**警告** | 从描述最后一段去掉;空描述补上为什么这样改与关键取舍 |

实现细节:
- trailer 用 `git interpret-trailers --parse --no-divider` 逐个提交解析(`--no-divider` 与 git 解析提交信息的方式一致:正文里的 `---` 不截断)。不用正则猜 trailer;R8 的「看起来像」检测用宽松正则 `^\s*validated[\s_-]*by\s*[:=]`(不区分大小写),只用来**发现**写错的形态:这类行的数量多于合格 trailer(键名大小写完全是 `Validated-by`)的数量,就判违规。
- 提交列表用 `git log -z <base>..<head>`(含合并提交,带父提交数;`-z` 分隔,提交信息里的控制字符不会截断 trailer)。合并提交:验证记录 PR 里一律违规(R2);其它 PR 里允许,但仍不得带 `Validated-by`(R5)。现在 squash 正文 = PR 描述,提交信息不再直接进入 main;R5 仍保留:`Validated-by` 是验证者的标志,不该出现在代码 PR 的任何地方,而且合并者若在合并框里换回「各提交拼接」的正文,它就会混进代码提交。
- base 与 head 先解析成提交号再用;git 命令统一从仓库根目录运行,并用 `-c` 钉死会改变输出的配置(`diff.renames`、`diff.relative`、`core.quotepath`、`trailer.separators`、`core.commentChar` 等),不受本机用户配置影响。
- 账簿:只有 `docs/feature-ledger.md` 在改动里才解析;对 **merge-base 与 head** 各解析一次。「该提交里没有这个文件」(用 `git ls-tree` 判断)才当作空账簿;其它 git 错误一律失败。先整体检查奇怪结构:出现 `<!--`(HTML 注释)、以 `>` 开头且含 `|` 的行(引用块里的表)、到文件末尾仍未闭合的代码围栏 → 失败。表格识别:表头是含 `|` 的行、下一行是分隔行(每格 `:?-+:?`,至少一个短横线,格数与表头相同),行首行尾的 `|` 可有可无;**表体遇到第一行不含 `|` 的行就结束**(空行、标题、正文都算),这一行交回外层重新判断;表体里再出现分隔行(两张表粘在一起)→ 失败;以 `|` 开头却不属于任何表格的行(被正文或标题从表格切开)→ 失败。代码围栏里的内容不算;围栏只在「同一字符、长度不小于开启长度、后面没有其它文字」的行关闭(`~~~text` 关不掉 `~~~~md` 开的块)。**每张表的每一行格数都必须等于表头**。
  - 表头有 `ID` 与 `状态`:功能表,列位置以表头为准。每行格数必须等于表头;ID 不得重复;**状态格只允许成对的修饰包住整个词**(`` `x` ``、`**x**`、`__x__`、`*x*`、`_x_`、`~~x~~`,可嵌套),去掉后必须正好是 `Shipped`/`Partial`/`Stub`/`Absent`/`Unknown` 之一(大小写不敏感,账簿「状态」一节定义的封闭枚举);`**Shipped**`、`shipped` 按 Shipped 算,`✅ Shipped`、`Shipped（仅表格视图）`、`Ship*ped`、`*Shipped` 直接失败。表头里 `ID` 或 `状态` 出现不止一次也失败。
  - 表头有 `ID` 无 `状态`(真实账簿的「不做」表 `ID | 能力 | 决定 | 来源`):只记下 ID(`—` 除外),任何一格是状态值就失败。
  - 表头无 `ID`:状态定义表(表头正好是 `状态 | 含义`)的每一行第一格必须是不重复的状态值,否则失败;其它表有 `状态` 列、或有任何一格是状态值,就失败(防止把 `ID` 表头改成 `Id`/`编号` 让整张表被跳过)。
  - **merge-base 账簿里的任何 ID 在 head 账簿里不见了 → 失败**(ID 不删除;不做的移到「不做」表并保留 ID)。整个账簿文件被删除也失败。
  - 一张功能表都没有、有未闭合的代码块 → 失败。有一条测试直接解析仓库里的真实账簿,防止账簿格式变化后 CI 全红。
- 输出:人类可读列表;环境变量 `GITHUB_ACTIONS=true` 时同时输出 `::error file=…::` / `::warning::` 注解;有 `GITHUB_STEP_SUMMARY` 时把结果写进 job 摘要。PR 改了 `scripts/ci/**` 或 `.github/workflows/**` 时,输出并在摘要里标出「本 PR 修改了规则本身,需要人工审阅」(不判失败)。退出码 0 通过、1 有违规、2 用法错误或检查出错(参数不对、ref 不存在、git 出错)。
- 标签:CI 用 `--labels-json`(`toJson(github.event.pull_request.labels.*.name)`),名为 `foo,rules-exempt` 的标签不会被拆开;本地可用 `--labels a,b`。

## Workflow

- `pr-rules.yml`:`pull_request`(opened、synchronize、reopened、edited、labeled、unlabeled);`permissions: contents: read`;不用 `pull_request_target`;checkout PR 头提交(`ref: github.event.pull_request.head.sha`,`fetch-depth: 0`),不用 GitHub 合成的合并提交;**规则脚本取自 base 分支**(只有 `git ls-tree` 确认 base 上确实没有这个文件才退回 head 的脚本,读 base 出任何其它错误都直接失败;有一条测试真的执行这一步的 shell,覆盖 base 有脚本、没有脚本、base 读不到三种情形):`git show origin/<base_ref>:scripts/ci/check-pr-rules.mjs` 写到 `$RUNNER_TEMP` 再运行(脚本零依赖),PR 改脚本不能给自己放行;base 上还没有脚本时(本规则自己的引导 PR)用 head 的脚本,并输出 `::warning` 与摘要警告。`--base origin/<base_ref> --head HEAD`;标签与 base_ref 都经环境变量传入 `run:`,不直接插值。Node 版本在 workflow 里写死 `22`,不读 PR 里的 `.nvmrc`。
- `check.yml`:`pull_request` 与对 `main` 的 `push`;`npm ci` → `npm run check` → `node scripts/sync-agents.mjs --check`。并发组:PR 按 PR 编号分组并取消过时的运行;push 每次运行自成一组(`github.run_id`),不会排队被替换,每次都跑完。
- Node 版本:仓库原来没有 `engines` 与 `.nvmrc`;新增 `.nvmrc` 写 `22`(本机开发用 22.x,依赖里最严的要求是 vite 的 `^20.19.0 || >=22.12.0`)。`check` 用 `node-version-file: .nvmrc` 与 setup-node 的 npm 缓存;`pr-rules` 写死 `22`(见上)。
- 第三方 action 按提交 SHA 固定,注释写版本号:`actions/checkout` v7.0.1、`actions/setup-node` v7.2.0(SHA 用 `gh api repos/<owner>/<repo>/git/ref/tags/<tag>` 取得,两个都是指向提交的轻量标签)。不用 `secrets`。
- 测试的平台依赖:vitest 测试只用 `os.tmpdir()`,不跳过任何一条。`test:skills` 里 `delegator-listener` 有一条断言依赖 macOS 的 pid 上限(`ps -p 999999` 在 macOS 报「process id too large」,Linux 上 999999 在范围内),只在 macOS 上断言,其它平台用 `t.diagnostic` 明确说明跳过;同一测试的其余断言照常运行。

## 已知限制

- **不能强制**:仓库是私有、免费个人计划,没有分支保护与规则集,红色检查挡不住合并。强制靠流程:`AGENTS.md` 写明合并前必须看到 `pr-rules` 与 `check` 通过(`gh pr checks <n>`),调度者不得合并红色 PR。仓库设置(只允许 squash、squash 信息 = PR 标题 + PR 描述、合并后删分支)调度者已设好。
- **workflow 文件本身可以被 PR 改**:`pull_request` 触发时运行的是 PR 里的 workflow 文件,PR 可以改 `pr-rules.yml` 让它跳过检查、换回 head 的脚本或直接 `exit 0`,检查照样是绿色。规则脚本取自 base 只挡住了「改脚本」这一条;改 workflow 只能靠「本 PR 修改了规则本身,需要人工审阅」提示加人工审阅(提示本身也是 workflow 和脚本输出的,被改掉后同样不会出现,所以审阅者看 PR 文件列表里有没有 `.github/workflows/**`)。不改用 `pull_request_target`(它会在有写权限的上下文里跑 PR 代码)。
- **账簿解析只认 Markdown 管道表**:HTML 表格等其它写法不解析(HTML 注释、引用块里的表直接失败);「ID 消失即失败」挡住了把行挪出管道表的做法;新加的、只用 HTML 写的 `Shipped` 行由原文计数兜底拦下。
- **新记录只按内容判新旧**:只认普通文件(mode `100644`/`100755`,软链接和子模块不算);但在旧记录末尾加一个空格也算「内容是新的」,脚本查不出记录内容是否真的对应这次升级。
- **换行符**:账簿 LF 与 CRLF 混用、或整份 CRLF,已处理(按 `\r?\n` 拆行,有测试);不保证其它不常见的行结束符(单独的 `\r`、Unicode 行分隔符等)。
- **刻意构造的写法不追**:按上面的威胁模型,奇怪结构看到就失败,兜底再按 `Shipped` 字样计数;如果有人刻意避开这个词(比如用 HTML 实体拼出它)又避开表格解析,检查查不到。这类写法收进已知限制,不再逐一解析。
- **豁免标签无权限控制**:任何有写权限的人都能加 `rules-exempt`;脚本不判断是谁加的。`AGENTS.md` 写明只有用户可以加。
- **`Validated-by` 只能查有没有**:查不出是不是真由验证者写的,也查不出 `run=` 指向的运行是否存在。
- **squash 的提交信息在合并时才组成**:见下面「squash 之后的 trailer」。仓库现在把 squash 信息设为「PR 标题 + PR 描述」,`pr-rules` 检查 PR 描述;合并者仍可在合并框里改正文,所以另有 `main-trailer` 事后检查。
- 本地 hook 不做(可被 `--no-verify` 绕过,AI 会话也不一定装);本地以 `npm run check:pr` 手动运行。
- 「对应账簿行的状态/限制措辞」:验证记录 PR 可以改账簿,脚本不核对改的是不是与记录对应的那几行。

## 与 #50 的关系

#50 是本规则之前已存在的混合 PR(代码与验证记录在一起)。它早于本规则,**以 rebase-and-merge 合并,不用本规则追溯**。如果它的 `pr-rules` 检查显示为红,这是预期的,不代表要拆分它;怎么合并由调度者决定。

## squash 之后的 trailer

### 事实

- git 的 trailer 只认提交信息**最后一个段落**里的 `Key: value` 行(`git interpret-trailers --parse`)。
- GitHub squash 的旧默认正文是「各提交信息拼接」:每个原提交的 `Validated-by` 落在中间段落,不再是 trailer。用本仓库已 squash 的提交实测(`node scripts/ci/check-main-trailer.mjs --commit …`):

| 提交 | PR | 正文里 `Validated-by` 文字行 | 真 trailer | main-trailer 判定 |
|---|---|---|---|---|
| `7e809dc` | #45 | 3 | 0 | 失败 |
| `69540a6` | #46 | 1 | 0 | 失败 |
| `20c1c72` | #48 | 1 | 1 | 通过 |
| `911760e` | #49 | 3 | 1 | 通过 |
| `4a8f4e5` | 单提交验证记录 | 1 | 1 | 通过 |
| `552bc17` | 单提交验证记录 | 1 | 1 | 通过 |

  `7e809dc`、`69540a6` 是历史遗留,**不追溯**:`main-trailer` 只看每次 push 范围内的新提交,不会因为它们在 main 上报红。
- 仓库设置(调度者已设好):只允许 squash;squash 信息 = **PR 标题 + PR 描述**;合并后自动删分支。所以 **main 上的提交正文就是 PR 描述**。验证记录 PR 的描述最后一段必须是 `Validated-by:` trailer 块,它才会在 main 上成为真 trailer;代码 PR 的描述要写清为什么这样改与关键取舍。

### pr-rules 检查 PR 描述(R11–R13)

- CI 把 `github.event.pull_request.body` 经环境变量 `PR_BODY` 用 `printf '%s'` 写进 `$RUNNER_TEMP/pr-rules/pr-body.md`,再以 `--pr-body-file` 传给脚本;描述不进命令行(测试用含 `$(…)`、反引号、引号的描述验证不会被执行)。本地不传则跳过描述检查并提示(作者检查 R12 照做)。
- 判定一律用 git 自己的解析结果(`--parse --no-divider`),输入是「占位标题 + 空行 + 描述」,与 squash 后的提交信息一致:
  - trailer 之后的任何内容(空行后的说明、`---`、勾选框、落款、单独成段的 `Co-authored-by:`)都会让最后一段不再是含 `Validated-by` 的 trailer 块 → `pr-body-trailer-missing`,提示把后面的内容删掉或挪到前面。
  - 同一 trailer 块里 `Validated-by` 之后还有别的 trailer(典型是 `Co-authored-by:`)→ `pr-body-trailer-not-last`。git 仍会把它们都当 trailer,但 GitHub 追加 `Co-authored-by` 时的行为未实测,要求 `Validated-by` 放最后更稳。
  - **描述末尾的纯空白行不算违规**:git 提交时同样会去掉,`--parse` 也忽略它们;GitHub 网页与 `gh pr create --body-file` 常带结尾换行,判它违规只会制造噪音。CRLF 同理(git 把只有 `\r` 的行当空行,有测试)。
- **作者单一、提交里不带 `Co-authored-by`**(R12):多作者 PR 或提交信息里有 `Co-authored-by:` 时,GitHub squash **可能**在正文末尾追加 `Co-authored-by:`,把 `Validated-by` 挤出最后一段(未实测,见下面「没验证的」)。作者按 `%ae`(邮箱,不区分大小写)比较。
- 描述只剩 PR 模板的 HTML 注释(`<!-- … -->`)时按空描述处理。用全角冒号写的 `Validated-by：…` 不是 trailer:最后一段没有合格 trailer 时算 `pr-body-trailer-missing`;最后一段合格时只**警告**这一行会作为正文留在 main 上。
- 代码 PR 描述为空只警告:「squash 后 main 上的提交正文就是 PR 描述:请写清为什么这样改与审计中发现的关键取舍」。

### 向后兼容(引导)

规则脚本取自 base。本改动合并前,base 上的脚本不认 `--pr-body-file`:旧脚本遇到未知参数退出 2,直接传会让**所有** PR 变红。所以 workflow 先探测:

- `help_text=$(node "$script" --help 2>&1) || true`:旧脚本 `--help` 退出 2 并把用法写到 stderr,新脚本 `--help` 退出 0 写 stdout;两者都收进变量,`|| true` 让 `bash -e -o pipefail`(GitHub 默认 shell)不中断。不用 `| grep` 管道:`pipefail` 下管道的结果还取决于脚本的退出码与 `grep -q` 提前退出引起的 SIGPIPE,判断不可靠(变异验证里把探测改成管道写法,测试失败)。
- 输出里有 `--pr-body-file` 才写描述文件并传参;否则输出 `::warning` 与摘要警告「本次未检查 PR 描述」,照旧检查其它规则。
- 测试真的执行这一步的 shell(`bash -e -o pipefail`):模拟的旧脚本、仓库历史里真实的旧脚本(`d02865f`,浅克隆时跳过并说明)、新脚本三种情形。本 PR 自己的 `pr-rules` 运行就是引导情形:用 base(旧)脚本,描述检查被跳过并警告。

### main-trailer(合并后的事后检查)

- 触发:`push` 到 `main`;`contents: read`;checkout `fetch-depth: 0`、`persist-credentials: false`;action 按提交 SHA 固定(与 pr-rules 相同);不用 secrets;`github.event.before` 与 `github.sha` 经环境变量传入,提交信息由脚本用 git 读取,不进命令行。
- 范围:`before..after` 的每个提交(`rev-list --reverse`)。`before` 全零、为空或本地不存在(首次 push、强推后旧提交不在)→ 只看 `after` 一个提交并说明。
- 判定每个提交(与第一个父提交比,根提交按全部文件):改了 `docs/validation/**`(改名拆成删除 + 新增,新旧路径都算),或账簿某行升为 `Shipped`(复用 `promotionsBetween`;账簿无法解析时按「需要 trailer」处理)→ 完整提交信息用 `git interpret-trailers --parse --no-divider` 必须解析出非空 `Validated-by`,否则失败;都不沾 → 跳过。
- 失败时:main 上这次 push 标红,输出 `::error` 与摘要。补救**不改历史**(不 force-push、不 revert 重提):在随后的验证记录 PR 描述里或对应 issue 评论里写明「提交 <sha> 缺 `Validated-by`,真实验证来源是 …」。
- 本改动是代码 PR,合并时 `main-trailer` 对它自己运行一次,判定为跳过。

### 已知限制与没验证的

- **风险场景:绕过 `npm run merge:pr`**。网页「Squash and merge」的合并框可以改正文,直接调用 `gh pr merge` 也可以传别的正文或不传正文;免费私有仓库强制不了。流程只有一条(`AGENTS.md`):调度者取得用户同意后先 `npm run merge:pr -- <n> --dry-run`,再 `npm run merge:pr -- <n>`;绕过它的合并由 R14(合并前,`pr-rules`)与 `main-trailer`(合并后)兜底,本文不给手工合并的操作指引。
- **事后检查只能报红,挡不住**:提交已经在 main 上。
- **`Co-authored-by:` 的实际行为仍未实测**:GitHub 对多作者 squash 追加 `Co-authored-by` 时是否单独成段、在「PR 标题 + PR 描述」设置下是否还追加,都没在本仓库实测;R12 按最坏情况要求作者单一。
- 「PR 标题 + PR 描述」设置下 GitHub 是否改动描述里的换行(CRLF)、首尾空白,未实测;检查按 git 的解析语义容忍这些差异。
- 描述检查依赖 base 上的脚本支持 `--pr-body-file`;描述检查由 #58(`338a13f`)引入,#58 合并之前开的 PR,在下次触发(`edited`、`synchronize` 等)之前看到的仍是旧结果。这一点在 PR 与 main **无冲突**时成立:有冲突、GitHub 生成不了合并引用时,`pull_request` workflow 根本不会运行(GitHub 行为),要先解决冲突。
- **合并者 / PR 作者与提交作者邮箱不同时**,GitHub squash 也可能追加 `Co-authored-by:`;R12 只看提交,管不到这种情况。万一因此把 `Validated-by` 挤出最后一段,合并后的 `main-trailer` 会报红,不是假绿。
- `gh pr merge --squash` 未显式传正文时遵循「PR 标题 + PR 描述」设置:合并 #58 时实测是,但这次观察到正文被硬换行到 ≤ 72 个字符;`npm run merge:pr` 显式传 `--body-file` 的五次合并里长行原样保留,见「GitHub 对 squash 正文的硬换行」。**合并一律走 `npm run merge:pr`**。
- `main-trailer` 已在真实 push 上运行:从 #58(`338a13f`)合并起,`338a13f`、`4944eb2`、`1febc7e`、`146c91b`、`49f5fec`、`800ba84` 六次 push 的运行结论都是 success(`gh run list --workflow main-trailer.yml`;只看了结论,没逐条核对日志里是「通过」还是「跳过」)。

## GitHub 对 squash 正文的硬换行

### 观测(2026-12-07 合并 #58 时实测,详情见 issue #56 评论)

只写看到的事实:

- `gh pr merge 58 --squash`(不传 `--body`;仓库设置 squash 标题 `PR_TITLE`、正文 `PR_BODY`)生成的 `338a13f`:标题 = PR 标题 + ` (#58)`;正文来自 PR 描述,其中部分空格被替换成换行(把这些换行还原成空格后与描述一致)。
- `338a13f` 正文**最长的行是 72 个码点**(有 2 行正好 72),PR 描述里 282 字符的长行变成了多行,断点在空格处;**标题 84 个码点,没有被折**。
- 本地模拟:`Validated-by: Codex run t09-e1; Claude disk check`(49 字符)按 72 换行前后都能被 `git interpret-trailers --parse` 解析;一条 112 字符的 `Validated-by` 换行后,第二行没有缩进,解析不出任何 trailer。
- 旧的 squash 默认正文(「各提交信息拼接」)合并的 `20c1c72`(#48)里,160 字符的 `Validated-by` 行原样留在 main 上、仍是真 trailer(见下面回溯表)。

### 显式 `--body-file` 避免硬换行(已验证,2026-12-07)

比较口径:PR 描述与 main 上的正文都先统一换行符(CRLF → LF)、去掉末尾空白,再逐行比较;「原样」只指**超过 72 个字符的长行原样保留**。

- 用 `npm run merge:pr`(`gh pr merge --squash --subject … --body-file …`)合并的五个 PR,PR 描述里超过 72 个字符的行在 `main` 上**都原样保留**:#59(`4944eb2`)20 行、#60(`1febc7e`)12 行、#61(`146c91b`)6 行、#62(`49f5fec`)5 行、#57(`800ba84`)38 行。对照:#58(`338a13f`,不传 `--body`、走仓库设置 `PR_BODY`)描述里 9 行超过 72,`main` 上 0 行,被硬换行到 ≤ 72。只比较了这两条路径;网页按钮、手工 `gh pr merge` 显式传正文都没有实测。
- 验证记录 PR 经脚本合并后 `Validated-by` 仍是真 trailer:#62(`49f5fec`)用 `git interpret-trailers --parse` 解析出 `Validated-by: Codex acc-mxbh3acb-vksb, t09-e1, cua-t09-lock-2; Claude 读盘`。

### 推断(未验证)

- 只有一次观察(#58:`gh pr merge --squash` 且未显式传正文):squash 正文被硬换行到 ≤ 72 个码点;标题不折。其它路径是否也换行、换行发生在 `gh` 还是 GitHub 服务端:**仍未单独验证**;对策(显式 `--body-file`)不依赖这个答案。
- 72 是观察到的行为,**可能变化**;仓库只把它当 CI 规则(常量 `MAX_TRAILER_LINE`,在 `check-pr-rules.mjs`),不假设永久成立。代码 PR 描述里的普通段落被换行无害(内容不变),只有 trailer 行受害;trailer 块里任何一行被折,整块都可能不再被 git 认作 trailer。

### 规则(R14,`pr-rules`)

**定位**:合并一律走 `npm run merge:pr`,它显式传 `--body-file`,五次实测长行原样保留(见上)。#58 观察到未显式传正文时会被硬换行,所以 R14 保留长度限制,作为绕过 `merge:pr` 时的兜底。两道检查各自的范围(按实现):

- **R14(合并前)**:在 `pr-rules` 里检查 PR 描述;验证记录 PR 违规时,不管之后怎么合并,PR 上的 `pr-rules` 都会变红(其它分类只警告);`merge:pr` 在合并前还会用同一个 `check-pr-rules.mjs` 再校验一遍,不过就拒绝合并。网页按钮或直接调用 `gh` 不会被它挡住(没有分支保护),只能靠「合并前必须看到 `pr-rules` 通过」的流程要求。
- **`main-trailer`(合并后)**:只对改了 `docs/validation/**` 或把账簿条目升为 `Shipped` 的提交,核对提交信息能解析出非空 `Validated-by`;**不重查** 72 个码点、是否一行、trailer 顺序。只能报红,挡不住。

- 验证记录 PR,描述最后一段(trailer 块)的**每一个原始物理行**(统一 CRLF、去掉行尾空白,行首缩进与冒号后的多余空格都算)超过 72 个码点 → 违规 `pr-body-trailer-too-long`,不只是 `Validated-by`(块里任何一行被折都会让整块失效);另外 git 解析后的 `Validated-by`「键: 值」超过 72 也算。提示缩短到一行 ≤ 72 个字符、细节写到上面的正文段落,例如 `Validated-by: Codex runs t09-e1,lock-2; Claude 读盘`。
- 验证记录 PR 里 `Validated-by` 后面跟着缩进的续行(git 会把它当作同一个 trailer 的折行)→ 违规 `pr-body-trailer-folded`,提示写成一行。
- 代码 PR 等其它分类:描述里过长的 trailer(git 解析结果)只**警告**(`过长的 trailer`),不判失败;代码 PR 带 `Validated-by` 仍由 R13 判违规。
- 按码点计:CJK 与 emoji(代理对)都按 1 计(有测试)。
- **向后兼容**:这条规则只改校验逻辑,**不加任何命令行参数**(有测试钉死 `--help` 里的参数列表),所以 workflow 不需要新的 `--help` 探测。规则脚本取自 base:R14 由 #59(`4944eb2`)落地,#59 自己的 `pr-rules` 运行用的是 main 上的旧脚本,R14 在 #59 合并之后的 PR 上才生效。

### 合并辅助脚本 `scripts/ci/squash-merge.mjs`

`npm run merge:pr -- <n> [--dry-run]`。Node,零依赖;不改仓库设置。**联网**:除 `gh`(它自己访问 GitHub)与对 `origin` 的 `git fetch` 外不联网;正式合并时 `git fetch origin` 两次(合并前取 `main` 与 `refs/pull/<n>/head`,合并后再取 `main`),`--dry-run` 不 fetch。**不带 `--dry-run` 运行就会合并**:合并的决定由用户做,调度者经用户同意后才运行;脚本**没有**自动合并模式(不用 `--auto`、`--admin`)。

1. `gh pr view <n> --json number,title,body,state,mergeable,isDraft,statusCheckRollup,headRefOid,baseRefName,labels`(`gh` 在仓库根目录运行)。
2. 前置检查(任一不满足就拒绝、说明、退出 1):`state` 是 `OPEN`;不是草稿;**base 是 `main`**;`mergeable` 是 `MERGEABLE`(`UNKNOWN` 提示稍后重试);`pr-rules` 与 `check` 两个检查:
   - 同名检查只要有**任何未完成**的运行(CheckRun `status` 不是 `COMPLETED`,如 `QUEUED`/`IN_PROGRESS`;StatusContext `state` 是 `PENDING`/`EXPECTED`)就拒绝——编辑 PR 描述会重新触发 `pr-rules`,「旧的成功 + 新的排队」不能当成通过;
   - 多次运行而有的没有时间戳、判定不了谁最新 → 拒绝(宁可误拒);
   - 时间取 `completedAt`/`startedAt`/`createdAt` 中有值的(StatusContext 只有 `createdAt`);最新一次(同一时间的几次都算)必须成功(CheckRun `conclusion` 为 `SUCCESS`,StatusContext `state` 为 `SUCCESS`)。旧的失败被新的成功取代。
3. 正式合并:`git fetch origin` `main` 与 `refs/pull/<n>/head`,取到的 PR 头必须等于 `headRefOid`(否则拒绝:刚有新推送)。`--dry-run`:不 fetch,只用本地已有的 `origin/main`(可能落后)与 PR 头提交;本地没有就拒绝,并给出 `git fetch origin main refs/pull/<n>/head` 让人自己取。
4. 把 PR 描述**原样**写进临时文件(测试逐字节核对),用同一个 `check-pr-rules.mjs` 以 `--base origin/main --head <headRefOid> --labels-json … --pr-body-file <文件>` 校验(与 CI 相同的规则);不过就拒绝。
5. `--dry-run` 到此为止,打印将要执行的 `gh pr merge` 命令。
6. **合并前复查**:再 `gh pr view` 一次,重新做第 2 步的判定,并确认 `headRefOid` 没变;预检之后检查被重跑或有新推送 → 拒绝。
7. `gh pr merge <n> --squash --subject "<PR 标题> (#<n>)" --body-file <文件> --match-head-commit <headRefOid>`。参数名以 `gh pr merge --help`(gh 2.106.1)为准:`-t/--subject`、`-F/--body-file`、`--match-head-commit`(PR 头变了就拒绝合并,防止合并到没检查过的提交)。
8. `gh pr view <n> --json state,mergeCommit` 取合并提交,`git fetch origin main` 后先确认它**在 `origin/main` 上可达**(否则退出 3),再读出完整信息,核对并输出合并报告:
   - 标题与正文**分开比较**(先统一 CRLF)。标题必须等于 `<PR 标题> (#<n>)`。
   - 正文与 PR 描述比较(去掉末尾空白):**一致** / **仅换行不同**(只有若干个空格变成了换行,其余逐码点相同;空格数量、缩进的变化、换行变成空格都**不算**)/ **内容不同**;不一致时输出第一处差异的行号与两边原文。72 字符的启发式只看正文(标题不折):仅换行不同、实际每行 ≤ 72、描述里有 > 72 的行时注明「符合 GitHub 按 72 个字符硬换行」。
   - 描述里有长于 72 的行时,直接写出「这次 `--body-file` 避免了 / 没有避免硬换行」——用来回填下面「没验证的」。
   - `git interpret-trailers --parse` 的结果:描述与 main 上解析出的 `Validated-by` **数量、顺序、值**必须相同。验证记录 PR 在 main 上解析不出非空 `Validated-by` 时醒目警告并给补救:**不改历史**(不 force-push、不 revert 重提),在 issue #56 与 PR 评论里记录「提交 <sha> 的 `Validated-by` 不是真 trailer,真实验证来源是 …」;`main-trailer` 会在这次 push 上报红,属预期。
9. 退出码:0 已合并且核对无误(或 dry-run 通过);1 拒绝(没有合并);2 用法错误或 gh/git 出错;3 已合并但核对发现问题(标题或内容不同、`Validated-by` 不一致或缺失、合并提交不在 main 上)。仅换行差异不算问题。
- **真实运行**(2026-12-07):用它合并了 #59、#60、#61、#62、#57。证据的范围分开写:
  - (a)预检所需字段在真实返回里存在并被正确解析:五次实跑里,当时返回的 `statusCheckRollup` 等数据足以完成预检。
  - (b)带 `--match-head-commit` 的成功路径可用(五次合并都带它)。
  - (c)头提交不匹配时 GitHub 是否真的拒绝合并:**没有证据**(没出现过这种情况)。
  - (d)两次拒绝都符合设计:#62 因 `mergeable = UNKNOWN`,#57 因仍是草稿。`UNKNOWN` 出现在上一个 PR 刚合并之后,「GitHub 在重算」是**推断**,具体触发原因没核实。
- 测试(`squash-merge.test.mjs`):假的 `gh`(`scripts/ci/fixtures/fake-gh.mjs`,经 `PATH` 注入)+ 临时裸仓库当 origin;假 `gh` 合并时真的在裸仓库里造 squash 提交,正文可原样、按 72 字符换行、改一个字、在末尾追加一段、颠倒 `Validated-by` 顺序,或把提交放在 main 以外;还能在第 k 次 `pr view` 时改 PR 状态(模拟两次查看之间检查被重跑、有新推送)。覆盖:草稿 / 已关闭 / 冲突 / `UNKNOWN` / base 不是 main / 检查失败 / 检查未完成 / 旧成功 + 新排队 / 缺时间戳 / StatusContext / 缺检查时拒绝且不调用合并、origin 不变;合并前复查发现检查重跑或头提交变化时拒绝;取到的 PR 头与 `headRefOid` 不一致时拒绝;描述校验失败时拒绝;`--dry-run` 不调用合并、不 fetch,本地缺提交时给出 fetch 命令;合并参数(`--subject`、`--body-file` 逐字节原样、`--match-head-commit`,不用 `--auto`/`--admin`);合并后一致 / 仅换行 / 内容不同(含空格数量变化)三种判定(读 origin 上的提交,不只看返回值);长标题;`Validated-by` 数量顺序值;合并提交不在 main 上(本地有或没有这个提交两种);验证记录 PR 合并后 trailer 解析成功 / 失败。每条判定都做过变异验证(改坏 → 测试失败 → 还原)。

### 回溯检查(只读,不改历史)

`git log origin/main -i --grep=validated-by`(截至 `338a13f`),只列「以 `Validated-by:` 开头」的行(正文里提到这个词的不算),行长按字符:

| 提交 | PR | `Validated-by` 行长(字符) | > 72 | `--parse` 解析出 | main-trailer 判定 |
|---|---|---|---|---|---|
| `338a13f` | #58 | 无(只在正文提到) | — | 0 | 跳过(代码 PR) |
| `d02865f` | #55 | 无(只在正文提到) | — | 0 | 跳过(代码 PR) |
| `4a8f4e5` | 单提交验证记录 | 92 | 是 | 1 | 通过 |
| `552bc17` | 单提交验证记录 | 70 | 否 | 1 | 通过 |
| `f2736d9` | 单提交验证记录 | 122 | 是 | 1 | 通过 |
| `7fed4ce` | 单提交验证记录 | 112 | 是 | 1 | 通过 |
| `911760e` | #49 | 124、75、34 | 2 行是 | 1 | 通过 |
| `20c1c72` | #48 | 160 | 是 | 1 | 通过 |
| `69540a6` | #46 | 114 | 是 | 0 | 失败 |
| `7e809dc` | #45 | 234、63、95 | 2 行是 | 0 | 失败 |
| `23e2258` | #44 | 71、71 | 否 | 1 | 通过 |
| `4c44877` | #43 | 71 | 否 | 0 | 失败 |
| `f8147fa` | #38 | 49 | 否 | 0 | 失败 |
| `a9b73d0` | #35 | 89、85 | 是 | 0 | 失败 |
| `6a0f3f7` | #32 | 78 | 是 | 0 | 失败 |
| `8fcda17` | #29 | 59 | 否 | 0 | 失败 |
| `9465b8b` | #28 | 59 | 否 | 0 | 失败 |
| `6f796f7` | #26 | 59 | 否 | 0 | 失败 |

- 除 `338a13f`(#58,第一个用「PR 标题 + PR 描述」设置合并的提交,正文里没有 `Validated-by` 行)外,这些提交都合并于该设置之前,没有被换行;现在能解析出 trailer 的 7 个里,有 4 个的那条 trailer 行 > 72(`4a8f4e5` 92、`f2736d9` 122、`7fed4ce` 112、`20c1c72` 160;`911760e` 解析出的是 34 字符那一行)——**同样的写法放到今天的描述里,squash 后很可能不再是真 trailer**。历史里真实写过的 `Validated-by` 行多数 > 72,R14 就是为此。
- 失败的 9 个(#26–#46)是旧的「各提交信息拼接」正文让 `Validated-by` 落在中间段落,与长度无关(其中 #29/#28/#26/#38/#43 的行都 ≤ 72 仍然失败)。都是历史遗留,不追溯。

### 没验证的

已验证的部分见上面「显式 `--body-file` 避免硬换行」与「真实运行」。仍未验证:
- 换行发生在 `gh` 还是 GitHub 服务端:没有单独验证;对策不依赖这个答案。
- 头提交不匹配时 `--match-head-commit` 是否真的让 GitHub 拒绝合并;#62 的 `UNKNOWN` 的具体触发原因。
- 多作者 squash 时 `Co-authored-by` 的行为(见上面「已知限制与没验证的」)。
- 网页「Squash and merge」按钮、手工 `gh pr merge` 显式传正文是否也会硬换行:未实测。
- 72 的确切计法(码点、字素簇还是显示宽度;CJK 是否按 1 计)只从一次合并观察;规则按码点计。
- GitHub 是否会对 squash 正文做「空格变换行」之外的改动:未知。脚本的口径(`squash-merge.mjs` 的 `normalize`/`compareBody`):先统一换行符,再删掉**整段正文末尾**的空白,所以正文最后一行的尾随空格和末尾空行被忽略;**正文内部**的空白改动(空格数量、缩进、换行变空格、内部行尾空格)判「内容不同」(退出 3,宁可误报),报告里有第一处差异可人工判断。
