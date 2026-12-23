# EDA-Bench 架构说明

## 1. 数据流与调用链

```
用户 / 外部 Agent / Multi-Model Harness
  │
  ▼
eda-bench CLI (src/cli.ts)
  ├─ createSandboxCopy() ──► ~/Documents/LCEDA-Pro/projects/_eda_bench_sandbox/<runId>/
  ├─ EventLedger ──────────► <outDir>/events.jsonl (JSONL 断点审计账本)
  └─ judgeProject() (src/judge.ts)
       ├─ L1_FORMAT: lceda-pro format validate --file P1.esch2
       │     └─ 有 ERROR 则安全短路，L2–L4 标 INCONCLUSIVE，不阻塞编辑器
       ├─ LcedaCliDriver.withHeadlessSession() (src/cli-driver.ts)
       │     ├─ open --path <eprj3> --headless true
       │     ├─ 轮询 getCurrentProjectInfo() 直到工程挂载（1–3s）
       │     ├─ openDocument(P1) + waitForDocumentReady()
       │     ├─ waitForPersistReady() + waitForAllDocsConsistent()
       │     ├─ L2_CONSISTENCY_LAYOUT: checkComponentOverlaps()
       │     ├─ L3_DRC: sch_Drc.check(true, false, true)
       │     ├─ 实时导出: getNetlistFile('JLCEDA') + getBomFile('csv') + getPngFile()
       │     └─ finally: session close --destroy（失败兜底 session abort）
       ├─ L4_TOPOLOGY_BOM: parseJlcNetlist() + evaluateL4TopologyBom()
       │     ├─ 必需/禁改器件存在性
       │     ├─ 关键引脚同网连通性
       │     ├─ 电源/地防短路不变量
       │     └─ BOM 阻值/器件型号/LCSC C 编号约束
       └─ L5_EVIDENCE: 落盘 report.json + report.md + netlist.enet + bom.csv + schematic.png
```

## 2. 四态裁决语义（绝不强行归零）

- `PASS`：全部五层确定性检查通过。
- `FAIL`：明确检出待测对象产生的源码格式、重叠、DRC、网表断链/短路或 BOM 规格缺陷。
- `INCONCLUSIVE`：存在非阻断不确定性或前置短路导致的未执行层。
- `ERROR`：评测基础设施故障（未装客户端、桥接断连、会话超时），退出码为 `2`，不计入模型榜单失败率。

## 3. `.eprj3` 实例属性覆盖发现（v4.1.128 实测事实）

实测嘉立创 EDA 专业版 `v4.1.128` 发现：
1. `open --path` 返回 `sessionId` 后，`getCurrentProjectInfo()` 需等待 1–3 秒才挂载完成，因此无头探针内置有界轮询。
2. `.esch2` 中的嵌入式 `DEVICE` 模板会被客户端按 UUID 缓存，因此故障注入与属性修改需作用于 `SCH_PAGE` 中元件实例（`parentId`）下的 `ATTR` 记录，才能稳定覆盖导出网表与 BOM。
