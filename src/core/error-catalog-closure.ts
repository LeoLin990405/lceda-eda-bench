/**
 * v1.3 physical closure, anti-tamper, mechanical 3D, post-layout SI/PI, and return-path
 * diagnostic templates (INV-SDD-1 pure, compatible with DIAGNOSTIC_CODE_CATALOG).
 */
import type { DiagnosticRuleTemplate } from './error-catalog.js';

export const CLOSURE_DIAGNOSTIC_CATALOG: Record<string, DiagnosticRuleTemplate> = {
  GEOM_OUTLINE_TAMPERED: {
    zhTitle: 'PCB 板框轮廓被篡改',
    zhExplain: '板框尺寸或外形相对基线发生未经授权的改动（如扩板规避布线冲突），将导致无法装入既定外壳。',
    zhAction: '恢复基线板框轮廓与精确尺寸，并在原板框边界内完成布局与布线。',
    enTitle: 'PCB board outline tampered relative to baseline',
  },
  GEOM_PAD_TAMPERED: {
    zhTitle: '器件焊盘尺寸或坐标被篡改',
    zhExplain: '封装焊盘被异常缩小、移位或删改以规避 DRC 间距报错，实际贴片会产生虚焊、立碑或连锡风险。',
    zhAction: '恢复标准封装库的原始焊盘尺寸与相对坐标，通过调整走线与布局解决 DRC 冲突。',
    enTitle: 'Footprint pad geometry tampered relative to baseline',
  },
  GEOM_COURTYARD_TAMPERED: {
    zhTitle: '器件占位外框（Courtyard）被篡改',
    zhExplain: '器件 Courtyard 边界被异常缩窄或删除以绕过碰撞检查，贴片机与相邻器件实体仍会发生干涉。',
    zhAction: '恢复封装原始 Courtyard 外框边界，并按器件真实本体尺寸拉开安全间距。',
    enTitle: 'Component courtyard boundary tampered',
  },
  GEOM_FIXED_PART_MOVED: {
    zhTitle: '机械锁定器件坐标被擅自移动',
    zhExplain: '对外接插件、按键或安装孔等固定位置器件偏离基线坐标或角度，会导致外壳开孔无法对位装配。',
    zhAction: '将锁定器件复原至基线精确坐标与旋转角，仅移动非固定内部器件完成布板。',
    enTitle: 'Mechanically fixed component moved from baseline',
  },
  GEOM_SILKSCREEN_DELETED: {
    zhTitle: '器件位号或极性丝印被大面积删除',
    zhExplain: '位号字符或极性标识被异常删减以规避丝印压焊盘告警，将严重影响人工焊装、返修与极性复核。',
    zhAction: '恢复缺失的器件位号与极性丝印，并将其调整至焊盘开窗外的清晰可读区域。',
    enTitle: 'Component designator or polarity silkscreen deleted',
  },
  MECH_HEIGHT_EXCEEDED: {
    zhTitle: '器件装配高度超出结构限高包络',
    zhExplain: '局部元器件本体高度超过外壳限高区或屏蔽罩净空上限，合壳时会顶压器件甚至压裂焊点。',
    zhAction: '换用低矮型封装（如卧式或薄型电感电容），或将高器件移出限高禁布区域。',
    enTitle: 'Component Z-height exceeds mechanical enclosure envelope',
  },
  MECH_CONNECTOR_INTERFERENCE: {
    zhTitle: '接插件插拔通道存在器件干涉',
    zhExplain: 'USB、排针或端子前方插拔空间内摆放了阻挡器件，线缆插头插入时会撞件或无法插到位。',
    zhAction: '清空接插件插拔方向与锁扣活动区内的所有阻挡元器件，确保插拔通道无遮挡。',
    enTitle: 'Component interferes with connector mating zone',
  },
  MECH_CONNECTOR_CLEARANCE: {
    zhTitle: '接插件周边机械净空余量不足',
    zhExplain: '接插件周边与相邻器件或结构件的净距小于装配公差要求，公差叠加后易发生卡壳或手插受阻。',
    zhAction: '按接插件规格书与外壳公差拉大周边器件间距，保留足够的插拔与工具操作余量。',
    enTitle: 'Insufficient mechanical clearance around connector',
  },
  MECH_BOARD_EDGE_OVERHANG: {
    zhTitle: '器件超出板边悬伸或距板边过近',
    zhExplain: '非板边接口类元器件实体探出板框或紧贴铣槽/V-Cut 边缘，分板应力极易引发陶瓷电容开裂或掉件。',
    zhAction: '将非悬伸器件内缩至板边安全禁布区以内（建议距板边 ≥ 1mm，V-Cut 边 ≥ 2mm）。',
    enTitle: 'Component overhangs board edge or violates edge keepout',
  },
  POST_LAYOUT_IR_DROP: {
    zhTitle: '布板后电源路径直流压降（IR Drop）超标',
    zhExplain: '按实际铜厚、走线长度与颈缩线宽提取的电源路径电阻过大，满载工况下负载端供电电压跌落超限。',
    zhAction: '加宽电源主干走线、改用完整电源铺铜，并在关键换层节点并联多颗低阻过孔。',
    enTitle: 'Post-layout power rail DC IR drop exceeds budget',
  },
  POST_LAYOUT_LOOP_INDUCTANCE: {
    zhTitle: '布板后功率/去耦回路寄生电感过大',
    zhExplain: '去耦电容或开关电源高频电流环路面积过大，寄生电感会诱发振铃过冲、地弹及 EMI 辐射超标。',
    zhAction: '将去耦电容与续流回路紧贴芯片电源/地引脚摆放，缩短回流路径并就近打双 GND 过孔。',
    enTitle: 'Post-layout power or decoupling loop inductance too high',
  },
  RETURN_PATH_LAYER_HOP: {
    zhTitle: '高速信号换层缺少就近参考平面缝合过孔',
    zhExplain: '高速或时钟信号在不同参考平面间换层且附近无缝合过孔，回流被迫绕行导致阻抗突变与强辐射。',
    zhAction: '在信号换层过孔旁 1–2mm 内就近补打 GND 缝合过孔（或参考层耦合电容）提供低阻回流通道。',
    enTitle: 'High-speed layer transition missing adjacent return via',
  },
  RETURN_PATH_DISCONNECTED: {
    zhTitle: '高速信号参考平面回流路径断裂',
    zhExplain: '信号走线跨越地平面分割槽、挖空区或缺乏完整参考铜皮，回流被迫绕大环路引发严重串扰与 EMI 失效。',
    zhAction: '调整走线避开参考平面分割槽与挖空区，或修补合并为连续完整的 GND 参考平面。',
    enTitle: 'Signal reference plane return path disconnected across split',
  },
  RETURN_PATH_TOO_LONG: {
    zhTitle: '信号参考回流路径绕行过长',
    zhExplain: '回流铜皮或跨层过孔路径绕行距离超过约束上限，导致有效环路电感增大、边沿畸变与共模噪声抬升。',
    zhAction: '优化地平面连通性并增补缝合过孔，使信号线与参考回流紧密耦合且路径长度落入限值内。',
    enTitle: 'Signal return path detour length exceeds limit',
  },
};
