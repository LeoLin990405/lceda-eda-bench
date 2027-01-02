/**
 * Canonical bilingual catalog of EDA-Bench diagnostic codes & sign-off IDs (INV-SDD-1 pure).
 */
import { CLOSURE_DIAGNOSTIC_CATALOG } from './error-catalog-closure.js';

export interface DiagnosticRuleTemplate {
  zhTitle: string;
  zhExplain: string;
  zhAction?: string;
  enTitle: string;
}

export const LAYER_ZH_NAMES: Record<string, string> = {
  L1_FORMAT: 'L1 格式校验',
  L2_CONSISTENCY_LAYOUT: 'L2 落盘与布局',
  L3_DRC: 'L3 电气与物理 DRC',
  L4_TOPOLOGY_BOM: 'L4 网表、仿真与制板',
  L5_EVIDENCE: 'L5 证据与账本',
};

export const DIAGNOSTIC_CODE_CATALOG: Record<string, DiagnosticRuleTemplate> = {
  L1_FORMAT: {
    zhTitle: '工程源码格式校验失败',
    zhExplain: '原理图 (.esch2) 或 PCB (.epcb2) 中存在不符合嘉立创官方规范的字段，软件可能拒读或丢线。',
    zhAction: '核对报错行号并修正字段类型或补齐父级记录。',
    enTitle: 'Source format validation failed',
  },
  FORMAT_CORRUPTION: {
    zhTitle: '工程源码存在格式损坏',
    zhExplain: '底层 .esch2 / .epcb2 文本记录缺失必需字段或类型不合法。',
    zhAction: '运行 lceda-pro format validate 定位具体行号后修复。',
    enTitle: 'Corrupted .esch2/.epcb2 format',
  },
  COMPONENT_OVERLAP: {
    zhTitle: '原理图器件发生重叠',
    zhExplain: '原理图画布上有器件符号边界互相压叠，容易造成误接或可读性问题。',
    zhAction: '拉开重叠器件间距并重新执行落盘与重叠检查。',
    enTitle: 'Schematic component overlap detected',
  },
  SCH_DRC_ERROR: {
    zhTitle: '原理图电气规则检查报错',
    zhExplain: '原理图存在未连接引脚、网络冲突或违规电气连接。',
    zhAction: '逐项排查报错位号与网络，补全连接或放置非连接标记。',
    enTitle: 'Schematic DRC/ERC violation',
  },
  PCB_DRC: {
    zhTitle: 'PCB 物理设计规则违规',
    zhExplain: 'PCB 存在线距不足、焊盘短路、过孔过近或铜皮碰撞等物理规则违规。',
    zhAction: '在嘉立创 EDA 中定位坐标并拉开间距或重走冲突走线。',
    enTitle: 'PCB physical DRC violation',
  },
  PCB_DRC_ERROR: {
    zhTitle: 'PCB 物理设计规则违规',
    zhExplain: 'PCB 存在线距不足、焊盘短路、过孔过近或铜皮碰撞等物理规则违规。',
    zhAction: '在嘉立创 EDA 中定位坐标并拉开间距或重走冲突走线。',
    enTitle: 'PCB physical DRC violation',
  },
  PCB_RATLINE: {
    zhTitle: 'PCB 仍有未布通飞线',
    zhExplain: '原理图已连接的网络在 PCB 铜层上尚未连通，直接打样会导致断路。',
    zhAction: '补全剩余飞线对应的铜箔走线或过孔连接。',
    enTitle: 'Unrouted PCB ratlines remaining',
  },
  PCB_SYNC_MISSING_FOOTPRINT: {
    zhTitle: '原理图器件在 PCB 中缺失封装',
    zhExplain: '原理图里存在的器件未同步到 PCB，导致实物少件。',
    zhAction: '在嘉立创 EDA 执行“设计 → 更新/转换原理图到 PCB”补齐封装。',
    enTitle: 'Schematic component missing on PCB',
  },
  PCB_SYNC_ORPHAN_FOOTPRINT: {
    zhTitle: 'PCB 存在多余的孤立封装',
    zhExplain: 'PCB 上多出了原理图里没有的封装（如机械孔/测试点未建符号或残留旧封装）。',
    zhAction: '确认是否为机械固定件，否则删除多余封装或在原理图补建对应器件。',
    enTitle: 'Orphan PCB footprint not in schematic',
  },
  PCB_PI_NARROW_POWER_RAIL: {
    zhTitle: '电源网络走线偏细',
    zhExplain: '电源轨最小线宽低于推荐值，大电流下容易产生压降与温升。',
    zhAction: '加宽电源主干走线或改为铺铜平面。',
    enTitle: 'Power rail trace narrower than recommended',
  },
  PCB_COURTYARD_COLLISION: {
    zhTitle: '器件物理外框发生碰撞',
    zhExplain: '同面相邻器件的封装边界重叠，贴片焊接时会顶件或连锡。',
    zhAction: '挪开冲突器件并留出贴片安全间距。',
    enTitle: 'Component courtyard collision',
  },
  PCB_SILKSCREEN_ON_PAD: {
    zhTitle: '丝印字符压在裸露焊盘上',
    zhExplain: '位号丝印覆盖了焊盘开窗，制板时会被削字或影响焊接润湿。',
    zhAction: '将丝印移出焊盘区域。',
    enTitle: 'Silkscreen overlapping copper pad',
  },
  L4_SIM_I2C_RISETIME: {
    zhTitle: 'I2C 上拉电阻过大导致上升沿超时',
    zhExplain: '按总线寄生电容计算的 RC 上升时间超出 400kHz 快速模式上限（300ns），通信会丢包或锁死。',
    zhAction: '将 SDA/SCL 上拉电阻调整到 2.2kΩ–4.7kΩ。',
    enTitle: 'I2C pull-up rise time exceeds 400kHz spec',
  },
  L4_SIM_LED_OVERCURRENT: {
    zhTitle: 'LED 支路限流不足存在烧毁风险',
    zhExplain: '仿真电流超过安全工作区，通电后 LED 或驱动口可能过流烧毁。',
    zhAction: '增大限流电阻阻值，把电流控制在安全范围内。',
    enTitle: 'LED branch overcurrent risk',
  },
  LCSC_NOTFOUND: {
    zhTitle: '立创商城未查到该编号（疑似编造料号）',
    zhExplain: 'BOM 中填写的立创编号在官方目录不存在，下单贴片会直接卡单。',
    zhAction: '替换为立创商城真实在售编号（优先 Basic 基础库）。',
    enTitle: 'LCSC part code not found in catalog',
  },
  LCSC_OOS: {
    zhTitle: '立创商城器件缺货',
    zhExplain: '当前立创编号库存为 0，SMT 贴片无法直接备料。',
    zhAction: '更换同规格有现货的立创料号。',
    enTitle: 'LCSC component out of stock',
  },
  LCSC_PKG_MISMATCH: {
    zhTitle: '原理图封装与立创料号封装不一致',
    zhExplain: 'BOM 填写的立创编号对应实物封装与当前 PCB 焊盘不匹配，贴片会装不上。',
    zhAction: '核对封装尺寸（如 0603 vs 0805），统一料号或修改封装。',
    enTitle: 'Footprint mismatches LCSC catalog package',
  },
  BOM_CAP_DERATING: {
    zhTitle: '电容耐压降额不足',
    zhExplain: '电容额定耐压相对工作电压余量不足（推荐 ≥ 1.5×），长期通电易击穿。',
    zhAction: '改选更高耐压等级电容。',
    enTitle: 'Capacitor voltage derating below floor',
  },
  BOM_RES_DERATING: {
    zhTitle: '电阻功耗降额不足',
    zhExplain: '电阻实际耗散功率超过额定功率安全上限（推荐 ≤ 50%），容易过热漂移。',
    zhAction: '换用更大封装功率等级的电阻或调整电路参数。',
    enTitle: 'Resistor power dissipation above derating floor',
  },
  DFM_PNP_OUT_OF_BOUNDS: {
    zhTitle: '贴片坐标落在板框之外',
    zhExplain: 'Pick&Place 中有器件中心坐标超出 Gerber 板框范围，SMT 贴片机将报错。',
    zhAction: '检查坐标原点并把越界器件移回板框内。',
    enTitle: 'Pick&Place component outside board outline',
  },
  DFM_DRILL_TOO_SMALL: {
    zhTitle: '钻孔孔径小于板厂工艺下限',
    zhExplain: '最小钻孔直径低于嘉立创常规制板能力，需要额外加价或无法加工。',
    zhAction: '将过孔/通孔孔径调整至 ≥ 0.2mm（推荐 ≥ 0.3mm）。',
    enTitle: 'Drill diameter below fab capability',
  },
  DFM_MISSING_LAYER: {
    zhTitle: 'Gerber 压缩包缺少关键制板层',
    zhExplain: '缺少顶/底层铜皮、阻焊、钻孔或板框等必要文件，板厂无法投产。',
    zhAction: '重新全量导出 Gerber 与钻孔文件。',
    enTitle: 'Required Gerber layer missing',
  },
  FAB_DNP_IN_PNP: {
    zhTitle: '标为不贴（DNP）的器件混入了贴片坐标',
    zhExplain: 'BOM 中标为 DNP/空贴的位号仍出现在 Pick&Place 中，板厂会误贴收费甚至短路。',
    zhAction: '从贴片坐标和 BOM 下单清单中剔除该 DNP 位号。',
    enTitle: 'DNP component leaked into Pick&Place',
  },
  FAB_PNP_NON_ORTHOGONAL_ROT: {
    zhTitle: '贴片元件旋转角度非 90° 整数倍',
    zhExplain: '矩形贴片封装出现非正交角度，建议确认是否为刻意斜放，避免坐标导出偏差。',
    zhAction: '在嘉立创 3D SMT 预览中核对元件角度。',
    enTitle: 'Non-orthogonal SMT rotation angle',
  },
  FAB_POLARIZED_ROTATION_DRIFT: {
    zhTitle: '同规格极性元件朝向不一致',
    zhExplain: '相同型号/封装的二极管、LED 或芯片旋转角不统一，易发生贴反。',
    zhAction: '在贴片预览图逐颗确认 1 脚标记与阴极方向。',
    enTitle: 'Inconsistent polarized part orientation',
  },
  FAB_SLOT_HOLE_DETECTED: {
    zhTitle: '检测到异形槽孔（Excellon G85）',
    zhExplain: '钻孔文件包含铣槽指令，需确认槽宽与槽壁金属化要求符合板厂规范。',
    zhAction: '在板厂下单界面确认槽孔层和属性无误。',
    enTitle: 'Routed slot hole (G85) detected',
  },
  FAB_BOM_MISSING: {
    zhTitle: '缺少或无法解析必需的 PCBA BOM 物料清单',
    zhExplain: 'PCB 制板与贴片放行要求有效的 bom.csv，当前 BOM 产物缺失、为空或解析出 0 行物料。',
    zhAction: '在嘉立创 EDA 中重新导出完整 BOM CSV（含位号、封装与立创编号列）后重跑审计。',
    enTitle: 'Required PCBA BOM CSV artifact missing or empty',
  },
  FAB_BOM_PNP_MISMATCH: {
    zhTitle: 'BOM 与贴片坐标（Pick&Place）可贴装位号不一致或存在重复冲突',
    zhExplain: '贴片坐标中存在 BOM 未覆盖的可贴装位号，或 BOM/贴片表存在重复位号冲突，直接投板会导致漏料、错料或重复贴片。',
    zhAction: '核对 BOM 与 Pick&Place 位号清单，补齐缺失物料并消除重复冲突位号后重跑审计。',
    enTitle: 'Mountable BOM and Pick&Place designator coverage mismatch or duplicate conflict',
  },
  DECISION_VIOLATION: {
    zhTitle: '触碰已锁定的硬件设计决策',
    zhExplain: '修改尝试违反了人工在 memfw 账本中锁定的器件参数或网络约束。',
    zhAction: '保持锁定参数不变，或经人工确认后在账本中显式废止旧决策。',
    enTitle: 'Locked hardware decision violated',
  },
  NETLIST_PARSE_ERROR: {
    zhTitle: '网表或坐标文件解析异常',
    zhExplain: '导出文本中存在非标准编码或未转义特殊字符（如英寸引号），导致解析中断。',
    zhAction: '查看下方隐藏的原始日志定位报错行号与具体器件。',
    enTitle: 'Netlist or tabular export parse error',
  },
  'SIGNOFF-THERMAL-PAD': {
    zhTitle: '散热焊盘钢网开窗与过孔处理',
    zhExplain: '底部散热焊盘的锡膏开窗比例与热过孔盖油/塞孔无法仅靠网表确定。',
    zhAction: '投板前核对 GTP/GBP 钢网开窗与散热过孔工艺。',
    enTitle: 'Thermal pad stencil & via review',
  },
  'SIGNOFF-MECH-CLEARANCE': {
    zhTitle: '接插件伸出量与结构外壳干涉',
    zhExplain: 'USB/排针等接插件的插拔空间及外壳避让需结合 3D 结构图确认。',
    zhAction: '在 3D STEP 视图中检查接口伸出边沿与外壳间距。',
    enTitle: 'Connector overhang & enclosure clearance',
  },
  'SIGNOFF-PIN1-ORIENTATION': {
    zhTitle: '极性器件 1 脚与阴极方向核对',
    zhExplain: '不同封装库的丝印 1 脚点/阴极杠定义可能与立创 SMT 物料方向有 90°/180° 差异。',
    zhAction: '下单贴片时对照芯片手册与立创 3D SMT 预览逐颗核对。',
    enTitle: 'Pin-1 / cathode SMT polarity check',
  },
  'SIGNOFF-MLCC-DC-BIAS': {
    zhTitle: '陶瓷电容直流偏置容值衰减（严格档位）',
    zhExplain: 'MLCC 在高直流偏压与高温下有效容值会显著衰减，需查原厂 C(V) 曲线。',
    zhAction: '核对电容规格书在工作电压和最高温度下的实测容值曲线。',
    enTitle: 'MLCC DC-bias derating verification',
  },
  'SIGNOFF-SLOT-HOLE-FAB': {
    zhTitle: '异形槽孔板厂工艺确认',
    zhExplain: '存在 G85 槽孔，需人工确认金属化/非金属化属性及最小铣刀直径。',
    zhAction: '上传 Gerber 后在板厂预览中核对槽孔形状。',
    enTitle: 'Routed slot fabrication sign-off',
  },
  'SIGNOFF-ROUTED-SLOTS': {
    zhTitle: 'Excellon G85 异形槽孔工艺签核',
    zhExplain: '钻孔文件包含 G85 铣槽路径，需确认槽宽（金属化 ≥0.5mm / 非金属化 ≥1.0mm）及沉铜属性。',
    zhAction: '在嘉立创 Gerber/钻孔在线 CAM 预览中核对槽孔几何与金属化属性并签核。',
    enTitle: 'Excellon G85 routed slot CAM sign-off',
  },
  'SIGNOFF-NON-ORTHOGONAL-ROT': {
    zhTitle: '贴片元件非 90° 旋转角度签核',
    zhExplain: '矩形 SMT 封装存在非正交角度，需人工确认是否刻意斜放并防止贴片坐标偏移。',
    zhAction: '在嘉立创 3D SMT 预览中核对斜放器件角度与焊盘对齐无误后签核。',
    enTitle: 'Non-orthogonal SMT rotation sign-off',
  },
  DRC_ALLOWED_ATTRMATCHCODE: {
    zhTitle: '良性器件属性匹配提示（白名单允许）',
    zhExplain: '嘉立创提示器件自定义属性与标准库编码略有差异，属于非阻断良性提示。',
    enTitle: 'Allowed benign attribute match notice',
  },
  DRC_DISALLOWED_WARN: {
    zhTitle: '电气规则检查触发禁止类告警',
    zhExplain: '原理图 DRC 存在未豁免的告警项（如未连接引脚、网络冲突或悬空端口）。',
    zhAction: '展开下方原始日志定位位号与引脚并补全连接。',
    enTitle: 'Disallowed electrical DRC warning',
  },
  NET_OPEN_CIRCUIT: {
    zhTitle: '关键网络存在开路/断连',
    zhExplain: '预期应连通的器件引脚未落在同一电气网络中，实际电路将断路失效。',
    zhAction: '检查对应引脚连线、网络标签拼写或跨页端口方向。',
    enTitle: 'Required electrical connection broken',
  },
  NET_SHORT_CIRCUIT: {
    zhTitle: '关键网络发生短路',
    zhExplain: '本应隔离的两个网络（如电源与地或不同信号线）被错误短接。',
    zhAction: '排查错误跨接导线或重名网络标签并断开短路点。',
    enTitle: 'Forbidden short circuit between nets',
  },
  BOM_VALUE_MISMATCH: {
    zhTitle: 'BOM 器件参数值不符合设计要求',
    zhExplain: '实际器件阻容值、型号或料号与目标设计规范不符。',
    zhAction: '核对位号对应的参数值与立创料号并更正。',
    enTitle: 'BOM component value mismatches specification',
  },
  AUTO_DECAP_MISSING: {
    zhTitle: '有源芯片缺少电源去耦电容',
    zhExplain: '芯片电源轨到地之间未检测到 1nF–4.7uF 去耦电容，高频瞬态电流易引发电源塌陷或 EMI 超标。',
    zhAction: '在芯片电源引脚就近补齐 100nF X7R 去耦电容并打 GND 过孔。',
    enTitle: 'Active IC missing power decoupling capacitor',
  },
  AUTO_DECAP_DISTANCE: {
    zhTitle: '去耦电容距芯片电源引脚过远',
    zhExplain: '去耦电容摆放距离超出当前可靠性档位上限，寄生走线电感会削弱高频滤波效果。',
    zhAction: '将 100nF 去耦电容移近至芯片电源引脚限值以内并缩短回路。',
    enTitle: 'Decoupling capacitor exceeds proximity limit',
  },
  AUTO_ESD_MISSING: {
    zhTitle: '外部接口缺少 TVS/ESD 静电防护',
    zhExplain: 'USB/外部高速接口信号线上未检测到 TVS/ESD 保护器件，热插拔静电易击穿主控 IO。',
    zhAction: '在接口数据线紧邻连接器处增加 TVS 阵列（如 USBLC6-2SC6 / C7519）。',
    enTitle: 'External interface missing ESD/TVS protection',
  },
  AUTO_ESD_DISTANCE: {
    zhTitle: 'ESD 防护器件距外部接口过远',
    zhExplain: 'TVS/ESD 器件离连接器引脚过远，静电脉冲会先耦合进内部走线再被钳位。',
    zhAction: '将 TVS 移至连接器入口限值以内，确保信号先过 TVS 再进主控。',
    enTitle: 'ESD protection device too far from connector',
  },
  AUTO_XTAL_DISTANCE: {
    zhTitle: '晶振距主控芯片过远',
    zhExplain: '晶振与主控时钟引脚间距超限，易引入寄生电容导致起振困难或时钟辐射超标。',
    zhAction: '将晶振与负载电容移近主控时钟引脚并保持完整地平面包地。',
    enTitle: 'Crystal oscillator exceeds IC proximity limit',
  },
  AUTO_XTAL_LOAD_MISMATCH: {
    zhTitle: '晶振两侧负载电容容值不对称',
    zhExplain: '晶振两路负载电容容值偏差超过 5%，会造成时钟频偏或起振裕度不足。',
    zhAction: '将晶振两侧负载电容统一为相同标称值 C0G/NP0 电容。',
    enTitle: 'Crystal load capacitor values mismatched',
  },
  AUTO_HV_CLEARANCE: {
    zhTitle: '高压网络电气间隙低于 IPC-2221B 标准',
    zhExplain: '高压铜皮/焊盘与相邻网络净距不足，存在爬电拉弧或击穿安全隐患。',
    zhAction: '按 IPC-2221B 最小净距拉大高压间距，必要时增加隔离铣槽。',
    enTitle: 'High-voltage clearance below IPC-2221B minimum',
  },
  AUTO_POWER_TRACK_NECK: {
    zhTitle: '电源网络存在过细颈缩走线',
    zhExplain: '电源轨局部最细线宽低于当前档位要求，大电流工况下会产生压降和局部过热。',
    zhAction: '加宽电源轨瓶颈段走线或改为完整铺铜连接。',
    enTitle: 'Power rail trace neck below minimum width',
  },
  AUTO_POWER_SINGLE_VIA: {
    zhTitle: '跨层电源轨仅使用单颗换层过孔',
    zhExplain: '电源网络跨越多个铜层但仅通过 1 颗过孔连接，载流余量与可靠性不足。',
    zhAction: '在电源换层节点并联补充至少 2 颗缝合过孔。',
    enTitle: 'Multi-layer power rail uses only a single via',
  },
  BOM_OPT_MISSING_LCSC: {
    zhTitle: '活跃物料缺少立创商城 C 编号',
    zhExplain: 'BOM 中存在未填写有效 LCSC 编号的非 DNP 器件，嘉立创 SMT 无法自动匹配备料。',
    zhAction: '检索立创官方库并补全对应位号的 LCSC C 编号（优先 Basic 库）。',
    enTitle: 'Active BOM component missing LCSC part code',
  },
  BOM_OPT_STOCK_RISK: {
    zhTitle: 'BOM 物料存在缺货或库存未核验风险',
    zhExplain: '立创目录显示该料号缺货、不存在或扩展库库存未知，下单贴片可能延期卡单。',
    zhAction: '更换同封装同参数现货料号或在下单前人工核实库存。',
    enTitle: 'BOM part out-of-stock or unverified stock risk',
  },
  BOM_OPT_HIGH_COST_EXTENDED: {
    zhTitle: '高价单一来源扩展库物料提示',
    zhExplain: '扩展库器件单价或整板成本偏高且无免换料费替代，建议评估备选二供降本。',
    zhAction: '核实采购周期并评估同封装二供或 Basic 基础库替代方案。',
    enTitle: 'High-cost single-source Extended library part',
  },
  BOM_OPT_MIXED_TH_SMT: {
    zhTitle: '混装贴片与插件增加手工焊费提示',
    zhExplain: '板卡同时包含 SMT 贴片与通孔插件，会产生额外的波峰焊/手工焊启动费用。',
    zhAction: '评估非关键插件是否可替换为贴片封装以压缩小批量 PCBA 成本。',
    enTitle: 'Mixed SMT and through-hole assembly overhead',
  },
  SIGNOFF_PENDING: {
    zhTitle: '存在待人工签核确认的制板项',
    zhExplain: '检测到槽孔、非正交角度或极性漂移等需人工复核的制板项，尚未完成哈希绑定签字。',
    zhAction: '核对 3D/CAM 预览后执行 eda-bench signoff ack 写入签核账本。',
    enTitle: 'Human fabrication sign-off pending',
  },
  SIGNOFF_STALE: {
    zhTitle: '既有签核已因改板或升档而失效',
    zhExplain: '工程源码指纹已变化或审计档位升级（如 desktop → strict），旧签字记录不再有效。',
    zhAction: '基于最新板卡指纹重新复核并补充签核记录。',
    enTitle: 'Sign-off acknowledgment stale after board or profile change',
  },
  SIGNOFF_TAMPERED: {
    zhTitle: '人工签核账本 SHA-256 哈希链遭篡改或损坏',
    zhExplain: '.eda-bench/signoffs.jsonl 存在格式损坏、序号断层或哈希不匹配，系统拒绝信任任何签字。',
    zhAction: '立即排查账本变更来源，恢复可信账本后重新审计与签核。',
    enTitle: 'Sign-off ledger SHA-256 chain tampered or corrupt',
  },
  PCBA_PACK_BLOCKED: {
    zhTitle: 'PCBA 投板包导出被发布门禁阻断',
    zhExplain: '五层裁判未通过、存在硬错误、缺少制板文件或人工签核未完成，禁止生成可投产压缩包。',
    zhAction: '按阻断清单逐项修复并完成全部签核后重新运行 export-pcba-pack。',
    enTitle: 'PCBA release pack export blocked by release gate',
  },
  SIGNOFF_HARD_FAIL_BLOCKED: {
    zhTitle: '硬错误禁止通过人工签核豁免',
    zhExplain: '当前板卡存在不可豁免的硬性制板/电气错误（如 DNP 混入贴片表或降额超限），必须先修复设计。',
    zhAction: '修复对应硬性错误并重跑审计，待门禁转为 NEEDS_SIGN_OFF 或 PASS 后再签核。',
    enTitle: 'Hard failure cannot be waived by human sign-off',
  },
  SIGN_OFF_ROTATION: {
    zhTitle: '贴片元件旋转角度人工签核',
    zhExplain: '检测到非 90° 整数倍或需人工复核的 SMT 旋转角度，需结合器件零度角规范确认贴装方向。',
    zhAction: '在嘉立创 3D SMT 预览中核对器件朝向与引脚位置无误后确认签核。',
    enTitle: 'SMT rotation angle human sign-off',
  },
  SIGN_OFF_POLARITY: {
    zhTitle: '极性器件朝向与 1 脚人工签核',
    zhExplain: '同规格极性器件朝向存在差异或需对照手册确认阴极杠/1 脚点，防止贴反烧毁。',
    zhAction: '对照器件规格书与 3D SMT 预览逐颗核对极性标记后签核。',
    enTitle: 'Polarized component orientation sign-off',
  },
  SIGN_OFF_G85_SLOTS: {
    zhTitle: 'Excellon G85 异形槽孔人工签核',
    zhExplain: '钻孔文件含 G85 铣槽指令，需人工确认金属化/非金属化槽孔属性与最小铣刀宽。',
    zhAction: '在嘉立创 Gerber/CAM 预览中核对槽孔形状及镀铜属性后签核。',
    enTitle: 'Excellon G85 routed slots sign-off',
  },
  SIGN_OFF_THERMAL_PAD: {
    zhTitle: '散热焊盘钢网开窗与过孔签核',
    zhExplain: '底部散热焊盘锡膏开窗比例（50–70%）及热过孔塞孔工艺需结合钢网层人工确认。',
    zhAction: '投板前核对 GTP/GBP 钢网开窗和热过孔盖油设置后签核。',
    enTitle: 'Exposed thermal pad stencil sign-off',
  },
  SIGN_OFF_MLCC_DC_BIAS: {
    zhTitle: 'MLCC 陶瓷电容直流偏置降额签核',
    zhExplain: '严格/车规档位下 II 类陶瓷电容在工作偏压下有效容值会显著衰减，需核对原厂 C(V) 曲线。',
    zhAction: '按工作电压与最高结温复核电容规格书直流偏置曲线后签核。',
    enTitle: 'MLCC DC-bias derating sign-off',
  },
  SIGN_OFF_MECH: {
    zhTitle: '机械结构、接插件与外壳干涉签核',
    zhExplain: '接插件伸出量、插拔空间与安装孔避让超出 2D DRC 范围，需对照结构图人工确认。',
    zhAction: '结合 3D STEP 装配图核对接口悬伸与外壳净空无干涉后签核。',
    enTitle: 'Mechanical & enclosure clearance sign-off',
  },
  ...CLOSURE_DIAGNOSTIC_CATALOG,
};
