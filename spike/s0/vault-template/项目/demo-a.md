---
deal_id: demo-a
name: 示例项目甲
tags: [deal]
default_folder: ../materials/示例项目甲
---
# 示例项目甲

## 内嵌时间线:三种过滤写法(验证 C2,哪一个能只显示本项目的事件)

### 写法 A:`deal_id == this.deal_id`
![[事件-时间线A.base]]

### 写法 B:`note.deal_id == this.note.deal_id`
![[事件-时间线B.base]]

### 写法 C(退路):`deal_id == this.file.name`(项目笔记文件名 = deal_id)
![[事件-时间线C.base]]
