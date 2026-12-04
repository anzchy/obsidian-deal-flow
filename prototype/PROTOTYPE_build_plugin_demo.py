#!/usr/bin/env python3
# PROTOTYPE - throwaway. 生成 PROTOTYPE-obsidian-plugin.html (Obsidian 插件形态演示, 全部示例数据)
import csv, json, os
G = "/Users/jackcheng/Documents/知识库/Semi-Database/.claude/worktrees/landscape-html/硬科技赛道图谱/data/embodied-ai.csv"
rows = list(csv.DictReader(open(G, encoding="utf-8-sig")))
cos = [{"name": r["公司"], "cat": r["大类"], "seg": r["环节"] or r["细分"], "intro": r["简介"][:70],
        "city": r["地区"], "rd": r["融资"][:18], "code": r["代码"]} for r in rows]
first = {}
for c in cos: first.setdefault(c["cat"], c["name"])
data = {"companies": cos, "firstByCat": first}
HTML = open(os.path.join(os.path.dirname(__file__), "PROTOTYPE_template.html"), encoding="utf-8").read()
out = os.path.join(os.path.dirname(__file__), "PROTOTYPE-obsidian-plugin.html")
import glob
vs = ""
for f in sorted(glob.glob(os.path.join(os.path.dirname(__file__), "variants", "*.js"))):
    code = open(f, encoding="utf-8").read()
    vs += "<script>/* variant file: %s */\ntry{\n%s\n}catch(e){console.error('variant load failed: %s',e)}\n</script>\n" % (os.path.basename(f), code, os.path.basename(f))
ps = ""
for f in sorted(glob.glob(os.path.join(os.path.dirname(__file__), "pages", "*.js"))):
    code = open(f, encoding="utf-8").read()
    ps += "<script>/* page file: %s */\ntry{\n%s\n}catch(e){console.error('page load failed: %s',e)}\n</script>\n" % (os.path.basename(f), code, os.path.basename(f))
# 弹窗样式只有一份:仓库根目录的 styles.css(真实插件加载的就是它),原型直接内嵌
styles = open(os.path.join(os.path.dirname(__file__), "..", "styles.css"), encoding="utf-8").read()
html = HTML.replace("__STYLES__", styles).replace("__PAGES__", ps).replace("__VARIANTS__", vs).replace("__DATA__", json.dumps(data, ensure_ascii=False))
open(out, "w", encoding="utf-8").write(html)
print(out, len(cos))
