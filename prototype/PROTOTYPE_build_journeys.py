#!/usr/bin/env python3
# 生成 prototype/journeys.html:用户旅程图(wireflow),参照 Mado 的 states/journeys.html。
# 本页是 docs/journeys.md 的「视图」,权威是 md;两者不一致时以 md 为准并修正这里。不要手改生成的 html。
# 不显示实现进度(进度只看 docs/feature-ledger.md)。全部示例数据为虚构。
# 用法: python3 -I prototype/PROTOTYPE_build_journeys.py
import html, os, re

HERE = os.path.dirname(os.path.abspath(__file__))
MD = os.path.join(HERE, "..", "docs", "journeys.md")
OUT = os.path.join(HERE, "journeys.html")
PROTO = "PROTOTYPE-obsidian-plugin.html"

def url(tab, d=None, s=None):
    q = "tab=%s" % tab + ("&d=%s" % d if d else "") + ("&s=%s" % s if s else "") + "&embed=1"
    return "%s?%s" % (PROTO, q)

# (旅程, 步骤号) -> (状态稿说明, 地址)。没有的步骤只显示文字卡片(命令面板、重启这类没有独立界面的步骤)。
STEP_PREVIEW = {
    ("J1", 2): ("新建项目", url("dlg", "deal", "typed")),
    ("J1", 3): ("新建跟进", url("dlg", "eng", "blank")),
    ("J1", 4): ("登记材料夹", url("dlg", "folder", "blank")),
    ("J1", 5): ("项目台账(公司名册)", url("base")),
    ("J2", 1): ("写周报 · 空白", url("dlg", "report", "empty")),
    ("J2", 2): ("写周报 · 只属于项目", url("dlg", "report", "project")),
    ("J2", 3): ("写周报 · 需要选择", url("dlg", "report", "choose")),
    ("J2", 4): ("写周报 · 自动归属", url("dlg", "report", "auto")),
    ("J2", 5): ("周报页 · 阶段建议", url("wk")),
    ("J2", 6): ("写周报 · 预览", url("dlg", "report", "preview")),
    ("J2", 7): ("保存成功的通知", url("dlg", "notice", "all")),
    ("J2", 8): ("项目台账 · 档案与时间线", url("base")),
    ("J2", 9): ("项目台账", url("base")),
    ("J3", 1): ("项目台账", url("base")),
    ("J3", 2): ("项目台账 · 档案", url("base")),
    ("J4", 1): ("项目台账 · 档案", url("base")),
    ("J5", 1): ("写周报 · 联想", url("dlg", "report", "empty")),
    ("J5", 3): ("新建跟进", url("dlg", "eng", "blank")),
    ("J5", 4): ("写周报 · 自动归属", url("dlg", "report", "auto")),
    ("J9", 1): ("视图更新 · 发现旧版", url("dlg", "views", "one")),
    ("J9", 2): ("视图更新 · 查看差异", url("dlg", "views", "diff")),
    ("J9", 3): ("视图更新 · 更新前确认", url("dlg", "views", "confirm")),
    ("J9", 4): ("项目台账", url("base")),
    ("J10", 1): ("恢复后的通知", url("dlg", "notice", "all")),
    ("J10", 2): ("写周报 · 空白", url("dlg", "report", "empty")),
}
# 支线的状态稿:(旅程, 支线名里的关键词) -> (说明, 地址)
BRANCH_PREVIEW = [
    ("J1", "公司名重复", ("新建项目 · 同名提示", url("dlg", "deal", "dup"))),
    ("J1", "路径无效", ("登记材料夹 · 路径不存在", url("dlg", "folder", "bad"))),
    ("J2", "多条跟进未选", ("写周报 · 被拒", url("dlg", "report", "choose"))),
    ("J2", "没选项目", ("写周报 · 空白", url("dlg", "report", "empty"))),
    ("J2", "保存中途失败", ("写周报 · 保存中", url("dlg", "report", "saving"))),
    ("J2", "编辑已存周报", ("写周报 · 同周已存在", url("dlg", "report", "exists"))),
    ("J9", "你改过它", ("视图更新 · 你改过它", url("dlg", "views", "edited"))),
    ("J9", "保留我的版本", ("视图更新 · 发现旧版", url("dlg", "views", "one"))),
    ("J10", "恢复还没完成", ("写周报 · 保存中", url("dlg", "report", "saving"))),
]

md = open(MD, encoding="utf-8").read()
E = html.escape

def MD(s):
    """转义后再渲染 **粗体** 与 `代码`(旅程文字里只用了这两种行内语法)。"""
    s = html.escape(s)
    s = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", s)
    s = re.sub(r"\[([^\]]+)\]\((https?://[^)\s]+)\)", r'<a href="\2" target="_blank" rel="noopener">\1</a>', s)
    return re.sub(r"`(.+?)`", r"<code>\1</code>", s)

# 1) 索引表:旅程 -> (起点→结果, 版本)
index = {}
for m in re.finditer(r"^\| \*\*(J\d+) ([^*]+)\*\* \| (.+?) \| (.+?) \| (.+?) \| (.+?) \|$", md, re.M):
    index[m.group(1)] = dict(title=m.group(2).strip(), flow=m.group(3).strip(), ver=m.group(6).strip())

# 2) 每条旅程
sections = re.split(r"^## (?=J\d+ )", md, flags=re.M)[1:]
journeys = []
for sec in sections:
    head, _, body = sec.partition("\n")
    jid = re.match(r"(J\d+)", head).group(1)
    body = body.split("\n---")[0]
    body = re.split(r"^## ", body, flags=re.M)[0]
    steps = [dict(n=int(r.group(1)), do=r.group(2).strip(), see=r.group(3).strip(), ids=r.group(4).strip())
             for r in re.finditer(r"^\| (\d+) \| (.+?) \| (.+?) \| (.+?) \|$", body, re.M)]
    branches = []
    for line in body.split("\n"):
        line = line.strip()
        mb = re.match(r"^(?:- |支线[:：])\*\*(.+?)\*\*(?:[(（]第 (\d+) 步[)）])?[:：](.*)$", line)
        if not mb:
            continue
        name, at, rest = mb.group(1), mb.group(2), mb.group(3)
        back = re.search(r"↩ 第 (\d+) 步", rest)
        ids = re.search(r"〔(.+?)〕", rest)
        text = re.sub(r"↩ 第 \d+ 步。?", "", rest)
        text = re.sub(r"〔.+?〕", "", text).strip()
        branches.append(dict(name=name, at=int(at) if at else (int(back.group(1)) if back else None),
                             back=int(back.group(1)) if back else None, text=text, ids=ids.group(1) if ids else ""))
    prose = [re.sub(r"^>\s*", "", l.strip()) for l in body.split("\n") if l.strip() and not l.startswith(("|", "- ", "支线", "主路径", "#"))]
    journeys.append(dict(id=jid, head=head, steps=steps, branches=branches, prose=" ".join(prose)))

def tags(ids):
    return "".join('<span class="tag led">%s</span>' % E(i.strip()) for i in re.split(r"[、,]", ids) if i.strip())

def preview(jid, n=None, name=None):
    p = STEP_PREVIEW.get((jid, n)) if n is not None else None
    if name is not None:
        for j, kw, v in BRANCH_PREVIEW:
            if j == jid and kw in name:
                p = v
    if not p:
        return ""
    label, href = p
    return ('<a class="pv" href="%s" target="_blank" rel="noopener" title="新窗口打开状态稿"><div class="pvf"><iframe src="%s" loading="lazy" tabindex="-1" aria-hidden="true"></iframe></div>'
            '<span class="pvl">%s ↗</span></a>' % (E(href), E(href), E(label)))

def render(j):
    meta = index.get(j["id"], {})
    title = meta.get("title") or j["head"].split(" ", 1)[1]
    n = len(j["steps"])
    out = ['<section class="journey" id="%s"><div class="jh"><h2><span class="jid">%s</span>%s</h2><span class="ver">%s</span></div><div class="flow-line">%s</div>'
           % (j["id"], j["id"], E(title), E(meta.get("ver", "")), E(meta.get("flow", "")))]
    if not j["steps"]:
        out.append('<div class="prose">%s</div></section>' % MD(j["prose"]))
        return "".join(out)
    if j["prose"]:
        out.append('<div class="prose" style="margin:0 0 12px">%s</div>' % MD(j["prose"]))
    out.append('<div class="grid" style="--cols:%d">' % n)
    for s in j["steps"]:
        out.append('<div class="card step%s" style="grid-column:%d;grid-row:1"><div class="sh"><span class="num">%d</span><b>%s</b></div>%s<div class="see">%s</div><div class="ids">%s</div></div>'
                   % (" step-last" if s["n"] == n else "", s["n"], s["n"], MD(s["do"]), preview(j["id"], n=s["n"]), MD(s["see"]), tags(s["ids"])))
    loose = []
    for b in j["branches"]:
        if b["at"] is None or not (1 <= b["at"] <= n):
            loose.append(b); continue
        out.append('<div class="card branch" style="grid-column:%d"><div class="bh"><span class="bt">支线</span><b>%s</b></div>%s<div class="see">%s</div><div class="back">↩ 回到第 %s 步</div><div class="ids">%s</div></div>'
                   % (b["at"], MD(b["name"]), preview(j["id"], name=b["name"]), MD(b["text"]), b["back"] or b["at"], tags(b["ids"])))
    out.append("</div>")
    if loose:
        out.append('<div class="loose"><span class="bt">其他支线</span>%s</div>' % "".join(
            '<div class="lb"><b>%s</b> %s %s</div>' % (MD(b["name"]), MD(b["text"]), tags(b["ids"])) for b in loose))
    out.append("</section>")
    return "".join(out)

CSS = """
:root{color-scheme:light dark;--text:#1f1f23;--muted:#6b6b73;--faint:#9a9aa2;--bg:#fbfbfc;--surface:#f3f3f5;--field:#ebebee;--hover:#ededf0;--border:#e2e2e6;--accent:#202020;--on-accent:#fff;--bad:#d6564f}
@media(prefers-color-scheme:dark){:root{--text:#e8e8ea;--muted:#9a9aa3;--faint:#6f6f78;--bg:#1b1b1e;--surface:#232327;--field:#2b2b30;--hover:#2e2e34;--border:#34343a;--accent:#ededed;--on-accent:#171717}}
*{box-sizing:border-box}body{margin:0;background:var(--surface);color:var(--text);font:13px/1.5 -apple-system,"PingFang SC","Helvetica Neue",sans-serif}
a{color:inherit}header.top{position:sticky;top:0;z-index:10;display:flex;align-items:center;gap:16px;padding:12px 24px;background:color-mix(in srgb,var(--surface) 92%,transparent);border-bottom:1px solid var(--border);backdrop-filter:blur(8px)}
header.top strong{font-size:15px}header.top .meta{color:var(--muted);font-size:12px}header.top nav{margin-left:auto;display:flex;gap:6px;flex-wrap:wrap}
header.top nav a{font-size:12px;padding:3px 10px;border-radius:999px;text-decoration:none;background:var(--bg);border:1px solid var(--border);color:var(--text)}header.top nav a:hover{background:var(--hover)}
main{padding:8px 24px 80px;max-width:1900px;margin:0 auto}
.legend{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center;margin:16px 0 4px;color:var(--muted);font-size:12px}.legend i{display:inline-block;width:26px;vertical-align:middle;margin-right:6px;border-top:2px solid var(--text)}.legend i.dash{border-top:2px dashed var(--muted)}
.tag{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;font-size:11px;border:1px solid var(--border);color:var(--muted);margin:0 4px 0 0;background:var(--bg)}.tag.led{font-family:ui-monospace,Menlo,monospace}
section.journey{margin-top:26px;padding:18px 20px 22px;background:var(--bg);border:1px solid var(--border);border-radius:14px}
.jh{display:flex;align-items:center;gap:12px}.jh h2{margin:0;font-size:16px;font-weight:600}.jid{display:inline-block;min-width:34px;margin-right:10px;padding:1px 8px;border-radius:999px;background:var(--accent);color:var(--on-accent);font-size:12px;text-align:center}.ver{margin-left:auto;font-size:12px;color:var(--faint)}
.flow-line{color:var(--muted);margin:4px 0 14px}.prose{color:var(--muted);max-width:900px}
.grid{display:grid;grid-template-columns:repeat(var(--cols),320px);gap:14px 34px;overflow-x:auto;padding:4px 4px 10px;align-items:start}
.card{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:10px 12px;position:relative;min-width:0}
.card.step:not(.step-last)::after{content:"→";position:absolute;right:-26px;top:16px;color:var(--faint);font-size:16px}
.card.branch{border-style:dashed;background:transparent}
.sh,.bh{display:flex;gap:8px;align-items:flex-start;margin-bottom:8px}.sh b,.bh b{font-weight:600}.num{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:var(--accent);color:var(--on-accent);font-size:11px}
.bt{flex:0 0 auto;font-size:11px;padding:1px 7px;border-radius:999px;border:1px solid var(--border);color:var(--muted);height:20px;display:inline-flex;align-items:center}
.see{color:var(--muted);font-size:12px;margin:8px 0 6px}.back{color:var(--faint);font-size:12px;margin-bottom:6px}.ids{min-height:18px}
.pv{display:block;position:relative;border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--bg);text-decoration:none}.pvf{width:100%;height:212px;overflow:hidden}
.pvf iframe{width:960px;height:680px;border:0;transform:scale(.3125);transform-origin:0 0;pointer-events:none}
.pvl{position:absolute;left:0;right:0;bottom:0;padding:3px 8px;font-size:11px;color:var(--muted);background:color-mix(in srgb,var(--bg) 88%,transparent);border-top:1px solid var(--border)}
.loose{display:flex;flex-wrap:wrap;gap:8px 18px;margin-top:10px;color:var(--muted);font-size:12px;align-items:center}code{font:11px ui-monospace,Menlo,monospace;background:var(--field);padding:0 4px;border-radius:4px}.lb b{color:var(--text);font-weight:600}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
"""

nav = "".join('<a href="#%s">%s</a>' % (j["id"], j["id"]) for j in journeys)
page = """<!doctype html>
<!-- 由 prototype/PROTOTYPE_build_journeys.py 从 docs/journeys.md 生成。docs/journeys.md 是权威,两者不一致时以 md 为准。不要手改本文件。不显示实现进度(进度看 docs/feature-ledger.md)。 -->
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deal Flow · 用户旅程</title><style>%s</style></head><body>
<header class="top"><strong>Deal Flow · 用户旅程</strong><span class="meta">%d 条旅程 · 全部示例数据为虚构</span><nav aria-label="旅程">%s</nav></header>
<main><div class="legend"><span><i></i>主路径(成功路径;卡片标题是用户的动作,下面是用户看到的)</span><span><i class="dash"></i>支线:空态、异常或可选动作,写明回到哪一步(↩)</span><span><span class="tag led">WEEK-04</span>功能账簿行;实现进度只看账簿,本页不显示</span><span>点缩略图在新窗口打开状态稿;没有缩略图的步骤是命令面板或重启这类没有独立界面的动作</span></div>
%s</main></body></html>
""" % (CSS, len(journeys), nav, "".join(render(j) for j in journeys))
open(OUT, "w", encoding="utf-8").write(page)
print(OUT, len(journeys), "journeys,", sum(len(j["steps"]) for j in journeys), "steps,", sum(len(j["branches"]) for j in journeys), "branches")
